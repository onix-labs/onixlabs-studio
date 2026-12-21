import { SplitDirection } from '@shared/angular/components/split-panel/split-direction';
import {
  axisOf,
  DockLane,
  DockNode,
  DockSide,
  isSplitNode,
  isStackNode,
  mkLane,
  mkSplit,
  mkStack,
  SplitNode,
  StackNode,
  StackRole,
} from './dock-node';

/**
 * Computes the arithmetic mean of a list of weights, used when sizing a newly inserted child so it
 * claims an average share of its split.
 * @param values The weights to average.
 * @returns Returns the mean of the values, or one when the list is empty.
 */
function average(values: readonly number[]): number {
  if (values.length === 0) {
    return 1;
  }
  return values.reduce((total: number, value: number): number => total + value, 0) / values.length;
}

/**
 * Determines whether a dock side places the new node before the existing node in document order.
 * @param side The side a panel is docking against.
 * @returns Returns `true` for the `left` and `top` sides; otherwise, `false`.
 */
function isBefore(side: DockSide): boolean {
  return side === 'left' || side === 'top';
}

/**
 * Finds the node with the given identifier anywhere in the tree.
 * @param tree The root of the tree to search.
 * @param id The identifier of the node to find.
 * @returns Returns the matching node, or `null` when no node has the identifier.
 */
export function findNode(tree: DockNode, id: string): DockNode | null {
  if (tree.id === id) {
    return tree;
  }
  if (isStackNode(tree)) {
    return null;
  }
  for (const child of tree.children) {
    const found: DockNode | null = findNode(child, id);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Finds the stack that currently holds the given panel.
 * @param tree The root of the tree to search.
 * @param panelId The identifier of the panel to locate.
 * @returns Returns the stack holding the panel, or `null` when the panel is not in the tree.
 */
export function findStackOfPanel(tree: DockNode, panelId: string): StackNode | null {
  if (isStackNode(tree)) {
    return tree.panels.includes(panelId) ? tree : null;
  }
  for (const child of tree.children) {
    const found: StackNode | null = findStackOfPanel(child, panelId);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Finds the first stack of the given role in depth-first order.
 * @param tree The root of the tree to search.
 * @param role The role to find.
 * @returns Returns the first matching stack, or null when none exists.
 */
export function firstStackOfRole(tree: DockNode, role: StackRole): StackNode | null {
  if (isStackNode(tree)) {
    return tree.role === role ? tree : null;
  }
  for (const child of tree.children) {
    const found: StackNode | null = firstStackOfRole(child, role);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Finds the layout's right-hand tool group: the tool stack at the right-hand end of a row — where the
 * Agent sits in the Default and Version Control layouts, whether that row is the whole layout or sits
 * above a bottom strip that runs under it (the Error List beneath both the well and the Agent).
 *
 * The search follows the right-most column down. A row's last child counts when it is a tool stack
 * that is not the layout's primary slot; when it is a split, the search goes into it. Within a column
 * only rows are searched, top first, so a strip spanning the whole width — a stack straight in a column
 * — is never taken for a right-hand group. A layout whose right-most column has no such row (the
 * Agentic Engineering layout's agent-over-bottom-strip, the Agent being the primary slot) has none, and
 * a caller that wants one docks a new stack against the right edge instead.
 * @param tree The root of the tree to search.
 * @returns Returns the right-hand tool stack, or null when the layout has none.
 */
export function rightHandToolStack(tree: DockNode): StackNode | null {
  if (isStackNode(tree)) {
    return null;
  }
  if (tree.dir === 'row') {
    const last: DockNode | undefined = tree.children.at(-1);
    if (last === undefined) {
      return null;
    }
    if (isStackNode(last)) {
      return last.role === 'tool' && last.primary !== true && tree.children.length > 1
        ? last
        : null;
    }
    return rightHandToolStack(last);
  }
  for (const child of tree.children) {
    const found: StackNode | null = rightHandToolStack(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Collects the ids of every panel present anywhere in the tree.
 * @param tree The root of the tree to search.
 * @returns Returns the panel ids in depth-first order.
 */
export function collectPanelIds(tree: DockNode): string[] {
  if (isStackNode(tree)) {
    return [...tree.panels];
  }
  return tree.children.flatMap((child: DockNode): string[] => collectPanelIds(child));
}

/**
 * Counts the stacks of the given role in the tree.
 * @param tree The root of the tree to search.
 * @param role The role to count.
 * @returns Returns the number of stacks with the role.
 */
export function countStacks(tree: DockNode, role: StackRole): number {
  if (isStackNode(tree)) {
    return tree.role === role ? 1 : 0;
  }
  return tree.children.reduce(
    (total: number, child: DockNode): number => total + countStacks(child, role),
    0,
  );
}

/**
 * Replaces the node with the given identifier, returning a new tree that shares every untouched
 * subtree with the original. The tree is returned unchanged when the identifier is not found.
 * @param tree The root of the tree to transform.
 * @param id The identifier of the node to replace.
 * @param replacement The node to substitute in its place.
 * @returns Returns the transformed tree.
 */
export function replaceNode(tree: DockNode, id: string, replacement: DockNode): DockNode {
  if (tree.id === id) {
    return replacement;
  }
  if (isStackNode(tree)) {
    return tree;
  }
  let changed: boolean = false;
  const children: DockNode[] = tree.children.map((child: DockNode): DockNode => {
    const next: DockNode = replaceNode(child, id, replacement);
    if (next !== child) {
      changed = true;
    }
    return next;
  });
  return changed ? { ...tree, children } : tree;
}

/**
 * Removes the node with the given identifier and collapses the layout around the hole: an empty
 * split is removed (recursing into its parent) and a split left with a single child is replaced by
 * that child (single-child promotion). Untouched subtrees are shared with the original tree.
 * @param tree The root of the tree to transform.
 * @param id The identifier of the node to remove.
 * @returns Returns the transformed tree, or `null` when removing the node empties the whole tree.
 */
export function removeNode(tree: DockNode, id: string): DockNode | null {
  if (tree.id === id) {
    return null;
  }
  if (isStackNode(tree)) {
    return tree;
  }
  let changed: boolean = false;
  const children: DockNode[] = [];
  const sizes: number[] = [];
  tree.children.forEach((child: DockNode, index: number): void => {
    const next: DockNode | null = removeNode(child, id);
    if (next === null) {
      changed = true;
      return;
    }
    if (next !== child) {
      changed = true;
    }
    children.push(next);
    sizes.push(tree.sizes[index]);
  });
  if (!changed) {
    return tree;
  }
  // A row of lanes stays one however few it holds: its view fills it again.
  if (tree.lanes === true) {
    return { ...tree, children, sizes };
  }
  if (children.length === 0) {
    return null;
  }
  if (children.length === 1) {
    return withSize(children[0], tree.size);
  }
  return { ...tree, children, sizes };
}

/**
 * Gives a node the size of the one whose place it takes, in place of any it had: that was along another
 * split.
 * @param node The node.
 * @param size The size in pixels, or undefined for none.
 * @returns Returns the node with the size.
 */
export function withSize(node: DockNode, size: number | undefined): DockNode {
  if (node.size === size) {
    return node;
  }
  const next: DockNode = { ...node };
  delete (next as { size?: number }).size;
  return size === undefined ? next : { ...next, size };
}

/**
 * Sets the size a divider gave a node along its parent split. The call is ignored when the node does not
 * exist.
 * @param tree The root of the tree to transform.
 * @param nodeId The identifier of the node.
 * @param size The size in pixels.
 * @returns Returns the transformed tree.
 */
export function setNodeSize(tree: DockNode, nodeId: string, size: number): DockNode {
  const node: DockNode | null = findNode(tree, nodeId);
  return node === null ? tree : replaceNode(tree, nodeId, withSize(node, size));
}

/**
 * Finds the primary (centre) slot: the single stack flagged {@link StackNode.primary}.
 * @param tree The root of the tree to search.
 * @returns Returns the primary stack, or null when none is flagged.
 */
export function findPrimaryStack(tree: DockNode): StackNode | null {
  if (isStackNode(tree)) {
    return tree.primary === true ? tree : null;
  }
  for (const child of tree.children) {
    const found: StackNode | null = findPrimaryStack(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Finds the stack that collapsed to give a document well its space (see {@link StackNode.yielded}).
 * @param tree The root of the tree to search.
 * @returns Returns the yielded stack, or null when none has.
 */
function findYieldedStack(tree: DockNode): StackNode | null {
  if (isStackNode(tree)) {
    return tree.yielded === true ? tree : null;
  }
  for (const child of tree.children) {
    const found: StackNode | null = findYieldedStack(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Expands a stack in place, forgetting the edge it hugged while collapsed and that it collapsed to
 * make way for documents.
 * @param stack The stack to expand.
 * @returns Returns the expanded copy.
 */
function expanded(stack: StackNode): StackNode {
  const next: StackNode = { ...stack, collapsed: false };
  delete (next as { side?: DockSide }).side;
  delete (next as { yielded?: boolean }).yielded;
  return next;
}

/**
 * Finds the first document well other than the one with the given id, used to hand the centre anchor
 * to a survivor when the primary slot is pruned.
 * @param tree The root of the tree to search.
 * @param exceptId The identifier of the well to skip.
 * @returns Returns the first other document well, or null when none exists.
 */
function firstDocumentWellExcept(tree: DockNode, exceptId: string): StackNode | null {
  if (isStackNode(tree)) {
    return tree.role === 'document' && tree.id !== exceptId ? tree : null;
  }
  for (const child of tree.children) {
    const found: StackNode | null = firstDocumentWellExcept(child, exceptId);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Removes a stack from the tree once it is empty, keeping exactly one documents-home so documents
 * always have somewhere to open. An empty stack prunes — collapsing its split so a sibling fills the
 * freed space — as long as a home survives elsewhere: another document well, or an EXPANDED primary
 * (centre) slot. A collapsed primary is no home: it is a thin gutter strip that cannot fill the space
 * the well gives up, so pruning in its favour would leave the centre holding nothing at all and
 * re-home the strip onto whatever axis the promoted split happens to run along. When the pruned stack
 * was itself the centre anchor, the anchor is first handed to a surviving document well, so the
 * layout keeps exactly one primary slot. Only when this stack is the last home is it kept: a
 * tool-occupied primary centre reverts to an empty document well (so the centre keeps a hoverable
 * blank target and a place to seat a document), and a lone empty well is left as-is. A non-empty
 * stack is untouched.
 * @param tree The root of the tree to transform.
 * @param stack The stack to consider pruning.
 * @returns Returns the transformed tree.
 */
export function pruneStack(tree: DockNode, stack: StackNode): DockNode {
  if (stack.panels.length > 0) {
    return tree;
  }
  // The last well emptying gives the space back to a panel that collapsed to make way for it: the
  // panel expands, and so becomes the home the well can prune in favour of.
  let working: DockNode = tree;
  const yielded: StackNode | null = findYieldedStack(tree);
  if (stack.role === 'document' && yielded !== null && countStacks(tree, 'document') === 1) {
    working = replaceNode(tree, yielded.id, expanded(yielded));
  }
  return pruneEmptyStack(working, stack);
}

/**
 * Removes an empty stack from the tree, or keeps it as the last documents-home (see
 * {@link pruneStack}).
 * @param tree The root of the tree to transform.
 * @param stack The empty stack to consider pruning.
 * @returns Returns the transformed tree.
 */
function pruneEmptyStack(tree: DockNode, stack: StackNode): DockNode {
  // Does a documents-home survive removing this empty stack? Either another document well, or another
  // primary (centre) slot that can host a document. A collapsed primary is discounted: it is a gutter
  // strip, so it can neither host a document nor take over the space this stack would give up.
  const otherDocumentWell: boolean =
    countStacks(tree, 'document') - (stack.role === 'document' ? 1 : 0) > 0;
  const primary: StackNode | null = findPrimaryStack(tree);
  const otherPrimary: boolean =
    primary !== null && primary.id !== stack.id && primary.collapsed !== true;

  // A layout built around a row of lanes (#1689) opens no documents, and so needs no home for them.
  // Only a stack that IS the documents-home — a well, or the centre a tool occupies — is kept as one:
  // a layout of tool groups alone, as a pop-out window's is, never had a home to keep, and an emptied
  // group there prunes so its neighbour fills the space, rather than lingering as an empty well.
  const isHome: boolean = stack.role === 'document' || stack.primary === true;
  if (isHome && !otherDocumentWell && !otherPrimary && findLanes(tree) === null) {
    // The last documents-home: keep it. A tool-occupied primary centre reverts to an empty well.
    return stack.role === 'document'
      ? tree
      : replaceNode(tree, stack.id, { ...stack, role: 'document', active: null });
  }

  // A home survives elsewhere, so this empty stack prunes and its sibling fills. If it held the
  // centre anchor, pass the anchor to a surviving document well first so one primary slot remains.
  let next: DockNode = tree;
  if (stack.primary === true) {
    const heir: StackNode | null = firstDocumentWellExcept(tree, stack.id);
    if (heir !== null) {
      next = replaceNode(next, heir.id, { ...heir, primary: true });
    }
  }
  return removeNode(next, stack.id) ?? tree;
}

/**
 * Occupies the empty primary well with a tool: flips the centre slot's role from `document` to
 * `tool` in place (keeping its id, position and primary flag) and seats the panel in it. This is how
 * a tool dropped on the blank centre comes to fill it without ever joining the well's tab strip. The
 * call is ignored unless the target is the empty primary document well.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the primary well to occupy.
 * @param panelId The identifier of the tool panel to seat in the centre.
 * @returns Returns the transformed tree.
 */
export function occupyWell(tree: DockNode, stackId: string, panelId: string): DockNode {
  const target: DockNode | null = findNode(tree, stackId);
  if (
    target === null ||
    !isStackNode(target) ||
    target.role !== 'document' ||
    target.panels.length > 0
  ) {
    return tree;
  }
  return replaceNode(tree, stackId, {
    ...target,
    role: 'tool',
    panels: [panelId],
    active: panelId,
  });
}

/**
 * Identifies where a document well split off a tool-occupied centre goes: `row` beside the tool (on
 * its left), `col` above it, or `collapse` beside it with the tool collapsed to a strip on the right,
 * so the well takes the whole space and the tool can still be peeked at.
 */
export type WellSplit = 'row' | 'col' | 'collapse';

/**
 * Splits a fresh document well off a tool-occupied centre: wraps the occupied stack in a new split
 * with the well (holding the given document) first, at an even 50/50 share — side by side, stacked,
 * or with the tool collapsed out of the way, as the placement says. The centre anchor stays on the
 * tool, so the well is an ordinary (non-primary) well — closing its last document prunes it and lets
 * the tool refill the centre (expanding it again, when it collapsed for the well), mirroring how two
 * split document wells collapse. This runs when a document is opened while a tool holds the centre and
 * no well exists. The call is ignored when the target is not a stack.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the tool-occupied centre to split against.
 * @param panelId The identifier of the document panel to seat in the new well.
 * @param placement Where the well goes relative to the tool.
 * @returns Returns the transformed tree.
 */
export function splitWellBeside(
  tree: DockNode,
  stackId: string,
  panelId: string,
  placement: WellSplit = 'row',
): DockNode {
  const target: DockNode | null = findNode(tree, stackId);
  if (target === null || !isStackNode(target)) {
    return tree;
  }
  const well: StackNode = mkStack('document', [panelId], false);
  // Wrap the (still primary) tool stack in a fresh split, well first, both at weight one (50/50),
  // regardless of the parent's orientation — so the ratio is exactly the documented default.
  if (placement === 'collapse' && target.role === 'main') {
    // A main group never collapses, so the well goes beside it.
    return replaceNode(tree, stackId, wrap(target, well, 'row', true));
  }
  if (placement === 'collapse') {
    // A tool already collapsed keeps its own edge, and is not the one to hand the space back to.
    const tool: StackNode =
      target.collapsed === true
        ? target
        : { ...target, collapsed: true, side: 'right', yielded: true };
    return replaceNode(tree, stackId, wrap(tool, well, 'row', true));
  }
  return replaceNode(tree, stackId, wrap(target, well, placement, true));
}

/**
 * Finds the document well a layout opens documents in: the primary (centre) slot when it is a well,
 * otherwise the first well in depth-first order.
 * @param tree The root of the tree to search.
 * @returns Returns the well, or null when the layout has none (a tool holds the centre).
 */
export function findDocumentWell(tree: DockNode): StackNode | null {
  const primary: StackNode | null = findPrimaryStack(tree);
  return primary?.role === 'document' ? primary : firstStackOfRole(tree, 'document');
}

/**
 * Seats documents carried over from another layout as tabs in this layout's well, after any it
 * already holds, so switching layout moves the open documents rather than closing them. A panel the
 * well already holds is not added twice.
 * @param tree The root of the tree to transform.
 * @param panelIds The identifiers of the document panels to carry, in tab order.
 * @param active The carried panel to make the well's active tab, or null to keep the well's own.
 * @returns Returns the transformed tree, or the original tree when there is nothing to carry or the
 * layout has no well.
 */
export function carryIntoWell(
  tree: DockNode,
  panelIds: readonly string[],
  active: string | null,
): DockNode {
  const well: StackNode | null = findDocumentWell(tree);
  if (well === null) {
    return tree;
  }
  const carried: readonly string[] = panelIds.filter(
    (panelId: string): boolean => !well.panels.includes(panelId),
  );
  if (carried.length === 0) {
    return tree;
  }
  const panels: readonly string[] = [...well.panels, ...carried];
  const nextActive: string | null =
    active !== null && panels.includes(active) ? active : (well.active ?? carried[0]);
  return replaceNode(tree, well.id, { ...well, panels, active: nextActive });
}

/**
 * Seats documents in the layout wherever it holds documents: its well, or, when a tool holds the
 * centre and there is no well, a fresh well split beside the centre (as opening a document there
 * does). Used to put back documents that must not leave the layout.
 * @param tree The root of the tree to transform.
 * @param panelIds The identifiers of the document panels to seat, in tab order.
 * @param active The panel to make the well's active tab, or null to keep the well's own.
 * @param placement Where a fresh well goes relative to the centre (see {@link splitWellBeside}).
 * @returns Returns the transformed tree, or the original tree when there is nothing to seat or no
 * stack to seat it beside.
 */
export function seatDocuments(
  tree: DockNode,
  panelIds: readonly string[],
  active: string | null,
  placement: WellSplit = 'row',
): DockNode {
  if (panelIds.length === 0) {
    return tree;
  }
  if (findDocumentWell(tree) !== null) {
    return carryIntoWell(tree, panelIds, active);
  }
  const centre: StackNode | null = findPrimaryStack(tree) ?? firstStackOfRole(tree, 'tool');
  if (centre === null) {
    return tree;
  }
  const [first, ...rest] = panelIds;
  return carryIntoWell(splitWellBeside(tree, centre.id, first, placement), rest, active);
}

/**
 * Adds a panel as a tab in the given stack and makes it active.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the stack to tab into.
 * @param panelId The identifier of the panel to add.
 * @returns Returns the transformed tree, or the original tree when the stack does not exist or is the
 * main group, which nothing joins.
 */
export function tabInto(tree: DockNode, stackId: string, panelId: string): DockNode {
  const target: DockNode | null = findNode(tree, stackId);
  if (target === null || !isStackNode(target) || target.role === 'main') {
    return tree;
  }
  const updated: StackNode = { ...target, panels: [...target.panels, panelId], active: panelId };
  return replaceNode(tree, stackId, updated);
}

/**
 * Activates a panel within a stack. The call is ignored when the stack or panel does not exist.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the stack whose active panel changes.
 * @param panelId The identifier of the panel to activate.
 * @returns Returns the transformed tree.
 */
export function setActive(tree: DockNode, stackId: string, panelId: string): DockNode {
  const target: DockNode | null = findNode(tree, stackId);
  if (target === null || !isStackNode(target) || !target.panels.includes(panelId)) {
    return tree;
  }
  return replaceNode(tree, stackId, { ...target, active: panelId });
}

/**
 * Collapses or expands a stack in place. A collapsed tool stack keeps its slot and weight in the
 * tree, so expanding it restores its exact position and size. Collapsing also records the edge the
 * stack was hugging at the time, so its strip keeps that edge as the tree is rearranged around it
 * (see {@link StackNode.side}); expanding forgets it again. The call is ignored when the stack does
 * not exist, or is not a tool stack (nothing else collapses).
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the stack to collapse or expand.
 * @param collapsed Whether the stack should be collapsed.
 * @param side The edge the stack is hugging as it collapses, or undefined when it is unknown.
 * @returns Returns the transformed tree.
 */
export function setCollapsed(
  tree: DockNode,
  stackId: string,
  collapsed: boolean,
  side?: DockSide,
): DockNode {
  const target: DockNode | null = findNode(tree, stackId);
  if (target === null || !isStackNode(target) || target.role !== 'tool') {
    return tree;
  }
  if ((target.collapsed ?? false) === collapsed) {
    return tree;
  }
  // Drop any previously remembered edge before re-adding it, so expanding leaves no stale side behind.
  const next: StackNode = { ...target, collapsed };
  delete (next as { side?: DockSide }).side;
  // Collapsed or expanded by hand, the stack is no longer one waiting for the documents to leave.
  delete (next as { yielded?: boolean }).yielded;
  return replaceNode(tree, stackId, collapsed && side !== undefined ? { ...next, side } : next);
}

/**
 * Wraps a node in a new split so that a new sibling docks beside it along the given axis. The split takes
 * the node's place, and so its size.
 * @param target The existing node to dock beside.
 * @param sibling The new node to place alongside it.
 * @param dir The orientation of the wrapping split.
 * @param before Whether the sibling precedes the target in document order.
 * @returns Returns the new split node.
 */
function wrap(target: DockNode, sibling: DockNode, dir: SplitDirection, before: boolean): DockNode {
  const inner: DockNode = withSize(target, undefined);
  return withSize(mkSplit(dir, before ? [sibling, inner] : [inner, sibling], [1, 1]), target.size);
}

/**
 * Inserts a new stack beside the target stack. When the target's parent already runs along the
 * required axis the new stack is inserted as a sibling; otherwise the target is wrapped in a new
 * split. When the target is the tree root, the whole tree is wrapped.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the stack to dock beside.
 * @param panelId The identifier of the panel to place in the new stack.
 * @param side The side of the target the new stack docks against.
 * @param role The role of the new stack.
 * @returns Returns the transformed tree, or the original tree when the target does not exist.
 */
export function splitStack(
  tree: DockNode,
  stackId: string,
  panelId: string,
  side: DockSide,
  role: StackRole,
): DockNode {
  if (findNode(tree, stackId) === null) {
    return tree;
  }
  return insertNodeBeside(tree, stackId, mkStack(role, [panelId]), side);
}

/**
 * Splits a tab out of its group into a new group of the same role beside it, on the given side — the
 * move a tab's Split to Top, Bottom, Left and Right commands make, and the one dragging the tab onto
 * its own group's split guide commits. The call is ignored when the panel is not in the layout, or is
 * its group's only tab: splitting that out would leave nothing behind to split beside.
 * @param tree The root of the tree to transform.
 * @param panelId The identifier of the panel to split out.
 * @param side The side of its group the new group docks against.
 * @returns Returns the transformed tree.
 */
export function splitPanelOut(tree: DockNode, panelId: string, side: DockSide): DockNode {
  const stack: StackNode | null = findStackOfPanel(tree, panelId);
  if (stack === null || stack.panels.length <= 1) {
    return tree;
  }
  return splitStack(removeFromLayout(tree, panelId), stack.id, panelId, side, stack.role);
}

/**
 * Places an already-built node beside the target node on the given side, wrapping the whole tree
 * when the target is the root. Shared by the single-panel split and the whole-group split, so both
 * land in exactly the same place for a given side.
 * @param tree The root of the tree to transform.
 * @param targetId The identifier of the node to dock beside.
 * @param node The node to place alongside it.
 * @param side The side of the target the node docks against.
 * @returns Returns the transformed tree.
 */
function insertNodeBeside(
  tree: DockNode,
  targetId: string,
  node: DockNode,
  side: DockSide,
): DockNode {
  const dir: SplitDirection = axisOf(side);
  const before: boolean = isBefore(side);
  return tree.id === targetId
    ? wrap(tree, node, dir, before)
    : insertBeside(tree, targetId, node, dir, before);
}

/**
 * Recursively rebuilds the tree to place a sibling beside the target node, choosing between an
 * in-place sibling insert and a wrapping split based on the parent split's orientation.
 * @param node The current subtree root.
 * @param targetId The identifier of the node to dock beside.
 * @param sibling The new node to insert.
 * @param dir The orientation the sibling requires.
 * @param before Whether the sibling precedes the target in document order.
 * @returns Returns the transformed subtree.
 */
function insertBeside(
  node: DockNode,
  targetId: string,
  sibling: DockNode,
  dir: SplitDirection,
  before: boolean,
): DockNode {
  if (isStackNode(node)) {
    return node;
  }
  const index: number = node.children.findIndex(
    (child: DockNode): boolean => child.id === targetId,
  );
  if (index >= 0) {
    if (node.dir === dir && node.lanes !== true) {
      const at: number = before ? index : index + 1;
      const children: DockNode[] = [...node.children];
      const sizes: number[] = [...node.sizes];
      children.splice(at, 0, sibling);
      sizes.splice(at, 0, average(node.sizes));
      return { ...node, children, sizes };
    }
    const children: DockNode[] = [...node.children];
    children[index] = wrap(node.children[index], sibling, dir, before);
    return { ...node, children };
  }
  let changed: boolean = false;
  const children: DockNode[] = node.children.map((child: DockNode): DockNode => {
    const next: DockNode = insertBeside(child, targetId, sibling, dir, before);
    if (next !== child) {
      changed = true;
    }
    return next;
  });
  return changed ? { ...node, children } : node;
}

/**
 * Docks a node first-class against an application edge: a full-length slab spanning the edge. When
 * the tree root already runs along the required axis the node joins it as an edge sibling;
 * otherwise the whole tree is wrapped so the new slab spans the full edge.
 * @param tree The root of the tree to transform.
 * @param node The node to dock against the edge.
 * @param side The edge to dock against.
 * @returns Returns the transformed tree.
 */
export function dockNodeEdge(tree: DockNode, node: DockNode, side: DockSide): DockNode {
  const dir: SplitDirection = axisOf(side);
  const before: boolean = isBefore(side);
  if (isSplitNode(tree) && tree.dir === dir && tree.lanes !== true) {
    const slab: number = average(tree.sizes);
    const children: DockNode[] = before ? [node, ...tree.children] : [...tree.children, node];
    const sizes: number[] = before ? [slab, ...tree.sizes] : [...tree.sizes, slab];
    return { ...tree, children, sizes };
  }
  return mkSplit(dir, before ? [node, tree] : [tree, node], before ? [1.3, 4] : [4, 1.3]);
}

/**
 * Docks a panel first-class against an application edge as a new tool stack.
 * @param tree The root of the tree to transform.
 * @param panelId The identifier of the panel to dock.
 * @param side The edge to dock against.
 * @returns Returns the transformed tree.
 */
export function dockEdge(tree: DockNode, panelId: string, side: DockSide): DockNode {
  return dockNodeEdge(tree, mkStack('tool', [panelId]), side);
}

/**
 * Puts a panel a layout does not hold where another layout has it: as a tab beside one it shares a group
 * with there, or else on the same side of the main group. Used to bring a panel a saved arrangement has
 * never seen into it, at the place its dock's own layout gives it.
 * @param tree The root of the tree to transform.
 * @param from The layout that has the panel.
 * @param panelId The identifier of the panel.
 * @returns Returns the transformed tree, or the original tree when it holds the panel already or the other
 * layout does not.
 */
export function placeAsIn(tree: DockNode, from: DockNode, panelId: string): DockNode {
  const home: StackNode | null = findStackOfPanel(from, panelId);
  if (home?.role !== 'tool' || findStackOfPanel(tree, panelId) !== null) {
    return tree;
  }
  for (const neighbour of home.panels) {
    const stack: StackNode | null = findStackOfPanel(tree, neighbour);
    if (stack?.role === 'tool') {
      return replaceNode(tree, stack.id, { ...stack, panels: [...stack.panels, panelId] });
    }
  }
  const main: StackNode | null = firstStackOfRole(tree, 'main');
  const place: MainSide | null = sideOfMain(from, home.id);
  return main === null || place === null || place.wholeEdge
    ? dockEdge(tree, panelId, place?.side ?? 'right')
    : splitStack(tree, main.id, panelId, place.side, 'tool');
}

/**
 * Places a panel on the side of the main group another layout has it on: with a neighbour it has there that
 * is on that side here too, or in a group of its own. Unlike {@link placeAsIn}, which follows the panel's
 * neighbours wherever they are.
 * @param tree The root of the tree to transform.
 * @param from The layout that has the panel.
 * @param panelId The identifier of the panel.
 * @returns Returns the transformed tree, or the original tree when it holds the panel already or the other
 * layout does not.
 */
export function placeAtStart(tree: DockNode, from: DockNode, panelId: string): DockNode {
  const home: StackNode | null = findStackOfPanel(from, panelId);
  const place: MainSide | null = home === null ? null : sideOfMain(from, home.id);
  const main: StackNode | null = firstStackOfRole(tree, 'main');
  if (
    home === null ||
    place === null ||
    main === null ||
    findStackOfPanel(tree, panelId) !== null
  ) {
    return placeAsIn(tree, from, panelId);
  }
  for (const neighbour of home.panels) {
    const stack: StackNode | null = findStackOfPanel(tree, neighbour);
    if (stack?.role === 'tool' && sideOfMain(tree, stack.id)?.side === place.side) {
      return tabInto(tree, stack.id, panelId);
    }
  }
  return place.wholeEdge
    ? dockEdge(tree, panelId, place.side)
    : splitStack(tree, main.id, panelId, place.side, 'tool');
}

/**
 * Where a group is from the main group.
 */
export interface MainSide {
  /**
   * Gets the side of the main group it is on.
   */
  readonly side: DockSide;

  /**
   * Gets whether it lies along the whole edge of the layout, rather than between the groups that do.
   */
  readonly wholeEdge: boolean;
}

/**
 * Finds which side of the main group a group is on: where their branches of the tree part.
 * @param tree The root of the tree to search.
 * @param stackId The identifier of the group.
 * @returns Returns the side, or null when the tree lacks either.
 */
export function sideOfMain(tree: DockNode, stackId: string): MainSide | null {
  let node: DockNode = tree;
  while (isSplitNode(node)) {
    const main: number = node.children.findIndex(
      (child: DockNode): boolean => countStacks(child, 'main') > 0,
    );
    const group: number = node.children.findIndex(
      (child: DockNode): boolean => findNode(child, stackId) !== null,
    );
    if (main === -1 || group === -1) {
      return null;
    }
    if (main !== group) {
      const before: boolean = group < main;
      return {
        side: node.dir === 'row' ? (before ? 'left' : 'right') : before ? 'top' : 'bottom',
        wholeEdge: node === tree,
      };
    }
    node = node.children[main];
  }
  return null;
}

/**
 * Where a node sits beside the node next to it.
 */
export interface Neighbour {
  /**
   * Gets the identifier of the node next to it: a group, or a split holding several.
   */
  readonly id: string;

  /**
   * Gets the side of that node it is on.
   */
  readonly side: DockSide;
}

/**
 * Finds the node next to a node in its split, and which side of it the node is on: the one before it,
 * or the one after when it comes first. Docking beside that neighbour on that side puts a node back
 * where it was once it has left the layout (#1815). Lanes are not split beside, so a node in them has
 * none.
 * @param tree The root of the tree to search.
 * @param nodeId The identifier of the node.
 * @returns Returns the neighbour, or null when the node is not in the tree, is its root, or has no
 * sibling.
 */
export function neighbourOf(tree: DockNode, nodeId: string): Neighbour | null {
  if (!isSplitNode(tree)) {
    return null;
  }
  const index: number = tree.children.findIndex((child: DockNode): boolean => child.id === nodeId);
  if (index === -1) {
    for (const child of tree.children) {
      const found: Neighbour | null = neighbourOf(child, nodeId);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }
  if (tree.lanes === true || tree.children.length < 2) {
    return null;
  }
  const after: boolean = index > 0;
  return {
    id: tree.children[after ? index - 1 : index + 1].id,
    side: tree.dir === 'row' ? (after ? 'right' : 'left') : after ? 'bottom' : 'top',
  };
}

/**
 * Removes a panel from the layout, updating its stack's active panel and pruning the stack when it
 * becomes empty. The main group's panel never leaves.
 * @param tree The root of the tree to transform.
 * @param panelId The identifier of the panel to remove.
 * @returns Returns the transformed tree.
 */
export function removeFromLayout(tree: DockNode, panelId: string): DockNode {
  const stack: StackNode | null = findStackOfPanel(tree, panelId);
  if (stack === null || stack.role === 'main') {
    return tree;
  }
  const panels: readonly string[] = stack.panels.filter((id: string): boolean => id !== panelId);
  const active: string | null = stack.active === panelId ? (panels[0] ?? null) : stack.active;
  const updated: StackNode = { ...stack, panels, active };
  return pruneStack(replaceNode(tree, stack.id, updated), updated);
}

/**
 * Reorders a panel within its stack. Out-of-range or no-op indices are ignored.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the stack whose tabs reorder.
 * @param fromIndex The current index of the panel to move.
 * @param toIndex The index the panel should occupy after the move.
 * @returns Returns the transformed tree.
 */
export function reorderTab(
  tree: DockNode,
  stackId: string,
  fromIndex: number,
  toIndex: number,
): DockNode {
  const target: DockNode | null = findNode(tree, stackId);
  if (target === null || !isStackNode(target)) {
    return tree;
  }
  const lastIndex: number = target.panels.length - 1;
  const outOfRange: boolean =
    fromIndex < 0 || fromIndex > lastIndex || toIndex < 0 || toIndex > lastIndex;
  if (outOfRange || fromIndex === toIndex) {
    return tree;
  }
  const panels: string[] = [...target.panels];
  const [moved] = panels.splice(fromIndex, 1);
  panels.splice(toIndex, 0, moved);
  return replaceNode(tree, stackId, { ...target, panels });
}

/**
 * Moves a panel into a stack at a given index, removing it from its current stack and pruning that
 * stack when it empties. Moving within the same stack reorders it. The call is ignored when the
 * panel or target stack does not exist, or either is the main group.
 * @param tree The root of the tree to transform.
 * @param panelId The identifier of the panel to move.
 * @param targetStackId The identifier of the stack to move the panel into.
 * @param targetIndex The index the panel should occupy in the target stack.
 * @returns Returns the transformed tree.
 */
export function movePanel(
  tree: DockNode,
  panelId: string,
  targetStackId: string,
  targetIndex: number,
): DockNode {
  const source: StackNode | null = findStackOfPanel(tree, panelId);
  const target: DockNode | null = findNode(tree, targetStackId);
  if (source === null || target === null || !isStackNode(target)) {
    return tree;
  }
  if (source.role === 'main' || target.role === 'main') {
    return tree;
  }
  if (source.id === targetStackId) {
    return reorderTab(tree, targetStackId, source.panels.indexOf(panelId), targetIndex);
  }

  const targetPanels: string[] = [...target.panels];
  const index: number = Math.max(0, Math.min(targetIndex, targetPanels.length));
  targetPanels.splice(index, 0, panelId);
  const withTarget: DockNode = replaceNode(tree, targetStackId, {
    ...target,
    panels: targetPanels,
    active: panelId,
  });

  const remaining: readonly string[] = source.panels.filter(
    (id: string): boolean => id !== panelId,
  );
  const active: string | null = source.active === panelId ? (remaining[0] ?? null) : source.active;
  const updatedSource: StackNode = { ...source, panels: remaining, active };
  return pruneStack(replaceNode(withTarget, source.id, updatedSource), updatedSource);
}

/**
 * A stack lifted out of the tree, ready to be re-seated somewhere else as one group.
 */
interface LiftedStack {
  /**
   * Gets the tree left behind, with the stack emptied and pruned.
   */
  readonly tree: DockNode;

  /**
   * Gets the ordered identifiers of the panels the stack held.
   */
  readonly panels: readonly string[];

  /**
   * Gets the identifier of the panel that was active in the stack.
   */
  readonly active: string | null;

  /**
   * Gets the role of the stack.
   */
  readonly role: StackRole;
}

/**
 * Lifts every panel out of a stack in one go, so the group can be re-seated elsewhere. The stack is
 * emptied and then handed to {@link pruneStack}, which is what keeps a whole-group move honest: the
 * hole collapses exactly as it does when the last tab is closed, the centre anchor passes to a
 * surviving well, and a tool-occupied centre that is the last documents-home reverts to an empty
 * well rather than vanishing.
 * @param tree The root of the tree to transform.
 * @param stackId The identifier of the stack to lift.
 * @returns Returns the lifted stack, or null when the node does not exist, is not a stack, holds no
 * panels (an empty group has nothing to move), or is the main group, which never moves.
 */
function liftStack(tree: DockNode, stackId: string): LiftedStack | null {
  const source: DockNode | null = findNode(tree, stackId);
  if (
    source === null ||
    !isStackNode(source) ||
    source.role === 'main' ||
    source.panels.length === 0
  ) {
    return null;
  }
  const emptied: StackNode = { ...source, panels: [], active: null };
  return {
    tree: pruneStack(replaceNode(tree, stackId, emptied), emptied),
    panels: source.panels,
    active: source.active,
    role: source.role,
  };
}

/**
 * Builds the stack a lifted group is re-seated in. It keeps the source stack's identifier whenever
 * the lift removed that stack from the tree, so a moved group keeps its identity (and with it the
 * focus accent) across the move; when the source survived the lift — the last documents-home, kept
 * as an empty well — a fresh identifier is minted instead, because reusing it would put the same id
 * in the tree twice.
 * @param lifted The lifted stack.
 * @param sourceStackId The identifier of the stack the group was lifted from.
 * @returns Returns the stack node to seat the group in.
 */
function reseatedStack(lifted: LiftedStack, sourceStackId: string): StackNode {
  const seat: StackNode = mkStack(lifted.role, lifted.panels);
  const keepsIdentity: boolean = findNode(lifted.tree, sourceStackId) === null;
  return {
    ...seat,
    ...(keepsIdentity ? { id: sourceStackId } : {}),
    active: lifted.active ?? seat.active,
  };
}

/**
 * Moves every panel of one stack into another as tabs, in order, keeping the moved group's active
 * panel active. The source stack is lifted first, so the layout collapses around it exactly as it
 * would if its tabs had been closed. The call is ignored when either stack does not exist or
 * is the main group, the source holds no panels, or both are the same stack.
 * @param tree The root of the tree to transform.
 * @param sourceStackId The identifier of the stack whose panels move.
 * @param targetStackId The identifier of the stack they move into.
 * @returns Returns the transformed tree.
 */
export function tabStackInto(
  tree: DockNode,
  sourceStackId: string,
  targetStackId: string,
): DockNode {
  if (sourceStackId === targetStackId) {
    return tree;
  }
  const lifted: LiftedStack | null = liftStack(tree, sourceStackId);
  if (lifted === null) {
    return tree;
  }
  const target: DockNode | null = findNode(lifted.tree, targetStackId);
  if (target === null || !isStackNode(target) || target.role === 'main') {
    return tree;
  }
  return replaceNode(lifted.tree, targetStackId, {
    ...target,
    panels: [...target.panels, ...lifted.panels],
    active: lifted.active ?? target.active,
  });
}

/**
 * Occupies the empty primary well with a whole tool group: the well's role flips to `tool` in place
 * and the group is seated in it, the group counterpart of {@link occupyWell}. The call is ignored
 * unless the target is an empty document well and the source is a non-empty tool stack.
 * @param tree The root of the tree to transform.
 * @param sourceStackId The identifier of the tool stack to move.
 * @param targetStackId The identifier of the empty well to occupy.
 * @returns Returns the transformed tree.
 */
export function occupyWellWithStack(
  tree: DockNode,
  sourceStackId: string,
  targetStackId: string,
): DockNode {
  if (sourceStackId === targetStackId) {
    return tree;
  }
  const lifted: LiftedStack | null = liftStack(tree, sourceStackId);
  if (lifted?.role !== 'tool') {
    return tree;
  }
  const well: DockNode | null = findNode(lifted.tree, targetStackId);
  if (well === null || !isStackNode(well) || well.role !== 'document' || well.panels.length > 0) {
    return tree;
  }
  return replaceNode(lifted.tree, targetStackId, {
    ...well,
    role: 'tool',
    panels: [...lifted.panels],
    active: lifted.active ?? lifted.panels[0],
  });
}

/**
 * Docks a whole stack beside another as a new sibling group, the group counterpart of
 * {@link splitStack}. The call is ignored when either stack does not exist, the source holds no
 * panels, or both are the same stack (a group cannot split beside itself).
 * @param tree The root of the tree to transform.
 * @param sourceStackId The identifier of the stack to move.
 * @param targetStackId The identifier of the stack to dock beside.
 * @param side The side of the target the moved group docks against.
 * @returns Returns the transformed tree.
 */
export function splitStackBeside(
  tree: DockNode,
  sourceStackId: string,
  targetStackId: string,
  side: DockSide,
): DockNode {
  if (sourceStackId === targetStackId) {
    return tree;
  }
  const source: DockNode | null = findNode(tree, sourceStackId);
  if (
    source !== null &&
    isStackNode(source) &&
    source.role === 'document' &&
    source.panels.length > 0
  ) {
    // A document well moves whole — the very node, centre anchor and all — rather than being lifted:
    // the documents-home travels with it, so nothing is left behind to keep one, where a lift would
    // keep the last well as an empty duplicate where it stood.
    const without: DockNode | null = removeNode(tree, sourceStackId);
    if (without === null || findNode(without, targetStackId) === null) {
      return tree;
    }
    return insertNodeBeside(without, targetStackId, source, side);
  }
  const lifted: LiftedStack | null = liftStack(tree, sourceStackId);
  if (lifted === null || findNode(lifted.tree, targetStackId) === null) {
    return tree;
  }
  return insertNodeBeside(lifted.tree, targetStackId, reseatedStack(lifted, sourceStackId), side);
}

/**
 * Docks a whole tool stack first-class against an application edge, the group counterpart of
 * {@link dockEdge}. Document wells never edge-dock, so the call is ignored for them, as it is for a
 * stack that does not exist or holds no panels.
 * @param tree The root of the tree to transform.
 * @param sourceStackId The identifier of the stack to move.
 * @param side The edge to dock against.
 * @returns Returns the transformed tree.
 */
export function dockStackEdge(tree: DockNode, sourceStackId: string, side: DockSide): DockNode {
  const lifted: LiftedStack | null = liftStack(tree, sourceStackId);
  if (lifted?.role !== 'tool') {
    return tree;
  }
  return dockNodeEdge(lifted.tree, reseatedStack(lifted, sourceStackId), side);
}

/**
 * Replaces the flex-grow weights of a split. The call is ignored when the node does not exist, is
 * not a split, or the new weights do not match the child count.
 * @param tree The root of the tree to transform.
 * @param splitId The identifier of the split whose weights change.
 * @param sizes The new flex-grow weight of each child.
 * @returns Returns the transformed tree.
 */
export function setSizes(tree: DockNode, splitId: string, sizes: readonly number[]): DockNode {
  const target: DockNode | null = findNode(tree, splitId);
  if (target === null || !isSplitNode(target) || target.sizes.length !== sizes.length) {
    return tree;
  }
  return replaceNode(tree, splitId, { ...target, sizes: [...sizes] });
}

/**
 * Finds a layout's row of lanes.
 * @param tree The root of the tree to search.
 * @returns Returns the first row of lanes, or null when the layout has none.
 */
export function findLanes(tree: DockNode): SplitNode | null {
  if (isStackNode(tree)) {
    return null;
  }
  if (tree.lanes === true) {
    return tree;
  }
  for (const child of tree.children) {
    const found: SplitNode | null = findLanes(child);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/**
 * Fills a layout's row of lanes with exactly the lanes given, in order, at the sizes given (#1689). A lane
 * already there, known by its first panel, keeps its group and the tab in front; a new one gets a locked
 * group of its own. Every lane given no size takes an equal share of the room the others leave.
 * @param tree The root of the tree to transform.
 * @param lanes The lanes, in order.
 * @returns Returns the transformed tree, or the original when it has no row of lanes or the row already
 * holds these lanes.
 */
export function setLanes(tree: DockNode, lanes: readonly DockLane[]): DockNode {
  const row: SplitNode | null = findLanes(tree);
  if (row === null) {
    return tree;
  }
  const byName: ReadonlyMap<string, StackNode> = new Map<string, StackNode>(
    row.children
      .filter(isStackNode)
      .map((stack: StackNode): readonly [string, StackNode] => [stack.panels[0] ?? '', stack]),
  );
  const children: readonly DockNode[] = lanes.map((lane: DockLane): DockNode => {
    const existing: StackNode | undefined = byName.get(lane.panels[0] ?? '');
    if (existing === undefined) {
      return mkLane(lane);
    }
    if (samePanels(existing.panels, lane.panels)) {
      return withSize(existing, lane.size);
    }
    const active: string | null =
      existing.active !== null && lane.panels.includes(existing.active)
        ? existing.active
        : (lane.panels[0] ?? null);
    return withSize({ ...existing, panels: [...lane.panels], active }, lane.size);
  });
  if (
    children.length === row.children.length &&
    children.every((child: DockNode, index: number): boolean => child === row.children[index])
  ) {
    return tree;
  }
  return replaceNode(tree, row.id, {
    ...row,
    children: [...children],
    sizes: children.map((): number => 1),
  });
}

/**
 * Determines whether two lists of panel identifiers are the same, in the same order.
 * @param left The first list.
 * @param right The second list.
 * @returns Returns true when they are.
 */
function samePanels(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((id: string, index: number): boolean => id === right[index])
  );
}

/**
 * Builds the seeded default layout: the file explorer pinned full-height on the left, the agent
 * full-height on the right, and the document well in the centre with the output, error list, and a
 * terminal tabbed together along the bottom of the editor area. The well starts empty; documents open
 * into it. This is the layout {@link DockState} starts with and resets to.
 * @returns Returns a fresh default layout tree.
 */
export function defaultLayout(): DockNode {
  return mkSplit(
    'row',
    [
      mkStack('tool', ['files']),
      mkSplit(
        'col',
        [mkStack('document', [], true), mkStack('tool', ['output', 'errors', 'terminal'])],
        [4, 1.5],
      ),
      mkStack('tool', ['agent']),
    ],
    [1.4, 4, 1.6],
  );
}
