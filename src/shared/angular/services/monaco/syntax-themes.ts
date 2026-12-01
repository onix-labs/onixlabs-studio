/**
 * The syntax colour themes Studio ships (#1003), as data in the {@link parseSyntaxTheme} format, and
 * the choice between them for each of light and dark mode.
 *
 * Each palette is credited in `licensing/overrides.json`, and so in the third-party notices:
 *
 * - Dark+ and Light+: Visual Studio Code, https://github.com/microsoft/vscode, MIT, Copyright (c)
 *   2015 - present Microsoft Corporation. Studio's default, and its look before themes could be chosen.
 * - One Dark: Atom's one-dark-syntax, https://github.com/atom/atom/tree/master/packages/one-dark-syntax,
 *   MIT, Copyright (c) 2016 GitHub Inc.
 * - Solarized Dark and Light: https://github.com/altercation/solarized, MIT, Copyright (c) 2011 Ethan
 *   Schoonover.
 * - GitHub Dark and Light: GitHub's Visual Studio Code theme (the Default pair),
 *   https://github.com/primer/github-vscode-theme, MIT, Copyright (c) 2020 Primer.
 * - Dracula: https://github.com/dracula/visual-studio-code, MIT, Copyright (c) 2016 Dracula Theme.
 */

import type { ChoiceOption } from '@shared/angular/services/settings/settings-schema';
import {
  parseSyntaxTheme,
  SyntaxTheme,
  SyntaxThemeAppearance,
  SyntaxThemeParse,
} from './syntax-theme';

/**
 * Holds the identifier of the default theme for dark mode: Dark+, Studio's look before themes could
 * be chosen.
 */
export const DEFAULT_DARK_SYNTAX_THEME: string = 'dark-plus';

/**
 * Holds the identifier of the default theme for light mode: Light+, Studio's look before themes could
 * be chosen.
 */
export const DEFAULT_LIGHT_SYNTAX_THEME: string = 'light-plus';

/**
 * Builds the semantic token colours of Dark+ or Light+: the colours Studio has always given the
 * language servers' types, functions, variables and enum members.
 * @param teal The colour of types.
 * @param yellow The colour of functions.
 * @param blue The colour of variables.
 * @param constant The colour of enum members.
 * @returns Returns the semantic token colours.
 */
function plusSemanticTokens(
  teal: string,
  yellow: string,
  blue: string,
  constant: string,
): Record<string, string> {
  return {
    type: teal,
    class: teal,
    interface: teal,
    enum: teal,
    struct: teal,
    typeParameter: teal,
    namespace: teal,
    macro: teal,
    function: yellow,
    method: yellow,
    decorator: yellow,
    variable: blue,
    parameter: blue,
    property: blue,
    enumMember: constant,
  };
}

/**
 * Builds the semantic token colours of a theme from the colours it gives each kind of name.
 * @param colours The colours of types, functions, variables, parameters, properties and enum members.
 * @returns Returns the semantic token colours.
 */
function semanticTokens(colours: {
  readonly type: string;
  readonly function: string;
  readonly variable: string;
  readonly parameter: string;
  readonly property: string;
  readonly enumMember: string;
}): Record<string, string> {
  return {
    namespace: colours.type,
    type: colours.type,
    class: colours.type,
    interface: colours.type,
    enum: colours.type,
    struct: colours.type,
    typeParameter: colours.type,
    function: colours.function,
    method: colours.function,
    decorator: colours.function,
    macro: colours.function,
    variable: colours.variable,
    parameter: colours.parameter,
    property: colours.property,
    enumMember: colours.enumMember,
  };
}

/**
 * Builds a Solarized theme: one palette, with the body text and comments swapped between the dark and
 * light backgrounds, coloured by Solarized's own syntax groups (Constant cyan, Identifier blue,
 * Statement green, PreProc orange, Type yellow, Special red).
 * @param appearance The background.
 * @returns Returns the theme's data.
 */
function solarized(appearance: SyntaxThemeAppearance): Record<string, unknown> {
  const dark: boolean = appearance === 'dark';
  const foreground: string = dark ? '#839496' : '#657b83';
  return {
    id: dark ? 'solarized-dark' : 'solarized-light',
    name: dark ? 'Solarized Dark' : 'Solarized Light',
    appearance,
    tokens: {
      foreground,
      comment: dark ? '#586e75' : '#93a1a1',
      keyword: '#859900',
      control: '#859900',
      string: '#2aa198',
      escape: '#dc322f',
      number: '#2aa198',
      constant: '#2aa198',
      regexp: '#dc322f',
      type: '#b58900',
      function: '#268bd2',
      variable: '#268bd2',
      tag: '#268bd2',
      attribute: '#b58900',
      key: '#268bd2',
      delimiter: foreground,
      operator: '#859900',
      annotation: '#cb4b16',
      invalid: '#dc322f',
    },
    semanticTokens: {
      ...semanticTokens({
        type: '#b58900',
        function: '#268bd2',
        variable: '#268bd2',
        parameter: '#268bd2',
        property: '#268bd2',
        enumMember: '#2aa198',
      }),
      decorator: '#cb4b16',
      macro: '#cb4b16',
    },
  };
}

/**
 * Builds a GitHub theme from Primer's colour scales, as GitHub's Visual Studio Code theme assigns them.
 * @param appearance The background.
 * @returns Returns the theme's data.
 */
function github(appearance: SyntaxThemeAppearance): Record<string, unknown> {
  const dark: boolean = appearance === 'dark';
  const foreground: string = dark ? '#e6edf3' : '#1f2328';
  const red: string = dark ? '#ff7b72' : '#cf222e';
  const blue: string = dark ? '#79c0ff' : '#0550ae';
  const navy: string = dark ? '#a5d6ff' : '#0a3069';
  const orange: string = dark ? '#ffa657' : '#953800';
  const purple: string = dark ? '#d2a8ff' : '#8250df';
  const green: string = dark ? '#7ee787' : '#116329';
  return {
    id: dark ? 'github-dark' : 'github-light',
    name: dark ? 'GitHub Dark' : 'GitHub Light',
    appearance,
    tokens: {
      foreground,
      comment: dark ? '#8b949e' : '#6e7781',
      keyword: red,
      control: red,
      string: navy,
      escape: red,
      number: blue,
      constant: blue,
      regexp: navy,
      type: orange,
      function: purple,
      // The theme colours a bare `variable` scope orange, but the variables code is full of are
      // `variable.other`, which it leaves in the text colour, as it does the language servers'
      // variables (Visual Studio Code reads a semantic variable as `variable.other.readwrite`).
      variable: foreground,
      tag: green,
      attribute: blue,
      key: green,
      delimiter: foreground,
      operator: red,
      annotation: purple,
      invalid: dark ? '#ffa198' : '#82071e',
    },
    semanticTokens: semanticTokens({
      type: orange,
      function: purple,
      variable: foreground,
      parameter: foreground,
      property: foreground,
      enumMember: blue,
    }),
  };
}

/**
 * Holds the shipped themes' data, before it is checked.
 */
const SOURCES: readonly Record<string, unknown>[] = [
  {
    id: DEFAULT_DARK_SYNTAX_THEME,
    name: 'Dark+',
    appearance: 'dark',
    semanticTokens: plusSemanticTokens('#4EC9B0', '#DCDCAA', '#9CDCFE', '#4FC1FF'),
  },
  {
    id: DEFAULT_LIGHT_SYNTAX_THEME,
    name: 'Light+',
    appearance: 'light',
    semanticTokens: plusSemanticTokens('#267F99', '#795E26', '#001080', '#0070C1'),
  },
  {
    id: 'one-dark',
    name: 'One Dark',
    appearance: 'dark',
    tokens: {
      foreground: '#abb2bf',
      comment: '#5c6370',
      keyword: '#c678dd',
      control: '#c678dd',
      string: '#98c379',
      // one-dark-syntax colours `constant.character.escape` and `string.regexp` with the strings'
      // green (@hue-4), not cyan.
      escape: '#98c379',
      number: '#d19a66',
      constant: '#d19a66',
      regexp: '#98c379',
      type: '#e5c07b',
      function: '#61afef',
      variable: '#e06c75',
      tag: '#e06c75',
      attribute: '#d19a66',
      key: '#e06c75',
      delimiter: '#abb2bf',
      operator: '#abb2bf',
      annotation: '#61afef',
      invalid: '#e06c75',
    },
    semanticTokens: semanticTokens({
      type: '#e5c07b',
      function: '#61afef',
      variable: '#e06c75',
      parameter: '#abb2bf',
      property: '#abb2bf',
      enumMember: '#d19a66',
    }),
    rules: [{ token: 'comment', fontStyle: 'italic' }],
  },
  solarized('dark'),
  solarized('light'),
  github('dark'),
  github('light'),
  {
    id: 'dracula',
    name: 'Dracula',
    appearance: 'dark',
    tokens: {
      foreground: '#f8f8f2',
      comment: '#6272a4',
      keyword: '#ff79c6',
      control: '#ff79c6',
      string: '#f1fa8c',
      escape: '#ff79c6',
      number: '#bd93f9',
      constant: '#bd93f9',
      regexp: '#ff5555',
      type: '#8be9fd',
      function: '#50fa7b',
      variable: '#f8f8f2',
      tag: '#ff79c6',
      attribute: '#50fa7b',
      key: '#8be9fd',
      delimiter: '#f8f8f2',
      operator: '#ff79c6',
      annotation: '#50fa7b',
      invalid: '#ff5555',
    },
    semanticTokens: semanticTokens({
      type: '#8be9fd',
      function: '#50fa7b',
      variable: '#f8f8f2',
      parameter: '#ffb86c',
      property: '#f8f8f2',
      enumMember: '#bd93f9',
    }),
    rules: [
      { token: 'variable.parameter', fontStyle: 'italic' },
      { token: 'parameter', fontStyle: 'italic' },
      { token: 'annotation', fontStyle: 'italic' },
    ],
  },
];

/**
 * Checks a shipped theme. A shipped theme that fails is a mistake in Studio's own source, which the
 * unit tests catch, so it fails loudly rather than being skipped.
 * @param source The theme's data.
 * @returns Returns the theme.
 */
function shipped(source: Record<string, unknown>): SyntaxTheme {
  const parsed: SyntaxThemeParse = parseSyntaxTheme(source);
  if (!parsed.ok) {
    throw new Error(
      `Syntax theme ${String(source['id'])} is malformed: ${parsed.errors.join(' ')}`,
    );
  }
  return parsed.theme;
}

/**
 * Holds the syntax themes Studio ships, checked.
 */
export const BUILT_IN_SYNTAX_THEMES: readonly SyntaxTheme[] = SOURCES.map(shipped);

/**
 * Resolves the theme chosen for a mode, falling back to that mode's default when the identifier names
 * no theme for that background (an old or hand-edited setting, or a theme no longer shipped).
 * @param id The chosen theme's identifier.
 * @param appearance The mode.
 * @returns Returns the theme.
 */
export function resolveSyntaxTheme(id: string, appearance: SyntaxThemeAppearance): SyntaxTheme {
  const fallback: string =
    appearance === 'dark' ? DEFAULT_DARK_SYNTAX_THEME : DEFAULT_LIGHT_SYNTAX_THEME;
  const find: (wanted: string) => SyntaxTheme | undefined = (
    wanted: string,
  ): SyntaxTheme | undefined =>
    BUILT_IN_SYNTAX_THEMES.find(
      (theme: SyntaxTheme): boolean => theme.id === wanted && theme.appearance === appearance,
    );
  return find(id) ?? find(fallback)!;
}

/**
 * Lists the themes offered for a mode, as setting choices, the default first. Theme names are shown
 * as they are in every language.
 * @param appearance The mode.
 * @returns Returns the choices.
 */
export function syntaxThemeOptions(appearance: SyntaxThemeAppearance): ChoiceOption[] {
  return BUILT_IN_SYNTAX_THEMES.filter(
    (theme: SyntaxTheme): boolean => theme.appearance === appearance,
  ).map((theme: SyntaxTheme): ChoiceOption => ({ value: theme.id, label: theme.name }));
}
