import type { LicenceEntry } from './licence-entry';

/**
 * Narrows the third-party list to the entries a search matches: those whose name, version or licence
 * holds every word of it, in any case. An empty search matches everything.
 * @param entries The entries.
 * @param query The search, as typed.
 * @returns Returns the matching entries, in their order.
 */
export function filterLicences(
  entries: readonly LicenceEntry[],
  query: string,
): readonly LicenceEntry[] {
  const words: readonly string[] = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return entries;
  }
  return entries.filter((entry: LicenceEntry): boolean => {
    const haystack: string = [entry.name, entry.version ?? '', entry.licence, entry.offered ?? '']
      .join(' ')
      .toLowerCase();
    return words.every((word: string): boolean => haystack.includes(word));
  });
}
