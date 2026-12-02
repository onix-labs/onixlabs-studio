import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import type { ApiPassphraseStatus } from '@shared/api/api-client-channels';
import {
  AS_AUTHORITY,
  type ApiClientCertificate,
  type ApiCollectionProxy,
  type ApiCollectionTls,
  type ApiFolder,
} from '@shared/api/api-client-types';
import { collectionProxyKey, proxyCredentialKeyFor } from '@shared/api/api-proxy';
import { CertificateFileList } from '@shared/angular/components/api-tls/certificate-file-list/certificate-file-list';
import { ClientCertificateList } from '@shared/angular/components/api-tls/client-certificate-list/client-certificate-list';
import { ProxyPasswordField } from '@shared/angular/components/api-tls/proxy-password-field/proxy-password-field';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';
import { ApiTls, PassphraseQuestion } from '../api-tls/api-tls';
import { ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * A collection with no TLS of its own.
 */
const NO_TLS: ApiCollectionTls = { clientCertificates: [], caPaths: [] };

/**
 * How a collection's requests reach their servers, as its proxy dialog offers: as Settings says, or
 * as the collection says.
 */
type ProxyChoice = 'settings' | ApiCollectionProxy['mode'];

/**
 * The fields of a collection's custom proxy that are typed.
 */
type ProxyField = 'address' | 'username' | 'bypass';

/**
 * The API Explorer's TLS dialogs (#1674): a collection's own client certificates and authorities,
 * and its own proxy, raised from the tree, and the question that asks for a key's passphrase when a
 * send finds it locked.
 *
 * Files chosen here are chosen by the user in the file dialog, so choosing one also allows the
 * collection to use it on this machine; a file the collection already named when it was opened is
 * asked about at the first send instead.
 */
@Component({
  selector: 'app-api-tls-dialogs',
  imports: [
    Button,
    ButtonRow,
    CertificateFileList,
    ClientCertificateList,
    Dropdown,
    Modal,
    ModalContent,
    PasswordField,
    ProxyPasswordField,
    TextField,
  ],
  templateUrl: './api-tls-dialogs.html',
  styleUrl: './api-tls-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiTlsDialogs {
  /**
   * Holds the dialogs' state.
   */
  protected readonly tls: ApiTls = inject(ApiTls);

  /**
   * Holds the workspace a collection's TLS is written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the allowed files and the passphrases.
   */
  private readonly certificates: ApiCertificates = inject(ApiCertificates);

  /**
   * Holds the passphrase being typed.
   */
  protected readonly passphrase: WritableSignal<string> = signal<string>('');

  /**
   * Holds whether a passphrase given now is kept across launches.
   */
  protected readonly persistent: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Gets the collection whose TLS is being edited, or null.
   */
  protected readonly collection: Signal<ApiFolder | null> = computed((): ApiFolder | null => {
    const id: string | null = this.tls.editing();
    return this.workspace.folders().find((folder: ApiFolder): boolean => folder.id === id) ?? null;
  });

  /**
   * Gets the collection's own TLS.
   */
  protected readonly collectionTls: Signal<ApiCollectionTls> = computed(
    (): ApiCollectionTls => this.collection()?.tls ?? NO_TLS,
  );

  /**
   * Gets the texts the dialogs show, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'collectionLabel'
      | 'addAuthority'
      | 'noAuthorities'
      | 'done'
      | 'passphraseLabel'
      | 'passphrase'
      | 'use'
      | 'cancel'
      | 'proxyLabel'
      | 'proxyMode'
      | 'proxyAddress'
      | 'proxyAddressPlaceholder'
      | 'proxyUsername'
      | 'proxyBypass'
      | 'proxyBypassPlaceholder',
      string
    >
  > = {
    collectionLabel: $localize`:Accessible name of a collection's TLS dialog:Collection TLS`,
    addAuthority: $localize`:Button that opens the file dialog to add a certificate authority to a collection:Add Authority…`,
    noAuthorities: $localize`:Shown when a collection trusts no extra certificate authority:The collection trusts only what Settings trusts.`,
    done: $localize`:Button that closes a collection's TLS dialog:Done`,
    passphraseLabel: $localize`:Accessible name of the dialog asking for a key's passphrase:Passphrase`,
    passphrase: $localize`:Label of the field a key's passphrase is typed in:Passphrase`,
    use: $localize`:Button that sends a request again with the typed passphrase:Unlock and Send`,
    cancel: $localize`:Button that closes a dialog without doing anything:Cancel`,
    proxyLabel: $localize`:Accessible name of a collection's proxy dialog:Collection Proxy`,
    proxyMode: $localize`:Label of the picker of how a collection's requests reach their servers:Requests Go`,
    proxyAddress: $localize`:Label of the field a collection's proxy address is typed in:Proxy Address`,
    proxyAddressPlaceholder: $localize`:Placeholder of a collection's proxy address field:proxy.example.com:8080 or socks5://proxy.example.com:1080`,
    proxyUsername: $localize`:Label of the field the username of a collection's proxy is typed in:Username, if it asks for one`,
    proxyBypass: $localize`:Label of the field listing the hosts a collection's requests reach directly:Reach Directly`,
    proxyBypassPlaceholder: $localize`:Placeholder of the list of hosts a collection's proxy is not used for:internal.example.com, *.corp.example.com`,
  };

  /**
   * Gets the ways a collection's requests can go.
   */
  protected readonly proxyModes: readonly DropdownOption[] = [
    {
      value: 'settings',
      label: $localize`:A collection's requests go the way Settings says:As Settings Say`,
    },
    {
      value: 'none',
      label: $localize`:A collection's requests go straight to their servers, without a proxy:Directly`,
    },
    {
      value: 'custom',
      label: $localize`:A collection's requests go through a proxy of its own:Through a Proxy`,
    },
  ];

  /**
   * Gets the collection whose proxy is being edited, or null.
   */
  protected readonly proxyCollection: Signal<ApiFolder | null> = computed((): ApiFolder | null => {
    const id: string | null = this.tls.editingProxy();
    return this.workspace.folders().find((folder: ApiFolder): boolean => folder.id === id) ?? null;
  });

  /**
   * Gets how the collection's requests go.
   */
  protected readonly proxyMode: Signal<ProxyChoice> = computed(
    (): ProxyChoice => this.proxyCollection()?.proxy?.mode ?? 'settings',
  );

  /**
   * Gets the collection's own proxy, or null when it has none.
   */
  protected readonly customProxy: Signal<Extract<ApiCollectionProxy, { mode: 'custom' }> | null> =
    computed((): Extract<ApiCollectionProxy, { mode: 'custom' }> | null => {
      const proxy: ApiCollectionProxy | undefined = this.proxyCollection()?.proxy;
      return proxy?.mode === 'custom' ? proxy : null;
    });

  /**
   * Gets the proxy and username its password is kept for, or null while either is missing.
   */
  protected readonly proxyKey: Signal<string | null> = computed((): string | null => {
    const proxy: Extract<ApiCollectionProxy, { mode: 'custom' }> | null = this.customProxy();
    return proxy === null ? null : proxyCredentialKeyFor(proxy.address, proxy.username ?? '');
  });

  /**
   * Clears the passphrase field and asks where a passphrase would be kept, whenever one is asked for.
   */
  public constructor() {
    effect((): void => {
      const question: PassphraseQuestion | null = this.tls.question();
      this.passphrase.set('');
      if (question !== null) {
        void this.certificates
          .status([question.path])
          .then((status: ApiPassphraseStatus): void => this.persistent.set(status.persistent));
      }
    });
  }

  /**
   * Stores the collection's client certificates.
   * @param clientCertificates The certificates.
   */
  protected setCertificates(clientCertificates: readonly ApiClientCertificate[]): void {
    const before: readonly ApiClientCertificate[] = this.collectionTls().clientCertificates;
    // An entry the user added or changed here is theirs: what it uses is allowed when it is sent. One
    // the file brought and the user left alone is still asked about.
    for (const entry of clientCertificates) {
      const previous: ApiClientCertificate | undefined = before.find(
        (candidate: ApiClientCertificate): boolean => candidate.id === entry.id,
      );
      if (previous === undefined || JSON.stringify(previous) !== JSON.stringify(entry)) {
        this.tls.authorCertificate(entry.id);
      }
    }
    this.write({ ...this.collectionTls(), clientCertificates });
  }

  /**
   * Stores the collection's authorities.
   * @param caPaths The files.
   */
  protected setAuthorities(caPaths: readonly string[]): void {
    this.write({ ...this.collectionTls(), caPaths });
  }

  /**
   * Allows collections to trust an authority the user chose.
   * @param path The file.
   */
  protected allowAuthority(path: string): void {
    this.certificates.approve([{ path, host: AS_AUTHORITY }]);
  }

  /**
   * Sets how the collection's requests go.
   * @param mode The choice.
   */
  protected setProxyMode(mode: string): void {
    const current: ApiCollectionProxy | undefined = this.proxyCollection()?.proxy;
    switch (mode) {
      case 'none':
        this.writeProxy({ mode: 'none' });
        return;
      case 'custom':
        this.writeProxy(
          current?.mode === 'custom' ? current : { mode: 'custom', address: '', bypass: '' },
        );
        return;
      default:
        this.writeProxy(undefined);
    }
  }

  /**
   * Sets one typed field of the collection's proxy.
   * @param field The field.
   * @param value What was typed.
   */
  protected setProxyField(field: ProxyField, value: string): void {
    const proxy: Extract<ApiCollectionProxy, { mode: 'custom' }> | null = this.customProxy();
    if (proxy !== null) {
      this.writeProxy({ ...proxy, [field]: value });
    }
  }

  /**
   * Writes the collection's proxy. A route the user sets here is their own: sending that way isn't
   * asked about. What the file said and the user left alone still is.
   * @param proxy The proxy, or undefined for what Settings says.
   */
  private writeProxy(proxy: ApiCollectionProxy | undefined): void {
    const collection: ApiFolder | null = this.proxyCollection();
    if (collection === null) {
      return;
    }
    const key: string | null = proxy === undefined ? null : collectionProxyKey(proxy);
    if (key !== null && JSON.stringify(collection.proxy) !== JSON.stringify(proxy)) {
      this.tls.authorProxy(collection.id, key);
    }
    this.workspace.setCollectionProxy(collection.id, proxy);
  }

  /**
   * Answers the passphrase question with what was typed.
   */
  protected unlock(): void {
    const passphrase: string = this.passphrase();
    if (passphrase !== '') {
      this.tls.reply(passphrase);
    }
  }

  /**
   * Writes the collection's TLS.
   * @param tls The TLS.
   */
  private write(tls: ApiCollectionTls): void {
    const collection: ApiFolder | null = this.collection();
    if (collection !== null) {
      this.workspace.setCollectionTls(collection.id, tls);
    }
  }
}
