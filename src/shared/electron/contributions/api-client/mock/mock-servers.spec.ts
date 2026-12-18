import { ClientRequest, request as httpRequest, IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiRequest } from '@shared/api/api-client-types';
import {
  ApiMockRoute,
  ApiMockServer,
  mockPathOf,
  mockRouteMatches,
  mockRoutesOf,
  sanitizeMockRoutes,
} from '@shared/api/api-mocks';
import { ApiMockServers } from './mock-servers';

/**
 * What a request to a mock server got back.
 */
interface Answer {
  /**
   * Gets the status.
   */
  readonly status: number;

  /**
   * Gets the headers.
   */
  readonly headers: IncomingMessage['headers'];

  /**
   * Gets the body.
   */
  readonly body: string;
}

/**
 * Sends a request to a mock server.
 * @param url The server's address.
 * @param method The method.
 * @param path The path.
 * @param host The Host header, when not the server's own.
 * @returns Returns a promise resolving the answer.
 */
function ask(url: string, method: string, path: string, host?: string): Promise<Answer> {
  return new Promise<Answer>((resolve: (answer: Answer) => void, reject: (e: Error) => void) => {
    const request: ClientRequest = httpRequest(
      `${url}${path}`,
      { method, ...(host === undefined ? {} : { headers: { host } }) },
      (response: IncomingMessage): void => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer): void => void chunks.push(chunk));
        response.on('end', (): void =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

/**
 * Makes a request with one example.
 * @param url Its address.
 * @param body Its example's body.
 * @param extra Anything else it has.
 * @returns Returns the request.
 */
function withExample(url: string, body: string, extra: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id: url,
    parentId: 'c',
    name: `Example for ${url}`,
    method: 'GET',
    url,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
    examples: [
      {
        id: 'x',
        name: 'Saved',
        savedAt: 0,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json', 'content-length': '999' },
        body,
      },
    ],
    ...extra,
  };
}

describe('mock routes', () => {
  it('mockPathOf_dropsTheServerAndQuery_andMatchesVariablePartsToAnything', () => {
    expect(mockPathOf('{{base}}/users/{{id}}?full=1')).toBe('/users/*');
    expect(mockPathOf('https://api.test:8443/v1/orders/:orderId/items/{item}')).toBe(
      '/v1/orders/*/items/*',
    );
    expect(mockPathOf('')).toBe('/');
  });

  it('mockRoutesOf_takesEachRequestsFirstExample_theMoreParticularFirst', () => {
    const routes: readonly ApiMockRoute[] = mockRoutesOf([
      withExample('{{base}}/users/{{id}}', '{"id": 1}'),
      withExample('{{base}}/users/me', '{"me": true}'),
      withExample('{{base}}/none', '', { examples: [] }),
      withExample('wss://live', 'x', { kind: 'websocket' }),
    ]);

    expect(routes.map((route: ApiMockRoute): string => route.path)).toEqual([
      '/users/me',
      '/users/*',
    ]);
    expect(mockRouteMatches(routes[1], 'get', '/users/42')).toBe(true);
    expect(mockRouteMatches(routes[1], 'POST', '/users/42')).toBe(false);
    expect(mockRouteMatches(routes[1], 'GET', '/users/42/more')).toBe(false);
  });

  it('sanitizeMockRoutes_refusesWhatIsntARoute_andDropsHeadersAboutTheWire', () => {
    expect(sanitizeMockRoutes('nope')).toBeUndefined();
    expect(sanitizeMockRoutes([{ method: 'GET', path: 'no-slash' }])).toBeUndefined();
    const [route] = sanitizeMockRoutes(
      mockRoutesOf([withExample('/a', 'b')]).map((item: ApiMockRoute) => ({
        ...item,
        headers: { ...item.headers, 'x-bad': 'a\r\nb', 'Transfer-Encoding': 'chunked' },
      })),
    )!;
    expect(route.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('mockPathOf_ofALongAdversarialAddress_isQuick', () => {
    const started: number = performance.now();
    mockPathOf(`a${'://'.repeat(50_000)}${'{{'.repeat(50_000)}`);
    mockPathOf(`https://${'a'.repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('ApiMockServers', () => {
  const servers: ApiMockServers = new ApiMockServers((): (() => void) => (): void => undefined);
  let started: ApiMockServer | undefined;

  afterEach(async () => {
    if (started !== undefined) {
      await servers.stop(started.id);
      started = undefined;
    }
  });

  it('answers on 127.0.0.1 with the example that matches, and a 404 that says what was asked', async () => {
    started = await servers.start(
      mockRoutesOf([
        withExample('{{base}}/users/{{id}}', '{"id": 1}'),
        withExample('{{base}}/users/me', '{"me": true}'),
      ]),
      null,
    );
    expect(started.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const me: Answer = await ask(started.url, 'GET', '/users/me');
    expect(me.status).toBe(200);
    expect(me.body).toBe('{"me": true}');
    expect(me.headers['content-type']).toBe('application/json');
    expect(me.headers['x-studio-mock']).toBe('Example%20for%20%7B%7Bbase%7D%7D%2Fusers%2Fme');

    expect((await ask(started.url, 'GET', '/users/7?x=1')).body).toBe('{"id": 1}');
    const missing: Answer = await ask(started.url, 'DELETE', '/users/7');
    expect(missing.status).toBe(404);
    expect(missing.body).toContain('No example for DELETE /users/7');
  });

  it('refuses a request that names another host, as a rebound name would', async () => {
    started = await servers.start(mockRoutesOf([withExample('/a', 'secret')]), null);

    const answer: Answer = await ask(started.url, 'GET', '/a', 'evil.test');

    expect(answer.status).toBe(403);
    expect(answer.body).not.toContain('secret');
  });

  it('sends every answer as from nowhere, and no CORS header unless started for browsers (SHOULD 5)', async () => {
    const corsy: ApiRequest = withExample('/page', '<script>alert(1)</script>', {
      examples: [
        {
          id: 'x',
          name: 'Page',
          savedAt: 0,
          status: 200,
          statusText: 'OK',
          headers: {
            'content-type': 'text/html',
            'access-control-allow-origin': '*',
            'access-control-allow-credentials': 'true',
            'Content-Security-Policy': 'default-src *',
          },
          body: '<script>alert(1)</script>',
        },
      ],
    });
    started = await servers.start(mockRoutesOf([corsy]), null);

    const plain: Answer = await ask(started.url, 'GET', '/page');
    expect(plain.headers['x-content-type-options']).toBe('nosniff');
    expect(plain.headers['content-security-policy']).toBe('sandbox');
    expect(plain.headers['access-control-allow-origin']).toBeUndefined();
    expect(plain.headers['access-control-allow-credentials']).toBeUndefined();

    await servers.stop(started.id);
    started = await servers.start(mockRoutesOf([corsy]), null, true);
    const forBrowsers: Answer = await ask(started.url, 'GET', '/page');
    expect(forBrowsers.headers['access-control-allow-origin']).toBe('*');
    expect(forBrowsers.headers['access-control-allow-credentials']).toBeUndefined();
    expect(forBrowsers.headers['content-security-policy']).toBe('sandbox');
  });

  it('stops answering once stopped', async () => {
    const server: ApiMockServer = await servers.start([], null);

    expect(await servers.stop(server.id)).toBe(true);
    await expect(ask(server.url, 'GET', '/')).rejects.toThrow();
    expect(await servers.stop(server.id)).toBe(false);
  });
});
