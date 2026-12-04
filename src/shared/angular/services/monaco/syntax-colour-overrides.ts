/**
 * Syntax colours by language (#1003, part 3): the user's own colours for one language's code, over
 * the syntax colour theme in force.
 *
 * Monaco has one theme per instance, so two editors side by side cannot use two themes. A language's
 * colours are therefore token rules inside the one theme, scoped to the language by the names its
 * tokens carry:
 *
 * - **Grammar tokens.** A Monarch grammar ends every token name with its postfix (`keyword.cs`,
 *   `string.ts`); a grammar that sets none gets `.` and its language identifier. Monaco matches a
 *   rule by walking the token name a dot at a time and taking the deepest rule on the way, so a rule
 *   for `keyword` still colours `keyword.cs`, and a rule for `keyword.cs` colours only C#. A rule
 *   reaches only the exact names under it, so a language's colours are spread over every name the
 *   theme's roles stand for ({@link ROLE_TOKENS}) and every name of the grammar's own under them
 *   (`keyword.record`, `string.quote`), with the postfix added, and, for keywords, over
 *   `keyword.<word>` for every word the grammar lists: many grammars name a keyword after itself
 *   (`keyword.$0`, so `keyword.class.cs`). Monaco's own grammars are read through the loader each
 *   language was registered with; until one is read, only the names every grammar shares are
 *   coloured.
 * - **Semantic tokens.** Monaco's standalone editor colours a semantic token by its type and
 *   modifiers alone (`class.static`); it is not told the language. So Studio's semantic token
 *   providers declare one modifier of their own first in each language's legend, naming the language
 *   ({@link languageModifier}), and set it on every token: a token reads `class.language-csharp.static`.
 *   A rule for `class` still colours it; a rule for `class.language-csharp` colours only C#.
 *
 * A language whose grammar sets an empty postfix (Monaco's PHP, Razor, Handlebars, Liquid and Twig,
 * which name their embedded tokens themselves) cannot be told apart by its token names, so it is not
 * offered. Languages that share a postfix share their colours: Monaco's MySQL, PostgreSQL and Redshift
 * grammars all end in `.sql`, and Studio's Svelte grammar in `.html`.
 */

import type * as MonacoApi from 'monaco-editor';
import { bareHex, ROLE_TOKENS, SYNTAX_COLOUR, SyntaxRole, SyntaxTheme } from './syntax-theme';

/**
 * A kind of code a language's colours can be set for.
 */
export type SyntaxColourCategory =
  'keywords' | 'strings' | 'comments' | 'numbers' | 'types' | 'functions' | 'variables';

/**
 * The kinds of code a language's colours can be set for, in the order they are listed.
 */
export const SYNTAX_COLOUR_CATEGORIES: readonly SyntaxColourCategory[] = [
  'keywords',
  'strings',
  'comments',
  'numbers',
  'types',
  'functions',
  'variables',
];

/**
 * One language's own colours, as `#rrggbb`, by kind; a kind left out uses the theme's colour.
 */
export type LanguageSyntaxColours = Readonly<Partial<Record<SyntaxColourCategory, string>>>;

/**
 * The user's own colours for each language, by Monaco language identifier.
 */
export type SyntaxColourOverrides = Readonly<Record<string, LanguageSyntaxColours>>;

/**
 * What a language's colours need to know of its grammar: the postfix its token names end in, and the
 * words it lists, which may become token names of their own (`keyword.$0`).
 */
export interface LanguageGrammar {
  /**
   * Gets the postfix every token name ends in, with its leading dot (for example `.cs`), or empty when
   * the grammar names its tokens without one.
   */
  readonly postfix: string;

  /**
   * Gets the keywords the grammar lists, each a single token-name segment.
   */
  readonly words: readonly string[];

  /**
   * Gets the token names the grammar's rules give, without the postfix (for example `keyword.record`
   * or `string.quote`).
   */
  readonly tokens: readonly string[];
}

/**
 * Maps each kind onto the theme roles it recolours in the grammar's tokens. Control-flow keywords are
 * keywords to a reader, whatever colour a theme gives them.
 */
const CATEGORY_ROLES: Readonly<Record<SyntaxColourCategory, readonly SyntaxRole[]>> = {
  keywords: ['keyword', 'control'],
  strings: ['string'],
  comments: ['comment'],
  numbers: ['number'],
  types: ['type'],
  functions: ['function'],
  variables: ['variable'],
};

/**
 * Maps each kind onto the semantic token types it recolours: the same groups the shipped themes
 * colour alike.
 */
const CATEGORY_SEMANTIC_TYPES: Readonly<Record<SyntaxColourCategory, readonly string[]>> = {
  keywords: ['keyword', 'modifier'],
  strings: ['string'],
  comments: ['comment'],
  numbers: ['number'],
  types: ['namespace', 'type', 'class', 'interface', 'enum', 'struct', 'typeParameter'],
  functions: ['function', 'method', 'decorator', 'macro'],
  variables: ['variable', 'parameter', 'property'],
};

/**
 * Holds the postfixes of Monaco's own grammars that are not `.` and the language identifier, read
 * from Monaco 0.58's grammars. Used until a grammar's own definition has been read, and to tell which
 * languages can be coloured on their own (an empty postfix cannot).
 */
const BUILT_IN_POSTFIXES: Readonly<Record<string, string>> = {
  c: '.cpp',
  clojure: '.clj',
  csharp: '.cs',
  flow9: '.flow',
  'freemarker2.tag-angle.interpolation-bracket': '.freemarker2',
  'freemarker2.tag-angle.interpolation-dollar': '.freemarker2',
  'freemarker2.tag-auto.interpolation-bracket': '.freemarker2',
  'freemarker2.tag-auto.interpolation-dollar': '.freemarker2',
  'freemarker2.tag-bracket.interpolation-bracket': '.freemarker2',
  'freemarker2.tag-bracket.interpolation-dollar': '.freemarker2',
  fsharp: '.fs',
  graphql: '.gql',
  handlebars: '',
  javascript: '.js',
  kotlin: '.kt',
  liquid: '',
  markdown: '.md',
  mysql: '.sql',
  pgsql: '.sql',
  php: '',
  postiats: '.pats',
  powerquery: '.pq',
  powershell: '.ps1',
  protobuf: '.proto',
  razor: '',
  redshift: '.sql',
  restructuredtext: '.rst',
  solidity: '.sol',
  sophia: '.aes',
  sparql: '.rq',
  systemverilog: '.sv',
  twig: '',
  typescript: '.ts',
  typespec: '.tsp',
  verilog: '.sv',
};

/**
 * Holds the grammar fields whose words Monaco's grammars name a keyword token after (`keyword.$0`),
 * read from Monaco 0.58's grammars and Studio's own. Other lists (operators, brackets, built-in names)
 * never become keyword token names.
 */
const KEYWORD_FIELDS: ReadonlySet<string> = new Set<string>([
  'keywords',
  'namespaceFollows',
  'importsFollows',
  'linedecls',
  'tagwords',
]);

/**
 * Holds the languages that are never coloured on their own: plain text has no tokens to colour.
 */
const UNCOLOURABLE: ReadonlySet<string> = new Set<string>(['plaintext']);

/**
 * Matches a Monaco language identifier a colour may be stored for.
 */
const LANGUAGE_ID: RegExp = /^[A-Za-z0-9][A-Za-z0-9_.+#-]{0,63}$/;

/**
 * Matches a word that can be one segment of a token name.
 */
const TOKEN_WORD: RegExp = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

/**
 * Holds the most languages colours are kept for, so a hand-edited setting cannot build a vast theme.
 */
const MAX_LANGUAGES: number = 200;

/**
 * Matches a token name a grammar's rule gives as is: no `$` substitution or `@` reference in it.
 */
const GRAMMAR_TOKEN: RegExp = /^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+){0,7}$/;

/**
 * Holds the most words, and the most token names, read from one grammar.
 */
const MAX_WORDS: number = 2000;

/**
 * Holds how deeply a grammar's rules are walked for their token names.
 */
const MAX_DEPTH: number = 12;

/**
 * Maps each token name the theme roles stand for onto its role, so a name one role claims is never
 * coloured as another's: JSON's `keyword.json` is a constant, not a keyword, and `string.key` a key.
 */
const ROLE_OF_TOKEN: ReadonlyMap<string, SyntaxRole> = new Map<string, SyntaxRole>(
  (Object.keys(ROLE_TOKENS) as SyntaxRole[]).flatMap((role: SyntaxRole): [string, SyntaxRole][] =>
    ROLE_TOKENS[role].map((token: string): [string, SyntaxRole] => [token, role]),
  ),
);

/**
 * Determines whether a value is a plain object (not null, not an array).
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Gets the colour a theme gives a kind of code: the colour of the first role the kind stands for.
 * @param theme The syntax colour theme.
 * @param category The kind.
 * @returns Returns the colour, as `#rrggbb`, or null when the theme leaves it to Monaco.
 */
export function themeColourOf(theme: SyntaxTheme, category: SyntaxColourCategory): string | null {
  return theme.tokens[CATEGORY_ROLES[category][0]] ?? null;
}

/**
 * Reads the stored colours by language, keeping every well-formed colour and quietly dropping the
 * rest: an unknown language identifier, an unknown kind, or a colour not written `#rrggbb`. A setting
 * that is not an object at all reads as none, so a bad value never stops the editor drawing.
 * @param value The stored setting.
 * @returns Returns the colours. A language listed with none of its own is kept: it is listed in
 * Settings, using the theme.
 */
export function parseSyntaxColourOverrides(value: unknown): SyntaxColourOverrides {
  if (!isRecord(value)) {
    return {};
  }
  const overrides: Record<string, LanguageSyntaxColours> = {};
  for (const [language, candidate] of Object.entries(value).slice(0, MAX_LANGUAGES)) {
    if (!LANGUAGE_ID.test(language) || !isRecord(candidate)) {
      continue;
    }
    const colours: Partial<Record<SyntaxColourCategory, string>> = {};
    for (const category of SYNTAX_COLOUR_CATEGORIES) {
      const colour: unknown = candidate[category];
      if (typeof colour === 'string' && SYNTAX_COLOUR.test(colour)) {
        colours[category] = colour.toLowerCase();
      }
    }
    overrides[language] = colours;
  }
  return overrides;
}

/**
 * Sets or clears one kind of a language's colours, keeping the language listed (it uses the theme for
 * every kind it has no colour for).
 * @param overrides The colours now.
 * @param language The language.
 * @param category The kind.
 * @param colour The colour, as `#rrggbb`, or null to use the theme's.
 * @returns Returns the new colours.
 */
export function withSyntaxColour(
  overrides: SyntaxColourOverrides,
  language: string,
  category: SyntaxColourCategory,
  colour: string | null,
): SyntaxColourOverrides {
  const colours: Partial<Record<SyntaxColourCategory, string>> = { ...overrides[language] };
  if (colour === null) {
    delete colours[category];
  } else {
    colours[category] = colour.toLowerCase();
  }
  return { ...overrides, [language]: colours };
}

/**
 * Lists a language, with no colours of its own yet, so its colours can be set; a language listed
 * already is left as it is.
 * @param overrides The colours now.
 * @param language The language.
 * @returns Returns the new colours.
 */
export function withSyntaxLanguage(
  overrides: SyntaxColourOverrides,
  language: string,
): SyntaxColourOverrides {
  return language in overrides ? overrides : { ...overrides, [language]: {} };
}

/**
 * Removes a language and its colours, so its code uses the theme again.
 * @param overrides The colours now.
 * @param language The language.
 * @returns Returns the new colours.
 */
export function withoutSyntaxLanguage(
  overrides: SyntaxColourOverrides,
  language: string,
): SyntaxColourOverrides {
  const rest: Record<string, LanguageSyntaxColours> = { ...overrides };
  delete rest[language];
  return rest;
}

/**
 * Names the semantic token modifier that marks a token as one language's. Monaco splits token names
 * at dots, so any character that is not a word character becomes an underscore (`go.mod` reads
 * `language-go_mod`); the `language-` prefix keeps it from meeting any name a grammar or a theme uses.
 * @param language The Monaco language identifier.
 * @returns Returns the modifier.
 */
export function languageModifier(language: string): string {
  return `language-${language.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

/**
 * Builds the semantic token legend a provider declares for one language: the language's own modifier
 * first, so it is the first modifier in every token's name (`class.language-csharp.static`) and a
 * language's rule is reached whatever other modifiers the token has, then the shared modifiers, each a
 * bit higher than in the shared legend.
 * @param legend The shared legend.
 * @param language The Monaco language identifier the provider serves.
 * @returns Returns the language's legend.
 */
export function languageSemanticLegend(
  legend: MonacoApi.languages.SemanticTokensLegend,
  language: string,
): MonacoApi.languages.SemanticTokensLegend {
  return {
    tokenTypes: legend.tokenTypes,
    tokenModifiers: [languageModifier(language), ...legend.tokenModifiers],
  };
}

/**
 * Moves a token's modifier bits from the shared legend to a language's (see
 * {@link languageSemanticLegend}): each one bit higher, with the language's own modifier set.
 * @param modifiers The modifier bits in the shared legend.
 * @returns Returns the modifier bits in the language's legend.
 */
export function withLanguageModifier(modifiers: number): number {
  return ((modifiers << 1) | 1) >>> 0;
}

/**
 * Moves every token of packed semantic token data from the shared legend to a language's (see
 * {@link withLanguageModifier}).
 * @param data The delta-packed token data, five numbers a token, in the shared legend.
 * @returns Returns a copy in the language's legend.
 */
export function withLanguageModifiers(data: Uint32Array): Uint32Array {
  const moved: Uint32Array = new Uint32Array(data);
  for (let index: number = 4; index < moved.length; index += 5) {
    moved[index] = withLanguageModifier(moved[index]);
  }
  return moved;
}

/**
 * Reads what a language's colours need to know of a Monarch grammar: its postfix (`.` and the
 * language identifier when it sets none, as Monaco's compiler does) and every keyword it lists.
 * @param grammar The grammar's definition, untrusted.
 * @param language The Monaco language identifier it colours.
 * @returns Returns what it says.
 */
export function monarchLanguageGrammar(grammar: unknown, language: string): LanguageGrammar {
  const definition: Record<string, unknown> = isRecord(grammar) ? grammar : {};
  const postfix: unknown = definition['tokenPostfix'];
  const words: Set<string> = new Set<string>();
  for (const [field, value] of Object.entries(definition)) {
    if (!KEYWORD_FIELDS.has(field) || !Array.isArray(value)) {
      continue;
    }
    for (const word of value) {
      if (words.size < MAX_WORDS && typeof word === 'string' && TOKEN_WORD.test(word)) {
        words.add(word);
      }
    }
  }
  const tokens: Set<string> = new Set<string>();
  collectTokens(definition['tokenizer'], tokens, 0);
  return {
    postfix: typeof postfix === 'string' ? postfix : `.${language}`,
    words: [...words],
    tokens: [...tokens],
  };
}

/**
 * Collects the token names a grammar's rules give as is, walking its states, rules, actions and
 * cases. A rule's pattern is a regular expression, or a string that seldom reads as a token name; one
 * that does adds a name nothing carries, which colours nothing.
 * @param value The part of the rules being walked.
 * @param tokens The names found so far, added to.
 * @param depth How deep the walk is.
 */
function collectTokens(value: unknown, tokens: Set<string>, depth: number): void {
  if (depth > MAX_DEPTH || tokens.size >= MAX_WORDS) {
    return;
  }
  if (typeof value === 'string') {
    if (GRAMMAR_TOKEN.test(value)) {
      tokens.add(value);
    }
  } else if (Array.isArray(value)) {
    value.forEach((item: unknown): void => collectTokens(item, tokens, depth + 1));
  } else if (isRecord(value)) {
    Object.values(value).forEach((item: unknown): void => collectTokens(item, tokens, depth + 1));
  }
}

/**
 * Finds the role a token name is coloured by: the role of the longest name the roles stand for that
 * it starts with, as Monaco's matching finds it.
 * @param token The token name, without a postfix.
 * @returns Returns the role, or undefined when no role's name reaches it.
 */
function roleOf(token: string): SyntaxRole | undefined {
  for (
    let name: string = token;
    name !== '';
    name = name.slice(0, Math.max(0, name.lastIndexOf('.')))
  ) {
    const role: SyntaxRole | undefined = ROLE_OF_TOKEN.get(name);
    if (role !== undefined) {
      return role;
    }
  }
  return undefined;
}

/**
 * The part of Monaco's languages namespace that lists the languages it knows.
 */
export interface MonacoLanguageList {
  /**
   * Lists the languages registered.
   * @returns Returns each language's registration.
   */
  getLanguages(): readonly MonacoApi.languages.ILanguageExtensionPoint[];
}

/**
 * Reads Monaco's own grammar for a language through the loader the language was registered with.
 *
 * ⛔ `loader` is Monaco's own (0.58), absent from its public typings: each built-in language is
 * registered with the definition object that carries it, and `getLanguages()` hands that object back.
 * A Monaco upgrade that drops it is caught by `syntax-colour-overrides.spec.ts`, which reads the C++
 * grammar this way; here, a missing loader, one that throws, or one that answers with no grammar all
 * read as null, and the language keeps the names every grammar shares.
 * @param languages Monaco's languages namespace.
 * @param language The Monaco language identifier.
 * @returns Returns what the grammar says, or null when it cannot be read.
 */
export async function readMonacoGrammar(
  languages: MonacoLanguageList,
  language: string,
): Promise<LanguageGrammar | null> {
  const entry: (MonacoApi.languages.ILanguageExtensionPoint & { loader?: unknown }) | undefined =
    languages
      .getLanguages()
      .find(
        (candidate: MonacoApi.languages.ILanguageExtensionPoint): boolean =>
          candidate.id === language,
      );
  const loader: unknown = entry?.loader;
  if (typeof loader !== 'function') {
    return null;
  }
  try {
    // Called inside the promise chain, so a loader that throws, or answers with no promise, is caught.
    const module: unknown = await Promise.resolve().then((): unknown =>
      (loader as () => unknown)(),
    );
    const definition: unknown = (module as { language?: unknown } | null | undefined)?.language;
    return isRecord(definition) ? monarchLanguageGrammar(definition, language) : null;
  } catch {
    return null;
  }
}

/**
 * A language as the settings list it: its identifier and display name.
 */
export interface ColourableLanguage {
  /**
   * Gets the Monaco language identifier.
   */
  readonly id: string;

  /**
   * Gets the display name.
   */
  readonly name: string;
}

/**
 * Languages whose grammars end their token names in the same postfix, and so can only be coloured
 * together: Svelte and HTML (`.html`), C and C++ (`.cpp`), MySQL, PostgreSQL, Redshift and SQL
 * (`.sql`). Their colours are kept once, under the group's identifier.
 */
export interface SyntaxColourGroup {
  /**
   * Gets the identifier the group's colours are kept under: the member named as the postfix is (`cpp`
   * for `.cpp`), else the first member by identifier.
   */
  readonly id: string;

  /**
   * Gets the postfix the members share, with its leading dot.
   */
  readonly postfix: string;

  /**
   * Gets the members, by display name; the group's own first.
   */
  readonly members: readonly ColourableLanguage[];
}

/**
 * Gathers languages into groups by the postfix their grammars share, so each group is listed and
 * coloured once. A language that can't be coloured on its own is left out.
 * @param languages The languages.
 * @param grammarOf Tells what is known of a language's grammar.
 * @returns Returns the groups, in no set order.
 */
export function syntaxColourGroups(
  languages: readonly ColourableLanguage[],
  grammarOf: (language: string) => LanguageGrammar,
): SyntaxColourGroup[] {
  const byPostfix: Map<string, ColourableLanguage[]> = new Map<string, ColourableLanguage[]>();
  for (const language of languages) {
    const grammar: LanguageGrammar = grammarOf(language.id);
    if (!canColourLanguage(language.id, grammar)) {
      continue;
    }
    const members: ColourableLanguage[] = byPostfix.get(grammar.postfix) ?? [];
    members.push(language);
    byPostfix.set(grammar.postfix, members);
  }
  return [...byPostfix].map(([postfix, members]: [string, ColourableLanguage[]]) => {
    const ids: string[] = members.map((member: ColourableLanguage): string => member.id).sort();
    const id: string =
      ids.find((candidate: string): boolean => `.${candidate}` === postfix) ?? ids[0];
    const sorted: ColourableLanguage[] = [...members].sort(
      (a: ColourableLanguage, b: ColourableLanguage): number =>
        a.id === id ? -1 : b.id === id ? 1 : a.name.localeCompare(b.name),
    );
    return { id, postfix, members: sorted };
  });
}

/**
 * Joins what is known of several grammars sharing a postfix, so a group's colours reach the names each
 * of its grammars gives.
 * @param grammars The grammars; the first one's postfix stands.
 * @returns Returns the joined grammar.
 */
export function joinedLanguageGrammar(grammars: readonly LanguageGrammar[]): LanguageGrammar {
  const words: Set<string> = new Set<string>();
  const tokens: Set<string> = new Set<string>();
  for (const grammar of grammars) {
    grammar.words.forEach((word: string): Set<string> => words.add(word));
    grammar.tokens.forEach((token: string): Set<string> => tokens.add(token));
  }
  return { postfix: grammars[0]?.postfix ?? '', words: [...words], tokens: [...tokens] };
}

/**
 * Gives what is known of a Monaco grammar before its definition has been read: its postfix, and no
 * words.
 * @param language The Monaco language identifier.
 * @returns Returns what is known.
 */
export function builtInLanguageGrammar(language: string): LanguageGrammar {
  return { postfix: BUILT_IN_POSTFIXES[language] ?? `.${language}`, words: [], tokens: [] };
}

/**
 * Determines whether a language's code can be coloured on its own: it has tokens, and its grammar
 * ends their names in a postfix of its own.
 * @param language The Monaco language identifier.
 * @param grammar What is known of its grammar.
 * @returns Returns true when it can.
 */
export function canColourLanguage(language: string, grammar: LanguageGrammar): boolean {
  return !UNCOLOURABLE.has(language) && grammar.postfix !== '';
}

/**
 * Builds the token rules for each language's own colours, to follow the theme's rules. Each colour is
 * spread over the language's grammar token names (every name its kind's roles stand for, every name
 * of the grammar's own those roles colour, and for keywords `keyword.<word>` for each word the grammar
 * lists; each with the grammar's postfix) and over its semantic token types scoped by the language's
 * modifier, for every language of its group (see {@link SyntaxColourGroup}). A language whose
 * grammar sets no postfix gets semantic rules only, since a grammar rule for it would colour every
 * language. The languages are taken in identifier order, so colours kept under two members of one
 * group (a hand-edited setting) settle the same way every time.
 * @param overrides The colours by language, or by group.
 * @param grammarOf Tells what is known of a language's grammar, or of its group's together.
 * @param membersOf Tells the languages of a group, by its identifier; a lone language by default.
 * @returns Returns the token rules.
 */
export function syntaxColourOverrideRules(
  overrides: SyntaxColourOverrides,
  grammarOf: (language: string) => LanguageGrammar,
  membersOf: (language: string) => readonly string[] = (language: string): readonly string[] => [
    language,
  ],
): MonacoApi.editor.ITokenThemeRule[] {
  const rules: MonacoApi.editor.ITokenThemeRule[] = [];
  for (const language of Object.keys(overrides).sort()) {
    const colours: LanguageSyntaxColours = overrides[language];
    const grammar: LanguageGrammar = grammarOf(language);
    const modifiers: readonly string[] = membersOf(language).map(languageModifier);
    for (const category of SYNTAX_COLOUR_CATEGORIES) {
      const colour: string | undefined = colours[category];
      if (colour === undefined) {
        continue;
      }
      const roles: readonly SyntaxRole[] = CATEGORY_ROLES[category];
      const tokens: Set<string> = new Set<string>();
      if (grammar.postfix !== '') {
        // The names the kind's roles stand for, the grammar's own names those roles colour, and for
        // keywords each listed word as a keyword's name; each with the postfix, unless the postfixed
        // name is one another role claims as it stands (JSON's `keyword.json`).
        const names: string[] = roles.flatMap(
          (role: SyntaxRole): readonly string[] => ROLE_TOKENS[role],
        );
        for (const token of grammar.tokens) {
          const role: SyntaxRole | undefined = roleOf(token);
          if (role !== undefined && roles.includes(role)) {
            names.push(token);
          }
        }
        if (category === 'keywords') {
          names.push(...grammar.words.map((word: string): string => `keyword.${word}`));
        }
        for (const name of names) {
          const token: string = `${name}${grammar.postfix}`;
          const claimed: SyntaxRole | undefined = ROLE_OF_TOKEN.get(token);
          if (name !== '' && (claimed === undefined || roles.includes(claimed))) {
            tokens.add(token);
          }
        }
      }
      for (const type of CATEGORY_SEMANTIC_TYPES[category]) {
        for (const modifier of modifiers) {
          tokens.add(`${type}.${modifier}`);
        }
      }
      const foreground: string = bareHex(colour);
      for (const token of tokens) {
        rules.push({ token, foreground });
      }
    }
  }
  return rules;
}
