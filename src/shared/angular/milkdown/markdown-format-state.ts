import type {
  Mark,
  MarkType,
  Node as ProseMirrorNode,
  ResolvedPos,
} from '@milkdown/kit/prose/model';
import type { EditorState, Selection } from '@milkdown/kit/prose/state';
import { blockTypeAt, sharedDepthOf } from '@shared/angular/milkdown/markdown-block-type';
import { MarkdownFormatState } from '@shared/angular/services/markdown-commands/markdown-commands';

/**
 * The lists and the quote found around a selection.
 */
interface BlockContext {
  /**
   * Gets whether a blockquote holds the whole selection.
   */
  readonly blockquote: boolean;

  /**
   * Gets whether a bullet list whose item is not a task holds the whole selection.
   */
  readonly bulletList: boolean;

  /**
   * Gets whether a numbered list holds the whole selection.
   */
  readonly orderedList: boolean;

  /**
   * Gets whether a task item holds the whole selection.
   */
  readonly taskList: boolean;
}

/**
 * Finds whether a mark applies to a selection. At a collapsed caret it is the mark the next typed
 * character would carry: the stored marks when a toggle has set them, else the marks at the caret. A
 * range carries it only when every piece of text in it does, as word processors show it: a range
 * half bold does not press Bold.
 * @param state The editor state.
 * @param name The mark's type name.
 * @returns Returns true when the mark applies.
 */
function hasMark(state: EditorState, name: string): boolean {
  const type: MarkType | undefined = state.schema.marks[name];
  if (type === undefined) {
    return false;
  }
  const selection: Selection = state.selection;
  if (selection.empty) {
    const marks: readonly Mark[] = state.storedMarks ?? selection.$from.marks();
    return type.isInSet(marks) !== undefined;
  }
  let sawText: boolean = false;
  let everywhere: boolean = true;
  state.doc.nodesBetween(selection.from, selection.to, (node: ProseMirrorNode): boolean => {
    if (!everywhere) {
      return false;
    }
    if (node.isText) {
      sawText = true;
      everywhere = type.isInSet(node.marks) !== undefined;
    }
    return true;
  });
  return sawText && everywhere;
}

/**
 * Walks every block holding the whole selection, from the document down, noting each list and quote:
 * a list in a quote reports both, and a list in a list reports each. A list counts as a task list when
 * the item the selection starts in is a task (its `checked` attribute is set); a bullet list of tasks
 * presses Tasks alone, while a numbered list of tasks presses both.
 * @param selection The editor's selection.
 * @returns Returns the lists and quote around the selection.
 */
function blockContextAt(selection: Selection): BlockContext {
  const from: ResolvedPos = selection.$from;
  let blockquote: boolean = false;
  let bulletList: boolean = false;
  let orderedList: boolean = false;
  let taskList: boolean = false;
  for (let depth: number = sharedDepthOf(selection); depth > 0; depth--) {
    const name: string = from.node(depth).type.name;
    if (name === 'blockquote') {
      blockquote = true;
    } else if (name === 'bullet_list' || name === 'ordered_list') {
      // A task's `checked` is a boolean; a plain item's is null.
      const isTask: boolean =
        depth < from.depth && typeof from.node(depth + 1).attrs['checked'] === 'boolean';
      taskList ||= isTask;
      orderedList ||= name === 'ordered_list';
      bulletList ||= name === 'bullet_list' && !isTask;
    }
  }
  return { blockquote, bulletList, orderedList, taskList };
}

/**
 * Finds everything that applies at an editor's selection — the block type, the marks on its text and
 * the lists and quotes around it — for the ribbon and the tool strip to press their buttons by. Both
 * derive their state here, so they always agree.
 * @param state The editor state, read after the view has it, so the stored marks are current.
 * @returns Returns the format state at the selection.
 */
export function formatStateAt(state: EditorState): MarkdownFormatState {
  return {
    blockType: blockTypeAt(state.selection),
    ...blockContextAt(state.selection),
    bold: hasMark(state, 'strong'),
    italic: hasMark(state, 'emphasis'),
    strikethrough: hasMark(state, 'strike_through'),
    inlineCode: hasMark(state, 'inlineCode'),
  };
}
