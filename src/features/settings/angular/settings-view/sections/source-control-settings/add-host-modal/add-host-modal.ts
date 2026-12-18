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
import { AddHostRefusal, AddHostResult, ForgeHostAccount } from '@shared/api/forge-types';
import { Alert } from '@shared/angular/components/alert/alert';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Forge } from '@shared/angular/services/forge/forge';
import { failureReason } from '../failure-reason';

/**
 * Says what is wrong with an address Add Host refused, so it can be put right.
 * @param host The address as typed.
 * @param reason Why it was refused.
 * @param servedBy The plugin already serving it, for `served-elsewhere`.
 * @returns Returns the sentence to show.
 */
function refusalOf(host: string, reason: AddHostRefusal, servedBy: string | undefined): string {
  switch (reason) {
    case 'insecure':
      return $localize`:Add Host refusing an http address:Use an https:// address. Studio sends your token only over a secure connection.`;
    case 'unicode':
      return $localize`:Add Host refusing a server name with non-ASCII letters:${host}:host: has letters outside the basic Latin alphabet. Enter its punycode form instead, which starts with xn--.`;
    case 'port':
      return $localize`:Add Host refusing an out-of-range port:The port must be a number from 1 to 65535.`;
    case 'served-elsewhere':
      return $localize`:Add Host refusing a server another plugin already serves:${host}:host: is already served by ${servedBy ?? ''}:plugin:.`;
    case 'already-listed':
      return $localize`:Add Host refusing a server the plugin already serves:${host}:host: is already listed here.`;
    case 'not-accepted':
      return $localize`:Add Host refusing because the plugin no longer takes added servers:This plugin doesn't take servers you add. It may have been updated or removed.`;
    case 'not-a-host':
      return $localize`:Add Host refusing text that isn't a server address:${host}:host: isn't a server address. Enter a name such as git.example.com, with a port if it needs one.`;
  }
}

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
  protected readonly message: string = $localize`:Says what Add Host does:Enter the address of a server your organisation runs. Once it's added, you can sign in to it and work with it like any other host.`;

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
   * Holds whether the dialog's window has gone while an Add was in flight (closed from its own
   * chrome), so the Add, once it lands, carries on into signing in rather than being lost.
   */
  private windowGone: boolean = false;

  /**
   * Adds the host typed. A refusal is said in the dialog, saying what is wrong, where the address can
   * be corrected; so is a call that fails outright.
   */
  protected async add(): Promise<void> {
    if (!this.canAdd()) {
      return;
    }
    const host: string = this.address().trim();
    this.windowGone = false;
    this.busy.set(true);
    try {
      const result: AddHostResult = await this.forge.addHost(this.plugin(), host);
      if (!result.ok) {
        this.error.set(refusalOf(host, result.reason, result.servedBy));
        return;
      }
      if (this.windowGone) {
        // The window was closed while the Add was in flight: nothing is left to wait for.
        this.added.emit(result.account);
        return;
      }
      // Handed back once the window has gone (see onWindowClosed), not now: the page opens Manage
      // Account next, and a modal opened while this window is still closing sits over it and closes
      // with it.
      this.addedHost.set(result.account);
    } catch (error: unknown) {
      this.error.set(failureReason(error));
    } finally {
      this.busy.set(false);
    }
    if (this.windowGone && this.error() !== null) {
      // Refused or failed with no window left to say so in: the dialog is closed, as it looks.
      this.closed.emit();
    }
  }

  /**
   * Hands back the host just added once the dialog's window has closed; or, closed mid-Add, notes it
   * so the Add finishes the flow when it lands.
   */
  protected onWindowClosed(): void {
    const account: ForgeHostAccount | null = this.addedHost();
    if (account !== null) {
      this.added.emit(account);
    } else if (this.busy()) {
      this.windowGone = true;
    }
  }

  /**
   * Closes the dialog without adding anything. Ignored while an Add is in flight (Escape, Cancel), so
   * a host that is being added is not left half done.
   */
  protected close(): void {
    if (this.busy()) {
      return;
    }
    this.closed.emit();
  }
}
