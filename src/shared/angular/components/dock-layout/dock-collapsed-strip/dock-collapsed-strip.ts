import { CdkMenuTrigger } from '@angular/cdk/menu';
import { DOCUMENT } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { ALL_DOCK_BUTTONS, DockButton } from '../../../services/dock-layout/dock-appearance';
import { DOCK_BLUEPRINT } from '../../../services/dock-layout/dock-blueprint';
import { DockAutoHide, PeekSize } from '../../../services/dock-layout/dock-auto-hide';
import { DockFloating } from '../../../services/dock-layout/dock-floating';
import { DockFocus } from '../../../services/dock-layout/dock-focus';
import { Rect } from '../../../services/dock-layout/dock-legality';
import { DockSide, StackNode } from '../../../services/dock-layout/dock-node';
import { DockPanel } from '../../../services/dock-layout/dock-panel';
import { DockPanelAvailability } from '../../../services/dock-layout/dock-panel-availability';
import {
  CoalescedPointerMoves,
  coalescePointerMoves,
} from '../../../services/dock-layout/pointer-coalesce';
import { DockMinimum, DockMinimums } from '../../../services/dock-layout/dock-minimums';
import { DockRoom } from '../../../services/dock-layout/dock-room';
import { DockPanelRegistry } from '../../../services/dock-layout/dock-panel-registry';
import { Icon } from '@shared/angular/icons/icon';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Button } from '@shared/angular/components/forms/button/button';
import { DockPanelOutlet } from '../dock-panel-outlet/dock-panel-outlet';
import { Menu, MenuItem } from '@shared/angular/components/menu/menu';
import { PopoutPanels } from '../../../services/dock-layout/popout-panels';
import { DockTitleMenuAction, dockTitleMenuItems } from '../dock-title-menu';

/**
 * The rectangle a peeked panel floats into, since a collapsed strip has no docked rectangle to
 * inherit.
 */
const FALLBACK_FLOAT_RECT: Rect = { left: 120, top: 120, width: 360, height: 240 };

/**
 * How much of the room it opens into a flyout takes until the user resizes it: half, so a panel that
 * flies out has space to be used in rather than the sliver its collapsed strip suggests.
 */
const FLYOUT_SHARE_OF_ROOM: number = 0.5;

/**
 * The flyout's resizable extent, in pixels, when its room could not be measured and no docked size
 * was captured: a width for vertical strips, a height for horizontal ones.
 */
const DEFAULT_FLYOUT_WIDTH: number = 300;
const DEFAULT_FLYOUT_HEIGHT: number = 230;

/**
 * The smallest extent, in pixels, the flyout may be resized to along its resizable axis.
 */
const MINIMUM_FLYOUT_SIZE: number = 180;

/**
 * The gap, in pixels, kept between the flyout and the far edge of the surface that clips it, matching
 * the gap the stylesheet leaves between the flyout and its strip.
 */
const FLYOUT_EDGE_GAP: number = 6;

/**
 * Renders a collapsed tool stack as a thin strip in the slot the stack occupies, listing one tab
 * per panel. Clicking a tab flies the stack out as a peek that opens inward over the layout, where
 * its panels can be activated, closed, or the stack docked (expanded) again. The strip is oriented
 * by the edge of its slot it hugs: left/right slots render a vertical strip, top/bottom a horizontal
 * one, and the peek opens away from that edge.
 */
@Component({
  selector: 'app-dock-collapsed-strip',
  imports: [AppIcon, DockPanelOutlet, Button, CdkMenuTrigger, Menu],
  templateUrl: './dock-collapsed-strip.html',
  styleUrl: './dock-collapsed-strip.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.dock-collapsed-strip--left]': "side() === 'left'",
    '[class.dock-collapsed-strip--right]': "side() === 'right'",
    '[class.dock-collapsed-strip--top]': "side() === 'top'",
    '[class.dock-collapsed-strip--bottom]': "side() === 'bottom'",
    '[class.dock-collapsed-strip--vertical]': 'isVertical()',
    '[class.dock-collapsed-strip--horizontal]': '!isVertical()',
    '[class.dock-collapsed-strip--peeking]': 'isPeeking()',
    '(document:mousedown)': 'onDocumentMouseDown($event)',
  },
})
export class DockCollapsedStrip {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the registry panel ids are resolved through.
   */
  private readonly registry: DockPanelRegistry = inject(DockPanelRegistry);

  /**
   * Holds the availability of the panels this view can show, so the strip lists only the panels whose
   * backing is there.
   */
  private readonly availability: DockPanelAvailability = inject(DockPanelAvailability);

  /**
   * Holds the auto-hide store driving the peek.
   */
  private readonly autoHide: DockAutoHide = inject(DockAutoHide);

  /**
   * Holds the buttons the dock's title bars show.
   */
  private readonly buttons: readonly DockButton[] =
    inject(DOCK_BLUEPRINT, { optional: true })?.buttons ?? ALL_DOCK_BUTTONS;

  /**
   * Holds whether there is room to dock the stack.
   */
  private readonly dockRoom: DockRoom = inject(DockRoom);

  /**
   * Holds the least sizes of the dock's groups, and the space it has.
   */
  private readonly minimums: DockMinimums = inject(DockMinimums);

  /**
   * Holds the focused group, which peeking makes this one.
   */
  private readonly dockFocus: DockFocus = inject(DockFocus);

  /**
   * Holds the floating layer the float button detaches the active panel into.
   */
  private readonly floating: DockFloating = inject(DockFloating);

  /**
   * Holds the pop-out seam the Undock menu's window actions go through.
   */
  private readonly popouts: PopoutPanels = inject(PopoutPanels);

  /**
   * Holds the document the resize drag is tracked on beyond the handle's bounds.
   */
  private readonly document: Document = inject(DOCUMENT);

  /**
   * Holds this strip's element, used to dismiss the peek on a press outside it.
   */
  private readonly hostElement: ElementRef<HTMLElement> = inject(
    ElementRef,
  ) as ElementRef<HTMLElement>;

  /**
   * Holds the user-resized flyout extent in pixels, or null to take half the room.
   */
  private readonly resized: WritableSignal<number | null> = signal<number | null>(null);

  /**
   * Holds the room the flyout has to open into, in pixels along its resizable axis, measured when the
   * peek opens; null when it could not be measured (no layout, as under a bare unit test).
   */
  private readonly room: WritableSignal<number | null> = signal<number | null>(null);

  /**
   * Gets the collapsed stack this strip renders.
   */
  public readonly stack: InputSignal<StackNode> = input.required<StackNode>();

  /**
   * Gets the edge of its slot the strip hugs, which sets its orientation and peek direction.
   */
  public readonly side: InputSignal<DockSide> = input.required<DockSide>();

  /**
   * Gets whether the strip is vertical (a left- or right-hugging slot).
   */
  protected readonly isVertical: Signal<boolean> = computed(
    (): boolean => this.side() === 'left' || this.side() === 'right',
  );

  /**
   * Gets the dock (re-dock) button's icon, matching the docked panel's collapse button for its edge.
   */
  protected readonly collapseIcon: Signal<Icon> = computed((): Icon =>
    this.side() === 'top' || this.side() === 'bottom'
      ? Icon.COLLAPSE_VERTICAL
      : Icon.COLLAPSE_HORIZONTAL,
  );

  /**
   * Gets the dock button's rotation in degrees: the left and top edges flip the icon 180°.
   */
  protected readonly collapseRotation: Signal<number> = computed((): number =>
    this.side() === 'left' || this.side() === 'top' ? 180 : 0,
  );

  /**
   * Gets the resolved panels held by the stack, in tab order, passing over the ones whose backing is
   * not there — a collapsed strip lists what the stack can show, exactly as its docked form does.
   */
  protected readonly panels: Signal<readonly DockPanel[]> = computed((): readonly DockPanel[] =>
    this.stack()
      .panels.filter((id: string): boolean => this.availability.isAvailable(id))
      .map((id: string): DockPanel | undefined => this.registry.get(id))
      .filter((panel: DockPanel | undefined): panel is DockPanel => panel !== undefined),
  );

  /**
   * Gets the active panel id of the stack, as the strip shows it: the stack's own while it names a
   * panel the strip lists, else the first it does.
   */
  protected readonly activeId: Signal<string | null> = computed(
    (): string | null => this.activePanel()?.id ?? null,
  );

  /**
   * Gets the resolved active panel, or undefined when the strip lists none. As in a docked stack, an
   * active id naming an unregistered or unavailable panel falls to the first listed one.
   */
  protected readonly activePanel: Signal<DockPanel | undefined> = computed(
    (): DockPanel | undefined => {
      const active: string | null = this.stack().active;
      const showing: readonly DockPanel[] = this.panels();
      const chosen: DockPanel | undefined =
        active === null
          ? undefined
          : showing.find((panel: DockPanel): boolean => panel.id === active);
      return chosen ?? showing[0];
    },
  );

  /**
   * Gets whether this stack is the one currently flown out as a peek.
   */
  protected readonly isPeeking: Signal<boolean> = computed(
    (): boolean => this.autoHide.flyoutStackId() === this.stack().id,
  );

  /**
   * Gets the least extent of the flyout in pixels: what the stack needs docked, in a dock that collapses it
   * for want of room.
   */
  private readonly leastSize: Signal<number> = computed((): number => {
    if (!this.dockRoom.enabled) {
      return MINIMUM_FLYOUT_SIZE;
    }
    const docked: DockMinimum = this.minimums.minimumOf(this.stack(), (): boolean => false);
    return Math.max(MINIMUM_FLYOUT_SIZE, this.isVertical() ? docked.inline : docked.block);
  });

  /**
   * Gets the flyout's preferred resizable extent in pixels: the size the user resized it to, otherwise
   * half the room it opens into (never below the resize floor). Only when the room cannot be measured
   * does it fall back to the captured docked size, then to a default.
   */
  private readonly preferredSize: Signal<number> = computed((): number => {
    const resized: number | null = this.resized();
    if (resized !== null) {
      return resized;
    }
    const room: number | null = this.room();
    if (room !== null) {
      return Math.max(this.leastSize(), Math.round(room * FLYOUT_SHARE_OF_ROOM));
    }
    const docked: PeekSize | null = this.autoHide.peekSize(this.stack().id);
    if (docked !== null) {
      return this.isVertical() ? docked.width : docked.height;
    }
    return this.isVertical() ? DEFAULT_FLYOUT_WIDTH : DEFAULT_FLYOUT_HEIGHT;
  });

  /**
   * Gets the flyout's resizable extent in pixels, capped at the room it actually has to open into.
   * A strip restored at its docked size can easily be wider or taller than the space left beside it
   * — and since the flyout is clipped by the surface it opens over, an uncapped one is not merely
   * cramped but invisible. A shrunken panel the user can read beats a hidden one.
   */
  protected readonly flyoutSize: Signal<number> = computed((): number => {
    const room: number | null = this.room();
    return room === null ? this.preferredSize() : Math.min(this.preferredSize(), room);
  });

  /**
   * Gets whether there is room to dock the stack.
   */
  protected readonly canDock: Signal<boolean> = computed((): boolean =>
    this.dockRoom.canDock(this.stack().id),
  );

  public constructor() {
    if (this.dockRoom.enabled) {
      // A stack opened for want of room peeks without its strip being clicked, and the room changes as the
      // window does.
      afterRenderEffect((): void => {
        this.minimums.space();
        if (this.isPeeking()) {
          this.room.set(this.measureRoom());
        }
      });
    }
  }

  /**
   * Determines whether the peek's title bar shows a button.
   * @param button The button.
   * @returns Returns true when it does.
   */
  protected shows(button: DockButton): boolean {
    return this.buttons.includes(button);
  }

  /**
   * Flies the stack out (or toggles the peek closed) on the chosen panel, measuring the room it has
   * first so it opens no larger than the space it can be seen in.
   * @param panelId The identifier of the panel to peek.
   */
  protected peek(panelId: string): void {
    this.room.set(this.measureRoom());
    if (this.dockRoom.enabled) {
      this.dockFocus.focus(this.stack().id);
    }
    this.autoHide.showFlyout(this.stack().id, panelId);
  }

  /**
   * Measures how far the flyout may extend from the strip before it runs into the edge of the surface
   * that clips it — the nearest scroll-or-clip ancestor, which is the dock pane the peek overlays.
   * @returns Returns the available extent in pixels, or null when there is nothing to measure.
   */
  private measureRoom(): number | null {
    const host: HTMLElement = this.hostElement.nativeElement;
    const clip: HTMLElement | null = this.clippingAncestor(host);
    if (clip === null || typeof host.getBoundingClientRect !== 'function') {
      return null;
    }
    const strip: DOMRect = host.getBoundingClientRect();
    const bounds: DOMRect = clip.getBoundingClientRect();
    // The flyout opens away from the edge the strip hugs, so the room is whatever lies on the other
    // side of the strip, less the gap the stylesheet leaves at each end.
    const room: number =
      this.side() === 'left'
        ? bounds.right - strip.right
        : this.side() === 'right'
          ? strip.left - bounds.left
          : this.side() === 'top'
            ? bounds.bottom - strip.bottom
            : strip.top - bounds.top;
    return Math.max(0, room - FLYOUT_EDGE_GAP * 2);
  }

  /**
   * Walks up from the strip to the nearest ancestor that clips its overflow, which is the surface the
   * peek is confined to.
   * @param from The element to walk up from.
   * @returns Returns the clipping ancestor, or null when none clips (or styles cannot be read).
   */
  private clippingAncestor(from: HTMLElement): HTMLElement | null {
    const view: Window | null = this.document.defaultView;
    if (view === null || typeof view.getComputedStyle !== 'function') {
      return null;
    }
    for (
      let element: HTMLElement | null = from.parentElement;
      element !== null;
      element = element.parentElement
    ) {
      const style: CSSStyleDeclaration = view.getComputedStyle(element);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        return element;
      }
    }
    return null;
  }

  /**
   * Docks (expands) the stack back into its slot.
   */
  protected dock(): void {
    this.autoHide.unpin(this.stack().id);
  }

  /**
   * Floats the active panel out of the collapsed stack into a window.
   * @param panelId The identifier of the panel to float.
   */
  protected float(panelId: string): void {
    this.autoHide.hideFlyout();
    this.floating.float(panelId, FALLBACK_FLOAT_RECT);
  }

  /**
   * Gets the entries of the flyout's Undock menu (#1816), the same as a docked group's title bar
   * offers.
   */
  protected readonly undockItems: Signal<readonly MenuItem[]> = computed((): readonly MenuItem[] =>
    dockTitleMenuItems({
      shows: (button: DockButton): boolean => this.shows(button),
      canPopOut: this.popouts.canPopOut(),
      canPopOutGroup: this.popouts.canPopOutGroup(),
    }),
  );

  /**
   * Carries out an entry chosen from the Undock menu, closing the peek first.
   * @param action The identifier of the chosen entry.
   * @param panelId The identifier of the panel the peek shows.
   */
  protected onUndock(action: string, panelId: string): void {
    switch (action as DockTitleMenuAction) {
      case 'float':
        this.float(panelId);
        return;
      case 'pop-out':
        this.autoHide.hideFlyout();
        this.popouts.popOut(panelId);
        return;
      case 'pop-out-group':
        this.autoHide.hideFlyout();
        this.popouts.popOutGroup(this.stack().id);
        return;
    }
  }

  /**
   * Closes a panel within the stack.
   * @param panelId The identifier of the panel to close.
   */
  protected close(panelId: string): void {
    this.autoHide.closePanel(this.stack().id, panelId);
  }

  /**
   * Begins a flyout resize along its pinned axis, growing it away from the strip until release.
   * @param event The originating mouse event.
   */
  protected startResize(event: MouseEvent): void {
    event.preventDefault();
    const vertical: boolean = this.isVertical();
    // The handle sits on the flyout's inner edge; for right/bottom strips the flyout grows as the
    // pointer moves toward the strip (a negative delta), so those axes invert the sign.
    const sign: number = this.side() === 'right' || this.side() === 'bottom' ? -1 : 1;
    const start: number = vertical ? event.clientX : event.clientY;
    const startSize: number = this.flyoutSize();

    // Coalesced to the frame rate: each processed move writes the resized signal (a change-detection
    // pass), and only the frame's last position can ever be seen (see coalescePointerMoves).
    const coalesced: CoalescedPointerMoves = coalescePointerMoves((move: MouseEvent): void => {
      const delta: number = (vertical ? move.clientX : move.clientY) - start;
      this.resized.set(Math.max(this.leastSize(), startSize + sign * delta));
    });

    const onRelease: () => void = (): void => {
      this.document.removeEventListener('mousemove', coalesced.move);
      this.document.removeEventListener('mouseup', onRelease);
      coalesced.flush();
    };

    this.document.addEventListener('mousemove', coalesced.move);
    this.document.addEventListener('mouseup', onRelease);
  }

  /**
   * Dismisses the peek when a press lands outside this strip and its flyout.
   *
   * A press inside a CDK overlay is not outside (#1057). Menus, dropdowns and every other popup render
   * in the overlay container at the end of the body, away from the flyout that opened them — so a
   * press on a menu item would otherwise read as a click away, hide the flyout, and tear the panel and
   * its menu down before the item's click arrived: the panel vanished and the command never ran.
   * @param event The originating mouse event.
   */
  protected onDocumentMouseDown(event: MouseEvent): void {
    const target: Node | null = event.target as Node | null;
    if (
      !this.isPeeking() ||
      (target !== null && this.hostElement.nativeElement.contains(target)) ||
      (target instanceof Element && target.closest('.cdk-overlay-container') !== null)
    ) {
      return;
    }
    this.autoHide.hideFlyout();
  }
}
