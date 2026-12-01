import {
  detectBrowsers,
  executableOfCommand,
  parseDesktopEntry,
  parseRegisteredBrowsers,
  programOfCommand,
  slug,
  splitExec,
  type BrowserProbe,
  type DetectedBrowser,
} from './browser-detection';

/**
 * A machine made of a list of files, folders' listings, registry keys and `PATH` entries.
 */
class FakeMachine implements BrowserProbe {
  /**
   * Holds every path that exists, with a file's text where it has one.
   */
  public readonly files: Map<string, string> = new Map<string, string>();

  /**
   * Holds what `reg export` writes for each key.
   */
  public readonly registry: Map<string, string> = new Map<string, string>();

  /**
   * Holds the executables on the `PATH`, by name.
   */
  public readonly path: Map<string, string> = new Map<string, string>();

  /**
   * Holds the registry keys read, in order.
   */
  public readonly keysRead: string[] = [];

  public exists(path: string): Promise<boolean> {
    return Promise.resolve(this.files.has(path));
  }

  public readDirectory(folder: string): Promise<readonly string[]> {
    const prefix: string = `${folder}/`;
    return Promise.resolve(
      [...this.files.keys()]
        .filter((file: string): boolean => file.startsWith(prefix))
        .map((file: string): string => file.slice(prefix.length))
        .filter((name: string): boolean => !name.includes('/')),
    );
  }

  public readText(file: string): Promise<string | undefined> {
    return Promise.resolve(this.files.get(file));
  }

  public exportRegistry(key: string): Promise<string> {
    this.keysRead.push(key);
    return Promise.resolve(this.registry.get(key) ?? '');
  }

  public findOnPath(name: string): Promise<string | undefined> {
    return Promise.resolve(this.path.get(name));
  }
}

/**
 * Lists detected browsers as `id → executable args…`, for compact assertions.
 * @param browsers The browsers.
 * @returns Returns one line per browser.
 */
function summary(browsers: readonly DetectedBrowser[]): readonly string[] {
  return browsers.map(
    (browser: DetectedBrowser): string =>
      `${browser.id} → ${[browser.executable, ...browser.args].join(' ')}`,
  );
}

describe('detectBrowsers on macOS', () => {
  it('findsTheKnownBundles_inBothApplicationsFolders_andOpensThemWithOpenA', async () => {
    const machine: FakeMachine = new FakeMachine();
    machine.files.set('/Applications/Safari.app', '');
    machine.files.set('/Applications/Firefox.app', '');
    machine.files.set('/Users/me/Applications/Arc.app', '');
    machine.files.set('/Applications/Some Other Thing.app', '');

    const browsers: readonly DetectedBrowser[] = await detectBrowsers(
      { platform: 'darwin', home: '/Users/me' },
      machine,
    );

    expect(summary(browsers)).toEqual([
      'firefox → /usr/bin/open -a /Applications/Firefox.app',
      'safari → /usr/bin/open -a /Applications/Safari.app',
      'arc → /usr/bin/open -a /Users/me/Applications/Arc.app',
    ]);
    expect(machine.keysRead).toEqual([]);
  });

  it('keepsOneBundlePerBrowser_whenItIsInBothFolders', async () => {
    const machine: FakeMachine = new FakeMachine();
    machine.files.set('/Applications/Google Chrome.app', '');
    machine.files.set('/Users/me/Applications/Google Chrome.app', '');

    const browsers: readonly DetectedBrowser[] = await detectBrowsers(
      { platform: 'darwin', home: '/Users/me' },
      machine,
    );

    expect(summary(browsers)).toEqual([
      'chrome → /usr/bin/open -a /Applications/Google Chrome.app',
    ]);
  });
});

/**
 * What `reg export HKLM\SOFTWARE\Clients\StartMenuInternet` writes on a machine with Chrome and
 * Firefox, trimmed to the keys detection reads.
 */
const MACHINE_REGISTRY: string = [
  'Windows Registry Editor Version 5.00',
  '',
  String.raw`[HKEY_LOCAL_MACHINE\SOFTWARE\Clients\StartMenuInternet\Google Chrome]`,
  '@="Google Chrome"',
  '',
  String.raw`[HKEY_LOCAL_MACHINE\SOFTWARE\Clients\StartMenuInternet\Google Chrome\Capabilities]`,
  '"ApplicationName"="Google Chrome"',
  '',
  String.raw`[HKEY_LOCAL_MACHINE\SOFTWARE\Clients\StartMenuInternet\Google Chrome\shell\open\command]`,
  String.raw`@="\"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe\""`,
  '',
  String.raw`[HKEY_LOCAL_MACHINE\SOFTWARE\Clients\StartMenuInternet\FIREFOX.EXE]`,
  '@="Mozilla Firefox"',
  '',
  String.raw`[HKEY_LOCAL_MACHINE\SOFTWARE\Clients\StartMenuInternet\FIREFOX.EXE\shell\open\command]`,
  String.raw`@="\"C:\\Program Files\\Mozilla Firefox\\firefox.exe\""`,
  '',
].join('\r\n');

/**
 * What the user's own key exports: a browser Studio does not know, installed in a folder whose name is
 * outside any console code page, one whose executable is gone, and one whose command is an expandable
 * string (written as hex, so skipped).
 */
const USER_REGISTRY: string = [
  'Windows Registry Editor Version 5.00',
  String.raw`[HKEY_CURRENT_USER\SOFTWARE\Clients\StartMenuInternet\Pale Moon]`,
  '@="Pale Moon"',
  String.raw`[HKEY_CURRENT_USER\SOFTWARE\Clients\StartMenuInternet\Pale Moon\shell\open\command]`,
  String.raw`@="C:\\Users\\Zoë 李\\Pale Moon\\palemoon.exe -osint"`,
  String.raw`[HKEY_CURRENT_USER\SOFTWARE\Clients\StartMenuInternet\Gone]`,
  '@="Gone"',
  String.raw`[HKEY_CURRENT_USER\SOFTWARE\Clients\StartMenuInternet\Gone\shell\open\command]`,
  String.raw`@="\"C:\\Gone\\gone.exe\""`,
  String.raw`[HKEY_CURRENT_USER\SOFTWARE\Clients\StartMenuInternet\Expanded]`,
  '@="Expanded"',
  String.raw`[HKEY_CURRENT_USER\SOFTWARE\Clients\StartMenuInternet\Expanded\shell\open\command]`,
  '@=hex(2):25,00,4c,00,00,00',
].join('\r\n');

describe('detectBrowsers on Windows', () => {
  it('readsTheMachinesAndTheUsersStartMenuInternet_andKeepsBrowsersWhoseExecutableIsThere', async () => {
    const machine: FakeMachine = new FakeMachine();
    machine.registry.set('HKLM\\SOFTWARE\\Clients\\StartMenuInternet', MACHINE_REGISTRY);
    // The 32-bit view lists Chrome again; it is kept once.
    machine.registry.set(
      'HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet',
      MACHINE_REGISTRY,
    );
    machine.registry.set('HKCU\\SOFTWARE\\Clients\\StartMenuInternet', USER_REGISTRY);
    machine.files.set('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '');
    machine.files.set('C:\\Program Files\\Mozilla Firefox\\firefox.exe', '');
    machine.files.set('C:\\Users\\Zoë 李\\Pale Moon\\palemoon.exe', '');

    const browsers: readonly DetectedBrowser[] = await detectBrowsers(
      { platform: 'win32', home: 'C:\\Users\\me' },
      machine,
    );

    expect(summary(browsers)).toEqual([
      'chrome → C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'firefox → C:\\Program Files\\Mozilla Firefox\\firefox.exe',
      'pale-moon → C:\\Users\\Zoë 李\\Pale Moon\\palemoon.exe',
    ]);
    expect(browsers.map((browser: DetectedBrowser): string => browser.name)).toEqual([
      'Google Chrome',
      'Firefox',
      'Pale Moon',
    ]);
  });

  it('findsNothing_whenTheRegistryCannotBeRead', async () => {
    const browsers: readonly DetectedBrowser[] = await detectBrowsers(
      { platform: 'win32', home: 'C:\\Users\\me' },
      new FakeMachine(),
    );

    expect(browsers).toEqual([]);
  });
});

describe('parseRegisteredBrowsers', () => {
  it('skipsABrowserWithNoCommand', () => {
    expect(
      parseRegisteredBrowsers(
        '[HKEY_LOCAL_MACHINE\\SOFTWARE\\Clients\\StartMenuInternet\\Half]\n@="Half"',
      ),
    ).toEqual([]);
  });
});

describe('executableOfCommand', () => {
  it('readsAQuotedOrABarePath', () => {
    expect(executableOfCommand('"C:\\A B\\b.exe" --flag')).toBe('C:\\A B\\b.exe');
    expect(executableOfCommand('C:\\A\\b.exe -osint -url "%1"')).toBe('C:\\A\\b.exe');
    expect(executableOfCommand('')).toBeUndefined();
  });
});

describe('detectBrowsers on Linux', () => {
  it('readsBrowserDesktopEntries_thenKnownExecutablesOnThePath', async () => {
    const machine: FakeMachine = new FakeMachine();
    machine.files.set(
      '/usr/share/applications/firefox.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Firefox Web Browser',
        'Exec=firefox %u',
        'Categories=Network;WebBrowser;',
        '',
        '[Desktop Action new-window]',
        'Name=New Window',
        'Exec=firefox --new-window %u',
      ].join('\n'),
    );
    machine.files.set(
      '/var/lib/flatpak/exports/share/applications/com.brave.Browser.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Brave Web Browser',
        'Exec=/usr/bin/flatpak run --branch=stable --command=brave com.brave.Browser @@u %U @@',
        'MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;',
      ].join('\n'),
    );
    machine.files.set(
      '/home/me/.local/share/applications/surf.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Surf',
        'Exec="/opt/surf/surf" %u',
        'Categories=WebBrowser;',
      ].join('\n'),
    );
    machine.files.set(
      '/usr/share/applications/gedit.desktop',
      ['[Desktop Entry]', 'Type=Application', 'Name=Text Editor', 'Exec=gedit %U'].join('\n'),
    );
    machine.files.set(
      '/usr/share/applications/hidden.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Hidden',
        'Exec=hidden %u',
        'NoDisplay=true',
        'Categories=WebBrowser;',
      ].join('\n'),
    );
    machine.files.set(
      '/var/lib/snapd/desktop/applications/firefox_firefox.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Firefox Web Browser',
        'Exec=env BAMF_DESKTOP_FILE_HINT=/var/lib/snapd/desktop/applications/firefox_firefox.desktop /snap/bin/firefox %u',
        'Categories=Network;WebBrowser;',
      ].join('\n'),
    );
    machine.files.set(
      '/usr/share/applications/lynx.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Lynx',
        'Exec=lynx %u',
        'Terminal=true',
        'Categories=Network;WebBrowser;',
      ].join('\n'),
    );
    machine.path.set('chromium', '/usr/bin/chromium');
    machine.path.set('firefox', '/usr/bin/firefox');

    const browsers: readonly DetectedBrowser[] = await detectBrowsers(
      { platform: 'linux', home: '/home/me' },
      machine,
    );

    expect(summary(browsers)).toEqual([
      'surf → /opt/surf/surf',
      'firefox → firefox',
      'brave → /usr/bin/flatpak run --branch=stable --command=brave com.brave.Browser',
      'chromium → /usr/bin/chromium',
    ]);
  });
});

describe('parseDesktopEntry', () => {
  it('ignoresEntriesThatAreNotApplications', () => {
    expect(
      parseDesktopEntry(['[Desktop Entry]', 'Type=Link', 'Name=Site', 'URL=https://x'].join('\n')),
    ).toBeUndefined();
  });
});

describe('splitExec', () => {
  it('splitsOnSpaces_andKeepsQuotedArgumentsWhole', () => {
    expect(splitExec('"/opt/My Browser/run" --flag  "a \\"b\\""')).toEqual([
      '/opt/My Browser/run',
      '--flag',
      'a "b"',
    ]);
  });
});

describe('slug', () => {
  it('makesAnIdentifier_andNeverAReservedOne', () => {
    expect(slug('Pale Moon')).toBe('pale-moon');
    expect(slug('System')).toBe('browser-system');
    expect(slug('Custom')).toBe('browser-custom');
    expect(slug('!!!')).toBe('browser');
  });
});

describe('programOfCommand', () => {
  it('looksPastEnvAndItsSettings', () => {
    expect(programOfCommand(['env', 'A=1', 'B_C=2', '/snap/bin/firefox'])).toBe('firefox');
    expect(programOfCommand(['/usr/bin/env', '/snap/bin/chromium'])).toBe('chromium');
    expect(programOfCommand(['/usr/bin/firefox'])).toBe('firefox');
  });
});
