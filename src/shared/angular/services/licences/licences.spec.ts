import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { BuildAssets } from '@shared/angular/services/build-assets/build-assets';
import { FakeBuildAssets } from '@shared/angular/services/build-assets/fake-build-assets';
import type { LicenceEntry } from './licence-entry';
import { Licences } from './licences';

/**
 * Builds the service over a build holding the given files.
 * @param files The build's files.
 * @returns Returns the service and the fake files.
 */
function build(files: Readonly<Record<string, unknown>>): {
  licences: Licences;
  assets: FakeBuildAssets;
} {
  const assets: FakeBuildAssets = new FakeBuildAssets(files);
  TestBed.configureTestingModule({ providers: [{ provide: BuildAssets, useValue: assets }] });
  return { licences: TestBed.inject(Licences), assets };
}

const LIST: unknown = {
  entries: [
    { name: 'Electron', version: '42.0.0', licence: 'MIT', scopes: ['component'], texts: ['MIT'] },
    { name: 'Codicons', version: null, licence: 'CC-BY-4.0', scopes: ['artwork'], texts: ['CC'] },
  ],
};

describe('Licences', () => {
  it('beforeItIsAskedFor_readsNothing', () => {
    const { licences, assets } = build({ 'licences.json': LIST });

    expect(licences.status()).toBe('idle');
    expect(assets.reads.size).toBe(0);
  });

  it('load_readsTheList', async () => {
    const { licences } = build({ 'licences.json': LIST });

    await licences.load();

    expect(licences.status()).toBe('ready');
    expect(licences.entries().map((entry: LicenceEntry): string => entry.name)).toEqual([
      'Electron',
      'Codicons',
    ]);
  });

  it('load_aSecondTime_readsTheFileOnce', async () => {
    const { licences, assets } = build({ 'licences.json': LIST });

    await Promise.all([licences.load(), licences.load()]);
    await licences.load();

    expect(assets.reads.get('licences.json')).toBe(1);
  });

  it('artwork_isTheFontsAndArtworkOnly', async () => {
    const { licences } = build({ 'licences.json': LIST });

    await licences.load();

    expect(licences.artwork().map((entry: LicenceEntry): string => entry.name)).toEqual([
      'Codicons',
    ]);
  });

  it('load_whenTheBuildHasNoList_saysItIsUnavailable', async () => {
    const { licences } = build({});

    await licences.load();

    expect(licences.status()).toBe('unavailable');
    expect(licences.entries()).toEqual([]);
  });
});
