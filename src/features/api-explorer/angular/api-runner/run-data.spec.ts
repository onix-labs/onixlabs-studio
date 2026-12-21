import {
  csvRecords,
  dataFormatOf,
  MAX_DATA_COLUMNS,
  MAX_RUN_DATA_CHARS,
  parseRunData,
  RunDataError,
} from './run-data';
import type { ApiRunRow } from './run-types';

describe('run-data', () => {
  it('parseRunData_csv_readsTheHeaderAsNames_andEachLineAsARow', () => {
    const rows: readonly ApiRunRow[] = parseRunData('user,id\nann,1\nbob,2\n', 'csv');

    expect(rows).toEqual([
      { user: 'ann', id: '1' },
      { user: 'bob', id: '2' },
    ]);
  });

  it('parseRunData_csv_readsQuotedFieldsWithCommasQuotesAndLineBreaks', () => {
    const rows: readonly ApiRunRow[] = parseRunData(
      'name,note\r\n"Smith, Ann","said ""hi""\r\nthen left"\r\n',
      'csv',
    );

    expect(rows).toEqual([{ name: 'Smith, Ann', note: 'said "hi"\r\nthen left' }]);
  });

  it('parseRunData_csv_skipsBlankLines_aByteOrderMark_andUnnamedColumns', () => {
    const rows: readonly ApiRunRow[] = parseRunData(
      `${String.fromCharCode(0xfeff)}a,,b\n\n1,x,2`,
      'csv',
    );

    expect(rows).toEqual([{ a: '1', b: '2' }]);
  });

  it('parseRunData_csv_givesAShortRowEmptyValues', () => {
    expect(parseRunData('a,b\n1', 'csv')).toEqual([{ a: '1', b: '' }]);
  });

  it('parseRunData_json_turnsEachValueToText', () => {
    const rows: readonly ApiRunRow[] = parseRunData(
      '[{"name":"ann","age":30,"admin":true,"tags":["a"],"none":null}]',
      'json',
    );

    expect(rows).toEqual([{ name: 'ann', age: '30', admin: 'true', tags: '["a"]', none: '' }]);
  });

  it.each([
    ['not JSON', '{', 'json'],
    ['not a list', '{"a":1}', 'json'],
    ['a list of other things', '[1,2]', 'json'],
    ['no rows', '[]', 'json'],
    ['a header alone', 'a,b\n', 'csv'],
  ] as const)('parseRunData_refuses_%s', (_name: string, text: string, format: 'csv' | 'json') => {
    expect(() => parseRunData(text, format)).toThrow(RunDataError);
  });

  it('parseRunData_refusesMoreRowsThanARunMakes', () => {
    const text: string = `a\n${'1\n'.repeat(1001)}`;

    expect(() => parseRunData(text, 'csv')).toThrow(/more than 1000/);
  });

  it('parseRunData_refusesAFileTooLarge', () => {
    expect(() => parseRunData('a'.repeat(MAX_RUN_DATA_CHARS + 1), 'csv')).toThrow(/10 MB/);
  });

  it('csvRecords_readsALongAdversarialInput_inLinearTime', () => {
    const started: number = performance.now();

    csvRecords(`"${'""'.repeat(200_000)}${',\n'.repeat(100_000)}`);

    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('csvRecords_keepsNoMoreFieldsOnALineThanARowMayHave', () => {
    const records: readonly (readonly string[])[] = csvRecords(`a\n${','.repeat(100_000)}\n`);

    expect(records[1]).toHaveLength(MAX_DATA_COLUMNS);
  });

  it('dataFormatOf_tellsJsonByItsEnding_andReadsAnythingElseAsCsv', () => {
    expect(dataFormatOf('/data/Users.JSON')).toBe('json');
    expect(dataFormatOf('users.txt')).toBe('csv');
  });
});
