import { describe, expect, it } from 'vitest';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import type { TransportRequest, TransportResponse } from '../api-client-transport';
import { ApiOAuth2Tokens } from './oauth2-tokens';
import { oauth1Authorization } from './oauth1';
import { sendSigned } from './signed-send';
import { sanitizeSigning } from './signing-payload';

/**
 * Builds a response with the fields a test cares about.
 * @param status The status.
 * @param headers The headers.
 * @returns Returns the response.
 */
function answer(status: number, headers: Record<string, string> = {}): TransportResponse {
  return {
    status,
    statusText: '',
    headers,
    body: new TextEncoder().encode(JSON.stringify({ access_token: 'kept-token' })),
    sizeBytes: 0,
    truncated: false,
    finalUrl: 'https://api.test/a',
    redirected: false,
    firstByteMs: 1,
    unverified: false,
    protocol: 'HTTP/1.1',
  };
}

/**
 * Builds a request with the fields a test cares about.
 * @param values The fields.
 * @returns Returns the request.
 */
function request(values: Partial<TransportRequest> = {}): TransportRequest {
  return {
    method: 'POST',
    url: 'https://api.test/dir/index.html?x=1',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'a=1&b=two+words',
    followRedirects: true,
    maxBodyBytes: 1024,
    acceptSelfSigned: 'never',
    proxy: { mode: 'none', address: '', bypass: '' },
    signal: new AbortController().signal,
    ...values,
  };
}

/**
 * Represents a transport that answers from a list and remembers what it sent.
 */
class Recorder {
  /**
   * Holds what was sent.
   */
  public readonly sent: TransportRequest[] = [];

  /**
   * Holds the answers, in order; the last is repeated.
   */
  public answers: TransportResponse[] = [answer(200)];

  /**
   * Sends a request.
   * @param sent The request.
   * @returns Returns a promise resolving the next answer.
   */
  public readonly transport: (sent: TransportRequest) => Promise<TransportResponse> = (
    sent: TransportRequest,
  ): Promise<TransportResponse> => {
    this.sent.push(sent);
    return Promise.resolve(this.answers.length > 1 ? this.answers.shift()! : this.answers[0]);
  };
}

/**
 * Sends a request signed as a test says.
 * @param recorder The transport.
 * @param signing The signing.
 * @param going The request.
 * @returns Returns a promise resolving the response.
 */
function send(
  recorder: Recorder,
  signing: ResolvedSigning | undefined,
  going: TransportRequest = request(),
): Promise<TransportResponse> {
  return sendSigned(recorder.transport, going, signing, {
    tokens: new ApiOAuth2Tokens({
      transport: recorder.transport,
      openBrowser: (): Promise<void> => Promise.reject(new Error('no browser')),
    }),
    now: (): number => Date.UTC(2015, 7, 30, 12, 36, 0),
    nonce: (): string => 'fixed-nonce',
    timeoutMs: 1_000,
  });
}

describe('sendSigned', () => {
  it('sendSigned_withNoSigning_sendsTheRequestAsItIs', async () => {
    const recorder: Recorder = new Recorder();
    const going: TransportRequest = request();

    await send(recorder, undefined, going);

    expect(recorder.sent).toEqual([going]);
  });

  it('sendSigned_digest_answersTheChallengeOnASecondSend', async () => {
    const recorder: Recorder = new Recorder();
    recorder.answers = [
      answer(401, { 'www-authenticate': 'Digest realm="r", nonce="n", qop="auth"' }),
      answer(200),
    ];

    const response: TransportResponse = await send(recorder, {
      kind: 'digest',
      username: 'ada',
      password: 'pw',
    });

    expect([
      response.status,
      recorder.sent.length,
      recorder.sent[0].headers['authorization'],
      recorder.sent[1].headers['authorization'],
      recorder.sent[1].body,
    ]).toEqual([
      200,
      2,
      undefined,
      expect.stringMatching(
        /^Digest username="ada", realm="r", uri="\/dir\/index.html\?x=1", algorithm=MD5, nonce="n", nc=00000001, cnonce="fixed-nonce", qop=auth, response="[0-9a-f]{32}"$/,
      ),
      'a=1&b=two+words',
    ]);
  });

  it('sendSigned_digest_withNoChallenge_givesTheFirstAnswer', async () => {
    const recorder: Recorder = new Recorder();
    recorder.answers = [answer(401, { 'www-authenticate': 'Basic realm="r"' })];

    const response: TransportResponse = await send(recorder, {
      kind: 'digest',
      username: 'ada',
      password: 'pw',
    });

    expect([response.status, recorder.sent.length]).toEqual([401, 1]);
  });

  it('sendSigned_aws_signsWhatIsSent_andHoldsRedirectsToItsOrigin', async () => {
    const recorder: Recorder = new Recorder();

    await send(recorder, {
      kind: 'aws-sigv4',
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'secret',
      sessionToken: 'session',
      region: 'eu-west-2',
      service: 'execute-api',
      unsignedPayload: false,
    });

    const sent: TransportRequest = recorder.sent[0];
    expect([
      sent.headers['x-amz-date'],
      sent.headers['x-amz-security-token'],
      sent.headers['authorization'],
      sent.sameOriginRedirects,
    ]).toEqual([
      '20150830T123600Z',
      'session',
      expect.stringMatching(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/eu-west-2\/execute-api\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/,
      ),
      true,
    ]);
  });

  it('sendSigned_oauth1_signsTheFormBodyToo', async () => {
    const recorder: Recorder = new Recorder();
    const auth: ResolvedSigning = {
      kind: 'oauth1',
      signatureMethod: 'HMAC-SHA1',
      consumerKey: 'key',
      consumerSecret: 'secret',
      token: 'token',
      tokenSecret: 'token-secret',
      realm: '',
    };

    await send(recorder, auth);

    expect(recorder.sent[0].headers['authorization']).toBe(
      oauth1Authorization(
        {
          method: 'POST',
          url: 'https://api.test/dir/index.html?x=1',
          form: [
            ['a', '1'],
            ['b', 'two words'],
          ],
        },
        auth,
        { nonce: 'fixed-nonce', timestamp: Math.floor(Date.UTC(2015, 7, 30, 12, 36, 0) / 1000) },
      ),
    );
  });

  it('sendSigned_oauth2_withATokenAlreadyGot_asksForNoOther', async () => {
    const recorder: Recorder = new Recorder();

    await sendSigned(
      recorder.transport,
      request(),
      {
        kind: 'oauth2',
        grant: 'client-credentials',
        authUrl: '',
        tokenUrl: 'https://auth.test/token',
        clientId: 'c',
        clientSecret: 's',
        scope: '',
        username: '',
        password: '',
        pkce: true,
        clientAuth: 'basic',
        owner: 'doc#r',
        acquire: true,
      },
      {
        tokens: new ApiOAuth2Tokens({
          transport: recorder.transport,
          openBrowser: (): Promise<void> => Promise.reject(new Error('no browser')),
        }),
        token: 'already-got',
        timeoutMs: 1_000,
      },
    );

    expect(
      recorder.sent.map(
        (sent: TransportRequest): string | undefined => sent.headers['authorization'],
      ),
    ).toEqual(['Bearer already-got']);
  });

  it('sendSigned_oauth2_sendsTheTokenAsABearer_replacingOneTypedByHand', async () => {
    const recorder: Recorder = new Recorder();

    await send(
      recorder,
      {
        kind: 'oauth2',
        grant: 'client-credentials',
        authUrl: '',
        tokenUrl: 'https://auth.test/token',
        clientId: 'c',
        clientSecret: 's',
        scope: '',
        username: '',
        password: '',
        pkce: true,
        clientAuth: 'basic',
        owner: 'doc#r',
        acquire: true,
      },
      request({ headers: { Authorization: 'typed' } }),
    );

    expect([
      recorder.sent[1].headers['authorization'],
      recorder.sent[1].headers['Authorization'],
    ]).toEqual(['Bearer kept-token', undefined]);
  });
});

describe('sanitizeSigning', () => {
  it.each([
    ['nothing', undefined],
    ['a header scheme', { kind: 'bearer', token: 't' }],
    ['an unknown scheme', { kind: 'ntlm' }],
    ['OAuth 2.0 with no owner', { kind: 'oauth2', grant: 'password' }],
    [
      'a field that is far too long',
      { kind: 'digest', username: 'x'.repeat(20_000), password: '' },
    ],
  ])('sanitizeSigning_%s_isNone', (_case: string, value: unknown) => {
    expect(sanitizeSigning(value)).toBeUndefined();
  });

  it('sanitizeSigning_oauth2_acquiresOnlyWhenPlainlyTrue', () => {
    const signing: ResolvedSigning | undefined = sanitizeSigning({
      kind: 'oauth2',
      owner: 'doc#r',
      acquire: 'yes',
      grant: 'nonsense',
    });

    expect([signing?.kind, signing?.kind === 'oauth2' && signing.acquire]).toEqual([
      'oauth2',
      false,
    ]);
  });
});
