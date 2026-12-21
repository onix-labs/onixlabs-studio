import { inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import {
  CUSTOM_BROWSER,
  isBrowserId,
  SYSTEM_BROWSER,
  type BrowserInfo,
} from '@shared/api/browsers';
import type { MenuItem } from '@shared/angular/components/menu/menu';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { Shell } from '@shared/angular/services/shell/shell';

/**
 * Holds the identifier of the Browse With row, whose children are the browsers.
 */
export const BROWSE_WITH_MENU: string = 'browse-with';

/**
 * Holds the prefix of each Browse With child's identifier, before the browser's own.
 */
const BROWSE_WITH_PREFIX: string = `${BROWSE_WITH_MENU}:`;

/**
 * The browsers web addresses can open in (#1060), for the renderer: the ones found on the machine, and
 * the Browse With submenu offered wherever Studio opens a web address, which opens one in another
 * browser just that once. Opening itself goes through {@link Shell.openExternal}, whose main-process end
 * applies Settings › Browser to every link.
 */
@Service()
export class Browsers {
  /**
   * Holds the shell client, which asks the main process for the browsers.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds the settings, whose Browser choice Browse With marks.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the browsers found, empty until the main process answers.
   */
  private readonly found: WritableSignal<readonly BrowserInfo[]> = signal<readonly BrowserInfo[]>(
    [],
  );

  /**
   * Holds the request for the browsers in flight, so callers share it.
   */
  private loading: Promise<void> | undefined;

  /**
   * Gets the browsers found on the machine.
   */
  public readonly detected: Signal<readonly BrowserInfo[]> = this.found.asReadonly();

  /**
   * Initializes the service, asking for the browsers once so the first menu that offers them has them.
   */
  public constructor() {
    void this.load();
  }

  /**
   * Asks the main process for the browsers on the machine.
   * @param refresh Whether the main process looks again (the Settings page does, so a browser installed
   * since Studio started is offered).
   * @returns Returns a promise that resolves once the list is in.
   */
  public load(refresh: boolean = false): Promise<void> {
    if (this.loading === undefined || refresh) {
      this.loading = this.fetch(refresh);
    }
    return this.loading;
  }

  /**
   * Builds the Browse With row: the system's default, every browser found and, when Settings names one,
   * the user's own program, with the one Settings chooses marked.
   * @returns Returns the row, whose children are chosen through {@link browserOfMenuChoice}.
   */
  public browseWithItem(): MenuItem {
    const chosen: string = this.settings.get('browser.browser');
    const customPath: string = this.settings.get('browser.customPath');
    const children: MenuItem[] = [
      {
        id: `${BROWSE_WITH_PREFIX}${SYSTEM_BROWSER}`,
        label: $localize`:Browse With choice, the operating system's default browser:System Default`,
        active: chosen === SYSTEM_BROWSER,
      },
      ...this.found().map((browser: BrowserInfo): MenuItem => ({
        id: `${BROWSE_WITH_PREFIX}${browser.id}`,
        label: browser.name,
        active: chosen === browser.id,
      })),
    ];
    if (customPath.length > 0) {
      children.push({
        id: `${BROWSE_WITH_PREFIX}${CUSTOM_BROWSER}`,
        label: programName(customPath),
        active: chosen === CUSTOM_BROWSER,
      });
    }
    return {
      id: BROWSE_WITH_MENU,
      label: $localize`:Submenu that opens a link in a browser chosen just this once:Browse With`,
      children,
    };
  }

  /**
   * Reads the browser a chosen menu row names, when it is one of Browse With's.
   * @param id The chosen row's identifier.
   * @returns Returns the browser's identifier, or undefined for any other row.
   */
  public browserOfMenuChoice(id: string): string | undefined {
    if (!id.startsWith(BROWSE_WITH_PREFIX)) {
      return undefined;
    }
    const browser: string = id.slice(BROWSE_WITH_PREFIX.length);
    return isBrowserId(browser) ? browser : undefined;
  }

  /**
   * Fetches the browsers and keeps them.
   * @param refresh Whether the main process looks again.
   * @returns Returns a promise that resolves once they are kept.
   */
  private async fetch(refresh: boolean): Promise<void> {
    try {
      this.found.set(await this.shell.listBrowsers(refresh));
    } catch (error: unknown) {
      this.log.warn('Browsers', 'Listing the browsers failed', String(error));
    }
  }
}

/**
 * Names a program by its file, without the folders before it or a macOS bundle's `.app`.
 * @param path The program's path.
 * @returns Returns the name.
 */
export function programName(path: string): string {
  const file: string =
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? path;
  return file.replace(/\.(app|exe)$/i, '');
}
