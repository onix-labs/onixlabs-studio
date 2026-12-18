/**
 * The shared contract of the API Explorer's mock servers (#1675): a collection's saved examples
 * served on this computer, so an app can be built against an API before it exists, or while it is
 * down. The renderer turns the collection's requests into routes; the main process serves them on
 * `127.0.0.1` alone, and checks every route it is given.
 */

import type { ApiExample } from './api-client-bytes';
import type { ApiRequest } from './api-client-types';

/**
 * One answer a mock server gives: a method and a path, and the example it answers with.
 */
export interface ApiMockRoute {
  /**
   * Gets the method it answers, upper-case.
   */
  readonly method: string;

  /**
   * Gets the path it answers, its parts separated by `/`; a part that is `*` matches any one part.
   */
  readonly path: string;

  /**
   * Gets the name of the request it comes from, sent back in the `x-studio-mock` header.
   */
  readonly name: string;

  /**
   * Gets the status it answers with.
   */
  readonly status: number;

  /**
   * Gets the headers it answers with.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body as text, or empty when it is in {@link bodyBase64}.
   */
  readonly body: string;

  /**
   * Gets the body as base64 when it isn't text, or undefined.
   */
  readonly bodyBase64?: string;
}

/**
 * A mock server running.
 */
export interface ApiMockServer {
  /**
   * Gets the server's identifier, which stops it.
   */
  readonly id: string;

  /**
   * Gets the address it answers on: always `http://127.0.0.1:` and its port.
   */
  readonly url: string;

  /**
   * Gets how many routes it answers.
   */
  readonly routes: number;
}

/**
 * The most routes one mock server answers.
 */
export const MAX_MOCK_ROUTES: number = 2000;

/**
 * The most a route's body may hold, in characters.
 */
export const MAX_MOCK_BODY_CHARS: number = 8 * 1024 * 1024;

/**
 * The longest path a route may have.
 */
const MAX_MOCK_PATH_LENGTH: number = 2048;

/**
 * The most headers a route may answer with.
 */
const MAX_MOCK_HEADERS: number = 100;

/**
 * Headers an example kept that describe how its body travelled rather than what it is: the mock
 * server sends the body as it is, so they would be wrong.
 */
const DROPPED_HEADERS: ReadonlySet<string> = new Set<string>([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
  'set-cookie',
]);

/**
 * What a header's name may be: an HTTP token.
 */
const HEADER_NAME: RegExp = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * Reads the path a request's address is sent to, so a route can match it whatever server it is
 * served from: the scheme and host go, as does a leading `{{variable}}` standing for them, and the
 * query and fragment; and each part that is a variable — `{{id}}`, `:id` or `{id}` — matches any.
 * @param url The address as written.
 * @returns Returns the path, starting with `/`.
 */
export function mockPathOf(url: string): string {
  let rest: string = url.trim();
  const cut: number = rest.search(/[?#]/);
  if (cut >= 0) {
    rest = rest.slice(0, cut);
  }
  // A scheme and host; or a variable standing for them, which an address starts with only then.
  const scheme: RegExpExecArray | null = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(rest);
  if (scheme !== null) {
    rest = rest.slice(scheme[0].length);
  } else if (rest.startsWith('{{')) {
    const end: number = rest.indexOf('}}');
    rest = end < 0 ? '' : rest.slice(end + 2);
  }
  const parts: readonly string[] = rest
    .split('/')
    .filter((part: string): boolean => part !== '')
    .map((part: string): string => (isVariablePart(part) ? '*' : part));
  return `/${parts.join('/')}`;
}

/**
 * Determines whether a part of a path is a variable: `{{id}}`, `:id` or `{id}`.
 * @param part The part.
 * @returns Returns true when it is.
 */
function isVariablePart(part: string): boolean {
  return (
    (part.startsWith('{{') && part.endsWith('}}')) ||
    (part.startsWith('{') && part.endsWith('}')) ||
    (part.startsWith(':') && part.length > 1)
  );
}

/**
 * Makes the routes of a collection's requests: one for each request with an example, answering with
 * its first. A request that isn't plain HTTP — a WebSocket, a gRPC call — has nothing to mock.
 * @param requests The collection's requests.
 * @returns Returns the routes, the more particular first, so `/users/me` is matched before
 * `/users/*`.
 */
export function mockRoutesOf(requests: readonly ApiRequest[]): readonly ApiMockRoute[] {
  const routes: ApiMockRoute[] = [];
  for (const request of requests) {
    const example: ApiExample | undefined = request.examples?.[0];
    if (example === undefined || request.kind === 'websocket' || request.kind === 'grpc') {
      continue;
    }
    routes.push({
      method: request.kind === 'graphql' ? 'POST' : request.method,
      path: mockPathOf(request.url),
      name: request.name,
      status: example.status,
      headers: example.headers,
      body: example.body,
      ...(example.bodyBase64 === undefined ? {} : { bodyBase64: example.bodyBase64 }),
    });
  }
  return routes
    .map((route: ApiMockRoute, index: number): [ApiMockRoute, number] => [route, index])
    .sort(
      (a: [ApiMockRoute, number], b: [ApiMockRoute, number]): number =>
        wildcards(a[0].path) - wildcards(b[0].path) || a[1] - b[1],
    )
    .map((entry: [ApiMockRoute, number]): ApiMockRoute => entry[0]);
}

/**
 * Counts the parts of a path that match anything.
 * @param path The path.
 * @returns Returns the count.
 */
function wildcards(path: string): number {
  return path.split('/').filter((part: string): boolean => part === '*').length;
}

/**
 * Determines whether a route answers a request's method and path.
 * @param route The route.
 * @param method The request's method.
 * @param path The request's path, without its query.
 * @returns Returns true when it does.
 */
export function mockRouteMatches(route: ApiMockRoute, method: string, path: string): boolean {
  if (route.method !== method.toUpperCase()) {
    return false;
  }
  const want: readonly string[] = route.path
    .split('/')
    .filter((part: string): boolean => part !== '');
  const got: readonly string[] = path.split('/').filter((part: string): boolean => part !== '');
  return (
    want.length === got.length &&
    want.every((part: string, index: number): boolean => part === '*' || part === got[index])
  );
}

/**
 * Reads the routes the renderer sent, which is untrusted: only well-formed routes, within the
 * limits, are kept, and an example's headers lose those that describe how its body travelled.
 * @param value What was sent.
 * @returns Returns the routes, or undefined when it isn't a list of them.
 */
export function sanitizeMockRoutes(value: unknown): readonly ApiMockRoute[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_MOCK_ROUTES) {
    return undefined;
  }
  const routes: ApiMockRoute[] = [];
  for (const item of value as readonly unknown[]) {
    const route: ApiMockRoute | undefined = sanitizeRoute(item);
    if (route === undefined) {
      return undefined;
    }
    routes.push(route);
  }
  return routes;
}

/**
 * Reads one route.
 * @param item What was sent.
 * @returns Returns the route, or undefined when it isn't one.
 */
function sanitizeRoute(item: unknown): ApiMockRoute | undefined {
  if (typeof item !== 'object' || item === null) {
    return undefined;
  }
  const route: Partial<Record<keyof ApiMockRoute, unknown>> = item;
  const { method, path, name, status, headers, body, bodyBase64 } = route;
  if (
    typeof method !== 'string' ||
    !HEADER_NAME.test(method) ||
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.length > MAX_MOCK_PATH_LENGTH ||
    typeof name !== 'string' ||
    typeof status !== 'number' ||
    !Number.isInteger(status) ||
    status < 200 ||
    status > 599 ||
    typeof body !== 'string' ||
    body.length > MAX_MOCK_BODY_CHARS ||
    (bodyBase64 !== undefined &&
      (typeof bodyBase64 !== 'string' || bodyBase64.length > MAX_MOCK_BODY_CHARS)) ||
    typeof headers !== 'object' ||
    headers === null
  ) {
    return undefined;
  }
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers).slice(0, MAX_MOCK_HEADERS)) {
    if (
      HEADER_NAME.test(key) &&
      key !== '__proto__' &&
      !DROPPED_HEADERS.has(key.toLowerCase()) &&
      typeof value === 'string' &&
      !/[\r\n]/.test(value)
    ) {
      kept[key] = value;
    }
  }
  return {
    method: method.toUpperCase(),
    path,
    name: name.slice(0, 200),
    status,
    headers: kept,
    body,
    ...(typeof bodyBase64 === 'string' ? { bodyBase64 } : {}),
  };
}
