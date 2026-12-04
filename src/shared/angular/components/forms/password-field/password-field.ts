import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  model,
  ModelSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { Icon } from '@shared/angular/icons/icon';
import { isComposing } from '@shared/angular/services/keybindings/is-composing';

/**
 * Holds the next id for a field's control, so its floating label can name it.
 */
let nextFieldId: number = 0;

/**
 * Represents a single-line masked secret input (e.g. an API key). It mirrors {@link TextField} but
 * renders a password input so the value is not shown on screen.
 */
@Component({
  selector: 'app-password-field',
  imports: [Button],
  templateUrl: './password-field.html',
  styleUrl: './password-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.password-field--floating]': 'label() !== undefined',
  },
})
export class PasswordField {
  /**
   * Gets or sets the secret value.
   */
  public readonly value: ModelSignal<string> = model<string>('');

  /**
   * Gets the placeholder shown when the field is empty.
   */
  public readonly placeholder: InputSignal<string> = input<string>('');

  /**
   * Gets a value indicating whether the field is disabled.
   */
  public readonly disabled: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the floating label, which draws the field as tall as a floating text field with the label
   * resting in the box until it has focus or a value, or undefined for the plain field.
   */
  public readonly label: InputSignal<string | undefined> = input<string>();

  /**
   * Gets a value indicating whether the field offers a button that shows what was typed, for a
   * secret the user has just been asked for and may want to check.
   */
  public readonly revealable: InputSignal<boolean> = input<boolean>(false);

  /**
   * Emitted when Enter is pressed in the field — the key that commits what has been typed.
   */
  public readonly enter: OutputEmitterRef<void> = output<void>();

  /**
   * Holds whether what was typed is shown rather than masked.
   */
  protected readonly shown: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the icons and texts of the show/hide button.
   */
  protected readonly reveal: Readonly<{
    show: Icon;
    hide: Icon;
    showLabel: string;
    hideLabel: string;
  }> = {
    show: Icon.PASSWORD_SHOW,
    hide: Icon.PASSWORD_HIDE,
    showLabel: $localize`:Button that shows the text typed into a password field:Show`,
    hideLabel: $localize`:Button that masks the text typed into a password field again:Hide`,
  };

  /**
   * Gets the id tying the control to its floating label.
   */
  protected readonly controlId: string = `password-field-${String(nextFieldId++)}`;

  /**
   * Gets the placeholder the control carries. A floating field needs one even when none is given:
   * whether it is showing is how the stylesheet tells an empty field from a filled one.
   */
  protected readonly shownPlaceholder: Signal<string> = computed((): string =>
    this.label() !== undefined && this.placeholder() === '' ? ' ' : this.placeholder(),
  );

  /**
   * Handles input on the underlying control, updating the {@link value} model on each keystroke.
   * @param event The DOM input event raised by the input.
   */
  protected onInput(event: Event): void {
    this.value.set((event.target as HTMLInputElement).value);
  }

  /**
   * Raises Enter, unless the press belongs to an input method's composition or carries a modifier.
   * @param event The key event raised by the input.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (isComposing(event) || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.key === 'Enter') {
      this.enter.emit();
    }
  }
}
