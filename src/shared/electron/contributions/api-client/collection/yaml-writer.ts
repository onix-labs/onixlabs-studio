/**
 * Writes plain data as YAML, for the files an API collection is saved as (#1675).
 *
 * The output is meant to be diffed and merged, so it is deterministic: keys in the order the value
 * holds them (the caller decides that order), two spaces of indentation, `\n` line ends and one at
 * the end of the file, and the same text for the same value every time. Multi-line text is written
 * as a literal block (`|`), one source line per file line, so an edit to a body or to a request's
 * docs shows in a diff as the lines that changed. Anything a literal block can't hold exactly — a
 * carriage return, a control character, a line of nothing but spaces — is written double-quoted
 * instead, with JSON's escapes, which YAML reads the same.
 *
 * A text is written plain only when it is unmistakably text to any YAML reader: it starts with a
 * letter, holds nothing but letters, digits, spaces and `_ . / -`, and isn't a word that YAML 1.1
 * reads as a true/false or a null (`yes`, `off`, `null`…). Everything else is quoted.
 *
 * It writes what {@link import('../import/yaml-reader').readYaml} reads back as the same value.
 */

/**
 * A value the writer can write: what JSON can hold.
 */
export type YamlValue =
  | null
  | boolean
  | number
  | string
  | readonly YamlValue[]
  | { readonly [key: string]: YamlValue | undefined };

/**
 * The spaces each level is indented by.
 */
const INDENT: string = '  ';

/**
 * The words a YAML 1.1 or 1.2 reader takes for something other than text.
 */
const RESERVED_WORDS: ReadonlySet<string> = new Set<string>(
  ['null', 'true', 'false', 'yes', 'no', 'on', 'off', 'y', 'n'].flatMap(
    (word: string): string[] => [
      word,
      word.toUpperCase(),
      `${word[0].toUpperCase()}${word.slice(1)}`,
    ],
  ),
);

/**
 * What a text may be to be written plain: a letter or `_` first, then only letters, digits, spaces
 * and `_ . / -`. A single character class repeated, so it can't backtrack.
 */
const PLAIN_TEXT: RegExp = /^[A-Za-z_][\w./ -]*$/;

/**
 * Characters a literal block can't hold as themselves: control characters other than the tab and
 * the line feed, the byte-order mark, and the characters some readers take for line breaks.
 */
// eslint-disable-next-line no-control-regex
const UNWRITABLE_IN_BLOCK: RegExp = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\uFEFF\u2028\u2029]/;

/**
 * Determines whether a text may be written plain.
 * @param text The text.
 * @returns Returns true when it may.
 */
function isPlain(text: string): boolean {
  return PLAIN_TEXT.test(text) && !text.endsWith(' ') && !RESERVED_WORDS.has(text);
}

/**
 * Determines whether a text is written as a literal block: it spans lines, and every line comes back
 * exactly as it is from one.
 * @param text The text.
 * @returns Returns true when it is.
 */
function isBlock(text: string): boolean {
  if (!text.includes('\n') || text.includes('\r') || UNWRITABLE_IN_BLOCK.test(text)) {
    return false;
  }
  const lines: readonly string[] = text.split('\n');
  const first: string | undefined = lines.find((line: string): boolean => line !== '');
  // The first line sets the block's indentation, so it can't start with a space or a tab of its
  // own; a line of nothing but spaces reads back as an empty one; a text of only line ends has no
  // line to set the indentation at all.
  return (
    first !== undefined &&
    !/^[ \t]/.test(first) &&
    lines.every((line: string): boolean => line === '' || line.trim() !== '')
  );
}

/**
 * Writes a text as a double-quoted scalar.
 * @param text The text.
 * @returns Returns the scalar.
 */
function quoted(text: string): string {
  // JSON's escapes are YAML's, and JSON writes a lone surrogate as an escape rather than as itself.
  return JSON.stringify(text);
}

/**
 * Writes a key.
 * @param key The key.
 * @returns Returns it, plain or quoted.
 */
function keyText(key: string): string {
  return isPlain(key) ? key : quoted(key);
}

/**
 * Writes a scalar on the line it starts on.
 * @param value The value: anything but a list, an object, or a text written as a block.
 * @returns Returns the scalar.
 */
function scalarText(value: null | boolean | number | string): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    // A number JSON can't hold has no YAML spelling every reader shares either.
    return Number.isFinite(value) ? String(value) : 'null';
  }
  return isPlain(value) ? value : quoted(value);
}

/**
 * Writes a literal block's header and lines.
 * @param text The text, which {@link isBlock} accepts.
 * @param indent The indentation of the block's lines.
 * @returns Returns the header, and the lines each starting with a line end.
 */
function blockText(text: string, indent: string): string {
  // Strip (`-`) when it has no final line end, clip when it has exactly one, keep (`+`) when more.
  const ends: boolean = text.endsWith('\n');
  const body: string = ends ? text.slice(0, -1) : text;
  const header: string = !ends ? '|-' : body.endsWith('\n') ? '|+' : '|';
  const lines: string = body
    .split('\n')
    .map((line: string): string => (line === '' ? '\n' : `\n${indent}${line}`))
    .join('');
  return `${header}${lines}`;
}

/**
 * Determines whether a value is a list or an object with something in it, which is written on the
 * lines below its key rather than on the key's own line.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isNested(value: YamlValue): boolean {
  if (isList(value)) {
    return value.length > 0;
  }
  return isMapping(value) && entriesOf(value).length > 0;
}

/**
 * Determines whether a value is a list.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isList(value: YamlValue): value is readonly YamlValue[] {
  return Array.isArray(value);
}

/**
 * Determines whether a value is an object.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isMapping(value: YamlValue): value is Readonly<Record<string, YamlValue | undefined>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Lists an object's entries that are written: those with a value.
 * @param value The object.
 * @returns Returns the entries, in the object's own order.
 */
function entriesOf(
  value: Readonly<Record<string, YamlValue | undefined>>,
): readonly (readonly [string, YamlValue])[] {
  return Object.entries(value).filter(
    (entry: [string, YamlValue | undefined]): entry is [string, YamlValue] =>
      entry[1] !== undefined,
  );
}

/**
 * Writes what follows a key or a list's dash on the same line: a scalar, a block's header and
 * lines, `[]` or `{}`, or nothing for a list or an object written below.
 * @param value The value.
 * @param indent The indentation of the lines below.
 * @returns Returns the text, starting with the space after the indicator when there is any.
 */
function inlineText(value: YamlValue, indent: string): string {
  if (isList(value)) {
    return value.length === 0 ? ' []' : '';
  }
  if (isMapping(value)) {
    return entriesOf(value).length === 0 ? ' {}' : '';
  }
  if (typeof value === 'string' && isBlock(value)) {
    return ` ${blockText(value, indent)}`;
  }
  return ` ${scalarText(value)}`;
}

/**
 * Writes the lines of an object's entries.
 * @param value The object.
 * @param indent The indentation of its keys.
 * @param out The lines written so far, which are added to.
 */
function writeObject(
  value: Readonly<Record<string, YamlValue | undefined>>,
  indent: string,
  out: string[],
): void {
  for (const [key, entry] of entriesOf(value)) {
    out.push(`${indent}${keyText(key)}:${inlineText(entry, `${indent}${INDENT}`)}`);
    writeNested(entry, `${indent}${INDENT}`, out);
  }
}

/**
 * Writes the lines of a list's items.
 * @param value The list.
 * @param indent The indentation of its dashes.
 * @param out The lines written so far, which are added to.
 */
function writeList(value: readonly YamlValue[], indent: string, out: string[]): void {
  const inner: string = `${indent}${INDENT}`;
  for (const item of value) {
    if (isMapping(item) && isNested(item)) {
      // The object's first key goes on the dash's line, and the rest line up under it.
      const lines: string[] = [];
      writeObject(item, inner, lines);
      out.push(`${indent}- ${lines[0].slice(inner.length)}`, ...lines.slice(1));
      continue;
    }
    out.push(`${indent}-${inlineText(item, inner)}`);
    writeNested(item, inner, out);
  }
}

/**
 * Writes a list or an object on the lines below its key or dash; nothing for anything else.
 * @param value The value.
 * @param indent The indentation of its lines.
 * @param out The lines written so far, which are added to.
 */
function writeNested(value: YamlValue, indent: string, out: string[]): void {
  if (!isNested(value)) {
    return;
  }
  if (isList(value)) {
    writeList(value, indent, out);
  } else if (isMapping(value)) {
    writeObject(value, indent, out);
  }
}

/**
 * Writes a value as a YAML document.
 * @param value The value: an object at the top, as every file this writes is.
 * @returns Returns the text, ending with a line end.
 */
export function writeYaml(value: Readonly<Record<string, YamlValue | undefined>>): string {
  const out: string[] = [];
  writeObject(value, '', out);
  return out.length === 0 ? '{}\n' : `${out.join('\n')}\n`;
}
