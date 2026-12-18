import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { logger } from '../logger';

/**
 * Describes a project this computer's user accepted for a workspace's board (#1681).
 */
export interface BoardProjectConsent {
  /**
   * Gets the login of the account that owns the project.
   */
  readonly owner: string;

  /**
   * Gets the project's number within that account.
   */
  readonly number: number;

  /**
   * Gets whether the user accepted that the project is public while the repository is private.
   */
  readonly publicAllowed: boolean;
}

/**
 * Keeps what a sync may send to, as this computer's user accepted it.
 */
export interface BoardProjectConsentSource {
  /**
   * Reads the project accepted for a workspace and its repository.
   * @param root The workspace's root.
   * @param repository The repository's board key.
   * @returns Returns what was accepted, or undefined for nothing.
   */
  get(root: string, repository: string): Promise<BoardProjectConsent | undefined>;

  /**
   * Accepts a project for a workspace and its repository, in place of any before.
   * @param root The workspace's root.
   * @param repository The repository's board key.
   * @param consent What is accepted.
   * @returns Returns a promise that settles once it is kept.
   */
  accept(root: string, repository: string, consent: BoardProjectConsent): Promise<void>;

  /**
   * Forgets what was accepted for a workspace and its repository.
   * @param root The workspace's root.
   * @param repository The repository's board key.
   * @returns Returns a promise that settles once it is forgotten.
   */
  forget(root: string, repository: string): Promise<void>;
}

/**
 * Keeps, in Studio's own data folder, which project this computer's user accepted for each workspace's
 * board (#1681). The link in `.studio/board.json` is committed, so anyone who can push sets it; a link
 * is acted on only once the user here created it, linked it, or said to use it, for that folder, that
 * repository and that project. Never in the repository, so a pull cannot grant it.
 */
export class BoardProjectConsents implements BoardProjectConsentSource {
  /**
   * Holds what was accepted, by workspace and repository, once read.
   */
  private consents: Map<string, BoardProjectConsent> | null = null;

  /**
   * Holds the write in flight, so writes land in order.
   */
  private writing: Promise<void> = Promise.resolve();

  /**
   * Initialises a new instance of the {@link BoardProjectConsents} class.
   * @param file The file they are kept in.
   */
  public constructor(private readonly file: string) {}

  /**
   * Reads the project accepted for a workspace and its repository.
   * @param root The workspace's root.
   * @param repository The repository's board key.
   * @returns Returns what was accepted, or undefined for nothing.
   */
  public async get(root: string, repository: string): Promise<BoardProjectConsent | undefined> {
    return (await this.load()).get(keyOf(root, repository));
  }

  /**
   * Accepts a project for a workspace and its repository, in place of any before.
   * @param root The workspace's root.
   * @param repository The repository's board key.
   * @param consent What is accepted.
   * @returns Returns a promise that settles once it is kept.
   */
  public async accept(
    root: string,
    repository: string,
    consent: BoardProjectConsent,
  ): Promise<void> {
    (await this.load()).set(keyOf(root, repository), {
      owner: consent.owner,
      number: consent.number,
      publicAllowed: consent.publicAllowed,
    });
    return this.save();
  }

  /**
   * Forgets what was accepted for a workspace and its repository.
   * @param root The workspace's root.
   * @param repository The repository's board key.
   * @returns Returns a promise that settles once it is forgotten.
   */
  public async forget(root: string, repository: string): Promise<void> {
    if ((await this.load()).delete(keyOf(root, repository))) {
      await this.save();
    }
  }

  /**
   * Reads the file the first time it is needed; a missing or unreadable one accepts nothing.
   * @returns Returns what was accepted.
   */
  private async load(): Promise<Map<string, BoardProjectConsent>> {
    if (this.consents !== null) {
      return this.consents;
    }
    const consents: Map<string, BoardProjectConsent> = new Map<string, BoardProjectConsent>();
    try {
      const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      for (const [key, value] of Object.entries(isRecord(raw) ? raw : {})) {
        const consent: BoardProjectConsent | null = consentOf(value);
        if (consent !== null) {
          consents.set(key, consent);
        }
      }
    } catch (error: unknown) {
      if (!(isRecord(error) && error['code'] === 'ENOENT')) {
        logger.warn('BoardProjectConsents', 'Could not read the accepted projects', error);
      }
    }
    this.consents ??= consents;
    return this.consents;
  }

  /**
   * Writes the file through a temporary one, after any write in flight.
   * @returns Returns a promise that settles once it is written.
   */
  private save(): Promise<void> {
    const json: string = JSON.stringify(Object.fromEntries(this.consents ?? []));
    this.writing = this.writing.then(async (): Promise<void> => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(`${this.file}.tmp`, json, 'utf8');
        await rename(`${this.file}.tmp`, this.file);
      } catch (error: unknown) {
        logger.error('BoardProjectConsents', 'Could not write the accepted projects', error);
      }
    });
    return this.writing;
  }
}

/**
 * Builds the key a consent is kept under: the folder and the repository, so a different repository in
 * the same folder, or the same repository in another folder, is asked about again.
 * @param root The workspace's root.
 * @param repository The repository's board key.
 * @returns Returns the key.
 */
function keyOf(root: string, repository: string): string {
  return `${root}\u0000${repository}`;
}

/**
 * Reads a consent out of the file.
 * @param value What the file held.
 * @returns Returns the consent, or null when it is not one.
 */
function consentOf(value: unknown): BoardProjectConsent | null {
  if (!isRecord(value)) {
    return null;
  }
  const { owner, number, publicAllowed } = value;
  return typeof owner === 'string' && typeof number === 'number' && Number.isInteger(number)
    ? { owner, number, publicAllowed: publicAllowed === true }
    : null;
}

/**
 * Determines whether a value is a plain record.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
