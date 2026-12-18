import { randomUUID } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import {
  ApiMockRoute,
  ApiMockServer,
  mockRouteMatches,
  sanitizeMockRoutes,
} from '@shared/api/api-mocks';
import type { ContributionContext } from '../../main-contribution';

/**
 * The only address a mock server listens on: this computer, never the network.
 */
export const MOCK_HOST: string = '127.0.0.1';

/**
 * The most mock servers that run at once.
 */
const MAX_MOCK_SERVERS: number = 20;

/**
 * Calls back once when a window goes, returning a function that stops listening.
 */
export type WhenWindowGoes = (window: WebContents, gone: () => void) => () => void;

/**
 * One mock server running, and what stops it.
 */
interface RunningMock {
  /**
   * Gets the server.
   */
  readonly server: Server;

  /**
   * Gets what stops listening for its window going.
   */
  readonly unwatch: () => void;
}

/**
 * Determines whether a request's Host header names the mock server itself. A page in a browser can
 * point a name of its own at 127.0.0.1 and send there (DNS rebinding); its requests carry that name,
 * so they are refused, and a page can never read the examples.
 * @param host The Host header.
 * @param port The server's port.
 * @returns Returns true when it names the server.
 */
export function isOwnHost(host: string | undefined, port: number): boolean {
  return host === `${MOCK_HOST}:${port}` || host === `localhost:${port}`;
}

/**
 * Headers the mock server sets itself, so an example's own are dropped.
 */
const OWN_HEADERS: ReadonlySet<string> = new Set<string>([
  'content-security-policy',
  'x-content-type-options',
  'x-studio-mock',
]);

/**
 * Picks the headers of an example a mock server answers with: never one it sets itself, never
 * `Access-Control-Allow-Credentials`, and the other CORS headers only when the server was started
 * to let pages in a browser read its answers.
 * @param headers The example's headers.
 * @param cors Whether CORS headers are kept.
 * @returns Returns the headers.
 */
export function mockHeaders(
  headers: Readonly<Record<string, string>>,
  cors: boolean,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower: string = name.toLowerCase();
    if (
      OWN_HEADERS.has(lower) ||
      lower === 'access-control-allow-credentials' ||
      (!cors && lower.startsWith('access-control-'))
    ) {
      continue;
    }
    kept[name] = value;
  }
  return kept;
}

/**
 * Answers one request from the routes: the first that matches its method and path, or a 404 that
 * says what was asked for.
 * @param routes The routes.
 * @param port The server's port.
 * @param request The request.
 * @param response The response.
 * @param cors Whether the examples' CORS headers are sent, so a page in a browser can read them.
 */
export function answerMock(
  routes: readonly ApiMockRoute[],
  port: number,
  request: IncomingMessage,
  response: ServerResponse,
  cors: boolean = false,
): void {
  // The body isn't read: nothing a mock answers depends on it.
  request.resume();
  if (!isOwnHost(request.headers.host, port)) {
    response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('This mock server answers only on its own address.\n');
    return;
  }
  const method: string = request.method ?? 'GET';
  const path: string = (request.url ?? '/').split('?')[0];
  const route: ApiMockRoute | undefined = routes.find((candidate: ApiMockRoute): boolean =>
    mockRouteMatches(candidate, method, path),
  );
  if (route === undefined) {
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    response.end(`${JSON.stringify({ error: `No example for ${method} ${path}` })}\n`);
    return;
  }
  const body: Buffer =
    route.bodyBase64 === undefined
      ? Buffer.from(route.body, 'utf8')
      : Buffer.from(route.bodyBase64, 'base64');
  try {
    response.writeHead(route.status, {
      ...mockHeaders(route.headers, cors),
      'content-length': String(body.byteLength),
      'x-studio-mock': encodeURIComponent(route.name),
      // An example's body is whatever the API sent — HTML included — so a browser is told not to
      // guess its type, and to treat it as from nowhere: no script runs, nothing is shared.
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox',
    });
  } catch {
    // A header Node won't send: the body alone, rather than nothing.
    response.writeHead(route.status, { 'content-length': String(body.byteLength) });
  }
  response.end(method === 'HEAD' ? undefined : body);
}

/**
 * The API Explorer's mock servers (#1675): each serves a collection's saved examples on
 * `127.0.0.1`, on a port the system picks, until the window that started it stops it, closes or
 * reloads. Nothing is served to the network, and a request naming another host is refused.
 */
export class ApiMockServers {
  /**
   * Holds the servers running, by id.
   */
  private readonly running: Map<string, RunningMock> = new Map<string, RunningMock>();

  /**
   * Initializes a new instance of the {@link ApiMockServers} class.
   * @param whenGone Calls back when a window goes, so its servers stop with it.
   */
  public constructor(private readonly whenGone: WhenWindowGoes) {}

  /**
   * Wires the channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.MockStart,
      async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiMockServer> => {
        const routes: readonly ApiMockRoute[] | undefined = sanitizeMockRoutes(args[0]);
        if (routes === undefined) {
          throw new Error('Not a mock server’s routes');
        }
        const cors: boolean = args[1] === true;
        const started: ApiMockServer = await this.start(routes, event.sender, cors);
        context.log.info('Started a mock server', {
          url: started.url,
          routes: routes.length,
          cors,
        });
        return started;
      },
    );
    context.handle(
      ApiClientChannel.MockStop,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        const id: unknown = args[0];
        if (typeof id === 'string' && (await this.stop(id))) {
          context.log.info('Stopped a mock server', { id });
        }
      },
    );
  }

  /**
   * Starts a mock server.
   * @param routes Its routes.
   * @param owner The window that started it, whose going stops it.
   * @param cors Whether the examples' CORS headers are sent; off unless the user asked.
   * @returns Returns a promise resolving the server.
   */
  public async start(
    routes: readonly ApiMockRoute[],
    owner: WebContents | null,
    cors: boolean = false,
  ): Promise<ApiMockServer> {
    if (this.running.size >= MAX_MOCK_SERVERS) {
      throw new Error('Too many mock servers are running');
    }
    let port: number = 0;
    const server: Server = createServer((request: IncomingMessage, response: ServerResponse) =>
      answerMock(routes, port, request, response, cors),
    );
    await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
      server.once('error', reject);
      server.listen(0, MOCK_HOST, (): void => {
        server.off('error', reject);
        resolve();
      });
    });
    port = (server.address() as AddressInfo).port;
    const id: string = randomUUID();
    const unwatch: () => void =
      owner === null ? (): void => undefined : this.whenGone(owner, (): void => void this.stop(id));
    this.running.set(id, { server, unwatch });
    return { id, url: `http://${MOCK_HOST}:${port}`, routes: routes.length };
  }

  /**
   * Stops a mock server.
   * @param id Its id.
   * @returns Returns a promise resolving true when there was one to stop.
   */
  public async stop(id: string): Promise<boolean> {
    const running: RunningMock | undefined = this.running.get(id);
    if (running === undefined) {
      return false;
    }
    this.running.delete(id);
    running.unwatch();
    running.server.closeAllConnections();
    await new Promise<void>((resolve: () => void): void => {
      running.server.close((): void => resolve());
    });
    return true;
  }

  /**
   * Stops every mock server, as the application quits.
   */
  public dispose(): void {
    for (const id of [...this.running.keys()]) {
      void this.stop(id);
    }
  }
}
