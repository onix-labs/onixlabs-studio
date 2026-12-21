import type { EditorView } from '@milkdown/kit/prose/view';

/**
 * Determines which way through the document an arrow key moves the caret: back for Up and for the
 * arrow pointing at the start of the line, forward for Down and the other. Left is back in
 * left-to-right text and forward in right-to-left text.
 * @param view The editor view, whose selection's text sets the direction.
 * @param key The key, as a keyboard event names it.
 * @returns Returns -1 for back, 1 for forward, or undefined for a key that is not an arrow.
 */
export function arrowDirection(view: EditorView, key: string): -1 | 1 | undefined {
  switch (key) {
    case 'ArrowUp':
      return -1;
    case 'ArrowDown':
      return 1;
    case 'ArrowLeft':
      return isRightToLeft(view) ? 1 : -1;
    case 'ArrowRight':
      return isRightToLeft(view) ? -1 : 1;
    default:
      return undefined;
  }
}

/**
 * Determines whether the text at the selection's head runs right to left.
 * @param view The editor view.
 * @returns Returns true for right-to-left text.
 */
function isRightToLeft(view: EditorView): boolean {
  let holder: Element | null;
  try {
    holder = view.domAtPos(view.state.selection.head).node.parentElement;
  } catch {
    holder = null;
  }
  // Read through the editor's own window: it may be a modal or pop-out, not the main window.
  const window: Window | null = view.dom.ownerDocument.defaultView;
  return window?.getComputedStyle(holder ?? view.dom).direction === 'rtl';
}
