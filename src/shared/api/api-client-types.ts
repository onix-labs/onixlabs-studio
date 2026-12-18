/**
 * The domain types of the API Explorer, shared by the renderer view and the main-process request
 * engine. A saved request is data, not behaviour: the renderer edits it, persists it, and hands a
 * fully-resolved copy to main, which performs it and hands back a result. Nothing here depends on
 * Angular or on Electron, so both halves compile against the same shapes.
 */

import type {
  HttpAwsSigV4Auth,
  HttpDigestAuth,
  HttpOAuth1Auth,
  HttpOAuth2Auth,
  ResolvedSigning,
} from './api-auth-types';
import type { ApiAssertion, ApiTestReport } from './api-scripts';
import type {
  ApiExample,
  ApiHeaderLine,
  ApiTimelineHop,
  HttpFilePart,
  ResolvedUpload,
} from './api-client-bytes';
import type { ApiCookie } from './api-cookies';
import { isCollectionRootName } from './api-collections';

/**
 * The HTTP methods the API Explorer can send. Deliberately the common set rather than every method
 * IANA lists — an arbitrary method is a request-settings concern, not a first-class picker entry.
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

/**
 * Every {@link HttpMethod}, in the order the method picker offers them: the safe read first, then the
 * writes in the order they are most often reached for.
 */
export const HTTP_METHODS: readonly HttpMethod[] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
];

/**
 * Names whose certificates are accepted without being verified.
 */
export type ApiSelfSignedPolicy = 'never' | 'localhost' | 'always';

/**
 * How a client certificate is stored: a PEM certificate with its key in a second file, or one PKCS#12
 * (PFX) file holding both.
 */
export type ApiCertificateFormat = 'pem' | 'pfx';

/**
 * A client certificate presented to the servers it names, for mutual TLS. Only where the files are is
 * kept: never their contents, and never a passphrase, which the main process keeps in the system's
 * secure storage under the file that needs it.
 */
export interface ApiClientCertificate {
  /**
   * Gets the stable identifier of the entry, so an editor can track it across edits.
   */
  readonly id: string;

  /**
   * Gets the host it is presented to: a name, an address, `*.example.com` for the names under a
   * domain, or `*` for every host.
   */
  readonly host: string;

  /**
   * Gets the port it is presented on, or undefined for any.
   */
  readonly port?: number;

  /**
   * Gets how the certificate is stored.
   */
  readonly format: ApiCertificateFormat;

  /**
   * Gets the absolute path of the PEM certificate, or of the PFX file.
   */
  readonly certPath: string;

  /**
   * Gets the absolute path of the PEM private key; empty for a PFX file, which holds its own.
   */
  readonly keyPath: string;
}

/**
 * The host pattern a file is allowed for when it is trusted as an authority rather than shown to a
 * server as a client certificate.
 */
export const AS_AUTHORITY: string = '';

/**
 * One way a collection may use a file on this machine: a certificate or key shown to the hosts a
 * pattern covers, or ({@link AS_AUTHORITY}) an authority trusted. An allow is remembered for the pair,
 * so a collection that pairs an allowed key with another host pattern is asked about again.
 */
export interface ApiFileUse {
  /**
   * Gets the absolute path of the file.
   */
  readonly path: string;

  /**
   * Gets the host pattern it is shown to, normalised, or {@link AS_AUTHORITY}.
   */
  readonly host: string;

  /**
   * Gets the port it is shown on, or undefined for any.
   */
  readonly port?: number;
}

/**
 * The fewest redirects a request can be told to follow; not following them is a switch of its own.
 */
export const MIN_REDIRECT_LIMIT: number = 1;

/**
 * The most redirects a request can be told to follow.
 */
export const MAX_REDIRECT_LIMIT: number = 50;

/**
 * A collection's own TLS: client certificates tried before the ones in Settings, and certificate
 * authorities trusted as well as the ones in Settings.
 */
export interface ApiCollectionTls {
  /**
   * Gets the collection's client certificates.
   */
  readonly clientCertificates: readonly ApiClientCertificate[];

  /**
   * Gets the absolute paths of the PEM files of the authorities the collection trusts.
   */
  readonly caPaths: readonly string[];
}

/**
 * The TLS a send carries to the engine: every client certificate that might apply, in the order they
 * are tried, and the extra authorities to trust. Which certificate is presented is decided per hop,
 * since a redirect can lead to another host.
 */
export interface ResolvedTls {
  /**
   * Gets the client certificates, the first matching a hop's host and port being presented.
   */
  readonly clientCertificates: readonly ApiClientCertificate[];

  /**
   * Gets the absolute paths of the PEM files of the authorities trusted besides Node's own.
   */
  readonly caPaths: readonly string[];

  /**
   * Gets the absolute paths of the authorities an HTTPS proxy's certificate is checked against
   * besides Node's own: Settings' alone, never a collection's, or undefined for none. A collection
   * file must not be able to vouch for a proxy the user's password is sent to.
   */
  readonly proxyCaPaths?: readonly string[];
}

/**
 * Describes how a request reaches its server: directly, as the system says, or through an address of
 * the user's with a list of hosts that go directly anyway.
 */
export interface ApiProxy {
  /**
   * Gets which of those it is.
   */
  readonly mode: 'none' | 'system' | 'custom';

  /**
   * Gets the Custom proxy: `host:port` for an HTTP proxy, or a URL whose scheme says which kind it is
   * (`http://`, `https://`, `socks5://`, `socks5h://`).
   */
  readonly address: string;

  /**
   * Gets the hosts that bypass the Custom proxy.
   */
  readonly bypass: string;

  /**
   * Gets the username the Custom proxy is signed in to with, or undefined for none. Its password is
   * kept by the main process in the system's secure storage, never here.
   */
  readonly username?: string;
}

/**
 * How a collection's requests reach their servers, when the collection says: directly, or through a
 * proxy of its own. A collection that says nothing goes the way Settings says.
 */
export type ApiCollectionProxy =
  | { readonly mode: 'none' }
  | {
      readonly mode: 'custom';
      readonly address: string;
      readonly bypass: string;
      readonly username?: string;
    };

/**
 * One editable name/value row — a query parameter, a header, or a form field. Rows carry their own
 * enabled flag so a user can keep a parameter around without sending it, exactly as the tick boxes in
 * the reference tools do; a disabled row is dropped when the request is resolved.
 */
export interface HttpField {
  /**
   * Gets the stable identifier of the row, so the editor can track rows across edits.
   */
  readonly id: string;

  /**
   * Gets the field's name. An empty name marks the trailing placeholder row, which is never sent.
   */
  readonly name: string;

  /**
   * Gets the field's value, before variable substitution.
   */
  readonly value: string;

  /**
   * Gets whether the row is sent. Defaults to true for a row the user has typed into.
   */
  readonly enabled: boolean;

  /**
   * Gets a value indicating whether a variable's value is a secret, kept in this computer's keychain
   * rather than in the file, or undefined for a plain row. A secret row's value is always empty here:
   * the file records only that it is a secret.
   */
  readonly secret?: boolean;
}

/**
 * How a request carries its body. `none` is the absence of a body (the default for a GET); `json`,
 * `text` and `xml` are raw text with a matching content type; `form` is `multipart/form-data` and
 * `urlencoded` is `application/x-www-form-urlencoded`, both built from {@link HttpBody.fields} (and a
 * form's {@link HttpBody.files}); `binary` is one file's bytes, {@link HttpBody.file} (#1672).
 */
export type HttpBodyKind = 'none' | 'json' | 'text' | 'xml' | 'form' | 'urlencoded' | 'binary';

/**
 * A request's body: its kind, the raw text for the text kinds, and the fields for the form kinds.
 * Both are kept across a kind change, so switching from JSON to form and back does not discard what
 * was typed.
 */
export interface HttpBody {
  /**
   * Gets how the body is carried.
   */
  readonly kind: HttpBodyKind;

  /**
   * Gets the raw body text, used by the `json`, `text` and `xml` kinds.
   */
  readonly text: string;

  /**
   * Gets the form fields, used by the `form` and `urlencoded` kinds.
   */
  readonly fields: readonly HttpField[];

  /**
   * Gets a `form` body's file parts, sent after its fields, or undefined for none (#1672).
   */
  readonly files?: readonly HttpFilePart[];

  /**
   * Gets the absolute path of the file a `binary` body sends, or undefined until one is chosen.
   */
  readonly file?: string;
}

/**
 * How a request authenticates. Modelled as a discriminated union so the editor renders only the
 * inputs a scheme actually needs, and so a scheme added later is a new member rather than a widening
 * of an options bag.
 *
 * `inherit` takes the auth of the nearest folder or collection above that has one of its own, so a
 * token is set once on the collection rather than on every request. With none above, it is `none`.
 *
 * Bearer, basic and API key are written into the request's headers or query once. OAuth 2.0, Digest,
 * AWS Signature Version 4 and OAuth 1.0a (#1668) are carried to the main process as a
 * {@link ResolvedHttpRequest.signing}, which gets the token or signs the request there.
 */
export type HttpAuth = (
  | { readonly kind: 'none' }
  | { readonly kind: 'inherit' }
  | { readonly kind: 'bearer'; readonly token: string }
  | { readonly kind: 'basic'; readonly username: string; readonly password: string }
  | {
      readonly kind: 'api-key';
      readonly key: string;
      readonly value: string;
      readonly in: 'header' | 'query';
    }
  | HttpOAuth2Auth
  | HttpDigestAuth
  | HttpAwsSigV4Auth
  | HttpOAuth1Auth
) &
  HttpAuthSecrets;

/**
 * Defines which of an auth's fields are secrets, kept in this computer's keychain rather than in the
 * file. Every scheme carries it the same way, so a scheme added later (OAuth 2's client secret, say)
 * only has to name its secret fields in `AUTH_SECRET_FIELDS` (`api-secrets.ts`).
 */
export interface HttpAuthSecrets {
  /**
   * Gets the names of the fields whose values are secrets, or undefined for none. A secret field's
   * value is always empty here.
   */
  readonly secrets?: readonly string[];
}

/**
 * What a saved request is: an ordinary HTTP call, a GraphQL operation (sent as an HTTP POST), a
 * server-sent event stream, a WebSocket, a gRPC call, or a SOAP operation (sent as an HTTP POST of its
 * envelope). Absent in a file means `http`, which is all a request was before #1673; a build that
 * predates a kind reads such a request as plain HTTP and keeps the fields it doesn't know, so nothing
 * is lost by opening a newer collection in an older Studio.
 */
export type ApiRequestKind = 'http' | 'graphql' | 'sse' | 'websocket' | 'grpc' | 'soap';

/**
 * Every {@link ApiRequestKind}, in the order the kind picker offers them.
 */
export const API_REQUEST_KINDS: readonly ApiRequestKind[] = [
  'http',
  'graphql',
  'sse',
  'websocket',
  'grpc',
  'soap',
];

/**
 * Determines whether a value is a request kind this build knows.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isApiRequestKind(value: unknown): value is ApiRequestKind {
  return typeof value === 'string' && (API_REQUEST_KINDS as readonly string[]).includes(value);
}

/**
 * Reads what kind a request is: `http` when it says nothing, or the kind it names. A kind from a newer
 * build is returned as written, so the caller can refuse to send what it doesn't understand rather than
 * sending it as something else.
 * @param request The request.
 * @returns Returns the kind.
 */
export function requestKindOf(request: Pick<ApiRequest, 'kind'>): string {
  return request.kind ?? 'http';
}

/**
 * A GraphQL operation: the document, its variables as JSON text, and which operation in the document
 * to run. Each may hold `{{variables}}` from the environment, substituted when the request is sent.
 */
export interface ApiGraphql {
  /**
   * Gets the GraphQL document: one or more operations and fragments.
   */
  readonly query: string;

  /**
   * Gets the operation's variables as JSON text, or an empty string for none.
   */
  readonly variables: string;

  /**
   * Gets the name of the operation to run, or an empty string to let the server pick the only one.
   */
  readonly operationName: string;
}

/**
 * How a saved WebSocket message is written: plain text, JSON (sent as text), or binary written as
 * base64.
 */
export type ApiMessageFormat = 'text' | 'json' | 'binary';

/**
 * A message saved on a WebSocket request, so what is sent to a socket can be kept with it and sent
 * again.
 */
export interface ApiSavedMessage {
  /**
   * Gets the stable identifier of the message.
   */
  readonly id: string;

  /**
   * Gets the message's display name.
   */
  readonly name: string;

  /**
   * Gets how the message is written.
   */
  readonly format: ApiMessageFormat;

  /**
   * Gets the message as written: text or JSON, or the bytes as base64 for binary.
   */
  readonly text: string;
}

/**
 * Where a gRPC request learns its services from: `.proto` files on this computer, or the server's
 * reflection service.
 */
export type ApiGrpcSource = 'proto' | 'reflection';

/**
 * A gRPC call: where its services are described, which method it calls, and the message it sends, as
 * JSON. The message may hold `{{variables}}`, substituted when the call starts.
 */
export interface ApiGrpc {
  /**
   * Gets where the services are described.
   */
  readonly source: ApiGrpcSource;

  /**
   * Gets the absolute paths of the `.proto` files, used when {@link source} is `proto`. Their imports
   * are found beside them.
   */
  readonly protoFiles: readonly string[];

  /**
   * Gets the full name of the service, such as `helloworld.Greeter`, or an empty string for none yet.
   */
  readonly service: string;

  /**
   * Gets the name of the method, such as `SayHello`, or an empty string for none yet.
   */
  readonly method: string;

  /**
   * Gets the message sent, as JSON: the only one of a unary or server-streaming call, the first of a
   * client-streaming or bidirectional one.
   */
  readonly message: string;
}

/**
 * The versions of SOAP a request can be sent as. They differ in the envelope's namespace, the content
 * type, and where the action goes: a `SOAPAction` header for 1.1, the content type's `action`
 * parameter for 1.2.
 */
export type ApiSoapVersion = '1.1' | '1.2';

/**
 * A SOAP operation's version and action. The envelope is the request's body; the request is sent as
 * an HTTP POST of it.
 */
export interface ApiSoap {
  /**
   * Gets the SOAP version.
   */
  readonly version: ApiSoapVersion;

  /**
   * Gets the operation's action, or an empty string for none. May hold `{{variables}}`.
   */
  readonly action: string;

  /**
   * Gets where the WSDL was last read from, an address or a file's name, or undefined for none.
   */
  readonly wsdl?: string;
}

/**
 * A saved request as the user edits it — the unit the API Explorer stores, the well opens as a tab,
 * and the agent creates. Values may contain `{{variable}}` references; they are substituted from the
 * active environment when the request is resolved for sending, never in place.
 */
export interface ApiRequest {
  /**
   * Gets what kind of request this is, or undefined for `http`. A string this build doesn't know is
   * kept as it was read (see {@link requestKindOf}).
   */
  readonly kind?: ApiRequestKind;

  /**
   * Gets a GraphQL request's operation, or undefined for any other kind.
   */
  readonly graphql?: ApiGraphql;

  /**
   * Gets a WebSocket request's saved messages, or undefined for none.
   */
  readonly messages?: readonly ApiSavedMessage[];

  /**
   * Gets a gRPC request's service, method and message, or undefined for any other kind.
   */
  readonly grpc?: ApiGrpc;

  /**
   * Gets a SOAP request's version and action, or undefined for any other kind. Its envelope is the
   * request's {@link body}, as XML.
   */
  readonly soap?: ApiSoap;

  /**
   * Gets the stable identifier of the request. Also the dock panel id when it is open in the well.
   */
  readonly id: string;

  /**
   * Gets the identifier of the collection or folder the request belongs to.
   */
  readonly parentId: string;

  /**
   * Gets the display name of the request.
   */
  readonly name: string;

  /**
   * Gets the HTTP method.
   */
  readonly method: HttpMethod;

  /**
   * Gets the request URL, before variable substitution and before query parameters are applied.
   */
  readonly url: string;

  /**
   * Gets the query parameters.
   */
  readonly params: readonly HttpField[];

  /**
   * Gets the request headers.
   */
  readonly headers: readonly HttpField[];

  /**
   * Gets the request body.
   */
  readonly body: HttpBody;

  /**
   * Gets how the request authenticates.
   */
  readonly auth: HttpAuth;

  /**
   * Gets the request's own variables, which win over every scope but the runtime's, or undefined for
   * none.
   */
  readonly variables?: readonly HttpField[];

  /**
   * Gets a free-text description. The agent writes what an endpoint does here when it adds one, so
   * the explanation lives beside the request rather than only in the conversation.
   */
  readonly description: string;

  /**
   * Gets the tags a collection run can pick requests by (#1670), or undefined for none.
   */
  readonly tags?: readonly string[];

  /**
   * Gets this request's own timeout, in seconds (zero for none), or undefined for the setting's.
   */
  readonly timeoutSeconds?: number;

  /**
   * Gets whether this request follows redirects, or undefined for the setting's answer.
   */
  readonly followRedirects?: boolean;

  /**
   * Gets the most redirects this request follows, or undefined for the setting's.
   */
  readonly maxRedirects?: number;

  /**
   * Gets whether this request verifies the server's certificate, or undefined for what Accept
   * Self-Signed Certificates says.
   */
  readonly verifyTls?: boolean;

  /**
   * Gets whether this request may use HTTP/2 when an HTTPS server offers it, or undefined for what
   * Allow HTTP/2 says.
   */
  readonly allowHttp2?: boolean;

  /**
   * Gets the checks made of the response after each send, or undefined for none.
   */
  readonly assertions?: readonly ApiAssertion[];

  /**
   * Gets the script run before the request is sent, which may change it, or undefined for none.
   */
  readonly preRequestScript?: string;

  /**
   * Gets the script run after the response arrives, whose `test(…)` calls are the request's tests, or
   * undefined for none.
   */
  readonly postResponseScript?: string;

  /**
   * Gets the responses kept as examples of what the request returns, or undefined for none (#1672).
   */
  readonly examples?: readonly ApiExample[];
}

/**
 * A folder in the API Explorer tree. A collection is a folder with no parent, which is why one type
 * serves both: the tree is uniform, and a collection is simply a root.
 */
export interface ApiFolder {
  /**
   * Gets the stable identifier of the folder.
   */
  readonly id: string;

  /**
   * Gets the identifier of the parent folder, or null for a collection (a root).
   */
  readonly parentId: string | null;

  /**
   * Gets the display name of the folder.
   */
  readonly name: string;

  /**
   * Gets a collection's own TLS, or undefined for only what Settings says. Folders have none.
   */
  readonly tls?: ApiCollectionTls;

  /**
   * Gets how a collection's requests reach their servers, or undefined for what Settings says.
   * Folders have none.
   */
  readonly proxy?: ApiCollectionProxy;

  /**
   * Gets the variables of the collection or folder, seen by every request beneath it, or undefined for
   * none. A folder's win over the environment's; a collection's lose to it, so an environment can
   * override a collection's default.
   */
  readonly variables?: readonly HttpField[];

  /**
   * Gets the headers sent with every request beneath it, or undefined for none. A request's own header
   * of the same name wins, and a nearer folder's wins over a farther one's.
   */
  readonly headers?: readonly HttpField[];

  /**
   * Gets the auth a request beneath it that inherits its auth is sent with, or undefined (or
   * `inherit`) to pass the question up to the folder above.
   */
  readonly auth?: HttpAuth;
}

/**
 * A named set of variables — a base URL, a token, an account id — that requests reference as
 * `{{name}}`. Exactly one environment is active at a time, and the active one is what a send
 * resolves against.
 */
export interface ApiEnvironment {
  /**
   * Gets the stable identifier of the environment.
   */
  readonly id: string;

  /**
   * Gets the display name of the environment, shown in the explorer tree and the ribbon picker.
   */
  readonly name: string;

  /**
   * Gets the environment's variables.
   */
  readonly variables: readonly HttpField[];

  /**
   * Gets the identifier of the environment this one builds on, or undefined for none. A variable this
   * one doesn't define is looked for there, and then in the one that builds on, and so on.
   */
  readonly baseId?: string;
}

/**
 * The moniker every API document carries, so a file can be recognised as one before it is loaded.
 * A `*.api.json` whose moniker is absent or different is not this application's document and is left
 * to the text editor, rather than being read as one and silently mangled.
 */
export const API_DOCUMENT_KIND: string = 'onixlabs.studio.api';

/**
 * The file-name suffix an API document is saved under. It is a double extension on purpose: the
 * document is ordinary JSON — legible, diffable, and editable in the code editor — while the `.api`
 * part is what routes it to the API Explorer rather than to a text tab. A plain `.json` file is
 * untouched by this.
 */
export const API_DOCUMENT_SUFFIX: string = '.api.json';

/**
 * The saved form of an API Explorer document: the environments, the collections and the requests of
 * one API workspace, as they are written to disk.
 *
 * It is versioned from the outset so a later change to the request model can migrate rather than
 * discard what a user has saved, and it is deliberately the same shape the view holds in memory —
 * `folders` with a null `parentId` are the collections, the rest are folders within them.
 */
export interface ApiDocument {
  /**
   * Gets the moniker identifying this as an API Explorer document; always {@link API_DOCUMENT_KIND}.
   */
  readonly kind: string;

  /**
   * Gets the document's own identifier, which its secrets are kept in the keychain under, or
   * undefined in a file written before #1665 (the migration gives it one). It lives in the file rather
   * than being the file's path, so moving or renaming the file keeps its secrets.
   */
  readonly id?: string;

  /**
   * Gets the schema version of the document.
   */
  readonly version: number;

  /**
   * Gets the collections and the folders within them.
   */
  readonly folders: readonly ApiFolder[];

  /**
   * Gets the saved requests.
   */
  readonly requests: readonly ApiRequest[];

  /**
   * Gets the environments.
   */
  readonly environments: readonly ApiEnvironment[];

  /**
   * Gets the identifier of the active environment, or null when none is active.
   */
  readonly activeEnvironmentId: string | null;
}

/**
 * The schema version this application writes. Version 2 added a collection's TLS and a request's
 * certificate check and redirect limit, and a collection's proxy, all optional, so a version 1
 * document reads as it is.
 *
 * Variable scopes (#1667) — a collection's, a folder's and a request's variables, a folder's headers
 * and auth, an environment's base, and the `inherit` auth — are optional fields on objects that every
 * build keeps whole, so they did not need a new version: a build from before them opens the file,
 * keeps them through an edit and a save, and only doesn't use them.
 *
 * Secrets (#1665) — a row's `secret` flag and an auth's `secrets` list — are the same kind of field.
 * The document's `id` is new at the top level, which an older build drops when it saves: the file then
 * gets a new id when this build next opens it, and its secrets show as missing and are asked for again.
 *
 * Version 3 (#1668) is written only when a collection or folder sets an auth a version 2 build
 * doesn't know — OAuth 2.0, Digest, AWS Signature or OAuth 1.0a — because a version 2 build drops a
 * folder's auth it doesn't know when it saves. It leaves a version 3 file to the text editor instead.
 * Every other document is still written as version 2, so older builds keep opening it.
 */
export const API_DOCUMENT_VERSION: number = 3;

/**
 * The version of a document that needs nothing newer than version 2.
 */
const BASE_DOCUMENT_VERSION: number = 2;

/**
 * The auth schemes a version 2 build drops from a collection or folder.
 */
const VERSION_3_FOLDER_AUTHS: ReadonlySet<string> = new Set<string>([
  'oauth2',
  'digest',
  'aws-sigv4',
  'oauth1',
]);

/**
 * Works out the version a document is written as: the lowest that keeps everything it holds.
 * @param folders The document's collections and folders.
 * @returns Returns {@link API_DOCUMENT_VERSION} when a folder's auth needs it, else version 2.
 */
export function apiDocumentVersion(folders: readonly ApiFolder[]): number {
  return folders.some(
    (folder: ApiFolder): boolean =>
      folder.auth !== undefined && VERSION_3_FOLDER_AUTHS.has(folder.auth.kind),
  )
    ? API_DOCUMENT_VERSION
    : BASE_DOCUMENT_VERSION;
}

/**
 * Determines whether a file name is an API document by its name: a `*.api.json` file, or the
 * `opencollection.yml` of a document saved as an OpenCollection folder (#1675). Name-based, so
 * routing an opened file costs nothing: only a file that claims to be one is read and checked for
 * its moniker.
 * @param fileName The file name, or path, to test.
 * @returns Returns true when the name is an API document's.
 */
export function isApiDocumentName(fileName: string): boolean {
  return fileName.toLowerCase().endsWith(API_DOCUMENT_SUFFIX) || isCollectionRootName(fileName);
}

/**
 * A request resolved for sending: every `{{variable}}` substituted, every disabled row dropped, the
 * auth scheme folded into headers or query, and the body reduced to what goes on the wire. This — not
 * {@link ApiRequest} — is what crosses to the main process, so the engine performs exactly what it is
 * given and holds no opinion about variables, collections, or the tree.
 */
export interface ResolvedHttpRequest {
  /**
   * Gets the identifier correlating the send with its result and with a cancellation.
   */
  readonly id: string;

  /**
   * Gets the HTTP method to perform.
   */
  readonly method: HttpMethod;

  /**
   * Gets the fully-substituted absolute URL, query string included.
   */
  readonly url: string;

  /**
   * Gets the URL as it may be written to the log: secrets and send-time values left as their
   * `{{references}}`, or undefined when it is {@link url} itself.
   */
  readonly shownUrl?: string;

  /**
   * Gets the headers to send, as resolved name/value pairs.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body to send as text, or null when the request has no body.
   */
  readonly body: string | null;

  /**
   * Gets how long to wait, in milliseconds, before aborting the request.
   */
  readonly timeoutMs: number;

  /**
   * Gets whether redirects are followed. When false the redirect response itself is returned, which
   * is what a user debugging a redirect chain wants to see.
   */
  readonly followRedirects: boolean;

  /**
   * Gets the most bytes of response body read, or undefined for the engine's own limit.
   */
  readonly maxBodyBytes?: number;

  /**
   * Gets whose certificates are accepted without being verified, or undefined for nobody's.
   */
  readonly acceptSelfSigned?: ApiSelfSignedPolicy;

  /**
   * Gets how the request reaches its server, or undefined to go directly.
   */
  readonly proxy?: ApiProxy;

  /**
   * Gets the most redirects followed, or undefined for the engine's own limit.
   */
  readonly maxRedirects?: number;

  /**
   * Gets whether the server's certificate is verified whoever it is, or undefined for what
   * {@link acceptSelfSigned} says of its host.
   */
  readonly verifyTls?: boolean;

  /**
   * Gets the client certificates and extra authorities, or undefined for none.
   */
  readonly tls?: ResolvedTls;

  /**
   * Gets whether HTTP/2 is used when an HTTPS server offers it by ALPN, or undefined to allow it.
   */
  readonly allowHttp2?: boolean;

  /**
   * Gets whether a redirect is followed only to the origin it came from: true when the send carries
   * `.env` values or global variables, which were allowed for its host alone.
   */
  readonly sameOriginRedirects?: boolean;

  /**
   * Gets the auth the main process applies as the request goes — an OAuth 2.0 token it keeps, or a
   * Digest, AWS Signature Version 4 or OAuth 1.0a signature over exactly what is sent — or undefined
   * when the headers already carry it.
   */
  readonly signing?: ResolvedSigning;

  /**
   * Gets the body the main process builds from files the user chose, in place of {@link body}, or
   * undefined when the body is text (#1672).
   */
  readonly upload?: ResolvedUpload;

  /**
   * Gets the cookie jar the send takes cookies from and keeps them in — its document's and
   * collection's — or undefined to send no cookies but the request's own (#1672).
   */
  readonly cookieJar?: string;
}

/**
 * Where the time went in a completed request. The engine reports what it can observe around its own
 * call; a full DNS/TCP/TLS breakdown would need a lower-level client than `fetch` and is deliberately
 * not faked here.
 */
export interface HttpTimings {
  /**
   * Gets the milliseconds until the response head (status and headers) arrived.
   */
  readonly firstByteMs: number;

  /**
   * Gets the total milliseconds from send to the body being fully read.
   */
  readonly totalMs: number;
}

/**
 * The outcome of a send: either a response (however unsuccessful its status) or a failure to obtain
 * one. A 500 is a response; a refused connection, a bad host, a timeout, or a cancellation is an
 * {@link HttpFailure} — the distinction the user cares about and the one a status code cannot carry.
 */
export type HttpOutcome = HttpResponse | HttpFailure;

/**
 * A response that arrived, whatever its status.
 */
export interface HttpResponse {
  /**
   * Discriminates the successful outcome.
   */
  readonly kind: 'response';

  /**
   * Gets the identifier of the request this answers.
   */
  readonly id: string;

  /**
   * Gets the HTTP status code.
   */
  readonly status: number;

  /**
   * Gets the HTTP status text, where the server supplied one.
   */
  readonly statusText: string;

  /**
   * Gets the response headers, lower-cased by the platform.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the response body decoded as text, or an empty string for a body kept as bytes
   * ({@link bodyBase64}).
   */
  readonly body: string;

  /**
   * Gets a body that isn't text — an image, a PDF, an archive — as base64, or undefined for a text
   * body (#1672).
   */
  readonly bodyBase64?: string;

  /**
   * Gets the response's headers a line each, as the server sent them, or undefined in history kept
   * by builds that didn't record them.
   */
  readonly headerLines?: readonly ApiHeaderLine[];

  /**
   * Gets the cookies the response set, or undefined for none.
   */
  readonly cookies?: readonly ApiCookie[];

  /**
   * Gets each hop of the send as it went and was answered, redirects included, or undefined where it
   * isn't kept: it is shown, never kept across launches.
   */
  readonly timeline?: readonly ApiTimelineHop[];

  /**
   * Gets the body's size in bytes once decoded — what the body pane shows. History kept by builds
   * before #1664 holds the size on the wire here instead.
   */
  readonly sizeBytes: number;

  /**
   * Gets the body's size in bytes as it came over the wire, before a `content-encoding` was undone, or
   * undefined in history kept by builds that didn't record it. The same as {@link sizeBytes} for a
   * body that wasn't compressed.
   */
  readonly wireBytes?: number;

  /**
   * Gets whether the body was cut at the Maximum Response Size.
   */
  readonly truncated?: boolean;

  /**
   * Gets the URL the response actually came from, which differs from the request URL when redirects
   * were followed.
   */
  readonly finalUrl: string;

  /**
   * Gets whether the response was reached through one or more redirects.
   */
  readonly redirected: boolean;

  /**
   * Gets where the time went.
   */
  readonly timings: HttpTimings;

  /**
   * Gets whether a server's certificate went unchecked on the way, by the request's own say or by
   * Accept Self-Signed Certificates.
   */
  readonly unverified?: boolean;

  /**
   * Gets the protocol the response came by: `HTTP/2`, `HTTP/1.1` or `HTTP/1.0`. Undefined in history
   * kept by builds that didn't record it.
   */
  readonly protocol?: string;

  /**
   * Gets where a redirect to another origin led that wasn't followed, because the send carried values
   * from this computer allowed for its own host alone; absent otherwise.
   */
  readonly heldRedirect?: string;
}

/**
 * A send that produced no response.
 */
export interface HttpFailure {
  /**
   * Discriminates the failed outcome.
   */
  readonly kind: 'failure';

  /**
   * Gets the identifier of the request this answers.
   */
  readonly id: string;

  /**
   * Gets why no response was obtained, in terms fit to show the user.
   */
  readonly message: string;

  /**
   * Gets whether the failure was the user cancelling, which is not an error and is presented
   * differently.
   */
  readonly cancelled: boolean;

  /**
   * Gets the milliseconds spent before the attempt ended.
   */
  readonly durationMs: number;

  /**
   * Gets the file whose passphrase was missing or wrong, when that is why, so the user can be asked
   * for it and the request sent again.
   */
  readonly passphraseFor?: string;
}

/**
 * One entry in the send history: what was sent, and what came back. Held in the renderer so the
 * History panel can replay a request without the engine keeping any state of its own.
 */
export interface ApiHistoryEntry {
  /**
   * Gets the stable identifier of the history entry.
   */
  readonly id: string;

  /**
   * Gets the identifier of the saved request this send came from, or null for an unsaved one.
   */
  readonly requestId: string | null;

  /**
   * Gets the display name of the request as it was when sent.
   */
  readonly name: string;

  /**
   * Gets the method that was sent.
   */
  readonly method: HttpMethod;

  /**
   * Gets the resolved URL that was sent, less an API key the auth put in its query.
   */
  readonly url: string;

  /**
   * Gets the epoch milliseconds at which the send started.
   */
  readonly at: number;

  /**
   * Gets the outcome of the send.
   */
  readonly outcome: HttpOutcome;

  /**
   * Gets the headers and body that went out, after substitution, or undefined for an entry kept from
   * an earlier session: a header written by hand may hold a substituted secret, so they are held for
   * the session only.
   */
  readonly sent?: ApiSentRequest;

  /**
   * Gets how the send's assertions and tests came out, or undefined when it had none. Results only:
   * no console output, and no value from the response once kept across launches.
   */
  readonly tests?: ApiTestReport;
}

/**
 * What a send put on the wire besides its method and address: the headers and the body, with every
 * variable substituted — except the credentials. What the auth added is left out, and the request's
 * auth is carried as it was written instead, so a token is never copied into a saved document.
 */
export interface ApiSentRequest {
  /**
   * Gets the headers that were sent, less the one the auth added.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body that was sent, or null when there was none.
   */
  readonly body: string | null;

  /**
   * Gets the request's auth as it was written, its `{{variables}}` unsubstituted.
   */
  readonly auth: HttpAuth;
}
