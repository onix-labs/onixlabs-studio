import type * as MonacoApi from 'monaco-editor';
import { language as monacosCss } from 'monaco-editor/languages/definitions/css/css.js';
import { language as monacosLess } from 'monaco-editor/languages/definitions/less/less.js';
import { type MonarchToken, monarchTokenize } from '@shared/angular/testing/monarch-tokenize';
import { cssGrammar } from './monaco-css-language';
import { CSS_IDENTIFIER, CSS_WHITESPACE, cssIdentifier } from './monaco-css-patterns';
import { lessGrammar } from './monaco-less-language';
import { scssGrammar } from './monaco-scss-language';

/**
 * Monaco's own identifier pattern, shared by its CSS, SCSS and Less grammars, which backtracks
 * exponentially on a line of escapes (#1657): the reference what Studio's pattern must read the same as.
 */
const MONACO_IDENTIFIER: string =
  '-?-?([a-zA-Z]|(\\\\(([0-9a-fA-F]{1,6}\\s?)|[^[0-9a-fA-F])))([\\w\\-]|(\\\\(([0-9a-fA-F]{1,6}\\s?)|[^[0-9a-fA-F])))*';

/**
 * Monaco's Less `identifierPlus`, which also takes `:` and `.`.
 */
const MONACO_IDENTIFIER_PLUS: string =
  '-?-?([a-zA-Z:.]|(\\\\(([0-9a-fA-F]{1,6}\\s?)|[^[0-9a-fA-F])))([\\w\\-:.]|(\\\\(([0-9a-fA-F]{1,6}\\s?)|[^[0-9a-fA-F])))*';

/**
 * Monaco's `ws` pattern.
 */
const MONACO_WHITESPACE: string = '[ \t\n\r\f]*';

/**
 * Ordinary style sheets, with escapes among them, that each grammar must tokenize exactly as it did
 * with Monaco's patterns.
 */
const SAMPLES: readonly (readonly string[])[] = [
  [
    '@use "sass:math";',
    '$base-colour: #336699 !default;',
    '@mixin card($padding: 2 * $gap) { padding: $padding; border: 1px solid darken($base-colour, 10%); }',
    '.panel { @include card; &:hover { color: red; } .title { font: { family: serif; size: 12px; } } }',
    '@function double($x) { @return math.div($x, 2); }',
  ],
  [
    '.\\31 0 { width: 10%; }',
    '.a\\:b, #x\\.y { content: "\\201C"; }',
    '.\\@media { margin: 0 }',
    '.icon-\\a2b3c4d, .\\31  0, .\\31\\32 x, .\\\\a { color: blue; }',
    'a { color : \\31 ; --custom-prop: 1; background: url(a.png); }',
    '@media screen and (min-width: 100px) { .e { color: red !important; } }',
  ],
  [
    '@primary: #336699;',
    '.mixin(@a; @b: 2) when (iscolor(@a)) { color: @a; }',
    '.guard.x:hover { .mixin(#fff); }',
    '#ns { .m() { c: d; } }',
    '@\\31 x: 1;',
  ],
];

/**
 * Lines of escapes and nothing a rule can finish on, the shape that froze Monaco's grammars (#1657).
 */
const ESCAPE_LINE: string = '\\aaaaaa'.repeat(715).slice(0, 5000);

/**
 * Gets a grammar with Monaco's identifier and whitespace patterns put back.
 * @param grammar The grammar.
 * @returns Returns the grammar as Monaco's patterns would have it.
 */
function withMonacosPatterns(
  grammar: MonacoApi.languages.IMonarchLanguage,
): MonacoApi.languages.IMonarchLanguage {
  return {
    ...grammar,
    identifier: MONACO_IDENTIFIER,
    ...('ws' in grammar ? { ws: MONACO_WHITESPACE } : {}),
    ...('identifierPlus' in grammar ? { identifierPlus: MONACO_IDENTIFIER_PLUS } : {}),
  };
}

/**
 * Gets a grammar as plain data, with its regular expressions as their sources and without the patterns
 * Studio rewrote, to hold a copy of Monaco's grammar to the original.
 * @param grammar The grammar.
 * @returns Returns the data.
 */
function rulesOf(grammar: MonacoApi.languages.IMonarchLanguage): unknown {
  const rest: Record<string, unknown> = { ...grammar };
  for (const rewritten of ['identifier', 'identifierPlus', 'ws']) {
    delete rest[rewritten];
  }
  return JSON.parse(
    JSON.stringify(rest, (_key: string, value: unknown): unknown =>
      value instanceof RegExp ? value.source : value,
    ),
  );
}

describe('cssIdentifier', (): void => {
  it.each([
    ['color', 'color'],
    ['-webkit-box rest', '-webkit-box'],
    ['--custom-prop:', '--custom-prop'],
    ['\\31 0 {', '\\31 0'],
    ['\\31  0', '\\31 '],
    ['\\a2b3c4d e', '\\a2b3c4d'],
    ['\\a2b3c4 d', '\\a2b3c4 d'],
    ['a\\:b', 'a\\:b'],
    ['\\\\a ', '\\\\a'],
    ['\\[a', ''],
    ['9a', ''],
  ])('reads %j as %j, as Monaco does', (text: string, expected: string): void => {
    const ours: RegExpExecArray | null = new RegExp(`^(?:${CSS_IDENTIFIER})`).exec(text);
    const monacos: RegExpExecArray | null = new RegExp(`^(?:${MONACO_IDENTIFIER})`).exec(text);

    expect(ours?.[0] ?? '').toBe(expected);
    expect(monacos?.[0] ?? '').toBe(expected);
  });

  it('builds the Less variant that also takes colons and dots', (): void => {
    const plus: RegExp = new RegExp(`^(?:${cssIdentifier('a-zA-Z:.', '\\w\\-:.')})`);

    expect(plus.exec('.guard.x:hover {')?.[0]).toBe('.guard.x:hover');
  });

  it('matches a run of whitespace as Monaco does', (): void => {
    const ours: RegExp = new RegExp(`^(?:${CSS_WHITESPACE})`);

    expect(ours.exec(' \t\f x')?.[0]).toBe(' \t\f ');
    expect(ours.exec('x')?.[0]).toBe('');
  });
});

describe.each([
  ['css', cssGrammar, monacosCss],
  ['scss', scssGrammar, undefined],
  ['less', lessGrammar, monacosLess],
])(
  'the %s grammar',
  (
    language: string,
    grammar: () => MonacoApi.languages.IMonarchLanguage,
    monacos: MonacoApi.languages.IMonarchLanguage | undefined,
  ): void => {
    it("is Monaco's own but for its identifier and whitespace patterns", (): void => {
      // SCSS is Studio's own grammar, derived from Monaco's (#766); only CSS and Less are copies, and
      // this fails when a Monaco upgrade changes the original, to have the copy brought up to date.
      if (language === 'scss') {
        return;
      }

      expect(monacos?.tokenizer).toBeDefined();
      expect(rulesOf(grammar())).toEqual(rulesOf(monacos ?? { tokenizer: {} }));
    });

    it.each(SAMPLES)(
      'tokenizes ordinary style sheets as it did with Monaco patterns (%#)',
      (...lines: string[]): void => {
        const ours: MonarchToken[] = monarchTokenize(grammar(), ...lines);
        const before: MonarchToken[] = monarchTokenize(withMonacosPatterns(grammar()), ...lines);

        expect(ours).toEqual(before);
      },
    );

    it.each([
      ['alone', [ESCAPE_LINE]],
      ['in a rule body', ['.a {', ESCAPE_LINE]],
      ['in a value', ['.a { color:', ESCAPE_LINE]],
      ['after an at sign', [`@${ESCAPE_LINE}`]],
      ['after a dot', [`.${ESCAPE_LINE}`]],
    ])(
      'tokenizes a 5,000-character line of escapes %s in seconds, not minutes',
      (_where: string, lines: readonly string[]): void => {
        // Monaco's pattern took minutes on a line under a hundred characters long (#1657). This line,
        // fifty times longer, takes a few hundred milliseconds at most: the tokenizer tries a rule from
        // each position in turn, so a whole line costs time growing with its length squared. The limit
        // is generous, so a slow runner under coverage cannot fail it, and still proves the fix.
        const started: number = performance.now();

        monarchTokenize(grammar(), ...lines);

        expect(performance.now() - started).toBeLessThan(10_000);
      },
    );
  },
);
