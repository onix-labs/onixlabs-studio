/**
 * Reading the `.env` file an API document's `{{process.env.NAME}}` references come from. The file is
 * the user's, usually kept out of git, and holds secrets: the main process reads it, never writes it,
 * and stops at {@link MAX_DOTENV_BYTES}.
 */

/**
 * The name of the file read, beside the API document.
 */
export const DOTENV_FILE_NAME: string = '.env';

/**
 * The largest `.env` file read, in bytes. A real one is a few hundred bytes; anything far bigger is not
 * one, and is refused rather than read into memory.
 */
export const MAX_DOTENV_BYTES: number = 64 * 1024;

/**
 * The most entries kept from one file.
 */
export const MAX_DOTENV_ENTRIES: number = 1000;

/**
 * What a name may be, as a shell would accept it.
 */
const NAME: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Defines what the main process reports of a `.env` file.
 */
export interface ApiDotenv {
  /**
   * Gets a value indicating whether there is a file to read.
   */
  readonly found: boolean;

  /**
   * Gets the file's entries: their names, and their values only when they were asked for.
   */
  readonly entries: Readonly<Record<string, string>>;
}

/**
 * Reads a value, taking off its quotes and, for a double-quoted one, undoing `\n` and the other
 * escapes a shell would. An unquoted value ends at a ` #` comment.
 * @param raw The text after the `=`.
 * @returns Returns the value.
 */
function parseValue(raw: string): string {
  const text: string = raw.trim();
  const quote: string = text[0] ?? '';
  if ((quote === '"' || quote === "'" || quote === '`') && text.length >= 2) {
    const end: number = text.indexOf(quote, 1);
    if (end > 0) {
      const inner: string = text.slice(1, end);
      return quote === '"'
        ? inner.replace(/\\([nrt"\\])/g, (_whole: string, escaped: string): string =>
            escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped === 't' ? '\t' : escaped,
          )
        : inner;
    }
  }
  const comment: number = text.search(/\s#/);
  return (comment < 0 ? text : text.slice(0, comment)).trim();
}

/**
 * Parses the text of a `.env` file: `NAME=value` lines, an optional `export ` in front, quoted or bare
 * values, and `#` comments. A line that is none of those is skipped rather than failing the file. A
 * name given twice keeps its last value, as a shell would.
 * @param text The file's text.
 * @returns Returns the entries, by name.
 */
export function parseDotenv(text: string): ReadonlyMap<string, string> {
  const entries: Map<string, string> = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed: string = line.trim().replace(/^export\s+/, '');
    const equals: number = trimmed.indexOf('=');
    if (trimmed.startsWith('#') || equals <= 0) {
      continue;
    }
    const name: string = trimmed.slice(0, equals).trim();
    if (!NAME.test(name)) {
      continue;
    }
    if (!entries.has(name) && entries.size >= MAX_DOTENV_ENTRIES) {
      break;
    }
    entries.set(name, parseValue(trimmed.slice(equals + 1)));
  }
  return entries;
}
