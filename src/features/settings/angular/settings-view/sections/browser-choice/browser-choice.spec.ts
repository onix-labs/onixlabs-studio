import { ComponentFixture, TestBed } from '@angular/core/testing';

import type { BrowserInfo } from '@shared/api/browsers';
import type { DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { Settings } from '@shared/angular/services/settings/settings';
import { Shell } from '@shared/angular/services/shell/shell';
import { BrowserChoice } from './browser-choice';

/**
 * The protected surface of the row exercised here.
 */
interface BrowserChoiceInternals {
  options(): readonly DropdownOption[];
  choose(browser: string): void;
  type(path: string): void;
}

describe('BrowserChoice', () => {
  let fixture: ComponentFixture<BrowserChoice>;
  let settings: Settings;
  let refreshes: boolean[];

  /**
   * Reveals the protected surface under test.
   * @returns Returns the row's internals.
   */
  function internals(): BrowserChoiceInternals {
    return fixture.componentInstance as unknown as BrowserChoiceInternals;
  }

  /**
   * Gets the host element.
   * @returns Returns the element.
   */
  function host(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(async (): Promise<void> => {
    localStorage.clear();
    refreshes = [];
    await TestBed.configureTestingModule({
      imports: [BrowserChoice],
      providers: [
        {
          provide: Shell,
          useValue: {
            listBrowsers: (refresh: boolean): Promise<readonly BrowserInfo[]> => {
              refreshes.push(refresh);
              return Promise.resolve([
                {
                  id: 'chrome',
                  name: 'Google Chrome',
                  location: '/Applications/Google Chrome.app',
                },
                { id: 'firefox', name: 'Firefox', location: '/Applications/Firefox.app' },
              ]);
            },
          },
        },
      ],
    }).compileComponents();
    settings = TestBed.inject(Settings);
    fixture = TestBed.createComponent(BrowserChoice);
    await fixture.whenStable();
  });

  it('offersTheSystemDefault_eachBrowserFound_andOther_lookingAgainAsThePageOpens', () => {
    expect(refreshes).toContain(true);
    expect(
      internals()
        .options()
        .map((option: DropdownOption): string => option.label),
    ).toEqual(['System Default', 'Google Chrome', 'Firefox', 'Other…']);
  });

  it('keepsTheChoice_withTheSystemDefaultAsTheDefault', () => {
    expect(settings.get('browser.browser')).toBe('system');

    internals().choose('firefox');

    expect(settings.get('browser.browser')).toBe('firefox');
  });

  it('aChoiceNotOnThisComputer_stillReadsAsItself', () => {
    settings.set('browser.browser', 'vivaldi');

    expect(internals().options()[1]).toEqual({ value: 'vivaldi', label: 'vivaldi (not found)' });
  });

  it('other_showsTheProgramField_andKeepsOnlyAnAbsolutePath', async () => {
    expect(host().querySelector('[data-testid="browser-path"]')).toBeNull();

    internals().choose('custom');
    await fixture.whenStable();
    internals().type('relative/browser');
    expect(settings.get('browser.customPath')).toBe('');
    internals().type('/opt/browser/run');

    expect(host().querySelector('[data-testid="browser-path"]')).not.toBeNull();
    expect(settings.get('browser.customPath')).toBe('/opt/browser/run');
  });
});
