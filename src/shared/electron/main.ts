import {
  app,
  BrowserWindow,
  Event as ElectronEvent,
  type WebContentsWillFrameNavigateEventParams,
  HandlerDetails,
  ipcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  Menu,
  MenuItemConstructorOptions,
  RenderProcessGoneDetails,
  shell,
  WebContents,
  WindowOpenHandlerResponse,
} from 'electron';
import { pluginNodeRuntime } from './plugin-node-runtime';
import { showMessageBox } from './dialog-parent';
import { chromiumNoticesPath } from './chromium-notices';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AppChannel } from '@shared/api/app-channels';
import { ShellChannel } from '@shared/api/shell-channels';
import { isBrowserId, type BrowserInfo } from '@shared/api/browsers';
import { isListening } from '@shared/electron/browsers/address-listening';
import { BrowserLauncher } from '@shared/electron/browsers/browser-launcher';
import { nodeBrowserProbe } from '@shared/electron/browsers/node-browser-probe';
import { startBrowser } from '@shared/electron/browsers/node-browser-starter';
import { SecurityChannel } from '@shared/api/security-channels';
import type { HostingParams, HostingResponse } from '@shared/api/hosting-protocol';
import type { BoardHostOp } from './agent-board/settle-board';
import { AUX_PANEL_URL, MODAL_WINDOW_URL, WindowChannel } from '@shared/api/window-channels';
import { AgentConversationStore } from './ai/agent-conversation-store';
import { useDevelopmentUserData } from './development-user-data';
import { AgentCategoryStore } from './ai/agent-category-store';
import { AiManager } from './ai/ai-manager';
import { announcePersonaChange, PersonaHandlers } from './ai/persona/persona-handlers';
import { PersonaLibrary } from './ai/persona/persona-library';
import { PersonaLearningService } from './ai/persona/persona-learning-service';
import { PersonaLearningStore } from './ai/persona/persona-learning-store';
import { LibraryTransfer } from './ai/skills/library-transfer';
import { LibraryTransferHandlers } from './ai/skills/library-transfer-handlers';
import { SkillHandlers } from './ai/skills/skill-handlers';
import { SkillLibrary } from './ai/skills/skill-library';
import { mainContributions } from '@shared/electron/contributions';
import { agentBoardContribution } from '@shared/electron/contributions/agent-board/agent-board.contribution';
import { databaseContribution } from '@shared/electron/contributions/database/database.contribution';
import { systemMonitorContribution } from '@shared/electron/contributions/system-monitor/system-monitor.contribution';
import {
  ContributionContext,
  ContributionListener,
  ContributionLogger,
  InvokeHandler,
  MainContribution,
} from '@shared/electron/contributions/main-contribution';
import {
  MainContributionRegistry,
  TrackedIpc,
} from '@shared/electron/contributions/main-contribution-registry';
import {
  PermissionAuditEntry,
  PermissionId,
  sanitizePermissions,
} from '@shared/electron/contributions/permissions/permission';
import { DefaultGrantPolicy } from '@shared/electron/contributions/permissions/grant-policy';
import {
  PermissionBroker,
  PermissionFactory,
} from '@shared/electron/contributions/permissions/permission-broker';
import { ContainerSocketFactory } from '@shared/electron/contributions/permissions/brokers/container-socket';
import { CodeRunner } from '@shared/electron/code-runner';
import { DecoderHost } from '@shared/electron/decoders/decoder-ipc';
import { BinaryAssembler } from '@shared/electron/binary-assembler';
import { DirectoryWatcher } from '@shared/electron/directory-watcher';
import { EditorConfigManager } from '@shared/electron/editor-config/editor-config-manager';
import { FileManager } from '@shared/electron/file-manager';
import { FileWatcher } from '@shared/electron/file-watcher';
import { WatchModes } from '@shared/electron/watching/watch-modes';
import { Logger, logger as appLogger } from '@shared/electron/logger';
import {
  consoleLevelToSeverity,
  LOG_LEVEL_ENVIRONMENT_VARIABLE,
  LOG_LEVEL_SETTINGS,
  LogChannel,
  LogLevelSetting,
  resolveLogFloor,
  Severity,
} from '@shared/api/log-channels';
import { DebugAdapterRegistry } from './debug/debug-adapter-registry';
import { DebugLaunchResolver } from './debug/debug-launch-resolver';
import { DebugManager } from './debug/debug-manager';
import { projectSystems } from './project-system/default-project-systems';
import { setProjectScanDepth } from './project-system/dotnet-project-system';
import { DebugAdapterLocator } from './debug/debug-adapter-locator';
import { LspManager } from './lsp/lsp-manager';
import { LspServerRegistry } from './lsp/lsp-server-registry';
import { LspSettingsManager } from './lsp/lsp-settings';
import { MediaProtocol } from '@shared/electron/media-protocol';
import { MenuManager } from '@shared/electron/menu-manager';
import { openFilePathsFromArgv } from '@shared/electron/open-with-paths';
import {
  createFileJournalStore,
  installPidJournal,
  pidJournal,
  PidJournal,
} from '@shared/electron/pid-journal';
import { PrintManager } from '@shared/electron/print-manager';
import { SpellingManager } from '@shared/electron/spelling-manager';
import { SecurityManager } from '@shared/electron/security-manager';
import { hydrateLoginShellEnvironment } from '@shared/electron/shell-env';
import { hydratePythonRuntime } from '@shared/electron/provisioning/python-runtime';
import { SetupChannel } from '@shared/api/setup-channels';
import type { GitIdentity, SetupProbeResult } from '@shared/api/setup-channels';
import { runSetupProbes } from '@shared/electron/setup/setup-probes';
import type { GraphicsAcceleration } from '@shared/api/host';
import { StartupPreferences, StartupPreferencesStore } from './startup-preferences';
import { parseStartupSettings, StartupSettings } from '@shared/api/startup-settings';
import { VersionControlHost } from '@shared/electron/version-control/version-control-host';
import { PackageManagerHost } from '@shared/electron/package-managers/package-manager-host';
import { PackageManagerChannels } from '@shared/electron/package-managers/package-manager-channels';
import { PackageRegistryTokenStore } from '@shared/electron/package-managers/package-registry-token-store';
import { createPackageRegistryTokens } from '@shared/electron/package-managers/package-registry-tokens';
import { TestAdapterHost } from '@shared/electron/test-adapters/test-adapter-host';
import { TestAdapterManager } from '@shared/electron/test-adapters/test-adapter-manager';
import { LiveServerHost } from '@shared/electron/live-server/live-server-host';
import { LiveServerManager } from '@shared/electron/live-server/live-server-manager';
import { LiveServerChannel, LiveServerInfo } from '@shared/api/live-server-channels';
import { VersionControlManager } from '@shared/electron/version-control/version-control-manager';
import { VersionControlSetup } from '@shared/electron/version-control/version-control-setup';
import { VersionControlSettings } from '@shared/electron/version-control/version-control-settings';
import type { VersionControlExecutableChoice } from '@shared/api/version-control-protocol';
import type { MetadataPolicies } from '@shared/electron/directory-watch-filter';
import {
  contributedHosting,
  contributedLiveServers,
  contributedPackageManagers,
  contributedTestAdapters,
  contributedVersionControl,
} from '@shared/electron/contributions/plugins/contributed';
import {
  PluginInstallChange,
  pluginInstallEvents,
} from '@shared/electron/contributions/plugins/plugin-install-events';
import { HostingHost } from '@shared/electron/hosting/hosting-host';
import { HostingAgentAccess } from '@shared/electron/hosting/hosting-agent-access';
import type { HostingDescriptor } from '@shared/electron/hosting/hosting-descriptor';
import { CustomHosts } from '@shared/electron/hosting/custom-hosts';
import { HostingSettings } from '@shared/electron/hosting/hosting-settings';
import { HostingManager } from '@shared/electron/hosting/hosting-manager';
import { HostingCredentialStore } from '@shared/electron/hosting/hosting-credential-store';
import { createHostingCredentialStore } from '@shared/electron/hosting/hosting-credentials';
import type { NodeRuntimeSpec } from '@shared/electron/contributions/plugins/plugin-loader';
import { SearchManager } from '@shared/electron/search-manager';
import { StudioStore } from '@shared/electron/studio/studio-store';
import {
  cachedBoardConfigReader,
  writeBoardProject,
} from '@shared/electron/studio/board-config-file';
import { agentBoards } from '@shared/electron/agent-board/agent-boards';
import type { BoardConfigRead } from '@shared/api/board-config';
import {
  BoardProjectSync,
  type ProjectRequest,
} from '@shared/electron/agent-board/board-project-sync';
import { BoardProjectManager } from '@shared/electron/agent-board/board-project-manager';
import { BoardProjectConsents } from '@shared/electron/agent-board/board-project-consents';
import { BoardProjectMemories } from '@shared/electron/agent-board/board-project-memories';
import type { HostedRepositoryRef } from '@shared/api/hosting-protocol';
import { CloneManager } from '@shared/electron/clone/clone-manager';
import { NewProjectManager } from '@shared/electron/new-project/new-project-manager';
import { TerminalManager } from '@shared/electron/terminal-manager';
import { TrustedPaths } from './trusted-paths';
import { mayRunIn, RepositoryTrust } from './repository-trust';
import { Launcher, launcherForFolder, RunTokens } from './process/launch';
import { ProjectItemsCache } from './project-system/project-items-cache';
import { TrustManager } from './trust/trust-manager';
import { WindowTrustAsker } from './trust/trust-asker';
import { TrustChannel, type TrustChange, type TrustScanRequest } from '@shared/api/trust-channels';
import { WindowManager } from '@shared/electron/window-manager';
import { WorkspaceContext } from './workspace-context';
import { WorkspaceManager } from './workspace-manager';

// Test seam: point userData at an isolated directory before anything resolves it (localStorage,
// trusted paths, agent conversations), so E2E runs never read or clobber the real app state.
const userDataOverride: string | undefined = process.env['STUDIO_USER_DATA_DIR'];
if (userDataOverride !== undefined) {
  app.setPath('userData', userDataOverride);
} else if (process.env['ELECTRON_START_URL'] !== undefined) {
  // A development build keeps a profile of its own, so an installed Studio holding the shared one's
  // storage lock cannot make it forget everything it saves (see development-user-data.ts).
  app.setPath('userData', useDevelopmentUserData(app.getPath('userData')).directory);
}

/**
 * Describes a single GPU device reported by {@link Electron.App.getGPUInfo}.
 */
interface GpuDevice {
  /**
   * Gets a value indicating whether this device is the one actively driving the renderer. Omitted by
   * some drivers.
   */
  readonly active?: boolean;

  /**
   * Gets the PCI vendor identifier of the device.
   */
  readonly vendorId?: number;
}

/**
 * Describes the subset of the `complete` GPU information reported by
 * {@link Electron.App.getGPUInfo} that the rendering recommendation relies on.
 */
interface GpuInfo {
  /**
   * Gets the GPU devices present on the system.
   */
  readonly gpuDevice?: GpuDevice[];

  /**
   * Gets the auxiliary GPU attributes, including the OpenGL renderer string used for the hint.
   */
  readonly auxAttributes?: {
    /**
     * Gets the OpenGL renderer string (for example, `Intel(R) UHD Graphics 630`).
     */
    readonly glRenderer?: string;
  };
}

class Program {
  /**
   * Specifies the development server URL to load. When undefined, the built Angular
   * application is loaded from disk instead (production behavior).
   */
  private static readonly START_URL: string | undefined = process.env['ELECTRON_START_URL'];

  /**
   * Specifies the absolute path to the built Angular entry point. The Angular
   * `application` builder emits to `dist/<project>/browser`. The compiled main
   * process lives at `dist-electron/electron/`, so the workspace root is two levels up.
   */
  private static readonly INDEX_HTML: string = path.join(
    __dirname,
    '..',
    '..',
    'dist',
    'onixlabs-studio',
    'browser',
    'index.html',
  );

  /**
   * Holds the URL schemes permitted to open in the operating system's default handler. Everything
   * else (file:, javascript:, etc.) is rejected.
   */
  private static readonly EXTERNAL_PROTOCOLS: readonly string[] = ['http:', 'https:', 'mailto:'];

  /**
   * Holds how long (ms) to wait for the renderer to answer a close request before closing anyway, so
   * an unresponsive renderer can never wedge the window permanently open.
   */
  private static readonly CLOSE_CONFIRM_TIMEOUT_MS: number = 30_000;

  /**
   * Holds the PCI vendor identifier for Intel GPUs. The active GPU's vendor decides the corner-shape
   * policy: Intel integrated GPUs (notably the UHD 630) corrupt the GPU-rasterized squircle corner
   * masks the UI uses, so the renderer falls back to plain rounded corners on them.
   */
  private static readonly INTEL_GPU_VENDOR_ID: number = 0x8086;

  /**
   * Maps known PCI vendor identifiers to human-readable names, used to describe the active GPU in the
   * settings hint when no OpenGL renderer string is available.
   */
  private static readonly GPU_VENDOR_NAMES: Readonly<Record<number, string>> = {
    0x8086: 'Intel GPU',
    0x10de: 'NVIDIA GPU',
    0x1002: 'AMD GPU',
    0x106b: 'Apple GPU',
  };

  /**
   * Holds how long (ms) to wait for GPU information before giving up and assuming a non-Intel GPU, so
   * a slow or stalled GPU process can never block window creation.
   */
  private static readonly GPU_INFO_TIMEOUT_MS: number = 3_000;

  /**
   * Owns every application window: creation, the registry resolving the main window that
   * renderer-push events target, and per-kind bounds persistence. The main window's lifecycle hooks
   * stay here (as options) because they drive the app-wide quit protocol.
   */
  private readonly windows: WindowManager = new WindowManager({
    preloadPath: path.join(__dirname, 'preload.js'),
    startUrl: Program.START_URL,
    indexHtml: Program.INDEX_HTML,
    applySecurity: (contents: WebContents): void => this.applyWebContentsSecurity(contents),
    onMainClose: (event: ElectronEvent): void => this.onWindowClose(event),
    startupSettings: (): StartupSettings => this.startupSettings,
    onMainDidStartLoad: (): void => {
      // A (re)loading page has no listeners yet: OS-open paths queue again until the fresh renderer
      // drains them over TakePendingOpenPaths.
      this.openPathsReady = false;
      // The outgoing renderer's pop-outs and modals rendered from state that is about to go away
      // (both share its JS context), so they are closed rather than left dead. This runs at the
      // START of the load, before the incoming renderer opens windows of its own.
      this.windows.closeAllSecondaryWindows();
    },
  });

  /**
   * Holds a value indicating whether quitting has been confirmed (the renderer approved, or the
   * confirmation timed out). Once set, the window-close and before-quit handlers pass straight through.
   */
  private quitConfirmed: boolean = false;

  /**
   * Holds a value indicating whether a close confirmation round-trip is currently in flight, so the
   * window-close and before-quit paths share a single prompt rather than each starting their own.
   */
  private confirming: boolean = false;

  /**
   * Holds the GPU-derived rendering recommendation, resolved from the active GPU (or the
   * STUDIO_CORNERS override) at startup, before the window is created, and reported synchronously to
   * the preload on request. The renderer uses it to resolve the graphics-acceleration setting and
   * its hint when that setting is on its automatic mode.
   */
  private gpuRendering: { recommendReducedEffects: boolean; description: string } = {
    recommendReducedEffects: false,
    description: '',
  };

  /**
   * Holds the persisted graphics-acceleration level (null when none has been persisted), read before
   * the app is ready and reported to the preload so the renderer resolves the same level this launch
   * was configured with.
   */
  private graphicsAcceleration: GraphicsAcceleration | null = null;

  /**
   * Holds the startup settings as the renderer last mirrored them, read from the startup preferences
   * before the app is ready and kept current by {@link AppChannel.SetStartupSettings}.
   */
  private startupSettings: StartupSettings = parseStartupSettings(undefined);

  /**
   * Holds a value indicating whether the main window was closed on macOS while Studio keeps running:
   * it is hidden rather than destroyed, with everything in it intact, and the dock brings it back.
   */
  private mainParked: boolean = false;

  /**
   * Holds whether GPU hardware acceleration is enabled for this launch. Follows the level, except
   * that the `STUDIO_DISABLE_GPU` diagnostic forces it off — so the renderer is told what actually
   * happened rather than what was asked for.
   */
  private hardwareAccelerationEnabled: boolean = true;

  /**
   * Holds the resolver for the in-flight close request, or null when none is pending.
   */
  private pendingClose: ((proceed: boolean) => void) | null = null;

  /**
   * Holds the resolver of the in-flight park request (the window closing while Studio keeps
   * running), or null when none is pending.
   */
  private pendingPark: ((proceed: boolean) => void) | null = null;

  /**
   * Holds how many Studio windows are open besides the first, as the renderer last reported (#1587).
   * While there are any, closing the first window closes its tabs and hides it, rather than quitting.
   */
  private studioWindowCount: number = 0;

  /**
   * Holds whether the renderer last asked for its window to be hidden rather than shown, so a hide
   * held back while the window leaves full screen does not undo a show asked for meanwhile.
   */
  private mainWantsHidden: boolean = false;

  /**
   * Holds a value indicating whether the quit in progress was asked for as a relaunch, so Studio
   * starts again once it is confirmed (and not when it is cancelled).
   */
  private relaunchOnQuit: boolean = false;

  /**
   * Holds the file paths the operating system asked the application to open before the renderer was
   * ready to receive them (launch arguments, or open-file events during startup). Drained by the
   * renderer over {@link AppChannel.TakePendingOpenPaths} once it is listening.
   */
  private readonly pendingOpenPaths: string[] = [];

  /**
   * Holds a value indicating whether the renderer has drained the pending open paths and is ready to
   * receive direct open-path pushes. Reset whenever the page (re)loads, since a reloading renderer
   * loses its listeners and must drain again.
   */
  private openPathsReady: boolean = false;

  /**
   * Manages pseudo-terminal sessions on behalf of the renderer.
   */
  private readonly terminalManager: TerminalManager = new TerminalManager(
    (): BrowserWindow | null => this.windows.main(),
    // Read when a terminal starts, by which time the token issuer below exists.
    (folder: string): Launcher | null =>
      launcherForFolder(this.workspaceContext, this.runTokens, folder, 'user-terminal'),
  );

  /**
   * Tracks the open workspace roots and confines filesystem operations (and agent runs) to them.
   */
  private readonly workspaceContext: WorkspaceContext = new WorkspaceContext();

  /**
   * Handles file-system operations and dialogs on behalf of the renderer.
   */
  /**
   * Remembers paths the user has opened through a dialog so recent items can be re-opened without
   * weakening the workspace confinement.
   */
  private readonly trustedPaths: TrustedPaths = new TrustedPaths(
    path.join(app.getPath('userData'), 'trusted-paths.json'),
  );

  /**
   * Holds which repositories the user trusts enough for version control to run in them. Distinct from
   * {@link trustedPaths}, which records folders the user chose in a dialog: choosing to open a folder
   * is not the same as trusting what is in it.
   */
  private readonly repositoryTrust: RepositoryTrust = new RepositoryTrust(
    path.join(app.getPath('userData'), 'repository-trust.json'),
  );

  /**
   * Issues run tokens (#1504): starting a program for a folder needs one, and there is one only for a
   * folder the user trusts.
   */
  private readonly runTokens: RunTokens = new RunTokens(this.repositoryTrust);

  /**
   * Keeps each root's last evaluated project contents in the user-data folder, so a solution reopens
   * showing its tree at once (#1601).
   */
  private readonly projectItemsCache: ProjectItemsCache = new ProjectItemsCache(
    path.join(app.getPath('userData'), 'project-items'),
  );

  /**
   * Puts the trust question to the user in the application window (#1504).
   */
  private readonly trustAsker: WindowTrustAsker = new WindowTrustAsker((): BrowserWindow | null =>
    this.windows.main(),
  );

  /**
   * Owns the trust question for every folder Studio opens, whatever plugins are installed: the
   * renderer may ask for it, and only the user's answer to it is recorded (#1504).
   */
  private readonly trustManager: TrustManager = new TrustManager(
    this.repositoryTrust,
    {
      openRoots: (): readonly string[] => this.workspaceContext.openRoots(),
      // A file opened on its own, through a dialog or the operating system, vouches for its folder.
      holdsOpenedFileIn: (folder: string): boolean =>
        this.trustedPaths
          .list()
          .some((opened: string): boolean => path.dirname(path.resolve(opened)) === folder),
    },
    this.trustAsker,
    (change: TrustChange): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(TrustChannel.Changed, change);
        }
      }
    },
    (request: TrustScanRequest): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(TrustChannel.ScanRequested, request);
        }
      }
    },
  );

  private readonly fileManager: FileManager = new FileManager(
    (): BrowserWindow | null => this.windows.main(),
    this.trustedPaths,
    this.workspaceContext,
  );

  /**
   * Holds the EditorConfig resolver, answering what a file's `.editorconfig` files say about it.
   */
  private readonly editorConfigManager: EditorConfigManager = new EditorConfigManager();

  /**
   * Renders the contextual application menu the renderer composes.
   */
  private readonly menuManager: MenuManager = new MenuManager((): BrowserWindow | null =>
    this.windows.main(),
  );

  /**
   * Writes editor content to temporary files so the renderer can execute it.
   */
  private readonly codeRunner: CodeRunner = new CodeRunner();

  /**
   * Decides, for every watcher below, whether a folder is watched natively or polled (#1254): the
   * polled folders from Settings › Workspaces › File Watching, mirrored with the startup settings.
   */
  private readonly watchModes: WatchModes = new WatchModes(
    // Read lazily, per poll: the host is declared after this field.
    (): MetadataPolicies => this.versionControlHost.metadataPolicies(),
  );

  /**
   * Watches open documents on disk and notifies the renderer when they change.
   */
  private readonly fileWatcher: FileWatcher = new FileWatcher(
    (): BrowserWindow | null => this.windows.main(),
    this.watchModes,
  );

  /**
   * Watches directory trees on disk and notifies the renderer when their entries change, feeding the
   * explorers' live refresh and the source-control view's automatic git status.
   */
  private readonly directoryWatcher: DirectoryWatcher = new DirectoryWatcher(
    (): BrowserWindow | null => this.windows.main(),
    // Read lazily, per event: the host is declared after this field, and the policies follow whatever
    // version-control plugins are installed.
    (): MetadataPolicies => this.versionControlHost.metadataPolicies(),
    this.watchModes,
  );

  /**
   * Owns the user's skill library (#301): a folder of `SKILL.md` folders, under the user-data path
   * unless the user chose another, which runs draw their in-scope skills from and Settings edits.
   */
  private readonly skillLibrary: SkillLibrary = new SkillLibrary(
    StartupPreferencesStore.read().settings.skillLibraryFolder ||
      path.join(app.getPath('userData'), 'skills'),
  );

  /**
   * Owns the user's persona (#1513): a folder of Markdown entries beside the skill library. Its first
   * read converts the prompt profiles that came before it (#1263), whose folder is left as it was.
   */
  private readonly personaLibrary: PersonaLibrary = new PersonaLibrary(
    path.join(app.getPath('userData'), 'persona'),
    path.join(app.getPath('userData'), 'prompt-profiles'),
  );

  /**
   * Serves the persona to the renderer.
   */
  private readonly personaHandlers: PersonaHandlers = new PersonaHandlers(this.personaLibrary);

  /**
   * Imports into and exports out of the skill library and the persona (#1263).
   */
  private readonly libraryTransferHandlers: LibraryTransferHandlers = new LibraryTransferHandlers(
    new LibraryTransfer(this.skillLibrary, this.personaLibrary),
    (): BrowserWindow | null => this.windows.main(),
  );

  /**
   * Hosts the version-control plugins (#815–#817): picks the one serving each repository, confines
   * every request to an open repository or workspace, and refuses what a plugin does not support.
   * Core runs no version-control tool of its own — Git is a plugin.
   */
  private readonly versionControlHost: VersionControlHost = new VersionControlHost({
    descriptors: () => contributedVersionControl(versionControlNodeRuntime),
    roots: this.workspaceContext,
    trust: this.repositoryTrust,
    executableFor: (pluginId: string): VersionControlExecutableChoice | null =>
      this.versionControlSettings.executableFor(pluginId),
  });

  /**
   * Holds the registry tokens saved in Studio for package-manager plugins, encrypted at rest (#911).
   */
  private readonly packageRegistryTokens: PackageRegistryTokenStore = createPackageRegistryTokens();

  /**
   * Hosts the package-manager plugins (#908): finds which apply to a folder, confines every request to
   * an open, trusted workspace, and refuses what a plugin does not support.
   */
  private readonly packageManagerHost: PackageManagerHost = new PackageManagerHost({
    descriptors: () => contributedPackageManagers(versionControlNodeRuntime),
    roots: this.workspaceContext,
    trust: this.repositoryTrust,
    // A token the user saved in Settings for this plugin and this registry; the plugin reads the
    // tool's own configuration first, and asks for this only when that holds none.
    credential: (pluginId: string, registry: string): Promise<string | null> =>
      Promise.resolve(this.packageRegistryTokens.token(pluginId, registry)),
  });

  /**
   * Serves the Packages panel and Settings over the package-manager host (#911). Core reads no package
   * manifest of its own: with no plugin installed, the panel has nothing to show.
   */
  private readonly packageManagerChannels: PackageManagerChannels = new PackageManagerChannels(
    this.packageManagerHost,
    this.workspaceContext,
    this.trustManager,
    this.packageRegistryTokens,
  );

  /**
   * Hosts the test-adapter plugins (#1351): finds which apply to a folder, confines every request to an
   * open, trusted workspace, gives each run its own output folder, and checks every command and launch
   * a plugin answers with before Studio runs it. Core knows no test framework — each is a plugin.
   */
  private readonly testAdapterHost: TestAdapterHost = new TestAdapterHost({
    descriptors: () => contributedTestAdapters(versionControlNodeRuntime),
    roots: this.workspaceContext,
    trust: this.repositoryTrust,
  });

  /**
   * Serves the Tests panel's requests to the test-adapter host.
   */
  private readonly testAdapterManager: TestAdapterManager = new TestAdapterManager(
    this.testAdapterHost,
  );

  /**
   * Hosts the live-server plugin (#1062): one server per workspace, serving only that workspace's
   * files on 127.0.0.1, stopped when the workspace closes. Core runs no web server — it is a plugin.
   */
  private readonly liveServerHost: LiveServerHost = new LiveServerHost({
    descriptors: () => contributedLiveServers(versionControlNodeRuntime),
    roots: this.workspaceContext,
    pollInterval: (root: string): Promise<number | undefined> =>
      this.watchModes.resolvePollInterval(root),
    onChanged: (servers: readonly LiveServerInfo[]): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(LiveServerChannel.Changed, servers);
        }
      }
    },
  });

  /**
   * Serves the explorers' and the status chip's requests to the live-server host.
   */
  private readonly liveServerManager: LiveServerManager = new LiveServerManager(
    this.liveServerHost,
  );

  /**
   * Holds which tool each version-control plugin runs, as chosen in Settings.
   */
  private readonly versionControlSettings: VersionControlSettings = new VersionControlSettings(
    path.join(app.getPath('userData'), 'version-control.json'),
  );

  /**
   * Serves the renderer's source-control surfaces over the version-control host.
   */
  private readonly versionControlManager: VersionControlManager = new VersionControlManager(
    this.versionControlHost,
    this.versionControlSettings,
    this.trustManager,
  );

  /**
   * Holds the token Studio keeps for each code host, encrypted at rest — the login a hosting plugin is
   * handed when the user chooses Studio's rather than the host's CLI.
   */
  private readonly hostingCredentials: HostingCredentialStore = createHostingCredentialStore();

  /**
   * Holds how each hosting plugin signs in to each of its hosts, as chosen in Settings.
   */
  private readonly hostingSettings: HostingSettings = new HostingSettings(
    path.join(app.getPath('userData'), 'hosting.json'),
  );

  /**
   * Holds the hosts the user added to hosting plugins that accept them — enterprise servers — from
   * Settings › Version Control.
   */
  private readonly customHosts: CustomHosts = new CustomHosts(
    path.join(app.getPath('userData'), 'hosting-hosts.json'),
  );

  /**
   * Hosts the code-hosting plugins (#819, #820): picks the one serving each repository's host, hands it
   * a credential only for a host it declares (or the user added for it), and refuses what it or the
   * repository does not allow. Core talks to no host of its own — GitHub is a plugin.
   */
  private readonly hostingHost: HostingHost = new HostingHost({
    descriptors: () =>
      contributedHosting(versionControlNodeRuntime).map(
        (descriptor: HostingDescriptor): HostingDescriptor =>
          descriptor.customHosts === true
            ? {
                ...descriptor,
                hosts: [...descriptor.hosts, ...this.customHosts.hostsFor(descriptor.id)],
              }
            : descriptor,
      ),
    authFor: (pluginId: string) => this.hostingSettings.authFor(pluginId),
    credential: (host: string): Promise<string | null> =>
      Promise.resolve(this.hostingCredentials.token(host)),
  });

  /**
   * Serves the renderer's forge surfaces over the hosting host.
   */
  private readonly hostingManager: HostingManager = new HostingManager(
    this.hostingHost,
    this.hostingCredentials,
    this.hostingSettings,
    this.customHosts,
  );

  /**
   * Answers the setup wizard's version-control questions through the installed plugin.
   */
  private readonly versionControlSetup: VersionControlSetup = new VersionControlSetup(
    this.versionControlHost,
  );

  /**
   * Owns the AI agent subsystem: authentication, provider runtime, and event streaming. Declared after
   * {@link workspaceContext}, which it confines every run's root to, and after the hosting and
   * version-control hosts, through which a run reaches the plugin serving its repository (#852).
   */
  private readonly aiManager: AiManager = new AiManager(
    (): BrowserWindow | null => this.windows.main(),
    this.skillLibrary,
    this.workspaceContext,
    this.repositoryTrust,
    new HostingAgentAccess(this.hostingHost, this.versionControlHost),
    this.personaLibrary,
    (): PersonaLearningService => this.personaLearningService,
  );

  /**
   * Serves the skill library to the renderer.
   */
  private readonly skillHandlers: SkillHandlers = new SkillHandlers(
    this.skillLibrary,
    (): BrowserWindow | null => this.windows.main(),
  );

  /**
   * Owns the runtime security policy: the Content-Security-Policy header and the image-source policy.
   */
  private readonly securityManager: SecurityManager = new SecurityManager();

  /**
   * Serves local image files to the markdown editor over the custom media protocol.
   */
  private readonly mediaProtocol: MediaProtocol = new MediaProtocol();

  /**
   * Exports the current document to a PDF on behalf of the renderer's editors.
   */
  private readonly printManager: PrintManager = new PrintManager(
    (sender: WebContents, name: unknown): BrowserWindow | null =>
      this.windows.targetWindow(sender, name),
  );

  /**
   * Applies the spell-checking settings to the session every window shares.
   */
  private readonly spellingManager: SpellingManager = new SpellingManager();

  /**
   * Reads and writes each workspace's `.studio` persistence, confined to the open workspace roots the
   * {@link workspaceContext} tracks.
   */
  private readonly studioStore: StudioStore = new StudioStore(
    this.workspaceContext,
    (): boolean => this.startupSettings.addStudioUserFileToGitignore,
  );

  /**
   * Keeps each open workspace's agent work board in step with the project on its host that its
   * `.studio/board.json` names (#1681), acting as the user through the hosting host.
   */
  private readonly boardProjectManager: BoardProjectManager = ((): BoardProjectManager => {
    const request: ProjectRequest = (op, params) =>
      this.hostingHost.request(op, params, { kind: 'user' });
    const readSettings: (root: string) => Promise<BoardConfigRead> = cachedBoardConfigReader();
    // The repository is worked out here from the folder's own remotes, never taken from a window.
    const access: HostingAgentAccess = new HostingAgentAccess(
      this.hostingHost,
      this.versionControlHost,
    );
    const resolveRepository: (root: string) => Promise<HostedRepositoryRef | null> = async (
      root: string,
    ): Promise<HostedRepositoryRef | null> => (await access.resolve(root))?.repository ?? null;
    const consents: BoardProjectConsents = new BoardProjectConsents(
      path.join(app.getPath('userData'), 'board-project-consents.json'),
    );
    const trusted: (root: string) => boolean = (root: string): boolean =>
      mayRunIn(this.repositoryTrust, root);
    return new BoardProjectManager({
      sync: new BoardProjectSync({
        request,
        boards: agentBoards,
        readSettings,
        resolveRepository,
        trusted,
        consents,
        memories: new BoardProjectMemories(
          path.join(app.getPath('userData'), 'board-project-memories.json'),
        ),
      }),
      workspace: this.workspaceContext,
      request,
      readSettings,
      resolveRepository,
      trusted,
      consents,
      writeProject: writeBoardProject,
    });
  })();

  /**
   * Handles workspace (open folder) and directory operations on behalf of the renderer.
   */
  private readonly workspaceManager: WorkspaceManager = new WorkspaceManager(
    (): BrowserWindow | null => this.windows.main(),
    this.workspaceContext,
    this.trustedPaths,
    this.runTokens,
    this.projectItemsCache,
  );

  /**
   * Clones repositories into a folder the user chose in this process's own dialog (#805), asking first,
   * before anything is downloaded, whether the user trusts what it brings in (#1504).
   */
  private readonly cloneManager: CloneManager = new CloneManager(
    path.join(app.getPath('userData'), 'clone.json'),
    (): BrowserWindow | null => this.windows.main(),
    this.versionControlHost,
    this.trustedPaths,
    this.trustManager,
  );

  /**
   * Creates new projects from the welcome screen (#806), where clones go: an empty folder, or a clone
   * of a repository the code host makes first.
   */
  private readonly newProjectManager: NewProjectManager = new NewProjectManager(
    this.cloneManager,
    this.hostingManager,
    this.versionControlHost,
    this.trustedPaths,
    this.repositoryTrust,
    (): BrowserWindow | null => this.windows.main(),
    path.join(app.getPath('userData'), 'new-project.json'),
  );

  /**
   * Runs workspace text searches by shelling out to the bundled ripgrep binary, confined to the open
   * workspace roots the {@link workspaceContext} tracks.
   */
  private readonly searchManager: SearchManager = new SearchManager(this.workspaceContext);

  /**
   * Writes application log lines — the renderer's forwarded console entries and main's own — to
   * stdout in development and to rotating files under `userData/logs` in packaged builds.
   */
  private readonly logger: Logger = appLogger;

  /**
   * Finds the browsers on the machine and opens web addresses in the one Settings › Browser chooses
   * (#1060). Detection runs once, on the first link or the first visit to the setting.
   */
  private readonly browserLauncher: BrowserLauncher = new BrowserLauncher(
    { platform: process.platform, home: os.homedir() },
    nodeBrowserProbe(process.env['PATH'] ?? ''),
    startBrowser,
    (message: string): void => this.logger.warn('shell', message),
  );

  /**
   * Disassembles native machine code for the binary/hex editor. It decodes bytes the renderer sends
   * (already obtained through the gated byte-read channel), so it needs no disk access of its own.
   */
  /**
   * Holds the decoder host: the registry of installed decoder plugins and the processes they run in.
   */
  private readonly decoderHost: DecoderHost = new DecoderHost(
    this.workspaceContext,
    this.runTokens,
  );

  /**
   * Assembles machine code for the binary/hex editor's agent, the write-side counterpart to the
   * disassembler. It turns assembly text the renderer sends into bytes, needing no disk access of its
   * own.
   */
  private readonly binaryAssembler: BinaryAssembler = new BinaryAssembler();

  /**
   * Owns the user's language-server settings (disabled servers, runtime overrides).
   */
  private readonly lspSettingsManager: LspSettingsManager = new LspSettingsManager();

  /**
   * Owns the user's persisted agent conversations, scoped by context (workspace/repository/file/global).
   */
  private readonly agentConversationStore: AgentConversationStore = new AgentConversationStore();

  /**
   * Runs the main process's side of learning the persona (#1516): hands out the user's unread messages, checks
   * what the model proposed, and applies it or holds it for review.
   */
  private readonly personaLearningService: PersonaLearningService = new PersonaLearningService(
    this.personaLibrary,
    new PersonaLearningStore(this.personaLibrary.directory),
    this.agentConversationStore,
    (): void => announcePersonaChange(),
  );

  /**
   * Owns the user's conversation categories — the organisation layer over conversation history.
   */
  private readonly agentCategoryStore: AgentCategoryStore = new AgentCategoryStore();

  /**
   * Resolves language-server identifiers into spawn specifications for the {@link LspManager}.
   */
  private readonly lspServerRegistry: LspServerRegistry = new LspServerRegistry(
    process.execPath,
    this.lspSettingsManager,
    this.repositoryTrust,
  );

  /**
   * Owns language-server sessions: spawns servers, runs the LSP handshake, and bridges diagnostics
   * and language features to the renderer.
   */
  private readonly lspManager: LspManager = new LspManager(
    (): BrowserWindow | null => this.windows.main(),
    this.workspaceContext,
    this.lspServerRegistry,
    this.runTokens,
    undefined,
    undefined,
    undefined,
    undefined,
    this.watchModes,
  );

  /**
   * Resolves debug-adapter identifiers into spawn specifications for the {@link DebugManager}, locating
   * each adapter's executable.
   */
  private readonly debugAdapterRegistry: DebugAdapterRegistry = new DebugAdapterRegistry(
    new DebugAdapterLocator(),
  );

  /**
   * Owns debug-adapter sessions: spawns adapters, runs the DAP handshake, and bridges the adapter's
   * events and the renderer's requests.
   */
  private readonly debugManager: DebugManager = new DebugManager(
    (): BrowserWindow | null => this.windows.main(),
    this.workspaceContext,
    this.debugAdapterRegistry,
    this.runTokens,
  );

  /**
   * Resolves a run configuration into a concrete debug launch target (building the project and locating
   * its artifact for compiled ecosystems), confined to the open workspace root.
   */
  private readonly debugLaunchResolver: DebugLaunchResolver = new DebugLaunchResolver(
    projectSystems,
    this.workspaceContext,
    this.runTokens,
  );

  /**
   * Brokers the privileged permissions contributions declare: the declared set is the ceiling, the
   * grant policy decides (first-party granted, everything else denied for now), every decision is
   * audited, and a refusal throws. v0 brokers a single permission — the Docker Engine socket, minted
   * as the sole handle P3's backend reaches the engine through.
   */
  private readonly permissionBroker: PermissionBroker = new PermissionBroker(
    new Map<PermissionId, PermissionFactory>([['container.socket', new ContainerSocketFactory()]]),
    new DefaultGrantPolicy(),
    (entry: PermissionAuditEntry): void => this.auditPermission(entry),
  );

  /**
   * Activates the main-process feature contributions declared in the static manifest — the backend
   * analog of the renderer's feature registry. Contributions run alongside the hard-wired managers
   * above; a feature adds its backend by appending to the manifest, never by editing this class. Kept
   * last so every field it reaches through the context (the window accessor, the logger) is already
   * initialized.
   */
  private readonly contributions: MainContributionRegistry = new MainContributionRegistry(
    mainContributions,
    ipcMain,
    (contribution: MainContribution, track: TrackedIpc): ContributionContext =>
      this.makeContributionContext(contribution, track),
    this.contributionLogger('contributions'),
  );

  /**
   * Initializes a new instance of the Program class.
   */
  private constructor() {
    this.initialize();
  }

  /**
   * Initializes the current Program instance.
   */
  private initialize(): void {
    // Global safety net: never let a main-process crash or rejection go unrecorded. Registered first
    // so it covers the whole of start-up; the logger's session buffer works before its IPC is wired.
    process.on('uncaughtException', (error: Error): void =>
      this.logger.error('process', 'Uncaught exception', error),
    );
    process.on('unhandledRejection', (reason: unknown): void =>
      this.logger.error('process', 'Unhandled promise rejection', reason),
    );

    // DIAGNOSTIC: two escape hatches for machine-specific GPU rendering artifacts (e.g. corrupted
    // right/bottom borders and jagged squircle/box-shadow edges on the welcome panel under fractional
    // display scaling on the Intel UHD 630). Both must be set before app.whenReady().
    //
    //   STUDIO_DISABLE_GPU_RASTER=1 — keeps GPU compositing but moves rasterization to the CPU. This
    //     is the lighter-touch fix: it targets the squircle/border raster artifacts directly while
    //     retaining hardware-accelerated compositing. Try this first.
    //   STUDIO_DISABLE_GPU=1 — disables hardware acceleration entirely (full software rendering). The
    //     blunt instrument; use only to confirm the GPU is the cause.
    if (process.env['STUDIO_DISABLE_GPU_RASTER'] === '1') {
      app.commandLine.appendSwitch('disable-gpu-rasterization');
      this.logger.warn('startup', 'GPU rasterization disabled (STUDIO_DISABLE_GPU_RASTER=1)');
    }
    // Hardware acceleration can only be toggled before the app is ready. The user preference is read
    // synchronously from the startup-preferences file (the renderer's settings store is unreachable
    // this early), and the STUDIO_DISABLE_GPU diagnostic switch forces it off regardless.
    const startupPreferences: StartupPreferences = StartupPreferencesStore.read();
    this.graphicsAcceleration = startupPreferences.graphicsAcceleration;
    this.startupSettings = startupPreferences.settings;
    setProjectScanDepth(this.startupSettings.projectScanDepth);
    void this.watchModes.update(
      this.startupSettings.pollingFolders,
      this.startupSettings.pollingInterval,
    );
    // The log floor is applied as early as the preferences can be read: everything logged from here
    // on is filtered by it. A packaged build defaults to info, which drops the trace and debug
    // records that are nineteen in twenty of what would otherwise be written.
    const logFloor: Severity = resolveLogFloor(
      process.env[LOG_LEVEL_ENVIRONMENT_VARIABLE],
      startupPreferences.logLevel,
      app.isPackaged,
    );
    this.logger.setFloor(logFloor);
    this.logger.info('startup', `Log level: ${logFloor}`);
    this.applyLogLimits(startupPreferences.settings);
    // An unpersisted level is accelerated: the renderer completes the migration and may then ask for
    // a relaunch, which is the right way round — a first launch should not start degraded.
    const wantsAcceleration: boolean = this.graphicsAcceleration !== 'off';
    this.hardwareAccelerationEnabled =
      wantsAcceleration && process.env['STUDIO_DISABLE_GPU'] !== '1';
    if (!this.hardwareAccelerationEnabled) {
      app.disableHardwareAcceleration();
      this.logger.warn('startup', 'GPU hardware acceleration disabled');
    }

    // A privileged scheme must be declared before the app is ready, so the media protocol's scheme is
    // registered here; its request handler is installed once ready (see registerIpcHandlers).
    MediaProtocol.registerScheme();

    // File-type associations route through a single instance: a second launch (double-clicking a
    // file while the app runs on Windows/Linux) forwards its arguments here and exits. The lock is
    // enforced in production only; in development (ELECTRON_START_URL set) it is skipped so
    // `npm run electron:serve` can open a second window alongside an already-running Studio instead
    // of silently quitting on the lock.
    // Whether this instance is the sole owner of its userData directory. It gates the journal reap
    // below: a second instance sharing this userData must not reap the running instance's live
    // children (its language servers, terminals, and Claude Code agent). A development build keeps
    // a profile of its own, so this is two development builds running at once, or two pointed at the
    // same STUDIO_USER_DATA_DIR.
    let soleInstance: boolean = true;
    if (Program.START_URL === undefined) {
      if (!app.requestSingleInstanceLock()) {
        app.quit();
        return;
      }
      app.on('second-instance', (_event: ElectronEvent, argv: string[]): void =>
        this.onSecondInstance(argv),
      );
    } else {
      // Development deliberately does not quit a second instance (so a dev window can run alongside an
      // already-running Studio), but it must still learn whether another instance already owns this
      // userData. Probe the lock without retaining it — releasing straight away so a later production
      // launch is never blocked by this dev instance — and decline to reap when another instance holds
      // it.
      soleInstance = app.requestSingleInstanceLock();
      if (soleInstance) {
        app.releaseSingleInstanceLock();
      }
    }
    // macOS delivers OS-opened files as open-file events (never argv). Registered before the app is
    // ready so a double-click that launches the app is captured and queued for the renderer.
    app.on('open-file', (event: ElectronEvent, filePath: string): void => {
      event.preventDefault();
      this.dispatchOpenPath(filePath);
    });

    // The child-process journal must exist before anything spawns, and the survivors of a previous
    // force-killed run must be reaped before this run spawns lookalikes — a force-kill runs none of
    // the shutdown paths, so this is the only cleanup those orphans ever get.
    installPidJournal(
      new PidJournal(createFileJournalStore(path.join(app.getPath('userData'), 'child-pids.json'))),
    );
    // Reap only as the sole instance. The journal is also owner-aware — it spares any child whose
    // spawning instance is still alive — but skipping the reap entirely when another instance is
    // present also protects children recorded by an older build that predates owner stamping.
    if (soleInstance) {
      void pidJournal()?.reapStale();
    }

    // A shell-delivered SIGTERM/SIGINT skips Electron's quit sequence; tear the children down before
    // exiting or they outlive the application.
    const signalExit: () => void = (): void => {
      this.disposeAll();
      app.exit(0);
    };
    process.on('SIGTERM', signalExit);
    process.on('SIGINT', signalExit);

    // A crashed or OOM-killed renderer leaves every child (language servers, terminals, agent runs)
    // working for a UI that no longer exists, and the fresh renderer knows nothing of them. Tear
    // them down; the reloaded renderer re-spawns what it needs on demand.
    app.on(
      'render-process-gone',
      (_event: ElectronEvent, contents: WebContents, details: RenderProcessGoneDetails): void => {
        if (details.reason === 'clean-exit' || contents !== this.windows.main()?.webContents) {
          return;
        }
        this.disposeAll();
      },
    );

    void app.whenReady().then(this.onReady.bind(this));
  }

  /**
   * Handles a second application instance launching (a Windows/Linux file association or a repeat
   * launch): opens any files its command line names and brings the existing window to the front.
   * @param argv The second instance's command-line arguments.
   */
  private onSecondInstance(argv: string[]): void {
    for (const filePath of openFilePathsFromArgv(argv, process.defaultApp === true)) {
      this.dispatchOpenPath(filePath);
    }
    // A dormant Studio wakes to its welcome screen; focusing the hidden main window would show it
    // empty.
    if (!this.unparkMain()) {
      this.windows.focusMain();
    }
  }

  /**
   * Routes a file path the operating system asked the application to open: verifies it names a real
   * file, remembers it as user-vouched (the OS action is equivalent to picking it in an open dialog,
   * and the confined read path honours only trusted or in-workspace files), and hands it to the
   * renderer — directly when it is listening, otherwise queued until it drains the pending set.
   * @param filePath The absolute path the operating system supplied.
   */
  private dispatchOpenPath(filePath: string): void {
    try {
      if (!fs.statSync(filePath).isFile()) {
        return;
      }
    } catch {
      return;
    }
    this.trustedPaths.rememberChosen(filePath);
    const window: BrowserWindow | null = this.windows.main();
    if (this.openPathsReady && window !== null && !window.isDestroyed()) {
      window.webContents.send(AppChannel.OpenPath, filePath);
      return;
    }
    this.pendingOpenPaths.push(filePath);
  }

  /**
   * Registers the IPC handlers for renderer-initiated window control requests. Each handler
   * resolves the window from the request sender so it always acts on the requesting window — or, for
   * the window controls, on the child window the request names (see `WindowManager.targetWindow`).
   */
  private registerIpcHandlers(): void {
    ipcMain.on(WindowChannel.Close, (event: IpcMainEvent, name: unknown): void => {
      this.windows.targetWindow(event.sender, name)?.close();
    });

    ipcMain.on(WindowChannel.Minimize, (event: IpcMainEvent, name: unknown): void => {
      this.windows.targetWindow(event.sender, name)?.minimize();
    });

    ipcMain.on(WindowChannel.ToggleMaximize, (event: IpcMainEvent, name: unknown): void => {
      const target: BrowserWindow | null = this.windows.targetWindow(event.sender, name);
      if (target === null) {
        return;
      }

      if (target.isMaximized()) {
        target.unmaximize();
      } else {
        target.maximize();
      }
    });

    ipcMain.handle(
      WindowChannel.IsMaximized,
      (event: IpcMainInvokeEvent, name: unknown): boolean =>
        this.windows.targetWindow(event.sender, name)?.isMaximized() ?? false,
    );

    ipcMain.handle(
      WindowChannel.ModalStandIn,
      (event: IpcMainInvokeEvent, name: unknown): string | null =>
        BrowserWindow.fromWebContents(event.sender) === null
          ? null
          : this.windows.modalStandIn(name),
    );

    ipcMain.on(WindowChannel.Show, (event: IpcMainEvent): void => {
      this.windows.claimMainPresence();
      this.mainWantsHidden = false;
      const targetWindow: BrowserWindow | null = BrowserWindow.fromWebContents(event.sender);
      if (targetWindow !== null) {
        this.windows.showWindow(targetWindow);
      }
    });

    ipcMain.on(WindowChannel.Focus, (event: IpcMainEvent): void => {
      const window: BrowserWindow | null = BrowserWindow.fromWebContents(event.sender);
      // Never a hidden window: raising it would show an empty first window, or wake a parked one.
      if (window !== null && !window.isDestroyed() && window.isVisible() && !window.isFocused()) {
        window.focus();
      }
    });

    ipcMain.on(WindowChannel.Hide, (event: IpcMainEvent): void => {
      this.windows.claimMainPresence();
      const window: BrowserWindow | null = BrowserWindow.fromWebContents(event.sender);
      // A full-screen window hidden in place leaves an empty space behind (the first window hides
      // whenever its last tab goes while other Studio windows are open, #1587): it leaves full
      // screen first.
      this.mainWantsHidden = true;
      if (window?.isFullScreen() === true) {
        // Unless the renderer asked to show it again meanwhile (a tab arrived while it left).
        window.once('leave-full-screen', (): void => {
          if (this.mainWantsHidden) {
            window.hide();
          }
        });
        window.setFullScreen(false);
        return;
      }
      window?.hide();
    });

    ipcMain.on(WindowChannel.SetMovable, (event: IpcMainEvent, movable: unknown): void => {
      if (typeof movable !== 'boolean') {
        return;
      }

      BrowserWindow.fromWebContents(event.sender)?.setMovable(movable);
    });

    ipcMain.on(
      WindowChannel.SetMinimumSize,
      (event: IpcMainEvent, width: unknown, height: unknown): void => {
        const window: BrowserWindow | null = BrowserWindow.fromWebContents(event.sender);
        if (
          window === null ||
          typeof width !== 'number' ||
          typeof height !== 'number' ||
          !Number.isFinite(width) ||
          !Number.isFinite(height)
        ) {
          return;
        }
        this.windows.setLayoutMinimumSize(window, width, height);
      },
    );

    ipcMain.on(
      WindowChannel.SetCaptionSymbolColor,
      (_event: IpcMainEvent, color: unknown): void => {
        // A plain hex colour only: it goes straight to the native overlay, which has no use for the
        // rest of CSS and no way to report a value it could not parse.
        if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
          return;
        }

        this.windows.setOverlaySymbolColor(color);
      },
    );

    ipcMain.on(AppChannel.ConfirmClose, (_event: IpcMainEvent, proceed: unknown): void => {
      this.resolveClose(proceed === true);
    });

    ipcMain.on(AppChannel.StudioWindowCount, (_event: IpcMainEvent, count: unknown): void => {
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
        return;
      }
      this.studioWindowCount = count;
      // The other windows' pages run in the first window's renderer, timers and all: while there are
      // any, the first window must not be slowed down for being hidden or behind them.
      const main: BrowserWindow | null = this.windows.main();
      if (main !== null && !main.isDestroyed()) {
        main.webContents.setBackgroundThrottling(count === 0);
      }
    });

    ipcMain.on(AppChannel.CloseLastWindow, (): void => {
      this.closeLastWindow();
    });

    ipcMain.on(AppChannel.ConfirmPark, (_event: IpcMainEvent, proceed: unknown): void => {
      const resolver: ((proceed: boolean) => void) | null = this.pendingPark;
      this.pendingPark = null;
      resolver?.(proceed === true);
    });

    ipcMain.on(AppChannel.GetDisplayStartup, (event: IpcMainEvent): void => {
      // Synchronous: every value was resolved before the window (and thus this preload) was created.
      event.returnValue = {
        gpuRendering: this.gpuRendering,
        graphicsAcceleration: this.graphicsAcceleration,
        hardwareAccelerationEnabled: this.hardwareAccelerationEnabled,
        // The renderer filters before it forwards, so it needs the floor before its first log.
        logFloor: this.logger.severityFloor,
        homeDir: os.homedir(),
        // The escape hatch past a blocking setup wizard. It rides with the startup facts because the
        // wizard decides whether to run before the first paint, which is too early for the bridge.
        skipSetup: process.env['STUDIO_SKIP_SETUP'] === '1',
        // Mirrored settings that shape the first paint (the corner style) are needed before the
        // renderer has read its own store.
        startupSettings: this.startupSettings,
        // Development-only menu items (developer tools, reload) are left out of a packaged build.
        packaged: app.isPackaged,
        // The versions ride with the startup facts because only main can read the app's own version,
        // and the About dialog needs them all together.
        versions: {
          studio: app.getVersion(),
          electron: process.versions.electron ?? '',
          chromium: process.versions.chrome ?? '',
          node: process.versions.node,
          v8: process.versions.v8,
        },
      };
    });

    // The setup wizard's environment step. The probe set is fixed in the main process and takes no
    // argument; `process.env` is the user's login-shell environment by this point, because
    // hydrateLoginShellEnvironment applied it at startup — which is the whole point of the step, since
    // the PATH Studio was launched with is not the one the user sees.
    // Git's two rows come from the installed version-control plugin, which core asks rather than
    // running git itself (#817).
    ipcMain.handle(SetupChannel.Probe, async (): Promise<readonly SetupProbeResult[]> => [
      ...(await runSetupProbes(process.env)),
      ...(await this.versionControlSetup.probe()),
    ]);

    ipcMain.handle(SetupChannel.GetGitIdentity, (): Promise<GitIdentity | null> => {
      return this.versionControlSetup.getIdentity();
    });

    ipcMain.handle(
      SetupChannel.SetGitIdentity,
      (_event: IpcMainInvokeEvent, identity: unknown): Promise<GitIdentity | null> => {
        // Validated here rather than trusted: the renderer is untrusted, and these two values are
        // written into the user's global git configuration.
        const record: Record<string, unknown> = (identity ?? {}) as Record<string, unknown>;
        const name: unknown = record['name'];
        const email: unknown = record['email'];
        if (typeof name !== 'string' || typeof email !== 'string') {
          return Promise.resolve(null);
        }
        return this.versionControlSetup.setIdentity({ name: name.trim(), email: email.trim() });
      },
    );

    ipcMain.handle(
      AppChannel.SetGraphicsAcceleration,
      (_event: IpcMainInvokeEvent, level: unknown): void => {
        if (level !== 'auto' && level !== 'off' && level !== 'limited' && level !== 'full') {
          return;
        }
        // Kept current, not just persisted: on macOS the window can be closed and re-opened from the
        // dock within the same process, and that new window's preload reads this field to bootstrap
        // its rendering policy. Left at the startup value it would come back at the old level.
        this.graphicsAcceleration = level;
        StartupPreferencesStore.write({ graphicsAcceleration: level });
      },
    );

    ipcMain.handle(
      AppChannel.SetStartupSettings,
      (_event: IpcMainInvokeEvent, settings: unknown): void => {
        const parsed: StartupSettings = parseStartupSettings(settings);
        if (JSON.stringify(parsed) === JSON.stringify(this.startupSettings)) {
          return;
        }
        const zoomChanged: boolean = parsed.interfaceZoom !== this.startupSettings.interfaceZoom;
        this.startupSettings = parsed;
        // Applied at once, to every window: Interface Zoom needs no restart.
        if (zoomChanged) {
          this.windows.applyInterfaceZoom();
        }
        setProjectScanDepth(parsed.projectScanDepth);
        void this.watchModes.update(parsed.pollingFolders, parsed.pollingInterval);
        this.applyLogLimits(parsed);
        systemMonitorContribution.setGpuHistory(parsed.gpuMonitoring);
        StartupPreferencesStore.write({ settings: parsed });
      },
    );

    ipcMain.handle(
      LogChannel.SetLevel,
      (_event: IpcMainInvokeEvent, setting: unknown): Severity => {
        if (!LOG_LEVEL_SETTINGS.includes(setting as LogLevelSetting)) {
          return this.logger.severityFloor;
        }
        const level: LogLevelSetting = setting as LogLevelSetting;
        if (StartupPreferencesStore.read().logLevel !== level) {
          StartupPreferencesStore.write({ logLevel: level });
        }
        const floor: Severity = resolveLogFloor(
          process.env[LOG_LEVEL_ENVIRONMENT_VARIABLE],
          level,
          app.isPackaged,
        );
        if (floor !== this.logger.severityFloor) {
          this.logger.setFloor(floor);
          this.logger.info('logging', `Log level: ${floor}`);
        }
        return floor;
      },
    );

    ipcMain.handle(AppChannel.TakePendingOpenPaths, (): string[] => {
      this.openPathsReady = true;
      return this.pendingOpenPaths.splice(0, this.pendingOpenPaths.length);
    });

    ipcMain.on(AppChannel.Relaunch, (): void => {
      // Quit through the normal close path, so the renderer's confirmations still run, and relaunch
      // only once they have: relaunching first started a second Studio even when the quit was
      // cancelled.
      this.relaunchOnQuit = true;
      app.quit();
    });

    ipcMain.handle(
      ShellChannel.OpenPath,
      (_event: IpcMainInvokeEvent, target: unknown): Promise<string> =>
        typeof target === 'string' && target.length > 0
          ? shell.openPath(target)
          : Promise.resolve('Invalid path'),
    );

    ipcMain.handle(
      ShellChannel.OpenExternal,
      (event: IpcMainInvokeEvent, url: unknown, origin: unknown, browser: unknown): Promise<void> =>
        this.openExternalUrl(
          url,
          event.sender,
          origin === 'studio',
          isBrowserId(browser) ? browser : undefined,
        ),
    );

    ipcMain.handle(
      ShellChannel.ListBrowsers,
      (_event: IpcMainInvokeEvent, refresh: unknown): Promise<readonly BrowserInfo[]> =>
        this.browserLauncher.list(refresh === true),
    );

    ipcMain.handle(
      ShellChannel.IsListening,
      (_event: IpcMainInvokeEvent, url: unknown): Promise<boolean> => isListening(url),
    );

    ipcMain.handle(SecurityChannel.ListRememberedAccess, (): readonly string[] =>
      this.trustedPaths.list(),
    );
    ipcMain.handle(
      SecurityChannel.ForgetRememberedAccess,
      (_event: IpcMainInvokeEvent, target: unknown): readonly string[] => {
        this.trustedPaths.forget(target);
        return this.trustedPaths.list();
      },
    );
    ipcMain.handle(SecurityChannel.ClearRememberedAccess, (): readonly string[] => {
      this.trustedPaths.clear();
      return this.trustedPaths.list();
    });

    ipcMain.handle(ShellChannel.OpenChromiumNotices, async (): Promise<boolean> => {
      const notices: string | null = chromiumNoticesPath(
        process.execPath,
        process.resourcesPath,
        fs.existsSync,
      );
      if (notices === null) {
        this.logger.warn('shell', "Chromium's notices are not installed with this build");
        return false;
      }
      // `openPath` resolves to an error message, empty when the file was handed over.
      return (await shell.openPath(notices)) === '';
    });

    ipcMain.handle(ShellChannel.RevealPath, (_event: IpcMainInvokeEvent, target: unknown): void => {
      if (typeof target === 'string' && target.length > 0) {
        shell.showItemInFolder(target);
      }
    });

    this.logger.useMainWindow((): number | null => this.windows.main()?.webContents.id ?? null);
    this.logger.register();
    this.securityManager.register();
    this.mediaProtocol.register();
    this.printManager.register();
    this.spellingManager.register();
    this.terminalManager.register();
    this.fileManager.register();
    this.editorConfigManager.register();
    this.menuManager.register();
    this.codeRunner.register();
    this.trustAsker.register();
    this.trustManager.register();
    this.versionControlManager.register();
    this.hostingManager.register();
    this.testAdapterManager.register();
    this.liveServerManager.register();
    this.workspaceContext.onRootRemoved((root: string): void =>
      this.liveServerHost.stopWithin(root),
    );
    this.workspaceManager.register();
    // Roots not opened in months, or past the most kept, lose their cached trees; nothing waits on it.
    void this.projectItemsCache.prune();
    this.packageManagerChannels.register();
    this.searchManager.register();
    this.studioStore.register();
    this.boardProjectManager.register();
    this.cloneManager.register();
    this.newProjectManager.register();
    this.decoderHost.register();
    this.binaryAssembler.register();
    this.fileWatcher.register();
    this.directoryWatcher.register();
    this.aiManager.register();
    this.skillHandlers.register();
    this.personaHandlers.register();
    this.libraryTransferHandlers.register();
    this.agentConversationStore.register();
    this.personaLearningService.register();
    this.agentCategoryStore.register();
    this.lspSettingsManager.register();
    this.lspManager.register();
    this.debugManager.register();
    this.debugLaunchResolver.register();

    // Before the contributions activate, because the Plugin Manager is one of them: from its first
    // install on, a plugin updated or removed must not leave its old process serving (#881).
    pluginInstallEvents().on((change: PluginInstallChange): void =>
      this.stopReplacedPlugins(change),
    );

    // Activate the main-process contributions after the hard-wired managers above, alongside (not in
    // place of) them. A failing contribution is isolated by the registry and never aborts startup.
    void this.contributions.activateAll();
  }

  /**
   * Stops what an install or removal left running, in whichever host runs it (#881). The next request
   * starts whatever is installed now, or is refused because nothing is; an agent's live session ends
   * once it is idle, and resumes on the next turn.
   * @param change What was installed or removed.
   */
  private stopReplacedPlugins(change: PluginInstallChange): void {
    const seen: Set<string> = new Set<string>();
    for (const contribution of change.contributions) {
      const key: string = `${contribution.slot}\u0000${contribution.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (contribution.slot === 'hosting') {
        this.hostingHost.restartPlugin(contribution.id);
      } else if (contribution.slot === 'version-control') {
        this.versionControlHost.restartPlugin(contribution.id);
      } else if (contribution.slot === 'package-manager') {
        this.packageManagerHost.restartPlugin(contribution.id);
      } else if (contribution.slot === 'test-adapter') {
        this.testAdapterHost.restartPlugin(contribution.id);
      } else if (contribution.slot === 'live-server') {
        this.liveServerHost.restartPlugin(contribution.id);
      } else if (contribution.slot === 'agent-harness') {
        this.aiManager.retireHarnessSessions(contribution.id);
      } else if (contribution.slot === 'database-engine') {
        databaseContribution.restartEngine(contribution.id);
      }
    }
    this.logger.info(
      'app',
      `${change.pluginId} ${change.kind}; stopped what it left running (${[...seen].length} contribution(s))`,
    );
  }

  /**
   * Hardens a window's web contents: navigation away from the app shell is blocked (external URLs are
   * routed to the system browser instead), and the renderer is never allowed to open new windows.
   * @param contents The web contents to guard.
   */
  private applyWebContentsSecurity(contents: WebContents): void {
    contents.on('will-navigate', (event: ElectronEvent, url: string): void => {
      if (this.isInternalNavigation(url)) {
        return;
      }
      event.preventDefault();
      void this.openExternalUrl(url, contents, false);
    });

    // A frame inside a window — the API Explorer's preview of an HTML response (#1672) — never
    // navigates: its page is written in, not loaded, so a link in it mustn't fetch a page from
    // anywhere. The window's own policy forbids frames from elsewhere too; this holds even so.
    contents.on(
      'will-frame-navigate',
      (details: ElectronEvent<WebContentsWillFrameNavigateEventParams>): void => {
        // Only a navigation that would fetch a page or read a file is stopped — the app's own
        // included, since no frame of it loads either: the frame's own page, written in as
        // `srcdoc`, still loads.
        if (!details.isMainFrame && /^(?:https?|ftp|file):/i.test(details.url)) {
          details.preventDefault();
        }
      },
    );

    contents.setWindowOpenHandler((details: HandlerDetails): WindowOpenHandlerResponse => {
      // The two allowed window.open targets, both same-renderer children the opener scripts
      // directly: an auxiliary panel window (a dock panel popping out with its services intact) and
      // a modal window (one dialog over the window that raised it). Neither carries navigable
      // content of its own, both inherit this window's hardened webPreferences, and both are
      // adopted below (guards, registry, bounds). Everything else stays denied (#116).
      if (details.url === AUX_PANEL_URL) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: this.windows.auxiliaryWindowOptions(details.features),
        };
      }
      if (details.url === MODAL_WINDOW_URL) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: this.windows.modalWindowOptions(
            details.features,
            BrowserWindow.fromWebContents(contents),
            details.frameName,
          ),
        };
      }
      void this.openExternalUrl(details.url, contents, false);
      return { action: 'deny' };
    });

    contents.on(
      'did-create-window',
      (window: BrowserWindow, details: Electron.DidCreateWindowDetails): void => {
        if (details.url === MODAL_WINDOW_URL) {
          this.windows.adoptModalWindow(window, details.frameName);
        } else {
          this.windows.adoptAuxiliaryWindow(window, details.frameName);
        }
      },
    );
  }

  /**
   * Determines whether a navigation target is the app shell itself (its dev server origin, or the
   * packaged file). Any other target is treated as off-shell navigation and blocked.
   * @param target The navigation target URL.
   * @returns Returns true when the target is the app shell.
   */
  private isInternalNavigation(target: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(target);
    } catch {
      return false;
    }
    if (Program.START_URL !== undefined) {
      return parsed.origin === new URL(Program.START_URL).origin;
    }
    return parsed.protocol === 'file:';
  }

  /**
   * Returns the URL when it is a safe external URL to hand to the operating system, or null when it is
   * not a string, not a valid URL, or uses a disallowed scheme.
   * @param url The candidate URL.
   * @returns Returns the URL when safe to open externally; otherwise, null.
   */
  private safeExternalUrl(url: unknown): string | null {
    if (typeof url !== 'string') {
      return null;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    return Program.EXTERNAL_PROTOCOLS.includes(parsed.protocol) ? url : null;
  }

  /**
   * Opens a URL when it is a safe external URL; otherwise does nothing. Asks first when Confirm Before
   * Opening External Links says to: always, or for any link that is not one of Studio's own.
   *
   * This is the one place Studio opens a link (#1060): every renderer's links and every page's own
   * navigation arrive here, so Settings › Browser applies to them all. A web address opens in the
   * browser chosen there, or in the one named this once; the system's default, and anything that is not
   * a web address (`mailto:`), goes to the operating system as it always did, as does an address whose
   * chosen browser is not there or would not start.
   * @param url The candidate URL.
   * @param sender The web contents the link was opened from, which the question is shown over.
   * @param trusted Whether the link is one of Studio's own (help, releases) rather than content.
   * @param browser The browser to use this once instead of Settings' (Browse With), or undefined.
   * @returns Returns a promise that resolves once the URL has been opened (or rejected).
   */
  private async openExternalUrl(
    url: unknown,
    sender: WebContents,
    trusted: boolean,
    browser?: string,
  ): Promise<void> {
    const safe: string | null = this.safeExternalUrl(url);
    if (safe === null) {
      return;
    }
    const confirm: string = this.startupSettings.confirmExternalLinks;
    if (confirm === 'always' || (confirm === 'untrusted' && !trusted)) {
      const answer: Electron.MessageBoxReturnValue = await showMessageBox(
        sender,
        (): BrowserWindow | null => this.windows.main(),
        {
          type: 'question',
          buttons: ['Open', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
          title: 'Open Link',
          message: 'Open this link in your browser?',
          detail: safe,
        },
      );
      if (answer.response !== 0) {
        this.logger.info('shell', 'Opening a link was cancelled');
        return;
      }
    }
    const opened: boolean = await this.browserLauncher.open(safe, {
      choice: this.startupSettings.browser,
      customPath: this.startupSettings.browserPath,
      ...(browser === undefined ? {} : { override: browser }),
    });
    if (!opened) {
      await shell.openExternal(safe);
    }
  }

  /**
   * Installs the bootstrap application menu: the platform's own app menu and nothing else.
   *
   * The real menu is contextual and composed in the renderer, which knows the active tab and what it
   * can do (see {@link MenuManager}); it replaces this one as soon as the renderer publishes it. This
   * stub exists only for the moment between the app becoming ready and the first paint, so macOS has
   * a menu bar rather than none — and deliberately omits the default File/Edit/View roles, whose
   * accelerators would otherwise be live while pointing at nothing the application does.
   */
  private installApplicationMenu(): void {
    const template: MenuItemConstructorOptions[] = [];
    if (process.platform === 'darwin') {
      template.push({ role: 'appMenu' });
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  /**
   * Applies the user's limits on what is logged and kept.
   * @param settings The startup settings.
   */
  private applyLogLimits(settings: StartupSettings): void {
    this.logger.applyLimits({
      liveRecords: settings.liveLogRecords,
      fileSizeMb: settings.logFileSizeMb,
      rotatedCopies: settings.logRotatedCopies,
    });
  }

  /**
   * Handles the app whenReady event.
   */
  private async onReady(): Promise<void> {
    this.logger.info('app', `Studio ready (v${app.getVersion()} on ${process.platform})`);
    this.logger.pruneSessions(this.startupSettings.keepSessionLogsDays);
    this.installApplicationMenu();
    this.registerIpcHandlers();
    // Keep the GPU's history from launch, as GPU Monitoring says, so the System Monitor's longer spans
    // have readings whether or not it is ever opened.
    systemMonitorContribution.setGpuHistory(this.startupSettings.gpuMonitoring);
    // The agent work boards ask the host which claimed issues have finished as a window reads them
    // (#1773): a read on the user's behalf, as the Repository panel's are.
    agentBoardContribution.setHosting(
      <Op extends BoardHostOp>(op: Op, params: HostingParams<Op>): Promise<HostingResponse<Op>> =>
        this.hostingHost.request(op, params, { kind: 'user' }),
    );
    // Resolve the GPU rendering recommendation before the window exists, so the value is ready when
    // the renderer's preload reads it synchronously (before the first paint).
    await this.resolveGpuRenderingRecommendation();
    this.windows.createMainWindow();
    this.logger.info('app', 'Main window created');
    // Windows/Linux deliver OS-opened files as launch arguments (macOS sends open-file events,
    // handled in initialize); queue them for the renderer to drain once it is listening.
    for (const filePath of openFilePathsFromArgv(process.argv, process.defaultApp === true)) {
      this.dispatchOpenPath(filePath);
    }
    app.on('activate', this.onActivate.bind(this));
    app.on('window-all-closed', this.onWindowAllClosed.bind(this));
    app.on('before-quit', this.onBeforeQuit.bind(this));
    // Tear down on will-quit (the final stage) rather than before-quit, so the renderer's save/confirm
    // round-trip runs against a fully-alive subsystem before anything is disposed.
    app.on('will-quit', (): void => this.disposeAll());
  }

  /**
   * Resolves the GPU rendering recommendation reported to the renderer. The recommendation follows
   * the active GPU, since some GPUs (notably the Intel UHD 630) corrupt the GPU-rasterized squircle
   * corner masks the UI uses; the STUDIO_CORNERS environment variable overrides it (`round` forces a
   * reduced recommendation, `squircle` forces the full one). Stored on the instance for the
   * synchronous preload handler to read.
   */
  private async resolveGpuRenderingRecommendation(): Promise<void> {
    const info: GpuInfo | null = await this.getGpuInfoWithTimeout();
    const description: string = this.describeGpu(info);
    let recommendReducedEffects: boolean = this.activeGpuIsIntel(info);

    const override: string | undefined = process.env['STUDIO_CORNERS'];
    if (override === 'round' || override === 'squircle') {
      recommendReducedEffects = override === 'round';
      this.logger.info(
        'startup',
        `Rendering recommendation forced to '${override}' (STUDIO_CORNERS)`,
      );
    } else if (recommendReducedEffects) {
      this.logger.info(
        'startup',
        `Weak GPU detected ('${description}'); recommending reduced effects`,
      );
    }

    this.gpuRendering = { recommendReducedEffects, description };
  }

  /**
   * Determines whether the GPU currently driving the renderer is an Intel GPU. Prefers the device
   * flagged active; when none is flagged (some drivers omit it), falls back to whether any Intel GPU
   * is present, since Chromium renders on the integrated GPU by default on dual-GPU Macs.
   * @param info The GPU information, or null when it could not be obtained.
   * @returns Returns true when the active GPU is an Intel GPU.
   */
  private activeGpuIsIntel(info: GpuInfo | null): boolean {
    const devices: GpuDevice[] = info?.gpuDevice ?? [];
    if (devices.length === 0) {
      return false;
    }
    const active: GpuDevice | undefined = devices.find(
      (device: GpuDevice): boolean => device.active === true,
    );
    if (active !== undefined) {
      return active.vendorId === Program.INTEL_GPU_VENDOR_ID;
    }
    return devices.some(
      (device: GpuDevice): boolean => device.vendorId === Program.INTEL_GPU_VENDOR_ID,
    );
  }

  /**
   * Builds a human-readable description of the active GPU for the settings hint, preferring the
   * OpenGL renderer string and falling back to a vendor name derived from the active device.
   * @param info The GPU information, or null when it could not be obtained.
   * @returns Returns the GPU description, or an empty string when it could not be identified.
   */
  private describeGpu(info: GpuInfo | null): string {
    const glRenderer: string | undefined = info?.auxAttributes?.glRenderer;
    if (typeof glRenderer === 'string' && glRenderer.trim().length > 0) {
      return glRenderer.trim();
    }
    const devices: GpuDevice[] = info?.gpuDevice ?? [];
    const device: GpuDevice | undefined =
      devices.find((candidate: GpuDevice): boolean => candidate.active === true) ?? devices[0];
    return device !== undefined ? (Program.GPU_VENDOR_NAMES[device.vendorId ?? 0] ?? '') : '';
  }

  /**
   * Fetches GPU information, racing it against a timeout so a slow or stalled GPU process can never
   * wedge window creation. Resolves null when the timeout wins or the lookup fails.
   * @returns Returns the GPU information, or null on timeout or error.
   */
  private getGpuInfoWithTimeout(): Promise<GpuInfo | null> {
    const gpuInfo: Promise<GpuInfo | null> = (app.getGPUInfo('complete') as Promise<GpuInfo>).catch(
      (): null => null,
    );
    const timeout: Promise<null> = new Promise<null>((resolve: (value: null) => void): void => {
      setTimeout((): void => resolve(null), Program.GPU_INFO_TIMEOUT_MS);
    });
    return Promise.race([gpuInfo, timeout]);
  }

  /**
   * Builds the context a main-process contribution is handed at activation: IPC registered through it
   * is tracked (and removed automatically on disposal), pushes target the main window, and permissions
   * resolve through the broker — the declared set is the ceiling, and a refusal throws a
   * {@link PermissionDeniedError} rather than returning nothing. Every entry in the static manifest is
   * first-party; the loader (#295) will tag discovered contributions third-party.
   * @param contribution The contribution the context is being built for.
   * @param track The tracker owning the contribution's IPC registrations.
   * @returns Returns the contribution context.
   */
  private makeContributionContext(
    contribution: MainContribution,
    track: TrackedIpc,
  ): ContributionContext {
    const declared: ReadonlySet<PermissionId> = sanitizePermissions(contribution.permissions);
    return {
      handle: (channel: string, handler: InvokeHandler): void => track.handle(channel, handler),
      on: (channel: string, listener: ContributionListener): void => track.on(channel, listener),
      send: (channel: string, ...payload: unknown[]): void => {
        const window: BrowserWindow | null = this.windows.main();
        if (window !== null && !window.isDestroyed()) {
          window.webContents.send(channel, ...payload);
        }
      },
      permission: <T>(request: PermissionId): T =>
        this.permissionBroker.resolve<T>(
          { contributionId: contribution.id, origin: 'first-party', declared },
          request,
        ),
      mainWindow: (): BrowserWindow | null => this.windows.main(),
      log: this.contributionLogger(contribution.id),
    };
  }

  /**
   * Records one permission grant or denial to the log, namespaced under `permissions`. A grant is
   * informational; a denial is a warning so refused privileged access is visible in the log.
   * @param entry The audit record from the broker.
   */
  private auditPermission(entry: PermissionAuditEntry): void {
    const log: ContributionLogger = this.contributionLogger('permissions');
    const line: string = `${entry.contributionId} → ${entry.permission}: ${entry.decision} (${entry.source})`;
    if (entry.decision === 'allow') {
      log.info(line);
    } else {
      log.warn(line);
    }
  }

  /**
   * Adapts the application {@link Logger} to the narrow {@link ContributionLogger} a contribution
   * sees, prefixing every line with the contribution's id so its output is attributable.
   * @param id The contribution id (or `contributions` for the registry itself).
   * @returns Returns the namespaced logger.
   */
  private contributionLogger(id: string): ContributionLogger {
    const emit: (level: 'info' | 'warn' | 'error', message: string, details: unknown[]) => void = (
      level: 'info' | 'warn' | 'error',
      message: string,
      details: unknown[],
    ): void => {
      const suffix: string = details.length > 0 ? ` ${details.map(String).join(' ')}` : '';
      this.logger.log({
        origin: 'main',
        severity: consoleLevelToSeverity(level),
        source: id,
        message: `${message}${suffix}`,
      });
    };
    return {
      error: (message: string, ...details: unknown[]): void => emit('error', message, details),
      warn: (message: string, ...details: unknown[]): void => emit('warn', message, details),
      info: (message: string, ...details: unknown[]): void => emit('info', message, details),
    };
  }

  /**
   * Disposes every subsystem that owns OS resources. Called once at shutdown.
   */
  private disposeAll(): void {
    this.logger.info('app', 'Shutting down; disposing subsystems');
    this.terminalManager.disposeAll();
    this.codeRunner.dispose();
    this.decoderHost.dispose();
    this.versionControlManager.dispose();
    this.packageManagerHost.dispose();
    this.testAdapterManager.dispose();
    this.liveServerManager.dispose();
    this.hostingManager.dispose();
    this.fileWatcher.disposeAll();
    this.directoryWatcher.disposeAll();
    this.aiManager.disposeAll();
    this.lspManager.disposeAll();
    this.debugManager.disposeAll();
    this.projectItemsCache.flushSync();
    void this.contributions.disposeAll();
    // Last, after the disposals above have logged their own records: land everything the logger has
    // coalesced, so a session's final records are never lost to the flush window.
    this.logger.flush();
  }

  /**
   * Intercepts a window close (the OS close button or the in-app close command), holding it until the
   * renderer confirms it is safe to quit. Once confirmed, the close passes straight through.
   * @param event The close event, prevented while confirmation is sought.
   */
  private onWindowClose(event: ElectronEvent): void {
    if (this.quitConfirmed) {
      return;
    }
    event.preventDefault();
    // Other Studio windows carry on (#1587): the first window's tabs close, and with none left the
    // window hides, its renderer still running the others.
    if (this.studioWindowCount > 0) {
      this.logger.info('lifecycle', 'First window closed; Studio carries on in its other windows');
      this.windows.main()?.webContents.send(AppChannel.RequestCloseWindow);
      return;
    }
    this.closeLastWindow();
  }

  /**
   * Closes Studio's last window: quits, or on macOS keeps Studio running in the Dock when the user
   * chose that.
   */
  private closeLastWindow(): void {
    if (
      process.platform === 'darwin' &&
      this.startupSettings.quitWhenLastWindowCloses === 'keep-running'
    ) {
      void this.beginPark();
      return;
    }
    void this.beginQuit();
  }

  /**
   * Closes the main window the macOS way, keeping Studio running in the Dock. The renderer is asked
   * first: it confirms running work and unsaved changes as quitting does, closes every tab and goes
   * dormant, so nothing is on screen until the Dock icon wakes it to the welcome screen. The window
   * itself is hidden rather than destroyed, since the renderer in it is Studio. A cancellation leaves
   * the window open.
   * @returns Returns a promise that resolves once the decision has been handled.
   */
  private async beginPark(): Promise<void> {
    const window: BrowserWindow | null = this.windows.main();
    if (this.confirming || window === null || window.isDestroyed()) {
      return;
    }
    this.confirming = true;
    const proceed: boolean = await new Promise<boolean>(
      (resolve: (proceed: boolean) => void): void => {
        // A renderer that does not answer keeps its window: hiding it would hide its tabs too.
        const timer: NodeJS.Timeout = setTimeout((): void => {
          this.pendingPark = null;
          resolve(false);
        }, Program.CLOSE_CONFIRM_TIMEOUT_MS);
        this.pendingPark = (answer: boolean): void => {
          clearTimeout(timer);
          resolve(answer);
        };
        window.webContents.send(AppChannel.RequestPark);
      },
    );
    this.confirming = false;
    if (!proceed || window.isDestroyed()) {
      return;
    }
    this.logger.info('lifecycle', 'Main window closed; Studio keeps running');
    this.mainParked = true;
    // Anything that shows the window again (a file opened from the Finder) ends the dormancy.
    window.once('show', (): void => {
      this.mainParked = false;
    });
    // A full-screen window hidden in place leaves an empty space behind; it leaves full screen first.
    if (window.isFullScreen()) {
      window.once('leave-full-screen', (): void => window.hide());
      window.setFullScreen(false);
      return;
    }
    window.hide();
  }

  /**
   * Wakes Studio after its window was closed while it kept running: the renderer shows the welcome
   * screen, as at a cold start, rather than the main window.
   * @returns Returns true when Studio was dormant and has been woken.
   */
  private unparkMain(): boolean {
    const window: BrowserWindow | null = this.windows.main();
    if (!this.mainParked || window === null || window.isDestroyed()) {
      return false;
    }
    this.mainParked = false;
    this.logger.info('lifecycle', 'Studio woken from the Dock');
    window.webContents.send(AppChannel.Wake);
    return true;
  }

  /**
   * Intercepts an application quit (Cmd+Q, the menu, or a programmatic quit), holding it until the
   * renderer confirms it is safe to quit. Once confirmed, the quit passes straight through.
   * @param event The before-quit event, prevented while confirmation is sought.
   */
  private onBeforeQuit(event: ElectronEvent): void {
    if (this.quitConfirmed) {
      return;
    }
    event.preventDefault();
    void this.beginQuit();
  }

  /**
   * Runs the close-confirmation round-trip once (shared by the window-close and before-quit paths) and,
   * on approval, quits the application — which then tears down on will-quit. A cancellation leaves the
   * window open.
   * @returns Returns a promise that resolves once the decision has been handled.
   */
  private async beginQuit(): Promise<void> {
    if (this.confirming) {
      return;
    }
    this.confirming = true;
    const proceed: boolean = await this.requestRendererClose();
    if (proceed) {
      // The renderer has saved its conversations; make sure they reach the disk before it goes.
      await this.agentConversationStore.flush();
    }
    this.confirming = false;
    if (proceed) {
      this.quitConfirmed = true;
      // The other windows go without being asked: a Studio window asks about its tabs as it closes
      // (#1587), and a renderer that ran out of time to answer has not let them go, so their asking
      // would stop the quit.
      this.windows.closeAllSecondaryWindows();
      if (this.relaunchOnQuit) {
        app.relaunch();
      }
      app.quit();
    }
    this.relaunchOnQuit = false;
  }

  /**
   * Sends a close request to the renderer and resolves with its decision, defaulting to quitting when
   * no window is available or the renderer does not answer in time.
   * @returns Returns true when the application may quit.
   */
  private requestRendererClose(): Promise<boolean> {
    const window: BrowserWindow | null = this.windows.main();
    if (window === null) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve: (proceed: boolean) => void): void => {
      const timer: NodeJS.Timeout = setTimeout((): void => {
        this.pendingClose = null;
        resolve(true);
      }, Program.CLOSE_CONFIRM_TIMEOUT_MS);
      this.pendingClose = (proceed: boolean): void => {
        clearTimeout(timer);
        resolve(proceed);
      };
      window.webContents.send(AppChannel.RequestClose);
    });
  }

  /**
   * Resolves the in-flight close request with the renderer's decision.
   * @param proceed True when the window may close.
   */
  private resolveClose(proceed: boolean): void {
    const resolver: ((proceed: boolean) => void) | null = this.pendingClose;
    this.pendingClose = null;
    resolver?.(proceed);
  }

  /**
   * Handles the app onActivate event.
   */
  private onActivate(): void {
    if (this.unparkMain()) {
      return;
    }
    if (this.windows.main() === null) this.windows.createMainWindow();
  }

  /**
   * Handles the app onWindowAllClosed event.
   */
  private onWindowAllClosed(): void {
    if (process.platform !== 'darwin') app.quit();
  }

  /**
   * Runs the program.
   */
  public static run(): void {
    // A GUI launch inherits only launchd's minimal environment and never sources the user's shell
    // profile, so exports such as `GITHUB_TOKEN` and an enriched `PATH` would be missing from the
    // agent's Bash and the terminal. Hydrate `process.env` before any manager reads it (the managers
    // resolve their env lazily at spawn time, and this runs ahead of every field initializer).
    // Remembered between launches, so a cold start does not wait on the shell's profile (audit P2).
    hydrateLoginShellEnvironment(path.join(app.getPath('userData'), 'shell-environment.json'));
    // After the shell's PATH is in place, since that is usually the only one Python is on. Not
    // awaited: nothing at start-up needs the answer, and a debug session is minutes away.
    void hydratePythonRuntime();
    new Program();
  }
}

/**
 * Builds how to run a version-control plugin's JavaScript entry point: through the Electron binary in
 * Node mode, as decoders and harnesses are, so a plugin shipped as a bundle needs no Node on the
 * machine.
 * @param entryPoint The entry point to run.
 * @returns Returns the command, arguments and environment.
 */
function versionControlNodeRuntime(entryPoint: string): NodeRuntimeSpec {
  return pluginNodeRuntime(entryPoint);
}

Program.run();
