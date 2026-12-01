import type { LicenceEntry } from './licence-entry';

/**
 * Builds a licence entry for a spec, with plausible defaults for whatever the spec does not care about.
 * @param overrides The fields the spec cares about.
 * @returns Returns the entry.
 */
export function aLicenceEntry(overrides: Partial<LicenceEntry> = {}): LicenceEntry {
  return {
    name: 'left-pad',
    version: '1.3.0',
    licence: 'MIT',
    offered: null,
    repository: 'https://github.com/left-pad/left-pad',
    homepage: null,
    notice: null,
    scopes: ['renderer'],
    texts: ['MIT License\n\nCopyright (c) left-pad'],
    ...overrides,
  };
}
