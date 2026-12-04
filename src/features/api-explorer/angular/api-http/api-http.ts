import { inject, Service } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Bridge } from '@shared/api/bridge';
import type { ApiOAuth2Outcome, ApiOAuth2Status, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import {
  ApiSocketMessage,
  ApiSocketOpenOutcome,
  ApiSocketUpdate,
  ApiStreamUpdate,
} from '@shared/api/api-client-streams';
import { HttpFailure, HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import { ApiDotenv } from '@shared/api/api-dotenv';
import type { ApiImportOutcome } from '@shared/api/api-import-types';
import type { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';

/**
 * The renderer client for the API Explorer's request engine: a thin, typed wrapper over the generic
 * {@link Bridge} that names the {@link ApiClientChannel} channels, so no panel touches
 * `window.bridge` directly.
 *
 * Outside Electron — the browser-served development build, and every unit test — there is no engine,
 * so a send degrades to a failure outcome rather than throwing. Callers therefore need no environment
 * check: they render the failure they would render for a refused connection.
 */
@Service()
export class ApiHttp {
  /**
   * Holds the IPC transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Performs one resolved request.
   * @param request The request to perform.
   * @returns Returns a promise resolving the outcome; it never rejects.
   */
  public send(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.log.debug('api-explorer.http', 'Sending request', {
      id: request.id,
      method: request.method,
    });
    return (
      this.bridge?.invoke<HttpOutcome>(ApiClientChannel.Send, request) ??
      Promise.resolve({
        kind: 'failure',
        id: request.id,
        message: 'The request engine is unavailable outside the desktop application.',
        cancelled: false,
        durationMs: 0,
      })
    );
  }

  /**
   * Asks the user for a file from another API tool and has the main process read and convert it.
   * The file is chosen in main's dialog and never comes here: only what it became does.
   * @returns Returns a promise resolving how the import ended; cancelled outside the desktop
   * application, where there is no dialog to show.
   */
  public importFile(): Promise<ApiImportOutcome> {
    this.log.debug('api-explorer.http', 'Importing a file');
    return (
      this.bridge?.invoke<ApiImportOutcome>(ApiClientChannel.Import) ??
      Promise.resolve({ kind: 'cancelled' })
    );
  }

  /**
   * Aborts an in-flight request. Harmless when the request has already finished.
   * @param id The identifier of the request to abort.
   */
  public cancel(id: string): void {
    this.log.debug('api-explorer.http', 'Cancelling request', { id });
    this.bridge?.send(ApiClientChannel.Cancel, id);
  }

  /**
   * Runs a request's script, and checks its assertions, in the main process's sandbox.
   * @param run The run.
   * @returns Returns a promise resolving what the run came to; it never rejects. Outside Electron, or
   * when the bridge fails, the outcome says the script couldn't run.
   */
  public async runScript(run: ApiScriptRun): Promise<ApiScriptOutcome> {
    const unrun: (error: string) => ApiScriptOutcome = (error: string): ApiScriptOutcome => ({
      tests: [],
      assertions: [],
      console: [],
      consoleCut: false,
      runtime: {},
      edits: [],
      error,
    });
    this.log.debug('api-explorer.http', 'Running a request script', { phase: run.phase });
    try {
      return (
        (await this.bridge?.invoke<ApiScriptOutcome>(ApiClientChannel.RunScript, run)) ??
        unrun('Scripts and tests run only in the desktop application.')
      );
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not run a request script', error);
      return unrun(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Reads the `.env` file beside an API document, which only the main process can do.
   * @param documentPath The document's absolute path.
   * @param withValues Whether the values are wanted; the names alone otherwise, which is all that
   * autocomplete and the undefined-variable warning need.
   * @returns Returns a promise resolving what the file holds; outside Electron, or when the read
   * fails, that there is no file.
   */
  public async dotenv(documentPath: string, withValues: boolean): Promise<ApiDotenv> {
    const none: ApiDotenv = { found: false, entries: {} };
    try {
      return (
        (await this.bridge?.invoke<ApiDotenv>(ApiClientChannel.Dotenv, documentPath, withValues)) ??
        none
      );
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not read the .env file', error);
      return none;
    }
  }

  /**
   * Has the main process get a new OAuth 2.0 token for a request's auth. The token stays there; only
   * its status comes back.
   * @param request The request, its signing OAuth 2.0.
   * @returns Returns a promise resolving the token's status, or why there is none; it never rejects.
   */
  public async oauth2Token(request: ResolvedHttpRequest): Promise<ApiOAuth2Outcome> {
    this.log.debug('api-explorer.http', 'Getting an OAuth 2.0 token', { id: request.id });
    try {
      return (
        (await this.bridge?.invoke<ApiOAuth2Outcome>(ApiClientChannel.OAuth2Token, request)) ?? {
          ok: false,
          message: 'Tokens can be got only in the desktop application.',
        }
      );
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not get an OAuth 2.0 token', error);
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Asks what the main process keeps for an OAuth 2.0 auth.
   * @param auth The auth, its references substituted.
   * @returns Returns a promise resolving the status; none outside Electron or when asking fails.
   */
  public async oauth2Status(auth: ResolvedOAuth2): Promise<ApiOAuth2Status> {
    const none: ApiOAuth2Status = { state: 'none', masked: '', refreshable: false };
    try {
      return (
        (await this.bridge?.invoke<ApiOAuth2Status>(ApiClientChannel.OAuth2Status, auth)) ?? none
      );
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not ask about an OAuth 2.0 token', error);
      return none;
    }
  }

  /**
   * Has the main process forget the token it keeps for an OAuth 2.0 auth.
   * @param auth The auth, its references substituted.
   * @returns Returns a promise resolving once it is forgotten.
   */
  public async oauth2Forget(auth: ResolvedOAuth2): Promise<void> {
    try {
      await this.bridge?.invoke<void>(ApiClientChannel.OAuth2Forget, auth);
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not forget an OAuth 2.0 token', error);
    }
  }

  /**
   * Performs one resolved request as a server-sent event stream. Its head and events arrive through
   * {@link onStreamUpdate} while it runs; {@link cancel} stops it.
   * @param request The request to perform.
   * @returns Returns a promise resolving the outcome when the stream ends; it never rejects.
   */
  public stream(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.log.debug('api-explorer.http', 'Opening event stream', { id: request.id });
    return (
      this.bridge?.invoke<HttpOutcome>(ApiClientChannel.Stream, request) ??
      Promise.resolve(unavailable(request.id))
    );
  }

  /**
   * Listens to every stream's head and events, which come in batches.
   * @param listener Hears the stream's id and a batch of updates, oldest first.
   * @returns Returns a function that stops listening.
   */
  public onStreamUpdate(
    listener: (id: string, updates: readonly ApiStreamUpdate[]) => void,
  ): () => void {
    return (
      this.bridge?.on(ApiClientChannel.StreamUpdate, (...args: unknown[]): void => {
        listener(args[0] as string, args[1] as readonly ApiStreamUpdate[]);
      }) ?? ((): void => undefined)
    );
  }

  /**
   * Opens a WebSocket from a resolved request.
   * @param request The request, its address `ws:` or `wss:`.
   * @returns Returns a promise resolving whether it opened; it never rejects.
   */
  public openSocket(request: ResolvedHttpRequest): Promise<ApiSocketOpenOutcome> {
    this.log.debug('api-explorer.http', 'Opening WebSocket', { id: request.id });
    return (
      this.bridge?.invoke<ApiSocketOpenOutcome>(ApiClientChannel.SocketOpen, request) ??
      Promise.resolve(unavailable(request.id))
    );
  }

  /**
   * Sends a message on an open WebSocket.
   * @param id The socket's id.
   * @param message The message.
   * @returns Returns a promise resolving once it is sent, or rejecting when the socket isn't open.
   */
  public sendOnSocket(id: string, message: ApiSocketMessage): Promise<void> {
    return this.bridge?.invoke<void>(ApiClientChannel.SocketSend, id, message) ?? Promise.resolve();
  }

  /**
   * Closes a WebSocket, or abandons one still opening. Harmless when it is already closed.
   * @param id The socket's id.
   */
  public closeSocket(id: string): void {
    this.log.debug('api-explorer.http', 'Closing WebSocket', { id });
    this.bridge?.send(ApiClientChannel.SocketClose, id);
  }

  /**
   * Listens to every WebSocket's messages and closing, which come in batches.
   * @param listener Hears the socket's id and a batch of updates, oldest first.
   * @returns Returns a function that stops listening.
   */
  public onSocketUpdate(
    listener: (id: string, updates: readonly ApiSocketUpdate[]) => void,
  ): () => void {
    return (
      this.bridge?.on(ApiClientChannel.SocketUpdate, (...args: unknown[]): void => {
        listener(args[0] as string, args[1] as readonly ApiSocketUpdate[]);
      }) ?? ((): void => undefined)
    );
  }
}

/**
 * Builds the failure every call has outside the desktop application, where there is no engine.
 * @param id The request's id.
 * @returns Returns the failure.
 */
function unavailable(id: string): HttpFailure {
  return {
    kind: 'failure',
    id,
    message: 'The request engine is unavailable outside the desktop application.',
    cancelled: false,
    durationMs: 0,
  };
}
