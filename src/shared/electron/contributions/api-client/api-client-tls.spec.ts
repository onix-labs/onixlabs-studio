import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, rootCertificates } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiClientCertificate, ResolvedTls } from '@shared/api/api-client-types';
import {
  CertificateSource,
  MAX_CERTIFICATE_BYTES,
  PassphraseNeededError,
  readCertificateFile,
  TlsConnectionOptions,
  TlsMaterial,
} from './api-client-tls';
import {
  hasOpenssl,
  makeTestPki,
  pkiFile,
  RunOpenssl,
  TEST_PASSPHRASE,
  TestPki,
} from './test-pki.testing';

/**
 * Runs `openssl` for the test certificates. Here, in the spec, because only specs and the launcher
 * may start programs in the main process's source (#1504).
 * @param args The arguments.
 * @param folder The folder to run it in.
 */
const openssl: RunOpenssl = (args: readonly string[], folder: string): void => {
  execFileSync('openssl', args, { cwd: folder, stdio: 'ignore' });
};

/**
 * A certificate source over a map of files, counting what it reads.
 */
class FakeSource implements CertificateSource {
  /**
   * Holds how many times each file was read.
   */
  public readonly reads: Map<string, number> = new Map<string, number>();

  /**
   * Initializes a new instance of the {@link FakeSource} class.
   * @param files The files, by path.
   * @param passphrases The passphrases kept, by path.
   */
  public constructor(
    private readonly files: ReadonlyMap<string, Buffer>,
    private readonly passphrases: ReadonlyMap<string, string> = new Map<string, string>(),
  ) {}

  /**
   * Reads a file.
   * @param path The path.
   * @returns Returns its bytes.
   */
  public read(path: string): Promise<Buffer> {
    this.reads.set(path, (this.reads.get(path) ?? 0) + 1);
    const file: Buffer | undefined = this.files.get(path);
    return file === undefined ? Promise.reject(new Error(`no ${path}`)) : Promise.resolve(file);
  }

  /**
   * Finds a passphrase.
   * @param path The path.
   * @returns Returns the passphrase, or undefined.
   */
  public passphrase(path: string): Promise<string | undefined> {
    return Promise.resolve(this.passphrases.get(path));
  }
}

/**
 * Builds TLS with nothing in it, then the given values.
 * @param values The fields to set.
 * @returns Returns the TLS.
 */
function tls(values: Partial<ResolvedTls> = {}): ResolvedTls {
  return { clientCertificates: [], caPaths: [], ...values };
}

describe('TlsMaterial.optionsFor', () => {
  it('optionsFor_withNothingConfigured_onlySaysWhetherToVerify', async () => {
    const material: TlsMaterial = new TlsMaterial(tls(), new FakeSource(new Map()));

    expect(await material.optionsFor(new URL('https://a.test/'), true)).toEqual({
      rejectUnauthorized: true,
    });
    expect(await material.optionsFor(new URL('https://a.test/'), false)).toEqual({
      rejectUnauthorized: false,
    });
  });

  it('optionsFor_addsTheAuthorities_toNodesOwn_readingThemOnce', async () => {
    const source: FakeSource = new FakeSource(new Map([['/ca.pem', Buffer.from('CA')]]));
    const material: TlsMaterial = new TlsMaterial(tls({ caPaths: ['/ca.pem'] }), source);

    const first: TlsConnectionOptions = await material.optionsFor(new URL('https://a.test/'), true);
    await material.optionsFor(new URL('https://b.test/'), true);

    expect(first.ca).toHaveLength(rootCertificates.length + 1);
    expect(first.ca?.slice(0, rootCertificates.length)).toEqual(rootCertificates);
    expect(first.ca?.at(-1)?.toString()).toBe('CA');
    expect(source.reads.get('/ca.pem')).toBe(1);
  });

  it('optionsFor_aHostNoCertificateCovers_showsNone', async () => {
    const certificate: ApiClientCertificate = {
      id: 'c',
      host: 'other.test',
      format: 'pem',
      certPath: '/c.pem',
      keyPath: '/c.key',
    };
    const source: FakeSource = new FakeSource(new Map());
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate] }),
      source,
    );

    const options: TlsConnectionOptions = await material.optionsFor(
      new URL('https://a.test/'),
      true,
    );

    expect(options.cert).toBeUndefined();
    expect(source.reads.size).toBe(0);
  });

  it('optionsFor_anIncompleteCertificate_isPassedOver', async () => {
    const material: TlsMaterial = new TlsMaterial(
      tls({
        clientCertificates: [
          { id: 'c', host: 'a.test', format: 'pem', certPath: '/c.pem', keyPath: '' },
        ],
      }),
      new FakeSource(new Map()),
    );

    expect((await material.optionsFor(new URL('https://a.test/'), true)).cert).toBeUndefined();
  });
});

describe.skipIf(!hasOpenssl(openssl))('TlsMaterial with real certificates', () => {
  let pki: TestPki;

  /**
   * Builds a certificate for `a.test`.
   * @param values The fields to set.
   * @returns Returns the certificate.
   */
  function certificate(values: Partial<ApiClientCertificate> = {}): ApiClientCertificate {
    return {
      id: 'c',
      host: 'a.test',
      format: 'pem',
      certPath: pki.clientCert,
      keyPath: pki.clientKey,
      ...values,
    };
  }

  /**
   * Builds a source over the test PKI's files.
   * @param passphrases The passphrases kept.
   * @returns Returns the source.
   */
  function source(passphrases: ReadonlyMap<string, string> = new Map()): FakeSource {
    return new FakeSource(
      new Map(
        [pki.clientCert, pki.clientKey, pki.lockedClientKey, pki.clientPfx].map(
          (path: string): [string, Buffer] => [path, pkiFile(path)],
        ),
      ),
      passphrases,
    );
  }

  beforeAll(() => {
    pki = makeTestPki(openssl);
  });

  afterAll(() => {
    rmSync(pki.folder, { recursive: true, force: true });
  });

  it('optionsFor_aPemCertificate_showsItsCertificateAndKey', async () => {
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate()] }),
      source(),
    );

    const options: TlsConnectionOptions = await material.optionsFor(
      new URL('https://a.test/'),
      true,
    );

    expect(options.cert?.equals(pkiFile(pki.clientCert))).toBe(true);
    expect(options.key?.equals(pkiFile(pki.clientKey))).toBe(true);
    expect(options.passphrase).toBeUndefined();
  });

  it('optionsFor_aLockedKeyWithoutItsPassphrase_asksForIt_byFile', async () => {
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate({ keyPath: pki.lockedClientKey })] }),
      source(),
    );

    const failure: unknown = await material
      .optionsFor(new URL('https://a.test/'), true)
      .catch((error: unknown): unknown => error);

    expect(failure).toBeInstanceOf(PassphraseNeededError);
    expect((failure as PassphraseNeededError).path).toBe(pki.lockedClientKey);
    expect((failure as PassphraseNeededError).wrong).toBe(false);
  });

  it('optionsFor_aLockedKeyWithAWrongPassphrase_saysItIsWrong_withoutSayingIt', async () => {
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate({ keyPath: pki.lockedClientKey })] }),
      source(new Map([[pki.lockedClientKey, 'not it']])),
    );

    const failure: unknown = await material
      .optionsFor(new URL('https://a.test/'), true)
      .catch((error: unknown): unknown => error);

    expect(failure).toBeInstanceOf(PassphraseNeededError);
    expect((failure as PassphraseNeededError).wrong).toBe(true);
    expect((failure as Error).message).not.toContain('not it');
  });

  it('optionsFor_aWrongPassphraseThatDecryptsToGarbage_stillSaysItIsWrong', async () => {
    // About one wrong passphrase in 256 passes the decryption's padding check, and the key then fails
    // to parse rather than to decrypt. Find one for this run's key, so the case is not left to chance.
    const lockedKey: Buffer = pkiFile(pki.lockedClientKey);
    const garbling: string | undefined = Array.from(
      { length: 20_000 },
      (_: unknown, index: number): string => `wrong-${index}`,
    ).find((candidate: string): boolean => {
      try {
        createSecureContext({
          cert: pkiFile(pki.clientCert),
          key: lockedKey,
          passphrase: candidate,
        });
        return false;
      } catch (error: unknown) {
        return !/bad[ _]decrypt/i.test(error instanceof Error ? error.message : String(error));
      }
    });
    expect(garbling).toBeDefined();
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate({ keyPath: pki.lockedClientKey })] }),
      source(new Map([[pki.lockedClientKey, garbling!]])),
    );

    const failure: unknown = await material
      .optionsFor(new URL('https://a.test/'), true)
      .catch((error: unknown): unknown => error);

    expect(failure).toBeInstanceOf(PassphraseNeededError);
    expect((failure as PassphraseNeededError).wrong).toBe(true);
  });

  it('optionsFor_aLockedKeyWithItsPassphrase_unlocksIt', async () => {
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate({ keyPath: pki.lockedClientKey })] }),
      source(new Map([[pki.lockedClientKey, TEST_PASSPHRASE]])),
    );

    const options: TlsConnectionOptions = await material.optionsFor(
      new URL('https://a.test/'),
      true,
    );

    expect(options.passphrase).toBe(TEST_PASSPHRASE);
  });

  it('optionsFor_aPfxFile_isUnlockedWithItsPassphrase_orAskedFor', async () => {
    const pfx: ApiClientCertificate = certificate({
      format: 'pfx',
      certPath: pki.clientPfx,
      keyPath: '',
    });
    const locked: TlsMaterial = new TlsMaterial(tls({ clientCertificates: [pfx] }), source());
    const unlocked: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [pfx] }),
      source(new Map([[pki.clientPfx, TEST_PASSPHRASE]])),
    );

    await expect(locked.optionsFor(new URL('https://a.test/'), true)).rejects.toBeInstanceOf(
      PassphraseNeededError,
    );
    expect((await unlocked.optionsFor(new URL('https://a.test/'), true)).pfx).toBeDefined();
  });

  it('optionsFor_entriesSharingAnId_eachShowTheirOwnFiles', async () => {
    // The id is the collection file's to choose; what was read is remembered by the files themselves.
    const material: TlsMaterial = new TlsMaterial(
      tls({
        clientCertificates: [
          certificate({ id: 'same', host: 'a.test' }),
          certificate({
            id: 'same',
            host: 'b.test',
            format: 'pfx',
            certPath: pki.clientPfx,
            keyPath: '',
          }),
        ],
      }),
      source(new Map([[pki.clientPfx, TEST_PASSPHRASE]])),
    );

    const a: TlsConnectionOptions = await material.optionsFor(new URL('https://a.test/'), true);
    const b: TlsConnectionOptions = await material.optionsFor(new URL('https://b.test/'), true);

    expect(a.cert).toBeDefined();
    expect(a.pfx).toBeUndefined();
    expect(b.pfx).toBeDefined();
    expect(b.cert).toBeUndefined();
  });

  it('optionsFor_aKeyThatIsNotTheCertificates_failsByName', async () => {
    const material: TlsMaterial = new TlsMaterial(
      tls({ clientCertificates: [certificate({ keyPath: pki.clientCert })] }),
      source(),
    );

    await expect(material.optionsFor(new URL('https://a.test/'), true)).rejects.toThrow(
      "The client certificate for a.test can't be used",
    );
  });
});

describe('readCertificateFile', () => {
  let folder: string;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'studio-cert-read-'));
    writeFileSync(join(folder, 'ok.pem'), 'PEM');
    writeFileSync(join(folder, 'big.pem'), Buffer.alloc(MAX_CERTIFICATE_BYTES + 1));
    mkdirSync(join(folder, 'folder.pem'));
  });

  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('readCertificateFile_readsARegularFile', async () => {
    expect((await readCertificateFile(join(folder, 'ok.pem'))).toString()).toBe('PEM');
  });

  it.skipIf(process.platform === 'win32')(
    'readCertificateFile_aFifo_isRefusedWithoutWaitingForAWriter',
    async () => {
      const fifo: string = join(folder, 'fifo.pem');
      execFileSync('mkfifo', [fifo]);

      await expect(readCertificateFile(fifo)).rejects.toThrow('not a file');
    },
  );

  it('readCertificateFile_refusesARelativePath_aFolder_andSomethingTooBig', async () => {
    await expect(readCertificateFile('ok.pem')).rejects.toThrow('absolute path');
    await expect(readCertificateFile(join(folder, 'folder.pem'))).rejects.toThrow('not a file');
    await expect(readCertificateFile(join(folder, 'big.pem'))).rejects.toThrow('too big');
  });
});
