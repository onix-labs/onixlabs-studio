import { Buffer } from 'node:buffer';
import type {
  ClientRequest,
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  RequestOptions,
} from 'node:http';
import { request as httpRequest, STATUS_CODES } from 'node:http';
import {
  connect as http2Connect,
  type ClientHttp2Session,
  type ClientHttp2Stream,
  constants as http2Constants,
  type IncomingHttpStatusHeader,
} from 'node:http2';
import { request as httpsRequest } from 'node:https';
import { isIP, type Socket } from 'node:net';
import type { Duplex, Readable } from 'node:stream';
import type { ConnectionOptions, PeerCertificate, TLSSocket } from 'node:tls';
import { checkServerIdentity, connect as tlsConnect } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { ApiHeaderLine, ApiTimelineHop } from '@shared/api/api-client-bytes';
import type { ApiProxy, ApiSelfSignedPolicy, ResolvedTls } from '@shared/api/api-client-types';
import { formatProxyAddress, proxyCredentialKey } from '@shared/api/api-proxy';
import {
  basicProxyAuthorization,
  connectToProxy,
  type HostLookup,
  isLocalHost,
  openTunnel,
  proxyAuthenticationError,
  type ProxyCredentials,
  type ProxyRoute,
  ProxyHandshakeError,
  ProxyUnreachableError,
  type Route,
  routesFor,
  socksConnect,
  type SystemProxyResolver,
  systemLookup,
} from './api-client-proxy';
import {
  CertificateSource,
  readCertificateFile,
  TlsConnectionOptions,
  TlsMaterial,
} from './api-client-tls';
import {
  bodyLength,
  headerLines,
  rawLines,
  setCookiesOf,
  shownRequestHeaders,
  type TransportCookies,
  withJarCookies,
} from './api-client-hops';

/**
 * The most redirects one send follows unless it says otherwise, the limit browsers and fetch use.
 */
export const MAX_REDIRECTS: number = 20;

/**
 * The TLS of a send with no client certificates and no extra authorities.
 */
const NO_TLS: ResolvedTls = { clientCertificates: [], caPaths: [] };

/**
 * The statuses that redirect and carry a `Location`.
 */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set<number>([301, 302, 303, 307, 308]);

/**
 * The port an address without one is reached on, by scheme.
 */
const DEFAULT_PORTS: Readonly<Record<string, number>> = { 'http:': 80, 'https:': 443 };

/**
 * The schemes a request may go to, by redirect or otherwise.
 */
const WEB_SCHEMES: ReadonlySet<string> = new Set<string>(['http:', 'https:']);

/**
 * What an HTTPS hop offers by ALPN when HTTP/2 is allowed, in the order it would rather have them.
 */
const ALPN_PROTOCOLS: readonly string[] = ['h2', 'http/1.1'];

/**
 * The headers HTTP/2 has no place for (RFC 9113 §8.2.2), because they describe one HTTP/1.1
 * connection; `host` becomes `:authority` instead.
 */
const CONNECTION_HEADERS: ReadonlySet<string> = new Set<string>([
  'connection',
  'host',
  'http2-settings',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
]);

export { isBypassed, isLocalHost, routesFor, type SystemProxyResolver } from './api-client-proxy';

/**
 * Describes one request as the transport sends it.
 */
export interface TransportRequest {
  /**
   * Gets the HTTP method.
   */
  readonly method: string;

  /**
   * Gets the absolute URL.
   */
  readonly url: string;

  /**
   * Gets the headers.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body: text, bytes read from files the user chose (#1672), or null for none.
   */
  readonly body: string | Uint8Array | null;

  /**
   * Gets the cookie jar each hop takes cookies from and keeps them in, or undefined for none.
   */
  readonly cookies?: TransportCookies;

  /**
   * Gets whether redirects are followed, rather than reported.
   */
  readonly followRedirects: boolean;

  /**
   * Gets the most bytes of body read; a longer body is cut there.
   */
  readonly maxBodyBytes: number;

  /**
   * Gets whose certificates that can't be verified are accepted.
   */
  readonly acceptSelfSigned: ApiSelfSignedPolicy;

  /**
   * Gets whether every server's certificate is verified (true) or none is (false), whatever
   * {@link acceptSelfSigned} says, or undefined to go by it.
   */
  readonly verifyTls?: boolean;

  /**
   * Gets the most redirects followed, or undefined for {@link MAX_REDIRECTS}.
   */
  readonly maxRedirects?: number;

  /**
   * Gets the client certificates and extra authorities, or undefined for none.
   */
  readonly tls?: ResolvedTls;

  /**
   * Gets how the request reaches its server.
   */
  readonly proxy: ApiProxy;

  /**
   * Gets whether an HTTPS request offers HTTP/2, which is used when the server picks it; undefined
   * offers it.
   */
  readonly allowHttp2?: boolean;

  /**
   * Gets the signal that abandons the request; its reason is what the send rejects with.
   */
  readonly signal: AbortSignal;

  /**
   * Gets whether a redirect is followed only to the origin it came from. Set when the send carries
   * values from this computer the user allowed for its host alone, which a custom header or a 307/308
   * body would otherwise carry on to another.
   */
  readonly sameOriginRedirects?: boolean;

  /**
   * Gets whether the request asks to switch protocols, as a WebSocket's opening handshake does: it
   * goes as HTTP/1.1 only, through a tunnel when there is an HTTP proxy, and is never redirected; a
   * `101` answer hands back the connection ({@link TransportResponse.upgraded}) instead of a body.
   */
  readonly upgrade?: boolean;

  /**
   * Gets what is told of the response's head before its body is read, for a request whose body is
   * shown as it arrives (server-sent events). It returns where the body goes, chunk by decoded chunk,
   * or null to read it as usual. A streamed body still stops at {@link maxBodyBytes}, and the
   * response then holds no body of its own.
   */
  readonly stream?: (head: TransportHead) => ((chunk: Uint8Array) => void) | null;
}

/**
 * A response's head, as a stream is told of it before its body.
 */
export interface TransportHead {
  /**
   * Gets the HTTP status code.
   */
  readonly status: number;

  /**
   * Gets the HTTP status text.
   */
  readonly statusText: string;

  /**
   * Gets the response headers.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the protocol the answering hop spoke.
   */
  readonly protocol: string;

  /**
   * Gets whether any HTTPS hop went without checking the server's certificate.
   */
  readonly unverified: boolean;
}

/**
 * The connection a `101 Switching Protocols` answer handed over, for the protocol it switched to.
 */
export interface UpgradedConnection {
  /**
   * Gets the connection, plain or TLS, now the new protocol's.
   */
  readonly socket: Duplex;

  /**
   * Gets what the server sent after its answer's head, already the new protocol's.
   */
  readonly head: Buffer;
}

/**
 * Describes the response the transport read.
 */
export interface TransportResponse {
  /**
   * Gets the HTTP status code.
   */
  readonly status: number;

  /**
   * Gets the HTTP status text.
   */
  readonly statusText: string;

  /**
   * Gets the response headers.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body as read, decompressed.
   */
  readonly body: Uint8Array;

  /**
   * Gets the body's size once decoded: the bytes of {@link body}.
   */
  readonly sizeBytes: number;

  /**
   * Gets the body's size as it came over the wire, before any `content-encoding` was undone, or
   * undefined when the body was cut at the limit: only part of it was read, so neither what arrived
   * nor what the server stated sits honestly beside the decoded size.
   */
  readonly wireBytes?: number;

  /**
   * Gets whether the body was cut at the limit.
   */
  readonly truncated: boolean;

  /**
   * Gets the URL that answered, after any redirects.
   */
  readonly finalUrl: string;

  /**
   * Gets whether a redirect was followed.
   */
  readonly redirected: boolean;

  /**
   * Gets when the headers arrived, as the time since the send began, in milliseconds.
   */
  readonly firstByteMs: number;

  /**
   * Gets whether any HTTPS hop went without checking the server's certificate.
   */
  readonly unverified: boolean;

  /**
   * Gets the protocol the answering hop spoke: `HTTP/2`, `HTTP/1.1` or `HTTP/1.0`.
   */
  readonly protocol: string;

  /**
   * Gets where a redirect to another origin led that wasn't followed, because the send carried values
   * allowed for its own host alone; absent otherwise.
   */
  readonly heldRedirect?: string;

  /**
   * Gets the connection a `101` answer to an {@link TransportRequest.upgrade} handed over, or
   * undefined when the server didn't switch protocols (its answer and body are then the response's).
   */
  readonly upgraded?: UpgradedConnection;

  /**
   * Gets the response's headers a line each, as the server sent them.
   */
  readonly headerLines?: readonly ApiHeaderLine[];

  /**
   * Gets each hop of the send, redirects included, as it went and was answered.
   */
  readonly timeline?: readonly ApiTimelineHop[];
}

/**
 * Sends a request and reads its response.
 */
export type ApiTransport = (request: TransportRequest) => Promise<TransportResponse>;

/**
 * Finds the request a redirect leads to, following what fetch does: 303 becomes GET, as do 301 and 302
 * from a POST, and credentials stay with the origin they were meant for.
 * @param request The request that redirected.
 * @param status The redirect's status.
 * @param location Where it leads, absolute.
 * @returns Returns the method, headers and body to send there.
 */
export function redirected(
  request: Pick<TransportRequest, 'method' | 'url' | 'headers' | 'body'>,
  status: number,
  location: string,
): Pick<TransportRequest, 'method' | 'url' | 'headers' | 'body'> {
  const toGet: boolean =
    status === 303 ||
    ((status === 301 || status === 302) && request.method.toUpperCase() === 'POST');
  const headers: Record<string, string> = {};
  const sameOrigin: boolean = new URL(request.url).origin === new URL(location).origin;
  for (const [name, value] of Object.entries(request.headers)) {
    const key: string = name.toLowerCase();
    const credential: boolean =
      key === 'authorization' || key === 'cookie' || key === 'proxy-authorization';
    const bodyHeader: boolean = key === 'content-type' || key === 'content-length';
    if (key !== 'host' && (sameOrigin || !credential) && !(toGet && bodyHeader)) {
      headers[name] = value;
    }
  }
  return {
    method: toGet ? 'GET' : request.method,
    url: location,
    headers,
    body: toGet ? null : request.body,
  };
}

/**
 * Adds what every send carries unless the user set it, as fetch does.
 * @param headers The request's headers.
 * @returns Returns the headers to send.
 */
function withDefaults(headers: Readonly<Record<string, string>>): OutgoingHttpHeaders {
  const names: ReadonlySet<string> = new Set<string>(
    Object.keys(headers).map((name: string): string => name.toLowerCase()),
  );
  return {
    ...(names.has('accept') ? {} : { accept: '*/*' }),
    ...(names.has('accept-encoding') ? {} : { 'accept-encoding': 'gzip, deflate, br' }),
    ...(names.has('user-agent') ? {} : { 'user-agent': 'ONIXLabs Studio' }),
    ...headers,
  };
}

/**
 * Determines whether a hop's server must present a certificate that verifies: as the request says,
 * else as Accept Self-Signed Certificates says of its host.
 * @param request The request.
 * @param url The hop's URL.
 * @returns Returns true when the certificate must verify.
 */
export function shouldVerify(
  request: Pick<TransportRequest, 'acceptSelfSigned' | 'verifyTls'>,
  url: URL,
): boolean {
  if (request.verifyTls !== undefined) {
    return request.verifyTls;
  }
  return (
    request.acceptSelfSigned === 'never' ||
    (request.acceptSelfSigned === 'localhost' && !isLocalHost(url.hostname))
  );
}

/**
 * The certificate files a send reads: from disk, by absolute path, with no passphrases kept.
 */
const DISK_ONLY: CertificateSource = {
  read: readCertificateFile,
  passphrase: (): Promise<string | undefined> => Promise.resolve(undefined),
};

/**
 * Where a send's proxy passwords come from, and how a name is looked up for a SOCKS5 proxy that is
 * given addresses.
 */
export interface ProxyServices {
  /**
   * Finds the password kept for a username on a proxy.
   * @param key The key, from `proxyCredentialKey`.
   * @returns Returns a promise resolving the password, or undefined for none.
   */
  password(key: string): Promise<string | undefined>;

  /**
   * Looks a host name up.
   */
  readonly lookup: HostLookup;
}

/**
 * The proxy services of a send with no passwords kept.
 */
const NO_PROXY_PASSWORDS: ProxyServices = {
  password: (): Promise<string | undefined> => Promise.resolve(undefined),
  lookup: systemLookup,
};

/**
 * One hop of a request, as it goes on the wire.
 */
interface Hop {
  /**
   * Gets the URL.
   */
  readonly url: URL;

  /**
   * Gets the method.
   */
  readonly method: string;

  /**
   * Gets the headers.
   */
  readonly headers: OutgoingHttpHeaders;

  /**
   * Gets the body, or null for none.
   */
  readonly body: string | Uint8Array | null;

  /**
   * Gets whether HTTP/2 is offered, for an HTTPS hop.
   */
  readonly http2: boolean;

  /**
   * Gets whether the hop asks to switch protocols, so a plain one through an HTTP proxy goes by a
   * tunnel: a proxy that forwards requests can't be relied on to forward an upgraded connection.
   */
  readonly upgrade?: boolean;
}

/**
 * A response's head and body, whichever protocol carried it.
 */
interface HopResponse {
  /**
   * Gets the protocol: `HTTP/2`, `HTTP/1.1` or `HTTP/1.0`.
   */
  readonly protocol: string;

  /**
   * Gets the status code.
   */
  readonly status: number;

  /**
   * Gets the status text: the server's for HTTP/1, the standard one for HTTP/2, which has none.
   */
  readonly statusText: string;

  /**
   * Gets the headers, without HTTP/2's pseudo-headers.
   */
  readonly headers: IncomingHttpHeaders;

  /**
   * Gets the headers a line each, as they came.
   */
  readonly lines: readonly ApiHeaderLine[];

  /**
   * Gets the body, as it arrives.
   */
  readonly body: Readable;

  /**
   * Gets the connection a `101` answer handed over, or undefined for any other answer.
   */
  readonly upgraded?: UpgradedConnection;

  /**
   * Gets why the body ended early (HTTP/2): the server reset its stream with an error, or it ended
   * short of the length it stated. HTTP/1 reports both itself, as an error on the body.
   * @param received How many bytes of body arrived, before any decoding.
   * @returns Returns the error, or null when the body looks whole.
   */
  cutShort(received: number): Error | null;

  /**
   * Throws the body away, as a redirect's is.
   */
  discard(): void;

  /**
   * Abandons the response and closes what carried it.
   * @param error Why, or undefined.
   */
  destroy(error?: Error): void;
}

/**
 * Takes a `Proxy-Authorization` the user typed out of a request's headers: it is for a proxy, and is
 * never sent to the server.
 * @param headers The headers.
 * @returns Returns the headers without it, and its value, or null when there was none.
 */
export function withoutProxyAuthorization(headers: OutgoingHttpHeaders): {
  readonly headers: OutgoingHttpHeaders;
  readonly typed: string | null;
} {
  const kept: OutgoingHttpHeaders = {};
  let typed: string | null = null;
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'proxy-authorization') {
      typed = typeof value === 'string' ? value : null;
    } else {
      kept[name] = value;
    }
  }
  return { headers: kept, typed };
}

/**
 * The connections `101` answers handed over, by the answer, until the answer is described as a hop's.
 */
const UPGRADES: WeakMap<IncomingMessage, UpgradedConnection> = new WeakMap<
  IncomingMessage,
  UpgradedConnection
>();

/**
 * Sends a request over whatever connection its options say, resolving when its headers arrive. A
 * `101` answer to a request that asked to switch protocols resolves too, its connection kept for
 * {@link fromHttp1}. Only such a request listens for one: to any other, Node answers a `101` by
 * closing the connection, so a server can't leave one half-open behind an ordinary send.
 * @param secure Whether Node's HTTPS client makes the connection, for a direct HTTPS hop.
 * @param options The request's options.
 * @param body The body.
 * @param signal Abandons the send.
 * @param upgrade Whether the request asked to switch protocols.
 * @returns Returns a promise resolving the response.
 */
function exchange(
  secure: boolean,
  options: RequestOptions & ConnectionOptions,
  body: string | Uint8Array | null,
  signal: AbortSignal,
  upgrade: boolean,
): Promise<IncomingMessage> {
  return new Promise<IncomingMessage>(
    (resolve: (response: IncomingMessage) => void, reject: (reason: unknown) => void): void => {
      const send: ClientRequest = (secure ? httpsRequest : httpRequest)(options);
      signal.addEventListener('abort', (): void => {
        send.destroy(signal.reason as Error);
      });
      send.once('response', resolve);
      if (upgrade) {
        send.once('upgrade', (response: IncomingMessage, socket: Duplex, head: Buffer): void => {
          UPGRADES.set(response, { socket, head });
          resolve(response);
        });
      }
      send.once('error', reject);
      // A `101` the request didn't ask for is answered by Node closing the connection without an
      // error or a response: without this the send would wait for its timeout, or for good. (After
      // an answer this does nothing; the promise is settled.)
      send.once('close', (): void => {
        reject(new Error('The connection closed before the server answered'));
      });
      send.end(body ?? undefined);
    },
  );
}

/**
 * Describes an HTTP/1 response as a hop's.
 * @param response The response.
 * @returns Returns the hop's response.
 */
function fromHttp1(response: IncomingMessage): HopResponse {
  const upgraded: UpgradedConnection | undefined = UPGRADES.get(response);
  UPGRADES.delete(response);
  return {
    ...(upgraded === undefined ? {} : { upgraded }),
    protocol: `HTTP/${response.httpVersion}`,
    status: response.statusCode ?? 0,
    statusText: response.statusMessage ?? '',
    headers: response.headers,
    lines: rawLines(response.rawHeaders),
    body: response,
    cutShort: (): null => null,
    discard: (): void => {
      response.resume();
    },
    destroy: (error?: Error): void => {
      response.destroy(error);
    },
  };
}

/**
 * Translates a hop's headers into HTTP/2's: names in lower case, the connection's own left out, the
 * `Host` (the user's, if they set one) as `:authority`, and a body's length stated as HTTP/1.1 states
 * it. A header can't pass for a pseudo-header or carry a line break, so what reaches the server is
 * what the request shows.
 * @param url The hop's URL.
 * @param method The method.
 * @param headers The headers, as they would go over HTTP/1.1.
 * @param body The body, or null for none.
 * @returns Returns the headers.
 * @throws {Error} When a header's name starts with a colon, or its value has a line break in it.
 */
export function http2Headers(
  url: URL,
  method: string,
  headers: OutgoingHttpHeaders,
  body: string | Uint8Array | null,
): OutgoingHttpHeaders {
  refuseRepeatedHost(headers);
  let authority: string = url.host;
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key: string = name.toLowerCase();
    if (value === undefined) {
      continue;
    }
    if (key.startsWith(':')) {
      throw new Error(
        `"${name}" can't be sent as a header: names starting with ":" are HTTP/2's own`,
      );
    }
    const separator: string = key === 'cookie' ? '; ' : ', ';
    const text: string = Array.isArray(value) ? value.join(separator) : String(value);
    if (/[\r\n]/.test(text)) {
      throw new Error(`The ${name} header's value has a line break in it`);
    }
    if (key === 'host') {
      // An empty one is none, as it is when naming the server.
      authority = text.trim() === '' ? authority : text.trim();
    } else if (key === 'te') {
      // The only TE HTTP/2 carries is that trailers are understood.
      if (text.trim().toLowerCase() === 'trailers') {
        fields['te'] = 'trailers';
      }
    } else if (!CONNECTION_HEADERS.has(key)) {
      fields[key] = key in fields ? `${fields[key]}${separator}${text}` : text;
    }
  }
  if (body !== null && !('content-length' in fields)) {
    fields['content-length'] = String(Buffer.byteLength(body));
  }
  // Last, so nothing above can stand in for them.
  return {
    ...fields,
    ':method': method,
    ':scheme': 'https',
    ':authority': authority,
    ':path': `${url.pathname}${url.search}`,
  };
}

/**
 * Refuses headers with more than one Host, in any case: which one names the server would be a guess.
 * @param headers The headers.
 * @throws {Error} When there is more than one.
 */
function refuseRepeatedHost(headers: OutgoingHttpHeaders): void {
  const hosts: number = Object.keys(headers).filter(
    (name: string): boolean => name.toLowerCase() === 'host',
  ).length;
  if (hosts > 1) {
    throw new Error('A request can have only one Host header');
  }
}

/**
 * Builds the TLS options that name a server and check its certificate against that name, wherever
 * the connection goes: through a tunnel, Node would otherwise check it against the proxy's name, and
 * directly, against a Host header the user typed.
 * @param identity The URL's host name, without brackets: a name, or an IP address, which is sent
 * with no server name (SNI has none for an address).
 * @returns Returns the options.
 */
export function identifiedAs(
  identity: string,
): Pick<ConnectionOptions, 'servername' | 'checkServerIdentity'> {
  return {
    // An empty name, rather than none, stops Node's HTTPS client sending the host of a typed Host
    // header instead. A fully qualified name's final dot isn't part of the name SNI carries.
    servername: isIP(identity) === 0 ? identity.replace(/\.$/, '') : '',
    checkServerIdentity: (_host: string, certificate: PeerCertificate): Error | undefined =>
      checkServerIdentity(identity, certificate),
  };
}

/**
 * The names of HTTP/2's error codes (RFC 9113 §7), by code.
 */
const HTTP2_ERROR_NAMES: readonly string[] = [
  'NO_ERROR',
  'PROTOCOL_ERROR',
  'INTERNAL_ERROR',
  'FLOW_CONTROL_ERROR',
  'SETTINGS_TIMEOUT',
  'STREAM_CLOSED',
  'FRAME_SIZE_ERROR',
  'REFUSED_STREAM',
  'CANCEL',
  'COMPRESSION_ERROR',
  'CONNECT_ERROR',
  'ENHANCE_YOUR_CALM',
  'INADEQUATE_SECURITY',
  'HTTP_1_1_REQUIRED',
];

/**
 * Names an HTTP/2 error code, for a message.
 * @param code The code.
 * @returns Returns its name, such as `CANCEL`, or the number for one the RFC doesn't name.
 */
function http2CodeName(code: number): string {
  return HTTP2_ERROR_NAMES[code] ?? String(code);
}

/**
 * Speaks TLS to a server, offering HTTP/2 and HTTP/1.1 by ALPN, and resolves once it has answered.
 * @param options The connection's options: where, or over which socket, and how it is checked.
 * @param signal Abandons the handshake.
 * @returns Returns a promise resolving the connection, with the protocol the server picked.
 */
function negotiate(options: ConnectionOptions, signal: AbortSignal): Promise<TLSSocket> {
  return new Promise<TLSSocket>(
    (resolve: (socket: TLSSocket) => void, reject: (reason: unknown) => void): void => {
      const socket: TLSSocket = tlsConnect({ ...options, ALPNProtocols: [...ALPN_PROTOCOLS] });
      const onAbort: () => void = (): void => {
        socket.destroy(signal.reason as Error);
      };
      const onError: (error: Error) => void = (error: Error): void => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      socket.once('error', onError);
      socket.once('secureConnect', (): void => {
        signal.removeEventListener('abort', onAbort);
        socket.off('error', onError);
        resolve(socket);
      });
    },
  );
}

/**
 * Sends a hop over HTTP/2 on a connection whose server picked it, resolving when its headers arrive.
 * The session carries this one request and closes when it is done: none is kept for the next send.
 * @param socket The connection.
 * @param hop The hop.
 * @param headers The headers, as they would go over HTTP/1.1.
 * @param signal Abandons the send.
 * @returns Returns a promise resolving the response.
 */
function exchangeHttp2(
  socket: TLSSocket,
  hop: Hop,
  headers: OutgoingHttpHeaders,
  signal: AbortSignal,
): Promise<HopResponse> {
  return new Promise<HopResponse>(
    (resolve: (response: HopResponse) => void, reject: (reason: unknown) => void): void => {
      const session: ClientHttp2Session = http2Connect(hop.url.origin, {
        createConnection: (): TLSSocket => socket,
      });
      let stream: ClientHttp2Stream;
      try {
        stream = session.request(http2Headers(hop.url, hop.method, headers, hop.body), {
          endStream: hop.body === null,
        });
      } catch (error: unknown) {
        // A header Node refuses throws here, before there's a stream to close the session with.
        session.destroy();
        socket.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      let answered: boolean = false;
      // No other stream will be opened: the session ends once this one has. (Closing it any sooner
      // can refuse the stream before the server has heard of it.)
      stream.once('close', (): void => {
        session.close();
        if (!answered) {
          // Reset, even with NO_ERROR, or refused by a GOAWAY, before any answer: without this the
          // send would wait for its timeout, or for good.
          reject(
            new Error(
              `The server closed the HTTP/2 stream without answering (${http2CodeName(stream.rstCode ?? http2Constants.NGHTTP2_NO_ERROR)})`,
            ),
          );
        }
      });
      const destroy: (error?: Error) => void = (error?: Error): void => {
        stream.destroy(error);
        session.destroy();
      };
      session.on('error', (error: Error): void => {
        stream.destroy(error);
        reject(error);
      });
      // Heard by whoever reads the body too; this one only keeps an error from going unheard.
      stream.on('error', reject);
      signal.addEventListener(
        'abort',
        (): void => {
          destroy(signal.reason as Error);
          reject(signal.reason as Error);
        },
        { once: true },
      );
      stream.once('response', (head: IncomingHttpHeaders & IncomingHttpStatusHeader): void => {
        answered = true;
        const status: number = Number(head[':status']);
        const fields: IncomingHttpHeaders = {};
        for (const [name, value] of Object.entries(head)) {
          if (!name.startsWith(':')) {
            fields[name] = value;
          }
        }
        resolve({
          protocol: 'HTTP/2',
          status,
          statusText: STATUS_CODES[status] ?? '',
          headers: fields,
          lines: headerLines(fields),
          body: stream,
          cutShort: (received: number): Error | null => {
            if (
              stream.rstCode !== undefined &&
              stream.rstCode !== http2Constants.NGHTTP2_NO_ERROR
            ) {
              return new Error(
                `The server reset the HTTP/2 stream before the body ended (${http2CodeName(stream.rstCode)})`,
              );
            }
            const stated: number = Number(fields['content-length']);
            const bodiless: boolean =
              hop.method.toUpperCase() === 'HEAD' || status === 204 || status === 304;
            return !bodiless && Number.isFinite(stated) && received < stated
              ? new Error(`The response ended after ${received} of the ${stated} bytes it stated`)
              : null;
          },
          discard: (): void => {
            stream.close(http2Constants.NGHTTP2_CANCEL);
          },
          destroy,
        });
      });
      if (hop.body !== null) {
        stream.end(hop.body);
      }
    },
  );
}

/**
 * Sends a hop over a connection to its server, as HTTP/2 if the server picked it by ALPN, else as
 * HTTP/1.1.
 * @param connection The connection's options: where, or over which socket, and how it is checked.
 * @param hop The hop.
 * @param options The HTTP/1.1 request's options.
 * @param signal Abandons the send.
 * @returns Returns a promise resolving the response.
 */
async function exchangeNegotiated(
  connection: ConnectionOptions,
  hop: Hop,
  options: RequestOptions & ConnectionOptions,
  signal: AbortSignal,
): Promise<HopResponse> {
  const socket: TLSSocket = await negotiate(connection, signal);
  if (socket.alpnProtocol === 'h2') {
    return exchangeHttp2(socket, hop, options.headers as OutgoingHttpHeaders, signal);
  }
  return fromHttp1(
    await exchange(
      false,
      { ...options, createConnection: (): Socket => socket },
      hop.body,
      signal,
      hop.upgrade === true,
    ),
  );
}

/**
 * Sends one hop of a request, resolving when its headers arrive: directly, through an HTTP or HTTPS
 * proxy (a CONNECT tunnel for HTTPS, the full address for plain HTTP), or through a SOCKS5 proxy.
 * TLS to the server is the same whichever way it goes, so a certificate is checked, and a client
 * certificate shown, only to the server. An HTTPS hop that may use HTTP/2 offers it by ALPN, and
 * uses it if the server picks it.
 * @param hop The hop.
 * @param tls The TLS options for an HTTPS hop, or null.
 * @param route The proxy to go through, or null to go directly.
 * @param credentials What the proxy is signed in to with, or null.
 * @param proxyTls The TLS options for an HTTPS proxy, or null.
 * @param lookup Looks a name up, for a SOCKS5 proxy given addresses.
 * @param signal Abandons the send.
 * @returns Returns a promise resolving the response.
 */
async function sendHop(
  hop: Hop,
  tls: TlsConnectionOptions | null,
  route: ProxyRoute | null,
  credentials: ProxyCredentials | null,
  proxyTls: TlsConnectionOptions | null,
  lookup: HostLookup,
  signal: AbortSignal,
): Promise<HopResponse> {
  const { url } = hop;
  const secure: boolean = tls !== null;
  const port: number = Number(url.port) || DEFAULT_PORTS[url.protocol];
  const hostname: string = url.hostname.replace(/^\[|\]$/g, '');
  const stripped: { readonly headers: OutgoingHttpHeaders; readonly typed: string | null } =
    withoutProxyAuthorization(hop.headers);
  const options: RequestOptions & ConnectionOptions = {
    method: hop.method,
    headers: stripped.headers,
    hostname,
    port,
    // So the Host header leaves out a port the scheme implies, as it does going directly.
    defaultPort: DEFAULT_PORTS[url.protocol],
    path: `${url.pathname}${url.search}`,
    ...(tls as ConnectionOptions | null),
  };
  // A listener added below hears nothing of an abort that has already happened, which is what one
  // landing between redirect hops, or before the send began, would be.
  signal.throwIfAborted();
  refuseRepeatedHost(stripped.headers);
  // The server is the URL's host, as curl has it, whichever way the connection goes: not the proxy,
  // and not a Host header the user typed, which is still sent but doesn't pick the certificate. (A
  // shared collection could otherwise set the Host of another site whose certificate is valid.)
  const target: Pick<ConnectionOptions, 'servername' | 'checkServerIdentity'> =
    identifiedAs(hostname);
  const negotiated: boolean = secure && hop.http2;
  if (route === null) {
    return negotiated
      ? exchangeNegotiated(
          { ...(tls as ConnectionOptions), host: hostname, port, ...target },
          hop,
          options,
          signal,
        )
      : fromHttp1(
          await exchange(
            secure,
            // No agent, so no pool: Node's own keeps connections alive for the next send, and each
            // send is to open its own, as it does over HTTP/2 and through a proxy.
            { ...options, agent: false, ...(secure ? target : {}) },
            hop.body,
            signal,
            hop.upgrade === true,
          ),
        );
  }
  const { endpoint } = route;
  const label: string = formatProxyAddress(endpoint);
  const toServer: (socket: Socket) => Socket = (socket: Socket): Socket =>
    secure ? tlsConnect({ ...(tls as ConnectionOptions), ...target, socket }) : socket;
  const socks: boolean = endpoint.scheme === 'socks5' || endpoint.scheme === 'socks5h';
  // A password is the proxy's: one the user typed as a header is used only when none is kept.
  const authorization: string | null = socks
    ? null
    : credentials === null
      ? stripped.typed
      : basicProxyAuthorization(credentials);
  if (
    endpoint.scheme === 'https' &&
    proxyTls?.rejectUnauthorized === false &&
    authorization !== null
  ) {
    throw new Error(
      `Studio won't send a password to the proxy at ${label}, because its certificate isn't being checked (Accept Self-Signed Certificates). Have its certificate checked, or use it without a username.`,
    );
  }
  const proxySocket: Socket = await connectToProxy(
    endpoint,
    endpoint.scheme === 'https' ? (proxyTls ?? { rejectUnauthorized: true }) : null,
    signal,
  );
  const onAbort: () => void = (): void => {
    proxySocket.destroy(signal.reason as Error);
  };
  // An error between handshake reads is seen as the socket closing; it must not go unheard.
  const onError: () => void = (): void => undefined;
  signal.addEventListener('abort', onAbort, { once: true });
  proxySocket.on('error', onError);
  // The connection through the proxy to the server, for SOCKS5 or a CONNECT tunnel.
  let carried: Socket | null = null;
  try {
    if (socks) {
      await socksConnect(proxySocket, endpoint, hostname, port, credentials, lookup);
      carried = proxySocket;
    } else if (secure || hop.upgrade === true) {
      carried = await openTunnel(proxySocket, endpoint, hostname, port, authorization, signal);
    } else {
      options.path = url.href;
      options.headers = {
        host: url.host,
        ...stripped.headers,
        ...(authorization === null ? {} : { 'proxy-authorization': authorization }),
      };
      options.createConnection = (): Socket => proxySocket;
    }
  } catch (error: unknown) {
    proxySocket.destroy();
    throw signal.aborted ? signal.reason : error;
  } finally {
    signal.removeEventListener('abort', onAbort);
    proxySocket.off('error', onError);
  }
  if (carried !== null && negotiated) {
    return exchangeNegotiated(
      { ...(tls as ConnectionOptions), ...target, socket: carried },
      hop,
      options,
      signal,
    );
  }
  if (carried !== null) {
    const connection: Socket = toServer(carried);
    options.createConnection = (): Socket => connection;
  }
  const response: IncomingMessage = await exchange(
    false,
    options,
    hop.body,
    signal,
    hop.upgrade === true,
  );
  if (!socks && !secure && response.statusCode === 407) {
    response.resume();
    throw proxyAuthenticationError(label, authorization !== null);
  }
  return fromHttp1(response);
}

/**
 * Picks the decompressor a response's encoding needs.
 * @param response The response.
 * @returns Returns the stream to read.
 */
function decoded(response: HopResponse): Readable {
  switch (response.headers['content-encoding']?.trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return response.body.pipe(createGunzip());
    case 'deflate':
      return response.body.pipe(createInflate());
    case 'br':
      return response.body.pipe(createBrotliDecompress());
    default:
      return response.body;
  }
}

/**
 * What reading a response's body found.
 */
interface ReadBody {
  /**
   * Gets the body, decoded, up to the limit.
   */
  readonly body: Uint8Array;

  /**
   * Gets whether the body was cut at the limit.
   */
  readonly truncated: boolean;

  /**
   * Gets how many bytes arrived over the wire, before decoding.
   */
  readonly received: number;
}

/**
 * Reads a body up to a limit, leaving the rest unread. A body that goes to a sink is handed over as it
 * arrives rather than kept, and stops at the limit all the same.
 * @param response The response.
 * @param limit The most bytes to read.
 * @param signal Abandons the read.
 * @param sink Where the body goes as it arrives, or null to keep it.
 * @returns Returns a promise resolving what was read (nothing, for a sink), whether it was cut, and
 * what arrived.
 */
function readBody(
  response: HopResponse,
  limit: number,
  signal: AbortSignal,
  sink: ((chunk: Uint8Array) => void) | null = null,
): Promise<ReadBody> {
  return new Promise<ReadBody>(
    (resolve: (read: ReadBody) => void, reject: (reason: unknown) => void): void => {
      const stream: Readable = decoded(response);
      const chunks: Buffer[] = [];
      let length: number = 0;
      // What arrived, before decoding, for telling a short body from a whole one.
      let received: number = 0;
      response.body.on('data', (chunk: Buffer): void => {
        received += chunk.byteLength;
      });
      signal.addEventListener('abort', (): void => {
        response.destroy(signal.reason as Error);
        reject(signal.reason as Error);
      });
      stream.on('data', (chunk: Buffer): void => {
        const before: number = length;
        length += chunk.byteLength;
        if (sink === null) {
          chunks.push(chunk);
        } else if (before < limit) {
          sink(chunk.subarray(0, limit - before));
        }
        // Past the limit rather than at it: a body of exactly the limit has more to say, namely that
        // it ended, and only reading on tells it from one that was cut.
        if (length > limit) {
          const body: Uint8Array =
            sink === null ? Buffer.concat(chunks).subarray(0, limit) : new Uint8Array();
          resolve({ body, truncated: true, received });
          // Both ends: a decompressor holds more than the network delivered, by any factor.
          stream.destroy();
          response.destroy();
        }
      });
      stream.once('end', (): void => {
        // A stream the server reset ends like one it finished. A reset with an error code, or a body
        // short of its stated length, says so; a reset with NO_ERROR and no stated length can't be
        // told from a finish, and passes for one.
        const cut: Error | null = response.cutShort(received);
        if (cut === null) {
          resolve({ body: Buffer.concat(chunks), truncated: false, received });
        } else {
          reject(cut);
        }
      });
      stream.once('error', reject);
      // A decompressor is not told when the connection under it is lost, and would wait for good.
      response.body.once('error', reject);
    },
  );
}

/**
 * Flattens response headers the way fetch reports them: repeats joined with a comma.
 * @param response The response.
 * @returns Returns the headers.
 */
function flatHeaders(response: HopResponse): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    if (value !== undefined) {
      headers[name] = Array.isArray(value) ? value.join(', ') : value;
    }
  }
  return headers;
}

/**
 * Finds what a route's proxy is signed in to with: its username and the password kept for it. A
 * username with no password kept signs in with nothing, so the proxy's answer says a password is
 * needed rather than that an empty one was wrong.
 * @param route The route.
 * @param proxies Where proxy passwords come from.
 * @returns Returns a promise resolving the credentials, or null for none.
 */
async function credentialsFor(
  route: Route,
  proxies: ProxyServices,
): Promise<ProxyCredentials | null> {
  if (route?.username === undefined) {
    return null;
  }
  const password: string | undefined = await proxies.password(
    proxyCredentialKey(route.endpoint, route.username),
  );
  return password === undefined ? null : { username: route.username, password };
}

/**
 * Sends one hop through the first of its routes that can be reached. Only a proxy that can't be
 * reached at all is passed over for the next: nothing of the request has gone anywhere then.
 * @param hop The hop.
 * @param tls The TLS options for an HTTPS hop, or null.
 * @param routes The routes, in the order they are tried.
 * @param request The request, for its certificate checks and signal.
 * @param material The send's certificate files, for an HTTPS proxy's authorities.
 * @param proxies Where proxy passwords come from.
 * @returns Returns a promise resolving the response, and whether an HTTPS proxy went unverified.
 */
async function sendThrough(
  hop: Hop,
  tls: TlsConnectionOptions | null,
  routes: readonly Route[],
  request: TransportRequest,
  material: TlsMaterial,
  proxies: ProxyServices,
): Promise<{ readonly response: HopResponse; readonly unverified: boolean }> {
  for (const [index, route] of routes.entries()) {
    // The proxy is checked as Settings say, never by the request's own switch: a request (or a
    // collection file) that turns its server's check off must not turn off the check of the proxy
    // its password goes to.
    const verifyProxy: boolean =
      route !== null && route.endpoint.scheme === 'https'
        ? shouldVerify(
            { acceptSelfSigned: request.acceptSelfSigned },
            new URL(formatProxyAddress(route.endpoint)),
          )
        : true;
    const proxyTls: TlsConnectionOptions | null =
      route !== null && route.endpoint.scheme === 'https'
        ? await material.proxyOptions(verifyProxy)
        : null;
    const credentials: ProxyCredentials | null = await credentialsFor(route, proxies);
    try {
      return {
        response: await sendHop(
          hop,
          tls,
          route,
          credentials,
          proxyTls,
          proxies.lookup,
          request.signal,
        ),
        unverified: !verifyProxy,
      };
    } catch (error: unknown) {
      const last: boolean = index === routes.length - 1;
      const passOver: boolean =
        error instanceof ProxyUnreachableError || error instanceof ProxyHandshakeError;
      if (!passOver || last || request.signal.aborted) {
        throw error;
      }
    }
  }
  throw new Error('No way to reach the server');
}

/**
 * Builds the transport the API Explorer sends through: Node's own client rather than fetch, because
 * only it can be told per request to accept a certificate, show one, or go through a proxy.
 * @param system Asks the system how a URL is reached.
 * @param certificates Where certificate files and their passphrases come from.
 * @param proxies Where proxy passwords come from, and how SOCKS5 looks names up.
 * @returns Returns the transport.
 */
export function createApiTransport(
  system: SystemProxyResolver,
  certificates: CertificateSource = DISK_ONLY,
  proxies: ProxyServices = NO_PROXY_PASSWORDS,
): ApiTransport {
  return async (request: TransportRequest): Promise<TransportResponse> => {
    const started: number = performance.now();
    const material: TlsMaterial = new TlsMaterial(request.tls ?? NO_TLS, certificates);
    const maxRedirects: number = request.maxRedirects ?? MAX_REDIRECTS;
    let hop: Pick<TransportRequest, 'method' | 'url' | 'headers' | 'body'> = request;
    let wasRedirected: boolean = false;
    let unverified: boolean = false;
    const timeline: ApiTimelineHop[] = [];
    for (let hops: number = 0; ; hops += 1) {
      const url: URL = new URL(hop.url);
      if (!WEB_SCHEMES.has(url.protocol)) {
        throw new Error(`Refused to send a request to ${url.protocol}`);
      }
      const verify: boolean = shouldVerify(request, url);
      const tls: TlsConnectionOptions | null =
        url.protocol === 'https:' ? await material.optionsFor(url, verify) : null;
      unverified ||= tls !== null && !verify;
      // The jar's cookies are added to each hop as it goes, never to the hop itself: a redirect then
      // carries only what the request set, and the jar adds what applies where it leads.
      const outgoing: OutgoingHttpHeaders = withDefaults(
        withJarCookies(hop.headers, request.cookies?.header(url)),
      );
      const sent: { readonly response: HopResponse; readonly unverified: boolean } =
        await sendThrough(
          {
            url,
            method: hop.method,
            headers: outgoing,
            body: hop.body,
            // An upgrade is HTTP/1.1's: HTTP/2 has no Upgrade.
            http2: request.upgrade !== true && (request.allowHttp2 ?? true),
            ...(request.upgrade === true ? { upgrade: true } : {}),
          },
          tls,
          await routesFor(url, request.proxy, system),
          request,
          material,
          proxies,
        );
      const response: HopResponse = sent.response;
      unverified ||= sent.unverified;
      // Every answer's cookies are kept, a redirect's included, as a browser keeps them.
      request.cookies?.store(url, setCookiesOf(response.headers));
      timeline.push({
        method: hop.method,
        url: hop.url,
        requestHeaders: shownRequestHeaders(outgoing),
        requestBytes: bodyLength(hop.body),
        status: response.status,
        statusText: response.statusText,
        protocol: response.protocol,
        responseHeaders: response.lines,
        elapsedMs: performance.now() - started,
      });
      const status: number = response.status;
      const location: string | undefined = response.headers.location;
      const next: string | undefined =
        location === undefined ? undefined : new URL(location, url).href;
      const held: boolean =
        next !== undefined &&
        request.sameOriginRedirects === true &&
        new URL(next).origin !== new URL(hop.url).origin;
      if (
        REDIRECT_STATUSES.has(status) &&
        next !== undefined &&
        request.followRedirects &&
        !held &&
        request.upgrade !== true
      ) {
        response.discard();
        if (hops >= maxRedirects) {
          throw new Error(`Stopped after ${maxRedirects} redirects`);
        }
        hop = redirected(hop, status, next);
        wasRedirected = true;
        continue;
      }
      const firstByteMs: number = performance.now() - started;
      if (response.upgraded !== undefined && request.upgrade !== true) {
        // Never asked for: nothing may be left holding the connection.
        response.upgraded.socket.destroy();
        throw new Error('The server switched protocols, which this request did not ask for');
      }
      if (response.upgraded !== undefined) {
        return {
          status,
          statusText: response.statusText,
          headers: flatHeaders(response),
          body: new Uint8Array(),
          sizeBytes: 0,
          truncated: false,
          finalUrl: hop.url,
          redirected: wasRedirected,
          firstByteMs,
          unverified,
          protocol: response.protocol,
          upgraded: response.upgraded,
          headerLines: response.lines,
          timeline,
        };
      }
      const headers: Record<string, string> = flatHeaders(response);
      const sink: ((chunk: Uint8Array) => void) | null =
        request.stream?.({
          status,
          statusText: response.statusText,
          headers,
          protocol: response.protocol,
          unverified,
        }) ?? null;
      const read: ReadBody = await readBody(response, request.maxBodyBytes, request.signal, sink);
      return {
        status,
        statusText: response.statusText,
        headers,
        body: read.body,
        sizeBytes: read.body.byteLength,
        ...(read.truncated || sink !== null ? {} : { wireBytes: read.received }),
        truncated: read.truncated,
        finalUrl: hop.url,
        redirected: wasRedirected,
        firstByteMs,
        unverified,
        protocol: response.protocol,
        ...(held && REDIRECT_STATUSES.has(status) ? { heldRedirect: next } : {}),
        headerLines: response.lines,
        timeline,
      };
    }
  };
}
