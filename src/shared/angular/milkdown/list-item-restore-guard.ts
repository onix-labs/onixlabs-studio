/**
 * Stops a list item's late caret restore from undoing what was typed since (#1774).
 *
 * Crepe's list item view (Milkdown 7.23) puts the caret back, one frame after an item is drawn, where
 * it was as the item was drawn: moving the item's content into place can leave the browser's caret
 * somewhere else. It puts it back by position, whatever happened in that frame. Typing faster than a
 * frame — `- one`, Enter, `two`, as a script types it — draws a new item, types into it, and then has
 * the caret pulled back to where the item began, so the next keys land before what was just typed and
 * the text comes out garbled.
 *
 * This hands each list item view an editor view whose `dispatch` lets that restore through only while
 * the document is the one the newest item was drawn over: a change since then means the caret was
 * moved by typing, which is where it belongs. Milkdown 7.25 cancels the restore the same way itself;
 * once the editor is on it, this guard can go (a canary in the spec says when).
 */

import type { Ctx, MilkdownPlugin, TimerType } from '@milkdown/ctx';
import { createTimer } from '@milkdown/ctx';
import { editorViewTimerCtx, EditorStateReady, nodeViewCtx } from '@milkdown/kit/core';
import { listItemSchema } from '@milkdown/kit/preset/commonmark';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';
import type { EditorView, NodeViewConstructor } from '@milkdown/kit/prose/view';

/**
 * The timer the editor's view waits for, so the guard is in place before the first item is drawn.
 */
const ListItemRestoreGuarded: TimerType = createTimer('ListItemRestoreGuarded');

/**
 * What a guarded view knows about the editor view it stands in for.
 */
interface Guarded {
  /**
   * Gets the view handed to the list item views in place of the editor's own.
   */
  readonly view: EditorView;

  /**
   * Gets or sets the document the newest list item was drawn over.
   */
  drawnOver: ProseMirrorNode | null;
}

/**
 * Holds each editor view's guarded stand-in, so every item of a view shares one, as Milkdown's
 * restores are gathered by view.
 */
const guardedViews: WeakMap<EditorView, Guarded> = new WeakMap<EditorView, Guarded>();

/**
 * Determines whether a transaction is a late restore of a caret that typing has since moved: it only
 * moves the selection, over a document other than the one the newest item was drawn over.
 * @param transaction The transaction.
 * @param drawnOver The document the newest list item was drawn over.
 * @returns Returns true when the transaction should be dropped.
 */
export function isStaleRestore(
  transaction: Transaction,
  drawnOver: ProseMirrorNode | null,
): boolean {
  return (
    drawnOver !== null &&
    !transaction.docChanged &&
    transaction.selectionSet &&
    transaction.before !== drawnOver
  );
}

/**
 * Gets the stand-in for an editor view that list item views are handed.
 * @param view The editor view.
 * @returns Returns the stand-in and what it knows.
 */
function guard(view: EditorView): Guarded {
  const known: Guarded | undefined = guardedViews.get(view);
  if (known !== undefined) {
    return known;
  }
  const guarded: Guarded = {
    view: new Proxy(view, {
      get: (target: EditorView, property: string | symbol): unknown => {
        if (property === 'dispatch') {
          return dispatch;
        }
        // Read from the view itself, so its getters and methods see their own private state.
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }),
    drawnOver: null,
  };
  /**
   * Dispatches a transaction to the editor's view, unless it is a stale restore.
   * @param transaction The transaction.
   */
  function dispatch(transaction: Transaction): void {
    if (!isStaleRestore(transaction, guarded.drawnOver)) {
      view.dispatch(transaction);
    }
  }
  guardedViews.set(view, guarded);
  return guarded;
}

/**
 * Wraps a list item view's constructor so the view it builds gets the guarded stand-in.
 * @param inner Milkdown's constructor.
 * @returns Returns the wrapped constructor.
 */
function guardedConstructor(inner: NodeViewConstructor): NodeViewConstructor {
  return (...args: Parameters<NodeViewConstructor>): ReturnType<NodeViewConstructor> => {
    const [node, view, ...rest] = args;
    const guarded: Guarded = guard(view);
    // The view is drawn over the state the editor has just taken.
    guarded.drawnOver = view.state.doc;
    return inner(node, guarded.view, ...rest);
  };
}

/**
 * The plugin putting the guard around the list item view, once every plugin has added its views and
 * before the editor's view is made.
 * @param ctx The editor's context.
 * @returns Returns the plugin's run.
 */
export const listItemRestoreGuard: MilkdownPlugin = (ctx: Ctx) => {
  ctx
    .record(ListItemRestoreGuarded)
    .update(editorViewTimerCtx, (timers: TimerType[]): TimerType[] => [
      ...timers,
      ListItemRestoreGuarded,
    ]);
  return async (): Promise<() => void> => {
    // Milkdown's `$view` adds its view in the same turn the schema is ready. The state is only made
    // after the parser, serialiser and commands, each of which waits for the schema first, so by
    // then every view is in place; and the editor's view, which reads them, waits for this guard's
    // timer. The spec's typing case fails if the list item view were ever left unwrapped.
    await ctx.wait(EditorStateReady);
    const id: string = listItemSchema.node.id;
    ctx.update(
      nodeViewCtx,
      (views: [string, NodeViewConstructor][]): [string, NodeViewConstructor][] =>
        views.map(
          ([name, constructor]: [string, NodeViewConstructor]): [string, NodeViewConstructor] =>
            name === id ? [name, guardedConstructor(constructor)] : [name, constructor],
        ),
    );
    ctx.done(ListItemRestoreGuarded);
    return (): void => {
      ctx.update(editorViewTimerCtx, (timers: TimerType[]): TimerType[] =>
        timers.filter((timer: TimerType): boolean => timer !== ListItemRestoreGuarded),
      );
      ctx.clearTimer(ListItemRestoreGuarded);
    };
  };
};
