// Cell edits, as every engine that declares `edit` writes and runs them (protocol 1.6, #1100).
//
// Studio sends structured changes, never SQL: a table, and for each row its primary key as it was read
// and the new values of the cells that change. The engine writes one UPDATE per row in its own dialect,
// every value a placeholder, and the same builder answers a preview and an apply, so what Studio shows
// before Apply is exactly what runs.
import {
  EditColumnValue,
  EditOutcome,
  EditParameter,
  EditStatement,
  EditTable,
  RowUpdate,
} from './protocol';
import { describeError } from './engine';

/**
 * How an engine writes names and placeholders.
 */
export interface EditDialect {
  /**
   * Quotes an identifier, so any name — a keyword, a space, a quote — reads as that name.
   * @param name The identifier.
   * @returns Returns it quoted.
   */
  quote(name: string): string;

  /**
   * Writes the placeholder of a statement's parameter.
   * @param index The parameter's position in its statement, from 1.
   * @returns Returns the placeholder (`$1`, `?1`, `@p1`).
   */
  placeholder(index: number): string;
}

/**
 * Writes the UPDATE of each row update: its new values in the SET, its key in the WHERE, and `ONLY`
 * before a table whose own rows alone are to change. A key value
 * that is NULL is matched with `IS NULL`, since `= NULL` matches nothing; every other value is a
 * parameter.
 * @param dialect How the engine writes names and placeholders.
 * @param table The table.
 * @param updates The row updates.
 * @returns Returns one statement per update, in order.
 */
export function updateStatements(
  dialect: EditDialect,
  table: EditTable,
  updates: readonly RowUpdate[],
): readonly EditStatement[] {
  const name: string =
    table.schema === undefined
      ? dialect.quote(table.name)
      : `${dialect.quote(table.schema)}.${dialect.quote(table.name)}`;
  // ONLY keeps an UPDATE to the table's own rows, never an inheriting table's with the same key.
  const target: string = table.only === true ? `ONLY ${name}` : name;
  return updates.map((update: RowUpdate): EditStatement => {
    const parameters: EditParameter[] = [];
    const bind: (each: EditColumnValue) => string = (each: EditColumnValue): string => {
      const name: string = dialect.placeholder(parameters.length + 1);
      parameters.push({ name, value: each.value });
      return name;
    };
    const set: string = update.values
      .map((each: EditColumnValue): string => `${dialect.quote(each.column)} = ${bind(each)}`)
      .join(', ');
    const where: string = update.key
      .map((each: EditColumnValue): string =>
        each.value === null
          ? `${dialect.quote(each.column)} IS NULL`
          : `${dialect.quote(each.column)} = ${bind(each)}`,
      )
      .join(' AND ');
    return { text: `UPDATE ${target} SET ${set} WHERE ${where}`, parameters };
  });
}

/**
 * One transaction an engine runs an edit's statements in.
 */
export interface EditTransaction {
  /**
   * Begins it.
   */
  begin(): Promise<void>;

  /**
   * Runs one statement in it.
   * @param statement The statement.
   * @returns Returns a promise resolving how many rows it changed.
   */
  run(statement: EditStatement): Promise<number>;

  /**
   * Commits it.
   */
  commit(): Promise<void>;

  /**
   * Rolls it back.
   */
  rollback(): Promise<void>;
}

/**
 * Runs an edit's statements in one transaction and commits only when every one changed exactly one
 * row. A statement that changed none means the row's key is no longer there — it was changed or
 * deleted since the query read it — and one that changed several means the key did not pick out one
 * row; either way, as on an error, the transaction is rolled back so nothing is half done.
 * @param statements The statements.
 * @param transaction The transaction to run them in.
 * @returns Returns a promise resolving what the edit came to; it never rejects.
 */
export async function applyStatements(
  statements: readonly EditStatement[],
  transaction: EditTransaction,
): Promise<EditOutcome> {
  try {
    await transaction.begin();
  } catch (error: unknown) {
    return { statements, applied: false, failed: true, message: describeError(error) };
  }
  for (let index: number = 0; index < statements.length; index += 1) {
    let affected: number;
    try {
      affected = await transaction.run(statements[index]);
    } catch (error: unknown) {
      await transaction.rollback().catch((): void => undefined);
      return {
        statements,
        applied: false,
        failed: true,
        message: describeError(error),
        failedUpdate: index,
      };
    }
    if (affected !== 1) {
      await transaction.rollback().catch((): void => undefined);
      return {
        statements,
        applied: false,
        failed: true,
        message:
          affected === 0
            ? 'No row has this key any more: it was changed or deleted after the query ran.'
            : `This key matched ${affected} rows, not one.`,
        failedUpdate: index,
        affectedRows: affected,
      };
    }
  }
  try {
    await transaction.commit();
  } catch (error: unknown) {
    await transaction.rollback().catch((): void => undefined);
    return { statements, applied: false, failed: true, message: describeError(error) };
  }
  return { statements, applied: true, failed: false };
}
