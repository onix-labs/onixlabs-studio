import { inject, Service } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import type { BrowserInfo } from '@shared/api/browsers';
import { ShellChannel } from '@shared/api/shell-channels';
import { Log } from '@shared/angular/services/log/log';

/**
 * Renderer-side shell client: the typed wrapper around the operating-system shell IPC channels, driven
 * over the generic {@link Bridge} transport (`window.bridge`). It opens file-system paths and external
 * URLs through the main process, which validates every target before handing it to the OS.
 *
 * When the application runs outside Electron (served as a plain web app or under unit tests) the bridge
 * is absent and every operation degrades to a safe no-op.
 */
@Service()
export class Shell {
  /**
   * Holds the generic transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Opens a file-system path in the operating system's default handler (e.g. the file manager).
   * @param path The absolute path to open.
   * @returns Returns a promise that resolves once the request has been handed to the main process.
   */
  public async openPath(path: string): Promise<void> {
    this.log.info('Shell', 'Opening path in OS handler', path);
    await this.bridge?.invoke<string>(ShellChannel.OpenPath, path);
  }

  /**
   * Opens an external URL in the browser Settings › Browser chooses (the operating system's default
   * unless the user chose another). Only http, https, and mailto URLs are honoured by the main process;
   * anything else is ignored. The main process asks first when Confirm Before Opening External Links
   * says to.
   * @param url The URL to open.
   * @param origin Where the link came from: one of Studio's own (help, releases), which is trusted, or
   * content — agent output, Markdown, a server's or a host's data — which is not.
   * @param browser The browser to use this once instead (Browse With): `system` or a detected
   * browser's identifier; omitted to follow Settings.
   * @returns Returns a promise that resolves once the request has been handed to the main process.
   */
  public async openExternal(
    url: string,
    origin: 'studio' | 'content' = 'content',
    browser?: string,
  ): Promise<void> {
    this.log.info('Shell', 'Opening external URL', url, origin, browser ?? 'settings');
    await (browser === undefined
      ? this.bridge?.invoke<void>(ShellChannel.OpenExternal, url, origin)
      : this.bridge?.invoke<void>(ShellChannel.OpenExternal, url, origin, browser));
  }

  /**
   * Lists the browsers found on the machine.
   * @param refresh Whether the main process looks again rather than answering from what it found.
   * @returns Returns the browsers, or none outside Electron.
   */
  public async listBrowsers(refresh: boolean = false): Promise<readonly BrowserInfo[]> {
    const browsers: unknown = await this.bridge?.invoke<unknown>(
      ShellChannel.ListBrowsers,
      refresh,
    );
    return Array.isArray(browsers) ? (browsers as readonly BrowserInfo[]) : [];
  }

  /**
   * Answers whether a web address on this computer accepts connections yet.
   * @param url The address; only `localhost`, `127.x.x.x` and `[::1]` are ever tried.
   * @returns Returns true when it does; false otherwise, and outside Electron.
   */
  public async isListening(url: string): Promise<boolean> {
    return (await this.bridge?.invoke<boolean>(ShellChannel.IsListening, url)) ?? false;
  }

  /**
   * Reveals a file-system path in the operating system's file manager, selecting the item within its
   * containing folder.
   * @param path The absolute path to reveal.
   * @returns Returns a promise that resolves once the request has been handed to the main process.
   */
  public async revealPath(path: string): Promise<void> {
    this.log.info('Shell', 'Revealing path in file manager', path);
    await this.bridge?.invoke<void>(ShellChannel.RevealPath, path);
  }

  /**
   * Opens Chromium's notices, installed with the application, in the operating system's default
   * handler for HTML.
   * @returns Returns a promise that resolves to true when the file was found and handed to the system.
   */
  public async openChromiumNotices(): Promise<boolean> {
    this.log.info('Shell', "Opening Chromium's notices");
    return (await this.bridge?.invoke<boolean>(ShellChannel.OpenChromiumNotices)) === true;
  }
}
