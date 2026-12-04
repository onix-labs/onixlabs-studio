/**
 * The syntax colour theme format (#1003): how code is coloured, as data rather than code.
 *
 * A syntax theme supplies token colours only. Studio keeps owning the editor's chrome (the background,
 * the selection and the current-line style), so a theme never sets those and the editor still matches
 * the rest of Studio. A theme colours code in two ways:
 *
 * - **Roles** (`tokens`): the kinds of text a grammar marks — comments, keywords, strings and so on.
 *   Monaco's grammars name their tokens their own way (`keyword.flow`, `string.key.json`,
 *   `attribute.value.html`, …), so Studio maps each role onto every token name that means it
 *   ({@link ROLE_TOKENS}), and a theme names the role once rather than chasing each grammar's names.
 * - **Semantic tokens** (`semanticTokens`): what a language server says a name is — a class, a
 *   parameter, an enum member — by the Language Server Protocol's standard token types.
 *
 * `rules` adds raw Monaco token rules on top, for anything finer (a font style, one language's token).
 *
 * The format is checked by {@link parseSyntaxTheme} before a theme is used, so a theme can later come
 * from somewhere other than Studio's own source, such as a plugin.
 */

import type * as MonacoApi from 'monaco-editor';
import { SEMANTIC_TOKEN_TYPES } from '@shared/api/lsp-channels';

/**
 * The light or dark background a syntax theme is designed for.
 */
export type SyntaxThemeAppearance = 'light' | 'dark';

/**
 * A kind of text a syntax theme colours by role.
 */
export type SyntaxRole =
  | 'foreground'
  | 'comment'
  | 'keyword'
  | 'control'
  | 'string'
  | 'escape'
  | 'number'
  | 'constant'
  | 'regexp'
  | 'type'
  | 'function'
  | 'variable'
  | 'tag'
  | 'attribute'
  | 'key'
  | 'delimiter'
  | 'operator'
  | 'annotation'
  | 'invalid';

/**
 * The kinds of text a syntax theme colours by role, each mapped onto Monaco's token names by
 * {@link ROLE_TOKENS}.
 */
export const SYNTAX_ROLES: readonly SyntaxRole[] = [
  'foreground',
  'comment',
  'keyword',
  'control',
  'string',
  'escape',
  'number',
  'constant',
  'regexp',
  'type',
  'function',
  'variable',
  'tag',
  'attribute',
  'key',
  'delimiter',
  'operator',
  'annotation',
  'invalid',
];

/**
 * Maps each role onto the Monaco token names that mean it. A rule for a name colours every token that
 * starts with it (`keyword` colours `keyword.ts`), unless a longer name has a rule of its own; so the
 * list carries every name Monaco's own `vs` and `vs-dark` themes colour, which a theme built on them
 * would otherwise inherit, and the common names the grammars emit that those themes leave alone.
 */
export const ROLE_TOKENS: Readonly<Record<SyntaxRole, readonly string[]>> = {
  foreground: ['', 'identifier'],
  comment: ['comment', 'comment.doc'],
  keyword: ['keyword', 'keyword.flow.scss'],
  control: ['keyword.flow', 'keyword.control'],
  string: [
    'string',
    'string.html',
    'string.sql',
    'string.value',
    'string.value.json',
    'string.yaml',
    'attribute.value',
    'attribute.value.html',
    'attribute.value.xml',
    'metatag.content.html',
  ],
  escape: ['string.escape', 'regexp.escape'],
  number: [
    'number',
    'number.hex',
    'attribute.value.number',
    'attribute.value.number.css',
    'attribute.value.unit',
    'attribute.value.unit.css',
    'attribute.value.hex.css',
  ],
  constant: ['constant', 'variable.predefined', 'predefined', 'predefined.sql', 'keyword.json'],
  regexp: ['regexp'],
  type: ['type', 'type.identifier'],
  function: ['function', 'predefined.function'],
  variable: ['variable', 'variable.parameter'],
  tag: [
    'tag',
    'tag.class.pug',
    'tag.id.pug',
    'meta.tag',
    'metatag',
    'metatag.html',
    'metatag.xml',
    'metatag.php',
  ],
  attribute: ['attribute.name'],
  key: ['key', 'string.key', 'string.key.json'],
  delimiter: ['delimiter', 'delimiter.html', 'delimiter.xml'],
  operator: ['operator', 'operators', 'operator.scss', 'operator.sql', 'operator.swift'],
  annotation: ['annotation', 'meta', 'meta.scss'],
  invalid: ['invalid'],
};

/**
 * A raw Monaco token rule a syntax theme adds on top of its roles and semantic tokens.
 */
export interface SyntaxThemeRule {
  /**
   * Gets the Monaco token name the rule colours (for example `comment` or `keyword.cs`).
   */
  readonly token: string;

  /**
   * Gets the colour, as `#rrggbb`, or undefined to keep the colour and set only the style.
   */
  readonly foreground?: string;

  /**
   * Gets the font style: a space-separated mix of `italic`, `bold`, `underline` and `strikethrough`,
   * or empty for none.
   */
  readonly fontStyle?: string;
}

/**
 * A validated syntax colour theme.
 */
export interface SyntaxTheme {
  /**
   * Gets the stable identifier, stored in the settings (for example `one-dark`).
   */
  readonly id: string;

  /**
   * Gets the display name, shown as is in every language (for example `One Dark`).
   */
  readonly name: string;

  /**
   * Gets the background the theme is designed for, which decides the mode it is offered in.
   */
  readonly appearance: SyntaxThemeAppearance;

  /**
   * Gets the colour, as `#rrggbb`, of each role the theme colours. A role left out keeps Monaco's
   * own colour for it.
   */
  readonly tokens: Readonly<Partial<Record<SyntaxRole, string>>>;

  /**
   * Gets the colour, as `#rrggbb`, of each semantic token type the theme colours.
   */
  readonly semanticTokens: Readonly<Record<string, string>>;

  /**
   * Gets the raw token rules added on top.
   */
  readonly rules: readonly SyntaxThemeRule[];
}

/**
 * The outcome of parsing a syntax theme: the theme, or every reason it was refused.
 */
export type SyntaxThemeParse =
  | { readonly ok: true; readonly theme: SyntaxTheme }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Matches a theme identifier: lower-case words joined by hyphens.
 */
const THEME_ID: RegExp = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Matches a colour: `#rrggbb`. Token colours carry no alpha, which Monaco would ignore.
 */
export const SYNTAX_COLOUR: RegExp = /^#[0-9a-fA-F]{6}$/;

/**
 * Matches a Monaco token name: dot-separated words, or empty for the default.
 */
const TOKEN_NAME: RegExp = /^(?:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)?$/;

/**
 * Matches a font style: a space-separated mix of the styles Monaco draws, or empty.
 */
const FONT_STYLE: RegExp =
  /^(?:(?:italic|bold|underline|strikethrough)(?: (?:italic|bold|underline|strikethrough))*)?$/;

/**
 * Holds the longest name a theme may have, in characters.
 */
const MAX_NAME_LENGTH: number = 64;

/**
 * Holds the most raw rules a theme may add.
 */
const MAX_RULES: number = 500;

/**
 * Holds the fields a theme may have; any other is refused, so a misspelt field is not silently lost.
 */
const THEME_FIELDS: ReadonlySet<string> = new Set<string>([
  'id',
  'name',
  'appearance',
  'tokens',
  'semanticTokens',
  'rules',
]);

/**
 * Holds the fields a raw rule may have.
 */
const RULE_FIELDS: ReadonlySet<string> = new Set<string>(['token', 'foreground', 'fontStyle']);

/**
 * Determines whether a value is a plain object (not null, not an array).
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a map of names to colours, recording every unknown name and malformed colour.
 * @param value The untrusted map, or undefined for none.
 * @param field The field it came from, for the errors.
 * @param names The names allowed.
 * @param errors The errors found so far, added to.
 * @returns Returns the colours.
 */
function parseColours(
  value: unknown,
  field: string,
  names: readonly string[],
  errors: string[],
): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    errors.push(`${field} must be an object.`);
    return {};
  }
  const colours: Record<string, string> = {};
  for (const [name, colour] of Object.entries(value)) {
    if (!names.includes(name)) {
      errors.push(`${field}.${name} is not a known name.`);
    } else if (typeof colour !== 'string' || !SYNTAX_COLOUR.test(colour)) {
      errors.push(`${field}.${name} must be a colour written #rrggbb.`);
    } else {
      colours[name] = colour;
    }
  }
  return colours;
}

/**
 * Reads the raw rules, recording every malformed one.
 * @param value The untrusted rules, or undefined for none.
 * @param errors The errors found so far, added to.
 * @returns Returns the rules.
 */
function parseRules(value: unknown, errors: string[]): SyntaxThemeRule[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_RULES) {
    errors.push(`rules must be a list of at most ${MAX_RULES} rules.`);
    return [];
  }
  const rules: SyntaxThemeRule[] = [];
  value.forEach((candidate: unknown, index: number): void => {
    const at: string = `rules[${index}]`;
    if (!isRecord(candidate)) {
      errors.push(`${at} must be an object.`);
      return;
    }
    const before: number = errors.length;
    const { token, foreground, fontStyle } = candidate;
    for (const field of Object.keys(candidate)) {
      if (!RULE_FIELDS.has(field)) {
        errors.push(`${at}.${field} is not a known field.`);
      }
    }
    if (typeof token !== 'string' || token.length > 128 || !TOKEN_NAME.test(token)) {
      errors.push(`${at}.token must be a token name.`);
    }
    if (
      foreground !== undefined &&
      (typeof foreground !== 'string' || !SYNTAX_COLOUR.test(foreground))
    ) {
      errors.push(`${at}.foreground must be a colour written #rrggbb.`);
    }
    if (fontStyle !== undefined && (typeof fontStyle !== 'string' || !FONT_STYLE.test(fontStyle))) {
      errors.push(`${at}.fontStyle must be italic, bold, underline or strikethrough.`);
    }
    if (foreground === undefined && fontStyle === undefined) {
      errors.push(`${at} must set a foreground or a fontStyle.`);
    }
    if (errors.length === before) {
      rules.push({
        token: token as string,
        ...(foreground === undefined ? {} : { foreground: foreground as string }),
        ...(fontStyle === undefined ? {} : { fontStyle: fontStyle as string }),
      });
    }
  });
  return rules;
}

/**
 * Parses an untrusted syntax theme, refusing it, with every reason, when any part is malformed: an
 * unknown field, a missing or malformed identifier or name, an appearance other than light or dark, an
 * unknown role or semantic token type, a colour not written `#rrggbb`, or a malformed rule.
 * @param value The untrusted theme.
 * @returns Returns the theme, or why it was refused.
 */
export function parseSyntaxTheme(value: unknown): SyntaxThemeParse {
  if (!isRecord(value)) {
    return { ok: false, errors: ['A syntax theme must be an object.'] };
  }
  const errors: string[] = [];
  for (const field of Object.keys(value)) {
    if (!THEME_FIELDS.has(field)) {
      errors.push(`${field} is not a known field.`);
    }
  }
  const { id, name, appearance } = value;
  if (typeof id !== 'string' || id.length > MAX_NAME_LENGTH || !THEME_ID.test(id)) {
    errors.push('id must be lower-case words joined by hyphens.');
  }
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > MAX_NAME_LENGTH) {
    errors.push(`name must be between 1 and ${MAX_NAME_LENGTH} characters.`);
  }
  if (appearance !== 'light' && appearance !== 'dark') {
    errors.push('appearance must be light or dark.');
  }
  const tokens: Partial<Record<SyntaxRole, string>> = parseColours(
    value['tokens'],
    'tokens',
    SYNTAX_ROLES,
    errors,
  );
  const semanticTokens: Record<string, string> = parseColours(
    value['semanticTokens'],
    'semanticTokens',
    SEMANTIC_TOKEN_TYPES,
    errors,
  );
  const rules: SyntaxThemeRule[] = parseRules(value['rules'], errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    theme: {
      id: id as string,
      name: (name as string).trim(),
      appearance: appearance as SyntaxThemeAppearance,
      tokens,
      semanticTokens,
      rules,
    },
  };
}

/**
 * Converts a `#rrggbb` colour to the bare `rrggbb` Monaco's token rules take.
 * @param colour The colour.
 * @returns Returns the bare hex.
 */
export function bareHex(colour: string): string {
  return colour.slice(1).toUpperCase();
}

/**
 * Builds the Monaco token rules a syntax theme stands for: its roles spread over their token names,
 * then its semantic token types, then its raw rules. Later rules for the same name win, so a semantic
 * type sharing a grammar token's name (`type`, `variable`) and a raw rule both have the last word.
 * @param theme The syntax theme.
 * @returns Returns the token rules.
 */
export function syntaxThemeRules(theme: SyntaxTheme): MonacoApi.editor.ITokenThemeRule[] {
  const rules: MonacoApi.editor.ITokenThemeRule[] = [];
  for (const role of SYNTAX_ROLES) {
    const colour: string | undefined = theme.tokens[role];
    if (colour !== undefined) {
      for (const token of ROLE_TOKENS[role]) {
        rules.push({ token, foreground: bareHex(colour) });
      }
    }
  }
  for (const [token, colour] of Object.entries(theme.semanticTokens)) {
    rules.push({ token, foreground: bareHex(colour) });
  }
  for (const rule of theme.rules) {
    rules.push({
      token: rule.token,
      ...(rule.foreground === undefined ? {} : { foreground: bareHex(rule.foreground) }),
      ...(rule.fontStyle === undefined ? {} : { fontStyle: rule.fontStyle }),
    });
  }
  return rules;
}
