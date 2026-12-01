import { describe, expect, it } from 'vitest';
import { GrammarError, GrammarResult, parseMonarchGrammar } from './monarch-grammar';

/**
 * Builds a small, sound grammar for a made-up language, which tests then break in one place at a time.
 * @param overrides Fields to replace on the grammar.
 * @returns Returns the grammar as untrusted JSON would arrive.
 */
function grammar(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    defaultToken: '',
    tokenPostfix: '.ini',
    keywords: ['true', 'false'],
    name: '[a-zA-Z_][\\w.-]*',
    tokenizer: {
      root: [
        { include: '@whitespace' },
        ['^\\[[^\\]]*\\]', 'tag'],
        ['@name(?=\\s*=)', 'attribute.name'],
        ['[a-z]+', { cases: { '@keywords': 'keyword', '~[a-z]+': 'identifier', '@default': '' } }],
        ['"', { token: 'string.quote', bracket: '@open', next: '@string' }],
        ['=', 'delimiter'],
      ],
      string: [
        ['[^"\\\\]+', 'string'],
        ['\\\\.', 'string.escape'],
        ['"', { token: 'string.quote', bracket: '@close', next: '@pop' }],
      ],
      whitespace: [
        ['[ \\t]+', 'white'],
        ['[;#].*$', 'comment'],
      ],
    },
    ...overrides,
  };
}

/**
 * Gets the paths a refusal names.
 * @param result The result.
 * @returns Returns the paths.
 */
function paths(result: GrammarResult): readonly string[] {
  return result.errors.map((error: GrammarError): string => error.path);
}

describe('parseMonarchGrammar', () => {
  it('acceptsASoundGrammar_asWritten', () => {
    const source: Record<string, unknown> = grammar();

    const result: GrammarResult = parseMonarchGrammar(source);

    expect(result.errors).toEqual([]);
    expect(result.grammar).toBe(source);
  });

  it('refusesAnythingButAnObjectWithStates', () => {
    expect(paths(parseMonarchGrammar([]))).toEqual(['grammar']);
    expect(paths(parseMonarchGrammar({ tokenizer: {} }))).toEqual(['tokenizer']);
    expect(paths(parseMonarchGrammar({ tokenizer: [] }))).toEqual(['tokenizer']);
  });

  it('refusesAPatternThatDoesNotCompile', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({ tokenizer: { root: [['[a-z', 'identifier']] } }),
    );

    expect(result.grammar).toBeNull();
    expect(result.errors[0]?.path).toBe('tokenizer.root[0][0]');
    expect(result.errors[0]?.message).toContain('not a valid regular expression');
  });

  it('refusesAPatternWrittenAsAnythingButAString', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({ tokenizer: { root: [[{ source: 'a' }, 'identifier'], { regex: 7, action: '' }] } }),
    );

    expect(paths(result)).toEqual(['tokenizer.root[0][0]', 'tokenizer.root[1].regex']);
  });

  it('refusesAReferenceToAnAttributeThatIsMissingOrNotAString', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        tokenizer: {
          root: [
            ['@nothing', 'a'],
            ['@keywords', 'b'],
          ],
        },
      }),
    );

    expect(result.errors.map((error: GrammarError): string => error.message)).toEqual([
      "refers to '@nothing', which the grammar does not define",
      "refers to '@keywords', which must be a string to be used in a pattern",
    ]);
  });

  it('readsADoubledAtAsALiteralAt', () => {
    expect(
      parseMonarchGrammar(grammar({ tokenizer: { root: [['@@media', 'keyword']] } })).errors,
    ).toEqual([]);
  });

  it('refusesAStateThatIsIncludedOrEnteredButNotDefined', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        tokenizer: {
          root: [
            { include: '@missing' },
            ['a', 'x', '@gone'],
            ['b', { token: 'x', switchTo: '@elsewhere' }],
            ['c', { token: 'x', next: '@root.nested' }],
            ['d', { token: 'x', next: '@$S2' }],
            ['e', { token: 'x', next: '@popall' }],
          ],
        },
      }),
    );

    expect(paths(result)).toEqual([
      'tokenizer.root[0].include',
      'tokenizer.root[1][2]',
      'tokenizer.root[2][1].switchTo',
    ]);
  });

  it('refusesFieldsMonarchDoesNotKnow_ratherThanIgnoringThem', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        ignoreCase: 'yes',
        'not-an-attribute': [],
        options: { nested: true },
        tokenizer: {
          root: [
            ['a', { token: 'x', run: 'code' }],
            { include: '@root', also: true },
            { regex: 'b', action: 'x', name: 'rule' },
            ['c', { cases: { '@default': 'x' }, extra: 1 }],
          ],
        },
      }),
    );

    expect(paths(result)).toEqual([
      'ignoreCase',
      'not-an-attribute',
      'options',
      'tokenizer.root[0][1].run',
      'tokenizer.root[1].also',
      'tokenizer.root[2].name',
      'tokenizer.root[3][1].extra',
    ]);
  });

  it('refusesACaseThatTestsAWordListTheGrammarDoesNotHave_orABrokenPattern', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        tokenizer: {
          root: [['[a-z]+', { cases: { '@types': 'type', '~(': 'x', $1: 'y', '@default': '' } }]],
        },
      }),
    );

    expect(paths(result)).toEqual([
      'tokenizer.root[0][1].cases["@types"]',
      'tokenizer.root[0][1].cases["~("]',
    ]);
  });

  it('refusesBracketsThatOpenAndCloseAlike_orAreNotTheirShape', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        brackets: [
          { open: '{', close: '}', token: 'delimiter.curly' },
          ['|', '|', 'delimiter.bar'],
          { open: '(' },
        ],
      }),
    );

    expect(paths(result)).toEqual(['brackets[1]', 'brackets[2]']);
  });

  it('refusesAPatternThatBacktracksCatastrophically_evenThroughAnAttribute', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        word: '\\w+',
        tokenizer: {
          root: [
            ['(a+)+$', 'x'],
            ['(@word\\s*)*;', 'y'],
            ['(@word\\s*)*', 'z'],
          ],
        },
      }),
    );

    expect(paths(result)).toEqual(['tokenizer.root[0][0]', 'tokenizer.root[1][0]']);
    expect(result.errors[0]?.message).toContain('can freeze the editor');
  });

  it('refusesAGrammarTooLargeToTokenizeOnTheUiThread', () => {
    const states: Record<string, unknown> = {};
    for (let index: number = 0; index < 257; index++) {
      states[`s${index}`] = [];
    }

    expect(paths(parseMonarchGrammar({ tokenizer: states }))).toEqual(['tokenizer']);
    expect(
      paths(parseMonarchGrammar(grammar({ name: `(${'a'.repeat(20000)})` }))).length,
    ).toBeGreaterThan(0);
  });

  it('reportsEveryProblemAtOnce', () => {
    const result: GrammarResult = parseMonarchGrammar(
      grammar({
        defaultToken: 3,
        tokenizer: { root: [['(', 'x'], { include: '@nowhere' }], other: 'not rules' },
      }),
    );

    expect(paths(result)).toEqual([
      'defaultToken',
      'tokenizer.root[0][0]',
      'tokenizer.root[1].include',
      'tokenizer.other',
    ]);
  });

  describe('the security review of #1652', () => {
    it('refusesAChainOfIncludes_thatMonarchWouldExpandExponentially', () => {
      // Each state includes the one below twice: 30 levels is 2^30 rules once expanded.
      const tokenizer: Record<string, unknown> = { s0: [['a', 'x']] };
      for (let level: number = 1; level <= 30; level++) {
        tokenizer[`s${level}`] = [{ include: `@s${level - 1}` }, { include: `@s${level - 1}` }];
      }
      const started: number = Date.now();

      const result: GrammarResult = parseMonarchGrammar({ tokenizer });

      expect(Date.now() - started).toBeLessThan(1000);
      expect(result.errors).toEqual([
        {
          path: 'tokenizer',
          message: 'compiles to more than 8192 rules once its includes are expanded',
        },
      ]);
    });

    it('refusesIncludesThatLeadBackToThemselves', () => {
      const result: GrammarResult = parseMonarchGrammar({
        tokenizer: { root: [{ include: '@other' }], other: [{ include: '@root' }, ['a', 'x']] },
      });

      expect(result.errors[0]?.message).toBe('is included, directly or not, by itself');
    });

    it('refusesRulesThatMatchEmptyAndSendEachOtherBackAndForth', () => {
      const switching: GrammarResult = parseMonarchGrammar({
        tokenizer: {
          root: [['', { token: 'x', switchTo: '@b' }]],
          b: [['', { token: 'x', switchTo: '@root' }]],
        },
      });
      const pushing: GrammarResult = parseMonarchGrammar({
        tokenizer: { root: [['(?=.)', 'x', '@b']], b: [['', 'x', '@pop']] },
      });

      expect(paths(switching)).toEqual(['tokenizer.root[0]', 'tokenizer.b[0]']);
      expect(paths(pushing)).toEqual(['tokenizer.root[0]']);
      expect(switching.errors[0]?.message).toContain('can loop for ever');
    });

    it('refusesARematchThatMovesToANamedState_butNotOneThatPops', () => {
      const result: GrammarResult = parseMonarchGrammar({
        tokenizer: {
          root: [['a', { token: '@rematch', next: '@b' }]],
          b: [
            ['a', { token: '@rematch', next: '@pop' }],
            ['$', '', '@pop'],
          ],
        },
      });

      expect(paths(result)).toEqual(['tokenizer.root[0]']);
    });

    it('stopsFillingInReferences_onceThePatternIsTooLong_andSaysSo', () => {
      const started: number = Date.now();

      const result: GrammarResult = parseMonarchGrammar({
        a: '@b'.repeat(4000),
        b: '@c'.repeat(4000),
        c: '@d'.repeat(4000),
        d: 'x',
        tokenizer: { root: [['@a', 'x']] },
      });

      expect(Date.now() - started).toBeLessThan(1000);
      expect(result.errors).toEqual([
        {
          path: 'tokenizer.root[0][0]',
          message: 'is longer than 16384 characters once its references are filled in',
        },
      ]);
    });

    it('checksAGuardPatternWithAnEndAnchor_likeAnyOther', () => {
      const result: GrammarResult = parseMonarchGrammar(
        grammar({ tokenizer: { root: [['[a-z!]+', { cases: { '~(a+)+!$': 'x' } }]] } }),
      );

      expect(result.errors[0]?.path).toBe('tokenizer.root[0][1].cases["~(a+)+!$"]');
      expect(result.errors[0]?.message).toContain('can freeze the editor');
    });

    it.each([['~$1x'], ['!~a$#'], ['~$S2'], ['~$@name'], ['$1~$2']])(
      'refusesAGuardThatPutsMatchedTextIntoAPattern (%s)',
      (guard: string) => {
        const result: GrammarResult = parseMonarchGrammar(
          grammar({ tokenizer: { root: [['([a-z]+)', { cases: { [guard]: 'x' } }]] } }),
        );

        expect(result.errors[0]?.message).toContain(
          'would run the document as a regular expression',
        );
      },
    );

    it('acceptsALiteralDollarInAGuard', () => {
      expect(
        parseMonarchGrammar(
          grammar({ tokenizer: { root: [['[a-z$]+', { cases: { '~a$$': 'x' } }]] } }),
        ).errors,
      ).toEqual([]);
    });

    it('refusesGoingBackAsFarAsThePatternMatched_whichLoops (second review, g1)', () => {
      const result: GrammarResult = parseMonarchGrammar({
        tokenizer: { root: [['a', { token: 'x', goBack: 1 }]] },
      });

      expect(result.errors[0]?.message).toContain('goes back as far as its pattern can match');
    });

    it('acceptsGoingBackLessThanThePatternMustMatch', () => {
      expect(
        parseMonarchGrammar({ tokenizer: { root: [['ab', { token: 'x', goBack: 1 }]] } }).errors,
      ).toEqual([]);
    });

    it('checksAStatePartReferenceAsTheEmptyTextItCanBe (second review, g5)', () => {
      const result: GrammarResult = parseMonarchGrammar({
        tokenizer: {
          root: [['$S5', { token: 'x', switchTo: '@b' }]],
          b: [['$S5', { token: 'y', switchTo: '@root' }]],
        },
      });

      expect(paths(result)).toEqual(['tokenizer.root[0]', 'tokenizer.b[0]']);
    });

    it('seesThroughAnEmptyModifierGroup (second review, g6)', () => {
      const result: GrammarResult = parseMonarchGrammar({
        tokenizer: {
          root: [['(?i:)', { token: 'x', switchTo: '@b' }]],
          b: [['(?i:)', { token: 'y', switchTo: '@root' }]],
        },
      });

      expect(paths(result)).toEqual(['tokenizer.root[0]', 'tokenizer.b[0]']);
    });

    it('refusesLog_andStateNamesMonarchCouldMisread', () => {
      const result: GrammarResult = parseMonarchGrammar({
        tokenizer: { root: [['a', { token: 'x', log: 'hello' }]], '1st': [], 'bad state': [] },
      });

      expect(paths(result)).toEqual([
        'tokenizer.root[0][1].log',
        'tokenizer.1st',
        'tokenizer.bad state',
      ]);
    });
  });
});
