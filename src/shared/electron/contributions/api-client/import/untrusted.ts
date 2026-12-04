import type { ApiImportErrorCode } from '@shared/api/api-import-types';

/**
 * A value read out of an imported file, after {@link sanitize}: only what JSON can say, in plain
 * objects that carry no `__proto__` key of their own. Everything the importers read goes through the
 * accessors below, which look only at a value's own properties.
 */
export type Untrusted = null | boolean | number | string | readonly Untrusted[] | UntrustedObject;

/**
 * An object read out of an imported file.
 */
export interface UntrustedObject {
  /**
   * Gets a property by name; read it through {@link prop}, never directly.
   */
  readonly [key: string]: Untrusted;
}

/**
 * Why a file can't be imported, as a code the renderer words and a detail to go with it.
 */
export class ImportError extends Error {
  /**
   * Builds the error.
   * @param code What went wrong.
   * @param detail The particulars: a limit, a position, a version.
   */
  public constructor(
    public readonly code: ApiImportErrorCode,
    public readonly detail: string = '',
  ) {
    super(detail === '' ? code : `${code}: ${detail}`);
    this.name = 'ImportError';
  }
}

/**
 * How deep a file's values may nest. Real collections and API descriptions stay well inside it; a
 * file built to exhaust the stack does not.
 */
export const MAX_DEPTH: number = 200;

/**
 * How many values a file may hold, counting every visit an alias makes. Bounds the work a file of
 * aliases to aliases (a "billion laughs") can ask for, however small it is on disk.
 */
export const MAX_NODES: number = 2_000_000;

/**
 * The property name that would reach an object's prototype, never copied out of a file.
 */
const PROTO_KEY: string = '__proto__';

/**
 * Copies a parsed value into plain data, refusing one that nests too deeply or holds too much.
 *
 * JSON and YAML parsers make an own `__proto__` property out of a `"__proto__"` key; copied with a
 * spread or `Object.assign` it would reach the prototype. It is dropped here, so nothing past this
 * point can carry one. A value JSON can't hold (from a YAML tag the reader ignored, say) is dropped
 * too.
 * @param value The parsed value.
 * @returns Returns the copy.
 * @throws {@link ImportError} With `too-complex` when the value nests deeper than {@link MAX_DEPTH}
 * or holds more than {@link MAX_NODES} values.
 */
export function sanitize(value: unknown): Untrusted {
  const budget: { left: number } = { left: MAX_NODES };
  return copy(value, 0, budget) ?? null;
}

/**
 * Copies one value for {@link sanitize}.
 * @param value The value.
 * @param depth How deep it sits.
 * @param budget How many more values may be visited.
 * @returns Returns the copy, or undefined for a value JSON can't hold.
 */
function copy(value: unknown, depth: number, budget: { left: number }): Untrusted | undefined {
  budget.left -= 1;
  if (budget.left < 0) {
    throw new ImportError('too-complex', `more than ${MAX_NODES} values`);
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value !== 'object') {
    return undefined;
  }
  if (depth >= MAX_DEPTH) {
    throw new ImportError('too-complex', `nested more than ${MAX_DEPTH} deep`);
  }
  if (Array.isArray(value)) {
    const items: Untrusted[] = [];
    for (const item of value as readonly unknown[]) {
      const copied: Untrusted | undefined = copy(item, depth + 1, budget);
      items.push(copied ?? null);
    }
    return items;
  }
  const out: Record<string, Untrusted> = {};
  for (const key of Object.keys(value)) {
    if (key === PROTO_KEY) {
      continue;
    }
    const copied: Untrusted | undefined = copy(
      (value as Readonly<Record<string, unknown>>)[key],
      depth + 1,
      budget,
    );
    if (copied !== undefined) {
      out[key] = copied;
    }
  }
  return out;
}

/**
 * Reads a value as an object.
 * @param value The value.
 * @returns Returns the object, or undefined when it is not one.
 */
export function asObject(value: Untrusted | undefined): UntrustedObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UntrustedObject)
    : undefined;
}

/**
 * Reads a value as a list.
 * @param value The value.
 * @returns Returns the list, or an empty one when it is not one.
 */
export function asArray(value: Untrusted | undefined): readonly Untrusted[] {
  return Array.isArray(value) ? (value as readonly Untrusted[]) : [];
}

/**
 * Reads a value as text: a string as it is, a number or a true/false written out, anything else
 * not at all. YAML reads `port: 8080` as a number where the file meant the text.
 * @param value The value.
 * @returns Returns the text, or undefined.
 */
export function asText(value: Untrusted | undefined): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
}

/**
 * Reads one of an object's own properties. Never an inherited one: `constructor` or `toString`
 * read off a plain object would otherwise be a function.
 * @param value The object, or anything else.
 * @param key The property's name.
 * @returns Returns the property, or undefined when the value is not an object or has no such
 * property of its own.
 */
export function prop(value: Untrusted | undefined, key: string): Untrusted | undefined {
  const object: UntrustedObject | undefined = asObject(value);
  return object !== undefined && Object.hasOwn(object, key) ? object[key] : undefined;
}

/**
 * Reads one of an object's own properties as text.
 * @param value The object.
 * @param key The property's name.
 * @returns Returns the text, or undefined.
 */
export function textOf(value: Untrusted | undefined, key: string): string | undefined {
  return asText(prop(value, key));
}

/**
 * Lists an object's own property names, in order.
 * @param value The object.
 * @returns Returns the names, or none when the value is not an object.
 */
export function keysOf(value: Untrusted | undefined): readonly string[] {
  const object: UntrustedObject | undefined = asObject(value);
  return object === undefined ? [] : Object.keys(object);
}

/**
 * Writes a value as a variable's value: text as it is, anything else as JSON.
 * @param value The value.
 * @returns Returns the text.
 */
export function valueText(value: Untrusted | undefined): string {
  if (value === undefined || value === null) {
    return '';
  }
  const text: string | undefined = asText(value);
  if (text !== undefined) {
    return text;
  }
  // Written once per value: one large example a file names from many places is written once.
  const known: string | undefined = WRITTEN.get(value as object);
  if (known !== undefined) {
    return known;
  }
  const written: string = JSON.stringify(value);
  WRITTEN.set(value as object, written);
  return written;
}

/**
 * Holds the JSON each object or list given to {@link valueText} was written as.
 */
const WRITTEN: WeakMap<object, string> = new WeakMap<object, string>();
