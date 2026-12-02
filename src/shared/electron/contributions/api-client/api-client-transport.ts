import { Buffer } from 'node:buffer';
import type {
  ClientRequest,
  IncomingMessage,
  OutgoingHttpHeaders,
  RequestOptions,
} from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type Socket } from 'node:net';
import type { Readable } from 'node:stream';
import type { ConnectionOptions } from 'node:tls';
import { connect as tlsConnect } from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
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
   * Gets the body, or null for none.
   */
  readonly body: string | null;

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
   * Gets the signal that abandons the request; its reason is what the send rejects with.
   */
  readonly signal: AbortSignal;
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
   * Gets the body's size: as the server stated it, else as read.
   */
  readonly sizeBytes: number;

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
  readonly body: string | null;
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
 * Sends a request over whatever connection its options say, resolving when its headers arrive.
 * @param secure Whether Node's HTTPS client makes the connection, for a direct HTTPS hop.
 * @param options The request's options.
 * @param body The body.
 * @param signal Abandons the send.
 * @returns Returns a promise resolving the response.
 */
function exchange(
  secure: boolean,
  options: RequestOptions & ConnectionOptions,
  body: string | null,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise<IncomingMessage>(
    (resolve: (response: IncomingMessage) => void, reject: (reason: unknown) => void): void => {
      const send: ClientRequest = (secure ? httpsRequest : httpRequest)(options);
      signal.addEventListener('abort', (): void => {
        send.destroy(signal.reason as Error);
      });
      send.once('response', resolve);
      send.once('error', reject);
      send.end(body ?? undefined);
    },
  );
}

/**
 * Sends one hop of a request, resolving when its headers arrive: directly, through an HTTP or HTTPS
 * proxy (a CONNECT tunnel for HTTPS, the full address for plain HTTP), or through a SOCKS5 proxy.
 * TLS to the server is the same whichever way it goes, so a certificate is checked, and a client
 * certificate shown, only to the server.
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
): Promise<IncomingMessage> {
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
  if (route === null) {
    return exchange(secure, options, hop.body, signal);
  }
  const { endpoint } = route;
  const label: string = formatProxyAddress(endpoint);
  const servername: Pick<ConnectionOptions, 'servername'> =
    isIP(hostname) === 0 ? { servername: hostname } : {};
  const toServer: (socket: Socket) => Socket = (socket: Socket): Socket =>
    secure ? tlsConnect({ ...(tls as ConnectionOptions), ...servername, socket }) : socket;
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
  try {
    if (socks) {
      await socksConnect(proxySocket, endpoint, hostname, port, credentials, lookup);
      const connection: Socket = toServer(proxySocket);
      options.createConnection = (): Socket => connection;
    } else if (secure) {
      const tunnel: Socket = await openTunnel(
        proxySocket,
        endpoint,
        hostname,
        port,
        authorization,
        signal,
      );
      const connection: Socket = toServer(tunnel);
      options.createConnection = (): Socket => connection;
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
  const response: IncomingMessage = await exchange(false, options, hop.body, signal);
  if (!socks && !secure && response.statusCode === 407) {
    response.resume();
    throw proxyAuthenticationError(label, authorization !== null);
  }
  return response;
}

/**
 * Picks the decompressor a response's encoding needs.
 * @param response The response.
 * @returns Returns the stream to read.
 */
function decoded(response: IncomingMessage): Readable {
  switch (response.headers['content-encoding']?.trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return response.pipe(createGunzip());
    case 'deflate':
      return response.pipe(createInflate());
    case 'br':
      return response.pipe(createBrotliDecompress());
    default:
      return response;
  }
}

/**
 * Reads a body up to a limit, leaving the rest unread.
 * @param response The response.
 * @param limit The most bytes to read.
 * @param signal Abandons the read.
 * @returns Returns a promise resolving what was read and whether it was cut.
 */
function readBody(
  response: IncomingMessage,
  limit: number,
  signal: AbortSignal,
): Promise<{ readonly body: Uint8Array; readonly truncated: boolean }> {
  return new Promise<{ readonly body: Uint8Array; readonly truncated: boolean }>(
    (
      resolve: (read: { readonly body: Uint8Array; readonly truncated: boolean }) => void,
      reject: (reason: unknown) => void,
    ): void => {
      const stream: Readable = decoded(response);
      const chunks: Buffer[] = [];
      let length: number = 0;
      signal.addEventListener('abort', (): void => {
        response.destroy(signal.reason as Error);
        reject(signal.reason as Error);
      });
      stream.on('data', (chunk: Buffer): void => {
        chunks.push(chunk);
        length += chunk.byteLength;
        // Past the limit rather than at it: a body of exactly the limit has more to say, namely that
        // it ended, and only reading on tells it from one that was cut.
        if (length > limit) {
          resolve({ body: Buffer.concat(chunks).subarray(0, limit), truncated: true });
          // Both ends: a decompressor holds more than the network delivered, by any factor.
          stream.destroy();
          response.destroy();
        }
      });
      stream.once('end', (): void => resolve({ body: Buffer.concat(chunks), truncated: false }));
      stream.once('error', reject);
      // A decompressor is not told when the connection under it is lost, and would wait for good.
      response.once('error', reject);
    },
  );
}

/**
 * Flattens response headers the way fetch reports them: repeats joined with a comma.
 * @param response The response.
 * @returns Returns the headers.
 */
function flatHeaders(response: IncomingMessage): Record<string, string> {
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
): Promise<{ readonly response: IncomingMessage; readonly unverified: boolean }> {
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
    for (let hops: number = 0; ; hops += 1) {
      const url: URL = new URL(hop.url);
      if (!WEB_SCHEMES.has(url.protocol)) {
        throw new Error(`Refused to send a request to ${url.protocol}`);
      }
      const verify: boolean = shouldVerify(request, url);
      const tls: TlsConnectionOptions | null =
        url.protocol === 'https:' ? await material.optionsFor(url, verify) : null;
      unverified ||= tls !== null && !verify;
      const sent: { readonly response: IncomingMessage; readonly unverified: boolean } =
        await sendThrough(
          { url, method: hop.method, headers: withDefaults(hop.headers), body: hop.body },
          tls,
          await routesFor(url, request.proxy, system),
          request,
          material,
          proxies,
        );
      const response: IncomingMessage = sent.response;
      unverified ||= sent.unverified;
      const status: number = response.statusCode ?? 0;
      const location: string | undefined = response.headers.location;
      if (REDIRECT_STATUSES.has(status) && location !== undefined && request.followRedirects) {
        response.resume();
        if (hops >= maxRedirects) {
          throw new Error(`Stopped after ${maxRedirects} redirects`);
        }
        hop = redirected(hop, status, new URL(location, url).href);
        wasRedirected = true;
        continue;
      }
      const firstByteMs: number = performance.now() - started;
      const read: { readonly body: Uint8Array; readonly truncated: boolean } = await readBody(
        response,
        request.maxBodyBytes,
        request.signal,
      );
      const stated: number = Number(response.headers['content-length']);
      return {
        status,
        statusText: response.statusMessage ?? '',
        headers: flatHeaders(response),
        body: read.body,
        sizeBytes: Number.isFinite(stated) && stated > 0 ? stated : read.body.byteLength,
        truncated: read.truncated,
        finalUrl: hop.url,
        redirected: wasRedirected,
        firstByteMs,
        unverified,
      };
    }
  };
}
