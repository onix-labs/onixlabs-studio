import { inject, Service } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import { Log } from '@shared/angular/services/log/log';
import {
  ConfirmDestructiveRequest,
  FileChannel,
  FileInfo,
  FileTooLarge,
  FileWriteResult,
  SaveDialogChoice,
} from '@shared/api/file-channels';
import type { TextEncoding } from '@shared/api/text-encodings';
import { textDecodeOptionsFrom } from '@shared/angular/services/documents/document-defaults';
import { Settings } from '@shared/angular/services/settings/settings';

/**
 * Holds the result returned when a write is attempted outside Electron.
 */
const UNAVAILABLE_WRITE: FileWriteResult = {
  success: false,
  error: 'File access is only available when running inside Electron.',
};

/**
 * Represents the renderer-side file client: the typed wrapper around the file/dialog IPC channels,
 * driven over the generic {@link Bridge} transport (`window.bridge`). It is the file slice of the old
 * `window.studio`, naming its channels from the shared {@link FileChannel} contract.
 *
 * When the application runs outside Electron (served as a plain web app or under unit tests) the
 * bridge is absent and every operation degrades to a safe no-op so callers never throw.
 */
@Service()
export class FileSystem {
  /**
   * Holds the generic transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Gets a value indicating whether a real bridge is available (i.e. running in Electron).
   */
  public readonly isElectron: boolean = this.bridge !== undefined;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the settings, read for how files decode.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Reads a file from disk, its encoding told from its bytes as Default Encoding and Auto-Detect
   * Encoding say, unless one is named.
   * @param path The absolute path of the file to read.
   * @param encoding An encoding to read it in whatever its bytes suggest, or undefined to tell it.
   * @returns Returns the file info, or null when unavailable or unreadable.
   */
  public read(path: string, encoding?: TextEncoding): Promise<FileInfo | null> {
    return (
      this.bridge?.invoke<FileInfo | null>(
        FileChannel.Read,
        path,
        textDecodeOptionsFrom(this.settings, encoding),
      ) ?? Promise.resolve(null)
    );
  }

  /**
   * Reads a file from disk as {@link read} does, but only while it is within Large File Size Limit: a
   * file open as text that has grown past it is not read whole again.
   * @param path The absolute path of the file to read.
   * @returns Returns the file info; that it is past the limit; or null when it is unavailable or
   * unreadable.
   */
  public readWithinLimit(path: string): Promise<FileInfo | FileTooLarge | null> {
    return (
      this.bridge?.invoke<FileInfo | FileTooLarge | null>(
        FileChannel.Read,
        path,
        textDecodeOptionsFrom(this.settings),
        this.settings.get('textEditor.largeFileSizeMb'),
      ) ?? Promise.resolve(null)
    );
  }

  /**
   * Writes bytes to a file, replacing what was there — a file Studio produces, such as an export.
   * @param path The absolute path, as a save dialog chose it.
   * @param bytes The bytes.
   * @returns Returns a promise resolving whether it was written.
   */
  public writeBytes(path: string, bytes: Uint8Array): Promise<FileWriteResult> {
    this.log.trace('FileSystem', 'Writing bytes', path);
    return (
      this.bridge?.invoke<FileWriteResult>(FileChannel.WriteBytes, path, bytes) ??
      Promise.resolve(UNAVAILABLE_WRITE)
    );
  }

  /**
   * Writes contents to a file on disk.
   * @param path The absolute path to write to.
   * @param content The contents to write.
   * @param hasBom Whether to prefix the contents with the encoding's byte-order mark. Defaults to
   * false.
   * @param encoding The encoding to write in. Defaults to UTF-8.
   * @param createFolder Whether to create the file's folder when it is missing, as putting back a file
   * deleted with its folder does. Defaults to false.
   * @returns Returns the result describing success or failure; a character the encoding cannot hold
   * fails the write, saying which.
   */
  public write(
    path: string,
    content: string,
    hasBom: boolean = false,
    encoding: TextEncoding = 'utf8',
    createFolder: boolean = false,
  ): Promise<FileWriteResult> {
    this.log.trace('FileSystem', 'Writing file', path, encoding);
    return (
      this.bridge?.invoke<FileWriteResult>(
        FileChannel.Write,
        path,
        content,
        hasBom,
        encoding,
        createFolder,
      ) ?? Promise.resolve(UNAVAILABLE_WRITE)
    );
  }

  /**
   * Shows an open-file dialog and reads every chosen file. The dialog is multi-select: opening several
   * files at once is ordinary behaviour, and the tab system already holds many documents.
   * @returns Returns the chosen files' info, empty when cancelled or unavailable.
   */
  public openDialog(): Promise<readonly FileInfo[]> {
    return (
      this.bridge?.invoke<readonly FileInfo[]>(
        FileChannel.OpenFileDialog,
        textDecodeOptionsFrom(this.settings),
      ) ?? Promise.resolve([])
    );
  }

  /**
   * Shows an open-image dialog and returns the chosen file's absolute path, without reading it.
   * @returns Returns the chosen image's absolute path, or null when cancelled or unavailable.
   */
  public pickImage(): Promise<string | null> {
    return this.bridge?.invoke<string | null>(FileChannel.PickImage) ?? Promise.resolve(null);
  }

  /**
   * Shows an open dialog for a single file or folder and returns the chosen absolute path, without
   * reading it.
   * @param kind Whether to pick a file or a folder.
   * @returns Returns the chosen path, or null when cancelled or unavailable.
   */
  public async pickPath(kind: 'file' | 'folder'): Promise<string | null> {
    const paths: readonly string[] = await this.pickPathsOfKind(kind, false);
    return paths[0] ?? null;
  }

  /**
   * Shows a multi-select open dialog for files and returns every chosen absolute path, without reading
   * them. Folders are deliberately not offered here: multi-select is possible for directories but
   * nothing asks for it (see {@link pickPath}).
   * @returns Returns the chosen paths, empty when cancelled or unavailable.
   */
  public pickPaths(): Promise<readonly string[]> {
    return this.pickPathsOfKind('file', true);
  }

  /**
   * Invokes the pick-path dialog.
   * @param kind Whether to pick files or a folder.
   * @param multiple Whether the file dialog accepts more than one selection.
   * @returns Returns the chosen paths, empty when cancelled or unavailable.
   */
  private pickPathsOfKind(kind: 'file' | 'folder', multiple: boolean): Promise<readonly string[]> {
    return (
      this.bridge?.invoke<readonly string[]>(FileChannel.PickPath, kind, multiple) ??
      Promise.resolve([])
    );
  }

  /**
   * Shows a save-file dialog and returns the chosen path.
   * @param defaultPath The path suggested in the dialog.
   * @returns Returns the chosen path, or null when cancelled or unavailable.
   */
  public saveDialog(defaultPath?: string): Promise<string | null> {
    return (
      this.bridge?.invoke<string | null>(FileChannel.SaveFileDialog, defaultPath) ??
      Promise.resolve(null)
    );
  }

  /**
   * Shows a confirmation dialog asking whether to save unsaved changes.
   * @param fileName The name of the file with unsaved changes.
   * @returns Returns the user's choice; defaults to discarding when unavailable.
   */
  public confirmDestructive(request: ConfirmDestructiveRequest): Promise<boolean> {
    if (this.bridge === undefined) {
      return Promise.resolve(false);
    }
    return this.bridge.invoke<boolean>(FileChannel.ConfirmDestructive, request);
  }

  /**
   * Shows a confirmation dialog asking whether to save unsaved changes.
   * @param fileName The name of the file with unsaved changes.
   * @returns Returns the user's choice.
   */
  public confirmSave(fileName: string): Promise<SaveDialogChoice> {
    return (
      this.bridge?.invoke<SaveDialogChoice>(FileChannel.ConfirmSave, fileName) ??
      Promise.resolve('dontSave')
    );
  }
}
