/**
 * Names the API Explorer's IPC channels. This is the feature's slice of the IPC contract: the
 * renderer client and the main-process
 * {@link import('../electron/contributions/api-client/api-client.contribution').ApiClientContribution}
 * name their channels from here, over the generic {@link import('./bridge').Bridge} transport. The
 * backend is contributed through the main-process contribution registry (#389); it is not a core
 * manager.
 *
 * Requests run in main rather than in the renderer deliberately. The renderer is a browser context:
 * it would apply CORS to every call, could not set a forbidden header such as `Host` or `Origin`, and
 * could not see a redirect chain it did not follow. Main has none of those limits, so what the user
 * sends is what goes on the wire.
 */
export enum ApiClientChannel {
  /**
   * Performs one resolved request and resolves its outcome (invoke). Never rejects: a transport
   * failure comes back as a failure outcome, so the caller has one shape to render.
   */
  Send = 'api-client:send',

  /**
   * Aborts an in-flight request by its identifier (send). The pending {@link Send} then resolves as a
   * cancelled failure rather than rejecting.
   */
  Cancel = 'api-client:cancel',

  /**
   * Performs one resolved request as a server-sent event stream and resolves its outcome when the
   * stream ends (invoke): the response with an empty body when it was an event stream, or as
   * {@link Send} would when it was not. Meanwhile its head and each event are pushed to the sender on
   * {@link StreamUpdate}. Stopped by {@link Cancel}, which resolves the outcome rather than a failure.
   */
  Stream = 'api-client:stream',

  /**
   * Pushes a stream's head and events to the window that opened it (main → renderer), with the
   * stream's id and an `ApiStreamUpdate`.
   */
  StreamUpdate = 'api-client:stream-update',

  /**
   * Opens a WebSocket from a resolved request, its `ws:` or `wss:` address given as is (invoke).
   * Resolves an `ApiSocketOpenOutcome`; never rejects.
   */
  SocketOpen = 'api-client:socket-open',

  /**
   * Sends a message on an open WebSocket (invoke), with its id and an `ApiSocketMessage`. Rejects
   * when the socket isn't open or the message isn't one.
   */
  SocketSend = 'api-client:socket-send',

  /**
   * Closes a WebSocket, or abandons one still opening (send), by its id.
   */
  SocketClose = 'api-client:socket-close',

  /**
   * Pushes a WebSocket's messages and its closing to the window that opened it (main → renderer), with
   * the socket's id and an `ApiSocketUpdate`.
   */
  SocketUpdate = 'api-client:socket-update',

  /**
   * Reports, for some key and PFX files, which have a passphrase kept, and whether one is kept
   * across launches or only until Studio quits (invoke). Resolves an {@link ApiPassphraseStatus}.
   */
  PassphraseStatus = 'api-client:passphrase-status',

  /**
   * Keeps the passphrase of a key or PFX file (invoke). Resolves where it is kept: `stored`, in the
   * system's secure storage, or `session`, in memory until Studio quits.
   */
  SetPassphrase = 'api-client:set-passphrase',

  /**
   * Forgets the passphrase of a key or PFX file (invoke).
   */
  ForgetPassphrase = 'api-client:forget-passphrase',

  /**
   * Reports, for some proxies (keys from `proxyCredentialKey`), which have a password kept, and
   * whether one is kept across launches (invoke). Resolves an {@link ApiPassphraseStatus}.
   */
  ProxyPasswordStatus = 'api-client:proxy-password-status',

  /**
   * Keeps the password of a proxy's username (invoke). Resolves where it is kept, as
   * {@link SetPassphrase} does.
   */
  SetProxyPassword = 'api-client:set-proxy-password',

  /**
   * Forgets the password of a proxy's username (invoke).
   */
  ForgetProxyPassword = 'api-client:forget-proxy-password',

  /**
   * Reads the `.env` file beside an API document (invoke), for its `{{process.env.NAME}}` references.
   * Takes the document's absolute path and whether the values are wanted, and resolves an
   * `ApiDotenv`: the names alone unless the values were asked for, which is only at send time. The
   * file is read here and nowhere else, never written, and only up to `MAX_DOTENV_BYTES`.
   */
  Dotenv = 'api-client:dotenv',

  /**
   * Asks the user for a file from another API tool and imports it (invoke, no arguments). Resolves an
   * {@link import('./api-import-types').ApiImportOutcome}. The file is chosen in main's own dialog
   * and read and converted there, so the renderer names no path and never sees the file.
   */
  Import = 'api-client:import',

  /**
   * Gets a new OAuth 2.0 token for a resolved request whose signing is OAuth 2.0, whatever is kept
   * (invoke): the Get New Token button. Resolves an `ApiOAuth2Outcome` — the token's status, never
   * the token — or why there is none. Cancelled by the request's id through {@link Cancel}.
   */
  OAuth2Token = 'api-client:oauth2-token',

  /**
   * Reports what is kept for an OAuth 2.0 auth, its references substituted (invoke). Resolves an
   * `ApiOAuth2Status`, never the token.
   */
  OAuth2Status = 'api-client:oauth2-status',

  /**
   * Forgets the token kept for an OAuth 2.0 auth (invoke).
   */
  OAuth2Forget = 'api-client:oauth2-forget',

  /**
   * Runs a request's pre-request or post-response script, and checks its assertions (invoke). Takes
   * an `ApiScriptRun` and resolves an `ApiScriptOutcome`. The script runs in a fresh QuickJS sandbox
   * that reaches nothing of the main process's but the script API; it is stopped at a time and a
   * memory limit.
   */
  RunScript = 'api-client:run-script',
}

/**
 * Where a passphrase is kept: in the system's secure storage, or in memory until Studio quits.
 */
export type ApiPassphraseKeeping = 'stored' | 'session';

/**
 * What the main process holds of some files' passphrases. Never the passphrases themselves.
 */
export interface ApiPassphraseStatus {
  /**
   * Gets whether a passphrase is kept across launches; false where the system has no secure storage,
   * in which case one is asked for at send time and kept until Studio quits.
   */
  readonly persistent: boolean;

  /**
   * Gets the files, of those asked about, that have a passphrase kept.
   */
  readonly kept: readonly string[];
}
