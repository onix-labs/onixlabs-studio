import type { BrowserInfo } from '@shared/api/browsers';
import type { BrowserProbe } from './browser-detection';
import { BrowserLauncher } from './browser-launcher';

/**
 * A Mac with Firefox and Safari installed, which counts how often it is looked at.
 */
class FakeMac implements BrowserProbe {
  /**
   * Holds how many times a path was checked.
   */
  public checks: number = 0;

  public exists(path: string): Promise<boolean> {
    this.checks += 1;
    return Promise.resolve(
      path === '/Applications/Firefox.app' || path === '/Applications/Safari.app',
    );
  }

  public readDirectory(): Promise<readonly string[]> {
    return Promise.resolve([]);
  }

  public readText(): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }

  public exportRegistry(): Promise<string> {
    return Promise.resolve('');
  }

  public findOnPath(): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }
}

/**
 * Records what was started, and answers whether it started.
 */
class Starts {
  /**
   * Holds each start, as one command line.
   */
  public readonly started: string[] = [];

  /**
   * Holds whether starting succeeds.
   */
  public succeeds: boolean = true;

  /**
   * Starts nothing; records the command.
   * @param executable The program.
   * @param args Its arguments.
   * @returns Returns whether it "started".
   */
  public readonly start: (executable: string, args: readonly string[]) => Promise<boolean> = (
    executable: string,
    args: readonly string[],
  ): Promise<boolean> => {
    this.started.push([executable, ...args].join(' '));
    return Promise.resolve(this.succeeds);
  };
}

describe('BrowserLauncher', () => {
  let probe: FakeMac;
  let starts: Starts;
  let logged: string[];
  let launcher: BrowserLauncher;

  beforeEach((): void => {
    probe = new FakeMac();
    starts = new Starts();
    logged = [];
    launcher = new BrowserLauncher(
      { platform: 'darwin', home: '/Users/me' },
      probe,
      starts.start,
      (message: string): void => void logged.push(message),
    );
  });

  it('withTheSystemDefault_startsNothing_andLooksForNothing', async () => {
    const opened: boolean = await launcher.open('https://example.com/', {
      choice: 'system',
      customPath: '',
    });

    expect(opened).toBe(false);
    expect(starts.started).toEqual([]);
    expect(probe.checks).toBe(0);
  });

  it('withADetectedBrowser_startsItWithTheAddressAsItsLastArgument', async () => {
    const opened: boolean = await launcher.open('http://localhost:5173/', {
      choice: 'firefox',
      customPath: '',
    });

    expect(opened).toBe(true);
    expect(starts.started).toEqual([
      '/usr/bin/open -a /Applications/Firefox.app http://localhost:5173/',
    ]);
  });

  it('withBrowseWith_usesTheBrowserNamedThisOnce', async () => {
    await launcher.open('https://example.com/', {
      choice: 'firefox',
      customPath: '',
      override: 'safari',
    });

    expect(starts.started).toEqual([
      '/usr/bin/open -a /Applications/Safari.app https://example.com/',
    ]);
  });

  it('withBrowseWithSystemDefault_leavesItToTheSystem', async () => {
    const opened: boolean = await launcher.open('https://example.com/', {
      choice: 'firefox',
      customPath: '',
      override: 'system',
    });

    expect(opened).toBe(false);
    expect(starts.started).toEqual([]);
  });

  it('withACustomBundleOrProgram_startsIt', async () => {
    await launcher.open('https://example.com/', {
      choice: 'custom',
      customPath: '/Applications/Nightly.app',
    });
    await launcher.open('https://example.com/', {
      choice: 'custom',
      customPath: '/opt/browser/run',
    });

    expect(starts.started).toEqual([
      '/usr/bin/open -a /Applications/Nightly.app https://example.com/',
      '/opt/browser/run https://example.com/',
    ]);
  });

  it('withABrowserThatIsNotThere_orACustomPathThatIsNotOne_fallsBackToTheSystem', async () => {
    const missing: boolean = await launcher.open('https://example.com/', {
      choice: 'edge',
      customPath: '',
    });
    const relative: boolean = await launcher.open('https://example.com/', {
      choice: 'custom',
      customPath: 'browser',
    });

    expect(missing).toBe(false);
    expect(relative).toBe(false);
    expect(starts.started).toEqual([]);
    expect(logged.length).toBe(2);
  });

  it('whenTheBrowserDoesNotStart_fallsBackToTheSystem', async () => {
    starts.succeeds = false;

    const opened: boolean = await launcher.open('https://example.com/', {
      choice: 'firefox',
      customPath: '',
    });

    expect(opened).toBe(false);
    expect(logged).toEqual([
      "The browser 'firefox' did not start; opening with the system's default",
    ]);
  });

  it('neverHandsABrowserAnythingButAWebAddress', async () => {
    const mail: boolean = await launcher.open('mailto:someone@example.com', {
      choice: 'firefox',
      customPath: '',
    });

    expect(mail).toBe(false);
    expect(starts.started).toEqual([]);
  });

  it('list_looksOnce_untilAskedToLookAgain', async () => {
    const first: readonly BrowserInfo[] = await launcher.list();
    const checksAfterFirst: number = probe.checks;
    await launcher.list();
    await launcher.open('https://example.com/', { choice: 'firefox', customPath: '' });
    const checksBeforeRefresh: number = probe.checks;
    await launcher.list(true);

    expect(first).toEqual([
      { id: 'firefox', name: 'Firefox', location: '/Applications/Firefox.app' },
      { id: 'safari', name: 'Safari', location: '/Applications/Safari.app' },
    ]);
    expect(checksBeforeRefresh).toBe(checksAfterFirst);
    expect(probe.checks).toBe(checksAfterFirst * 2);
  });
});
