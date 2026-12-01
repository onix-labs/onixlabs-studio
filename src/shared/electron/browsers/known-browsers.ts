/**
 * Describes a browser Studio knows by name, and where each platform keeps it. Knowing them gives a
 * browser one identifier on every platform, so a run configuration committed on a Mac that names
 * `firefox` opens Firefox on Windows and Linux too.
 */
export interface KnownBrowser {
  /**
   * Gets the browser's identifier, the same on every platform.
   */
  readonly id: string;

  /**
   * Gets the browser's display name.
   */
  readonly name: string;

  /**
   * Gets the names of its application bundles on macOS, looked for in `/Applications` and
   * `~/Applications`.
   */
  readonly macBundles: readonly string[];

  /**
   * Gets the file names of its executable on Windows, lower-case, matched against what the registry
   * names.
   */
  readonly windowsExecutables: readonly string[];

  /**
   * Gets the names of its executable on Linux, looked for on the `PATH` and matched against desktop
   * entries.
   */
  readonly linuxExecutables: readonly string[];

  /**
   * Gets the names of its desktop entries on Linux, without `.desktop` (a Flatpak's is its application
   * id), matched when the entry's command names no known executable.
   */
  readonly linuxDesktopEntries: readonly string[];
}

/**
 * Lists the browsers Studio knows, most specific first: a Developer Edition is matched before the
 * browser whose name it contains.
 */
export const KNOWN_BROWSERS: readonly KnownBrowser[] = [
  {
    id: 'chrome-canary',
    name: 'Google Chrome Canary',
    macBundles: ['Google Chrome Canary.app'],
    windowsExecutables: [],
    linuxExecutables: [],
    linuxDesktopEntries: [],
  },
  {
    id: 'chrome',
    name: 'Google Chrome',
    macBundles: ['Google Chrome.app'],
    windowsExecutables: ['chrome.exe'],
    linuxExecutables: ['google-chrome', 'google-chrome-stable'],
    linuxDesktopEntries: ['google-chrome', 'com.google.Chrome'],
  },
  {
    id: 'chromium',
    name: 'Chromium',
    macBundles: ['Chromium.app'],
    windowsExecutables: [],
    linuxExecutables: ['chromium', 'chromium-browser'],
    linuxDesktopEntries: ['chromium', 'chromium-browser', 'org.chromium.Chromium'],
  },
  {
    id: 'firefox-developer',
    name: 'Firefox Developer Edition',
    macBundles: ['Firefox Developer Edition.app'],
    windowsExecutables: [],
    linuxExecutables: ['firefox-developer-edition'],
    linuxDesktopEntries: ['firefox-developer-edition'],
  },
  {
    id: 'firefox',
    name: 'Firefox',
    macBundles: ['Firefox.app'],
    windowsExecutables: ['firefox.exe'],
    linuxExecutables: ['firefox', 'firefox-esr'],
    linuxDesktopEntries: ['firefox', 'firefox-esr', 'org.mozilla.firefox'],
  },
  {
    id: 'safari',
    name: 'Safari',
    macBundles: ['Safari.app'],
    windowsExecutables: [],
    linuxExecutables: [],
    linuxDesktopEntries: [],
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    macBundles: ['Microsoft Edge.app'],
    windowsExecutables: ['msedge.exe'],
    linuxExecutables: ['microsoft-edge', 'microsoft-edge-stable'],
    linuxDesktopEntries: ['microsoft-edge', 'com.microsoft.Edge'],
  },
  {
    id: 'brave',
    name: 'Brave',
    macBundles: ['Brave Browser.app'],
    windowsExecutables: ['brave.exe'],
    linuxExecutables: ['brave-browser', 'brave'],
    linuxDesktopEntries: ['brave-browser', 'com.brave.Browser'],
  },
  {
    id: 'arc',
    name: 'Arc',
    macBundles: ['Arc.app'],
    windowsExecutables: ['arc.exe'],
    linuxExecutables: [],
    linuxDesktopEntries: [],
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    macBundles: ['Vivaldi.app'],
    windowsExecutables: ['vivaldi.exe'],
    linuxExecutables: ['vivaldi', 'vivaldi-stable'],
    linuxDesktopEntries: ['vivaldi-stable', 'com.vivaldi.Vivaldi'],
  },
  {
    id: 'opera',
    name: 'Opera',
    macBundles: ['Opera.app'],
    windowsExecutables: ['opera.exe'],
    linuxExecutables: ['opera'],
    linuxDesktopEntries: ['opera', 'com.opera.Opera'],
  },
  {
    id: 'orion',
    name: 'Orion',
    macBundles: ['Orion.app'],
    windowsExecutables: [],
    linuxExecutables: [],
    linuxDesktopEntries: [],
  },
  {
    id: 'zen',
    name: 'Zen',
    macBundles: ['Zen.app', 'Zen Browser.app'],
    windowsExecutables: ['zen.exe'],
    linuxExecutables: ['zen-browser', 'zen'],
    linuxDesktopEntries: ['zen', 'app.zen_browser.zen'],
  },
];
