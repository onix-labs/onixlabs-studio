import type { ApiPassphraseKeeping } from '@shared/api/api-client-channels';

/**
 * The part of Electron's `safeStorage` the passphrases are kept with.
 */
export interface SecretStorage {
  /**
   * Determines whether the system can encrypt for this user.
   * @returns Returns true when it can.
   */
  isEncryptionAvailable(): boolean;

  /**
   * Encrypts text for this user.
   * @param plaintext The text.
   * @returns Returns the encrypted bytes.
   */
  encryptString(plaintext: string): Buffer;

  /**
   * Decrypts what {@link encryptString} wrote.
   * @param encrypted The encrypted bytes.
   * @returns Returns the text.
   */
  decryptString(encrypted: Buffer): string;
}

/**
 * The file the encrypted passphrases are kept in.
 */
export interface SecretFile {
  /**
   * Reads the file.
   * @returns Returns a promise resolving its bytes, or null when there is none.
   */
  read(): Promise<Buffer | null>;

  /**
   * Replaces the file, readable by this user only.
   * @param data The bytes.
   * @returns Returns a promise resolving once written.
   */
  write(data: Buffer): Promise<void>;

  /**
   * Removes the file.
   * @returns Returns a promise resolving once removed.
   */
  remove(): Promise<void>;
}

/**
 * Keeps the passphrases of client certificates' keys and PFX files, under the file each unlocks, the
 * way AI keys are kept (`ai-auth-manager.ts`): encrypted with the system's secure storage into one
 * file in the profile, never in settings or a collection file, never logged, and never sent to the
 * renderer or the agent once given.
 *
 * Where the system has no secure storage (a Linux desktop without a keyring) a passphrase is kept in
 * memory only, until Studio quits, and the renderer asks for it again at the next launch.
 *
 * Proxy passwords are kept by a second store of this kind, in a file of their own, named by the
 * proxy and username they sign in with rather than by a file.
 */
export class ApiPassphrases {
  /**
   * Holds the passphrases kept for this session only.
   */
  private readonly session: Map<string, string> = new Map<string, string>();

  /**
   * Holds the stored passphrases once read, or null until they are.
   */
  private stored: Map<string, string> | null = null;

  /**
   * Initializes a new instance of the {@link ApiPassphrases} class.
   * @param storage Resolves the system's secure storage, when it is first needed.
   * @param file The file the encrypted passphrases are kept in.
   */
  public constructor(
    private readonly storage: () => Promise<SecretStorage>,
    private readonly file: SecretFile,
  ) {}

  /**
   * Determines whether a passphrase given now is kept across launches.
   * @returns Returns a promise resolving true when the system has secure storage.
   */
  public async persistent(): Promise<boolean> {
    return (await this.storage()).isEncryptionAvailable();
  }

  /**
   * Finds the passphrase of a file.
   * @param path The key or PFX file.
   * @returns Returns a promise resolving the passphrase, or undefined when none is kept.
   */
  public async get(path: string): Promise<string | undefined> {
    return this.session.get(path) ?? (await this.load()).get(path);
  }

  /**
   * Lists which of some files have a passphrase kept.
   * @param paths The files.
   * @returns Returns a promise resolving those that have one.
   */
  public async kept(paths: readonly string[]): Promise<readonly string[]> {
    const stored: ReadonlyMap<string, string> = await this.load();
    return paths.filter((path: string): boolean => this.session.has(path) || stored.has(path));
  }

  /**
   * Keeps the passphrase of a file: in secure storage where there is some, else until Studio quits.
   * @param path The key or PFX file.
   * @param passphrase The passphrase.
   * @returns Returns a promise resolving where it is kept.
   */
  public async set(path: string, passphrase: string): Promise<ApiPassphraseKeeping> {
    const storage: SecretStorage = await this.storage();
    if (!storage.isEncryptionAvailable()) {
      this.session.set(path, passphrase);
      return 'session';
    }
    const stored: Map<string, string> = await this.load();
    stored.set(path, passphrase);
    // Kept in one place: one given before secure storage came back is superseded, not shadowed.
    this.session.delete(path);
    await this.save(storage, stored);
    return 'stored';
  }

  /**
   * Forgets the passphrase of a file, wherever it was kept.
   * @param path The key or PFX file.
   * @returns Returns a promise resolving once forgotten.
   */
  public async forget(path: string): Promise<void> {
    this.session.delete(path);
    const stored: Map<string, string> = await this.load();
    if (stored.delete(path)) {
      await this.save(await this.storage(), stored);
    }
  }

  /**
   * Counts the entries kept, wherever, whose names start with a prefix.
   * @param prefix The prefix.
   * @returns Returns a promise resolving how many.
   */
  public async countWith(prefix: string): Promise<number> {
    const names: Set<string> = new Set<string>([
      ...this.session.keys(),
      ...(await this.load()).keys(),
    ]);
    return [...names].filter((name: string): boolean => name.startsWith(prefix)).length;
  }

  /**
   * Forgets every entry, wherever it was kept, whose name starts with a prefix.
   * @param prefix The prefix.
   * @returns Returns a promise resolving how many were forgotten.
   */
  public async forgetWith(prefix: string): Promise<number> {
    let forgotten: number = 0;
    for (const name of [...this.session.keys()]) {
      if (name.startsWith(prefix)) {
        this.session.delete(name);
        forgotten += 1;
      }
    }
    const stored: Map<string, string> = await this.load();
    const gone: readonly string[] = [...stored.keys()].filter((name: string): boolean =>
      name.startsWith(prefix),
    );
    for (const name of gone) {
      stored.delete(name);
    }
    if (gone.length > 0) {
      await this.save(await this.storage(), stored);
    }
    return forgotten + gone.length;
  }

  /**
   * Reads the stored passphrases, once. A file that cannot be decrypted (secure storage gone, or the
   * profile copied from another user) is treated as empty: the user is asked again, which is what
   * they would have to do anyway.
   * @returns Returns a promise resolving the stored passphrases.
   */
  private async load(): Promise<Map<string, string>> {
    if (this.stored !== null) {
      return this.stored;
    }
    const loaded: Map<string, string> = new Map<string, string>();
    const storage: SecretStorage = await this.storage();
    if (!storage.isEncryptionAvailable()) {
      // Not kept: the file may hold passphrases that can be read once secure storage is back, and an
      // empty read kept here would have the next one stored then write over them.
      return loaded;
    }
    const encrypted: Buffer | null = await this.file.read();
    if (encrypted !== null) {
      try {
        const parsed: unknown = JSON.parse(storage.decryptString(encrypted));
        if (typeof parsed === 'object' && parsed !== null) {
          for (const [path, passphrase] of Object.entries(parsed)) {
            if (typeof passphrase === 'string') {
              loaded.set(path, passphrase);
            }
          }
        }
      } catch {
        // Unreadable: treated as empty, as above. Nothing about it is logged, the contents least.
      }
    }
    this.stored = loaded;
    return loaded;
  }

  /**
   * Writes the stored passphrases, or removes the file when there are none.
   * @param storage The system's secure storage.
   * @param stored The passphrases.
   * @returns Returns a promise resolving once written.
   */
  private async save(storage: SecretStorage, stored: ReadonlyMap<string, string>): Promise<void> {
    if (stored.size === 0) {
      await this.file.remove();
      return;
    }
    await this.file.write(storage.encryptString(JSON.stringify(Object.fromEntries(stored))));
  }
}
