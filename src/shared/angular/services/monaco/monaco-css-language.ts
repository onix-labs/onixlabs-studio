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
import { CSS_BODY_NAME, CSS_IDENTIFIER, CSS_WHITESPACE } from './monaco-css-patterns';
import { inRealm } from './monaco-realm';

/**
 * Specifies the Monaco language identifier for CSS.
 */
export const CSS_LANGUAGE_ID: string = 'css';

/**
 * A Monarch grammar for CSS, replacing the one Monaco ships.
 *
 * Monaco's own grammar (`monaco-editor` 0.58.0, MIT), copied rule for rule but for its `identifier` and
 * `ws` patterns and one added rule. Monaco's identifier backtracks exponentially on a line of escapes
 * such as `\aaaaaa\aaaaaa…`, freezing the editor: one rule took 40 s on a 72-character line, and the
 * time doubles every two or three characters after (#1657). {@link CSS_IDENTIFIER} and
 * {@link CSS_WHITESPACE} match exactly what Monaco's patterns do. The added rule reads a name in a rule
 * body that is not a declaration in one go ({@link CSS_BODY_NAME}), where Monaco's grammar retried its
 * declaration rule from each character, which took seconds on a 20,000-character line (#1727). Every
 * token is coloured as Monaco's grammar colours it.
 */
const CSS_GRAMMAR: MonacoApi.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.css',
  // Whitespace, referred to by several rules.
  ws: CSS_WHITESPACE,
  identifier: CSS_IDENTIFIER,
  brackets: [
    { open: '{', close: '}', token: 'delimiter.bracket' },
    { open: '[', close: ']', token: 'delimiter.bracket' },
    { open: '(', close: ')', token: 'delimiter.parenthesis' },
    { open: '<', close: '>', token: 'delimiter.angle' },
  ],
  tokenizer: {
    root: [{ include: '@selector' }],
    selector: [
      { include: '@comments' },
      { include: '@import' },
      { include: '@strings' },
      [
        '[@](keyframes|-webkit-keyframes|-moz-keyframes|-o-keyframes)',
        { token: 'keyword', next: '@keyframedeclaration' },
      ],
      ['[@](page|content|font-face|-moz-document)', { token: 'keyword' }],
      ['[@](charset|namespace)', { token: 'keyword', next: '@declarationbody' }],
      [
        '(url-prefix)(\\()',
        ['attribute.value', { token: 'delimiter.parenthesis', next: '@urldeclaration' }],
      ],
      [
        '(url)(\\()',
        ['attribute.value', { token: 'delimiter.parenthesis', next: '@urldeclaration' }],
      ],
      { include: '@selectorname' },
      // Selector symbols.
      ['[\\*]', 'tag'],
      // Selector operators.
      ['[>\\+,]', 'delimiter'],
      ['\\[', { token: 'delimiter.bracket', next: '@selectorattribute' }],
      ['{', { token: 'delimiter.bracket', next: '@selectorbody' }],
    ],
    selectorbody: [
      { include: '@comments' },
      // A declaration, told from a nested selector by the whitespace, number or semicolon after the colon.
      ['[*_]?@identifier@ws:(?=(\\s|\\d|[^{;}]*[;}]))', 'attribute.name', '@rulevalue'],
      ['}', { token: 'delimiter.bracket', next: '@pop' }],
      // Any other name, read whole so the declaration rule is not tried from each of its characters (#1727).
      [CSS_BODY_NAME, ''],
    ],
    // A selector: `.foo`, `div`, ….
    selectorname: [['(\\.|#(?=[^{])|%|(@identifier)|:)+', 'tag']],
    selectorattribute: [{ include: '@term' }, [']', { token: 'delimiter.bracket', next: '@pop' }]],
    term: [
      { include: '@comments' },
      [
        '(url-prefix)(\\()',
        ['attribute.value', { token: 'delimiter.parenthesis', next: '@urldeclaration' }],
      ],
      [
        '(url)(\\()',
        ['attribute.value', { token: 'delimiter.parenthesis', next: '@urldeclaration' }],
      ],
      { include: '@functioninvocation' },
      { include: '@numbers' },
      { include: '@name' },
      { include: '@strings' },
      ['([<>=\\+\\-\\*\\/\\^\\|\\~,])', 'delimiter'],
      [',', 'delimiter'],
    ],
    rulevalue: [
      { include: '@comments' },
      { include: '@strings' },
      { include: '@term' },
      ['!important', 'keyword'],
      [';', 'delimiter', '@pop'],
      // A missing semicolon before the closing brace.
      ['(?=})', { token: '', next: '@pop' }],
    ],
    warndebug: [['[@](warn|debug)', { token: 'keyword', next: '@declarationbody' }]],
    import: [['[@](import)', { token: 'keyword', next: '@declarationbody' }]],
    urldeclaration: [
      { include: '@strings' },
      ['[^)\r\n]+', 'string'],
      ['\\)', { token: 'delimiter.parenthesis', next: '@pop' }],
    ],
    parenthizedterm: [
      { include: '@term' },
      ['\\)', { token: 'delimiter.parenthesis', next: '@pop' }],
    ],
    declarationbody: [
      { include: '@term' },
      [';', 'delimiter', '@pop'],
      // A missing semicolon before the closing brace.
      ['(?=})', { token: '', next: '@pop' }],
    ],
    comments: [
      ['\\/\\*', 'comment', '@comment'],
      ['\\/\\/+.*', 'comment'],
    ],
    comment: [
      ['\\*\\/', 'comment', '@pop'],
      [/[^*/]+/, 'comment'],
      [/./, 'comment'],
    ],
    name: [['@identifier', 'attribute.value']],
    numbers: [
      ['-?(\\d*\\.)?\\d+([eE][\\-+]?\\d+)?', { token: 'attribute.value.number', next: '@units' }],
      ['#[0-9a-fA-F_]+(?!\\w)', 'attribute.value.hex'],
    ],
    units: [
      [
        '(em|ex|ch|rem|fr|vmin|vmax|vw|vh|vm|cm|mm|in|px|pt|pc|deg|grad|rad|turn|s|ms|Hz|kHz|%)?',
        'attribute.value.unit',
        '@pop',
      ],
    ],
    keyframedeclaration: [
      ['@identifier', 'attribute.value'],
      ['{', { token: 'delimiter.bracket', switchTo: '@keyframebody' }],
    ],
    keyframebody: [
      { include: '@term' },
      ['{', { token: 'delimiter.bracket', next: '@selectorbody' }],
      ['}', { token: 'delimiter.bracket', next: '@pop' }],
    ],
    functioninvocation: [
      ['@identifier\\(', { token: 'attribute.value', next: '@functionarguments' }],
    ],
    functionarguments: [
      ['\\$@identifier@ws:', 'attribute.name'],
      ['[,]', 'delimiter'],
      { include: '@term' },
      ['\\)', { token: 'attribute.value', next: '@pop' }],
    ],
    strings: [
      ['~?"', { token: 'string', next: '@stringenddoublequote' }],
      ["~?'", { token: 'string', next: '@stringendquote' }],
    ],
    stringenddoublequote: [
      ['\\\\.', 'string'],
      ['"', { token: 'string', next: '@pop' }],
      [/[^\\"]+/, 'string'],
      ['.', 'string'],
    ],
    stringendquote: [
      ['\\\\.', 'string'],
      ["'", { token: 'string', next: '@pop' }],
      [/[^\\']+/, 'string'],
      ['.', 'string'],
    ],
  },
};

/**
 * Gets the CSS grammar, so a plugin grammar that replaced it can hand the language back (#765).
 * @returns Returns the grammar.
 */
export function cssGrammar(): MonacoApi.languages.IMonarchLanguage {
  return CSS_GRAMMAR;
}

/**
 * Replaces Monaco's CSS grammar with {@link CSS_GRAMMAR}. A directly registered tokens provider takes
 * precedence over the lazily loaded one Monaco registers for the language, so Monaco's own grammar is
 * never fetched; its language configuration (brackets, comments, folding markers) still is, and is
 * unaffected. A no-op when Monaco has not loaded.
 * @param monaco The loaded Monaco namespace, or undefined when it has not loaded yet.
 * @param realm The window the instance was loaded into, when it is not this one: the grammar's
 * regular expressions are rebuilt there, since Monaco refuses another window's.
 */
export function registerCssLanguage(
  monaco: typeof MonacoApi | undefined,
  realm: Window | undefined = undefined,
): void {
  if (monaco === undefined) {
    return;
  }
  monaco.languages.setMonarchTokensProvider(
    CSS_LANGUAGE_ID,
    realm === undefined ? CSS_GRAMMAR : inRealm(CSS_GRAMMAR, realm),
  );
}
