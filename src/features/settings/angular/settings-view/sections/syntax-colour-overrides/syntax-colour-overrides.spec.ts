import { computed, Signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { Monaco } from '@shared/angular/services/monaco/monaco';
import { SyntaxThemePair } from '@shared/angular/services/monaco/monaco-themes';
import {
  parseSyntaxColourOverrides,
  SyntaxColourGroup,
  SyntaxColourOverrides,
} from '@shared/angular/services/monaco/syntax-colour-overrides';
import { resolveSyntaxTheme } from '@shared/angular/services/monaco/syntax-themes';
import { Settings } from '@shared/angular/services/settings/settings';
import { Theme } from '@shared/angular/services/theme/theme';
import { groupName, SyntaxColourOverridesSection } from './syntax-colour-overrides';

/**
 * Stands in for Monaco, whose real load the settings row starts: the languages are fixed, the colours
 * are read from the real setting, and the load does nothing.
 */
class FakeMonaco {
  /**
   * Holds the settings the colours are read from.
   */
  private readonly settings: Settings = TestBed.inject(Settings);

  /**
   * Gets the colours by language, as the real service reads them.
   */
  public readonly syntaxColourOverrides: Signal<SyntaxColourOverrides> = computed(
    (): SyntaxColourOverrides =>
      parseSyntaxColourOverrides(this.settings.value('textEditor.syntaxColours.languages')()),
  );

  /**
   * Gets the default themes.
   */
  public readonly syntaxThemes: Signal<SyntaxThemePair> = computed((): SyntaxThemePair => ({
    light: resolveSyntaxTheme('light-plus', 'light'),
    dark: resolveSyntaxTheme('dark-plus', 'dark'),
  }));

  /**
   * Gets the languages on offer: three on their own, and C with C++, which share their token names.
   * @returns Returns the groups.
   */
  public syntaxColourGroups(): readonly SyntaxColourGroup[] {
    return [
      { id: 'csharp', postfix: '.cs', members: [{ id: 'csharp', name: 'C#' }] },
      { id: 'go', postfix: '.go', members: [{ id: 'go', name: 'Go' }] },
      { id: 'typescript', postfix: '.ts', members: [{ id: 'typescript', name: 'TypeScript' }] },
      {
        id: 'cpp',
        postfix: '.cpp',
        members: [
          { id: 'cpp', name: 'C++' },
          { id: 'c', name: 'C' },
        ],
      },
    ];
  }

  /**
   * Loads nothing.
   * @returns Returns a settled promise.
   */
  public ensureLoaded(): Promise<void> {
    return Promise.resolve();
  }
}

describe('SyntaxColourOverridesSection', () => {
  let fixture: ComponentFixture<SyntaxColourOverridesSection>;
  let settings: Settings;

  /**
   * Gets the rendered element.
   * @returns Returns the host element.
   */
  function host(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  /**
   * Reads the languages listed.
   * @returns Returns each listed language's name.
   */
  function listed(): readonly string[] {
    return [...host().querySelectorAll('.syntax-colours__name')].map(
      (name: Element): string => name.textContent?.trim() ?? '',
    );
  }

  /**
   * Picks a language to add, and adds it.
   * @param language The language's id.
   */
  async function add(language: string): Promise<void> {
    const select: HTMLSelectElement | null = host().querySelector(
      '[data-testid="syntax-colours-language-picker"] select',
    );
    if (select !== null) {
      select.value = language;
      select.dispatchEvent(new Event('change'));
    }
    await fixture.whenStable();
    host().querySelector<HTMLButtonElement>('[data-testid="syntax-colours-add"] button')?.click();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    localStorage.removeItem('settings');
    await TestBed.configureTestingModule({
      imports: [SyntaxColourOverridesSection],
      providers: [{ provide: Monaco, useFactory: (): FakeMonaco => new FakeMonaco() }],
    }).compileComponents();
    settings = TestBed.inject(Settings);
    TestBed.inject(Theme).setMode('dark');
    fixture = TestBed.createComponent(SyntaxColourOverridesSection);
    await fixture.whenStable();
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  it('render_whenNoLanguageIsListed_saysEveryLanguageUsesTheTheme', () => {
    expect(listed()).toEqual([]);
    expect(host().querySelector('.syntax-colours__empty')).not.toBeNull();
  });

  it('add_listsTheLanguageUsingTheTheme', async () => {
    await add('csharp');

    expect(listed()).toEqual(['C#']);
    expect(settings.get('textEditor.syntaxColours.languages')).toEqual({ csharp: {} });
    // Every kind shows the theme's colour, and offers no way back to it.
    const fields: HTMLElement[] = [...host().querySelectorAll<HTMLElement>('app-colour-field')];
    expect(fields.length).toBe(7);
    expect(fields[0].textContent?.trim()).toBe('Theme');
  });

  it('render_offersLanguagesSharingTheirColoursOnce_namedForAll', () => {
    const options: string[] = [
      ...host().querySelectorAll<HTMLOptionElement>(
        '[data-testid="syntax-colours-language-picker"] option',
      ),
    ].map((option: HTMLOptionElement): string => `${option.value}=${option.textContent?.trim()}`);

    expect(options).toContain('cpp=C and C++');
    expect(options.some((option: string): boolean => option.startsWith('c='))).toBe(false);
  });

  it('groupName_namesTwoByBoth_andMoreByTheGroupsOwnAndTheRest', () => {
    expect(
      groupName({
        id: 'sql',
        postfix: '.sql',
        members: [
          { id: 'sql', name: 'SQL' },
          { id: 'mysql', name: 'MySQL' },
          { id: 'pgsql', name: 'PostgreSQL' },
          { id: 'redshift', name: 'Redshift' },
        ],
      }),
    ).toBe('SQL (MySQL, PostgreSQL, Redshift)');
    expect(
      groupName({
        id: 'html',
        postfix: '.html',
        members: [
          { id: 'html', name: 'HTML' },
          { id: 'svelte', name: 'Svelte' },
        ],
      }),
    ).toBe('HTML and Svelte');
  });

  it('render_offersOnlyLanguagesNotListed', async () => {
    await add('go');

    const options: string[] = [
      ...host().querySelectorAll<HTMLOptionElement>(
        '[data-testid="syntax-colours-language-picker"] option',
      ),
    ].map((option: HTMLOptionElement): string => option.value);
    expect(options).not.toContain('go');
    expect(options).toContain('csharp');
  });

  it('render_showsALanguagesOwnColour_andAWayBackToTheTheme', async () => {
    settings.set('textEditor.syntaxColours.languages', { csharp: { keywords: '#ff0000' } });
    await fixture.whenStable();

    const keywords: HTMLElement = host().querySelector<HTMLElement>(
      'app-colour-field[data-category="keywords"]',
    )!;
    expect(keywords.textContent?.trim()).toBe('#ff0000');
    const reset: HTMLButtonElement | undefined = [
      ...host().querySelectorAll<HTMLButtonElement>('app-button button'),
    ].find((button: HTMLButtonElement): boolean => button.textContent?.trim() === 'Use the theme');
    expect(reset).toBeDefined();

    reset?.click();
    await fixture.whenStable();

    expect(settings.get('textEditor.syntaxColours.languages')).toEqual({ csharp: {} });
  });

  it('remove_takesTheLanguageAndItsColoursAway', async () => {
    settings.set('textEditor.syntaxColours.languages', {
      csharp: { keywords: '#ff0000' },
      go: {},
    });
    await fixture.whenStable();
    expect(listed()).toEqual(['C#', 'Go']);

    host()
      .querySelector<HTMLButtonElement>('[data-testid="syntax-colours-remove"] button')
      ?.click();
    await fixture.whenStable();

    expect(settings.get('textEditor.syntaxColours.languages')).toEqual({ go: {} });
  });
});
