import { inject, Service } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Bridge } from '@shared/api/bridge';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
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
}
