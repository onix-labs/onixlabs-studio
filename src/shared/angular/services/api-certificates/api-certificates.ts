import { inject, Service } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import {
  ApiClientChannel,
  ApiPassphraseKeeping,
  ApiPassphraseStatus,
} from '@shared/api/api-client-channels';
import { sanitizeCertificatePaths, unapprovedFiles } from '@shared/api/api-tls';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';

/**
 * What is known of passphrases outside Electron: nothing is kept, and nothing could be.
 */
const NO_STATUS: ApiPassphraseStatus = { persistent: false, kept: [] };

/**
 * The API Explorer's certificate files as Settings and the collection dialog handle them (#1674):
 * choosing a file, the passphrases the main process keeps for keys and PFX files, and the files the
 * user has allowed a collection to name.
 *
 * Passphrases only ever go one way. This hands one to the main process, which keeps it in the system's
 * secure storage; nothing reads one back. What comes back is only which files have one.
 */
@Service()
export class ApiCertificates {
  /**
   * Holds the IPC transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the file system, whose dialogs choose files and ask questions.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the settings the allowed files are kept in.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Opens the file dialog for a certificate, key or PFX file.
   * @returns Returns a promise resolving the chosen absolute path, or null when cancelled.
   */
  public choose(): Promise<string | null> {
    return this.fileSystem.pickPath('file');
  }

  /**
   * Asks which of some key and PFX files have a passphrase kept, and whether one given now is kept
   * across launches.
   * @param paths The files.
   * @returns Returns a promise resolving the status.
   */
  public async status(paths: readonly string[]): Promise<ApiPassphraseStatus> {
    if (this.bridge === undefined) {
      return NO_STATUS;
    }
    try {
      return await this.bridge.invoke<ApiPassphraseStatus>(
        ApiClientChannel.PassphraseStatus,
        paths,
      );
    } catch (error: unknown) {
      this.log.warn('api-explorer.certificates', 'Passphrase status failed', error);
      return NO_STATUS;
    }
  }

  /**
   * Hands a passphrase to the main process to keep.
   * @param path The key or PFX file it unlocks.
   * @param passphrase The passphrase.
   * @returns Returns a promise resolving where it is kept, or null when it could not be.
   */
  public async setPassphrase(
    path: string,
    passphrase: string,
  ): Promise<ApiPassphraseKeeping | null> {
    if (this.bridge === undefined) {
      return null;
    }
    try {
      return await this.bridge.invoke<ApiPassphraseKeeping>(
        ApiClientChannel.SetPassphrase,
        path,
        passphrase,
      );
    } catch (error: unknown) {
      // The error, which names no passphrase; never the arguments.
      this.log.warn('api-explorer.certificates', 'Keeping a passphrase failed', error);
      return null;
    }
  }

  /**
   * Has the main process forget a passphrase.
   * @param path The key or PFX file it unlocks.
   * @returns Returns a promise resolving once forgotten.
   */
  public async forgetPassphrase(path: string): Promise<void> {
    try {
      await this.bridge?.invoke<void>(ApiClientChannel.ForgetPassphrase, path);
    } catch (error: unknown) {
      this.log.warn('api-explorer.certificates', 'Forgetting a passphrase failed', error);
    }
  }

  /**
   * Gets the files the user has allowed a collection to name.
   * @returns Returns the absolute paths.
   */
  public approved(): readonly string[] {
    return sanitizeCertificatePaths(this.settings.get('apiExplorer.approvedCertificateFiles'));
  }

  /**
   * Allows collections to name some files on this machine.
   * @param paths The files.
   */
  public approve(paths: readonly string[]): void {
    const approved: readonly string[] = this.approved();
    const added: readonly string[] = unapprovedFiles(paths, approved);
    if (added.length > 0) {
      this.settings.set('apiExplorer.approvedCertificateFiles', [...approved, ...added]);
    }
  }

  /**
   * Makes sure the user allows the files a collection names, asking about any not yet allowed. A
   * collection file can come from anyone, and naming a file in one must not be enough to have Studio
   * read it — a key from somebody else's machine, or something that isn't a certificate at all.
   * @param collection The collection's name, for the question.
   * @param files The files it names.
   * @returns Returns a promise resolving true when every file is allowed.
   */
  public async allow(collection: string, files: readonly string[]): Promise<boolean> {
    const asked: readonly string[] = unapprovedFiles(files, this.approved());
    if (asked.length === 0) {
      return true;
    }
    const allowed: boolean = await this.fileSystem.confirmDestructive({
      title: $localize`:Title of the question asking to use a collection's certificate files:Certificate Files`,
      message: $localize`:Question asked before a collection's certificate files are read for the first time:Let “${collection}:collection:” use these certificate files?`,
      detail: `${$localize`:Detail of the certificate files question, shown above the list of files:The collection names files on this computer that Studio hasn't been allowed to read. Only allow files you expect it to use.`}\n\n${asked.join('\n')}`,
      confirmLabel: $localize`:Button that allows a collection to use certificate files:Allow`,
    });
    this.log.info('api-explorer.certificates', 'Asked to allow certificate files', {
      collection,
      files: asked.length,
      allowed,
    });
    if (allowed) {
      this.approve(asked);
    }
    return allowed;
  }
}
