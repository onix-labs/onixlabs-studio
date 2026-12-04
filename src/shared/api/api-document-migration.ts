import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpField,
  HTTP_METHODS,
  HttpMethod,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
} from './api-client-types';
import { sanitizeCollectionProxy } from './api-proxy';
import { ApiAssertion, sanitizeAssertions, sanitizeScript } from './api-scripts';
import { sanitizeCollectionTls } from './api-tls';

/**
 * Reads a collection or folder, keeping a collection's TLS and proxy only in the shape this build
 * writes, and its variables, headers and auth only when they are what they claim to be. A collection
 * file can come from anyone, so what it says of certificate files and proxies is cleaned rather than
 * trusted.
 * @param folder The folder as read.
 * @returns Returns the folder.
 */
function migrateFolder(folder: ApiFolder): ApiFolder {
  const { tls, proxy, variables, headers, auth, ...rest } = folder;
  const root: boolean = folder.parentId === null;
  const cleaned: ApiFolder['tls'] = root ? sanitizeCollectionTls(tls) : undefined;
  const route: ApiFolder['proxy'] = root ? sanitizeCollectionProxy(proxy) : undefined;
  return {
    ...rest,
    ...(cleaned === undefined ? {} : { tls: cleaned }),
    ...(route === undefined ? {} : { proxy: route }),
    ...optionalFields('variables', variables),
    ...optionalFields('headers', headers),
    ...optionalAuth(auth),
  };
}

/**
 * Keeps a list of name/value rows a file gave, or nothing when it gave none or something else.
 * @param key The field the list is kept under.
 * @param value The list as read.
 * @returns Returns an object holding the cleaned list under the key, or an empty object.
 */
function optionalFields<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, readonly HttpField[]>> {
  const fields: readonly HttpField[] | undefined = sanitizeFields(value);
  return fields === undefined
    ? {}
    : ({ [key]: fields } as Partial<Record<K, readonly HttpField[]>>);
}

/**
 * Keeps an auth a file gave a folder, or nothing when it gave none or something that is not one.
 * @param value The auth as read.
 * @returns Returns an object holding the auth, or an empty object.
 */
function optionalAuth(value: unknown): { readonly auth?: HttpAuth } {
  const auth: HttpAuth | undefined = sanitizeAuth(value);
  return auth === undefined ? {} : { auth };
}

/**
 * Cleans a list of name/value rows read from a file: a row whose name or value isn't text is dropped,
 * and one with no identifier is given one, so the editor can track it.
 * @param value The list as read.
 * @returns Returns the rows, or undefined when the value is not a list.
 */
export function sanitizeFields(value: unknown): readonly HttpField[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .filter(
      (row: unknown): row is Record<string, unknown> =>
        typeof row === 'object' &&
        row !== null &&
        typeof (row as Record<string, unknown>)['name'] === 'string' &&
        typeof (row as Record<string, unknown>)['value'] === 'string',
    )
    .map((row: Record<string, unknown>): HttpField => ({
      ...(row as unknown as HttpField),
      id: typeof row['id'] === 'string' ? row['id'] : crypto.randomUUID(),
      enabled: row['enabled'] !== false,
    }));
}

/**
 * Cleans an auth read from a file, keeping it only when it is a scheme this build knows with every
 * field it needs.
 * @param value The auth as read.
 * @returns Returns the auth, or undefined when it is not one.
 */
export function sanitizeAuth(value: unknown): HttpAuth | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const auth: Record<string, unknown> = value as Record<string, unknown>;
  const text: (key: string) => string = (key: string): string =>
    typeof auth[key] === 'string' ? auth[key] : '';
  switch (auth['kind']) {
    case 'none':
      return { kind: 'none' };
    case 'inherit':
      return { kind: 'inherit' };
    case 'bearer':
      return { kind: 'bearer', token: text('token') };
    case 'basic':
      return { kind: 'basic', username: text('username'), password: text('password') };
    case 'api-key':
      return {
        kind: 'api-key',
        key: text('key'),
        value: text('value'),
        in: auth['in'] === 'query' ? 'query' : 'header',
      };
    default:
      return undefined;
  }
}

/**
 * Reads an environment, keeping the environment it builds on only when it is named by an identifier.
 * Whether that one exists, or builds back on this one, is the resolver's to cope with.
 * @param environment The environment as read.
 * @returns Returns the environment.
 */
function migrateEnvironment(environment: ApiEnvironment): ApiEnvironment {
  const { baseId, ...rest } = environment;
  return typeof baseId === 'string' && baseId !== '' && baseId !== environment.id
    ? { ...rest, baseId }
    : rest;
}

/**
 * Reads a request's method. A method that is not one the API Explorer sends — and a collection file
 * can say anything, `GET $(…)` included, which would end up in a command pasted into a terminal — is
 * read as GET, the request that changes nothing, which the user sees in the method picker. The rest
 * of the file still opens: refusing all of it for one bad field would lose the user's work.
 * @param request The request as read.
 * @returns Returns the method.
 */
function migrateMethod(request: ApiRequest): HttpMethod {
  const written: unknown = request.method;
  const method: string = typeof written === 'string' ? written.trim().toUpperCase() : '';
  return (HTTP_METHODS as readonly string[]).includes(method) ? (method as HttpMethod) : 'GET';
}

/**
 * Reads a request, dropping a certificate check, redirect limit, HTTP/2 switch, variable list,
 * assertion list or script that is not one, and a method that is not one.
 * @param request The request as read.
 * @returns Returns the request.
 */
function migrateRequest(request: ApiRequest): ApiRequest {
  const {
    verifyTls,
    maxRedirects,
    allowHttp2,
    variables,
    assertions,
    preRequestScript,
    postResponseScript,
    ...rest
  } = request;
  const limit: boolean =
    typeof maxRedirects === 'number' &&
    Number.isInteger(maxRedirects) &&
    maxRedirects >= MIN_REDIRECT_LIMIT &&
    maxRedirects <= MAX_REDIRECT_LIMIT;
  return {
    ...rest,
    method: migrateMethod(request),
    ...(typeof verifyTls === 'boolean' ? { verifyTls } : {}),
    ...(limit ? { maxRedirects } : {}),
    ...(typeof allowHttp2 === 'boolean' ? { allowHttp2 } : {}),
    ...optionalFields('variables', variables),
    ...optionalTests({ assertions, preRequestScript, postResponseScript }),
  };
}

/**
 * Keeps a request's assertions and scripts when they are what they claim to be (#1669).
 * @param tests The assertions and scripts as read.
 * @returns Returns an object holding the ones kept.
 */
function optionalTests(tests: {
  readonly assertions: unknown;
  readonly preRequestScript: unknown;
  readonly postResponseScript: unknown;
}): Pick<ApiRequest, 'assertions' | 'preRequestScript' | 'postResponseScript'> {
  const assertions: readonly ApiAssertion[] | undefined = sanitizeAssertions(
    tests.assertions,
    (): string => crypto.randomUUID(),
  );
  const pre: string | undefined = sanitizeScript(tests.preRequestScript);
  const post: string | undefined = sanitizeScript(tests.postResponseScript);
  return {
    ...(assertions === undefined || assertions.length === 0 ? {} : { assertions }),
    ...(pre === undefined || pre === '' ? {} : { preRequestScript: pre }),
    ...(post === undefined || post === '' ? {} : { postResponseScript: post }),
  };
}

/**
 * Brings a document this build can read up to the version it writes.
 *
 * Version 1 is read unchanged: version 2 only added fields, all optional — a collection's TLS and
 * proxy, and a request's certificate check, redirect limit and HTTP/2 switch. The variable scopes of
 * #1667, and a request's assertions and scripts (#1669), are optional fields too, cleaned here because
 * a file can come from anyone. A document newer
 * than this build is not passed here; the caller leaves it to the text editor, which is what an
 * older build does with a version 2 file.
 * @param document A document of this build's version or older, its shape already checked.
 * @returns Returns the document at {@link API_DOCUMENT_VERSION}.
 */
export function migrateApiDocument(document: ApiDocument): ApiDocument {
  return {
    kind: API_DOCUMENT_KIND,
    version: API_DOCUMENT_VERSION,
    folders: document.folders.map(migrateFolder),
    requests: document.requests.map(migrateRequest),
    environments: document.environments.map(migrateEnvironment),
    activeEnvironmentId: document.activeEnvironmentId,
  };
}
