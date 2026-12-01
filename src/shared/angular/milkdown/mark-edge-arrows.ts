import { Mark } from '@milkdown/kit/prose/model';
import type { Node as ProseMirrorNode, ResolvedPos } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { Selection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { arrowDirection } from './arrow-direction';

/**
 * Reads the marks on either side of a position in text.
 * @param $pos The position.
 * @returns Returns the marks of the text before and after it, each undefined where there is none.
 */
function marksAround(
  $pos: ResolvedPos,
): [readonly Mark[] | undefined, readonly Mark[] | undefined] {
  const index: number = $pos.index();
  const after: ProseMirrorNode | null = $pos.parent.maybeChild(index);
  let before: ProseMirrorNode | null = $pos.textOffset > 0 ? after : null;
  if (before === null && index > 0) {
    before = $pos.parent.maybeChild(index - 1);
  }
  return [before?.marks, after?.marks];
}

/**
 * Gives the arrow keys a stop at the edge of a mark, so the caret can be inside the mark or outside
 * it there and what is typed next follows (#1607). At the edge of bold text, the first Right stays put
 * and leaves the bold behind; the next moves on. Arriving at an edge keeps the marks of the text the
 * caret came from. The choice is the editor's stored marks, which the ribbon shows.
 *
 * Ported from the key handler of `prosemirror-virtual-cursor` (MIT, © 2022 ocavue), which Studio no
 * longer uses for drawing; here it reads the arrow's direction through the text's, so right-to-left
 * text steps the right way.
 * @param view The editor view.
 * @param event The key event.
 * @returns Returns true when the key was handled.
 */
export function stepAcrossMarkEdge(view: EditorView, event: KeyboardEvent): boolean {
  const selection: Selection = view.state.selection;
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.isComposing ||
    (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
    !(selection instanceof TextSelection) ||
    !selection.empty
  ) {
    return false;
  }
  const direction: -1 | 1 | undefined = arrowDirection(view, event.key);
  const $pos: ResolvedPos = selection.$head;
  const [before, after]: [readonly Mark[] | undefined, readonly Mark[] | undefined] =
    marksAround($pos);
  const marks: readonly Mark[] = view.state.storedMarks ?? $pos.marks();
  if (before !== undefined && after !== undefined && !Mark.sameSet(before, after)) {
    const toward: readonly Mark[] = direction === -1 ? before : after;
    if (!Mark.sameSet(toward, marks)) {
      view.dispatch(view.state.tr.setStoredMarks(toward));
      return true;
    }
  }
  const nodeSize: number | undefined = $pos.parent.maybeChild($pos.index())?.nodeSize;
  const arriving: boolean =
    direction === -1 ? $pos.textOffset === 1 : $pos.textOffset + 1 === nodeSize;
  if (!arriving) {
    return false;
  }
  view.dispatch(
    view.state.tr
      .setSelection(TextSelection.create(view.state.doc, $pos.pos + (direction ?? 1)))
      .setStoredMarks($pos.marks()),
  );
  return true;
}
