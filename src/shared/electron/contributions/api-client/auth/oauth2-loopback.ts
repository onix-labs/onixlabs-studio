import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sameState } from './oauth2-pkce';

/**
 * The loopback redirect of an OAuth 2.0 authorisation code flow (RFC 8252 §7.3): a server on
 * 127.0.0.1, on a port the system picks, that waits for the browser to bring the code back once.
 */

/**
 * The path the browser is sent back to.
 */
export const CALLBACK_PATH: string = '/callback';

/**
 * How long the browser has to bring the code back before the flow gives up: two minutes.
 */
export const LOOPBACK_TIMEOUT_MS: number = 2 * 60 * 1000;

/**
 * Represents a failed or abandoned authorisation, in words fit to show the user.
 */
export class OAuth2FlowError extends Error {
  /**
   * Initializes a new instance of the {@link OAuth2FlowError} class.
   * @param message Why the flow failed.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'OAuth2FlowError';
  }
}

/**
 * Describes a loopback server waiting for its redirect.
 */
export interface LoopbackRedirect {
  /**
   * Gets the address the authorisation server sends the browser back to.
   */
  readonly redirectUri: string;

  /**
   * Gets the code, once the browser brings it back.
   * @throws {@link OAuth2FlowError} When the server refused, the state didn't match, the time ran out
   * or the flow was cancelled.
   */
  readonly code: Promise<string>;
}

/**
 * The page the browser is shown once it is back, whatever came of it: plain, with nothing it may load.
 * @param ok Whether the code came back.
 * @returns Returns the page.
 */
function page(ok: boolean): string {
  const text: string = ok
    ? 'Signed in. You can close this tab and go back to ONIXLabs Studio.'
    : "Studio didn't get a token. You can close this tab and try again in ONIXLabs Studio.";
  return `<!doctype html><html><head><meta charset="utf-8"><title>ONIXLabs Studio</title></head><body><p>${text}</p></body></html>`;
}

/**
 * Starts a loopback server for one redirect. It listens on 127.0.0.1 alone, takes the first request
 * to {@link CALLBACK_PATH} and closes, whatever that request said; a request for anything else is
 * answered 404 and doesn't count. It also closes when the time runs out or the signal aborts. The code
 * is never logged here or anywhere it is passed.
 * @param state The `state` the redirect must carry back.
 * @param options How long to wait, and what abandons the wait.
 * @returns Returns a promise resolving the redirect once the server is listening.
 */
export async function listenForRedirect(
  state: string,
  options: { readonly timeoutMs: number; readonly signal: AbortSignal },
): Promise<LoopbackRedirect> {
  options.signal.throwIfAborted();
  const server: Server = createServer();
  await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', (): void => {
      server.off('error', reject);
      resolve();
    });
  });
  const port: number = (server.address() as AddressInfo).port;
  const authority: string = `127.0.0.1:${port}`;
  const code: Promise<string> = new Promise<string>(
    (resolve: (code: string) => void, reject: (error: Error) => void): void => {
      const finish: (outcome: string | Error) => void = (outcome: string | Error): void => {
        clearTimeout(timer);
        options.signal.removeEventListener('abort', onAbort);
        server.close();
        server.closeAllConnections();
        if (outcome instanceof Error) {
          reject(outcome);
        } else {
          resolve(outcome);
        }
      };
      const onAbort: () => void = (): void => {
        finish(new OAuth2FlowError('Cancelled.'));
      };
      const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
        finish(
          new OAuth2FlowError(
            "The browser didn't come back from signing in within two minutes. Try again.",
          ),
        );
      }, options.timeoutMs);
      options.signal.addEventListener('abort', onAbort, { once: true });
      server.on('request', (request: IncomingMessage, response: ServerResponse): void => {
        const url: URL = new URL(request.url ?? '/', `http://${authority}`);
        // Only the browser's request to this server: a page elsewhere that reaches 127.0.0.1 by
        // another name (DNS rebinding) sends another Host.
        if (
          request.method !== 'GET' ||
          url.pathname !== CALLBACK_PATH ||
          request.headers.host !== authority
        ) {
          response.writeHead(404, { 'content-type': 'text/plain' }).end();
          return;
        }
        const outcome: string | Error = redirectOutcome(url.searchParams, state);
        response
          .writeHead(typeof outcome === 'string' ? 200 : 400, {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': "default-src 'none'",
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
          })
          .end(page(typeof outcome === 'string'));
        finish(outcome);
      });
    },
  );
  return { redirectUri: `http://${authority}${CALLBACK_PATH}`, code };
}

/**
 * Reads what the redirect brought: the code, when the state is the one sent and the server didn't
 * refuse.
 * @param params The redirect's query.
 * @param state The state sent.
 * @returns Returns the code, or why there is none.
 */
function redirectOutcome(params: URLSearchParams, state: string): string | OAuth2FlowError {
  if (!sameState(state, params.get('state'))) {
    return new OAuth2FlowError(
      "The sign-in didn't come back from the flow Studio started (its state didn't match), so it was ignored.",
    );
  }
  const error: string | null = params.get('error');
  if (error !== null) {
    const description: string = (params.get('error_description') ?? '').slice(0, 300);
    return new OAuth2FlowError(
      `The authorisation server refused: ${error.slice(0, 100)}${description === '' ? '' : ` (${description})`}.`,
    );
  }
  const code: string | null = params.get('code');
  return code === null || code === ''
    ? new OAuth2FlowError('The authorisation server sent no code back.')
    : code;
}
