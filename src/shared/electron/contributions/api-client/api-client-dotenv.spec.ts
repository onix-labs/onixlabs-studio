import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { ApiDotenv, MAX_DOTENV_BYTES } from '@shared/api/api-dotenv';
import { ContributionContext, InvokeHandler } from '../main-contribution';
import { forgetSessionDocuments, recordSessionDocument } from '../../session-documents';
import { ApiClientContribution, readDotenv } from './api-client.contribution';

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

  it('readDotenv_ofALinkToAFileElsewhere_readsNothing', async () => {
    const elsewhere: string = join(folder, 'credentials');
    await writeFile(elsewhere, 'AWS_SECRET=hunter2\n');
    await symlink(elsewhere, join(folder, '.env'));

    expect(await readDotenv(join(folder, 'shop.api.json'), true)).toEqual({
      found: false,
      entries: {},
    });
  });

  describe('the channel', () => {
    let handler: InvokeHandler;

    beforeEach(() => {
      forgetSessionDocuments();
      const handlers: Map<string, InvokeHandler> = new Map<string, InvokeHandler>();
      const context: Partial<ContributionContext> = {
        handle: (channel: string, invoke: InvokeHandler): void => {
          handlers.set(channel, invoke);
        },
        on: (): void => undefined,
        log: {
          error: (): void => undefined,
          warn: (): void => undefined,
          info: (): void => undefined,
        },
      };
      new ApiClientContribution(
        (() => Promise.reject(new Error('unused'))),
        {} as never,
        {} as never,
      ).activate(context as ContributionContext);
      handler = handlers.get(ApiClientChannel.Dotenv)!;
    });

    afterEach(() => {
      forgetSessionDocuments();
    });

    it('dotenv_besideADocumentNotOpenedThisSession_isRefused', async () => {
      await writeFile(join(folder, '.env'), 'API_KEY=s3cret\n');

      await expect(handler({} as never, join(folder, 'shop.api.json'), true)).rejects.toThrow();
    });

    it('dotenv_besideADocumentReadOrWrittenThisSession_isRead', async () => {
      await writeFile(join(folder, '.env'), 'API_KEY=s3cret\n');
      const document: string = join(folder, 'shop.api.json');
      recordSessionDocument(document);

      expect((await handler({} as never, document, false)) as ApiDotenv).toEqual({
        found: true,
        entries: { API_KEY: '' },
      });
    });

    it('dotenv_forAPathThatIsNotAnApiDocument_isRefused', async () => {
      const other: string = join(folder, 'notes.txt');
      recordSessionDocument(other);

      await expect(handler({} as never, other, true)).rejects.toThrow();
    });
  });
});
