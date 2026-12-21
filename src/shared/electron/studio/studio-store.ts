import { ipcMain, IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { StudioChannel } from '@shared/api/studio-channels';
import {
  parseUser,
  parseWorkspace,
  serializeUser,
  serializeWorkspace,
  STUDIO_DIR,
  STUDIO_USER_FILE,
  STUDIO_USER_IGNORE,
  STUDIO_WORKSPACE_FILE,
  StudioSnapshot,
  StudioUser,
  StudioWorkspace,
} from '@shared/api/studio';
import type { BoardConfigRead } from '@shared/api/board-config';
import { WorkspaceContext } from '../workspace-context';
import { cachedBoardConfigReader } from './board-config-file';
import { readBoundedFile, StudioFileRead } from './read-studio-file';
import { logger } from '../logger';

/**
 * Reads and writes a workspace's `.studio` persistence on behalf of the renderer, confined to open
 * workspace roots through the shared {@link WorkspaceContext} so the renderer cannot touch `.studio`
 * folders outside the opened workspaces. The shared `workspace.json` and the per-developer
 * `workspace.user.json` are read together into a snapshot and written independently; writes are atomic
 * (written to a temporary sibling then renamed) and the first write seeds the root `.gitignore` so the
 * per-developer file is never committed. The file format and its defensive parsing live in the shared
 * {@link import('@shared/api/studio')} module, kept in step with the renderer.
 */
export class StudioStore {
  /**
   * Holds the shared workspace context tracking the open roots.
   */
  private readonly workspace: WorkspaceContext;

  /**
   * Reads a workspace's board settings, again only once the file has changed (#1680).
   */
  private readonly readBoard: (root: string) => Promise<BoardConfigRead> =
    cachedBoardConfigReader();

  /**
   * Initializes a new instance of the {@link StudioStore} class.
   * @param workspace The shared workspace context, used to confine every operation to an open root.
   * @param addsUserFileToGitignore Reads Add Studio User File to .gitignore.
   */
  public constructor(
    workspace: WorkspaceContext,
    private readonly addsUserFileToGitignore: () => boolean = (): boolean => true,
  ) {
    this.workspace = workspace;
  }

  /**
   * Registers the studio IPC handlers. Every handler rejects a root that is not an open workspace.
   */
  public register(): void {
    logger.info('StudioStore', 'Registering studio IPC handlers');
    ipcMain.handle(
      StudioChannel.Load,
      (_event: IpcMainInvokeEvent, root: unknown): Promise<StudioSnapshot | null> => {
        logger.trace('StudioStore', `Load requested for ${String(root)}`);
        return this.load(root);
      },
    );
    ipcMain.handle(
      StudioChannel.SaveWorkspace,
      (_event: IpcMainInvokeEvent, root: unknown, workspace: unknown): Promise<boolean> => {
        logger.trace('StudioStore', `SaveWorkspace requested for ${String(root)}`);
        return this.saveWorkspace(root, workspace);
      },
    );
    ipcMain.handle(
      StudioChannel.LoadBoard,
      (_event: IpcMainInvokeEvent, root: unknown): Promise<BoardConfigRead | null> => {
        logger.trace('StudioStore', `LoadBoard requested for ${String(root)}`);
        return this.loadBoard(root);
      },
    );
    ipcMain.handle(
      StudioChannel.SaveUser,
      (_event: IpcMainInvokeEvent, root: unknown, user: unknown): Promise<boolean> => {
        logger.trace('StudioStore', `SaveUser requested for ${String(root)}`);
        return this.saveUser(root, user);
      },
    );
  }

  /**
   * Loads a workspace root's merged snapshot, reading the shared and user files (each defaulting when
   * absent or malformed). Confined to open roots.
   * @param root The candidate workspace root.
   * @returns Returns the snapshot, or null when the root is not open.
   */
  private load(root: unknown): Promise<StudioSnapshot | null> {
    if (typeof root !== 'string' || !this.workspace.isRoot(root)) {
      logger.warn('StudioStore.load', `Rejected load for non-open root ${String(root)}`);
      return Promise.resolve(null);
    }
    const directory: string = path.join(root, STUDIO_DIR);
    logger.debug('StudioStore.load', `Loading snapshot from ${directory}`);
    const workspace: StudioWorkspace = parseWorkspace(
      this.readJson(path.join(directory, STUDIO_WORKSPACE_FILE)),
    );
    const user: StudioUser = parseUser(this.readJson(path.join(directory, STUDIO_USER_FILE)));
    logger.info('StudioStore.load', `Loaded studio snapshot for ${root}`);
    return Promise.resolve({ workspace, user });
  }

  /**
   * Reads a workspace root's committed board settings (#1680). Confined to open roots.
   * @param root The candidate workspace root.
   * @returns Returns what was read, or null when the root is not open.
   */
  private async loadBoard(root: unknown): Promise<BoardConfigRead | null> {
    if (typeof root !== 'string' || !this.workspace.isRoot(root)) {
      logger.warn('StudioStore.loadBoard', `Rejected load for non-open root ${String(root)}`);
      return Promise.resolve(null);
    }
    return this.readBoard(root);
  }

  /**
   * Writes a workspace root's shared `workspace.json`, sanitising the payload through the shared
   * parser first. Confined to open roots.
   * @param root The candidate workspace root.
   * @param payload The candidate shared configuration, never trusted.
   * @returns Returns true when written, false when the root is not open or the write failed.
   */
  private async saveWorkspace(root: unknown, payload: unknown): Promise<boolean> {
    if (typeof root !== 'string' || !this.workspace.isRoot(root)) {
      logger.warn('StudioStore.saveWorkspace', `Rejected save for non-open root ${String(root)}`);
      return false;
    }
    const workspace: StudioWorkspace = parseWorkspace(payload);
    return this.tryWrite(root, STUDIO_WORKSPACE_FILE, serializeWorkspace(workspace));
  }

  /**
   * Writes a workspace root's per-developer `workspace.user.json`, sanitising the payload first.
   * Confined to open roots.
   * @param root The candidate workspace root.
   * @param payload The candidate user configuration, never trusted.
   * @returns Returns true when written, false when the root is not open or the write failed.
   */
  private async saveUser(root: unknown, payload: unknown): Promise<boolean> {
    if (typeof root !== 'string' || !this.workspace.isRoot(root)) {
      logger.warn('StudioStore.saveUser', `Rejected save for non-open root ${String(root)}`);
      return false;
    }
    const user: StudioUser = parseUser(payload);
    return this.tryWrite(root, STUDIO_USER_FILE, serializeUser(user));
  }

  /**
   * Writes a studio file, reporting a failure rather than rejecting: a read-only or full volume is an
   * outcome of saving, not an error for the renderer to trip over.
   * @param root The workspace root.
   * @param file The studio file name.
   * @param contents The file contents.
   * @returns Returns true when written.
   */
  private async tryWrite(root: string, file: string, contents: string): Promise<boolean> {
    try {
      await this.write(root, file, contents);
      logger.info('StudioStore', `Saved ${file} for ${root}`);
      return true;
    } catch (error: unknown) {
      logger.error('StudioStore', `Could not save ${file} for ${root}`, error);
      return false;
    }
  }

  /**
   * Atomically writes a studio file: ensures the `.studio` directory exists, seeds the root
   * `.gitignore`, writes to a temporary sibling, then renames it over the target so a reader never sees
   * a partial file.
   * @param root The workspace root.
   * @param file The studio file name.
   * @param contents The file contents.
   */
  private async write(root: string, file: string, contents: string): Promise<void> {
    const directory: string = path.join(root, STUDIO_DIR);
    await fs.mkdir(directory, { recursive: true });
    // Why: a `.studio` that is a link would put the write wherever the repository points it (#1167).
    if (!(await fs.lstat(directory)).isDirectory()) {
      throw new Error(`${directory} is not a folder of the workspace's own`);
    }
    if (this.addsUserFileToGitignore()) {
      // A courtesy to the repository, and not worth the user's configuration when it cannot be paid.
      await this.seedGitignore(root).catch((error: unknown): void => {
        logger.warn('StudioStore.write', `Could not update ${root}/.gitignore`, error);
      });
    }
    const target: string = path.join(directory, file);
    // Unique per write: two saves in flight sharing a name rename it from under each other.
    const temporary: string = `${target}.${randomUUID()}.tmp`;
    logger.trace('StudioStore.write', `Atomically writing ${target} via ${temporary}`);
    await fs.writeFile(temporary, contents, 'utf8');
    await fs.rename(temporary, target);
  }

  /**
   * Ensures the root `.gitignore` ignores the per-developer studio file, appending the pattern when it
   * is absent and leaving the file untouched when it is already present. A missing `.gitignore` is
   * created with just the pattern.
   *
   * The file comes with the repository, so it is read through the bounded reader and written without
   * following a link (#1167): a committed `.gitignore -> /dev/zero` would otherwise exhaust the main
   * process, and `.gitignore -> ~/.zshrc` would have Studio append to a file outside the workspace. A
   * `.gitignore` that is a link, not a plain file, or too large is left alone.
   * @param root The workspace root.
   */
  private async seedGitignore(root: string): Promise<void> {
    const gitignore: string = path.join(root, '.gitignore');
    const read: StudioFileRead = readBoundedFile(gitignore);
    if (read.kind === 'refused' || read.kind === 'failed') {
      logger.warn(
        'StudioStore.seedGitignore',
        `Left ${gitignore} alone: not a plain file to add to`,
      );
      return;
    }
    if (
      read.kind === 'read' &&
      read.text.split(/\r?\n/).some((line: string): boolean => line.trim() === STUDIO_USER_IGNORE)
    ) {
      return;
    }
    const separator: string =
      read.kind === 'missing' || read.text.length === 0 || read.text.endsWith('\n') ? '' : '\n';
    // Why: never through a link, and when it is new, only if nothing has appeared there meanwhile.
    const flags: number =
      fsConstants.O_WRONLY |
      fsConstants.O_APPEND |
      fsConstants.O_CREAT |
      (fsConstants.O_NOFOLLOW ?? 0) |
      (read.kind === 'missing' ? fsConstants.O_EXCL : 0);
    if (read.kind === 'missing') {
      logger.debug('StudioStore.seedGitignore', `Creating ${gitignore} with studio ignore pattern`);
    }
    const handle: fs.FileHandle = await fs.open(gitignore, flags, 0o644);
    try {
      await handle.writeFile(`${separator}${STUDIO_USER_IGNORE}\n`, 'utf8');
    } finally {
      await handle.close();
    }
  }

  /**
   * Reads and JSON-parses a file, returning null when it is missing or malformed so the caller can
   * default it.
   * @param file The absolute file path.
   * @returns Returns the parsed value, or null.
   */
  private readJson(file: string): unknown {
    // Why: through the bounded reader (#1167): a committed `.studio` file that is a link (to
    // `/dev/zero`, say), or one larger than a megabyte, defaults rather than being read.
    const read: StudioFileRead = readBoundedFile(file);
    if (read.kind !== 'read') {
      return null;
    }
    try {
      return JSON.parse(read.text);
    } catch {
      return null;
    }
  }
}
