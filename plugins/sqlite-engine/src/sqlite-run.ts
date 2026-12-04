import { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import {
  DatabaseValue,
  ExecuteOptions,
  QueryMessage,
  ResultColumn,
  ResultColumnKey,
  ResultEditable,
} from '../../protocol/database/protocol';
import {
  bigintValue,
  bytesValue,
  describeError,
  EngineExecution,
  EngineResultSet,
  MAX_RESULT_ROWS,
  text,
} from '../../protocol/database/engine';
import { ScriptStatement, splitStatements } from '../../protocol/database/statements';

/**
 * Runs a script against a database statement by statement, stopping at the first error unless asked
 * to carry on: each
 * row-returning statement becomes a result set, every other one a row count, and an error a message
 * on the line its statement starts on. Synchronous, as `node:sqlite` is — callers run it outside the
 * process that must stay responsive.
 * @param database The open database.
 * @param script The text to run.
 * @param firstLine The document line the text starts on.
 * @param options How Studio wants it run.
 * @param writable Whether the database may be written, so a result read from one table with a primary
 * key says where its rows can be changed.
 * @returns Returns what the script produced.
 */
export function runScript(
  database: DatabaseSync,
  script: string,
  firstLine: number,
  options?: ExecuteOptions,
  writable: boolean = false,
): EngineExecution {
  const resultSets: EngineResultSet[] = [];
  const messages: QueryMessage[] = [];
  let failed: boolean = false;
  const manual: boolean = options?.manualTransaction === true;
  if (manual && !database.isTransaction) {
    database.exec('begin');
  }
  for (const statement of splitStatements(script, firstLine)) {
    try {
      runStatement(database, statement, {
        resultSets,
        messages,
        maxRows: options?.maxRows ?? MAX_RESULT_ROWS,
        writable,
      });
    } catch (error: unknown) {
      messages.push({ severity: 'error', text: describeError(error), line: statement.line });
      failed = true;
      if (options?.continueOnError !== true) {
        break;
      }
    }
  }
  return {
    resultSets,
    messages,
    failed,
    cancelled: false,
    ...(manual ? { transactionOpen: database.isTransaction } : {}),
  };
}

/**
 * What one statement's run records into, and how.
 */
interface StatementRun {
  /**
   * Gets the result sets being built.
   */
  readonly resultSets: EngineResultSet[];

  /**
   * Gets the messages being built.
   */
  readonly messages: QueryMessage[];

  /**
   * Gets the most rows a result set keeps.
   */
  readonly maxRows: number;

  /**
   * Gets whether the database may be written, so a result can say where its rows can be changed.
   */
  readonly writable: boolean;
}

/**
 * Runs one statement, recording its rows or its row count.
 * @param database The open database.
 * @param statement The statement.
 * @param run What to record into, and how.
 */
function runStatement(database: DatabaseSync, statement: ScriptStatement, run: StatementRun): void {
  const { resultSets, messages, maxRows } = run;
  const prepared: StatementSync = database.prepare(statement.text);
  const columns: readonly SourceColumn[] = prepared.columns();
  if (columns.length === 0) {
    const result: { changes: number | bigint } = prepared.run();
    messages.push({
      severity: 'info',
      text: `${text(result.changes)} row${Number(result.changes) === 1 ? '' : 's'} affected`,
      line: statement.line,
    });
    return;
  }
  prepared.setReadBigInts(true);
  prepared.setReturnArrays(true);
  const rows: (readonly DatabaseValue[])[] = [];
  let total: number = 0;
  for (const row of prepared.iterate() as Iterable<unknown>) {
    total += 1;
    if (rows.length < maxRows) {
      rows.push((row as readonly SQLOutputValue[]).map(toValue));
    }
  }
  const keys: TableKeys = new TableKeys(database);
  // Edits are saved on the plugin's own connection, which sees neither what this connection's open
  // transaction has not committed nor this connection's temporary tables; so a result read inside a
  // transaction stays read-only, and editableResult refuses the temp schema.
  const editable: ResultEditable | undefined =
    run.writable && !database.isTransaction && readsOneTable(database, statement.text)
      ? editableResult(columns, keys)
      : undefined;
  resultSets.push({
    columns: columns.map((column: SourceColumn): ResultColumn => {
      const own: readonly ResultColumnKey[] = keys.of(column);
      return {
        name: column.name,
        type: column.type ?? undefined,
        ...(own.length === 0 ? {} : { keys: own }),
      };
    }),
    rows,
    line: statement.line,
    ...(editable === undefined ? {} : { editable }),
  });
  messages.push({
    severity: total > rows.length ? 'warning' : 'info',
    text:
      total > rows.length
        ? `${total} rows returned; the first ${rows.length} are kept`
        : `${total} row${total === 1 ? '' : 's'} returned`,
    line: statement.line,
  });
}

/**
 * One column of a prepared statement's result, with the table column it comes from when SQLite can
 * trace one (null for an expression).
 */
export interface SourceColumn {
  readonly name: string;
  readonly type: string | null;
  readonly database: string | null;
  readonly table: string | null;
  readonly column: string | null;
}

/**
 * Determines whether a statement reads exactly one table, once, by counting the scans and searches in
 * its plan. SQLite traces each column to a table but not to which use of it, so in a self-join a key
 * from one copy and a value from the other look like one row; one read of one table rules that out.
 * Anything else — a join, a union, a statement that reads no table — leaves the result read-only.
 * `EXPLAIN QUERY PLAN` only prepares the statement, but a PRAGMA's effect is applied as it is
 * prepared, so planning one repeats an effect it has just had (an idempotent one, such as a setting).
 * @param database The open database.
 * @param sql The statement.
 * @returns Returns true when its plan reads one table once.
 */
export function readsOneTable(database: DatabaseSync, sql: string): boolean {
  try {
    const statement: StatementSync = database.prepare(`explain query plan ${sql}`);
    statement.setReturnArrays(true);
    const details: readonly string[] = (
      statement.all() as unknown as readonly (readonly unknown[])[]
    ).map((row: readonly unknown[]): string => text(row[3]));
    return (
      details.filter(
        (detail: string): boolean =>
          /^(SCAN|SEARCH) /.test(detail) && detail !== 'SCAN CONSTANT ROW',
      ).length === 1
    );
  } catch {
    return false;
  }
}

/**
 * Works out where a result's rows can be changed: every column SQLite traces to a table must trace to
 * the same table of the `main` schema, and the result must hold each column of that table's primary
 * key. A temporary table, or one in an attached database, belongs to this connection alone, and the
 * plugin's connection that saves edits cannot see it, so such a result stays read-only. A column read twice
 * is changed through its first copy only, so one row's edit can never set it to two values.
 * @param columns The result's columns, with where SQLite traced each.
 * @param keys The reader of the tables' keys.
 * @returns Returns where the rows can be changed, or undefined when they cannot.
 */
export function editableResult(
  columns: readonly SourceColumn[],
  keys: TableKeys,
): ResultEditable | undefined {
  const traced: readonly SourceColumn[] = columns.filter(
    (column: SourceColumn): boolean => column.table !== null && column.column !== null,
  );
  const first: SourceColumn | undefined = traced[0];
  if (
    first === undefined ||
    first.table === null ||
    traced.some(
      (column: SourceColumn): boolean =>
        column.table !== first.table || column.database !== first.database,
    )
  ) {
    return undefined;
  }
  const schema: string = first.database ?? 'main';
  if (schema !== 'main') {
    return undefined;
  }
  const seen: Set<string> = new Set<string>();
  const names: readonly (string | null)[] = columns.map((column: SourceColumn): string | null => {
    const name: string | null = column.table === null ? null : column.column;
    if (name === null || seen.has(name.toLowerCase())) {
      return null;
    }
    seen.add(name.toLowerCase());
    return name;
  });
  const primary: readonly string[] = keys.primaryKey(schema, first.table);
  const key: number[] = primary.map((column: string): number =>
    names.findIndex((name: string | null): boolean => name?.toLowerCase() === column.toLowerCase()),
  );
  if (primary.length === 0 || key.some((index: number): boolean => index < 0)) {
    return undefined;
  }
  return { table: { schema, name: first.table }, columns: names, key };
}

/**
 * Reads the keys of the tables a result's columns come from — the primary key, unique constraints and
 * unique indexes, and foreign keys — once per table, so the grid can mark the key columns. Best
 * effort: a table whose keys cannot be read leaves its columns unmarked.
 */
export class TableKeys {
  private readonly tables: Map<string, ReadonlyMap<string, readonly ResultColumnKey[]>> = new Map<
    string,
    ReadonlyMap<string, readonly ResultColumnKey[]>
  >();

  /**
   * Creates the reader.
   * @param database The open database.
   */
  public constructor(private readonly database: DatabaseSync) {}

  /**
   * Gets the keys a result column belongs to, the primary key first.
   * @param column The column.
   * @returns Returns its keys; none for a column SQLite cannot trace to a table.
   */
  public of(column: SourceColumn): readonly ResultColumnKey[] {
    if (column.table === null || column.column === null) {
      return [];
    }
    const schema: string = column.database ?? 'main';
    const at: string = `${schema}\u0000${column.table}`;
    let table: ReadonlyMap<string, readonly ResultColumnKey[]> | undefined = this.tables.get(at);
    if (table === undefined) {
      table = this.read(schema, column.table);
      this.tables.set(at, table);
    }
    return table.get(column.column.toLowerCase()) ?? [];
  }

  /**
   * Gets a table's primary key, in the key's own order. A table declared with none — keyed only by
   * its hidden rowid — has none here, so its rows are not editable by key.
   * @param schema The schema the table is in.
   * @param table The table.
   * @returns Returns the key's column names, or none when it has no primary key or cannot be read.
   */
  public primaryKey(schema: string, table: string): readonly string[] {
    try {
      return this.all('select name from pragma_table_info(?, ?) where pk > 0 order by pk', [
        table,
        schema,
      ]).map((row: readonly unknown[]): string => text(row[0]));
    } catch {
      return [];
    }
  }

  /**
   * Reads one table's keys.
   * @param schema The schema the table is in.
   * @param table The table.
   * @returns Returns each column's keys, by lower-cased column name.
   */
  private read(schema: string, table: string): ReadonlyMap<string, readonly ResultColumnKey[]> {
    const keys: Map<string, ResultColumnKey[]> = new Map<string, ResultColumnKey[]>();
    const add: (column: unknown, key: ResultColumnKey) => void = (
      column: unknown,
      key: ResultColumnKey,
    ): void => {
      const name: string = text(column).toLowerCase();
      keys.set(name, [...(keys.get(name) ?? []), key]);
    };
    try {
      for (const row of this.all('select name from pragma_table_info(?, ?) where pk > 0', [
        table,
        schema,
      ])) {
        add(row[0], { kind: 'primary', name: 'PRIMARY KEY' });
      }
      // The primary key's own index (origin `pk`) is the primary key already.
      for (const index of this.all(
        `select name, origin from pragma_index_list(?, ?) where "unique" = 1 and origin <> 'pk'`,
        [table, schema],
      )) {
        const columns: readonly unknown[] = this.all(
          'select name from pragma_index_info(?, ?) where name is not null order by seqno',
          [text(index[0]), schema],
        ).map((row: readonly unknown[]): unknown => row[0]);
        // A UNIQUE constraint has no name of its own, only its index's generated one; it reads by the
        // columns it covers instead.
        const name: string =
          text(index[1]) === 'u' ? `UNIQUE (${columns.map(text).join(', ')})` : text(index[0]);
        for (const column of columns) {
          add(column, { kind: 'unique', name });
        }
      }
      const references: Map<string, { table: string; from: string[]; to: string[] }> = new Map<
        string,
        { table: string; from: string[]; to: string[] }
      >();
      for (const row of this.all(
        'select id, "table", "from", "to" from pragma_foreign_key_list(?, ?) order by id, seq',
        [table, schema],
      )) {
        const reference: { table: string; from: string[]; to: string[] } = references.get(
          text(row[0]),
        ) ?? { table: text(row[1]), from: [], to: [] };
        reference.from.push(text(row[2]));
        // A reference to the other table's primary key names no columns.
        if (row[3] !== null) {
          reference.to.push(text(row[3]));
        }
        references.set(text(row[0]), reference);
      }
      for (const reference of references.values()) {
        const target: string =
          reference.to.length === 0
            ? reference.table
            : `${reference.table} (${reference.to.join(', ')})`;
        for (const column of reference.from) {
          add(column, { kind: 'foreign', name: `REFERENCES ${target}` });
        }
      }
    } catch {
      return new Map<string, readonly ResultColumnKey[]>();
    }
    return keys;
  }

  /**
   * Runs a pragma query.
   * @param sql The query.
   * @param parameters Its parameters.
   * @returns Returns its rows, as arrays.
   */
  private all(sql: string, parameters: readonly string[]): readonly (readonly unknown[])[] {
    const statement: StatementSync = this.database.prepare(sql);
    statement.setReturnArrays(true);
    return statement.all(...parameters) as unknown as readonly (readonly unknown[])[];
  }
}

/**
 * Converts a `node:sqlite` value into a typed cell.
 * @param value The value SQLite returned.
 * @returns Returns the typed cell.
 */
export function toValue(value: SQLOutputValue): DatabaseValue {
  if (typeof value === 'bigint') {
    return bigintValue(value);
  }
  if (value instanceof Uint8Array) {
    return bytesValue(value);
  }
  return value;
}
