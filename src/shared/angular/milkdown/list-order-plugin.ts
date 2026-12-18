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
 * Use it in place of
 * Milkdown's: remove `syncListOrderPlugin` from the editor and use this one.
 *
 * Unlike Milkdown's, it also splits a bulleted list where numbered items follow its first (#1775):
 * joining a numbered list onto the bulleted one before it, for one, leaves items that show their
 * numbers but would save as bullets.
 */

import type { Ctx } from '@milkdown/ctx';
import {
  bulletListSchema,
  listItemSchema,
  orderedListSchema,
} from '@milkdown/kit/preset/commonmark';
import type { Node as ProseMirrorNode, NodeType } from '@milkdown/kit/prose/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@milkdown/kit/prose/state';
import { $prose } from '@milkdown/kit/utils';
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
  if (
    made.length === 0 ||
    made.some(
      (transaction: Transaction): boolean =>
        transaction.getMeta('addToHistory') === false || !transaction.isGeneric,
    )
  ) {
    return null;
  }
  const orderedList: NodeType = orderedListSchema.type(ctx);
  const bulletList: NodeType = bulletListSchema.type(ctx);
  const listItem: NodeType = listItemSchema.type(ctx);
  const transaction: Transaction = state.tr;
  let changed: boolean = false;
  state.doc.descendants(
    (node: ProseMirrorNode, before: number, parent: ProseMirrorNode | null, index: number) => {
      // A split earlier in the document moves what follows it.
      const position: number = transaction.mapping.map(before);
      if (node.type === bulletList) {
        const first: ProseMirrorNode | null = node.maybeChild(0);
        if (first?.type !== listItem || first.attrs['listType'] !== 'ordered') {
          changed = splitAtNumberedRuns(transaction, node, before, orderedList) || changed;
          return;
        }
        changed = true;
        transaction.setNodeMarkup(position, orderedList, { spread: true });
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
  return changed ? transaction.setMeta('addToHistory', false) : null;
}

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
