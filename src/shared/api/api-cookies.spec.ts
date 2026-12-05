import { describe, expect, it } from 'vitest';
import {
  type ApiCookie,
  ApiCookieJar,
  cookieApplies,
  defaultPath,
  domainMatches,
  MAX_JAR_COOKIES,
  parseSetCookie,
  pathMatches,
} from './api-cookies';

/**
 * The time the specs run at, in epoch milliseconds.
 */
const NOW: number = Date.UTC(2026, 0, 1);

/**
 * Reads a `Set-Cookie` that must set a cookie.
 * @param header The header.
 * @param url The URL it answered.
 * @returns Returns the cookie.
 */
function cookie(header: string, url: string = 'https://www.example.com/a/b'): ApiCookie {
  const read: ApiCookie | undefined = parseSetCookie(header, new URL(url), NOW);
  if (read === undefined) {
    throw new Error(`Expected a cookie from ${header}`);
  }
  return read;
}

describe('domainMatches', () => {
  it('domainMatches_takesTheDomainAndNamesUnderIt_only', () => {
    expect(domainMatches('example.com', 'example.com')).toBe(true);
    expect(domainMatches('www.example.com', 'example.com')).toBe(true);
    expect(domainMatches('a.b.example.com', 'example.com')).toBe(true);
    expect(domainMatches('badexample.com', 'example.com')).toBe(false);
    expect(domainMatches('example.com', 'www.example.com')).toBe(false);
  });

  it('domainMatches_ofAnAddress_takesOnlyTheSameAddress', () => {
    expect(domainMatches('10.0.0.1', '10.0.0.1')).toBe(true);
    expect(domainMatches('10.0.0.1', '0.0.1')).toBe(false);
  });
});

describe('pathMatches and defaultPath', () => {
  it('pathMatches_takesThePathAndPathsUnderItAtASlash', () => {
    expect(pathMatches('/docs', '/docs')).toBe(true);
    expect(pathMatches('/docs/a', '/docs')).toBe(true);
    expect(pathMatches('/docs/a', '/docs/')).toBe(true);
    expect(pathMatches('/docsets', '/docs')).toBe(false);
    expect(pathMatches('/', '/docs')).toBe(false);
    expect(pathMatches('/anything', '/')).toBe(true);
  });

  it('defaultPath_isThePathUpToTheLastSlash', () => {
    expect(defaultPath(new URL('https://a.test/a/b/c'))).toBe('/a/b');
    expect(defaultPath(new URL('https://a.test/a'))).toBe('/');
    expect(defaultPath(new URL('https://a.test/'))).toBe('/');
  });
});

describe('parseSetCookie', () => {
  it('parseSetCookie_ofAPlainCookie_isHostOnlyWithTheDefaultPath', () => {
    const read: ApiCookie = cookie('sid=abc');

    expect(read).toMatchObject({
      name: 'sid',
      value: 'abc',
      domain: 'www.example.com',
      hostOnly: true,
      path: '/a',
      secure: false,
      httpOnly: false,
    });
    expect(read.expires).toBeUndefined();
  });

  it('parseSetCookie_readsItsAttributes', () => {
    const read: ApiCookie = cookie(
      'sid="abc"; Domain=.Example.COM; Path=/; Secure; HttpOnly; SameSite=Lax',
    );

    expect(read).toMatchObject({
      value: 'abc',
      domain: 'example.com',
      hostOnly: false,
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
    });
  });

  it('parseSetCookie_maxAgeWinsOverExpires', () => {
    const read: ApiCookie = cookie('a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT; Max-Age=60');

    expect(read.expires).toBe(NOW + 60_000);
  });

  it('parseSetCookie_readsExpires_andTakesANonPositiveMaxAgeForExpired', () => {
    expect(cookie('a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT').expires).toBe(
      Date.UTC(2099, 9, 21, 7, 28),
    );
    expect(cookie('a=1; Max-Age=0').expires).toBe(0);
    expect(cookie('a=1; Max-Age=-5').expires).toBe(0);
  });

  it('parseSetCookie_ignoresAPathThatIsNotOne', () => {
    expect(cookie('a=1; Path=relative').path).toBe('/a');
  });

  it('parseSetCookie_refusesWhatABrowserRefuses', () => {
    const url: URL = new URL('https://www.example.com/');

    expect(parseSetCookie('novalue', url, NOW)).toBeUndefined();
    expect(parseSetCookie('=nameless', url, NOW)).toBeUndefined();
    // A domain the host isn't under, or a top-level one.
    expect(parseSetCookie('a=1; Domain=other.com', url, NOW)).toBeUndefined();
    expect(parseSetCookie('a=1; Domain=com', url, NOW)).toBeUndefined();
    expect(parseSetCookie('a=1; Domain=sub.www.example.com', url, NOW)).toBeUndefined();
    // Secure from a page that isn't.
    expect(parseSetCookie('a=1; Secure', new URL('http://example.com/'), NOW)).toBeUndefined();
    expect(parseSetCookie(`a=${'x'.repeat(5000)}`, url, NOW)).toBeUndefined();
  });

  it('parseSetCookie_letsThisMachineSetASecureCookieOverPlainHttp', () => {
    expect(parseSetCookie('a=1; Secure', new URL('http://localhost:8080/'), NOW)?.secure).toBe(
      true,
    );
    expect(parseSetCookie('a=1; Secure', new URL('http://127.0.0.1/'), NOW)?.secure).toBe(true);
    expect(parseSetCookie('a=1; Secure', new URL('http://127.evil.test/'), NOW)).toBeUndefined();
  });

  it('parseSetCookie_holdsTheSecureAndHostPrefixesToTheirRules', () => {
    const url: URL = new URL('https://www.example.com/');

    expect(parseSetCookie('__Secure-a=1', url, NOW)).toBeUndefined();
    expect(parseSetCookie('__Secure-a=1; Secure', url, NOW)?.name).toBe('__Secure-a');
    expect(parseSetCookie('__Host-a=1; Secure', url, NOW)).toBeUndefined();
    expect(
      parseSetCookie('__Host-a=1; Secure; Path=/; Domain=example.com', url, NOW),
    ).toBeUndefined();
    expect(parseSetCookie('__Host-a=1; Secure; Path=/', url, NOW)?.hostOnly).toBe(true);
  });

  it('parseSetCookie_refusesADomainThatIsAPublicSuffix_byTheCheckItIsGiven', () => {
    const suffixes: ReadonlySet<string> = new Set<string>(['co.uk', 'github.io']);
    const check: (domain: string) => boolean = (domain: string): boolean => suffixes.has(domain);

    expect(
      parseSetCookie('a=1; Domain=co.uk', new URL('https://shop.co.uk/'), NOW, check),
    ).toBeUndefined();
    expect(
      parseSetCookie('a=1; Domain=github.io', new URL('https://me.github.io/'), NOW, check),
    ).toBeUndefined();
    expect(
      parseSetCookie('a=1; Domain=shop.co.uk', new URL('https://www.shop.co.uk/'), NOW, check)
        ?.domain,
    ).toBe('shop.co.uk');
    // A suffix that is the host itself makes a host-only cookie, as §5.3 step 5 says.
    expect(
      parseSetCookie('a=1; Domain=github.io', new URL('https://github.io/'), NOW, check),
    ).toMatchObject({ domain: 'github.io', hostOnly: true });
  });

  it('parseSetCookie_ofADomainEqualToTheHost_isHostOnly', () => {
    expect(cookie('a=1; Domain=www.example.com').hostOnly).toBe(true);
  });
});

describe('cookieApplies', () => {
  it('cookieApplies_toAHostOnlyCookie_onlyAtItsHost', () => {
    const hostOnly: ApiCookie = cookie('a=1; Path=/');

    expect(cookieApplies(hostOnly, new URL('https://www.example.com/'), NOW)).toBe(true);
    expect(cookieApplies(hostOnly, new URL('https://x.www.example.com/'), NOW)).toBe(false);
    expect(cookieApplies(hostOnly, new URL('https://example.com/'), NOW)).toBe(false);
  });

  it('cookieApplies_toADomainCookie_underItsDomain', () => {
    const domain: ApiCookie = cookie('a=1; Domain=example.com; Path=/');

    expect(cookieApplies(domain, new URL('https://example.com/'), NOW)).toBe(true);
    expect(cookieApplies(domain, new URL('https://api.example.com/'), NOW)).toBe(true);
    expect(cookieApplies(domain, new URL('https://notexample.com/'), NOW)).toBe(false);
  });

  it('cookieApplies_byPath_secureAndExpiry', () => {
    const scoped: ApiCookie = cookie('a=1; Path=/api; Secure; Max-Age=10');

    expect(cookieApplies(scoped, new URL('https://www.example.com/api/x'), NOW)).toBe(true);
    expect(cookieApplies(scoped, new URL('https://www.example.com/apix'), NOW)).toBe(false);
    expect(cookieApplies(scoped, new URL('http://www.example.com/api'), NOW)).toBe(false);
    expect(cookieApplies(scoped, new URL('https://www.example.com/api'), NOW + 10_000)).toBe(false);
  });
});

describe('ApiCookieJar', () => {
  const site: URL = new URL('https://www.example.com/login');

  it('store_thenHeader_sendsTheCookiesThatApply_longestPathFirst', () => {
    const jar: ApiCookieJar = new ApiCookieJar();

    jar.store(site, ['root=1; Path=/', 'deep=2; Path=/api/v1', 'mid=3; Path=/api'], NOW);

    expect(jar.header(new URL('https://www.example.com/api/v1/users'), NOW)).toBe(
      'deep=2; mid=3; root=1',
    );
    expect(jar.header(new URL('https://www.example.com/other'), NOW)).toBe('root=1');
    expect(jar.header(new URL('https://elsewhere.test/'), NOW)).toBeUndefined();
  });

  it('store_ofTheSameNameDomainAndPath_replacesIt_keepingWhenItWasFirstSet', () => {
    const jar: ApiCookieJar = new ApiCookieJar();

    jar.store(site, ['a=1; Path=/'], NOW);
    jar.store(site, ['a=2; Path=/'], NOW + 5);

    expect(jar.list(NOW + 5)).toHaveLength(1);
    expect(jar.list(NOW + 5)[0]).toMatchObject({ value: '2', created: NOW });
  });

  it('store_ofAnExpiredCookie_takesItsNamesakeOut', () => {
    const jar: ApiCookieJar = new ApiCookieJar();
    jar.store(site, ['a=1; Path=/'], NOW);

    const set: readonly ApiCookie[] = jar.store(site, ['a=; Path=/; Max-Age=0'], NOW);

    expect(set).toHaveLength(1);
    expect(jar.header(site, NOW)).toBeUndefined();
  });

  it('store_fromPlainHttp_neverReplacesOrShadowsASecureCookie', () => {
    const jar: ApiCookieJar = new ApiCookieJar();
    jar.store(new URL('https://www.example.com/'), ['sid=good; Secure; Path=/'], NOW);

    jar.store(new URL('http://www.example.com/'), ['sid=evil; Path=/', 'other=1; Path=/'], NOW);

    expect(jar.header(new URL('https://www.example.com/'), NOW)).toBe('sid=good; other=1');
  });

  it('store_skipsWhatItCannotRead', () => {
    const jar: ApiCookieJar = new ApiCookieJar();

    expect(jar.store(site, ['broken', 'a=1; Domain=other.test'], NOW)).toEqual([]);
  });

  it('list_dropsExpiredCookies_andLasting_keepsOnlyThoseWithAnExpiry', () => {
    const jar: ApiCookieJar = new ApiCookieJar();
    jar.store(site, ['session=1', 'lasting=2; Max-Age=100', 'brief=3; Max-Age=1'], NOW);

    expect(jar.list(NOW + 2000).map((kept: ApiCookie): string => kept.name)).toEqual([
      'session',
      'lasting',
    ]);
    expect(jar.lasting(NOW + 2000).map((kept: ApiCookie): string => kept.name)).toEqual([
      'lasting',
    ]);
  });

  it('constructor_readsKeptCookies_droppingWhatIsNotOne', () => {
    const jar: ApiCookieJar = new ApiCookieJar([
      {
        name: 'a',
        value: '1',
        domain: 'www.example.com',
        path: '/',
        hostOnly: true,
        expires: NOW + 1,
      },
      { name: 'broken' },
      'nonsense',
      null,
    ]);

    expect(jar.list(NOW)).toHaveLength(1);
    expect(jar.header(site, NOW)).toBe('a=1');
  });

  it('clear_forgetsEveryCookie', () => {
    const jar: ApiCookieJar = new ApiCookieJar();
    jar.store(site, ['a=1'], NOW);

    jar.clear();

    expect(jar.list(NOW)).toEqual([]);
  });

  it('store_keepsAJarBounded', () => {
    const jar: ApiCookieJar = new ApiCookieJar();
    const many: string[] = Array.from(
      { length: MAX_JAR_COOKIES + 20 },
      (_: unknown, index: number): string => `c${index}=1; Path=/`,
    );

    jar.store(new URL('https://a.test/'), many.slice(0, 40), NOW);
    jar.store(new URL('https://b.test/'), many.slice(40, 120), NOW);
    for (let index: number = 0; index < 10; index += 1) {
      jar.store(new URL(`https://s${index}.test/`), many.slice(0, 40), NOW);
    }

    expect(jar.list(NOW).length).toBeLessThanOrEqual(MAX_JAR_COOKIES);
    // A domain keeps its newest cookies, at most 50 of them.
    const b: readonly ApiCookie[] = jar
      .list(NOW)
      .filter((kept: ApiCookie): boolean => kept.domain === 'b.test');
    expect(b.length).toBeLessThanOrEqual(50);
  });

  it('parseSetCookie_ofALongAdversarialHeader_isQuick', () => {
    const header: string = `a=${'"'.repeat(4000)}; ${'Path=/;'.repeat(500)}`;
    const started: number = performance.now();

    parseSetCookie(header, site, NOW);

    expect(performance.now() - started).toBeLessThan(200);
  });
});
