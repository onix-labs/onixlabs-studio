import { describe, expect, it } from 'vitest';
import {
  AwsCredentials,
  awsSignatureHeaders,
  canonicalPath,
  canonicalQuery,
  UNSIGNED_PAYLOAD,
} from './aws-sigv4';

/**
 * The credentials, scope and time of the AWS Signature Version 4 test suite
 * (aws-sig-v4-test-suite, as the AWS SDK for JavaScript carries it in its signer's fixtures).
 */
const SUITE: AwsCredentials = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  sessionToken: '',
  region: 'us-east-1',
  service: 'service',
  unsignedPayload: false,
};

/**
 * When the suite's requests are signed.
 */
const SUITE_DATE: Date = new Date('2015-08-30T12:36:00Z');

/**
 * Describes one case of the suite.
 */
interface SuiteCase {
  /**
   * Gets the case's name in the suite.
   */
  readonly name: string;

  /**
   * Gets the method.
   */
  readonly method: string;

  /**
   * Gets the path, as the suite writes it.
   */
  readonly path: string;

  /**
   * Gets the query's names and values.
   */
  readonly query: readonly (readonly [string, string])[];

  /**
   * Gets the headers besides `host` and `x-amz-date`.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body, or null.
   */
  readonly body: string | null;

  /**
   * Gets the session token, or an empty string.
   */
  readonly sessionToken?: string;

  /**
   * Gets the signed headers the suite expects.
   */
  readonly signedHeaders: string;

  /**
   * Gets the signature the suite expects.
   */
  readonly signature: string;
}

/**
 * The suite's cases, with the signatures it publishes.
 */
const CASES: readonly SuiteCase[] = [
  {
    name: 'get-vanilla',
    method: 'GET',
    path: '/',
    query: [],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31',
  },
  {
    name: 'get-header-key-duplicate',
    method: 'GET',
    path: '/',
    query: [],
    headers: { 'my-header1': 'value2,value2,value1' },
    body: null,
    signedHeaders: 'host;my-header1;x-amz-date',
    signature: 'c9d5ea9f3f72853aea855b47ea873832890dbdd183b4468f858259531a5138ea',
  },
  {
    name: 'get-header-value-trim',
    method: 'GET',
    path: '/',
    query: [],
    headers: { 'my-header1': 'value1', 'my-header2': '"a   b   c"' },
    body: null,
    signedHeaders: 'host;my-header1;my-header2;x-amz-date',
    signature: 'acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736',
  },
  {
    name: 'get-unreserved',
    method: 'GET',
    path: '/-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
    query: [],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '07ef7494c76fa4850883e2b006601f940f8a34d404d0cfa977f52a65bbf5f24f',
  },
  {
    name: 'get-utf8',
    method: 'GET',
    path: '/ሴ',
    query: [],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85',
  },
  {
    name: 'get-vanilla-query-order-key-case',
    method: 'GET',
    path: '/',
    query: [
      ['Param2', 'value2'],
      ['Param1', 'value1'],
    ],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500',
  },
  {
    name: 'get-vanilla-query-unreserved',
    method: 'GET',
    path: '/',
    query: [
      [
        '-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
        '-._~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
      ],
    ],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '9c3e54bfcdf0b19771a7f523ee5669cdf59bc7cc0884027167c21bb143a40197',
  },
  {
    name: 'get-vanilla-utf8-query',
    method: 'GET',
    path: '/',
    query: [['ሴ', 'bar']],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '2cdec8eed098649ff3a119c94853b13c643bcf08f8b0a1d91e12c9027818dd04',
  },
  {
    name: 'post-header-value-case',
    method: 'POST',
    path: '/',
    query: [],
    headers: { 'my-header1': 'VALUE1' },
    body: null,
    signedHeaders: 'host;my-header1;x-amz-date',
    signature: 'cdbc9802e29d2942e5e10b5bccfdd67c5f22c7c4e8ae67b53629efa58b974b7d',
  },
  {
    name: 'post-sts-header-before',
    method: 'POST',
    path: '/',
    query: [],
    headers: {},
    body: null,
    sessionToken:
      'AQoDYXdzEPT//////////wEXAMPLEtc764bNrC9SAPBSM22wDOk4x4HIZ8j4FZTwdQWLWsKWHGBuFqwAeMicRXmxfpSPfIeoIYRqTflfKD8YUuwthAx7mSEI/qkPpKPi/kMcGdQrmGdeehM4IC1NtBmUpp2wUE8phUZampKsburEDy0KPkyQDYwT7WZ0wq5VSXDvp75YU9HFvlRd8Tx6q6fE8YQcHNVXAkiY9q6d+xo0rKwT38xVqr7ZD0u0iPPkUL64lIZbqBAz+scqKmlzm8FDrypNC9Yjc8fPOLn9FX9KSYvKTr4rvx3iSIlTJabIQwj2ICCR/oLxBA==',
    signedHeaders: 'host;x-amz-date;x-amz-security-token',
    signature: '85d96828115b5dc0cfc3bd16ad9e210dd772bbebba041836c64533a82be05ead',
  },
  {
    name: 'post-vanilla-query',
    method: 'POST',
    path: '/',
    query: [['Param1', 'value1']],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '28038455d6de14eafc1f9222cf5aa6f1a96197d7deb8263271d420d138af7f11',
  },
  {
    name: 'post-vanilla-query-nonunreserved',
    method: 'POST',
    path: '/',
    query: [
      ['@#$%^', ''],
      ['+', '/,?><`";:\\|][{}'],
    ],
    headers: {},
    body: null,
    signedHeaders: 'host;x-amz-date',
    signature: '66c82657c86e26fb25238d0e69f011edc4c6df5ae71119d7cb98ed9b87393c1e',
  },
  {
    name: 'post-x-www-form-urlencoded',
    method: 'POST',
    path: '/',
    query: [],
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'Param1=value1',
    signedHeaders: 'content-type;host;x-amz-date',
    signature: 'ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a',
  },
  {
    name: 'post-x-www-form-urlencoded-parameters',
    method: 'POST',
    path: '/',
    query: [],
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf8' },
    body: 'Param1=value1',
    signedHeaders: 'content-type;host;x-amz-date',
    signature: '1a72ec8f64bd914b0e42e42607c7fbce7fb2c7465f63e3092b3b0d39fa77a6fe',
  },
];

describe('awsSignatureHeaders', () => {
  it.each(CASES)('awsSignatureHeaders_suiteCase_$name_matchesThePublishedSignature', (test) => {
    const headers: Record<string, string> = awsSignatureHeaders(
      {
        method: test.method,
        host: 'example.amazonaws.com',
        path: test.path,
        query: test.query,
        headers: { host: 'example.amazonaws.com', ...test.headers },
        body: test.body === null ? null : Buffer.from(test.body, 'utf8'),
        escapePath: true,
      },
      { ...SUITE, sessionToken: test.sessionToken ?? '' },
      SUITE_DATE,
    );

    expect(headers['authorization']).toBe(
      `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=${test.signedHeaders}, Signature=${test.signature}`,
    );
  });

  it('awsSignatureHeaders_iamListUsersExample_matchesTheDocumentedSignature', () => {
    // The worked example of AWS's "Create a signed AWS API request" guide.
    const headers: Record<string, string> = awsSignatureHeaders(
      {
        method: 'GET',
        host: 'iam.amazonaws.com',
        path: '/',
        query: [
          ['Action', 'ListUsers'],
          ['Version', '2010-05-08'],
        ],
        headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: null,
        escapePath: true,
      },
      { ...SUITE, service: 'iam' },
      SUITE_DATE,
    );

    expect(headers['authorization']).toContain(
      'Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
    );
  });

  it('awsSignatureHeaders_givesTheDateAndTheSessionToken', () => {
    const headers: Record<string, string> = awsSignatureHeaders(
      {
        method: 'GET',
        host: 'example.amazonaws.com',
        path: '/',
        query: [],
        headers: {},
        body: null,
        escapePath: true,
      },
      { ...SUITE, sessionToken: 'session' },
      SUITE_DATE,
    );

    expect([headers['x-amz-date'], headers['x-amz-security-token']]).toEqual([
      '20150830T123600Z',
      'session',
    ]);
  });

  it('awsSignatureHeaders_withAnUnsignedPayload_saysSoAndSignsIt', () => {
    const headers: Record<string, string> = awsSignatureHeaders(
      {
        method: 'PUT',
        host: 'bucket.s3.amazonaws.com',
        path: '/big.bin',
        query: [],
        headers: {},
        body: Buffer.from('a large body'),
        escapePath: false,
      },
      { ...SUITE, service: 's3', unsignedPayload: true },
      SUITE_DATE,
    );

    expect([headers['x-amz-content-sha256'], headers['authorization']]).toEqual([
      UNSIGNED_PAYLOAD,
      expect.stringContaining('SignedHeaders=host;x-amz-content-sha256;x-amz-date,'),
    ]);
  });

  it('awsSignatureHeaders_forS3_hashesTheBodyIntoAHeader', () => {
    const headers: Record<string, string> = awsSignatureHeaders(
      {
        method: 'PUT',
        host: 'bucket.s3.amazonaws.com',
        path: '/a.txt',
        query: [],
        headers: {},
        body: Buffer.from(''),
        escapePath: false,
      },
      { ...SUITE, service: 's3' },
      SUITE_DATE,
    );

    expect(headers['x-amz-content-sha256']).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('awsSignatureHeaders_leavesOutHeadersThatChangeOnTheWay', () => {
    const headers: Record<string, string> = awsSignatureHeaders(
      {
        method: 'GET',
        host: 'example.amazonaws.com',
        path: '/',
        query: [],
        headers: { 'User-Agent': 'x', Authorization: 'old', 'X-Custom': 'kept' },
        body: null,
        escapePath: true,
      },
      SUITE,
      SUITE_DATE,
    );

    expect(headers['authorization']).toContain('SignedHeaders=host;x-amz-date;x-custom,');
  });
});

describe('canonicalPath', () => {
  it.each([
    ['S3, a space and brackets', '/b/photo%20(1).jpg', false, '/b/photo%20%281%29.jpg'],
    ['S3, every reserved character', "/b/!'()*", false, '/b/%21%27%28%29%2A'],
    ['S3, an encoded slash kept in its segment', '/b/a%2Fb', false, '/b/a%2Fb'],
    ['another service, encoded once more', '/a%20b/c', true, '/a%2520b/c'],
    ['another service, an encoded slash', '/a%2Fb', true, '/a%252Fb'],
    ['an empty path', '', true, '/'],
  ])('canonicalPath_%s', (_case: string, path: string, escape: boolean, expected: string) => {
    expect(canonicalPath(path, escape)).toBe(expected);
  });
});

describe('canonicalQuery', () => {
  it('canonicalQuery_repeatedNames_areSortedByValue', () => {
    expect(
      canonicalQuery([
        ['b', 'x'],
        ['a', '2'],
        ['a', '1'],
        ['a', ''],
      ]),
    ).toBe('a=&a=1&a=2&b=x');
  });

  it('canonicalQuery_encodesReservedCharactersAndSpaces', () => {
    expect(canonicalQuery([['k (1)', "!'*"]])).toBe('k%20%281%29=%21%27%2A');
  });
});
