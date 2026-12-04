import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import {
  TextField,
  TextFieldVariant,
} from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { ApiSecrets, ApiSecretState } from '../api-secrets/api-secrets';

/**
 * How long typing pauses before what was typed is kept, in milliseconds: the keychain is written once
 * a pause in typing, not at every key.
 */
const KEEP_DELAY_MS: number = 400;

/**
 * Represents the value of a variable or auth field marked secret (#1665): a masked field that keeps
 * what is typed into it in this computer's keychain, never in the document, and shows the value kept
 * only when the user asks to see it.
 *
 * It holds no value until one is typed or revealed, and lets go of a revealed one once it is hidden
 * again. Its placeholder says whether a value is kept on this computer, so a file opened from
 * elsewhere shows which of its secrets are missing here before anything is sent.
 */
@Component({
  selector: 'app-api-secret-field',
  imports: [Button, TextField],
  templateUrl: './api-secret-field.html',
  styleUrl: './api-secret-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiSecretField {
  /**
   * Gets the key the secret is kept under.
   */
  public readonly secretKey: InputSignal<string> = input.required<string>();

  /**
   * Gets the accessible name of the field.
   */
  public readonly ariaLabel: InputSignal<string> = input<string>('');

  /**
   * Gets how much chrome the field draws: none in a grid cell, a box in a form.
   */
  public readonly variant: InputSignal<TextFieldVariant> = input<TextFieldVariant>('none');

  /**
   * Holds the secrets kept on this computer.
   */
  private readonly secrets: ApiSecrets = inject(ApiSecrets);

  /**
   * Holds what was typed, or revealed, or null while the field holds nothing.
   */
  protected readonly value: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether the value is shown rather than masked.
   */
  protected readonly revealed: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the timer that keeps what was typed, or undefined when nothing is waiting.
   */
  private pending: ReturnType<typeof setTimeout> | undefined;

  /**
   * Holds what is waiting to be kept and the key it was typed under, or undefined when nothing is:
   * the key as it was then, so a field reused for another row can't keep it under that row's key.
   */
  private unsaved: { readonly key: string; readonly value: string } | undefined;

  /**
   * Gets the texts the template shows.
   */
  protected readonly text: Readonly<{
    show: string;
    hide: string;
    kept: string;
    missing: string;
    session: string;
  }> = {
    show: $localize`:Button that shows the value of a secret kept in the keychain:Show Secret`,
    hide: $localize`:Button that masks a secret's value again:Hide Secret`,
    kept: $localize`:Placeholder of a secret field whose value is kept in this computer's keychain:Kept on this computer`,
    missing: $localize`:Placeholder of a secret field whose value isn't kept on this computer yet:Not on this computer — type it here`,
    session: $localize`:Placeholder of a secret field kept only until Studio quits, on a system without a keychain:Kept until Studio quits`,
  };

  /**
   * Gets the icons the template shows.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets what is known of the secret on this computer.
   */
  protected readonly state: Signal<ApiSecretState> = computed((): ApiSecretState =>
    this.secrets.state(this.secretKey()),
  );

  /**
   * Gets the placeholder: whether a value is kept, so a missing one is plain to see.
   */
  protected readonly placeholder: Signal<string> = computed((): string => {
    switch (this.state()) {
      case 'kept':
        return this.secrets.persistent() === false ? this.text.session : this.text.kept;
      case 'missing':
        return this.text.missing;
      default:
        return '';
    }
  });

  /**
   * Initializes a new instance of the {@link ApiSecretField} class, keeping what was typed when the
   * field goes before its pause is up.
   */
  public constructor() {
    inject(DestroyRef).onDestroy((): void => {
      void this.flush();
    });
  }

  /**
   * Records what was typed, and keeps it once typing pauses.
   * @param value The field's value.
   */
  protected type(value: string): void {
    this.value.set(value);
    this.unsaved = { key: this.secretKey(), value };
    clearTimeout(this.pending);
    this.pending = setTimeout((): void => {
      void this.flush();
    }, KEEP_DELAY_MS);
  }

  /**
   * Shows the value kept, reading it from the keychain, or masks it again and lets it go.
   * @returns Returns a promise resolving once shown or hidden.
   */
  protected async toggleReveal(): Promise<void> {
    if (this.revealed()) {
      await this.flush();
      this.revealed.set(false);
      this.value.set(null);
      return;
    }
    await this.flush();
    const key: string = this.secretKey();
    const kept: string | undefined = (await this.secrets.read([key])).get(key);
    this.value.set(kept ?? '');
    this.revealed.set(true);
  }

  /**
   * Keeps what is waiting to be kept, at once.
   * @returns Returns a promise resolving once kept.
   */
  private async flush(): Promise<void> {
    clearTimeout(this.pending);
    this.pending = undefined;
    const unsaved: { readonly key: string; readonly value: string } | undefined = this.unsaved;
    this.unsaved = undefined;
    if (unsaved !== undefined) {
      await this.secrets.store(unsaved.key, unsaved.value);
    }
  }
}
