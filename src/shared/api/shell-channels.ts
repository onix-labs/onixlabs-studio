/**
 * Names the operating-system shell IPC channels. This is the shell capability's slice of the IPC
 * contract: the shared shell client and the main-process handler name their channels from here, over
 * the generic {@link import('./bridge').Bridge} transport. The main process validates every target
 * before opening it, so a hostile renderer cannot open arbitrary schemes.
 */
export enum ShellChannel {
  /**
   * Opens a file-system path in the operating system's default handler (invoke).
   */
  OpenPath = 'shell:open-path',

  /**
   * Opens an external URL in the browser Settings › Browser chooses; only http/https/mailto are
   * honoured, anything else is ignored. A second argument of `studio` marks one of Studio's own links
   * (help, releases), which Confirm Before Opening External Links trusts; anything else is content. A
   * third, optional argument names the browser to use this once instead (Browse With): `system` or a
   * detected browser's identifier (invoke).
   */
  OpenExternal = 'shell:open-external',

  /**
   * Lists the browsers found on the machine, each as a `BrowserInfo`. The list is found once and kept;
   * an argument of `true` looks again (invoke).
   */
  ListBrowsers = 'shell:list-browsers',

  /**
   * Answers whether a web address on this computer (`localhost`, `127.0.0.1`, `[::1]`) accepts
   * connections yet, so a run's browser opens once its server is up. Any other host answers false
   * (invoke).
   */
  IsListening = 'shell:is-listening',

  /**
   * Reveals a file-system path in the operating system's file manager, selecting the item within its
   * containing folder (invoke).
   */
  RevealPath = 'shell:reveal-path',

  /**
   * Opens Chromium's notices, the file Electron installs with the application crediting Chromium,
   * Node.js, V8, FFmpeg and what they carry; resolves to false when the file is not there (invoke).
   */
  OpenChromiumNotices = 'shell:open-chromium-notices',
}
