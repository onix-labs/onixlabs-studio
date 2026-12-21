import { DOCUMENT } from '@angular/common';
import { computed, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { layoutAfterDrop, layoutAfterGroupDrop } from './dock-drop';
import { DockFloating } from './dock-floating';
import { DockGeometry, DockGroupHit, hitInSnapshot } from './dock-geometry';
import {
  DockResolution,
  DockTarget,
  GuideLegality,
  guideLegality,
  Rect,
  resolveCompassTarget,
  resolveEdgeGuideTarget,
  resolveEdgeTarget,
  resolveGroupTarget,
} from './dock-legality';
import { DockFocus } from './dock-focus';
import { DockPanel } from './dock-panel';
import { DockPanelAvailability } from './dock-panel-availability';
import { DockPanelRegistry } from './dock-panel-registry';
import { DockNode, DockSide, isLocked, isStackNode, StackNode, StackRole } from './dock-node';
import { DockRoom } from './dock-room';
import { DockState } from './dock-state';
import { findNode, findStackOfPanel, firstStackOfRole, tabInto } from './dock-tree';

/**
 * Identifies a compass guide: the centre tab-into guide or one of the four split sides.
 */
export type GuideKey = 'center' | DockSide;

/**
 * The state of the compass shown over the hovered group during a drag.
 */
export interface CompassState {
  /**
   * Gets the viewport x coordinate of the compass centre.
   */
  readonly x: number;

  /**
   * Gets the viewport y coordinate of the compass centre.
   */
  readonly y: number;

  /**
   * Gets the legality of each guide over the hovered group.
   */
  readonly legality: GuideLegality;

  /**
   * Gets the guide currently targeted, or null when none is.
   */
  readonly hot: GuideKey | null;
}

/**
 * What a drag moves. A `panel` drag lifts a single panel out of its group — the gesture a tool
 * group's title bar and a document well's grip start. A `group` drag moves a whole stack, tabs and
 * all, as one — the gesture the tab rail starts. Both resolve against the same compass; they differ
 * in what is committed on release, and in that a group has no meaningful void drop within its window
 * (there is no floating layer for a whole group), so a group released over nothing there stays where it
 * is; outside the window, it can move into another window or a new one (#1817).
 */
export type DragSubject =
  | {
      /**
       * Gets the discriminant identifying this subject as a single panel.
       */
      readonly kind: 'panel';

      /**
       * Gets the panel being dragged.
       */
      readonly panel: DockPanel;
    }
  | {
      /**
       * Gets the discriminant identifying this subject as a whole group.
       */
      readonly kind: 'group';

      /**
       * Gets the identifier of the stack being dragged.
       */
      readonly stackId: string;

      /**
       * Gets the role of the stack, which governs docking legality exactly as a panel's does.
       */
      readonly role: StackRole;

      /**
       * Gets the group's active panel, whose title labels the ghost, or null when it has none.
       */
      readonly panel: DockPanel | null;

      /**
       * Gets the number of panels the group shows.
       */
      readonly count: number;

      /**
       * Gets the identifiers of the panels the group shows, in tab order: what a drop moves, and so
       * what another window checks there is room and a side for (#1817).
       */
      readonly panels: readonly string[];
    };

/**
 * The pixel offset from the ghost's top-left to the cursor, fixed at the start of a drag.
 */
interface DragOffset {
  /**
   * Gets the horizontal offset.
   */
  readonly x: number;

  /**
   * Gets the vertical offset.
   */
  readonly y: number;
}

/**
 * The default ghost size, in pixels, used when the dragged panel's group cannot be measured.
 */
const DEFAULT_GHOST: { readonly width: number; readonly height: number } = {
  width: 280,
  height: 200,
};

/**
 * Every application edge, as one a drag may be dropped on.
 */
const ALL_EDGES: Readonly<Record<DockSide, boolean>> = {
  left: true,
  right: true,
  top: true,
  bottom: true,
};

/**
 * Takes a drag released over none of the dock's own targets — outside the window, or over another
 * window entirely. The handler decides from the event's coordinates whether the drop is its to
 * take (tearing the panel out into a new OS window, moving it into an existing one); a drop it
 * declines falls back to the dock's own void behaviour (floating the panel).
 * @param panel The dragged panel.
 * @param event The release event, carrying viewport and screen coordinates.
 * @returns Returns true when the drop was consumed.
 */
export type ExternalDropHandler = (panel: DockPanel, event: MouseEvent) => boolean;

/**
 * Takes a whole group released over none of the dock's own targets, as {@link ExternalDropHandler}
 * does a panel (#1817): into another window, or out into a new one. A drop it declines leaves the group
 * where it is.
 * @param stackId The identifier of the dragged group's stack.
 * @param event The release event, carrying viewport and screen coordinates.
 * @returns Returns true when the drop was consumed.
 */
export type ExternalGroupDropHandler = (stackId: string, event: MouseEvent) => boolean;

/**
 * The ghost a drag draws, as another window draws it too: its size, and where in it the pointer holds
 * it (#1817).
 */
export interface GhostShape {
  /**
   * Gets the ghost's width.
   */
  readonly width: number;

  /**
   * Gets the ghost's height.
   */
  readonly height: number;

  /**
   * Gets the pointer's offset from the ghost's left edge.
   */
  readonly offsetX: number;

  /**
   * Gets the pointer's offset from the ghost's top edge.
   */
  readonly offsetY: number;
}

/**
 * Hears where a drag is while the pointer is outside the dock's own window (#1817), so another window
 * under the pointer can show where the panel or group would land, and draw its ghost. Called with null
 * once the pointer is back inside the window, or the drag has ended.
 * @param subject What is dragged, or null when the drag is no longer outside the window.
 * @param screenX The pointer's screen x coordinate.
 * @param screenY The pointer's screen y coordinate.
 * @param ghost The ghost the drag draws, or null when it draws none.
 */
export type ExternalHoverHandler = (
  subject: DragSubject | null,
  screenX: number,
  screenY: number,
  ghost: GhostShape | null,
) => void;

/**
 * A pointer position: in the dock window's own coordinates, and on the screen.
 */
interface PointerPosition {
  /**
   * Gets the viewport x coordinate.
   */
  readonly x: number;

  /**
   * Gets the viewport y coordinate.
   */
  readonly y: number;

  /**
   * Gets the screen x coordinate.
   */
  readonly screenX: number;

  /**
   * Gets the screen y coordinate.
   */
  readonly screenY: number;
}

/**
 * The distance, in pixels, the cursor must travel before a press becomes a drag. Below it a press
 * is treated as a click, so dragging never starts from a stationary mousedown.
 */
const DRAG_THRESHOLD: number = 5;

/**
 * A press that is armed but has not yet crossed the drag threshold.
 */
interface ArmedDrag {
  /**
   * Gets what would be dragged: a single panel, or a whole group.
   */
  readonly subject: DragSubject;

  /**
   * Gets the cursor's x coordinate at the press.
   */
  readonly startX: number;

  /**
   * Gets the cursor's y coordinate at the press.
   */
  readonly startY: number;

  /**
   * Gets the ghost width.
   */
  readonly width: number;

  /**
   * Gets the ghost height.
   */
  readonly height: number;

  /**
   * Gets the cursor offset from the ghost's top-left.
   */
  readonly offset: DragOffset;

  /**
   * Gets the workspace rectangle captured at the press.
   */
  readonly workspace: Rect | null;
}

/**
 * Coordinates a compass dock drag: the dragged subject follows the cursor as a ghost while the
 * overlay shows the compass, edge guides and a drop preview resolved from the {@link DockGeometry}
 * registry, and the resolved {@link DockTarget} is committed to {@link DockState} on release. The
 * subject is either a single panel ({@link begin}) or a whole group ({@link beginGroup}); the
 * resolution is identical either way, since a group docks by its stack's role just as a panel docks
 * by its own.
 */
@Service()
export class DockDrag {
  /**
   * Holds the document the drag listeners attach to.
   */
  private readonly document: Document = inject(DOCUMENT);

  /**
   * Holds the layout state the drop commits to.
   */
  private readonly dockState: DockState = inject(DockState);

  /**
   * Holds the registry the dragged panel is resolved through.
   */
  private readonly registry: DockPanelRegistry = inject(DockPanelRegistry);

  /**
   * Holds which panels can be shown: a group's others are neither named nor counted as it is dragged.
   */
  private readonly availability: DockPanelAvailability = inject(DockPanelAvailability);

  /**
   * Holds the geometry registry the cursor is hit-tested against.
   */
  private readonly geometry: DockGeometry = inject(DockGeometry);

  /**
   * Holds the floating layer a void drop floats the panel into.
   */
  private readonly floating: DockFloating = inject(DockFloating);

  /**
   * Holds the focus tracker, so the accent follows a group to wherever it was dropped.
   */
  private readonly dockFocus: DockFocus = inject(DockFocus);

  /**
   * Holds which layouts there is room for.
   */
  private readonly room: DockRoom = inject(DockRoom);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds what is being dragged, or null when idle.
   */
  private readonly draggedSubject: WritableSignal<DragSubject | null> = signal<DragSubject | null>(
    null,
  );

  /**
   * Holds the ghost rectangle that follows the cursor.
   */
  private readonly ghostRect: WritableSignal<Rect | null> = signal<Rect | null>(null);

  /**
   * Holds the compass state over the hovered group.
   */
  private readonly compassState: WritableSignal<CompassState | null> = signal<CompassState | null>(
    null,
  );

  /**
   * Holds the targeted application edge, or null when none is.
   */
  private readonly hotEdgeSide: WritableSignal<DockSide | null> = signal<DockSide | null>(null);

  /**
   * Holds which application edges the subject may be dropped on, fixed at the start of a drag.
   */
  private readonly legalEdgeSides: WritableSignal<Readonly<Record<DockSide, boolean>>> =
    signal<Readonly<Record<DockSide, boolean>>>(ALL_EDGES);

  /**
   * Holds each hovered group's guides, by the group's identifier.
   */
  private readonly guidesOfGroup: Map<string, GuideLegality> = new Map<string, GuideLegality>();

  /**
   * Holds the drop preview rectangle.
   */
  private readonly previewRect: WritableSignal<Rect | null> = signal<Rect | null>(null);

  /**
   * Holds the workspace rectangle, fixed at the start of a drag.
   */
  private readonly workspaceRect: WritableSignal<Rect | null> = signal<Rect | null>(null);

  /**
   * Holds the resolved drop target, or null when the cursor is over no legal target.
   */
  private currentTarget: DockTarget | null = null;

  /**
   * Holds the cursor offset from the ghost's top-left.
   */
  private offset: DragOffset = { x: 0, y: 0 };

  /**
   * Holds the armed press, before the drag threshold is crossed, or null when none is pending.
   */
  private armed: ArmedDrag | null = null;

  /**
   * Holds the bound move handler so it can be detached on release.
   */
  private readonly moveHandler: (event: MouseEvent) => void = (event: MouseEvent): void =>
    this.onMove(event);

  /**
   * Holds the pointer position of the newest move not yet processed, or null when up to date. Moves
   * arrive faster than frames paint (high-rate mice report at 500–1000Hz), and each processed move
   * writes several signals and re-resolves the drop target — work no one can see between frames.
   * The first move in a frame window is processed synchronously (so a drag activates and the specs
   * observe state without waiting on a frame) and the flood behind it coalesces into one trailing
   * pass per frame.
   */
  private pendingMove: PointerPosition | null = null;

  /**
   * Holds whether a trailing-frame pass is scheduled.
   */
  private moveFrameScheduled: boolean = false;

  /**
   * Holds the group rectangles snapshotted when the drag activated. The dock cannot reflow while a
   * drag is in progress, so hit-testing reads these instead of forcing a synchronous layout per
   * move (see {@link DockGeometry.snapshot}).
   */
  private groupSnapshot: readonly DockGroupHit[] | null = null;

  /**
   * Holds the bound release handler so it can be detached.
   */
  private readonly releaseHandler: (event: MouseEvent) => void = (event: MouseEvent): void =>
    this.onRelease(event);

  /**
   * Holds the external drop handler, or null when none is registered.
   */
  private externalDrop: ExternalDropHandler | null = null;

  /**
   * Holds the external drop handler for whole groups, or null when none is registered.
   */
  private externalGroupDrop: ExternalGroupDropHandler | null = null;

  /**
   * Holds the handler told where a panel drag is while it is outside this window, or null when none is
   * registered.
   */
  private externalHover: ExternalHoverHandler | null = null;

  /**
   * Holds a value indicating whether the drag in progress is outside this window, with the hover handler
   * told so.
   */
  private hoveringOutside: boolean = false;

  /**
   * Holds a value indicating whether the drag this dock shows is another window's (#1817): it has no
   * listeners or ghost of its own here, and is driven by {@link hoverForeign}.
   */
  private foreign: boolean = false;

  /**
   * Gets what is being dragged, or null when idle.
   */
  public readonly subject: Signal<DragSubject | null> = this.draggedSubject.asReadonly();

  /**
   * Gets the panel being dragged — the panel itself for a panel drag, the group's active panel for a
   * group drag — or null when idle.
   */
  public readonly panel: Signal<DockPanel | null> = computed(
    (): DockPanel | null => this.draggedSubject()?.panel ?? null,
  );

  /**
   * Gets the label shown on the ghost: the dragged panel's title, suffixed with the number of tabs
   * riding along when a whole group is dragged, or null when idle.
   */
  public readonly title: Signal<string | null> = computed((): string | null => {
    const subject: DragSubject | null = this.draggedSubject();
    if (subject === null) {
      return null;
    }
    const title: string = subject.panel?.title ?? '';
    if (subject.kind === 'panel' || subject.count <= 1) {
      return title;
    }
    return title !== '' ? `${title} +${subject.count - 1}` : `${subject.count} panels`;
  });

  /**
   * Gets the ghost rectangle that follows the cursor.
   */
  public readonly ghost: Signal<Rect | null> = this.ghostRect.asReadonly();

  /**
   * Gets the compass state over the hovered group.
   */
  public readonly compass: Signal<CompassState | null> = this.compassState.asReadonly();

  /**
   * Gets the targeted application edge, or null when none is.
   */
  public readonly hotEdge: Signal<DockSide | null> = this.hotEdgeSide.asReadonly();

  /**
   * Gets which application edges the subject may be dropped on.
   */
  public readonly legalEdges: Signal<Readonly<Record<DockSide, boolean>>> =
    this.legalEdgeSides.asReadonly();

  /**
   * Gets the drop preview rectangle.
   */
  public readonly preview: Signal<Rect | null> = this.previewRect.asReadonly();

  /**
   * Gets the workspace rectangle.
   */
  public readonly workspace: Signal<Rect | null> = this.workspaceRect.asReadonly();

  /**
   * Gets a value indicating whether a drag is in progress.
   */
  public readonly active: Signal<boolean> = computed((): boolean => this.draggedSubject() !== null);

  /**
   * Gets the role the drag docks by: the dragged panel's role, or the dragged group's stack role.
   */
  private readonly subjectRole: Signal<StackRole | null> = computed((): StackRole | null => {
    const subject: DragSubject | null = this.draggedSubject();
    if (subject === null) {
      return null;
    }
    return subject.kind === 'group' ? subject.role : subject.panel.role;
  });

  /**
   * Gets a value indicating whether edge guides apply (tool windows and tool groups only).
   */
  public readonly showEdges: Signal<boolean> = computed(
    (): boolean => this.subjectRole() === 'tool',
  );

  /**
   * Registers the handler offered drops released over none of the dock's own targets.
   * @param handler The external drop handler.
   * @returns Returns a function that deregisters the handler (unless it was replaced since).
   */
  public registerExternalDrop(handler: ExternalDropHandler): () => void {
    this.externalDrop = handler;
    return (): void => {
      if (this.externalDrop === handler) {
        this.externalDrop = null;
      }
    };
  }

  /**
   * Registers the handler offered whole groups released over none of the dock's own targets.
   * @param handler The external group drop handler.
   * @returns Returns a function that deregisters the handler (unless it was replaced since).
   */
  public registerExternalGroupDrop(handler: ExternalGroupDropHandler): () => void {
    this.externalGroupDrop = handler;
    return (): void => {
      if (this.externalGroupDrop === handler) {
        this.externalGroupDrop = null;
      }
    };
  }

  /**
   * Registers the handler told where a panel drag is while it is outside this window.
   * @param handler The external hover handler.
   * @returns Returns a function that deregisters the handler (unless it was replaced since).
   */
  public registerExternalHover(handler: ExternalHoverHandler): () => void {
    this.externalHover = handler;
    return (): void => {
      if (this.externalHover === handler) {
        this.externalHover = null;
      }
    };
  }

  /**
   * Shows where a panel or group dragged in ANOTHER window would land here, the pointer being over this
   * window (#1817): the compass over the group under it, the edge guides, the drop preview and the
   * drag's ghost, exactly as a drag of this dock's own shows them. Ignored while this dock has a drag of
   * its own.
   * @param subject What is dragged: a panel, or a group of the other window's dock.
   * @param x The pointer's x coordinate in this window.
   * @param y The pointer's y coordinate in this window.
   * @param ghost The ghost the drag draws, or null for none.
   */
  public hoverForeign(subject: DragSubject, x: number, y: number, ghost: GhostShape | null): void {
    if (this.armed !== null) {
      return;
    }
    if (!this.foreign || !sameSubject(this.draggedSubject(), subject)) {
      this.foreign = true;
      this.groupSnapshot = this.geometry.snapshot();
      this.workspaceRect.set(this.geometry.workspaceRect());
      this.draggedSubject.set(subject);
      this.guidesOfGroup.clear();
      this.legalEdgeSides.set(this.computeLegalEdges());
    }
    this.ghostRect.set(
      ghost === null
        ? null
        : {
            left: x - ghost.offsetX,
            top: y - ghost.offsetY,
            width: ghost.width,
            height: ghost.height,
          },
    );
    this.resolveAt(x, y);
  }

  /**
   * Ends showing another window's drag, returning where it would have landed.
   * @returns Returns the target the pointer was over, or null when it was over none, or no other
   * window's drag was being shown.
   */
  public endForeign(): DockTarget | null {
    if (!this.foreign) {
      return null;
    }
    const target: DockTarget | null = this.currentTarget;
    this.foreign = false;
    this.reset();
    return target;
  }

  /**
   * Docks a panel dropped here from another window at the target its drag resolved to.
   * @param panel The panel, not in this dock's layout.
   * @param target The target, from {@link endForeign}.
   */
  public applyForeign(panel: DockPanel, target: DockTarget): void {
    this.applyDock(panel, target);
  }

  /**
   * Docks a group dropped here from another window at the target its drag resolved to: its panels
   * land together, in their order, with the same one in front.
   * @param panelIds The identifiers of the group's panels, none of them in this dock's layout.
   * @param active The identifier of the panel in front.
   * @param target The target, from {@link endForeign}.
   */
  public applyForeignGroup(panelIds: readonly string[], active: string, target: DockTarget): void {
    const [first, ...rest] = panelIds;
    const panel: DockPanel | undefined = first === undefined ? undefined : this.registry.get(first);
    if (panel === undefined) {
      return;
    }
    this.applyDock(panel, target);
    const stack: StackNode | null = findStackOfPanel(this.dockState.layout(), panel.id);
    if (stack === null) {
      return;
    }
    for (const panelId of rest) {
      this.dockState.tabInto(stack.id, panelId);
    }
    this.dockState.setActive(stack.id, active);
    this.dockFocus.focus(stack.id);
  }

  /**
   * Begins a compass dock drag for the given panel. Ignored for the main group's, which never moves.
   * @param panelId The identifier of the panel to drag.
   * @param event The originating mouse event.
   */
  public begin(panelId: string, event: MouseEvent): void {
    const panel: DockPanel | undefined = this.registry.get(panelId);
    if (panel === undefined) {
      return;
    }
    const source: StackNode | null = findStackOfPanel(this.dockState.layout(), panelId);
    if (source?.role === 'main' || source?.locked === true) {
      return;
    }
    this.arm({ kind: 'panel', panel }, source?.id ?? null, event);
  }

  /**
   * Begins a compass dock drag for a whole group: every tab in the stack moves as one, wherever the
   * drop resolves. Empty groups are ignored — there is nothing to move — and so is the main group, which
   * never does.
   * @param stackId The identifier of the stack to drag.
   * @param event The originating mouse event.
   */
  public beginGroup(stackId: string, event: MouseEvent): void {
    const node: DockNode | null = findNode(this.dockState.layout(), stackId);
    if (
      node === null ||
      !isStackNode(node) ||
      node.role === 'main' ||
      node.locked === true ||
      node.panels.length === 0
    ) {
      return;
    }
    const shown: readonly string[] = node.panels.filter((id: string): boolean =>
      this.availability.isAvailable(id),
    );
    const active: string | undefined =
      shown.find((id: string): boolean => id === node.active) ?? shown[0];
    this.arm(
      {
        kind: 'group',
        stackId,
        role: node.role,
        panel: active === undefined ? null : (this.registry.get(active) ?? null),
        count: shown.length,
        panels: shown,
      },
      stackId,
      event,
    );
  }

  /**
   * Arms a press so it becomes a drag once the cursor crosses the threshold, sizing the ghost from
   * the rectangle of the group the subject comes from.
   * @param subject What the drag would move.
   * @param sourceStackId The identifier of the stack the drag starts from, measured for the ghost, or
   * null when it cannot be resolved.
   * @param event The originating mouse event.
   */
  private arm(subject: DragSubject, sourceStackId: string | null, event: MouseEvent): void {
    if (this.draggedSubject() !== null || this.armed !== null) {
      return;
    }
    this.log.trace(
      'DockDrag',
      subject.kind === 'panel'
        ? `Drag armed for panel '${subject.panel.id}'`
        : `Drag armed for group '${subject.stackId}'`,
    );
    event.preventDefault();

    const sourceRect: Rect | null =
      sourceStackId !== null ? this.geometry.rectOf(sourceStackId) : null;
    const width: number = sourceRect?.width ?? DEFAULT_GHOST.width;
    const height: number = sourceRect?.height ?? DEFAULT_GHOST.height;
    this.armed = {
      subject,
      startX: event.clientX,
      startY: event.clientY,
      width,
      height,
      offset: {
        x: sourceRect !== null ? clamp(event.clientX - sourceRect.left, 8, width - 12) : 16,
        y: sourceRect !== null ? clamp(event.clientY - sourceRect.top, 6, 24) : 12,
      },
      workspace: this.geometry.workspaceRect(),
    };

    this.document.addEventListener('mousemove', this.moveHandler);
    this.document.addEventListener('mouseup', this.releaseHandler);
  }

  /**
   * Promotes the armed press into an active drag, showing the ghost.
   * @param x The cursor's x coordinate.
   * @param y The cursor's y coordinate.
   */
  private activate(x: number, y: number): void {
    const armed: ArmedDrag | null = this.armed;
    if (armed === null) {
      return;
    }
    this.offset = armed.offset;
    this.log.trace('DockDrag', `Drag started`, describe(armed.subject));
    // The dock cannot reflow mid-drag, so the groups' rectangles are read once here and every move
    // hit-tests the snapshot rather than forcing a layout per pointer event.
    this.groupSnapshot = this.geometry.snapshot();
    this.workspaceRect.set(armed.workspace);
    this.draggedSubject.set(armed.subject);
    this.guidesOfGroup.clear();
    this.legalEdgeSides.set(this.computeLegalEdges());
    this.ghostRect.set({
      left: x - armed.offset.x,
      top: y - armed.offset.y,
      width: armed.width,
      height: armed.height,
    });
  }

  /**
   * Receives a pointer move: the first in a frame window is processed synchronously, and the rest
   * coalesce into one trailing pass per frame (see {@link pendingMove}).
   * @param event The mouse move event.
   */
  private onMove(event: MouseEvent): void {
    if (this.armed === null) {
      return;
    }
    this.pendingMove = {
      x: event.clientX,
      y: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
    };
    if (this.moveFrameScheduled) {
      return;
    }
    this.flushMove();
    if (typeof requestAnimationFrame !== 'undefined') {
      this.moveFrameScheduled = true;
      requestAnimationFrame((): void => {
        this.moveFrameScheduled = false;
        this.flushMove();
      });
    }
  }

  /**
   * Processes the newest unprocessed pointer position, if any: arming then activating the drag once
   * the threshold is crossed, moving the ghost and resolving the current drop target and overlay
   * state.
   */
  private flushMove(): void {
    const point: PointerPosition | null = this.pendingMove;
    const armed: ArmedDrag | null = this.armed;
    if (point === null || armed === null) {
      return;
    }
    this.pendingMove = null;
    const x: number = point.x;
    const y: number = point.y;
    if (this.draggedSubject() === null) {
      if (Math.hypot(x - armed.startX, y - armed.startY) < DRAG_THRESHOLD) {
        return;
      }
      this.activate(x, y);
    }

    const subject: DragSubject | null = this.draggedSubject();
    const role: StackRole | null = this.subjectRole();
    if (subject === null || role === null) {
      return;
    }
    const ghost: Rect | null = this.ghostRect();
    if (ghost !== null) {
      this.ghostRect.set({ ...ghost, left: x - this.offset.x, top: y - this.offset.y });
    }

    // Outside this window, a tool panel's or tool group's drag is another window's to show, if one is
    // under the pointer (#1817): this window shows no target of its own meanwhile. A dock with no one to
    // hear it keeps resolving as it always has.
    if (this.externalHover !== null && role === 'tool' && this.isOutside(x, y)) {
      this.clearTarget();
      this.hoveringOutside = true;
      const shown: Rect | null = this.ghostRect();
      this.externalHover?.(
        subject,
        point.screenX,
        point.screenY,
        shown === null
          ? null
          : {
              width: shown.width,
              height: shown.height,
              offsetX: this.offset.x,
              offsetY: this.offset.y,
            },
      );
      return;
    }
    this.leaveOutside();
    this.resolveAt(x, y);
  }

  /**
   * Determines whether a viewport point lies outside this dock's window.
   * @param x The point's x coordinate.
   * @param y The point's y coordinate.
   * @returns Returns true when it does.
   */
  private isOutside(x: number, y: number): boolean {
    const view: Window | null = this.document.defaultView;
    return view !== null && (x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight);
  }

  /**
   * Tells the hover handler the drag is no longer outside this window, when it had been.
   */
  private leaveOutside(): void {
    if (this.hoveringOutside) {
      this.hoveringOutside = false;
      this.externalHover?.(null, 0, 0, null);
    }
  }

  /**
   * Clears the resolved target and everything the overlay shows for it.
   */
  private clearTarget(): void {
    this.currentTarget = null;
    this.previewRect.set(null);
    this.hotEdgeSide.set(null);
    this.compassState.set(null);
  }

  /**
   * Works out which edges the dragged subject may be dropped on.
   * @returns Returns each edge's legality.
   */
  private computeLegalEdges(): Readonly<Record<DockSide, boolean>> {
    return {
      left: this.admits({ kind: 'edge', side: 'left' }),
      right: this.admits({ kind: 'edge', side: 'right' }),
      top: this.admits({ kind: 'edge', side: 'top' }),
      bottom: this.admits({ kind: 'edge', side: 'bottom' }),
    };
  }

  /**
   * Resolves the drop target under a point, and the overlay state showing it: an application edge, or
   * a guide of the compass over the group under the point.
   * @param x The point's x coordinate in this window.
   * @param y The point's y coordinate in this window.
   */
  private resolveAt(x: number, y: number): void {
    const subject: DragSubject | null = this.draggedSubject();
    const role: StackRole | null = this.subjectRole();
    if (subject === null || role === null) {
      return;
    }

    // Either the border-proximity band or the edge guide square itself targets an edge, so the whole
    // visible guide is droppable, not just the part within the border threshold.
    const workspace: Rect | null = this.workspaceRect();
    const edge: DockResolution | null =
      workspace !== null
        ? (resolveEdgeTarget(x, y, workspace, role) ??
          resolveEdgeGuideTarget(x, y, workspace, role))
        : null;
    if (edge?.target.kind === 'edge' && !this.legalEdgeSides()[edge.target.side]) {
      this.currentTarget = null;
      this.previewRect.set(null);
      this.hotEdgeSide.set(null);
      this.compassState.set(null);
      return;
    }
    if (edge?.target.kind === 'edge') {
      this.currentTarget = edge.target;
      this.previewRect.set(edge.preview);
      this.hotEdgeSide.set(edge.target.side);
      this.compassState.set(null);
      return;
    }
    this.hotEdgeSide.set(null);

    // A group hovering its own rectangle has no legal target — every guide would move it onto
    // itself — so the compass stays hidden there rather than offering guides that do nothing.
    const hit: DockGroupHit | null =
      this.groupSnapshot !== null
        ? hitInSnapshot(this.groupSnapshot, x, y)
        : this.geometry.groupAt(x, y);
    // Nothing docks against a locked group (#1689), so it offers no compass either.
    const hovered: DockNode | null =
      hit === null ? null : findNode(this.dockState.layout(), hit.stackId);
    if (
      hit === null ||
      (subject.kind === 'group' && hit.stackId === subject.stackId) ||
      isLocked(hovered)
    ) {
      this.currentTarget = null;
      this.previewRect.set(null);
      this.compassState.set(null);
      return;
    }

    // The compass centres on the hovered group; a guide the cursor is directly over wins, so the
    // arrows are explicit targets, and the position-based zones serve as a fallback elsewhere. The
    // hovered stack's emptiness gates the well's centre guide alone: a tool occupies a blank centre,
    // but can never tab into a well that holds documents. Its splits are open either way.
    const centerX: number = hit.rect.left + hit.rect.width / 2;
    const centerY: number = hit.rect.top + hit.rect.height / 2;
    const targetEmpty: boolean =
      hovered !== null && isStackNode(hovered) && hovered.panels.length === 0;
    const group: boolean = subject.kind === 'group';
    const legality: GuideLegality = this.admittedGuides(
      hit.stackId,
      guideLegality(role, hit.role, targetEmpty, group),
    );
    const resolved: DockResolution | null =
      resolveCompassTarget(
        x,
        y,
        centerX,
        centerY,
        hit.stackId,
        hit.role,
        hit.rect,
        role,
        targetEmpty,
        group,
      ) ?? resolveGroupTarget(x, y, hit.stackId, hit.role, hit.rect, role, targetEmpty, group);
    const guide: GuideKey | null = resolved === null ? null : guideKeyOf(resolved.target);
    const resolution: DockResolution | null = guide !== null && legality[guide] ? resolved : null;
    this.currentTarget = resolution?.target ?? null;
    this.previewRect.set(resolution?.preview ?? null);
    this.compassState.set({
      x: centerX,
      y: centerY,
      legality,
      hot: resolution === null ? null : guide,
    });
  }

  /**
   * Narrows a hovered group's guides to those whose drop the dock could have: there is room for it, and it
   * is on a side every panel that would be in the group allows. The layout is the same throughout a drag, so
   * each group's are worked out once.
   * @param stackId The identifier of the hovered group.
   * @param legality The guides the roles allow.
   * @returns Returns the guides allowed.
   */
  private admittedGuides(stackId: string, legality: GuideLegality): GuideLegality {
    if (!this.room.enabled) {
      return legality;
    }
    const known: GuideLegality | undefined = this.guidesOfGroup.get(stackId);
    if (known !== undefined) {
      return known;
    }
    const splits: (side: DockSide) => boolean = (side: DockSide): boolean =>
      legality[side] && this.admits({ kind: 'split', stackId, side });
    const admitted: GuideLegality = {
      center: legality.center && this.admits({ kind: 'tab', stackId }),
      left: splits('left'),
      right: splits('right'),
      top: splits('top'),
      bottom: splits('bottom'),
    };
    this.guidesOfGroup.set(stackId, admitted);
    return admitted;
  }

  /**
   * Determines whether the dock could have the layout a drop would make.
   * @param target The drop's target.
   * @returns Returns true when it could.
   */
  private admits(target: DockTarget): boolean {
    const subject: DragSubject | null = this.draggedSubject();
    if (subject === null || !this.room.enabled) {
      return true;
    }
    const layout: DockNode = this.dockState.layout();
    if (subject.kind === 'panel') {
      return this.room.admits(
        layoutAfterDrop(layout, subject.panel.id, subject.panel.role, target),
        [subject.panel.id],
      );
    }
    // Another window's group is not in this layout: it lands as its first panel does, the rest tabbed
    // in beside it, and every one of them must have room and a side it allows there.
    if (this.foreign) {
      return this.room.admits(foreignGroupLayout(layout, subject, target), subject.panels);
    }
    const stack: DockNode | null = findNode(layout, subject.stackId);
    return this.room.admits(
      layoutAfterGroupDrop(layout, subject.stackId, target),
      stack !== null && isStackNode(stack) ? stack.panels : [],
    );
  }

  /**
   * Ends the drag: commits the resolved target, offers a target-less panel release to the external
   * drop handler (a tear-out beyond the window, a drop onto another window), floats the panel when
   * dropped on in-window void, or does nothing when the press never became a drag. A group released
   * over no target is offered to the external group drop handler (another window, or a new one,
   * #1817), and otherwise stays where it is: the floating layer holds single panels. In a layout with a main group a panel stays where it is
   * too: most of such a layout is the main content, where nothing docks, and letting go over it cancels
   * the drag. Floating is the title bar's button's to do there.
   * @param event The release event.
   */
  private onRelease(event: MouseEvent): void {
    this.document.removeEventListener('mousemove', this.moveHandler);
    this.document.removeEventListener('mouseup', this.releaseHandler);

    // A move may still be waiting on its trailing frame; the commit must resolve against where the
    // pointer actually is, not where the last painted frame left it.
    this.flushMove();

    const subject: DragSubject | null = this.draggedSubject();
    const target: DockTarget | null = this.currentTarget;
    const ghost: Rect | null = this.ghostRect();
    this.armed = null;
    this.reset();
    // Whatever the drop does, the window the pointer was over stops showing the drag once it is done.
    try {
      this.release(subject, target, ghost, event);
    } finally {
      this.leaveOutside();
    }
  }

  /**
   * Commits a released drag (see {@link onRelease}).
   * @param subject What was dragged, or null when the press never became a drag.
   * @param target The resolved drop target, or null when there was none.
   * @param ghost The ghost rectangle at the release.
   * @param event The release event.
   */
  private release(
    subject: DragSubject | null,
    target: DockTarget | null,
    ghost: Rect | null,
    event: MouseEvent,
  ): void {
    if (subject === null) {
      return;
    }
    this.log.trace(
      'DockDrag',
      `Drag released for ${describe(subject)}`,
      target?.kind ?? 'no-target',
    );
    if (subject.kind === 'group') {
      if (target !== null) {
        this.applyGroupDock(subject.stackId, target);
      } else if (this.externalGroupDrop?.(subject.stackId, event) === true) {
        this.log.debug('DockDrag', `Group '${subject.stackId}' consumed by external drop handler`);
      }
      return;
    }

    const panel: DockPanel = subject.panel;
    if (target !== null) {
      this.applyDock(panel, target);
    } else if (this.externalDrop?.(panel, event) === true) {
      this.log.debug('DockDrag', `Panel '${panel.id}' consumed by external drop handler`);
      return;
    } else if (firstStackOfRole(this.dockState.layout(), 'main') !== null) {
      this.log.debug('DockDrag', `Cancelled drop of panel '${panel.id}' over no target`);
    } else if (ghost !== null) {
      this.log.info('DockDrag', `Floated panel '${panel.id}' on void drop`);
      this.floating.float(panel.id, ghost);
    }
  }

  /**
   * Commits a resolved drop target to the layout.
   * @param panel The panel being docked.
   * @param target The resolved drop target.
   */
  private applyDock(panel: DockPanel, target: DockTarget): void {
    this.log.debug('DockDrag', `Applying drop of panel '${panel.id}'`, target.kind);
    const source: StackNode | null = findStackOfPanel(this.dockState.layout(), panel.id);
    switch (target.kind) {
      case 'edge':
        // A layout of this one panel alone has no other side to dock it to: lifting it would only
        // leave its emptied group behind.
        if (
          source !== null &&
          source.panels.length <= 1 &&
          this.dockState.layout().id === source.id
        ) {
          return;
        }
        this.dockState.removeFromLayout(panel.id);
        this.dockState.dockEdge(panel.id, target.side);
        return;
      case 'tab':
        if (source?.id === target.stackId) {
          return;
        }
        this.dockState.removeFromLayout(panel.id);
        this.dockState.tabInto(target.stackId, panel.id);
        return;
      case 'occupy':
        // The tool takes over the empty centre well. Lift it from its source first (pruning that
        // stack if it empties), then flip the well's slot to hold it.
        this.dockState.removeFromLayout(panel.id);
        this.dockState.occupyWell(target.stackId, panel.id);
        return;
      case 'split':
        if (source?.id === target.stackId && source.panels.length <= 1) {
          return;
        }
        this.dockState.removeFromLayout(panel.id);
        this.dockState.splitStack(target.stackId, panel.id, target.side, panel.role);
        return;
    }
  }

  /**
   * Commits a resolved drop target for a whole group: every tab in the stack moves together, and
   * the accent follows it to where it landed. A drop onto the dragged group itself is a no-op, and
   * is left to the tree operations to reject, since each of them is a move relative to another
   * stack.
   * @param stackId The identifier of the stack being docked.
   * @param target The resolved drop target.
   */
  private applyGroupDock(stackId: string, target: DockTarget): void {
    this.log.debug('DockDrag', `Applying drop of group '${stackId}'`, target.kind);
    switch (target.kind) {
      case 'edge':
        this.dockState.dockStackEdge(stackId, target.side);
        this.dockFocus.focus(stackId);
        return;
      case 'tab':
        this.dockState.tabStackInto(stackId, target.stackId);
        this.dockFocus.focus(target.stackId);
        return;
      case 'occupy':
        this.dockState.occupyWellWithStack(stackId, target.stackId);
        this.dockFocus.focus(target.stackId);
        return;
      case 'split':
        this.dockState.splitStackBeside(stackId, target.stackId, target.side);
        this.dockFocus.focus(stackId);
        return;
    }
  }

  /**
   * Clears all drag state back to idle.
   */
  private reset(): void {
    this.currentTarget = null;
    this.pendingMove = null;
    this.groupSnapshot = null;
    this.draggedSubject.set(null);
    this.ghostRect.set(null);
    this.compassState.set(null);
    this.hotEdgeSide.set(null);
    this.previewRect.set(null);
    this.workspaceRect.set(null);
  }
}

/**
 * Builds the layout a group from another window would make here (#1817): its first panel dropped on
 * the target, and the rest of its panels tabbed in beside it, as {@link DockDrag.applyForeignGroup}
 * lands them.
 * @param layout The layout here.
 * @param subject The dragged group.
 * @param target The drop's target.
 * @returns Returns the layout, or the layout here unchanged when the group shows no panels.
 */
function foreignGroupLayout(
  layout: DockNode,
  subject: Extract<DragSubject, { readonly kind: 'group' }>,
  target: DockTarget,
): DockNode {
  const [first, ...rest] = subject.panels;
  if (first === undefined) {
    return layout;
  }
  let next: DockNode = layoutAfterDrop(layout, first, subject.role, target);
  const stack: StackNode | null = findStackOfPanel(next, first);
  if (stack === null) {
    return next;
  }
  for (const panelId of rest) {
    next = tabInto(next, stack.id, panelId);
  }
  return next;
}

/**
 * Determines whether two drag subjects are the same panel, or the same group.
 * @param a The first subject, or null.
 * @param b The second subject.
 * @returns Returns true when they are.
 */
function sameSubject(a: DragSubject | null, b: DragSubject): boolean {
  if (a?.kind === 'panel' && b.kind === 'panel') {
    return a.panel.id === b.panel.id;
  }
  if (a?.kind === 'group' && b.kind === 'group') {
    return a.stackId === b.stackId;
  }
  return false;
}

/**
 * Describes a drag subject for the log.
 * @param subject The drag subject.
 * @returns Returns a short description naming the panel or the group.
 */
function describe(subject: DragSubject): string {
  return subject.kind === 'panel'
    ? `panel '${subject.panel.id}'`
    : `group '${subject.stackId}' (${subject.count} panels)`;
}

/**
 * Resolves the compass guide a non-edge target corresponds to.
 * @param target The resolved target.
 * @returns Returns the guide key.
 */
function guideKeyOf(target: DockTarget): GuideKey | null {
  if (target.kind === 'tab' || target.kind === 'occupy') {
    return 'center';
  }
  if (target.kind === 'split') {
    return target.side;
  }
  return null;
}

/**
 * Clamps a value to an inclusive range.
 * @param value The value to clamp.
 * @param low The lower bound.
 * @param high The upper bound.
 * @returns Returns the clamped value.
 */
function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}
