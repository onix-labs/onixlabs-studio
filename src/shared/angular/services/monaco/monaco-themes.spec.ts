import type * as MonacoApi from 'monaco-editor';
import { accentSelectionHex, defineThemes } from './monaco-themes';
import { resolveSyntaxTheme } from './syntax-themes';

/**
 * Registers the themes into a stand-in Monaco and returns what each was registered as.
 * @param dark The dark-mode syntax theme's identifier.
 * @param light The light-mode syntax theme's identifier.
 * @param languageRules The rules for each language's own colours.
 * @returns Returns the theme data, by theme name.
 */
function definedThemes(
  dark: string,
  light: string,
  languageRules: readonly MonacoApi.editor.ITokenThemeRule[] = [],
): Map<string, MonacoApi.editor.IStandaloneThemeData> {
  const themes: Map<string, MonacoApi.editor.IStandaloneThemeData> = new Map<
    string,
    MonacoApi.editor.IStandaloneThemeData
  >();
  const monaco: typeof MonacoApi = {
    editor: {
      defineTheme: (name: string, data: MonacoApi.editor.IStandaloneThemeData): void => {
        themes.set(name, data);
      },
    },
  } as unknown as typeof MonacoApi;
  defineThemes(
    monaco,
    false,
    {
      dark: resolveSyntaxTheme(dark, 'dark'),
      light: resolveSyntaxTheme(light, 'light'),
    },
    languageRules,
  );
  return themes;
}

describe('monaco-themes', () => {
  describe('accentSelectionHex', () => {
    it('accentSelectionHex_whenWellFormedTriplet_returnsTranslucentHex', () => {
      expect(accentSelectionHex('59, 130, 246')).toBe('#3b82f659');
    });

    it('accentSelectionHex_clampsAndRoundsChannels', () => {
      expect(accentSelectionHex('0, 255, 300')).toBe('#00ffff59');
    });

    it('accentSelectionHex_whenMalformed_returnsNull', () => {
      expect(accentSelectionHex('')).toBeNull();
      expect(accentSelectionHex('59, 130')).toBeNull();
      expect(accentSelectionHex('59, 130, 246, 1')).toBeNull();
      expect(accentSelectionHex('59, x, 246')).toBeNull();
    });
  });

  describe('defineThemes', () => {
    it('defineThemes_colourEachModesThemesWithThatModesSyntaxTheme', () => {
      const themes: Map<string, MonacoApi.editor.IStandaloneThemeData> = definedThemes(
        'dracula',
        'github-light',
      );

      for (const name of ['onix-dark-outline', 'onix-dark-filled']) {
        expect(themes.get(name)?.rules).toContainEqual({ token: '', foreground: 'F8F8F2' });
      }
      for (const name of ['onix-light-outline', 'onix-light-filled']) {
        expect(themes.get(name)?.rules).toContainEqual({ token: '', foreground: '1F2328' });
      }
    });

    it('defineThemes_putsEachLanguagesColoursAfterEitherModesTheme', () => {
      const rule: MonacoApi.editor.ITokenThemeRule = { token: 'keyword.cs', foreground: 'FF0000' };
      const themes: Map<string, MonacoApi.editor.IStandaloneThemeData> = definedThemes(
        'dark-plus',
        'light-plus',
        [rule],
      );

      for (const data of themes.values()) {
        expect(data.rules.at(-1)).toEqual(rule);
      }
    });

    it('defineThemes_keepsStudiosChromeWhateverTheSyntaxTheme', () => {
      const plus: Map<string, MonacoApi.editor.IStandaloneThemeData> = definedThemes(
        'dark-plus',
        'light-plus',
      );
      const other: Map<string, MonacoApi.editor.IStandaloneThemeData> = definedThemes(
        'one-dark',
        'solarized-light',
      );

      for (const name of plus.keys()) {
        expect(other.get(name)?.colors).toEqual(plus.get(name)?.colors);
        expect(other.get(name)?.base).toBe(plus.get(name)?.base);
      }
    });
  });
});
