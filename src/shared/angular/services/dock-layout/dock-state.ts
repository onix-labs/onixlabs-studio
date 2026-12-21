import { computed, effect, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { DocumentWellPlacement, Settings } from '@shared/angular/services/settings/settings';
import { SettingsStore } from '@shared/angular/services/settings-store/settings-store';
import { DOCK_BLUEPRINT, DockBlueprint } from './dock-blueprint';
import { OpenOptions } from '@shared/angular/services/tabs/tab';
import {
  DockLane,
  DockNode,
  DockSide,
  isStackNode,
  mkStack,
  StackNode,
  StackRole,
} from './dock-node';
import { DockPanel } from './dock-panel';
import { DockPanelAvailability } from './dock-panel-availability';
import { DockPanelRegistry } from './dock-panel-registry';
import { restoreLayout } from './dock-persistence';
import {
  carryIntoWell,
  collectPanelIds,
  defaultLayout,
  dockEdge,
  dockNodeEdge,
  dockStackEdge,
  findNode,
  findStackOfPanel,
  firstStackOfRole,
  movePanel,
  occupyWell,
  placeAsIn,
  placeAtStart,
  occupyWellWithStack,
  removeFromLayout,
  removeNode,
  reorderTab,
  seatDocuments,
  setActive,
  setCollapsed,
  setLanes,
  setNodeSize,
  setSizes,
  splitPanelOut,
  sideOfMain,
  splitStack,
  splitStackBeside,
  splitWellBeside,
  tabInto,
  tabStackInto,
  WellSplit,
} from './dock-tree';

/**
 * The most layout snapshots the history keeps. It was the `application.undoStackSize` setting, which
 * read as the app's undo depth while bounding only this stack; nothing offers layout undo yet, so it
 * is fixed until undo is designed per capability.
 */
const LAYOUT_HISTORY_DEPTH: number = 100;

/**
 * Holds the dock layout tree and exposes immutable mutations over it. Every mutation replaces the
 * tree signal with a structurally shared copy, so dependent views re-render with stable node ids.
 */
@Service()
export class DockState {
  /**
   * Holds the host-supplied blueprint specialising this dock, or null when none was provided (the
   * workspace default).
   */
  private readonly blueprint: DockBlueprint | null = inject(DOCK_BLUEPRINT, { optional: true });

  /**
   * Holds the panel registry, so a close can consult the panel's own unsaved-changes guard before
   * removing it from the layout.
   */
  private readonly panels: DockPanelRegistry = inject(DockPanelRegistry);

  /**
   * Holds the settings, read for where a document opens beside a filling panel.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the key-value store the layout is persisted through, so a rearranged dock is restored on the
   * next session.
   */
  private readonly store: SettingsStore = inject(SettingsStore);

  /**
   * Holds which panels can be shown, and so which are closed in a dock that keeps their places.
   */
  private readonly availability: DockPanelAvailability = inject(DockPanelAvailability);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the key this dock's layout persists under, or null when no blueprint was provided (the
   * bare-default case, where persistence is a no-op).
   */
  private readonly persistKey: string | null = this.blueprint?.key ?? null;

  /**
   * Holds the ids of the panels the blueprint catalogues, used to prune a restored layout of panels no
   * longer known this session (stale features, and every dynamic document id, which is gone on restart).
   */
  private readonly knownPanelIds: ReadonlySet<string> = new Set<string>([
    ...(this.blueprint?.panels.map((panel): string => panel.id) ?? []),
    ...(this.blueprint?.templatePanels ?? []),
  ]);

  /**
   * Holds the current layout tree, restored from persistence when available, otherwise seeded from the
   * blueprint's layout (or the workspace default).
   */
  private readonly tree: WritableSignal<DockNode> = signal<DockNode>(this.loadLayout());

  /**
   * Gets the current layout tree.
   */
  public readonly layout: Signal<DockNode> = this.tree.asReadonly();

  /**
   * Holds the past layout snapshots (the caretaker's undo stack), oldest first, most recent last.
   * Each entry is a whole immutable tree captured before a structural mutation — a memento, cheap to
   * hold because the trees are structurally shared.
   */
  private readonly past: WritableSignal<readonly DockNode[]> = signal<readonly DockNode[]>([]);

  /**
   * Holds the undone layout snapshots available to redo, most recently undone first.
   */
  private readonly future: WritableSignal<readonly DockNode[]> = signal<readonly DockNode[]>([]);

  /**
   * Holds the panels closed by choice and not yet released by the host (see {@link release}).
   */
  private readonly released: Set<string> = new Set<string>();

  /**
   * Gets a value indicating whether an earlier layout can be restored.
   */
  public readonly canUndo: Signal<boolean> = computed((): boolean => this.past().length > 0);

  /**
   * Gets a value indicating whether an undone layout can be reapplied.
   */
  public readonly canRedo: Signal<boolean> = computed((): boolean => this.future().length > 0);

  /**
   * Initialises the dock, persisting the current layout whenever it changes. The effect covers every
   * mutation path — structural commits, undo/redo, and tab activation — because all of them replace the
   * tree signal; its first run harmlessly re-writes the just-restored layout. Persistence is a no-op
   * when no blueprint (hence no key) was provided.
   *
   * A dock that keeps its closed panels' places persists only when it is rearranged instead
   * ({@link rearrange}): other docks open with its key start from the arrangement last made, and choosing
   * a tab in one is not making one.
   */
  public constructor() {
    effect((): void => {
      const tree: DockNode = this.tree();
      if (!this.availability.keepsPlaces) {
        this.persist(tree);
      }
    });
    // A released panel that comes back into the layout (undo, reopen) is no longer let go.
    effect((): void => {
      if (this.released.size > 0) {
        for (const panelId of collectPanelIds(this.tree())) {
          this.released.delete(panelId);
        }
      }
    });
  }

  /**
   * Determines whether a panel is the main group's: the content the view is built around, which never
   * closes, moves, collapses, floats or pops out.
   * @param panelId The identifier of the panel.
   * @returns Returns true when it is the main group's panel.
   */
  public isMain(panelId: string): boolean {
    return findStackOfPanel(this.tree(), panelId)?.role === 'main';
  }

  /**
   * Determines whether a panel stays where it is: the main group's, or a locked group's (#1689), which
   * never closes or moves.
   * @param panelId The identifier of the panel.
   * @returns Returns true when it does.
   */
  public isFixed(panelId: string): boolean {
    const stack: StackNode | null = findStackOfPanel(this.tree(), panelId);
    return stack?.role === 'main' || stack?.locked === true;
  }

  /**
   * Adds a panel as a tab in the given stack and makes it active — or, opened in the background,
   * leaves the stack's active tab in front, so what the user was looking at stays put. A stack with no
   * active tab shows the new one either way: there was nothing in front to keep.
   * @param stackId The identifier of the stack to tab into.
   * @param panelId The identifier of the panel to add.
   * @param options How to open it; in the background, the stack's active tab stays active.
   */
  public tabInto(stackId: string, panelId: string, options?: OpenOptions): void {
    const stack: DockNode | null = findNode(this.tree(), stackId);
    const before: string | null = stack !== null && isStackNode(stack) ? stack.active : null;
    this.commit(tabInto(this.tree(), stackId, panelId));
    if (options?.background === true && before !== null && before !== panelId) {
      this.setActive(stackId, before);
    }
  }

  /**
   * Splits a tab out of its group into a new group beside it, as one undoable step. Ignored for a
   * group's only tab.
   * @param panelId The identifier of the panel to split out.
   * @param side The side of its group the new group docks against.
   */
  public splitPanelOut(panelId: string, side: DockSide): void {
    if (this.isFixed(panelId)) {
      return;
    }
    const next: DockNode = splitPanelOut(this.tree(), panelId, side);
    if (next !== this.tree()) {
      this.log.info('DockState', `Split panel '${panelId}' out to the ${side}`);
      this.commit(next);
    }
  }

  /**
   * Moves a panel out of its group into a new one beside another, as one undoable step. Ignored when that
   * would leave it where it is, beside the group it is the only panel of.
   * @param panelId The identifier of the panel to move.
   * @param stackId The identifier of the stack to dock it beside.
   * @param side The side of the stack to dock it against.
   */
  public movePanelBeside(panelId: string, stackId: string, side: DockSide): void {
    const stack: StackNode | null = findStackOfPanel(this.tree(), panelId);
    if (
      stack === null ||
      this.isFixed(panelId) ||
      (stack.id === stackId && stack.panels.length === 1)
    ) {
      return;
    }
    this.log.info('DockState', `Moved panel '${panelId}' to the ${side} of stack '${stackId}'`);
    this.commit(
      splitStack(removeFromLayout(this.tree(), panelId), stackId, panelId, side, stack.role),
    );
  }

  /**
   * Docks a panel beside the given stack as a new stack of the given role.
   * @param stackId The identifier of the stack to dock beside.
   * @param panelId The identifier of the panel to dock.
   * @param side The side of the stack to dock against.
   * @param role The role of the new stack.
   */
  public splitStack(stackId: string, panelId: string, side: DockSide, role: StackRole): void {
    this.commit(splitStack(this.tree(), stackId, panelId, side, role));
  }

  /**
   * Docks a panel first-class against an application edge as a new tool stack.
   * @param panelId The identifier of the panel to dock.
   * @param side The edge to dock against.
   */
  public dockEdge(panelId: string, side: DockSide): void {
    this.log.info('DockState', `Docked panel '${panelId}' to ${side} edge`);
    this.commit(dockEdge(this.tree(), panelId, side));
  }

  /**
   * Occupies the empty primary (centre) well with a tool, flipping the centre slot to hold it. Used
   * when a tool is dropped on the blank centre.
   * @param stackId The identifier of the primary well to occupy.
   * @param panelId The identifier of the tool panel to seat in the centre.
   */
  public occupyWell(stackId: string, panelId: string): void {
    this.commit(occupyWell(this.tree(), stackId, panelId));
  }

  /**
   * Splits a fresh document well (holding the given document) off a tool-occupied centre where the
   * user's `workspaces.documentWellPlacement` setting puts it: beside the tool, above it, or in its
   * place with the tool collapsed to a strip. Used when a document is opened while a tool holds the
   * centre and no well exists.
   * @param stackId The identifier of the tool-occupied centre to split against.
   * @param panelId The identifier of the document panel to seat in the new well.
   */
  public openWellBeside(stackId: string, panelId: string): void {
    this.commit(splitWellBeside(this.tree(), stackId, panelId, this.wellSplit()));
  }

  /**
   * Reads where a fresh document well goes beside a tool-occupied centre, from the user's setting.
   * @returns Returns the well's placement.
   */
  private wellSplit(): WellSplit {
    const placement: DocumentWellPlacement = this.settings.documentWellPlacement();
    return placement === 'split-vertical' ? 'col' : placement === 'collapse' ? 'collapse' : 'row';
  }

  /**
   * Removes a panel from the layout, pruning any stack that becomes empty.
   * @param panelId The identifier of the panel to remove.
   */
  public removeFromLayout(panelId: string): void {
    this.log.debug('DockState', `Removing panel '${panelId}' from layout`);
    this.commit(removeFromLayout(this.tree(), panelId));
  }

  /**
   * Closes a panel, first letting it resolve any unsaved changes: a document panel prompts to save,
   * discard, or cancel through its {@link DockPanel.confirmClose} guard, and a cancelled prompt keeps
   * the panel open. Panels with no guard (tool windows) close immediately. This is the entry point the
   * chrome's close controls use; a plain move still calls {@link removeFromLayout} directly.
   * @param panelId The identifier of the panel to close.
   * @returns Returns a promise that resolves to true once the panel is closed, or false when its guard
   * cancelled the close, or the panel is the main group's.
   */
  public async requestClose(panelId: string): Promise<boolean> {
    if (this.isFixed(panelId)) {
      return false;
    }
    const panel: DockPanel | undefined = this.panels.get(panelId);
    if (panel?.confirmClose !== undefined && !(await panel.confirmClose())) {
      this.log.debug('DockState', `Close of panel '${panelId}' cancelled by guard`);
      return false;
    }
    this.log.info('DockState', `Closed panel '${panelId}'`);
    this.release(panelId);
    return true;
  }

  /**
   * Removes a panel the user has chosen to close — its unsaved changes already saved or discarded —
   * recording that it was let go on purpose, so the host may release what it holds. A panel that
   * merely leaves the layout (undone away, or dropped by a rebuilt tree) is not released this way, and
   * a host keeping unsaved work puts it back (see {@link restore}).
   * @param panelId The identifier of the panel to close.
   */
  public release(panelId: string): void {
    if (this.isFixed(panelId)) {
      return;
    }
    if (this.keepsPlaceOf(panelId)) {
      this.availability.close(panelId);
      return;
    }
    this.released.add(panelId);
    this.removeFromLayout(panelId);
  }

  /**
   * Opens a panel: brings it to the front of its group where it is, or puts it where the dock's own layout
   * has it when the layout does not hold it. Does nothing for a panel neither knows. A panel that may be
   * in a floating or pop-out window is opened through {@link import('./dock-reveal').DockReveal.open}.
   * @param panelId The identifier of the panel.
   */
  public open(panelId: string): void {
    this.availability.open(panelId);
    const placed: DockNode = placeAsIn(this.tree(), this.createLayout(), panelId);
    if (placed !== this.tree()) {
      this.commit(placed);
    }
    const stack: StackNode | null = findStackOfPanel(this.tree(), panelId);
    if (stack !== null) {
      this.setActive(stack.id, panelId);
    }
  }

  /**
   * Determines whether a panel is open in the layout: held by it, and not closed there.
   * @param panelId The identifier of the panel.
   * @returns Returns true when it is.
   */
  public isOpen(panelId: string): boolean {
    return findStackOfPanel(this.tree(), panelId) !== null && !this.availability.isClosed(panelId);
  }

  /**
   * Gets the side of the main group a panel starts on.
   * @param panelId The identifier of the panel.
   * @returns Returns the side, or null when the dock's own layout lacks the panel or a main group.
   */
  public startingSideOf(panelId: string): DockSide | null {
    const own: DockNode = this.createLayout();
    const home: StackNode | null = findStackOfPanel(own, panelId);
    return home === null ? null : (sideOfMain(own, home.id)?.side ?? null);
  }

  /**
   * Moves a panel to where the dock's own layout has it, beside its neighbours there where they are.
   * @param panelId The identifier of the panel.
   */
  public returnToStart(panelId: string): void {
    this.log.info('DockState', `Returning panel '${panelId}' to its starting place`);
    this.commit(placeAtStart(removeFromLayout(this.tree(), panelId), this.createLayout(), panelId));
  }

  /**
   * Determines whether closing a panel keeps its place: a tool panel the dock's own layout knows, in a
   * dock that keeps its closed panels' places.
   * @param panelId The identifier of the panel.
   * @returns Returns true when it does.
   */
  private keepsPlaceOf(panelId: string): boolean {
    return (
      this.availability.keepsPlaces &&
      this.knownPanelIds.has(panelId) &&
      findStackOfPanel(this.tree(), panelId)?.role === 'tool'
    );
  }

  /**
   * Records panels as let go on purpose without removing them here, for a caller about to replace the
   * whole tree once their unsaved changes have been resolved (a layout switch).
   * @param panelIds The identifiers of the panels to record.
   */
  public markReleased(panelIds: readonly string[]): void {
    for (const panelId of panelIds) {
      this.released.add(panelId);
    }
  }

  /**
   * Determines whether a panel was let go on purpose (see {@link release}). The record lasts until
   * the panel is back in the layout, since some panels stay registered after closing.
   * @param panelId The identifier of the panel.
   * @returns Returns true when the panel was closed by choice.
   */
  public isReleased(panelId: string): boolean {
    return this.released.has(panelId);
  }

  /**
   * Puts documents back into the layout — its well, or a fresh well beside the centre — without
   * recording an undo step: it repairs the tree the user is looking at rather than changing it, so
   * undo and redo still step through their own history.
   * @param panelIds The identifiers of the document panels to put back.
   */
  public restore(panelIds: readonly string[]): void {
    this.log.warn('DockState', 'Putting back documents with unsaved changes', panelIds);
    this.tree.set(seatDocuments(this.tree(), panelIds, panelIds[0] ?? null, this.wellSplit()));
  }

  /**
   * Closes several panels in turn, each through {@link requestClose} so every document with unsaved
   * changes gets its own save, discard, or cancel prompt. Cancelling a prompt stops the whole run:
   * that panel and every panel after it stay open, and the ones already closed stay closed.
   * @param panelIds The identifiers of the panels to close, in the order to close them.
   * @returns Returns a promise that resolves once the run has finished or been cancelled.
   */
  public async requestCloseAll(panelIds: readonly string[]): Promise<void> {
    for (const panelId of panelIds) {
      if (!(await this.requestClose(panelId))) {
        return;
      }
    }
  }

  /**
   * Removes a whole stack from the layout, collapsing the tree around it. The call is ignored when
   * removing the stack would empty the entire layout, or the stack is the main group.
   * @param stackId The identifier of the stack to remove.
   */
  public removeStack(stackId: string): void {
    const stack: DockNode | null = findNode(this.tree(), stackId);
    if (stack !== null && isStackNode(stack) && (stack.role === 'main' || stack.locked === true)) {
      return;
    }
    const next: DockNode | null = removeNode(this.tree(), stackId);
    if (next !== null) {
      this.commit(next);
    }
  }

  /**
   * Docks a stack of panels first-class against an application edge, used to re-dock an auto-hidden
   * stack.
   * @param panels The identifiers of the panels the stack holds.
   * @param role The role of the stack.
   * @param side The edge to dock against.
   * @param active The identifier of the panel to activate, or null for the first panel.
   */
  public dockStackToEdge(
    panels: readonly string[],
    role: StackRole,
    side: DockSide,
    active: string | null,
  ): void {
    const stack: StackNode = mkStack(role, panels);
    const withActive: StackNode = active !== null ? { ...stack, active } : stack;
    this.commit(dockNodeEdge(this.tree(), withActive, side));
  }

  /**
   * Activates a panel within a stack.
   * @param stackId The identifier of the stack whose active panel changes.
   * @param panelId The identifier of the panel to activate.
   */
  public setActive(stackId: string, panelId: string): void {
    // Activating a tab is a focus change, not a layout mutation, so it bypasses the undo history:
    // undo/redo restore whole arrangements, not which tab was last looked at.
    this.tree.set(setActive(this.tree(), stackId, panelId));
  }

  /**
   * Collapses or expands a tool stack in place, keeping its slot and weight so it restores exactly.
   * @param stackId The identifier of the stack to collapse or expand.
   * @param collapsed Whether the stack should be collapsed.
   * @param side The edge the stack is hugging as it collapses, remembered so its strip keeps that
   * edge when the tree is rearranged around it; omitted when the edge is unknown.
   */
  public setCollapsed(stackId: string, collapsed: boolean, side?: DockSide): void {
    const stack: DockNode | null = findNode(this.tree(), stackId);
    if (stack !== null && isStackNode(stack) && stack.locked === true) {
      return;
    }
    this.commit(setCollapsed(this.tree(), stackId, collapsed, side));
  }

  /**
   * Reorders a panel within its stack, used to commit a tab drag inside a group.
   * @param stackId The identifier of the stack whose tabs reorder.
   * @param fromIndex The current index of the panel.
   * @param toIndex The index the panel should occupy after the move.
   */
  public reorderTab(stackId: string, fromIndex: number, toIndex: number): void {
    this.commit(reorderTab(this.tree(), stackId, fromIndex, toIndex));
  }

  /**
   * Moves a panel into a stack at a given index, used to commit a tab drag between groups.
   * @param panelId The identifier of the panel to move.
   * @param targetStackId The identifier of the stack to move the panel into.
   * @param targetIndex The index the panel should occupy in the target stack.
   */
  public movePanel(panelId: string, targetStackId: string, targetIndex: number): void {
    const source: StackNode | null = findStackOfPanel(this.tree(), panelId);
    const target: DockNode | null = findNode(this.tree(), targetStackId);
    if (
      source?.id !== targetStackId &&
      (source?.locked === true ||
        (target !== null && isStackNode(target) && target.locked === true))
    ) {
      return;
    }
    this.commit(movePanel(this.tree(), panelId, targetStackId, targetIndex));
  }

  /**
   * Moves every panel of one stack into another as tabs, used to commit a whole-group drag onto the
   * centre guide. The move is one mutation, so a single undo puts the group back.
   * @param sourceStackId The identifier of the stack whose panels move.
   * @param targetStackId The identifier of the stack they move into.
   */
  public tabStackInto(sourceStackId: string, targetStackId: string): void {
    this.log.info('DockState', `Moved stack '${sourceStackId}' into stack '${targetStackId}'`);
    this.commit(tabStackInto(this.tree(), sourceStackId, targetStackId));
  }

  /**
   * Occupies the empty primary (centre) well with a whole tool group, flipping the centre slot to
   * hold it. Used when a tool group is dropped on the blank centre.
   * @param sourceStackId The identifier of the tool stack to move.
   * @param targetStackId The identifier of the primary well to occupy.
   */
  public occupyWellWithStack(sourceStackId: string, targetStackId: string): void {
    this.log.info('DockState', `Stack '${sourceStackId}' occupied well '${targetStackId}'`);
    this.commit(occupyWellWithStack(this.tree(), sourceStackId, targetStackId));
  }

  /**
   * Docks a whole stack beside another as a new sibling group, used to commit a whole-group drag
   * onto a split guide.
   * @param sourceStackId The identifier of the stack to move.
   * @param targetStackId The identifier of the stack to dock beside.
   * @param side The side of the target the moved group docks against.
   */
  public splitStackBeside(sourceStackId: string, targetStackId: string, side: DockSide): void {
    this.log.info(
      'DockState',
      `Docked stack '${sourceStackId}' to the ${side} of stack '${targetStackId}'`,
    );
    this.commit(splitStackBeside(this.tree(), sourceStackId, targetStackId, side));
  }

  /**
   * Docks a whole tool stack first-class against an application edge, used to commit a whole-group
   * drag onto an edge guide.
   * @param sourceStackId The identifier of the stack to move.
   * @param side The edge to dock against.
   */
  public dockStackEdge(sourceStackId: string, side: DockSide): void {
    this.log.info('DockState', `Docked stack '${sourceStackId}' to ${side} edge`);
    this.commit(dockStackEdge(this.tree(), sourceStackId, side));
  }

  /**
   * Replaces the flex-grow weights of a split, used to commit a splitter drag.
   * @param splitId The identifier of the split whose weights change.
   * @param sizes The new flex-grow weight of each child.
   */
  public setSizes(splitId: string, sizes: readonly number[]): void {
    this.commit(setSizes(this.tree(), splitId, sizes));
  }

  /**
   * Sets the size a divider gave a node that keeps one in pixels.
   * @param nodeId The identifier of the node.
   * @param size The size in pixels.
   */
  public setNodeSize(nodeId: string, size: number): void {
    this.commit(setNodeSize(this.tree(), nodeId, size));
  }

  /**
   * Fills the layout's row of lanes with exactly the lanes given (#1689), as its view's content comes and
   * goes. Like choosing a tab, it is no rearrangement: it records no undo step, and is not remembered.
   * @param lanes The lanes, in order.
   */
  public setLanes(lanes: readonly DockLane[]): void {
    const next: DockNode = setLanes(this.tree(), lanes);
    if (next !== this.tree()) {
      this.log.debug('DockState', `Set ${lanes.length} lane(s)`);
      this.tree.set(next);
    }
  }

  /**
   * Restores the seeded default layout, discarding the current arrangement. Documents named to carry
   * are seated in the new layout's well in the same commit, so one undo restores the whole switch;
   * when the new layout has no well they are left out, and the caller is expected to have resolved
   * their unsaved changes first.
   * @param carry The identifiers of the document panels to carry into the new layout's well.
   * @param active The carried panel to make the well's active tab, or null to keep the well's own.
   */
  public reset(carry: readonly string[] = [], active: string | null = null): void {
    this.log.info('DockState', `Reset layout to seeded default`, this.persistKey, carry.length);
    this.availability.reset();
    this.commit(carryIntoWell(this.createLayout(), carry, active));
  }

  /**
   * Restores the most recent layout from before the last structural mutation. Does nothing when
   * there is no history to undo.
   */
  public undo(): void {
    const past: readonly DockNode[] = this.past();
    if (past.length === 0) {
      return;
    }
    const previous: DockNode = past[past.length - 1];
    this.log.debug('DockState', 'Undo layout change');
    this.past.set(past.slice(0, -1));
    this.future.set([this.tree(), ...this.future()]);
    this.rearrange(previous);
  }

  /**
   * Reapplies the most recently undone layout. Does nothing when there is nothing to redo.
   */
  public redo(): void {
    const future: readonly DockNode[] = this.future();
    if (future.length === 0) {
      return;
    }
    const next: DockNode = future[0];
    this.log.debug('DockState', 'Redo layout change');
    this.future.set(future.slice(1));
    this.past.set([...this.past(), this.tree()]);
    this.rearrange(next);
  }

  /**
   * Captures the current layout as a memento, then applies the next one. The undo stack is bounded to
   * {@link LAYOUT_HISTORY_DEPTH} (oldest snapshots dropped), and any redo history is discarded because a
   * fresh mutation forks a new future.
   * @param next The layout tree to apply.
   */
  private commit(next: DockNode): void {
    const history: readonly DockNode[] = [...this.past(), this.tree()];
    this.past.set(history.slice(-LAYOUT_HISTORY_DEPTH));
    this.future.set([]);
    this.rearrange(next);
  }

  /**
   * Applies a rearranged layout, remembering it for the docks with this one's key that open next.
   * @param next The layout tree to apply.
   */
  private rearrange(next: DockNode): void {
    this.tree.set(next);
    if (this.availability.keepsPlaces) {
      this.persist(next);
    }
  }

  /**
   * Stores a layout under the dock's key, when it has one.
   * @param tree The layout.
   */
  private persist(tree: DockNode): void {
    if (this.persistKey !== null) {
      this.store.set<DockNode>(`dock.layout.${this.persistKey}`, tree);
    }
  }

  /**
   * Builds a fresh layout tree from the blueprint, or the built-in workspace default when no
   * blueprint was provided.
   * @returns Returns a fresh layout tree.
   */
  private createLayout(): DockNode {
    return this.blueprint !== null ? this.blueprint.createLayout() : defaultLayout();
  }

  /**
   * Restores the persisted layout for this dock, pruned to the panels still known this session, and
   * falls back to a fresh layout when there is no key, nothing persisted, or nothing usable survives.
   * @returns Returns the layout to seed the tree with.
   */
  private loadLayout(): DockNode {
    if (this.persistKey === null) {
      return this.createLayout();
    }
    const raw: unknown = this.store.get<unknown>(`dock.layout.${this.persistKey}`, null);
    const own: DockNode = this.createLayout();
    const restored: DockNode | null = restoreLayout(
      raw,
      this.knownPanelIds,
      firstStackOfRole(own, 'main'),
    );
    if (restored !== null) {
      this.log.info('DockState', `Restored persisted layout '${this.persistKey}'`);
      // A dock that keeps its panels' places holds them all, so one this arrangement has never seen goes
      // where the dock's own layout has it.
      return this.availability.keepsPlaces
        ? collectPanelIds(own).reduce(
            (tree: DockNode, id: string): DockNode => placeAsIn(tree, own, id),
            restored,
          )
        : restored;
    }
    this.log.info('DockState', `No usable persisted layout '${this.persistKey}'; seeding fresh`);
    return this.createLayout();
  }
}
