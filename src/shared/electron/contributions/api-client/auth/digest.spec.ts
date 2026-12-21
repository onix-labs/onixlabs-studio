import { describe, expect, it } from 'vitest';
import { DigestAnswer, DigestChallenge, digestAuthorization, pickDigestChallenge } from './digest';

/**
 * The challenges of RFC 7616 §3.9.1, as one header carrying both.
 */
const RFC_CHALLENGES: string = [
  'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"',
  'Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=MD5, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"',
].join(', ');

/**
 * The answer of RFC 7616 §3.9.1.
 */
const RFC_ANSWER: DigestAnswer = {
  username: 'Mufasa',
  password: 'Circle of Life',
  method: 'GET',
  uri: '/dir/index.html',
  body: null,
  cnonce: 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ',
  nc: 1,
};

/**
 * Reads one parameter out of an `Authorization` header.
 * @param header The header.
 * @param name The parameter.
 * @returns Returns its value, unquoted, or undefined.
 */
function param(header: string, name: string): string | undefined {
  const match: RegExpExecArray | null = new RegExp(`[ ,]${name}="?([^",]*)"?`).exec(header);
  return match?.[1];
}

describe('pickDigestChallenge', () => {
  it('pickDigestChallenge_offeredBoth_prefersSha256', () => {
    const challenge: DigestChallenge | null = pickDigestChallenge(RFC_CHALLENGES);

    expect(challenge).toEqual({
      realm: 'http-auth@example.org',
      nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v',
      opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS',
      algorithm: 'SHA-256',
      qop: ['auth', 'auth-int'],
      userhash: false,
    });
  });

  it('pickDigestChallenge_amongOtherSchemes_findsTheDigestOne', () => {
    const challenge: DigestChallenge | null = pickDigestChallenge(
      'Basic realm="x", Bearer abc==, Digest realm="r", nonce="n\\"q"',
    );

    expect([challenge?.realm, challenge?.nonce, challenge?.algorithm]).toEqual(['r', 'n"q', 'MD5']);
  });

  it.each([
    ['no Digest at all', 'Basic realm="x"'],
    ['no nonce', 'Digest realm="x"'],
    ['an algorithm it can not answer', 'Digest realm="x", nonce="n", algorithm=SHA-512-256'],
    ['nonsense', '=,,"=Digest'],
  ])('pickDigestChallenge_with_%s_findsNone', (_case: string, header: string) => {
    expect(pickDigestChallenge(header)).toBeNull();
  });

  it('pickDigestChallenge_onALongHostileHeader_answersQuickly', () => {
    const header: string = `Digest ${'a='.repeat(4000)}${'"'.repeat(4000)}`;
    const started: number = performance.now();

    pickDigestChallenge(header);

    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('digestAuthorization', () => {
  it('digestAuthorization_rfc7616Sha256Example_matchesThePublishedResponse', () => {
    const challenge: DigestChallenge = pickDigestChallenge(RFC_CHALLENGES)!;

    const header: string = digestAuthorization(challenge, RFC_ANSWER);

    expect(param(header, 'response')).toBe(
      '753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1',
    );
  });

  it('digestAuthorization_rfc7616Md5Example_matchesThePublishedResponse', () => {
    const challenge: DigestChallenge = {
      ...pickDigestChallenge(RFC_CHALLENGES)!,
      algorithm: 'MD5',
    };

    const header: string = digestAuthorization(challenge, RFC_ANSWER);

    expect(header).toBe(
      'Digest username="Mufasa", realm="http-auth@example.org", uri="/dir/index.html", algorithm=MD5, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", nc=00000001, cnonce="f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ", qop=auth, response="8ca523f5e9506fed4657c9700eebdbec", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS"',
    );
  });

  it('digestAuthorization_rfc2617Example_withMd5AndQopAuth_matches', () => {
    // RFC 2617 §3.5's example, which RFC 7616 still answers the same way.
    const header: string = digestAuthorization(
      {
        realm: 'testrealm@host.com',
        nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093',
        opaque: '5ccc069c403ebaf9f0171e9517f40e41',
        algorithm: 'MD5',
        qop: ['auth', 'auth-int'],
        userhash: false,
      },
      {
        username: 'Mufasa',
        password: 'Circle Of Life',
        method: 'GET',
        uri: '/dir/index.html',
        body: null,
        cnonce: '0a4f113b',
        nc: 1,
      },
    );

    expect(param(header, 'response')).toBe('6629fae49393a05397450978507c4ef1');
  });

  it('digestAuthorization_withoutQop_answersAsRfc2069', () => {
    const header: string = digestAuthorization(
      { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: [], userhash: false },
      RFC_ANSWER,
    );

    expect([header.includes('qop='), header.includes('nc=')]).toEqual([false, false]);
  });

  it('digestAuthorization_withUserhash_hashesTheUsername', () => {
    const header: string = digestAuthorization(
      { realm: 'r', nonce: 'n', algorithm: 'SHA-256', qop: ['auth'], userhash: true },
      RFC_ANSWER,
    );

    expect([param(header, 'username')?.length, header.endsWith('userhash=true')]).toEqual([
      64,
      true,
    ]);
  });

  it('digestAuthorization_withOnlyAuthInt_hashesTheBody', () => {
    const challenge: DigestChallenge = {
      realm: 'r',
      nonce: 'n',
      algorithm: 'MD5',
      qop: ['auth-int'],
      userhash: false,
    };

    const one: string = digestAuthorization(challenge, { ...RFC_ANSWER, body: Buffer.from('a') });
    const two: string = digestAuthorization(challenge, { ...RFC_ANSWER, body: Buffer.from('b') });

    expect(param(one, 'response')).not.toBe(param(two, 'response'));
  });

  it('digestAuthorization_escapesQuotesInTheUsername', () => {
    const header: string = digestAuthorization(
      { realm: 'r', nonce: 'n', algorithm: 'MD5', qop: ['auth'], userhash: false },
      { ...RFC_ANSWER, username: 'a"b' },
    );

    expect(header).toContain('username="a\\"b"');
  });
});
