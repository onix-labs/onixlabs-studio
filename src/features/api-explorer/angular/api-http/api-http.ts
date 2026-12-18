import { inject, Service } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Bridge } from '@shared/api/bridge';
import type { ApiOAuth2Outcome, ApiOAuth2Status, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import {
  ApiClientChannel,
  ApiDocumentClaim,
  ApiPassphraseKeeping,
  ApiPassphraseStatus,
} from '@shared/api/api-client-channels';
import {
  ApiSocketMessage,
  ApiSocketOpenOutcome,
  ApiSocketUpdate,
  ApiStreamUpdate,
} from '@shared/api/api-client-streams';
import type { ApiUploadFile } from '@shared/api/api-client-bytes';
import {
  ApiDocument,
  HttpFailure,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import type { ApiCollectionSaveOutcome } from '@shared/api/api-collections';
import type { ApiMockRoute, ApiMockServer } from '@shared/api/api-mocks';
import type { ApiCookie } from '@shared/api/api-cookies';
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
   * Saves a document to the OpenCollection folder it is bound to (#1675). Main writes only the files
   * that changed.
   * @param path The folder's `opencollection.yml`.
   * @param document The document, its secrets' values already emptied.
   * @returns Returns a promise resolving how it went; failed outside the desktop application.
   */
  public saveCollection(path: string, document: ApiDocument): Promise<ApiCollectionSaveOutcome> {
    return (
      this.bridge?.invoke<ApiCollectionSaveOutcome>(
        ApiClientChannel.SaveCollection,
        path,
        document,
      ) ?? Promise.resolve({ kind: 'failed', detail: 'outside the desktop application' })
    );
  }

  /**
   * Asks the user for a new folder in main's save dialog and saves a document there as an
   * OpenCollection folder (#1675).
   * @param document The document, its secrets' values already emptied.
   * @param suggested The folder suggested in the dialog: a name, or an absolute path.
   * @returns Returns a promise resolving how it went; cancelled outside the desktop application.
   */
  public saveCollectionAs(
    document: ApiDocument,
    suggested: string,
  ): Promise<ApiCollectionSaveOutcome> {
    return (
      this.bridge?.invoke<ApiCollectionSaveOutcome>(
        ApiClientChannel.SaveCollectionAs,
        document,
        suggested,
      ) ?? Promise.resolve({ kind: 'cancelled' })
    );
  }

  /**
   * Starts a mock server answering with a collection's examples on 127.0.0.1 (#1675).
   * @param routes Its routes.
   * @param cors Whether the examples' CORS headers are sent, so pages in a browser can read them.
   * @returns Returns a promise resolving the server; it rejects outside the desktop application,
   * where there is nothing to serve from.
   */
  public startMock(routes: readonly ApiMockRoute[], cors: boolean = false): Promise<ApiMockServer> {
    return (
      this.bridge?.invoke<ApiMockServer>(ApiClientChannel.MockStart, routes, cors) ??
      Promise.reject(new Error('Mock servers run only in the desktop application'))
    );
  }

  /**
   * Stops a mock server.
   * @param id Its id.
   * @returns Returns a promise resolving once stopped.
   */
  public async stopMock(id: string): Promise<void> {
    await this.bridge?.invoke<void>(ApiClientChannel.MockStop, id);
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

  /**
   * Asks which of some secrets have a value kept on this computer, and whether one is kept across
   * launches.
   * @param keys The secrets' keys.
   * @returns Returns a promise resolving the status; outside Electron, that none is kept and nothing
   * persists.
   */
  public secretStatus(keys: readonly string[]): Promise<ApiPassphraseStatus> {
    return (
      this.bridge?.invoke<ApiPassphraseStatus>(ApiClientChannel.SecretStatus, keys) ??
      Promise.resolve({ persistent: false, kept: [] })
    );
  }

  /**
   * Has the main process keep a secret's value, or forget it when the value is empty.
   * @param key The secret's key.
   * @param value The value.
   * @returns Returns a promise resolving where it is kept, or null outside Electron, where it can't be.
   */
  public async setSecret(key: string, value: string): Promise<ApiPassphraseKeeping | null> {
    return (
      (await this.bridge?.invoke<ApiPassphraseKeeping>(ApiClientChannel.SetSecret, key, value)) ??
      null
    );
  }

  /**
   * Reads the values of some secrets: only to send a request, or because the user asked to see one.
   * @param keys The secrets' keys.
   * @returns Returns a promise resolving the values kept, by key; none outside Electron.
   */
  public async readSecrets(keys: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (keys.length === 0) {
      return new Map<string, string>();
    }
    const values: Readonly<Record<string, string>> =
      (await this.bridge?.invoke<Record<string, string>>(ApiClientChannel.ReadSecrets, keys)) ?? {};
    return new Map<string, string>(Object.entries(values));
  }

  /**
   * Has the main process copy secrets to new keys, the values staying there.
   * @param pairs The `[from, to]` key pairs.
   * @returns Returns a promise resolving once copied.
   */
  public async copySecrets(pairs: readonly (readonly [string, string])[]): Promise<void> {
    if (pairs.length > 0) {
      await this.bridge?.invoke<void>(ApiClientChannel.CopySecrets, pairs);
    }
  }

  /**
   * Has the main process forget every secret a document keeps.
   * @param documentId The document's own id.
   * @returns Returns a promise resolving how many were forgotten; none outside Electron.
   */
  public async forgetDocumentSecrets(documentId: string): Promise<number> {
    return (
      (await this.bridge?.invoke<number>(ApiClientChannel.ForgetDocumentSecrets, documentId)) ?? 0
    );
  }

  /**
   * Records where a document's id was opened or saved, and learns whether another file shares it.
   * @param documentId The document's own id.
   * @param path Where it was opened or saved.
   * @param mode Whether it was opened or saved.
   * @returns Returns a promise resolving what main knows of the id; new outside Electron.
   */
  public async claimDocument(
    documentId: string,
    path: string,
    mode: 'open' | 'save',
  ): Promise<ApiDocumentClaim> {
    return (
      (await this.bridge?.invoke<ApiDocumentClaim>(
        ApiClientChannel.ClaimDocument,
        documentId,
        path,
        mode,
      )) ?? { status: 'new' }
    );
  }

  /**
   * Records that the user let a document share the secrets of another file with its id.
   * @param documentId The document's own id.
   * @param path Where it was opened.
   * @returns Returns a promise resolving once recorded.
   */
  public async shareDocument(documentId: string, path: string): Promise<void> {
    await this.bridge?.invoke<void>(ApiClientChannel.ShareDocument, documentId, path);
  }

  /**
   * Asks the user for a file to send, in main's own dialog: the only way a file is ever sent.
   * @param scope The document it is chosen for, from `uploadScopeOf`.
   * @returns Returns a promise resolving the chosen file, or null when they cancelled or outside
   * Electron, where there is no dialog.
   */
  public async pickUploadFile(scope: string): Promise<ApiUploadFile | null> {
    try {
      return (
        (await this.bridge?.invoke<ApiUploadFile | null>(ApiClientChannel.PickUploadFile, scope)) ??
        null
      );
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not choose a file to send', error);
      return null;
    }
  }

  /**
   * Saves a response body to a file the user chooses.
   * @param body The body: text, or base64 for a body of bytes.
   * @param base64 Whether the body is base64.
   * @param name The file name suggested.
   * @returns Returns a promise resolving whether it was saved.
   */
  public async saveResponse(body: string, base64: boolean, name: string): Promise<boolean> {
    try {
      return (
        (await this.bridge?.invoke<boolean>(ApiClientChannel.SaveResponse, body, base64, name)) ??
        false
      );
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not save a response', error);
      return false;
    }
  }

  /**
   * Opens a PDF response in the system's PDF viewer.
   * @param base64 The PDF, as base64.
   * @returns Returns a promise resolving once it was asked to open.
   */
  public async openPdf(base64: string): Promise<void> {
    try {
      await this.bridge?.invoke<void>(ApiClientChannel.OpenPdf, base64);
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not open a PDF response', error);
    }
  }

  /**
   * Lists the cookies a collection's jar keeps.
   * @param jar The jar's name.
   * @returns Returns a promise resolving the cookies; none outside Electron or when asking fails.
   */
  public async cookies(jar: string): Promise<readonly ApiCookie[]> {
    try {
      return (await this.bridge?.invoke<readonly ApiCookie[]>(ApiClientChannel.Cookies, jar)) ?? [];
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not list the cookies', error);
      return [];
    }
  }

  /**
   * Forgets every cookie a collection's jar keeps.
   * @param jar The jar's name.
   * @returns Returns a promise resolving once forgotten.
   */
  public async clearCookies(jar: string): Promise<void> {
    try {
      await this.bridge?.invoke<void>(ApiClientChannel.ClearCookies, jar);
    } catch (error: unknown) {
      this.log.error('api-explorer.http', 'Could not clear the cookies', error);
    }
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
