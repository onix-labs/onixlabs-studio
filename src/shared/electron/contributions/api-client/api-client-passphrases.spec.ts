import { Buffer } from 'node:buffer';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiPassphrases, SecretFile, SecretStorage } from './api-client-passphrases';

/**
 * A stand-in for Electron's safeStorage: reversible, and recognisably not plain text.
 */
class FakeSafeStorage implements SecretStorage {
  /**
   * Holds whether the system can encrypt.
   */
  public available: boolean = true;

  /**
   * Reports whether the system can encrypt.
   * @returns Returns {@link available}.
   */
  public isEncryptionAvailable(): boolean {
    return this.available;
  }

  /**
   * Encrypts, here by reversing the base64 of the text.
   * @param plaintext The text.
   * @returns Returns the bytes.
   */
  public encryptString(plaintext: string): Buffer {
    return Buffer.from(Buffer.from(plaintext).toString('base64').split('').reverse().join(''));
  }

  /**
   * Decrypts what {@link encryptString} wrote.
   * @param encrypted The bytes.
   * @returns Returns the text.
   */
  public decryptString(encrypted: Buffer): string {
    return Buffer.from(encrypted.toString().split('').reverse().join(''), 'base64').toString();
  }
}

/**
 * A stand-in for the file in the profile.
 */
class MemoryFile implements SecretFile {
  /**
   * Holds the file's bytes, or null for no file.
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

describe('ApiPassphrases', () => {
  let storage: FakeSafeStorage;
  let file: MemoryFile;
  let passphrases: ApiPassphrases;

  /**
   * Builds a store over the fakes, as a fresh launch would.
   * @returns Returns the store.
   */
  function launch(): ApiPassphrases {
    return new ApiPassphrases((): Promise<SecretStorage> => Promise.resolve(storage), file);
  }

  beforeEach(() => {
    storage = new FakeSafeStorage();
    file = new MemoryFile();
    passphrases = launch();
  });

  it('set_withSecureStorage_keepsItEncrypted_acrossLaunches', async () => {
    expect(await passphrases.set('/certs/client.key', 'hunter2')).toBe('stored');

    expect(file.data).not.toBeNull();
    expect(file.data!.toString()).not.toContain('hunter2');
    expect(file.data!.toString()).not.toContain('/certs/client.key');
    expect(await launch().get('/certs/client.key')).toBe('hunter2');
  });

  it('set_withoutSecureStorage_keepsItForTheSessionOnly', async () => {
    storage.available = false;

    expect(await passphrases.persistent()).toBe(false);
    expect(await passphrases.set('/certs/client.key', 'hunter2')).toBe('session');

    expect(file.data).toBeNull();
    expect(await passphrases.get('/certs/client.key')).toBe('hunter2');
    expect(await launch().get('/certs/client.key')).toBeUndefined();
  });

  it('kept_reportsOnlyWhichFilesHaveOne', async () => {
    await passphrases.set('/a.key', 'one');

    expect(await passphrases.kept(['/a.key', '/b.key'])).toEqual(['/a.key']);
  });

  it('forget_removesIt_andTheFileWhenItWasTheLast', async () => {
    await passphrases.set('/a.key', 'one');
    await passphrases.set('/b.key', 'two');

    await passphrases.forget('/a.key');
    expect(await launch().get('/a.key')).toBeUndefined();
    expect(await launch().get('/b.key')).toBe('two');

    await passphrases.forget('/b.key');
    expect(file.data).toBeNull();
  });

  it('get_whenTheFileCannotBeDecrypted_treatsItAsEmpty', async () => {
    file.data = Buffer.from('not what safeStorage wrote');

    expect(await passphrases.get('/a.key')).toBeUndefined();
  });

  it('aReadWhileSecureStorageWasAway_doesNotLeadToTheStoredOnesBeingOverwritten', async () => {
    await passphrases.set('/a.key', 'one');
    storage.available = false;
    const later: ApiPassphrases = launch();
    expect(await later.get('/a.key')).toBeUndefined();

    storage.available = true;
    await later.set('/b.key', 'two');

    expect(await launch().get('/a.key')).toBe('one');
    expect(await launch().get('/b.key')).toBe('two');
  });

  it('get_whenSecureStorageHasGone_doesNotReadTheFile', async () => {
    await passphrases.set('/a.key', 'one');
    storage.available = false;

    expect(await launch().get('/a.key')).toBeUndefined();
  });
});
