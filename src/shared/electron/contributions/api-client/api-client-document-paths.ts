import { realpath } from 'node:fs';
import { lstat, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { basename, dirname } from 'node:path';
import type { ApiDocumentClaim } from '@shared/api/api-client-channels';
import type { SecretFile } from './api-client-passphrases';

/**
 * Resolves a path by the system's own `realpath`, which also gives a case-insensitive file system's
 * stored case.
 */
const realpathNative: (path: string) => Promise<string> = promisify(realpath.native);

/**
 * The most documents remembered; the ones least recently claimed are dropped first.
 */
const MAX_DOCUMENTS: number = 5000;

/**
 * The most paths remembered for one document: the files the user let share its secrets.
 */
const MAX_PATHS: number = 20;

/**
 * Defines how paths are looked at on disk.
 */
export interface PathProbe {
  /**
   * Determines whether a file is gone from a folder that is still there: renamed, moved or deleted.
   * A file whose folder is missing too — an unmounted volume, a removed worktree — or that can't be
   * looked at is not gone: nothing says the id has left it.
   * @param path The file.
   * @returns Returns a promise resolving true only when it is.
   */
  gone(path: string): Promise<boolean>;

  /**
   * Gets a path's one spelling: links followed and, on a file system that ignores case, its case as
   * stored, so one file is never recorded as two.
   * @param path The path.
   * @returns Returns a promise resolving the path, or the path as given when it can't be resolved.
   */
  canonical(path: string): Promise<string>;
}

/**
 * Looks at paths on the real disk.
 */
export const DISK_PATHS: PathProbe = {
  gone: async (path: string): Promise<boolean> => {
    try {
      if (!(await stat(dirname(path))).isDirectory()) {
        return false;
      }
    } catch {
      // The folder is missing, or can't be looked at: nothing says the file left it.
      return false;
    }
    try {
      await lstat(path);
      return false;
    } catch (error: unknown) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  },
  canonical: async (path: string): Promise<string> => {
    try {
      return await realpathNative(path);
    } catch {
      return path;
    }
  },
};

/**
 * Remembers where each API document's id has been opened or saved (#1665), so the id a file carries
 * can't on its own be used to reach another document's secrets.
 *
 * A secret is kept under the id written in the file, so that moving or renaming the file keeps it.
 * But the id is in the file for anyone to copy: a file that borrows another's id would otherwise be
 * sent with that document's secrets, could overwrite them by typing into a secret field, and could
 * read one back by making a row plain. So main records the paths each id lives at, canonical. An id
 * opened at a new path while every file it was at is gone from a folder that is still there is a move,
 * and keeps its secrets; otherwise it is shared, and the renderer asks the user before using its
 * secrets, minting a new id when the user says no.
 *
 * Paths are not secrets: the file is plain JSON in the profile.
 */
export class ApiDocumentPaths {
  /**
   * Holds the paths of each id, or null until read.
   */
  private paths: Map<string, readonly string[]> | null = null;

  /**
   * Initializes a new instance of the {@link ApiDocumentPaths} class.
   * @param file The file the paths are kept in.
   * @param probe Looks at paths on disk.
   */
  public constructor(
    private readonly file: SecretFile,
    private readonly probe: PathProbe,
  ) {}

  /**
   * Records that a document was opened or saved at a path, and says whether another file shares its
   * id. A save is the user's own doing, a copy made with Save As included, so it is recorded without a
   * question.
   * @param id The document's own id.
   * @param written Where it was opened or saved, as main was given it.
   * @param mode Whether it was opened or saved.
   * @returns Returns a promise resolving what is known of the id.
   */
  public async claim(
    id: string,
    written: string,
    mode: 'open' | 'save',
  ): Promise<ApiDocumentClaim> {
    const path: string = await this.probe.canonical(written);
    const paths: Map<string, readonly string[]> = await this.load();
    const known: readonly string[] = paths.get(id) ?? [];
    if (known.includes(path)) {
      await this.remember(id, known);
      return { status: 'known' };
    }
    if (known.length === 0 || mode === 'save') {
      await this.remember(id, [...known, path]);
      return { status: known.length === 0 ? 'new' : 'known' };
    }
    const remaining: string[] = [];
    for (const other of known) {
      if (!(await this.probe.gone(other))) {
        remaining.push(other);
      }
    }
    if (remaining.length === 0) {
      await this.remember(id, [path]);
      return { status: 'moved' };
    }
    await this.remember(id, remaining);
    return { status: 'shared', otherName: basename(remaining[remaining.length - 1]) };
  }

  /**
   * Records that the user let a document at a path share the secrets of the other files with its id.
   * @param id The document's own id.
   * @param written Where it was opened, as main was given it.
   * @returns Returns a promise resolving once recorded.
   */
  public async share(id: string, written: string): Promise<void> {
    const path: string = await this.probe.canonical(written);
    const known: readonly string[] = (await this.load()).get(id) ?? [];
    await this.remember(id, known.includes(path) ? known : [...known, path]);
  }

  /**
   * Stores an id's paths, as the most recently claimed.
   * @param id The id.
   * @param known Its paths.
   * @returns Returns a promise resolving once written.
   */
  private async remember(id: string, known: readonly string[]): Promise<void> {
    const paths: Map<string, readonly string[]> = await this.load();
    paths.delete(id);
    paths.set(id, known.slice(-MAX_PATHS));
    while (paths.size > MAX_DOCUMENTS) {
      paths.delete(paths.keys().next().value!);
    }
    await this.file.write(Buffer.from(JSON.stringify(Object.fromEntries(paths)), 'utf8'));
  }

  /**
   * Reads the paths, once. A file that can't be read is treated as empty: every id is then new to
   * this computer, which asks nothing and shares nothing it shouldn't.
   * @returns Returns a promise resolving the paths.
   */
  private async load(): Promise<Map<string, readonly string[]>> {
    if (this.paths !== null) {
      return this.paths;
    }
    const loaded: Map<string, readonly string[]> = new Map<string, readonly string[]>();
    try {
      const data: Buffer | null = await this.file.read();
      const parsed: unknown = data === null ? {} : JSON.parse(data.toString('utf8'));
      if (typeof parsed === 'object' && parsed !== null) {
        for (const [id, list] of Object.entries(parsed)) {
          if (Array.isArray(list)) {
            loaded.set(
              id,
              list.filter((entry: unknown): entry is string => typeof entry === 'string'),
            );
          }
        }
      }
    } catch {
      // Unreadable: treated as empty, as above.
    }
    this.paths = loaded;
    return loaded;
  }
}
