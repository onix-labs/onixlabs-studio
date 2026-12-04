import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  IpcMainEvent,
  IpcMainInvokeEvent,
  OpenDialogReturnValue,
  WebContents,
} from 'electron';
import type { ApiImportOutcome } from '@shared/api/api-import-types';
import type {
  ApiOAuth2Outcome,
  ApiOAuth2Status,
  ResolvedOAuth2,
  ResolvedSigning,
} from '@shared/api/api-auth-types';
import { showOpenDialog } from '../../dialog-parent';
import { importFile } from './import/api-import';
import {
  ApiClientChannel,
  ApiPassphraseKeeping,
  ApiPassphraseStatus,
} from '@shared/api/api-client-channels';
import {
  HttpFailure,
  HttpOutcome,
  isApiDocumentName,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { ApiDotenv, DOTENV_FILE_NAME, MAX_DOTENV_BYTES, parseDotenv } from '@shared/api/api-dotenv';
import { isProxyCredentialKey } from '@shared/api/api-proxy';
import { isAbsoluteFilePath } from '@shared/api/api-tls';
import { ContributionContext, MainContribution } from '../main-contribution';
import { isSessionDocument } from '../../session-documents';
import { ApiPassphrases, SecretFile, SecretStorage } from './api-client-passphrases';
import { systemLookup } from './api-client-proxy';
import { PassphraseNeededError, readCertificateFile } from './api-client-tls';
import {
  ApiTransport,
  createApiTransport,
  TransportRequest,
  TransportResponse,
} from './api-client-transport';
import { ApiOAuth2Tokens, isAllowedEndpoint } from './auth/oauth2-tokens';
import { connectionOf, sendSigned } from './auth/signed-send';
import { sanitizeSigning } from './auth/signing-payload';

/**
 * The file in the profile the encrypted passphrases are kept in.
 */
const PASSPHRASE_FILE: string = 'api-client-passphrases.bin';

/**
 * The file in the profile the encrypted proxy passwords are kept in: apart from the passphrases, so
 * the two are named by different things (a file, a proxy) and can't be mistaken for each other.
 */
const PROXY_PASSWORD_FILE: string = 'api-client-proxy-passwords.bin';

/**
 * The longest passphrase accepted, bounding what the renderer can hand over.
 */
const MAX_PASSPHRASE_LENGTH: number = 1024;

/**
 * The longest proxy password accepted: SOCKS5 carries its length in one byte, and an HTTP proxy's
 * Basic sign-in has no need of more.
 */
const MAX_PROXY_PASSWORD_LENGTH: number = 255;

/**
 * The longest path accepted.
 */
const MAX_PATH_LENGTH: number = 1024;

/**
 * The most files one status question may ask about.
 */
const MAX_STATUS_PATHS: number = 200;

/**
 * Determines whether a value names a key or PFX file: an absolute path of a sensible length.
 * @param value The value.
 * @returns Returns true when it is one.
 */
function isSecretPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PATH_LENGTH && isAbsoluteFilePath(value);
}

/**
 * What is reported of a document with no `.env` file beside it, or one that can't be read.
 */
const NO_DOTENV: ApiDotenv = { found: false, entries: {} };

/**
 * How the `.env` file is opened: read-only, never through a symbolic link (where the platform can say
 * so), and without waiting on a FIFO that has no writer.
 */
const DOTENV_OPEN_FLAGS: number =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Reads the `.env` file beside an API document. Only a file of that name in the document's own
 * folder, only an ordinary file and never a link to one, and only up to {@link MAX_DOTENV_BYTES}: the
 * path comes from the renderer, so it decides which document, never which file. A link is refused
 * because a repository can commit `.env` as a link to `~/.aws/credentials`; it is checked before the
 * file is opened, and the open itself refuses one where the platform allows, so the link cannot be
 * swapped in between.
 * @param documentPath The API document's absolute path.
 * @param withValues Whether the values are wanted, or the names alone.
 * @returns Returns a promise resolving what the file holds, or that there is none.
 */
export async function readDotenv(documentPath: string, withValues: boolean): Promise<ApiDotenv> {
  let handle: FileHandle | undefined;
  try {
    const file: string = join(dirname(documentPath), DOTENV_FILE_NAME);
    if ((await lstat(file)).isSymbolicLink()) {
      return NO_DOTENV;
    }
    handle = await open(file, DOTENV_OPEN_FLAGS);
    const stats: { isFile(): boolean; size: number } = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_DOTENV_BYTES) {
      return NO_DOTENV;
    }
    const buffer: Buffer = Buffer.alloc(stats.size);
    const { bytesRead } = await handle.read(buffer, 0, stats.size, 0);
    const entries: ReadonlyMap<string, string> = parseDotenv(
      buffer.subarray(0, bytesRead).toString('utf8'),
    );
    return {
      found: true,
      entries: Object.fromEntries(
        [...entries].map(([name, value]: [string, string]): [string, string] => [
          name,
          withValues ? value : '',
        ]),
      ),
    };
  } catch {
    // No file, or one that can't be opened: either way there is nothing to substitute from.
    return NO_DOTENV;
  } finally {
    await handle?.close();
  }
}

/**
 * Bounds a request's redirect limit to what the API Explorer offers, whatever the renderer sent.
 * @param limit The limit asked for.
 * @returns Returns a whole number from {@link MIN_REDIRECT_LIMIT} to {@link MAX_REDIRECT_LIMIT}.
 */
export function redirectLimit(limit: number): number {
  const whole: number = Number.isFinite(limit) ? Math.round(limit) : MAX_REDIRECT_LIMIT;
  return Math.min(MAX_REDIRECT_LIMIT, Math.max(MIN_REDIRECT_LIMIT, whole));
}

/**
 * Builds a secret store over Electron's secure storage and a file in the profile, both reached only
 * when first needed so the contribution can be built before the application is ready.
 * @param fileName The file in the profile the secrets are kept in.
 * @returns Returns the store.
 */
function electronSecrets(fileName: string): ApiPassphrases {
  const path: () => Promise<string> = async (): Promise<string> => {
    const { app } = await import('electron');
    return join(app.getPath('userData'), fileName);
  };
  const file: SecretFile = {
    read: async (): Promise<Buffer | null> => {
      try {
        return await readFile(await path());
      } catch {
        return null;
      }
    },
    write: async (data: Buffer): Promise<void> => {
      const target: string = await path();
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data, { mode: 0o600 });
    },
    remove: async (): Promise<void> => {
      await rm(await path(), { force: true });
    },
  };
  return new ApiPassphrases(async (): Promise<SecretStorage> => {
    const { safeStorage } = await import('electron');
    return {
      // A Linux desktop without a keyring encrypts with a password built into Chromium, which keeps
      // nothing from anyone who can read the profile: that counts as no secure storage at all.
      isEncryptionAvailable: (): boolean =>
        safeStorage.isEncryptionAvailable() &&
        !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
      encryptString: (plaintext: string): Buffer => safeStorage.encryptString(plaintext),
      decryptString: (encrypted: Buffer): string => safeStorage.decryptString(encrypted),
    };
  }, file);
}

/**
 * Asks the user for a file to import.
 * @param sender The window that asked, which the dialog is shown over.
 * @returns Returns a promise resolving the chosen file's path, or null when the user cancelled.
 */
export type ImportPicker = (sender: WebContents) => Promise<string | null>;

/**
 * Asks for a file to import in the system's open dialog, over the window that asked.
 * @param sender The window that asked.
 * @returns Returns a promise resolving the chosen file's path, or null.
 */
async function dialogImportPicker(sender: WebContents): Promise<string | null> {
  const result: OpenDialogReturnValue = await showOpenDialog(sender, undefined, {
    properties: ['openFile'],
    filters: [
      { name: 'API Files', extensions: ['json', 'yaml', 'yml', 'har'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
}

/**
 * The largest response body read into memory unless a request says otherwise, in bytes. A request that
 * returns more than this is truncated rather than allowed to exhaust the main process — the API
 * Explorer is for inspecting responses, not for downloading files.
 */
const MAX_BODY_BYTES: number = 32 * 1024 * 1024;

/**
 * The methods that never carry a request body, whatever the editor holds. Sending one is a protocol
 * error rather than a preference, so the engine drops it instead of passing it on.
 */
const BODYLESS_METHODS: ReadonlySet<string> = new Set<string>(['GET', 'HEAD']);

/**
 * Reads the OAuth 2.0 auth a renderer named, for a question about its token.
 * @param value The auth as sent.
 * @returns Returns the auth.
 * @throws {@link Error} When it is not an OAuth 2.0 auth.
 */
function oauth2Of(value: unknown): ResolvedOAuth2 {
  const signing: ResolvedSigning | undefined = sanitizeSigning(value);
  if (signing?.kind !== 'oauth2') {
    throw new Error('Not an OAuth 2.0 auth');
  }
  return signing;
}

/**
 * Turns a resolved request into what the transport sends, bounding what the renderer may ask for.
 * @param request The resolved request.
 * @param signal Abandons the send.
 * @returns Returns the transport's request.
 */
function transportRequestOf(request: ResolvedHttpRequest, signal: AbortSignal): TransportRequest {
  return {
    method: request.method,
    url: request.url,
    headers: { ...request.headers },
    body: BODYLESS_METHODS.has(request.method) ? null : request.body,
    followRedirects: request.followRedirects,
    maxBodyBytes: request.maxBodyBytes ?? MAX_BODY_BYTES,
    acceptSelfSigned: request.acceptSelfSigned ?? 'never',
    ...(request.verifyTls === undefined ? {} : { verifyTls: request.verifyTls }),
    ...(request.maxRedirects === undefined
      ? {}
      : { maxRedirects: redirectLimit(request.maxRedirects) }),
    ...(request.tls === undefined ? {} : { tls: request.tls }),
    // Only a plain `false` turns HTTP/2 off: anything else the renderer sent leaves it allowed.
    allowHttp2: request.allowHttp2 !== false,
    // Only a plain `true` holds a redirect to another origin back.
    ...(request.sameOriginRedirects === true ? { sameOriginRedirects: true } : {}),
    proxy: request.proxy ?? { mode: 'none', address: '', bypass: '' },
    signal,
  };
}

/**
 * Opens an OAuth 2.0 authorisation address in the system browser: only an `https://` one, or
 * `http://` on this machine for a server under development, so a document can't have Studio open a
 * `file:` or an application's own scheme.
 * @param url The address.
 * @returns Returns a promise resolving once the browser was asked to open it.
 * @throws {@link Error} When the address is not one that may be opened.
 */
async function openInSystemBrowser(url: string): Promise<void> {
  if (!isAllowedEndpoint(url)) {
    throw new Error('Studio opens only an https:// authorisation URL in the browser.');
  }
  const { shell } = await import('electron');
  await shell.openExternal(url);
}

/**
 * Defines what the OAuth 2.0 flows and the signatures are made with, besides the transport; each
 * the real thing by default.
 */
export interface ApiAuthServices {
  /**
   * Opens an authorisation address in the system browser.
   */
  readonly openBrowser?: (url: string) => Promise<void>;

  /**
   * Gets the time, in epoch milliseconds.
   */
  readonly now?: () => number;

  /**
   * Makes a nonce.
   */
  readonly nonce?: () => string;
}

/**
 * The API Explorer's main-process half: it performs one resolved request and reports the outcome.
 *
 * It runs here rather than in the renderer because the renderer is a browser context — CORS would
 * apply to every call, forbidden headers such as `Host`, `Origin` and `Cookie` could not be set, and a
 * redirect chain could not be observed. None of that constrains the main process, so what the user
 * types is what goes on the wire. It declares no permissions: outbound HTTP is not a privileged
 * resource in Studio's broker, and the URL is the user's own.
 *
 * The engine holds no domain state. It knows nothing of collections, environments, variables or
 * history — the renderer resolves all of that and hands over a finished {@link ResolvedHttpRequest}.
 * The only state here is the set of in-flight aborts, so a send can be cancelled.
 */
export class ApiClientContribution implements MainContribution {
  /**
   * The stable contribution id and IPC channel namespace.
   */
  public readonly id: string = 'api-client';

  /**
   * The abort controllers of in-flight requests, keyed by request id, so a cancel can find the send it
   * belongs to. A request is in flight at most once at a time, so its id is a sufficient key.
   */
  private readonly inFlight: Map<string, AbortController> = new Map<string, AbortController>();

  /**
   * Holds the passphrases of client certificates' keys and PFX files.
   */
  private readonly passphrases: ApiPassphrases;

  /**
   * Holds the passwords of proxies' usernames, by `proxyCredentialKey`.
   */
  private readonly proxyPasswords: ApiPassphrases;

  /**
   * Holds what sends a request and reads its response.
   */
  private readonly transport: ApiTransport;

  /**
   * Holds what asks the user for a file to import.
   */
  private readonly pickImport: ImportPicker;

  /**
   * Holds the OAuth 2.0 tokens got this session, in memory only.
   */
  private readonly tokens: ApiOAuth2Tokens;

  /**
   * Holds the clock and the nonces signatures are made with.
   */
  private readonly signingServices: ApiAuthServices;

  /**
   * Initializes a new instance of the {@link ApiClientContribution} class.
   * @param transport Sends a request and reads its response; by default Node's client, reading
   * certificate files from disk and their passphrases from {@link passphrases}, and proxy passwords
   * from {@link proxyPasswords}.
   * @param passphrases Keeps the passphrases; by default in the system's secure storage.
   * @param proxyPasswords Keeps the proxy passwords; by default in the system's secure storage.
   * @param pickImport Asks the user for a file to import; by default the system's open dialog.
   * @param auth Opens the browser for OAuth 2.0 and gives signatures their time and nonces; by
   * default the system browser, the clock and random bytes.
   */
  public constructor(
    transport?: ApiTransport,
    passphrases?: ApiPassphrases,
    proxyPasswords?: ApiPassphrases,
    pickImport?: ImportPicker,
    auth: ApiAuthServices = {},
  ) {
    this.signingServices = auth;
    this.passphrases = passphrases ?? electronSecrets(PASSPHRASE_FILE);
    this.proxyPasswords = proxyPasswords ?? electronSecrets(PROXY_PASSWORD_FILE);
    this.pickImport = pickImport ?? dialogImportPicker;
    this.transport =
      transport ??
      createApiTransport(
        async (url: string): Promise<string> => {
          const { session } = await import('electron');
          return session.defaultSession.resolveProxy(url);
        },
        {
          read: readCertificateFile,
          passphrase: (path: string): Promise<string | undefined> => this.passphrases.get(path),
        },
        {
          password: (key: string): Promise<string | undefined> => this.proxyPasswords.get(key),
          lookup: systemLookup,
        },
      );
    this.tokens = new ApiOAuth2Tokens({
      transport: this.transport,
      openBrowser: auth.openBrowser ?? openInSystemBrowser,
      ...(auth.now === undefined ? {} : { now: auth.now }),
    });
  }

  /**
   * Wires the send and cancel channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.Send,
      (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<HttpOutcome> =>
        this.send(args[0] as ResolvedHttpRequest, context),
    );

    context.on(ApiClientChannel.Cancel, (_event: IpcMainEvent, ...args: unknown[]): void => {
      const id: string = args[0] as string;
      this.inFlight.get(id)?.abort();
      context.log.info('Cancelled request', { id });
    });

    context.handle(
      ApiClientChannel.PassphraseStatus,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiPassphraseStatus> => {
        const paths: readonly string[] = Array.isArray(args[0])
          ? args[0].filter(isSecretPath).slice(0, MAX_STATUS_PATHS)
          : [];
        return {
          persistent: await this.passphrases.persistent(),
          kept: await this.passphrases.kept(paths),
        };
      },
    );

    context.handle(
      ApiClientChannel.SetPassphrase,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiPassphraseKeeping> => {
        const [path, passphrase]: unknown[] = args;
        if (
          !isSecretPath(path) ||
          typeof passphrase !== 'string' ||
          passphrase.length > MAX_PASSPHRASE_LENGTH
        ) {
          throw new Error('Not a passphrase for a file');
        }
        const keeping: ApiPassphraseKeeping = await this.passphrases.set(path, passphrase);
        // The file it unlocks, and where it went; never the passphrase.
        context.log.info('Kept a passphrase', { path, keeping });
        return keeping;
      },
    );

    context.handle(
      ApiClientChannel.ForgetPassphrase,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        const path: unknown = args[0];
        if (!isSecretPath(path)) {
          throw new Error('Not a file');
        }
        await this.passphrases.forget(path);
        context.log.info('Forgot a passphrase', { path });
      },
    );

    context.handle(
      ApiClientChannel.ProxyPasswordStatus,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiPassphraseStatus> => {
        const keys: readonly string[] = Array.isArray(args[0])
          ? args[0].filter(isProxyCredentialKey).slice(0, MAX_STATUS_PATHS)
          : [];
        return {
          persistent: await this.proxyPasswords.persistent(),
          kept: await this.proxyPasswords.kept(keys),
        };
      },
    );

    context.handle(
      ApiClientChannel.SetProxyPassword,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiPassphraseKeeping> => {
        const [key, password]: unknown[] = args;
        if (
          !isProxyCredentialKey(key) ||
          typeof password !== 'string' ||
          password.length > MAX_PROXY_PASSWORD_LENGTH
        ) {
          throw new Error('Not a password for a proxy');
        }
        const keeping: ApiPassphraseKeeping = await this.proxyPasswords.set(key, password);
        // The proxy and username it is for, and where it went; never the password.
        context.log.info('Kept a proxy password', { proxy: key, keeping });
        return keeping;
      },
    );

    context.handle(
      ApiClientChannel.ForgetProxyPassword,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<void> => {
        const key: unknown = args[0];
        if (!isProxyCredentialKey(key)) {
          throw new Error('Not a proxy');
        }
        await this.proxyPasswords.forget(key);
        context.log.info('Forgot a proxy password', { proxy: key });
      },
    );

    context.handle(
      ApiClientChannel.Dotenv,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiDotenv> => {
        const [path, withValues]: unknown[] = args;
        // Only beside a document the main process itself read or wrote this session: the renderer
        // naming a path is not enough to have the .env beside it read.
        if (!isSecretPath(path) || !isApiDocumentName(path) || !isSessionDocument(path)) {
          throw new Error('Not an API document opened this session');
        }
        const dotenv: ApiDotenv = await readDotenv(path, withValues === true);
        // Where it was looked for and how many names it has; never a value.
        context.log.info('Read a .env file', {
          path,
          found: dotenv.found,
          names: Object.keys(dotenv.entries).length,
        });
        return dotenv;
      },
    );

    context.handle(
      ApiClientChannel.OAuth2Token,
      (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiOAuth2Outcome> =>
        this.renewToken(args[0] as ResolvedHttpRequest, context),
    );

    context.handle(
      ApiClientChannel.OAuth2Status,
      (_event: IpcMainInvokeEvent, ...args: unknown[]): ApiOAuth2Status =>
        this.tokens.status(oauth2Of(args[0])),
    );

    context.handle(
      ApiClientChannel.OAuth2Forget,
      (_event: IpcMainInvokeEvent, ...args: unknown[]): void => {
        const auth: ResolvedOAuth2 = oauth2Of(args[0]);
        this.tokens.forget(auth);
        context.log.info('Forgot an OAuth 2.0 token', { grant: auth.grant });
      },
    );

    // The renderer sends nothing: the file is the one the user picks in main's own dialog, so a
    // renderer can't name a path for main to read.
    context.handle(
      ApiClientChannel.Import,
      async (event: IpcMainInvokeEvent): Promise<ApiImportOutcome> => {
        const path: string | null = await this.pickImport(event.sender);
        if (path === null) {
          return { kind: 'cancelled' };
        }
        const outcome: ApiImportOutcome = await importFile(path);
        context.log.info('Imported a file', {
          path,
          ...(outcome.kind === 'imported'
            ? {
                format: outcome.result.format,
                ...outcome.result.counts,
                notes: outcome.result.notes.length + outcome.result.moreNotes,
              }
            : outcome.kind === 'failed'
              ? { failed: outcome.code, detail: outcome.detail }
              : {}),
        });
        return outcome;
      },
    );

    context.log.info('API client engine ready');
  }

  /**
   * Aborts every in-flight request, so a closed view or a quitting application leaves no socket open.
   */
  public dispose(): void {
    for (const controller of this.inFlight.values()) {
      controller.abort();
    }
    this.inFlight.clear();
  }

  /**
   * Performs one request and reports its outcome.
   *
   * This never rejects. A refused connection, an unresolvable host, a timeout and a cancellation are
   * all ordinary results in this view — the user is probing an API and expects to be shown what
   * happened, not to have a dialog thrown at them — so every path resolves to an {@link HttpOutcome}
   * and the renderer has one shape to render.
   * @param request The resolved request to perform.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving the outcome of the send.
   */
  private async send(
    request: ResolvedHttpRequest,
    context: ContributionContext,
  ): Promise<HttpOutcome> {
    const controller: AbortController = new AbortController();
    this.inFlight.set(request.id, controller);
    const started: number = performance.now();
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      context.log.info('Sending request', { method: request.method, url: request.url });
      const going: TransportRequest = transportRequestOf(request, controller.signal);
      const signing: ResolvedSigning | undefined = sanitizeSigning(request.signing);
      // Before the timeout starts: signing in through the browser takes longer than a request is
      // given, and has a limit of its own. Got once, and handed to the send.
      const token: string | undefined =
        signing?.kind === 'oauth2'
          ? await this.tokens.accessToken(
              signing,
              connectionOf(going, request.timeoutMs),
              controller.signal,
            )
          : undefined;
      // A timeout of zero is No Limit: only the user's cancel ends it.
      timeout =
        request.timeoutMs > 0
          ? setTimeout((): void => {
              controller.abort(new Error(`Timed out after ${request.timeoutMs}ms`));
            }, request.timeoutMs)
          : undefined;
      const response: TransportResponse = await sendSigned(this.transport, going, signing, {
        ...this.signingServices,
        tokens: this.tokens,
        timeoutMs: request.timeoutMs,
        ...(token === undefined ? {} : { token }),
      });
      const totalMs: number = performance.now() - started;

      return {
        kind: 'response',
        id: request.id,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body: new TextDecoder().decode(response.body),
        sizeBytes: response.sizeBytes,
        ...(response.wireBytes === undefined ? {} : { wireBytes: response.wireBytes }),
        truncated: response.truncated,
        finalUrl: response.finalUrl,
        redirected: response.redirected,
        timings: { firstByteMs: response.firstByteMs, totalMs },
        ...(response.unverified ? { unverified: true } : {}),
        protocol: response.protocol,
        ...(response.heldRedirect === undefined ? {} : { heldRedirect: response.heldRedirect }),
      };
    } catch (error: unknown) {
      return this.toFailure(request, error, performance.now() - started, context);
    } finally {
      clearTimeout(timeout);
      this.inFlight.delete(request.id);
    }
  }

  /**
   * Gets a new OAuth 2.0 token for a request's auth, whatever is kept: the Get New Token button. The
   * token endpoint is reached as the request would be, through its proxy and with its certificates.
   * It can be cancelled by the request's id, as a send can.
   * @param request The request, its signing OAuth 2.0.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving the new token's status, or why there is none.
   * @throws {@link Error} When the request carries no OAuth 2.0 auth.
   */
  private async renewToken(
    request: ResolvedHttpRequest,
    context: ContributionContext,
  ): Promise<ApiOAuth2Outcome> {
    const signing: ResolvedSigning | undefined = sanitizeSigning(request.signing);
    if (signing?.kind !== 'oauth2' || typeof request.id !== 'string') {
      throw new Error('Not an OAuth 2.0 request');
    }
    if (this.inFlight.has(request.id)) {
      // The send under way is cancelled by this id: taking it over would leave that send uncancellable.
      return {
        ok: false,
        message:
          'This request is being sent, and gets a token if it needs one. Try again once it is done.',
      };
    }
    const controller: AbortController = new AbortController();
    this.inFlight.set(request.id, controller);
    try {
      const going: TransportRequest = transportRequestOf(request, controller.signal);
      const status: ApiOAuth2Status = await this.tokens.renew(
        { ...signing, acquire: true },
        connectionOf(going, request.timeoutMs),
        controller.signal,
      );
      // The grant and where the token came from; never the token, nor the code it was got with.
      context.log.info('Got an OAuth 2.0 token', {
        grant: signing.grant,
        tokenUrl: signing.tokenUrl,
      });
      return { ok: true, status };
    } catch (error: unknown) {
      const message: string = this.describe(error);
      context.log.warn('No OAuth 2.0 token', { grant: signing.grant, message });
      return { ok: false, message };
    } finally {
      this.inFlight.delete(request.id);
    }
  }

  /**
   * Converts a thrown transport error into a failure outcome, separating a cancellation from a genuine
   * error: the user aborting a send is not a fault and is reported as such.
   * @param request The request that failed.
   * @param error The thrown value.
   * @param durationMs How long the attempt took, in milliseconds.
   * @param context The contribution context, for logging.
   * @returns Returns the failure outcome.
   */
  private toFailure(
    request: ResolvedHttpRequest,
    error: unknown,
    durationMs: number,
    context: ContributionContext,
  ): HttpFailure {
    const aborted: boolean = error instanceof Error && error.name === 'AbortError';
    const message: string = this.describe(error);
    if (aborted) {
      context.log.info('Request aborted', { url: request.url, message });
    } else {
      context.log.warn('Request failed', { url: request.url, message });
    }
    return {
      kind: 'failure',
      id: request.id,
      message,
      cancelled: aborted,
      durationMs,
      ...(error instanceof PassphraseNeededError ? { passphraseFor: error.path } : {}),
    };
  }

  /**
   * Renders a thrown value as a message fit to show the user. Node's fetch reports the useful detail —
   * `ECONNREFUSED`, `ENOTFOUND`, a TLS failure — on the error's cause rather than its message, so the
   * cause is unwrapped rather than reporting the uniformly useless "fetch failed".
   * @param error The thrown value.
   * @returns Returns the message to show.
   */
  private describe(error: unknown): string {
    if (!(error instanceof Error)) {
      return String(error);
    }
    const cause: unknown = (error as { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message !== '') {
      return cause.message;
    }
    return error.message;
  }
}

/**
 * The API Explorer backend contribution instance registered in the main manifest.
 */
export const apiClientContribution: ApiClientContribution = new ApiClientContribution();
