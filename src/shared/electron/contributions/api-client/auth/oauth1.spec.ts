import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { HttpOAuth1Auth } from '@shared/api/api-auth-types';
import { oauth1Authorization, oauth1Signature, signatureBaseString } from './oauth1';

describe('signatureBaseString', () => {
  it('signatureBaseString_rfc5849Section3411Example_isThePublishedBaseString', () => {
    // RFC 5849 §3.4.1.1: a query with an encoded `=`, an empty value and an encoded space, a form
    // body with a `+`, and the oauth_* parameters (the realm is never signed).
    const base: string = signatureBaseString(
      {
        method: 'POST',
        url: 'http://example.com/request?b5=%3D%253D&a3=a&c%40=&a2=r%20b',
        form: [
          ['c2', ''],
          ['a3', '2 q'],
        ],
      },
      [
        ['oauth_consumer_key', '9djdj82h48djs9d2'],
        ['oauth_token', 'kkk9d7dh3k39sjv7'],
        ['oauth_signature_method', 'HMAC-SHA1'],
        ['oauth_timestamp', '137131201'],
        ['oauth_nonce', '7d8f3e4a'],
      ],
    );

    expect(base).toBe(
      'POST&http%3A%2F%2Fexample.com%2Frequest&a2%3Dr%2520b%26a3%3D2%2520q%26a3%3Da%26b5%3D%253D%25253D%26c%2540%3D%26c2%3D%26oauth_consumer_key%3D9djdj82h48djs9d2%26oauth_nonce%3D7d8f3e4a%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D137131201%26oauth_token%3Dkkk9d7dh3k39sjv7',
    );
  });

  it('signatureBaseString_keepsANonDefaultPortAndDropsADefaultOne', () => {
    const kept: string = signatureBaseString(
      { method: 'GET', url: 'HTTP://Example.COM:8080/a', form: [] },
      [],
    );
    const dropped: string = signatureBaseString(
      { method: 'GET', url: 'https://example.com:443/a', form: [] },
      [],
    );

    expect([kept, dropped]).toEqual([
      'GET&http%3A%2F%2Fexample.com%3A8080%2Fa&',
      'GET&https%3A%2F%2Fexample.com%2Fa&',
    ]);
  });
});

describe('oauth1Signature', () => {
  it('oauth1Signature_rfc5849PhotosExample_matchesThePublishedSignature', () => {
    // RFC 5849 §1.2: the request for the photo, signed with HMAC-SHA1.
    const base: string = signatureBaseString(
      {
        method: 'GET',
        url: 'http://photos.example.net/photos?file=vacation.jpg&size=original',
        form: [],
      },
      [
        ['oauth_consumer_key', 'dpf43f3p2l4k3l03'],
        ['oauth_token', 'nnch734d00sl2jdk'],
        ['oauth_signature_method', 'HMAC-SHA1'],
        ['oauth_timestamp', '137131202'],
        ['oauth_nonce', 'chapoH'],
      ],
    );

    expect(
      oauth1Signature('HMAC-SHA1', base, {
        consumerSecret: 'kd94hf93k423kf44',
        tokenSecret: 'pfkkdhi9sl3r4s00',
      }),
    ).toBe('MdpQcU8iPSUjWoN/UDMsK2sui9I=');
  });

  it('oauth1Signature_rfc5849InitiateExample_matchesThePublishedSignature', () => {
    // RFC 5849 §1.2: the temporary credentials request, which has no token.
    const base: string = signatureBaseString(
      { method: 'POST', url: 'https://photos.example.net/initiate', form: [] },
      [
        ['oauth_consumer_key', 'dpf43f3p2l4k3l03'],
        ['oauth_signature_method', 'HMAC-SHA1'],
        ['oauth_timestamp', '137131200'],
        ['oauth_nonce', 'wIjqoS'],
        ['oauth_callback', 'http://printer.example.com/ready'],
      ],
    );

    expect(
      oauth1Signature('HMAC-SHA1', base, { consumerSecret: 'kd94hf93k423kf44', tokenSecret: '' }),
    ).toBe('74KNZJeDHnMBp0EMJ9ZHt/XKycU=');
  });

  it('oauth1Signature_plaintext_isTheEncodedSecretsJoined', () => {
    // RFC 5849 §3.4.4, with secrets that need encoding.
    expect(
      oauth1Signature('PLAINTEXT', '', { consumerSecret: 'kd94hf93k423kf44', tokenSecret: 'a&b' }),
    ).toBe('kd94hf93k423kf44&a%26b');
  });

  it('oauth1Signature_hmacSha256_isTheSha256MacOfTheBaseString', () => {
    const expected: string = createHmac('sha256', 'cs&ts').update('base').digest('base64');

    expect(
      oauth1Signature('HMAC-SHA256', 'base', { consumerSecret: 'cs', tokenSecret: 'ts' }),
    ).toBe(expected);
  });
});

describe('oauth1Authorization', () => {
  it('oauth1Authorization_writesEveryParameterEncodedAndTheRealmUnsigned', () => {
    const header: string = oauth1Authorization(
      {
        method: 'GET',
        url: 'http://photos.example.net/photos?file=vacation.jpg&size=original',
        form: [],
      },
      {
        signatureMethod: 'HMAC-SHA1',
        consumerKey: 'dpf43f3p2l4k3l03',
        consumerSecret: 'kd94hf93k423kf44',
        token: 'nnch734d00sl2jdk',
        tokenSecret: 'pfkkdhi9sl3r4s00',
        realm: 'Photos',
      },
      { nonce: 'chapoH', timestamp: 137131202 },
    );

    expect(header).toMatch(
      /^OAuth realm="Photos", oauth_consumer_key="dpf43f3p2l4k3l03", oauth_nonce="chapoH", oauth_signature_method="HMAC-SHA1", oauth_timestamp="137131202", oauth_token="nnch734d00sl2jdk", oauth_version="1.0", oauth_signature="[A-Za-z0-9%]+"$/,
    );
  });

  it('oauth1Authorization_withoutAToken_leavesItOut', () => {
    const header: string = oauth1Authorization(
      { method: 'GET', url: 'https://api.test/', form: [] },
      {
        signatureMethod: 'PLAINTEXT',
        consumerKey: 'key',
        consumerSecret: 'secret',
        token: '',
        tokenSecret: '',
        realm: '',
      },
      { nonce: 'n', timestamp: 1 },
    );

    expect(header).toBe(
      'OAuth oauth_consumer_key="key", oauth_nonce="n", oauth_signature_method="PLAINTEXT", oauth_timestamp="1", oauth_version="1.0", oauth_signature="secret%26"',
    );
  });
});

describe('oauth1Authorization with PLAINTEXT (RFC 5849 §3.4.4)', () => {
  const plaintext: Omit<HttpOAuth1Auth, 'kind'> = {
    signatureMethod: 'PLAINTEXT',
    consumerKey: 'key',
    consumerSecret: 'secret',
    token: '',
    tokenSecret: '',
    realm: '',
  };

  it('oauth1Authorization_plaintextInTheClear_isRefused', () => {
    expect(() =>
      oauth1Authorization({ method: 'GET', url: 'http://api.test/', form: [] }, plaintext, {
        nonce: 'n',
        timestamp: 1,
      }),
    ).toThrow(/only over https/);
  });

  it('oauth1Authorization_plaintextToThisMachine_isAllowed', () => {
    expect(
      oauth1Authorization({ method: 'GET', url: 'http://127.0.0.1:8080/', form: [] }, plaintext, {
        nonce: 'n',
        timestamp: 1,
      }),
    ).toContain('oauth_signature="secret%26"');
  });
});
