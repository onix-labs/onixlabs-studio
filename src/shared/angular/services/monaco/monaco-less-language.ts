// Portions of this file are derived from monaco-editor
// (https://github.com/microsoft/monaco-editor), under the following licence:
//
// The MIT License (MIT)
//
// Copyright (c) 2016 - present Microsoft Corporation
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import type * as MonacoApi from 'monaco-editor';
import { CSS_IDENTIFIER, cssIdentifier } from './monaco-css-patterns';
import { inRealm } from './monaco-realm';

/**
 * Specifies the Monaco language identifier for Less.
 */
export const LESS_LANGUAGE_ID: string = 'less';

/**
 * A Monarch grammar for Less, replacing the one Monaco ships.
 *
 * Monaco's own grammar (`monaco-editor` 0.58.0, MIT), copied rule for rule, with two changes. Its
 * `identifier` and `identifierPlus` patterns backtrack exponentially on a line of escapes such as
 * `@\aaaaaa\aaaaaa…`, freezing the editor (#1657); they are built here with {@link cssIdentifier},
 * which reads the same names. And the lookahead of its rule for a declaration's name is lazy, so it no
 * longer reads to the end of the line for each declaration on it (#1727). Every token is as Monaco's
 * grammar makes it.
 */
const LESS_GRAMMAR: MonacoApi.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.less',
  identifier: CSS_IDENTIFIER,
  // An identifier that may also hold `:` and `.`, for selectors such as `.mixin.guard:hover`.
  identifierPlus: cssIdentifier('a-zA-Z:.', '\\w\\-:.'),
  brackets: [
    { open: '{', close: '}', token: 'delimiter.curly' },
    { open: '[', close: ']', token: 'delimiter.bracket' },
    { open: '(', close: ')', token: 'delimiter.parenthesis' },
    { open: '<', close: '>', token: 'delimiter.angle' },
  ],
  tokenizer: {
    root: [
      { include: '@nestedJSBegin' },
      ['[ \\t\\r\\n]+', ''],
      { include: '@comments' },
      { include: '@keyword' },
      { include: '@strings' },
      { include: '@numbers' },
      // A declaration's name, when a semicolon follows on the line (or the line ends in a backslash). The
      // lookahead is lazy where Monaco's is greedy: it stops at the first semicolon rather than reading to
      // the end of the line and back, which made a long line of declarations slow to colour (#1727).
      ['[*_]?[a-zA-Z\\-\\s]+(?=:.*?(;|(\\\\$)))', 'attribute.name', '@attribute'],
      ['url(\\-prefix)?\\(', { token: 'tag', next: '@urldeclaration' }],
      ['[{}()\\[\\]]', '@brackets'],
      ['[,:;]', 'delimiter'],
      ['#@identifierPlus', 'tag.id'],
      ['&', 'tag'],
      ['\\.@identifierPlus(?=\\()', 'tag.class', '@attribute'],
      ['\\.@identifierPlus', 'tag.class'],
      ['@identifierPlus', 'tag'],
      { include: '@operators' },
      ['@(@identifier(?=[:,\\)]))', 'variable', '@attribute'],
      ['@(@identifier)', 'variable'],
      ['@', 'key', '@atRules'],
    ],
    nestedJSBegin: [
      ['``', 'delimiter.backtick'],
      [
        '`',
        {
          token: 'delimiter.backtick',
          next: '@nestedJSEnd',
          nextEmbedded: 'text/javascript',
        },
      ],
    ],
    nestedJSEnd: [
      [
        '`',
        {
          token: 'delimiter.backtick',
          next: '@pop',
          nextEmbedded: '@pop',
        },
      ],
    ],
    operators: [['[<>=\\+\\-\\*\\/\\^\\|\\~]', 'operator']],
    keyword: [
      [
        '(@[\\s]*import|![\\s]*important|true|false|when|iscolor|isnumber|isstring|iskeyword|isurl|ispixel|ispercentage|isem|hue|saturation|lightness|alpha|lighten|darken|saturate|desaturate|fadein|fadeout|fade|spin|mix|round|ceil|floor|percentage)\\b',
        'keyword',
      ],
    ],
    urldeclaration: [
      { include: '@strings' },
      ['[^)\r\n]+', 'string'],
      ['\\)', { token: 'tag', next: '@pop' }],
    ],
    attribute: [
      { include: '@nestedJSBegin' },
      { include: '@comments' },
      { include: '@strings' },
      { include: '@numbers' },
      { include: '@keyword' },
      ['[a-zA-Z\\-]+(?=\\()', 'attribute.value', '@attribute'],
      ['>', 'operator', '@pop'],
      ['@identifier', 'attribute.value'],
      { include: '@operators' },
      ['@(@identifier)', 'variable'],
      ['[)\\}]', '@brackets', '@pop'],
      ['[{}()\\[\\]>]', '@brackets'],
      ['[;]', 'delimiter', '@pop'],
      ['[,=:]', 'delimiter'],
      ['\\s', ''],
      ['.', 'attribute.value'],
    ],
    comments: [
      ['\\/\\*', 'comment', '@comment'],
      ['\\/\\/+.*', 'comment'],
    ],
    comment: [
      ['\\*\\/', 'comment', '@pop'],
      ['.', 'comment'],
    ],
    numbers: [
      ['(\\d*\\.)?\\d+([eE][\\-+]?\\d+)?', { token: 'attribute.value.number', next: '@units' }],
      ['#[0-9a-fA-F_]+(?!\\w)', 'attribute.value.hex'],
    ],
    units: [
      [
        '(em|ex|ch|rem|fr|vmin|vmax|vw|vh|vm|cm|mm|in|px|pt|pc|deg|grad|rad|turn|s|ms|Hz|kHz|%)?',
        'attribute.value.unit',
        '@pop',
      ],
    ],
    strings: [
      ['~?"', { token: 'string.delimiter', next: '@stringsEndDoubleQuote' }],
      ["~?'", { token: 'string.delimiter', next: '@stringsEndQuote' }],
    ],
    stringsEndDoubleQuote: [
      ['\\\\"', 'string'],
      ['"', { token: 'string.delimiter', next: '@popall' }],
      ['.', 'string'],
    ],
    stringsEndQuote: [
      ["\\\\'", 'string'],
      ["'", { token: 'string.delimiter', next: '@popall' }],
      ['.', 'string'],
    ],
    atRules: [
      { include: '@comments' },
      { include: '@strings' },
      ['[()]', 'delimiter'],
      ['[\\{;]', 'delimiter', '@pop'],
      ['.', 'key'],
    ],
  },
};

/**
 * Gets the Less grammar, so a plugin grammar that replaced it can hand the language back (#765).
 * @returns Returns the grammar.
 */
export function lessGrammar(): MonacoApi.languages.IMonarchLanguage {
  return LESS_GRAMMAR;
}

/**
 * Replaces Monaco's Less grammar with {@link LESS_GRAMMAR}. A directly registered tokens provider takes
 * precedence over the lazily loaded one Monaco registers for the language, so Monaco's own grammar is
 * never fetched; its language configuration (brackets, comments, folding markers) still is, and is
 * unaffected. A no-op when Monaco has not loaded.
 * @param monaco The loaded Monaco namespace, or undefined when it has not loaded yet.
 * @param realm The window the instance was loaded into, when it is not this one: the grammar's
 * regular expressions are rebuilt there, since Monaco refuses another window's.
 */
export function registerLessLanguage(
  monaco: typeof MonacoApi | undefined,
  realm: Window | undefined = undefined,
): void {
  if (monaco === undefined) {
    return;
  }
  monaco.languages.setMonarchTokensProvider(
    LESS_LANGUAGE_ID,
    realm === undefined ? LESS_GRAMMAR : inRealm(LESS_GRAMMAR, realm),
  );
}
