import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { CdkContextMenuTrigger, CdkMenuTrigger } from '@angular/cdk/menu';
import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  EffectCleanupRegisterFn,
  ElementRef,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { ALL_DOCK_BUTTONS, DockButton } from '../../../services/dock-layout/dock-appearance';
import { DockTitleMenuAction, dockTitleMenuItems } from '../dock-title-menu';
import { DOCK_BLUEPRINT, DockBlueprint } from '../../../services/dock-layout/dock-blueprint';
import { DockAutoHide } from '../../../services/dock-layout/dock-auto-hide';
import { DockDrag } from '../../../services/dock-layout/dock-drag';
import { DockFloating } from '../../../services/dock-layout/dock-floating';
import { DockFocus } from '../../../services/dock-layout/dock-focus';
import { DockGeometry } from '../../../services/dock-layout/dock-geometry';
import { Rect } from '../../../services/dock-layout/dock-legality';
import { DockPanel } from '../../../services/dock-layout/dock-panel';
import { DockPanelAvailability } from '../../../services/dock-layout/dock-panel-availability';
import { DockPanelRegistry } from '../../../services/dock-layout/dock-panel-registry';
import { DockSide, StackNode } from '../../../services/dock-layout/dock-node';
import { layoutAfterDrop } from '../../../services/dock-layout/dock-drop';
import { DockRoom } from '../../../services/dock-layout/dock-room';
import { DockState } from '../../../services/dock-layout/dock-state';
import { findStackOfPanel } from '../../../services/dock-layout/dock-tree';
import { DockMinimums } from '../../../services/dock-layout/dock-minimums';
import { PopoutPanels } from '../../../services/dock-layout/popout-panels';
import { Icon } from '@shared/angular/icons/icon';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Button } from '@shared/angular/components/forms/button/button';
import { Menu, MenuChoice, MenuItem } from '@shared/angular/components/menu/menu';
import { MenuSubject } from '@shared/angular/components/menu/menu-subject';
import { DockPanelOutlet } from '../dock-panel-outlet/dock-panel-outlet';
import { DockStatusStrip } from '../dock-status-strip/dock-status-strip';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';

/**
 * Identifies the tab menu's commands, and for the splits the side each docks the tab against.
 */
const TAB_CLOSE: string = 'tab.close';
const TAB_CLOSE_ALL: string = 'tab.close-all';
const TAB_CLOSE_OTHERS: string = 'tab.close-others';
const TAB_SPLITS: readonly {
  readonly id: string;
  readonly label: string;
  readonly side: DockSide;
}[] = [
  { id: 'tab.split-top', label: 'Split to Top', side: 'top' },
  { id: 'tab.split-bottom', label: 'Split to Bottom', side: 'bottom' },
  { id: 'tab.split-left', label: 'Split to Left', side: 'left' },
  { id: 'tab.split-right', label: 'Split to Right', side: 'right' },
];

/**
 * The rectangle a panel floats into when its group cannot be measured.
 */
const FALLBACK_FLOAT_RECT: Rect = { left: 120, top: 120, width: 360, height: 240 };

/**
 * Represents a tabbed group of panels (a stack) in the dock layout. Tool stacks render a title bar
 * above the tab strip; document stacks render the tab strip on top with no title bar. The tab strip
 * is a connected CDK drop list, so tabs reorder within and move between same-role groups; the title
 * buttons float the active panel or auto-hide the stack.
 *
 * Two compass drags start here, and the difference between them is what moves. Dragging a tool
 * group's title bar — or a document well's grip, which stands in for the title bar it does not have
 * — docks the **active panel** alone (tab-into, split, edge or float). Dragging the **tab rail**
 * itself docks the **whole group**, every tab travelling together, for tool stacks and document
 * wells alike. Both run through {@link DockDrag}.
 */
/**
 * Holds how close, in pixels, the content-sized tabs must come to the strip's end edge before they
 * fill it (~1rem).
 */
const FILL_THRESHOLD_PX: number = 16;

@Component({
  selector: 'app-dock-tab-group',
  imports: [
    NgTemplateOutlet,
    DockPanelOutlet,
    DockStatusStrip,
    CdkDropList,
    CdkDrag,
    CdkMenuTrigger,
    CdkContextMenuTrigger,
    MenuSubject,
    Menu,
    AppIcon,
    Button,
    TooltipTrigger,
  ],
  templateUrl: './dock-tab-group.html',
  styleUrl: './dock-tab-group.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.dock-tab-group--documents]': 'isDocuments()',
    '[class.dock-tab-group--tool]': '!isDocuments()',
    '[class.dock-tab-group--empty]': 'isEmpty()',
    '[class.dock-tab-group--focused]': 'isFocused()',
    '[class.dock-tab-group--tabs-fill]': 'tabsFill()',
    '(mousedown)': 'focusPanel()',
  },
})
export class DockTabGroup {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds which layouts there is room for.
   */
  private readonly room: DockRoom = inject(DockRoom);

  /**
   * Holds the layout state activation, closing and tab moves drive.
   */
  private readonly dockState: DockState = inject(DockState);

  /**
   * Holds the registry panel ids are resolved through.
   */
  private readonly registry: DockPanelRegistry = inject(DockPanelRegistry);

  /**
   * Holds the availability of the panels this view can show, so a stack passes over the ones whose
   * backing is not there rather than rendering an empty tab.
   */
  private readonly availability: DockPanelAvailability = inject(DockPanelAvailability);

  /**
   * Holds the geometry registry this group registers its rectangle with.
   */
  private readonly geometry: DockGeometry = inject(DockGeometry);

  /**
   * Holds the compass drag session started from the title bar.
   */
  private readonly dockDrag: DockDrag = inject(DockDrag);

  /**
   * Holds the floating layer the float button detaches into.
   */
  private readonly floating: DockFloating = inject(DockFloating);

  /**
   * Holds the auto-hide store the pin button shelves into.
   */
  private readonly autoHide: DockAutoHide = inject(DockAutoHide);

  /**
   * Holds the pop-out seam: panels with a registered pop-out handler get the title-bar pop-out
   * button, which moves them into their own OS window.
   */
  private readonly popouts: PopoutPanels = inject(PopoutPanels);

  /**
   * Holds the focus tracker that decides which panel is accented.
   */
  private readonly dockFocus: DockFocus = inject(DockFocus);

  /**
   * Holds the blueprint specialising the dock, or null when none was provided.
   */
  private readonly blueprint: DockBlueprint | null = inject(DOCK_BLUEPRINT, { optional: true });

  /**
   * Holds the buttons the dock's title bars show.
   */
  private readonly buttons: readonly DockButton[] = this.blueprint?.buttons ?? ALL_DOCK_BUTTONS;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds this group's element, hit-tested during a compass drag.
   */
  private readonly hostElement: ElementRef<HTMLElement> = inject(
    ElementRef,
  ) as ElementRef<HTMLElement>;

  /**
   * Holds the tab strip element, measured to decide when the tabs should fill the strip.
   */
  private readonly tabstrip: Signal<ElementRef<HTMLElement> | undefined> =
    viewChild<ElementRef<HTMLElement>>('tabstrip');

  /**
   * Holds the tab strip itself: the same for as long as it lasts, where the query makes a new reference
   * to it whenever the template changes around it.
   */
  private readonly tabstripElement: Signal<HTMLElement | undefined> = computed(
    (): HTMLElement | undefined => this.tabstrip()?.nativeElement,
  );

  /**
   * Holds the dock's minimum sizes, which this group reports its own chrome to (#1064).
   */
  private readonly minimums: DockMinimums = inject(DockMinimums);

  /**
   * Holds whether the tabs should fill the strip (their natural width is within the fill threshold of
   * the strip's width), as opposed to staying content-sized with free space at the end.
   */
  private readonly tabsFillSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets a value indicating whether the tabs fill the strip. Tabs stay content-sized until their
   * natural width comes within ~1rem of the strip's width, then flip to grow and share it (so the last
   * tab reaches the end edge and the end-corner merge applies). Tool stacks only; a document well's
   * strip ends with its picker controls.
   */
  protected readonly tabsFill: Signal<boolean> = this.tabsFillSignal.asReadonly();

  /**
   * Gets the stack this group renders.
   */
  public readonly stack: InputSignal<StackNode> = input.required<StackNode>();

  /**
   * Gets the edge of its slot the panel hugs, which sets the collapse button's icon and rotation.
   */
  public readonly side: InputSignal<DockSide> = input<DockSide>('left');

  /**
   * Gets the collapse button's icon, chosen by the docked edge's axis.
   */
  protected readonly collapseIcon: Signal<Icon> = computed((): Icon =>
    this.side() === 'top' || this.side() === 'bottom'
      ? Icon.COLLAPSE_VERTICAL
      : Icon.COLLAPSE_HORIZONTAL,
  );

  /**
   * Gets the collapse button's rotation in degrees: the left and top edges flip the icon 180°.
   */
  protected readonly collapseRotation: Signal<number> = computed((): number =>
    this.side() === 'left' || this.side() === 'top' ? 180 : 0,
  );

  /**
   * Gets the panels held by the stack as document-picker menu items, each carrying a close action.
   */
  protected readonly documentItems: Signal<readonly MenuItem[]> = computed(
    (): readonly MenuItem[] =>
      this.panels().map((panel: DockPanel): MenuItem => ({
        id: panel.id,
        label: panel.title,
        icon: panel.icon,
        action: { icon: Icon.CLOSE, label: 'Close' },
      })),
  );

  /**
   * Builds a document tab's context menu: closing it, every tab, or every tab but it; then splitting
   * it out into a new well on any side. A well's only tab cannot be split out — there would be nothing
   * left to split beside — so the splits are offered but disabled. Bound as a value, because the menu
   * calls it as its item factory with the tab's panel id.
   */
  protected readonly tabItemsFor: (data: unknown) => readonly MenuItem[] = (
    data: unknown,
  ): readonly MenuItem[] => {
    const count: number = this.panels().length;
    if (typeof data !== 'string') {
      return [];
    }
    return [
      { id: TAB_CLOSE, label: 'Close' },
      { id: TAB_CLOSE_ALL, label: 'Close All' },
      { id: TAB_CLOSE_OTHERS, label: 'Close All But This', disabled: count <= 1 },
      { id: 'tab.sep-split', label: '', separator: true },
      ...TAB_SPLITS.map((split): MenuItem => ({
        id: split.id,
        label: split.label,
        disabled: count <= 1,
      })),
    ];
  };

  /**
   * Runs a command chosen from a document tab's context menu.
   * @param choice The chosen command, with the panel id of the tab it was opened on.
   */
  protected onTabMenu(choice: MenuChoice): void {
    const panelId: unknown = choice.data;
    if (typeof panelId !== 'string') {
      return;
    }
    switch (choice.id) {
      case TAB_CLOSE:
        this.close(panelId);
        return;
      case TAB_CLOSE_ALL:
        this.closeAll();
        return;
      case TAB_CLOSE_OTHERS:
        void this.dockState.requestCloseAll(
          this.panels()
            .map((panel: DockPanel): string => panel.id)
            .filter((id: string): boolean => id !== panelId),
        );
        return;
      default: {
        const split: { readonly side: DockSide } | undefined = TAB_SPLITS.find(
          (candidate): boolean => candidate.id === choice.id,
        );
        if (split !== undefined) {
          this.dockState.splitPanelOut(panelId, split.side);
        }
      }
    }
  }

  /**
   * Gets a value indicating whether the stack is a document well.
   */
  protected readonly isDocuments: Signal<boolean> = computed(
    (): boolean => this.stack().role === 'document',
  );

  /**
   * Gets a value indicating whether the stack shows no panels — either because it holds none, or
   * because none of the ones it holds can be shown here.
   */
  protected readonly isEmpty: Signal<boolean> = computed((): boolean => this.panels().length === 0);

  /**
   * Gets a value indicating whether the group shows its tabs. In the simple look a tool group showing a
   * single panel doesn't: its title bar already names it. A locked group always does (#1689), so lanes
   * side by side line up whether or not each has company.
   */
  protected readonly showsTabs: Signal<boolean> = computed(
    (): boolean =>
      this.isDocuments() ||
      this.blueprint?.appearance !== 'simple' ||
      this.stack().locked === true ||
      this.panels().length > 1,
  );

  /**
   * Gets a value indicating whether the active document can be dragged out of the well into a separate
   * group: only when the well holds more than one document, so dragging it out leaves the well behind.
   */
  protected readonly canDetachActive: Signal<boolean> = computed(
    (): boolean => this.panels().length > 1,
  );

  /**
   * Gets a value indicating whether this group is the focused panel.
   */
  protected readonly isFocused: Signal<boolean> = computed(
    (): boolean => this.dockFocus.focusedStackId() === this.stack().id,
  );

  /**
   * Gets the resolved panels held by the stack, in tab order. A panel is passed over when it is
   * unregistered, and equally when what it depends on is not there — a layout names the panels the
   * user wants at best, and the dock shows the ones it can (see {@link DockPanelAvailability}).
   */
  protected readonly panels: Signal<readonly DockPanel[]> = computed((): readonly DockPanel[] =>
    this.stack()
      .panels.filter((id: string): boolean => this.availability.isAvailable(id))
      .map((id: string): DockPanel | undefined => this.registry.get(id))
      .filter((panel: DockPanel | undefined): panel is DockPanel => panel !== undefined),
  );

  /**
   * Gets the active panel, or undefined when the stack shows nothing. The stack's own active id wins
   * while it resolves to a showing panel; when it names one that is unregistered or unavailable the
   * first showing panel stands in, so a stack whose active tab's backing went away falls to a sibling
   * rather than rendering a headless body. The tree is not rewritten — the original active id is kept
   * so it returns to the front when its backing does.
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
   * Holds whether a fill measurement is already scheduled for the next frame.
   */
  private measureScheduled: boolean = false;

  /**
   * Holds whether a fill measurement was deferred by an interactive resize, to settle on release.
   */
  private measureDeferred: boolean = false;

  /**
   * Holds how far the tabs reach along the strip at their content size — the last tab's end edge,
   * measured from the strip's start — as of the last full measurement, or null before one. Lets a
   * splitter drag decide the fill from the strip's new width alone, which its resize observer reports
   * without a layout read: the tabs themselves do not change mid-drag, only the room they have.
   */
  private naturalTabsExtent: number | null = null;

  /**
   * Registers and unregisters this group with the geometry registry across its lifetime.
   */
  public constructor() {
    const destroyRef: DestroyRef = inject(DestroyRef);

    // Registered from an effect rather than once, because a stack can change role and keep its id —
    // a tool taking over the empty centre well, or the last home reverting to one — and drag
    // hit-testing must judge the group by the role it has now.
    effect((): void => {
      const stack: StackNode = this.stack();
      this.geometry.registerGroup(stack.id, stack.role, this.hostElement.nativeElement);
    });

    // Re-measure whenever the strip is resized (the panel narrows or widens) — coalesced to one
    // measurement per frame: the observer can fire several times within a frame, and each
    // measurement is a forced layout (see measureTabsFill). Followed after each render because the strip
    // comes and goes: a group showing nothing has none (see also showsTabs). A document well's tabs never
    // fill it, so one that opens empty is not followed.
    let drawn: boolean = false;
    afterRenderEffect((onCleanup: EffectCleanupRegisterFn): void => {
      const strip: HTMLElement | undefined = this.tabstripElement();
      const late: boolean = drawn;
      drawn = true;
      if (
        strip === undefined ||
        typeof ResizeObserver === 'undefined' ||
        (late && untracked(this.isDocuments))
      ) {
        return;
      }
      const observer: ResizeObserver = new ResizeObserver(
        (entries: readonly ResizeObserverEntry[]): void => this.onStripResized(entries),
      );
      observer.observe(strip);
      onCleanup((): void => observer.disconnect());
    });

    afterNextRender((): void => this.measureTabsFill());

    // Only this group's own registration goes: the dock can outlive the view (#1587), and the same
    // stack drawn again in another window may already have registered and measured itself.
    destroyRef.onDestroy((): void => {
      if (this.geometry.unregisterGroup(this.stack().id, this.hostElement.nativeElement)) {
        this.minimums.forget(this.stack().id);
      }
    });

    // Re-measure after the tab set changes (open/close/reorder/rename), once the DOM has settled.
    effect((): void => {
      this.panels();
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame((): void => this.measureTabsFillUnlessResizing());
      }
    });

    // A measurement deferred during a splitter drag settles once, when the gesture releases —
    // during the drag every group's strip is resizing per frame, and measuring then thrashes layout
    // for a fill state nobody can act on mid-gesture.
    effect((): void => {
      if (!this.geometry.resizing() && this.measureDeferred) {
        this.measureDeferred = false;
        untracked((): void => this.measureTabsFill());
      }
    });
  }

  /**
   * Follows the strip's width as it changes. Mid-drag the fill is decided from the width the observer
   * reports against the tabs' remembered reach — no layout read, so the tab still snaps to the end edge
   * as the panel narrows past the threshold, rather than only once the drag is let go — and the full
   * measurement settles on release. Otherwise one full measurement is scheduled for the next frame.
   * @param entries The observer's entries; the last is the strip's newest size.
   */
  private onStripResized(entries: readonly ResizeObserverEntry[]): void {
    const entry: ResizeObserverEntry | undefined = entries.at(-1);
    if (this.geometry.resizing() && entry !== undefined && this.naturalTabsExtent !== null) {
      const width: number = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      this.applyTabsFill(width);
      this.measureDeferred = true;
      return;
    }
    this.scheduleMeasureTabsFill();
  }

  /**
   * Sets the fill for a strip of a given width against the tabs' remembered reach: fill once the
   * content-sized tabs come within the threshold of the end edge, or overflow it.
   * @param stripWidth The strip's width, in pixels.
   */
  private applyTabsFill(stripWidth: number): void {
    // A hidden strip reports no width; it says nothing about the fill (see measureTabsFill).
    if (this.naturalTabsExtent === null || this.isDocuments() || stripWidth === 0) {
      return;
    }
    this.tabsFillSignal.set(stripWidth - this.naturalTabsExtent <= FILL_THRESHOLD_PX);
  }

  /**
   * Schedules one fill measurement for the next frame, deduplicating the observer's bursts.
   */
  private scheduleMeasureTabsFill(): void {
    if (this.measureScheduled) {
      return;
    }
    if (typeof requestAnimationFrame === 'undefined') {
      this.measureTabsFillUnlessResizing();
      return;
    }
    this.measureScheduled = true;
    requestAnimationFrame((): void => {
      this.measureScheduled = false;
      this.measureTabsFillUnlessResizing();
    });
  }

  /**
   * Measures now, unless an interactive resize is in progress — then the measurement is deferred to
   * the gesture's release (see the constructor's settling effect).
   */
  private measureTabsFillUnlessResizing(): void {
    if (this.geometry.resizing()) {
      this.measureDeferred = true;
      return;
    }
    this.measureTabsFill();
  }

  /**
   * Measures whether the tabs should fill the strip and updates the flag that flips them from
   * content-sized to filling (and gates the end-corner merge). The last tab's end position is read
   * with the tabs forced back to their content size (via the `data-measuring` attribute) so the result
   * does not depend on whether they are currently filling — otherwise a filled strip would always
   * re-measure as full and never relax back. The attribute is set and cleared within this synchronous
   * pass, so it never paints. Only tool stacks qualify; a document well's strip ends with its picker
   * controls, so its last tab never meets the edge.
   */
  private measureTabsFill(): void {
    const strip: HTMLElement | undefined = this.tabstrip()?.nativeElement;
    if (strip === undefined || this.isDocuments()) {
      this.naturalTabsExtent = null;
      this.tabsFillSignal.set(false);
      this.reportMinimum(0);
      return;
    }

    const tabs: NodeListOf<HTMLElement> = strip.querySelectorAll<HTMLElement>('.dock-tab');
    const last: HTMLElement | null = tabs.item(tabs.length - 1);
    if (last === null) {
      this.naturalTabsExtent = null;
      this.tabsFillSignal.set(false);
      this.reportMinimum(0);
      return;
    }

    strip.setAttribute('data-measuring', '');
    const stripBox: DOMRect = strip.getBoundingClientRect();
    const lastTabRight: number = last.getBoundingClientRect().right;
    strip.removeAttribute('data-measuring');

    // 🔥 A strip with no width has no layout — its view is a background tab, hidden with
    // `display: none` — and measures nothing: no space left against no width reads as "the tabs
    // reach the end", so the strip flipped to fill, and that is what painted, stretched, for the
    // frame before the re-measure when the tab came back. Keep what was measured while it was shown;
    // the strip's resize observer measures again once it has a width.
    if (stripBox.width === 0) {
      return;
    }

    // Fill once the content-sized tabs come within the threshold of the strip's end edge (or already
    // overflow it, in which case they shrink to fit and reach the end anyway). The reach is kept, so a
    // drag can decide the fill without measuring again.
    this.naturalTabsExtent = lastTabRight - stripBox.left;
    this.applyTabsFill(stripBox.width);
    this.reportMinimum(this.naturalTabsExtent);
  }

  /**
   * Reports this group's own chrome to the dock's minimums (#1064): how wide its tabs and its title
   * bar are at their natural size — the full title, not the ellipsis a narrow group shows — and how
   * tall everything is but the panel's content. Read during the measurement pass, so it adds no layout
   * of its own beyond the few reads here.
   * @param tabs The tabs' natural width, or zero for a document well (its tabs scroll).
   */
  private reportMinimum(tabs: number): void {
    const host: HTMLElement = this.hostElement.nativeElement;
    const body: HTMLElement | null = host.querySelector<HTMLElement>('.dock-tab-group__body');
    const title: HTMLElement | null = host.querySelector<HTMLElement>('.dock-tab-group__title');
    let titleWidth: number = 0;
    if (title !== null) {
      const text: HTMLElement | null = title.querySelector<HTMLElement>(
        '.dock-tab-group__title-text',
      );
      const buttons: HTMLElement | null = title.querySelector<HTMLElement>(
        '.dock-tab-group__title-buttons',
      );
      const style: CSSStyleDeclaration = getComputedStyle(title);
      // The title text stretches to fill the bar, so its own box says nothing about the title: the
      // width of the glyphs themselves, read through a range, is what the bar must keep room for.
      let textWidth: number = 0;
      if (text !== null) {
        const range: Range = document.createRange();
        range.selectNodeContents(text);
        // jsdom's ranges measure nothing; a real one always can.
        textWidth =
          typeof range.getBoundingClientRect === 'function'
            ? range.getBoundingClientRect().width
            : 0;
      }
      titleWidth =
        textWidth +
        (buttons?.getBoundingClientRect().width ?? 0) +
        pixels(style.paddingInlineStart) +
        pixels(style.paddingInlineEnd) +
        pixels(style.borderInlineStartWidth) +
        pixels(style.borderInlineEndWidth) +
        pixels(style.columnGap);
    }
    const chrome: number =
      body === null ? 0 : host.getBoundingClientRect().height - body.clientHeight;
    this.minimums.report(this.stack().id, {
      tabs: Math.ceil(tabs),
      title: Math.ceil(titleWidth),
      chrome: Math.max(0, Math.ceil(chrome)),
    });
  }

  /**
   * Gets the panel the title bar's close button closes, or undefined when it shows none.
   */
  protected readonly closable: Signal<DockPanel | undefined> = computed(
    (): DockPanel | undefined =>
      this.shows('close') && this.activePanel()?.closable !== false
        ? this.activePanel()
        : undefined,
  );

  /**
   * Determines whether the title bar shows a button.
   * @param button The button.
   * @returns Returns true when it does.
   */
  protected shows(button: DockButton): boolean {
    return this.stack().locked !== true && this.buttons.includes(button);
  }

  /**
   * Focuses this panel so it becomes the accented one. Fired on any press within the group.
   */
  protected focusPanel(): void {
    this.dockFocus.focus(this.stack().id);
  }

  /**
   * Determines whether a dragged tab may enter this group's tab strip, enforcing that a strip only
   * ever holds panels of its own role — documents into document wells, tools into tool stacks. This
   * is literal tab-strip membership, distinct from the compass's occupy rule: a tool taking over an
   * empty centre well replaces the well (a compass drop through {@link DockDrag}), it never becomes a
   * tab in a documents-only strip, so that case must not enter here. Nor does a tab the group has no room
   * for, or that may not be on the group's side, and no tab enters or leaves a locked group (#1689).
   * @param drag The tab being dragged, whose data is the panel identifier.
   * @returns Returns true when the tab may drop here; otherwise, false.
   */
  protected readonly canEnter: (drag: CdkDrag<string>) => boolean = (
    drag: CdkDrag<string>,
  ): boolean => {
    const panel: DockPanel | undefined = this.registry.get(drag.data);
    const source: StackNode | null = findStackOfPanel(this.dockState.layout(), drag.data);
    if (
      source?.id !== this.stack().id &&
      (source?.locked === true || this.stack().locked === true)
    ) {
      return false;
    }
    return (
      panel?.role === this.stack().role &&
      this.room.admits(
        layoutAfterDrop(this.dockState.layout(), panel.id, panel.role, {
          kind: 'tab',
          stackId: this.stack().id,
        }),
        [panel.id],
      )
    );
  };

  /**
   * Commits a tab drop, reordering within this group or moving the tab in from another group. The drop's
   * indices count the tabs shown; the group also holds the places of panels that aren't.
   * @param event The CDK drop event.
   */
  protected onDrop(event: CdkDragDrop<StackNode>): void {
    const panelId: string = event.item.data as string;
    const held: readonly string[] = this.stack().panels;
    const displaced: string | undefined = this.panels()[event.currentIndex]?.id;
    if (event.previousContainer === event.container) {
      this.log.debug(
        'DockTabGroup',
        `Reordered tab '${panelId}' within stack '${this.stack().id}'`,
      );
      this.dockState.reorderTab(
        this.stack().id,
        held.indexOf(panelId),
        displaced === undefined ? -1 : held.indexOf(displaced),
      );
    } else {
      this.log.info('DockTabGroup', `Moved tab '${panelId}' into stack '${this.stack().id}'`);
      this.dockState.movePanel(
        panelId,
        this.stack().id,
        displaced === undefined ? held.length : held.indexOf(displaced),
      );
    }
  }

  /**
   * Activates the panel with the given identifier.
   * @param panelId The identifier of the panel to activate.
   */
  protected activate(panelId: string): void {
    this.dockState.setActive(this.stack().id, panelId);
  }

  /**
   * Closes the panel with the given identifier, removing it from the layout.
   * @param panelId The identifier of the panel to close.
   */
  protected close(panelId: string): void {
    void this.dockState.requestClose(panelId);
  }

  /**
   * Closes every document in the well, in tab order, prompting for each one with unsaved changes. A
   * cancelled prompt stops the run and leaves the remaining documents open.
   */
  protected closeAll(): void {
    void this.dockState.requestCloseAll(this.panels().map((panel: DockPanel): string => panel.id));
  }

  /**
   * Floats the active panel out of the layout into a window.
   */
  protected requestFloat(): void {
    const active: string | undefined = this.activePanel()?.id;
    if (active !== undefined) {
      const rect: Rect = this.geometry.rectOf(this.stack().id) ?? FALLBACK_FLOAT_RECT;
      this.floating.float(active, rect);
    }
  }

  /**
   * Gets a value indicating whether the active panel can pop out into its own OS window (the view
   * provides a pop-out handler). The button renders on every tool group either way, so the chrome
   * stays consistent; it is disabled in views without pop-out support.
   */
  protected readonly canPopOutActive: Signal<boolean> = computed(
    (): boolean => this.activePanel() !== undefined && this.popouts.canPopOut(),
  );

  /**
   * Gets the entries of the title bar's Undock menu (#1816): Float and the window actions this dock
   * shows, the window actions disabled where the view cannot open windows.
   */
  protected readonly undockItems: Signal<readonly MenuItem[]> = computed((): readonly MenuItem[] =>
    dockTitleMenuItems({
      shows: (button: DockButton): boolean => this.shows(button),
      canPopOut: this.canPopOutActive(),
      canPopOutGroup: this.canPopOutGroup(),
    }),
  );

  /**
   * Carries out an entry chosen from the Undock menu.
   * @param action The identifier of the chosen entry.
   */
  protected onUndock(action: string): void {
    switch (action as DockTitleMenuAction) {
      case 'float':
        this.requestFloat();
        return;
      case 'pop-out':
        this.popOutActive();
        return;
      case 'pop-out-group':
        this.popOutGroup();
        return;
    }
  }

  /**
   * Pops the active panel out into its own OS window through its registered handler.
   */
  protected popOutActive(): void {
    const active: string | undefined = this.activePanel()?.id;
    if (active !== undefined) {
      this.popouts.popOut(active);
    }
  }

  /**
   * Gets a value indicating whether the whole group can pop out into its own OS window (the view
   * provides a group pop-out handler, and the group shows a panel to move).
   */
  protected readonly canPopOutGroup: Signal<boolean> = computed(
    (): boolean => this.panels().length > 0 && this.popouts.canPopOutGroup(),
  );

  /**
   * Pops the whole group out into its own OS window through its registered handler, every panel it
   * shows moving together (#1815).
   */
  protected popOutGroup(): void {
    this.popouts.popOutGroup(this.stack().id);
  }

  /**
   * Auto-hides the stack, shelving it to the edge of its slot it is already hugging. That edge is
   * handed over so the collapsed strip keeps it even if the tree is rearranged around it later.
   */
  protected requestPin(): void {
    this.autoHide.pin(this.stack().id, this.side());
  }

  /**
   * Starts a compass dock for the active panel from the title bar.
   * @param event The originating mouse event.
   */
  protected startDrag(event: MouseEvent): void {
    const active: string | undefined = this.activePanel()?.id;
    if (active !== undefined && this.stack().locked !== true) {
      this.dockDrag.begin(active, event);
    }
  }

  /**
   * Starts a compass dock for the whole group from the tab rail, so the stack docks with every tab
   * it holds — the counterpart to the title bar, which moves the active panel alone. Only presses on
   * the rail itself qualify: a press that lands on a tab is that tab's own CDK drag (reorder within
   * the strip, or move between strips), and a press on the well's trailing controls belongs to them.
   * @param event The originating mouse event.
   */
  protected startGroupDrag(event: MouseEvent): void {
    if (event.target !== event.currentTarget) {
      return;
    }
    this.dockDrag.beginGroup(this.stack().id, event);
  }
}

/**
 * Reads a computed CSS length as pixels, zero when it is not one.
 * @param value The computed value.
 * @returns Returns the pixels.
 */
function pixels(value: string): number {
  const parsed: number = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
