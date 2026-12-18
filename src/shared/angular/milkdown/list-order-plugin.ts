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
    (node: ProseMirrorNode, position: number, parent: ProseMirrorNode | null, index: number) => {
      if (node.type === bulletList) {
        const first: ProseMirrorNode | null = node.maybeChild(0);
        if (first?.type !== listItem || first.attrs['listType'] !== 'ordered') {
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
