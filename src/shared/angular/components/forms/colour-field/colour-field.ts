import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ComponentRef,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  InputSignal,
  model,
  ModelSignal,
  Signal,
  signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import {
  ConnectedPosition,
  createFlexibleConnectedPositionStrategy,
  createOverlayRef,
  OverlayRef,
} from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import { ColourChoice, ColourPicker } from '@shared/angular/components/colour-picker/colour-picker';
import {
  hexColour,
  parseColour,
  ParsedColour,
  Rgba,
} from '@shared/angular/services/colour-picker/colours';

/**
 * Holds the colour the picker starts from when the field has no colour and no placeholder: a grey.
 */
const NEUTRAL: Rgba = { red: 128, green: 128, blue: 128, alpha: 1 };

/**
 * Places the picker below the field, from its start, and flips it above when there is no room below.
 */
const PICKER_POSITIONS: readonly ConnectedPosition[] = [
  { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
];

/**
 * Represents a colour setting: a swatch, with the colour written beside it, that opens Studio's colour
 * picker. The colour is an opaque `#rrggbb`, or null for none, when the field shows its placeholder
 * colour faded with its unset label. Picking writes nothing until Apply; Cancel, Escape or a click
 * elsewhere leaves the colour as it was.
 */
@Component({
  selector: 'app-colour-field',
  imports: [],
  templateUrl: './colour-field.html',
  styleUrl: './colour-field.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ColourField {
  /**
   * Gets or sets the colour, as `#rrggbb`, or null for none.
   */
  public readonly value: ModelSignal<string | null> = model<string | null>(null);

  /**
   * Gets the colour shown, faded, while there is none, as `#rrggbb`: what is used instead.
   */
  public readonly placeholder: InputSignal<string | null> = input<string | null>(null);

  /**
   * Gets the text shown beside the swatch while there is no colour.
   */
  public readonly unsetLabel: InputSignal<string> = input<string>('');

  /**
   * Gets the accessible name of the field.
   */
  public readonly ariaLabel: InputSignal<string | undefined> = input<string>();

  /**
   * Gets a value indicating whether the field is disabled.
   */
  public readonly disabled: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds the button the picker opens from, and is placed against.
   */
  private readonly button: Signal<ElementRef<HTMLButtonElement> | undefined> =
    viewChild<ElementRef<HTMLButtonElement>>('button');

  /**
   * Holds the field's injector, which draws the picker in the field's own window.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the overlay the picker is drawn in while it is open, or null.
   */
  private overlay: OverlayRef | null = null;

  /**
   * Holds whether the picker is open, which the button tells assistive technology.
   */
  protected readonly expanded: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the field's accessible name: its label and what it holds (the colour, or the unset label), so
   * a screen reader says the colour as well as what it is for.
   */
  protected readonly accessibleName: Signal<string | null> = computed((): string | null => {
    const label: string | undefined = this.ariaLabel();
    if (label === undefined || label === '') {
      return null;
    }
    const text: string = this.text();
    return text === '' ? label : `${label}, ${text}`;
  });

  /**
   * Gets the colour the swatch shows: the field's, else its placeholder.
   */
  protected readonly shown: Signal<string | null> = computed(
    (): string | null => this.value() ?? this.placeholder(),
  );

  /**
   * Gets the text beside the swatch: the colour, else the unset label.
   */
  protected readonly text: Signal<string> = computed(
    (): string => this.value() ?? this.unsetLabel(),
  );

  /**
   * Initializes a new instance of the {@link ColourField} class, closing its picker when it goes.
   */
  public constructor() {
    inject(DestroyRef).onDestroy((): void => this.close());
  }

  /**
   * Opens the picker below the field, starting from the colour shown.
   */
  protected open(): void {
    const button: HTMLButtonElement | undefined = this.button()?.nativeElement;
    if (button === undefined || this.disabled()) {
      return;
    }
    this.close();
    const parsed: ParsedColour | null = parseColour(this.shown() ?? '');
    const overlay: OverlayRef = createOverlayRef(this.injector, {
      positionStrategy: createFlexibleConnectedPositionStrategy(this.injector, button)
        .withPositions([...PICKER_POSITIONS])
        .withViewportMargin(8)
        .withPush(true),
      hasBackdrop: true,
      backdropClass: 'cdk-overlay-transparent-backdrop',
      disposeOnNavigation: true,
      panelClass: 'colour-picker-overlay',
    });
    this.overlay = overlay;
    this.expanded.set(true);
    const picker: ComponentRef<ColourPicker> = overlay.attach(
      new ComponentPortal(ColourPicker, null, this.injector),
    );
    picker.setInput('colour', parsed?.colour ?? NEUTRAL);
    picker.setInput('format', null);
    picker.instance.applied.subscribe((choice: ColourChoice): void => {
      // Token colours are opaque, so the alpha the picker offers is set aside.
      this.value.set(hexColour({ ...choice.colour, alpha: 1 }));
      this.close(button);
    });
    picker.instance.cancelled.subscribe((): void => this.close(button));
    overlay.backdropClick().subscribe((): void => this.close(button));
    overlay.keydownEvents().subscribe((event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close(button);
      }
    });
  }

  /**
   * Closes the picker, if it is open.
   * @param focus The element to give the keyboard back to, if any.
   */
  private close(focus?: HTMLElement): void {
    if (this.overlay === null) {
      return;
    }
    this.overlay.dispose();
    this.overlay = null;
    this.expanded.set(false);
    focus?.focus();
  }
}
