import { inject, Service } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import {
  ApiClientChannel,
  ApiPassphraseKeeping,
  ApiPassphraseStatus,
} from '@shared/api/api-client-channels';
import { AS_AUTHORITY, ApiFileUse } from '@shared/api/api-client-types';
import type { ApiCollectionRoute } from '@shared/api/api-proxy';
import {
  sanitizeClientCertificates,
  sanitizeFileUses,
  secretPathOf,
  unapprovedUses,
  uniqueUses,
} from '@shared/api/api-tls';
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
   * Holds what else names key and PFX files, such as open workspaces' collections.
   */
  private readonly secretPathProviders: Set<() => readonly string[]> = new Set<
    () => readonly string[]
  >();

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
   * Asks which proxies' usernames have a password kept, and whether one given now is kept across
   * launches.
   * @param keys The proxies and usernames, from `proxyCredentialKey`.
   * @returns Returns a promise resolving the status.
   */
  public async proxyPasswordStatus(keys: readonly string[]): Promise<ApiPassphraseStatus> {
    if (this.bridge === undefined) {
      return NO_STATUS;
    }
    try {
      return await this.bridge.invoke<ApiPassphraseStatus>(
        ApiClientChannel.ProxyPasswordStatus,
        keys,
      );
    } catch (error: unknown) {
      this.log.warn('api-explorer.proxy', 'Proxy password status failed', error);
      return NO_STATUS;
    }
  }

  /**
   * Hands a proxy password to the main process to keep.
   * @param key The proxy and username it signs in with, from `proxyCredentialKey`.
   * @param password The password.
   * @returns Returns a promise resolving where it is kept, or null when it could not be.
   */
  public async setProxyPassword(
    key: string,
    password: string,
  ): Promise<ApiPassphraseKeeping | null> {
    if (this.bridge === undefined) {
      return null;
    }
    try {
      return await this.bridge.invoke<ApiPassphraseKeeping>(
        ApiClientChannel.SetProxyPassword,
        key,
        password,
      );
    } catch (error: unknown) {
      // The error, which names no password; never the arguments.
      this.log.warn('api-explorer.proxy', 'Keeping a proxy password failed', error);
      return null;
    }
  }

  /**
   * Has the main process forget a proxy password.
   * @param key The proxy and username it signs in with.
   * @returns Returns a promise resolving once forgotten.
   */
  public async forgetProxyPassword(key: string): Promise<void> {
    try {
      await this.bridge?.invoke<void>(ApiClientChannel.ForgetProxyPassword, key);
    } catch (error: unknown) {
      this.log.warn('api-explorer.proxy', 'Forgetting a proxy password failed', error);
    }
  }

  /**
   * Gets the uses of files the user has allowed a collection to make.
   * @returns Returns the uses: a file and the host pattern it may be shown to.
   */
  public approved(): readonly ApiFileUse[] {
    return sanitizeFileUses(this.settings.get('apiExplorer.approvedCertificateFiles'));
  }

  /**
   * Allows collections to make some uses of files on this machine.
   * @param uses The uses.
   */
  public approve(uses: readonly ApiFileUse[]): void {
    const approved: readonly ApiFileUse[] = this.approved();
    const added: readonly ApiFileUse[] = unapprovedUses(uniqueUses(uses), approved);
    if (added.length > 0) {
      this.settings.set('apiExplorer.approvedCertificateFiles', [...approved, ...added]);
    }
  }

  /**
   * Makes sure the user allows what a collection asks of this machine, asking once about all of it: the
   * uses of files not yet allowed, and the requests that would go without checking the server's
   * certificate. A collection file can come from anyone, and naming a key in one must not be enough to
   * have it read and shown to a host of the file's choosing, nor to have certificate checks quietly
   * turned off.
   * @param collection The collection's name, for the question.
   * @param uses The uses of files it makes.
   * @param unverified How many of its requests not yet allowed turn certificate checks off.
   * @param route How the collection would change the way its requests go, not yet allowed, or null
   * for nothing to ask about.
   * @returns Returns a promise resolving true when the user allows it all.
   */
  public async allow(
    collection: string,
    uses: readonly ApiFileUse[],
    unverified: number,
    route: ApiCollectionRoute | null = null,
  ): Promise<boolean> {
    const asked: readonly ApiFileUse[] = unapprovedUses(uniqueUses(uses), this.approved());
    if (asked.length === 0 && unverified === 0 && route === null) {
      return true;
    }
    const lines: readonly string[] = [
      ...asked.map((use: ApiFileUse): string => this.describe(use)),
      ...(unverified > 0
        ? [
            $localize`:Line in the question about a collection, saying how many requests skip the server certificate check:Requests in this collection that don't check the server's certificate: ${unverified}:count:`,
          ]
        : []),
      ...(route === null ? [] : this.routeLines(route)),
    ];
    const allowed: boolean = await this.fileSystem.confirmDestructive(
      route === null
        ? {
            title: $localize`:Title of the question asking to use a collection's certificate files:Certificate Files`,
            message: $localize`:Question asked before a collection's certificate files or certificate settings are used for the first time:Let “${collection}:collection:” use these certificate settings?`,
            detail: `${$localize`:Detail of the certificate files question, shown above the list of files:The collection names files on this computer that Studio hasn't been allowed to read, or changes how servers are checked. Only allow what you expect it to use.`}\n\n${lines.join('\n')}`,
            confirmLabel: $localize`:Button that allows a collection to use certificate files:Allow`,
          }
        : {
            title: $localize`:Title of the question asking to let a collection send through its own proxy:Collection Connection Settings`,
            message: $localize`:Question asked before a collection's own proxy, certificate files or certificate settings are used for the first time:Let “${collection}:collection:” use these connection settings?`,
            detail: `${$localize`:Detail of the question about a collection's own proxy and certificate settings, shown above the list:The collection changes which proxy its requests go through, and may name files on this computer or change how servers are checked. A proxy sees where every request goes. It can read any request that isn't HTTPS, or whose certificate check is off, including the collection's sign-in headers and tokens. Only allow what you expect it to use.`}\n\n${lines.join('\n')}`,
            confirmLabel: $localize`:Button that allows a collection to use certificate files:Allow`,
          },
    );
    this.log.info('api-explorer.certificates', 'Asked to allow certificate settings', {
      collection,
      files: asked.length,
      unverified,
      route,
      allowed,
    });
    if (allowed) {
      this.approve(asked);
    }
    return allowed;
  }

  /**
   * Describes for the user how a collection would change the way its requests go.
   * @param route The change.
   * @returns Returns the lines the question shows.
   */
  private routeLines(route: ApiCollectionRoute): readonly string[] {
    const proxy: string | null = route.via;
    const hosts: string = route.bypass;
    return [
      proxy === null
        ? $localize`:Line in the question about a collection, saying it sends its requests directly rather than through the proxy Settings uses:Sends its requests directly, not through the proxy Settings uses`
        : $localize`:Line in the question about a collection, naming the proxy it sends its requests through:Sends its requests through the proxy ${proxy}:proxy:`,
      ...(hosts === ''
        ? []
        : [
            $localize`:Line in the question about a collection, listing the hosts it reaches without a proxy:Reaches these hosts directly, not through a proxy: ${hosts}:hosts:`,
          ]),
    ];
  }

  /**
   * Describes a use of a file for the user: the file, and the hosts and port it is shown to, or that
   * it is trusted as an authority.
   * @param use The use.
   * @returns Returns the description.
   */
  public describe(use: ApiFileUse): string {
    const path: string = use.path;
    const port: number | undefined = use.port;
    if (use.host === AS_AUTHORITY) {
      return $localize`:A file in the question about a collection's files, trusted as a certificate authority:${path}:path: (as an authority)`;
    }
    if (use.host === '*') {
      return port === undefined
        ? $localize`:A file in the question about a collection's files, shown to every server:${path}:path: (shown to every host)`
        : $localize`:A file in the question about a collection's files, shown to every server on one port:${path}:path: (shown to every host, port ${port}:port:)`;
    }
    const host: string = use.host;
    return port === undefined
      ? $localize`:A file in the question about a collection's files, and the hosts it is shown to:${path}:path: (shown to ${host}:host:)`
      : $localize`:A file in the question about a collection's files, and the hosts and port it is shown to:${path}:path: (shown to ${host}:host:, port ${port}:port:)`;
  }

  /**
   * Registers something else that names key and PFX files, such as an open workspace's collections,
   * so a passphrase is not forgotten while it still names the file.
   * @param provider Lists the files it names.
   * @returns Returns a function that unregisters it.
   */
  public registerSecretPaths(provider: () => readonly string[]): () => void {
    this.secretPathProviders.add(provider);
    return (): void => {
      this.secretPathProviders.delete(provider);
    };
  }

  /**
   * Forgets a key's passphrase once nothing names the file any more: no client certificate in
   * Settings, and none in an open workspace's collections.
   * @param path The key or PFX file.
   * @returns Returns a promise resolving once done.
   */
  public async forgetIfUnused(path: string): Promise<void> {
    if (path === '') {
      return;
    }
    const named: boolean =
      sanitizeClientCertificates(this.settings.get('apiExplorer.clientCertificates'))
        .map(secretPathOf)
        .includes(path) ||
      [...this.secretPathProviders].some((provider: () => readonly string[]): boolean =>
        provider().includes(path),
      );
    if (!named) {
      this.log.info('api-explorer.certificates', 'Forgetting an unused passphrase', { path });
      await this.forgetPassphrase(path);
    }
  }
}
