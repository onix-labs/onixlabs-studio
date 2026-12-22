import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  type AccountServer,
  type AccountServerEvents,
  type AuthState,
  browserCommand,
  COMMAND_TIMEOUT_MS,
  listModels,
  type OpenAccountServer,
  readAccount,
  runAuth,
} from './codex-account';

/**
 * An answer a scripted server never gives, for a Codex that hangs.
 */
const NEVER: unique symbol = Symbol('never');

/**
 * A scripted app-server: answers each method from a table, records what it was asked, and lets a test
 * raise notifications as Codex would.
 */
interface FakeServer {
  readonly open: OpenAccountServer;
  readonly asked: { method: string; params: unknown }[];
  readonly stop: Mock<() => void>;
  notify(method: string, params: unknown): void;
}

/**
 * Builds a scripted app-server.
 * @param answers The result for each method; a function is called with the parameters.
 * @returns Returns the server.
 */
function fakeServer(answers: Record<string, unknown>): FakeServer {
  const asked: { method: string; params: unknown }[] = [];
  const stop: Mock<() => void> = vi.fn<() => void>();
  let events: AccountServerEvents | null = null;
  const server: AccountServer = {
    request: (method: string, params: unknown): Promise<unknown> => {
      asked.push({ method, params });
      if (!(method in answers)) {
        return Promise.reject(new Error(`unexpected ${method}`));
      }
      const answer: unknown = answers[method];
      if (answer instanceof Error) {
        return Promise.reject(answer);
      }
      if (answer === NEVER) {
        return new Promise<unknown>((): void => undefined);
      }
      return Promise.resolve(
        typeof answer === 'function' ? (answer as (p: unknown) => unknown)(params) : answer,
      );
    },
    stop,
  };
  return {
    open: (given: AccountServerEvents): Promise<AccountServer> => {
      events = given;
      return Promise.resolve(server);
    },
    asked,
    stop,
    notify: (method: string, params: unknown): void => events?.onNotification(method, params),
  };
}

/**
 * Lets the pending promise callbacks run.
 */
async function settle(): Promise<void> {
  for (let i: number = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

const SIGNED_IN: unknown = {
  account: { type: 'chatgpt', email: 'someone@example.com', planType: 'plus' },
  requiresOpenaiAuth: true,
};

const SIGNED_OUT: unknown = { account: null, requiresOpenaiAuth: true };

describe('readAccount', () => {
  it('namesTheChatGptAccount', () => {
    expect(readAccount(SIGNED_IN)).toEqual({ phase: 'signed-in', account: 'someone@example.com' });
  });

  it('readsAnAccountWithoutAnEmailAsSignedIn', () => {
    expect(readAccount({ account: { type: 'apiKey' } })).toEqual({ phase: 'signed-in' });
  });

  it('readsNoAccount_orAnythingUnexpected_asSignedOut', () => {
    expect(readAccount(SIGNED_OUT)).toEqual({ phase: 'signed-out' });
    expect(readAccount(null)).toEqual({ phase: 'signed-out' });
    expect(readAccount({ account: 'yes' })).toEqual({ phase: 'signed-out' });
  });

  it('readsAProviderThatNeedsNoOpenAiSignIn_asSignedIn', () => {
    // Codex set up for Ollama or Azure has no account, and needs none.
    expect(readAccount({ account: null, requiresOpenaiAuth: false })).toEqual({
      phase: 'signed-in',
    });
  });
});

describe('browserCommand', () => {
  const url: string = 'https://auth.openai.com/oauth/authorize?a=1&b=2';

  it('opensTheAddressWithEachPlatformsOpener', () => {
    expect(browserCommand(url, 'darwin')).toEqual({ file: 'open', args: [url] });
    expect(browserCommand(url, 'linux')).toEqual({ file: 'xdg-open', args: [url] });
    expect(browserCommand(url, 'win32')).toEqual({
      file: 'rundll32',
      args: ['url.dll,FileProtocolHandler', url],
    });
  });

  it('opensOnlyAnHttpsPage', () => {
    expect(browserCommand('file:///etc/passwd', 'darwin')).toBeNull();
    expect(browserCommand('http://example.com', 'darwin')).toBeNull();
    expect(browserCommand('https://example.com/a b', 'darwin')).toBeNull();
  });
});

describe('runAuth', () => {
  afterEach((): void => {
    vi.useRealTimers();
  });

  it('readsAStatusCodexNeverAnswers_asSignedOut_inTime', async () => {
    vi.useFakeTimers();
    const server: FakeServer = fakeServer({ 'account/read': NEVER });
    const states: AuthState[] = [];

    runAuth('status', server.open, (state: AuthState): number => states.push(state));
    await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);

    expect(states).toEqual([{ phase: 'signed-out' }]);
    expect(server.stop).toHaveBeenCalled();
  });

  it('saysWhyCodexRefusedToStartTheSignIn', async () => {
    const server: FakeServer = fakeServer({
      'account/login/start': new Error('ChatGPT login is disabled. Use API key login instead.'),
    });
    const states: AuthState[] = [];

    runAuth(
      'login',
      server.open,
      (state: AuthState): number => states.push(state),
      vi.fn<(url: string) => void>(),
    );
    await settle();

    expect(states.at(-1)).toEqual({
      phase: 'signed-out',
      detail: 'ChatGPT login is disabled. Use API key login instead.',
    });
  });

  it('saysTheSignInCouldNotStart_whenCodexClosesWhileStarting', async () => {
    const states: AuthState[] = [];

    runAuth(
      'login',
      (events: AccountServerEvents): Promise<AccountServer> => {
        // What a failed `initialize` does: the server closes, then the opener rejects.
        events.onClose();
        return Promise.reject(new Error('initialize failed'));
      },
      (state: AuthState): number => states.push(state),
      vi.fn<(url: string) => void>(),
    );
    await settle();

    expect(states.at(-1)).toEqual({
      phase: 'signed-out',
      detail: 'Could not start the Codex sign-in.',
    });
  });

  it('opensNoBrowser_forASignInAlreadySettled', async () => {
    let finish: (value: unknown) => void = (): void => undefined;
    const server: FakeServer = fakeServer({
      'account/login/start': (): unknown =>
        new Promise<unknown>((resolve: (value: unknown) => void): void => {
          finish = resolve;
        }),
    });
    const browse: Mock<(url: string) => void> = vi.fn<(url: string) => void>();

    runAuth('login', server.open, (): void => undefined, browse);
    await settle();
    server.notify('account/login/completed', { loginId: null, success: false, error: 'gone' });
    finish({ type: 'chatgpt', loginId: 'login-1', authUrl: 'https://a.example' });
    await settle();

    expect(browse).not.toHaveBeenCalled();
  });

  it('reportsWhoIsSignedIn_andStopsCodex', async () => {
    const server: FakeServer = fakeServer({ 'account/read': SIGNED_IN });
    const states: AuthState[] = [];

    runAuth('status', server.open, (state: AuthState): number => states.push(state));
    await settle();

    expect(states).toEqual([{ phase: 'signed-in', account: 'someone@example.com' }]);
    expect(server.stop).toHaveBeenCalled();
  });

  it('readsAStatusCodexCannotAnswer_asSignedOut', async () => {
    const server: FakeServer = fakeServer({});
    const states: AuthState[] = [];

    runAuth('status', server.open, (state: AuthState): number => states.push(state));
    await settle();

    expect(states).toEqual([{ phase: 'signed-out' }]);
  });

  it('signsOut_thenReportsTheStateCodexIsIn', async () => {
    const server: FakeServer = fakeServer({ 'account/logout': {}, 'account/read': SIGNED_OUT });
    const states: AuthState[] = [];

    runAuth('logout', server.open, (state: AuthState): number => states.push(state));
    await settle();

    expect(server.asked.map((call: { method: string }): string => call.method)).toEqual([
      'account/logout',
      'account/read',
    ]);
    expect(states).toEqual([{ phase: 'signed-out' }]);
  });

  it('signsIn_throughTheBrowser_andNamesTheAccountOnceCodexSaysItWorked', async () => {
    const authUrl: string = 'https://auth.openai.com/oauth/authorize?state=x';
    const server: FakeServer = fakeServer({
      'account/login/start': { type: 'chatgpt', loginId: 'login-1', authUrl },
      'account/read': SIGNED_IN,
    });
    const states: AuthState[] = [];
    const browse: Mock<(url: string) => void> = vi.fn<(url: string) => void>();

    runAuth('login', server.open, (state: AuthState): number => states.push(state), browse);
    await settle();

    expect(server.asked[0]).toEqual({ method: 'account/login/start', params: { type: 'chatgpt' } });
    expect(browse).toHaveBeenCalledWith(authUrl);
    expect(states).toEqual([{ phase: 'starting' }, { phase: 'browser', url: authUrl }]);
    expect(server.stop).not.toHaveBeenCalled();

    server.notify('account/login/completed', { loginId: 'login-1', success: true, error: null });
    await settle();

    expect(states.at(-1)).toEqual({ phase: 'signed-in', account: 'someone@example.com' });
    expect(server.stop).toHaveBeenCalled();
  });

  it('saysWhyASignInFailed', async () => {
    const server: FakeServer = fakeServer({
      'account/login/start': { type: 'chatgpt', loginId: 'login-1', authUrl: 'https://a.example' },
    });
    const states: AuthState[] = [];

    runAuth(
      'login',
      server.open,
      (state: AuthState): number => states.push(state),
      vi.fn<(url: string) => void>(),
    );
    await settle();
    server.notify('account/login/completed', {
      loginId: 'login-1',
      success: false,
      error: 'Login was not completed',
    });

    expect(states.at(-1)).toEqual({ phase: 'signed-out', detail: 'Login was not completed' });
  });

  it('ignoresAnotherSignInsCompletion', async () => {
    const server: FakeServer = fakeServer({
      'account/login/start': { type: 'chatgpt', loginId: 'login-1', authUrl: 'https://a.example' },
    });
    const states: AuthState[] = [];

    runAuth(
      'login',
      server.open,
      (state: AuthState): number => states.push(state),
      vi.fn<(url: string) => void>(),
    );
    await settle();
    server.notify('account/login/completed', { loginId: 'login-0', success: false, error: 'old' });

    expect(states.at(-1)?.phase).toBe('browser');
  });

  it('saysTheSignInCouldNotStart_whenCodexCannotBeStarted', async () => {
    const states: AuthState[] = [];

    runAuth(
      'login',
      (): Promise<AccountServer> => Promise.reject(new Error('no codex')),
      (state: AuthState): number => states.push(state),
      vi.fn<(url: string) => void>(),
    );
    await settle();

    expect(states).toEqual([
      { phase: 'starting' },
      { phase: 'signed-out', detail: 'Could not start the Codex sign-in.' },
    ]);
  });

  it('stopsCodexWhenCancelled_andReportsNothingMore', async () => {
    const server: FakeServer = fakeServer({
      'account/login/start': { type: 'chatgpt', loginId: 'login-1', authUrl: 'https://a.example' },
    });
    const states: AuthState[] = [];

    const cancel: () => void = runAuth(
      'login',
      server.open,
      (state: AuthState): number => states.push(state),
      vi.fn<(url: string) => void>(),
    );
    await settle();
    cancel();
    server.notify('account/login/completed', { loginId: 'login-1', success: true, error: null });
    await settle();

    expect(server.stop).toHaveBeenCalled();
    expect(states.at(-1)?.phase).toBe('browser');
  });
});

describe('listModels', () => {
  let home: string | null = null;

  afterEach((): void => {
    if (home !== null) {
      rmSync(home, { recursive: true, force: true });
      home = null;
    }
  });

  it('listsWhatCodexOffers_acrossPages_withTheCachedWindows', async () => {
    home = mkdtempSync(join(tmpdir(), 'codex-home-'));
    writeFileSync(
      join(home, 'models_cache.json'),
      JSON.stringify({
        models: [{ slug: 'gpt-6.1-sol', visibility: 'list', context_window: 272000 }],
      }),
    );
    const server: FakeServer = fakeServer({
      'model/list': (params: unknown): unknown =>
        (params as { cursor?: string }).cursor === '1'
          ? {
              data: [{ model: 'gpt-5.5', displayName: 'GPT-5.5', hidden: false }],
              nextCursor: null,
            }
          : {
              data: [
                { model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', hidden: false },
                { model: 'codex-auto-review', displayName: 'Review', hidden: true },
              ],
              nextCursor: '1',
            },
    });

    const found: Awaited<ReturnType<typeof listModels>> = await listModels(server.open, home);

    expect(found).toEqual({
      models: [
        { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', contextWindow: 272000 },
        { id: 'gpt-5.5', label: 'GPT-5.5' },
      ],
    });
    expect(server.stop).toHaveBeenCalled();
  });

  it('fallsBackToTheCliCache_whenCodexDoesNotAnswerInTime', async () => {
    home = mkdtempSync(join(tmpdir(), 'codex-home-'));
    writeFileSync(
      join(home, 'models_cache.json'),
      JSON.stringify({
        models: [{ slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list' }],
      }),
    );
    const server: FakeServer = fakeServer({ 'model/list': NEVER });

    const found: Awaited<ReturnType<typeof listModels>> = await listModels(server.open, home, 20);

    expect(found).toEqual({ models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }] });
  });

  it('fallsBackToTheCliCache_whenCodexCannotBeAsked', async () => {
    home = mkdtempSync(join(tmpdir(), 'codex-home-'));
    writeFileSync(
      join(home, 'models_cache.json'),
      JSON.stringify({
        models: [{ slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list' }],
      }),
    );

    const found: Awaited<ReturnType<typeof listModels>> = await listModels(
      (): Promise<AccountServer> => Promise.reject(new Error('no codex')),
      home,
    );

    expect(found).toEqual({ models: [{ id: 'gpt-5.5', label: 'GPT-5.5' }] });
  });
});
