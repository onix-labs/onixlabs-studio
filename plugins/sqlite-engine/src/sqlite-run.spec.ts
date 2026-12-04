/**
 * The plugin runs under plain Node, and so does this spec: under the default DOM environment a blob
 * `node:sqlite` returns is Node's `Uint8Array`, not the DOM realm's, and `instanceof` would refuse it.
 * @vitest-environment node
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EngineExecution, MAX_RESULT_ROWS } from '../../protocol/database/engine';
import { readsOneTable, runScript, toValue } from './sqlite-run';

describe('runScript', (): void => {
  let database: DatabaseSync;

  beforeEach((): void => {
    database = new DatabaseSync(':memory:');
  });

  afterEach((): void => {
    database.close();
  });

  it('turnsARowReturningStatementIntoAResultSet_withItsColumnsAndLine', (): void => {
    const execution: EngineExecution = runScript(
      database,
      "select 1 as one, 'two' as two, null as three",
      1,
    );

    expect(execution.failed).toBe(false);
    expect(execution.cancelled).toBe(false);
    expect(execution.resultSets).toHaveLength(1);
    expect(execution.resultSets[0].columns.map((c: { name: string }): string => c.name)).toEqual([
      'one',
      'two',
      'three',
    ]);
    expect(execution.resultSets[0].rows).toEqual([[1, 'two', null]]);
    expect(execution.resultSets[0].line).toBe(1);
    expect(execution.messages).toEqual([{ severity: 'info', text: '1 row returned', line: 1 }]);
  });

  it('reportsRowCountsForStatementsThatReturnNoRows', (): void => {
    const execution: EngineExecution = runScript(
      database,
      "create table t (id integer primary key, name text);\ninsert into t (name) values ('a'), ('b');\ndelete from t where id = 1;",
      1,
    );

    expect(execution.failed).toBe(false);
    expect(execution.resultSets).toEqual([]);
    expect(execution.messages).toEqual([
      { severity: 'info', text: '0 rows affected', line: 1 },
      { severity: 'info', text: '2 rows affected', line: 2 },
      { severity: 'info', text: '1 row affected', line: 3 },
    ]);
  });

  it('takesTheDeclaredColumnTypeFromATable', (): void => {
    database.exec("create table t (id integer, label text); insert into t values (7, 'x');");

    const execution: EngineExecution = runScript(database, 'select id, label, 1 + 1 from t', 1);

    expect(execution.resultSets[0].columns).toEqual([
      { name: 'id', type: 'INTEGER' },
      { name: 'label', type: 'TEXT' },
      { name: '1 + 1', type: undefined },
    ]);
    expect(execution.resultSets[0].rows).toEqual([[7, 'x', 2]]);
  });

  it('stopsAtTheFirstError_reportingItOnItsStatementsLine_inTheDocumentsTerms', (): void => {
    const execution: EngineExecution = runScript(
      database,
      'select 1;\nselect * from missing;\nselect 3;',
      10,
    );

    expect(execution.failed).toBe(true);
    // The first statement ran; the third never did.
    expect(execution.resultSets).toHaveLength(1);
    expect(execution.resultSets[0].line).toBe(10);
    const error: { severity: string; text: string; line?: number } | undefined =
      execution.messages.at(-1);
    expect(error?.severity).toBe('error');
    expect(error?.line).toBe(11);
    expect(error?.text).toContain('missing');
    expect(execution.messages).toHaveLength(2);
  });

  it('carriesOnPastAnError_whenAsked', (): void => {
    const execution: EngineExecution = runScript(database, 'select nope;\nselect 2 as two;', 1, {
      continueOnError: true,
    });

    expect(execution.failed).toBe(true);
    expect(execution.resultSets).toHaveLength(1);
  });

  it('keepsTheRowsAsked', (): void => {
    const execution: EngineExecution = runScript(
      database,
      'with recursive n(i) as (select 1 union all select i + 1 from n where i < 5) select i from n',
      1,
      { maxRows: 2 },
    );

    expect(execution.resultSets[0].rows).toHaveLength(2);
    expect(execution.messages[0].severity).toBe('warning');
  });

  it('leavesAManualTransactionOpen_untilItIsEnded', (): void => {
    database.exec('create table t (a)');

    const first: EngineExecution = runScript(database, 'insert into t values (1)', 1, {
      manualTransaction: true,
    });
    expect(first.transactionOpen).toBe(true);
    runScript(database, 'rollback', 1);

    expect(database.prepare('select count(*) as c from t').get()?.['c']).toBe(0);
  });

  it('saysNothingAboutTransactions_outsideManualRuns', (): void => {
    expect(runScript(database, 'select 1', 1).transactionOpen).toBeUndefined();
  });

  it('runsNothingForAnEmptyScript', (): void => {
    expect(runScript(database, '  -- nothing\n', 1)).toEqual({
      resultSets: [],
      messages: [],
      failed: false,
      cancelled: false,
    });
  });

  it('keepsBigIntegersExact_andShowsBlobsAsSizeAndPreview', (): void => {
    const execution: EngineExecution = runScript(
      database,
      "select 9007199254740993 as big, 42 as small, x'00ff10' as blob, 1.5 as real",
      1,
    );

    expect(execution.resultSets[0].rows).toEqual([
      [
        { type: 'bigint', value: '9007199254740993' },
        42,
        { type: 'bytes', size: 3, preview: '00ff10' },
        1.5,
      ],
    ]);
  });

  it('truncatesAResultBeyondTheRowCeiling_withAWarning', (): void => {
    const total: number = MAX_RESULT_ROWS + 5;
    const execution: EngineExecution = runScript(
      database,
      `with recursive n(i) as (select 1 union all select i + 1 from n where i < ${total}) select i from n`,
      1,
    );

    expect(execution.failed).toBe(false);
    expect(execution.resultSets[0].rows).toHaveLength(MAX_RESULT_ROWS);
    expect(execution.messages).toEqual([
      {
        severity: 'warning',
        text: `${total} rows returned; the first ${MAX_RESULT_ROWS} are kept`,
        line: 1,
      },
    ]);
  });
});

describe('runScript column keys', (): void => {
  let database: DatabaseSync;

  beforeEach((): void => {
    database = new DatabaseSync(':memory:');
    database.exec(`
      create table parent (id integer primary key, email text unique);
      create table child (a int, b int, c text, d int references parent (id),
                          primary key (a, b), unique (c));
      create unique index child_d on child (d);
    `);
  });

  afterEach((): void => {
    database.close();
  });

  /**
   * Runs a query and reads its columns' keys.
   * @param sql The query.
   * @returns Returns each column's keys, by name.
   */
  function keysOf(sql: string): Record<string, unknown> {
    const execution: EngineExecution = runScript(database, sql, 1);
    return Object.fromEntries(
      execution.resultSets[0].columns.map((column) => [column.name, column.keys ?? []]),
    );
  }

  it('marksEachColumnOfACompositePrimaryKey_andNamesUnnamedKeysByWhatTheyCover', (): void => {
    expect(keysOf('select a, b, c, d, a + 1 as e from child')).toEqual({
      a: [{ kind: 'primary', name: 'PRIMARY KEY' }],
      b: [{ kind: 'primary', name: 'PRIMARY KEY' }],
      c: [{ kind: 'unique', name: 'UNIQUE (c)' }],
      // In two keys: a unique index of its own, and a reference to the parent's primary key.
      d: [
        { kind: 'unique', name: 'child_d' },
        { kind: 'foreign', name: 'REFERENCES parent (id)' },
      ],
      // An expression comes from no table column, so is in no key.
      e: [],
    });
  });

  it('tracesAnAliasedColumnBackToItsTable', (): void => {
    expect(keysOf('select id as identifier, email from parent')).toEqual({
      identifier: [{ kind: 'primary', name: 'PRIMARY KEY' }],
      email: [{ kind: 'unique', name: 'UNIQUE (email)' }],
    });
  });

  /**
   * Runs a query on a writable database and reads where its rows can be changed.
   * @param sql The query.
   * @returns Returns the result's editable target, or undefined.
   */
  function editableOf(sql: string): unknown {
    return runScript(database, sql, 1, undefined, true).resultSets[0].editable;
  }

  it('saysWhereAResultCanBeEdited_withACompositeKeyInItsOwnOrder', (): void => {
    expect(editableOf('select c, b, a + 1 as e, a from child')).toEqual({
      table: { schema: 'main', name: 'child' },
      columns: ['c', 'b', null, 'a'],
      key: [3, 1],
    });
  });

  it('leavesAResultReadOnly_withoutItsWholeKey', (): void => {
    expect(editableOf('select a, c from child')).toBeUndefined();
  });

  it('leavesAResultReadOnly_whenItReadsMoreThanOneTable', (): void => {
    expect(
      editableOf('select child.a, child.b, child.c from child join parent on parent.id = child.d'),
    ).toBeUndefined();
    expect(
      editableOf('select id, email from parent union all select id, email from parent'),
    ).toBeUndefined();
  });

  it('leavesATemporaryTablesResultReadOnly', (): void => {
    // The plugin's own connection, which saves edits, cannot see this connection's temp tables.
    database.exec('create temp table scratch (id integer primary key, note text)');

    expect(editableOf('select id, note from scratch')).toBeUndefined();
  });

  it('leavesAResultReadInsideAnOpenTransactionReadOnly', (): void => {
    const execution: EngineExecution = runScript(
      database,
      'select id, email from parent',
      1,
      { manualTransaction: true },
      true,
    );
    database.exec('rollback');

    expect(execution.resultSets[0].editable).toBeUndefined();
  });

  it('leavesAResultReadOnly_whenTheDatabaseCannotBeWritten', (): void => {
    expect(runScript(database, 'select id from parent', 1).resultSets[0].editable).toBeUndefined();
  });
});

describe('readsOneTable', (): void => {
  it('countsOneScan_andRefusesASelfJoin', (): void => {
    const database: DatabaseSync = new DatabaseSync(':memory:');
    database.exec('create table t (id integer primary key, name text)');

    const plain: boolean = readsOneTable(database, 'select * from t order by name');
    const joined: boolean = readsOneTable(database, 'select a.id, b.name from t a join t b');
    const none: boolean = readsOneTable(database, 'select 1');
    const broken: boolean = readsOneTable(database, 'select * from nowhere');
    database.close();

    expect([plain, joined, none, broken]).toEqual([true, false, false, false]);
  });
});

describe('toValue', (): void => {
  it('passesPrimitivesThrough_andConvertsBigintsAndBytes', (): void => {
    expect(toValue(null)).toBeNull();
    expect(toValue('text')).toBe('text');
    expect(toValue(2.5)).toBe(2.5);
    expect(toValue(BigInt(12))).toBe(12);
    expect(toValue(BigInt('-9007199254740993'))).toEqual({
      type: 'bigint',
      value: '-9007199254740993',
    });
    expect(toValue(new Uint8Array(20).fill(1))).toEqual({
      type: 'bytes',
      size: 20,
      preview: '01'.repeat(16),
    });
  });
});
