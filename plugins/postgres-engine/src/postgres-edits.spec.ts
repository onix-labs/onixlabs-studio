import { describe, expect, it } from 'vitest';
import { ResultEditable } from '../../protocol/database/protocol';
import {
  editableFromCatalogue,
  postgresBinding,
  relationReads,
  singleTable,
  TracedField,
} from './postgres-edits';

/**
 * The catalogue's row for `public.lines`, keyed by (order_id, line), with a third column `sku`.
 */
const LINES: readonly unknown[] = [
  'public',
  'lines',
  'r',
  [1, 2],
  { '1': 'order_id', '2': 'line', '3': 'sku' },
];

describe('singleTable', (): void => {
  it('findsTheOneTable_ignoringComputedColumns', (): void => {
    expect(
      singleTable([
        { tableID: 700, columnID: 1 },
        { tableID: 0, columnID: 0 },
        { tableID: 700, columnID: 3 },
      ]),
    ).toBe(700);
  });

  it('findsNone_forNoTableOrSeveral', (): void => {
    expect(singleTable([{ tableID: 0, columnID: 0 }])).toBeUndefined();
    expect(
      singleTable([
        { tableID: 700, columnID: 1 },
        { tableID: 701, columnID: 1 },
      ]),
    ).toBeUndefined();
  });
});

describe('relationReads', (): void => {
  it('countsEveryStepThatReadsARelation', (): void => {
    const plan: unknown = [
      {
        Plan: {
          'Node Type': 'Hash Join',
          Plans: [
            { 'Node Type': 'Seq Scan', 'Relation Name': 'lines' },
            {
              'Node Type': 'Hash',
              Plans: [{ 'Node Type': 'Index Scan', 'Relation Name': 'lines' }],
            },
          ],
        },
      },
    ];

    expect(relationReads(plan)).toBe(2);
  });

  it('countsOne_forAPlainScan_andNone_forNoTable', (): void => {
    expect(relationReads([{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 't' } }])).toBe(1);
    expect(relationReads([{ Plan: { 'Node Type': 'Result' } }])).toBe(0);
    expect(relationReads(undefined)).toBe(0);
  });
});

describe('editableFromCatalogue', (): void => {
  it('mapsEachColumnToItsTableColumn_andFindsTheKey', (): void => {
    const fields: readonly TracedField[] = [
      { tableID: 700, columnID: 3 },
      { tableID: 700, columnID: 2 },
      { tableID: 0, columnID: 0 },
      { tableID: 700, columnID: 1 },
    ];

    const editable: ResultEditable | undefined = editableFromCatalogue(fields, LINES);

    expect(editable).toEqual({
      table: { schema: 'public', name: 'lines', only: true },
      columns: ['sku', 'line', null, 'order_id'],
      key: [3, 1],
    });
  });

  it('changesAColumnReadTwiceThroughItsFirstCopyOnly', (): void => {
    const fields: readonly TracedField[] = [
      { tableID: 700, columnID: 1 },
      { tableID: 700, columnID: 2 },
      { tableID: 700, columnID: 1 },
    ];

    expect(editableFromCatalogue(fields, LINES)?.columns).toEqual(['order_id', 'line', null]);
  });

  it('leavesTheResultReadOnly_withoutTheWholeKey', (): void => {
    const fields: readonly TracedField[] = [
      { tableID: 700, columnID: 1 },
      { tableID: 700, columnID: 3 },
    ];

    expect(editableFromCatalogue(fields, LINES)).toBeUndefined();
  });

  it('leavesTheResultReadOnly_forATableWithNoKey_orNotATable', (): void => {
    const fields: readonly TracedField[] = [{ tableID: 700, columnID: 1 }];

    expect(
      editableFromCatalogue(fields, ['public', 'log', 'r', [], { '1': 'id' }]),
    ).toBeUndefined();
    expect(editableFromCatalogue(fields, ['public', 'v', 'v', [1], { '1': 'id' }])).toBeUndefined();
    expect(editableFromCatalogue(fields, undefined)).toBeUndefined();
  });

  it('refusesATemporaryTable', (): void => {
    const fields: readonly TracedField[] = [{ tableID: 700, columnID: 1 }];

    expect(
      editableFromCatalogue(fields, ['pg_temp_3', 'scratch', 'r', [1], { '1': 'id' }, 't']),
    ).toBeUndefined();
    expect(
      editableFromCatalogue(fields, ['public', 'kept', 'r', [1], { '1': 'id' }, 'p']),
    ).toBeDefined();
  });

  it('acceptsAPartitionedTable', (): void => {
    const fields: readonly TracedField[] = [{ tableID: 700, columnID: 1 }];

    expect(
      editableFromCatalogue(fields, ['sales', 'orders', 'p', [1], { '1': 'id' }])?.table,
    ).toEqual({ schema: 'sales', name: 'orders' });
  });
});

describe('postgresBinding', (): void => {
  it('sendsScalarsAsTheyAre_andTypedValuesAsTheirText', (): void => {
    expect(
      [null, true, 4.5, 'text'].map((value: null | boolean | number | string) =>
        postgresBinding(value),
      ),
    ).toEqual([null, true, 4.5, 'text']);
    expect(postgresBinding({ type: 'bigint', value: '9007199254740993' })).toBe('9007199254740993');
    expect(postgresBinding({ type: 'temporal', value: '2026-12-04 01:00:00.123456+00' })).toBe(
      '2026-12-04 01:00:00.123456+00',
    );
  });
});
