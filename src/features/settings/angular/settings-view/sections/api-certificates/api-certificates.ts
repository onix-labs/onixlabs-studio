import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import {
  AS_AUTHORITY,
  type ApiClientCertificate,
  type ApiFileUse,
} from '@shared/api/api-client-types';
import {
  sanitizeCertificatePaths,
  sanitizeClientCertificates,
  sanitizeFileUses,
} from '@shared/api/api-tls';
import { CertificateFileList } from '@shared/angular/components/api-tls/certificate-file-list/certificate-file-list';
import { ClientCertificateList } from '@shared/angular/components/api-tls/client-certificate-list/client-certificate-list';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { SETTINGS_BY_KEY } from '@shared/angular/services/settings/settings-registry';
import type { SettingDef } from '@shared/angular/services/settings/settings-schema';

/**
 * Represents Settings › API Explorer › Certificates (#1674): the client certificates presented by
 * host, the extra authorities trusted, and the certificate files collections have been allowed to
 * use. Every file is chosen in the file dialog; passphrases go to the main process to keep, never into
 * Settings.
 */
@Component({
  selector: 'app-api-certificates',
  imports: [CertificateFileList, ClientCertificateList, SettingRow],
  templateUrl: './api-certificates.html',
  styleUrls: ['../section.scss', './api-certificates.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiCertificatesSettings {
  /**
   * Holds the settings the lists are kept in.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Gets the Client Certificates setting's registry entry.
   */
  protected readonly clientDefinition: SettingDef | undefined = SETTINGS_BY_KEY.get(
    'apiExplorer.clientCertificates',
  );

  /**
   * Gets the Certificate Authorities setting's registry entry.
   */
  protected readonly authorityDefinition: SettingDef | undefined = SETTINGS_BY_KEY.get(
    'apiExplorer.caCertificates',
  );

  /**
   * Gets the Allowed Collection Files setting's registry entry.
   */
  protected readonly approvedDefinition: SettingDef | undefined = SETTINGS_BY_KEY.get(
    'apiExplorer.approvedCertificateFiles',
  );

  /**
   * Gets the label of the button that adds an authority.
   */
  protected readonly addAuthorityLabel: string = $localize`:Button that opens the file dialog to add a certificate authority:Add Authority…`;

  /**
   * Gets what is shown while no authority is added.
   */
  protected readonly noAuthorities: string = $localize`:Shown when no extra certificate authority is trusted:Only the usual public authorities are trusted.`;

  /**
   * Gets what is shown while no collection file is allowed.
   */
  protected readonly noApproved: string = $localize`:Shown when no collection has been allowed to use certificate files:No collection has been allowed to use certificate files.`;

  /**
   * Gets the client certificates.
   */
  protected readonly certificates: Signal<readonly ApiClientCertificate[]> = computed(
    (): readonly ApiClientCertificate[] =>
      sanitizeClientCertificates(this.settings.value('apiExplorer.clientCertificates')()),
  );

  /**
   * Gets the authorities.
   */
  protected readonly authorities: Signal<readonly string[]> = computed((): readonly string[] =>
    sanitizeCertificatePaths(this.settings.value('apiExplorer.caCertificates')()),
  );

  /**
   * Gets the uses of files collections have been allowed to make.
   */
  private readonly approvedUses: Signal<readonly ApiFileUse[]> = computed(
    (): readonly ApiFileUse[] =>
      sanitizeFileUses(this.settings.value('apiExplorer.approvedCertificateFiles')()),
  );

  /**
   * Gets the allowed uses as the list shows them: each file with the hosts it may be shown to.
   */
  protected readonly approved: Signal<readonly string[]> = computed((): readonly string[] =>
    this.approvedUses().map((use: ApiFileUse): string => this.describe(use)),
  );

  /**
   * Stores the client certificates.
   * @param certificates The certificates.
   */
  protected setCertificates(certificates: readonly ApiClientCertificate[]): void {
    this.log.info('settings.api-explorer', 'Client certificates changed', certificates.length);
    this.settings.set('apiExplorer.clientCertificates', certificates);
  }

  /**
   * Stores the authorities.
   * @param paths The files.
   */
  protected setAuthorities(paths: readonly string[]): void {
    this.log.info('settings.api-explorer', 'Certificate authorities changed', paths.length);
    this.settings.set('apiExplorer.caCertificates', paths);
  }

  /**
   * Stores the files collections have been allowed to use.
   * @param paths The files.
   */
  protected setApproved(paths: readonly string[]): void {
    const kept: readonly ApiFileUse[] = this.approvedUses().filter((use: ApiFileUse): boolean =>
      paths.includes(this.describe(use)),
    );
    this.log.info('settings.api-explorer', 'Allowed collection files changed', kept.length);
    this.settings.set('apiExplorer.approvedCertificateFiles', kept);
  }

  /**
   * Describes an allowed use of a file, as the list shows it.
   * @param use The use.
   * @returns Returns the file and the hosts it may be shown to, or that it is an authority.
   */
  private describe(use: ApiFileUse): string {
    return use.host === AS_AUTHORITY
      ? $localize`:A file in the question about a collection's files, trusted as a certificate authority:${use.path}:path: (as an authority)`
      : $localize`:A file in the question about a collection's files, and the hosts it is shown to:${use.path}:path: (shown to ${use.host}:host:)`;
  }
}
