import { sanitizeBrowserChoice, sanitizeBrowserPath, SYSTEM_BROWSER } from '@shared/api/browsers';
import {
  DEFAULT_INTERFACE_ZOOM,
  parseInterfaceZoom,
  type InterfaceZoom,
} from '@shared/api/interface-zoom';
import {
  DEFAULT_POLLING_INTERVAL,
  sanitizePollingFolders,
  sanitizePollingInterval,
} from './polling-folders';

/**
 * What happens on macOS when the last window closes: Studio keeps running in the dock (the platform's
 * convention), or quits.
 */
export type QuitWhenLastWindowCloses = 'keep-running' | 'quit';

/**
 * How large the main window opens: as it was last left, at the default size centred on the screen,
 * or maximised.
 */
export type WindowSizeOnLaunch = 'remember' | 'default' | 'maximised';

/**
 * How the interface's corners are drawn. Automatic draws squircles when graphics acceleration is at
 * Full and rounded corners below it; the others fix the shape whatever the acceleration.
 */
export type CornerStyle = 'automatic' | 'squircle' | 'rounded' | 'square';

/**
 * The language the interface is shown in. System follows the operating system's preferred languages,
 * falling back to English when none of them is one Studio speaks; Pseudo is a test language that
 * accents and stretches every translated string, so untranslated text and clipped layouts stand out.
 * Chinese is Simplified Chinese (`zh-Hans`), named by its script rather than a region, since it is
 * read in mainland China, Singapore and Malaysia alike. Traditional Chinese is `zh-Hant`, for Taiwan,
 * Hong Kong and Macau.
 */
export type InterfaceLanguage =
  | 'system'
  | 'en'
  | 'fr'
  | 'es'
  | 'de'
  | 'zh-Hans'
  | 'ar'
  | 'zh-Hant'
  | 'ja'
  | 'he'
  | 'pt-BR'
  | 'ko'
  | 'pseudo';

/**
 * When opening a link in the browser asks first: never, only for links from content Studio did not
 * write (agent output, Markdown, web and server content), or always.
 */
export type ConfirmExternalLinks = 'never' | 'untrusted' | 'always';

/**
 * What happens to an Ollama server Studio started, when Studio quits: Automatic stops Studio's own
 * private copy and leaves the user's install running.
 */
export type OllamaStopOnQuit = 'automatic' | 'always' | 'never';

/**
 * When Studio starts the Ollama runtime.
 */
export type OllamaStart = 'manual' | 'needed' | 'launch';

/**
 * Defines the settings the main process has to know before any window exists, or while none does.
 *
 * Settings live in the renderer's store, which the main process cannot reach at launch. Each of these
 * is mirrored to the main process whenever it changes (see `StartupSettingsMirror`), persisted beside
 * the other startup preferences, and handed back to every new window with the startup facts, so a
 * setting that shapes the first paint is in force before the renderer has read its own store.
 */
export interface StartupSettings {
  /**
   * Gets what happens on macOS when the last window closes.
   */
  readonly quitWhenLastWindowCloses: QuitWhenLastWindowCloses;

  /**
   * Gets how large the main window opens.
   */
  readonly windowSizeOnLaunch: WindowSizeOnLaunch;

  /**
   * Gets whether a window left in full screen opens in full screen again.
   */
  readonly restoreFullScreen: boolean;

  /**
   * Gets how the interface's corners are drawn, needed before the first paint so the corners never
   * change shape as the renderer starts.
   */
  readonly cornerStyle: CornerStyle;

  /**
   * Gets the language the interface is shown in, needed before the renderer's code loads: its text is
   * translated as each module is first read, so the translations have to be in place before then.
   */
  readonly language: InterfaceLanguage;

  /**
   * Gets how large the interface is drawn. The main process sets the zoom of every window's web
   * contents, so it needs the level as each window is created, before the renderer has read its store.
   */
  readonly interfaceZoom: InterfaceZoom;

  /**
   * Gets when opening a link in the browser asks first. The main process opens every link, including
   * the ones a page navigates to by itself, so it is the one that asks.
   */
  readonly confirmExternalLinks: ConfirmExternalLinks;

  /**
   * Gets the browser web addresses open in (#1060): `system` for the system's default, `custom` for
   * {@link browserPath}, or a detected browser's identifier. The main process opens every link.
   */
  readonly browser: string;

  /**
   * Gets the program a `custom` {@link browser} names, empty when none is set.
   */
  readonly browserPath: string;

  /**
   * Gets whether the first write of a folder's `.studio` files adds the per-developer file to the
   * folder's `.gitignore`. The main process does the writing.
   */
  readonly addStudioUserFileToGitignore: boolean;

  /**
   * Gets how many folder levels are searched for .NET projects where there is no solution. The main
   * process builds the project model.
   */
  readonly projectScanDepth: number;

  /**
   * Gets the size the rolling log file reaches before it rotates, in MB. The main process writes the
   * log from the first line of a launch, before any renderer exists.
   */
  readonly logFileSizeMb: number;

  /**
   * Gets how many rotated log files are kept.
   */
  readonly logRotatedCopies: number;

  /**
   * Gets how many days a past session's log is kept, 0 for ever.
   */
  readonly keepSessionLogsDays: number;

  /**
   * Gets how many of the running session's log records are held in memory.
   */
  readonly liveLogRecords: number;

  /**
   * Gets the address the user set for the container engine, empty for discovery. Main resolves the
   * engine as it starts, with no window open.
   */
  readonly containerEngineAddress: string;

  /**
   * Gets the Ollama server's address, which the environment's overrides.
   */
  readonly ollamaAddress: string;

  /**
   * Gets the folder Ollama keeps models in, empty for its own default.
   */
  readonly ollamaModelsFolder: string;

  /**
   * Gets the folder Studio installs its own Ollama in, empty for under the user data.
   */
  readonly ollamaRuntimeFolder: string;

  /**
   * Gets what happens to a server Studio started, when Studio quits.
   */
  readonly ollamaStopOnQuit: OllamaStopOnQuit;

  /**
   * Gets when Studio starts the runtime.
   */
  readonly ollamaStart: OllamaStart;

  /**
   * Gets how long a model stays loaded after its last use, in minutes; -1 until Studio quits.
   */
  readonly ollamaKeepAliveMinutes: number;

  /**
   * Gets the folder the skill library lives in, empty for under the user data.
   */
  readonly skillLibraryFolder: string;

  /**
   * Gets whether the GPU is read at all (the System Monitor's GPU Monitoring), which the main process
   * follows from launch to keep the GPU's history.
   */
  readonly gpuMonitoring: boolean;

  /**
   * Gets the folders whose files are polled instead of watched natively (#1254). The main process runs
   * every watcher, and a language server or a workspace can start watching before any window has read
   * its settings.
   */
  readonly pollingFolders: readonly string[];

  /**
   * Gets how often a polled folder is checked, in seconds.
   */
  readonly pollingInterval: number;
}

/**
 * Holds the startup settings in force before the renderer has mirrored any.
 */
export const DEFAULT_STARTUP_SETTINGS: StartupSettings = {
  quitWhenLastWindowCloses: 'keep-running',
  windowSizeOnLaunch: 'remember',
  restoreFullScreen: true,
  cornerStyle: 'automatic',
  language: 'system',
  interfaceZoom: DEFAULT_INTERFACE_ZOOM,
  confirmExternalLinks: 'never',
  browser: SYSTEM_BROWSER,
  browserPath: '',
  addStudioUserFileToGitignore: true,
  projectScanDepth: 2,
  logFileSizeMb: 5,
  logRotatedCopies: 5,
  keepSessionLogsDays: 30,
  liveLogRecords: 5000,
  containerEngineAddress: '',
  ollamaAddress: '127.0.0.1:11434',
  ollamaModelsFolder: '',
  ollamaRuntimeFolder: '',
  ollamaStopOnQuit: 'automatic',
  ollamaStart: 'needed',
  ollamaKeepAliveMinutes: 5,
  skillLibraryFolder: '',
  gpuMonitoring: true,
  pollingFolders: [],
  pollingInterval: DEFAULT_POLLING_INTERVAL,
};

/**
 * Picks a value from a closed set, falling back when the candidate is not one of them.
 * @param candidate The value read from an untrusted source.
 * @param allowed The values accepted.
 * @param fallback The value used otherwise.
 * @returns Returns the candidate when it is allowed, otherwise the fallback.
 */
function oneOf<T extends string | number>(
  candidate: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return (allowed as readonly unknown[]).includes(candidate) ? (candidate as T) : fallback;
}

/**
 * Reads a text setting.
 * @param candidate The stored value.
 * @param fallback The value used when it is not text.
 * @returns Returns the text.
 */
function text(candidate: unknown, fallback: string): string {
  return typeof candidate === 'string' ? candidate : fallback;
}

/**
 * Reads startup settings from an untrusted value (a persisted file, or a renderer's message), so a
 * hand-edited or corrupt entry degrades to its default rather than reaching the rest of the app.
 * @param raw The value to read.
 * @returns Returns fully populated startup settings.
 */
export function parseStartupSettings(raw: unknown): StartupSettings {
  const record: Record<string, unknown> =
    raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const defaults: StartupSettings = DEFAULT_STARTUP_SETTINGS;
  return {
    quitWhenLastWindowCloses: oneOf<QuitWhenLastWindowCloses>(
      record['quitWhenLastWindowCloses'],
      ['keep-running', 'quit'],
      defaults.quitWhenLastWindowCloses,
    ),
    windowSizeOnLaunch: oneOf<WindowSizeOnLaunch>(
      record['windowSizeOnLaunch'],
      ['remember', 'default', 'maximised'],
      defaults.windowSizeOnLaunch,
    ),
    restoreFullScreen:
      typeof record['restoreFullScreen'] === 'boolean'
        ? record['restoreFullScreen']
        : defaults.restoreFullScreen,
    cornerStyle: oneOf<CornerStyle>(
      record['cornerStyle'],
      ['automatic', 'squircle', 'rounded', 'square'],
      defaults.cornerStyle,
    ),
    language: oneOf<InterfaceLanguage>(
      record['language'],
      [
        'system',
        'en',
        'fr',
        'es',
        'de',
        'zh-Hans',
        'ar',
        'zh-Hant',
        'ja',
        'he',
        'pt-BR',
        'ko',
        'pseudo',
      ],
      defaults.language,
    ),
    interfaceZoom: parseInterfaceZoom(record['interfaceZoom']),
    confirmExternalLinks: oneOf<ConfirmExternalLinks>(
      record['confirmExternalLinks'],
      ['never', 'untrusted', 'always'],
      defaults.confirmExternalLinks,
    ),
    browser: sanitizeBrowserChoice(record['browser']),
    browserPath: sanitizeBrowserPath(record['browserPath']),
    addStudioUserFileToGitignore:
      typeof record['addStudioUserFileToGitignore'] === 'boolean'
        ? record['addStudioUserFileToGitignore']
        : defaults.addStudioUserFileToGitignore,
    projectScanDepth:
      Number.isSafeInteger(record['projectScanDepth']) && (record['projectScanDepth'] as number) > 0
        ? (record['projectScanDepth'] as number)
        : defaults.projectScanDepth,
    logFileSizeMb: oneOf<number>(record['logFileSizeMb'], [5, 10, 50], defaults.logFileSizeMb),
    logRotatedCopies: oneOf<number>(
      record['logRotatedCopies'],
      [3, 5, 10],
      defaults.logRotatedCopies,
    ),
    keepSessionLogsDays: oneOf<number>(
      record['keepSessionLogsDays'],
      [7, 30, 90, 0],
      defaults.keepSessionLogsDays,
    ),
    liveLogRecords: oneOf<number>(
      record['liveLogRecords'],
      [1000, 5000, 20_000, 50_000],
      defaults.liveLogRecords,
    ),
    containerEngineAddress: text(record['containerEngineAddress'], defaults.containerEngineAddress),
    ollamaAddress: text(record['ollamaAddress'], defaults.ollamaAddress),
    ollamaModelsFolder: text(record['ollamaModelsFolder'], defaults.ollamaModelsFolder),
    ollamaRuntimeFolder: text(record['ollamaRuntimeFolder'], defaults.ollamaRuntimeFolder),
    ollamaStopOnQuit: oneOf<OllamaStopOnQuit>(
      record['ollamaStopOnQuit'],
      ['automatic', 'always', 'never'],
      defaults.ollamaStopOnQuit,
    ),
    ollamaStart: oneOf<OllamaStart>(
      record['ollamaStart'],
      ['manual', 'needed', 'launch'],
      defaults.ollamaStart,
    ),
    ollamaKeepAliveMinutes: oneOf<number>(
      record['ollamaKeepAliveMinutes'],
      [1, 5, 30, -1],
      defaults.ollamaKeepAliveMinutes,
    ),
    skillLibraryFolder: text(record['skillLibraryFolder'], defaults.skillLibraryFolder),
    gpuMonitoring:
      typeof record['gpuMonitoring'] === 'boolean'
        ? record['gpuMonitoring']
        : defaults.gpuMonitoring,
    pollingFolders: sanitizePollingFolders(record['pollingFolders']),
    pollingInterval: sanitizePollingInterval(record['pollingInterval']),
  };
}
