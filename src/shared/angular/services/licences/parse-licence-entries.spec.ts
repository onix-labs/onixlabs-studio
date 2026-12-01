import { describe, expect, it } from 'vitest';
import type { LicenceEntry } from './licence-entry';
import { parseLicenceEntries } from './parse-licence-entries';

describe('parseLicenceEntries', () => {
  it('readsEachEntryAsTheGeneratorWritesIt', () => {
    const entries: readonly LicenceEntry[] | undefined = parseLicenceEntries({
      product: { name: 'ONIXLabs Studio', version: '2026.1.0', licence: 'MIT' },
      entries: [
        {
          name: 'Hero Patterns',
          version: null,
          licence: 'CC-BY-4.0',
          repository: null,
          homepage: 'https://heropatterns.com',
          notice: 'The workspace background textures are Hero Patterns by Steve Schoger.',
          scopes: ['artwork'],
          texts: ['The workspace background textures are Hero Patterns by Steve Schoger.'],
        },
      ],
    });

    expect(entries).toEqual([
      {
        name: 'Hero Patterns',
        version: null,
        licence: 'CC-BY-4.0',
        offered: null,
        repository: null,
        homepage: 'https://heropatterns.com',
        notice: 'The workspace background textures are Hero Patterns by Steve Schoger.',
        scopes: ['artwork'],
        texts: ['The workspace background textures are Hero Patterns by Steve Schoger.'],
      },
    ]);
  });

  it('anEntryWithoutANameOrLicence_isLeftOut', () => {
    const entries: readonly LicenceEntry[] | undefined = parseLicenceEntries({
      entries: [{ name: 'nameless-licence' }, { licence: 'MIT' }, 'not an entry', null],
    });

    expect(entries).toEqual([]);
  });

  it('anUnknownScope_isLeftOut', () => {
    const entries: readonly LicenceEntry[] | undefined = parseLicenceEntries({
      entries: [{ name: 'x', licence: 'MIT', scopes: ['renderer', 'elsewhere'] }],
    });

    expect(entries?.[0]?.scopes).toEqual(['renderer']);
  });

  it('somethingOtherThanAList_isNotOne', () => {
    expect(parseLicenceEntries(undefined)).toBeUndefined();
    expect(parseLicenceEntries({ entries: 'none' })).toBeUndefined();
  });
});
