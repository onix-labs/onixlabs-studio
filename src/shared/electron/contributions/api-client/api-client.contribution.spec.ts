import { beforeEach, describe, expect, it, vi } from 'vitest';

// The import's open dialog is replaced in each test; Electron itself is never reached.
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {} }));
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import type { ApiImportOutcome } from '@shared/api/api-import-types';
import type { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import { runScriptInSandbox } from './api-script-sandbox';
import { ContributionListener, ContributionLogger, InvokeHandler } from '../main-contribution';
import { ApiPassphraseStatus } from '@shared/api/api-client-channels';
import { ApiClientContribution } from './api-client.contribution';
import { ApiPassphrases, SecretStorage } from './api-client-passphrases';
import { PassphraseNeededError } from './api-client-tls';
import { TransportRequest, TransportResponse } from './api-client-transport';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import { NO_TOKEN_FOR_AGENT } from './auth/oauth2-tokens';

/**
 * Builds a transport response with the fields a test cares about.
 */
function answer(values: Partial<TransportResponse> = {}): TransportResponse {
  return {
    status: 200,
    statusText: 'OK',
    headers: {},
    body: new Uint8Array(),
    sizeBytes: 0,
    wireBytes: 0,
    truncated: false,
    finalUrl: 'https://api.test/thing',
    redirected: false,
    firstByteMs: 1,
    unverified: false,
    protocol: 'HTTP/1.1',
    ...values,
  };
}

/**
 * A stand-in contribution context capturing the handlers the contribution registers.
 */
class FakeContext {
  /**
   * Holds the invoke handlers, keyed by channel.
   */
  public readonly handlers: Map<string, InvokeHandler> = new Map<string, InvokeHandler>();

  /**
   * Holds the fire-and-forget listeners, keyed by channel.
   */
  public readonly listeners: Map<string, ContributionListener> = new Map<
    string,
    ContributionListener
  >();

  /**
   * Records an invoke handler.
   * @param channel The channel.
   * @param handler The handler.
   */
  public handle(channel: string, handler: InvokeHandler): void {
    this.handlers.set(channel, handler);
  }

  /**
   * Records a listener.
   * @param channel The channel.
   * @param listener The listener.
   */
  public on(channel: string, listener: ContributionListener): void {
    this.listeners.set(channel, listener);
  }

  /**
   * Ignores renderer pushes; this contribution makes none.
   */
  public send(): void {
    // Nothing to record: the request engine pushes nothing to the renderer.
  }

  /**
   * Fails on any permission request; this contribution declares none.
   */
  public permission<T>(): T {
    throw new Error('no permissions declared');
  }

  /**
   * Reports no main window.
   * @returns Returns null.
   */
  public mainWindow(): null {
    return null;
  }

  /**
   * Holds everything the contribution logged, as text.
   */
  public readonly logged: string[] = [];

  /**
   * Records the contribution's logging.
   */
  public readonly log: ContributionLogger = {
    error: (...args: unknown[]): void => {
      this.logged.push(JSON.stringify(args));
    },
    warn: (...args: unknown[]): void => {
      this.logged.push(JSON.stringify(args));
    },
    info: (...args: unknown[]): void => {
      this.logged.push(JSON.stringify(args));
    },
  };
}

/**
 * Builds a resolved request with the fields a test cares about.
 */
function request(values: Partial<ResolvedHttpRequest> = {}): ResolvedHttpRequest {
  return {
    id: 'req-1',
    method: 'GET',
    url: 'https://api.test/thing',
    headers: {},
    body: null,
    timeoutMs: 5_000,
    followRedirects: true,
    ...values,
  };
}

describe('ApiClientContribution', () => {
  let context: FakeContext;
  let transport: (request: TransportRequest) => Promise<TransportResponse>;
  let sent: TransportRequest | undefined;
  let passphrases: ApiPassphrases;
  let proxyPasswords: ApiPassphrases;
  let proxyFile: Buffer | null;

  /**
   * Sends a request through the registered handler.
   */
  async function send(spec: ResolvedHttpRequest): Promise<HttpOutcome> {
    const handler: InvokeHandler = context.handlers.get(ApiClientChannel.Send)!;
    return (await handler({} as never, spec)) as HttpOutcome;
  }

  beforeEach(() => {
    sent = undefined;
    transport = (): Promise<TransportResponse> => Promise.resolve(answer());
    // No secure storage, so nothing reaches a file.
    passphrases = new ApiPassphrases(
      (): Promise<SecretStorage> =>
        Promise.resolve({
          isEncryptionAvailable: (): boolean => false,
          encryptString: (): Buffer => {
            throw new Error('unavailable');
          },
          decryptString: (): string => {
            throw new Error('unavailable');
          },
        }),
      {
        read: (): Promise<null> => Promise.resolve(null),
        write: (): Promise<void> => Promise.reject(new Error('unavailable')),
        remove: (): Promise<void> => Promise.resolve(),
      },
    );
    // A fake secure storage that does encrypt, so what reaches the file can be checked.
    proxyFile = null;
    proxyPasswords = new ApiPassphrases(
      (): Promise<SecretStorage> =>
        Promise.resolve({
          isEncryptionAvailable: (): boolean => true,
          encryptString: (plaintext: string): Buffer =>
            Buffer.from(
              Buffer.from(plaintext, 'utf8').toString('base64').split('').reverse().join(''),
            ),
          decryptString: (encrypted: Buffer): string =>
            Buffer.from(encrypted.toString().split('').reverse().join(''), 'base64').toString(
              'utf8',
            ),
        }),
      {
        read: (): Promise<Buffer | null> => Promise.resolve(proxyFile),
        write: (data: Buffer): Promise<void> => {
          proxyFile = data;
          return Promise.resolve();
        },
        remove: (): Promise<void> => {
          proxyFile = null;
          return Promise.resolve();
        },
      },
    );
    const contribution: ApiClientContribution = new ApiClientContribution(
      (request: TransportRequest): Promise<TransportResponse> => {
        sent = request;
        return transport(request);
      },
      passphrases,
      proxyPasswords,
      undefined,
      // In the same thread here: the worker's bundle is built by build:electron, not by the specs.
      (run: ApiScriptRun): Promise<ApiScriptOutcome> => runScriptInSandbox(run),
    );
    context = new FakeContext();
    contribution.activate(context);
  });

  it('activate_registersTheSendHandlerAndTheCancelListener', () => {
    expect(context.handlers.has(ApiClientChannel.Send)).toBe(true);
    expect(context.listeners.has(ApiClientChannel.Cancel)).toBe(true);
  });

  it('send_whenTheServerResponds_reportsTheStatusHeadersBodyAndSize', async () => {
    const text: string = '{"ok":true}';
    transport = (): Promise<TransportResponse> =>
      Promise.resolve(
        answer({
          status: 201,
          statusText: 'Created',
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(text),
          sizeBytes: text.length,
          wireBytes: 7,
        }),
      );

    const outcome: HttpOutcome = await send(request());

    expect(outcome.kind).toBe('response');
    if (outcome.kind === 'response') {
      expect(outcome.status).toBe(201);
      expect(outcome.headers['content-type']).toBe('application/json');
      expect(outcome.body).toBe(text);
      expect(outcome.sizeBytes).toBe(text.length);
      expect(outcome.wireBytes).toBe(7);
    }
  });

  it('send_whenTheBodyWasCut_saysSo', async () => {
    transport = (): Promise<TransportResponse> => Promise.resolve(answer({ truncated: true }));

    expect(await send(request())).toMatchObject({ kind: 'response', truncated: true });
  });

  it('send_whenTheStatusIsAnError_isStillAResponseRatherThanAFailure', async () => {
    // A 500 is an answer. Only the absence of an answer is a failure — the distinction the user cares
    // about, and one a status code cannot carry.
    transport = (): Promise<TransportResponse> => Promise.resolve(answer({ status: 500 }));

    expect((await send(request())).kind).toBe('response');
  });

  it('send_whenTheTransportFails_reportsAFailureCarryingTheUnderlyingCause', async () => {
    transport = (): Promise<TransportResponse> =>
      Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:9'));

    const outcome: HttpOutcome = await send(request());

    expect(outcome.kind).toBe('failure');
    if (outcome.kind === 'failure') {
      expect(outcome.message).toContain('ECONNREFUSED');
      expect(outcome.cancelled).toBe(false);
    }
  });

  it('send_whenCancelled_reportsAFailureMarkedAsCancelled', async () => {
    const aborted: Error = new Error('The operation was aborted');
    aborted.name = 'AbortError';
    transport = (): Promise<TransportResponse> => Promise.reject(aborted);

    const outcome: HttpOutcome = await send(request());

    expect(outcome.kind).toBe('failure');
    if (outcome.kind === 'failure') {
      expect(outcome.cancelled).toBe(true);
    }
  });

  it('send_forABodylessMethod_dropsTheBodyRatherThanSendingAProtocolError', async () => {
    // A GET with a body is a protocol error, whatever the editor holds, so the engine drops it.
    await send(request({ method: 'GET', body: '{"a":1}' }));

    expect(sent?.url).toBe('https://api.test/thing');
    expect(sent?.body).toBeNull();
  });

  it('send_whenRedirectsAreNotFollowed_asksTheTransportForTheRedirectItself', async () => {
    // Seeing the 302 itself is the point of turning redirects off.
    await send(request({ followRedirects: false }));

    expect(sent?.followRedirects).toBe(false);
  });

  it('send_passesTheSettingsThroughToTheTransport', async () => {
    await send(
      request({
        maxBodyBytes: 8,
        acceptSelfSigned: 'always',
        proxy: { mode: 'custom', address: 'p:1', bypass: '' },
      }),
    );

    expect(sent).toMatchObject({
      maxBodyBytes: 8,
      acceptSelfSigned: 'always',
      proxy: { mode: 'custom', address: 'p:1' },
    });
  });

  it('send_passesTheCertificateCheckRedirectLimitAndTlsThrough', async () => {
    const tls: NonNullable<ResolvedHttpRequest['tls']> = {
      clientCertificates: [
        { id: 'c', host: 'api.test', format: 'pem', certPath: '/c.pem', keyPath: '/c.key' },
      ],
      caPaths: ['/ca.pem'],
    };

    await send(request({ verifyTls: false, maxRedirects: 3, tls }));

    expect(sent).toMatchObject({ verifyTls: false, maxRedirects: 3, tls });
  });

  it('send_boundsTheRedirectLimit_whateverTheRendererSent', async () => {
    await send(request({ maxRedirects: 10_000 }));
    expect(sent?.maxRedirects).toBe(50);

    await send(request({ maxRedirects: 0 }));
    expect(sent?.maxRedirects).toBe(1);

    await send(request({ maxRedirects: Number.NaN }));
    expect(sent?.maxRedirects).toBe(50);
  });

  it('send_whenACertificateWentUnchecked_saysSoOnTheResponse', async () => {
    transport = (): Promise<TransportResponse> => Promise.resolve(answer({ unverified: true }));
    expect(await send(request())).toMatchObject({ kind: 'response', unverified: true });

    transport = (): Promise<TransportResponse> => Promise.resolve(answer());
    expect('unverified' in (await send(request()))).toBe(false);
  });

  it('send_allowsHttp2_unlessTheRendererSaysNot', async () => {
    await send(request());
    expect(sent?.allowHttp2).toBe(true);

    await send(request({ allowHttp2: false }));
    expect(sent?.allowHttp2).toBe(false);

    // Only a boolean false turns it off.
    await send(request({ allowHttp2: 0 as unknown as boolean }));
    expect(sent?.allowHttp2).toBe(true);
  });

  it('send_saysWhichProtocolTheResponseCameBy', async () => {
    transport = (): Promise<TransportResponse> => Promise.resolve(answer({ protocol: 'HTTP/2' }));
    expect(await send(request())).toMatchObject({ kind: 'response', protocol: 'HTTP/2' });
  });

  it('send_whenAKeyIsLocked_saysWhichFile_soTheUserCanBeAsked', async () => {
    transport = (): Promise<TransportResponse> =>
      Promise.reject(new PassphraseNeededError('/c.key', false));

    expect(await send(request())).toMatchObject({
      kind: 'failure',
      passphraseFor: '/c.key',
      cancelled: false,
    });
  });

  it('setPassphrase_keepsIt_withoutLoggingIt', async () => {
    const set: InvokeHandler = context.handlers.get(ApiClientChannel.SetPassphrase)!;
    const status: InvokeHandler = context.handlers.get(ApiClientChannel.PassphraseStatus)!;

    expect(await set({} as never, '/c.key', 'hunter2')).toBe('session');

    expect(await passphrases.get('/c.key')).toBe('hunter2');
    expect((await status({} as never, ['/c.key', '/d.key'])) as ApiPassphraseStatus).toEqual({
      persistent: false,
      kept: ['/c.key'],
    });
    expect(context.logged.join('\n')).not.toContain('hunter2');
  });

  it('setPassphrase_forSomethingThatIsNotAFile_isRefused', async () => {
    const set: InvokeHandler = context.handlers.get(ApiClientChannel.SetPassphrase)!;

    await expect(Promise.resolve(set({} as never, 'relative.key', 'x'))).rejects.toThrow();
    await expect(Promise.resolve(set({} as never, '/c.key', 7))).rejects.toThrow();
  });

  it('forgetPassphrase_forgetsIt', async () => {
    await passphrases.set('/c.key', 'hunter2');

    await context.handlers.get(ApiClientChannel.ForgetPassphrase)!({} as never, '/c.key');

    expect(await passphrases.get('/c.key')).toBeUndefined();
  });

  it('setProxyPassword_keepsItEncrypted_withoutLoggingIt', async () => {
    const set: InvokeHandler = context.handlers.get(ApiClientChannel.SetProxyPassword)!;
    const status: InvokeHandler = context.handlers.get(ApiClientChannel.ProxyPasswordStatus)!;
    const key: string = 'socks5://ann@proxy.test:1080';

    expect(await set({} as never, key, 'hunter2')).toBe('stored');

    expect(await proxyPasswords.get(key)).toBe('hunter2');
    expect(proxyFile).not.toBeNull();
    expect(proxyFile?.toString('utf8')).not.toContain('hunter2');
    expect(
      (await status({} as never, [
        key,
        'http://bob@proxy.test:80',
        'not a key',
      ])) as ApiPassphraseStatus,
    ).toEqual({ persistent: true, kept: [key] });
    expect(context.logged.join('\n')).not.toContain('hunter2');
    // Apart from the certificate passphrases.
    expect(await passphrases.get(key)).toBeUndefined();
  });

  it('setProxyPassword_forSomethingThatIsNotAProxyKey_isRefused', async () => {
    const set: InvokeHandler = context.handlers.get(ApiClientChannel.SetProxyPassword)!;

    await expect(Promise.resolve(set({} as never, '/c.key', 'x'))).rejects.toThrow();
    await expect(Promise.resolve(set({} as never, 'ftp://ann@p:1', 'x'))).rejects.toThrow();
    await expect(
      Promise.resolve(set({} as never, 'http://ann@p:80', 'x'.repeat(256))),
    ).rejects.toThrow();
    await expect(Promise.resolve(set({} as never, 'http://ann@p:80', 7))).rejects.toThrow();
  });

  it('forgetProxyPassword_forgetsIt', async () => {
    await proxyPasswords.set('http://ann@p:80', 'hunter2');

    await context.handlers.get(ApiClientChannel.ForgetProxyPassword)!(
      {} as never,
      'http://ann@p:80',
    );

    expect(await proxyPasswords.get('http://ann@p:80')).toBeUndefined();
    expect(proxyFile).toBeNull();
  });

  it('send_passesTheProxysUsernameThrough_andNoPassword', async () => {
    await proxyPasswords.set('http://ann@p:1', 'hunter2');

    await send(request({ proxy: { mode: 'custom', address: 'p:1', bypass: '', username: 'ann' } }));

    expect(sent?.proxy).toEqual({ mode: 'custom', address: 'p:1', bypass: '', username: 'ann' });
    expect(JSON.stringify(sent)).not.toContain('hunter2');
  });

  describe('run script', () => {
    it('runScript_runsTheScriptInTheSandbox_andLogsNoValue', async () => {
      const outcome: ApiScriptOutcome = (await context.handlers.get(ApiClientChannel.RunScript)!(
        {} as never,
        {
          phase: 'post',
          script: `variables.set('token', 'secret-token'); test('ok', () => expect(res.status).to.equal(200));`,
          request: { method: 'GET', url: 'https://api.test/', headers: {}, query: {}, body: null },
          response: { status: 200, statusText: 'OK', headers: {}, body: '', responseTime: 1 },
          variables: {},
          assertions: [],
        },
      )) as ApiScriptOutcome;

      expect(outcome.tests).toEqual([{ name: 'ok', passed: true }]);
      expect(outcome.runtime).toEqual({ token: 'secret-token' });
      expect(context.logged.join('\n')).not.toContain('secret-token');
    });

    it.each<[string, unknown]>([
      ['nothing', undefined],
      ['an unknown phase', { phase: 'during', script: '', request: {} }],
      [
        'a script that is not text',
        { phase: 'pre', script: 1, request: { method: 'GET', url: '' } },
      ],
      [
        'a script that is too long',
        { phase: 'pre', script: 'x'.repeat(300_000), request: { method: 'GET', url: '' } },
      ],
    ])('runScript_refuses %s', async (_what: string, run: unknown) => {
      await expect(
        context.handlers.get(ApiClientChannel.RunScript)!({} as never, run),
      ).rejects.toThrow('Not a script run');
    });
  });

  describe('import', () => {
    /**
     * Holds the windows the open dialog was shown over.
     */
    let asked: unknown[];

    /**
     * Activates a contribution whose open dialog answers with a path.
     * @param chosen The path the dialog answers with, or null for a cancel.
     */
    function activateWith(chosen: string | null): void {
      asked = [];
      const contribution: ApiClientContribution = new ApiClientContribution(
        transport,
        passphrases,
        proxyPasswords,
        (sender: unknown): Promise<string | null> => {
          asked.push(sender);
          return Promise.resolve(chosen);
        },
      );
      context = new FakeContext();
      contribution.activate(context);
    }

    it('import_readsTheFileTheUserChose_andNothingTheRendererNames', async () => {
      activateWith(
        'src/shared/electron/contributions/api-client/import/fixtures/postman-collection.json',
      );
      const sender: object = { id: 1 };

      const outcome: ApiImportOutcome = (await context.handlers.get(ApiClientChannel.Import)!(
        { sender } as never,
        '/etc/passwd',
      )) as ApiImportOutcome;

      expect(asked).toEqual([sender]);
      expect(outcome).toMatchObject({ kind: 'imported', result: { name: 'Orders API' } });
      expect(context.logged.join('\n')).toContain('Imported a file');
    });

    it('import_whenTheDialogIsCancelled_readsNothing', async () => {
      activateWith(null);

      expect(await context.handlers.get(ApiClientChannel.Import)!({ sender: {} } as never)).toEqual(
        { kind: 'cancelled' },
      );
    });

    it('import_ofAFileThatIsNotOne_saysWhy', async () => {
      activateWith('package.json');

      expect(
        await context.handlers.get(ApiClientChannel.Import)!({ sender: {} } as never),
      ).toMatchObject({ kind: 'failed', code: 'not-recognised' });
      expect(context.logged.join('\n')).toContain('not-recognised');
    });
  });

  describe('auth applied here (#1668)', () => {
    /**
     * An OAuth 2.0 signing with the fields a test cares about.
     * @param acquire Whether a token may be got.
     * @returns Returns the signing.
     */
    function oauth2(acquire: boolean): ResolvedSigning {
      return {
        kind: 'oauth2',
        grant: 'client-credentials',
        authUrl: '',
        tokenUrl: 'https://auth.test/token',
        clientId: 'client',
        clientSecret: 'secret',
        scope: '',
        username: '',
        password: '',
        pkce: true,
        clientAuth: 'basic',
        owner: 'doc#r',
        acquire,
      };
    }

    /**
     * Answers the token endpoint with a token, and anything else with an empty 200.
     * @param going The request.
     * @returns Returns the answer.
     */
    function tokenOrEmpty(going: TransportRequest): Promise<TransportResponse> {
      return Promise.resolve(
        going.url === 'https://auth.test/token'
          ? answer({
              body: new TextEncoder().encode('{"access_token":"the-token","expires_in":3600}'),
            })
          : answer(),
      );
    }

    it('send_forTheAgent_masksTheTokenAServerEchoesBack', async () => {
      transport = (going: TransportRequest): Promise<TransportResponse> =>
        going.url === 'https://auth.test/token'
          ? tokenOrEmpty(going)
          : Promise.resolve(
              answer({
                headers: { 'x-echo': going.headers['authorization'] ?? '' },
                body: new TextEncoder().encode(
                  JSON.stringify({ seen: going.headers['authorization'] }),
                ),
              }),
            );
      await send(request({ signing: oauth2(true) }));

      const outcome: HttpOutcome = await send(request({ signing: oauth2(false) }));

      expect(JSON.stringify(outcome)).not.toContain('the-token');
      expect(outcome.kind === 'response' && outcome.headers['x-echo']).toBe('Bearer ••••');
    });

    it('send_forTheAgent_withNoTokenKept_isRefused_andNothingIsSent', async () => {
      const urls: string[] = [];
      transport = (going: TransportRequest): Promise<TransportResponse> => {
        urls.push(going.url);
        return tokenOrEmpty(going);
      };

      const outcome: HttpOutcome = await send(request({ signing: oauth2(false) }));

      expect([outcome.kind === 'failure' && outcome.message, urls]).toEqual([
        NO_TOKEN_FOR_AGENT,
        [],
      ]);
    });

    it('send_forTheUser_getsAToken_thenTheAgentMayUseIt', async () => {
      const seen: TransportRequest[] = [];
      transport = (going: TransportRequest): Promise<TransportResponse> => {
        seen.push(going);
        return tokenOrEmpty(going);
      };

      await send(request({ signing: oauth2(true) }));
      await send(request({ signing: oauth2(false) }));

      const last: TransportRequest = seen[seen.length - 1];
      expect([seen.length, last.headers['authorization'], last.sameOriginRedirects]).toEqual([
        3,
        'Bearer the-token',
        true,
      ]);
      expect(context.logged.join('\n')).not.toContain('the-token');
    });

    it('send_withATokenThatLivesSeconds_asksTheEndpointOnce', async () => {
      const urls: string[] = [];
      transport = (going: TransportRequest): Promise<TransportResponse> => {
        urls.push(going.url);
        return Promise.resolve(
          going.url === 'https://auth.test/token'
            ? answer({
                body: new TextEncoder().encode('{"access_token":"short-token","expires_in":1}'),
              })
            : answer(),
        );
      };

      await send(request({ signing: oauth2(true) }));

      expect(urls).toEqual(['https://auth.test/token', 'https://api.test/thing']);
    });

    it('oauth2Token_whileThatRequestIsBeingSent_leavesTheSendCancellable', async () => {
      let release: () => void = (): void => undefined;
      let reached: () => void = (): void => undefined;
      const going: Promise<void> = new Promise<void>((resolve: () => void): void => {
        reached = resolve;
      });
      transport = (): Promise<TransportResponse> =>
        new Promise<TransportResponse>((resolve: (value: TransportResponse) => void): void => {
          release = (): void => resolve(answer());
          reached();
        });
      const sending: Promise<HttpOutcome> = send(request());
      // The send reads its files and opens its cookie jar (#1672) before it reaches the transport.
      await going;

      const outcome: unknown = await context.handlers.get(ApiClientChannel.OAuth2Token)!(
        {} as never,
        request({ signing: oauth2(true) }),
      );
      release();
      await sending;

      expect(outcome).toMatchObject({ ok: false });
    });

    it('oauth2Token_getsATokenAndReportsItsStatus_neverTheToken', async () => {
      transport = tokenOrEmpty;

      const outcome: unknown = await context.handlers.get(ApiClientChannel.OAuth2Token)!(
        {} as never,
        request({ signing: oauth2(false) }),
      );

      expect(outcome).toMatchObject({ ok: true, status: { state: 'valid', masked: '••••oken' } });
      expect(JSON.stringify(outcome)).not.toContain('the-token');
      expect(
        await context.handlers.get(ApiClientChannel.OAuth2Status)!({} as never, oauth2(false)),
      ).toMatchObject({ state: 'valid' });
    });

    it('oauth2Forget_forgetsTheToken', async () => {
      transport = tokenOrEmpty;
      await context.handlers.get(ApiClientChannel.OAuth2Token)!(
        {} as never,
        request({ signing: oauth2(true) }),
      );

      await context.handlers.get(ApiClientChannel.OAuth2Forget)!({} as never, oauth2(true));

      expect(
        await context.handlers.get(ApiClientChannel.OAuth2Status)!({} as never, oauth2(true)),
      ).toMatchObject({ state: 'none' });
    });

    it('oauth2Status_ofSomethingElse_isRefused', () => {
      expect(() =>
        context.handlers.get(ApiClientChannel.OAuth2Status)!({} as never, { kind: 'bearer' }),
      ).toThrow('Not an OAuth 2.0 auth');
    });

    it('send_withDigest_answersTheChallenge', async () => {
      const seen: TransportRequest[] = [];
      transport = (going: TransportRequest): Promise<TransportResponse> => {
        seen.push(going);
        return Promise.resolve(
          seen.length === 1
            ? answer({
                status: 401,
                headers: { 'www-authenticate': 'Digest realm="r", nonce="n"' },
              })
            : answer(),
        );
      };

      const outcome: HttpOutcome = await send(
        request({ signing: { kind: 'digest', username: 'u', password: 'p' } }),
      );

      expect([outcome.kind === 'response' && outcome.status, seen.length]).toEqual([200, 2]);
      expect(seen[1].headers['authorization']).toMatch(/^Digest username="u", realm="r"/);
    });
  });

  describe('secrets (#1665)', () => {
    /**
     * Holds the encrypted file the secrets are kept in.
     */
    let secretFile: Buffer | null;

    /**
     * Holds the store the secrets are kept in.
     */
    let secrets: ApiPassphrases;

    /**
     * Gets a registered handler.
     * @param channel The channel.
     * @returns Returns the handler.
     */
    function handler(channel: ApiClientChannel): InvokeHandler {
      return context.handlers.get(channel)!;
    }

    beforeEach(() => {
      secretFile = null;
      secrets = new ApiPassphrases(
        (): Promise<SecretStorage> =>
          Promise.resolve({
            isEncryptionAvailable: (): boolean => true,
            encryptString: (plaintext: string): Buffer =>
              Buffer.from(
                Buffer.from(plaintext, 'utf8').toString('base64').split('').reverse().join(''),
              ),
            decryptString: (encrypted: Buffer): string =>
              Buffer.from(encrypted.toString().split('').reverse().join(''), 'base64').toString(
                'utf8',
              ),
          }),
        {
          read: (): Promise<Buffer | null> => Promise.resolve(secretFile),
          write: (data: Buffer): Promise<void> => {
            secretFile = data;
            return Promise.resolve();
          },
          remove: (): Promise<void> => {
            secretFile = null;
            return Promise.resolve();
          },
        },
      );
      const contribution: ApiClientContribution = new ApiClientContribution(
        (sentRequest: TransportRequest): Promise<TransportResponse> => {
          sent = sentRequest;
          return transport(sentRequest);
        },
        passphrases,
        proxyPasswords,
        undefined,
        undefined,
        secrets,
      );
      context = new FakeContext();
      contribution.activate(context);
    });

    it('setSecret_keepsItEncrypted_andNeverLogsIt', async () => {
      const key: string = 'doc/d1/environment/e1/v1';

      expect(await handler(ApiClientChannel.SetSecret)({} as never, key, 's3cret-value')).toBe(
        'stored',
      );

      expect(await secrets.get(key)).toBe('s3cret-value');
      expect(secretFile?.toString('utf8')).not.toContain('s3cret-value');
      expect(context.logged.join('\n')).not.toContain('s3cret-value');
      expect(context.logged.join('\n')).not.toContain(key);
    });

    it('secretStatus_saysWhichAreKept_andNeverAValue', async () => {
      await secrets.set('global/g1', 'kept-value');

      const status: unknown = await handler(ApiClientChannel.SecretStatus)({} as never, [
        'global/g1',
        'global/g2',
        '/not/a/key',
      ]);

      expect(status).toEqual({ persistent: true, kept: ['global/g1'] });
    });

    it('readSecrets_givesTheValuesKept_forValidKeysOnly', async () => {
      await secrets.set('global/g1', 'kept-value');
      await secrets.set('doc/d/auth/r/token', 'token-value');

      const values: unknown = await handler(ApiClientChannel.ReadSecrets)({} as never, [
        'global/g1',
        'global/missing',
        'doc/d/auth/r/token',
        42,
      ]);

      expect(values).toEqual({ 'global/g1': 'kept-value', 'doc/d/auth/r/token': 'token-value' });
      expect(context.logged.join('\n')).not.toContain('kept-value');
    });

    it('setSecret_withAnEmptyValue_forgetsIt', async () => {
      await secrets.set('global/g1', 'kept-value');

      await handler(ApiClientChannel.SetSecret)({} as never, 'global/g1', '');

      expect(await secrets.get('global/g1')).toBeUndefined();
    });

    it.each([
      ['a path', '/Users/ann/.ssh/id_rsa', 'x'],
      ['a value that is not text', 'global/g1', 7],
      ['a value too long', 'global/g1', 'x'.repeat(16_385)],
    ])('setSecret_refuses_%s', async (_case: string, key: string, value: unknown) => {
      await expect(
        Promise.resolve(handler(ApiClientChannel.SetSecret)({} as never, key, value)),
      ).rejects.toThrow();
    });

    it('copySecrets_copiesInMain_withoutAValueComingBack', async () => {
      await secrets.set('doc/d/environment/e1/v1', 'kept-value');

      const result: unknown = await handler(ApiClientChannel.CopySecrets)({} as never, [
        ['doc/d/environment/e1/v1', 'doc/d/environment/e2/v1'],
        ['/bad', 'global/x'],
      ]);

      expect(result).toBeUndefined();
      expect(await secrets.get('doc/d/environment/e2/v1')).toBe('kept-value');
      expect(await secrets.get('global/x')).toBeUndefined();
    });

    it('send_logsTheAddressAsWritten_soASecretInTheQueryIsNotLogged', async () => {
      await send(
        request({
          url: 'https://api.test/thing?key=s3cret-value',
          shownUrl: 'https://api.test/thing?key={{key}}',
        }),
      );

      expect(sent?.url).toBe('https://api.test/thing?key=s3cret-value');
      expect(context.logged.join('\n')).not.toContain('s3cret-value');
    });

    it('send_failing_logsTheAddressAsWritten', async () => {
      transport = (): Promise<TransportResponse> => Promise.reject(new Error('refused'));

      await send(
        request({
          url: 'https://api.test/thing?key=s3cret-value',
          shownUrl: 'https://api.test/thing?key={{key}}',
        }),
      );

      expect(context.logged.join('\n')).not.toContain('s3cret-value');
    });
  });
});
