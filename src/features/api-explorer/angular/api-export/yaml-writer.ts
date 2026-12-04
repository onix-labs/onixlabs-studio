/**
 * Writes plain data — what `JSON.stringify` would write — as YAML, for an OpenAPI description saved
 * to a `.yaml` file.
 *
 * A string is written bare only when it can't be read back as anything else; otherwise it is
 * double-quoted, as JSON quotes it, which YAML reads the same way. So the writer never has to know
 * YAML's quoting rules beyond that one.
 */

/**
 * The bare words YAML 1.1 or 1.2 would read as something other than a string.
 */
const RESERVED: ReadonlySet<string> = new Set<string>([
  'true',
  'false',
  'yes',
  'no',
  'on',
  'off',
  'y',
  'n',
  'null',
  '~',
]);

/**
 * Writes a string, bare when that reads back as the same string.
 * @param text The string.
 * @returns Returns it as YAML.
 */
function scalarText(text: string): string {
  const bare: boolean =
    /^[A-Za-z_/][A-Za-z0-9_/.{}-]*$/.test(text) && !RESERVED.has(text.toLowerCase());
  return bare ? text : JSON.stringify(text);
}

/**
 * Determines whether a value is written on its own lines rather than after its key or dash.
 * @param value The value.
 * @returns Returns true for a non-empty object or list.
 */
function isBlock(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return value !== null && typeof value === 'object' && Object.keys(value).length > 0;
}

/**
 * Writes a value that fits on one line.
 * @param value The value.
 * @returns Returns it as YAML.
 */
function inline(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'string') {
    return scalarText(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (typeof value === 'boolean') {
    return String(value);
  }
  return Array.isArray(value) ? '[]' : '{}';
}

/**
 * Writes a value's lines at an indentation.
 * @param value The value.
 * @param indent The indentation, in spaces.
 * @returns Returns the lines.
 */
function lines(value: unknown, indent: number): string[] {
  const pad: string = ' '.repeat(indent);
  if (Array.isArray(value)) {
    return (value as readonly unknown[]).flatMap((item: unknown): string[] => {
      if (!isBlock(item)) {
        return [`${pad}- ${inline(item)}`];
      }
      const inner: string[] = lines(item, indent + 2);
      // The first line of the item goes after its dash.
      return [`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1)];
    });
  }
  return Object.entries(value as Readonly<Record<string, unknown>>)
    .filter(([, item]: [string, unknown]): boolean => item !== undefined)
    .flatMap(([key, item]: [string, unknown]): string[] =>
      isBlock(item)
        ? [`${pad}${scalarText(key)}:`, ...lines(item, indent + 2)]
        : [`${pad}${scalarText(key)}: ${inline(item)}`],
    );
}

/**
 * Writes plain data as a YAML document.
 * @param value The data.
 * @returns Returns the YAML, ending with a line feed.
 */
export function toYaml(value: unknown): string {
  return `${isBlock(value) ? lines(value, 0).join('\n') : inline(value)}\n`;
}
