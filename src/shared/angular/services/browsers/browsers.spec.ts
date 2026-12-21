import { TestBed } from '@angular/core/testing';

import type { BrowserInfo } from '@shared/api/browsers';
import type { MenuItem } from '@shared/angular/components/menu/menu';
import { Settings } from '@shared/angular/services/settings/settings';
import { Shell } from '@shared/angular/services/shell/shell';
import { Browsers, programName } from './browsers';

/**
 * A shell client that answers with two browsers and counts how often it is asked.
 */
class FakeShell {
  /**
   * Holds each request's refresh flag.
   */
  public readonly requests: boolean[] = [];

  public listBrowsers(refresh: boolean): Promise<readonly BrowserInfo[]> {
    this.requests.push(refresh);
    return Promise.resolve([
      { id: 'firefox', name: 'Firefox', location: '/Applications/Firefox.app' },
      { id: 'safari', name: 'Safari', location: '/Applications/Safari.app' },
    ]);
  }
}

describe('Browsers', () => {
  let shell: FakeShell;
  let browsers: Browsers;

  beforeEach(async (): Promise<void> => {
    localStorage.clear();
    shell = new FakeShell();
    TestBed.configureTestingModule({ providers: [{ provide: Shell, useValue: shell }] });
    browsers = TestBed.inject(Browsers);
    await browsers.load();
  });

  it('asksForTheBrowsersOnce_untilToldToLookAgain', async () => {
    await browsers.load();
    await browsers.load(true);

    expect(shell.requests).toEqual([false, true]);
    expect(browsers.detected().map((browser: BrowserInfo): string => browser.id)).toEqual([
      'firefox',
      'safari',
    ]);
  });

  it('browseWith_offersTheSystemDefaultAndEachBrowser_markingSettingsChoice', () => {
    TestBed.inject(Settings).set('browser.browser', 'safari');

    const item: MenuItem = browsers.browseWithItem();

    expect(item.label).toBe('Browse With');
    expect(
      item.children?.map((child: MenuItem): string => `${child.label}${child.active ? ' ✓' : ''}`),
    ).toEqual(['System Default', 'Firefox', 'Safari ✓']);
  });

  it('browseWith_offersTheUsersOwnProgram_whenSettingsNamesOne', () => {
    TestBed.inject(Settings).set('browser.customPath', '/Applications/Firefox Nightly.app');

    const item: MenuItem = browsers.browseWithItem();

    expect(item.children?.at(-1)).toEqual({
      id: 'browse-with:custom',
      label: 'Firefox Nightly',
      active: false,
    });
  });

  it('readsTheBrowserAChosenRowNames', () => {
    expect(browsers.browserOfMenuChoice('browse-with:firefox')).toBe('firefox');
    expect(browsers.browserOfMenuChoice('browse-with:system')).toBe('system');
    expect(browsers.browserOfMenuChoice('browse-with:../../x')).toBeUndefined();
    expect(browsers.browserOfMenuChoice('copy')).toBeUndefined();
  });
});

describe('programName', () => {
  it('namesAProgramByItsFile', () => {
    expect(programName('/Applications/Firefox Nightly.app/')).toBe('Firefox Nightly');
    expect(programName('C:\\Browsers\\pale.exe')).toBe('pale');
    expect(programName('/opt/surf/surf')).toBe('surf');
  });
});
