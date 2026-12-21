import { describe, expect, it } from 'vitest';
import { EditOutcome, EditStatement, parseEditRequest } from './protocol';
import { applyStatements, EditDialect, EditTransaction, updateStatements } from './edits';
import { quoteIdentifier } from './engine';

/**
 * A dialect with double-quoted names and `$n` placeholders, as PostgreSQL writes them.
 */
const DOLLAR: EditDialect = {
  quote: quoteIdentifier,
  placeholder: (index: number): string => `$${index}`,
};

/**
 * A dialect with bracketed names and `@pn` placeholders, as SQL Server writes them, to show the
 * builder holds no dialect of its own.
 */
const BRACKETS: EditDialect = {
  quote: (name: string): string => `[${name.replace(/]/g, ']]')}]`,
  placeholder: (index: number): string => `@p${index}`,
};

describe('updateStatements', (): void => {
  it('writesOneUpdatePerRow_withEveryValueAParameter', (): void => {
    const statements: readonly EditStatement[] = updateStatements(
      DOLLAR,
      { schema: 'public', name: 'customers' },
      [
        {
          key: [{ column: 'id', value: 7 }],
          values: [
            { column: 'name', value: "O'Brien; DROP TABLE customers" },
            { column: 'vip', value: true },
          ],
        },
      ],
    );

    expect(statements).toEqual([
      {
        text: 'UPDATE "public"."customers" SET "name" = $1, "vip" = $2 WHERE "id" = $3',
        parameters: [
          { name: '$1', value: "O'Brien; DROP TABLE customers" },
          { name: '$2', value: true },
          { name: '$3', value: 7 },
        ],
      },
    ]);
  });

  it('changesATablesOwnRowsOnly_whenAskedTo', (): void => {
    const [statement] = updateStatements(DOLLAR, { schema: 'public', name: 'parent', only: true }, [
      { key: [{ column: 'id', value: 1 }], values: [{ column: 'v', value: 'x' }] },
    ]);

    expect(statement.text).toBe('UPDATE ONLY "public"."parent" SET "v" = $1 WHERE "id" = $2');
  });

  it('quotesNamesThatAreKeywordsOrHoldQuotes', (): void => {
    const [statement] = updateStatements(DOLLAR, { name: 'or"der' }, [
      { key: [{ column: 'select', value: 1 }], values: [{ column: 'my col', value: 'x' }] },
    ]);

    expect(statement.text).toBe('UPDATE "or""der" SET "my col" = $1 WHERE "select" = $2');
  });

  it('writesTheEnginesOwnNamesAndPlaceholders', (): void => {
    const [statement] = updateStatements(BRACKETS, { schema: 'dbo', name: 'a]b' }, [
      { key: [{ column: 'id', value: 1 }], values: [{ column: 'name', value: 'x' }] },
    ]);

    expect(statement.text).toBe('UPDATE [dbo].[a]]b] SET [name] = @p1 WHERE [id] = @p2');
  });

  it('bindsANewNull_butMatchesANullKeyWithIsNull', (): void => {
    const [statement] = updateStatements(DOLLAR, { name: 'pairs' }, [
      {
        key: [
          { column: 'a', value: 1 },
          { column: 'b', value: null },
        ],
        values: [{ column: 'note', value: null }],
      },
    ]);

    expect(statement).toEqual({
      text: 'UPDATE "pairs" SET "note" = $1 WHERE "a" = $2 AND "b" IS NULL',
      parameters: [
        { name: '$1', value: null },
        { name: '$2', value: 1 },
      ],
    });
  });

  it('keepsTypedValuesAsTheyCame', (): void => {
    const [statement] = updateStatements(DOLLAR, { name: 'events' }, [
      {
        key: [{ column: 'id', value: { type: 'bigint', value: '9007199254740993' } }],
        values: [
          { column: 'at', value: { type: 'temporal', value: '2026-12-04 01:00:00.123456' } },
        ],
      },
    ]);

    expect(statement.parameters.map((parameter) => parameter.value)).toEqual([
      { type: 'temporal', value: '2026-12-04 01:00:00.123456' },
      { type: 'bigint', value: '9007199254740993' },
    ]);
  });

  it('numbersEachStatementsPlaceholdersFromOne', (): void => {
    const statements: readonly EditStatement[] = updateStatements(DOLLAR, { name: 't' }, [
      { key: [{ column: 'id', value: 1 }], values: [{ column: 'v', value: 'a' }] },
      { key: [{ column: 'id', value: 2 }], values: [{ column: 'v', value: 'b' }] },
    ]);

    expect(statements.map((statement: EditStatement): string => statement.text)).toEqual([
      'UPDATE "t" SET "v" = $1 WHERE "id" = $2',
      'UPDATE "t" SET "v" = $1 WHERE "id" = $2',
    ]);
  });
});

/**
 * A transaction that records what it was asked to do, and changes as many rows as it is told.
 */
class RecordingTransaction implements EditTransaction {
  /**
   * Gets every step it was asked to take, a statement by its text.
   */
  public readonly calls: string[] = [];

  /**
   * Creates the transaction.
   * @param changes How many rows each statement changes, or an error it throws, in order.
   * @param failing Which step fails, if any.
   */
  public constructor(
    private readonly changes: readonly (number | Error)[],
    private readonly failing: 'begin' | 'commit' | null = null,
  ) {}

  /**
   * Begins it, unless told to fail there.
   * @returns Returns a promise settling as told.
   */
  public begin(): Promise<void> {
    this.calls.push('begin');
    return this.failing === 'begin' ? Promise.reject(new Error('cannot begin')) : Promise.resolve();
  }

  /**
   * Runs a statement.
   * @param statement The statement.
   * @returns Returns a promise resolving the rows it was told it changes, or rejecting.
   */
  public run(statement: EditStatement): Promise<number> {
    const change: number | Error = this.changes[this.calls.length - 1] ?? 1;
    this.calls.push(statement.text);
    return change instanceof Error ? Promise.reject(change) : Promise.resolve(change);
  }

  /**
   * Commits it, unless told to fail there.
   * @returns Returns a promise settling as told.
   */
  public commit(): Promise<void> {
    this.calls.push('commit');
    return this.failing === 'commit'
      ? Promise.reject(new Error('deferred constraint'))
      : Promise.resolve();
  }

  /**
   * Rolls it back.
   * @returns Returns a resolved promise.
   */
  public rollback(): Promise<void> {
    this.calls.push('rollback');
    return Promise.resolve();
  }
}

/**
 * Two statements to apply.
 */
const STATEMENTS: readonly EditStatement[] = [
  { text: 'one', parameters: [] },
  { text: 'two', parameters: [] },
];

describe('applyStatements', (): void => {
  it('commits_whenEveryStatementChangesOneRow', async (): Promise<void> => {
    const transaction: RecordingTransaction = new RecordingTransaction([1, 1]);

    const outcome: EditOutcome = await applyStatements(STATEMENTS, transaction);

    expect(outcome).toEqual({ statements: STATEMENTS, applied: true, failed: false });
    expect(transaction.calls).toEqual(['begin', 'one', 'two', 'commit']);
  });

  it('rollsBackAndStops_whenARowIsGone', async (): Promise<void> => {
    const transaction: RecordingTransaction = new RecordingTransaction([0, 1]);

    const outcome: EditOutcome = await applyStatements(STATEMENTS, transaction);

    expect(outcome).toEqual(
      expect.objectContaining({ applied: false, failed: true, failedUpdate: 0, affectedRows: 0 }),
    );
    expect(transaction.calls).toEqual(['begin', 'one', 'rollback']);
  });

  it('rollsBack_whenAKeyMatchesSeveralRows', async (): Promise<void> => {
    const transaction: RecordingTransaction = new RecordingTransaction([1, 3]);

    const outcome: EditOutcome = await applyStatements(STATEMENTS, transaction);

    expect(outcome).toEqual(
      expect.objectContaining({
        failed: true,
        failedUpdate: 1,
        affectedRows: 3,
        message: 'This key matched 3 rows, not one.',
      }),
    );
    expect(transaction.calls).toEqual(['begin', 'one', 'two', 'rollback']);
  });

  it('rollsBack_onAnError_andSaysWhichUpdate', async (): Promise<void> => {
    const transaction: RecordingTransaction = new RecordingTransaction([
      1,
      new Error('value too long'),
    ]);

    const outcome: EditOutcome = await applyStatements(STATEMENTS, transaction);

    expect(outcome).toEqual({
      statements: STATEMENTS,
      applied: false,
      failed: true,
      message: 'value too long',
      failedUpdate: 1,
    });
    expect(transaction.calls).toEqual(['begin', 'one', 'two', 'rollback']);
  });

  it('runsNothing_whenTheTransactionCannotBegin', async (): Promise<void> => {
    const transaction: RecordingTransaction = new RecordingTransaction([], 'begin');

    const outcome: EditOutcome = await applyStatements(STATEMENTS, transaction);

    expect(outcome).toEqual(
      expect.objectContaining({ applied: false, failed: true, message: 'cannot begin' }),
    );
    expect(transaction.calls).toEqual(['begin']);
  });

  it('rollsBack_whenTheCommitFails', async (): Promise<void> => {
    const transaction: RecordingTransaction = new RecordingTransaction([1, 1], 'commit');

    const outcome: EditOutcome = await applyStatements(STATEMENTS, transaction);

    expect(outcome).toEqual(
      expect.objectContaining({ applied: false, failed: true, message: 'deferred constraint' }),
    );
    expect(transaction.calls).toEqual(['begin', 'one', 'two', 'commit', 'rollback']);
  });
});

describe('parseEditRequest', (): void => {
  /**
   * A request the protocol allows.
   */
  const VALID: Record<string, unknown> = {
    session: 's1',
    database: 'shop',
    table: { schema: 'public', name: 'customers' },
    updates: [{ key: [{ column: 'id', value: 1 }], values: [{ column: 'name', value: 'Ada' }] }],
    apply: true,
  };

  it('keepsARequestTheProtocolAllows', (): void => {
    expect(parseEditRequest(VALID)).toEqual(VALID);
  });

  it('dropsWhatTheProtocolDoesNotName_andAppliesOnlyWhenAskedTo', (): void => {
    expect(
      parseEditRequest({ ...VALID, apply: 'yes', table: { name: 't', extra: 1 }, sql: 'drop' }),
    ).toEqual({
      session: 's1',
      database: 'shop',
      table: { name: 't' },
      updates: VALID['updates'],
      apply: false,
    });
  });

  it('keepsOnly_andRefusesItWhenItIsNotABoolean', (): void => {
    expect(parseEditRequest({ ...VALID, table: { name: 't', only: true } })?.table).toEqual({
      name: 't',
      only: true,
    });
    expect(parseEditRequest({ ...VALID, table: { name: 't', only: 'yes' } })).toBeNull();
  });

  it('refusesAnUpdateWithNoKeyOrNoValues', (): void => {
    const noKey: unknown = {
      ...VALID,
      updates: [{ key: [], values: [{ column: 'a', value: 1 }] }],
    };
    const noValues: unknown = {
      ...VALID,
      updates: [{ key: [{ column: 'a', value: 1 }], values: [] }],
    };

    expect(parseEditRequest(noKey)).toBeNull();
    expect(parseEditRequest(noValues)).toBeNull();
  });

  it('refusesAValueAnEditCannotWrite', (): void => {
    const update: (value: unknown) => unknown = (value: unknown): unknown => ({
      ...VALID,
      updates: [{ key: [{ column: 'id', value: 1 }], values: [{ column: 'v', value }] }],
    });

    expect(parseEditRequest(update({ type: 'bytes', size: 1, preview: '00' }))).toBeNull();
    expect(parseEditRequest(update({ type: 'bigint', value: 1 }))).toBeNull();
    expect(parseEditRequest(update(Number.NaN))).toBeNull();
    expect(parseEditRequest(update(undefined))).toBeNull();
    expect(parseEditRequest(update({ type: 'temporal', value: '2026-01-01' }))).not.toBeNull();
  });

  it('refusesARequestWithNoTableOrSession', (): void => {
    expect(parseEditRequest({ ...VALID, table: { name: '' } })).toBeNull();
    expect(parseEditRequest({ ...VALID, session: 1 })).toBeNull();
    expect(parseEditRequest(null)).toBeNull();
    expect(parseEditRequest([VALID])).toBeNull();
  });
});
