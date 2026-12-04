import { isWorktreeFolder } from './worktree-folders';
import {
  BrowserWindow,
  ipcMain,
  IpcMainInvokeEvent,
  OpenDialogReturnValue,
  shell,
  WebContents,
} from 'electron';
import { showOpenDialog } from './dialog-parent';
import { logger } from './logger';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import * as path from 'node:path';
import {
  CompiledArtifact,
  DocumentFormatResult,
  ProjectEntry,
  ProjectItems,
  ProjectModel,
  ProjectOperationResult,
} from '@shared/api/project-system';
import { FileInfo } from '@shared/api/file-channels';
import { imageMimeTypeOf } from '@shared/api/image-formats';
import { ProjectChannel } from '@shared/api/project-channels';
import {
  BinaryChunk,
  BinaryPatch,
  BinarySpan,
  DirectoryEntry,
  DirectoryListing,
  FileOperationResult,
  OpenSelection,
  WorkspaceChannel,
} from '@shared/api/workspace-channels';
import type { FileHandle } from 'node:fs/promises';
import { projectSystems } from './project-system/default-project-systems';
import { ProjectItemsCache } from './project-system/project-items-cache';
import { ProjectSystem } from './project-system/project-system';
import { readOnlySourcePath } from './lsp/toolchain-source';
import { TrustedPaths } from './trusted-paths';
import { RunToken, RunTokens } from './process/launch';
import { trashOrRemove } from './trash-or-remove';
import { WorkspaceContext } from './workspace-context';
import { decodeText, hasUtf16ByteOrderMark, type DecodedText } from './text-encoding';
import { textReadPolicy, type TextReadPolicy } from './text-file-limit';
import { recordSessionDocument } from './session-documents';

/**
 * Specifies the sort order placing directories before files.
 */
const DIRECTORY_ORDER: number = 0;

/**
 * Specifies the sort order placing files after directories.
 */
const FILE_ORDER: number = 1;

/**
 * Specifies how many leading bytes of a file are scanned for a NUL byte when sniffing for binary
 * content.
 */
const BINARY_SNIFF_LENGTH: number = 8000;

/**
 * Specifies the byte value (NUL) whose presence marks a file as binary.
 */
const NUL_BYTE: number = 0;

/**
 * Specifies the largest byte window a single {@link WorkspaceChannel.ReadBytes} request may return,
 * bounding the IPC payload however large a viewport the renderer asks for.
 */
const MAX_READ_BYTES: number = 1024 * 1024;

/**
 * Specifies the bits of a file's mode that hold its permissions.
 */
const PERMISSION_BITS: number = 0o7777;

/**
 * Specifies the largest text a {@link ProjectChannel.DocumentFormat} request may format (#1212): far
 * beyond any source file, so a formatter is never handed something unbounded.
 */
const MAX_FORMAT_TEXT: number = 10 * 1024 * 1024;

/**
 * Handles workspace (open folder) and directory IPC on behalf of the renderer: opening a folder as
 * the workspace, reading directory listings, and creating, renaming, and deleting entries. Every
 * path-taking operation is confined to the open workspace root through the shared
 * {@link WorkspaceContext}, so the renderer cannot read or write arbitrary locations.
 */
export class WorkspaceManager {
  /**
   * Holds the function used to resolve the window dialogs fall back to when the requesting window
   * is gone.
   */
  private readonly windowGetter: () => BrowserWindow | null;

  /**
   * Holds the shared workspace context tracking the open root.
   */
  private readonly workspace: WorkspaceContext;

  /**
   * Holds the store of paths the user has opened through a dialog, used to authorise re-opens.
   */
  private readonly trusted: TrustedPaths;

  /**
   * Issues run tokens: a project tool runs only with a trusted folder's (#1504). Distinct from
   * {@link trusted}, which records folders chosen in a dialog.
   */
  private readonly tokens: RunTokens;

  /**
   * Holds each root's last evaluated project contents, shown at once when the root reopens (#1601);
   * null when nothing is cached.
   */
  private readonly itemsCache: ProjectItemsCache | null;

  /**
   * Initializes a new instance of the {@link WorkspaceManager} class.
   * @param windowGetter A function that returns the window dialogs are parented to when the
   * requesting window is gone.
   * @param workspace The shared workspace context to update when a folder is opened or closed.
   * @param trusted The store recording paths the user has opened, gating path-based re-opens.
   * @param tokens Issues the run tokens a project tool needs.
   * @param itemsCache Keeps each root's last evaluated project contents; null caches nothing.
   */
  public constructor(
    windowGetter: () => BrowserWindow | null,
    workspace: WorkspaceContext,
    trusted: TrustedPaths,
    tokens: RunTokens,
    itemsCache: ProjectItemsCache | null = null,
  ) {
    this.windowGetter = windowGetter;
    this.workspace = workspace;
    this.trusted = trusted;
    this.tokens = tokens;
    this.itemsCache = itemsCache;
    // A closed root's cached contents leave memory; they are read back if it opens again.
    workspace.onRootRemoved((root: string): void => this.itemsCache?.release(root));
  }

  /**
   * Registers the workspace IPC handlers.
   */
  public register(): void {
    ipcMain.handle(
      WorkspaceChannel.Open,
      (
        event: IpcMainInvokeEvent,
        limitMb: unknown,
        decode: unknown,
      ): Promise<OpenSelection | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.Open}`);
        return this.open(event.sender, textReadPolicy(limitMb, decode));
      },
    );
    ipcMain.handle(
      WorkspaceChannel.OpenFile,
      (
        _event: IpcMainInvokeEvent,
        filePath: unknown,
        limitMb: unknown,
        decode: unknown,
      ): Promise<OpenSelection | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.OpenFile}`);
        return this.openFile(filePath, textReadPolicy(limitMb, decode));
      },
    );
    ipcMain.handle(
      WorkspaceChannel.ReadBytes,
      (
        _event: IpcMainInvokeEvent,
        filePath: unknown,
        offset: unknown,
        length: unknown,
      ): Promise<BinaryChunk | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.ReadBytes}`);
        return this.readBytes(filePath, offset, length);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.WriteBytes,
      (_event: IpcMainInvokeEvent, filePath: unknown, patches: unknown): Promise<boolean> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.WriteBytes}`);
        return this.writeBytes(filePath, patches);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.WritePieces,
      (
        _event: IpcMainInvokeEvent,
        filePath: unknown,
        spans: unknown,
        added: unknown,
      ): Promise<boolean> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.WritePieces}`);
        return this.writePieces(filePath, spans, added);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.OpenFolder,
      (event: IpcMainInvokeEvent): Promise<DirectoryListing | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.OpenFolder}`);
        return this.openFolder(event.sender);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.CloseFolder,
      (_event: IpcMainInvokeEvent, root: unknown): void => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.CloseFolder}`);
        if (typeof root === 'string' && root.length > 0) {
          this.workspace.removeRoot(root);
        }
      },
    );
    ipcMain.handle(
      WorkspaceChannel.ReadDirectory,
      (_event: IpcMainInvokeEvent, directoryPath: unknown): Promise<DirectoryListing | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.ReadDirectory}`);
        return this.readDirectory(directoryPath);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.ReopenFolder,
      (_event: IpcMainInvokeEvent, folderPath: unknown): Promise<DirectoryListing | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.ReopenFolder}`);
        return this.reopenFolder(folderPath);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.ReopenFile,
      (
        _event: IpcMainInvokeEvent,
        filePath: unknown,
        limitMb: unknown,
        decode: unknown,
      ): Promise<OpenSelection | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.ReopenFile}`);
        return this.reopenFile(filePath, textReadPolicy(limitMb, decode));
      },
    );
    ipcMain.handle(
      WorkspaceChannel.CreateFile,
      (
        _event: IpcMainInvokeEvent,
        directoryPath: unknown,
        name: unknown,
      ): Promise<FileOperationResult> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.CreateFile}`);
        return this.create(directoryPath, name, 'file');
      },
    );
    ipcMain.handle(
      WorkspaceChannel.CreateFolder,
      (
        _event: IpcMainInvokeEvent,
        directoryPath: unknown,
        name: unknown,
      ): Promise<FileOperationResult> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.CreateFolder}`);
        return this.create(directoryPath, name, 'directory');
      },
    );
    ipcMain.handle(
      WorkspaceChannel.Rename,
      (
        _event: IpcMainInvokeEvent,
        targetPath: unknown,
        newName: unknown,
      ): Promise<FileOperationResult> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.Rename}`);
        return this.rename(targetPath, newName);
      },
    );
    ipcMain.handle(
      WorkspaceChannel.Delete,
      (
        _event: IpcMainInvokeEvent,
        targetPath: unknown,
        permanent: unknown,
      ): Promise<FileOperationResult> => {
        logger.trace('WorkspaceManager.register', `IPC ${WorkspaceChannel.Delete}`);
        return this.delete(targetPath, permanent === true);
      },
    );
    ipcMain.handle(
      ProjectChannel.ModelLoad,
      (_event: IpcMainInvokeEvent, root: unknown): Promise<ProjectModel | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${ProjectChannel.ModelLoad}`);
        return this.loadProjectModel(root);
      },
    );
    ipcMain.handle(
      ProjectChannel.ItemsLoad,
      (
        _event: IpcMainInvokeEvent,
        projectPath: unknown,
        root: unknown,
      ): Promise<ProjectItems | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${ProjectChannel.ItemsLoad}`);
        return this.loadProjectItems(projectPath, root);
      },
    );
    ipcMain.handle(
      ProjectChannel.ItemsCached,
      (_event: IpcMainInvokeEvent, root: unknown): Promise<readonly ProjectItems[]> => {
        logger.trace('WorkspaceManager.register', `IPC ${ProjectChannel.ItemsCached}`);
        return this.cachedProjectItems(root);
      },
    );
    ipcMain.handle(
      ProjectChannel.ArtifactResolve,
      (
        _event: IpcMainInvokeEvent,
        sourcePath: unknown,
        configurationId: unknown,
      ): Promise<CompiledArtifact | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${ProjectChannel.ArtifactResolve}`);
        return this.resolveArtifact(sourcePath, configurationId);
      },
    );
    ipcMain.handle(
      ProjectChannel.DocumentFormat,
      (
        _event: IpcMainInvokeEvent,
        filePath: unknown,
        text: unknown,
      ): Promise<DocumentFormatResult | null> => {
        logger.trace('WorkspaceManager.register', `IPC ${ProjectChannel.DocumentFormat}`);
        return this.formatDocument(filePath, text);
      },
    );
    ipcMain.handle(
      ProjectChannel.SolutionFolderRename,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
        folderPath: unknown,
        name: unknown,
      ): Promise<ProjectOperationResult> => {
        logger.trace('WorkspaceManager.register', `IPC ${ProjectChannel.SolutionFolderRename}`);
        return this.renameSolutionFolder(root, folderPath, name);
      },
    );
    logger.info('WorkspaceManager', 'Registered workspace IPC handlers');
  }

  /**
   * Loads the logical project model for an open workspace root, resolving the project system that
   * applies to it. Confined to open roots so the renderer cannot drive a filesystem scan of arbitrary
   * locations.
   * @param root The candidate workspace root.
   * @returns Returns the model, or null when the root is not open or no project system applies.
   */
  private async loadProjectModel(root: unknown): Promise<ProjectModel | null> {
    if (typeof root !== 'string' || !this.workspace.isRoot(root)) {
      logger.warn('WorkspaceManager.loadProjectModel', 'Rejected non-open root');
      return null;
    }
    const system: ProjectSystem | null = await projectSystems.match(root);
    if (system === null) {
      logger.debug('WorkspaceManager.loadProjectModel', `No project system for ${root}`);
      return null;
    }
    logger.debug('WorkspaceManager.loadProjectModel', `Loading project model for ${root}`);
    const model: ProjectModel | null = await system.load(root);
    if (model !== null) {
      this.itemsCache?.retain(
        root,
        model.projects.map((project: ProjectEntry): string => project.path),
      );
    }
    return model;
  }

  /**
   * Reads a root's cached project contents (#1601), for the Solution Explorer to show while the
   * projects are evaluated again. Only for an open root, and only for projects in folders trusted now:
   * a folder that is not trusted is listed from disk, and is never shown what an evaluation once made
   * of it.
   * @param root The candidate workspace root.
   * @returns Returns the cached contents, or nothing when the root is not open or nothing is cached.
   */
  private async cachedProjectItems(root: unknown): Promise<readonly ProjectItems[]> {
    if (this.itemsCache === null || typeof root !== 'string' || !this.workspace.isRoot(root)) {
      return [];
    }
    const cached: ReadonlyMap<string, ProjectItems> = await this.itemsCache.read(root);
    return [...cached.values()].filter(
      (items: ProjectItems): boolean =>
        this.workspace.isWithin(items.projectPath) && this.tokens.issue(items.projectPath) !== null,
    );
  }

  /**
   * Loads a single project's logical contents (its files), confined to projects within an open
   * workspace so the renderer cannot drive evaluation of arbitrary files.
   * A trusted evaluation's contents are cached under the root the project was opened in (#1601).
   * @param projectPath The candidate project-file path.
   * @param root The workspace root the project was opened under, for the cache; optional.
   * @returns Returns the contents, or null when the path is outside the workspace or has no contents.
   */
  private async loadProjectItems(
    projectPath: unknown,
    root?: unknown,
  ): Promise<ProjectItems | null> {
    if (typeof projectPath !== 'string' || !this.workspace.isWithin(projectPath)) {
      logger.warn('WorkspaceManager.loadProjectItems', 'Rejected project outside the workspace');
      return null;
    }
    const system: ProjectSystem | null = projectSystems.matchProject(projectPath);
    const token: RunToken | null = this.tokens.issue(projectPath);
    const items: ProjectItems | null =
      (await system?.loadProjectItems?.(projectPath, { token })) ?? null;
    if (
      token !== null &&
      typeof root === 'string' &&
      this.workspace.isRoot(root) &&
      isInside(projectPath, root)
    ) {
      if (items !== null && items.projectPath === projectPath) {
        this.itemsCache?.remember(root, items);
      } else if (items === null) {
        // A project that no longer evaluates is not shown its last good tree next time.
        this.itemsCache?.forget(root, projectPath);
      }
    }
    return items;
  }

  /**
   * Resolves the compiled artefact a source file's project produces.
   *
   * Confined like every other path-taking request: the file must be inside the open workspace, so a
   * renderer cannot aim this at a project elsewhere on disk. Every provider is asked in turn rather
   * than routing by project file, because the caller has a *source* path and which provider owns it is
   * exactly what is being worked out.
   * @param sourcePath The source file path, unvalidated.
   * @param configurationId The selected build configuration, unvalidated.
   * @returns Returns the artefact, or null when nothing resolves it.
   */
  private async resolveArtifact(
    sourcePath: unknown,
    configurationId: unknown,
  ): Promise<CompiledArtifact | null> {
    if (typeof sourcePath !== 'string' || !this.workspace.isWithin(sourcePath)) {
      logger.warn('WorkspaceManager.resolveArtifact', 'Rejected a file outside the workspace');
      return null;
    }
    // Resolving asks the build tool (MSBuild for .NET), which runs the project's own files (#1504).
    const token: RunToken | null = this.tokens.issue(sourcePath);
    if (token === null) {
      logger.debug('WorkspaceManager.resolveArtifact', 'Held for an untrusted folder');
      return null;
    }
    const configuration: string | undefined =
      typeof configurationId === 'string' ? configurationId : undefined;
    for (const system of projectSystems.all()) {
      const artifact: CompiledArtifact | null =
        (await system.resolveArtifact?.(sourcePath, configuration, token)) ?? null;
      if (artifact !== null) {
        return artifact;
      }
    }
    return null;
  }

  /**
   * Formats a document's text with the tool its project uses (#1212), for a language whose server does
   * not format. Confined to files within an open workspace, so the renderer cannot run a formatter
   * against configuration elsewhere on disk, and to a text no larger than a source file should be.
   * @param filePath The document's absolute path, unvalidated.
   * @param text The document's text, unvalidated.
   * @returns Returns the outcome, or null when no project system formats the file.
   */
  private async formatDocument(
    filePath: unknown,
    text: unknown,
  ): Promise<DocumentFormatResult | null> {
    if (typeof filePath !== 'string' || !this.workspace.isWithin(filePath)) {
      logger.warn('WorkspaceManager.formatDocument', 'Rejected a file outside the workspace');
      return null;
    }
    if (typeof text !== 'string' || text.length > MAX_FORMAT_TEXT) {
      logger.warn(
        'WorkspaceManager.formatDocument',
        'Rejected a text that is not one, or too large',
      );
      return null;
    }
    const root: string | undefined = this.workspace.rootContaining(filePath);
    if (root === undefined) {
      return null;
    }
    // A formatter here may be one the folder ships (a virtual environment's ruff or black), and reads
    // the folder's configuration: none runs until the folder is trusted (#1504).
    const token: RunToken | null = this.tokens.issue(filePath);
    if (token === null) {
      logger.debug('WorkspaceManager.formatDocument', 'Held for an untrusted folder');
      return null;
    }
    for (const system of projectSystems.all()) {
      const result: DocumentFormatResult | null =
        (await system.formatDocument?.(filePath, text, root, token)) ?? null;
      if (result !== null) {
        return result;
      }
    }
    return null;
  }

  /**
   * Renames a solution folder in an open root's solution file.
   *
   * Confined the same way the model load is: the root must be one this session has open, so a renderer
   * cannot aim the write at a solution elsewhere on disk.
   * @param root The workspace root, unvalidated.
   * @param folderPath The folder's slash-delimited path, unvalidated.
   * @param name The new folder name, unvalidated.
   * @returns Returns the outcome of the rename.
   */
  private async renameSolutionFolder(
    root: unknown,
    folderPath: unknown,
    name: unknown,
  ): Promise<ProjectOperationResult> {
    if (typeof root !== 'string' || !this.workspace.isRoot(root)) {
      logger.warn('WorkspaceManager.renameSolutionFolder', 'Rejected non-open root');
      return { success: false, error: 'That workspace is not open.' };
    }
    if (typeof folderPath !== 'string' || typeof name !== 'string') {
      logger.warn('WorkspaceManager.renameSolutionFolder', 'Rejected a non-string argument');
      return { success: false, error: 'The folder could not be identified.' };
    }
    const system: ProjectSystem | null = await projectSystems.match(root);
    const result: ProjectOperationResult | undefined = await system?.renameSolutionFolder?.(
      root,
      folderPath,
      name,
    );
    return (
      result ?? { success: false, error: 'This workspace has no renameable solution folders.' }
    );
  }

  /**
   * Shows an open-folder dialog and, when a folder is chosen, sets it as the workspace root.
   * @param sender The web contents that requested the dialog.
   * @returns Returns the root directory listing, or null when the dialog was cancelled or unreadable.
   */
  private async openFolder(sender: WebContents): Promise<DirectoryListing | null> {
    const result: OpenDialogReturnValue = await showOpenDialog(sender, this.windowGetter, {
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const root: string = path.resolve(result.filePaths[0]);
    this.workspace.addRoot(root);
    this.trusted.remember(root);
    logger.info('WorkspaceManager', `Opened workspace root ${root}`);
    try {
      return await this.readListing(root);
    } catch (error: unknown) {
      logger.warn('WorkspaceManager', `Failed to read workspace root ${root}; removing`, error);
      this.workspace.removeRoot(root);
      return null;
    }
  }

  /**
   * Shows a combined open dialog allowing either a file or a folder to be chosen. A folder becomes
   * the workspace root; a file is returned as text content, or as a binary marker when it is not
   * decodable text.
   * @param sender The web contents that requested the dialog.
   * @param policy How large a file opens as text, and how its bytes decode.
   * @returns Returns the selection, or null when the dialog was cancelled or unreadable.
   */
  private async open(sender: WebContents, policy: TextReadPolicy): Promise<OpenSelection | null> {
    const result: OpenDialogReturnValue = await showOpenDialog(sender, this.windowGetter, {
      properties: ['openFile', 'openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const selectedPath: string = path.resolve(result.filePaths[0]);
    try {
      const stats: Stats = await fs.stat(selectedPath);
      if (stats.isDirectory()) {
        this.workspace.addRoot(selectedPath);
        this.trusted.rememberChosen(selectedPath);
        logger.info('WorkspaceManager.open', `Opened directory ${selectedPath}`);
        return { kind: 'directory', directory: await this.readListing(selectedPath) };
      }
      this.trusted.rememberChosen(selectedPath);
      logger.debug('WorkspaceManager.open', `Opening file ${selectedPath}`);
      return await this.readFileSelection(selectedPath, policy);
    } catch (error: unknown) {
      logger.debug('WorkspaceManager', `Failed to open ${selectedPath}`, error);
      return null;
    }
  }

  /**
   * Reads a single file within the workspace for opening in an editor.
   * @param filePath The absolute path of the file to read.
   * @param policy How large a file opens as text, and how its bytes decode.
   * @returns Returns the file selection (text or binary), or null when invalid or outside the workspace.
   */
  private async openFile(filePath: unknown, policy: TextReadPolicy): Promise<OpenSelection | null> {
    if (!this.workspace.isWithin(filePath)) {
      // The one exception: source a language server navigates to, for a framework or package symbol:
      // its decompiled source (#1133), or the Rust toolchain's (#1210). Opened to read only, and not
      // remembered as a recent file — it is not something the user opened.
      // Checked on its real path, but opened under the path asked for: that is the one the server
      // knows it by and the one navigation waits for an editor to show (on macOS the two differ —
      // `/var/…` is a link to `/private/var/…`).
      if ((await readOnlySourcePath(filePath)) !== null) {
        return this.readReadOnlySource(path.resolve(filePath as string), policy);
      }
      logger.warn('WorkspaceManager.openFile', 'Rejected file outside the workspace');
      return null;
    }
    try {
      const resolved: string = path.resolve(filePath as string);
      const selection: OpenSelection = await this.readFileSelection(resolved, policy);
      // Remember the file so it can be re-opened from the welcome screen once its workspace is closed.
      this.trusted.rememberOpened(resolved);
      return selection;
    } catch (error: unknown) {
      logger.debug('WorkspaceManager', 'Failed to open file', error);
      return null;
    }
  }

  /**
   * Reads source a language server navigated to outside the workspace, for opening read-only.
   * @param filePath The file's absolute path, already known to be such a source.
   * @param policy How large a file opens as text, and how its bytes decode.
   * @returns Returns the file selection marked read-only, or null when it cannot be read as text.
   */
  private async readReadOnlySource(
    filePath: string,
    policy: TextReadPolicy,
  ): Promise<OpenSelection | null> {
    try {
      const selection: OpenSelection = await this.readFileSelection(filePath, policy);
      if (selection.kind !== 'file') {
        return null;
      }
      logger.info('WorkspaceManager.openFile', `Opening source ${filePath} read-only`);
      return { kind: 'file', file: { ...selection.file, readOnly: true } };
    } catch (error: unknown) {
      logger.debug('WorkspaceManager', 'Failed to open read-only source', error);
      return null;
    }
  }

  /**
   * Reads a window of raw bytes from a file for the binary/hex editor. Honoured for files within an
   * open workspace or paths the user has opened before, so the renderer cannot read arbitrary files.
   * The window is clamped to the file and bounded by {@link MAX_READ_BYTES}, and the total file size is
   * returned so the renderer can size its virtual scroll without loading the whole file.
   * @param filePath The absolute path of the file to read.
   * @param offset The absolute byte offset to start reading from.
   * @param length The number of bytes to read.
   * @returns Returns the byte window and total size, or null when invalid, untrusted, or unreadable.
   */
  private async readBytes(
    filePath: unknown,
    offset: unknown,
    length: unknown,
  ): Promise<BinaryChunk | null> {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return null;
    }
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
      return null;
    }
    if (typeof length !== 'number' || !Number.isInteger(length) || length <= 0) {
      return null;
    }
    if (!this.trusted.has(filePath) && !this.workspace.isWithin(filePath)) {
      logger.warn('WorkspaceManager.readBytes', 'Rejected untrusted file path');
      return null;
    }
    const resolved: string = path.resolve(filePath);
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(resolved, 'r');
      const stats: Stats = await handle.stat();
      const size: number = stats.size;
      const start: number = Math.min(offset, size);
      const toRead: number = Math.min(length, MAX_READ_BYTES, size - start);
      const buffer: Buffer = Buffer.alloc(Math.max(0, toRead));
      if (buffer.length > 0) {
        await handle.read(buffer, 0, buffer.length, start);
      }
      return {
        size,
        modified: stats.mtimeMs,
        changed: stats.ctimeMs,
        inode: stats.ino,
        offset: start,
        bytes: new Uint8Array(buffer),
      };
    } catch (error: unknown) {
      logger.debug('WorkspaceManager', `Failed to read bytes from ${resolved}`, error);
      return null;
    } finally {
      await handle?.close();
    }
  }

  /**
   * Writes in-place byte patches to a file, for saving binary/hex edits. Each patch overwrites a run
   * of bytes at a fixed offset within the file's existing length; the file is never grown or shrunk.
   * Honoured only for trusted paths or files within an open workspace.
   * @param filePath The absolute path of the file to write.
   * @param patches The byte runs to overwrite, each with an offset and byte values.
   * @returns Returns true when every patch was written, or false when invalid, untrusted, or on error.
   */
  private async writeBytes(filePath: unknown, patches: unknown): Promise<boolean> {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return false;
    }
    if (!this.trusted.has(filePath) && !this.workspace.isWithin(filePath)) {
      logger.warn('WorkspaceManager.writeBytes', 'Rejected untrusted file path');
      return false;
    }
    if (!Array.isArray(patches)) {
      return false;
    }
    const runs: BinaryPatch[] = patches as BinaryPatch[];
    const resolved: string = path.resolve(filePath);
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(resolved, 'r+');
      const size: number = (await handle.stat()).size;
      // Every patch is judged before any is written: a save the caller is told failed must not have
      // changed the file, so one bad run cannot leave the runs before it on disk.
      const valid: boolean = runs.every(
        (run: BinaryPatch): boolean =>
          typeof run?.offset === 'number' &&
          Number.isInteger(run.offset) &&
          run.offset >= 0 &&
          Array.isArray(run.bytes) &&
          run.offset + run.bytes.length <= size,
      );
      if (!valid) {
        return false;
      }
      for (const run of runs) {
        if (run.bytes.length > 0) {
          await handle.write(Buffer.from(run.bytes), 0, run.bytes.length, run.offset);
        }
      }
      logger.info(
        'WorkspaceManager.writeBytes',
        `Wrote ${runs.length} byte patch(es) to ${resolved}`,
      );
      return true;
    } catch (error: unknown) {
      logger.error('WorkspaceManager', `Failed to write bytes to ${resolved}`, error);
      return false;
    } finally {
      await handle?.close();
    }
  }

  /**
   * Rewrites a file from a list of spans, for saving binary/hex edits that insert or delete bytes and
   * for writing an edited image. It streams each span — original ranges copied from the current file,
   * added ranges from the supplied buffer — to a temporary file, then atomically renames it over the
   * original, so memory stays bounded however large the file. The current file is opened only when a
   * span reads from it, so a write made entirely of added bytes may create a file that does not exist
   * yet (an image exported to a new path). Honoured only for trusted paths or files within an open
   * workspace.
   * @param filePath The absolute path of the file to rewrite.
   * @param spans The spans that make up the new file content, in order.
   * @param added The added buffer the `added` spans index into.
   * @returns Returns true when the rewrite succeeded, or false when invalid, untrusted, or on error.
   */
  private async writePieces(filePath: unknown, spans: unknown, added: unknown): Promise<boolean> {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return false;
    }
    if (!this.trusted.has(filePath) && !this.workspace.isWithin(filePath)) {
      logger.warn('WorkspaceManager.writePieces', 'Rejected untrusted file path');
      return false;
    }
    if (!Array.isArray(spans) || !(added instanceof Uint8Array)) {
      return false;
    }
    const runs: BinarySpan[] = spans as BinarySpan[];
    const addedBuffer: Buffer = Buffer.from(added);
    const resolved: string = path.resolve(filePath);
    // Unique per save, so two saves of one file never share a temporary, and nothing already sitting
    // beside the file can be overwritten or written through.
    const tempPath: string = `${resolved}.${randomUUID()}.onix-save`;
    let source: FileHandle | undefined;
    let temp: FileHandle | undefined;
    try {
      if (runs.some((run: BinarySpan): boolean => run.source === 'original')) {
        source = await fs.open(resolved, 'r');
      }
      temp = await fs.open(tempPath, 'wx');
      const chunk: Buffer = Buffer.alloc(64 * 1024);
      for (const run of runs) {
        if (
          (run.source !== 'original' && run.source !== 'added') ||
          typeof run.start !== 'number' ||
          !Number.isInteger(run.start) ||
          run.start < 0 ||
          typeof run.length !== 'number' ||
          !Number.isInteger(run.length) ||
          run.length < 0
        ) {
          return false;
        }
        if (run.source === 'added') {
          if (run.start + run.length > addedBuffer.length) {
            return false;
          }
          await temp.write(addedBuffer, run.start, run.length);
        } else {
          if (source === undefined) {
            return false;
          }
          let position: number = run.start;
          let remaining: number = run.length;
          while (remaining > 0) {
            const toRead: number = Math.min(remaining, chunk.length);
            const { bytesRead }: { bytesRead: number } = await source.read(
              chunk,
              0,
              toRead,
              position,
            );
            if (bytesRead <= 0) {
              return false;
            }
            await temp.write(chunk, 0, bytesRead);
            position += bytesRead;
            remaining -= bytesRead;
          }
        }
      }
      // The rename swaps in a new inode, so the rewritten file takes the old one's permissions by hand
      // or a script edited in the hex editor stops being executable.
      const existing: Stats | undefined = await fs.stat(resolved).catch((): undefined => undefined);
      if (existing !== undefined) {
        await temp.chmod(existing.mode & PERMISSION_BITS);
      }
      await temp.close();
      temp = undefined;
      await source?.close();
      source = undefined;
      await fs.rename(tempPath, resolved);
      logger.info('WorkspaceManager.writePieces', `Rewrote ${resolved} (${runs.length} spans)`);
      return true;
    } catch (error: unknown) {
      logger.error('WorkspaceManager', 'Failed to write file', error);
      return false;
    } finally {
      await temp?.close();
      await source?.close();
      await fs.rm(tempPath, { force: true }).catch((): void => undefined);
    }
  }

  /**
   * Reads the immediate children of a directory within the workspace.
   * @param directoryPath The directory to read.
   * @returns Returns the listing, or null when the path is invalid or outside the workspace.
   */
  private async readDirectory(directoryPath: unknown): Promise<DirectoryListing | null> {
    if (!this.workspace.isWithin(directoryPath)) {
      logger.warn('WorkspaceManager.readDirectory', 'Rejected directory outside the workspace');
      return null;
    }
    try {
      return await this.readListing(path.resolve(directoryPath as string));
    } catch (error: unknown) {
      logger.debug('WorkspaceManager', 'Failed to read directory listing', error);
      return null;
    }
  }

  /**
   * Re-opens a previously user-opened folder by path as a workspace root. Honoured only for paths the
   * user has opened through a dialog before, so the renderer cannot register an arbitrary root.
   * @param folderPath The absolute folder path to re-open.
   * @returns Returns the root directory listing, or null when untrusted or unreadable.
   */
  private async reopenFolder(folderPath: unknown): Promise<DirectoryListing | null> {
    if (!this.trusted.has(folderPath)) {
      logger.warn('WorkspaceManager.reopenFolder', 'Rejected untrusted folder path');
      return null;
    }
    const resolved: string = path.resolve(folderPath as string);
    this.workspace.addRoot(resolved);
    logger.info('WorkspaceManager.reopenFolder', `Re-opened workspace root ${resolved}`);
    try {
      const listing: DirectoryListing = await this.readListing(resolved);
      this.trusted.refresh(resolved);
      return listing;
    } catch (error: unknown) {
      logger.warn('WorkspaceManager', `Failed to refresh root ${resolved}; removing`, error);
      this.workspace.removeRoot(resolved);
      return null;
    }
  }

  /**
   * Re-opens a previously user-opened file by path. Honoured for paths the user has opened through a
   * dialog before, or files already within an open workspace, so the renderer cannot read arbitrary
   * files.
   * @param filePath The absolute file path to re-open.
   * @param policy How large a file opens as text, and how its bytes decode.
   * @returns Returns the file selection (text or binary), or null when untrusted or unreadable.
   */
  private async reopenFile(
    filePath: unknown,
    policy: TextReadPolicy,
  ): Promise<OpenSelection | null> {
    if (!this.trusted.has(filePath) && !this.workspace.isWithin(filePath)) {
      logger.warn('WorkspaceManager.reopenFile', 'Rejected untrusted file path');
      return null;
    }
    try {
      const resolved: string = path.resolve(filePath as string);
      const selection: OpenSelection = await this.readFileSelection(resolved, policy);
      this.trusted.refresh(resolved);
      return selection;
    } catch (error: unknown) {
      logger.debug('WorkspaceManager', 'Failed to read file selection', error);
      return null;
    }
  }

  /**
   * Creates an empty file or a folder inside a workspace directory.
   * @param directoryPath The parent directory.
   * @param name The new entry's name.
   * @param type Whether to create a file or a directory.
   * @returns Returns the result describing success or failure.
   */
  private async create(
    directoryPath: unknown,
    name: unknown,
    type: 'file' | 'directory',
  ): Promise<FileOperationResult> {
    if (!this.workspace.isWithin(directoryPath)) {
      logger.warn('WorkspaceManager.create', 'Rejected target outside the workspace');
      return { success: false, error: 'Target is outside the workspace' };
    }
    if (!this.isValidName(name)) {
      logger.warn('WorkspaceManager.create', 'Rejected invalid entry name');
      return { success: false, error: 'Invalid name' };
    }
    const target: string = path.join(path.resolve(directoryPath as string), name as string);
    try {
      if (type === 'directory') {
        await fs.mkdir(target);
      } else {
        await fs.writeFile(target, '', { flag: 'wx' });
      }
      logger.info('WorkspaceManager', `Created ${type} ${target}`);
      return { success: true, path: target };
    } catch (error: unknown) {
      logger.error('WorkspaceManager', `Failed to create ${type} ${target}`, error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Renames a file or folder within the workspace, keeping it in the same directory.
   * @param targetPath The absolute path of the entry to rename.
   * @param newName The new name (a single path segment).
   * @returns Returns the result describing success and the new path.
   */
  private async rename(targetPath: unknown, newName: unknown): Promise<FileOperationResult> {
    if (!this.workspace.isWithin(targetPath)) {
      logger.warn('WorkspaceManager.rename', 'Rejected target outside the workspace');
      return { success: false, error: 'Target is outside the workspace' };
    }
    if (!this.isValidName(newName)) {
      logger.warn('WorkspaceManager.rename', 'Rejected invalid new name');
      return { success: false, error: 'Invalid name' };
    }
    const resolved: string = path.resolve(targetPath as string);
    if (this.workspace.isRoot(resolved)) {
      logger.warn('WorkspaceManager.rename', 'Rejected rename of the workspace root');
      return { success: false, error: 'Cannot rename the workspace root' };
    }
    const destination: string = path.join(path.dirname(resolved), newName as string);
    try {
      if (await this.isDifferentEntry(resolved, destination)) {
        logger.warn('WorkspaceManager.rename', `Rejected rename over ${destination}`);
        return { success: false, error: `${newName as string} already exists` };
      }
      await fs.rename(resolved, destination);
      logger.info('WorkspaceManager', `Renamed ${resolved} to ${destination}`);
      return { success: true, path: destination };
    } catch (error: unknown) {
      logger.error('WorkspaceManager', `Failed to rename ${resolved}`, error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Determines whether a rename's destination is an existing entry other than its source. `fs.rename`
   * replaces what it lands on without a word, which would lose that file. The comparison is by identity
   * rather than by name because on a case-insensitive volume `readme` → `README` lands on itself.
   * @param source The entry being renamed.
   * @param destination The path it would take.
   * @returns Returns true when the rename would replace a different entry.
   */
  private async isDifferentEntry(source: string, destination: string): Promise<boolean> {
    const existing: Stats | undefined = await fs
      .lstat(destination)
      .catch((): undefined => undefined);
    if (existing === undefined) {
      return false;
    }
    const entry: Stats = await fs.lstat(source);
    return entry.ino !== existing.ino || entry.dev !== existing.dev;
  }

  /**
   * Deletes a file or folder within the workspace, to the operating system's trash where it can.
   *
   * Trashing rather than unlinking is the whole recovery story for deletes made from the app: there is
   * no in-app undo stack, so an unrecoverable recursive folder removal one pixel from Rename is not a
   * command worth offering. `shell.trashItem` fails on filesystems and platforms that have no trash
   * (network volumes, some containers), and a delete the user asked for should still happen — so the
   * fallback removes permanently and says so in the result, letting the caller word its confirmation
   * for what actually occurred rather than for what it hoped would.
   * Move to Trash turned off asks for the permanent removal outright, and the renderer's confirmation
   * says so.
   * @param targetPath The absolute path of the entry to delete.
   * @param permanent Whether to skip the trash.
   * @returns Returns the result describing success or failure, and whether the entry was trashed.
   */
  private async delete(targetPath: unknown, permanent: boolean): Promise<FileOperationResult> {
    if (!this.workspace.isWithin(targetPath)) {
      logger.warn('WorkspaceManager.delete', 'Rejected target outside the workspace');
      return { success: false, error: 'Target is outside the workspace' };
    }
    const resolved: string = path.resolve(targetPath as string);
    if (this.workspace.isRoot(resolved)) {
      logger.warn('WorkspaceManager.delete', 'Rejected delete of the workspace root');
      return { success: false, error: 'Cannot delete the workspace root' };
    }
    const result: FileOperationResult = await trashOrRemove(
      resolved,
      (target: string): Promise<void> =>
        permanent ? Promise.reject(new Error('Permanent')) : shell.trashItem(target),
      (target: string): Promise<void> => fs.rm(target, { recursive: true, force: false }),
    );
    if (!result.success) {
      logger.error('WorkspaceManager', `Failed to delete ${resolved}`, result.error);
    } else {
      logger.info('WorkspaceManager', `${result.trashed ? 'Trashed' : 'Deleted'} ${resolved}`);
    }
    return result;
  }

  /**
   * Reads a file and classifies it as an image, text or binary. Images and binary files are
   * recognised but not decoded, so the renderer can route them to the image viewer or the hex editor.
   * @param filePath The absolute path of the file to read.
   * @param policy How large a file opens as text (Large File Size Limit), and how its bytes decode.
   * @returns Returns an image, text-file or binary selection.
   */
  private async readFileSelection(
    filePath: string,
    policy: TextReadPolicy,
  ): Promise<OpenSelection> {
    const stats: Stats = await fs.stat(filePath);
    // Opening a FIFO blocks until a writer appears, which pins a thread-pool thread and leaves the
    // caller waiting forever; a device reads without end. Only a regular file is a document.
    if (!stats.isFile()) {
      throw new Error(`Not a regular file: ${filePath}`);
    }
    // An image is recognised by its extension before its contents are sniffed: a PNG would otherwise
    // sniff as binary and an SVG as text, and both belong in the image viewer. The extension list is
    // the one the media protocol serves, so every file classified here is one the viewer can display.
    if (imageMimeTypeOf(filePath) !== undefined) {
      logger.debug('WorkspaceManager.readFileSelection', `${filePath} classified image`);
      return { kind: 'image', path: filePath };
    }
    // A text file past the cap opens in the binary/hex editor, which reads it in windows on demand:
    // decoding a multi-hundred-megabyte log into one string, shipping it over IPC, and mounting it
    // in Monaco would stall the whole application.
    if (stats.size > policy.limit || (await this.isBinaryFile(filePath))) {
      logger.debug(
        'WorkspaceManager.readFileSelection',
        `${filePath} classified binary (${stats.size} bytes)`,
      );
      return { kind: 'binary', path: filePath };
    }
    const decoded: DecodedText = decodeText(await fs.readFile(filePath), policy.decode);
    recordSessionDocument(filePath);
    logger.trace(
      'WorkspaceManager.readFileSelection',
      `Read text file ${filePath} (${stats.size} bytes, ${decoded.encoding})`,
    );
    return { kind: 'file', file: this.readFileInfo(filePath, decoded) };
  }

  /**
   * Determines whether a file is binary by sniffing only its leading bytes, so a large binary is
   * classified without reading it whole (the binary/hex editor then reads it in windows on demand).
   * @param filePath The absolute path of the file to sniff.
   * @returns Returns true when a NUL byte is found within the sniffed header.
   */
  private async isBinaryFile(filePath: string): Promise<boolean> {
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(filePath, 'r');
      const header: Buffer = Buffer.alloc(BINARY_SNIFF_LENGTH);
      const { bytesRead }: { bytesRead: number } = await handle.read(
        header,
        0,
        BINARY_SNIFF_LENGTH,
        0,
      );
      return this.isBinary(header.subarray(0, bytesRead));
    } finally {
      await handle?.close();
    }
  }

  /**
   * Builds a {@link FileInfo} from a file's path and decoded content.
   * @param filePath The absolute path of the file.
   * @param decoded The decoded text, the encoding it was read in and whether it had a byte-order mark.
   * @returns Returns the file info.
   */
  private readFileInfo(filePath: string, decoded: DecodedText): FileInfo {
    return {
      path: filePath,
      name: path.basename(filePath),
      extension: path.extname(filePath),
      content: decoded.text,
      encoding: decoded.encoding,
      hasBom: decoded.bom,
    };
  }

  /**
   * Determines whether a buffer looks like binary content by scanning its leading bytes for a NUL,
   * the same heuristic editors use to avoid opening binaries as text.
   * @param buffer The file content to inspect.
   * @returns Returns true when a NUL byte is found within the sniffed range.
   */
  private isBinary(buffer: Buffer): boolean {
    // UTF-16 text is half NULs; its byte-order mark says it is text.
    if (hasUtf16ByteOrderMark(buffer)) {
      return false;
    }
    const length: number = Math.min(buffer.length, BINARY_SNIFF_LENGTH);
    for (let index: number = 0; index < length; index += 1) {
      if (buffer[index] === NUL_BYTE) {
        return true;
      }
    }
    return false;
  }

  /**
   * Reads a directory's immediate children, ordered directories-first then by name
   * (case-insensitive).
   * @param directoryPath The absolute directory path.
   * @returns Returns the directory listing.
   */
  private async readListing(directoryPath: string): Promise<DirectoryListing> {
    const dirents: Dirent[] = await fs.readdir(directoryPath, { withFileTypes: true });
    // A worktree folder kept inside the repository is a whole other copy of its files, opened as a
    // workspace of its own rather than browsed from this one (#1677).
    const parent: string = path.basename(directoryPath);
    const entries: DirectoryEntry[] = dirents
      .filter(
        (dirent: Dirent): boolean =>
          !(dirent.isDirectory() && isWorktreeFolder(parent, dirent.name)),
      )
      .map((dirent: Dirent): DirectoryEntry => ({
        name: dirent.name,
        path: path.join(directoryPath, dirent.name),
        type: dirent.isDirectory() ? 'directory' : 'file',
      }))
      .sort((a: DirectoryEntry, b: DirectoryEntry): number => {
        const orderA: number = a.type === 'directory' ? DIRECTORY_ORDER : FILE_ORDER;
        const orderB: number = b.type === 'directory' ? DIRECTORY_ORDER : FILE_ORDER;
        return orderA - orderB || a.name.localeCompare(b.name);
      });
    return { path: directoryPath, name: path.basename(directoryPath), entries };
  }

  /**
   * Determines whether a proposed entry name is a single, safe path segment.
   * @param name The name to validate.
   * @returns Returns true when the name is non-empty and contains no path separators or traversal.
   */
  private isValidName(name: unknown): boolean {
    return (
      typeof name === 'string' &&
      name.length > 0 &&
      name === path.basename(name) &&
      name !== '.' &&
      name !== '..'
    );
  }
}

/**
 * Determines whether a path lies strictly inside a root, whatever the root (a drive's root included).
 * @param target The path.
 * @param root The root.
 * @returns Returns true when the path is beneath the root.
 */
function isInside(target: string, root: string): boolean {
  const relative: string = path.relative(path.resolve(root), path.resolve(target));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
