import type { LicenceEntry, LicenceScope } from './licence-entry';

/**
 * The scopes an entry can ship in.
 */
const SCOPES: ReadonlySet<string> = new Set<string>(['renderer', 'app', 'component', 'artwork']);

/**
 * Reads a field as text, or null when it is not.
 * @param value The field.
 * @returns Returns the text, or null.
 */
function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Reads a field as a list of text, dropping anything that is not.
 * @param value The field.
 * @returns Returns the texts.
 */
function texts(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item: unknown): item is string => typeof item === 'string')
    : [];
}

/**
 * Determines whether a scope is one an entry can ship in.
 * @param value The scope.
 * @returns Returns true when it is.
 */
function isScope(value: string): value is LicenceScope {
  return SCOPES.has(value);
}

/**
 * Reads one entry, or null when it has no name or licence to show.
 * @param value The entry, as the file has it.
 * @returns Returns the entry, or null.
 */
function parseEntry(value: unknown): LicenceEntry | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const name: string | null = textOrNull(Reflect.get(value, 'name'));
  const licence: string | null = textOrNull(Reflect.get(value, 'licence'));
  if (name === null || licence === null) {
    return null;
  }
  return {
    name,
    version: textOrNull(Reflect.get(value, 'version')),
    licence,
    offered: textOrNull(Reflect.get(value, 'offered')),
    repository: textOrNull(Reflect.get(value, 'repository')),
    homepage: textOrNull(Reflect.get(value, 'homepage')),
    notice: textOrNull(Reflect.get(value, 'notice')),
    scopes: texts(Reflect.get(value, 'scopes')).filter(isScope),
    texts: texts(Reflect.get(value, 'texts')),
  };
}

/**
 * Reads the entries of a `licences.json`, keeping each that is well formed, in the file's order.
 * @param value The parsed file, or undefined when the build has none.
 * @returns Returns the entries, or undefined when the content is not a licence list at all.
 */
export function parseLicenceEntries(value: unknown): readonly LicenceEntry[] | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const entries: unknown = Reflect.get(value, 'entries');
  if (!Array.isArray(entries)) {
    return undefined;
  }
  return entries
    .map((entry: unknown): LicenceEntry | null => parseEntry(entry))
    .filter((entry: LicenceEntry | null): entry is LicenceEntry => entry !== null);
}
