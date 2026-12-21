import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import type { ApiHeaderLine } from '@shared/api/api-client-bytes';

/**
 * What the transport records of each hop of a send (#1672): the cookies a jar adds and keeps, the
 * response's headers a line each, and the request's headers as the timeline shows them. Kept apart from
 * the transport so the transport only has to call them.
 */

/**
 * Defines the cookie jar a send goes with: what it adds to each hop, redirects included, and what it
 * keeps of each answer.
 */
export interface TransportCookies {
  /**
   * Builds the `Cookie` header a hop to a URL carries from the jar.
   * @param url The hop's URL.
   * @returns Returns the header's value, or undefined when no cookie applies.
   */
  header(url: URL): string | undefined;

  /**
   * Keeps the cookies an answer set.
   * @param url The URL that answered.
   * @param setCookies The answer's `Set-Cookie` headers.
   */
  store(url: URL, setCookies: readonly string[]): void;
}

/**
 * The headers whose values are credentials, masked in what the timeline shows: a token the main
 * process added (OAuth 2.0, a signature) must not reach the renderer that way.
 */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set<string>([
  'authorization',
  'proxy-authorization',
]);

/**
 * Stands for a credential's value in the timeline.
 */
export const MASK: string = '••••';

/**
 * Adds a jar's cookies to a hop's headers: after any the request set itself, in the one `Cookie`
 * header a request has.
 * @param headers The hop's headers.
 * @param jar The jar's `Cookie` value for the hop, or undefined for none.
 * @returns Returns the headers to send.
 */
export function withJarCookies(
  headers: Readonly<Record<string, string>>,
  jar: string | undefined,
): Readonly<Record<string, string>> {
  if (jar === undefined) {
    return headers;
  }
  const own: string | undefined = Object.keys(headers).find(
    (name: string): boolean => name.toLowerCase() === 'cookie',
  );
  if (own === undefined) {
    return { ...headers, cookie: jar };
  }
  const typed: string = headers[own].trim();
  return { ...headers, [own]: typed === '' ? jar : `${typed}; ${jar}` };
}

/**
 * Reads an answer's `Set-Cookie` headers.
 * @param headers The answer's headers.
 * @returns Returns each one's value.
 */
export function setCookiesOf(headers: IncomingHttpHeaders): readonly string[] {
  const value: string | string[] | undefined = headers['set-cookie'];
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

/**
 * Lists an HTTP/1 answer's headers a line each, as they came, from Node's flat list of names and
 * values.
 * @param raw The answer's raw headers: a name, then its value, and so on.
 * @returns Returns the lines.
 */
export function rawLines(raw: readonly string[]): ApiHeaderLine[] {
  const lines: ApiHeaderLine[] = [];
  for (let index: number = 0; index + 1 < raw.length; index += 2) {
    lines.push([raw[index].toLowerCase(), raw[index + 1]]);
  }
  return lines;
}

/**
 * Lists headers a line each: a repeated header (an array) as a line per value.
 * @param headers The headers.
 * @returns Returns the lines.
 */
export function headerLines(headers: IncomingHttpHeaders | OutgoingHttpHeaders): ApiHeaderLine[] {
  const lines: ApiHeaderLine[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    for (const one of Array.isArray(value) ? value : [value]) {
      lines.push([name.toLowerCase(), String(one)]);
    }
  }
  return lines;
}

/**
 * Masks a credential's value, keeping its scheme (`Bearer`, `Basic`, `AWS4-HMAC-SHA256`) so the
 * timeline still says what kind of credential went.
 * @param value The value.
 * @returns Returns the masked value.
 */
export function maskedCredential(value: string): string {
  const space: number = value.trim().indexOf(' ');
  return space < 0 ? MASK : `${value.trim().slice(0, space)} ${MASK}`;
}

/**
 * Masks a `Cookie` header's values, keeping each cookie's name: a session cookie is a credential.
 * @param value The header's value.
 * @returns Returns the masked value.
 */
export function maskedCookies(value: string): string {
  return value
    .split(';')
    .map((pair: string): string => {
      const equals: number = pair.indexOf('=');
      return equals < 0 ? MASK : `${pair.slice(0, equals).trim()}=${MASK}`;
    })
    .join('; ');
}

/**
 * Lists a hop's request headers as the timeline shows them: a line each, a credential's value masked
 * and each cookie's value too.
 * @param headers The headers that went.
 * @returns Returns the lines.
 */
export function shownRequestHeaders(headers: OutgoingHttpHeaders): ApiHeaderLine[] {
  return headerLines(headers).map(([name, value]: ApiHeaderLine): ApiHeaderLine => {
    if (CREDENTIAL_HEADERS.has(name)) {
      return [name, maskedCredential(value)];
    }
    return name === 'cookie' ? [name, maskedCookies(value)] : [name, value];
  });
}

/**
 * Counts a body's bytes.
 * @param body The body, or null for none.
 * @returns Returns how many bytes it is.
 */
export function bodyLength(body: string | Uint8Array | null): number {
  if (body === null) {
    return 0;
  }
  return typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
}
