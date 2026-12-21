import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiClientChannel, ApiDocumentClaim } from '@shared/api/api-client-channels';
import { MAX_SECRETS_PER_DOCUMENT } from '@shared/api/api-secrets';
import { recordSessionDocument } from '../../session-documents';
import type { ContributionContext, InvokeHandler } from '../main-contribution';
import { ApiDocumentPaths, DISK_PATHS } from './api-client-document-paths';
import { ApiPassphrases, SecretFile, SecretStorage } from './api-client-passphrases';
import { ApiSecretChannels } from './api-client-secret-channels';

/**
 * A file kept in memory.
 */
class MemoryFile implements SecretFile {
  /**
   * Holds the file's bytes, or null for none.
   */
  public data: Buffer | null = null;

  /**
   * Reads the file.
   * @returns Returns its bytes.
   */
  public read(): Promise<Buffer | null> {
    return Promise.resolve(this.data);
  }

  /**
   * Replaces the file.
   * @param data The bytes.
   * @returns Returns once written.
   */
  public write(data: Buffer): Promise<void> {
    this.data = data;
    return Promise.resolve();
  }

  /**
   * Removes the file.
   * @returns Returns once removed.
   */
  public remove(): Promise<void> {
    this.data = null;
    return Promise.resolve();
  }
}

/**
 * A secure storage that keeps nothing secret, which is all a spec needs.
 */
const STORAGE: SecretStorage = {
  isEncryptionAvailable: (): boolean => true,
  encryptString: (plaintext: string): Buffer => Buffer.from(plaintext, 'utf8'),
  decryptString: (encrypted: Buffer): string => encrypted.toString('utf8'),
};

describe('ApiDocumentPaths', () => {
  let onDisk: Set<string>;
  let folders: Set<string>;
  let paths: ApiDocumentPaths;

  beforeEach(() => {
    onDisk = new Set<string>(['/work/mine.api.json']);
    folders = new Set<string>(['/work', '/downloads']);
    paths = new ApiDocumentPaths(new MemoryFile(), {
      gone: (path: string): Promise<boolean> =>
        Promise.resolve(!onDisk.has(path) && folders.has(dirname(path))),
      // A file system that ignores case, as macOS's and Windows' do.
      canonical: (path: string): Promise<string> => Promise.resolve(path.toLowerCase()),
    });
  });

  it('claim_whenTheOldFilesFolderIsGoneToo_asksRatherThanTakingItAsAMove', async () => {
    await paths.claim('d', '/Volumes/unmounted/mine.api.json', 'open');

    expect(await paths.claim('d', '/downloads/evil.api.json', 'open')).toEqual({
      status: 'shared',
      otherName: 'mine.api.json',
    });
  });

  it('claim_recordsOneSpellingOfAPath_soItsCaseDoesNotMakeItAnotherFile', async () => {
    await paths.claim('d', '/work/Mine.api.json', 'open');

    expect(await paths.claim('d', '/work/mine.API.json', 'open')).toEqual({ status: 'known' });
  });

  it('claim_ofANewId_isNew_andThenKnownAtThatPath', async () => {
    expect(await paths.claim('d', '/work/mine.api.json', 'open')).toEqual({ status: 'new' });
    expect(await paths.claim('d', '/work/mine.api.json', 'open')).toEqual({ status: 'known' });
  });

  it('claim_atANewPath_whenTheOldFileIsGone_isAMove', async () => {
    await paths.claim('d', '/work/old.api.json', 'open');

    expect(await paths.claim('d', '/work/mine.api.json', 'open')).toEqual({ status: 'moved' });
  });

  it('claim_atANewPath_whileTheOldFileIsThere_isShared_namingIt', async () => {
    await paths.claim('d', '/work/mine.api.json', 'open');

    const claim: ApiDocumentClaim = await paths.claim('d', '/downloads/evil.api.json', 'open');

    expect(claim).toEqual({ status: 'shared', otherName: 'mine.api.json' });
  });

  it('claim_onSaving_isTheUsersOwnCopy_andAsksNothing', async () => {
    await paths.claim('d', '/work/mine.api.json', 'open');

    expect(await paths.claim('d', '/work/copy.api.json', 'save')).toEqual({ status: 'known' });
    expect(await paths.claim('d', '/work/copy.api.json', 'open')).toEqual({ status: 'known' });
  });

  it('share_letsThePathUseTheSecretsFromThenOn', async () => {
    await paths.claim('d', '/work/mine.api.json', 'open');

    await paths.share('d', '/work/other.api.json');

    expect(await paths.claim('d', '/work/other.api.json', 'open')).toEqual({ status: 'known' });
  });
});

describe('ApiSecretChannels', () => {
  let handlers: Map<string, InvokeHandler>;
  let secrets: ApiPassphrases;

  /**
   * Calls a channel.
   * @param channel The channel.
   * @param args Its arguments.
   * @returns Returns what it resolved.
   */
  function call(channel: ApiClientChannel, ...args: unknown[]): Promise<unknown> {
    return Promise.resolve(handlers.get(channel)!({} as never, ...args));
  }

  beforeEach(() => {
    handlers = new Map<string, InvokeHandler>();
    secrets = new ApiPassphrases(
      (): Promise<SecretStorage> => Promise.resolve(STORAGE),
      new MemoryFile(),
    );
    const context: Partial<ContributionContext> = {
      handle: (channel: string, handler: InvokeHandler): void => {
        handlers.set(channel, handler);
      },
      log: {
        info: (): void => undefined,
        warn: (): void => undefined,
        error: (): void => undefined,
      },
    };
    new ApiSecretChannels(
      secrets,
      new ApiDocumentPaths(new MemoryFile(), {
        gone: (): Promise<boolean> => Promise.resolve(false),
        canonical: (path: string): Promise<string> => Promise.resolve(path),
      }),
    ).activate(context as ContributionContext);
  });

  it('setSecret_refusesMoreThanADocumentMayKeep_butChangesOneItHas', async () => {
    for (let index: number = 0; index < MAX_SECRETS_PER_DOCUMENT; index += 1) {
      await secrets.set(`doc/d/environment/e/v${index}`, 'x');
    }

    await expect(
      call(ApiClientChannel.SetSecret, 'doc/d/environment/e/one-more', 'x'),
    ).rejects.toThrow();
    await expect(call(ApiClientChannel.SetSecret, 'doc/d/environment/e/v0', 'y')).resolves.toBe(
      'stored',
    );
    await expect(call(ApiClientChannel.SetSecret, 'doc/other/environment/e/v', 'x')).resolves.toBe(
      'stored',
    );
  });

  it('forgetDocumentSecrets_forgetsThatDocumentsAndNoOthers', async () => {
    await secrets.set('doc/d/environment/e/v', 'x');
    await secrets.set('doc/d/auth/r/token', 'x');
    await secrets.set('doc/dd/environment/e/v', 'x');
    await secrets.set('global/g', 'x');

    expect(await call(ApiClientChannel.ForgetDocumentSecrets, 'd')).toBe(2);

    expect(
      await secrets.kept(['doc/dd/environment/e/v', 'global/g', 'doc/d/auth/r/token']),
    ).toEqual(['doc/dd/environment/e/v', 'global/g']);
  });

  it('claimDocument_onlyForADocumentMainOpenedThisSession', async () => {
    recordSessionDocument('/work/mine.api.json');

    await expect(
      call(ApiClientChannel.ClaimDocument, 'd', '/work/mine.api.json', 'open'),
    ).resolves.toEqual({
      status: 'new',
    });
    await expect(
      call(ApiClientChannel.ClaimDocument, 'd', '/work/never-opened.api.json', 'open'),
    ).rejects.toThrow();
    await expect(
      call(ApiClientChannel.ClaimDocument, '', '/work/mine.api.json', 'open'),
    ).rejects.toThrow();
    await expect(
      call(ApiClientChannel.ClaimDocument, 'd', '/work/mine.api.json', 'steal'),
    ).rejects.toThrow();
  });
});

describe('DISK_PATHS', () => {
  let folder: string;

  beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), 'api-document-paths-')));
  });

  it('gone_isTrue_onlyForAFileMissingFromAFolderStillThere', async () => {
    const present: string = join(folder, 'present.api.json');
    writeFileSync(present, '{}');

    expect(await DISK_PATHS.gone(join(folder, 'deleted.api.json'))).toBe(true);
    expect(await DISK_PATHS.gone(present)).toBe(false);
    expect(await DISK_PATHS.gone(join(folder, 'unmounted', 'mine.api.json'))).toBe(false);
  });

  it('canonical_followsALink_toTheOneFile', async () => {
    const target: string = join(folder, 'mine.api.json');
    const link: string = join(folder, 'link.api.json');
    writeFileSync(target, '{}');
    symlinkSync(target, link);

    expect(await DISK_PATHS.canonical(link)).toBe(target);
  });
});
