import {
  API_DOCUMENT_KIND,
  apiDocumentVersion,
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiGraphql,
  ApiGrpc,
  ApiRequest,
  ApiSavedMessage,
  ApiSoap,
  HttpAuth,
  HttpBody,
  HttpField,
  HTTP_METHODS,
  HttpMethod,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
} from './api-client-types';
import {
  OAUTH1_SIGNATURE_METHODS,
  OAUTH2_GRANTS,
  type OAuth1SignatureMethod,
  type OAuth2Grant,
} from './api-auth-types';
import { sanitizeProtoFiles } from './api-grpc-types';
import { sanitizeCollectionProxy } from './api-proxy';
import { AUTH_SECRET_FIELDS, fillAuthSecrets, isDocumentId } from './api-secrets';
import { ApiAssertion, sanitizeAssertions, sanitizeScript } from './api-scripts';
import { sanitizeTags } from './api-runs';
import { sanitizeCollectionTls } from './api-tls';
import { ApiExample, HttpFilePart, sanitizeExamples, sanitizeFileParts } from './api-client-bytes';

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
 * Reads a gRPC request's call, keeping it only when it says where its services are described. Its
 * `.proto` files are kept only as absolute paths to `.proto` files: a collection file can come from
 * anyone, and the engine reads what it names.
 * @param value The call as read.
 * @returns Returns the call, or undefined when it isn't one.
 */
function migrateGrpc(value: unknown): ApiGrpc | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { source, protoFiles, service, method, message } = value as Record<string, unknown>;
  if (source !== 'proto' && source !== 'reflection') {
    return undefined;
  }
  return {
    source,
    protoFiles: sanitizeProtoFiles(protoFiles),
    service: typeof service === 'string' ? service : '',
    method: typeof method === 'string' ? method : '',
    message: typeof message === 'string' ? message : '',
  };
}

/**
 * Reads a SOAP request's version and action, keeping them only when the version is one.
 * @param value The SOAP part as read.
 * @returns Returns it, or undefined when it isn't one.
 */
function migrateSoap(value: unknown): ApiSoap | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { version, action, wsdl } = value as Record<string, unknown>;
  if (version !== '1.1' && version !== '1.2') {
    return undefined;
  }
  return {
    version,
    action: typeof action === 'string' ? action : '',
    ...(typeof wsdl === 'string' && wsdl !== '' ? { wsdl } : {}),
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
  const auth: HttpAuth | undefined = sanitizeAuth(value) ?? unknownAuth(value);
  return auth === undefined ? {} : { auth };
}

/**
 * Keeps an auth of a scheme this build doesn't know — a newer build's — whole, so saving here doesn't
 * lose it, as a request's is kept. It is never sent: an auth this build can't apply is sent as none.
 * @param value The auth as read.
 * @returns Returns it, or undefined when it isn't an object naming a scheme.
 */
function unknownAuth(value: unknown): HttpAuth | undefined {
  return typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['kind'] === 'string'
    ? (value as HttpAuth)
    : undefined;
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
    .map((row: Record<string, unknown>): HttpField => {
      const { secret, ...rest } = row as unknown as HttpField;
      return {
        ...rest,
        id: typeof row['id'] === 'string' ? row['id'] : crypto.randomUUID(),
        enabled: row['enabled'] !== false,
        // A secret's value is never taken from a file: one that says otherwise was written by hand,
        // and taking it would let a file put a value into the keychain under any document's id.
        ...(secret === true ? { secret: true, value: '' } : {}),
      };
    });
}

/**
 * Cleans the secrets an auth read from a file names: only fields its scheme allows, and their values
 * emptied, since a secret's value is never taken from a file.
 * @param auth The auth.
 * @returns Returns the auth.
 */
export function sanitizeAuthSecrets(auth: HttpAuth): HttpAuth {
  const named: unknown = (auth as { secrets?: unknown }).secrets;
  const rest: HttpAuth = { ...auth };
  delete (rest as { secrets?: unknown }).secrets;
  const allowed: readonly string[] = AUTH_SECRET_FIELDS[auth.kind] ?? [];
  const secrets: readonly string[] = Array.isArray(named)
    ? allowed.filter((field: string): boolean => named.includes(field))
    : [];
  return secrets.length === 0
    ? rest
    : fillAuthSecrets({ ...rest, secrets }, (): undefined => undefined);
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
  const known: HttpAuth | undefined = knownAuth(auth);
  return known === undefined
    ? undefined
    : sanitizeAuthSecrets({ ...known, secrets: auth['secrets'] } as HttpAuth);
}

/**
 * Reads the fields of an auth scheme this build knows.
 * @param auth The auth as read.
 * @returns Returns the auth, without its secrets, or undefined when it is not one.
 */
function knownAuth(auth: Readonly<Record<string, unknown>>): HttpAuth | undefined {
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
      return sanitizeSigningAuth(auth, text);
  }
}

/**
 * Cleans an auth of one of the schemes the main process applies (#1668): every text field text, and
 * every choice one this build offers.
 * @param auth The auth as read.
 * @param text Reads a text field, or an empty string when it isn't text.
 * @returns Returns the auth, or undefined when it is not one of those schemes.
 */
function sanitizeSigningAuth(
  auth: Readonly<Record<string, unknown>>,
  text: (key: string) => string,
): HttpAuth | undefined {
  switch (auth['kind']) {
    case 'oauth2':
      return {
        kind: 'oauth2',
        grant:
          OAUTH2_GRANTS.find((grant: OAuth2Grant): boolean => grant === auth['grant']) ??
          'client-credentials',
        authUrl: text('authUrl'),
        tokenUrl: text('tokenUrl'),
        clientId: text('clientId'),
        clientSecret: text('clientSecret'),
        scope: text('scope'),
        username: text('username'),
        password: text('password'),
        // PKCE unless the file says plainly not: it costs a public client nothing.
        pkce: auth['pkce'] !== false,
        clientAuth: auth['clientAuth'] === 'body' ? 'body' : 'basic',
      };
    case 'digest':
      return { kind: 'digest', username: text('username'), password: text('password') };
    case 'aws-sigv4':
      return {
        kind: 'aws-sigv4',
        accessKeyId: text('accessKeyId'),
        secretAccessKey: text('secretAccessKey'),
        sessionToken: text('sessionToken'),
        region: text('region'),
        service: text('service'),
        unsignedPayload: auth['unsignedPayload'] === true,
      };
    case 'oauth1':
      return {
        kind: 'oauth1',
        signatureMethod:
          OAUTH1_SIGNATURE_METHODS.find(
            (method: OAuth1SignatureMethod): boolean => method === auth['signatureMethod'],
          ) ?? 'HMAC-SHA1',
        consumerKey: text('consumerKey'),
        consumerSecret: text('consumerSecret'),
        token: text('token'),
        tokenSecret: text('tokenSecret'),
        realm: text('realm'),
      };
    default:
      return undefined;
  }
}

/**
 * Reads an environment, keeping the environment it builds on only when it is named by an identifier.
 * Whether that one exists, or builds back on this one, is the resolver's to cope with. Its variables
 * are cleaned as every scope's are, so a secret's value is never taken from the file.
 * @param environment The environment as read.
 * @returns Returns the environment.
 */
function migrateEnvironment(environment: ApiEnvironment): ApiEnvironment {
  const { baseId, variables, ...rest } = environment;
  const cleaned: ApiEnvironment = { ...rest, variables: sanitizeFields(variables) ?? [] };
  return typeof baseId === 'string' && baseId !== '' && baseId !== environment.id
    ? { ...cleaned, baseId }
    : cleaned;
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
 * assertion list or script that is not one, a method that is not one, and a GraphQL operation, gRPC call, SOAP part or
 * saved messages that are malformed, and cleaning its auth. A kind is kept whenever it is text, even
 * one this build doesn't
 * know, so a request from a newer build survives being opened and saved here.
 * @param request The request as read.
 * @returns Returns the request.
 */
function migrateRequest(request: ApiRequest): ApiRequest {
  const {
    verifyTls,
    maxRedirects,
    allowHttp2,
    variables,
    kind,
    graphql,
    messages,
    grpc,
    soap,
    assertions,
    preRequestScript,
    postResponseScript,
    auth,
    examples,
    body,
    tags,
    ...rest
  } = request;
  const limit: boolean =
    typeof maxRedirects === 'number' &&
    Number.isInteger(maxRedirects) &&
    maxRedirects >= MIN_REDIRECT_LIMIT &&
    maxRedirects <= MAX_REDIRECT_LIMIT;
  const operation: ApiGraphql | undefined = migrateGraphql(graphql);
  const saved: readonly ApiSavedMessage[] | undefined = migrateMessages(messages);
  const keptExamples: readonly ApiExample[] | undefined = sanitizeExamples(examples);
  const call: ApiGrpc | undefined = migrateGrpc(grpc);
  const soapPart: ApiSoap | undefined = migrateSoap(soap);
  const kept: readonly string[] | undefined = sanitizeTags(tags);
  return {
    ...rest,
    body: migrateBody(body),
    ...(keptExamples === undefined ? {} : { examples: keptExamples }),
    method: migrateMethod(request),
    // A scheme this build knows is cleaned; one from a newer build is kept as it is, so saving here
    // doesn't lose it.
    // A scheme from a newer build loses only the secret marks this build can't check.
    auth:
      sanitizeAuth(auth) ??
      (typeof auth === 'object' && auth !== null ? sanitizeAuthSecrets(auth) : auth),
    // Read as text rather than as a kind this build knows: a newer build's must be kept as it is.
    ...(typeof kind === 'string' && (kind as string) !== '' ? { kind } : {}),
    ...(operation === undefined ? {} : { graphql: operation }),
    ...(saved === undefined ? {} : { messages: saved }),
    ...(call === undefined ? {} : { grpc: call }),
    ...(soapPart === undefined ? {} : { soap: soapPart }),
    ...(typeof verifyTls === 'boolean' ? { verifyTls } : {}),
    ...(limit ? { maxRedirects } : {}),
    ...(typeof allowHttp2 === 'boolean' ? { allowHttp2 } : {}),
    ...optionalFields('variables', variables),
    ...optionalTests({ assertions, preRequestScript, postResponseScript }),
    // A collection run picks requests by these (#1670).
    ...(kept === undefined || kept.length === 0 ? {} : { tags: kept }),
  };
}

/**
 * Reads a request's body, keeping its file parts and its file (#1672) only when they are what they
 * claim to be. A path is only ever text here: whether the file is sent is the main process's to
 * decide, and only for a file the user chose.
 * @param body The body as read.
 * @returns Returns the body.
 */
function migrateBody(body: HttpBody): HttpBody {
  if (typeof body !== 'object' || body === null) {
    return body;
  }
  const { files, file, ...rest } = body;
  const parts: readonly HttpFilePart[] | undefined = sanitizeFileParts(files);
  return {
    ...rest,
    ...(parts === undefined ? {} : { files: parts }),
    ...(typeof file === 'string' && file !== '' ? { file } : {}),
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
 * Reads a document's own identifier, giving one to a document that has none (a file from before
 * #1665) or one that isn't an identifier.
 * @param id The identifier as read.
 * @returns Returns the identifier.
 */
function documentId(id: unknown): string {
  return isDocumentId(id) ? id : crypto.randomUUID();
}

/**
 * Brings a document this build can read up to the version it writes.
 *
 * Version 1 is read unchanged: version 2 only added fields, all optional — a collection's TLS and
 * proxy, and a request's certificate check, redirect limit and HTTP/2 switch. The variable scopes of
 * #1667 are optional fields too, cleaned here because a file can come from anyone. So are a
 * request's kind, its GraphQL operation and its saved messages (#1673), which need no version of
 * their own: an older build reads such a request as plain HTTP and keeps them, and its assertions
 * and scripts (#1669). A document newer
 * than this build is not passed here; the caller leaves it to the text editor, which is what an
 * older build does with a version 2 file. A document with no identifier of its own is given one, which
 * its secrets are kept under once it is saved.
 * @param document A document of this build's version or older, its shape already checked.
 * @returns Returns the document at the version it is written as (see {@link apiDocumentVersion}).
 */
export function migrateApiDocument(document: ApiDocument): ApiDocument {
  const folders: readonly ApiFolder[] = document.folders.map(migrateFolder);
  return {
    kind: API_DOCUMENT_KIND,
    version: apiDocumentVersion(folders),
    id: documentId(document.id),
    folders,
    requests: document.requests.map(migrateRequest),
    environments: document.environments.map(migrateEnvironment),
    activeEnvironmentId: document.activeEnvironmentId,
  };
}
