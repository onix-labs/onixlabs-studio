import { request as httpRequest, type IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  CALLBACK_PATH,
  listenForRedirect,
  LoopbackRedirect,
  OAuth2FlowError,
} from './oauth2-loopback';

/**
 * Asks a loopback server something, as a browser would.
 * @param url The address.
 * @param host The Host header, or undefined for the address's own.
 * @returns Returns a promise resolving the status, or the error when nothing answered.
 */
function visit(url: string, host?: string): Promise<number | Error> {
  return new Promise<number | Error>((resolve: (value: number | Error) => void): void => {
    const target: URL = new URL(url);
    const outgoing: ReturnType<typeof httpRequest> = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        headers: host === undefined ? {} : { host },
        agent: false,
      },
      (response: IncomingMessage): void => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    outgoing.on('error', (error: Error): void => resolve(error));
    outgoing.end();
  });
}

/**
 * Starts a loopback server for a test.
 * @param signal Abandons it; one of its own by default.
 * @param timeoutMs How long it waits.
 * @returns Returns a promise resolving the redirect.
 */
async function listen(
  signal: AbortSignal = new AbortController().signal,
  timeoutMs: number = 5_000,
): Promise<LoopbackRedirect> {
  const redirect: LoopbackRedirect = await listenForRedirect('the-state', { timeoutMs, signal });
  redirect.code.catch((): void => undefined);
  return redirect;
}

describe('listenForRedirect', () => {
  it('listenForRedirect_listensOnTheLoopbackAddressAlone', async () => {
    const redirect: LoopbackRedirect = await listen();

    expect(new URL(redirect.redirectUri).hostname).toBe('127.0.0.1');
    await visit(`${redirect.redirectUri}?state=the-state&code=c`);
  });

  it('listenForRedirect_givesTheCode_andThenStopsListening', async () => {
    const redirect: LoopbackRedirect = await listen();

    const status: number | Error = await visit(`${redirect.redirectUri}?state=the-state&code=abc`);
    const code: string = await redirect.code;
    const after: number | Error = await visit(`${redirect.redirectUri}?state=the-state&code=abc`);

    expect([status, code, after instanceof Error]).toEqual([200, 'abc', true]);
  });

  it('listenForRedirect_anotherPath_isNotFound_andDoesNotCount', async () => {
    const redirect: LoopbackRedirect = await listen();
    const base: URL = new URL(redirect.redirectUri);

    const favicon: number | Error = await visit(`${base.origin}/favicon.ico`);
    await visit(`${redirect.redirectUri}?state=the-state&code=later`);

    expect([favicon, await redirect.code]).toEqual([404, 'later']);
  });

  it('listenForRedirect_anotherHost_isNotFound', async () => {
    const redirect: LoopbackRedirect = await listen();

    const status: number | Error = await visit(
      `${redirect.redirectUri}?state=the-state&code=abc`,
      'evil.test',
    );
    await visit(`${redirect.redirectUri}?state=the-state&code=abc`);

    expect(status).toBe(404);
  });

  it('listenForRedirect_aWrongState_isRefused_andTheFlowGoesOnWaiting', async () => {
    const redirect: LoopbackRedirect = await listen();

    const forged: number | Error = await visit(`${redirect.redirectUri}?state=forged&code=evil`);
    const missing: number | Error = await visit(`${redirect.redirectUri}?code=evil`);
    const real: number | Error = await visit(`${redirect.redirectUri}?state=the-state&code=real`);

    expect([forged, missing, real, await redirect.code]).toEqual([400, 400, 200, 'real']);
  });

  it('listenForRedirect_aRefusal_failsTheFlowWithTheServersWords', async () => {
    const redirect: LoopbackRedirect = await listen();

    await visit(
      `${redirect.redirectUri}?state=the-state&error=access_denied&error_description=No%20thanks`,
    );

    await expect(redirect.code).rejects.toThrow('refused: access_denied (No thanks)');
  });

  it('listenForRedirect_afterItsTime_givesUp', async () => {
    const redirect: LoopbackRedirect = await listen(undefined, 50);

    await expect(redirect.code).rejects.toBeInstanceOf(OAuth2FlowError);
  });

  it('listenForRedirect_whenAbandoned_givesUpAndStopsListening', async () => {
    const controller: AbortController = new AbortController();
    const redirect: LoopbackRedirect = await listen(controller.signal);

    controller.abort();

    await expect(redirect.code).rejects.toThrow('Cancelled.');
    expect((await visit(redirect.redirectUri)) instanceof Error).toBe(true);
  });

  it('listenForRedirect_callbackPath_isTheOneTheRedirectNames', async () => {
    const redirect: LoopbackRedirect = await listen();

    expect(new URL(redirect.redirectUri).pathname).toBe(CALLBACK_PATH);
    await visit(`${redirect.redirectUri}?state=the-state&code=c`);
  });
});
