/**
 * The API Explorer's cookies (#1672): reading a `Set-Cookie` and keeping cookies the way a browser
 * does (RFC 6265), so a collection that signs in once is signed in for the requests after it. Plain
 * logic with no Node or Angular in it: the main process keeps one jar per collection, and the renderer
 * only ever sees what a jar holds when the user looks.
 */

/**
 * One cookie as a jar keeps it.
 */
export interface ApiCookie {
  /**
   * Gets the cookie's name.
   */
  readonly name: string;

  /**
   * Gets the cookie's value.
   */
  readonly value: string;

  /**
   * Gets the domain it is sent to, lower-cased, without a leading dot.
   */
  readonly domain: string;

  /**
   * Gets a value indicating whether it is sent to {@link domain} alone, not the names under it: true
   * when the server set no Domain.
   */
  readonly hostOnly: boolean;

  /**
   * Gets the path it is sent under.
   */
  readonly path: string;

  /**
   * Gets a value indicating whether it is sent only over HTTPS.
   */
  readonly secure: boolean;

  /**
   * Gets a value indicating whether the server marked it HttpOnly. A browser hides such a cookie from a
   * page's scripts; the API Explorer has no page, so it is only shown.
   */
  readonly httpOnly: boolean;

  /**
   * Gets when it expires, in epoch milliseconds, or undefined for a cookie that lasts the session.
   */
  readonly expires?: number;

  /**
   * Gets its SameSite attribute as the server wrote it, or undefined for none.
   */
  readonly sameSite?: string;

  /**
   * Gets when it was first set, in epoch milliseconds, which orders cookies of the same path.
   */
  readonly created: number;
}

/**
 * The most cookies one jar keeps; the oldest go first beyond it.
 */
export const MAX_JAR_COOKIES: number = 300;

/**
 * The most cookies one domain keeps; the oldest of that domain go first beyond it.
 */
const MAX_DOMAIN_COOKIES: number = 50;

/**
 * The longest name and value together a cookie may have, as browsers limit it.
 */
const MAX_COOKIE_BYTES: number = 4096;

/**
 * The longest `Set-Cookie` read: a longer one is ignored rather than cut.
 */
const MAX_SET_COOKIE_LENGTH: number = 8192;

/**
 * Determines whether a host is this machine, where a Secure cookie may go over plain HTTP, as browsers
 * allow for local development.
 * @param host The host name, lower-cased.
 * @returns Returns true for `localhost`, a name under it, or a loopback address.
 */
function isLoopback(host: string): boolean {
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    host === '::1' ||
    (isAddress(host) && host.startsWith('127.'))
  );
}

/**
 * Determines whether a host is an IP address rather than a name.
 * @param host The host name, lower-cased.
 * @returns Returns true for an IPv4 or IPv6 address.
 */
function isAddress(host: string): boolean {
  return host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/**
 * Determines whether a URL's connection is secure for a cookie: HTTPS, or this machine.
 * @param url The URL.
 * @returns Returns true when a Secure cookie may go there.
 */
export function isSecureOrigin(url: URL): boolean {
  return url.protocol === 'https:' || isLoopback(url.hostname.toLowerCase());
}

/**
 * Determines whether a host domain-matches a cookie's domain (RFC 6265 §5.1.3): the same, or a name
 * under it. An IP address matches only itself.
 * @param host The request's host, lower-cased.
 * @param domain The cookie's domain, lower-cased, without a leading dot.
 * @returns Returns true when it matches.
 */
export function domainMatches(host: string, domain: string): boolean {
  if (host === domain) {
    return true;
  }
  return !isAddress(host) && host.endsWith(`.${domain}`);
}

/**
 * Works out a URL's default cookie path (RFC 6265 §5.1.4): its path up to, not including, the last
 * slash, or `/`.
 * @param url The URL.
 * @returns Returns the path.
 */
export function defaultPath(url: URL): string {
  const path: string = url.pathname;
  if (!path.startsWith('/')) {
    return '/';
  }
  const last: number = path.lastIndexOf('/');
  return last <= 0 ? '/' : path.slice(0, last);
}

/**
 * Determines whether a request path path-matches a cookie's path (RFC 6265 §5.1.4): the same, or under
 * it at a slash.
 * @param requestPath The request's path.
 * @param cookiePath The cookie's path.
 * @returns Returns true when it matches.
 */
export function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) {
    return true;
  }
  return (
    requestPath.startsWith(cookiePath) &&
    (cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/')
  );
}

/**
 * Reads a cookie-date (RFC 6265 §5.1.1) or any date `Date.parse` reads.
 * @param text The date as written.
 * @returns Returns the epoch milliseconds, or undefined when it isn't a date.
 */
function parseCookieDate(text: string): number | undefined {
  const time: number = Date.parse(text.trim());
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Defines the attributes read from a `Set-Cookie`.
 */
interface CookieAttributes {
  /**
   * Gets the Domain, lower-cased, without a leading dot, or undefined for none.
   */
  domain?: string;

  /**
   * Gets the Path, or undefined for none or one that isn't a path.
   */
  path?: string;

  /**
   * Gets when it expires by Max-Age, in epoch milliseconds, or undefined.
   */
  maxAge?: number;

  /**
   * Gets when it expires by Expires, in epoch milliseconds, or undefined.
   */
  expires?: number;

  /**
   * Gets whether Secure was given.
   */
  secure: boolean;

  /**
   * Gets whether HttpOnly was given.
   */
  httpOnly: boolean;

  /**
   * Gets SameSite, or undefined.
   */
  sameSite?: string;
}

/**
 * Reads a `Set-Cookie`'s attributes (RFC 6265 §5.2), the last of each winning.
 * @param pieces The attributes, each as written between semicolons.
 * @param now The time now, in epoch milliseconds.
 * @returns Returns the attributes.
 */
function readAttributes(pieces: readonly string[], now: number): CookieAttributes {
  const attributes: CookieAttributes = { secure: false, httpOnly: false };
  for (const piece of pieces) {
    const equals: number = piece.indexOf('=');
    const key: string = (equals < 0 ? piece : piece.slice(0, equals)).trim().toLowerCase();
    const value: string = equals < 0 ? '' : piece.slice(equals + 1).trim();
    switch (key) {
      case 'domain':
        if (value !== '') {
          attributes.domain = value.replace(/^\./, '').toLowerCase();
        }
        break;
      case 'path':
        attributes.path = value.startsWith('/') ? value : undefined;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(value)) {
          const seconds: number = Number(value);
          attributes.maxAge = seconds <= 0 ? 0 : now + seconds * 1000;
        }
        break;
      case 'expires':
        attributes.expires = parseCookieDate(value) ?? attributes.expires;
        break;
      case 'secure':
        attributes.secure = true;
        break;
      case 'httponly':
        attributes.httpOnly = true;
        break;
      case 'samesite':
        attributes.sameSite = value;
        break;
      default:
        // An attribute not known is ignored, as RFC 6265 says.
        break;
    }
  }
  return attributes;
}

/**
 * Determines whether a domain is a public suffix — `com`, `co.uk`, `github.io` — which no cookie may
 * name as its Domain, or every site under it would get it.
 */
export type PublicSuffixCheck = (domain: string) => boolean;

/**
 * Takes only a name with no dot in it for a public suffix: what can be told without the suffix list.
 * The main process passes the list's own check.
 * @param domain The domain, lower-cased.
 * @returns Returns true when it has no dot.
 */
export const DOTLESS_SUFFIX: PublicSuffixCheck = (domain: string): boolean => !domain.includes('.');

/**
 * Reads a `Set-Cookie` a response to a URL carried into the cookie it sets (RFC 6265 §5.2–5.3), or
 * nothing when a browser would ignore it: no name-value pair, a Domain the host isn't under or one that
 * is a public suffix (§5.3 step 5; one equal to the host makes a host-only cookie), a Secure cookie
 * from a page that isn't secure, or a `__Secure-` or `__Host-` name that breaks its prefix's rules. A
 * cookie that has already expired is returned, so it can take the one it names out of the jar.
 * @param header The header's value.
 * @param url The URL it answered.
 * @param now The time now, in epoch milliseconds.
 * @param isPublicSuffix Says whether a domain is a public suffix; a dotless name by default.
 * @returns Returns the cookie, or undefined.
 */
export function parseSetCookie(
  header: string,
  url: URL,
  now: number,
  isPublicSuffix: PublicSuffixCheck = DOTLESS_SUFFIX,
): ApiCookie | undefined {
  if (header.length > MAX_SET_COOKIE_LENGTH) {
    return undefined;
  }
  const [pair, ...rest]: string[] = header.split(';');
  const equals: number = pair.indexOf('=');
  if (equals < 0) {
    return undefined;
  }
  const name: string = pair.slice(0, equals).trim();
  const value: string = pair
    .slice(equals + 1)
    .trim()
    .replace(/^"(.*)"$/, '$1');
  if (name === '' || name.length + value.length > MAX_COOKIE_BYTES) {
    return undefined;
  }
  const attributes: CookieAttributes = readAttributes(rest, now);
  const host: string = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let domain: string = host;
  let hostOnly: boolean = true;
  if (attributes.domain !== undefined && attributes.domain !== host) {
    // A Domain must be one the host is under, and not a public suffix such as `com` or `co.uk`.
    if (isPublicSuffix(attributes.domain) || !domainMatches(host, attributes.domain)) {
      return undefined;
    }
    domain = attributes.domain;
    hostOnly = false;
  }
  const secureOrigin: boolean = isSecureOrigin(url);
  if (attributes.secure && !secureOrigin) {
    return undefined;
  }
  const path: string = attributes.path ?? defaultPath(url);
  if (name.startsWith('__Secure-') && !(attributes.secure && secureOrigin)) {
    return undefined;
  }
  if (
    name.startsWith('__Host-') &&
    !(attributes.secure && secureOrigin && hostOnly && attributes.path === '/')
  ) {
    return undefined;
  }
  const expires: number | undefined = attributes.maxAge ?? attributes.expires;
  return {
    name,
    value,
    domain,
    hostOnly,
    path,
    secure: attributes.secure,
    httpOnly: attributes.httpOnly,
    ...(expires === undefined ? {} : { expires }),
    ...(attributes.sameSite === undefined ? {} : { sameSite: attributes.sameSite }),
    created: now,
  };
}

/**
 * Determines whether a cookie has expired.
 * @param cookie The cookie.
 * @param now The time now, in epoch milliseconds.
 * @returns Returns true when it has.
 */
function expired(cookie: ApiCookie, now: number): boolean {
  return cookie.expires !== undefined && cookie.expires <= now;
}

/**
 * Determines whether two cookies are the same cookie, one replacing the other (RFC 6265 §5.3 step 11):
 * the same name, domain and path.
 * @param a The one.
 * @param b The other.
 * @returns Returns true when they are.
 */
function sameCookie(a: ApiCookie, b: ApiCookie): boolean {
  return a.name === b.name && a.domain === b.domain && a.path === b.path;
}

/**
 * Determines whether a cookie goes with a request to a URL (RFC 6265 §5.4): its domain and path match,
 * it is Secure only over a secure connection, and it hasn't expired.
 * @param cookie The cookie.
 * @param url The request's URL.
 * @param now The time now, in epoch milliseconds.
 * @returns Returns true when it goes.
 */
export function cookieApplies(cookie: ApiCookie, url: URL, now: number): boolean {
  const host: string = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const domainOk: boolean = cookie.hostOnly
    ? host === cookie.domain
    : domainMatches(host, cookie.domain);
  return (
    domainOk &&
    pathMatches(url.pathname || '/', cookie.path) &&
    (!cookie.secure || isSecureOrigin(url)) &&
    !expired(cookie, now)
  );
}

/**
 * Reads a cookie kept across launches, dropping anything that isn't one.
 * @param value The cookie as read.
 * @returns Returns the cookie, or undefined.
 */
function sanitizeCookie(value: unknown): ApiCookie | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const cookie: Record<string, unknown> = value as Record<string, unknown>;
  const texts: readonly unknown[] = [
    cookie['name'],
    cookie['value'],
    cookie['domain'],
    cookie['path'],
  ];
  if (texts.some((text: unknown): boolean => typeof text !== 'string')) {
    return undefined;
  }
  const expires: unknown = cookie['expires'];
  const sameSite: unknown = cookie['sameSite'];
  return {
    name: cookie['name'] as string,
    value: cookie['value'] as string,
    domain: cookie['domain'] as string,
    path: cookie['path'] as string,
    hostOnly: cookie['hostOnly'] === true,
    secure: cookie['secure'] === true,
    httpOnly: cookie['httpOnly'] === true,
    ...(typeof expires === 'number' ? { expires } : {}),
    ...(typeof sameSite === 'string' ? { sameSite } : {}),
    created: typeof cookie['created'] === 'number' ? cookie['created'] : 0,
  };
}

/**
 * Represents the cookies of one collection, kept and sent as a browser keeps and sends a site's: set
 * by a response's `Set-Cookie`, replaced by the next of the same name, domain and path, dropped when
 * they expire, and sent with every request their domain and path match.
 */
export class ApiCookieJar {
  /**
   * Holds the cookies, oldest first.
   */
  private cookies: ApiCookie[];

  /**
   * Initializes a new instance of the {@link ApiCookieJar} class.
   * @param kept The cookies kept across launches, or none.
   * @param isPublicSuffix Says whether a domain is a public suffix; a dotless name by default.
   */
  public constructor(
    kept: readonly unknown[] = [],
    private readonly isPublicSuffix: PublicSuffixCheck = DOTLESS_SUFFIX,
  ) {
    this.cookies = kept
      .map(sanitizeCookie)
      .filter((cookie: ApiCookie | undefined): cookie is ApiCookie => cookie !== undefined);
  }

  /**
   * Keeps the cookies a response sets.
   * @param url The URL that answered.
   * @param headers The response's `Set-Cookie` headers, one cookie each.
   * @param now The time now, in epoch milliseconds.
   * @returns Returns the cookies the response set, an expired one included (it took its namesake out).
   */
  public store(url: URL, headers: readonly string[], now: number): readonly ApiCookie[] {
    const set: ApiCookie[] = [];
    for (const header of headers) {
      const cookie: ApiCookie | undefined = parseSetCookie(header, url, now, this.isPublicSuffix);
      if (cookie === undefined || this.shadowsSecure(cookie, url)) {
        continue;
      }
      set.push(cookie);
      const old: ApiCookie | undefined = this.cookies.find((kept: ApiCookie): boolean =>
        sameCookie(kept, cookie),
      );
      this.cookies = this.cookies.filter((kept: ApiCookie): boolean => !sameCookie(kept, cookie));
      if (!expired(cookie, now)) {
        // A replaced cookie keeps when it was first set, as §5.3 step 11.3 says.
        this.cookies.push(old === undefined ? cookie : { ...cookie, created: old.created });
      }
    }
    this.evict(now);
    return set;
  }

  /**
   * Builds the `Cookie` header a request to a URL carries (RFC 6265 §5.4): the cookies that apply,
   * those with longer paths first, then the older first.
   * @param url The request's URL.
   * @param now The time now, in epoch milliseconds.
   * @returns Returns the header's value, or undefined when no cookie applies.
   */
  public header(url: URL, now: number): string | undefined {
    const applying: ApiCookie[] = this.cookies
      .filter((cookie: ApiCookie): boolean => cookieApplies(cookie, url, now))
      .sort(
        (a: ApiCookie, b: ApiCookie): number =>
          b.path.length - a.path.length || a.created - b.created,
      );
    return applying.length === 0
      ? undefined
      : applying.map((cookie: ApiCookie): string => `${cookie.name}=${cookie.value}`).join('; ');
  }

  /**
   * Lists the cookies kept that haven't expired.
   * @param now The time now, in epoch milliseconds.
   * @returns Returns the cookies, oldest first.
   */
  public list(now: number): readonly ApiCookie[] {
    return this.cookies.filter((cookie: ApiCookie): boolean => !expired(cookie, now));
  }

  /**
   * Lists the cookies kept across launches: those with an expiry still to come. A session cookie lasts
   * until Studio quits, as a browser's lasts until it closes.
   * @param now The time now, in epoch milliseconds.
   * @returns Returns the cookies.
   */
  public lasting(now: number): readonly ApiCookie[] {
    return this.cookies.filter(
      (cookie: ApiCookie): boolean => cookie.expires !== undefined && !expired(cookie, now),
    );
  }

  /**
   * Forgets every cookie.
   */
  public clear(): void {
    this.cookies = [];
  }

  /**
   * Determines whether a cookie from a page that isn't secure would replace or shadow a Secure one
   * (RFC 6265bis §5.7 step 16): one of the same name whose domain matches either way and whose path
   * the new one's is under. Plain HTTP mustn't be able to overwrite an HTTPS session.
   * @param cookie The new cookie.
   * @param url The URL that set it.
   * @returns Returns true when it is ignored.
   */
  private shadowsSecure(cookie: ApiCookie, url: URL): boolean {
    if (isSecureOrigin(url)) {
      return false;
    }
    return this.cookies.some(
      (kept: ApiCookie): boolean =>
        kept.secure &&
        kept.name === cookie.name &&
        (domainMatches(kept.domain, cookie.domain) || domainMatches(cookie.domain, kept.domain)) &&
        pathMatches(cookie.path, kept.path),
    );
  }

  /**
   * Drops expired cookies, then the oldest of a domain past its limit, then the oldest of all past
   * the jar's, so a server that sets a new cookie on every answer can't grow the jar without bound.
   * @param now The time now, in epoch milliseconds.
   */
  private evict(now: number): void {
    let kept: ApiCookie[] = this.cookies.filter(
      (cookie: ApiCookie): boolean => !expired(cookie, now),
    );
    const perDomain: Map<string, number> = new Map<string, number>();
    for (const cookie of kept) {
      perDomain.set(cookie.domain, (perDomain.get(cookie.domain) ?? 0) + 1);
    }
    kept = kept.filter((cookie: ApiCookie): boolean => {
      const count: number = perDomain.get(cookie.domain) ?? 0;
      if (count > MAX_DOMAIN_COOKIES) {
        perDomain.set(cookie.domain, count - 1);
        return false;
      }
      return true;
    });
    this.cookies = kept.slice(Math.max(0, kept.length - MAX_JAR_COOKIES));
  }
}
