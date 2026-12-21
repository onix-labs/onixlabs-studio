import {
  DatabaseValue,
  EditColumnValue,
  EditValue,
  isEditValue,
  ResultEditable,
  ResultSet,
  RowUpdate,
} from '@shared/api/database-engine-protocol';

/**
 * One cell's pending change: where it is in the result set, and the value it will be given.
 */
export interface PendingCell {
  /**
   * Gets the row's index in the result set.
   */
  readonly row: number;

  /**
   * Gets the column's index in the result set.
   */
  readonly column: number;

  /**
   * Gets the new value.
   */
  readonly value: EditValue;
}

/**
 * A result set's pending changes, keyed by {@link cellKey}.
 */
export type PendingCells = ReadonlyMap<string, PendingCell>;

/**
 * The row updates that save a set of pending changes, and the rows each one changes.
 */
export interface PendingUpdates {
  /**
   * Gets one update per changed row, in the rows' order.
   */
  readonly updates: readonly RowUpdate[];

  /**
   * Gets the index in the result set of each update's row, in the same order.
   */
  readonly rows: readonly number[];
}

/**
 * Gets the key a cell's pending change is held under.
 * @param row The row's index.
 * @param column The column's index.
 * @returns Returns the key.
 */
export function cellKey(row: number, column: number): string {
  return `${row}:${column}`;
}

/**
 * Gets where a result set's rows can be changed, when its engine can edit and what the engine said
 * holds together: a table column named for each result column, and a key of named columns. Anything
 * else leaves the result read-only rather than sending an edit Studio cannot vouch for.
 * @param set The result set.
 * @param canEdit Whether the engine declares `edit`.
 * @returns Returns where its rows can be changed, or undefined for a read-only result.
 */
export function editTarget(
  set: ResultSet | undefined,
  canEdit: boolean,
): ResultEditable | undefined {
  const editable: ResultEditable | undefined = set?.editable;
  if (
    !canEdit ||
    set === undefined ||
    editable?.columns.length !== set.columns.length ||
    editable.key.length === 0 ||
    editable.key.some((index: number): boolean => (editable.columns[index] ?? null) === null)
  ) {
    return undefined;
  }
  return editable;
}

/**
 * Determines whether a cell can be edited: its column is one of the table's, its value is one an edit
 * can write (never a binary, JSON, list or graph value, of which Studio holds only a preview), and its
 * row's key can be matched.
 * @param set The result set.
 * @param target Where its rows can be changed.
 * @param row The row's index.
 * @param column The column's index.
 * @returns Returns true when the cell can be edited.
 */
export function canEditCell(
  set: ResultSet,
  target: ResultEditable,
  row: number,
  column: number,
): boolean {
  const cells: readonly DatabaseValue[] | undefined = set.rows[row];
  return (
    cells !== undefined &&
    (target.columns[column] ?? null) !== null &&
    isEditValue(cells[column]) &&
    target.key.every((index: number): boolean => isEditValue(cells[index]))
  );
}

/**
 * Reads what was typed into a cell as the value to write, typed like the value it replaces: a number
 * stays a number, a boolean a boolean, a big integer, date or time keeps its kind; anything that does
 * not read as the old kind is written as text, and the database decides whether it fits.
 * @param text What was typed.
 * @param original The cell's value as the query read it.
 * @returns Returns the value to write.
 */
export function parseCellText(text: string, original: DatabaseValue): EditValue {
  const trimmed: string = text.trim();
  if (typeof original === 'number' || isBigint(original)) {
    if (/^[-+]?\d+$/.test(trimmed) && !Number.isSafeInteger(Number(trimmed))) {
      return { type: 'bigint', value: BigInt(trimmed).toString() };
    }
    if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) {
      return Number(trimmed);
    }
  }
  if (typeof original === 'boolean' && /^(true|false)$/i.test(trimmed)) {
    return trimmed.toLowerCase() === 'true';
  }
  if (isTemporal(original)) {
    return { type: 'temporal', value: text };
  }
  return text;
}

/**
 * Gets the text a cell's editor starts with: the value as it would be typed, and empty for NULL.
 * @param value The value.
 * @returns Returns the text.
 */
export function cellEditText(value: DatabaseValue): string {
  if (value === null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return isBigint(value) || isTemporal(value) ? value.value : '';
}

/**
 * Determines whether a new value is the one a cell already holds, so setting it is no change at all.
 * @param value The new value.
 * @param original The value the query read.
 * @returns Returns true when they are the same.
 */
export function sameValue(value: EditValue, original: DatabaseValue): boolean {
  if (value === null || typeof value !== 'object') {
    return value === original;
  }
  return (
    typeof original === 'object' &&
    original !== null &&
    'type' in original &&
    original.type === value.type &&
    'value' in original &&
    original.value === value.value
  );
}

/**
 * Builds the row updates that save a result set's pending changes: one per changed row, in the rows'
 * order, matching the row by its key as the query read it.
 * @param set The result set.
 * @param target Where its rows can be changed.
 * @param pending The pending changes.
 * @returns Returns the updates and the row each changes.
 */
export function pendingUpdates(
  set: ResultSet,
  target: ResultEditable,
  pending: PendingCells,
): PendingUpdates {
  const byRow: Map<number, PendingCell[]> = new Map<number, PendingCell[]>();
  for (const cell of pending.values()) {
    byRow.set(cell.row, [...(byRow.get(cell.row) ?? []), cell]);
  }
  const rows: readonly number[] = [...byRow.keys()].sort((a: number, b: number): number => a - b);
  return {
    rows,
    updates: rows.map((row: number): RowUpdate => {
      const cells: readonly DatabaseValue[] = set.rows[row] ?? [];
      return {
        key: target.key.map((index: number): EditColumnValue => ({
          column: target.columns[index] ?? '',
          value: cells[index] as EditValue,
        })),
        values: (byRow.get(row) ?? [])
          .sort((a: PendingCell, b: PendingCell): number => a.column - b.column)
          .map((cell: PendingCell): EditColumnValue => ({
            column: target.columns[cell.column] ?? '',
            value: cell.value,
          })),
      };
    }),
  };
}

/**
 * Builds the rows a result set holds once its pending changes are saved: each changed row with its new
 * values, by index.
 * @param set The result set.
 * @param pending The pending changes.
 * @returns Returns the changed rows.
 */
export function savedRows(
  set: ResultSet,
  pending: PendingCells,
): ReadonlyMap<number, readonly DatabaseValue[]> {
  const rows: Map<number, DatabaseValue[]> = new Map<number, DatabaseValue[]>();
  for (const cell of pending.values()) {
    const row: DatabaseValue[] = rows.get(cell.row) ?? [...(set.rows[cell.row] ?? [])];
    row[cell.column] = cell.value;
    rows.set(cell.row, row);
  }
  return rows;
}

/**
 * How a bound value's kind is named in the preview.
 */
export type ParameterKind = 'null' | 'text' | 'number' | 'boolean' | 'integer' | 'date';

/**
 * Gets the kind of a bound value, for the preview.
 * @param value The value.
 * @returns Returns its kind.
 */
export function parameterKind(value: EditValue): ParameterKind {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'string':
      return 'text';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    default:
      return value.type === 'bigint' ? 'integer' : 'date';
  }
}

/**
 * Writes a bound value as the preview shows it: text and dates quoted, so a value's own spaces and
 * quotes are plain to see, and NULL as NULL.
 * @param value The value.
 * @returns Returns the text.
 */
export function parameterText(value: EditValue): string {
  if (value === null) {
    return 'NULL';
  }
  if (typeof value === 'string') {
    return quoted(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return value.type === 'bigint' ? value.value : quoted(value.value);
}

/**
 * Quotes text for the preview, doubling any quote inside it as SQL would.
 * @param text The text.
 * @returns Returns it quoted.
 */
function quoted(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/**
 * Determines whether a value is a big integer.
 * @param value The value.
 * @returns Returns true for one.
 */
function isBigint(
  value: DatabaseValue,
): value is { readonly type: 'bigint'; readonly value: string } {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'bigint';
}

/**
 * Determines whether a value is a date or time.
 * @param value The value.
 * @returns Returns true for one.
 */
function isTemporal(
  value: DatabaseValue,
): value is { readonly type: 'temporal'; readonly value: string } {
  return (
    typeof value === 'object' && value !== null && 'type' in value && value.type === 'temporal'
  );
}
