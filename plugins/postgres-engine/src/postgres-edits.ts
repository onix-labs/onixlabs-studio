// How PostgreSQL edits a result's cells (protocol 1.6, #1100): which results can be edited, read from
// the catalogue by the table and column numbers the server sends with each result column, and how an
// edit's names, placeholders and values are written for it.
import { EditValue, ResultEditable } from '../../protocol/database/protocol';
import { EditDialect } from '../../protocol/database/edits';
import { quoteIdentifier, text } from '../../protocol/database/engine';

/**
 * How PostgreSQL writes an edit's names and placeholders: double-quoted identifiers, and `$n`
 * parameters, whose types the server infers from the columns they are compared with or assigned to.
 */
export const POSTGRES_DIALECT: EditDialect = {
  quote: quoteIdentifier,
  placeholder: (index: number): string => `$${index}`,
};

/**
 * Reads what an edit needs to know of one table, by its oid: its schema, name and kind, its primary
 * key's column numbers in the key's order, every live column's name by number, and its persistence.
 */
export const EDITABLE_TABLE_SQL: string = `
  select n.nspname, c.relname, c.relkind::text,
         coalesce((select json_agg(k.attnum order by k.ord)
                     from pg_constraint p
                     cross join unnest(p.conkey) with ordinality as k(attnum, ord)
                    where p.conrelid = c.oid and p.contype = 'p'), '[]'::json),
         coalesce((select json_object_agg(a.attnum, a.attname)
                     from pg_attribute a
                    where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '{}'::json),
         c.relpersistence::text
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.oid = $1`;

/**
 * The relation kinds whose rows an UPDATE changes directly: an ordinary table, and a partitioned one.
 */
const TABLE_KINDS: ReadonlySet<string> = new Set<string>(['r', 'p']);

/**
 * The part of a result column the server describes that an edit needs: the table it was read from (0
 * for none) and its column number there.
 */
export interface TracedField {
  readonly tableID: number;
  readonly columnID: number;
}

/**
 * Gets the one table a result's columns were read from, when there is exactly one.
 * @param fields The result's columns.
 * @returns Returns the table's oid, or undefined for a result that reads no table or several.
 */
export function singleTable(fields: readonly TracedField[]): number | undefined {
  const tables: ReadonlySet<number> = new Set<number>(
    fields
      .map((field: TracedField): number => field.tableID)
      .filter((id: number): boolean => id > 0),
  );
  return tables.size === 1 ? [...tables][0] : undefined;
}

/**
 * Counts the reads of a table in a plan (`EXPLAIN (FORMAT JSON)`): each step that names a relation.
 * The server traces each result column to a table but not to which use of it, so in a self-join a key
 * from one copy and a value from the other look like one row; a plan that reads one table once rules
 * that out.
 * @param plan The plan document, or any step of it.
 * @returns Returns how many steps read a relation.
 */
export function relationReads(plan: unknown): number {
  if (Array.isArray(plan)) {
    return plan.reduce((sum: number, each: unknown): number => sum + relationReads(each), 0);
  }
  if (typeof plan !== 'object' || plan === null) {
    return 0;
  }
  const step: Record<string, unknown> = plan as Record<string, unknown>;
  return (
    (typeof step['Relation Name'] === 'string' ? 1 : 0) +
    relationReads(step['Plan']) +
    relationReads(step['Plans'])
  );
}

/**
 * Works out where a result's rows can be changed, from the catalogue's row for the one table its
 * columns were read from ({@link EDITABLE_TABLE_SQL}). The table must be one an UPDATE changes, and
 * the result must hold every column of its primary key. A column read twice is changed through its
 * first copy only.
 * @param fields The result's columns.
 * @param row The catalogue's row for their table.
 * @returns Returns where the rows can be changed, or undefined when they cannot.
 */
export function editableFromCatalogue(
  fields: readonly TracedField[],
  row: readonly unknown[] | undefined,
): ResultEditable | undefined {
  const table: number | undefined = singleTable(fields);
  // A temporary table (persistence `t`) belongs to the user's own connection, which an edit does not
  // run on; it is refused here as well as by the probe, which cannot see it either.
  if (
    row === undefined ||
    table === undefined ||
    !TABLE_KINDS.has(text(row[2])) ||
    text(row[5]) === 't'
  ) {
    return undefined;
  }
  const primary: readonly number[] = Array.isArray(row[3]) ? row[3].map(Number) : [];
  const names: Readonly<Record<string, unknown>> =
    typeof row[4] === 'object' && row[4] !== null ? (row[4] as Record<string, unknown>) : {};
  const seen: Set<number> = new Set<number>();
  const columns: readonly (string | null)[] = fields.map((field: TracedField): string | null => {
    const name: unknown = names[String(field.columnID)];
    if (field.tableID !== table || typeof name !== 'string' || seen.has(field.columnID)) {
      return null;
    }
    seen.add(field.columnID);
    return name;
  });
  const key: readonly number[] = primary.map((attnum: number): number =>
    fields.findIndex(
      (field: TracedField, index: number): boolean =>
        field.tableID === table && field.columnID === attnum && columns[index] !== null,
    ),
  );
  if (primary.length === 0 || key.some((index: number): boolean => index < 0)) {
    return undefined;
  }
  // An ordinary table may have children inheriting from it, whose rows can share a key; a partitioned
  // table's rows are its partitions', so it takes no ONLY.
  const only: boolean = text(row[2]) === 'r';
  return {
    table: { schema: text(row[0]), name: text(row[1]), ...(only ? { only } : {}) },
    columns,
    key,
  };
}

/**
 * Converts an edit's value into what `pg` sends: a big integer, date or time as the text it was read
 * as, which the server reads with the column's own type, so no digit or microsecond is lost.
 * @param value The value.
 * @returns Returns the value to send.
 */
export function postgresBinding(value: EditValue): null | boolean | number | string {
  return value === null || typeof value !== 'object' ? value : value.value;
}
