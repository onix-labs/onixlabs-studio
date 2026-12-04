import { inject, Service } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Bridge } from '@shared/api/bridge';
import type { ApiOAuth2Outcome, ApiOAuth2Status, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import { ApiDotenv } from '@shared/api/api-dotenv';
import type { ApiImportOutcome } from '@shared/api/api-import-types';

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
}
