import { Buffer } from 'node:buffer';
import { lookup as dnsLookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as httpRequest } from 'node:http';
import { connect as netConnect, isIP, isIPv4, type Socket } from 'node:net';
import type { ConnectionOptions } from 'node:tls';
import { connect as tlsConnect } from 'node:tls';
import type { ApiProxy } from '@shared/api/api-client-types';
import {
  type ApiProxyEndpoint,
  formatProxyAddress,
  MAX_PROXY_USERNAME_LENGTH,
  parseProxyAddress,
} from '@shared/api/api-proxy';
import type { TlsConnectionOptions } from './api-client-tls';

/**
 * One way a URL may be reached: through a proxy, signed in to with a username when there is one.
 */
export interface ProxyRoute {
  /**
   * Gets the proxy.
   */
  readonly endpoint: ApiProxyEndpoint;

  /**
   * Gets the username it is signed in to with, or undefined for none.
   */
  readonly username?: string;
}

/**
 * A route, or null to go directly.
 */
export type Route = ProxyRoute | null;

/**
 * What a proxy is signed in to with.
 */
export interface ProxyCredentials {
  /**
   * Gets the username.
   */
  readonly username: string;

  /**
   * Gets the password.
   */
  readonly password: string;
}

/**
 * Asks the system how a URL is reached, in the PAC format: entries such as `DIRECT`, `PROXY host:port`
 * or `SOCKS5 host:port`, separated by semicolons and tried in turn.
 */
export type SystemProxyResolver = (url: string) => Promise<string>;

/**
 * Looks a host name up, for a SOCKS5 proxy that is given addresses rather than names.
 */
export type HostLookup = (host: string) => Promise<string>;

/**
 * Looks a host name up the way the system does.
 * @param host The name.
 * @returns Returns a promise resolving its first address.
 */
export const systemLookup: HostLookup = async (host: string): Promise<string> =>
  (await dnsLookup(host)).address;

/**
 * Reports that a proxy could not be reached at all, so the next one the system named can be tried.
 * Nothing of the request has been sent when this is thrown.
 */
export class ProxyUnreachableError extends Error {
  /**
   * Initializes a new instance of the {@link ProxyUnreachableError} class.
   * @param proxy The proxy, as `scheme://host:port`.
   * @param options What caused it.
   */
  public constructor(proxy: string, options: ErrorOptions) {
    const cause: unknown = options.cause;
    super(
      `Couldn't reach the proxy at ${proxy}: ${cause instanceof Error ? cause.message : String(cause)}`,
      options,
    );
    this.name = 'ProxyUnreachableError';
  }
}

/**
 * Reports that a proxy failed before anything of the request was given to it (a SOCKS5 proxy that
 * didn't speak SOCKS5, didn't answer in time, or refused to sign in), so the next one the system
 * named can be tried. The message is the plain one, for when there is no next one.
 */
export class ProxyHandshakeError extends Error {
  /**
   * Initializes a new instance of the {@link ProxyHandshakeError} class.
   * @param cause What went wrong.
   */
  public constructor(cause: Error) {
    super(cause.message, { cause });
    this.name = 'ProxyHandshakeError';
  }
}

/**
 * How long a SOCKS5 proxy has to answer the whole handshake, in milliseconds.
 */
export const SOCKS_HANDSHAKE_TIMEOUT_MS: number = 10_000;

/**
 * What SOCKS5 replies mean (RFC 1928, section 6), by code.
 */
const SOCKS_REPLIES: Readonly<Record<number, string>> = {
  1: 'general failure',
  2: 'not allowed by its rules',
  3: 'network unreachable',
  4: 'host unreachable',
  5: 'connection refused',
  6: 'timed out',
  7: 'command not supported',
  8: 'address type not supported',
};

/**
 * The SOCKS protocol version this speaks.
 */
const SOCKS_VERSION: number = 0x05;

/**
 * The SOCKS5 method that signs in with nothing.
 */
const SOCKS_NO_AUTH: number = 0x00;

/**
 * The SOCKS5 method that signs in with a username and password (RFC 1929).
 */
const SOCKS_USER_PASS: number = 0x02;

/**
 * The SOCKS5 answer that none of the methods offered is acceptable.
 */
const SOCKS_NO_ACCEPTABLE: number = 0xff;

/**
 * The SOCKS5 address types.
 */
const SOCKS_IPV4: number = 0x01;
const SOCKS_DOMAIN: number = 0x03;
const SOCKS_IPV6: number = 0x04;

/**
 * Reads the system's answer about a URL as the routes to try, in order. `SOCKS` (which a PAC file
 * means as SOCKS4) is tried as SOCKS5, which most SOCKS proxies also speak; one that doesn't answer
 * the SOCKS5 greeting is passed over for the next entry, since nothing of the request has gone to it. SOCKS proxies the system names are given host names, as Chromium
 * gives them. Anything this build can't speak is skipped; an answer with nothing left goes directly.
 * @param answer The PAC answer.
 * @returns Returns the routes.
 */
export function parsePacResult(answer: string): readonly Route[] {
  const routes: Route[] = [];
  for (const entry of answer.split(';')) {
    const [kind, address]: string[] = entry.trim().split(/\s+/);
    const scheme: string | undefined = {
      PROXY: 'http',
      HTTPS: 'https',
      SOCKS: 'socks5h',
      SOCKS5: 'socks5h',
    }[kind.toUpperCase()];
    if (kind.toUpperCase() === 'DIRECT') {
      routes.push(null);
    } else if (scheme !== undefined && address !== undefined) {
      const endpoint: ApiProxyEndpoint | null = parseProxyAddress(`${scheme}://${address}`);
      if (endpoint !== null) {
        routes.push({ endpoint });
      }
    }
  }
  return routes.length === 0 ? [null] : routes;
}

/**
 * Determines whether a host is this machine.
 * @param hostname The URL's host name.
 * @returns Returns true for a loopback name or address.
 */
export function isLocalHost(hostname: string): boolean {
  const host: string = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    // Whole-address, because `127.example.com` is somebody else's server.
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

/**
 * Determines whether a host is on a Custom proxy's bypass list: whole names, or `*.` and `.` suffixes.
 * @param hostname The URL's host name.
 * @param bypass The list, separated by commas, semicolons or spaces.
 * @returns Returns true when the host goes direct.
 */
export function isBypassed(hostname: string, bypass: string): boolean {
  const host: string = hostname.toLowerCase();
  return bypass
    .split(/[\s,;]+/)
    .map((entry: string): string => entry.trim().toLowerCase())
    .some((entry: string): boolean => {
      if (entry.length === 0) {
        return false;
      }
      const suffix: string = entry.replace(/^\*/, '');
      return suffix.startsWith('.') ? host.endsWith(suffix) : host === entry;
    });
}

/**
 * Finds the ways a URL may be reached, in the order they are tried.
 * @param url The URL.
 * @param proxy How the request says to reach it.
 * @param system Asks the system.
 * @returns Returns a promise resolving the routes; null in the list is going directly.
 */
export async function routesFor(
  url: URL,
  proxy: ApiProxy,
  system: SystemProxyResolver,
): Promise<readonly Route[]> {
  if (proxy.mode === 'none' || isLocalHost(url.hostname)) {
    return [null];
  }
  if (proxy.mode === 'custom') {
    if (proxy.address.trim() === '' || isBypassed(url.hostname, proxy.bypass)) {
      return [null];
    }
    const endpoint: ApiProxyEndpoint | null = parseProxyAddress(proxy.address);
    if (endpoint === null) {
      throw new Error(
        // Not the address itself: one typed with a password in it must not reach the logs, the
        // history or the agent by way of this message.
        `The proxy address isn't one Studio can use. Give it as host:port, or as http://, https://, socks5:// or socks5h:// with a host and port, and put a username in its own field.`,
      );
    }
    const username: string = proxy.username?.trim() ?? '';
    return [username === '' ? { endpoint } : { endpoint, username }];
  }
  // The system's proxies are never given the Custom proxy's username or password.
  return parsePacResult(await system(url.href));
}

/**
 * Builds the `Proxy-Authorization` an HTTP or HTTPS proxy is signed in to with, as Basic.
 * @param credentials The username and password.
 * @returns Returns the header's value.
 */
export function basicProxyAuthorization(credentials: ProxyCredentials): string {
  return `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`, 'utf8').toString('base64')}`;
}

/**
 * Opens a connection to a proxy: TCP, and TLS for an HTTPS proxy. A failure before the TCP connection
 * is made is a {@link ProxyUnreachableError}; one after (such as the proxy's certificate failing to
 * verify) is not, because another proxy is no answer to it.
 * @param endpoint The proxy.
 * @param tls The TLS options for an HTTPS proxy, or null for any other.
 * @param signal Abandons the attempt.
 * @returns Returns a promise resolving the connected socket.
 */
export function connectToProxy(
  endpoint: ApiProxyEndpoint,
  tls: TlsConnectionOptions | null,
  signal: AbortSignal,
): Promise<Socket> {
  if (signal.aborted) {
    return Promise.reject(signal.reason as Error);
  }
  const label: string = formatProxyAddress(endpoint);
  return new Promise<Socket>(
    (resolve: (socket: Socket) => void, reject: (reason: unknown) => void): void => {
      let connected: boolean = false;
      const socket: Socket =
        tls === null
          ? netConnect({ host: endpoint.host, port: endpoint.port })
          : tlsConnect({
              ...(tls as ConnectionOptions),
              host: endpoint.host,
              port: endpoint.port,
              ...(isIP(endpoint.host) === 0 ? { servername: endpoint.host } : {}),
            });
      const onAbort: () => void = (): void => {
        socket.destroy(signal.reason as Error);
      };
      const settle: () => void = (): void => {
        signal.removeEventListener('abort', onAbort);
        socket.off('error', onError);
      };
      const onError: (error: Error) => void = (error: Error): void => {
        settle();
        reject(
          connected || signal.aborted ? error : new ProxyUnreachableError(label, { cause: error }),
        );
      };
      signal.addEventListener('abort', onAbort, { once: true });
      socket.once('connect', (): void => {
        connected = true;
        if (tls === null) {
          settle();
          resolve(socket);
        }
      });
      socket.once('secureConnect', (): void => {
        settle();
        resolve(socket);
      });
      socket.once('error', onError);
    },
  );
}

/**
 * Reads exactly so many bytes from a socket, without leaving it flowing: what follows is read by
 * whatever the socket is handed to next.
 * @param socket The socket.
 * @param length The bytes to read.
 * @param what What is being read, for the error when the connection closes first.
 * @returns Returns a promise resolving the bytes.
 */
async function readExactly(socket: Socket, length: number, what: string): Promise<Buffer> {
  for (;;) {
    const chunk: Buffer | null = socket.read(length) as Buffer | null;
    if (chunk !== null) {
      if (chunk.length < length) {
        throw new Error(`${what} closed the connection`);
      }
      return chunk;
    }
    if (socket.readableEnded || socket.destroyed) {
      throw new Error(`${what} closed the connection`);
    }
    await new Promise<void>((resolve: () => void, reject: (reason: unknown) => void): void => {
      const done: () => void = (): void => {
        socket.off('readable', onReadable);
        socket.off('end', onEnd);
        socket.off('close', onEnd);
        socket.off('error', onError);
      };
      const onReadable: () => void = (): void => {
        done();
        resolve();
      };
      const onEnd: () => void = (): void => {
        done();
        resolve();
      };
      const onError: (error: Error) => void = (error: Error): void => {
        done();
        reject(error);
      };
      socket.once('readable', onReadable);
      socket.once('end', onEnd);
      socket.once('close', onEnd);
      socket.once('error', onError);
    });
  }
}

/**
 * Writes an IPv6 address as its sixteen bytes.
 * @param address The address, without brackets.
 * @returns Returns the bytes.
 */
export function ipv6Bytes(address: string): Buffer {
  let text: string = address.replace(/%.*$/, '');
  // A trailing IPv4 address is two groups.
  const v4: RegExpExecArray | null = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4 !== null) {
    const [a, b, c, d]: number[] = v4[1].split('.').map(Number);
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail]: string[] = text.includes('::') ? text.split('::') : [text, ''];
  const left: string[] = head === '' ? [] : head.split(':');
  const right: string[] = tail === '' ? [] : tail.split(':');
  const groups: string[] = [
    ...left,
    ...new Array<string>(8 - left.length - right.length).fill('0'),
    ...right,
  ];
  const bytes: Buffer = Buffer.alloc(16);
  groups.forEach((group: string, index: number): void => {
    bytes.writeUInt16BE(parseInt(group, 16), index * 2);
  });
  return bytes;
}

/**
 * Writes where a SOCKS5 proxy is asked to connect: an address, or a name for the proxy to look up.
 * @param host The host.
 * @returns Returns the address type and the address.
 */
function socksAddress(host: string): Buffer {
  if (isIPv4(host)) {
    return Buffer.from([SOCKS_IPV4, ...host.split('.').map(Number)]);
  }
  if (isIP(host) === 6) {
    return Buffer.concat([Buffer.from([SOCKS_IPV6]), ipv6Bytes(host)]);
  }
  const name: Buffer = Buffer.from(host, 'utf8');
  if (name.length > 255) {
    throw new Error(`${host} is too long a name to give a SOCKS proxy`);
  }
  return Buffer.concat([Buffer.from([SOCKS_DOMAIN, name.length]), name]);
}

/**
 * Signs in to a SOCKS5 proxy with a username and password (RFC 1929).
 * @param socket The connection to the proxy.
 * @param label The proxy, for messages.
 * @param credentials The username and password.
 * @returns Returns a promise resolving once signed in.
 */
async function socksSignIn(
  socket: Socket,
  label: string,
  credentials: ProxyCredentials,
): Promise<void> {
  const username: Buffer = Buffer.from(credentials.username, 'utf8');
  const password: Buffer = Buffer.from(credentials.password, 'utf8');
  if (username.length > MAX_PROXY_USERNAME_LENGTH || password.length > 255) {
    throw new Error(`The username or password for the SOCKS proxy at ${label} is too long`);
  }
  socket.write(
    Buffer.concat([
      Buffer.from([0x01, username.length]),
      username,
      Buffer.from([password.length]),
      password,
    ]),
  );
  const [version, status]: Buffer = await readExactly(socket, 2, `The SOCKS proxy at ${label}`);
  if (version !== 0x01) {
    throw new Error(`The SOCKS proxy at ${label} answered the sign-in with something else`);
  }
  if (status !== 0x00) {
    throw new Error(`The SOCKS proxy at ${label} didn't accept the username and password`);
  }
}

/**
 * Greets a SOCKS5 proxy and signs in if it asks: everything before the CONNECT command, so nothing
 * of the request has been given to it yet.
 * @param socket The connection to the proxy.
 * @param label The proxy, for messages.
 * @param credentials The username and password, or null for none.
 * @returns Returns a promise resolving once the proxy will take a command.
 */
async function socksGreet(
  socket: Socket,
  label: string,
  credentials: ProxyCredentials | null,
): Promise<void> {
  const methods: readonly number[] =
    credentials === null ? [SOCKS_NO_AUTH] : [SOCKS_NO_AUTH, SOCKS_USER_PASS];
  socket.write(Buffer.from([SOCKS_VERSION, methods.length, ...methods]));
  const [version, method]: Buffer = await readExactly(socket, 2, `The SOCKS proxy at ${label}`);
  if (version !== SOCKS_VERSION) {
    throw new Error(`${label} isn't a SOCKS5 proxy`);
  }
  if (method === SOCKS_NO_AUTH) {
    return;
  }
  if (method === SOCKS_USER_PASS && credentials !== null) {
    await socksSignIn(socket, label, credentials);
    return;
  }
  if (method === SOCKS_USER_PASS || (method === SOCKS_NO_ACCEPTABLE && credentials === null)) {
    throw new Error(`The SOCKS proxy at ${label} needs a username and password`);
  }
  throw new Error(
    method === SOCKS_NO_ACCEPTABLE
      ? `The SOCKS proxy at ${label} accepts no way of signing in that Studio offers`
      : `The SOCKS proxy at ${label} chose a way of signing in that Studio didn't offer`,
  );
}

/**
 * Reads a SOCKS5 proxy's answer to CONNECT, refusing one that isn't SOCKS5 or names an address type
 * there is none of.
 * @param socket The connection to the proxy.
 * @param label The proxy, for messages.
 * @param host The host asked for.
 * @param port The port asked for.
 * @returns Returns a promise resolving once the answer is read and the proxy connected.
 */
async function socksReply(
  socket: Socket,
  label: string,
  host: string,
  port: number,
): Promise<void> {
  const what: string = `The SOCKS proxy at ${label}`;
  const [version, reply, , type]: Buffer = await readExactly(socket, 4, what);
  if (version !== SOCKS_VERSION) {
    throw new Error(`The SOCKS proxy at ${label} answered with something other than SOCKS5`);
  }
  if (reply !== 0x00) {
    throw new Error(
      `The SOCKS proxy at ${label} couldn't connect to ${host}:${port}: ${SOCKS_REPLIES[reply] ?? 'refused'} (${reply})`,
    );
  }
  // The address the proxy connected from, which nothing here needs, then its port.
  let length: number;
  if (type === SOCKS_IPV4) {
    length = 4;
  } else if (type === SOCKS_IPV6) {
    length = 16;
  } else if (type === SOCKS_DOMAIN) {
    length = (await readExactly(socket, 1, what)).readUInt8(0);
  } else {
    throw new Error(`The SOCKS proxy at ${label} answered with an address of unknown type ${type}`);
  }
  await readExactly(socket, length + 2, what);
}

/**
 * Asks a SOCKS5 proxy (RFC 1928) to connect to a host, signing in first if it asks. Over `socks5` a
 * name is looked up here and the proxy is given the address; over `socks5h` the proxy is given the
 * name, so it is looked up where the proxy is. The whole handshake has {@link timeoutMs}; a failure
 * before the CONNECT command is a {@link ProxyHandshakeError}, so another proxy can be tried.
 * @param socket The connection to the proxy.
 * @param endpoint The proxy.
 * @param host The host to reach.
 * @param port The port to reach.
 * @param credentials The username and password, or null for none.
 * @param lookup Looks a name up, for `socks5`.
 * @param timeoutMs How long the proxy has to answer, in milliseconds.
 * @returns Returns a promise resolving once the proxy is connected; the socket then carries the
 * connection to the host.
 */
export async function socksConnect(
  socket: Socket,
  endpoint: ApiProxyEndpoint,
  host: string,
  port: number,
  credentials: ProxyCredentials | null,
  lookup: HostLookup,
  timeoutMs: number = SOCKS_HANDSHAKE_TIMEOUT_MS,
): Promise<void> {
  const label: string = formatProxyAddress(endpoint);
  const target: string =
    endpoint.scheme === 'socks5' && isIP(host) === 0 ? await lookup(host) : host;
  const timedOut: Error = new Error(`The SOCKS proxy at ${label} didn't answer in time`);
  let expired: boolean = false;
  const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
    expired = true;
    socket.destroy(timedOut);
  }, timeoutMs);
  try {
    try {
      await socksGreet(socket, label, credentials);
    } catch (error: unknown) {
      throw new ProxyHandshakeError(
        expired ? timedOut : error instanceof Error ? error : new Error(String(error)),
      );
    }
    const portBytes: Buffer = Buffer.alloc(2);
    portBytes.writeUInt16BE(port);
    socket.write(
      Buffer.concat([Buffer.from([SOCKS_VERSION, 0x01, 0x00]), socksAddress(target), portBytes]),
    );
    try {
      await socksReply(socket, label, host, port);
    } catch (error: unknown) {
      throw expired ? timedOut : error;
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Describes a 407 from a proxy plainly: it wants a username and password, or didn't take the ones
 * given.
 * @param label The proxy.
 * @param signedIn Whether a username and password were given.
 * @returns Returns the error.
 */
export function proxyAuthenticationError(label: string, signedIn: boolean): Error {
  return new Error(
    signedIn
      ? `The proxy at ${label} didn't accept the username and password (407 Proxy Authentication Required)`
      : `The proxy at ${label} needs a username and password (407 Proxy Authentication Required). Set them with the proxy's address in Settings, or in the collection's proxy.`,
  );
}

/**
 * Asks an HTTP or HTTPS proxy, over a connection already open to it, for a tunnel to a host.
 * @param socket The connection to the proxy.
 * @param endpoint The proxy.
 * @param host The host to reach.
 * @param port The port to reach.
 * @param authorization The `Proxy-Authorization` to sign in with, or null for none.
 * @param signal Abandons the attempt.
 * @returns Returns a promise resolving the tunnelled socket.
 */
export function openTunnel(
  socket: Socket,
  endpoint: ApiProxyEndpoint,
  host: string,
  port: number,
  authorization: string | null,
  signal: AbortSignal,
): Promise<Socket> {
  const label: string = formatProxyAddress(endpoint);
  const authority: string = isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
  return new Promise<Socket>(
    (resolve: (socket: Socket) => void, reject: (reason: unknown) => void): void => {
      const connect: ClientRequest = httpRequest({
        createConnection: (): Socket => socket,
        method: 'CONNECT',
        path: authority,
        headers: {
          host: authority,
          ...(authorization === null ? {} : { 'proxy-authorization': authorization }),
        },
      });
      const onAbort: () => void = (): void => {
        connect.destroy(signal.reason as Error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      connect.once('connect', (response: IncomingMessage, tunnel: Socket): void => {
        signal.removeEventListener('abort', onAbort);
        if (response.statusCode === 200) {
          resolve(tunnel);
          return;
        }
        tunnel.destroy();
        reject(
          response.statusCode === 407
            ? proxyAuthenticationError(label, authorization !== null)
            : new Error(`The proxy at ${label} refused the tunnel: ${response.statusCode}`),
        );
      });
      // A proxy that answers CONNECT with an ordinary response, without a tunnel.
      connect.once('response', (response: IncomingMessage): void => {
        signal.removeEventListener('abort', onAbort);
        response.resume();
        reject(
          response.statusCode === 407
            ? proxyAuthenticationError(label, authorization !== null)
            : new Error(`The proxy at ${label} refused the tunnel: ${response.statusCode}`),
        );
      });
      connect.once('error', (error: Error): void => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
      connect.end();
    },
  );
}
