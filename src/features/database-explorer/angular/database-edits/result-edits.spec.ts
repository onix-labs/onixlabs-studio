import { describe, expect, it } from 'vitest';
import { DatabaseValue, ResultEditable, ResultSet } from '@shared/api/database-engine-protocol';
import {
  canEditCell,
  cellEditText,
  cellKey,
  editTarget,
  parameterKind,
  parameterText,
  parseCellText,
  PendingCell,
  PendingCells,
  pendingUpdates,
  PendingUpdates,
  sameValue,
  savedRows,
} from './result-edits';

/**
 * A result read from `main.customers`, keyed by `id`, with a computed column and a blob.
 */
const SET: ResultSet = {
  id: 'set-1',
  columns: [{ name: 'id' }, { name: 'name' }, { name: 'size' }, { name: 'photo' }],
  rows: [
    [1, 'Ada', 3, { type: 'bytes', size: 4, preview: '00ff00ff' }],
    [2, 'Grace', 5, null],
    [{ type: 'bytes', size: 1, preview: '00' }, 'Odd', 3, null],
  ],
  totalRows: 3,
  line: 1,
  editable: {
    table: { schema: 'main', name: 'customers' },
    columns: ['id', 'name', null, 'photo'],
    key: [0],
  },
};

/**
 * The result's editable target.
 */
const TARGET: ResultEditable = SET.editable!;

/**
 * Builds pending changes.
 * @param cells The changes.
 * @returns Returns them, keyed.
 */
function pending(...cells: readonly PendingCell[]): PendingCells {
  return new Map<string, PendingCell>(
    cells.map((cell: PendingCell): [string, PendingCell] => [cellKey(cell.row, cell.column), cell]),
  );
}

describe('editTarget', (): void => {
  it('takesTheEnginesTarget_whenTheEngineCanEdit', (): void => {
    expect(editTarget(SET, true)).toBe(TARGET);
  });

  it('leavesTheResultReadOnly_forAnEngineThatCannotEdit', (): void => {
    expect(editTarget(SET, false)).toBeUndefined();
    expect(editTarget({ ...SET, editable: undefined }, true)).toBeUndefined();
    expect(editTarget(undefined, true)).toBeUndefined();
  });

  it('leavesTheResultReadOnly_whenTheTargetDoesNotHoldTogether', (): void => {
    const columns: ResultSet = { ...SET, editable: { ...TARGET, columns: ['id', 'name'] } };
    const unnamedKey: ResultSet = { ...SET, editable: { ...TARGET, key: [2] } };
    const outOfRange: ResultSet = { ...SET, editable: { ...TARGET, key: [9] } };
    const noKey: ResultSet = { ...SET, editable: { ...TARGET, key: [] } };

    expect([columns, unnamedKey, outOfRange, noKey].map((set) => editTarget(set, true))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe('canEditCell', (): void => {
  it('allowsATableColumnsScalarValue', (): void => {
    expect(canEditCell(SET, TARGET, 0, 1)).toBe(true);
    expect(canEditCell(SET, TARGET, 1, 3)).toBe(true);
  });

  it('refusesAComputedColumn_aBlob_aRowWhoseKeyCannotBeMatched_andAMissingRow', (): void => {
    expect(canEditCell(SET, TARGET, 0, 2)).toBe(false);
    expect(canEditCell(SET, TARGET, 0, 3)).toBe(false);
    expect(canEditCell(SET, TARGET, 2, 1)).toBe(false);
    expect(canEditCell(SET, TARGET, 9, 1)).toBe(false);
  });
});

describe('parseCellText', (): void => {
  it('keepsANumberANumber_whenItReadsAsOne', (): void => {
    expect(parseCellText(' 42 ', 7)).toBe(42);
    expect(parseCellText('-1.5e3', 7)).toBe(-1500);
    expect(parseCellText('forty', 7)).toBe('forty');
  });

  it('keepsAWholeNumberBeyondADoubleExact', (): void => {
    expect(parseCellText('9007199254740993', 7)).toEqual({
      type: 'bigint',
      value: '9007199254740993',
    });
    expect(parseCellText('12', { type: 'bigint', value: '9007199254740993' })).toBe(12);
  });

  it('readsTrueAndFalse_forABoolean', (): void => {
    expect(parseCellText('TRUE', false)).toBe(true);
    expect(parseCellText('false', true)).toBe(false);
    expect(parseCellText('yes', true)).toBe('yes');
  });

  it('keepsADateOrTimeADateOrTime_asTyped', (): void => {
    expect(parseCellText('2026-12-04 01:00', { type: 'temporal', value: '2026-01-01' })).toEqual({
      type: 'temporal',
      value: '2026-12-04 01:00',
    });
  });

  it('writesTextAsTyped_spacesAndAll', (): void => {
    expect(parseCellText('  Ada  ', 'Ada')).toBe('  Ada  ');
    expect(parseCellText('42', null)).toBe('42');
  });
});

describe('cellEditText', (): void => {
  it('startsFromTheValueAsItWouldBeTyped', (): void => {
    const values: readonly DatabaseValue[] = [
      null,
      'Ada',
      4.5,
      true,
      { type: 'bigint', value: '9007199254740993' },
      { type: 'temporal', value: '2026-12-04' },
    ];

    expect(values.map(cellEditText)).toEqual([
      '',
      'Ada',
      '4.5',
      'true',
      '9007199254740993',
      '2026-12-04',
    ]);
  });
});

describe('sameValue', (): void => {
  it('comparesScalarsAndTypedValues', (): void => {
    expect(sameValue('Ada', 'Ada')).toBe(true);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue(1, '1')).toBe(false);
    expect(sameValue({ type: 'bigint', value: '9' }, { type: 'bigint', value: '9' })).toBe(true);
    expect(sameValue({ type: 'temporal', value: '9' }, { type: 'bigint', value: '9' })).toBe(false);
    expect(sameValue({ type: 'bigint', value: '9' }, null)).toBe(false);
  });
});

describe('pendingUpdates', (): void => {
  it('makesOneUpdatePerRow_inRowOrder_keyedAsTheQueryReadIt', (): void => {
    const updates: PendingUpdates = pendingUpdates(
      SET,
      TARGET,
      pending(
        { row: 1, column: 1, value: 'Grace H.' },
        { row: 0, column: 3, value: null },
        { row: 0, column: 1, value: 'Ada L.' },
      ),
    );

    expect(updates).toEqual({
      rows: [0, 1],
      updates: [
        {
          key: [{ column: 'id', value: 1 }],
          values: [
            { column: 'name', value: 'Ada L.' },
            { column: 'photo', value: null },
          ],
        },
        {
          key: [{ column: 'id', value: 2 }],
          values: [{ column: 'name', value: 'Grace H.' }],
        },
      ],
    });
  });

  it('matchesAnEditedKeyByItsOldValue', (): void => {
    const updates: PendingUpdates = pendingUpdates(
      SET,
      TARGET,
      pending({ row: 1, column: 0, value: 20 }),
    );

    expect(updates.updates).toEqual([
      { key: [{ column: 'id', value: 2 }], values: [{ column: 'id', value: 20 }] },
    ]);
  });
});

describe('savedRows', (): void => {
  it('givesEachChangedRowItsNewValues', (): void => {
    const rows: ReadonlyMap<number, readonly DatabaseValue[]> = savedRows(
      SET,
      pending({ row: 1, column: 1, value: 'Grace H.' }, { row: 1, column: 0, value: 20 }),
    );

    expect([...rows]).toEqual([[1, [20, 'Grace H.', 5, null]]]);
  });
});

describe('parameterText and parameterKind', (): void => {
  it('writesEachValueAsThePreviewShowsIt', (): void => {
    expect(parameterText("O'Brien")).toBe("'O''Brien'");
    expect(parameterText(null)).toBe('NULL');
    expect(parameterText(4.5)).toBe('4.5');
    expect(parameterText(false)).toBe('false');
    expect(parameterText({ type: 'bigint', value: '9007199254740993' })).toBe('9007199254740993');
    expect(parameterText({ type: 'temporal', value: '2026-12-04' })).toBe("'2026-12-04'");
  });

  it('namesEachKind', (): void => {
    expect(
      [
        null,
        'a',
        1,
        true,
        { type: 'bigint', value: '1' } as const,
        { type: 'temporal', value: 'x' } as const,
      ].map(parameterKind),
    ).toEqual(['null', 'text', 'number', 'boolean', 'integer', 'date']);
  });
});
