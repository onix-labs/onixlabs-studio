import type { EditorState, PluginView, Selection } from '@milkdown/kit/prose/state';
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import type { $Prose } from '@milkdown/utils';
import type { CursorBlinkingStyle } from '@shared/angular/services/settings/settings';
import { stepAcrossMarkEdge } from './mark-edge-arrows';

/**
 * Plugin key for the editor's caret.
 */
const caretKey: PluginKey = new PluginKey('markdown-caret');

/**
 * Holds the class that hides the browser's caret in the document. Anything inside the document that
 * takes text of its own, such as a fence's language field, sets its caret colour back.
 */
export const NO_NATIVE_CARET_CLASS: string = 'markdown-no-native-caret';

/**
 * Determines whether the document's own caret should not show for a selection, because something
 * else marks the place or nothing should.
 *
 * A gap cursor draws its own line. A selection inside a code fence belongs to the fence's editor,
 * which draws its own cursor once it has focus; until then, the fence is an opaque block and a caret
 * placed on it would land on its fallback rectangle, a second caret beside nothing (#1607).
 * @param selection The selection.
 * @returns Returns true when the document's caret should not show.
 */
export function caretBelongsElsewhere(selection: Selection): boolean {
  return !(selection instanceof TextSelection) || selection.$head.parent.type.spec.code === true;
}

/**
 * Draws the caret itself, in place of the browser's, whose blink cannot be changed. Only used for the
 * styles other than Blink, which is what the browser's caret does already.
 */
class DrawnCaret {
  /**
   * Holds the caret's element, a sibling of the document so that ProseMirror never sees it.
   */
  private readonly element: HTMLElement;

  /**
   * Holds the observer that keeps the caret in place as the document reflows.
   */
  private readonly resize: ResizeObserver;

  /**
   * Holds the listener that places the caret as the view takes or loses focus.
   */
  private readonly place: () => void = (): void => this.update();

  /**
   * Initializes a new instance of the {@link DrawnCaret} class.
   * @param view The editor view.
   * @param blinking The blinking style.
   */
  public constructor(
    private readonly view: EditorView,
    blinking: CursorBlinkingStyle,
  ) {
    const ownerDocument: Document = view.dom.ownerDocument;
    this.element = ownerDocument.createElement('div');
    this.element.className = `markdown-caret markdown-caret--${blinking}`;
    view.dom.parentElement?.appendChild(this.element);
    view.dom.addEventListener('focus', this.place);
    view.dom.addEventListener('blur', this.place);
    this.resize = new ResizeObserver(this.place);
    this.resize.observe(view.dom);
    this.update();
  }

  /**
   * Places the caret at the selection's head, or hides it for a range, an unfocused document, or a
   * selection whose place something else marks.
   */
  public update(): void {
    const parent: HTMLElement | null = this.element.parentElement;
    const selection: Selection = this.view.state.selection;
    if (
      parent === null ||
      !this.view.hasFocus() ||
      !selection.empty ||
      caretBelongsElsewhere(selection)
    ) {
      this.element.style.display = 'none';
      return;
    }
    try {
      const head: { top: number; bottom: number; left: number } = this.view.coordsAtPos(
        selection.head,
      );
      const origin: DOMRect = parent.getBoundingClientRect();
      this.element.style.display = 'block';
      this.element.style.top = `${head.top - origin.top}px`;
      this.element.style.left = `${head.left - origin.left}px`;
      this.element.style.height = `${head.bottom - head.top}px`;
    } catch {
      // The position can be mid-update for a moment; the next update places it.
      this.element.style.display = 'none';
    }
  }

  /**
   * Removes the caret and its listeners.
   */
  public destroy(): void {
    this.resize.disconnect();
    this.view.dom.removeEventListener('focus', this.place);
    this.view.dom.removeEventListener('blur', this.place);
    this.element.remove();
  }
}

/**
 * Builds the plugin that owns the document's caret, so that exactly one caret shows (#1607). Blink is
 * the browser's own caret; every other style is drawn, with the browser's hidden. Either way the
 * caret steps aside for a gap cursor and for a selection a code fence owns. At the edge of a mark,
 * the arrow keys stop once to choose whether what is typed next is inside the mark or out of it.
 *
 * Crepe's virtual cursor is not used: it reads the selection from the window its module was loaded
 * in, so in a modal or pop-out it drew from the main window's selection, beside the real caret.
 * @param blinking The blinking style.
 * @returns Returns the Milkdown plugin.
 */
export function createCaretPlugin(blinking: CursorBlinkingStyle): $Prose {
  const drawn: boolean = blinking !== 'blink';
  return $prose(
    (): Plugin =>
      new Plugin({
        key: caretKey,
        props: {
          handleKeyDown: stepAcrossMarkEdge,
          attributes: (state: EditorState): Record<string, string> =>
            drawn || caretBelongsElsewhere(state.selection) ? { class: NO_NATIVE_CARET_CLASS } : {},
        },
        view: (view: EditorView): PluginView => (drawn ? new DrawnCaret(view, blinking) : {}),
      }),
  );
}
