import { CUSTOM_BROWSER, SYSTEM_BROWSER, type BrowserInfo } from '@shared/api/browsers';
import { KNOWN_BROWSERS, type KnownBrowser } from './known-browsers';

/**
 * Finding the browsers on a machine (#1060), kept free of Electron and Node so each platform's parsing
 * can be tested against a fake file system and registry. Nothing here starts a browser: it only says
 * which there are and how each is started.
 *
 * - macOS: the application bundles of the browsers Studio knows, in `/Applications` and
 *   `~/Applications`. A dozen file checks; nothing is spawned (no `system_profiler`, no `mdfind`).
 * - Windows: the browsers registered under `StartMenuInternet`, for the machine and for the user, which
 *   is where Windows' own Default Apps finds them. One `reg export` per key, read as the UTF-16
 *   file it writes, since `reg query` prints in the console's code page and garbles any path outside it.
 * - Linux: the desktop entries that say they are web browsers, then any known browser's executable on
 *   the `PATH` that no entry named.
 */

/**
 * Reads what detection needs from the machine. Each method answers rather than throws: a folder that
 * cannot be read is simply empty.
 */
export interface BrowserProbe {
  /**
   * Answers whether a file or folder exists.
   * @param path The absolute path.
   * @returns Returns true when it exists.
   */
  exists(path: string): Promise<boolean>;

  /**
   * Lists a folder's entries by name.
   * @param path The absolute folder.
   * @returns Returns the names, or none when the folder cannot be read.
   */
  readDirectory(path: string): Promise<readonly string[]>;

  /**
   * Reads a text file.
   * @param path The absolute file.
   * @returns Returns the text, or undefined when it cannot be read.
   */
  readText(path: string): Promise<string | undefined>;

  /**
   * Reads a registry key and everything beneath it, as `reg export <key>` writes it: a `.reg` file
   * (Windows only).
   * @param key The key, such as `HKLM\SOFTWARE\Clients\StartMenuInternet`.
   * @returns Returns the file's text, or the empty string when the key cannot be read.
   */
  exportRegistry(key: string): Promise<string>;

  /**
   * Finds an executable on the `PATH`.
   * @param name The executable's name.
   * @returns Returns its absolute path, or undefined when it is not there.
   */
  findOnPath(name: string): Promise<string | undefined>;
}

/**
 * Describes a browser found on the machine, with how to start it: the executable and the arguments that
 * come before the web address.
 */
export interface DetectedBrowser extends BrowserInfo {
  /**
   * Gets the program started to open an address.
   */
  readonly executable: string;

  /**
   * Gets the arguments given before the address.
   */
  readonly args: readonly string[];
}

/**
 * Describes where detection looks: the platform and the user's home folder.
 */
export interface DetectionEnvironment {
  /**
   * Gets the Node platform name (`process.platform`).
   */
  readonly platform: string;

  /**
   * Gets the user's home folder.
   */
  readonly home: string;
}

/**
 * Holds the program macOS opens an application with, given `-a <bundle>`.
 */
export const MAC_OPEN: string = '/usr/bin/open';

/**
 * Holds the registry keys Windows lists browsers under: the machine's, the 32-bit view's, the user's.
 */
const REGISTRY_KEYS: readonly string[] = [
  'HKLM\\SOFTWARE\\Clients\\StartMenuInternet',
  'HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet',
  'HKCU\\SOFTWARE\\Clients\\StartMenuInternet',
];

/**
 * Holds the folders Linux keeps desktop entries in, the user's own first.
 * @param home The user's home folder.
 * @returns Returns the folders.
 */
function linuxApplicationFolders(home: string): readonly string[] {
  return [
    `${home}/.local/share/applications`,
    `${home}/.local/share/flatpak/exports/share/applications`,
    '/usr/local/share/applications',
    '/usr/share/applications',
    '/var/lib/flatpak/exports/share/applications',
    '/var/lib/snapd/desktop/applications',
  ];
}

/**
 * Finds the browsers on the machine, at most one per identifier, in the order found.
 * @param environment Where to look.
 * @param probe What reads the machine.
 * @returns Returns the browsers.
 */
export async function detectBrowsers(
  environment: DetectionEnvironment,
  probe: BrowserProbe,
): Promise<readonly DetectedBrowser[]> {
  let found: readonly DetectedBrowser[];
  if (environment.platform === 'darwin') {
    found = await detectMacBrowsers(environment.home, probe);
  } else if (environment.platform === 'win32') {
    found = await detectWindowsBrowsers(probe);
  } else {
    found = await detectLinuxBrowsers(environment.home, probe);
  }
  const seen: Set<string> = new Set<string>();
  return found.filter((browser: DetectedBrowser): boolean => {
    if (seen.has(browser.id)) {
      return false;
    }
    seen.add(browser.id);
    return true;
  });
}

/**
 * Finds the known browsers' bundles on macOS.
 * @param home The user's home folder.
 * @param probe What reads the machine.
 * @returns Returns the browsers, in the catalogue's order.
 */
async function detectMacBrowsers(
  home: string,
  probe: BrowserProbe,
): Promise<readonly DetectedBrowser[]> {
  const candidates: { readonly known: KnownBrowser; readonly bundle: string }[] = [];
  for (const known of KNOWN_BROWSERS) {
    for (const bundle of known.macBundles) {
      for (const folder of ['/Applications', `${home}/Applications`]) {
        candidates.push({ known, bundle: `${folder}/${bundle}` });
      }
    }
  }
  const present: readonly boolean[] = await Promise.all(
    candidates.map((candidate: { readonly bundle: string }): Promise<boolean> =>
      probe.exists(candidate.bundle),
    ),
  );
  return candidates
    .filter((_candidate: unknown, index: number): boolean => present[index] === true)
    .map(
      (candidate: { readonly known: KnownBrowser; readonly bundle: string }): DetectedBrowser => ({
        id: candidate.known.id,
        name: candidate.known.name,
        location: candidate.bundle,
        executable: MAC_OPEN,
        args: ['-a', candidate.bundle],
      }),
    );
}

/**
 * Finds the browsers registered with Windows whose executable is still there.
 * @param probe What reads the machine.
 * @returns Returns the browsers.
 */
async function detectWindowsBrowsers(probe: BrowserProbe): Promise<readonly DetectedBrowser[]> {
  const outputs: readonly string[] = await Promise.all(
    REGISTRY_KEYS.map((key: string): Promise<string> => probe.exportRegistry(key)),
  );
  const registered: readonly RegisteredBrowser[] = outputs.flatMap(
    (output: string): readonly RegisteredBrowser[] => parseRegisteredBrowsers(output),
  );
  const present: readonly boolean[] = await Promise.all(
    registered.map((browser: RegisteredBrowser): Promise<boolean> =>
      probe.exists(browser.executable),
    ),
  );
  return registered
    .filter((_browser: unknown, index: number): boolean => present[index] === true)
    .map((browser: RegisteredBrowser): DetectedBrowser => {
      const known: KnownBrowser | undefined = knownForWindows(browser);
      return {
        id: known?.id ?? slug(browser.name),
        name: known?.name ?? browser.name,
        location: browser.executable,
        executable: browser.executable,
        args: [],
      };
    });
}

/**
 * Describes a browser as the Windows registry lists it.
 */
export interface RegisteredBrowser {
  /**
   * Gets the name it is registered under.
   */
  readonly name: string;

  /**
   * Gets its executable, from its `shell\open\command`.
   */
  readonly executable: string;
}

/**
 * Reads the browsers out of a `.reg` export of `…\StartMenuInternet`. Each browser is a key whose
 * default value (`@=`) is its name, with a `shell\open\command` key whose default value starts with its
 * executable. Only plain string values are read; an expandable string is written as hex and skipped.
 * @param exported The `.reg` file's text.
 * @returns Returns the browsers, in the order listed.
 */
export function parseRegisteredBrowsers(exported: string): readonly RegisteredBrowser[] {
  const names: Map<string, string> = new Map<string, string>();
  const commands: Map<string, string> = new Map<string, string>();
  const order: string[] = [];
  let key: string | undefined;
  for (const raw of exported.split(/\r?\n/)) {
    const line: string = raw.trim();
    const section: RegExpExecArray | null = /^\[(.+)\]$/.exec(line);
    if (section !== null) {
      key = section[1];
      continue;
    }
    const value: RegExpExecArray | null = /^@="(.*)"$/.exec(line);
    if (key === undefined || value === null) {
      continue;
    }
    const data: string = value[1].replace(/\\(.)/g, '$1').trim();
    const command: RegExpExecArray | null =
      /^(.*\\StartMenuInternet\\[^\\]+)\\shell\\open\\command$/i.exec(key);
    if (command !== null) {
      commands.set(command[1].toLowerCase(), data);
      continue;
    }
    const browser: RegExpExecArray | null = /\\StartMenuInternet\\([^\\]+)$/i.exec(key);
    if (browser !== null) {
      const id: string = key.toLowerCase();
      if (!names.has(id)) {
        order.push(id);
      }
      names.set(id, data.length > 0 ? data : browser[1]);
    }
  }
  const browsers: RegisteredBrowser[] = [];
  for (const id of order) {
    const executable: string | undefined = executableOfCommand(commands.get(id) ?? '');
    const name: string | undefined = names.get(id);
    if (executable !== undefined && name !== undefined) {
      browsers.push({ name, executable });
    }
  }
  return browsers;
}

/**
 * Reads the executable from a Windows command line: the quoted path it starts with, or everything up to
 * the first `.exe`.
 * @param command The command line.
 * @returns Returns the executable, or undefined when there is none.
 */
export function executableOfCommand(command: string): string | undefined {
  const trimmed: string = command.trim();
  const quoted: RegExpExecArray | null = /^"([^"]+)"/.exec(trimmed);
  if (quoted !== null) {
    return quoted[1];
  }
  const bare: RegExpExecArray | null = /^(.+?\.exe)\b/i.exec(trimmed);
  return bare === null ? undefined : bare[1];
}

/**
 * Finds the known browser a registered one is: by its executable's name, else by the known name its
 * registered name contains ("Mozilla Firefox" is Firefox).
 * @param browser The registered browser.
 * @returns Returns the known browser, or undefined for one Studio does not know.
 */
function knownForWindows(browser: RegisteredBrowser): KnownBrowser | undefined {
  const file: string = (browser.executable.split(/[\\/]/).pop() ?? '').toLowerCase();
  const lowerName: string = browser.name.toLowerCase();
  return (
    KNOWN_BROWSERS.find((known: KnownBrowser): boolean =>
      known.windowsExecutables.includes(file),
    ) ??
    KNOWN_BROWSERS.find((known: KnownBrowser): boolean =>
      lowerName.includes(known.name.toLowerCase()),
    )
  );
}

/**
 * Finds the browsers on Linux: the desktop entries that are web browsers, then the known browsers'
 * executables on the `PATH`.
 * @param home The user's home folder.
 * @param probe What reads the machine.
 * @returns Returns the browsers.
 */
async function detectLinuxBrowsers(
  home: string,
  probe: BrowserProbe,
): Promise<readonly DetectedBrowser[]> {
  const folders: readonly string[] = linuxApplicationFolders(home);
  const listings: readonly (readonly string[])[] = await Promise.all(
    folders.map((folder: string): Promise<readonly string[]> => probe.readDirectory(folder)),
  );
  const files: string[] = [];
  folders.forEach((folder: string, index: number): void => {
    for (const name of listings[index] ?? []) {
      if (name.endsWith('.desktop')) {
        files.push(`${folder}/${name}`);
      }
    }
  });
  const texts: readonly (string | undefined)[] = await Promise.all(
    files.map((file: string): Promise<string | undefined> => probe.readText(file)),
  );
  const fromEntries: DetectedBrowser[] = [];
  files.forEach((file: string, index: number): void => {
    const text: string | undefined = texts[index];
    const entry: DesktopEntry | undefined =
      text === undefined ? undefined : parseDesktopEntry(text);
    if (entry?.isBrowser === true) {
      fromEntries.push(browserFromEntry(file, entry));
    }
  });
  const named: Set<string> = new Set<string>(
    fromEntries.map((browser: DetectedBrowser): string => browser.id),
  );
  const missing: readonly KnownBrowser[] = KNOWN_BROWSERS.filter(
    (known: KnownBrowser): boolean => !named.has(known.id) && known.linuxExecutables.length > 0,
  );
  const onPath: readonly (string | undefined)[] = await Promise.all(
    missing.map(async (known: KnownBrowser): Promise<string | undefined> =>
      firstOnPath(known, probe),
    ),
  );
  const fromPath: DetectedBrowser[] = [];
  missing.forEach((known: KnownBrowser, index: number): void => {
    const executable: string | undefined = onPath[index];
    if (executable !== undefined) {
      fromPath.push({
        id: known.id,
        name: known.name,
        location: executable,
        executable,
        args: [],
      });
    }
  });
  return [...fromEntries, ...fromPath];
}

/**
 * Finds the first of a known browser's executables on the `PATH`.
 * @param known The known browser.
 * @param probe What reads the machine.
 * @returns Returns the executable's path, or undefined when none is there.
 */
async function firstOnPath(known: KnownBrowser, probe: BrowserProbe): Promise<string | undefined> {
  for (const name of known.linuxExecutables) {
    const found: string | undefined = await probe.findOnPath(name);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/**
 * Builds a browser from a desktop entry, naming it as Studio knows it when its command or the entry's
 * own name is a known browser's.
 * @param file The entry's file.
 * @param entry The parsed entry.
 * @returns Returns the browser.
 */
function browserFromEntry(file: string, entry: DesktopEntry): DetectedBrowser {
  const program: string = programOfCommand(entry.command);
  const entryName: string = (file.split('/').pop() ?? '').replace(/\.desktop$/, '');
  // A snap's entry is named `<snap>_<app>` (`firefox_firefox`); either half may be the known name.
  const entryNames: readonly string[] = [entryName, ...entryName.split('_')];
  const known: KnownBrowser | undefined =
    KNOWN_BROWSERS.find((candidate: KnownBrowser): boolean =>
      candidate.linuxExecutables.includes(program),
    ) ??
    KNOWN_BROWSERS.find((candidate: KnownBrowser): boolean =>
      entryNames.some((name: string): boolean => candidate.linuxDesktopEntries.includes(name)),
    );
  return {
    id: known?.id ?? slug(entryName),
    name: known?.name ?? entry.name,
    location: file,
    executable: entry.command[0] ?? '',
    args: entry.command.slice(1),
  };
}

/**
 * Names the program a desktop entry's command runs: past a leading `env` and its `NAME=value`
 * settings, as a snap's entry starts (`env BAMF_DESKTOP_FILE_HINT=… /snap/bin/firefox`).
 * @param command The command, split into arguments.
 * @returns Returns the program's file name.
 */
export function programOfCommand(command: readonly string[]): string {
  let index: number = 0;
  if ((command[0] ?? '').split('/').pop() === 'env') {
    index = 1;
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(command[index] ?? '')) {
      index += 1;
    }
  }
  return (command[index] ?? '').split('/').pop() ?? '';
}

/**
 * Describes the parts of a desktop entry detection reads.
 */
export interface DesktopEntry {
  /**
   * Gets the entry's name.
   */
  readonly name: string;

  /**
   * Gets the command it runs, split into arguments, with its field codes (`%u`, `%U`…) and Flatpak's
   * `@@` markers removed: the address is added after them.
   */
  readonly command: readonly string[];

  /**
   * Gets whether the entry is a web browser: it says so in its categories, or it handles `http:`.
   */
  readonly isBrowser: boolean;
}

/**
 * Parses a desktop entry's `[Desktop Entry]` group. An entry that is hidden, that is not an
 * application, that runs in a terminal (a text browser such as `lynx`, which Studio would start with
 * no terminal to show it in), or that runs nothing, is no browser.
 * @param text The file's text.
 * @returns Returns the entry, or undefined when it is not a usable application entry.
 */
export function parseDesktopEntry(text: string): DesktopEntry | undefined {
  const fields: Map<string, string> = new Map<string, string>();
  let inMainGroup: boolean = false;
  for (const raw of text.split(/\r?\n/)) {
    const line: string = raw.trim();
    if (line.startsWith('[')) {
      inMainGroup = line === '[Desktop Entry]';
      continue;
    }
    const separator: number = line.indexOf('=');
    if (!inMainGroup || line.startsWith('#') || separator <= 0) {
      continue;
    }
    const key: string = line.slice(0, separator).trim();
    if (!fields.has(key)) {
      fields.set(key, line.slice(separator + 1).trim());
    }
  }
  const name: string | undefined = fields.get('Name');
  const exec: string | undefined = fields.get('Exec');
  if (
    fields.get('Type') !== 'Application' ||
    fields.get('Hidden') === 'true' ||
    fields.get('NoDisplay') === 'true' ||
    fields.get('Terminal') === 'true' ||
    name === undefined ||
    exec === undefined
  ) {
    return undefined;
  }
  const command: readonly string[] = splitExec(exec).filter(
    (argument: string): boolean => !/^%[a-zA-Z]$/.test(argument) && !/^@@[uf]?$/.test(argument),
  );
  if (command.length === 0) {
    return undefined;
  }
  const categories: readonly string[] = (fields.get('Categories') ?? '').split(';');
  const mimeTypes: readonly string[] = (fields.get('MimeType') ?? '').split(';');
  return {
    name,
    command,
    isBrowser:
      categories.includes('WebBrowser') ||
      mimeTypes.includes('x-scheme-handler/http') ||
      mimeTypes.includes('x-scheme-handler/https'),
  };
}

/**
 * Splits a desktop entry's `Exec` value into arguments: spaces separate them, double quotes group them,
 * and a backslash escapes the next character inside quotes.
 * @param exec The `Exec` value.
 * @returns Returns the arguments.
 */
export function splitExec(exec: string): readonly string[] {
  const parts: string[] = [];
  let current: string = '';
  let quoted: boolean = false;
  let started: boolean = false;
  for (let index: number = 0; index < exec.length; index += 1) {
    const character: string = exec[index] ?? '';
    if (quoted && character === '\\' && index + 1 < exec.length) {
      index += 1;
      current += exec[index] ?? '';
    } else if (character === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(character)) {
      if (started) {
        parts.push(current);
      }
      current = '';
      started = false;
    } else {
      current += character;
      started = true;
    }
  }
  if (started) {
    parts.push(current);
  }
  return parts;
}

/**
 * Makes an identifier from a name Studio does not know: lower-case letters, digits and dashes.
 * @param name The name.
 * @returns Returns the identifier.
 */
export function slug(name: string): string {
  const id: string = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  // The reserved choices are never a browser's own identifier.
  return id.length === 0 || id === SYSTEM_BROWSER || id === CUSTOM_BROWSER
    ? `browser-${id}`.replace(/-+$/, '')
    : id;
}
