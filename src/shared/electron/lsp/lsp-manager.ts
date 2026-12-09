import { BrowserWindow, ipcMain, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { statSync } from 'node:fs';
import { logger } from '../logger';
import { answerConfiguration } from './lsp-server-settings';
import { LspAttachDebuggerForwarder } from './lsp-attach-debugger';
import { LANGUAGE_STATUS_METHOD, LspServerStatus, serverStatusOf } from './lsp-language-status';
import { LspIndentationForwarder, LspIndentationSections } from './lsp-indentation';
import { LspShowMessageForwarder } from './lsp-show-message';
import { toShowDocumentRequest } from './lsp-show-document';
import { LspOpenDocuments } from './lsp-open-documents';
import { LspDiagnosticsCoalescer } from './lsp-diagnostics-coalescer';
import { WorkspaceDiagnosticsPull, WorkspaceDocumentReport } from './lsp-workspace-diagnostics';
import { ProjectDiagnosticsCheck } from './lsp-project-diagnostics';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createMessageConnection,
  MessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-jsonrpc/node';
import type { InitializeParams, InitializeResult } from 'vscode-languageserver-protocol';
import {
  LSP_BRACE_STYLES,
  LspBraceStyle,
  LspChannel,
  LspExit,
  LspGeneratedViewResult,
  LspMessage,
  LspServerSummary,
  LspShowDocumentRequest,
  LspStartRequest,
  LspStartResult,
  PUBLISH_DIAGNOSTICS_METHOD,
  REFRESH_WORKSPACE_DIAGNOSTICS_METHOD,
  WORKSPACE_DIAGNOSTICS_METHOD,
} from '@shared/api/lsp-channels';
import { pidJournal } from '../pid-journal';
import { detachedSpawnOptions, killProcessTree } from '../process-tree';
import { WorkspaceContext } from '../workspace-context';
import {
  LspResolution,
  LspServerRegistry,
  LspServerSpec,
  LspSettingsChange,
} from './lsp-server-registry';
import { FileEvent, LspFileWatcher } from './lsp-file-watcher';
import { SolutionReopener } from './lsp-solution-reopen';
import type { LspPostInitialize } from './language-server-descriptor';
import {
  createsCompilationDatabase,
  hasCompilationDatabase,
  readsCompilationDatabase,
} from './lsp-compilation-database';
import {
  generatedViewRequest,
  renderGeneratedView,
  writeGeneratedView,
} from './lsp-generated-views';
import { LspServerTail } from './lsp-server-tail';
import { launchFor, RunToken, RunTokens } from '../process/launch';
import { ApplyEditResult, LspApplyEditForwarder } from './lsp-apply-edit';
import { clientCapabilities } from './lsp-client-capabilities';
import { WatchModes } from '../watching/watch-modes';

/**
 * The reason a server start is held for a folder the user has not trusted.
 */
const UNTRUSTED_ERROR: string = 'This folder is not trusted, so no language server runs in it.';

/**
 * Specifies how long, in milliseconds, to wait for a server's `initialize` response before giving up
 * and tearing the session down. Heavy servers (jdtls warming a JVM, Roslyn restoring a solution on a
 * cold start) can legitimately take well over twenty seconds, so this errs long: a slow-but-alive
 * server that gets torn down mid-handshake would otherwise be re-spawned only to time out again.
 */
const INITIALIZE_TIMEOUT_MS: number = 60000;

/**
 * Specifies how long, in milliseconds, to wait for a server's `shutdown` response when a session is
 * stopped. Deliberately much shorter than the initialize timeout: a stop happens because the user
 * closed a tab or workspace, and a server busy loading a large solution may not answer until the load
 * finishes — the session must not keep burning CPU for up to a minute after its consumer is gone. The
 * kill that follows escalates to SIGKILL on its own grace period.
 */
const SHUTDOWN_TIMEOUT_MS: number = 3000;

/**
 * Names the notification a server sends once it has loaded the workspace (Roslyn's), which a window
 * attaching later is told again.
 */
const PROJECT_INITIALIZATION_COMPLETE: string = 'workspace/projectInitializationComplete';

/**
 * Names the notification rust-analyzer says how it is with (#1210), which a window attaching later is
 * told again, since the server says it only when it changes.
 */
const SERVER_STATUS: string = 'experimental/serverStatus';

/**
 * Names the notification typescript-language-server says which TypeScript it runs with (#1207), once,
 * as it starts, so a window attaching later is told it again.
 */
const TYPESCRIPT_VERSION: string = '$/typescriptVersion';

/**
 * The server notifications forwarded to the renderer — exactly the set the renderer's client
 * handles. Everything else (progress, telemetry, server-specific chatter) is dropped here, before it
 * costs an IPC hop.
 */
const FORWARDED_NOTIFICATIONS: ReadonlySet<string> = new Set<string>([
  // Work-done progress is what a loading server says about itself; it is forwarded so a long start
  // shows what is loading rather than an inert spinner. (Telemetry and log chatter stay dropped.)
  '$/progress',
  'textDocument/publishDiagnostics',
  'workspace/projectInitializationComplete',
  'experimental/serverStatus',
  // Which TypeScript typescript-language-server runs with (#1207), for its status row.
  '$/typescriptVersion',
  'workspace/semanticTokens/refresh',
  'window/logMessage',
  'window/showMessage',
  // Roslyn's own "show this to the user" (a project that failed to load or restore, #1134), which it
  // sends in place of `window/showMessage`.
  'window/_roslyn_showToast',
  // clangd's word on what it is doing with a file (#1213), which it sends once told to at start-up.
  'textDocument/clangd.fileStatus',
  // clangd's word on which lines of a file the preprocessor leaves out (#1213), for the editor to fade.
  'textDocument/inactiveRegions',
  // Sent on from the server's request of the same name, for the editors to ask for hints again.
  'workspace/inlayHint/refresh',
  // Sent on from the server's request of the same name, for the editors to ask for lenses again.
  'workspace/codeLens/refresh',
  // Sent on from the server's request of the same name, for the open documents to be pulled again.
  'workspace/diagnostic/refresh',
]);

/**
 * Holds a running language-server session: its message connection, child process, and workspace root.
 */
interface LspSession {
  /**
   * Holds the JSON-RPC connection to the server over its standard streams.
   */
  readonly connection: MessageConnection;

  /**
   * Holds the spawned server process.
   */
  readonly child: ChildProcessWithoutNullStreams;

  /**
   * Holds the absolute workspace root the server is rooted at.
   */
  readonly rootPath: string;

  /**
   * Holds the request the session was started from, so a restart can respawn it exactly.
   */
  readonly request: LspStartRequest;

  /**
   * Holds the watcher that tells the server about files changing under its root.
   */
  readonly watcher: LspFileWatcher;

  /**
   * Holds how many renderer clients are using this session, per renderer. Several surfaces can open
   * the same root (two tabs on one folder, a docked and a standalone editor, a pop-out window): each
   * Start increments its sender's count, each Stop decrements it, and the server is only torn down
   * when every count reaches zero — one surface closing must not kill the server another is still
   * using. Keyed by the renderer so that (a) the server's notifications reach every window that
   * holds the session, not only the main one, and (b) a window destroyed without stopping its
   * sessions (a crash, a force-close) releases them rather than pinning the server forever.
   */
  readonly clients: Map<WebContents, number>;

  /**
   * Holds the last few things the server said about itself (stderr, logged errors and warnings), so
   * an exit it chose can be explained in the log and to the user.
   */
  readonly tail: LspServerTail;

  /**
   * Holds the outcome of the session's initialize handshake, shared with every client that starts
   * the same session — a deduplicated Start must receive the real capabilities, not a bare success
   * (a client without capabilities silently loses pull diagnostics and semantic tokens).
   */
  ready: Promise<LspStartResult>;

  /**
   * Holds whether the server process ended without being asked to, so a handshake it abandons can
   * be reported as the server stopping rather than as the connection's own wording.
   */
  exited?: boolean;

  /**
   * Holds the pull that keeps the server's diagnostics for the whole workspace flowing (#1144), or
   * null for a server that does not serve them.
   */
  workspaceDiagnostics: WorkspaceDiagnosticsPull | null;

  /**
   * Holds the check that has the server report every file of the projects its open documents are in
   * (#1207), or null for a server that is not asked.
   */
  projectDiagnostics: ProjectDiagnosticsCheck | null;

  /**
   * Holds whether the server has said it finished loading the workspace
   * (`workspace/projectInitializationComplete`), which a window attaching later is told, since the
   * server says it only once.
   */
  loaded: boolean;

  /**
   * Holds what the server last said of how it is (`experimental/serverStatus`), or undefined for a
   * server that has said nothing.
   */
  serverStatus?: unknown;

  /**
   * Holds which TypeScript the server said it runs with (`$/typescriptVersion`, #1207), or undefined
   * for a server that has said nothing of it.
   */
  typescriptVersion?: unknown;

  /**
   * Holds whether jdtls has said it is ready (`language/status`, #1208), after which its saying it is
   * starting is not a new load.
   */
  serviceReady?: boolean;

  /**
   * Holds whether a workspace diagnostics pull has run to its end since the server loaded the
   * workspace (#1182): the workspace has been analysed, which a window attaching later is told.
   */
  analysed: boolean;

  /**
   * Holds which windows hold each document open on the server (#1190), so the server never hears a
   * document opened twice — Roslyn aborts on that — nor closed while another window still has it.
   */
  readonly openDocuments: LspOpenDocuments<WebContents>;
}

/**
 * Manages language-server sessions for the renderer. The main process owns each server's lifecycle:
 * it resolves the executable from a registry (never from the renderer), spawns it, runs the LSP
 * `initialize`/`initialized` handshake, answers the server-to-client requests a server needs to
 * proceed, and forwards diagnostics and other notifications to the renderer. The renderer drives
 * document synchronisation and language features by forwarding LSP notifications and requests. One
 * instance is owned by the main process.
 */
export class LspManager {
  /**
   * Holds the function used to resolve the window that server notifications are sent to.
   */
  private readonly windowGetter: () => BrowserWindow | null;

  /**
   * Holds the open-workspace tracker used to confine sessions to opened roots.
   */
  private readonly workspaceContext: WorkspaceContext;

  /**
   * Holds the registry that resolves a server identifier into a spawn specification.
   */
  private readonly registry: LspServerRegistry;

  /**
   * Issues the run tokens every server start needs (#1504): one only for a folder the user trusts.
   */
  private readonly tokens: RunTokens;

  /**
   * Holds the running sessions, keyed by session identifier.
   */
  private readonly sessions: Map<string, LspSession> = new Map<string, LspSession>();

  /**
   * Holds the diagnostics on their way to the renderer, limiting how fast they cross.
   */
  private readonly diagnostics: LspDiagnosticsCoalescer = new LspDiagnosticsCoalescer(
    (sessionId: string, method: string, params: unknown): void =>
      this.notifyRenderer(sessionId, method, params),
  );

  /**
   * Counts the times every session has been disposed, so a launch that was still resolving its server
   * when that happened can tell, and spawn nothing. A count rather than a flag: the renderer crashing
   * disposes everything too, and the renderer that replaces it starts its servers again.
   */
  private disposals: number = 0;

  /**
   * Holds the forwarder that hands a server's `workspace/applyEdit` to the renderer (#1015).
   */
  private readonly applyEdits: LspApplyEditForwarder;

  /**
   * Holds the forwarder that asks the renderer to attach the debugger to a process a server started
   * (#1150).
   */
  private readonly attaches: LspAttachDebuggerForwarder;

  /**
   * Holds the forwarder that puts a server's questions to the user (#1154).
   */
  private readonly questions: LspShowMessageForwarder;

  /**
   * Holds the forwarder that asks the renderer how a document is indented (#1208).
   */
  private readonly indentation: LspIndentationForwarder;

  /**
   * Holds the policy deciding which sessions' roots are polled rather than watched natively (#1254).
   */
  private readonly watchModes: WatchModes;

  /**
   * Initializes a new instance of the {@link LspManager} class.
   * @param windowGetter A function that returns the window server notifications are sent to.
   * @param workspaceContext The open-workspace tracker used to confine sessions to opened roots.
   * @param registry The registry that resolves server identifiers into spawn specifications.
   * @param tokens Issues the run tokens a server start needs: none starts in an untrusted folder.
   * @param applyEdits The forwarder that hands a server's edits to the renderer.
   * @param attaches The forwarder that asks the renderer to attach the debugger (#1150).
   * @param questions The forwarder that puts a server's questions to the user (#1154).
   * @param indentation The forwarder that asks the renderer how a document is indented (#1208).
   * @param watchModes Decides which roots are polled (#1254); none by default.
   */
  public constructor(
    windowGetter: () => BrowserWindow | null,
    workspaceContext: WorkspaceContext,
    registry: LspServerRegistry,
    tokens: RunTokens,
    applyEdits: LspApplyEditForwarder = new LspApplyEditForwarder(),
    attaches: LspAttachDebuggerForwarder = new LspAttachDebuggerForwarder(),
    questions: LspShowMessageForwarder = new LspShowMessageForwarder(),
    indentation: LspIndentationForwarder = new LspIndentationForwarder(),
    watchModes: WatchModes = new WatchModes(),
  ) {
    this.windowGetter = windowGetter;
    this.workspaceContext = workspaceContext;
    this.registry = registry;
    this.tokens = tokens;
    this.applyEdits = applyEdits;
    this.attaches = attaches;
    this.questions = questions;
    this.indentation = indentation;
    this.watchModes = watchModes;
  }

  /**
   * Registers the language-server IPC handlers.
   */
  public register(): void {
    ipcMain.handle(
      LspChannel.Start,
      (event: IpcMainInvokeEvent, request: unknown): Promise<LspStartResult> =>
        this.start(request, event.sender),
    );
    ipcMain.handle(LspChannel.Stop, (event: IpcMainInvokeEvent, id: unknown): Promise<void> =>
      typeof id === 'string' ? this.stop(id, event.sender) : Promise.resolve(),
    );
    ipcMain.handle(
      LspChannel.Restart,
      (_event: IpcMainInvokeEvent, id: unknown, braceStyle?: unknown): Promise<LspStartResult> =>
        typeof id === 'string' && (braceStyle === undefined || isBraceStyle(braceStyle))
          ? this.restart(id, braceStyle)
          : Promise.resolve({ success: false, error: 'Invalid restart request' }),
    );
    ipcMain.handle(
      LspChannel.Request,
      (
        _event: IpcMainInvokeEvent,
        id: unknown,
        method: unknown,
        params: unknown,
      ): Promise<unknown> => this.request(id, method, params),
    );
    ipcMain.handle(
      LspChannel.GeneratedView,
      (
        _event: IpcMainInvokeEvent,
        id: unknown,
        kind: unknown,
        params: unknown,
      ): Promise<LspGeneratedViewResult> => this.generatedView(id, kind, params),
    );
    ipcMain.on(
      LspChannel.Notify,
      (event: IpcMainEvent, id: unknown, method: unknown, params: unknown): void =>
        this.notify(id, method, params, event.sender),
    );
    ipcMain.handle(LspChannel.GetCatalogue, (): readonly LspServerSummary[] =>
      this.registry.catalogue(),
    );
    // A server reads its declared settings whenever it is told they changed, so a change reaches a
    // running server at once rather than on its next start (#1143) — or restarts it, for a setting it
    // reads only when it starts (#1204).
    this.registry.onConfigurationChange((changes: readonly LspSettingsChange[]): void =>
      this.announceConfigurationChange(changes),
    );
    this.applyEdits.register();
    this.attaches.register();
    this.questions.register();
    this.indentation.register();
    logger.info('LspManager', 'Registered language-server IPC handlers');
  }

  /**
   * Starts the pull of a server's diagnostics for the whole workspace (#1144), when it serves them:
   * it says so in its capabilities, or its descriptor does (Roslyn answers `workspace/diagnostic`
   * while advertising `workspaceDiagnostics: false` to a client without dynamic registration). Each
   * batch of reports goes to the session's renderers.
   * @param sessionId The session.
   * @param session The session's state.
   * @param result The server's initialize result.
   */
  private startWorkspaceDiagnostics(
    sessionId: string,
    session: LspSession,
    result: InitializeResult,
  ): void {
    const provider: unknown = result.capabilities.diagnosticProvider;
    const advertised: boolean =
      (provider as { workspaceDiagnostics?: unknown } | undefined)?.workspaceDiagnostics === true;
    if (!advertised && !this.registry.servesWorkspaceDiagnostics(session.request.serverId)) {
      return;
    }
    session.workspaceDiagnostics = new WorkspaceDiagnosticsPull(
      session.connection,
      (reports: readonly WorkspaceDocumentReport[], reset?: boolean, complete?: boolean): void => {
        if (reset === true) {
          session.analysed = false;
        }
        // A pull that runs to its end once the server has loaded the workspace has reported all of it.
        if (complete === true && session.loaded) {
          session.analysed = true;
        }
        this.diagnostics.report(sessionId, reports, reset, complete);
      },
      sessionId,
    );
    session.workspaceDiagnostics.start();
    logger.info('LspManager', `Pulling workspace diagnostics for session ${sessionId}`);
  }

  /**
   * Tells a session's workspace diagnostics pull which paths changed on disk, so it drops what it
   * holds for files that have gone (#1760). Every path the watcher saw goes, not only those matching
   * the server's own watch patterns: which files' errors Studio shows is Studio's bookkeeping, and a
   * server that watches only its project files still reported on the files it compiled.
   * @param sessionId The session.
   * @param child The server process whose watcher saw the change: a late flush from a server since
   * restarted under the same id is not the new server's business.
   * @param relativePaths The changed paths, relative to the session's root.
   */
  private forgetVanished(
    sessionId: string,
    child: ChildProcessWithoutNullStreams,
    relativePaths: readonly string[],
  ): void {
    const session: LspSession | undefined = this.sessions.get(sessionId);
    if (session?.child !== child) {
      return;
    }
    session.workspaceDiagnostics?.pathsChanged(
      relativePaths.map((relative: string): string => path.join(session.rootPath, relative)),
    );
  }

  /**
   * Starts the check that has a server report every file of the projects its open documents are in
   * (#1207), for a server whose descriptor asks for it.
   * @param sessionId The session.
   * @param session The session's state.
   */
  private startProjectDiagnostics(sessionId: string, session: LspSession): void {
    if (this.registry.projectDiagnosticsOf(session.request.serverId) !== 'tsserver') {
      return;
    }
    session.projectDiagnostics = new ProjectDiagnosticsCheck(
      session.connection,
      (): readonly string[] => session.openDocuments.uris(),
      sessionId,
    );
    // Documents opened before the handshake finished were opened on the server all the same.
    session.projectDiagnostics.schedule();
  }

  /**
   * Tells each running session of the given servers that its configuration changed (#1143): pushed
   * the settings, for a server that is pushed them, or told to ask for them again through
   * `workspace/configuration` (#1204). A server that reads a changed setting only when it starts is
   * restarted instead, which is the only way it hears of it.
   * @param changes The servers whose settings changed.
   */
  private announceConfigurationChange(changes: readonly LspSettingsChange[]): void {
    for (const [id, session] of [...this.sessions]) {
      const change: LspSettingsChange | undefined = changes.find(
        (candidate: LspSettingsChange): boolean => candidate.serverId === session.request.serverId,
      );
      if (change === undefined) {
        continue;
      }
      if (change.restart) {
        logger.info('LspManager', `Settings changed that ${id} reads at start-up; restarting it`);
        void this.restart(id);
        continue;
      }
      const pushed: Record<string, unknown> | undefined = this.registry.pushedSettingsOf(
        change.serverId,
        session.rootPath,
      );
      // A bare announcement is `{ settings: null }`, which only a server that asks again can use: the
      // JSON server never asks, reads the settings it is sent, and throws on null (#1219).
      if (pushed === undefined && !this.registry.pullsSettings(change.serverId)) {
        logger.debug('LspManager', `Settings changed; ${id} neither asks for nor is pushed them`);
        continue;
      }
      logger.info(
        'LspManager',
        pushed === undefined
          ? `Settings changed; telling session ${id} to read them again`
          : `Settings changed; pushing them to session ${id}`,
      );
      this.tell(session.connection, 'workspace/didChangeConfiguration', {
        settings: pushed ?? null,
      });
      // A setting may change what the server reports at all (its analysis scope): start the
      // workspace diagnostics over rather than keep what it no longer mentions (#1144).
      session.workspaceDiagnostics?.reset();
      // A server that is pushed its settings rarely says its lenses and hints went stale with them
      // (typescript-language-server does not), so the editors are told to ask again.
      if (pushed !== undefined) {
        this.forwardNotification(id, 'workspace/codeLens/refresh', undefined);
        this.forwardNotification(id, 'workspace/inlayHint/refresh', undefined);
      }
    }
  }

  /**
   * Disposes every running session. Called on application shutdown.
   */
  public disposeAll(): void {
    logger.info('LspManager', `Disposing all LSP sessions (${this.sessions.size})`);
    this.disposals += 1;
    this.applyEdits.dispose();
    this.attaches.dispose();
    this.questions.dispose();
    this.indentation.dispose();
    for (const id of [...this.sessions.keys()]) {
      this.tearDown(id);
    }
  }

  /**
   * Starts a session: validates the request, resolves and spawns the server, and runs the
   * `initialize`/`initialized` handshake.
   * @param request The start request from the renderer.
   * @param sender The renderer that asked, which the session's notifications are then delivered to.
   * @returns Returns the start outcome, including server capabilities on success.
   */
  private async start(request: unknown, sender: WebContents): Promise<LspStartResult> {
    const parsed: LspStartRequest | null = this.parseStartRequest(request);
    if (parsed === null) {
      logger.warn('LspManager', 'Rejected an invalid LSP start request');
      return { success: false, error: 'Invalid start request' };
    }
    logger.trace(
      'LspManager',
      `Start requested for session ${parsed.sessionId} (${parsed.serverId})`,
    );
    const existing: LspSession | undefined = this.sessions.get(parsed.sessionId);
    if (existing !== undefined) {
      this.attach(existing, parsed.sessionId, sender);
      logger.debug(
        'LspManager',
        `Reusing LSP session ${parsed.sessionId} (refCount now ${this.refCount(existing)})`,
      );
      const result: LspStartResult = await existing.ready;
      if (result.success) {
        this.catchUp(parsed.sessionId, existing, sender);
      }
      return result;
    }
    return this.launch(parsed, sender);
  }

  /**
   * Restarts a running session in place: the server is torn down whatever its reference count, a
   * fresh one is spawned under the same session id, and every renderer that held the old session is
   * told (through an exit flagged `restarted`) so it re-opens its documents against the new server.
   * Holders re-attach themselves as they re-open, so the new session starts with no references and
   * the counts come back exactly as each client re-syncs.
   *
   * A restart used to be the renderer's own Stop followed by Start. Stop only decrements a reference
   * count, so with the session shared by another surface the old process survived and the "restarted"
   * client silently reattached to it — the spinner and the cleared crash counters were theatre.
   * @param id The session identifier.
   * @param braceStyle The brace style to start the new server with, when the user's setting for the
   * session's language changed (#1177); undefined keeps the one it was started with.
   * @returns Returns the new session's start outcome, or a failure when no such session is running.
   */
  private async restart(id: string, braceStyle?: LspBraceStyle): Promise<LspStartResult> {
    const session: LspSession | undefined = this.sessions.get(id);
    if (session === undefined) {
      return { success: false, error: 'No such session' };
    }
    logger.info('LspManager', `Restarting LSP session ${id} on request`);
    const holders: WebContents[] = [...session.clients.keys()];
    await this.shutDown(id, session);
    const request: LspStartRequest =
      braceStyle === undefined ? session.request : { ...session.request, braceStyle };
    const ready: Promise<LspStartResult> = this.launch(request, null);
    const exit: LspExit = { sessionId: id, code: null, signal: null, restarted: true };
    for (const contents of holders) {
      if (!contents.isDestroyed()) {
        contents.send(LspChannel.ServerExit, exit);
      }
    }
    return ready;
  }

  /**
   * Spawns a server for a validated start request, runs its handshake, and records the session.
   * @param parsed The validated start request.
   * @param sender The renderer to attach as the session's first holder, or null to attach none (a
   * restart, whose holders re-attach as they re-open their documents).
   * @returns Returns the start outcome, including server capabilities on success.
   */
  private async launch(
    parsed: LspStartRequest,
    sender: WebContents | null,
  ): Promise<LspStartResult> {
    if (!this.isAllowedRoot(parsed)) {
      logger.warn('LspManager', `LSP start denied for non-open root ${parsed.rootPath}`);
      return { success: false, error: 'Workspace root is not open' };
    }
    // ⛔ A language server reads the folder's own configuration and, for many, runs its code: build
    // scripts, project imports, interpreters. None starts in a folder the user has not trusted, and the
    // check comes before resolving, so an untrusted folder does not even download one (#1504).
    const token: RunToken | null = this.tokens.issue(parsed.rootPath);
    if (token === null) {
      logger.info('LspManager', `LSP start held for untrusted root ${parsed.rootPath}`);
      return { success: false, error: UNTRUSTED_ERROR, untrusted: true };
    }
    const disposals: number = this.disposals;
    const resolution: LspResolution = await this.registry.resolve(
      parsed.serverId,
      parsed.rootPath,
      parsed.braceStyle,
    );
    // Resolving can take minutes (a first install downloads the server), and the world moves on
    // meanwhile. A process spawned for a session someone else has since started would replace it in
    // the map, leaving a server nothing can ever stop; one spawned after a dispose outlives Studio.
    if (disposals !== this.disposals) {
      return { success: false, error: 'Language servers were shut down' };
    }
    const running: LspSession | undefined = this.sessions.get(parsed.sessionId);
    if (running !== undefined) {
      if (sender !== null) {
        this.attach(running, parsed.sessionId, sender);
      }
      return running.ready;
    }
    const spec: LspServerSpec | null = resolution.spec;
    if (spec === null) {
      logger.warn(
        'LspManager',
        `Server ${parsed.serverId} unavailable: ${resolution.error ?? 'unknown server'}`,
      );
      return {
        success: false,
        error: resolution.error ?? `Unknown or unavailable server: ${parsed.serverId}`,
      };
    }
    logger.debug(
      'LspManager',
      `Resolved ${parsed.serverId} to spawn ${spec.command} ${spec.args.join(' ')}`,
    );

    let child: ChildProcessWithoutNullStreams;
    try {
      // Own process group, so tearing down reaches the server's children too (Roslyn's MSBuild
      // BuildHost workers, jdtls's forked JVMs) — not just the server itself.
      child = launchFor(token).spawn(spec.command, [...spec.args], {
        cwd: parsed.rootPath,
        env: { ...process.env, ...spec.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        ...detachedSpawnOptions(),
      });
    } catch (error: unknown) {
      logger.error('LspManager', `Failed to spawn LSP server ${spec.command}`, error);
      return { success: false, error: error instanceof Error ? error.message : 'Spawn failed' };
    }
    // A program that cannot be run does not throw: `spawn` returns a child with no pid and emits
    // `error` on the next tick, which with no listener is an uncaught exception in the main process.
    if (child.pid === undefined) {
      const failure: Error = await new Promise<Error>((resolve: (error: Error) => void): void => {
        child.once('error', resolve);
      });
      logger.warn('LspManager', `Failed to spawn LSP server ${spec.command}`, failure);
      return { success: false, error: failure.message };
    }
    child.on('error', (error: Error): void => {
      logger.warn('LspManager', `LSP server ${spec.command} reported an error`, error);
    });
    pidJournal()?.register(child.pid, 'lsp', spec.command);
    logger.info('LspManager', `Started LSP server ${spec.command} (pid ${child.pid})`);
    // Reading stderr keeps the pipe drained so a chatty server cannot stall on it, and keeps its
    // last lines for when the server exits: a server that dies over a protocol error says why there
    // (or over `window/logMessage`) and nowhere else. Draining it to nowhere left every such exit a
    // bare "code=0".
    const tail: LspServerTail = new LspServerTail();
    child.stderr.on('data', (chunk: Buffer | string): void => tail.stderr(chunk.toString()));

    const connection: MessageConnection = createMessageConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin),
    );
    connection.onNotification((method: string, params: unknown): void => {
      if (method === 'window/logMessage') {
        tail.logMessage(params);
      }
      this.forwardNotification(parsed.sessionId, method, params);
    });
    // The connection keeps `$/progress` to itself — it never reaches the handler above — and hands on
    // only the progress no request of its own is waiting for. A workspace diagnostics pull's partial
    // results go to the pull (#1144); the rest is the server's own progress, for its status row.
    connection.onUnhandledProgress((progress: { token: unknown; value: unknown }): void => {
      const pull: WorkspaceDiagnosticsPull | null | undefined = this.sessions.get(
        parsed.sessionId,
      )?.workspaceDiagnostics;
      if (pull?.owns(progress.token) === true) {
        pull.partial(progress.value);
        return;
      }
      this.forwardNotification(parsed.sessionId, '$/progress', progress);
    });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null): void =>
      this.handleExit(parsed.sessionId, child, code, signal),
    );
    connection.listen();

    // The server learns about files changing under its root — a dependency install, a branch
    // switch, a file another tool wrote — through `workspace/didChangeWatchedFiles`. Without it a
    // server's picture of the workspace is a snapshot from spawn time: a package that landed a
    // minute later stays "missing" until the server is restarted.
    // One exception is restarted after all (#1213): clangd does not take up a compilation database that
    // first appears once it is running, so the CMake configure that writes one restarts it, once.
    let awaitingDatabase: boolean =
      readsCompilationDatabase(parsed.serverId) && !hasCompilationDatabase(parsed.rootPath);
    // And Roslyn does not watch its solution: a project added to it, removed or renamed is loaded
    // only once the solution is opened again.
    const solution: SolutionReopener = new SolutionReopener(spec.postInitialize);
    const watcher: LspFileWatcher = new LspFileWatcher(
      parsed.rootPath,
      (events: readonly FileEvent[]): void => {
        if (this.sessions.get(parsed.sessionId)?.child === child) {
          logger.trace(
            'LspManager',
            `Told ${parsed.sessionId} about ${events.length} file change(s) on disk`,
          );
          this.tell(connection, 'workspace/didChangeWatchedFiles', { changes: events });
          if (awaitingDatabase && createsCompilationDatabase(events)) {
            awaitingDatabase = false;
            logger.info(
              'LspManager',
              `A compilation database appeared under ${parsed.rootPath}; restarting ${parsed.sessionId}`,
            );
            void this.restart(parsed.sessionId);
          }
        }
      },
      (relativePaths: readonly string[]): void => {
        this.forgetVanished(parsed.sessionId, child, relativePaths);
        const reopen: readonly LspPostInitialize[] = solution.reopenFor(
          parsed.rootPath,
          relativePaths,
        );
        if (reopen.length > 0 && this.sessions.get(parsed.sessionId)?.child === child) {
          logger.info('LspManager', `The solution changed; ${parsed.sessionId} opens it again`);
          for (const message of reopen) {
            this.tell(connection, message.method, message.params);
          }
        }
      },
      this.watchModes,
    );
    const session: LspSession = {
      connection,
      child,
      rootPath: parsed.rootPath,
      request: parsed,
      watcher,
      clients: new Map<WebContents, number>(),
      tail,
      ready: Promise.resolve({ success: false, error: 'Initialize pending' }),
      workspaceDiagnostics: null,
      projectDiagnostics: null,
      loaded: false,
      analysed: false,
      openDocuments: new LspOpenDocuments<WebContents>(),
    };
    this.answerServerRequests(connection, parsed.sessionId, session);
    this.sessions.set(parsed.sessionId, session);
    if (sender !== null) {
      this.attach(session, parsed.sessionId, sender);
    }

    // The handshake outcome (capabilities included) is retained on the session, so a concurrent or
    // later Start for the same session shares the real result instead of a capability-less success.
    session.ready = this.initialize(
      connection,
      parsed.rootPath,
      spec,
      this.registry.pushedSettingsOf(parsed.serverId, parsed.rootPath),
      parsed.serverId,
    )
      .then((result: InitializeResult): LspStartResult => {
        this.startWorkspaceDiagnostics(parsed.sessionId, session, result);
        this.startProjectDiagnostics(parsed.sessionId, session);
        return {
          success: true,
          serverInfo: result.serverInfo,
          capabilities: result.capabilities,
          ...(session.workspaceDiagnostics === null ? {} : { pullsWorkspaceDiagnostics: true }),
        };
      })
      .catch((error: unknown): LspStartResult => {
        // The original error stays in the log whatever the user is told.
        logger.warn('LspManager', `LSP server ${spec.command} failed to initialize`, error);
        this.tearDown(parsed.sessionId);
        const message: string = error instanceof Error ? error.message : 'Initialize failed';
        if (session.exited !== true) {
          return { success: false, error: message };
        }
        // The server died mid-handshake: its exit disposed the connection, which rejects the pending
        // `initialize` with JSON-RPC's own "connection got disposed". That is the same crash a running
        // server has, so the renderer says it in the same words, with the server's last words.
        const reason: string | null = session.tail.summary();
        return {
          success: false,
          error: message,
          exited: true,
          ...(reason === null ? {} : { reason }),
        };
      });
    return session.ready;
  }

  /**
   * Runs the `initialize` request (bounded by a timeout) followed by the `initialized` notification.
   * @param connection The server connection.
   * @param rootPath The absolute workspace root.
   * @param spec The server specification, supplying initialization options.
   * @param pushed The settings to push once the server has started (#1204), or undefined for a
   * server that is not pushed them.
   * @param serverId The server, as what a server is told can depend on which it is.
   * @returns Returns the server's initialize result.
   */
  private async initialize(
    connection: MessageConnection,
    rootPath: string,
    spec: LspServerSpec,
    pushed?: Record<string, unknown>,
    serverId?: string,
  ): Promise<InitializeResult> {
    const rootUri: string = pathToFileURL(rootPath).href;
    const params: InitializeParams = {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: rootPath }],
      initializationOptions: spec.initializationOptions,
      capabilities: clientCapabilities(serverId),
    };
    logger.trace('LspManager', `Sending initialize handshake for root ${rootPath}`);
    const result: InitializeResult = await this.withTimeout<InitializeResult>(
      connection.sendRequest('initialize', params),
      INITIALIZE_TIMEOUT_MS,
    );
    logger.debug('LspManager', `Initialize complete: ${result.serverInfo?.name ?? 'server'}`);
    this.tell(connection, 'initialized', {});
    // A server that never asks for its settings hears of them only when it is sent them, as VS Code
    // does at once (#1204): until then typescript-language-server runs with none.
    if (pushed !== undefined) {
      this.tell(connection, 'workspace/didChangeConfiguration', { settings: pushed });
    }
    // A server that does not load a workspace from `rootUri` alone (such as the Roslyn C# server) is
    // told which solution or project to open here, once the handshake has completed.
    for (const message of spec.postInitialize ?? []) {
      this.tell(connection, message.method, message.params);
    }
    return result;
  }

  /**
   * Sends an LSP request to a session's server and awaits its response.
   * @param id The session identifier.
   * @param method The LSP method name.
   * @param params The method parameters.
   * @returns Returns the server's result, or rejects when the session or arguments are invalid or the
   * server reports an error.
   */
  private request(id: unknown, method: unknown, params: unknown): Promise<unknown> {
    if (typeof id !== 'string' || typeof method !== 'string' || method.length === 0) {
      return Promise.reject(new Error('Invalid request'));
    }
    const session: LspSession | undefined = this.sessions.get(id);
    if (session === undefined) {
      return Promise.reject(new Error('No such session'));
    }
    logger.trace('LspManager', `Forwarding LSP request ${method} to session ${id}`);
    return session.connection.sendRequest(method, params);
  }

  /**
   * Asks a session's server for a view of the code (#1210, #1213) — a macro's expansion, the HIR or
   * MIR of a function, the syntax tree at a place, the server's memory — and writes it where the editor
   * opens it read-only. The renderer names only the kind and the place: the request, the file's name
   * and its folder are this side's.
   * @param id The session identifier.
   * @param kind The kind of view, untrusted.
   * @param params The place, untrusted.
   * @returns Returns where the view was written, or why there is none.
   */
  private async generatedView(
    id: unknown,
    kind: unknown,
    params: unknown,
  ): Promise<LspGeneratedViewResult> {
    const session: LspSession | undefined =
      typeof id === 'string' ? this.sessions.get(id) : undefined;
    const request: ReturnType<typeof generatedViewRequest> = generatedViewRequest(kind, params);
    if (session === undefined || request === null) {
      return { error: 'Invalid view request' };
    }
    let result: unknown;
    try {
      result = await session.connection.sendRequest(request.method, request.params);
    } catch (error: unknown) {
      logger.debug('LspManager', `${request.method} failed for ${String(id)}`, error);
      return { error: error instanceof Error ? error.message : 'The server could not answer' };
    }
    const view: { readonly name: string; readonly text: string } | null = renderGeneratedView(
      request.kind,
      result,
      request.where,
    );
    if (view === null) {
      return { error: 'Nothing to show here' };
    }
    try {
      return await writeGeneratedView(view);
    } catch (error: unknown) {
      logger.warn('LspManager', `Could not write the ${request.kind} view`, error);
      return { error: 'The view could not be written' };
    }
  }

  /**
   * Sends an LSP notification to a session's server. Does nothing when the session or arguments are
   * invalid.
   * @param id The session identifier.
   * @param method The LSP method name.
   * @param params The method parameters.
   * @param sender The renderer sending it, whose open documents are tracked (#1190); undefined for
   * a notification of the main process's own.
   */
  private notify(id: unknown, method: unknown, params: unknown, sender?: WebContents): void {
    if (typeof id !== 'string' || typeof method !== 'string' || method.length === 0) {
      return;
    }
    const session: LspSession | undefined = this.sessions.get(id);
    if (session === undefined) {
      return;
    }
    if (method === REFRESH_WORKSPACE_DIAGNOSTICS_METHOD) {
      const closed: unknown = (params as { uri?: unknown } | null)?.uri;
      session.workspaceDiagnostics?.refresh(typeof closed === 'string' ? closed : undefined);
      return;
    }
    if (sender !== undefined && !this.trackOpenDocument(id, session, method, params, sender)) {
      return;
    }
    this.tell(session.connection, method, params);
    // A document opened can bring a project in; one saved can break a file of it that is not open; and
    // one closed has its diagnostics cleared by the server, which a check reports again.
    if (
      method === 'textDocument/didOpen' ||
      method === 'textDocument/didSave' ||
      method === 'textDocument/didClose'
    ) {
      session.projectDiagnostics?.schedule();
    }
  }

  /**
   * Sends a server a notification nothing waits on. Sending is not safe to leave alone: a connection
   * whose server closed its output throws, into an IPC listener, and a write to a server that has just
   * died rejects with EPIPE, with nothing to catch it. Either way the exit handling deals with the
   * server, so a notification that could not be delivered needs no more than a log line.
   * @param connection The server connection.
   * @param method The notification.
   * @param params Its parameters.
   */
  private tell(connection: MessageConnection, method: string, params?: unknown): void {
    try {
      connection.sendNotification(method, params).catch((error: unknown): void => {
        logger.debug('LspManager', `Could not deliver ${method}`, error);
      });
    } catch (error: unknown) {
      logger.debug('LspManager', `Could not deliver ${method}`, error);
    }
  }

  /**
   * Keeps the server's view of a session's open documents consistent with the windows holding them
   * (#1190): a document opened while the server already has it open — a window reloaded while its
   * session kept running, and opened its documents again — is closed on the server first, as Roslyn
   * aborts on a second `didOpen`; a document closed while another window still holds it stays open.
   * @param id The session identifier.
   * @param session The session.
   * @param method The notification.
   * @param params Its parameters.
   * @param sender The renderer sending it.
   * @returns Returns false when the notification is not to reach the server.
   */
  private trackOpenDocument(
    id: string,
    session: LspSession,
    method: string,
    params: unknown,
    sender: WebContents,
  ): boolean {
    if (method !== 'textDocument/didOpen' && method !== 'textDocument/didClose') {
      return true;
    }
    const uri: unknown = (params as { textDocument?: { uri?: unknown } } | null)?.textDocument?.uri;
    if (typeof uri !== 'string') {
      return true;
    }
    if (method === 'textDocument/didClose') {
      return session.openDocuments.close(uri, sender);
    }
    if (session.openDocuments.open(uri, sender)) {
      logger.debug('LspManager', `Re-opening ${uri} on session ${id}; the server had it open`);
      this.tell(session.connection, 'textDocument/didClose', { textDocument: { uri } });
    }
    return true;
  }

  /**
   * Attaches a renderer to a session (or counts one more reference from a renderer already attached),
   * and arranges for a renderer that is destroyed without stopping its sessions to release them.
   * @param session The session being attached to.
   * @param id The session identifier.
   * @param sender The renderer attaching.
   */
  private attach(session: LspSession, id: string, sender: WebContents): void {
    const count: number = session.clients.get(sender) ?? 0;
    session.clients.set(sender, count + 1);
    if (count === 0) {
      sender.once('destroyed', (): void => {
        const current: LspSession | undefined = this.sessions.get(id);
        if (current !== session || !current.clients.has(sender)) {
          return;
        }
        current.clients.delete(sender);
        logger.debug('LspManager', `A renderer holding session ${id} was destroyed`);
        // The documents only it held are closed on the server, for a session that carries on (#1190).
        for (const uri of current.openDocuments.release(sender)) {
          this.tell(current.connection, 'textDocument/didClose', {
            textDocument: { uri },
          });
        }
        if (this.refCount(current) === 0) {
          void this.shutDown(id, current);
        }
      });
    }
  }

  /**
   * Sums a session's references across every renderer attached to it.
   * @param session The session.
   * @returns Returns the total reference count.
   */
  private refCount(session: LspSession): number {
    let total: number = 0;
    for (const count of session.clients.values()) {
      total += count;
    }
    return total;
  }

  /**
   * Stops a session on behalf of one client: its renderer's reference count decrements, and only
   * when the last reference across every renderer is gone is the server asked to shut down and torn
   * down — other surfaces sharing the session keep their working server.
   * @param id The session identifier.
   * @param sender The renderer stopping.
   * @returns Returns a promise that resolves once the stop has been applied.
   */
  private async stop(id: string, sender: WebContents): Promise<void> {
    const session: LspSession | undefined = this.sessions.get(id);
    if (session === undefined) {
      return;
    }
    const count: number = session.clients.get(sender) ?? 0;
    if (count <= 1) {
      session.clients.delete(sender);
    } else {
      session.clients.set(sender, count - 1);
    }
    const remaining: number = this.refCount(session);
    if (remaining > 0) {
      logger.debug('LspManager', `Stop for session ${id} (refCount now ${remaining}); kept alive`);
      return;
    }
    await this.shutDown(id, session);
  }

  /**
   * Asks a session's server to shut down gracefully, then tears it down regardless.
   * @param id The session identifier.
   * @param session The session.
   * @returns Returns a promise that resolves once the session is gone.
   */
  private async shutDown(id: string, session: LspSession): Promise<void> {
    logger.debug('LspManager', `Last client stopped session ${id}; shutting server down`);
    try {
      await this.withTimeout(session.connection.sendRequest('shutdown'), SHUTDOWN_TIMEOUT_MS);
      this.tell(session.connection, 'exit');
    } catch (error: unknown) {
      // The server is being killed regardless; ignore a failed graceful shutdown.
      logger.debug('LspManager', `Graceful shutdown failed for session ${id}`, error);
    }
    // Two shutdowns of one session can overlap (a restart racing a stop); by the time the second gets
    // here its id may belong to the replacement, which is not this shutdown's to end.
    if (this.sessions.get(id) === session) {
      this.tearDown(id);
    }
  }

  /**
   * Handles a server process exiting: notifies the renderer and tears the session down. Only the
   * process the session currently owns counts: a torn-down server's exit lands asynchronously, and by
   * then a fresh server may be running under the same session id (a restart, or a stop followed by an
   * immediate start) — treating that late exit as the new session's would tear the new server down
   * and report a crash that never happened.
   * @param id The session identifier.
   * @param child The process that exited.
   * @param code The process exit code, or null when terminated by a signal.
   * @param signal The terminating signal, or null when exited normally.
   */
  private handleExit(
    id: string,
    child: ChildProcessWithoutNullStreams,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    const session: LspSession | undefined = this.sessions.get(id);
    if (session?.child !== child) {
      return;
    }
    // An exit the manager did not ask for is a failure whatever the code: a server that hits a
    // protocol error shuts itself down cleanly (Roslyn exits 0 after "Error occurred processing
    // queue"). Its last words are the only evidence, so they go in the log with the exit.
    const recent: readonly string[] = session.tail.recent();
    const reason: string | null = session.tail.summary();
    logger.warn(
      'LspManager',
      `LSP server for session ${id} exited unexpectedly (code=${code}, signal=${signal})${
        recent.length === 0
          ? '; it said nothing on stderr or in its log'
          : `; its last output:\n  ${recent.join('\n  ')}`
      }`,
    );
    const exit: LspExit = {
      sessionId: id,
      code,
      signal: signal ?? null,
      ...(reason === null ? {} : { reason }),
    };
    session.exited = true;
    // Ahead of the exit: the renderer forgets the session on hearing it.
    this.diagnostics.flush(id);
    this.send(id, LspChannel.ServerExit, exit);
    this.tearDown(id);
  }

  /**
   * Tears a session down: disposes its connection and kills its process. Safe to call repeatedly.
   * @param id The session identifier.
   */
  private tearDown(id: string): void {
    const session: LspSession | undefined = this.sessions.get(id);
    if (session === undefined) {
      return;
    }
    logger.info('LspManager', `Stopping LSP server for session ${id} (pid ${session.child.pid})`);
    // While the session still knows its windows, which is who these are for.
    this.diagnostics.flush(id);
    this.sessions.delete(id);
    session.watcher.close();
    session.workspaceDiagnostics?.stop();
    session.projectDiagnostics?.stop();
    try {
      session.connection.dispose();
    } catch (error: unknown) {
      // Ignore disposal failures; the process is killed regardless.
      logger.error('LspManager', `Failed to dispose LSP connection for session ${id}`, error);
    }
    pidJournal()?.unregister(session.child.pid);
    if (session.child.pid !== undefined) {
      killProcessTree(session.child.pid);
    }
  }

  /**
   * Registers handlers for the server-to-client requests a server issues during startup. Answering
   * these (rather than leaving them pending) is required or heavy servers stall mid-initialization.
   * @param connection The server connection to answer requests on.
   * @param sessionId The session the connection belongs to, for requests forwarded to the renderer.
   */
  private answerServerRequests(
    connection: MessageConnection,
    sessionId: string,
    session: LspSession,
  ): void {
    // Dynamic registrations are honoured for the one capability the main process implements — file
    // watching — and acknowledged for the rest, since the client advertises them and a server that
    // registers, say, `textDocument/didSave` is served by the renderer regardless. They used to be
    // acknowledged and discarded wholesale, so a server that asked to watch `**/Cargo.toml` believed
    // it was being told about changes that never came.
    connection.onRequest(
      'client/registerCapability',
      (params: { registrations?: readonly unknown[] }): null => {
        for (const registration of params.registrations ?? []) {
          this.applyRegistration(session, registration);
        }
        return null;
      },
    );
    // Unregistered by id, as the protocol does: a server that drops one project's watchers keeps the
    // rest. (The field really is spelt `unregisterations`.)
    connection.onRequest(
      'client/unregisterCapability',
      (params: { unregisterations?: readonly { id?: unknown; method?: unknown }[] }): null => {
        for (const entry of params.unregisterations ?? []) {
          if (entry.method === 'workspace/didChangeWatchedFiles' && typeof entry.id === 'string') {
            session.watcher.unregister(entry.id);
          }
        }
        return null;
      },
    );
    connection.onRequest('window/workDoneProgress/create', (): null => null);
    // The server's diagnostics changed in a way an open workspace pull will not report (a project
    // finished loading, the analysis scope changed): pull afresh (#1144). Its open documents are
    // pulled again by the renderer (#1210) whether or not there is a workspace pull: Roslyn's leaves
    // open documents out, so a file an agent fixed on disk left the error it caused in an open
    // document standing until that document was itself edited.
    connection.onRequest('workspace/diagnostic/refresh', (): null => {
      session.workspaceDiagnostics?.refresh();
      this.forwardNotification(sessionId, 'workspace/diagnostic/refresh', undefined);
      return null;
    });
    // A server sends this when its semantic classification has improved (a project finished loading)
    // and cached tokens are stale. Forwarded to the renderer, which re-pulls and repaints.
    // A server's hints are stale (a setting changed, a project loaded): the renderer has its editors
    // ask again (#1145).
    // A server's code lenses are stale (a reference added elsewhere, a setting changed): the renderer
    // has its editors ask again (#1149).
    connection.onRequest('workspace/codeLens/refresh', (): null => {
      this.forwardNotification(sessionId, 'workspace/codeLens/refresh', undefined);
      return null;
    });
    connection.onRequest('workspace/inlayHint/refresh', (): null => {
      this.forwardNotification(sessionId, 'workspace/inlayHint/refresh', undefined);
      return null;
    });
    connection.onRequest('workspace/semanticTokens/refresh', (): null => {
      this.forwardNotification(sessionId, 'workspace/semanticTokens/refresh', undefined);
      return null;
    });
    // Answer each requested configuration item with the user's value for the setting the server
    // declared (#1143), or null — the server's default — for anything else. What is a document's
    // indentation is answered from the document's editor (#1208).
    connection.onRequest(
      'workspace/configuration',
      (params: { items?: readonly unknown[] }): unknown[] | Promise<unknown[]> => {
        const answers: unknown[] = answerConfiguration(
          this.registry.configurationOf(session.request.serverId, session.rootPath),
          params.items,
        );
        const sections: LspIndentationSections | undefined = this.registry.indentationSectionsOf(
          session.request.serverId,
        );
        return sections === undefined
          ? answers
          : this.indentation.fill(
              sessionId,
              this.applierOf(session),
              sections,
              params.items,
              answers,
            );
      },
    );
    // A server's own edit — a code action's or a command's — is applied by the renderer that holds
    // the session, as a rename is (#1015), and the server told whether it was: `{ applied }`, never
    // the bare null the catch-all below would give, which a server reads as an unexplained failure.
    connection.onRequest('workspace/applyEdit', (params: unknown): Promise<ApplyEditResult> =>
      this.applyEdits.forward(sessionId, this.applierOf(session), params),
    );
    // Roslyn's Debug Test starts the test host and waits in it for a debugger (#1150): the renderer
    // that holds the session attaches the workspace's debugger, and the server is told whether it did.
    connection.onRequest(
      'workspace/attachDebugger',
      (params: unknown): Promise<{ didAttach: boolean }> =>
        this.attaches.forward(sessionId, this.applierOf(session), params),
    );
    // A server's question for the user ("Import this project?"), answered with the action they chose,
    // or null once they dismiss it (#1154).
    connection.onRequest('window/showMessageRequest', (params: unknown): Promise<unknown> =>
      this.questions.forward(sessionId, this.applierOf(session), params),
    );
    // A server's page or file to show (#1211) — gopls's Browse Documentation serves a page of its own
    // — opened by the renderer that holds the session: a page in the browser, a file in an editor.
    connection.onRequest('window/showDocument', (params: unknown): { success: boolean } => {
      const request: LspShowDocumentRequest | null = toShowDocumentRequest(sessionId, params);
      const target: WebContents | null = this.applierOf(session);
      if (request === null || target === null) {
        logger.debug('LspManager', `Did not show a document for session ${sessionId}`);
        return { success: false };
      }
      target.send(LspChannel.ShowDocument, request);
      return { success: true };
    });
    // The folders the session serves (#1214), as `initialize` named them: Studio advertises workspace
    // folders, so a null answer would say none is open — perlnavigator asks five times as it starts,
    // and resolves a workspace's own modules from the answer.
    connection.onRequest('workspace/workspaceFolders', (): { uri: string; name: string }[] => [
      { uri: pathToFileURL(session.rootPath).href, name: session.rootPath },
    ]);
    // Any other server-to-client request is acknowledged with null so the server is never left
    // waiting on a response it requires to make progress.
    connection.onRequest((): null => null);
  }

  /**
   * Chooses the one renderer that applies a session's server edits: the first still attached to it,
   * or the main window when none is.
   * @param session The session.
   * @returns Returns the renderer, or null when there is none.
   */
  private applierOf(session: LspSession): WebContents | null {
    for (const contents of session.clients.keys()) {
      if (!contents.isDestroyed()) {
        return contents;
      }
    }
    const window: BrowserWindow | null = this.windowGetter();
    return window === null || window.isDestroyed() ? null : window.webContents;
  }

  /**
   * Applies one dynamic registration: a `workspace/didChangeWatchedFiles` registration is **added**
   * to the session's file watcher under its id, so what the server hears about is the union of every
   * registration it has made (#1170). Each pattern is relative to its own base folder, which may be
   * a sub-folder of the root; a base outside the root names nothing the watcher can see. Other
   * methods need nothing here.
   * @param session The session the registration belongs to.
   * @param registration The registration entry, untrusted.
   */
  private applyRegistration(session: LspSession, registration: unknown): void {
    const entry: {
      id?: unknown;
      method?: unknown;
      registerOptions?: { watchers?: unknown };
    } | null = (registration as typeof entry) ?? null;
    if (entry?.method !== 'workspace/didChangeWatchedFiles') {
      return;
    }
    // The protocol requires an id; one without is kept under a name no unregistration can reach.
    const id: string =
      typeof entry.id === 'string' ? entry.id : `anonymous-${session.watcher.registrationCount}`;
    session.watcher.register(id, entry.registerOptions?.watchers);
    logger.trace(
      'LspManager',
      `Server watch registration ${id} for ${session.rootPath} (${session.watcher.registrationCount} live)`,
    );
  }

  /**
   * Tells a window that attached to a running session what the windows before it were told and the
   * server will not say again (#1182): that it finished loading the workspace, how it is, which
   * TypeScript it runs with (#1207), and the
   * workspace's diagnostics as they stand. Without this, a window reloaded — or a second one opened on the same
   * folder — waited on a load that had long finished, its Error List empty. Sent once the window has
   * its start answer, which it needs to take them.
   * @param sessionId The session.
   * @param session The session's state.
   * @param sender The window that attached.
   */
  private catchUp(sessionId: string, session: LspSession, sender: WebContents): void {
    setTimeout((): void => {
      if (sender.isDestroyed() || this.sessions.get(sessionId) !== session) {
        return;
      }
      const reports: readonly WorkspaceDocumentReport[] =
        session.workspaceDiagnostics?.snapshot() ?? [];
      // Loaded first: the window takes a pull as complete only from a server it knows has loaded.
      if (session.loaded) {
        const message: LspMessage = {
          sessionId,
          method: PROJECT_INITIALIZATION_COMPLETE,
          params: {},
        };
        sender.send(LspChannel.Notification, message);
      }
      if (session.serverStatus !== undefined) {
        const message: LspMessage = {
          sessionId,
          method: SERVER_STATUS,
          params: session.serverStatus,
        };
        sender.send(LspChannel.Notification, message);
      }
      if (session.typescriptVersion !== undefined) {
        const message: LspMessage = {
          sessionId,
          method: TYPESCRIPT_VERSION,
          params: session.typescriptVersion,
        };
        sender.send(LspChannel.Notification, message);
      }
      if (reports.length > 0 || session.analysed) {
        const message: LspMessage = {
          sessionId,
          method: WORKSPACE_DIAGNOSTICS_METHOD,
          params: { reports, ...(session.analysed ? { complete: true } : {}) },
        };
        sender.send(LspChannel.Notification, message);
      }
      logger.debug(
        'LspManager',
        `Caught a window up on session ${sessionId}`,
        `${reports.length} report(s), loaded=${session.loaded}`,
      );
    }, 0);
  }

  /**
   * Forwards a server notification to the renderer.
   * @param sessionId The session the notification belongs to.
   * @param method The LSP method name.
   * @param params The method parameters.
   */
  private forwardNotification(sessionId: string, method: string, params: unknown): void {
    // jdtls says how it is in a notification of its own (#1208), read here as the one rust-analyzer
    // sends, so the renderer and a window attaching later handle one shape.
    if (method === LANGUAGE_STATUS_METHOD) {
      const session: LspSession | undefined = this.sessions.get(sessionId);
      const status: LspServerStatus | null = serverStatusOf(params, session?.serviceReady === true);
      if (status === null) {
        return;
      }
      if (session !== undefined && status.quiescent) {
        session.serviceReady = true;
      }
      this.forwardNotification(sessionId, SERVER_STATUS, status);
      return;
    }
    // Only the notifications the renderer actually consumes cross the IPC boundary. A loading server
    // (Roslyn on a big solution) emits a large volume of progress and telemetry notifications; each
    // forwarded one is a structured-clone plus a renderer handler invocation, only to be discarded.
    if (!FORWARDED_NOTIFICATIONS.has(method)) {
      return;
    }
    if (method === PROJECT_INITIALIZATION_COMPLETE) {
      const session: LspSession | undefined = this.sessions.get(sessionId);
      if (session !== undefined) {
        session.loaded = true;
      }
    }
    if (method === SERVER_STATUS) {
      const session: LspSession | undefined = this.sessions.get(sessionId);
      if (session !== undefined) {
        session.serverStatus = params;
      }
    }
    if (method === TYPESCRIPT_VERSION) {
      const session: LspSession | undefined = this.sessions.get(sessionId);
      if (session !== undefined) {
        session.typescriptVersion = params;
      }
    }
    if (method === PUBLISH_DIAGNOSTICS_METHOD) {
      this.diagnostics.publish(sessionId, params);
      return;
    }
    this.notifyRenderer(sessionId, method, params);
  }

  /**
   * Sends a notification to the session's renderers.
   * @param sessionId The session the notification belongs to.
   * @param method The LSP method name.
   * @param params The method parameters.
   */
  private notifyRenderer(sessionId: string, method: string, params: unknown): void {
    const message: LspMessage = { sessionId, method, params };
    this.send(sessionId, LspChannel.Notification, message);
  }

  /**
   * Validates and narrows an untrusted start request from the renderer.
   * @param request The candidate request.
   * @returns Returns the parsed request, or null when it is malformed.
   */
  private parseStartRequest(request: unknown): LspStartRequest | null {
    if (typeof request !== 'object' || request === null) {
      return null;
    }
    const candidate: {
      sessionId?: unknown;
      serverId?: unknown;
      rootPath?: unknown;
      standaloneFile?: unknown;
      braceStyle?: unknown;
    } = request;
    if (
      typeof candidate.sessionId !== 'string' ||
      candidate.sessionId.length === 0 ||
      typeof candidate.serverId !== 'string' ||
      candidate.serverId.length === 0 ||
      typeof candidate.rootPath !== 'string' ||
      candidate.rootPath.length === 0
    ) {
      return null;
    }
    if (candidate.standaloneFile !== undefined && typeof candidate.standaloneFile !== 'string') {
      return null;
    }
    if (candidate.braceStyle !== undefined && !isBraceStyle(candidate.braceStyle)) {
      return null;
    }
    return {
      sessionId: candidate.sessionId,
      serverId: candidate.serverId,
      rootPath: candidate.rootPath,
      standaloneFile: candidate.standaloneFile,
      ...(candidate.braceStyle === undefined ? {} : { braceStyle: candidate.braceStyle }),
    };
  }

  /**
   * Determines whether a session may be rooted at the requested path. A path is allowed when it is an
   * open workspace root, or when the request names a real, existing standalone file whose directory is
   * exactly that path — so a server can be rooted at a single opened file's folder without a workspace
   * being open. The server reads the directory directly (it is a trusted child process); this does not
   * widen the renderer's own, workspace-confined file access.
   * @param request The parsed start request.
   * @returns Returns true when the root is allowed.
   */
  private isAllowedRoot(request: LspStartRequest): boolean {
    if (this.workspaceContext.isRoot(request.rootPath)) {
      return true;
    }
    if (request.standaloneFile === undefined) {
      return false;
    }
    const file: string = path.resolve(request.standaloneFile);
    try {
      if (!statSync(file).isFile()) {
        return false;
      }
    } catch {
      return false;
    }
    return path.dirname(file) === path.resolve(request.rootPath);
  }

  /**
   * Rejects a promise if it does not settle within the given time.
   * @param promise The promise to bound.
   * @param timeoutMs The timeout in milliseconds.
   * @returns Returns a promise that resolves with the original value or rejects on timeout.
   */
  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve: (value: T) => void, reject: (reason: Error) => void): void => {
      const timer: NodeJS.Timeout = setTimeout((): void => {
        reject(new Error('Timed out'));
      }, timeoutMs);
      promise.then(
        (value: T): void => {
          clearTimeout(timer);
          resolve(value);
        },
        (reason: unknown): void => {
          clearTimeout(timer);
          reject(reason instanceof Error ? reason : new Error('Request failed'));
        },
      );
    });
  }

  /**
   * Sends a session's message to every renderer attached to it. Delivery used to go to the main
   * window alone, so a client in a pop-out window never received its diagnostics — or the exit
   * notification that would have told it its server had died. A session with no attached renderer
   * (its exit racing its last stop) falls back to the main window, whose clients ignore sessions they
   * do not own.
   * @param sessionId The session the message belongs to.
   * @param channel The IPC channel to send on.
   * @param payload The payload to send.
   */
  private send(sessionId: string, channel: LspChannel, payload: unknown): void {
    const session: LspSession | undefined = this.sessions.get(sessionId);
    const targets: WebContents[] = [...(session?.clients.keys() ?? [])].filter(
      (contents: WebContents): boolean => !contents.isDestroyed(),
    );
    if (targets.length === 0) {
      const window: BrowserWindow | null = this.windowGetter();
      if (window !== null && !window.isDestroyed()) {
        targets.push(window.webContents);
      }
    }
    for (const contents of targets) {
      contents.send(channel, payload);
    }
  }
}

/**
 * Determines whether an untrusted value from the renderer names a brace style.
 * @param value The value.
 * @returns Returns true when it is one of {@link LSP_BRACE_STYLES}.
 */
function isBraceStyle(value: unknown): value is LspBraceStyle {
  return LSP_BRACE_STYLES.includes(value as LspBraceStyle);
}
