import { createHmac } from 'node:crypto';
import type { HttpOAuth1Auth, OAuth1SignatureMethod } from '@shared/api/api-auth-types';
import { isLoopbackName } from './oauth2-tokens';
import { queryPairs, rfc3986 } from './percent-encoding';

/**
 * OAuth 1.0a request signing (RFC 5849 §3.4): the signature base string from the method, the address
 * and every parameter the request carries, and the signature over it.
 */

/**
 * Describes the request a signature covers.
 */
export interface OAuth1Request {
  /**
   * Gets the HTTP method.
   */
  readonly method: string;

  /**
   * Gets the absolute address, query included.
   */
  readonly url: string;

  /**
   * Gets the body's form parameters, decoded, when the body is `application/x-www-form-urlencoded`;
   * empty otherwise, since no other body is signed.
   */
  readonly form: readonly (readonly [string, string])[];
}

/**
 * Describes the secrets a signature is made with.
 */
export interface OAuth1Secrets {
  /**
   * Gets the consumer secret.
   */
  readonly consumerSecret: string;

  /**
   * Gets the token secret; empty for none.
   */
  readonly tokenSecret: string;
}

/**
 * Builds the signature base string (§3.4.1): the method, the base address and the normalised
 * parameters, each percent-encoded and joined by `&`.
 * @param request The request.
 * @param oauth The `oauth_*` parameters, without `oauth_signature`.
 * @returns Returns the base string.
 */
export function signatureBaseString(
  request: OAuth1Request,
  oauth: readonly (readonly [string, string])[],
): string {
  const url: URL = new URL(request.url);
  const parameters: readonly (readonly [string, string])[] = [
    ...queryPairs(url.search.slice(1), true),
    ...request.form,
    ...oauth,
  ];
  return [
    rfc3986(request.method.toUpperCase()),
    rfc3986(baseUri(url)),
    rfc3986(normalise(parameters)),
  ].join('&');
}

/**
 * Signs a base string (§3.4.2–3.4.4).
 * @param method How it is signed.
 * @param baseString The base string; unused by PLAINTEXT.
 * @param secrets The secrets.
 * @returns Returns the signature.
 */
export function oauth1Signature(
  method: OAuth1SignatureMethod,
  baseString: string,
  secrets: OAuth1Secrets,
): string {
  const key: string = `${rfc3986(secrets.consumerSecret)}&${rfc3986(secrets.tokenSecret)}`;
  switch (method) {
    case 'PLAINTEXT':
      return key;
    case 'HMAC-SHA256':
      return createHmac('sha256', key).update(baseString, 'utf8').digest('base64');
    case 'HMAC-SHA1':
      return createHmac('sha1', key).update(baseString, 'utf8').digest('base64');
  }
}

/**
 * Signs a request and writes its `Authorization` header (§3.5.1).
 * @param request The request.
 * @param auth The scheme, its references substituted.
 * @param fresh The nonce and the timestamp, in seconds.
 * @returns Returns the header's value.
 * @throws {@link Error} When PLAINTEXT would send the secrets in the clear: to anything but an
 * `https://` address or this machine (RFC 5849 §3.4.4).
 */
export function oauth1Authorization(
  request: OAuth1Request,
  auth: Omit<HttpOAuth1Auth, 'kind'>,
  fresh: { readonly nonce: string; readonly timestamp: number },
): string {
  if (auth.signatureMethod === 'PLAINTEXT' && !isPrivateChannel(request.url)) {
    throw new Error(
      'OAuth 1.0 PLAINTEXT sends the secrets as they are, so Studio uses it only over https:// (or to this computer). Use HMAC-SHA1 or HMAC-SHA256, or an https:// address.',
    );
  }
  const oauth: [string, string][] = [
    ['oauth_consumer_key', auth.consumerKey],
    ['oauth_nonce', fresh.nonce],
    ['oauth_signature_method', auth.signatureMethod],
    ['oauth_timestamp', String(fresh.timestamp)],
    ...(auth.token === '' ? [] : [['oauth_token', auth.token] as [string, string]]),
    ['oauth_version', '1.0'],
  ];
  const signature: string = oauth1Signature(
    auth.signatureMethod,
    auth.signatureMethod === 'PLAINTEXT' ? '' : signatureBaseString(request, oauth),
    auth,
  );
  const parameters: string = [
    ...(auth.realm === '' ? [] : [`realm="${auth.realm.replace(/["\\]/g, '')}"`]),
    ...[...oauth, ['oauth_signature', signature] as [string, string]].map(
      ([name, value]: [string, string]): string => `${rfc3986(name)}="${rfc3986(value)}"`,
    ),
  ].join(', ');
  return `OAuth ${parameters}`;
}

/**
 * Determines whether an address keeps what is sent to it from the network: HTTPS, or this machine.
 * @param address The address.
 * @returns Returns true when it does.
 */
function isPrivateChannel(address: string): boolean {
  const url: URL = new URL(address);
  return url.protocol === 'https:' || isLoopbackName(url.hostname);
}

/**
 * Writes the base string URI (§3.4.1.2): the scheme and host in lower case, the port only when it
 * isn't the scheme's, and the path; no query, no fragment.
 * @param url The address.
 * @returns Returns the base URI.
 */
function baseUri(url: URL): string {
  // The WHATWG URL already lower-cases the scheme and host and drops a default port.
  return `${url.protocol}//${url.host}${url.pathname === '' ? '/' : url.pathname}`;
}

/**
 * Normalises the parameters (§3.4.1.3.2): each name and value encoded, sorted by name and then by
 * value, joined as `name=value` pairs by `&`.
 * @param parameters The parameters, decoded.
 * @returns Returns the normalised parameters.
 */
function normalise(parameters: readonly (readonly [string, string])[]): string {
  return parameters
    .map(([name, value]: readonly [string, string]): [string, string] => [
      rfc3986(name),
      rfc3986(value),
    ])
    .sort(([nameA, valueA]: [string, string], [nameB, valueB]: [string, string]): number =>
      nameA === nameB ? byCodeUnit(valueA, valueB) : byCodeUnit(nameA, nameB),
    )
    .map(([name, value]: [string, string]): string => `${name}=${value}`)
    .join('&');
}

/**
 * Compares two encoded strings by their code units, which for ASCII is by byte as RFC 5849 sorts.
 * @param a The first.
 * @param b The second.
 * @returns Returns a negative number, zero or a positive number.
 */
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
