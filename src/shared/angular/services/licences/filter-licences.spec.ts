import { describe, expect, it } from 'vitest';
import { filterLicences } from './filter-licences';
import type { LicenceEntry } from './licence-entry';
import { aLicenceEntry } from './licence-entry-builder';

const ENTRIES: readonly LicenceEntry[] = [
  aLicenceEntry({ name: 'Electron', version: '42.11.18', scopes: ['component'] }),
  aLicenceEntry({
    name: 'dompurify',
    version: '3.4.17',
    licence: 'Apache-2.0',
    offered: '(MPL-2.0 OR Apache-2.0)',
  }),
  aLicenceEntry({ name: '@angular/core', version: '22.3.0' }),
  aLicenceEntry({ name: 'KaTeX fonts', version: null, licence: 'OFL-1.1', scopes: ['artwork'] }),
];

/**
 * Names the entries a search leaves.
 * @param query The search.
 * @returns Returns their names.
 */
function namesFor(query: string): readonly string[] {
  return filterLicences(ENTRIES, query).map((entry: LicenceEntry): string => entry.name);
}

describe('filterLicences', () => {
  it('anEmptySearch_keepsEveryEntry', () => {
    expect(namesFor('   ')).toEqual(['Electron', 'dompurify', '@angular/core', 'KaTeX fonts']);
  });

  it('matchesTheName_inAnyCase', () => {
    expect(namesFor('ELECTRON')).toEqual(['Electron']);
  });

  it('matchesPartOfAScopedName', () => {
    expect(namesFor('angular')).toEqual(['@angular/core']);
  });

  it('matchesTheLicence', () => {
    expect(namesFor('ofl')).toEqual(['KaTeX fonts']);
  });

  it('matchesALicenceADualLicensedPackageIsOffered', () => {
    expect(namesFor('MPL')).toEqual(['dompurify']);
  });

  it('matchesTheVersion', () => {
    expect(namesFor('22.3')).toEqual(['@angular/core']);
  });

  it('needsEveryWord', () => {
    expect(namesFor('dompurify apache')).toEqual(['dompurify']);
    expect(namesFor('dompurify mit')).toEqual([]);
  });

  it('keepsTheEntriesInTheirOrder', () => {
    expect(namesFor('mit')).toEqual(['Electron', '@angular/core']);
  });
});
