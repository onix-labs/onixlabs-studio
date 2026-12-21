import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import type { ApiPassphraseStatus } from '@shared/api/api-client-channels';
import type { ApiCertificateFormat, ApiClientCertificate } from '@shared/api/api-client-types';
import { secretPathOf } from '@shared/api/api-tls';
import { Button } from '@shared/angular/components/forms/button/button';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';

/**
 * Holds the highest TCP port.
 */
const MAX_PORT: number = 65535;

/**
 * Names the texts the list shows.
 */
type ListText =
  | 'host'
  | 'hostPlaceholder'
  | 'port'
  | 'portPlaceholder'
  | 'format'
  | 'certificate'
  | 'pfx'
  | 'key'
  | 'none'
  | 'passphrase'
  | 'save'
  | 'forget'
  | 'remove'
  | 'add';

/**
 * Edits a list of client certificates for the API Explorer (#1674): the host and port each is shown
 * to, its files, chosen in the file dialog, and its passphrase, which goes straight to the main
 * process to keep and is never shown again. Used by Settings › API Explorer › Certificates and by a
 * collection's TLS dialog.
 */
@Component({
  selector: 'app-client-certificate-list',
  imports: [Button, Dropdown, PasswordField, TextField],
  templateUrl: './client-certificate-list.html',
  styleUrl: './client-certificate-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClientCertificateList {
  /**
   * Gets the certificates.
   */
  public readonly certificates: InputSignal<readonly ApiClientCertificate[]> =
    input.required<readonly ApiClientCertificate[]>();

  /**
   * Reports the certificates after an edit.
   */
  public readonly certificatesChange: OutputEmitterRef<readonly ApiClientCertificate[]> =
    output<readonly ApiClientCertificate[]>();

  /**
   * Reports a file the user chose in the file dialog.
   */
  public readonly chosen: OutputEmitterRef<string> = output<string>();

  /**
   * Holds the certificate files and passphrases.
   */
  private readonly files: ApiCertificates = inject(ApiCertificates);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds what the main process keeps of the certificates' passphrases.
   */
  protected readonly status: WritableSignal<ApiPassphraseStatus> = signal<ApiPassphraseStatus>({
    persistent: true,
    kept: [],
  });

  /**
   * Holds the passphrase being typed for each certificate, by entry id.
   */
  protected readonly drafts: WritableSignal<ReadonlyMap<string, string>> = signal<
    ReadonlyMap<string, string>
  >(new Map<string, string>());

  /**
   * Gets the files whose passphrases matter: each certificate's key or PFX file.
   */
  private readonly secretPaths: Signal<readonly string[]> = computed((): readonly string[] =>
    this.certificates()
      .map(secretPathOf)
      .filter((path: string): boolean => path !== ''),
  );

  /**
   * Gets the formats offered.
   */
  protected readonly formatOptions: readonly DropdownOption[] = [
    {
      value: 'pem',
      label: $localize`:A client certificate stored as PEM files, a certificate and a key:PEM Files`,
    },
    {
      value: 'pfx',
      label: $localize`:A client certificate stored as one PKCS#12 file:PFX / PKCS#12`,
    },
  ];

  /**
   * Gets the texts the template shows, marked for translation here because a binding can't be.
   */
  protected readonly text: Readonly<Record<ListText, string>> = {
    host: $localize`:Accessible name of the field a client certificate's host is typed in:Host`,
    hostPlaceholder: $localize`:Placeholder of a client certificate's host field:api.example.com or *.example.com`,
    port: $localize`:Accessible name of the field a client certificate's port is typed in:Port`,
    portPlaceholder: $localize`:Placeholder of a client certificate's port field, which is optional:Any port`,
    format: $localize`:Accessible name of the picker of how a client certificate is stored:Format`,
    certificate: $localize`:Button that chooses a client certificate's PEM certificate file:Certificate…`,
    pfx: $localize`:Button that chooses a client certificate's PFX file:PFX File…`,
    key: $localize`:Button that chooses a client certificate's PEM private key file:Key…`,
    none: $localize`:Shown in place of a file that hasn't been chosen:No file chosen`,
    passphrase: $localize`:Placeholder of the field a key's passphrase is typed in:Passphrase, if it has one`,
    save: $localize`:Button that keeps a typed passphrase:Save Passphrase`,
    forget: $localize`:Button that forgets a kept passphrase:Forget Passphrase`,
    remove: $localize`:Accessible name of the button that removes a client certificate:Remove certificate`,
    add: $localize`:Button that adds a client certificate:Add Certificate`,
  };

  /**
   * Asks the main process which passphrases it keeps whenever the files change.
   */
  public constructor() {
    effect((): void => {
      void this.refresh(this.secretPaths());
    });
  }

  /**
   * Determines whether a certificate's passphrase is kept.
   * @param certificate The certificate.
   * @returns Returns true when one is kept.
   */
  protected kept(certificate: ApiClientCertificate): boolean {
    return this.status().kept.includes(secretPathOf(certificate));
  }

  /**
   * Gets the passphrase being typed for a certificate.
   * @param certificate The certificate.
   * @returns Returns the typed text.
   */
  protected draft(certificate: ApiClientCertificate): string {
    return this.drafts().get(certificate.id) ?? '';
  }

  /**
   * Records the passphrase being typed for a certificate.
   * @param certificate The certificate.
   * @param value The typed text.
   */
  protected setDraft(certificate: ApiClientCertificate, value: string): void {
    this.drafts.update(
      (drafts: ReadonlyMap<string, string>): ReadonlyMap<string, string> =>
        new Map<string, string>([...drafts, [certificate.id, value]]),
    );
  }

  /**
   * Adds an empty certificate.
   */
  protected add(): void {
    this.certificatesChange.emit([
      ...this.certificates(),
      { id: crypto.randomUUID(), host: '', format: 'pem', certPath: '', keyPath: '' },
    ]);
  }

  /**
   * Removes a certificate.
   * @param certificate The certificate.
   */
  protected remove(certificate: ApiClientCertificate): void {
    this.certificatesChange.emit(
      this.certificates().filter((entry: ApiClientCertificate): boolean => entry !== certificate),
    );
    // After the change is stored, so the entry no longer counts as naming the file.
    void this.files.forgetIfUnused(secretPathOf(certificate));
  }

  /**
   * Changes a certificate's host.
   * @param certificate The certificate.
   * @param host The host pattern.
   */
  protected setHost(certificate: ApiClientCertificate, host: string): void {
    this.replace(certificate, { ...certificate, host: host.trim() });
  }

  /**
   * Changes a certificate's port: a number from 1 to 65535, or blank for any.
   * @param certificate The certificate.
   * @param value The port as typed.
   */
  protected setPort(certificate: ApiClientCertificate, value: string): void {
    const port: number = Number(value.trim());
    if (Number.isInteger(port) && port > 0 && port <= MAX_PORT) {
      this.replace(certificate, { ...certificate, port });
      return;
    }
    const { port: previous, ...rest } = certificate;
    if (previous !== undefined) {
      this.replace(certificate, rest);
    }
  }

  /**
   * Changes how a certificate is stored, keeping its first file.
   * @param certificate The certificate.
   * @param format The format.
   */
  protected setFormat(certificate: ApiClientCertificate, format: string): void {
    this.replace(certificate, {
      ...certificate,
      format: format as ApiCertificateFormat,
      keyPath: '',
    });
  }

  /**
   * Chooses one of a certificate's files in the file dialog.
   * @param certificate The certificate.
   * @param which Which file: the certificate or PFX file, or the key.
   * @returns Returns a promise resolving once the dialog has closed.
   */
  protected async choose(certificate: ApiClientCertificate, which: 'cert' | 'key'): Promise<void> {
    const path: string | null = await this.files.choose();
    if (path === null) {
      return;
    }
    this.chosen.emit(path);
    this.replace(
      certificate,
      which === 'cert' ? { ...certificate, certPath: path } : { ...certificate, keyPath: path },
    );
  }

  /**
   * Hands the typed passphrase to the main process to keep, and clears the field.
   * @param certificate The certificate.
   * @returns Returns a promise resolving once kept.
   */
  protected async save(certificate: ApiClientCertificate): Promise<void> {
    const path: string = secretPathOf(certificate);
    const passphrase: string = this.draft(certificate);
    if (path === '' || passphrase === '') {
      return;
    }
    this.setDraft(certificate, '');
    await this.files.setPassphrase(path, passphrase);
    await this.refresh(this.secretPaths());
  }

  /**
   * Has the main process forget a certificate's passphrase.
   * @param certificate The certificate.
   * @returns Returns a promise resolving once forgotten.
   */
  protected async forget(certificate: ApiClientCertificate): Promise<void> {
    await this.files.forgetPassphrase(secretPathOf(certificate));
    await this.refresh(this.secretPaths());
  }

  /**
   * Replaces one certificate with an edited copy.
   * @param before The certificate as it was.
   * @param after The certificate as edited.
   */
  private replace(before: ApiClientCertificate, after: ApiClientCertificate): void {
    this.certificatesChange.emit(
      this.certificates().map((entry: ApiClientCertificate): ApiClientCertificate =>
        entry === before ? after : entry,
      ),
    );
    if (secretPathOf(before) !== secretPathOf(after)) {
      void this.files.forgetIfUnused(secretPathOf(before));
    }
  }

  /**
   * Asks the main process which passphrases it keeps.
   * @param paths The key and PFX files.
   * @returns Returns a promise resolving once known.
   */
  private async refresh(paths: readonly string[]): Promise<void> {
    this.status.set(await this.files.status(paths));
  }
}
