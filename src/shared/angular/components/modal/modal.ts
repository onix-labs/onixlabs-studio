import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  ComponentRef,
  contentChild,
  createComponent,
  effect,
  ElementRef,
  EnvironmentInjector,
  inject,
  input,
  InputSignal,
  Injector,
  OnDestroy,
  output,
  OutputEmitterRef,
  Signal,
  TemplateRef,
  untracked,
} from '@angular/core';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { interfaceZoomFactor } from '@shared/api/interface-zoom';
import {
  MODAL_WINDOW_CONFIG,
  ModalWindowHost,
} from '@shared/angular/components/modal-window-host/modal-window-host';
import { ModalBackdrop } from '@shared/angular/services/modal-backdrop/modal-backdrop';
import {
  ModalBackdrops,
  WindowBackdrop,
} from '@shared/angular/services/modal-backdrop/modal-backdrops';
import {
  ModalWindow,
  ModalWindows,
  ModalWindowSize,
} from '@shared/angular/services/modal-windows/modal-windows';

/**
 * Holds the panel width, in rem, used when a caller states none.
 */
const DEFAULT_WIDTH_REM: number = 28;

/**
 * Holds the fraction of the raising window a modal window may occupy before it stops growing and
 * its content scrolls instead.
 */
const MAX_WINDOW_FRACTION: number = 0.9;

/**
 * Matches the text-entry controls a freshly opened dialog gives keyboard focus to: enabled text-like
 * inputs and text areas, or an element that asks for it (`data-modal-autofocus`, such as a dialog that
 * reads key presses), in document order. See {@link Modal.focusInitial}.
 */
const INITIAL_FOCUS_SELECTOR: string = [
  'input:not([type])',
  'input[type="text"]',
  'input[type="search"]',
  'input[type="email"]',
  'input[type="url"]',
  'input[type="number"]',
  'input[type="password"]',
  'textarea',
  '[data-modal-autofocus]',
]
  .map((selector: string): string => `${selector}:not([disabled]):not([readonly])`)
  .join(', ');

/**
 * Represents a reusable modal: a dialog presented in its own operating-system window, above the
 * window that raised it and with that window dimmed behind it.
 *
 * The modal owns the window — opening it, sizing it to the content, centring it, and closing it —
 * while callers project their content and drive the open state. It supports two modes: a dismissable
 * modal (closed by its window's close button or Escape) and a blocking modal (closed only by an
 * action the projected content provides, its window offering no close button).
 *
 * Content is taken as a `<ng-template appModalContent>` rather than plain projection, because it is
 * instantiated in the modal window with that window's injector: overlays, menus, and drags inside a
 * modal then happen in the modal's own window. Bindings and handlers still act on the component that
 * declared the template. A modal therefore renders nothing in the window that declares it; the
 * component itself has no template.
 *
 * The panel is themed through `--modal-panel-*` properties, which are carried across to the modal
 * window; the backdrop over the raising window reads the theme's `--modal-backdrop-*` and the global
 * `--modal-fade-duration`.
 */
@Component({
  selector: 'app-modal',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Modal implements OnDestroy {
  /**
   * Holds the opener of modal windows.
   */
  private readonly windows: ModalWindows = inject(ModalWindows);

  /**
   * Holds the backdrop of the window this modal is raised from, dimmed while the modal is open —
   * unless the main process placed the modal over another window, whose backdrop is dimmed instead.
   */
  private readonly backdrop: ModalBackdrop = inject(ModalBackdrop);

  /**
   * Holds every window's backdrop, for a modal the main process placed over a window other than the
   * one it was raised from (#1583).
   */
  private readonly backdrops: ModalBackdrops = inject(ModalBackdrops);

  /**
   * Holds the document this modal was declared in — the main window's, or a pop-out window's when
   * the modal belongs to a popped-out panel. Its window is the one the modal is raised over.
   */
  private readonly document: Document = inject(DOCUMENT);

  /**
   * Holds this modal's host element, whose computed style carries the caller's theming.
   */
  private readonly element: ElementRef<HTMLElement> = inject(ElementRef) as ElementRef<HTMLElement>;

  /**
   * Holds this modal's injector, the parent of the modal window host's, so content rendered there
   * resolves the services of the view that raised it.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the environment injector modal window hosts are created with.
   */
  private readonly environmentInjector: EnvironmentInjector = inject(EnvironmentInjector);

  /**
   * Holds the application, whose change detection the modal window's view attaches to.
   */
  private readonly applicationRef: ApplicationRef = inject(ApplicationRef);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the settings, for the Interface Zoom the display's size is divided by. Read only as the
   * modal is sized, never as it is built.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Gets a value indicating whether the modal is shown.
   */
  public readonly open: InputSignal<boolean> = input.required<boolean>();

  /**
   * Gets a value indicating whether the modal can be dismissed by the user. When true its window
   * offers a close button and Escape closes it; when false it can only be closed by an action the
   * projected content provides.
   */
  public readonly dismissable: InputSignal<boolean> = input<boolean>(true);

  /**
   * Gets whether the modal's window offers a close button, or undefined to follow
   * {@link dismissable}. A blocking modal that must still be closable as a window — the welcome
   * screen standing in for a hidden main window — states it explicitly.
   */
  public readonly closable: InputSignal<boolean | undefined> = input<boolean>();

  /**
   * Gets a value indicating whether the modal stands free of the window that raised it: its window
   * has no parent and no backdrop is raised behind it. This is the welcome screen with no tabs open,
   * where the main window is hidden — a child of a hidden window is not displayed at all on macOS,
   * and there is nothing behind to dim.
   */
  public readonly freestanding: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the accessible label announced for the dialog, which also titles its window.
   */
  public readonly ariaLabel: InputSignal<string | undefined> = input<string>();

  /**
   * Gets the panel width in rem (for example 30 for a 30rem-wide modal). It sizes the modal's
   * window, capped so a modal never opens larger than the window it was raised from. When undefined
   * the panel falls back to its themed default width.
   */
  public readonly width: InputSignal<number | undefined> = input<number>();

  /**
   * Gets the panel height in rem, for a modal that fills its window rather than being measured. When
   * undefined a filling modal opens at a share of the space available to it.
   */
  public readonly height: InputSignal<number | undefined> = input<number>();

  /**
   * Gets the smallest width in rem the user may resize the modal's window to, or undefined for the
   * modal default.
   */
  public readonly minWidth: InputSignal<number | undefined> = input<number>();

  /**
   * Gets the smallest height in rem the user may resize the modal's window to, or undefined for the
   * modal default.
   */
  public readonly minHeight: InputSignal<number | undefined> = input<number>();

  /**
   * Gets the largest width in rem the modal's window may take, or undefined for no ceiling beyond
   * the space available to it.
   */
  public readonly maxWidth: InputSignal<number | undefined> = input<number>();

  /**
   * Gets the largest height in rem the modal's window may take, or undefined for no ceiling beyond
   * the space available to it.
   */
  public readonly maxHeight: InputSignal<number | undefined> = input<number>();

  /**
   * Gets a value indicating whether the modal may be resized. Content that benefits from more room
   * opts in, and its window becomes user-resizable; everything else is sized to its content.
   */
  public readonly expandable: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets a value indicating whether the modal's window omits its top drag strip and the inset that
   * reserves room for it, so the content sits flush to the top edge. For content that provides its
   * own top spacing (the welcome screen). The window is then not movable by a top band and its
   * platform controls overlay the content, so only content designed for that opts in.
   */
  public readonly chromeless: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets a value indicating whether the modal's window has no platform controls, for a dialog whose
   * own buttons and backdrop already dismiss it. Its content rises into the space they took, and the
   * window moves by the band over its title.
   */
  public readonly frameless: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the caller's marked content template. A modal is presented in a window, which can only
   * render templated content; a modal that declares none cannot be presented.
   */
  protected readonly content: Signal<ModalContent | undefined> = contentChild(ModalContent);

  /**
   * Holds the open modal window, or null while the modal is closed.
   */
  private presented: PresentedModal | null = null;

  /**
   * Emitted when the user dismisses the modal — by closing its window or pressing Escape in it. The
   * caller owns the open state and is responsible for acting on this.
   */
  public readonly dismiss: OutputEmitterRef<void> = output<void>();

  /**
   * Emitted once the modal's window has gone, whatever closed it. A caller that opens another modal
   * straight after this one waits for it: the main process places a new modal over the modal window
   * the user is in, so one opened while this window is still closing sits over it and closes with it.
   */
  public readonly closed: OutputEmitterRef<void> = output<void>();

  /**
   * Holds whether the modal has been destroyed, after which its window may still report closing but
   * nothing is left to tell.
   */
  private destroyed: boolean = false;

  /**
   * Initializes a new instance of the {@link Modal} class, presenting and retiring its window as the
   * open state changes.
   */
  public constructor() {
    // Both the open state and the content are tracked: the content query resolves as the view is
    // built, so a modal that opens immediately may first be seen without it. Re-running once it
    // resolves presents the modal then rather than stranding it.
    effect((): void => {
      const open: boolean = this.open();
      const content: ModalContent | undefined = this.content();
      untracked((): void => {
        if (open) {
          this.present(content);
        } else {
          this.retire();
        }
      });
    });
  }

  /**
   * Requests dismissal, emitting only when the modal is currently dismissable.
   */
  protected requestDismiss(): void {
    if (this.dismissable()) {
      this.dismiss.emit();
    }
  }

  /**
   * Presents the modal in its own window. Waits until the content template has resolved (the content
   * query lands as the view is built), then opens and mounts the window.
   * @param content The caller's marked content, once it has declared a template.
   */
  private present(content: ModalContent | undefined): void {
    if (this.presented !== null) {
      return;
    }
    const owner: Window | null = this.document.defaultView;
    if (content === undefined || owner === null) {
      // No template yet (or no window environment): the effect re-runs when the content resolves and
      // presents then. A modal that never declares a template simply never opens.
      return;
    }
    const window: ModalWindow | null = this.windows.open(
      {
        title: this.ariaLabel() ?? 'ONIXLabs Studio',
        width: this.requestedWidth(owner),
        height: this.requestedHeight(owner),
        resizable: this.expandable(),
        closable: this.closable() ?? this.dismissable(),
        parented: !this.freestanding(),
        position: null,
        background: this.openingBackground(),
        dragless: this.chromeless(),
        frameless: this.frameless(),
        minimum: this.bound(this.minWidth(), this.minHeight()),
        maximum: this.bound(this.maxWidth(), this.maxHeight()),
      },
      owner,
    );
    if (window === null) {
      // A modal requires its own window; in Electron the main process always grants one, so a refusal
      // is an error, not a state to render around. Report it and dismiss so the caller's open state
      // does not stick with nothing shown.
      this.log.error('Modal', `No window opened for '${this.ariaLabel() ?? 'dialog'}'`);
      this.dismiss.emit();
      return;
    }
    this.log.info('Modal', `Opened modal window '${this.ariaLabel() ?? 'dialog'}'`);
    this.presented = this.mount(window, content.template, owner);
  }

  /**
   * Mounts the modal's content in an opened window and wires the window's own behaviour: dimming the
   * window behind (the one the main process placed it over, see {@link settle}), sizing to the
   * content, dismissal on Escape, and dismissal when the window closes.
   * @param window The opened modal window.
   * @param content The content to render in it.
   * @param owner The window the modal was raised from.
   * @returns Returns the presentation's bookkeeping.
   */
  private mount(window: ModalWindow, content: TemplateRef<unknown>, owner: Window): PresentedModal {
    this.copyThemedProperties(window.document.body);

    const host: ComponentRef<ModalWindowHost> = createComponent(ModalWindowHost, {
      environmentInjector: this.environmentInjector,
      elementInjector: Injector.create({
        providers: [
          {
            provide: MODAL_WINDOW_CONFIG,
            useValue: {
              document: window.document,
              content,
              fill: this.expandable(),
              // The same rules the main process builds the window with (`modalWindowOptions`).
              maximizable:
                this.expandable() && this.bound(this.maxWidth(), this.maxHeight()) === null,
              closable: this.closable() ?? this.dismissable(),
            },
          },
        ],
        parent: this.injector,
      }),
      hostElement: window.contentHost.appendChild(window.document.createElement('div')),
    });
    this.applicationRef.attachView(host.hostView);
    // Render the host NOW rather than leaving it to the next scheduled pass: the content is measured
    // and observed immediately below, and an unrendered host has no content at all — the window
    // would shrink to its minimum and stay there, because the observer it is corrected by cannot be
    // attached to an element that does not yet exist.
    host.changeDetectorRef.detectChanges();

    // A freestanding modal has nothing behind it to dim: the window it was raised from is hidden.
    // Otherwise the window behind dims, and clicking it dismisses this modal exactly as clicking
    // beside the panel used to.
    // A raising window without focus — hidden behind the welcome screen, or a first window the user
    // is not in (#1587) — may not be the window the modal lands over, so nothing dims until the main
    // process says which window that is (see settle). Dimming it at once would flicker as the dimming
    // moved to the right window a moment later.
    const deferred: boolean = !this.freestanding() && !owner.document.hasFocus();
    const presented: PresentedModal = {
      window,
      host,
      observer: null,
      over: owner,
      lower:
        this.freestanding() || deferred
          ? (): void => undefined
          : this.backdrop.raise((): void => this.requestDismiss()),
    };

    // Escape closes a dismissable modal from its own window; the raising window's handler cannot
    // see key presses delivered to another window.
    window.view.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && this.dismissable()) {
        this.dismiss.emit();
      }
    });

    // A measured modal's window follows its content: a dialog that grows a validation message, or a
    // list that fills, resizes the window rather than scrolling inside a window sized for what it
    // once held. A filling modal is user-resizable, so it keeps whatever size the user gives it.
    const measure: () => void = (): void => {
      const measured: number = host.instance.measure();
      // A measurement of nothing is not a dialog that wants no height — it is one whose content has
      // not been laid out yet. Sizing the window to it would collapse it to its minimum, so it is
      // left at the size it opened with until there is something to measure.
      if (measured <= 0) {
        return;
      }
      window.fit(
        this.requestedWidth(presented.over),
        this.clamp(
          measured,
          this.available(presented.over).height,
          this.minHeight(),
          this.maxHeight(),
        ),
      );
    };
    presented.observer = this.expandable() ? null : this.observeContent(window, measure);
    if (!this.expandable()) {
      window.view.requestAnimationFrame(measure);
    }
    // Keyboard focus lands in the dialog as it opens, so a prompt can be answered by typing rather
    // than by finding its field with the mouse first. Deferred a frame: the window has only just been
    // shown, and focus given before it can take it is lost.
    window.view.requestAnimationFrame((): void => this.focusInitial(window));

    window.onClosed((): void => {
      presented.observer?.disconnect();
      presented.lower();
      this.applicationRef.detachView(host.hostView);
      host.destroy();
      if (this.presented?.window === window) {
        this.presented = null;
      }
      // A window closed by its own chrome IS the dismissal — including for a blocking modal, whose
      // window can only have been closed deliberately. A window closed because the caller retired
      // the modal has already had its state cleared, and re-emitting there would be noise.
      if (this.open()) {
        this.dismiss.emit();
      }
      if (!this.destroyed) {
        this.closed.emit();
      }
    });

    // The main process decides which window a modal sits over, and it is not always the one that
    // raised it: the welcome screen, when the main window that raised it is hidden behind it, or the
    // Studio window the user is in (#1587). Once it says, the dimming and the sizing move there.
    if (!this.freestanding()) {
      window.standIn().then(
        (name: string | null): void => this.settle(presented, name, measure, deferred),
        (error: unknown): void => {
          this.log.warn('Modal', 'Could not ask which window the modal sits over', error);
          this.settle(presented, null, measure, deferred);
        },
      );
    }

    return presented;
  }

  /**
   * Settles a modal's dimming and sizing on the window the main process placed it over (#1583). When
   * that is not the window it was raised from, that window's backdrop is raised in place of the
   * raising window's, and the modal is sized again against it, so it neither outgrows nor is held
   * smaller than the window the user sees behind it. Otherwise the raising window's backdrop stays,
   * or — when it was held back until now — is raised.
   * @param presented The presented modal.
   * @param name The name of the window it sits over, or null when it sits over the window that
   * raised it.
   * @param measure The callback re-fitting a measured modal's window to its content.
   * @param deferred Whether the raising window's backdrop was held back until this answer.
   */
  private settle(
    presented: PresentedModal,
    name: string | null,
    measure: () => void,
    deferred: boolean,
  ): void {
    if (this.presented !== presented) {
      // Closed before the answer came.
      return;
    }
    const standIn: WindowBackdrop | null = name === null ? null : this.backdrops.named(name);
    if (name !== null && standIn === null) {
      this.log.debug(
        'Modal',
        `No backdrop is known for window '${name}'; the modal stays with the window that raised it`,
      );
    }
    if (standIn === null || standIn.view === presented.over) {
      if (deferred) {
        presented.lower = this.backdrop.raise((): void => this.requestDismiss());
      }
      return;
    }
    this.log.info('Modal', `Modal '${this.ariaLabel() ?? 'dialog'}' sits over another window`);
    presented.lower();
    presented.lower = standIn.backdrop.raise((): void => this.requestDismiss());
    presented.over = standIn.view;
    if (this.expandable()) {
      presented.window.fit(this.requestedWidth(standIn.view), this.requestedHeight(standIn.view));
    } else {
      measure();
    }
  }

  /**
   * Gives keyboard focus to the control a freshly opened dialog is for: the first text-entry field
   * in its content, with what it holds selected so a prefilled name (a rename's current name) is
   * replaced by typing rather than appended to. A dialog with no text field — a confirmation, a
   * picker — is left alone; its buttons are reached by Tab as before, and none is favoured.
   *
   * Only text-like inputs qualify, plus an element marked `data-modal-autofocus` (a dialog that reads
   * key presses, which has no input to focus). A checkbox or radio first in the content is a setting, not the
   * thing the dialog opened to collect, and focusing it would put the first keypress somewhere
   * surprising. A freestanding modal is exempt: it is a surface (the welcome screen), not a prompt.
   * @param window The modal window whose content has been mounted.
   */
  private focusInitial(window: ModalWindow): void {
    if (this.presented?.window !== window || this.freestanding()) {
      // Closed before the frame arrived, or a freestanding modal — the welcome screen, the setup
      // wizard — which is a surface in its own right rather than a prompt, and keeps its own focus.
      return;
    }
    const target: HTMLElement | null =
      window.contentHost.querySelector<HTMLElement>(INITIAL_FOCUS_SELECTOR);
    if (target === null) {
      return;
    }
    target.focus();
    // The control belongs to another window's document, so its class cannot be tested against this
    // window's HTMLInputElement; the capability is what matters.
    if ('select' in target && typeof target.select === 'function') {
      (target as HTMLInputElement).select();
    }
  }

  /**
   * Observes the modal content's size, so the window keeps fitting it. The observer belongs to the
   * modal's own window, so its callbacks are delivered with that window's frames.
   * @param window The modal window.
   * @param measure The callback re-fitting the window.
   * @returns Returns the observer, or null when the window offers none.
   */
  private observeContent(window: ModalWindow, measure: () => void): ResizeObserver | null {
    const view: Window & typeof globalThis = window.view as Window & typeof globalThis;
    if (typeof view.ResizeObserver !== 'function') {
      return null;
    }
    // The content wrapper is observed, not the window's own host: the wrapper takes the content's
    // natural height, so it changes when the content does and not when the window is resized.
    const content: Element | null = window.contentHost.querySelector('.modal-window-host__content');
    if (content === null) {
      return null;
    }
    const observer: ResizeObserver = new view.ResizeObserver((): void => measure());
    observer.observe(content);
    return observer;
  }

  /**
   * Retires the modal's presentation, closing its window — which unwinds the rest through the closed
   * notification.
   */
  private retire(): void {
    this.presented?.window.close();
  }

  /**
   * Computes the width the modal window opens at: the caller's width, held within its stated bounds
   * and the space available to it.
   * @param owner The window the modal sits over.
   * @returns Returns the width in CSS pixels.
   */
  private requestedWidth(owner: Window): number {
    const preferred: number = (this.width() ?? DEFAULT_WIDTH_REM) * this.rootFontSize();
    return this.clamp(preferred, this.available(owner).width, this.minWidth(), this.maxWidth());
  }

  /**
   * Computes the height the modal window opens at: the caller's height when it states one, the room
   * a filling modal is given, or — for a measured one — a modest share of the space available,
   * which the first measurement corrects before the window is seen at that size.
   * @param owner The window the modal sits over.
   * @returns Returns the height in CSS pixels.
   */
  private requestedHeight(owner: Window): number {
    const available: number = this.available(owner).height;
    const stated: number | undefined = this.height();
    const preferred: number =
      stated === undefined
        ? available * (this.expandable() ? 0.8 : 0.35)
        : stated * this.rootFontSize();
    return this.clamp(preferred, available, this.minHeight(), this.maxHeight());
  }

  /**
   * Gets the space a modal window may occupy. A parented modal is held within the window it sits
   * over; a free-standing one has no window behind it, so it is held within the display
   * instead (its opener is hidden, and may be far smaller than the modal standing in for it). The
   * display is measured in screen pixels, so it is divided by the Interface Zoom to say how many CSS
   * pixels fit on it.
   * @param owner The window the modal sits over: the one that raised it, or the one the main process
   * placed it over instead.
   * @returns Returns the available width and height in CSS pixels.
   */
  private available(owner: Window): { width: number; height: number } {
    const zoom: number = interfaceZoomFactor(this.settings.value('accessibility.interfaceZoom')());
    return this.freestanding()
      ? { width: owner.screen.availWidth / zoom, height: owner.screen.availHeight / zoom }
      : { width: owner.innerWidth, height: owner.innerHeight };
  }

  /**
   * Holds a measurement within the modal's stated bounds and the space available to it. A stated
   * minimum wins over the available space: a modal that cannot fit is better oversized than
   * unusable.
   * @param value The measurement to hold.
   * @param available The full extent available to the modal.
   * @param minimum The stated minimum in rem, if any.
   * @param maximum The stated maximum in rem, if any.
   * @returns Returns the held measurement, in CSS pixels.
   */
  private clamp(value: number, available: number, minimum?: number, maximum?: number): number {
    const rem: number = this.rootFontSize();
    const ceiling: number = Math.min(
      maximum === undefined ? Number.POSITIVE_INFINITY : maximum * rem,
      available * MAX_WINDOW_FRACTION,
    );
    const floor: number = minimum === undefined ? 0 : minimum * rem;
    // Rounded up, not to nearest. A window is given whole pixels, and rounding a fractional content
    // height *down* is how a dialog ends up one pixel short of what it holds — a scrollbar over a gap
    // too small to see. Overshooting by a fraction of a pixel costs nothing and cannot scroll.
    return Math.ceil(Math.max(floor, Math.min(value, ceiling)));
  }

  /**
   * Reads the colour the modal's window should paint until its content renders: the panel colour
   * this modal will land on, resolved from the call site so a themed modal opens on its own colour
   * rather than flashing the platform default.
   * @returns Returns the colour as a `#rrggbb` triplet, or null when none could be resolved.
   */
  private openingBackground(): string | null {
    let style: CSSStyleDeclaration;
    try {
      style = getComputedStyle(this.element.nativeElement);
    } catch (error: unknown) {
      // Resolving a computed style can fail outside a real browser engine (a test environment that
      // cannot parse one of the application's stylesheets). The colour is a courtesy; a modal must
      // never fail to open for want of it.
      this.log.warn('Modal', 'Could not resolve opening background colour', error);
      return null;
    }
    for (const property of ['--modal-panel-background-color', '--body-background-color']) {
      const value: string = style.getPropertyValue(property).trim();
      const hex: string | null = toHexColour(value) ?? toHexColour(this.resolveColour(value) ?? '');
      if (hex !== null) {
        return hex;
      }
    }
    return null;
  }

  /**
   * Resolves a colour the theme states as a function rather than a literal — `color-mix()`, and any
   * other form the engine only works out at used-value time — by letting the engine paint it on a
   * probe and reading back what it landed on.
   *
   * A custom property's computed value is its token stream with `var()` substituted, nothing more:
   * `color-mix(in srgb, #212529, #343a40)` stays written out, so reading the token alone cannot say
   * what colour a panel takes.
   * @param value The colour as the theme states it.
   * @returns Returns the resolved `rgb()` colour, or null when the value is not a colour at all.
   */
  private resolveColour(value: string): string | null {
    if (value === '') {
      return null;
    }
    const probe: HTMLSpanElement = document.createElement('span');
    probe.style.display = 'none';
    // The probe is parented to the modal so it inherits the same custom properties, for a value that
    // is itself stated in terms of others.
    this.element.nativeElement.appendChild(probe);
    try {
      probe.style.backgroundColor = value;
      // A value the engine would not take as a colour (a gradient, say) leaves the declaration
      // unset, and the computed background falls back to the transparent initial.
      return probe.style.backgroundColor === '' ? null : getComputedStyle(probe).backgroundColor;
    } catch {
      return null;
    } finally {
      probe.remove();
    }
  }

  /**
   * Builds a window size bound from a stated width and height in rem, when both are stated.
   * @param width The width in rem, if any.
   * @param height The height in rem, if any.
   * @returns Returns the bound in CSS pixels, or null when the modal states none.
   */
  private bound(width?: number, height?: number): ModalWindowSize | null {
    if (width === undefined || height === undefined) {
      return null;
    }
    const rem: number = this.rootFontSize();
    return { width: width * rem, height: height * rem };
  }

  /**
   * Reads the application's root font size, so rem-stated widths can be turned into pixels.
   * @returns Returns the root font size in pixels, falling back to the browser default.
   */
  private rootFontSize(): number {
    try {
      const size: number = Number.parseFloat(
        getComputedStyle(this.document.documentElement).fontSize || '16',
      );
      return Number.isFinite(size) && size > 0 ? size : 16;
    } catch {
      // getComputedStyle can throw outside a real browser engine (a test environment that cannot
      // parse one of the application's stylesheets); the browser default is a safe fallback.
      return 16;
    }
  }

  /**
   * Carries the call site's own theming onto the modal window's root, so the panel there looks
   * exactly as it does at the call site. Content in a modal window cannot inherit it: the panel no
   * longer lives inside the element that declared it.
   *
   * Only custom properties whose value at the call site DIFFERS from the document root's are
   * carried, which is precisely the caller's own theming (the welcome screen's palette, a bespoke
   * panel background). The app-wide tokens are left alone so the window resolves them live from the
   * mirrored stylesheets, and a theme switch still reaches an open modal.
   * They are written to the window's body rather than its root, whose `style` attribute is mirrored
   * from the opener — anything written there would be wiped.
   * @param target The modal window's body.
   */
  private copyThemedProperties(target: HTMLElement): void {
    let style: CSSStyleDeclaration;
    let root: CSSStyleDeclaration;
    try {
      style = getComputedStyle(this.element.nativeElement);
      root = getComputedStyle(this.document.documentElement);
    } catch (error: unknown) {
      // Resolving a computed style can fail outside a real browser engine (a test environment that
      // cannot parse one of the application's stylesheets). The carried theming is a courtesy; a
      // modal must never fail to open for want of it.
      this.log.warn('Modal', 'Could not carry themed properties to the modal window', error);
      return;
    }
    for (const property of Array.from(style)) {
      if (!isThemeProperty(property)) {
        continue;
      }
      const value: string = style.getPropertyValue(property);
      if (value !== root.getPropertyValue(property)) {
        target.style.setProperty(property, value);
      }
    }
  }

  /**
   * Closes the modal's window when the component goes away, so a modal can never outlive the view
   * that raised it.
   */
  public ngOnDestroy(): void {
    this.destroyed = true;
    this.presented?.window.close();
    this.presented = null;
  }
}

/**
 * Determines whether a property is theming a modal carries from its call site to its window: any
 * custom property but a modal window's own `--modal-window-*`, which describe that window rather than
 * a theme. A modal raised from inside another modal window (a confirmation on the dragless welcome
 * screen) would otherwise carry the opener's zero drag inset across and put its title under the
 * window controls.
 * @param property The property name.
 * @returns Returns true when the property is carried.
 */
export function isThemeProperty(property: string): boolean {
  return property.startsWith('--') && !property.startsWith('--modal-window-');
}

/**
 * Converts a CSS colour to a `#rrggbb` triplet, for the colours a window can be painted with. The
 * forms a computed style yields are understood — hex, `rgb()`/`rgba()`, and the `color(srgb ...)`
 * an engine hands back for a colour it worked out itself (what a `color-mix()` resolves to) —
 * and anything else (a gradient, a colour function the platform would not take) yields null.
 * @param value The computed colour value.
 * @returns Returns the triplet, or null when the value is not a plain colour.
 */
function toHexColour(value: string): string | null {
  const hex: RegExpExecArray | null = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex !== null) {
    return `#${hex[1]}`;
  }
  const rgb: RegExpExecArray | null = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(value);
  if (rgb !== null) {
    return toTriplet([rgb[1], rgb[2], rgb[3]].map(Number));
  }
  // `color(srgb r g b)` states its channels as fractions of full scale rather than as bytes.
  const srgb: RegExpExecArray | null =
    /^color\(\s*srgb\s+([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (srgb !== null) {
    return toTriplet([srgb[1], srgb[2], srgb[3]].map((part: string): number => Number(part) * 255));
  }
  return null;
}

/**
 * Renders three 0–255 channels as a `#rrggbb` triplet, clamping and rounding what a fractional
 * colour space yields.
 * @param channels The red, green and blue channels.
 * @returns Returns the triplet.
 */
function toTriplet(channels: readonly number[]): string {
  return `#${channels
    .map((channel: number): string =>
      Math.round(Math.min(255, Math.max(0, channel)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/**
 * One presented modal window: the window itself, the host rendering into it, and the resources that
 * unwind when it closes.
 */
interface PresentedModal {
  /**
   * Gets the open window.
   */
  readonly window: ModalWindow;

  /**
   * Gets the host component rendered into it.
   */
  readonly host: ComponentRef<ModalWindowHost>;

  /**
   * Holds the observer keeping the window fitted to its content, or null when the window offers none.
   */
  observer: ResizeObserver | null;

  /**
   * Holds the window the modal sits over, which it is sized against: the window that raised it, until
   * the main process says it placed the modal over another (see `Modal.settle`).
   */
  over: Window;

  /**
   * Holds the disposer lowering the backdrop over the window the modal sits over.
   */
  lower: () => void;
}
