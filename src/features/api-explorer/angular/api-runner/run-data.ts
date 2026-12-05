import { MAX_RUN_ITERATIONS, type ApiRunRow } from './run-types';

/**
 * The largest data file a run reads, in characters.
 */
export const MAX_RUN_DATA_CHARS: number = 10 * 1024 * 1024;

/**
 * The most columns a data file's row may have.
 */
export const MAX_DATA_COLUMNS: number = 500;

/**
 * Represents a data file that can't be used, saying why in terms fit to show the user.
 */
export class RunDataError extends Error {
  /**
   * Initializes a new instance of the {@link RunDataError} class.
   * @param message Why the file can't be used.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'RunDataError';
  }
}

/**
 * Specifies the kinds of data file a run reads.
 */
export type RunDataFormat = 'csv' | 'json';

/**
 * Tells a data file's kind from its name: `.json` is JSON, anything else is read as CSV.
 * @param fileName The file's name or path.
 * @returns Returns the kind.
 */
export function dataFormatOf(fileName: string): RunDataFormat {
  return fileName.toLowerCase().endsWith('.json') ? 'json' : 'csv';
}

/**
 * Reads a data file's rows: each one an iteration of a run, its columns the variables that
 * iteration sees.
 * @param text The file's text.
 * @param format What kind of file it is.
 * @returns Returns the rows.
 * @throws {@link RunDataError} When the file is too large, isn't what it claims to be, or has no rows
 * or more than a run may make.
 */
export function parseRunData(text: string, format: RunDataFormat): readonly ApiRunRow[] {
  if (text.length > MAX_RUN_DATA_CHARS) {
    throw new RunDataError(
      $localize`:Shown when a data file for an API collection run is too large:The data file is larger than 10 MB.`,
    );
  }
  const rows: readonly ApiRunRow[] = format === 'json' ? jsonRows(text) : csvRows(text);
  if (rows.length === 0) {
    throw new RunDataError(
      $localize`:Shown when a data file for an API collection run has no rows:The data file has no rows.`,
    );
  }
  if (rows.length > MAX_RUN_ITERATIONS) {
    const limit: number = MAX_RUN_ITERATIONS;
    throw new RunDataError(
      $localize`:Shown when a data file for an API collection run has too many rows; the placeholder is the limit:The data file has more than ${limit}:limit: rows.`,
    );
  }
  return rows;
}

/**
 * Drops the byte-order mark a file saved by a spreadsheet often starts with.
 * @param text The file's text.
 * @returns Returns the text without it.
 */
function withoutBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Reads a JSON data file: a list of objects, each value turned to text.
 * @param text The file's text.
 * @returns Returns the rows.
 * @throws {@link RunDataError} When it isn't a list of objects.
 */
function jsonRows(text: string): readonly ApiRunRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom(text));
  } catch {
    throw notAList();
  }
  if (!Array.isArray(parsed)) {
    throw notAList();
  }
  return parsed.map((item: unknown): ApiRunRow => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw notAList();
    }
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>)
        .slice(0, MAX_DATA_COLUMNS)
        .map(([name, value]: [string, unknown]): [string, string] => [name, asText(value)]),
    );
  });
}

/**
 * Builds the error a JSON data file that isn't a list of objects ends with.
 * @returns Returns the error.
 */
function notAList(): RunDataError {
  return new RunDataError(
    $localize`:Shown when a JSON data file for an API collection run is not a list of objects:A JSON data file must be a list of objects, one for each iteration.`,
  );
}

/**
 * Turns a JSON value into the text a variable holds: a string as it is, nothing as empty, and
 * anything else as JSON.
 * @param value The value.
 * @returns Returns the text.
 */
function asText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  return JSON.stringify(value);
}

/**
 * Reads a CSV data file: its first line names the columns, and each line after it is a row. A blank
 * line is skipped.
 * @param text The file's text.
 * @returns Returns the rows.
 */
function csvRows(text: string): readonly ApiRunRow[] {
  const records: readonly (readonly string[])[] = csvRecords(withoutBom(text)).filter(
    (record: readonly string[]): boolean => record.length > 1 || record[0] !== '',
  );
  const header: readonly string[] = (records[0] ?? [])
    .slice(0, MAX_DATA_COLUMNS)
    .map((name: string): string => name.trim());
  return records
    .slice(1)
    .map((record: readonly string[]): ApiRunRow =>
      Object.fromEntries(
        header
          .map((name: string, index: number): [string, string] => [name, record[index] ?? ''])
          .filter(([name]: [string, string]): boolean => name !== ''),
      ),
    );
}

/**
 * Splits CSV text into records and fields (RFC 4180): fields separated by commas, records by line
 * breaks, and a field in double quotes may hold either, a quote being written twice. Read character
 * by character rather than by a pattern, so no input can make it backtrack.
 * @param text The text.
 * @returns Returns the records.
 */
export function csvRecords(text: string): readonly (readonly string[])[] {
  const records: string[][] = [];
  let record: string[] = [];
  let field: string = '';
  let quoted: boolean = false;
  for (let index: number = 0; index < text.length; index += 1) {
    const char: string = text[index];
    if (quoted) {
      if (char !== '"') {
        field += char;
      } else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = false;
      }
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      keepField(record, field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      keepField(record, field);
      records.push(record);
      record = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || record.length > 0) {
    keepField(record, field);
    records.push(record);
  }
  return records;
}

/**
 * Adds a field to a record unless it already has as many as a row may: a line of a million commas
 * is not a million fields.
 * @param record The record, changed in place.
 * @param field The field.
 */
function keepField(record: string[], field: string): void {
  if (record.length < MAX_DATA_COLUMNS) {
    record.push(field);
  }
}
