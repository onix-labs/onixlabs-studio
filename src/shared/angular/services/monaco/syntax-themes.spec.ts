import type * as MonacoApi from 'monaco-editor';
import {
  ROLE_TOKENS,
  SYNTAX_ROLES,
  SyntaxRole,
  SyntaxTheme,
  syntaxThemeRules,
} from './syntax-theme';
import {
  BUILT_IN_SYNTAX_THEMES,
  DEFAULT_DARK_SYNTAX_THEME,
  DEFAULT_LIGHT_SYNTAX_THEME,
  resolveSyntaxTheme,
  syntaxThemeOptions,
} from './syntax-themes';

/**
 * Lists every token name Monaco's own `vs` and `vs-dark` themes give a colour (from
 * `monaco-editor/esm/vs/editor/standalone/common/themes.js`). A theme built on them inherits each of
 * these unless it colours the name itself, so a complete syntax theme has to cover them all.
 */
const MONACO_BASE_TOKENS: readonly string[] = [
  '',
  'invalid',
  'variable',
  'variable.predefined',
  'variable.parameter',
  'constant',
  'comment',
  'number',
  'number.hex',
  'regexp',
  'annotation',
  'type',
  'delimiter',
  'delimiter.html',
  'delimiter.xml',
  'tag',
  'tag.id.pug',
  'tag.class.pug',
  'meta.scss',
  'meta.tag',
  'metatag',
  'metatag.content.html',
  'metatag.html',
  'metatag.xml',
  'key',
  'string.key.json',
  'string.value.json',
  'attribute.name',
  'attribute.value',
  'attribute.value.number',
  'attribute.value.number.css',
  'attribute.value.unit',
  'attribute.value.unit.css',
  'attribute.value.hex.css',
  'attribute.value.html',
  'attribute.value.xml',
  'string',
  'string.html',
  'string.sql',
  'string.yaml',
  'keyword',
  'keyword.json',
  'keyword.flow',
  'keyword.flow.scss',
  'operator.scss',
  'operator.sql',
  'operator.swift',
  'predefined.sql',
];

/**
 * Holds the background each palette was designed on, to compare readability on Studio's own.
 */
const DESIGNED_BACKGROUNDS: Readonly<Record<string, string>> = {
  'dark-plus': '#1e1e1e',
  'light-plus': '#ffffff',
  'one-dark': '#282c34',
  'solarized-dark': '#002b36',
  'solarized-light': '#fdf6e3',
  'github-dark': '#0d1117',
  'github-light': '#ffffff',
  dracula: '#282a36',
};

/**
 * Holds Studio's editor backgrounds (`--gray-900` and `--gray-100`), which every theme is drawn on.
 */
const STUDIO_BACKGROUNDS: Readonly<Record<'light' | 'dark', string>> = {
  dark: '#212529',
  light: '#f8f9fa',
};

/**
 * Computes a colour's relative luminance, as WCAG defines it.
 * @param colour The `#rrggbb` colour.
 * @returns Returns the luminance, from 0 to 1.
 */
function luminance(colour: string): number {
  const [red, green, blue] = [1, 3, 5].map((start: number): number => {
    const channel: number = parseInt(colour.slice(start, start + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/**
 * Computes the WCAG contrast ratio between two colours.
 * @param a The one colour.
 * @param b The other.
 * @returns Returns the ratio, from 1 to 21.
 */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x: number, y: number): number => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Gets a shipped theme by identifier.
 * @param id The identifier.
 * @returns Returns the theme.
 */
function shipped(id: string): SyntaxTheme {
  return BUILT_IN_SYNTAX_THEMES.find((theme: SyntaxTheme): boolean => theme.id === id)!;
}

describe('syntax-themes', () => {
  it('builtInSyntaxThemes_shipsTheCuratedSet_withUniqueIdentifiers', () => {
    const ids: readonly string[] = BUILT_IN_SYNTAX_THEMES.map(
      (theme: SyntaxTheme): string => theme.id,
    );

    expect(ids).toEqual([
      'dark-plus',
      'light-plus',
      'one-dark',
      'solarized-dark',
      'solarized-light',
      'github-dark',
      'github-light',
      'dracula',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('darkPlusAndLightPlus_colourExactlyAsStudioDidBeforeThemes', () => {
    // The colours the editor's language-server tokens had before syntax themes (#1003): the default
    // must not change how anyone's code looks.
    const before: (teal: string, yellow: string, blue: string, constant: string) => object[] = (
      teal: string,
      yellow: string,
      blue: string,
      constant: string,
    ): object[] => [
      ...[
        'type',
        'class',
        'interface',
        'enum',
        'struct',
        'typeParameter',
        'namespace',
        'macro',
      ].map((token: string): object => ({ token, foreground: teal })),
      ...['function', 'method', 'decorator'].map((token: string): object => ({
        token,
        foreground: yellow,
      })),
      ...['variable', 'parameter', 'property'].map((token: string): object => ({
        token,
        foreground: blue,
      })),
      { token: 'enumMember', foreground: constant },
    ];

    expect(syntaxThemeRules(shipped(DEFAULT_DARK_SYNTAX_THEME))).toEqual(
      before('4EC9B0', 'DCDCAA', '9CDCFE', '4FC1FF'),
    );
    expect(syntaxThemeRules(shipped(DEFAULT_LIGHT_SYNTAX_THEME))).toEqual(
      before('267F99', '795E26', '001080', '0070C1'),
    );
  });

  it('curatedThemes_colourEveryRole', () => {
    for (const theme of BUILT_IN_SYNTAX_THEMES) {
      if (theme.id === DEFAULT_DARK_SYNTAX_THEME || theme.id === DEFAULT_LIGHT_SYNTAX_THEME) {
        continue;
      }
      const missing: SyntaxRole[] = SYNTAX_ROLES.filter(
        (role: SyntaxRole): boolean => theme.tokens[role] === undefined,
      );
      expect(missing, theme.id).toEqual([]);
    }
  });

  it('roleTokens_coverEveryTokenMonacosOwnThemesColour', () => {
    // So no colour of Monaco's base theme shows through a curated theme.
    const covered: Set<string> = new Set<string>(Object.values(ROLE_TOKENS).flat());

    expect(MONACO_BASE_TOKENS.filter((token: string): boolean => !covered.has(token))).toEqual([]);
  });

  it('curatedThemes_colourEverySemanticTokenTypeStudioColoursToday', () => {
    const types: readonly string[] = Object.keys(shipped(DEFAULT_DARK_SYNTAX_THEME).semanticTokens);
    for (const theme of BUILT_IN_SYNTAX_THEMES) {
      expect(
        types.filter((type: string): boolean => theme.semanticTokens[type] === undefined),
        theme.id,
      ).toEqual([]);
    }
  });

  it('curatedThemes_giveARoleAndASemanticTokenOfTheSameNameTheSameColour', () => {
    // A semantic token rule shares its name with the grammar's (`type`, `function`, `variable`) and,
    // coming later, wins; so a role coloured differently would never show (#1003 review).
    for (const theme of BUILT_IN_SYNTAX_THEMES) {
      for (const name of ['type', 'function', 'variable'] as const) {
        const role: string | undefined = theme.tokens[name];
        const semantic: string | undefined = theme.semanticTokens[name];
        if (role !== undefined && semantic !== undefined) {
          expect(role.toLowerCase(), `${theme.id} ${name}`).toBe(semantic.toLowerCase());
        }
      }
    }
  });

  it('github_leavesVariablesInTheTextColour_asItsThemeDoes', () => {
    expect(shipped('github-dark').tokens.variable).toBe('#e6edf3');
    expect(shipped('github-light').tokens.variable).toBe('#1f2328');
  });

  it('everyTheme_staysReadableOnStudiosEditorBackground', () => {
    // Studio paints the background, not the theme. Each colour must read at least at AA (4.5:1) on
    // Studio's background, or lose no more than a tenth of the contrast it has on the background its
    // palette was designed for (some palettes' comments are faint by design).
    for (const theme of BUILT_IN_SYNTAX_THEMES) {
      const studio: string = STUDIO_BACKGROUNDS[theme.appearance];
      const designed: string = DESIGNED_BACKGROUNDS[theme.id];
      const colours: Record<string, string> = {
        ...theme.tokens,
        ...theme.semanticTokens,
      };
      for (const [name, colour] of Object.entries(colours)) {
        const floor: number = Math.min(4.5, contrast(colour, designed) * 0.9);
        expect(contrast(colour, studio), `${theme.id} ${name}`).toBeGreaterThanOrEqual(floor);
      }
    }
  });

  describe('resolveSyntaxTheme', () => {
    it('resolveSyntaxTheme_whenTheChoiceSuitsTheMode_returnsIt', () => {
      expect(resolveSyntaxTheme('dracula', 'dark').id).toBe('dracula');
      expect(resolveSyntaxTheme('solarized-light', 'light').id).toBe('solarized-light');
    });

    it('resolveSyntaxTheme_whenTheChoiceIsForTheOtherMode_returnsTheModesDefault', () => {
      expect(resolveSyntaxTheme('dracula', 'light').id).toBe(DEFAULT_LIGHT_SYNTAX_THEME);
      expect(resolveSyntaxTheme('github-light', 'dark').id).toBe(DEFAULT_DARK_SYNTAX_THEME);
    });

    it('resolveSyntaxTheme_whenTheChoiceIsUnknown_returnsTheModesDefault', () => {
      expect(resolveSyntaxTheme('monokai', 'dark').id).toBe(DEFAULT_DARK_SYNTAX_THEME);
      expect(resolveSyntaxTheme('', 'light').id).toBe(DEFAULT_LIGHT_SYNTAX_THEME);
    });
  });

  describe('syntaxThemeOptions', () => {
    it('syntaxThemeOptions_offersOnlyTheModesThemes_theDefaultFirst', () => {
      expect(syntaxThemeOptions('dark')).toEqual([
        { value: 'dark-plus', label: 'Dark+' },
        { value: 'one-dark', label: 'One Dark' },
        { value: 'solarized-dark', label: 'Solarized Dark' },
        { value: 'github-dark', label: 'GitHub Dark' },
        { value: 'dracula', label: 'Dracula' },
      ]);
      expect(syntaxThemeOptions('light')).toEqual([
        { value: 'light-plus', label: 'Light+' },
        { value: 'solarized-light', label: 'Solarized Light' },
        { value: 'github-light', label: 'GitHub Light' },
      ]);
    });
  });

  it('syntaxThemeRules_forACuratedTheme_setsTheDefaultTextColour', () => {
    const rules: MonacoApi.editor.ITokenThemeRule[] = syntaxThemeRules(shipped('one-dark'));

    expect(rules).toContainEqual({ token: '', foreground: 'ABB2BF' });
  });
});
