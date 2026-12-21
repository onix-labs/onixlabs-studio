import { get, type IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { ApiOAuth2Status, ResolvedOAuth2 } from '@shared/api/api-auth-types';
import type { TransportRequest, TransportResponse } from '../api-client-transport';
import { OAuth2FlowError } from './oauth2-loopback';
import { codeChallenge } from './oauth2-pkce';
import {
  ApiOAuth2Tokens,
  isAllowedEndpoint,
  NO_TOKEN_FOR_AGENT,
  TokenConnection,
} from './oauth2-tokens';

/**
 * Brings the browser back to the loopback server, as a browser following the redirect would.
 * @param url The redirect, with its code and state.
 */
function comeBack(url: URL): void {
  get(url, (response: IncomingMessage): void => {
    response.resume();
  }).on('error', (): void => undefined);
}

/**
 * Determines whether anything answers at an address.
 * @param url The address.
 * @returns Returns a promise resolving true when something answered.
 */
function reachable(url: string): Promise<boolean> {
  return new Promise<boolean>((resolve: (value: boolean) => void): void => {
    get(url, (response: IncomingMessage): void => {
      response.resume();
      resolve(true);
    }).on('error', (): void => resolve(false));
  });
}

/**
 * How the token endpoint is reached in these tests.
 */
const CONNECTION: TokenConnection = {
  maxBodyBytes: 1024,
  acceptSelfSigned: 'never',
  proxy: { mode: 'none', address: '', bypass: '' },
  timeoutMs: 5_000,
};

/**
 * Builds an OAuth 2.0 auth with the fields a test cares about.
 * @param values The fields.
 * @returns Returns the auth.
 */
function auth(values: Partial<ResolvedOAuth2> = {}): ResolvedOAuth2 {
  return {
    kind: 'oauth2',
    grant: 'client-credentials',
    authUrl: 'https://auth.test/authorize',
    tokenUrl: 'https://auth.test/token',
    clientId: 'client',
    clientSecret: 'secret',
    scope: 'read write',
    username: '',
    password: '',
    pkce: true,
    clientAuth: 'basic',
    owner: 'doc#shop',
    acquire: true,
    ...values,
  };
}

/**
 * Builds a token endpoint's answer.
 * @param status The status.
 * @param body The JSON body.
 * @returns Returns the response.
 */
function answer(status: number, body: unknown): TransportResponse {
  const bytes: Uint8Array = new TextEncoder().encode(JSON.stringify(body));
  return {
    status,
    statusText: status === 200 ? 'OK' : 'Bad Request',
    headers: { 'content-type': 'application/json' },
    body: bytes,
    sizeBytes: bytes.byteLength,
    truncated: false,
    finalUrl: 'https://auth.test/token',
    redirected: false,
    firstByteMs: 1,
    unverified: false,
    protocol: 'HTTP/1.1',
  };
}

/**
 * Represents a token endpoint that answers from a list and remembers what it was asked.
 */
class FakeEndpoint {
  /**
   * Holds the requests it was sent.
   */
  public readonly asked: TransportRequest[] = [];

  /**
   * Holds the answers it gives, in order; the last is repeated.
   */
  public answers: TransportResponse[] = [
    answer(200, { access_token: 'token-1', expires_in: 3600 }),
  ];

  /**
   * Answers a request.
   * @param request The request.
   * @returns Returns a promise resolving the next answer.
   */
  public readonly transport: (request: TransportRequest) => Promise<TransportResponse> = (
    request: TransportRequest,
  ): Promise<TransportResponse> => {
    this.asked.push(request);
    const next: TransportResponse =
      this.answers.length > 1 ? this.answers.shift()! : this.answers[0];
    return Promise.resolve(next);
  };

  /**
   * Gets the form of the request it was sent at an index.
   * @param index The index.
   * @returns Returns the form.
   */
  public form(index: number): URLSearchParams {
    return new URLSearchParams((this.asked[index].body as string | null) ?? '');
  }
}

/**
 * Makes the tokens with a fake endpoint, a clock, and a browser that does nothing.
 * @param endpoint The endpoint.
 * @param clock The clock.
 * @param openBrowser The browser.
 * @returns Returns the tokens.
 */
function tokensWith(
  endpoint: FakeEndpoint,
  clock: { now: number } = { now: 1_000_000 },
  openBrowser: (url: string) => Promise<void> = (): Promise<void> => Promise.resolve(),
): ApiOAuth2Tokens {
  return new ApiOAuth2Tokens({
    transport: endpoint.transport,
    openBrowser,
    now: (): number => clock.now,
    loopbackTimeoutMs: 5_000,
  });
}

/**
 * Gets a token for an auth.
 * @param tokens The tokens.
 * @param value The auth.
 * @returns Returns a promise resolving the access token.
 */
function token(tokens: ApiOAuth2Tokens, value: ResolvedOAuth2 = auth()): Promise<string> {
  return tokens.accessToken(value, CONNECTION, new AbortController().signal);
}

describe('ApiOAuth2Tokens', () => {
  it('accessToken_clientCredentials_asksWithBasicAuthAndTheScope', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();

    const got: string = await token(tokensWith(endpoint));

    expect([
      got,
      endpoint.asked[0].method,
      endpoint.asked[0].headers['authorization'],
      endpoint.form(0).toString(),
      endpoint.asked[0].followRedirects,
    ]).toEqual([
      'token-1',
      'POST',
      `Basic ${Buffer.from('client:secret').toString('base64')}`,
      'grant_type=client_credentials&scope=read+write',
      false,
    ]);
  });

  it('accessToken_clientAuthInTheBody_sendsTheClientThere', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();

    await token(tokensWith(endpoint), auth({ clientAuth: 'body' }));

    expect([
      endpoint.asked[0].headers['authorization'],
      endpoint.form(0).get('client_id'),
      endpoint.form(0).get('client_secret'),
    ]).toEqual([undefined, 'client', 'secret']);
  });

  it('accessToken_password_sendsTheUsersCredentials', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();

    await token(tokensWith(endpoint), auth({ grant: 'password', username: 'ada', password: 'pw' }));

    expect([
      endpoint.form(0).get('grant_type'),
      endpoint.form(0).get('username'),
      endpoint.form(0).get('password'),
    ]).toEqual(['password', 'ada', 'pw']);
  });

  it('accessToken_twice_usesTheKeptToken', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);

    await token(tokens);
    await token(tokens);

    expect(endpoint.asked).toHaveLength(1);
  });

  it('accessToken_atOnce_sharesOneFlow', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);

    await Promise.all([token(tokens), token(tokens)]);

    expect(endpoint.asked).toHaveLength(1);
  });

  it('accessToken_forAnotherOwnerOrScope_getsAnotherToken', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);

    await token(tokens);
    await token(tokens, auth({ owner: 'doc#other' }));
    await token(tokens, auth({ scope: 'admin' }));

    expect(endpoint.asked).toHaveLength(3);
  });

  it('accessToken_expired_refreshesKeepingTheRefreshToken', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [
      answer(200, { access_token: 'first', expires_in: 60, refresh_token: 'r1' }),
      answer(200, { access_token: 'second', expires_in: 60 }),
      answer(200, { access_token: 'third', expires_in: 60 }),
    ];
    const clock: { now: number } = { now: 0 };
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint, clock);

    await token(tokens);
    clock.now = 61_000;
    const second: string = await token(tokens);
    clock.now = 200_000;
    const third: string = await token(tokens);

    expect([
      second,
      third,
      endpoint.form(1).get('grant_type'),
      endpoint.form(1).get('refresh_token'),
      endpoint.form(2).get('refresh_token'),
    ]).toEqual(['second', 'third', 'refresh_token', 'r1', 'r1']);
  });

  it('accessToken_whenTheRefreshIsRefused_getsANewTokenTheGrantsWay', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [
      answer(200, { access_token: 'first', expires_in: 60, refresh_token: 'r1' }),
      answer(400, { error: 'invalid_grant' }),
      answer(200, { access_token: 'fresh', expires_in: 60 }),
    ];
    const clock: { now: number } = { now: 0 };
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint, clock);

    await token(tokens);
    clock.now = 61_000;
    const got: string = await token(tokens);

    expect([got, endpoint.form(2).get('grant_type')]).toEqual(['fresh', 'client_credentials']);
  });

  it('accessToken_mayNotAcquire_withNoTokenKept_refusesWithoutAsking', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();

    await expect(token(tokensWith(endpoint), auth({ acquire: false }))).rejects.toThrow(
      NO_TOKEN_FOR_AGENT,
    );
    expect(endpoint.asked).toHaveLength(0);
  });

  it('accessToken_mayNotAcquire_usesATokenTheUserGot', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);
    await token(tokens);

    const got: string = await token(tokens, auth({ acquire: false }));

    expect(got).toBe('token-1');
  });

  it('accessToken_mayNotAcquire_doesNotRefreshAnExpiredToken', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [answer(200, { access_token: 'first', expires_in: 60, refresh_token: 'r' })];
    const clock: { now: number } = { now: 0 };
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint, clock);
    await token(tokens);
    clock.now = 61_000;

    await expect(token(tokens, auth({ acquire: false }))).rejects.toThrow(NO_TOKEN_FOR_AGENT);
    expect(endpoint.asked).toHaveLength(1);
  });

  it('accessToken_whenTheEndpointRefuses_saysWhatItSaid', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [answer(401, { error: 'invalid_client', error_description: 'Bad secret' })];

    await expect(token(tokensWith(endpoint))).rejects.toThrow(
      'The token endpoint refused: invalid_client (Bad secret).',
    );
  });

  it('accessToken_whenTheAnswerHasNoToken_saysSo', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [answer(200, { nothing: true })];

    await expect(token(tokensWith(endpoint))).rejects.toThrow(
      'The token endpoint answered 200 OK with no token.',
    );
  });

  it.each([
    ['plain HTTP elsewhere', 'http://auth.test/token', false],
    ['plain HTTP on this machine', 'http://127.0.0.1:9000/token', true],
    ['localhost', 'http://localhost/token', true],
    ['a name under localhost', 'http://evil.localhost/token', false],
    ['IPv6 loopback', 'http://[::1]:9000/token', true],
    ['HTTPS', 'https://auth.test/token', true],
    ['another scheme', 'file:///etc/passwd', false],
    ['not an address', 'nonsense', false],
  ])('isAllowedEndpoint_%s_is_%s', (_case: string, address: string, allowed: boolean) => {
    expect(isAllowedEndpoint(address)).toBe(allowed);
  });

  it('accessToken_aTokenUrlInTheClear_isRefusedWithoutSending', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();

    await expect(
      token(tokensWith(endpoint), auth({ tokenUrl: 'http://auth.test/token' })),
    ).rejects.toThrow(/must start with https/);
    expect(endpoint.asked).toHaveLength(0);
  });

  it('accessToken_aTokenThatLivesSeconds_isGoodWhenItArrives', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [answer(200, { access_token: 'short-lived', expires_in: 5 })];
    const clock: { now: number } = { now: 0 };
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint, clock);

    await token(tokens);
    clock.now = 4_000;
    await token(tokens);

    expect([endpoint.asked.length, tokens.status(auth()).state]).toEqual([1, 'valid']);
  });

  it('accessToken_anEmptyToken_isRefused', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [answer(200, { access_token: '' })];

    await expect(token(tokensWith(endpoint))).rejects.toThrow(/with no token/);
  });

  it('status_ofAShortToken_showsNoneOfIt', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [answer(200, { access_token: 'abcd1234' })];
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);
    await token(tokens);

    expect(tokens.status(auth()).masked).toBe('••••');
  });

  it('status_masksTheToken_andSaysWhenItExpires', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [
      answer(200, { access_token: 'abcdefgh1234', expires_in: 100, refresh_token: 'r' }),
    ];
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint, { now: 0 });
    await token(tokens);

    const status: ApiOAuth2Status = tokens.status(auth());

    expect(status).toEqual({
      state: 'valid',
      masked: '••••1234',
      expiresAt: 100_000,
      refreshable: true,
    });
  });

  it('forget_dropsTheToken', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);
    await token(tokens);

    tokens.forget(auth());

    expect(tokens.status(auth()).state).toBe('none');
  });

  it('renew_getsANewToken_whateverIsKept', async () => {
    const endpoint: FakeEndpoint = new FakeEndpoint();
    endpoint.answers = [
      answer(200, { access_token: 'old-token' }),
      answer(200, { access_token: 'new-token' }),
    ];
    const tokens: ApiOAuth2Tokens = tokensWith(endpoint);
    await token(tokens);

    const status: ApiOAuth2Status = await tokens.renew(
      auth(),
      CONNECTION,
      new AbortController().signal,
    );

    expect([status.masked, await token(tokens)]).toEqual(['••••oken', 'new-token']);
  });

  describe('authorisation code', () => {
    it('accessToken_signsInThroughTheBrowser_withStateAndPkce', async () => {
      const endpoint: FakeEndpoint = new FakeEndpoint();
      let opened: URL | undefined;
      const browser: (address: string) => Promise<void> = (address: string): Promise<void> => {
        opened = new URL(address);
        const back: URL = new URL(opened.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', 'the-code');
        back.searchParams.set('state', opened.searchParams.get('state')!);
        // The browser comes back a moment later, as a real one would.
        setTimeout((): void => {
          comeBack(back);
        }, 10);
        return Promise.resolve();
      };
      const tokens: ApiOAuth2Tokens = tokensWith(endpoint, undefined, browser);

      const got: string = await token(tokens, auth({ grant: 'authorization-code' }));

      const form: URLSearchParams = endpoint.form(0);
      expect([
        got,
        opened?.origin + (opened?.pathname ?? ''),
        opened?.searchParams.get('response_type'),
        opened?.searchParams.get('client_id'),
        opened?.searchParams.get('code_challenge_method'),
        new URL(opened!.searchParams.get('redirect_uri')!).hostname,
        form.get('grant_type'),
        form.get('code'),
        form.get('redirect_uri'),
        codeChallenge(form.get('code_verifier') ?? ''),
      ]).toEqual([
        'token-1',
        'https://auth.test/authorize',
        'code',
        'client',
        'S256',
        '127.0.0.1',
        'authorization_code',
        'the-code',
        opened?.searchParams.get('redirect_uri'),
        opened?.searchParams.get('code_challenge'),
      ]);
    });

    it('accessToken_withoutPkce_sendsNoChallengeAndNoVerifier', async () => {
      const endpoint: FakeEndpoint = new FakeEndpoint();
      let opened: URL | undefined;
      const browser: (address: string) => Promise<void> = (address: string): Promise<void> => {
        opened = new URL(address);
        const back: URL = new URL(opened.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', 'c');
        back.searchParams.set('state', opened.searchParams.get('state')!);
        setTimeout((): void => {
          comeBack(back);
        }, 10);
        return Promise.resolve();
      };

      await token(
        tokensWith(endpoint, undefined, browser),
        auth({ grant: 'authorization-code', pkce: false }),
      );

      expect([
        opened?.searchParams.has('code_challenge'),
        endpoint.form(0).has('code_verifier'),
      ]).toEqual([false, false]);
    });

    it('accessToken_anAuthorisationUrlInTheClear_opensNoBrowser', async () => {
      const endpoint: FakeEndpoint = new FakeEndpoint();
      const opened: string[] = [];
      const browser: (address: string) => Promise<void> = (address: string): Promise<void> => {
        opened.push(address);
        return Promise.resolve();
      };

      await expect(
        token(
          tokensWith(endpoint, undefined, browser),
          auth({ grant: 'authorization-code', authUrl: 'javascript:alert(1)' }),
        ),
      ).rejects.toBeInstanceOf(OAuth2FlowError);
      expect(opened).toEqual([]);
    });

    it('accessToken_whenTheBrowserCannotOpen_failsAndStopsListening', async () => {
      const endpoint: FakeEndpoint = new FakeEndpoint();
      let redirect: string = '';
      const browser: (address: string) => Promise<void> = (address: string): Promise<void> => {
        redirect = new URL(address).searchParams.get('redirect_uri')!;
        return Promise.reject(new Error('No browser'));
      };

      await expect(
        token(tokensWith(endpoint, undefined, browser), auth({ grant: 'authorization-code' })),
      ).rejects.toThrow('No browser');
      expect(await reachable(redirect)).toBe(false);
    });
  });
});
