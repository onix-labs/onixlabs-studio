import {
  CUSTOM_BROWSER,
  SYSTEM_BROWSER,
  sanitizeBrowserPath,
  webAddress,
  type BrowserInfo,
} from '@shared/api/browsers';
import {
  detectBrowsers,
  MAC_OPEN,
  type BrowserProbe,
  type DetectedBrowser,
  type DetectionEnvironment,
} from './browser-detection';

/**
 * Starts a browser: the program, then its arguments, the last of them the address.
 * @param executable The program.
 * @param args Its arguments.
 * @returns Returns a promise of whether the program started.
 */
export type BrowserStarter = (executable: string, args: readonly string[]) => Promise<boolean>;

/**
 * Notes what the launcher did, for the log.
 * @param message What happened.
 */
export type BrowserLog = (message: string) => void;

/**
 * Describes the browser an address opens in: the user's choice in Settings, and this once's override.
 */
export interface BrowserSelection {
  /**
   * Gets Settings › Browser's choice: `system`, `custom` or a detected browser's identifier.
   */
  readonly choice: string;

  /**
   * Gets the program Settings › Browser points at, used when the choice is `custom`.
   */
  readonly customPath: string;

  /**
   * Gets the browser to use this once instead (Browse With, or a run configuration's own), or undefined
   * to follow Settings.
   */
  readonly override?: string;
}

/**
 * Finds the browsers on the machine and opens web addresses in the one chosen (#1060). Only a plain
 * `http:` or `https:` address is ever handed to a browser, as a single argument to a program started
 * directly (never through a shell); anything else, and the system's own choice, is left to the caller,
 * which hands it to the operating system as Studio always did.
 */
export class BrowserLauncher {
  /**
   * Holds where detection looks.
   */
  private readonly environment: DetectionEnvironment;

  /**
   * Holds what reads the machine.
   */
  private readonly probe: BrowserProbe;

  /**
   * Holds what starts a browser.
   */
  private readonly start: BrowserStarter;

  /**
   * Holds what notes the launcher's decisions.
   */
  private readonly log: BrowserLog;

  /**
   * Holds the browsers found, once looked for: detection runs once, not on every link.
   */
  private detected: Promise<readonly DetectedBrowser[]> | undefined;

  /**
   * Initializes a new instance of the {@link BrowserLauncher} class.
   * @param environment Where detection looks.
   * @param probe What reads the machine.
   * @param start What starts a browser.
   * @param log What notes the launcher's decisions.
   */
  public constructor(
    environment: DetectionEnvironment,
    probe: BrowserProbe,
    start: BrowserStarter,
    log: BrowserLog,
  ) {
    this.environment = environment;
    this.probe = probe;
    this.start = start;
    this.log = log;
  }

  /**
   * Lists the browsers on the machine, as the renderer offers them.
   * @param refresh Whether to look again rather than use what was found before.
   * @returns Returns the browsers.
   */
  public async list(refresh: boolean = false): Promise<readonly BrowserInfo[]> {
    const browsers: readonly DetectedBrowser[] = await this.browsers(refresh);
    return browsers.map((browser: DetectedBrowser): BrowserInfo => ({
      id: browser.id,
      name: browser.name,
      location: browser.location,
    }));
  }

  /**
   * Opens an address in the browser selected, when that is not the system's default.
   * @param url The address, already checked as a safe external URL by the caller.
   * @param selection The browser chosen.
   * @returns Returns true when a browser was started for the address; false when the caller should
   * hand it to the operating system: the system's default is chosen, the address is not a web address
   * (`mailto:`), or the chosen browser is not there or would not start.
   */
  public async open(url: string, selection: BrowserSelection): Promise<boolean> {
    const address: string | undefined = webAddress(url);
    const choice: string = selection.override ?? selection.choice;
    if (address === undefined || choice === SYSTEM_BROWSER) {
      return false;
    }
    let command: { readonly executable: string; readonly args: readonly string[] } | undefined;
    if (choice === CUSTOM_BROWSER) {
      const path: string = sanitizeBrowserPath(selection.customPath);
      command = path.length > 0 ? this.commandForPath(path) : undefined;
    } else {
      command = (await this.browsers(false)).find(
        (browser: DetectedBrowser): boolean => browser.id === choice,
      );
    }
    if (command === undefined) {
      this.log(`The browser '${choice}' was not found; opening with the system's default`);
      return false;
    }
    const started: boolean = await this.start(command.executable, [...command.args, address]);
    if (!started) {
      this.log(`The browser '${choice}' did not start; opening with the system's default`);
    }
    return started;
  }

  /**
   * Gets how a program at the user's path is started: an application bundle on macOS through `open`,
   * anything else directly.
   * @param path The program's path.
   * @returns Returns the program and the arguments before the address.
   */
  private commandForPath(path: string): {
    readonly executable: string;
    readonly args: readonly string[];
  } {
    return this.environment.platform === 'darwin' && /\.app\/?$/i.test(path)
      ? { executable: MAC_OPEN, args: ['-a', path] }
      : { executable: path, args: [] };
  }

  /**
   * Gets the browsers found, looking for them the first time or when asked to again.
   * @param refresh Whether to look again.
   * @returns Returns the browsers.
   */
  private browsers(refresh: boolean): Promise<readonly DetectedBrowser[]> {
    if (this.detected === undefined || refresh) {
      this.detected = detectBrowsers(this.environment, this.probe).catch(
        (error: unknown): readonly DetectedBrowser[] => {
          this.log(`Looking for browsers failed: ${String(error)}`);
          return [];
        },
      );
    }
    return this.detected;
  }
}
