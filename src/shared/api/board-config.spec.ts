import {
  BOARD_CONFIG_SIZE_LIMIT,
  type BoardConfigRead,
  parseBoardConfig,
  tooLarge,
} from './board-config';

/**
 * Reads a board settings file written as an object.
 * @param file The file's contents.
 * @returns Returns what was read.
 */
function read(file: unknown): BoardConfigRead {
  return parseBoardConfig(JSON.stringify(file));
}

/**
 * The columns of a team that groups the stages in four.
 */
const FOUR_COLUMNS: readonly unknown[] = [
  { name: 'To do', stages: ['open'] },
  { name: 'Doing', stages: ['in-progress', 'testing'] },
  { name: 'In review', stages: ['pull-request', 'review'] },
  { name: 'Done', stages: ['merged', 'closed'] },
];

describe('parseBoardConfig (#1680)', () => {
  describe('a file it can use', () => {
    it('parse_anEmptyObject_isStudiosDefaults', () => {
      expect(read({})).toEqual({ config: {} });
    });

    it('parse_columnsHoldingSeveralStages_areTheTeamsColumns_inOrder', () => {
      expect(read({ version: 1, columns: FOUR_COLUMNS })).toEqual({
        config: {
          columns: [
            { name: 'To do', stages: ['open'] },
            { name: 'Doing', stages: ['in-progress', 'testing'] },
            { name: 'In review', stages: ['done', 'pull-request', 'review'] },
            { name: 'Done', stages: ['merged', 'closed'] },
          ],
        },
      });
    });

    it('parse_aColumnsName_isTrimmed', () => {
      const columns: unknown[] = [
        { name: '  Backlog  ', stages: ['open'] },
        ...FOUR_COLUMNS.slice(1),
      ];

      expect(read({ columns }).config.columns?.[0]?.name).toBe('Backlog');
    });

    it('parse_columnsNamingDone_keepItWhereTheyPutIt (#1756)', () => {
      const columns: readonly unknown[] = [
        { name: 'To do', stages: ['open'] },
        { name: 'Doing', stages: ['in-progress', 'testing', 'done'] },
        ...FOUR_COLUMNS.slice(2),
      ];

      expect(read({ columns }).config.columns?.map((column) => column.stages)).toEqual([
        ['open'],
        ['in-progress', 'testing', 'done'],
        ['pull-request', 'review'],
        ['merged', 'closed'],
      ]);
    });

    it('parse_columnsLeavingOutDone_putItBeforePullRequest_inThatStagesColumn (#1756)', () => {
      const columns: readonly unknown[] = [
        { name: 'Work', stages: ['open', 'in-progress', 'testing'] },
        { name: 'Ship', stages: ['review', 'pull-request', 'merged'] },
        { name: 'Gone', stages: ['closed'] },
      ];

      expect(read({ columns })).toEqual({
        config: {
          columns: [
            { name: 'Work', stages: ['open', 'in-progress', 'testing'] },
            { name: 'Ship', stages: ['review', 'done', 'pull-request', 'merged'] },
            { name: 'Gone', stages: ['closed'] },
          ],
        },
      });
    });

    it('parse_maxAgentsAlone_keepsStudiosColumns', () => {
      expect(read({ maxAgents: 4 })).toEqual({ config: { maxAgents: 4 } });
    });
  });

  describe('a file with a problem: Studio’s defaults, and the problem named', () => {
    it.each<[string, string, string]>([
      ['not JSON', '{ "columns": [', 'It is not valid JSON.'],
      ['a list', '[]', 'It must hold an object, in braces.'],
      ['null', 'null', 'It must hold an object, in braces.'],
      ['an unknown setting', '{ "colums": [] }', 'It has an unknown setting "colums".'],
      ['another version', '{ "version": 2 }', 'Its "version" must be 1.'],
    ])('parse_%s', (_name: string, text: string, problem: string) => {
      expect(parseBoardConfig(text)).toEqual({ config: {}, problem });
    });

    it.each<[string, unknown, string]>([
      ['columns not a list', { a: 1 }, 'Its "columns" must be a list of 1 to 8 columns.'],
      ['no columns', [], 'Its "columns" must be a list of 1 to 8 columns.'],
      ['a column not an object', ['Open'], 'Column 1 must be an object, with a name and stages.'],
      [
        'a column with an unknown field',
        [{ name: 'All', stages: ['open'], colour: 'red' }],
        'Column 1 has an unknown field "colour".',
      ],
      ['a column with no name', [{ stages: ['open'] }], 'Column 1 needs a name.'],
      ['a column with a blank name', [{ name: '  ', stages: ['open'] }], 'Column 1 needs a name.'],
      [
        'a column named over two lines',
        [{ name: 'To\ndo', stages: ['open'] }],
        "Column 1's name must be one line of plain text.",
      ],
      [
        'a column named with a bidirectional override',
        [{ name: 'Done‮enod', stages: ['open'] }],
        "Column 1's name must be one line of plain text.",
      ],
      [
        'a column named with a bidirectional isolate',
        [{ name: '⁦Done⁩', stages: ['open'] }],
        "Column 1's name must be one line of plain text.",
      ],
      [
        'a column with too long a name',
        [{ name: 'x'.repeat(41), stages: ['open'] }],
        "Column 1's name is longer than 40 characters.",
      ],
      [
        'a column with no stages',
        [{ name: 'All', stages: [] }],
        'The column "All" must list at least one stage.',
      ],
      [
        'an unknown stage',
        [{ name: 'All', stages: ['qa'] }],
        'The column "All" names an unknown stage "qa". The stages are open, in-progress, testing, done, pull-request, review, merged, closed.',
      ],
      [
        'two columns of one name, whatever their case',
        [
          { name: 'Done', stages: ['open'] },
          { name: 'done', stages: ['closed'] },
        ],
        'Two columns are called "done".',
      ],
      [
        'a stage in two columns',
        [
          { name: 'Doing', stages: ['in-progress', 'testing'] },
          { name: 'Checking', stages: ['testing'] },
        ],
        'The stage "testing" is in both "Doing" and "Checking".',
      ],
      [
        'a stage twice in one column',
        [{ name: 'Doing', stages: ['testing', 'testing'] }],
        'The column "Doing" names the stage "testing" twice.',
      ],
      ['a stage in no column', FOUR_COLUMNS.slice(0, 3), 'The stage "merged" is in no column.'],
    ])('parse_%s', (_name: string, columns: unknown, problem: string) => {
      expect(read({ columns, maxAgents: 3 })).toEqual({ config: {}, problem });
    });

    it.each<[string, unknown]>([
      ['zero', 0],
      ['a fraction', 2.5],
      ['too many', 51],
      ['text', '4'],
    ])('parse_maxAgents_%s', (_name: string, maxAgents: unknown) => {
      expect(read({ columns: FOUR_COLUMNS, maxAgents })).toEqual({
        config: {},
        problem: 'Its "maxAgents" must be a whole number from 1 to 50.',
      });
    });

    it('parse_aProtoKey_isAnUnknownSetting_andPollutesNothing', () => {
      const parsed: BoardConfigRead = parseBoardConfig(
        '{ "__proto__": { "polluted": true }, "maxAgents": 2 }',
      );

      expect(parsed).toEqual({ config: {}, problem: 'It has an unknown setting "__proto__".' });
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
      expect((parsed.config as Record<string, unknown>)['polluted']).toBeUndefined();
    });

    it('parse_aConstructorKeyInAColumn_isAnUnknownField', () => {
      expect(read({ columns: [{ name: 'All', stages: ['open'], constructor: 1 }] }).problem).toBe(
        'Column 1 has an unknown field "constructor".',
      );
    });

    it('parse_aLongUnknownKey_isQuotedShort', () => {
      expect(parseBoardConfig(`{ "${'k'.repeat(100)}": 1 }`).problem).toBe(
        `It has an unknown setting "${'k'.repeat(39)}…".`,
      );
    });

    it('parse_textOverTheLimit_isTooLarge_unread', () => {
      const text: string = `{ "maxAgents": 2 ${' '.repeat(BOARD_CONFIG_SIZE_LIMIT)}}`;

      expect(parseBoardConfig(text)).toEqual(tooLarge());
      expect(tooLarge().problem).toBe('It is larger than 64 KB.');
    });
  });
});

describe('parseBoardConfig: the project (#1681)', () => {
  it('parse_aProjectWithOwnerAndNumber_isTheProject', () => {
    expect(read({ project: { owner: 'onix-labs', number: 7 } })).toEqual({
      config: { project: { owner: 'onix-labs', number: 7 } },
    });
  });

  it('parse_aProjectNamingColumnsForSomeStages_keepsThem_trimmed', () => {
    expect(
      read({
        project: { owner: 'octo', number: 1, statuses: { open: ' Todo ', merged: 'Done' } },
      }).config.project,
    ).toEqual({ owner: 'octo', number: 1, statuses: { open: 'Todo', merged: 'Done' } });
  });

  it('parse_aProjectWithNoOwner_isAProblem', () => {
    expect(read({ project: { number: 1 } }).problem).toContain('"owner"');
  });

  it('parse_anOwnerThatIsNoLogin_isAProblem', () => {
    expect(read({ project: { owner: 'octo/evil', number: 1 } }).problem).toContain('"owner"');
  });

  it('parse_aNumberThatIsNotWhole_isAProblem', () => {
    expect(read({ project: { owner: 'octo', number: 1.5 } }).problem).toContain('"number"');
  });

  it('parse_anUnknownProjectField_isAProblem', () => {
    expect(read({ project: { owner: 'octo', number: 1, id: 'x' } }).problem).toBe(
      'Its "project" has an unknown field "id".',
    );
  });

  it('parse_aColumnForAnUnknownStage_isAProblem', () => {
    expect(
      read({ project: { owner: 'octo', number: 1, statuses: { shipped: 'Done' } } }).problem,
    ).toContain('unknown stage "shipped"');
  });

  it('parse_aColumnOverTwoLines_isAProblem', () => {
    expect(
      read({ project: { owner: 'octo', number: 1, statuses: { open: 'To\ndo' } } }).problem,
    ).toBe('Its project\'s column for "open" must be one line of 1 to 100 characters.');
  });

  it('parse_aLongHostileOwner_isCheckedQuickly', () => {
    const started: number = performance.now();

    read({ project: { owner: `${'a-'.repeat(50_000)}!`, number: 1 } });

    expect(performance.now() - started).toBeLessThan(200);
  });
});
