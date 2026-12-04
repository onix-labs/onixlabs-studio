import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  ApiDocument,
  ApiFolder,
  ApiGraphql,
  ApiRequest,
  ApiSavedMessage,
  HTTP_METHODS,
  HttpMethod,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
} from './api-client-types';
import { sanitizeCollectionProxy } from './api-proxy';
import { sanitizeCollectionTls } from './api-tls';

/**
 * Reads a collection or folder, keeping a collection's TLS and proxy only in the shape this build
 * writes. A collection file can come from anyone, so what it says of certificate files and proxies is
 * cleaned rather than trusted.
 * @param folder The folder as read.
 * @returns Returns the folder.
 */
function migrateFolder(folder: ApiFolder): ApiFolder {
  const { tls, proxy, ...rest } = folder;
  const root: boolean = folder.parentId === null;
  const cleaned: ApiFolder['tls'] = root ? sanitizeCollectionTls(tls) : undefined;
  const route: ApiFolder['proxy'] = root ? sanitizeCollectionProxy(proxy) : undefined;
  return {
    ...rest,
    ...(cleaned === undefined ? {} : { tls: cleaned }),
    ...(route === undefined ? {} : { proxy: route }),
  };
}

/**
 * Reads a GraphQL operation, keeping it only when each of its parts is text.
 * @param value The operation as read.
 * @returns Returns the operation, or undefined when it isn't one.
 */
function migrateGraphql(value: unknown): ApiGraphql | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { query, variables, operationName } = value as Record<string, unknown>;
  if (typeof query !== 'string') {
    return undefined;
  }
  return {
    query,
    variables: typeof variables === 'string' ? variables : '',
    operationName: typeof operationName === 'string' ? operationName : '',
  };
}

/**
 * Reads a WebSocket request's saved messages, dropping any that aren't one.
 * @param value The messages as read.
 * @returns Returns the messages, or undefined when there were none to read.
 */
function migrateMessages(value: unknown): readonly ApiSavedMessage[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((entry: unknown): entry is ApiSavedMessage => {
    if (typeof entry !== 'object' || entry === null) {
      return false;
    }
    const { id, name, format, text } = entry as Record<string, unknown>;
    return (
      typeof id === 'string' &&
      typeof name === 'string' &&
      (format === 'text' || format === 'json' || format === 'binary') &&
      typeof text === 'string'
    );
  });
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
 * Reads a request, dropping a certificate check, redirect limit or HTTP/2 switch that is not one, and
 * a GraphQL operation or saved messages that are malformed. A kind is kept whenever it is text, even
 * one this build doesn't know, so a request from a newer build survives being opened and saved here.
 * @param request The request as read.
 * @returns Returns the request.
 */
function migrateRequest(request: ApiRequest): ApiRequest {
  const { verifyTls, maxRedirects, allowHttp2, kind, graphql, messages, ...rest } = request;
  const limit: boolean =
    typeof maxRedirects === 'number' &&
    Number.isInteger(maxRedirects) &&
    maxRedirects >= MIN_REDIRECT_LIMIT &&
    maxRedirects <= MAX_REDIRECT_LIMIT;
  const operation: ApiGraphql | undefined = migrateGraphql(graphql);
  const saved: readonly ApiSavedMessage[] | undefined = migrateMessages(messages);
  return {
    ...rest,
    method: migrateMethod(request),
    // Read as text rather than as a kind this build knows: a newer build's must be kept as it is.
    ...(typeof kind === 'string' && (kind as string) !== '' ? { kind } : {}),
    ...(operation === undefined ? {} : { graphql: operation }),
    ...(saved === undefined ? {} : { messages: saved }),
    ...(typeof verifyTls === 'boolean' ? { verifyTls } : {}),
    ...(limit ? { maxRedirects } : {}),
    ...(typeof allowHttp2 === 'boolean' ? { allowHttp2 } : {}),
  };
}

/**
 * Brings a document this build can read up to the version it writes.
 *
 * Version 1 is read unchanged: version 2 only added fields, all optional — a collection's TLS and
 * proxy, and a request's certificate check, redirect limit and HTTP/2 switch. A request's kind, its
 * GraphQL operation and its saved messages (#1673) are optional fields too, and need no version of
 * their own: an older build reads such a request as plain HTTP and keeps them. A document newer than
 * this build is not passed here; the caller leaves it to the text editor, which is what an older
 * build does with a version 2 file.
 * @param document A document of this build's version or older, its shape already checked.
 * @returns Returns the document at {@link API_DOCUMENT_VERSION}.
 */
export function migrateApiDocument(document: ApiDocument): ApiDocument {
  return {
    kind: API_DOCUMENT_KIND,
    version: API_DOCUMENT_VERSION,
    folders: document.folders.map(migrateFolder),
    requests: document.requests.map(migrateRequest),
    environments: document.environments,
    activeEnvironmentId: document.activeEnvironmentId,
  };
}
