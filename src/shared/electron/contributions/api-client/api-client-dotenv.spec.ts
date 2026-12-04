import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_DOTENV_BYTES } from '@shared/api/api-dotenv';
import { readDotenv } from './api-client.contribution';

describe('readDotenv', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'api-dotenv-'));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('readDotenv_givesTheNamesAlone_unlessTheValuesAreAskedFor', async () => {
    await writeFile(join(folder, '.env'), 'API_KEY=s3cret\nHOST=api.test\n');
    const document: string = join(folder, 'shop.api.json');

    expect(await readDotenv(document, false)).toEqual({
      found: true,
      entries: { API_KEY: '', HOST: '' },
    });
    expect(await readDotenv(document, true)).toEqual({
      found: true,
      entries: { API_KEY: 's3cret', HOST: 'api.test' },
    });
  });

  it('readDotenv_withNoFileBesideTheDocument_findsNone', async () => {
    expect(await readDotenv(join(folder, 'shop.api.json'), true)).toEqual({
      found: false,
      entries: {},
    });
  });

  it('readDotenv_ofAFileOverTheLimit_readsNothing', async () => {
    await writeFile(join(folder, '.env'), `BIG=${'x'.repeat(MAX_DOTENV_BYTES)}\n`);

    expect((await readDotenv(join(folder, 'shop.api.json'), true)).found).toBe(false);
  });

  it('readDotenv_ofAFolderNamedDotenv_readsNothing', async () => {
    await mkdir(join(folder, '.env'));

    expect((await readDotenv(join(folder, 'shop.api.json'), true)).found).toBe(false);
  });
});
