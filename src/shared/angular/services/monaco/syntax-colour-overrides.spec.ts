import type * as MonacoApi from 'monaco-editor';
import { TokenTheme } from 'monaco-editor/editor/common/languages/supports/tokenization.js';
import { vs_dark } from 'monaco-editor/editor/standalone/common/themes.js';
import { asmGrammar } from './monaco-asm-language';
import { csharpGrammar } from './monaco-csharp-language';
import { cypherGrammar } from './monaco-cypher-language';
import { goModuleGrammar } from './monaco-go-module-language';
import { svelteGrammar } from './monaco-svelte-language';
import { tomlGrammar } from './monaco-toml-language';
import {
  ColourableLanguage,
  joinedLanguageGrammar,
  readMonacoGrammar,
  SyntaxColourGroup,
  syntaxColourGroups,
  builtInLanguageGrammar,
  canColourLanguage,
  LanguageGrammar,
  languageModifier,
  MonacoLanguageList,
  languageSemanticLegend,
  monarchLanguageGrammar,
  parseSyntaxColourOverrides,
  SyntaxColourOverrides,
  syntaxColourOverrideRules,
  withLanguageModifier,
  withoutSyntaxLanguage,
  withSyntaxColour,
  withSyntaxLanguage,
} from './syntax-colour-overrides';
import { ROLE_TOKENS, SyntaxRole, syntaxThemeRules } from './syntax-theme';
import { BUILT_IN_SYNTAX_THEMES, resolveSyntaxTheme } from './syntax-themes';

/**
 * Holds the red the specs colour C# with.
 */
const RED: string = '#ff0000';

/**
 * Tells what is known of a language's grammar in these specs: C# as Studio's own grammar says, any
 * other as Monaco's built-in table says.
 * @param language The language.
 * @returns Returns its grammar.
 */
function grammarOf(language: string): LanguageGrammar {
  return language === 'csharp'
    ? monarchLanguageGrammar(csharpGrammar(), language)
    : builtInLanguageGrammar(language);
}

/**
 * Resolves a theme the way Monaco's standalone theme service does for an inheriting `vs-dark` theme:
 * the base theme's rules first, then the theme's own.
 * @param rules The theme's own rules.
 * @returns Returns Monaco's resolved token theme.
 */
function resolved(rules: readonly MonacoApi.editor.ITokenThemeRule[]): TokenTheme {
  return TokenTheme.createFromRawTokenTheme([...vs_dark.rules, ...rules], []);
}

/**
 * Reads the colour and font style Monaco gives a token name.
 * @param theme The resolved theme.
 * @param token The token name.
 * @returns Returns the colour, as `#rrggbb`, and the font style bits.
 */
function styleOf(theme: TokenTheme, token: string): string {
  const metadata: number = theme.match(0, token);
  const colour: string = String(theme.getColorMap()[(metadata >>> 15) & 0x1ff]).toLowerCase();
  return `${colour}/${(metadata >>> 11) & 0xf}`;
}

/**
 * Builds the Dark+ theme's rules with the given colours by language after them.
 * @param overrides The colours by language.
 * @returns Returns Monaco's resolved token theme.
 */
function darkPlus(overrides: SyntaxColourOverrides): TokenTheme {
  return resolved([
    ...syntaxThemeRules(resolveSyntaxTheme('dark-plus', 'dark')),
    ...syntaxColourOverrideRules(overrides, grammarOf),
  ]);
}

/**
 * Lists token names other languages' code carries, for checking a C# colour leaves them alone: every
 * role's names under several postfixes, keywords named after themselves, and semantic tokens with and
 * without a language's modifier and other modifiers.
 * @returns Returns the token names.
 */
function otherLanguagesTokens(): string[] {
  const tokens: string[] = [];
  for (const postfix of ['', '.ts', '.js', '.java', '.html', '.json', '.sql', '.md']) {
    for (const role of Object.keys(ROLE_TOKENS) as SyntaxRole[]) {
      for (const token of ROLE_TOKENS[role]) {
        tokens.push(`${token}${postfix}`);
      }
    }
    tokens.push(`keyword.class${postfix}`, `keyword.public${postfix}`);
  }
  for (const type of ['class', 'function', 'variable', 'parameter', 'keyword', 'string']) {
    tokens.push(type, `${type}.${languageModifier('typescript')}`);
    tokens.push(`${type}.${languageModifier('typescript')}.static.readonly`);
  }
  return tokens;
}

describe('syntax-colour-overrides', () => {
  describe('Monaco rule matching', () => {
    it('match_aThemesKeywordRule_coloursAPostfixedKeyword', () => {
      // A theme's `keyword` rule reaches every grammar's keyword tokens, postfixed or named after
      // the keyword itself, so adding a postfix to a grammar keeps its colours.
      const theme: TokenTheme = darkPlus({});
      const keyword: string = styleOf(theme, 'keyword');
      expect(styleOf(theme, 'keyword.cs')).toBe(keyword);
      expect(styleOf(theme, 'keyword.class.cs')).toBe(keyword);
      expect(styleOf(theme, 'keyword.ts')).toBe(keyword);
    });

    it('match_aLanguagesModifier_leavesASemanticTokensColourAlone', () => {
      for (const syntax of BUILT_IN_SYNTAX_THEMES) {
        const theme: TokenTheme = resolved(syntaxThemeRules(syntax));
        for (const type of Object.keys(syntax.semanticTokens)) {
          expect(
            styleOf(theme, `${type}.${languageModifier('csharp')}`),
            `${syntax.id} ${type}`,
          ).toBe(styleOf(theme, type));
          expect(
            styleOf(theme, `${type}.${languageModifier('csharp')}.static`),
            `${syntax.id} ${type} static`,
          ).toBe(styleOf(theme, `${type}.static`));
        }
      }
    });

    it('match_aCSharpKeywordColour_coloursCSharpKeywords', () => {
      const theme: TokenTheme = darkPlus({ csharp: { keywords: RED } });
      expect(styleOf(theme, 'keyword.cs')).toBe(`${RED}/0`);
      expect(styleOf(theme, 'keyword.class.cs')).toBe(`${RED}/0`);
      expect(styleOf(theme, 'keyword.record.cs')).toBe(`${RED}/0`);
      expect(styleOf(theme, 'keyword.flow.cs')).toBe(`${RED}/0`);
      expect(styleOf(theme, `keyword.${languageModifier('csharp')}`)).toBe(`${RED}/0`);
    });

    it('match_aCSharpColour_leavesEveryOtherLanguageAlone', () => {
      const before: TokenTheme = darkPlus({});
      const after: TokenTheme = darkPlus({
        csharp: {
          keywords: RED,
          strings: RED,
          comments: RED,
          numbers: RED,
          types: RED,
          functions: RED,
          variables: RED,
        },
      });
      for (const token of otherLanguagesTokens()) {
        expect(styleOf(after, token), token).toBe(styleOf(before, token));
      }
    });

    it('match_aCSharpTypeColour_coloursCSharpsSemanticTypesWhateverTheirModifiers', () => {
      const theme: TokenTheme = darkPlus({ csharp: { types: RED } });
      const csharp: string = languageModifier('csharp');
      expect(styleOf(theme, `class.${csharp}`)).toBe(`${RED}/0`);
      expect(styleOf(theme, `class.${csharp}.static.readonly`)).toBe(`${RED}/0`);
      expect(styleOf(theme, 'type.identifier.cs')).toBe(`${RED}/0`);
      expect(styleOf(theme, `class.${languageModifier('typescript')}`)).not.toBe(`${RED}/0`);
    });

    it('match_aLanguagesColour_keepsTheThemesFontStyle', () => {
      // One Dark's comments are italic; a language's own comment colour keeps them so.
      const theme: TokenTheme = resolved([
        ...syntaxThemeRules(resolveSyntaxTheme('one-dark', 'dark')),
        ...syntaxColourOverrideRules({ csharp: { comments: RED } }, grammarOf),
      ]);
      expect(styleOf(theme, 'comment.cs')).toBe(`${RED}/1`);
    });

    it('match_aLanguagesColour_winsOverTheThemesOwnRuleForThatLanguage', () => {
      const theme: TokenTheme = resolved([
        { token: 'keyword.cs', foreground: '00FF00' },
        ...syntaxColourOverrideRules({ csharp: { keywords: RED } }, grammarOf),
      ]);
      expect(styleOf(theme, 'keyword.cs')).toBe(`${RED}/0`);
    });
  });

  describe('syntaxColourOverrideRules', () => {
    it('syntaxColourOverrideRules_whenNone_isEmpty', () => {
      expect(syntaxColourOverrideRules({}, grammarOf)).toEqual([]);
      expect(syntaxColourOverrideRules({ csharp: {} }, grammarOf)).toEqual([]);
    });

    it('syntaxColourOverrideRules_spreadsAColourOverTheLanguagesTokenNames', () => {
      const tokens: string[] = syntaxColourOverrideRules(
        { typescript: { strings: '#ABCDEF' } },
        grammarOf,
      ).map((rule: MonacoApi.editor.ITokenThemeRule): string => {
        expect(rule.foreground).toBe('ABCDEF');
        return rule.token;
      });
      expect(tokens).toContain('string.ts');
      expect(tokens).toContain('attribute.value.ts');
      expect(tokens).toContain(`string.${languageModifier('typescript')}`);
      expect(tokens.some((token: string): boolean => token.startsWith('keyword'))).toBe(false);
    });

    it('syntaxColourOverrideRules_forKeywords_namesEachOfTheGrammarsWords', () => {
      const tokens: string[] = syntaxColourOverrideRules(
        { csharp: { keywords: RED } },
        grammarOf,
      ).map((rule: MonacoApi.editor.ITokenThemeRule): string => rule.token);
      expect(tokens).toContain('keyword.class.cs');
      expect(tokens).toContain('keyword.async.cs');
      expect(new Set<string>(tokens).size).toBe(tokens.length);
    });

    it('syntaxColourOverrideRules_whenTheGrammarHasNoPostfix_coloursSemanticTokensOnly', () => {
      const tokens: string[] = syntaxColourOverrideRules({ php: { keywords: RED } }, grammarOf).map(
        (rule: MonacoApi.editor.ITokenThemeRule): string => rule.token,
      );
      expect(tokens).toEqual([
        `keyword.${languageModifier('php')}`,
        `modifier.${languageModifier('php')}`,
      ]);
    });

    it('syntaxColourOverrideRules_includesTheGrammarsOwnNamesForTheKind', () => {
      const grammar: LanguageGrammar = {
        postfix: '.zig',
        words: [],
        tokens: ['keyword.special', 'string.quote', 'string.key', 'identifier'],
      };
      const tokens: string[] = syntaxColourOverrideRules(
        { zig: { keywords: RED, strings: RED } },
        (): LanguageGrammar => grammar,
      ).map((rule: MonacoApi.editor.ITokenThemeRule): string => rule.token);
      expect(tokens).toContain('keyword.special.zig');
      expect(tokens).toContain('string.quote.zig');
      // A key is coloured as a key, whatever colour the language's strings are.
      expect(tokens).not.toContain('string.key.zig');
      expect(tokens).not.toContain('identifier.zig');
    });

    it('syntaxColourOverrideRules_leavesANameAnotherRoleClaims', () => {
      // JSON's `true` is `keyword.json`, which the themes colour as a constant.
      const tokens: string[] = syntaxColourOverrideRules(
        { json: { keywords: RED } },
        grammarOf,
      ).map((rule: MonacoApi.editor.ITokenThemeRule): string => rule.token);
      expect(tokens).not.toContain('keyword.json');
      expect(tokens).toContain('keyword.flow.json');
    });

    it('syntaxColourOverrideRules_takesTheLanguagesInIdentifierOrder', () => {
      const tokens: string[] = syntaxColourOverrideRules(
        { pgsql: { comments: '#000001' }, mysql: { comments: '#000002' } },
        grammarOf,
      )
        .filter((rule: MonacoApi.editor.ITokenThemeRule): boolean => rule.token === 'comment.sql')
        .map((rule: MonacoApi.editor.ITokenThemeRule): string => rule.foreground ?? '');
      expect(tokens).toEqual(['000002', '000001']);
    });
  });

  describe('parseSyntaxColourOverrides', () => {
    it('parseSyntaxColourOverrides_keepsWellFormedColours', () => {
      expect(parseSyntaxColourOverrides({ csharp: { keywords: '#FF0000' }, markdown: {} })).toEqual(
        { csharp: { keywords: '#ff0000' }, markdown: {} },
      );
    });

    it('parseSyntaxColourOverrides_dropsWhatIsMalformed', () => {
      expect(
        parseSyntaxColourOverrides({
          csharp: { keywords: 'red', strings: '#00ff00', shadows: '#000000', numbers: 7 },
          'bad id!': { keywords: '#ff0000' },
          go: 'blue',
          rust: ['#ff0000'],
        }),
      ).toEqual({ csharp: { strings: '#00ff00' } });
    });

    it('parseSyntaxColourOverrides_whenNotAnObject_readsAsNone', () => {
      for (const value of [undefined, null, 'csharp', 42, ['#ff0000']]) {
        expect(parseSyntaxColourOverrides(value)).toEqual({});
      }
    });
  });

  describe('editing', () => {
    it('withSyntaxColour_setsAndClearsOneKind', () => {
      const set: SyntaxColourOverrides = withSyntaxColour({}, 'csharp', 'keywords', '#FF0000');
      expect(set).toEqual({ csharp: { keywords: '#ff0000' } });
      expect(withSyntaxColour(set, 'csharp', 'keywords', null)).toEqual({ csharp: {} });
    });

    it('withSyntaxLanguage_listsALanguageOnce', () => {
      const listed: SyntaxColourOverrides = withSyntaxLanguage({}, 'go');
      expect(listed).toEqual({ go: {} });
      const coloured: SyntaxColourOverrides = withSyntaxColour(listed, 'go', 'types', '#123456');
      expect(withSyntaxLanguage(coloured, 'go')).toBe(coloured);
    });

    it('withoutSyntaxLanguage_removesTheLanguage', () => {
      expect(withoutSyntaxLanguage({ go: {}, rust: {} }, 'go')).toEqual({ rust: {} });
    });
  });

  describe('grammars', () => {
    it('monarchLanguageGrammar_readsThePostfixAndTheWords', () => {
      const grammar: LanguageGrammar = monarchLanguageGrammar(csharpGrammar(), 'csharp');
      expect(grammar.postfix).toBe('.cs');
      expect(grammar.words).toContain('class');
      expect(grammar.words).toContain('namespace');
    });

    it('monarchLanguageGrammar_whenNoPostfix_usesTheLanguageAsMonacoDoes', () => {
      expect(monarchLanguageGrammar({ keywords: ['let', '+=', 7] }, 'zig')).toEqual({
        postfix: '.zig',
        words: ['let'],
        tokens: [],
      });
      expect(monarchLanguageGrammar(null, 'zig').postfix).toBe('.zig');
    });

    it('coreGrammars_eachEndTheirTokensInAPostfix', () => {
      // Every grammar core registers can be coloured on its own; Svelte shares HTML's postfix, so the
      // HTML theme rules keep reaching its markup.
      const core: [string, unknown][] = [
        ['asm', asmGrammar()],
        ['csharp', csharpGrammar()],
        ['cypher', cypherGrammar()],
        ['go.mod', goModuleGrammar()],
        ['svelte', svelteGrammar()],
        ['toml', tomlGrammar()],
      ];
      for (const [language, grammar] of core) {
        const read: LanguageGrammar = monarchLanguageGrammar(grammar, language);
        expect(canColourLanguage(language, read), language).toBe(true);
      }
      expect(monarchLanguageGrammar(svelteGrammar(), 'svelte').postfix).toBe('.html');
    });

    it('builtInLanguageGrammar_knowsMonacosPostfixes', () => {
      expect(builtInLanguageGrammar('typescript').postfix).toBe('.ts');
      expect(builtInLanguageGrammar('java').postfix).toBe('.java');
      expect(canColourLanguage('php', builtInLanguageGrammar('php'))).toBe(false);
      expect(canColourLanguage('plaintext', builtInLanguageGrammar('plaintext'))).toBe(false);
    });
  });

  describe('groups', () => {
    /**
     * Lists languages by identifier, each named after it.
     * @param ids The identifiers.
     * @returns Returns the languages.
     */
    function languages(...ids: string[]): ColourableLanguage[] {
      return ids.map((id: string): ColourableLanguage => ({ id, name: id.toUpperCase() }));
    }

    /**
     * Finds the group a language is in.
     * @param groups The groups.
     * @param id The language.
     * @returns Returns its group.
     */
    function groupOf(groups: readonly SyntaxColourGroup[], id: string): SyntaxColourGroup {
      return groups.find((group: SyntaxColourGroup): boolean =>
        group.members.some((member: ColourableLanguage): boolean => member.id === id),
      )!;
    }

    it('syntaxColourGroups_gathersLanguagesSharingAPostfix_underTheOneNamedForIt', () => {
      const groups: SyntaxColourGroup[] = syntaxColourGroups(
        languages(
          'c',
          'cpp',
          'mysql',
          'pgsql',
          'redshift',
          'sql',
          'verilog',
          'systemverilog',
          'go',
        ),
        grammarOf,
      );

      expect(groupOf(groups, 'c').id).toBe('cpp');
      expect(
        groupOf(groups, 'c').members.map((member: ColourableLanguage): string => member.id),
      ).toEqual(['cpp', 'c']);
      expect(groupOf(groups, 'pgsql').id).toBe('sql');
      expect(groupOf(groups, 'pgsql').members.length).toBe(4);
      // No member is named as `.sv` is, so the first by identifier keeps the colours.
      expect(groupOf(groups, 'verilog').id).toBe('systemverilog');
      expect(groupOf(groups, 'go').members.length).toBe(1);
      expect(groups.length).toBe(4);
    });

    it('syntaxColourGroups_leavesOutWhatCannotBeColouredOnItsOwn', () => {
      expect(syntaxColourGroups(languages('php', 'plaintext', 'go'), grammarOf).length).toBe(1);
    });

    it('syntaxColourOverrideRules_forAGroup_coloursEachMembersSemanticTokens', () => {
      const tokens: string[] = syntaxColourOverrideRules(
        { cpp: { types: RED } },
        grammarOf,
        (): readonly string[] => ['cpp', 'c'],
      ).map((rule: MonacoApi.editor.ITokenThemeRule): string => rule.token);

      expect(tokens).toContain('type.cpp');
      expect(tokens).toContain(`class.${languageModifier('cpp')}`);
      expect(tokens).toContain(`class.${languageModifier('c')}`);
    });

    it('joinedLanguageGrammar_joinsTheNamesOfEveryGrammar', () => {
      expect(
        joinedLanguageGrammar([
          { postfix: '.html', words: ['a'], tokens: ['tag'] },
          { postfix: '.html', words: ['b'], tokens: ['tag', 'keyword.svelte'] },
        ]),
      ).toEqual({ postfix: '.html', words: ['a', 'b'], tokens: ['tag', 'keyword.svelte'] });
    });
  });

  describe('readMonacoGrammar', () => {
    /**
     * Stands in for Monaco's language list, with one language registered with the given loader.
     * @param loader The loader.
     * @returns Returns the list.
     */
    function listWith(loader: unknown): MonacoLanguageList {
      return {
        getLanguages: (): MonacoApi.languages.ILanguageExtensionPoint[] => [
          { id: 'x', loader } as MonacoApi.languages.ILanguageExtensionPoint,
        ],
      };
    }

    it('readMonacoGrammar_readsMonacosOwnGrammar_throughItsLoader', async () => {
      // ⛔ Monaco's real registrations: a Monaco upgrade that stops handing back the loader with each
      // language fails here, rather than quietly colouring only the shared names.
      const { languages } = await import('monaco-editor/editor/editor.api.js');
      await import('monaco-editor/languages/definitions/cpp/register.js');

      const grammar: LanguageGrammar | null = await readMonacoGrammar(languages, 'cpp');

      expect(grammar?.postfix).toBe('.cpp');
      expect(grammar?.words).toContain('class');
      // Loading Monaco's editor module the first time takes a few seconds.
    }, 60_000);

    it('readMonacoGrammar_whenTheLoaderThrowsOrAnswersNothing_readsAsNull', async () => {
      const throwing: () => never = (): never => {
        throw new Error('boom');
      };

      expect(await readMonacoGrammar(listWith(throwing), 'x')).toBeNull();
      expect(
        await readMonacoGrammar(
          listWith((): number => 7),
          'x',
        ),
      ).toBeNull();
      expect(
        await readMonacoGrammar(
          listWith((): Promise<never> => Promise.reject(new Error('no'))),
          'x',
        ),
      ).toBeNull();
      expect(await readMonacoGrammar(listWith(undefined), 'x')).toBeNull();
      expect(await readMonacoGrammar(listWith(undefined), 'missing')).toBeNull();
    });
  });

  describe('semantic legend', () => {
    it('languageSemanticLegend_putsTheLanguagesModifierFirst', () => {
      expect(
        languageSemanticLegend({ tokenTypes: ['class'], tokenModifiers: ['static'] }, 'go.mod'),
      ).toEqual({ tokenTypes: ['class'], tokenModifiers: ['language-go_mod', 'static'] });
    });

    it('withLanguageModifier_movesEachModifierUpABitAndSetsTheLanguages', () => {
      expect(withLanguageModifier(0)).toBe(1);
      expect(withLanguageModifier(0b101)).toBe(0b1011);
    });
  });
});
