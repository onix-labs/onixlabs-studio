import { type EditorState, Plugin, PluginKey, type PluginView } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import type { $Prose } from '@milkdown/utils';

/**
 * Plugin key for the state-change plugin.
 */
const stateChangeKey: PluginKey = new PluginKey('studio-state-change');

/**
 * Finds whether a transaction changed what the ribbon reads: the selection, the stored marks (a
 * toggle at a collapsed caret changes only these), or the document (and with it the undo history).
 * @param state The view's new state.
 * @param previous The state before it.
 * @returns Returns true when any of them changed.
 */
export function stateChanged(state: EditorState, previous: EditorState): boolean {
  return (
    state.doc !== previous.doc ||
    state.storedMarks !== previous.storedMarks ||
    !state.selection.eq(previous.selection)
  );
}

/**
 * Creates a plugin that reports each new editor state that changed the selection, the stored marks or
 * the document, once the view has it.
 *
 * Milkdown's listener reports a selection only when the selection object moves, and reports it from
 * inside the state's `apply`, before the view holds the new state — so a bold toggle at the caret went
 * unseen and the undo history read from the view lagged a step. A plugin view's `update` runs after
 * the view has taken the new state, on every transaction.
 * @param changed Hears the view's new state.
 * @returns Returns the plugin.
 */
export function createStateChangePlugin(changed: (state: EditorState) => void): $Prose {
  return $prose(
    (): Plugin =>
      new Plugin({
        key: stateChangeKey,
        view: (): PluginView => ({
          update: (view: EditorView, previous: EditorState): void => {
            if (stateChanged(view.state, previous)) {
              changed(view.state);
            }
          },
        }),
      }),
  );
}
