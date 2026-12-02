/**
 * The API Explorer's proxies (#1674): reading a proxy's address, naming its password for the secure
 * store, and cleaning what a collection file says about its proxy. Platform-neutral, so the renderer
 * and the main process read an address the same way.
 *
 * A proxy's password never travels with its address. The address may carry a username; the password is
 * handed to the main process once and kept there.
 */
import type { ApiCollectionProxy, ApiProxy } from './api-client-types';

/**
 * The kinds of proxy a request can go through. `socks5h` is SOCKS5 with the proxy looking names up.
 */
export type ApiProxyScheme = 'http' | 'https' | 'socks5' | 'socks5h';

/**
 * A proxy, as read from an address.
 */
export interface ApiProxyEndpoint {
  /**
   * Gets which kind of proxy it is.
   */
  readonly scheme: ApiProxyScheme;

  /**
   * Gets its host name or address, without an IPv6 address's brackets.
   */
  readonly host: string;

  /**
   * Gets its port.
   */
  readonly port: number;
}

/**
 * Holds the port a proxy address without one is reached on, by kind.
 */
const DEFAULT_PROXY_PORTS: Readonly<Record<ApiProxyScheme, number>> = {
  http: 80,
  https: 443,
  socks5: 1080,
  socks5h: 1080,
};

/**
 * Holds the longest address, username or bypass list accepted from a collection file.
 */
const MAX_FIELD_LENGTH: number = 1024;

/**
 * Holds the longest username a proxy can be given: SOCKS5 carries its length in one byte.
 */
export const MAX_PROXY_USERNAME_LENGTH: number = 255;

/**
 * Matches the control characters no address, username or bypass list written in a file may hold.
 */
// eslint-disable-next-line no-control-regex -- Matching control characters is the point.
const CONTROL_CHARACTERS: RegExp = /[\u0000-\u001f\u007f]/;

/**
 * Determines whether a scheme is one this build speaks.
 * @param scheme The scheme, without its colon.
 * @returns Returns true when it is.
 */
function isProxyScheme(scheme: string): scheme is ApiProxyScheme {
  return scheme === 'http' || scheme === 'https' || scheme === 'socks5' || scheme === 'socks5h';
}

/**
 * Reads a proxy's address: `host:port` for an HTTP proxy, or `scheme://host:port`. An address that
 * carries a password, a path, or anything else is not one: a password belongs in the secure store.
 * @param address The address as typed.
 * @returns Returns the proxy, or null when the address is not one.
 */
export function parseProxyAddress(address: string): ApiProxyEndpoint | null {
  const text: string = address.trim();
  if (text === '' || CONTROL_CHARACTERS.test(text) || /\s/.test(text)) {
    return null;
  }
  const withScheme: string = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  const scheme: string = url.protocol.slice(0, -1).toLowerCase();
  if (
    !isProxyScheme(scheme) ||
    url.username !== '' ||
    url.password !== '' ||
    (url.pathname !== '' && url.pathname !== '/') ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    return null;
  }
  const host: string = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '') {
    return null;
  }
  return { scheme, host, port: Number(url.port) || DEFAULT_PROXY_PORTS[scheme] };
}

/**
 * Writes a proxy's address the one way it is remembered and shown.
 * @param endpoint The proxy.
 * @returns Returns `scheme://host:port`, an IPv6 address in brackets.
 */
export function formatProxyAddress(endpoint: ApiProxyEndpoint): string {
  const host: string = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  return `${endpoint.scheme}://${host}:${endpoint.port}`;
}

/**
 * Names the password of a username on a proxy, as the main process keeps it. SOCKS5 with and without
 * the proxy looking names up is the same server, so the two share it; an HTTP and an HTTPS proxy on
 * the same host don't, so a password given for one is never sent in the clear to the other.
 * @param endpoint The proxy.
 * @param username The username.
 * @returns Returns the key.
 */
export function proxyCredentialKey(endpoint: ApiProxyEndpoint, username: string): string {
  const scheme: ApiProxyScheme = endpoint.scheme === 'socks5h' ? 'socks5' : endpoint.scheme;
  const host: string = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  return `${scheme}://${encodeURIComponent(username)}@${host}:${endpoint.port}`;
}

/**
 * Names the password of a username on a proxy given by its address, as typed.
 * @param address The proxy's address.
 * @param username The username.
 * @returns Returns the key, or null while the address is not one or there is no username.
 */
export function proxyCredentialKeyFor(address: string, username: string): string | null {
  const endpoint: ApiProxyEndpoint | null = parseProxyAddress(address);
  const name: string = username.trim();
  return endpoint === null || name === '' || name.length > MAX_PROXY_USERNAME_LENGTH
    ? null
    : proxyCredentialKey(endpoint, name);
}

/**
 * Determines whether a value is a key {@link proxyCredentialKey} could have made.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isProxyCredentialKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_FIELD_LENGTH) {
    return false;
  }
  const match: RegExpExecArray | null = /^([a-z0-9]+):\/\/([^@/]*)@(.+)$/.exec(value);
  if (match === null) {
    return false;
  }
  const [, scheme, username, rest]: string[] = match;
  const endpoint: ApiProxyEndpoint | null = parseProxyAddress(`${scheme}://${rest}`);
  let decoded: string;
  try {
    decoded = decodeURIComponent(username);
  } catch {
    return false;
  }
  return endpoint !== null && proxyCredentialKey(endpoint, decoded) === value;
}

/**
 * Names a proxy for the question that asks before a collection sends through it, and for remembering
 * the answer: its address, and the username it signs in with.
 * @param proxy The collection's proxy.
 * @returns Returns the name, or null when the collection's proxy is not one Studio can use.
 */
export function describeCollectionProxy(proxy: ApiCollectionProxy): string | null {
  if (proxy.mode !== 'custom') {
    return null;
  }
  const endpoint: ApiProxyEndpoint | null = parseProxyAddress(proxy.address);
  if (endpoint === null) {
    return null;
  }
  const username: string = proxy.username ?? '';
  return username === ''
    ? formatProxyAddress(endpoint)
    : formatProxyAddress(endpoint).replace('://', `://${encodeURIComponent(username)}@`);
}

/**
 * Determines whether a collection's proxy is the one Settings already sends through, with the same
 * username. Its bypass list is not compared: {@link collectionRoute} asks about one separately.
 * @param proxy The collection's proxy.
 * @param settings The proxy Settings says.
 * @returns Returns true when they are the same.
 */
export function isSettingsProxy(proxy: ApiCollectionProxy, settings: ApiProxy): boolean {
  if (proxy.mode !== 'custom' || settings.mode !== 'custom') {
    return false;
  }
  const own: string | null = describeCollectionProxy(proxy);
  return (
    own !== null &&
    own ===
      describeCollectionProxy({
        mode: 'custom',
        address: settings.address,
        bypass: '',
        ...(settings.username === undefined ? {} : { username: settings.username }),
      })
  );
}

/**
 * How a collection file would change the way its requests go, as the allow question names it.
 */
export interface ApiCollectionRoute {
  /**
   * Gets the proxy the collection sends through, as {@link describeCollectionProxy} names it, or null
   * when it sends directly what Settings would send through a proxy.
   */
  readonly via: string | null;

  /**
   * Gets the hosts the collection reaches directly, as its file lists them, or empty for none.
   */
  readonly bypass: string;
}

/**
 * Finds what a collection's own proxy changes that the user should be asked about: sending through a
 * proxy of the file's choosing, sending directly what Settings would send through a proxy, or a
 * bypass list of the file's that takes hosts off the proxy. Using the very proxy Settings uses, with
 * no bypass list of its own, changes nothing.
 * @param proxy The collection's proxy.
 * @param settings The proxy Settings says.
 * @returns Returns what to ask about, or null when there is nothing to ask (or the collection's
 * proxy isn't one Studio can use, in which case nothing is sent anyway).
 */
export function collectionRoute(
  proxy: ApiCollectionProxy,
  settings: ApiProxy,
): ApiCollectionRoute | null {
  if (proxy.mode === 'none') {
    return settings.mode === 'none' ? null : { via: null, bypass: '' };
  }
  const via: string | null = describeCollectionProxy(proxy);
  const bypass: string = proxy.bypass.trim();
  if (via === null || (bypass === '' && isSettingsProxy(proxy, settings))) {
    return null;
  }
  return { via, bypass };
}

/**
 * Names a collection route for remembering that it was allowed, or set by the user.
 * @param route The route.
 * @returns Returns the key.
 */
export function collectionRouteKey(route: ApiCollectionRoute): string {
  return `${route.via ?? 'DIRECT'}#${route.bypass}`;
}

/**
 * Names the route a collection's own proxy takes, the way {@link collectionRouteKey} names it, for
 * recording that the user set it.
 * @param proxy The collection's proxy.
 * @returns Returns the key, or null when the proxy isn't one Studio can use.
 */
export function collectionProxyKey(proxy: ApiCollectionProxy): string | null {
  if (proxy.mode === 'none') {
    return collectionRouteKey({ via: null, bypass: '' });
  }
  const via: string | null = describeCollectionProxy(proxy);
  return via === null ? null : collectionRouteKey({ via, bypass: proxy.bypass.trim() });
}

/**
 * Reads a text field of a collection's proxy.
 * @param value The field as read.
 * @returns Returns the text, trimmed, or null when it is not text that may be kept.
 */
function textField(value: unknown): string | null {
  if (typeof value !== 'string' || CONTROL_CHARACTERS.test(value)) {
    return null;
  }
  const text: string = value.trim();
  return text.length <= MAX_FIELD_LENGTH ? text : null;
}

/**
 * Cleans a collection's proxy read from a file: only `none`, or a custom proxy with an address of
 * sensible length, and nothing else it says.
 * @param value The value as read.
 * @returns Returns the proxy, or undefined for what Settings says.
 */
export function sanitizeCollectionProxy(value: unknown): ApiCollectionProxy | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const proxy: Partial<Record<'mode' | 'address' | 'bypass' | 'username', unknown>> = value;
  if (proxy.mode === 'none') {
    return { mode: 'none' };
  }
  if (proxy.mode !== 'custom') {
    return undefined;
  }
  const address: string | null = textField(proxy.address);
  const bypass: string = textField(proxy.bypass) ?? '';
  const username: string = textField(proxy.username) ?? '';
  if (address === null || address === '') {
    return undefined;
  }
  return {
    mode: 'custom',
    address,
    bypass,
    ...(username === '' || username.length > MAX_PROXY_USERNAME_LENGTH ? {} : { username }),
  };
}
