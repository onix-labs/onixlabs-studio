import type * as MonacoApi from 'monaco-editor';
import {
  parseSyntaxTheme,
  ROLE_TOKENS,
  SyntaxTheme,
  SyntaxThemeParse,
  syntaxThemeRules,
} from './syntax-theme';

/**
 * Builds a well-formed theme's data, with the given fields replaced.
 * @param overrides The fields to replace.
 * @returns Returns the data.
 */
function themeData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'test-theme',
    name: 'Test Theme',
    appearance: 'dark',
    tokens: { keyword: '#ff0000', comment: '#00ff00' },
    semanticTokens: { class: '#0000ff' },
    rules: [{ token: 'comment', fontStyle: 'italic' }],
    ...overrides,
  };
}

/**
 * Parses data expected to be refused, and returns why.
 * @param value The data.
 * @returns Returns the errors.
 */
function refusal(value: unknown): readonly string[] {
  const parsed: SyntaxThemeParse = parseSyntaxTheme(value);
  if (parsed.ok) {
    throw new Error('Expected the theme to be refused.');
  }
  return parsed.errors;
}

/**
 * Parses data expected to be accepted.
 * @param value The data.
 * @returns Returns the theme.
 */
function accepted(value: unknown): SyntaxTheme {
  const parsed: SyntaxThemeParse = parseSyntaxTheme(value);
  if (!parsed.ok) {
    throw new Error(`Expected the theme to be accepted: ${parsed.errors.join(' ')}`);
  }
  return parsed.theme;
}

describe('syntax-theme', () => {
  describe('parseSyntaxTheme', () => {
    it('parseSyntaxTheme_whenWellFormed_returnsTheTheme', () => {
      expect(accepted(themeData())).toEqual({
        id: 'test-theme',
        name: 'Test Theme',
        appearance: 'dark',
        tokens: { keyword: '#ff0000', comment: '#00ff00' },
        semanticTokens: { class: '#0000ff' },
        rules: [{ token: 'comment', fontStyle: 'italic' }],
      });
    });

    it('parseSyntaxTheme_whenOnlyTheIdentityIsGiven_acceptsAnEmptyTheme', () => {
      const theme: SyntaxTheme = accepted({ id: 'bare', name: 'Bare', appearance: 'light' });

      expect(theme.tokens).toEqual({});
      expect(theme.semanticTokens).toEqual({});
      expect(theme.rules).toEqual([]);
    });

    it('parseSyntaxTheme_whenNotAnObject_refusesIt', () => {
      expect(refusal(null)).toEqual(['A syntax theme must be an object.']);
      expect(refusal([])).toEqual(['A syntax theme must be an object.']);
      expect(refusal('dracula')).toEqual(['A syntax theme must be an object.']);
    });

    it('parseSyntaxTheme_whenAFieldIsUnknown_refusesIt', () => {
      expect(refusal(themeData({ colours: {} }))).toEqual(['colours is not a known field.']);
    });

    it('parseSyntaxTheme_whenTheIdIsMalformed_refusesIt', () => {
      expect(refusal(themeData({ id: 'One Dark' }))).toContain(
        'id must be lower-case words joined by hyphens.',
      );
      expect(refusal(themeData({ id: undefined }))).toContain(
        'id must be lower-case words joined by hyphens.',
      );
      expect(refusal(themeData({ id: 'a'.repeat(65) }))).toContain(
        'id must be lower-case words joined by hyphens.',
      );
    });

    it('parseSyntaxTheme_whenTheNameIsBlankOrLong_refusesIt', () => {
      expect(refusal(themeData({ name: '  ' }))).toContain(
        'name must be between 1 and 64 characters.',
      );
      expect(refusal(themeData({ name: 'n'.repeat(65) }))).toContain(
        'name must be between 1 and 64 characters.',
      );
    });

    it('parseSyntaxTheme_whenTheAppearanceIsNeitherLightNorDark_refusesIt', () => {
      expect(refusal(themeData({ appearance: 'high-contrast' }))).toEqual([
        'appearance must be light or dark.',
      ]);
    });

    it('parseSyntaxTheme_whenARoleIsUnknown_refusesIt', () => {
      expect(refusal(themeData({ tokens: { keywords: '#ff0000' } }))).toEqual([
        'tokens.keywords is not a known name.',
      ]);
    });

    it('parseSyntaxTheme_whenASemanticTokenTypeIsUnknown_refusesIt', () => {
      expect(refusal(themeData({ semanticTokens: { widget: '#ff0000' } }))).toEqual([
        'semanticTokens.widget is not a known name.',
      ]);
    });

    it('parseSyntaxTheme_whenAColourIsNotRrggbb_refusesIt', () => {
      for (const colour of ['red', '#f00', '#ff000080', 'ff0000', 255]) {
        expect(refusal(themeData({ tokens: { keyword: colour } }))).toEqual([
          'tokens.keyword must be a colour written #rrggbb.',
        ]);
      }
    });

    it('parseSyntaxTheme_whenTheColoursAreNotAnObject_refusesIt', () => {
      expect(refusal(themeData({ tokens: ['#ff0000'] }))).toEqual(['tokens must be an object.']);
    });

    it('parseSyntaxTheme_whenARuleIsMalformed_refusesIt', () => {
      expect(
        refusal(themeData({ rules: [{ token: 'bad token!', foreground: '#ff0000' }] })),
      ).toEqual(['rules[0].token must be a token name.']);
      expect(refusal(themeData({ rules: [{ token: 'comment', fontStyle: 'wavy' }] }))).toEqual([
        'rules[0].fontStyle must be italic, bold, underline or strikethrough.',
      ]);
      expect(refusal(themeData({ rules: [{ token: 'comment' }] }))).toEqual([
        'rules[0] must set a foreground or a fontStyle.',
      ]);
      expect(
        refusal(
          themeData({ rules: [{ token: 'comment', fontStyle: 'bold', background: '#000000' }] }),
        ),
      ).toEqual(['rules[0].background is not a known field.']);
      expect(refusal(themeData({ rules: 'comment' }))).toEqual([
        'rules must be a list of at most 500 rules.',
      ]);
    });

    it('parseSyntaxTheme_whenSeveralPartsAreMalformed_reportsEveryOne', () => {
      const errors: readonly string[] = refusal({
        id: 'Bad',
        name: '',
        appearance: 'dim',
        tokens: { keyword: 'blue' },
        rules: [7],
      });

      expect(errors).toEqual([
        'id must be lower-case words joined by hyphens.',
        'name must be between 1 and 64 characters.',
        'appearance must be light or dark.',
        'tokens.keyword must be a colour written #rrggbb.',
        'rules[0] must be an object.',
      ]);
    });
  });

  describe('syntaxThemeRules', () => {
    it('syntaxThemeRules_spreadsEachRoleOverEveryTokenNameThatMeansIt', () => {
      const rules: MonacoApi.editor.ITokenThemeRule[] = syntaxThemeRules(
        accepted(themeData({ tokens: { control: '#abcdef' }, semanticTokens: {}, rules: [] })),
      );

      expect(rules).toEqual(
        ROLE_TOKENS.control.map((token: string): MonacoApi.editor.ITokenThemeRule => ({
          token,
          foreground: 'ABCDEF',
        })),
      );
    });

    it('syntaxThemeRules_putsSemanticTokensAfterRolesAndRawRulesLast', () => {
      const rules: MonacoApi.editor.ITokenThemeRule[] = syntaxThemeRules(
        accepted(
          themeData({
            tokens: { type: '#111111' },
            semanticTokens: { type: '#222222' },
            rules: [{ token: 'type', foreground: '#333333', fontStyle: 'bold' }],
          }),
        ),
      );

      expect(rules).toEqual([
        { token: 'type', foreground: '111111' },
        { token: 'type.identifier', foreground: '111111' },
        { token: 'type', foreground: '222222' },
        { token: 'type', foreground: '333333', fontStyle: 'bold' },
      ]);
    });
  });
});
