import {
  ApplicationRef,
  ComponentRef,
  createComponent,
  effect,
  EffectRef,
  EnvironmentInjector,
  inject,
  Injector,
  OnDestroy,
  Service,
  untracked,
} from '@angular/core';
import {
  AuxiliaryWindow,
  AuxiliaryWindows,
  AuxiliaryWindowPosition,
} from '@shared/angular/services/auxiliary-windows/auxiliary-windows';
import {
  POPOUT_DOCK_CONFIG,
  PopoutDockHost,
} from '@shared/angular/components/popout-dock-host/popout-dock-host';
import { DockDrag, DragSubject, GhostShape } from '@shared/angular/services/dock-layout/dock-drag';
import { DockTarget } from '@shared/angular/services/dock-layout/dock-legality';
import { DockFloating } from '@shared/angular/services/dock-layout/dock-floating';
import {
  DockNode,
  isStackNode,
  StackNode,
  StackRole,
} from '@shared/angular/services/dock-layout/dock-node';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { DockPanelAvailability } from '@shared/angular/services/dock-layout/dock-panel-availability';
import { DockPanelRegistry } from '@shared/angular/services/dock-layout/dock-panel-registry';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { DockTabContext } from '@shared/angular/services/dock-layout/dock-tab-context';
import {
  collectPanelIds,
  findDocumentWell,
  findNode,
  findPrimaryStack,
  findStackOfPanel,
  firstStackOfRole,
  Neighbour,
  neighbourOf,
} from '@shared/angular/services/dock-layout/dock-tree';
import { EditingChords } from '@shared/angular/services/editing-chords/editing-chords';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { PopoutPanels } from '@shared/angular/services/dock-layout/popout-panels';
import { WindowControls } from '@shared/angular/components/window-controls/window-controls';

/**
 * The dock position a panel left in the MAIN window, so docking back restores it: the stack it was
 * in, its tab index there, and the node that stack sat beside — where the panel goes back to when its
 * stack has gone, as it has once every panel in it left (#1815), and the panels before and after it
 * in that stack — which keep their order among panels that leave it at different times, as an index
 * alone does not (#1816). Null when the panel was not in the layout when popped.
 */
type PanelOrigin = {
  readonly stackId: string;
  readonly index: number;
  readonly beside: Neighbour | null;
  readonly before: readonly string[];
  readonly after: readonly string[];
} | null;

/**
 * One pop-out window's bookkeeping: the auxiliary window, the dock hosted inside it, and the panels
 * currently living there.
 */
interface PopoutWindow {
  /**
   * Gets the auxiliary window hosting the dock.
   */
  readonly window: AuxiliaryWindow;

  /**
   * Gets the auxiliary window's document, drops from its dock are measured against.
   */
  readonly document: Document;

  /**
   * Gets the dock host component rendered into the window.
   */
  readonly host: ComponentRef<PopoutDockHost>;

  /**
   * Gets the window dock's layout state.
   */
  readonly state: DockState;

  /**
   * Gets the window dock's floating layer.
   */
  readonly floating: DockFloating;

  /**
   * Gets the window dock's reveal helper.
   */
  readonly reveal: DockReveal;

  /**
   * Gets the window dock's drag, which shows other windows' drags over it (#1817).
   */
  readonly drag: DockDrag;

  /**
   * Gets the watcher reconciling the window's panel membership (a panel closed inside the window
   * leaves the popped set; an emptied window closes).
   */
  watcher: EffectRef | null;

  /**
   * Gets the function that deregisters the window dock's outside-drop handler, which holds this
   * record and so the whole window's dock until it runs.
   */
  releaseDrop: (() => void) | null;

  /**
   * Gets the identifiers of the panels this window currently owns.
   */
  tracked: ReadonlySet<string>;
}

/**
 * What popping a group out moves: the panels it shows, in their order, and the one in front.
 */
interface GroupToMove {
  /**
   * Gets the identifiers of the panels that move, in tab order.
   */
  readonly panels: readonly string[];

  /**
   * Gets the identifier of the panel shown in front.
   */
  readonly active: string;
}

/**
 * A Studio window a drag from another window can drop into (#1817): its dock's drag, and the window
 * itself, whose coordinates the pointer is converted into.
 */
interface DropWindow {
  /**
   * Gets the window dock's drag.
   */
  readonly drag: DockDrag;

  /**
   * Gets the window.
   */
  readonly view: Window;
}

/**
 * Converts a screen point into a window's own coordinates. Studio's windows have no frame of their
 * own (the page fills the window on every platform), so the point's offset from the window's corner,
 * scaled from the window's outer size to its inner size, is the point in the window: the scale takes
 * out the Interface Zoom, whichever units the platform reports screen positions in.
 * @param view The window.
 * @param screenX The point's screen x coordinate.
 * @param screenY The point's screen y coordinate.
 * @returns Returns the point in the window's coordinates.
 */
export function clientPointIn(
  view: Window,
  screenX: number,
  screenY: number,
): { readonly x: number; readonly y: number } {
  const scaleX: number = view.outerWidth > 0 ? view.innerWidth / view.outerWidth : 1;
  const scaleY: number = view.outerHeight > 0 ? view.innerHeight / view.outerHeight : 1;
  return { x: (screenX - view.screenX) * scaleX, y: (screenY - view.screenY) * scaleY };
}

/**
 * Determines whether a mouse event's point lies outside a window's viewport.
 * @param view The window.
 * @param event The mouse event, in that window's coordinates.
 * @returns Returns true when it does.
 */
function isOutsideWindow(view: Window, event: MouseEvent): boolean {
  return (
    event.clientX < 0 ||
    event.clientY < 0 ||
    event.clientX > view.innerWidth ||
    event.clientY > view.innerHeight
  );
}

/**
 * Determines whether a screen point lies within the main window's frame.
 * @param screenX The point's screen x coordinate.
 * @param screenY The point's screen y coordinate.
 * @returns Returns true when it does.
 */
function isOverMain(screenX: number, screenY: number): boolean {
  return (
    screenX >= window.screenX &&
    screenX <= window.screenX + window.outerWidth &&
    screenY >= window.screenY &&
    screenY <= window.screenY + window.outerHeight
  );
}

/**
 * Where the panels of a group that has gone from the main dock have come back to.
 */
interface ReturnedGroup {
  /**
   * Gets the identifier of the stack they are in now.
   */
  readonly stackId: string;

  /**
   * Gets where each was in the group it left, by panel identifier.
   */
  readonly origins: Map<string, NonNullable<PanelOrigin>>;
}

/**
 * The offset, in pixels, from the tear-out drop point to the new window's top-left, so the window
 * materialises with its title bar under the cursor rather than exactly at it.
 */
const TEAR_OFFSET: { readonly x: number; readonly y: number } = { x: 60, y: 20 };

/**
 * The pop-out coordinator: moves ANY dock panel into its own OS window and back. It registers as
 * the {@link PopoutPanels} handler; a popped panel is hosted through an auxiliary window titled
 * after the workspace, where a REAL dock container ({@link PopoutDockHost}) renders into the child
 * document with this view's injector as its parent. The panel therefore keeps its real services —
 * diagnostics, logs, debug state, the terminal sessions, the agent conversation — and the window
 * offers the same dock experience as the main one: panels tab together, split, float, and collapse
 * with the shared machinery.
 *
 * Windows and the dock cooperate on gestures: a tool tab dragged beyond the main window's edge
 * tears out into a new window at the drop point; one dropped onto an open pop-out window joins its
 * dock; one dragged out of a pop-out window returns to the main dock (over the main window),
 * moves to another pop-out (over one), or tears out into a new window (over neither). While such a
 * drag is over another Studio window, that window shows its compass, edge guides and drop preview,
 * and a drop on one of them lands the panel there (#1817). Closing a
 * window returns every panel it hosts to the main-dock position it left; closing a panel inside a
 * window closes it exactly as the main dock would. Provided per view alongside the dock services,
 * and instantiated eagerly so the dock chrome offers pop-out from the first render.
 */
@Service()
export class PanelPopout implements OnDestroy {
  /**
   * Holds the auxiliary-window opener.
   */
  private readonly aux: AuxiliaryWindows = inject(AuxiliaryWindows);

  /**
   * Holds the pop-out seam this coordinator registers with.
   */
  private readonly popouts: PopoutPanels = inject(PopoutPanels);

  /**
   * Holds the main dock's drag, whose outside drops this coordinator takes.
   */
  private readonly dockDrag: DockDrag = inject(DockDrag);

  /**
   * Holds the main dock's layout state, panels are removed from and restored to.
   */
  private readonly dockState: DockState = inject(DockState);

  /**
   * Holds the main dock's reveal helper, used to surface a panel after it docks back.
   */
  private readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Holds the registry panel descriptors are resolved through.
   */
  private readonly registry: DockPanelRegistry = inject(DockPanelRegistry);

  /**
   * Holds which panels can be shown: a group pops out with the panels it shows, and leaves the places
   * of those it does not.
   */
  private readonly availability: DockPanelAvailability = inject(DockPanelAvailability);

  /**
   * Holds the owning tab's context, whose root names the pop-out windows and whose tab id scopes
   * their keyboard accelerators.
   */
  private readonly context: DockTabContext = inject(DockTabContext);

  /**
   * Holds the keyboard accelerator router pop-out windows forward their key presses to.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the editing chords the application menu cannot carry, which serve the focused text box in
   * this window exactly as they do in the main one.
   */
  private readonly editingChords: EditingChords = inject(EditingChords);

  /**
   * Holds this view's injector, the parent of every pop-out dock's injector, so popped panels
   * resolve the view's own service instances.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the environment injector popped dock hosts are created with.
   */
  private readonly environmentInjector: EnvironmentInjector = inject(EnvironmentInjector);

  /**
   * Holds the application, whose change detection popped views attach to.
   */
  private readonly applicationRef: ApplicationRef = inject(ApplicationRef);

  /**
   * Holds the open pop-out windows, oldest first.
   */
  private readonly windows: PopoutWindow[] = [];

  /**
   * Holds each popped panel's main-dock origin, keyed by panel identifier, surviving moves between
   * windows so the panel always returns to where it originally left.
   */
  private readonly origins: Map<string, PanelOrigin> = new Map<string, PanelOrigin>();

  /**
   * Holds where the panels of each group that has gone from the main dock have come back to, keyed by
   * the gone group's identifier, so the rest of its panels join them however they come back.
   */
  private readonly returned: Map<string, ReturnedGroup> = new Map<string, ReturnedGroup>();

  /**
   * Holds the window showing another window's drag, or null when none is (#1817).
   */
  private hovered: DropWindow | null = null;

  /**
   * Holds the registration disposers.
   */
  private readonly unregister: (() => void)[] = [];

  /**
   * Holds a value indicating whether the owning view is being destroyed, so window-closed
   * notifications arriving during teardown no longer touch the dying dock.
   */
  private destroyed: boolean = false;

  /**
   * Initializes a new instance of the {@link PanelPopout} class, registering as the pop-out
   * handler for every panel and as the main dock drag's outside-drop handler.
   */
  public constructor() {
    this.unregister.push(
      this.popouts.register((panelId: string): void => this.popOut(panelId)),
      this.popouts.registerGroup((stackId: string): void => this.popOutGroup(stackId)),
      this.dockDrag.registerExternalDrop((panel: DockPanel, event: MouseEvent): boolean =>
        this.handleMainDrop(panel, event),
      ),
      this.dockDrag.registerExternalGroupDrop((stackId: string, event: MouseEvent): boolean =>
        this.handleMainGroupDrop(stackId, event),
      ),
      this.dockDrag.registerExternalHover(
        (
          subject: DragSubject | null,
          screenX: number,
          screenY: number,
          ghost: GhostShape | null,
        ): void => this.handleHover(null, subject, screenX, screenY, ghost),
      ),
    );
  }

  /**
   * Pops a panel out of the main dock into its own OS window. When it is already popped out, its
   * window is focused and the panel revealed there instead.
   * @param panelId The panel identifier.
   * @param at The screen position to open the window at, or undefined for the persisted bounds.
   */
  public popOut(panelId: string, at?: AuxiliaryWindowPosition): void {
    const existing: PopoutWindow | undefined = this.windowOf(panelId);
    if (existing !== undefined) {
      existing.window.focus();
      existing.reveal.reveal(panelId);
      return;
    }
    if (this.registry.get(panelId) === undefined || this.dockState.isMain(panelId)) {
      return;
    }
    const origin: PanelOrigin = this.originOf(panelId);
    const popout: PopoutWindow | null = this.openWindow([panelId], panelId, at);
    if (popout === null) {
      return;
    }
    this.origins.set(panelId, origin);
    this.dockState.removeFromLayout(panelId);
    this.trackPanel(popout, panelId);
  }

  /**
   * Pops a whole tool group out of the main dock into its own OS window (#1815): every panel it
   * shows moves together, tabbed in the same order with the same one in front, and each remembers its
   * own tab in the group so closing the window brings the group back as it was. Panels the group
   * holds the places of but does not show stay behind, keeping the group's place in the layout. A
   * group that shows nothing, a locked group, and a document well are ignored.
   * @param stackId The identifier of the group's stack.
   * @param at The screen position to open the window at, or undefined for the persisted bounds.
   */
  public popOutGroup(stackId: string, at?: AuxiliaryWindowPosition): void {
    const group: GroupToMove | null = this.groupToMove(this.dockState.layout(), stackId);
    if (group === null) {
      return;
    }
    // Read every panel's place before any of them leaves, so each keeps its own tab index.
    const origins: readonly [string, PanelOrigin][] = group.panels.map(
      (id: string): [string, PanelOrigin] => [id, this.originOf(id)],
    );
    const popout: PopoutWindow | null = this.openWindow(group.panels, group.active, at);
    if (popout === null) {
      return;
    }
    for (const [panelId, origin] of origins) {
      this.origins.set(panelId, origin);
      this.dockState.removeFromLayout(panelId);
      this.trackPanel(popout, panelId);
    }
  }

  /**
   * Moves a panel out of a pop-out window into a new window of its own (#1816). It keeps the place it
   * originally left in the main dock, so closing either window still sends it home.
   * @param source The window the panel is in.
   * @param panelId The panel identifier.
   */
  private popOutOfWindow(source: PopoutWindow, panelId: string): void {
    if (findStackOfPanel(source.state.layout(), panelId) === null) {
      return;
    }
    const created: PopoutWindow | null = this.openWindow([panelId], panelId);
    if (created === null) {
      return;
    }
    source.state.removeFromLayout(panelId);
    this.trackPanel(created, panelId);
  }

  /**
   * Moves a whole group out of a pop-out window into a new window of its own (#1816), every panel it
   * shows moving together. Each keeps the place it originally left in the main dock.
   * @param source The window the group is in.
   * @param stackId The identifier of the group's stack.
   * @param at The screen position to open the window at, or undefined for the persisted bounds.
   */
  private popOutGroupOfWindow(
    source: PopoutWindow,
    stackId: string,
    at?: AuxiliaryWindowPosition,
  ): void {
    const group: GroupToMove | null = this.groupToMove(source.state.layout(), stackId);
    if (group === null) {
      return;
    }
    const created: PopoutWindow | null = this.openWindow(group.panels, group.active, at);
    if (created === null) {
      return;
    }
    for (const panelId of group.panels) {
      source.state.removeFromLayout(panelId);
      this.trackPanel(created, panelId);
    }
  }

  /**
   * Works out what popping a group out would move: the panels it shows, in order, and the one in
   * front. Panels it holds the places of but does not show are left out.
   * @param layout The layout the group is in.
   * @param stackId The identifier of the group's stack.
   * @returns Returns what would move, or null when the group is missing, shows nothing, is locked, or
   * is not a tool group.
   */
  private groupToMove(layout: DockNode, stackId: string): GroupToMove | null {
    const node: DockNode | null = findNode(layout, stackId);
    if (node === null || !isStackNode(node) || node.role !== 'tool' || node.locked === true) {
      return null;
    }
    const panels: readonly string[] = node.panels.filter(
      (id: string): boolean =>
        this.availability.isAvailable(id) && this.registry.get(id) !== undefined,
    );
    if (panels.length === 0) {
      return null;
    }
    return {
      panels,
      active: panels.find((id: string): boolean => id === node.active) ?? panels[0],
    };
  }

  /**
   * Opens a pop-out window hosting a dock seeded with the given panels, tabbed together. The window
   * is titled after the workspace (or repository) that owns this view.
   * @param panelIds The identifiers of the panels the dock starts with.
   * @param active The identifier of the panel shown in front.
   * @param at The screen position to open the window at, or undefined for the persisted bounds.
   * @returns Returns the window, or null when it could not be opened.
   */
  private openWindow(
    panelIds: readonly string[],
    active: string,
    at?: AuxiliaryWindowPosition,
  ): PopoutWindow | null {
    const root: string | null = this.context.root();
    // The display name carries the workspace name and branch; the path basename is only a fallback.
    const title: string =
      this.context.displayName() ??
      (root === null ? 'ONIXLabs Studio' : (root.split(/[\\/]/).pop() ?? root));
    const window: AuxiliaryWindow | null = this.aux.open(title, at);
    if (window === null) {
      return null;
    }
    const document: Document = window.contentHost.ownerDocument;

    // The dock host provides the window's own dock services (state, geometry, drag, …) as
    // component providers; the config below reaches them through a plain value injector, and the
    // parent chain continues into this view's injector for everything else.
    const host: ComponentRef<PopoutDockHost> = createComponent(PopoutDockHost, {
      environmentInjector: this.environmentInjector,
      elementInjector: Injector.create({
        providers: [{ provide: POPOUT_DOCK_CONFIG, useValue: { document, panelIds, active } }],
        parent: this.injector,
      }),
      hostElement: window.contentHost.appendChild(document.createElement('div')),
    });
    this.applicationRef.attachView(host.hostView);

    // The window's controls, at the title bar's trailing end (drawn on Linux only; the component
    // renders nothing elsewhere). Created under the dock host's injector so they resolve the window's
    // own document — which is how they know which window they act on — and its CDK layer, so their
    // tooltips open in this window. They live exactly as long as the dock host.
    const controls: ComponentRef<WindowControls> = createComponent(WindowControls, {
      environmentInjector: this.environmentInjector,
      elementInjector: host.injector,
      hostElement: window.titlebar.appendChild(document.createElement('app-window-controls')),
    });
    this.applicationRef.attachView(controls.hostView);
    host.onDestroy((): void => {
      this.applicationRef.detachView(controls.hostView);
      controls.destroy();
    });

    const popout: PopoutWindow = {
      window,
      document,
      host,
      state: host.injector.get(DockState),
      floating: host.injector.get(DockFloating),
      reveal: host.injector.get(DockReveal),
      drag: host.injector.get(DockDrag),
      watcher: null,
      releaseDrop: null,
      tracked: new Set<string>(),
    };
    this.windows.push(popout);
    window.onClosed((): void => this.handleWindowClosed(popout));

    // Keyboard accelerators enter through one listener per window — the shell's for the main
    // window (Root.onWindowKeydown), and this one for the pop-out. It dispatches with the OWNING
    // view's scope, so chords act on this view even while another tab is active in the main
    // window. Bubble phase, like the shell's: an embedded editor or terminal consumes the keys it
    // owns before they reach the router. The listener dies with the window's document.
    document.defaultView?.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (
        this.editingChords.handleSelectAll(event) ||
        this.keybindings.dispatch(event, this.context.tabId())
      ) {
        event.preventDefault();
      }
    });

    // The window's title bars offer the same window actions as the main one's (#1816): a panel or a
    // group moves out of this window into another new one.
    const windowPopouts: PopoutPanels = host.injector.get(PopoutPanels);
    windowPopouts.register((panelId: string): void => this.popOutOfWindow(popout, panelId));
    windowPopouts.registerGroup((stackId: string): void =>
      this.popOutGroupOfWindow(popout, stackId),
    );

    // The window's dock takes over outside drops released from ITS drags, so panels move between
    // windows and back to the main dock by the same gesture, and hears where those drags are while
    // they are outside it, so the window under the pointer shows where they would land (#1817).
    const releaseDrop: () => void = popout.drag.registerExternalDrop(
      (panel: DockPanel, event: MouseEvent): boolean => this.handleWindowDrop(popout, panel, event),
    );
    const releaseGroupDrop: () => void = popout.drag.registerExternalGroupDrop(
      (stackId: string, event: MouseEvent): boolean =>
        this.handleWindowGroupDrop(popout, stackId, event),
    );
    const releaseHover: () => void = popout.drag.registerExternalHover(
      (
        subject: DragSubject | null,
        screenX: number,
        screenY: number,
        ghost: GhostShape | null,
      ): void => this.handleHover(popout, subject, screenX, screenY, ghost),
    );
    popout.releaseDrop = (): void => {
      releaseDrop();
      releaseGroupDrop();
      releaseHover();
    };

    // Reconcile membership as the window's dock changes: a panel closed there leaves the popped
    // set entirely (exactly as a close in the main dock would), and a window with nothing left —
    // docked or floating — closes itself.
    popout.watcher = effect(
      (): void => {
        const ids: Set<string> = new Set<string>(collectPanelIds(popout.state.layout()));
        for (const float of popout.floating.floats()) {
          ids.add(float.panelId);
        }
        untracked((): void => this.reconcile(popout, ids));
      },
      { injector: this.injector },
    );
    return popout;
  }

  /**
   * Detaches a window from the dock's changes and its drops, on any of the ways it goes away.
   * @param popout The window.
   */
  private stopWatching(popout: PopoutWindow): void {
    popout.watcher?.destroy();
    popout.watcher = null;
    popout.releaseDrop?.();
    popout.releaseDrop = null;
  }

  /**
   * Records a panel as living in the given window, so reveals focus it there.
   * @param popout The hosting window.
   * @param panelId The panel identifier.
   */
  private trackPanel(popout: PopoutWindow, panelId: string): void {
    popout.tracked = new Set<string>([...popout.tracked, panelId]);
    this.popouts.markPopped(panelId, (): void => {
      popout.window.focus();
      popout.reveal.reveal(panelId);
    });
  }

  /**
   * Hears where a drag is while it is outside the window it started in (#1817), and has the Studio
   * window under the pointer show where the panel or group would land there, and its ghost, converting
   * the pointer into that window's own coordinates. The window that showed it before stops once the
   * pointer leaves it.
   * @param source The pop-out window the drag started in, or null for the main window.
   * @param subject What is dragged, or null once the drag is no longer outside its window.
   * @param screenX The pointer's screen x coordinate.
   * @param screenY The pointer's screen y coordinate.
   * @param ghost The ghost the drag draws, or null for none.
   */
  private handleHover(
    source: PopoutWindow | null,
    subject: DragSubject | null,
    screenX: number,
    screenY: number,
    ghost: GhostShape | null,
  ): void {
    const target: DropWindow | null =
      subject === null ? null : this.dropWindowAt(source, screenX, screenY);
    if (this.hovered !== null && this.hovered.drag !== target?.drag) {
      this.hovered.drag.endForeign();
      this.hovered = null;
    }
    if (subject === null || target === null) {
      return;
    }
    const point: { readonly x: number; readonly y: number } = clientPointIn(
      target.view,
      screenX,
      screenY,
    );
    target.drag.hoverForeign(subject, point.x, point.y, ghost);
    this.hovered = target;
  }

  /**
   * Finds the Studio window under a screen point that a drag from another window can drop into: the
   * newest pop-out window there, or else the main window for a drag from a pop-out window.
   * @param source The pop-out window the drag started in, or null for the main window.
   * @param screenX The point's screen x coordinate.
   * @param screenY The point's screen y coordinate.
   * @returns Returns the window, or null when the point is over none but the drag's own.
   */
  private dropWindowAt(
    source: PopoutWindow | null,
    screenX: number,
    screenY: number,
  ): DropWindow | null {
    const popout: PopoutWindow | null = this.windowAt(screenX, screenY);
    if (popout !== null) {
      const view: Window | null = popout.document.defaultView;
      return popout === source || view === null ? null : { drag: popout.drag, view };
    }
    return source !== null && isOverMain(screenX, screenY)
      ? { drag: this.dockDrag, view: window }
      : null;
  }

  /**
   * Stops a window showing another window's drag, taking the target the drag was over there.
   * @param drag The window dock's drag.
   * @returns Returns the target, or null when the pointer was over none there.
   */
  private takeForeign(drag: DockDrag): DockTarget | null {
    if (this.hovered?.drag === drag) {
      this.hovered = null;
    }
    return drag.endForeign();
  }

  /**
   * Moves a panel, already out of where it was, into a pop-out window: onto the target the window
   * showed when there was one (#1817), or else tabbed into its first group.
   * @param target The window.
   * @param panel The panel.
   * @param landing The target the window showed, or null.
   */
  private dropIntoWindow(target: PopoutWindow, panel: DockPanel, landing: DockTarget | null): void {
    if (landing === null) {
      this.addToWindow(target, panel.id);
      return;
    }
    target.drag.applyForeign(panel, landing);
    this.trackPanel(target, panel.id);
    target.reveal.reveal(panel.id);
    target.window.focus();
  }

  /**
   * Adds a panel to an existing window's dock, tabbed into its first tool stack.
   * @param popout The hosting window.
   * @param panelId The panel identifier.
   */
  private addToWindow(popout: PopoutWindow, panelId: string): void {
    const stack: StackNode | null = firstStackOfRole(popout.state.layout(), 'tool');
    if (stack !== null) {
      popout.state.tabInto(stack.id, panelId);
    } else {
      popout.state.dockEdge(panelId, 'bottom');
    }
    this.trackPanel(popout, panelId);
    popout.reveal.reveal(panelId);
    popout.window.focus();
  }

  /**
   * Handles a drag released over none of the MAIN dock's targets: a drop onto an open pop-out
   * window lands where that window showed it would, or else joins its first group; a drop beyond the window edge tears the panel out into a new window at
   * the drop point. In-window void drops are declined (the dock floats the panel, as ever), as are
   * document panels — only tool panels pop out.
   * @param panel The dragged panel.
   * @param event The release event.
   * @returns Returns true when the drop was consumed.
   */
  private handleMainDrop(panel: DockPanel, event: MouseEvent): boolean {
    if (panel.role !== 'tool') {
      return false;
    }
    const outside: boolean =
      event.clientX < 0 ||
      event.clientY < 0 ||
      event.clientX > window.innerWidth ||
      event.clientY > window.innerHeight;
    if (!outside) {
      return false;
    }
    const target: PopoutWindow | null = this.windowAt(event.screenX, event.screenY);
    if (target !== null) {
      const landing: DockTarget | null = this.takeForeign(target.drag);
      this.origins.set(panel.id, this.originOf(panel.id));
      this.dockState.removeFromLayout(panel.id);
      this.dropIntoWindow(target, panel, landing);
      return true;
    }
    this.popOut(panel.id, {
      x: event.screenX - TEAR_OFFSET.x,
      y: event.screenY - TEAR_OFFSET.y,
    });
    return true;
  }

  /**
   * Handles a drag released over none of a POP-OUT window dock's targets: over the main window the
   * panel lands where the main dock showed it would, or else returns to the dock position it
   * originally left; over another pop-out window it lands where that window showed, or else joins
   * its first group; over neither it tears out into a new window at the drop point. Drops
   * inside the window itself are declined (its dock floats the panel).
   * @param source The window the drag came from.
   * @param panel The dragged panel.
   * @param event The release event.
   * @returns Returns true when the drop was consumed.
   */
  private handleWindowDrop(source: PopoutWindow, panel: DockPanel, event: MouseEvent): boolean {
    const view: Window | null = source.document.defaultView;
    if (view === null) {
      return false;
    }
    const outside: boolean =
      event.clientX < 0 ||
      event.clientY < 0 ||
      event.clientX > view.innerWidth ||
      event.clientY > view.innerHeight;
    if (!outside) {
      return false;
    }

    const target: PopoutWindow | null = this.windowAt(event.screenX, event.screenY);
    if (target !== null && target !== source) {
      const landing: DockTarget | null = this.takeForeign(target.drag);
      source.state.removeFromLayout(panel.id);
      this.dropIntoWindow(target, panel, landing);
      return true;
    }
    if (target === source) {
      return false;
    }

    if (isOverMain(event.screenX, event.screenY)) {
      const landing: DockTarget | null = this.takeForeign(this.dockDrag);
      source.state.removeFromLayout(panel.id);
      if (landing === null) {
        this.returnToMain(panel.id);
        return true;
      }
      // Dropped on a guide: the panel lands where the main dock showed it would, not where it left.
      this.forgetOrigin(panel.id);
      this.popouts.clear(panel.id);
      this.dockDrag.applyForeign(panel, landing);
      this.dockReveal.reveal(panel.id);
      return true;
    }

    source.state.removeFromLayout(panel.id);
    const created: PopoutWindow | null = this.openWindow([panel.id], panel.id, {
      x: event.screenX - TEAR_OFFSET.x,
      y: event.screenY - TEAR_OFFSET.y,
    });
    if (created === null) {
      // The new window could not open; fall back to returning the panel home.
      this.returnToMain(panel.id);
      return true;
    }
    this.trackPanel(created, panel.id);
    return true;
  }

  /**
   * Handles a whole group released over none of the MAIN dock's targets, as {@link handleMainDrop}
   * does a panel (#1817): onto an open pop-out window, where it lands as that window showed or else
   * joins its first group; beyond the window, out into a new window at the drop point. Drops within the
   * window are declined, and the group stays where it is.
   * @param stackId The identifier of the group's stack.
   * @param event The release event.
   * @returns Returns true when the drop was consumed.
   */
  private handleMainGroupDrop(stackId: string, event: MouseEvent): boolean {
    const group: GroupToMove | null = this.groupToMove(this.dockState.layout(), stackId);
    if (group === null || !isOutsideWindow(window, event)) {
      return false;
    }
    const target: PopoutWindow | null = this.windowAt(event.screenX, event.screenY);
    if (target === null) {
      this.popOutGroup(stackId, {
        x: event.screenX - TEAR_OFFSET.x,
        y: event.screenY - TEAR_OFFSET.y,
      });
      return true;
    }
    const landing: DockTarget | null = this.takeForeign(target.drag);
    // Read every panel's place before any of them leaves, so each keeps its own tab index.
    for (const panelId of group.panels) {
      this.origins.set(panelId, this.originOf(panelId));
    }
    for (const panelId of group.panels) {
      this.dockState.removeFromLayout(panelId);
    }
    this.dropGroupIntoWindow(target, group, landing);
    return true;
  }

  /**
   * Handles a whole group released over none of a POP-OUT window dock's targets, as
   * {@link handleWindowDrop} does a panel (#1817): over the main window it lands where the main dock
   * showed it would, or else returns to where its panels left; over another pop-out window it lands as
   * that window showed, or else joins its first group; over neither it moves out into a new window at
   * the drop point.
   * @param source The window the drag came from.
   * @param stackId The identifier of the group's stack.
   * @param event The release event.
   * @returns Returns true when the drop was consumed.
   */
  private handleWindowGroupDrop(source: PopoutWindow, stackId: string, event: MouseEvent): boolean {
    const view: Window | null = source.document.defaultView;
    const group: GroupToMove | null = this.groupToMove(source.state.layout(), stackId);
    if (view === null || group === null || !isOutsideWindow(view, event)) {
      return false;
    }
    const target: PopoutWindow | null = this.windowAt(event.screenX, event.screenY);
    if (target === source) {
      return false;
    }
    if (target !== null) {
      const landing: DockTarget | null = this.takeForeign(target.drag);
      for (const panelId of group.panels) {
        source.state.removeFromLayout(panelId);
      }
      this.dropGroupIntoWindow(target, group, landing);
      return true;
    }
    if (isOverMain(event.screenX, event.screenY)) {
      const landing: DockTarget | null = this.takeForeign(this.dockDrag);
      for (const panelId of group.panels) {
        source.state.removeFromLayout(panelId);
      }
      if (landing === null) {
        this.restorePanels(group.panels);
      } else {
        // Dropped on a guide: the group lands where the main dock showed it would.
        for (const panelId of group.panels) {
          this.forgetOrigin(panelId);
          this.popouts.clear(panelId);
        }
        this.dockDrag.applyForeignGroup(group.panels, group.active, landing);
      }
      this.dockReveal.reveal(group.active);
      return true;
    }
    this.popOutGroupOfWindow(source, stackId, {
      x: event.screenX - TEAR_OFFSET.x,
      y: event.screenY - TEAR_OFFSET.y,
    });
    return true;
  }

  /**
   * Moves a group, already out of where it was, into a pop-out window: onto the target the window
   * showed when there was one (#1817), or else tabbed into its first group.
   * @param target The window.
   * @param group The group's panels and the one in front.
   * @param landing The target the window showed, or null.
   */
  private dropGroupIntoWindow(
    target: PopoutWindow,
    group: GroupToMove,
    landing: DockTarget | null,
  ): void {
    if (landing === null) {
      for (const panelId of group.panels) {
        this.addToWindow(target, panelId);
      }
    } else {
      target.drag.applyForeignGroup(group.panels, group.active, landing);
      for (const panelId of group.panels) {
        this.trackPanel(target, panelId);
      }
    }
    target.reveal.reveal(group.active);
    target.window.focus();
  }

  /**
   * Returns a popped panel to the main dock, to the position it originally left, and reveals it.
   * @param panelId The panel identifier.
   */
  private returnToMain(panelId: string): void {
    this.returnPanel(panelId);
    this.dockReveal.reveal(panelId);
  }

  /**
   * Reconciles a window's tracked panels against its dock's current membership: panels that left
   * the window through this coordinator's own moves are simply untracked; panels that vanished
   * otherwise were closed by the user inside the window and leave the popped set. A window with
   * nothing left closes itself.
   * @param popout The window to reconcile.
   * @param current The panel identifiers currently in the window's dock (docked or floating).
   */
  private reconcile(popout: PopoutWindow, current: ReadonlySet<string>): void {
    if (this.destroyed) {
      return;
    }
    for (const panelId of popout.tracked) {
      if (current.has(panelId)) {
        continue;
      }
      // Gone from this window's dock. When it now lives in another window or back in the main
      // layout, this was one of the coordinator's own moves and its state is already up to date;
      // otherwise the user closed it inside the window, and it leaves the popped set entirely.
      const movedElsewhere: boolean =
        this.windows.some(
          (other: PopoutWindow): boolean => other !== popout && other.tracked.has(panelId),
        ) || findStackOfPanel(this.dockState.layout(), panelId) !== null;
      if (!movedElsewhere) {
        this.forgetOrigin(panelId);
        this.popouts.clear(panelId);
      }
    }
    popout.tracked = new Set<string>(current);
    if (current.size === 0 && this.windows.includes(popout)) {
      popout.window.close();
    }
  }

  /**
   * Handles a pop-out window having closed, returning every panel it still hosts to the main dock
   * and revealing the first of them.
   * @param popout The closed window.
   */
  private handleWindowClosed(popout: PopoutWindow): void {
    if (this.destroyed) {
      return;
    }
    const index: number = this.windows.indexOf(popout);
    if (index !== -1) {
      this.windows.splice(index, 1);
    }
    this.stopWatching(popout);
    const returning: readonly string[] = [...popout.tracked];
    // The panel in front in the window comes back in front, read before the window's dock goes.
    const front: string | null =
      returning.length === 0
        ? null
        : (findStackOfPanel(popout.state.layout(), returning[0])?.active ?? null);
    popout.tracked = new Set<string>();
    this.applicationRef.detachView(popout.host.hostView);
    popout.host.destroy();
    this.restorePanels(returning);
    if (returning.length > 0) {
      this.dockReveal.reveal(front !== null && returning.includes(front) ? front : returning[0]);
    }
  }

  /**
   * Returns panels to the main dock, each to the position it left (see {@link returnPanel}).
   * @param panelIds The identifiers of the panels to return, in their tab order.
   */
  private restorePanels(panelIds: readonly string[]): void {
    for (const panelId of panelIds) {
      this.returnPanel(panelId);
    }
  }

  /**
   * Returns a popped panel to the main dock, clearing its popped state. It goes to the position it
   * left; when the group it left has gone from the layout since, and another panel from that group is
   * already back, it joins that panel's group at its old place among them, rather than docking on its
   * own. So a group comes home together however its panels come back: from one window, or from
   * several (#1816).
   * @param panelId The panel identifier.
   */
  private returnPanel(panelId: string): void {
    const origin: PanelOrigin = this.origins.get(panelId) ?? null;
    this.origins.delete(panelId);
    this.popouts.clear(panelId);
    if (origin === null) {
      this.restorePanel(panelId, null);
      return;
    }
    const group: ReturnedGroup | undefined = this.returned.get(origin.stackId);
    const layout: DockNode = this.dockState.layout();
    if (
      group !== undefined &&
      findNode(layout, origin.stackId) === null &&
      findNode(layout, group.stackId) !== null
    ) {
      this.dockState.tabInto(group.stackId, panelId);
      this.placeAmong(group, panelId, origin);
    } else {
      this.restorePanel(panelId, origin);
    }
    const landed: StackNode | null = findStackOfPanel(this.dockState.layout(), panelId);
    if (landed !== null) {
      const entry: ReturnedGroup =
        group?.stackId === landed.id
          ? group
          : { stackId: landed.id, origins: new Map<string, NonNullable<PanelOrigin>>() };
      entry.origins.set(panelId, origin);
      this.returned.set(origin.stackId, entry);
    }
    this.pruneReturned(origin.stackId);
  }

  /**
   * Forgets where a panel left the main dock, when it no longer goes back there: it was closed, or
   * dropped somewhere else in the main dock.
   * @param panelId The panel identifier.
   */
  private forgetOrigin(panelId: string): void {
    const origin: PanelOrigin = this.origins.get(panelId) ?? null;
    this.origins.delete(panelId);
    if (origin !== null) {
      this.pruneReturned(origin.stackId);
    }
  }

  /**
   * Drops the record of where a gone group's panels came back to once none of its panels is still
   * to come back: there is nothing left to join it.
   * @param stackId The identifier of the group the panels left.
   */
  private pruneReturned(stackId: string): void {
    if (
      ![...this.origins.values()].some((other: PanelOrigin): boolean => other?.stackId === stackId)
    ) {
      this.returned.delete(stackId);
    }
  }

  /**
   * Moves a panel that has just rejoined its group to its old place among the panels from that group:
   * after every one that came before it, by what was before and after each when it left.
   * @param group Where the group's panels have come back to.
   * @param panelId The panel identifier.
   * @param origin Where the panel was in the group it left.
   */
  private placeAmong(
    group: ReturnedGroup,
    panelId: string,
    origin: NonNullable<PanelOrigin>,
  ): void {
    const node: DockNode | null = findNode(this.dockState.layout(), group.stackId);
    if (node === null || !isStackNode(node)) {
      return;
    }
    // A panel back before it came before it when either of them left the group.
    const precedes: (id: string) => boolean = (id: string): boolean =>
      origin.before.includes(id) || (group.origins.get(id)?.after.includes(panelId) ?? false);
    const from: number = node.panels.indexOf(panelId);
    const to: number = node.panels.filter(
      (id: string): boolean => id !== panelId && precedes(id),
    ).length;
    if (from !== -1 && from !== to) {
      this.dockState.reorderTab(group.stackId, from, to);
    }
  }

  /**
   * Finds the pop-out window currently hosting a panel.
   * @param panelId The panel identifier.
   * @returns Returns the window, or undefined when the panel is not popped.
   */
  private windowOf(panelId: string): PopoutWindow | undefined {
    return this.windows.find((popout: PopoutWindow): boolean => popout.tracked.has(panelId));
  }

  /**
   * Finds the newest pop-out window under a screen point.
   * @param screenX The point's screen x coordinate.
   * @param screenY The point's screen y coordinate.
   * @returns Returns the window, or null when the point is over none.
   */
  private windowAt(screenX: number, screenY: number): PopoutWindow | null {
    for (let index: number = this.windows.length - 1; index >= 0; index--) {
      if (this.windows[index].window.containsScreenPoint(screenX, screenY)) {
        return this.windows[index];
      }
    }
    return null;
  }

  /**
   * Captures a panel's current main-dock position, for restoring it on dock-back.
   * @param panelId The panel identifier.
   * @returns Returns the position, or null when the panel is not in the layout.
   */
  private originOf(panelId: string): PanelOrigin {
    const stack: StackNode | null = findStackOfPanel(this.dockState.layout(), panelId);
    return stack === null
      ? null
      : {
          stackId: stack.id,
          index: stack.panels.indexOf(panelId),
          beside: neighbourOf(this.dockState.layout(), stack.id),
          before: stack.panels.slice(0, stack.panels.indexOf(panelId)),
          after: stack.panels.slice(stack.panels.indexOf(panelId) + 1),
        };
  }

  /**
   * Restores a panel to the main dock, keeping its kind: to the stack and tab index it left when
   * that stack still exists and still holds panels of the same role; otherwise, for a tool, beside the
   * node its stack sat beside, on the same side (#1815), and to the bottom edge only when that node has
   * gone too. The origin stack can outlive the panel with a DIFFERENT role: a tool filling the centre
   * empties it on leaving, and the centre reverts to an empty document well under the same id. A
   * tool coming home to that well occupies it again — flipping it back to a tool slot — rather than
   * becoming a tab in it, which would give the tool a document's chrome and behaviour.
   * @param panelId The panel identifier.
   * @param origin The dock position the panel left, or null when unknown.
   */
  private restorePanel(panelId: string, origin: PanelOrigin): void {
    const tree: DockNode = this.dockState.layout();
    if (findStackOfPanel(tree, panelId) !== null) {
      return;
    }
    const role: StackRole = this.registry.get(panelId)?.role ?? 'tool';
    const found: DockNode | null = origin === null ? null : findNode(tree, origin.stackId);
    const originStack: StackNode | null = found !== null && isStackNode(found) ? found : null;
    if (
      origin !== null &&
      originStack?.role === 'document' &&
      originStack.panels.length === 0 &&
      role === 'tool'
    ) {
      this.dockState.occupyWell(origin.stackId, panelId);
      return;
    }
    if (origin !== null && originStack?.role === role) {
      this.dockState.tabInto(origin.stackId, panelId);
      const placed: DockNode | null = findNode(this.dockState.layout(), origin.stackId);
      if (placed?.kind === 'stack') {
        const from: number = placed.panels.indexOf(panelId);
        const to: number = Math.min(origin.index, placed.panels.length - 1);
        if (from !== -1 && from !== to) {
          this.dockState.reorderTab(origin.stackId, from, to);
        }
      }
    } else if (role === 'document') {
      this.restoreDocument(panelId);
    } else if (origin?.beside != null && findNode(tree, origin.beside.id) !== null) {
      this.dockState.splitStack(origin.beside.id, panelId, origin.beside.side, 'tool');
    } else {
      this.dockState.dockEdge(panelId, 'bottom');
    }
  }

  /**
   * Restores a document whose origin well is gone or no longer a well: into the layout's document
   * well, or, when a tool holds the centre and no well exists, a fresh well split beside it — never
   * an edge dock, which would make the document a tool group.
   * @param panelId The document panel identifier.
   */
  private restoreDocument(panelId: string): void {
    const tree: DockNode = this.dockState.layout();
    const well: StackNode | null = findDocumentWell(tree);
    if (well !== null) {
      this.dockState.tabInto(well.id, panelId);
      return;
    }
    const centre: StackNode | null = findPrimaryStack(tree) ?? firstStackOfRole(tree, 'tool');
    if (centre !== null) {
      this.dockState.openWellBeside(centre.id, panelId);
    }
  }

  /**
   * Closes every pop-out window and clears their panels' popped state WITHOUT restoring the panels
   * to the layout. Used when a layout preset is applied: the incoming preset defines which panels
   * exist and where, so the caller re-seeds the dock immediately after — restoring first would be
   * wasted work, and a panel absent from the preset is simply gone (as the preset dictates).
   */
  public returnAll(): void {
    for (const popout of [...this.windows]) {
      const index: number = this.windows.indexOf(popout);
      if (index !== -1) {
        this.windows.splice(index, 1);
      }
      this.stopWatching(popout);
      for (const panelId of popout.tracked) {
        this.origins.delete(panelId);
        this.popouts.clear(panelId);
      }
      popout.tracked = new Set<string>();
      this.applicationRef.detachView(popout.host.hostView);
      popout.host.destroy();
      popout.window.close();
    }
    this.returned.clear();
  }

  /**
   * Closes every pop-out window when the owning view goes away, putting their panels back in the dock
   * where they came from. The dock can outlive the view: a tab moving to another window keeps it
   * (#1587), and the view made there must find its panels in it, not marked as in windows now gone.
   */
  public ngOnDestroy(): void {
    this.destroyed = true;
    this.hovered?.drag.endForeign();
    this.hovered = null;
    for (const dispose of this.unregister) {
      dispose();
    }
    for (const popout of [...this.windows]) {
      this.stopWatching(popout);
      this.applicationRef.detachView(popout.host.hostView);
      popout.host.destroy();
      popout.window.close();
      this.restorePanels([...popout.tracked]);
      popout.tracked = new Set<string>();
    }
    this.windows.length = 0;
    this.origins.clear();
    this.returned.clear();
  }
}
