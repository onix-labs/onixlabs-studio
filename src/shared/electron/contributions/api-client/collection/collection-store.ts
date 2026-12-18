import { randomUUID } from 'node:crypto';
import { constants, type Dirent, type Stats } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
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
import { isSessionDocument, recordSessionDocument } from '../../../session-documents';
import type { ContributionContext } from '../../main-contribution';
import { readYaml } from '../import/yaml-reader';
import { asObject, prop, sanitize, textOf, Untrusted } from '../import/untrusted';
import {
  COLLECTION_FILE_EXTENSION,
  CollectionFile,
  collectionFiles,
  CollectionReadError,
  FOLDER_FILE,
  readCollectionFiles,
} from './collection-format';

/**
 * The most entries — files and folders — looked at in a collection folder; past it the rest is
 * left out, so a folder at the top of a large repository can't keep a read going.
 */
export const MAX_ENTRIES_VISITED: number = 20_000;

/**
 * Folders that hold tools' own files, never a collection's, and are never looked in.
 */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set<string>([
  'node_modules',
  'bower_components',
  'vendor',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  'coverage',
  '__pycache__',
  'venv',
]);

/**
 * The item types a request file names, each with its details under a key of the same name.
 */
const REQUEST_TYPES: ReadonlySet<string> = new Set<string>([
  'http',
  'graphql',
  'websocket',
  'grpc',
]);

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
 * Asks nothing, as the command-line runner — which reads folders and has no dialog — does; the
 * contribution hands in the system's save dialog (`collection-dialog`).
 * @returns Returns a promise resolving null, as a cancelled dialog does.
 */
function noPicker(): Promise<string | null> {
  return Promise.resolve(null);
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
 * Reads a file without following a link at its end, so a file swapped for a link after the folder
 * was listed is refused rather than read wherever it points.
 * @param path The file.
 * @returns Returns a promise resolving its text.
 */
async function readNoFollow(path: string): Promise<string> {
  const handle: FileHandle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * Splits a path within a collection into its parts, refusing one that could leave it.
 * @param path The path, `/` between parts.
 * @returns Returns the parts.
 */
function partsOf(path: string): readonly string[] {
  const parts: readonly string[] = path.split('/');
  for (const part of parts) {
    if (
      part === '' ||
      part === '.' ||
      part === '..' ||
      part.includes('\\') ||
      part.includes('\0') ||
      part.includes(':')
    ) {
      throw new Error(`${path} is outside the collection`);
    }
  }
  return parts;
}

/**
 * Determines whether a file is one of a collection's, written by Studio: the collection's own
 * `opencollection.yml` (whose moniker the reader checks), a folder's `folder.yml` saying it is one,
 * or a request file that names its type, has that type's details, and carries the order or the
 * details Studio always writes. Anything else that happens to be YAML — an OpenAPI description, a
 * Spring `application.yml` — is not the collection's, however much it looks like it.
 * @param path Its path within the folder.
 * @param name Its name.
 * @param value What it holds.
 * @returns Returns true when it is.
 */
export function isCollectionFile(path: string, name: string, value: Untrusted): boolean {
  if (path === OPENCOLLECTION_ROOT_FILE) {
    return asObject(value) !== undefined;
  }
  const info: Untrusted | undefined = prop(value, 'info');
  const type: string | undefined = textOf(info, 'type');
  const marked: boolean =
    typeof prop(info, 'seq') === 'number' ||
    asObject(prop(prop(value, 'extensions'), 'studio') ?? null) !== undefined;
  if (name === FOLDER_FILE) {
    return type === 'folder' && marked;
  }
  return (
    type !== undefined &&
    REQUEST_TYPES.has(type) &&
    asObject(prop(value, type) ?? null) !== undefined &&
    marked
  );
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

  /**
   * Gets the YAML files left out, by their paths within the folder.
   */
  readonly skipped: readonly string[];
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
 *
 * A folder can come from anywhere — a cloned repository — so nothing in it is trusted to stay where
 * it says: no link is followed, every folder on the way to a file written is checked to be a real
 * folder inside the collection, created one at a time, and checked again just before the file
 * lands; and a file is written through a temporary file of a random name, created only if nothing is
 * there.
 */
export class ApiCollectionChannels {
  /**
   * Holds, for each collection folder by its real path, the files of it this session read as the
   * collection's or wrote: the only ones a later save may remove.
   */
  private readonly owned: Map<string, Set<string>> = new Map<string, Set<string>>();

  /**
   * Holds, for each collection folder by its real path, the id of the document read from it or saved
   * to it this session, so Save As can tell the same document from another one.
   */
  private readonly documents: Map<string, string | undefined> = new Map<
    string,
    string | undefined
  >();

  /**
   * Initializes a new instance of the {@link ApiCollectionChannels} class.
   * @param pick Asks where to save a new collection; nothing by default, for the command line.
   * @param maxBytes The most of a folder's YAML read in all, in bytes.
   */
  public constructor(
    private readonly pick: CollectionFolderPicker = noPicker,
    private readonly maxBytes: number = MAX_COLLECTION_BYTES,
  ) {}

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
            ? { requests: outcome.document.requests.length, skipped: outcome.skipped }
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
    let root: string;
    let scanned: ScannedFolder;
    try {
      root = await realpath(dirname(rootFile));
      scanned = await this.scan(root);
    } catch (error: unknown) {
      return { kind: 'failed', detail: error instanceof Error ? error.message : String(error) };
    }
    if (!scanned.values.has(OPENCOLLECTION_ROOT_FILE)) {
      return { kind: 'failed', detail: `${OPENCOLLECTION_ROOT_FILE} couldn’t be read` };
    }
    const read: ApiDocument | CollectionReadError = readCollectionFiles(scanned.values);
    if (typeof read === 'string') {
      return { kind: read };
    }
    this.owned.set(root, new Set<string>(scanned.values.keys()));
    this.documents.set(root, read.id);
    return { kind: 'read', document: migrateApiDocument(read), skipped: scanned.skipped };
  }

  /**
   * Reads every file of a collection folder that is the collection's: its `opencollection.yml`, each
   * folder's `folder.yml`, and each request file Studio wrote (see {@link isCollectionFile}). Links
   * are not followed; hidden folders and those that hold tools' own files (`node_modules` and the
   * like) are not entered; and a YAML file that is too big, isn't YAML this reads, or comes past the
   * most a folder is read for, is left out and listed — never fatal, and never written over or
   * removed, since only the files read as the collection's may be.
   * @param root The collection folder, its real path.
   * @returns Returns a promise resolving the files.
   */
  private async scan(root: string): Promise<ScannedFolder> {
    const values: Map<string, Untrusted> = new Map<string, Untrusted>();
    const texts: Map<string, string> = new Map<string, string>();
    const skipped: string[] = [];
    let total: number = 0;
    let visited: number = 0;
    // Reads one file: every byte read counts, the files that turn out not to be the collection's
    // included, so a folder of large YAML can't keep the main process parsing.
    const take: (path: string, name: string) => Promise<void> = async (
      path: string,
      name: string,
    ): Promise<void> => {
      const size: number | null = await this.sizeOf(root, path);
      if (size === null || size > MAX_COLLECTION_FILE_BYTES || total + size > this.maxBytes) {
        skipped.push(path);
        return;
      }
      total += size;
      const value: { readonly text: string; readonly value: Untrusted } | null =
        await this.readEntry(root, path);
      if (value === null) {
        skipped.push(path);
      } else if (isCollectionFile(path, name, value.value)) {
        values.set(path, value.value);
        texts.set(path, value.text);
      }
    };
    const visit: (directory: string, depth: number) => Promise<void> = async (
      directory: string,
      depth: number,
    ): Promise<void> => {
      const entries: readonly Dirent[] = await readdir(join(root, directory), {
        withFileTypes: true,
      });
      for (const entry of entries) {
        // Hidden entries — .git, .DS_Store, an editor's swap file — are never the collection's.
        if (entry.name.startsWith('.')) {
          continue;
        }
        const path: string = directory === '' ? entry.name : `${directory}/${entry.name}`;
        visited += 1;
        if (visited > MAX_ENTRIES_VISITED) {
          skipped.push(path);
          return;
        }
        // A link — to a folder or a file — is never followed: Dirent reports it as a link.
        if (entry.isDirectory()) {
          if (depth < MAX_FOLDER_DEPTH && !SKIPPED_FOLDERS.has(entry.name.toLowerCase())) {
            await visit(path, depth + 1);
          }
          continue;
        }
        if (!entry.isFile() || extname(entry.name).toLowerCase() !== COLLECTION_FILE_EXTENSION) {
          continue;
        }
        // Only opencollection.yml is read at the top, and it is read first, below.
        if (directory === '') {
          continue;
        }
        await take(path, entry.name);
      }
    };
    // The collection's own file first, so the budget never leaves it unread.
    if ((await this.sizeOf(root, OPENCOLLECTION_ROOT_FILE)) !== null) {
      await take(OPENCOLLECTION_ROOT_FILE, OPENCOLLECTION_ROOT_FILE);
    }
    await visit('', 0);
    return { values, texts, skipped };
  }

  /**
   * Gets the size of a file of a folder, or nothing when it isn't a plain file.
   * @param root The collection folder, its real path.
   * @param path The file's path within it.
   * @returns Returns a promise resolving the size in bytes, or null.
   */
  private async sizeOf(root: string, path: string): Promise<number | null> {
    try {
      const stats: Stats = await lstat(join(root, path));
      return stats.isFile() ? stats.size : null;
    } catch {
      return null;
    }
  }

  /**
   * Reads one YAML file of a folder, or nothing when it isn't YAML this reads, or grew past the
   * most one file may be since its size was taken.
   * @param root The collection folder, its real path.
   * @param path The file's path within it.
   * @returns Returns a promise resolving the file's text and value, or null.
   */
  private async readEntry(
    root: string,
    path: string,
  ): Promise<{ readonly text: string; readonly value: Untrusted } | null> {
    try {
      const text: string = await readNoFollow(join(root, path));
      if (Buffer.byteLength(text, 'utf8') > MAX_COLLECTION_FILE_BYTES) {
        return null;
      }
      return { text, value: sanitize(readYaml(text)) };
    } catch {
      return null;
    }
  }

  /**
   * Saves a document to a folder chosen for it: a new one, an empty one, or the one this session
   * read or saved the same document in. A folder with anything else in it — another collection
   * included — is left alone.
   * @param folder The folder.
   * @param document The document.
   * @returns Returns a promise resolving how it went.
   */
  public async saveNew(folder: string, document: ApiDocument): Promise<ApiCollectionSaveOutcome> {
    const found: Stats | null = await statOf(folder);
    if (found !== null && !found.isDirectory()) {
      return { kind: 'occupied', detail: 'something that isn’t a folder has that name' };
    }
    if (found !== null) {
      const root: string = await realpath(folder);
      const same: boolean =
        this.documents.has(root) &&
        document.id !== undefined &&
        this.documents.get(root) === document.id;
      const entries: readonly string[] = (await readdir(root)).filter(
        (entry: string): boolean => !entry.startsWith('.'),
      );
      if (!same && entries.length > 0) {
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
    try {
      await mkdir(folder, { recursive: true });
      const root: string = await realpath(folder);
      const scanned: ScannedFolder = await this.scan(root);
      const owned: Set<string> = this.owned.get(root) ?? new Set<string>(scanned.values.keys());
      const files: readonly CollectionFile[] = collectionFiles(
        withoutSecretValues(document),
        basename(root),
      );
      // Files are told apart by what they are on disk, not by how their paths are spelled: on a file
      // system that ignores case, `Get basket.yml` and `Get Basket.yml` are one file, and a request
      // renamed only in case must find its own file there rather than someone else's.
      const ownedFiles: Set<string> = new Set<string>();
      for (const path of owned) {
        const identity: string | null = await this.identityOf(root, path);
        if (identity !== null) {
          ownedFiles.add(identity);
        }
      }
      for (const file of files) {
        const identity: string | null = await this.identityOf(root, file.path);
        if (identity !== null && !ownedFiles.has(identity)) {
          return {
            kind: 'occupied',
            detail: `${file.path} isn’t one of the collection’s files`,
            file: file.path,
          };
        }
      }
      const written: string[] = [];
      for (const file of files) {
        if (owned.has(file.path) && scanned.texts.get(file.path) === file.content) {
          continue;
        }
        await this.writeFile(root, file.path, file.content);
        written.push(file.path);
      }
      const kept: ReadonlySet<string> = new Set<string>(
        files.map((file: CollectionFile): string => file.path),
      );
      // What was just saved, by what it is on disk, so a file no longer named is never removed when
      // it is in fact one of them under another spelling.
      const keptFiles: Set<string> = new Set<string>();
      for (const path of kept) {
        const identity: string | null = await this.identityOf(root, path);
        if (identity !== null) {
          keptFiles.add(identity);
        }
      }
      const removed: string[] = [];
      for (const path of [...owned].sort()) {
        if (kept.has(path)) {
          continue;
        }
        const identity: string | null = await this.identityOf(root, path);
        if (identity !== null && !keptFiles.has(identity) && (await this.removeFile(root, path))) {
          removed.push(path);
        }
      }
      await this.removeEmptyFolders(root, removed);
      this.owned.set(root, new Set<string>(kept));
      this.documents.set(root, document.id);
      const rootFile: string = join(root, OPENCOLLECTION_ROOT_FILE);
      recordSessionDocument(rootFile);
      return { kind: 'saved', path: rootFile, written, removed };
    } catch (error: unknown) {
      return { kind: 'failed', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Names the file at a path within the collection by what it is on disk — its device and inode — so
   * two spellings of one file are known to be one.
   * @param root The collection folder, its real path.
   * @param path The path within it.
   * @returns Returns a promise resolving the identity, or null when nothing is there.
   */
  private async identityOf(root: string, path: string): Promise<string | null> {
    if ((await this.stateOf(root, path)) === 'missing') {
      return null;
    }
    const parts: readonly string[] = partsOf(path);
    const folder: string | null = await this.folderWithin(root, parts.slice(0, -1), false);
    const stats: Stats | null =
      folder === null ? null : await statOf(join(folder, parts[parts.length - 1]));
    return stats === null ? null : `${stats.dev}:${stats.ino}`;
  }

  /**
   * Walks the folders on the way to a path within the collection, one at a time, checking that each
   * is a real folder and not a link, and creating a missing one when asked.
   * @param root The collection folder, its real path.
   * @param parts The folders' names, outermost first.
   * @param create Whether a missing folder is made.
   * @returns Returns a promise resolving the innermost folder's path, or null when one is missing
   * and none is made.
   */
  private async folderWithin(
    root: string,
    parts: readonly string[],
    create: boolean,
  ): Promise<string | null> {
    let current: string = root;
    for (const part of parts) {
      const next: string = join(current, part);
      let stats: Stats | null = await statOf(next);
      if (stats === null) {
        if (!create) {
          return null;
        }
        try {
          // One level at a time, never recursively: a link put in the way is found, not followed.
          await mkdir(next);
        } catch {
          // Made meanwhile: checked as anything already there is.
        }
        stats = await statOf(next);
      }
      if (stats === null || stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error(`${part} isn’t a folder of the collection`);
      }
      current = next;
    }
    return current;
  }

  /**
   * Says what is at a path within the collection: nothing, or a file. A link, or anything but a file,
   * on the way or at the end, is refused.
   * @param root The collection folder, its real path.
   * @param path The path within it.
   * @returns Returns a promise resolving what is there.
   */
  private async stateOf(root: string, path: string): Promise<'missing' | 'file'> {
    const parts: readonly string[] = partsOf(path);
    const folder: string | null = await this.folderWithin(root, parts.slice(0, -1), false);
    if (folder === null) {
      return 'missing';
    }
    const stats: Stats | null = await statOf(join(folder, parts[parts.length - 1]));
    if (stats === null) {
      return 'missing';
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(`${path} isn’t a file of the collection`);
    }
    return 'file';
  }

  /**
   * Writes one file within the collection: into a temporary file of a random name that is created
   * only when nothing is there, then renamed over the file once the folders on the way are checked
   * again.
   * @param root The collection folder, its real path.
   * @param path The file's path within it.
   * @param content Its text.
   */
  private async writeFile(root: string, path: string, content: string): Promise<void> {
    const parts: readonly string[] = partsOf(path);
    const name: string = parts[parts.length - 1];
    const folder: string = (await this.folderWithin(root, parts.slice(0, -1), true)) ?? root;
    const temporary: string = join(folder, `.${name}.${randomUUID()}.tmp`);
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
    try {
      // Checked again just before the file lands: the folders are still real ones inside the
      // collection, and what is at the file's name is still a file, or nothing.
      const again: string | null = await this.folderWithin(root, parts.slice(0, -1), false);
      if (again !== folder) {
        throw new Error(`${path} moved while it was being saved`);
      }
      await this.stateOf(root, path);
      await rename(temporary, join(folder, name));
    } catch (error: unknown) {
      await unlink(temporary).catch((): void => undefined);
      throw error;
    }
  }

  /**
   * Removes one file of the collection's, when it is still a file inside it.
   * @param root The collection folder, its real path.
   * @param path The file's path within it.
   * @returns Returns a promise resolving true when it was removed.
   */
  private async removeFile(root: string, path: string): Promise<boolean> {
    try {
      if ((await this.stateOf(root, path)) !== 'file') {
        return false;
      }
      const parts: readonly string[] = partsOf(path);
      const folder: string | null = await this.folderWithin(root, parts.slice(0, -1), false);
      if (folder === null) {
        return false;
      }
      await unlink(join(folder, parts[parts.length - 1]));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Removes the folders the removed files leave empty, deepest first. Only an empty, real folder
   * inside the collection goes: one with anything of the user's in it stays.
   * @param root The collection folder, its real path.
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
        const folder: string | null = await this.folderWithin(root, partsOf(path), false);
        if (folder !== null) {
          await rmdir(folder);
        }
      } catch {
        // Not empty, not a folder, or already gone: either way it stays as it is.
      }
    }
  }
}
