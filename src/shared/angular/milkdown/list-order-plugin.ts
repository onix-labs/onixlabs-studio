/**
 * Keeps a numbered list's labels in order, in place of Milkdown's own plugin for it (#1749).
 *
 * Milkdown's `syncListOrderPlugin` (7.23.0) turns a bulleted list whose first item is numbered into a
 * numbered list, and relabels its items. It finds those items with the list's own `descendants`, whose
 * positions count from the start of the list, and then changes the document at them as if they counted
 * from the start of the document. So it changes whatever happens to be there instead: another block's
 * attributes, or a run of text, which throws `NodeType.create can't construct text nodes`. An undo that
 * brings back a bulleted list holding a numbered item is enough to reach it; the nightly soak did.
 *
 * This is the same plugin with each item found at its place in the document, and with an item in a
 * numbered list always marked as numbered, which Milkdown's skips when the label is already right. It
 * also reads past what other plugins appended, since it runs after them where Milkdown's ran first.
 * Milkdown 7.25 finds the items where they are, but still skips marking them, so this is kept.
 * Use it in place of
 * Milkdown's: remove `syncListOrderPlugin` from the editor and use this one.
 *
 * Unlike Milkdown's, it also splits a bulleted list where numbered items follow its first (#1775): a
 * paste or a drop, for one, can leave items that show their numbers but would save as bullets. It
 * looks at pastes and drops too, so a save straight after one finds the lists already split, and a
 * split goes into the history with its cause, so one undo takes both back. `listKindsKeymap` keeps
 * Backspace from joining lists of the two kinds in the first place.
 */

import type { Ctx } from '@milkdown/ctx';
import {
  bulletListSchema,
  listItemSchema,
  orderedListSchema,
} from '@milkdown/kit/preset/commonmark';
import { isHistoryTransaction } from '@milkdown/kit/prose/history';
import type { Node as ProseMirrorNode, NodeType, ResolvedPos } from '@milkdown/kit/prose/model';
import {
  type Command,
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import { $prose, $useKeymap } from '@milkdown/kit/utils';
import type { $Prose } from '@milkdown/utils';

/**
 * Gives an item's attributes the label its place in the list calls for.
 * @param attrs The item's attributes, changed in place.
 * @param index The item's place in its list, from zero.
 * @param order The number the list starts at.
 * @returns Returns true when the label changed.
 */
function relabel(attrs: Record<string, unknown>, index: number, order: number = 1): boolean {
  const expected: string = `${index + order}.`;
  if (attrs['label'] === expected) {
    return false;
  }
  attrs['label'] = expected;
  return true;
}

/**
 * Reads the number a numbered item's label shows.
 * @param label The item's label, such as `3.`.
 * @returns Returns the number, or 1 when the label shows none.
 */
function labelNumber(label: unknown): number {
  const shown: number = typeof label === 'string' ? Number.parseInt(label, 10) : Number.NaN;
  return Number.isInteger(shown) && shown >= 0 ? shown : 1;
}

/**
 * Splits a bulleted list at each run of numbered items after its first, and makes each such run a
 * numbered list of its own (#1775). A numbered item inside a bulleted list shows its number but saves
 * as a bullet, since a list's items all save with its marker; markdown starts a new list wherever the
 * marker changes, so the editor does the same, and each run keeps the number it showed.
 * @param transaction The transaction to make the changes in; earlier changes in it are mapped through.
 * @param list The bulleted list, as it was before the transaction.
 * @param position The list's position before the transaction.
 * @param orderedList The numbered list's type.
 * @returns Returns true when the list was split.
 */
function splitAtNumberedRuns(
  transaction: Transaction,
  list: ProseMirrorNode,
  position: number,
  orderedList: NodeType,
): boolean {
  // Each run starts where an item's kind differs from the one before it: its offset in the list, and
  // whether its items are numbered.
  const runs: { readonly offset: number; readonly numbered: boolean }[] = [];
  list.forEach((child: ProseMirrorNode, offset: number): void => {
    const numbered: boolean = child.attrs['listType'] === 'ordered';
    if (runs.length === 0 || runs[runs.length - 1].numbered !== numbered) {
      runs.push({ offset, numbered });
    }
  });
  if (runs.length < 2) {
    return false;
  }
  // The list's own positions count from just inside it; the document's from its start.
  const inside: number = position + 1;
  for (const run of runs.slice(1)) {
    transaction.split(transaction.mapping.map(inside + run.offset), 1);
  }
  for (const run of runs.filter((each: { readonly numbered: boolean }): boolean => each.numbered)) {
    // The split put the run's first item just inside a list of its own.
    const start: number = transaction.mapping.map(inside + run.offset) - 1;
    const part: ProseMirrorNode | null = transaction.doc.nodeAt(start);
    if (part === null) {
      continue;
    }
    const order: number = labelNumber(part.firstChild?.attrs['label']);
    const spread: boolean = list.attrs['spread'] === true;
    transaction.setNodeMarkup(start, orderedList, { order, spread });
    part.forEach((child: ProseMirrorNode, offset: number, index: number): void => {
      const attrs: Record<string, unknown> = { ...child.attrs };
      if (relabel(attrs, index, order)) {
        transaction.setNodeMarkup(start + 1 + offset, undefined, attrs);
      }
    });
  }
  return true;
}

/**
 * Finds the changes that put each numbered list's labels in order.
 * @param ctx The editor's context, holding the schema.
 * @param transactions The transactions just applied.
 * @param state The state they left.
 * @returns Returns a transaction making the changes, or null when there are none.
 */
function syncListOrder(
  ctx: Ctx,
  transactions: readonly Transaction[],
  state: EditorState,
): Transaction | null {
  // Only the changes made to the editor count, not what other plugins appended to them: Milkdown's
  // own runs ahead of the editor's other plugins and never sees theirs, but this one runs after them.
  const made: readonly Transaction[] = transactions.filter(
    (transaction: Transaction): boolean => transaction.getMeta('appendedTransaction') === undefined,
  );
  if (made.length === 0 || made.some(leftAlone)) {
    return null;
  }
  const orderedList: NodeType = orderedListSchema.type(ctx);
  const bulletList: NodeType = bulletListSchema.type(ctx);
  const listItem: NodeType = listItemSchema.type(ctx);
  const transaction: Transaction = state.tr;
  let changed: boolean = false;
  // Whether a list was split or changed its kind, rather than only renumbered.
  let reshaped: boolean = false;
  state.doc.descendants(
    (node: ProseMirrorNode, before: number, parent: ProseMirrorNode | null, index: number) => {
      // A split earlier in the document moves what follows it.
      const position: number = transaction.mapping.map(before);
      if (node.type === bulletList) {
        const first: ProseMirrorNode | null = node.maybeChild(0);
        if (first?.type !== listItem || first.attrs['listType'] !== 'ordered') {
          reshaped = splitAtNumberedRuns(transaction, node, before, orderedList) || reshaped;
          return;
        }
        changed = true;
        reshaped = true;
        // The list keeps its spacing, as a list split off it does: only its marker changes.
        transaction.setNodeMarkup(position, orderedList, { spread: node.attrs['spread'] === true });
        // The list's own positions count from just inside it; the document's from its start.
        const inside: number = position + 1;
        node.forEach((child: ProseMirrorNode, offset: number, childIndex: number): void => {
          if (child.type !== listItem) {
            return;
          }
          const attrs: Record<string, unknown> = { ...child.attrs };
          if (relabel(attrs, childIndex)) {
            transaction.setNodeMarkup(inside + offset, undefined, attrs);
          }
        });
      } else if (node.type === listItem && parent?.type === orderedList) {
        const attrs: Record<string, unknown> = { ...node.attrs };
        // Milkdown's own lets the label's answer replace this one, so an item already labelled right
        // was never marked as numbered.
        const numbered: boolean = attrs['listType'] !== 'ordered';
        attrs['listType'] = 'ordered';
        const labelled: boolean = relabel(
          attrs,
          index,
          (parent.attrs['order'] as number | undefined) ?? 1,
        );
        if (numbered || labelled) {
          transaction.setNodeMarkup(position, undefined, attrs);
          changed = true;
        }
      }
    },
  );
  if (reshaped) {
    // A split moves what follows it, so undo has to take it back with the change that caused it: kept
    // in the history, an appended transaction joins its cause's step.
    return transaction;
  }
  // Renumbering moves nothing, so it stays out of the history, as Milkdown's does.
  return changed ? transaction.setMeta('addToHistory', false) : null;
}

/**
 * Determines whether a change is left as it is: one kept out of the history, an undo or redo, or one
 * made while a word is being composed. A paste or a drop is not: either can put a numbered item
 * inside a bulleted list, and a save straight after must not find it there.
 * @param transaction The change.
 * @returns Returns true when the lists are left as the change left them.
 */
function leftAlone(transaction: Transaction): boolean {
  return (
    transaction.getMeta('addToHistory') === false ||
    isHistoryTransaction(transaction) ||
    transaction.getMeta('composition') !== undefined
  );
}

/**
 * Lifts a list's first item out into a paragraph when Backspace at its start would join it onto a
 * list of the other kind just before it. Milkdown's Backspace joins the two lists; a numbered list
 * joined onto a bulleted one is split straight back by this plugin (#1775), which made Backspace do
 * nothing, and a bulleted list joined onto a numbered one quietly numbered its items. Lifting the item
 * out, as markdown editors do, leaves a paragraph between the two lists, at the lists' own level: a
 * second Backspace is then ProseMirror's join, which wraps the paragraph in a new last item of the
 * list above rather than joining its text onto that item's.
 * @param ctx The editor's context, holding the schema.
 * @returns Returns the command, which declines anywhere else.
 */
function liftAcrossListKinds(ctx: Ctx): Command {
  return (state: EditorState, dispatch?: (transaction: Transaction) => void): boolean => {
    const { selection } = state;
    if (!(selection instanceof TextSelection) || !selection.empty) {
      return false;
    }
    const at: ResolvedPos = selection.$from;
    const listItem: NodeType = listItemSchema.type(ctx);
    const kinds: readonly NodeType[] = [bulletListSchema.type(ctx), orderedListSchema.type(ctx)];
    // At the start of an item's first block, in a list's first item.
    if (
      at.depth < 3 ||
      at.parentOffset !== 0 ||
      at.index(-1) !== 0 ||
      at.node(-1).type !== listItem ||
      at.index(-2) !== 0
    ) {
      return false;
    }
    const list: ProseMirrorNode = at.node(-2);
    const before: ProseMirrorNode | null = at.node(-3).maybeChild(at.index(-3) - 1);
    if (
      before === null ||
      !kinds.includes(list.type) ||
      !kinds.includes(before.type) ||
      before.type === list.type
    ) {
      return false;
    }
    if (dispatch !== undefined) {
      // The item's blocks go just before its list, in whatever holds the list: the document, a quote
      // or an outer item. ProseMirror's own lift would move a nested item into the outer list instead,
      // splitting it and the lists around it.
      const item: ProseMirrorNode = at.node(-1);
      const listStart: number = at.before(-2);
      const transaction: Transaction = state.tr;
      if (list.childCount === 1) {
        transaction.replaceWith(listStart, listStart + list.nodeSize, item.content);
      } else {
        const itemStart: number = at.before(-1);
        transaction.delete(itemStart, itemStart + item.nodeSize).insert(listStart, item.content);
      }
      // Just inside the lifted paragraph, where the caret was.
      transaction.setSelection(TextSelection.create(transaction.doc, listStart + 1));
      dispatch(transaction.scrollIntoView());
    }
    return true;
  };
}

/**
 * The Backspace that lifts a list's first item out rather than join it onto a list of the other kind,
 * ahead of Milkdown's own Backspace for list items.
 */
export const listKindsKeymap: ReturnType<typeof $useKeymap> = $useKeymap('studioListKinds', {
  LiftAcrossListKinds: {
    shortcuts: 'Backspace',
    // Milkdown's list item keymap takes Backspace at the default priority of 50.
    priority: 60,
    command: (ctx: Ctx): Command => liftAcrossListKinds(ctx),
  },
});

/**
 * The plugin keeping numbered lists' labels in order, with each item changed where it is.
 */
export const listOrderPlugin: $Prose = $prose(
  (ctx: Ctx): Plugin =>
    new Plugin({
      key: new PluginKey('STUDIO_KEEP_LIST_ORDER'),
      appendTransaction: (
        transactions: readonly Transaction[],
        _previous: EditorState,
        state: EditorState,
      ): Transaction | null => syncListOrder(ctx, transactions, state),
    }),
);
