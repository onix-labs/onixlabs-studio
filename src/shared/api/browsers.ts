/**
 * The browser Studio opens web addresses in (#1060): the system's default (today's behaviour), a
 * browser found on the machine, or a program the user points at. Settings › Application › Browser holds
 * the choice, Browse With overrides it once, and a run configuration can name one for the addresses its
 * program serves.
 *
 * Keep this module platform-neutral: the renderer offers the choices with it and the main process, which
 * finds the browsers and starts them, checks every choice it is handed against it.
 */

/**
 * Names the choice that opens addresses with the operating system's default browser.
 */
export const SYSTEM_BROWSER: string = 'system';

/**
 * Names the choice that opens addresses with the program at the user's own path.
 */
export const CUSTOM_BROWSER: string = 'custom';

/**
 * Holds the longest custom browser path accepted.
 */
const MAX_PATH_LENGTH: number = 1024;

/**
 * Holds the longest web address handed to a browser. Browsers themselves accept far less in practice.
 */
const MAX_ADDRESS_LENGTH: number = 8192;

/**
 * Describes a browser found on the machine, as the renderer offers it.
 */
export interface BrowserInfo {
  /**
   * Gets the browser's identifier: the same on every platform for the browsers Studio knows (`chrome`,
   * `firefox`, `edge`…), so a run configuration committed on one computer names the same browser on
   * another.
   */
  readonly id: string;

  /**
   * Gets the browser's display name.
   */
  readonly name: string;

  /**
   * Gets where the browser was found (an application bundle, an executable or a desktop entry), shown
   * as a hint.
   */
  readonly location: string;
}

/**
 * Determines whether a value is a browser identifier: lower-case letters, digits and dashes, short.
 * Both the reserved choices ({@link SYSTEM_BROWSER}, {@link CUSTOM_BROWSER}) and detected browsers'
 * identifiers have this shape.
 * @param value The candidate, from an untrusted source.
 * @returns Returns true when the value is shaped like a browser identifier.
 */
export function isBrowserId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value);
}

/**
 * Reads a browser choice from an untrusted value, falling back to the system's default.
 * @param value The stored or received choice.
 * @returns Returns the choice.
 */
export function sanitizeBrowserChoice(value: unknown): string {
  return isBrowserId(value) ? value : SYSTEM_BROWSER;
}

/**
 * Holds the programs that run other programs, scripts or commands, which are never a browser: a custom
 * browser set to one of them would hand it the address as something to run. Compared by file name,
 * lower-case, without an extension.
 */
const LAUNCHERS: ReadonlySet<string> = new Set<string>([
  'bash',
  'cmd',
  'conhost',
  'cscript',
  'csh',
  'dash',
  'env',
  'fish',
  'ksh',
  'mshta',
  'open',
  'osascript',
  'powershell',
  'pwsh',
  'regsvr32',
  'rundll32',
  'sh',
  'start',
  'tcsh',
  'wscript',
  'xdg-open',
  'zsh',
]);

/**
 * Holds the Windows script extensions that run through an interpreter rather than as a program.
 */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set<string>([
  'bat',
  'cmd',
  'hta',
  'js',
  'jse',
  'ps1',
  'scr',
  'vbe',
  'vbs',
  'wsf',
  'wsh',
]);

/**
 * Reads a custom browser path from an untrusted value: an absolute local path without control
 * characters, or the empty string. A network (UNC) path, a system launcher or interpreter (`cmd`,
 * `powershell`, `sh`, `osascript`, `open`…) and a Windows script are refused: none is a browser, and
 * each would run the address rather than show it.
 * @param value The stored or received path.
 * @returns Returns the path, or the empty string when it is not one.
 */
export function sanitizeBrowserPath(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const path: string = value.trim();
  if (path.length === 0 || path.length > MAX_PATH_LENGTH || hasControlCharacter(path)) {
    return '';
  }
  const isLocalAbsolute: boolean =
    (path.startsWith('/') && !path.startsWith('//')) || /^[A-Za-z]:[\\/]/.test(path);
  if (!isLocalAbsolute) {
    return '';
  }
  const file: string = (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? ''
  ).toLowerCase();
  const dot: number = file.lastIndexOf('.');
  const stem: string = dot > 0 ? file.slice(0, dot) : file;
  const extension: string = dot > 0 ? file.slice(dot + 1) : '';
  return LAUNCHERS.has(stem) || LAUNCHERS.has(file) || SCRIPT_EXTENSIONS.has(extension) ? '' : path;
}

/**
 * Reads a web address a browser may be handed: an `http:` or `https:` URL, nothing else. A browser
 * started by Studio receives the address as an argument, so anything that is not a plain web address
 * (another scheme, a flag, a control character) never reaches it.
 * @param value The candidate address, from an untrusted source.
 * @returns Returns the address as the URL parser writes it, or undefined when it is not one.
 */
export function webAddress(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > MAX_ADDRESS_LENGTH ||
    hasControlCharacter(value)
  ) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
    ? parsed.href
    : undefined;
}

/**
 * Determines whether text holds a control character (including a line break or a NUL).
 * @param text The text.
 * @returns Returns true when it does.
 */
function hasControlCharacter(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(text);
}
