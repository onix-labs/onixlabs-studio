import type * as MonacoApi from 'monaco-editor';
import type { ContributedGrammar } from '@shared/api/plugin-channels';
import { asmGrammar, ASM_LANGUAGE_ID } from './monaco-asm-language';
import { csharpGrammar, CSHARP_LANGUAGE_ID } from './monaco-csharp-language';
import { cssGrammar, CSS_LANGUAGE_ID } from './monaco-css-language';
import { cypherGrammar, CYPHER_LANGUAGE_ID } from './monaco-cypher-language';
import {
  GO_MODULE_LANGUAGE_ID,
  GO_WORKSPACE_LANGUAGE_ID,
  goModuleGrammar,
} from './monaco-go-module-language';
import { inRealm } from './monaco-realm';
import { lessGrammar, LESS_LANGUAGE_ID } from './monaco-less-language';
import { scssGrammar, SCSS_LANGUAGE_ID } from './monaco-scss-language';
import { svelteGrammar, SVELTE_LANGUAGE_ID } from './monaco-svelte-language';
import { tomlGrammar, TOML_LANGUAGE_ID } from './monaco-toml-language';

/**
 * A plugin grammar registered with one Monaco instance: what was registered, so a change can be told
 * from a repeat, and the registration, to take it back.
 */
export interface AppliedGrammar {
  /**
   * Gets what identifies the grammar registered: its plugin and its text.
   */
  readonly key: string;

  /**
   * Gets the registration, disposed to take the grammar back.
   */
  readonly registration: MonacoApi.IDisposable;
}

/**
 * The grammars core registers itself, by language, so a plugin grammar that replaced one can hand the
 * language back to it when the plugin goes (#765). Monaco keeps one tokens provider per language and
 * cannot restore the one a later registration replaced.
 */
const CORE_GRAMMARS: ReadonlyMap<string, () => MonacoApi.languages.IMonarchLanguage> = new Map<
  string,
  () => MonacoApi.languages.IMonarchLanguage
>([
  [ASM_LANGUAGE_ID, asmGrammar],
  [CSS_LANGUAGE_ID, cssGrammar],
  [SCSS_LANGUAGE_ID, scssGrammar],
  [LESS_LANGUAGE_ID, lessGrammar],
  [CSHARP_LANGUAGE_ID, csharpGrammar],
  [CYPHER_LANGUAGE_ID, cypherGrammar],
  [GO_MODULE_LANGUAGE_ID, goModuleGrammar],
  [GO_WORKSPACE_LANGUAGE_ID, goModuleGrammar],
  [TOML_LANGUAGE_ID, tomlGrammar],
  [SVELTE_LANGUAGE_ID, svelteGrammar],
]);

/**
 * Gets the definition of the grammar core registers for a language, read by a language's own syntax
 * colours (#1003) for the token names it gives.
 * @param language The Monaco language identifier.
 * @returns Returns a fresh copy of the definition, or undefined when core registers none for it.
 */
export function coreGrammar(language: string): MonacoApi.languages.IMonarchLanguage | undefined {
  return CORE_GRAMMARS.get(language)?.();
}

/**
 * Brings one Monaco instance's plugin grammars in line with the grammars installed now (#765).
 *
 * A plugin grammar is registered as a Monarch tokens provider for its language, which takes precedence
 * over Monaco's own lazily loaded grammar and replaces core's, so every surface that instance draws —
 * code tabs, diffs, markdown fences and their colorized previews — follows it. A language Monaco does
 * not know is registered first, with the grammar's file endings and display name.
 *
 * A grammar that is gone is taken back: core's own grammar for the language is registered again at
 * once. Monaco's built-in one returns in windows opened afterwards, or after a restart: registering a
 * plugin grammar replaces the built-in grammar's lazy loader in that window, so it cannot come back
 * there. A grammar that is unchanged is left alone, so asking again after every plugin change costs
 * nothing.
 *
 * Every grammar is pure JSON, its patterns strings that each instance compiles with its own `RegExp`,
 * so nothing needs rebuilding for a child window's realm; a fresh copy is registered each time because
 * Monaco's compiler writes into the definition it is given.
 * @param monaco The Monaco instance.
 * @param grammars The grammars installed now, one per language.
 * @param applied The instance's registered plugin grammars, by language; updated in place.
 * @param realm The window the instance was loaded into, when it is not this one.
 * @param failed Told of a grammar Monaco refused, which leaves its language as it was.
 */
export function applyPluginGrammars(
  monaco: typeof MonacoApi,
  grammars: readonly ContributedGrammar[],
  applied: Map<string, AppliedGrammar>,
  realm: Window | undefined,
  failed: (grammar: ContributedGrammar, error: unknown) => void,
): void {
  if (grammars.length === 0 && applied.size === 0) {
    return;
  }
  const wanted: Map<string, ContributedGrammar> = new Map<string, ContributedGrammar>(
    grammars.map((grammar: ContributedGrammar): [string, ContributedGrammar] => [
      grammar.language,
      grammar,
    ]),
  );
  for (const [language, entry] of [...applied.entries()]) {
    const grammar: ContributedGrammar | undefined = wanted.get(language);
    if (grammar !== undefined && keyOf(grammar) === entry.key) {
      continue;
    }
    entry.registration.dispose();
    applied.delete(language);
    const core: (() => MonacoApi.languages.IMonarchLanguage) | undefined =
      CORE_GRAMMARS.get(language);
    if (grammar === undefined && core !== undefined) {
      monaco.languages.setMonarchTokensProvider(
        language,
        realm === undefined ? core() : inRealm(core(), realm),
      );
    }
  }
  const known: ReadonlySet<string> = new Set<string>(
    monaco.languages
      .getLanguages()
      .map((language: MonacoApi.languages.ILanguageExtensionPoint): string => language.id),
  );
  for (const grammar of wanted.values()) {
    if (applied.has(grammar.language)) {
      continue;
    }
    if (!known.has(grammar.language)) {
      monaco.languages.register({
        id: grammar.language,
        extensions: [...grammar.extensions],
        aliases: grammar.displayName === undefined ? undefined : [grammar.displayName],
      });
    }
    try {
      const provider: MonacoApi.IDisposable = monaco.languages.setMonarchTokensProvider(
        grammar.language,
        copyOf(grammar),
      );
      // Monaco's built-in grammar loads lazily, and one already loading when this registers would land
      // over it. Replacing the language's factory cancels that load, and stands this grammar in its
      // place should the provider ever be cleared.
      const factory: MonacoApi.IDisposable = monaco.languages.registerTokensProviderFactory(
        grammar.language,
        { create: (): MonacoApi.languages.IMonarchLanguage => copyOf(grammar) },
      );
      applied.set(grammar.language, {
        key: keyOf(grammar),
        registration: {
          dispose: (): void => {
            factory.dispose();
            provider.dispose();
          },
        },
      });
    } catch (error: unknown) {
      failed(grammar, error);
    }
  }
}

/**
 * Copies a grammar for Monaco, whose compiler writes into the definition it is given.
 * @param grammar The grammar.
 * @returns Returns a fresh copy of its definition.
 */
function copyOf(grammar: ContributedGrammar): MonacoApi.languages.IMonarchLanguage {
  return JSON.parse(JSON.stringify(grammar.grammar)) as MonacoApi.languages.IMonarchLanguage;
}

/**
 * Identifies a grammar by its plugin and its text, so a reinstall that changed it registers again.
 * @param grammar The grammar.
 * @returns Returns the key.
 */
function keyOf(grammar: ContributedGrammar): string {
  return `${grammar.pluginId}\u0000${JSON.stringify(grammar.grammar)}`;
}
