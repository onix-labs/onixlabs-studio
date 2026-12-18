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
import type { ApiHeaderLine, ApiTimelineHop } from '@shared/api/api-client-bytes';
import type { ApiCookie } from '@shared/api/api-cookies';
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
  ApiSocketMessage,
  ApiSocketOpenOutcome,
  ApiSocketUpdate,
  ApiStreamUpdate,
  isEventStream,
  ServerSentEventParser,
  shownEvent,
  shownMessage,
} from '@shared/api/api-client-streams';
import {
  ApiProxy,
  HttpFailure,
  HttpOutcome,
  HttpResponse,
  isApiDocumentName,
  MAX_REDIRECT_LIMIT,
  MIN_REDIRECT_LIMIT,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { ApiDotenv, DOTENV_FILE_NAME, MAX_DOTENV_BYTES, parseDotenv } from '@shared/api/api-dotenv';
import { isProxyCredentialKey } from '@shared/api/api-proxy';
import { ApiScriptOutcome, ApiScriptRun, sanitizeScriptRun } from '@shared/api/api-scripts';
import { isAbsoluteFilePath } from '@shared/api/api-tls';
import { ContributionContext, MainContribution } from '../main-contribution';
import { isSessionDocument } from '../../session-documents';
import { ApiDocumentPaths, DISK_PATHS } from './api-client-document-paths';
import { ApiPassphrases, SecretFile, SecretStorage } from './api-client-passphrases';
import { ApiSecretChannels } from './api-client-secret-channels';
import { type Route, systemLookup } from './api-client-proxy';
import { PassphraseNeededError, readCertificateFile } from './api-client-tls';
import { defaultScriptRunner, ScriptRunner } from './api-script-runner';
import {
  ApiTransport,
  createApiTransport,
  routesFor,
  TransportHead,
  TransportRequest,
  TransportResponse,
  UpgradedConnection,
} from './api-client-transport';
import { UpdateBatcher } from './api-client-batcher';
import { ApiByteChannels } from './api-client-byte-channels';
import { ApiCookieJars } from './api-client-cookie-jars';
import { ApiUploadGrants } from './api-client-uploads';
import { ApiFileDialogs } from './api-client-file-dialogs';
import { ApiCollectionChannels } from './collection/collection-store';
import { collectionFolderDialog } from './collection/collection-dialog';
import { ApiMockServers } from './mock/mock-servers';
import { ApiGrpcCalls } from './grpc/grpc-calls';
import { acceptFor, WebSocketSession, webSocketKey } from './api-client-websocket';
import { ApiOAuth2Tokens, isAllowedEndpoint } from './auth/oauth2-tokens';
import { connectionOf, sendSigned, SigningServices } from './auth/signed-send';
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
 * The file in the profile the encrypted API secrets are kept in (#1665): the values of the variables
 * and auth fields marked secret, by the document, scope and variable they belong to.
 */
const SECRET_FILE: string = 'api-client-secrets.bin';

/**
 * The file in the profile where each API document's id was opened and saved is kept (#1665).
 */
const DOCUMENT_PATHS_FILE: string = 'api-client-document-paths.json';

/**
 * The file in the profile the files the user chose to send are remembered in (#1672): paths only.
 */
const UPLOAD_GRANTS_FILE: string = 'api-client-upload-files.json';

/**
 * The file in the profile the encrypted cookies that outlast a session are kept in (#1672), by jar.
 */
const COOKIE_FILE: string = 'api-client-cookies.bin';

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
 * Gets the address of a request as it may be logged: the one the renderer wrote with its secrets left
 * as references, when it sent one, else the address itself.
 * @param request The request.
 * @returns Returns the address.
 */
export function loggedUrl(request: ResolvedHttpRequest): string {
  return typeof request.shownUrl === 'string' ? request.shownUrl : request.url;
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
 * Builds a file in the profile, reached only when first needed so the contribution can be built
 * before the application is ready, and written readable by this user only.
 * @param fileName The file in the profile.
 * @returns Returns the file.
 */
function profileFile(fileName: string): SecretFile {
  const path: () => Promise<string> = async (): Promise<string> => {
    const { app } = await import('electron');
    return join(app.getPath('userData'), fileName);
  };
  return {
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
}

/**
 * Builds a secret store over Electron's secure storage and a file in the profile, both reached only
 * when first needed so the contribution can be built before the application is ready.
 * @param fileName The file in the profile the secrets are kept in.
 * @returns Returns the store.
 */
function electronSecrets(fileName: string): ApiPassphrases {
  const file: SecretFile = profileFile(fileName);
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
 * Masks an OAuth 2.0 access token wherever a response repeats it — its body, its headers and header
 * lines, the cookies it set and the timeline's answers — as it was sent and URL-encoded, the forms a
 * server echoing a request writes it in. A body kept as bytes can't be masked in place, so bytes that
 * hold the token aren't kept at all (#1672).
 * @param response The response.
 * @param token The token.
 * @returns Returns the response with the token masked.
 */
export function withoutToken(response: HttpResponse, token: string): HttpResponse {
  const forms: readonly string[] = [...new Set<string>([token, encodeURIComponent(token)])];
  const mask: (text: string) => string = (text: string): string =>
    forms.reduce((masked: string, form: string): string => masked.split(form).join('••••'), text);
  const lines: (headers: readonly ApiHeaderLine[]) => ApiHeaderLine[] = (
    headers: readonly ApiHeaderLine[],
  ): ApiHeaderLine[] =>
    headers.map(([name, value]: ApiHeaderLine): ApiHeaderLine => [name, mask(value)]);
  const bytes: Buffer | undefined =
    response.bodyBase64 === undefined ? undefined : Buffer.from(response.bodyBase64, 'base64');
  const bytesHoldToken: boolean =
    bytes !== undefined && forms.some((form: string): boolean => bytes.includes(form, 0, 'utf8'));
  const { bodyBase64, ...rest } = response;
  return {
    ...rest,
    ...(bodyBase64 === undefined || bytesHoldToken ? {} : { bodyBase64 }),
    body: mask(response.body),
    headers: Object.fromEntries(
      Object.entries(response.headers).map(([name, value]: [string, string]): [string, string] => [
        name,
        mask(value),
      ]),
    ),
    ...(response.headerLines === undefined ? {} : { headerLines: lines(response.headerLines) }),
    ...(response.cookies === undefined
      ? {}
      : {
          cookies: response.cookies.map((cookie: ApiCookie): ApiCookie => ({
            ...cookie,
            value: mask(cookie.value),
          })),
        }),
    ...(response.timeline === undefined
      ? {}
      : {
          timeline: response.timeline.map((hop: ApiTimelineHop): ApiTimelineHop => ({
            ...hop,
            url: mask(hop.url),
            requestHeaders: lines(hop.requestHeaders),
            responseHeaders: lines(hop.responseHeaders),
          })),
        }),
  };
}

/**
 * Defines the signing a request goes with, read from what the renderer sent, and the OAuth 2.0 token
 * already got for it.
 */
interface PreparedSigning {
  /**
   * Gets the signing, or undefined for none.
   */
  readonly signing: ResolvedSigning | undefined;

  /**
   * Gets the OAuth 2.0 access token got for it, or undefined for another scheme or none.
   */
  readonly token: string | undefined;
}

/**
 * What a WebSocket is refused with when its auth signs each request: the handshake would need a
 * second request (Digest) or a signature over it (AWS, OAuth 1.0a), which the upgrade doesn't take.
 */
const SOCKET_SIGNING_REFUSED: string =
  "A WebSocket can't be opened with Digest, AWS Signature or OAuth 1.0 auth. Use OAuth 2.0, a bearer token, Basic or an API key, or no auth.";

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
 * The scheme a WebSocket's opening handshake goes by, by the scheme of its address: it is an HTTP
 * request, so the transport's certificate checks and proxies apply to it unchanged.
 */
const SOCKET_SCHEMES: Readonly<Record<string, string>> = { 'ws:': 'http:', 'wss:': 'https:' };

/**
 * The headers of an opening handshake that are the engine's to set: one the user typed would break
 * the handshake or claim an extension the engine doesn't speak.
 */
const HANDSHAKE_HEADERS: ReadonlySet<string> = new Set<string>([
  'connection',
  'upgrade',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
]);

/**
 * Leaves out the headers the engine sets for an opening handshake.
 * @param headers The request's headers.
 * @returns Returns the rest.
 */
export function withoutHandshakeHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]: [string, string]): boolean => !HANDSHAKE_HEADERS.has(name.toLowerCase()),
    ),
  );
}

/**
 * An open WebSocket and the window that opened it, which alone may use it.
 */
interface OpenSocket {
  /**
   * Gets the socket.
   */
  readonly session: WebSocketSession;

  /**
   * Gets the window that opened it.
   */
  readonly owner: WebContents;
}

/**
 * Calls back once when a window can no longer hear what a stream or socket of its pushes: it closes,
 * reloads or navigates away, or its renderer crashes. A reloaded window starts with no record of
 * them, so they would otherwise run on unseen.
 * @param window The window.
 * @param gone What to do.
 * @returns Returns a function that stops listening.
 */
export function whenWindowGoes(window: WebContents, gone: () => void): () => void {
  const events: readonly string[] = ['destroyed', 'did-navigate', 'render-process-gone'];
  let called: boolean = false;
  const once: () => void = (): void => {
    if (!called) {
      called = true;
      stop();
      gone();
    }
  };
  const stop: () => void = (): void => {
    for (const name of events) {
      window.off(name as 'destroyed', once);
    }
  };
  for (const name of events) {
    window.on(name as 'destroyed', once);
  }
  return stop;
}

/**
 * Checks what a server's handshake answer agreed to against what was offered: no extension was
 * offered, so it may name none, and it may pick a subprotocol only from those the request named.
 * @param requested The request's headers.
 * @param answered The answer's headers, lower-cased.
 * @returns Returns why the answer is refused, or null when it is fine.
 */
export function handshakeMismatch(
  requested: Readonly<Record<string, string>>,
  answered: Readonly<Record<string, string>>,
): string | null {
  if ((answered['sec-websocket-extensions'] ?? '').trim() !== '') {
    return 'The server turned on a WebSocket extension that Studio did not offer';
  }
  const picked: string = (answered['sec-websocket-protocol'] ?? '').trim();
  if (picked === '') {
    return null;
  }
  const offered: readonly string[] = Object.entries(requested)
    .filter(([name]: [string, string]): boolean => name.toLowerCase() === 'sec-websocket-protocol')
    .flatMap(([, value]: [string, string]): string[] => value.split(','))
    .map((value: string): string => value.trim());
  return offered.includes(picked)
    ? null
    : `The server picked a subprotocol that was not offered (${picked})`;
}

/**
 * Determines whether a value the renderer sent is a WebSocket message no larger than a limit.
 * @param value The value.
 * @param limit The most bytes it may carry.
 * @returns Returns true when it is one.
 */
export function isSocketMessage(value: unknown, limit: number): value is ApiSocketMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { type, data } = value as Record<string, unknown>;
  if (type === 'text') {
    return typeof data === 'string' && data.length <= limit;
  }
  return type === 'binary' && data instanceof Uint8Array && data.byteLength <= limit;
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
   * The open WebSockets, keyed by the id the renderer opened them under.
   */
  private readonly sockets: Map<string, OpenSocket> = new Map<string, OpenSocket>();

  /**
   * Holds the passphrases of client certificates' keys and PFX files.
   */
  private readonly passphrases: ApiPassphrases;

  /**
   * Holds the passwords of proxies' usernames, by `proxyCredentialKey`.
   */
  private readonly proxyPasswords: ApiPassphrases;

  /**
   * Holds the channels of the values of the variables and auth fields marked secret.
   */
  private readonly secretChannels: ApiSecretChannels;

  /**
   * Holds what sends a request and reads its response.
   */
  private readonly transport: ApiTransport;

  /**
   * Holds what asks the user for a file to import.
   */
  private readonly pickImport: ImportPicker;

  /**
   * Holds what runs a request script: on a worker thread of its own, by default.
   */
  private readonly runScript: ScriptRunner;

  /**
   * Holds the OAuth 2.0 tokens got this session, in memory only.
   */
  private readonly tokens: ApiOAuth2Tokens;

  /**
   * Holds the clock and the nonces signatures are made with.
   */
  private readonly signingServices: ApiAuthServices;

  /**
   * Holds the byte path: the files a send reads, the cookie jars, and saving a response (#1672).
   */
  private readonly byteChannels: ApiByteChannels;

  /**
   * Holds the gRPC calls (#1673), made with the same certificates and OAuth 2.0 tokens as a send.
   */
  private readonly grpc: ApiGrpcCalls;

  /**
   * Holds the open dialogs of the gRPC and SOAP request kinds.
   */
  private readonly fileDialogs: ApiFileDialogs = new ApiFileDialogs();

  /**
   * Holds the channels that save and open a document as an OpenCollection folder (#1675).
   */
  private readonly collections: ApiCollectionChannels = new ApiCollectionChannels(
    collectionFolderDialog,
  );

  /**
   * Holds the mock servers serving collections' saved examples on this computer (#1675).
   */
  private readonly mocks: ApiMockServers = new ApiMockServers(whenWindowGoes);

  /**
   * Initializes a new instance of the {@link ApiClientContribution} class.
   * @param transport Sends a request and reads its response; by default Node's client, reading
   * certificate files from disk and their passphrases from {@link passphrases}, and proxy passwords
   * from {@link proxyPasswords}.
   * @param passphrases Keeps the passphrases; by default in the system's secure storage.
   * @param proxyPasswords Keeps the proxy passwords; by default in the system's secure storage.
   * @param pickImport Asks the user for a file to import; by default the system's open dialog.
   * @param runScript Runs a request script; by default on a worker thread in QuickJS.
   * @param secrets Keeps the API secrets; by default in the system's secure storage.
   * @param documentPaths Remembers where each document's id lives; by default in the profile.
   * @param auth Opens the browser for OAuth 2.0 and gives signatures their time and nonces; by
   * default the system browser, the clock and random bytes.
   * @param byteChannels The byte path; by default with the files chosen remembered in the profile
   * and the cookies kept in the system's secure storage.
   */
  public constructor(
    transport?: ApiTransport,
    passphrases?: ApiPassphrases,
    proxyPasswords?: ApiPassphrases,
    pickImport?: ImportPicker,
    runScript?: ScriptRunner,
    secrets?: ApiPassphrases,
    documentPaths?: ApiDocumentPaths,
    auth: ApiAuthServices = {},
    byteChannels?: ApiByteChannels,
  ) {
    this.signingServices = auth;
    this.byteChannels =
      byteChannels ??
      new ApiByteChannels(
        new ApiUploadGrants(profileFile(UPLOAD_GRANTS_FILE)),
        new ApiCookieJars(electronSecrets(COOKIE_FILE)),
      );
    this.passphrases = passphrases ?? electronSecrets(PASSPHRASE_FILE);
    this.proxyPasswords = proxyPasswords ?? electronSecrets(PROXY_PASSWORD_FILE);
    this.secretChannels = new ApiSecretChannels(
      secrets ?? electronSecrets(SECRET_FILE),
      documentPaths ?? new ApiDocumentPaths(profileFile(DOCUMENT_PATHS_FILE), DISK_PATHS),
    );
    this.pickImport = pickImport ?? dialogImportPicker;
    this.runScript = runScript ?? defaultScriptRunner();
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
    this.grpc = new ApiGrpcCalls({
      certificates: {
        read: readCertificateFile,
        passphrase: (path: string): Promise<string | undefined> => this.passphrases.get(path),
      },
      accessToken: async (
        request: ResolvedHttpRequest,
        signal: AbortSignal,
      ): Promise<string | undefined> =>
        (await this.prepareSigning(request, this.transportRequest(request, signal))).token,
      watchWindow: whenWindowGoes,
      routes: (url: URL, proxy: ApiProxy): Promise<readonly Route[]> =>
        routesFor(url, proxy, async (address: string): Promise<string> => {
          const { session } = await import('electron');
          return session.defaultSession.resolveProxy(address);
        }),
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
      ApiClientChannel.Stream,
      (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<HttpOutcome> =>
        this.stream(args[0] as ResolvedHttpRequest, event.sender, context),
    );

    context.handle(
      ApiClientChannel.SocketOpen,
      (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiSocketOpenOutcome> =>
        this.openSocket(args[0] as ResolvedHttpRequest, event.sender, context),
    );

    context.handle(
      ApiClientChannel.SocketSend,
      (event: IpcMainInvokeEvent, ...args: unknown[]): void => {
        const [id, message]: unknown[] = args;
        const open: OpenSocket | undefined =
          typeof id === 'string' ? this.sockets.get(id) : undefined;
        // Only the window that opened a socket may use it. (A sender is always a window.)
        if (open?.owner !== event.sender) {
          throw new Error('That WebSocket is not open');
        }
        if (!isSocketMessage(message, MAX_BODY_BYTES)) {
          throw new Error('Not a WebSocket message');
        }
        open.session.send(message);
      },
    );

    context.on(ApiClientChannel.SocketClose, (event: IpcMainEvent, ...args: unknown[]): void => {
      const id: unknown = args[0];
      if (typeof id !== 'string') {
        return;
      }
      // Still opening: abandon the handshake. Open: close it properly, if it is the asker's.
      this.inFlight.get(id)?.abort();
      const open: OpenSocket | undefined = this.sockets.get(id);
      if (open?.owner === event.sender) {
        open.session.close();
      }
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

    this.secretChannels.activate(context);
    this.byteChannels.activate(context);
    this.grpc.activate(context);
    this.fileDialogs.activate(context);
    this.collections.activate(context);
    this.mocks.activate(context);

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

    context.handle(
      ApiClientChannel.RunScript,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiScriptOutcome> => {
        const run: ApiScriptRun | undefined = sanitizeScriptRun(args[0]);
        if (run === undefined) {
          throw new Error('Not a script run');
        }
        const outcome: ApiScriptOutcome = await this.runScript(run);
        // How it went, never what it saw or set: a script handles tokens.
        context.log.info('Ran a request script', {
          phase: run.phase,
          tests: outcome.tests.length,
          assertions: outcome.assertions.length,
          failed: [...outcome.tests, ...outcome.assertions].filter(
            (result: { readonly passed: boolean }): boolean => !result.passed,
          ).length,
          stopped: outcome.error !== undefined,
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
    for (const open of this.sockets.values()) {
      open.session.destroy();
    }
    this.sockets.clear();
    this.byteChannels.dispose();
    this.grpc.dispose();
    this.mocks.dispose();
  }

  /**
   * Performs one request as a server-sent event stream: when the answer is an event stream, its head
   * and then each event are pushed to the window that asked, as they arrive, until the server ends it,
   * the user stops it, or it reaches the size limit. Any other answer is read and returned as a send's
   * would be, so a 404 or an error page is shown as itself.
   *
   * The request's timeout covers the wait for the answer to start: an event stream is meant to stay
   * open, and one cut off after so many seconds would be no use. Nothing reconnects: a stream that ends
   * is reported as ended, and the user sends again.
   * @param request The resolved request.
   * @param sender The window that asked, which the stream's updates go to.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving the outcome when the stream ends; it never rejects.
   */
  private async stream(
    request: ResolvedHttpRequest,
    sender: WebContents,
    context: ContributionContext,
  ): Promise<HttpOutcome> {
    const controller: AbortController = new AbortController();
    this.inFlight.set(request.id, controller);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    // Stopping an event stream is how it is meant to end, not a failure: the events stay shown.
    let streamed: number = 0;
    let streaming: boolean = false;
    const started: number = performance.now();
    const batch: UpdateBatcher<ApiStreamUpdate> = new UpdateBatcher<ApiStreamUpdate>(
      (updates: ApiStreamUpdate[]): void => {
        if (!sender.isDestroyed()) {
          sender.send(ApiClientChannel.StreamUpdate, request.id, updates);
        }
      },
    );
    const stopWatching: () => void = whenWindowGoes(sender, (): void => {
      controller.abort();
    });
    try {
      context.log.info('Opening event stream', { method: request.method, url: loggedUrl(request) });
      const going: TransportRequest = this.transportRequest(request, controller.signal);
      const signed: PreparedSigning = await this.prepareSigning(request, going);
      // The timeout covers the wait for the answer to start, not signing in.
      timeout =
        request.timeoutMs > 0
          ? setTimeout((): void => {
              controller.abort(new Error(`Timed out after ${request.timeoutMs}ms`));
            }, request.timeoutMs)
          : undefined;
      const opening: TransportRequest = {
        ...going,
        stream: (head: TransportHead): ((chunk: Uint8Array) => void) | null => {
          streaming = isEventStream(head.headers['content-type']);
          batch.push({ kind: 'head', ...head, streaming });
          batch.flush();
          if (!streaming) {
            return null;
          }
          clearTimeout(timeout);
          const parser: ServerSentEventParser = new ServerSentEventParser();
          const decoder: TextDecoder = new TextDecoder();
          return (chunk: Uint8Array): void => {
            streamed += chunk.byteLength;
            for (const event of parser.push(decoder.decode(chunk, { stream: true }))) {
              batch.push({ kind: 'event', ...shownEvent(event), at: Date.now() });
            }
          };
        },
      };
      const response: TransportResponse = await sendSigned(
        this.transport,
        opening,
        signed.signing,
        this.signingFor(request, signed),
      );
      return this.toResponse(request, response, performance.now() - started, streamed);
    } catch (error: unknown) {
      const aborted: boolean = error instanceof Error && error.name === 'AbortError';
      if (streaming && aborted) {
        context.log.info('Event stream stopped', { url: loggedUrl(request) });
        return {
          kind: 'failure',
          id: request.id,
          message: 'Stopped',
          cancelled: true,
          durationMs: performance.now() - started,
        };
      }
      return this.toFailure(request, error, performance.now() - started, context);
    } finally {
      clearTimeout(timeout);
      batch.flush();
      stopWatching();
      this.inFlight.delete(request.id);
    }
  }

  /**
   * Opens a WebSocket: the opening handshake goes as an HTTP/1.1 upgrade through the same transport
   * as any request — the same certificate checks, client certificates and proxies — and once the
   * server switches protocols, its messages and its closing are pushed to the window that asked. The
   * socket is closed when that window goes, or when Studio quits.
   * @param request The resolved request, its address `ws:` or `wss:`.
   * @param sender The window that asked, which the socket's updates go to.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving whether the socket opened; it never rejects.
   */
  private async openSocket(
    request: ResolvedHttpRequest,
    sender: WebContents,
    context: ContributionContext,
  ): Promise<ApiSocketOpenOutcome> {
    const started: number = performance.now();
    const failure: (message: string, cancelled?: boolean) => ApiSocketOpenOutcome = (
      message: string,
      cancelled: boolean = false,
    ): ApiSocketOpenOutcome => ({
      kind: 'failure',
      id: request.id,
      message,
      cancelled,
      durationMs: performance.now() - started,
    });
    let address: URL;
    try {
      address = new URL(request.url);
    } catch {
      return failure(`"${loggedUrl(request)}" isn't an address`);
    }
    const scheme: string | undefined = SOCKET_SCHEMES[address.protocol];
    if (scheme === undefined) {
      return failure('A WebSocket address starts with ws:// or wss://');
    }
    address.protocol = scheme;
    // OAuth 2.0's token is one header on the handshake; a scheme that signs each request isn't
    // offered, since the handshake can't be sent twice (Digest) or signed as the upgrade goes.
    const signing: ResolvedSigning | undefined = sanitizeSigning(request.signing);
    if (signing !== undefined && signing.kind !== 'oauth2') {
      return failure(SOCKET_SIGNING_REFUSED);
    }
    const key: string = webSocketKey();
    const controller: AbortController = new AbortController();
    this.inFlight.set(request.id, controller);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stopWatching: () => void = whenWindowGoes(sender, (): void => {
      controller.abort();
    });
    try {
      context.log.info('Opening WebSocket', { url: loggedUrl(request) });
      const signed: PreparedSigning = await this.prepareSigning(
        request,
        this.transportRequest(request, controller.signal),
      );
      // The timeout covers the handshake, not signing in.
      timeout =
        request.timeoutMs > 0
          ? setTimeout((): void => {
              controller.abort(new Error(`Timed out after ${request.timeoutMs}ms`));
            }, request.timeoutMs)
          : undefined;
      const response: TransportResponse = await this.transport({
        ...this.transportRequest(
          {
            ...request,
            method: 'GET',
            url: address.href,
            body: null,
            followRedirects: false,
            headers: {
              ...withoutHandshakeHeaders(
                signed.token === undefined
                  ? request.headers
                  : Object.fromEntries(
                      Object.entries(request.headers).filter(
                        ([name]: [string, string]): boolean =>
                          name.toLowerCase() !== 'authorization',
                      ),
                    ),
              ),
              ...(signed.token === undefined ? {} : { Authorization: `Bearer ${signed.token}` }),
              Connection: 'Upgrade',
              Upgrade: 'websocket',
              'Sec-WebSocket-Version': '13',
              'Sec-WebSocket-Key': key,
            },
          },
          controller.signal,
        ),
        upgrade: true,
      });
      const upgraded: UpgradedConnection | undefined = response.upgraded;
      if (upgraded === undefined) {
        return failure(
          `The server answered ${response.status} ${response.statusText} instead of opening a WebSocket`.trimEnd(),
        );
      }
      if (
        response.status !== 101 ||
        response.headers['upgrade']?.toLowerCase() !== 'websocket' ||
        response.headers['sec-websocket-accept'] !== acceptFor(key)
      ) {
        upgraded.socket.destroy();
        return failure("The server's answer didn't open a WebSocket properly");
      }
      const mismatch: string | null = handshakeMismatch(request.headers, response.headers);
      if (mismatch !== null) {
        upgraded.socket.destroy();
        return failure(mismatch);
      }
      if (sender.isDestroyed()) {
        upgraded.socket.destroy();
        return failure('The window closed', true);
      }
      this.adopt(request.id, upgraded, request.maxBodyBytes ?? MAX_BODY_BYTES, sender, context);
      return {
        kind: 'open',
        id: request.id,
        headers: response.headers,
        protocol: response.headers['sec-websocket-protocol'] ?? '',
        unverified: response.unverified,
        durationMs: performance.now() - started,
      };
    } catch (error: unknown) {
      const outcome: HttpFailure = this.toFailure(
        request,
        error,
        performance.now() - started,
        context,
      );
      return failure(outcome.message, outcome.cancelled);
    } finally {
      clearTimeout(timeout);
      stopWatching();
      this.inFlight.delete(request.id);
    }
  }

  /**
   * Takes on an open WebSocket: its messages and its close go to the window that opened it, gathered
   * into batches and each cut to what is shown, and it is closed when that window closes, reloads or
   * crashes. Only that window may send on it or close it.
   * @param id The socket's id.
   * @param upgraded The connection the server handed over.
   * @param maxMessageBytes The largest message read.
   * @param sender The window that opened it.
   * @param context The contribution context, for logging.
   */
  private adopt(
    id: string,
    upgraded: UpgradedConnection,
    maxMessageBytes: number,
    sender: WebContents,
    context: ContributionContext,
  ): void {
    const batch: UpdateBatcher<ApiSocketUpdate> = new UpdateBatcher<ApiSocketUpdate>(
      (updates: ApiSocketUpdate[]): void => {
        if (!sender.isDestroyed()) {
          sender.send(ApiClientChannel.SocketUpdate, id, updates);
        }
      },
    );
    const stopWatching: () => void = whenWindowGoes(sender, (): void => {
      this.sockets.get(id)?.session.destroy();
    });
    const session: WebSocketSession = new WebSocketSession(
      upgraded.socket,
      upgraded.head,
      maxMessageBytes,
      {
        message: (message: ApiSocketMessage): void => {
          batch.push({ kind: 'message', ...shownMessage(message), at: Date.now() });
        },
        closed: (code: number, reason: string, error?: string): void => {
          this.sockets.delete(id);
          stopWatching();
          context.log.info('WebSocket closed', { id, code });
          batch.push({
            kind: 'closed',
            code,
            reason,
            ...(error === undefined ? {} : { error }),
            at: Date.now(),
          });
          batch.flush();
        },
      },
    );
    this.sockets.set(id, { session, owner: sender });
    context.log.info('WebSocket open', { id });
  }

  /**
   * Reads the signing a request carries and, for OAuth 2.0, gets its token: once, before the send's
   * timeout starts, since signing in through the browser takes longer than a request is given.
   * @param request The resolved request.
   * @param going What the transport is given, whose proxy and certificates a token endpoint is
   * reached with.
   * @returns Returns a promise resolving the signing and the token, either undefined for none.
   */
  private async prepareSigning(
    request: ResolvedHttpRequest,
    going: TransportRequest,
  ): Promise<PreparedSigning> {
    const signing: ResolvedSigning | undefined = sanitizeSigning(request.signing);
    const token: string | undefined =
      signing?.kind === 'oauth2'
        ? await this.tokens.accessToken(
            signing,
            connectionOf(going, request.timeoutMs),
            going.signal,
          )
        : undefined;
    return { signing, token };
  }

  /**
   * Gathers what {@link sendSigned} signs a request with.
   * @param request The resolved request.
   * @param signed Its signing, and the token already got for it.
   * @returns Returns the services.
   */
  private signingFor(
    request: ResolvedHttpRequest,
    signed: PreparedSigning,
  ): SigningServices & { readonly timeoutMs: number } {
    return {
      ...this.signingServices,
      tokens: this.tokens,
      timeoutMs: request.timeoutMs,
      ...(signed.token === undefined ? {} : { token: signed.token }),
    };
  }

  /**
   * Builds what the transport is given for a resolved request: its own settings, with the engine's
   * defaults where it says nothing, and every value bounded.
   * @param request The resolved request.
   * @param signal Abandons it.
   * @returns Returns the transport's request.
   */
  private transportRequest(request: ResolvedHttpRequest, signal: AbortSignal): TransportRequest {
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
   * Describes what the transport read as a response outcome.
   * @param request The request it answers.
   * @param response What the transport read.
   * @param totalMs How long it took, in milliseconds.
   * @param streamed How many bytes went to a stream instead of the body, for an event stream.
   * @returns Returns the outcome.
   */
  private toResponse(
    request: ResolvedHttpRequest,
    response: TransportResponse,
    totalMs: number,
    streamed: number = 0,
  ): HttpResponse {
    return {
      kind: 'response',
      id: request.id,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      ...this.byteChannels.describe(response),
      sizeBytes: response.sizeBytes + streamed,
      ...(response.wireBytes === undefined ? {} : { wireBytes: response.wireBytes }),
      truncated: response.truncated,
      finalUrl: response.finalUrl,
      redirected: response.redirected,
      timings: { firstByteMs: response.firstByteMs, totalMs },
      ...(response.unverified ? { unverified: true } : {}),
      protocol: response.protocol,
      ...(response.heldRedirect === undefined ? {} : { heldRedirect: response.heldRedirect }),
    };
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
      context.log.info('Sending request', { method: request.method, url: loggedUrl(request) });
      // The files the user chose are read, and the collection's cookie jar opened, before it goes.
      const going: TransportRequest = await this.byteChannels.prepare(
        request,
        this.transportRequest(request, controller.signal),
      );
      // Before the timeout starts: signing in through the browser takes longer than a request is
      // given, and has a limit of its own. Got once, and handed to the send.
      const signed: PreparedSigning = await this.prepareSigning(request, going);
      // A timeout of zero is No Limit: only the user's cancel ends it.
      timeout =
        request.timeoutMs > 0
          ? setTimeout((): void => {
              controller.abort(new Error(`Timed out after ${request.timeoutMs}ms`));
            }, request.timeoutMs)
          : undefined;
      const response: TransportResponse = await sendSigned(
        this.transport,
        going,
        signed.signing,
        this.signingFor(request, signed),
      );
      const outcome: HttpResponse = this.toResponse(request, response, performance.now() - started);
      await this.keepCookies(request, context);
      // A send that may not get a token is the agent's: a server that echoes the request would
      // otherwise hand it the token, which the renderer never had and so can't mask.
      return signed.signing?.kind === 'oauth2' &&
        !signed.signing.acquire &&
        signed.token !== undefined
        ? withoutToken(outcome, signed.token)
        : outcome;
    } catch (error: unknown) {
      return this.toFailure(request, error, performance.now() - started, context);
    } finally {
      clearTimeout(timeout);
      this.inFlight.delete(request.id);
    }
  }

  /**
   * Keeps a send's cookie jar across launches. A jar that can't be kept is still used this session,
   * so a failure is logged rather than failing the send.
   * @param request The resolved request.
   * @param context The contribution context, for logging.
   * @returns Returns a promise resolving once kept, or once the failure is logged.
   */
  private async keepCookies(
    request: ResolvedHttpRequest,
    context: ContributionContext,
  ): Promise<void> {
    try {
      await this.byteChannels.settle(request);
    } catch (error: unknown) {
      context.log.warn('Could not keep the cookie jar', { message: this.describe(error) });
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
      const going: TransportRequest = this.transportRequest(request, controller.signal);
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
      context.log.info('Request aborted', { url: loggedUrl(request), message });
    } else {
      context.log.warn('Request failed', { url: loggedUrl(request), message });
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
