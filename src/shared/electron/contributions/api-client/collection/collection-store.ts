import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import type { IpcMainInvokeEvent, SaveDialogReturnValue, WebContents } from 'electron';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import { API_DOCUMENT_KIND, ApiDocument } from '@shared/api/api-client-types';
import {
  ApiCollectionReadOutcome,
  ApiCollectionSaveOutcome,
  isCollectionRootName,
  OPENCOLLECTION_ROOT_FILE,
} from '@shared/api/api-collections';
import { migrateApiDocument } from '@shared/api/api-document-migration';
import { withoutSecretValues } from '@shared/api/api-secrets';
import { isAbsoluteFilePath } from '@shared/api/api-tls';
import { showSaveDialog } from '../../../dialog-parent';
import { isSessionDocument, recordSessionDocument } from '../../../session-documents';
import type { ContributionContext } from '../../main-contribution';
import { readYaml } from '../import/yaml-reader';
import { asObject, prop, sanitize, Untrusted } from '../import/untrusted';
import {
  COLLECTION_FILE_EXTENSION,
  CollectionFile,
  collectionFiles,
  CollectionReadError,
  FOLDER_FILE,
  readCollectionFiles,
} from './collection-format';

/**
 * The most files a collection folder is read with.
 */
export const MAX_COLLECTION_FILES: number = 5000;

/**
 * The largest one file of a collection may be, in bytes.
 */
export const MAX_COLLECTION_FILE_BYTES: number = 4 * 1024 * 1024;

/**
 * The most a collection's files may hold together, in bytes.
 */
const MAX_COLLECTION_BYTES: number = 64 * 1024 * 1024;

/**
 * How deep folders are read below the collection's own.
 */
const MAX_FOLDER_DEPTH: number = 32;

/**
 * The longest path accepted from the renderer.
 */
const MAX_PATH_LENGTH: number = 4096;

/**
 * The keys a file has to be a request of a collection's rather than some other YAML file that
 * happens to be in the folder.
 */
const ITEM_KEYS: readonly string[] = ['info', 'http', 'graphql', 'websocket', 'grpc'];

/**
 * Asks the user where to save a collection.
 * @param sender The window that asked.
 * @param defaultPath The folder suggested.
 * @returns Returns a promise resolving the path chosen, or null when cancelled.
 */
export type CollectionFolderPicker = (
  sender: WebContents,
  defaultPath: string,
) => Promise<string | null>;

/**
 * Asks where to save a collection in the system's save dialog.
 * @param sender The window that asked.
 * @param defaultPath The folder suggested.
 * @returns Returns a promise resolving the path chosen, or null when cancelled.
 */
async function dialogPicker(sender: WebContents, defaultPath: string): Promise<string | null> {
  const result: SaveDialogReturnValue = await showSaveDialog(sender, undefined, {
    defaultPath,
    title: 'Save Collection Folder',
    buttonLabel: 'Save',
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  return result.canceled || result.filePath === undefined || result.filePath === ''
    ? null
    : result.filePath;
}

/**
 * Determines whether a value is the absolute path of a collection's `opencollection.yml`.
 * @param value The value.
 * @returns Returns true when it is.
 */
function isRootPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PATH_LENGTH &&
    isAbsoluteFilePath(value) &&
    isCollectionRootName(value)
  );
}

/**
 * Reads a document sent by the renderer, which is untrusted: only one that looks like a document is
 * written, cleaned as an opened file is. Every secret's value is emptied when it is written, whatever it says.
 * @param value The value sent.
 * @returns Returns the document, or undefined when it isn't one.
 */
function documentOf(value: unknown): ApiDocument | undefined {
  const candidate: Partial<ApiDocument> | undefined =
    typeof value === 'object' && value !== null ? value : undefined;
  if (
    candidate?.kind !== API_DOCUMENT_KIND ||
    !Array.isArray(candidate.folders) ||
    !Array.isArray(candidate.requests) ||
    !Array.isArray(candidate.environments)
  ) {
    return undefined;
  }
  return migrateApiDocument(candidate as ApiDocument);
}

/**
 * Strips the extension a chosen folder name was given, so `Orders.yml` or `orders.api.json` saves as
 * the folder `Orders` or `orders`.
 * @param path The path chosen.
 * @returns Returns the folder's path.
 */
function folderOf(path: string): string {
  const lower: string = path.toLowerCase();
  for (const suffix of ['.api.json', '.json', '.yml', '.yaml']) {
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      return path.slice(0, -suffix.length);
    }
  }
  return path;
}

/**
 * Determines whether something is at a path, without following a link.
 * @param path The path.
 * @returns Returns a promise resolving what is there, or null for nothing.
 */
async function statOf(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch {
    return null;
  }
}

/**
 * The files of a collection folder as read: their values, and which they are.
 */
interface ScannedFolder {
  /**
   * Gets each file's value, by its path within the folder.
   */
  readonly values: Map<string, Untrusted>;

  /**
   * Gets each file's text as read, by its path within the folder, so an unchanged one isn't written.
   */
  readonly texts: Map<string, string>;
}

/**
 * Saves and opens API documents as OpenCollection folders (#1675): the main process's half of the
 * format, since only it reaches the disk.
 *
 * Each channel is bounded by what the main process itself did this session. A folder is read only
 * beside an `opencollection.yml` the main process read or wrote — the file the user opened — as the
 * `.env` file beside a document is. A save writes only inside that folder, only files of the
 * collection's own, and removes only files this session read as the collection's or wrote: a YAML
 * file of the user's that happens to be in the folder is never read as a request, never written
 * over, and never removed. A new folder is chosen in main's own save dialog, so the renderer can't
 * name a place to write.
 */
export class ApiCollectionChannels {
  /**
   * Holds, for each collection folder by its resolved path, the files of it this session read or
   * wrote: the only ones a later save may remove.
   */
  private readonly owned: Map<string, Set<string>> = new Map<string, Set<string>>();

  /**
   * Initializes a new instance of the {@link ApiCollectionChannels} class.
   * @param pick Asks where to save a new collection; the system's save dialog by default.
   */
  public constructor(private readonly pick: CollectionFolderPicker = dialogPicker) {}

  /**
   * Wires the channels.
   * @param context The surface the contribution reaches the application through.
   */
  public activate(context: ContributionContext): void {
    context.handle(
      ApiClientChannel.ReadCollection,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiCollectionReadOutcome> => {
        const path: unknown = args[0];
        if (!isRootPath(path) || !isSessionDocument(path)) {
          throw new Error('Not a collection opened this session');
        }
        const outcome: ApiCollectionReadOutcome = await this.read(path);
        context.log.info('Read a collection folder', {
          path,
          outcome: outcome.kind,
          ...(outcome.kind === 'read'
            ? { requests: outcome.document.requests.length }
            : { detail: outcome.detail }),
        });
        return outcome;
      },
    );
    context.handle(
      ApiClientChannel.SaveCollection,
      async (_event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiCollectionSaveOutcome> => {
        const [path, value] = args;
        const document: ApiDocument | undefined = documentOf(value);
        if (!isRootPath(path) || !isSessionDocument(path) || document === undefined) {
          throw new Error('Not a collection opened this session');
        }
        const outcome: ApiCollectionSaveOutcome = await this.write(dirname(path), document);
        this.logSave(context, outcome);
        return outcome;
      },
    );
    context.handle(
      ApiClientChannel.SaveCollectionAs,
      async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<ApiCollectionSaveOutcome> => {
        const [value, suggested] = args;
        const document: ApiDocument | undefined = documentOf(value);
        if (document === undefined) {
          throw new Error('Not an API document');
        }
        const name: string =
          typeof suggested === 'string' && suggested.length <= MAX_PATH_LENGTH
            ? suggested
            : 'Untitled';
        const chosen: string | null = await this.pick(event.sender, name);
        if (chosen === null) {
          return { kind: 'cancelled' };
        }
        const outcome: ApiCollectionSaveOutcome = await this.saveNew(folderOf(chosen), document);
        this.logSave(context, outcome);
        return outcome;
      },
    );
  }

  /**
   * Logs how a save went: where, and how many files changed; never what they hold.
   * @param context The contribution context.
   * @param outcome How it went.
   */
  private logSave(context: ContributionContext, outcome: ApiCollectionSaveOutcome): void {
    context.log.info('Saved a collection folder', {
      outcome: outcome.kind,
      ...(outcome.kind === 'saved'
        ? { path: outcome.path, written: outcome.written.length, removed: outcome.removed.length }
        : {}),
      ...(outcome.kind === 'occupied' || outcome.kind === 'failed'
        ? { detail: outcome.detail }
        : {}),
    });
  }

  /**
   * Reads a collection folder.
   * @param rootFile The absolute path of its `opencollection.yml`.
   * @returns Returns a promise resolving how it went.
   */
  public async read(rootFile: string): Promise<ApiCollectionReadOutcome> {
    const folder: string = dirname(rootFile);
    let scanned: ScannedFolder;
    try {
      scanned = await this.scan(folder);
    } catch (error: unknown) {
      return { kind: 'failed', detail: error instanceof Error ? error.message : String(error) };
    }
    const read: ApiDocument | CollectionReadError = readCollectionFiles(scanned.values);
    if (typeof read === 'string') {
      return { kind: read };
    }
    this.owned.set(resolve(folder), new Set<string>(scanned.values.keys()));
    return { kind: 'read', document: migrateApiDocument(read) };
  }

  /**
   * Reads every file of a collection folder that is the collection's: its `opencollection.yml`, each
   * folder's `folder.yml`, and each file that reads as a request. Links are not followed, and a file
   * that isn't YAML this reads fails the whole read, so a request is never quietly left out — and
   * then removed by the next save.
   * @param folder The collection folder.
   * @returns Returns a promise resolving the files.
   */
  private async scan(folder: string): Promise<ScannedFolder> {
    const values: Map<string, Untrusted> = new Map<string, Untrusted>();
    const texts: Map<string, string> = new Map<string, string>();
    let total: number = 0;
    const visit: (directory: string, depth: number) => Promise<void> = async (
      directory: string,
      depth: number,
    ): Promise<void> => {
      const entries: readonly Dirent[] = await readdir(join(folder, directory), {
        withFileTypes: true,
      });
      for (const entry of entries) {
        // Hidden entries — .git, .DS_Store, an editor's swap file — are never the collection's.
        if (entry.name.startsWith('.')) {
          continue;
        }
        const path: string = directory === '' ? entry.name : `${directory}/${entry.name}`;
        if (entry.isDirectory()) {
          if (depth < MAX_FOLDER_DEPTH) {
            await visit(path, depth + 1);
          }
          continue;
        }
        if (!entry.isFile() || extname(entry.name).toLowerCase() !== COLLECTION_FILE_EXTENSION) {
          continue;
        }
        if (directory === '' && entry.name !== OPENCOLLECTION_ROOT_FILE) {
          continue;
        }
        const stats: Stats = await lstat(join(folder, path));
        total += stats.size;
        if (
          stats.size > MAX_COLLECTION_FILE_BYTES ||
          total > MAX_COLLECTION_BYTES ||
          values.size >= MAX_COLLECTION_FILES
        ) {
          throw new Error(`${path} makes the collection too big to open`);
        }
        const text: string = await readFile(join(folder, path), 'utf8');
        let value: Untrusted;
        try {
          value = sanitize(readYaml(text));
        } catch (error: unknown) {
          throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`, {
            cause: error,
          });
        }
        if (this.isCollectionFile(path, entry.name, value)) {
          values.set(path, value);
          texts.set(path, text);
        }
      }
    };
    await visit('', 0);
    return { values, texts };
  }

  /**
   * Determines whether a file in a collection folder is one of the collection's.
   * @param path Its path within the folder.
   * @param name Its name.
   * @param value What it holds.
   * @returns Returns true when it is.
   */
  private isCollectionFile(path: string, name: string, value: Untrusted): boolean {
    if (path === OPENCOLLECTION_ROOT_FILE || name === FOLDER_FILE) {
      return asObject(value) !== undefined;
    }
    return ITEM_KEYS.some((key: string): boolean => prop(value, key) !== undefined);
  }

  /**
   * Saves a document to a folder chosen for it: a new one, an empty one, or one this session already
   * holds as a collection. A folder with anything else in it is left alone.
   * @param folder The folder.
   * @param document The document.
   * @returns Returns a promise resolving how it went.
   */
  public async saveNew(folder: string, document: ApiDocument): Promise<ApiCollectionSaveOutcome> {
    const found: Stats | null = await statOf(folder);
    if (found !== null && !found.isDirectory()) {
      return { kind: 'occupied', detail: 'a file has that name' };
    }
    if (found !== null && !this.owned.has(resolve(folder))) {
      const entries: readonly string[] = (await readdir(folder)).filter(
        (entry: string): boolean => !entry.startsWith('.'),
      );
      if (entries.length > 0) {
        return { kind: 'occupied', detail: 'the folder has other files in it' };
      }
    }
    return this.write(folder, document);
  }

  /**
   * Writes a document's files into its folder: each file whose text changed, through a temporary file
   * renamed over it, so a file is never left half-written; then removes the files of requests and
   * folders that are gone. A file of the collection's name that this session neither read nor wrote
   * is not the collection's, so the save stops rather than write over it.
   * @param folder The collection folder.
   * @param document The document.
   * @returns Returns a promise resolving how it went.
   */
  public async write(folder: string, document: ApiDocument): Promise<ApiCollectionSaveOutcome> {
    const root: string = resolve(folder);
    try {
      let owned: Set<string> | undefined = this.owned.get(root);
      const onDisk: Map<string, string> = new Map<string, string>();
      if ((await statOf(root)) !== null) {
        const scanned: ScannedFolder = await this.scan(root);
        for (const [path, text] of scanned.texts) {
          onDisk.set(path, text);
        }
        owned ??= new Set<string>(scanned.values.keys());
      }
      owned ??= new Set<string>();
      const files: readonly CollectionFile[] = collectionFiles(
        withoutSecretValues(document),
        basename(root),
      );
      for (const file of files) {
        const target: string = this.inside(root, file.path);
        if (!owned.has(file.path) && (await statOf(target)) !== null) {
          return { kind: 'occupied', detail: `${file.path} isn’t one of the collection’s files` };
        }
      }
      const written: string[] = [];
      for (const file of files) {
        if (onDisk.get(file.path) === file.content) {
          continue;
        }
        const target: string = this.inside(root, file.path);
        await mkdir(dirname(target), { recursive: true });
        const temporary: string = `${target}.${process.pid}.tmp`;
        await writeFile(temporary, file.content, 'utf8');
        await rename(temporary, target);
        written.push(file.path);
      }
      const kept: ReadonlySet<string> = new Set<string>(
        files.map((file: CollectionFile): string => file.path),
      );
      const removed: string[] = [];
      for (const path of [...owned].sort()) {
        if (!kept.has(path) && (await statOf(this.inside(root, path)))?.isFile() === true) {
          await unlink(this.inside(root, path));
          removed.push(path);
        }
      }
      await this.removeEmptyFolders(root, removed);
      this.owned.set(root, new Set<string>(kept));
      const rootFile: string = join(root, OPENCOLLECTION_ROOT_FILE);
      recordSessionDocument(rootFile);
      return { kind: 'saved', path: rootFile, written, removed };
    } catch (error: unknown) {
      return { kind: 'failed', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Removes the folders the removed files leave empty, deepest first. Only an empty folder goes: one
   * with anything of the user's in it stays.
   * @param root The collection folder.
   * @param removed The paths removed, within it.
   */
  private async removeEmptyFolders(root: string, removed: readonly string[]): Promise<void> {
    const folders: Set<string> = new Set<string>();
    for (const path of removed) {
      const parts: readonly string[] = path.split('/');
      for (let depth: number = parts.length - 1; depth > 0; depth -= 1) {
        folders.add(parts.slice(0, depth).join('/'));
      }
    }
    const deepestFirst: readonly string[] = [...folders].sort(
      (a: string, b: string): number => b.split('/').length - a.split('/').length,
    );
    for (const path of deepestFirst) {
      try {
        await rmdir(this.inside(root, path));
      } catch {
        // Not empty, or already gone: either way it stays as it is.
      }
    }
  }

  /**
   * Resolves a path within a collection folder, refusing one that would leave it.
   * @param root The collection folder, resolved.
   * @param path The path within it, `/` between parts.
   * @returns Returns the absolute path.
   */
  private inside(root: string, path: string): string {
    const target: string = resolve(root, ...path.split('/'));
    const within: string = relative(root, target);
    if (within === '' || within.startsWith('..') || within.split(sep).includes('..')) {
      throw new Error(`${path} is outside the collection`);
    }
    return target;
  }
}
