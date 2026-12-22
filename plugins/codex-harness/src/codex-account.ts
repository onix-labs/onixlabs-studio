// Signs the user in to Codex, reports whether they are signed in, and signs them out — the `auth`
// exchange of Studio's protocol 1.17.0, answered as the Claude harness answers it (#1080) — and asks
// Codex which models the account can run.
//
// Codex stays the login engine. Nothing here reimplements OpenAI's OAuth: the app-server's
// `account/login/start` starts Codex's own callback listener and hands back the sign-in page, and Codex
// writes the credential where its turns read it. What this adds is the progress Studio's window shows.
//
// 🔑 The app-server, not `codex login`. The CLI prints its progress for a person, so reading it would
// mean scraping text; the app-server answers in the protocol this harness already speaks, and names the
// signed-in account, which `codex login status` does not. The one thing the CLI does that the app-server
// does not is open the browser (the app-server leaves that to its client), so that is done here.

import { spawn } from 'node:child_process';
import { spawnAppServer, type AppServerProcess } from './app-server';
import { ORIGINATOR } from './codex-client';
import { resolveCodexExecutable, type ResolvedCodexExecutable } from './codex-executable';
import { type CodexModels, readCodexModels } from './codex-models';
import { PROTOCOL_VERSION, type HarnessModel } from './protocol';

/**
 * Where an `auth` exchange stands. Mirrors `HarnessAuthState` in Studio's protocol.
 */
export type AuthState =
  | { readonly phase: 'starting' }
  | { readonly phase: 'browser'; readonly url?: string }
  | { readonly phase: 'signed-in'; readonly account?: string }
  | { readonly phase: 'signed-out'; readonly detail?: string };

/**
 * What an `auth` message asks for.
 */
export type AuthAction = 'status' | 'login' | 'logout';

/**
 * A short-lived app-server, opened for one exchange or one discovery.
 */
export interface AccountServer {
  /**
   * Sends a request and resolves with its result, or rejects with the server's error.
   * @param method The method.
   * @param params The parameters.
   * @returns Returns the result.
   */
  request(method: string, params: unknown): Promise<unknown>;

  /**
   * Stops the server.
   */
  stop(): void;
}

/**
 * What an account server tells its opener while it runs.
 */
export interface AccountServerEvents {
  /**
   * Receives a notification from the server.
   * @param method The method.
   * @param params The parameters.
   */
  readonly onNotification: (method: string, params: unknown) => void;

  /**
   * Learns that the server ended.
   */
  readonly onClose: () => void;
}

/**
 * Opens an app-server, initialized and ready for requests.
 */
export type OpenAccountServer = (events: AccountServerEvents) => Promise<AccountServer>;

/**
 * The most model pages read from one discovery; Codex lists a handful, so this only stops a server
 * that keeps handing back a cursor from looping forever.
 */
const MAX_MODEL_PAGES: number = 20;

/**
 * Why a sign-in could not start, when Codex itself could not be started.
 */
const START_FAILED: string = 'Could not start the Codex sign-in.';

/**
 * How long Codex has to answer a status check or a sign-out, or to reach the browser step of a sign-in,
 * before it counts as failed. The Claude harness allows its CLI the same.
 */
export const COMMAND_TIMEOUT_MS: number = 15_000;

/**
 * How long a discovery may take before the CLI's cache answers instead. Longer than a command, because
 * a signed-in `model/list` fetches the account's list over the network.
 */
export const DISCOVERY_TIMEOUT_MS: number = 30_000;

/**
 * Reads the reason a request failed, as Codex gave it.
 * @param error The rejection.
 * @returns Returns the reason, or undefined when there is none worth showing.
 */
function reasonOf(error: unknown): string | undefined {
  return error instanceof Error && error.message.length > 0 ? error.message : undefined;
}

/**
 * Reads a record out of an unknown value.
 * @param value The value.
 * @returns Returns the record, empty when the value is not one.
 */
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Reads `account/read`'s result into a settled state. Anything but an account reads as signed out, so a
 * changed or unreadable payload offers sign-in rather than assuming a login.
 * @param result The result.
 * @returns Returns the state.
 */
export function readAccount(result: unknown): AuthState {
  const account: Record<string, unknown> | null =
    typeof record(result)['account'] === 'object' && record(result)['account'] !== null
      ? record(record(result)['account'])
      : null;
  if (account === null) {
    // ⛔ A Codex set up for a provider that needs no OpenAI sign-in (Ollama, Azure) has no account and
    // says so. Reading that as signed out would put the sign-in window up after every failed turn.
    return record(result)['requiresOpenaiAuth'] === false
      ? { phase: 'signed-in' }
      : { phase: 'signed-out' };
  }
  const email: unknown = account['email'];
  return typeof email === 'string' && email.length > 0
    ? { phase: 'signed-in', account: email }
    : { phase: 'signed-in' };
}

/**
 * Gets the command that opens a web page in the user's browser on a platform.
 * @param url The page.
 * @param platform The platform.
 * @returns Returns the command, or null when the address is not a web page this should open.
 */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform = process.platform,
): { readonly file: string; readonly args: readonly string[] } | null {
  // ⛔ Only an https page. The address comes from Codex, and anything else handed to the platform's
  // opener could be a file or an application rather than a page.
  if (!/^https:\/\/[^\s]+$/.test(url)) {
    return null;
  }
  switch (platform) {
    case 'darwin':
      return { file: 'open', args: [url] };
    case 'win32':
      // Not `cmd /c start`, whose parsing would read the `&` in every OAuth address as a new command.
      return { file: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
    default:
      return { file: 'xdg-open', args: [url] };
  }
}

/**
 * Opens a web page in the user's browser. Best effort: when it cannot, Studio's window still shows the
 * address to open by hand.
 * @param url The page.
 */
export function openInBrowser(url: string): void {
  const command: { readonly file: string; readonly args: readonly string[] } | null =
    browserCommand(url);
  if (command === null) {
    return;
  }
  try {
    const child: ReturnType<typeof spawn> = spawn(command.file, [...command.args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (): void => undefined);
    child.unref();
  } catch {
    // The window shows the address, which is the fallback for exactly this.
  }
}

/**
 * Signs the user in, checks, or signs them out, reporting each state as it is reached.
 * @param action What to do.
 * @param open Opens the app-server the exchange runs against.
 * @param report Receives each state; the last one settles the exchange.
 * @param browse Opens the sign-in page; {@link openInBrowser} outside tests.
 * @returns Returns a way to stop a sign-in in flight, which does nothing once it has settled.
 */
export function runAuth(
  action: AuthAction,
  open: OpenAccountServer,
  report: (state: AuthState) => void,
  browse: (url: string) => void = openInBrowser,
): () => void {
  let server: AccountServer | null = null;
  let loginId: string | null = null;
  let settled: boolean = false;
  // A sign-in waits on the user once the browser is open, so only reaching that step is timed.
  let timer: ReturnType<typeof setTimeout> | null = setTimeout((): void => {
    settle(
      action === 'login'
        ? { phase: 'signed-out', detail: 'Codex did not start the sign-in in time.' }
        : { phase: 'signed-out' },
    );
  }, COMMAND_TIMEOUT_MS);
  const stopTimer: () => void = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const settle: (state: AuthState) => void = (state: AuthState): void => {
    if (settled) {
      return;
    }
    settled = true;
    stopTimer();
    report(state);
    server?.stop();
  };
  const status: (target: AccountServer) => Promise<AuthState> = (
    target: AccountServer,
  ): Promise<AuthState> =>
    target
      .request('account/read', {})
      .then(readAccount, (): AuthState => ({ phase: 'signed-out' }));
  const events: AccountServerEvents = {
    onNotification: (method: string, params: unknown): void => {
      if (method !== 'account/login/completed' || server === null) {
        return;
      }
      const body: Record<string, unknown> = record(params);
      if (loginId !== null && body['loginId'] !== loginId) {
        return;
      }
      if (body['success'] === true) {
        void status(server).then((state: AuthState): void =>
          // Codex said the sign-in worked, so an account it then cannot name is still a sign-in.
          settle(state.phase === 'signed-in' ? state : { phase: 'signed-in' }),
        );
        return;
      }
      const error: unknown = body['error'];
      settle({
        phase: 'signed-out',
        detail: typeof error === 'string' && error.length > 0 ? error : 'Sign-in did not complete.',
      });
    },
    onClose: (): void => {
      // Before the server is ours, a close is a start that failed, which the opener's rejection says
      // more precisely.
      if (server === null) {
        return;
      }
      settle(
        action === 'login'
          ? { phase: 'signed-out', detail: 'Codex stopped before the sign-in completed.' }
          : { phase: 'signed-out' },
      );
    },
  };
  if (action === 'login') {
    report({ phase: 'starting' });
  }
  void open(events)
    .then(async (opened: AccountServer): Promise<void> => {
      if (settled) {
        opened.stop();
        return;
      }
      server = opened;
      if (action === 'status') {
        settle(await status(opened));
        return;
      }
      if (action === 'logout') {
        await opened.request('account/logout', undefined).catch((): void => undefined);
        settle(await status(opened));
        return;
      }
      let started: Record<string, unknown>;
      try {
        started = record(await opened.request('account/login/start', { type: 'chatgpt' }));
      } catch (error: unknown) {
        // Codex's own reason, such as a ChatGPT sign-in its configuration does not allow.
        settle({ phase: 'signed-out', detail: reasonOf(error) ?? START_FAILED });
        return;
      }
      const url: unknown = started['authUrl'];
      loginId = typeof started['loginId'] === 'string' ? started['loginId'] : null;
      if (typeof url !== 'string' || url.length === 0) {
        settle({ phase: 'signed-out', detail: START_FAILED });
        return;
      }
      if (settled) {
        return;
      }
      stopTimer();
      browse(url);
      report({ phase: 'browser', url });
    })
    .catch((): void =>
      settle(
        action === 'login'
          ? { phase: 'signed-out', detail: START_FAILED }
          : { phase: 'signed-out' },
      ),
    );
  return (): void => {
    if (settled) {
      return;
    }
    settled = true;
    stopTimer();
    // ⛔ Stopped at once, not after asking Codex to cancel: the harness exits straight after this, and
    // a Codex left running would keep its callback port, failing the next sign-in.
    server?.stop();
  };
}

/**
 * Asks Codex which models the account can run: its own list, as `model/list` gives it, with each
 * model's context window from the CLI's cache of the account's models when that is there.
 *
 * `model/list` refreshes that cache for a signed-in account, so the windows are read after it. Signed
 * out, Codex lists the models it ships with and writes no cache, so those come without a window — which
 * Studio shows as none rather than as a guess.
 * @param open Opens the app-server to ask.
 * @param codexHome The Codex home, where the cache is.
 * @param timeoutMs How long Codex has to answer before the cache answers instead.
 * @returns Returns the models, or none with the reason.
 */
export async function listModels(
  open: OpenAccountServer,
  codexHome: string,
  timeoutMs: number = DISCOVERY_TIMEOUT_MS,
): Promise<CodexModels> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late: Promise<null> = new Promise<null>((resolve: (value: null) => void): void => {
    timer = setTimeout((): void => resolve(null), timeoutMs);
  });
  try {
    // A Codex that does not answer leaves the settings dialog waiting otherwise; once it is late, the
    // CLI's cache is the answer, and the server still stops when its own work ends.
    const listed: readonly { id: string; label: string }[] | null = await Promise.race([
      askForModels(open),
      late,
    ]);
    return listed === null || listed.length === 0
      ? await readCodexModels(codexHome)
      : await withWindows(listed, codexHome);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks Codex for its list of models, every page of it.
 * @param open Opens the app-server to ask.
 * @returns Returns the listed models, or null when Codex could not be asked.
 */
async function askForModels(
  open: OpenAccountServer,
): Promise<readonly { id: string; label: string }[] | null> {
  let server: AccountServer | null = null;
  const listed: { id: string; label: string }[] = [];
  try {
    server = await open({ onNotification: (): void => undefined, onClose: (): void => undefined });
    let cursor: string | null = null;
    for (let page: number = 0; page < MAX_MODEL_PAGES; page += 1) {
      const result: Record<string, unknown> = record(
        await server.request('model/list', cursor === null ? {} : { cursor }),
      );
      const data: unknown = result['data'];
      for (const entry of Array.isArray(data) ? (data as readonly unknown[]).map(record) : []) {
        const id: unknown = entry['model'] ?? entry['id'];
        if (typeof id !== 'string' || id.length === 0 || entry['hidden'] === true) {
          continue;
        }
        const label: unknown = entry['displayName'];
        listed.push({ id, label: typeof label === 'string' ? label : '' });
      }
      const next: unknown = result['nextCursor'];
      if (typeof next !== 'string' || next.length === 0) {
        break;
      }
      cursor = next;
    }
  } catch {
    // An older Codex, or one that could not start: the cache is still the CLI's own list.
    return null;
  } finally {
    server?.stop();
  }
  return listed;
}

/**
 * Gives listed models the context windows the CLI's cache states for them.
 * @param listed The models Codex listed.
 * @param codexHome The Codex home, where the cache is.
 * @returns Returns the models.
 */
async function withWindows(
  listed: readonly { id: string; label: string }[],
  codexHome: string,
): Promise<CodexModels> {
  const cached: CodexModels = await readCodexModels(codexHome);
  const windows: Map<string, number> = new Map<string, number>();
  for (const model of cached.models) {
    if (model.contextWindow !== undefined) {
      windows.set(model.id, model.contextWindow);
    }
  }
  return {
    models: listed.map((model: { id: string; label: string }): HarnessModel => {
      const contextWindow: number | undefined = windows.get(model.id);
      return {
        id: model.id,
        ...(model.label.length > 0 ? { label: model.label } : {}),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      };
    }),
  };
}

/**
 * Builds the opener for a real app-server: the Codex the user chose, as a turn would run it.
 * @param choice The `codexExecutable` setting, as Studio sent it.
 * @param note Writes a diagnostic line.
 * @returns Returns the opener.
 */
export function accountServerFor(
  choice: unknown,
  note: (message: string) => void,
): OpenAccountServer {
  return async (events: AccountServerEvents): Promise<AccountServer> => {
    const executable: ResolvedCodexExecutable | { readonly error: string } =
      resolveCodexExecutable(choice);
    if ('error' in executable) {
      throw new Error(executable.error);
    }
    if (executable.fallback !== undefined) {
      note(executable.fallback);
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
    // Named as a turn names it, so a sign-in reads to OpenAI as the same client its turns come from.
    env['CODEX_INTERNAL_ORIGINATOR_OVERRIDE'] = ORIGINATOR;
    const started: AppServerProcess = spawnAppServer(
      executable.path,
      env,
      {
        onNotification: events.onNotification,
        onRequest: (): Promise<unknown> =>
          Promise.reject(new Error('Studio does not answer Codex here.')),
        onClose: (): void => events.onClose(),
      },
      (line: string): void => note(`codex: ${line}`),
    );
    try {
      await started.connection.request('initialize', {
        clientInfo: {
          name: 'onixlabs-studio',
          title: 'ONIXLabs Studio',
          version: PROTOCOL_VERSION,
        },
      });
    } catch (error: unknown) {
      started.stop();
      throw error;
    }
    return {
      request: (method: string, params: unknown): Promise<unknown> =>
        started.connection.request(method, params),
      stop: (): void => started.stop(),
    };
  };
}
