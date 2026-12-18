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
   * Reports, for some secrets (keys from `api-secrets.ts`), which have a value kept, and whether one
   * is kept across launches or only until Studio quits (invoke). Resolves an
   * {@link ApiPassphraseStatus}; never a value.
   */
  SecretStatus = 'api-client:secret-status',

  /**
   * Keeps a secret's value under its key (invoke); an empty value forgets it. Resolves where it is
   * kept, as {@link SetPassphrase} does.
   */
  SetSecret = 'api-client:set-secret',

  /**
   * Reads the values of some secrets (invoke), which the renderer asks for only to send a request or
   * when the user reveals one. Resolves the values kept, by key; a key with none is left out.
   */
  ReadSecrets = 'api-client:read-secrets',

  /**
   * Copies secrets from one key to another (invoke), for a duplicated environment or request, without
   * the values coming to the renderer. Takes a list of `[from, to]` pairs.
   */
  CopySecrets = 'api-client:copy-secrets',

  /**
   * Forgets every secret a document keeps (invoke). Takes the document's own id; resolves how many
   * were forgotten.
   */
  ForgetDocumentSecrets = 'api-client:forget-document-secrets',

  /**
   * Records that a document with an id was opened, or saved, at a path (invoke), and resolves an
   * {@link ApiDocumentClaim}: whether another file still on disk shares that id, and so its secrets.
   * Takes the id, the absolute path, and `open` or `save`.
   */
  ClaimDocument = 'api-client:claim-document',

  /**
   * Records that the user let a document opened at a path share the secrets of the file it has the
   * same id as (invoke). Takes the id and the path.
   */
  ShareDocument = 'api-client:share-document',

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
   * Reads a document saved as an OpenCollection folder (invoke), named by its `opencollection.yml`,
   * which main must itself have read this session — the file the user opened. Resolves an
   * `ApiCollectionReadOutcome`.
   */
  ReadCollection = 'api-client:read-collection',

  /**
   * Saves a document to the OpenCollection folder it was opened from or last saved to (invoke).
   * Takes the folder's `opencollection.yml`, which main must have read or written this session, and
   * the document; resolves an `ApiCollectionSaveOutcome`. Only the files that changed are written.
   */
  SaveCollection = 'api-client:save-collection',

  /**
   * Asks the user for a new folder in main's own save dialog and saves a document to it as an
   * OpenCollection folder (invoke). Takes the document and the folder name suggested; resolves an
   * `ApiCollectionSaveOutcome`.
   */
  SaveCollectionAs = 'api-client:save-collection-as',

  /**
   * Starts a mock server answering with a collection's saved examples on `127.0.0.1` (invoke). Takes
   * a list of `ApiMockRoute` and whether the examples' CORS headers are sent; resolves an
   * `ApiMockServer`. It runs until stopped, or until the
   * window that started it closes or reloads.
   */
  MockStart = 'api-client:mock-start',

  /**
   * Stops a mock server by its id (invoke).
   */
  MockStop = 'api-client:mock-stop',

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

  /**
   * Asks the user for a file to send, in main's own dialog (invoke), and resolves an `ApiUploadFile`,
   * or null when they cancelled. Takes the document it is chosen for (`uploadScopeOf`). Only a file
   * chosen here, for that document, is ever read for a send: a path the renderer names that the user
   * didn't choose is refused (#1672).
   */
  PickUploadFile = 'api-client:pick-upload-file',

  /**
   * Saves a response body to a file the user chooses in main's save dialog (invoke). Takes the body
   * (text, or base64 when the second argument is true) and a suggested file name; resolves whether it
   * was saved.
   */
  SaveResponse = 'api-client:save-response',

  /**
   * Opens a PDF response in the system's PDF viewer (invoke). Takes the body as base64; main checks it
   * is a PDF, writes it to a file of its own in the temporary folder, and opens that.
   */
  OpenPdf = 'api-client:open-pdf',

  /**
   * Lists the cookies a jar keeps (invoke). Takes the jar's name; resolves the cookies.
   */
  Cookies = 'api-client:cookies',

  /**
   * Forgets every cookie a jar keeps (invoke). Takes the jar's name.
   */
  ClearCookies = 'api-client:clear-cookies',

  /**
   * Describes a gRPC server's services (invoke), from `.proto` files or by asking the server's
   * reflection service. Takes a `ResolvedGrpcDescribe` and resolves an `ApiGrpcDescription`; never
   * rejects.
   */
  GrpcDescribe = 'api-client:grpc-describe',

  /**
   * Makes a gRPC call (invoke). Takes a `ResolvedGrpcCall` and resolves an `ApiGrpcOutcome` when the
   * call ends; meanwhile the server's metadata and messages are pushed on {@link GrpcUpdate}. Never
   * rejects.
   */
  GrpcCall = 'api-client:grpc-call',

  /**
   * Sends one more message, as JSON, on a client-streaming or bidirectional call (invoke), by the
   * call's id. Rejects when the call isn't open or the message isn't one.
   */
  GrpcSend = 'api-client:grpc-send',

  /**
   * Ends what the client sends on a streaming call (send), by the call's id, so the server can answer.
   */
  GrpcEnd = 'api-client:grpc-end',

  /**
   * Cancels a gRPC call, or abandons one still starting (send), by its id.
   */
  GrpcCancel = 'api-client:grpc-cancel',

  /**
   * Pushes a gRPC call's metadata and messages to the window that started it (main → renderer), with
   * the call's id and an array of `ApiGrpcUpdate`.
   */
  GrpcUpdate = 'api-client:grpc-update',

  /**
   * Asks the user for `.proto` files in main's own dialog (invoke, no arguments). Resolves their
   * absolute paths, or an empty list when the user cancelled.
   */
  PickProtoFiles = 'api-client:pick-proto-files',

  /**
   * Asks the user for a WSDL file in main's own dialog and reads it (invoke, no arguments). Resolves
   * `{ name, text }`, or null when the user cancelled. The renderer names no path.
   */
  OpenWsdlFile = 'api-client:open-wsdl-file',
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

/**
 * What the main process knows of where a document's id has been: new to it, at this path already, or
 * at a path it was moved or renamed from, all of which keep their secrets; or shared with another
 * file still on disk, which the user is asked about before the secrets are used.
 */
export type ApiDocumentClaim =
  | {
      /**
       * Discriminates an id at a path main knows, or one it may take over.
       */
      readonly status: 'new' | 'known' | 'moved';
    }
  | {
      /**
       * Discriminates an id another file on disk has too.
       */
      readonly status: 'shared';

      /**
       * Gets the other file's name, to say which file the secrets are shared with.
       */
      readonly otherName: string;
    };
