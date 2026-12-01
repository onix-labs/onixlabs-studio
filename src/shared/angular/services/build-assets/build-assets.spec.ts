import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { BuildAssets } from './build-assets';

describe('BuildAssets', () => {
  it('read_whenTheBuildHasNoSuchFile_answersUndefinedRatherThanThrowing', async () => {
    const assets: BuildAssets = TestBed.inject(BuildAssets);

    expect(await assets.read('no-such-file.json')).toBeUndefined();
  });
});
