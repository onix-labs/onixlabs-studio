import {
  Fragment,
  type Mark,
  type Node as ProseMirrorNode,
  type NodeType,
  type ResolvedPos,
  Slice,
} from '@milkdown/kit/prose/model';
import { type EditorState, Plugin, PluginKey } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import type { $Prose } from '@milkdown/utils';
import type {
  MarkdownDefaultPaste,
  MarkdownRichPaste,
} from '@shared/angular/services/settings/settings-registry';

/**
 * Matches a run of line endings of any platform: one or more, so a blank line makes no empty
 * paragraph.
 */
const LINE_BREAKS: RegExp = /(?:\r\n?|\n)+/;

/**
 * Matches a Windows or old Mac line ending.
 */
const CRLF: RegExp = /\r\n?/g;

/**
 * Matches a blank line, with the line ending before it and any blank lines after it. Line endings
 * are LF by then.
 */
const BLANK_LINES: RegExp = /\n[ \t]*\n\s*/;

/**
 * Holds how deep a slice of paragraphs is open at each end: one level, so its first line joins the
 * block the caret is in and its last line the rest of that block.
 */
const OPEN_PARAGRAPH_DEPTH: number = 1;

/**
 * Inserts plain text at the selection, replacing it. In a paragraph, list item or quote a line break
 * is a soft break and the text goes in as it is, except that in a paragraph a blank line starts a new
 * paragraph: the save would otherwise write it as `&#xA;&#xA;` to keep it inside the one paragraph.
 * A table cell holds a single paragraph, so there the text goes in whole.
 * A heading cannot hold a line break — the save would split it into a heading and a paragraph
 * (#1660) — so there each further line starts a new paragraph, blank lines between them dropped, as
 * a paste of plain text does. A code block takes the text whole.
 * @param view The editor's view.
 * @param text The text.
 */
export function insertPlainText(view: EditorView, text: string): void {
  const state: EditorState = view.state;
  const $from: ResolvedPos = state.selection.$from;
  const parent: NodeType = $from.parent.type;
  const paragraph: NodeType | undefined = state.schema.nodes['paragraph'];
  const lines: string[] =
    parent === paragraph ? text.replace(CRLF, '\n').split(BLANK_LINES) : text.split(LINE_BREAKS);
  if (
    lines.length === 1 ||
    parent.spec.code === true ||
    paragraph === undefined ||
    (parent === paragraph && !holdsMoreParagraphs($from, paragraph))
  ) {
    view.dispatch(state.tr.insertText(text.replace(CRLF, '\n')).scrollIntoView());
    return;
  }
  const marks: readonly Mark[] = state.storedMarks ?? $from.marks();
  const paragraphs: ProseMirrorNode[] = lines.map((line: string): ProseMirrorNode =>
    paragraph.create(null, line.length === 0 ? null : state.schema.text(line, marks)),
  );
  const slice: Slice = new Slice(
    Fragment.from(paragraphs),
    OPEN_PARAGRAPH_DEPTH,
    OPEN_PARAGRAPH_DEPTH,
  );
  view.dispatch(state.tr.replaceSelection(slice).scrollIntoView());
}

/**
 * Tells whether the block holding the caret's paragraph can hold two paragraphs where that one is. A
 * table cell holds exactly one, so text pasted there keeps its blank lines inside the cell rather than
 * splitting the table.
 * @param $from The caret's place, inside a paragraph.
 * @param paragraph The paragraph type.
 * @returns Returns true when the paragraph can become two.
 */
function holdsMoreParagraphs($from: ResolvedPos, paragraph: NodeType): boolean {
  const index: number = $from.index(-1);
  return $from
    .node(-1)
    .canReplace(index, index + 1, Fragment.from([paragraph.create(), paragraph.create()]));
}

/**
 * Holds the elements Basic Only keeps: emphasis, links, lists and headings, plus the blocks that
 * separate them.
 */
const BASIC_TAGS: ReadonlySet<string> = new Set<string>([
  'a',
  'b',
  'blockquote',
  'br',
  'code',
  'del',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'i',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'strong',
  'ul',
]);

/**
 * Plugin key for the Basic Only paste filter.
 */
const basicPasteKey: PluginKey = new PluginKey('basic-rich-paste');

/**
 * Reduces pasted HTML to its basic formatting: every other element gives way to its contents, and
 * every attribute but a link's address goes.
 * @param html The pasted HTML fragment.
 * @returns Returns the reduced HTML.
 */
export function keepBasicFormatting(html: string): string {
  const parsed: Document = new DOMParser().parseFromString(html, 'text/html');
  for (const element of Array.from(parsed.body.querySelectorAll('*'))) {
    if (!BASIC_TAGS.has(element.tagName.toLowerCase())) {
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    const href: string | null = element.tagName === 'A' ? element.getAttribute('href') : null;
    for (const name of element.getAttributeNames()) {
      element.removeAttribute(name);
    }
    if (href !== null) {
      element.setAttribute('href', href);
    }
  }
  return parsed.body.innerHTML;
}

/**
 * The plugin that applies Basic Only to a rich paste, ahead of the paste's parsing.
 */
export const basicRichPastePlugin: $Prose = $prose(
  (): Plugin =>
    new Plugin({
      key: basicPasteKey,
      props: { transformPastedHTML: (html: string): string => keepBasicFormatting(html) },
    }),
);

/**
 * Pastes clipboard text as the Default Paste setting says. A paste that keeps its rich formatting, or
 * text read as Markdown, is left to the editor's own paste.
 * @param view The editor view.
 * @param clipboard The clipboard's contents.
 * @param defaultPaste The Default Paste setting.
 * @param richPaste The Rich Paste Formatting setting.
 * @returns Returns true when the paste was handled here.
 */
export function pasteClipboardText(
  view: EditorView,
  clipboard: DataTransfer,
  defaultPaste: MarkdownDefaultPaste,
  richPaste: MarkdownRichPaste,
): boolean {
  if (view.state.selection.$from.parent.type.spec.code === true) {
    return false;
  }
  const text: string = clipboard.getData('text/plain');
  const rich: boolean = clipboard.getData('text/html').length > 0;
  if (text.length === 0 || (rich && richPaste !== 'none')) {
    return false;
  }
  if (rich && defaultPaste === 'markdown') {
    // With the formatting dropped, what's left pastes as the text it is.
    return view.pasteText(text);
  }
  if (defaultPaste === 'markdown') {
    return false;
  }
  if (defaultPaste === 'plain') {
    insertPlainText(view, text);
    return true;
  }
  const codeBlock: NodeType | undefined = view.state.schema.nodes['code_block'];
  if (codeBlock === undefined) {
    return false;
  }
  const block: ProseMirrorNode = codeBlock.create(null, view.state.schema.text(text));
  view.dispatch(view.state.tr.replaceSelectionWith(block).scrollIntoView());
  return true;
}

/**
 * Inserts an image into the document at a position.
 * @param view The editor view.
 * @param source The image's source.
 * @param alt The image's alt text.
 * @param position The position to insert at, or undefined for the selection.
 */
export function insertImage(
  view: EditorView,
  source: string,
  alt: string,
  position?: number,
): void {
  const type: NodeType | undefined =
    view.state.schema.nodes['image-block'] ?? view.state.schema.nodes['image'];
  if (type === undefined) {
    return;
  }
  const node: ProseMirrorNode =
    type.name === 'image' ? type.create({ src: source, alt }) : type.create({ src: source });
  view.dispatch(
    (position === undefined
      ? view.state.tr.replaceSelectionWith(node)
      : // The document may have shrunk while the image was being stored.
        view.state.tr.insert(Math.min(position, view.state.doc.content.size), node)
    ).scrollIntoView(),
  );
}

/**
 * Finds the image files in a clipboard or a drop.
 * @param transfer The clipboard or drop's contents.
 * @returns Returns the image files.
 */
export function imageFilesOf(transfer: DataTransfer): readonly File[] {
  return Array.from(transfer.files).filter((file: File): boolean => file.type.startsWith('image/'));
}
