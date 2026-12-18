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
import { HostingAuthMode } from '@shared/api/hosting-protocol';
import { Alert } from '@shared/angular/components/alert/alert';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { PasswordField } from '@shared/angular/components/forms/password-field/password-field';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Forge } from '@shared/angular/services/forge/forge';
import { failureReason } from '../failure-reason';

/**
 * Names a choice in Sign In With: one of the protocol's modes, or `automatic`, the dropdown value
 * standing for "let the plugin decide", which the protocol spells as null.
 */
type SignInChoice = HostingAuthMode | 'automatic';

/**
 * The dropdown value standing for "let the plugin decide".
 */
const AUTOMATIC: SignInChoice = 'automatic';

/**
 * The label each way of signing in is offered under. The words are the protocol's, not any one
 * host's: which command-line tool a plugin asks is the plugin's business, and its status says so.
 */
const CHOICE_LABELS: Readonly<Record<SignInChoice, string>> = {
  automatic: $localize`:Sign In With choice letting the hosting plugin pick how to sign in:Automatic`,
  cli: $localize`:Sign In With choice using the host's command-line tool login:Command Line`,
  studio: $localize`:Sign In With choice using a token saved in Studio:Token`,
};

/**
 * The line under Sign In With saying what each choice does. It replaces the old Signing In row,
 * which said the same for every host at once.
 */
const CHOICE_EXPLANATIONS: Readonly<Record<SignInChoice, string>> = {
  automatic: $localize`:Explains the Automatic sign-in choice in Manage Account:Uses the host's command-line login when you're signed in with it, and the token saved here otherwise.`,
  cli: $localize`:Explains the Command Line sign-in choice in Manage Account:Uses the login of the host's command-line tool, and never a token saved here.`,
  studio: $localize`:Explains the Token sign-in choice in Manage Account:Uses only the token saved here.`,
};

/**
 * Represents the Manage Account dialog (#1320): how Studio signs in to one code host, opened from the
 * host's row on its provider's settings page.
 *
 * Nothing changes until Save, which applies the sign-in choice and stores any token typed. Recheck asks
 * the host again; Clear deletes the token Studio keeps for it. A token is written straight to the main
 * process and never held here beyond the draft being typed: there is no way to read one back.
 *
 * After Save the dialog closes once the host accepts the credential, and stays open saying why when it
 * does not, so a mistyped token is seen where it was typed rather than discovered later on the page.
 */
@Component({
  selector: 'app-manage-account-modal',
  imports: [Alert, Button, ButtonRow, Dropdown, Modal, ModalContent, PasswordField],
  templateUrl: './manage-account-modal.html',
  styleUrl: './manage-account-modal.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ManageAccountModal {
  /**
   * Holds the forge client the host is signed in through.
   */
  private readonly forge: Forge = inject(Forge);

  /**
   * Gets the host being managed, or null while the dialog is closed.
   */
  public readonly account: InputSignal<ForgeHostAccount | null> =
    input.required<ForgeHostAccount | null>();

  /**
   * Emitted with the host as the main process describes it after each change, so the page's row
   * shows the same status as the dialog.
   */
  public readonly changed: OutputEmitterRef<ForgeHostAccount> = output<ForgeHostAccount>();

  /**
   * Emitted when the dialog closes, whatever was done in it.
   */
  public readonly closed: OutputEmitterRef<void> = output<void>();

  /**
   * Gets the dialog's title, which also names its window.
   */
  protected readonly title: string = $localize`:Title of the dialog for signing in to a code host:Manage Account`;

  /**
   * Gets the Sign In With dropdown's label.
   */
  protected readonly signInLabel: string = $localize`:Label of the dropdown choosing how Studio signs in to a code host:Sign In With`;

  /**
   * Gets the token field's label.
   */
  protected readonly tokenLabel: string = $localize`:Label of the field for a code host's personal access token:Personal Access Token`;

  /**
   * Gets the line saying how a saved token is kept, which replaces the old How Tokens Are Stored row.
   */
  protected readonly storageNote: string = $localize`:Says how Manage Account keeps a saved token:A saved token is encrypted by your system's secure storage and given only to the plugin that serves this host. It can't be read back.`;

  /**
   * Gets the Save button's label.
   */
  protected readonly saveLabel: string = $localize`:Button applying the sign-in choice and token in Manage Account:Save`;

  /**
   * Gets the Recheck button's label.
   */
  protected readonly recheckLabel: string = $localize`:Button asking a code host again whether Studio is signed in:Recheck`;

  /**
   * Gets the Clear button's label.
   */
  protected readonly clearLabel: string = $localize`:Button deleting the token Studio saved for a code host:Clear`;

  /**
   * Gets the Cancel button's label.
   */
  protected readonly cancelLabel: string = $localize`:Button closing Manage Account without saving:Cancel`;

  /**
   * Holds the host as the main process last described it, starting from the one the dialog opened on.
   */
  protected readonly current: WritableSignal<ForgeHostAccount | null> =
    linkedSignal<ForgeHostAccount | null>((): ForgeHostAccount | null => this.account());

  /**
   * Holds the sign-in choice being made, starting from the host's own each time the dialog opens.
   */
  protected readonly choice: WritableSignal<SignInChoice> = linkedSignal<SignInChoice>(
    (): SignInChoice => this.account()?.authMode ?? AUTOMATIC,
  );

  /**
   * Holds the token being typed, which is never persisted here and is emptied whenever the dialog
   * opens on a host.
   */
  protected readonly draft: WritableSignal<string> = linkedSignal<string>((): string => {
    this.account();
    return '';
  });

  /**
   * Holds why the last change failed outright, shown in the status alert in place of the host's own
   * status; null otherwise, and again whenever the dialog opens.
   */
  protected readonly failure: WritableSignal<string | null> = linkedSignal<string | null>(
    (): string | null => {
      this.account();
      return null;
    },
  );

  /**
   * Holds whether a change is in flight, so nothing is pressed twice.
   */
  protected readonly busy: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the ways of signing in the dropdown offers: Automatic, then each mode the plugin declares.
   */
  protected readonly options: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => [
      { value: AUTOMATIC, label: CHOICE_LABELS.automatic },
      ...(this.current()?.authModes ?? []).map((mode: HostingAuthMode): DropdownOption => ({
        value: mode,
        label: CHOICE_LABELS[mode],
      })),
    ],
  );

  /**
   * Gets whether Sign In With is offered: a choice between Automatic and a plugin's only way of
   * signing in would choose nothing.
   */
  protected readonly offersChoice: Signal<boolean> = computed(
    (): boolean => (this.current()?.authModes.length ?? 0) > 1,
  );

  /**
   * Gets whether the token field shows: the plugin accepts a token, and the choice does not rule one
   * out.
   */
  protected readonly offersToken: Signal<boolean> = computed(
    (): boolean =>
      (this.current()?.authModes.includes('studio') ?? false) && this.choice() !== 'cli',
  );

  /**
   * Gets the line saying what the sign-in choice does.
   */
  protected readonly explanation: Signal<string> = computed(
    (): string => CHOICE_EXPLANATIONS[this.choice()],
  );

  /**
   * Gets whether Save has something to apply: a different choice, or a token typed.
   */
  protected readonly canSave: Signal<boolean> = computed((): boolean => {
    const account: ForgeHostAccount | null = this.current();
    if (account === null || this.busy()) {
      return false;
    }
    const chosen: HostingAuthMode | null = this.modeOf(this.choice());
    return chosen !== account.authMode || (this.offersToken() && this.draft().trim().length > 0);
  });

  /**
   * Gets whether Clear has a token to delete. A command-line login is not clearable from here: that
   * is the tool's own business, not Studio's.
   */
  protected readonly canClear: Signal<boolean> = computed(
    (): boolean => !this.busy() && (this.current()?.status.hasStoredToken ?? false),
  );

  /**
   * Records a sign-in choice from the dropdown.
   * @param value The dropdown value chosen.
   */
  protected onChoice(value: string): void {
    this.choice.set(value === 'cli' || value === 'studio' ? value : AUTOMATIC);
  }

  /**
   * Applies the sign-in choice and stores the token typed, then closes once the host accepts the
   * credential. The draft is emptied either way: a token left in a field after it has been stored
   * serves no purpose.
   */
  protected async save(): Promise<void> {
    const account: ForgeHostAccount | null = this.current();
    if (account === null || !this.canSave()) {
      return;
    }
    const chosen: HostingAuthMode | null = this.modeOf(this.choice());
    const token: string = this.offersToken() ? this.draft().trim() : '';
    let result: ForgeHostAccount | null = account;
    const saved: boolean = await this.run(async (): Promise<ForgeHostAccount | null> => {
      if (chosen !== account.authMode) {
        result = await this.forge.setAuthMode(account.pluginId, account.host, chosen);
        // Shown at once, so a token that then fails to store does not hide the choice that stuck.
        if (result !== null) {
          this.current.set(result);
          this.changed.emit(result);
        }
      }
      if (result !== null && token.length > 0) {
        result = await this.forge.setToken(account.pluginId, account.host, token);
      }
      return result;
    });
    this.draft.set('');
    if (saved && this.current()?.status.authenticated === true) {
      this.close();
    }
  }

  /**
   * Asks the host again whether the credential is good, as after signing in with the command-line tool
   * outside Studio.
   */
  protected async recheck(): Promise<void> {
    const account: ForgeHostAccount | null = this.current();
    if (account === null || this.busy()) {
      return;
    }
    await this.run(
      async (): Promise<ForgeHostAccount | null> =>
        (await this.forge.hosts()).find(
          (candidate: ForgeHostAccount): boolean =>
            candidate.pluginId === account.pluginId && candidate.host === account.host,
        ) ?? null,
    );
  }

  /**
   * Deletes the token Studio keeps for the host. The host may still be signed in through the
   * command-line login, which the status then says.
   */
  protected async clear(): Promise<void> {
    const account: ForgeHostAccount | null = this.current();
    if (account === null || !this.canClear()) {
      return;
    }
    await this.run((): Promise<ForgeHostAccount | null> =>
      this.forge.clearToken(account.pluginId, account.host),
    );
  }

  /**
   * Closes the dialog without applying anything further.
   */
  protected close(): void {
    this.closed.emit();
  }

  /**
   * Runs one change, showing and announcing the host as the main process answers with it. A host the
   * plugin no longer serves (uninstalled, or removed elsewhere) has nothing left to manage, so the
   * dialog closes. A call that fails outright, such as storing a token where the system's secure
   * storage is unavailable, is said in the status alert instead.
   * @param change Makes the change.
   * @returns Returns true when the change went through.
   */
  private async run(change: () => Promise<ForgeHostAccount | null>): Promise<boolean> {
    this.busy.set(true);
    this.failure.set(null);
    try {
      const next: ForgeHostAccount | null = await change();
      if (next === null) {
        this.close();
        return false;
      }
      this.current.set(next);
      this.changed.emit(next);
      return true;
    } catch (error: unknown) {
      this.failure.set(failureReason(error));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Converts a sign-in choice to the protocol's mode, which spells Automatic as null.
   * @param choice The choice.
   * @returns Returns the mode, or null for Automatic.
   */
  private modeOf(choice: SignInChoice): HostingAuthMode | null {
    return choice === 'automatic' ? null : choice;
  }
}
