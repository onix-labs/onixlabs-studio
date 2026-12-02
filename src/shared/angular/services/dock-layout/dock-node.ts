import { SplitDirection } from '@shared/angular/components/split-panel/split-direction';

/**
 * Specifies the role a {@link StackNode} plays, which governs docking legality. Tool stacks may
 * dock to edges and beside or into any stack; document stacks form the editor wells and only ever
 * hold documents. A main stack holds the one panel a view is built around — an editor, a terminal — and
 * stays where it is: it shows no tabs or title, nothing joins it, and it never closes, moves, collapses,
 * floats or pops out.
 */
export type StackRole = 'tool' | 'document' | 'main';

/**
 * Specifies the side of a stack or the application edge a panel can dock against. `left` and
 * `right` produce a horizontal (`row`) split; `top` and `bottom` produce a vertical (`col`) split.
 */
export type DockSide = 'left' | 'right' | 'top' | 'bottom';

/**
 * Defines a split node: a row or column of child nodes separated by splitters. Splits are the
 * branches of the layout tree and never hold panels directly.
 */
export interface SplitNode {
  /**
   * Gets the discriminant identifying this node as a split.
   */
  readonly kind: 'split';

  /**
   * Gets the unique, stable identifier of the node, used as the `track` key when rendering.
   */
  readonly id: string;

  /**
   * Gets the orientation in which the children are laid out.
   */
  readonly dir: SplitDirection;

  /**
   * Gets the ordered child nodes of the split.
   */
  readonly children: readonly DockNode[];

  /**
   * Gets the flex-grow weight of each child, positionally aligned with {@link children}. A child's
   * share of the split is its weight divided by the sum of all weights.
   */
  readonly sizes: readonly number[];

  /**
   * Gets the size, in pixels along its parent split, a divider last gave this node while it kept a size
   * of its own rather than a share (see {@link import('./dock-group-sizes').DockGroupSizes}). Absent
   * until one has.
   */
  readonly size?: number;

  /**
   * Gets whether the split is a row of lanes (#1689): locked groups its view adds and removes as what they
   * show comes and goes (see {@link import('./dock-tree').setLanes}). It shares its room between them down
   * to their minimums and then scrolls, keeping the size a divider gives one. Nothing is docked into it,
   * and it stays a split however many lanes it holds, none included. Absent on every other split.
   */
  readonly lanes?: boolean;
}

/**
 * Defines a stack node: a tabbed group of panels. Stacks are the leaves of the layout tree and are
 * the only nodes that hold panels.
 */
export interface StackNode {
  /**
   * Gets the discriminant identifying this node as a stack.
   */
  readonly kind: 'stack';

  /**
   * Gets the unique, stable identifier of the node, used as the `track` key when rendering.
   */
  readonly id: string;

  /**
   * Gets the role of the stack, which governs which panels may dock into it.
   */
  readonly role: StackRole;

  /**
   * Gets the ordered identifiers of the panels held by the stack.
   */
  readonly panels: readonly string[];

  /**
   * Gets the identifier of the active (visible) panel, or `null` when the stack is empty.
   */
  readonly active: string | null;

  /**
   * Gets whether the stack is collapsed to a thin strip in its slot. A collapsed tool stack keeps
   * its place and weight in the tree (so it restores exactly), rendering only its tabs until it is
   * expanded again. Document wells are never collapsed.
   */
  readonly collapsed?: boolean;

  /**
   * Gets the edge the stack hugged when it collapsed, remembered so its strip keeps that edge as the
   * tree is rearranged around it. Without it a strip's edge is purely positional — read off its
   * parent split's orientation and its index — so removing a sibling (which promotes a single-child
   * split) silently re-homes a right-hand gutter to the top. The remembered edge is honoured only
   * while it still runs along its parent split's axis, since a cross-axis move makes it meaningless;
   * the slot's position then decides again. Absent on expanded stacks.
   */
  readonly side?: DockSide;

  /**
   * Gets whether the stack collapsed to make way for a document well, as the Collapse placement does
   * when a document opens beside a panel filling the centre. Such a stack expands again when the last
   * document closes; collapsing or expanding it by hand forgets the flag. Absent otherwise.
   */
  readonly yielded?: boolean;

  /**
   * Gets whether this stack is the layout's primary (centre) slot. Exactly one stack carries the
   * flag: the centre document well. The primary slot is special in two ways — it is never pruned
   * away (when emptied it reverts to an empty document well rather than vanishing, so the centre
   * always keeps a documents-home and a hoverable blank target), and it is the stack a tool
   * occupies when dropped on the empty centre (its role flips to `tool` in place). The flag moves to
   * the freshly split-off well when a document is opened against a tool-occupied centre. In a layout
   * with a main stack, the main stack is the primary slot.
   */
  readonly primary?: boolean;

  /**
   * Gets the size, in pixels along its parent split, a divider last gave this node while it kept a size
   * of its own rather than a share (see {@link import('./dock-group-sizes').DockGroupSizes}). Absent
   * until one has.
   */
  readonly size?: number;

  /**
   * Gets whether the group is locked where it is (#1689): its tabs show and can be chosen between, but none
   * leaves it and nothing joins it, and the group itself is never moved, docked against, collapsed,
   * closed, floated or popped out. A lane is one. Absent on every other group.
   */
  readonly locked?: boolean;
}

/**
 * Describes one lane of a row of lanes: the panels its locked group holds, the first naming the lane.
 */
export interface DockLane {
  /**
   * Gets the identifiers of the panels the lane holds, in tab order. The first names the lane: a lane
   * whose first panel is the same is the same lane, and keeps its group.
   */
  readonly panels: readonly string[];

  /**
   * Gets the size, in pixels, a new lane opens at, or undefined to take its share. A lane already in the
   * row keeps its own.
   */
  readonly size?: number;
}

/**
 * Defines a node in the dock layout tree: either a {@link SplitNode} branch or a {@link StackNode}
 * leaf.
 */
export type DockNode = SplitNode | StackNode;

/**
 * Holds the running counter used to mint unique node identifiers.
 */
let sequence: number = 0;

/**
 * Mints the next unique, stable node identifier.
 * @returns Returns a node identifier of the form `dock-{n}`, unique within the running process.
 */
function nextNodeId(): string {
  sequence += 1;
  return `dock-${sequence}`;
}

/**
 * Advances the node-id sequence past every identifier already present in a tree, so identifiers minted
 * after a persisted layout is restored cannot collide with the restored ones. The process-global
 * sequence restarts at zero each session, whereas a restored tree carries ids from an earlier session;
 * this lifts the counter above the highest restored `dock-{n}` before any new node is created.
 * @param tree The restored layout tree whose identifiers are reserved.
 */
export function reserveNodeIds(tree: DockNode): void {
  sequence = Math.max(sequence, highestNodeNumber(tree));
}

/**
 * Finds the largest `{n}` across a tree's `dock-{n}` identifiers.
 * @param node The node to scan, recursing into split children.
 * @returns Returns the highest identifier number found, or zero when none match.
 */
function highestNodeNumber(node: DockNode): number {
  const match: RegExpExecArray | null = /^dock-(\d+)$/.exec(node.id);
  const own: number = match !== null ? Number(match[1]) : 0;
  if (isSplitNode(node)) {
    return node.children.reduce(
      (max: number, child: DockNode): number => Math.max(max, highestNodeNumber(child)),
      own,
    );
  }
  return own;
}

/**
 * Describes the optional state a stack may be authored in, so a hand-written layout (a template)
 * can state what the user could otherwise only reach by collapsing the stack themselves.
 */
export interface StackOptions {
  /**
   * Gets whether the stack starts collapsed to a thin strip in its slot.
   */
  readonly collapsed?: boolean;

  /**
   * Gets the edge a collapsed stack's strip hugs. Meaningful only alongside `collapsed`.
   */
  readonly side?: DockSide;

  /**
   * Gets the panel that starts in front, which need not be the first — tab ORDER and which tab is
   * OPEN are separate choices, and an author may want the Solution Explorer showing while the File
   * Explorer keeps the first tab. Ignored when it names a panel the stack does not hold, so the
   * first panel stands in.
   */
  readonly active?: string;
}

/**
 * Creates a stack node with a fresh identifier, activating its first panel.
 * @param role The role of the stack, which governs docking legality.
 * @param panels The ordered identifiers of the panels the stack should hold.
 * @param primary Whether this stack is the layout's primary (centre) slot; omitted for every stack
 * but the centre well. A main stack always is.
 * @param options The optional authored state — which panel starts in front, whether the stack starts
 * collapsed, and against which edge. Only tool stacks collapse, so those flags are ignored for others.
 * @returns Returns a new {@link StackNode} whose active panel is the one named in the options, else
 * the first supplied panel, or `null` when no panels are supplied.
 */
export function mkStack(
  role: StackRole,
  panels: readonly string[],
  primary: boolean = false,
  options: StackOptions = {},
): StackNode {
  const collapsed: boolean = role === 'tool' && options.collapsed === true;
  const active: string | null =
    options.active !== undefined && panels.includes(options.active)
      ? options.active
      : (panels[0] ?? null);
  return {
    kind: 'stack',
    id: nextNodeId(),
    role,
    panels: [...panels],
    active,
    ...(primary || role === 'main' ? { primary: true } : {}),
    ...(collapsed ? { collapsed: true } : {}),
    ...(collapsed && options.side !== undefined ? { side: options.side } : {}),
  };
}

/**
 * Creates a split node with a fresh identifier.
 * @param dir The orientation in which to lay out the children.
 * @param children The ordered child nodes of the split.
 * @param sizes The flex-grow weight of each child; when omitted every child is given an equal
 * weight of one.
 * @returns Returns a new {@link SplitNode}.
 */
export function mkSplit(
  dir: SplitDirection,
  children: readonly DockNode[],
  sizes?: readonly number[],
): SplitNode {
  return {
    kind: 'split',
    id: nextNodeId(),
    dir,
    children: [...children],
    sizes: sizes !== undefined ? [...sizes] : children.map((): number => 1),
  };
}

/**
 * Creates an empty row of lanes with a fresh identifier, for a view to fill (see
 * {@link import('./dock-tree').setLanes}).
 * @param dir The orientation in which to lay out the lanes.
 * @returns Returns a new {@link SplitNode} marked as lanes.
 */
export function mkLanes(dir: SplitDirection): SplitNode {
  return { ...mkSplit(dir, []), lanes: true };
}

/**
 * Creates a locked group holding one lane's panels, with a fresh identifier.
 * @param lane The lane.
 * @returns Returns a new locked tool {@link StackNode}.
 */
export function mkLane(lane: DockLane): StackNode {
  return {
    ...mkStack('tool', lane.panels),
    locked: true,
    ...(lane.size !== undefined ? { size: lane.size } : {}),
  };
}

/**
 * Determines whether a node is a locked group.
 * @param node The node, or null.
 * @returns Returns true when it is.
 */
export function isLocked(node: DockNode | null): boolean {
  return node !== null && isStackNode(node) && node.locked === true;
}

/**
 * Resolves the split orientation a dock side runs along: the horizontal sides belong to a `row`
 * split, the vertical sides to a `col` split.
 * @param side The side to resolve.
 * @returns Returns `row` for the `left` and `right` sides; otherwise, `col`.
 */
export function axisOf(side: DockSide): SplitDirection {
  return side === 'left' || side === 'right' ? 'row' : 'col';
}

/**
 * Determines whether the given node is a {@link SplitNode}.
 * @param node The node to test.
 * @returns Returns `true` when the node is a split; otherwise, `false`.
 */
export function isSplitNode(node: DockNode): node is SplitNode {
  return node.kind === 'split';
}

/**
 * Determines whether the given node is a {@link StackNode}.
 * @param node The node to test.
 * @returns Returns `true` when the node is a stack; otherwise, `false`.
 */
export function isStackNode(node: DockNode): node is StackNode {
  return node.kind === 'stack';
}
