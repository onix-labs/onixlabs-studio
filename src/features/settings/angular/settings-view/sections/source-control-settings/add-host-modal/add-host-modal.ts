import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  linkedSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { ForgeHostAccount } from '@shared/api/forge-types';
import { Alert } from '@shared/angular/components/alert/alert';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Forge } from '@shared/angular/services/forge/forge';

/**
 * Represents the Add Host dialog (#1320): a server the user's organisation runs, such as a GitHub
 * Enterprise server, added for a hosting plugin to serve like the hosts it knows already.
 *
 * The dialog is open while {@link plugins} names at least one plugin. Served By is asked only when
 * several plugins could serve the address; with one, it is that plugin's. On Add, the dialog closes
 * and, once its window has gone, the host the main process answered with is handed back through
 * {@link added}, so the page can carry straight on into signing in to it, which a new host always
 * needs.
 */
@Component({
  selector: 'app-add-host-modal',
  imports: [Alert, Button, ButtonRow, Dropdown, Modal, ModalContent, TextField],
  templateUrl: './add-host-modal.html',
  styleUrl: './add-host-modal.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddHostModal {
  /**
   * Holds the forge client the host is added through.
   */
  private readonly forge: Forge = inject(Forge);

  /**
   * Gets the plugins that may serve the host (value: plugin id, label: its name), or an empty list
   * while the dialog is closed.
   */
  public readonly plugins: InputSignal<readonly DropdownOption[]> =
    input.required<readonly DropdownOption[]>();

  /**
   * Emitted with the host once it is added.
   */
  public readonly added: OutputEmitterRef<ForgeHostAccount> = output<ForgeHostAccount>();

  /**
   * Emitted when the dialog closes without adding a host.
   */
  public readonly closed: OutputEmitterRef<void> = output<void>();

  /**
   * Gets the dialog's title, which also names its window.
   */
  protected readonly title: string = $localize`:Title of the dialog adding a self-hosted code server:Add Host`;

  /**
   * Gets the line saying what the dialog is for.
   */
  protected readonly message: string = $localize`:Says what Add Host does:A server your organisation runs, to sign in to and work with like any other host.`;

  /**
   * Gets the address field's label.
   */
  protected readonly addressLabel: string = $localize`:Label of the field for a self-hosted code server's address:Server Address`;

  /**
   * Gets the Served By dropdown's label.
   */
  protected readonly servedByLabel: string = $localize`:Label of the dropdown choosing which plugin serves an added host:Served By`;

  /**
   * Gets the Add button's label.
   */
  protected readonly addLabel: string = $localize`:Button adding a self-hosted code server:Add`;

  /**
   * Gets the Cancel button's label.
   */
  protected readonly cancelLabel: string = $localize`:Button closing Add Host without adding a server:Cancel`;

  /**
   * Holds the host just added, from Add until the dialog's window has gone; null otherwise, and again
   * whenever the dialog opens.
   */
  private readonly addedHost: WritableSignal<ForgeHostAccount | null> =
    linkedSignal<ForgeHostAccount | null>((): ForgeHostAccount | null => {
      this.plugins();
      return null;
    });

  /**
   * Gets whether the dialog is open: offered a plugin, and not yet closing after an Add.
   */
  protected readonly isOpen: Signal<boolean> = computed(
    (): boolean => this.plugins().length > 0 && this.addedHost() === null,
  );

  /**
   * Holds the address being typed, emptied whenever the dialog opens.
   */
  protected readonly address: WritableSignal<string> = linkedSignal<string>((): string => {
    this.plugins();
    return '';
  });

  /**
   * Holds the plugin chosen to serve the host, the first offered until another is chosen.
   */
  protected readonly plugin: WritableSignal<string> = linkedSignal<string>(
    (): string => this.plugins()[0]?.value ?? '',
  );

  /**
   * Holds why the last Add was refused, or null.
   */
  protected readonly error: WritableSignal<string | null> = linkedSignal<string | null>(
    (): string | null => {
      this.plugins();
      return null;
    },
  );

  /**
   * Holds whether an Add is in flight.
   */
  protected readonly busy: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets whether Add has an address to add.
   */
  protected readonly canAdd: Signal<boolean> = computed(
    (): boolean => !this.busy() && this.address().trim().length > 0 && this.plugin() !== '',
  );

  /**
   * Records the address as it is typed, dropping a refusal that was about the last one.
   * @param value The entered text.
   */
  protected onAddress(value: string): void {
    this.address.set(value);
    this.error.set(null);
  }

  /**
   * Adds the host typed. A refusal is said in the dialog, where the address can be corrected.
   */
  protected async add(): Promise<void> {
    if (!this.canAdd()) {
      return;
    }
    const host: string = this.address().trim();
    this.busy.set(true);
    try {
      const account: ForgeHostAccount | null = await this.forge.addHost(this.plugin(), host);
      if (account === null) {
        this.error.set(
          $localize`:Add Host's refusal of an address:${host}:host: is not a server address Studio can use.`,
        );
        return;
      }
      // Handed back once the window has gone (see onWindowClosed), not now: the page opens Manage
      // Account next, and a modal opened while this window is still closing sits over it and closes
      // with it.
      this.addedHost.set(account);
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Hands back the host just added once the dialog's window has closed.
   */
  protected onWindowClosed(): void {
    const account: ForgeHostAccount | null = this.addedHost();
    if (account !== null) {
      this.added.emit(account);
    }
  }

  /**
   * Closes the dialog without adding anything.
   */
  protected close(): void {
    this.closed.emit();
  }
}
