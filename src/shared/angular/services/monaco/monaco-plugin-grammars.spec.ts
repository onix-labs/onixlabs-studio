import type * as MonacoApi from 'monaco-editor';
import type { ContributedGrammar } from '@shared/api/plugin-channels';
import { parseMonarchGrammar } from '@shared/api/monarch-grammar';
import { asmGrammar } from './monaco-asm-language';
import { csharpGrammar } from './monaco-csharp-language';
import { cssGrammar } from './monaco-css-language';
import { cypherGrammar } from './monaco-cypher-language';
import { goModuleGrammar } from './monaco-go-module-language';
import { lessGrammar } from './monaco-less-language';
import { AppliedGrammar, applyPluginGrammars } from './monaco-plugin-grammars';
import { scssGrammar } from './monaco-scss-language';
import { svelteGrammar } from './monaco-svelte-language';
import { tomlGrammar } from './monaco-toml-language';

/**
 * A Monaco stand-in that keeps one tokens provider per language, as Monaco's registry does: a later
 * registration replaces an earlier one, and disposing a registration removes it only while it is still
 * the one in force.
 */
class FakeMonaco {
  public readonly languages: readonly MonacoApi.languages.ILanguageExtensionPoint[] = [];
  public readonly providers: Map<string, MonacoApi.languages.IMonarchLanguage> = new Map<
    string,
    MonacoApi.languages.IMonarchLanguage
  >();
  public readonly factories: Map<string, MonacoApi.languages.IMonarchLanguage> = new Map<
    string,
    MonacoApi.languages.IMonarchLanguage
  >();
  public refuse: string | null = null;

  public get api(): typeof MonacoApi {
    const languages: MonacoApi.languages.ILanguageExtensionPoint[] = this
      .languages as MonacoApi.languages.ILanguageExtensionPoint[];
    return {
      languages: {
        getLanguages: (): MonacoApi.languages.ILanguageExtensionPoint[] => languages,
        register: (language: MonacoApi.languages.ILanguageExtensionPoint): void =>
          void languages.push(language),
        registerTokensProviderFactory: (
          id: string,
          factory: { create(): MonacoApi.languages.IMonarchLanguage },
        ): MonacoApi.IDisposable => {
          this.factories.set(id, factory.create());
          return { dispose: (): void => void this.factories.delete(id) };
        },
        setMonarchTokensProvider: (
          id: string,
          definition: MonacoApi.languages.IMonarchLanguage,
        ): MonacoApi.IDisposable => {
          if (id === this.refuse) {
            throw new Error('Monarch refused it');
          }
          this.providers.set(id, definition);
          return {
            dispose: (): void => {
              if (this.providers.get(id) === definition) {
                this.providers.delete(id);
              }
            },
          };
        },
      },
    } as unknown as typeof MonacoApi;
  }
}

/**
 * Builds a grammar a plugin contributes.
 * @param language The language it colours.
 * @param marker A value that tells one grammar from another.
 * @returns Returns the grammar.
 */
function grammar(language: string, marker: string = 'a'): ContributedGrammar {
  return {
    pluginId: 'stylesheet-grammars',
    sideloaded: false,
    language,
    extensions: [`.${language}`],
    displayName: language.toUpperCase(),
    grammar: { tokenPostfix: `.${marker}`, tokenizer: { root: [['[a-z]+', 'keyword']] } },
  };
}

describe('applyPluginGrammars', () => {
  let monaco: FakeMonaco;
  let applied: Map<string, AppliedGrammar>;
  let failures: string[];

  /**
   * Applies the given grammars to the fake.
   * @param grammars The grammars installed now.
   */
  function apply(...grammars: readonly ContributedGrammar[]): void {
    applyPluginGrammars(
      monaco.api,
      grammars,
      applied,
      undefined,
      (refused: ContributedGrammar): void => void failures.push(refused.language),
    );
  }

  beforeEach(() => {
    monaco = new FakeMonaco();
    monaco.api.languages.register({ id: 'less', extensions: ['.less'] });
    monaco.api.languages.register({ id: 'scss', extensions: ['.scss'] });
    applied = new Map<string, AppliedGrammar>();
    failures = [];
  });

  it('registersALanguageMonacoDoesNotKnow_withItsEndingsAndName', () => {
    apply(grammar('sass'));

    expect(monaco.languages).toContainEqual({
      id: 'sass',
      extensions: ['.sass'],
      aliases: ['SASS'],
    });
    expect(monaco.providers.get('sass')?.tokenizer).toEqual({ root: [['[a-z]+', 'keyword']] });
  });

  it('replacesTheGrammarOfALanguageMonacoKnows_withoutRegisteringItAgain', () => {
    apply(grammar('less'));

    expect(monaco.languages.filter((language) => language.id === 'less')).toHaveLength(1);
    expect(monaco.providers.get('less')?.tokenPostfix).toBe('.a');
  });

  it('registersACopy_sinceMonacosCompilerWritesIntoWhatItIsGiven', () => {
    const less: ContributedGrammar = grammar('less');

    apply(less);

    expect(monaco.providers.get('less')).not.toBe(less.grammar);
    expect(monaco.providers.get('less')).toEqual(less.grammar);
  });

  it('leavesAnUnchangedGrammarAlone_andReRegistersAChangedOne', () => {
    apply(grammar('less'));
    const first: MonacoApi.languages.IMonarchLanguage | undefined = monaco.providers.get('less');

    apply(grammar('less'));
    expect(monaco.providers.get('less')).toBe(first);

    apply(grammar('less', 'b'));
    expect(monaco.providers.get('less')?.tokenPostfix).toBe('.b');
  });

  it('replacesTheLanguagesLazyLoader_soABuiltInGrammarStillLoadingCannotLandOverIt', () => {
    apply(grammar('less'));

    expect(monaco.factories.get('less')).toEqual(grammar('less').grammar);
  });

  it('takesARemovedGrammarBack', () => {
    // Sass, not Less: core has a grammar of its own for Less, which it would hand the language back to.
    apply(grammar('sass'));

    apply();

    expect(monaco.providers.has('sass')).toBe(false);
    expect(monaco.factories.has('sass')).toBe(false);
    expect(applied.size).toBe(0);
  });

  it('handsALanguageBackToCoresOwnGrammar_whenThePluginThatReplacedItGoes', () => {
    monaco.api.languages.setMonarchTokensProvider('scss', scssGrammar());
    apply(grammar('scss'));
    expect(monaco.providers.get('scss')?.tokenPostfix).toBe('.a');

    apply();

    expect(monaco.providers.get('scss')).toBe(scssGrammar());
  });

  it('reportsAGrammarMonacoRefuses_andCarriesOnWithTheRest', () => {
    monaco.refuse = 'less';

    apply(grammar('less'), grammar('sass'));

    expect(failures).toEqual(['less']);
    expect(monaco.providers.has('sass')).toBe(true);
    expect(applied.has('less')).toBe(false);
  });
});

describe('core grammars against the plugin grammar validator', () => {
  // Core's CSS-family grammars once failed this lint: Monaco's identifier repeats an escape whose hex
  // digits can be split many ways, which backtracks exponentially on a line of escapes (#1657). Their
  // identifier is now read one way only, so they pass with the rest.
  it('refusesMonacosOwnCssIdentifier_whichBacktracks', () => {
    const json: unknown = JSON.parse(
      JSON.stringify({
        ...scssGrammar(),
        identifier:
          '-?-?([a-zA-Z]|(\\\\(([0-9a-fA-F]{1,6}\\s?)|[^[0-9a-fA-F])))([\\w\\-]|(\\\\(([0-9a-fA-F]{1,6}\\s?)|[^[0-9a-fA-F])))*',
      }),
    );

    expect(parseMonarchGrammar(json).errors[0]?.message).toContain('length can vary');
  });

  it.each([
    ['asm', asmGrammar],
    ['csharp', csharpGrammar],
    ['css', cssGrammar],
    ['cypher', cypherGrammar],
    ['go.mod', goModuleGrammar],
    ['less', lessGrammar],
    ['scss', scssGrammar],
    ['svelte', svelteGrammar],
    ['toml', tomlGrammar],
  ])(
    'passesIt_written_as_json (%s)',
    (_language: string, read: () => MonacoApi.languages.IMonarchLanguage) => {
      // Core's grammars are the evidence the validator refuses no ordinary grammar: written as a
      // plugin would write them, with every pattern a string, each one passes.
      const json: unknown = JSON.parse(
        JSON.stringify(read(), (_key: string, value: unknown): unknown =>
          value instanceof RegExp ? value.source : value,
        ),
      );

      expect(parseMonarchGrammar(json).errors).toEqual([]);
    },
  );
});
