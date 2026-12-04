import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  InputSignal,
  model,
  ModelSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { Icon } from '@shared/angular/icons/icon';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { isComposing } from '@shared/angular/services/keybindings/is-composing';

/**
 * Names how a text field presents itself. `search` adds the leading glyph a filter box wants; `secret`
 * masks what is typed, as a password field does, for a secret in a grid cell or a row; `text`
 * is the plain field.
 */
export type TextFieldKind = 'text' | 'search' | 'secret';

/**
 * Names how much chrome a text field draws. `outline` is the ordinary boxed field; `none` draws no
 * box at all and fills whatever it is placed in, for a field that is already inside a container that
 * frames it — a grid cell, most obviously, where a box inside a box reads as a form rather than a
 * grid. It still takes the accent on focus, so the cell being edited is unmistakable. `inline` stands
 * in for a label inside a row that is being renamed: it takes the width the label had and the text
 * size around it, with a hairline accent box so the row reads as being edited rather than selected.
 * `floating` carries its own label inside the box: it rests where the text will go, and rises to the
 * top of the box once the field has focus or a value. For a form, where a field wants a name.
 */
export type TextFieldVariant = 'outline' | 'none' | 'inline' | 'floating';

/**
 * Holds the number the next field's control is identified by.
 */
let nextFieldId: number = 0;

/**
 * A run of characters to select, by the start and end offsets the platform's selection range takes.
 */
export interface TextFieldSelection {
  /**
   * Gets the offset of the first selected character.
   */
  readonly start: number;

  /**
   * Gets the offset just past the last selected character.
   */
  readonly end: number;
}

/**
 * Defines one suggestion a field's completer offers.
 */
export interface TextFieldCompletion {
  /**
   * Gets what the suggestion is shown as.
   */
  readonly label: string;

  /**
   * Gets the text that replaces what was typed from {@link TextFieldCompletions.from} to the caret.
   */
  readonly insert: string;

  /**
   * Gets a short note shown beside the label, or undefined for none.
   */
  readonly detail?: string;
}

/**
 * Defines the suggestions a completer offers at the caret, and where the text they replace starts.
 */
export interface TextFieldCompletions {
  /**
   * Gets the offset the replaced text starts at; it ends at the caret.
   */
  readonly from: number;

  /**
   * Gets the suggestions, best first.
   */
  readonly items: readonly TextFieldCompletion[];
}

/**
 * Defines what offers a field's suggestions as the user types.
 * @param value The field's text.
 * @param caret The caret's offset in it.
 * @returns Returns the suggestions, or null when there are none to offer here.
 */
export type TextFieldCompleter = (value: string, caret: number) => TextFieldCompletions | null;

/**
 * Defines the open suggestion list: what it offers, which is highlighted, and where it is drawn.
 */
interface OpenCompletions extends TextFieldCompletions {
  /**
   * Gets the caret's offset when the list was opened, where the replaced text ends.
   */
  readonly to: number;

  /**
   * Gets the index of the highlighted suggestion.
   */
  readonly active: number;

  /**
   * Gets the list's top edge in the viewport, in pixels.
   */
  readonly top: number;

  /**
   * Gets the list's leading edge in the viewport, in pixels.
   */
  readonly left: number;

  /**
   * Gets the list's least width, in pixels: the field's own.
   */
  readonly width: number;
}

/**
 * Represents a single-line text input field.
 *
 * It owns every measurement and state of a text box — padding, radius, border, hover, the accent it
 * takes on focus, disabled — so no call site draws its own. The keys a field is expected to answer
 * are offered as outputs rather than left to the caller to bind on a raw element: {@link enter}
 * commits what has been typed, {@link escape} abandons it.
 *
 * Given a {@link completer}, it offers suggestions beneath itself as the user types — a variable's
 * name after `{{`, say. The arrow keys move through them, Enter or Tab takes one, and Escape closes
 * the list; while it is open those keys belong to it rather than to {@link enter} and {@link escape}.
 */
@Component({
  selector: 'app-text-field',
  imports: [AppIcon],
  templateUrl: './text-field.html',
  styleUrl: './text-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.text-field--search]': "kind() === 'search'",
    '[class.text-field--seamless]': "variant() === 'none'",
    '[class.text-field--inline]': "variant() === 'inline'",
    '[class.text-field--floating]': "variant() === 'floating'",
  },
})
export class TextField {
  /**
   * Gets or sets the text value.
   */
  public readonly value: ModelSignal<string> = model<string>('');

  /**
   * Gets the placeholder shown when the field is empty.
   */
  public readonly placeholder: InputSignal<string> = input<string>('');

  /**
   * Gets the label a `floating` field carries inside its box; other variants take theirs from beside
   * the field.
   */
  public readonly label: InputSignal<string> = input<string>('');

  /**
   * Gets the accessible name of the field, for a field with no visible label beside it.
   */
  public readonly ariaLabel: InputSignal<string | undefined> = input<string>();

  /**
   * Gets how the field presents itself: a plain box, or a search box with its leading glyph.
   */
  public readonly kind: InputSignal<TextFieldKind> = input<TextFieldKind>('text');

  /**
   * Gets how much chrome the field draws: its own box, or none at all so it fills the cell or row
   * that already frames it.
   */
  public readonly variant: InputSignal<TextFieldVariant> = input<TextFieldVariant>('outline');

  /**
   * Gets a value indicating whether the field is disabled.
   */
  public readonly disabled: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets what offers suggestions as the user types, or null for none.
   */
  public readonly completer: InputSignal<TextFieldCompleter | null> =
    input<TextFieldCompleter | null>(null);

  /**
   * Emitted when Enter is pressed in the field — the key that commits what has been typed.
   */
  public readonly enter: OutputEmitterRef<void> = output<void>();

  /**
   * Emitted when Escape is pressed in the field — the key that abandons what has been typed.
   */
  public readonly escape: OutputEmitterRef<void> = output<void>();

  /**
   * Emitted when the field loses focus, for a caller that commits on blur.
   */
  public readonly blurred: OutputEmitterRef<void> = output<void>();

  /**
   * Gets the identifier tying a `floating` field's label to its control.
   */
  protected readonly controlId: string = `text-field-${String(nextFieldId++)}`;

  /**
   * Gets the placeholder the control carries. A `floating` field needs one even when none is given:
   * whether the placeholder is showing is how the stylesheet tells an empty field from a filled one.
   */
  protected readonly shownPlaceholder: Signal<string> = computed((): string =>
    this.variant() === 'floating' && this.placeholder() === '' ? ' ' : this.placeholder(),
  );

  /**
   * Gets the search glyph, exposed for the template.
   */
  protected readonly searchIcon: Icon = Icon.SEARCH;

  /**
   * Gets the identifier tying the suggestion list to the control that owns it.
   */
  protected readonly listId: string = `${this.controlId}-completions`;

  /**
   * Holds the open suggestion list, or null while there is none.
   */
  protected readonly completions: WritableSignal<OpenCompletions | null> =
    signal<OpenCompletions | null>(null);

  /**
   * Holds the underlying control, so the field can be focused by its caller.
   */
  private readonly control: Signal<ElementRef<HTMLInputElement> | undefined> =
    viewChild<ElementRef<HTMLInputElement>>('control');

  /**
   * Moves focus to the field and selects what it holds, for a caller that opens straight into it.
   * @param selection The run to select instead of the whole value — a file name's stem, so typing
   * replaces the name and keeps its extension — or omitted to select everything.
   */
  public focus(selection?: TextFieldSelection): void {
    const element: HTMLInputElement | undefined = this.control()?.nativeElement;
    element?.focus();
    if (selection === undefined) {
      element?.select();
    } else {
      element?.setSelectionRange(selection.start, selection.end);
    }
  }

  /**
   * Gets the run of text selected in the field, or null when nothing is selected. It survives the
   * field losing focus, so a button beside the field can act on what was selected in it.
   * @returns Returns the selection, or null.
   */
  public selection(): TextFieldSelection | null {
    const element: HTMLInputElement | undefined = this.control()?.nativeElement;
    const start: number | null | undefined = element?.selectionStart;
    const end: number | null | undefined = element?.selectionEnd;
    return typeof start === 'number' && typeof end === 'number' && end > start
      ? { start, end }
      : null;
  }

  /**
   * Handles input on the underlying control, updating the {@link value} model on each keystroke and
   * asking the completer, if there is one, what to suggest at the caret.
   * @param event The DOM input event raised by the input.
   */
  protected onInput(event: Event): void {
    const element: HTMLInputElement = event.target as HTMLInputElement;
    this.value.set(element.value);
    this.suggest(element);
  }

  /**
   * Takes a suggestion, replacing what was typed of it, and puts the caret after it.
   * @param index The suggestion's index.
   */
  protected accept(index: number): void {
    const open: OpenCompletions | null = this.completions();
    const item: TextFieldCompletion | undefined = open?.items[index];
    const element: HTMLInputElement | undefined = this.control()?.nativeElement;
    this.completions.set(null);
    if (open === null || item === undefined || element === undefined) {
      return;
    }
    const text: string = this.value();
    const next: string = `${text.slice(0, open.from)}${item.insert}${text.slice(open.to)}`;
    const caret: number = open.from + item.insert.length;
    element.value = next;
    this.value.set(next);
    element.setSelectionRange(caret, caret);
  }

  /**
   * Gets the identifier of the highlighted suggestion, for the control's active descendant, or null
   * while no list is open.
   * @returns Returns the identifier, or null.
   */
  protected activeOptionId(): string | null {
    const open: OpenCompletions | null = this.completions();
    return open === null ? null : `${this.listId}-${open.active}`;
  }

  /**
   * Takes a suggestion pressed with the pointer, keeping the press from moving focus off the field.
   * @param event The press.
   * @param index The suggestion's index.
   */
  protected onCompletionPress(event: MouseEvent, index: number): void {
    event.preventDefault();
    this.accept(index);
  }

  /**
   * Closes the suggestion list when the field loses focus, and tells the caller.
   */
  protected onBlur(): void {
    this.completions.set(null);
    this.blurred.emit();
  }

  /**
   * Opens, updates or closes the suggestion list for the text and caret as they are.
   * @param element The control.
   */
  private suggest(element: HTMLInputElement): void {
    const completer: TextFieldCompleter | null = this.completer();
    const caret: number = element.selectionStart ?? element.value.length;
    const offered: TextFieldCompletions | null =
      completer === null ? null : completer(element.value, caret);
    if (offered === null || offered.items.length === 0) {
      this.completions.set(null);
      return;
    }
    const box: DOMRect = element.getBoundingClientRect();
    this.completions.set({
      ...offered,
      to: caret,
      active: 0,
      top: box.bottom + 2,
      left: box.left,
      width: box.width,
    });
  }

  /**
   * Moves through, takes or closes the open suggestion list.
   * @param event The key event raised by the input.
   * @returns Returns true when the list took the key.
   */
  private completionKey(event: KeyboardEvent): boolean {
    const open: OpenCompletions | null = this.completions();
    if (open === null) {
      return false;
    }
    const count: number = open.items.length;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const step: number = event.key === 'ArrowDown' ? 1 : count - 1;
        this.completions.set({ ...open, active: (open.active + step) % count });
        break;
      }
      case 'Enter':
      case 'Tab':
        this.accept(open.active);
        break;
      case 'Escape':
        this.completions.set(null);
        break;
      default:
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  /**
   * Raises Enter and Escape, unless the press belongs to an input method's composition (Enter picking
   * a Chinese candidate, Escape abandoning one). Those presses are also kept from bubbling, so the
   * `(keydown.enter)` a page binds on the field does not submit mid-word either. A press with a
   * modifier held (Shift+Enter, ⌘Enter) is not plain Enter or Escape, as Angular's `(keydown.enter)`
   * never counted it: it is left to bubble to the page's own chord bindings.
   * @param event The key event raised by the input.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (isComposing(event)) {
      event.stopPropagation();
      return;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (this.completionKey(event)) {
      return;
    }
    if (event.key === 'Enter') {
      this.enter.emit();
    } else if (event.key === 'Escape') {
      this.escape.emit();
    }
  }
}
