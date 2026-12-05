import type * as MonacoApi from 'monaco-editor';
import { language as monacosCss } from 'monaco-editor/languages/definitions/css/css.js';
import { language as monacosLess } from 'monaco-editor/languages/definitions/less/less.js';
import {
  type MonarchToken,
  monarchColouring,
  monarchTokenize,
} from '@shared/angular/testing/monarch-tokenize';
import { cssGrammar } from './monaco-css-language';
import {
  CSS_BODY_NAME,
  CSS_IDENTIFIER,
  CSS_WHITESPACE,
  cssIdentifier,
} from './monaco-css-patterns';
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
 * Rule bodies holding names that are not declarations, among them escapes of the characters other rules
 * of a rule body start on, that each grammar must colour exactly as Monaco's own grammar does (#1727).
 */
const BODY_SAMPLES: readonly (readonly string[])[] = [
  ['a { foo bar }', 'a { foo\\} b { c: d; }', 'a { foo\\/* note */ e: f; }', 'a { g\\'],
  ['a { h\\/i j\\//k', 'a { l\\/m\\/* n */ o\\/ }'],
  ['a { 1abc: x; _y: z; *zoom: 1; -webkit-x : 1 ; --y: 2 }', 'a { b c d e: 1; f\\31 :g; }'],
  ['a { .b:hover { c: d } }', 'a{color:red;b:hover{c:d}e f}', 'a { mix-blend-mode: multiply; h }'],
  ['a { x:y z:w', 'a { k: l \\', '.a { m n: o; p: q }', 'r s: t; u: v w: x;'],
];

/**
 * The longest line Monaco colours: it leaves a line of 20,000 characters or more as plain text
 * (`editor.maxTokenizationLineLength`, which Studio leaves at its default).
 */
const LONGEST_COLOURED_LINE: number = 19_999;

/**
 * Rule bodies the length of the longest line Monaco colours, each of a shape that took seconds to
 * colour (#1727): one long name, a run of escapes, a run of escaped slashes, a hyphenated name, and
 * a minified style sheet's declarations.
 */
const LONG_BODIES: readonly (readonly [string, string])[] = [
  ['a name', 'a'],
  ['escapes', '\\aaaaaa'],
  ['escaped slashes', 'a\\/'],
  ['a hyphenated name', 'a-b-'],
  ['declarations', 'color:red;'],
].map(([shape, unit]: string[]): readonly [string, string] => [
  shape,
  unit.repeat(Math.ceil(LONGEST_COLOURED_LINE / unit.length)).slice(0, LONGEST_COLOURED_LINE),
]);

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
 * The rules Studio changed in Monaco's grammars on purpose (#1727), made to a copy of Monaco's grammar
 * as {@link rulesOf} gives it.
 */
const CHANGES: Readonly<Record<string, (tokenizer: Record<string, unknown[][]>) => void>> = {
  // A name in a rule body that is not a declaration is read whole.
  css: (tokenizer: Record<string, unknown[][]>): void => {
    tokenizer['selectorbody'].push([CSS_BODY_NAME, '']);
  },
  // The lookahead of a declaration's name stops at the first semicolon.
  less: (tokenizer: Record<string, unknown[][]>): void => {
    const rule: unknown[] | undefined = tokenizer['root'].find(
      (candidate: unknown[]): boolean => candidate[0] === '[*_]?[a-zA-Z\\-\\s]+(?=:.*(;|(\\\\$)))',
    );
    if (rule !== undefined) {
      rule[0] = '[*_]?[a-zA-Z\\-\\s]+(?=:.*?(;|(\\\\$)))';
    }
  },
};

/**
 * Times a piece of work, taking the fastest of three runs so that a pause elsewhere on the machine
 * does not count.
 * @param work The work.
 * @returns Returns the time it took, in milliseconds.
 */
function timeOf(work: () => void): number {
  let fastest: number = Number.POSITIVE_INFINITY;
  for (let run: number = 0; run < 3; run++) {
    const started: number = performance.now();
    work();
    fastest = Math.min(fastest, performance.now() - started);
  }
  return fastest;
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
    it("is Monaco's own but for its patterns and the rules changed on purpose", (): void => {
      // SCSS is Studio's own grammar, derived from Monaco's (#766); only CSS and Less are copies, and
      // this fails when a Monaco upgrade changes the original, to have the copy brought up to date.
      if (language === 'scss') {
        return;
      }

      const expected: { tokenizer: Record<string, unknown[][]> } = rulesOf(
        monacos ?? { tokenizer: {} },
      ) as { tokenizer: Record<string, unknown[][]> };
      CHANGES[language](expected.tokenizer);

      expect(monacos?.tokenizer).toBeDefined();
      expect(rulesOf(grammar())).toEqual(expected);
    });

    it.each([...SAMPLES, ...BODY_SAMPLES])(
      "colours style sheets exactly as Monaco's own grammar does (%#)",
      (...lines: string[]): void => {
        // SCSS has no copy of Monaco's to compare; it is held to its own earlier tokens above.
        if (monacos === undefined) {
          return;
        }

        expect(monarchColouring(grammar(), ...lines)).toEqual(monarchColouring(monacos, ...lines));
      },
    );

    it.each(LONG_BODIES)(
      'colours a rule body of %s on the longest line Monaco colours in time growing with its length',
      (_shape: string, body: string): void => {
        // A rule used to be tried again from every character of a name, reading on to the end of the
        // line each time, so the line took seconds (#1727). The same text cut into lines of two hundred
        // characters costs no more than its length, so it is the yardstick: the long line must come
        // within ten times of it, where a cost growing with the length squared would be a hundred times
        // over. The 100 ms allowance on top keeps a pause on a busy runner from failing it.
        const long: number = timeOf((): void => {
          monarchTokenize(grammar(), 'a {', body);
        });
        const lines: string[] = body.match(/[^]{1,200}/g) ?? [];
        const short: number = timeOf((): void => {
          monarchTokenize(grammar(), 'a {', ...lines);
        });

        expect(long).toBeLessThan(short * 10 + 100);
        expect(long).toBeLessThan(1_000);
      },
    );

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
