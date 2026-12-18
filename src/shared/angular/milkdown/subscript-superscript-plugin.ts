/**
 * Milkdown plugin for subscript and superscript support.
 *
 * Enables subscript and superscript formatting in the WYSIWYG editor.
 *
 * Supported methods:
 * - Markdown source: <sub> and <sup> HTML tags are parsed and rendered
 * - Paste: HTML content with <sub> and <sup> tags will be rendered correctly
 * - Input rules: Type ~text~ for subscript, ^text^ for superscript
 * - Serialization: Saves as <sub> and <sup> HTML tags in markdown
 *
 * Uses handleTextInput to intercept ~text~ before GFM strikethrough can match it.
 *
 * A subscript or superscript can hold other marks, and can sit inside them: `<sup>x<sub>2</sub></sup>`,
 * `*<sub>a</sub>*`, `<sub>a *b*</sub>`. Its tags are written either side of whatever it holds, so
 * nothing inside it is lost on save (#1724, #1748). Text that no other mark touches is written as it
 * is, as it always was, so a file that saved unchanged before still does.
 */
import { $mark, $remark, $prose } from '@milkdown/kit/utils';
import type { $Mark, $Prose, $Remark } from '@milkdown/utils';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import type { EditorView } from '@milkdown/prose/view';
import type { Transaction } from '@milkdown/prose/state';
import type { MarkType, ResolvedPos, DOMOutputSpec } from '@milkdown/prose/model';
import type { MarkSchema, MarkdownNode, ParserState, SerializerState } from '@milkdown/transformer';
import type { Mark } from '@milkdown/prose/model';
import type { Node as ProseMirrorNode } from '@milkdown/prose/model';
import type { Root, RootContent, PhrasingContent, Html, Parent, Parents } from 'mdast';
import type { Handle, Info, State } from 'mdast-util-to-markdown';
import type { Options as StringifyOptions } from 'remark-stringify';
import type { Node as UnistNode } from 'unist';
import { visit } from 'unist-util-visit';

/**
 * Number of leading characters preceding an opening delimiter to skip when
 * computing a match offset.
 */
const DELIMITER_OFFSET: number = 1;

/**
 * Index offset used to advance past a closing tag during transformation.
 */
const SKIP_CLOSING_TAG: number = 1;

/**
 * Offset to the node immediately following the current index.
 */
const NEXT_NODE_OFFSET: number = 1;

/**
 * Empty length used to detect paragraphs or matches with no content.
 */
const EMPTY_LENGTH: number = 0;

/**
 * Holds the kinds of mdast node whose children are phrasing, where inline `<sub>` and `<sup>` tags can
 * stand. Not only paragraphs: a heading, a table cell, or bold or italic text can hold them too, and
 * tags left as raw HTML there could not hold what the editor puts between them.
 */
const PHRASING_PARENTS: ReadonlySet<string> = new Set<string>([
  'paragraph',
  'heading',
  'tableCell',
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
  'subscript',
  'superscript',
]);

/**
 * Holds the kinds of mdast node that are marks in the editor, which a subscript covering just what one
 * covers is written inside (see {@link makesAMark}).
 */
const SAME_SPAN_MARKS: ReadonlySet<string> = new Set<string>([
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
]);

/**
 * Defines the type of the mdast node that holds a subscript's or superscript's plain text.
 */
type PlainTextType = 'subSupText';

/**
 * Names the mdast node the serialiser writes for the text of a subscript or superscript that no other
 * mark touches. It is not a `text` node, so Milkdown leaves the spaces it starts or ends with inside
 * the tags, where the editor shows them, rather than moving them out as it does for bold.
 */
const PLAIN_TEXT: PlainTextType = 'subSupText';

/**
 * Number of characters of preceding text to inspect for delimiter matching.
 */
const TEXT_LOOKBEHIND: number = 50;

/**
 * ProseMirror DOM output hole marker indicating where child content is rendered.
 */
const DOM_CONTENT_HOLE: number = 0;

/**
 * Custom mdast node types for subscript and superscript.
 */
interface SubSupNode {
  type: 'subscript' | 'superscript';
  children: PhrasingContent[];
}

/**
 * Holds the tag each kind is written with.
 */
const TAG_OF: Readonly<Record<SubSupNode['type'], string>> = {
  subscript: 'sub',
  superscript: 'sup',
};

/**
 * Describes the text of a subscript or superscript that no other mark touches, as the serialiser
 * holds it (see {@link PLAIN_TEXT}).
 */
interface PlainTextNode {
  /**
   * Gets the node's type.
   */
  readonly type: PlainTextType;

  /**
   * Gets the text.
   */
  readonly value: string;
}

/**
 * Describes a subscript or superscript as the serialiser builds it: what it holds is phrasing, or its
 * own plain text.
 */
interface WrittenSubSup {
  /**
   * Gets the node's type.
   */
  readonly type: SubSupNode['type'];

  /**
   * Gets what the node holds.
   */
  readonly children: readonly (PhrasingContent | PlainTextNode)[];
}

/**
 * Transforms a sequence of nodes containing inline HTML tags into custom nodes.
 * Handles patterns like: [text, html(<sub>), text, html(</sub>), text]. Everything between the tags
 * is kept, marks and all: bold text or a nested tag inside a subscript stays inside it.
 *
 * @param children The sequence of mdast nodes to scan and transform.
 * @param openTag Regular expression matching the opening HTML tag.
 * @param closeTag Regular expression matching the closing HTML tag.
 * @param nodeType The custom node type to create for matched sequences.
 * @returns A new array of nodes with matching tag sequences replaced by custom nodes.
 */
function transformInlineHtml(
  children: RootContent[],
  openTag: RegExp,
  closeTag: RegExp,
  nodeType: 'subscript' | 'superscript',
): RootContent[] {
  const result: RootContent[] = [];
  let i: number = 0;

  while (i < children.length) {
    const node: RootContent = children[i];

    // Check for opening tag in html node
    if (node.type === 'html' && openTag.test(node.value)) {
      // Check if opening tag contains content too (e.g., <sub>text</sub>)
      const fullMatch: RegExpMatchArray | null = new RegExp(
        `${openTag.source}(.+?)${closeTag.source}`,
        'i',
      ).exec(node.value);
      if (fullMatch) {
        const newNode: SubSupNode = {
          type: nodeType,
          children: [{ type: 'text', value: fullMatch[1] }],
        };
        result.push(newNode as unknown as RootContent);
        i++;
        continue;
      }

      const close: number | undefined = closingTagOf(children, i, openTag, closeTag);
      if (close !== undefined && makesAMark(children.slice(i + NEXT_NODE_OFFSET, close))) {
        const newNode: SubSupNode = {
          type: nodeType,
          children: children.slice(i + NEXT_NODE_OFFSET, close) as PhrasingContent[],
        };
        result.push(newNode as unknown as RootContent);
        i = close + SKIP_CLOSING_TAG; // Skip past closing tag
        continue;
      }
    }

    result.push(node);
    i++;
  }

  return result;
}

/**
 * Gets whether what stands between a pair of tags makes a subscript or superscript. A pair with
 * nothing between stays the raw HTML it is. So does a pair around nothing but one run of bold, italic,
 * strikethrough or a link, such as `<sub>*b*</sub>`: the editor holds a mark that covers just what
 * another covers without saying which is outside, and writes the other outside (`*<sub>b</sub>*`), so
 * a file that saved unchanged would not. Code or maths alone (`<sub>`x`</sub>`) is held inside, as
 * the editor writes it.
 * @param between The nodes between the tags.
 * @returns Returns true when they make one.
 */
function makesAMark(between: readonly RootContent[]): boolean {
  return between.length > 1 || (between.length === 1 && !SAME_SPAN_MARKS.has(between[0].type));
}

/**
 * Finds the closing tag that pairs with an opening one, passing over pairs of the same tag nested
 * between them.
 * @param children The sequence of mdast nodes.
 * @param open Where the opening tag is.
 * @param openTag Regular expression matching the opening HTML tag.
 * @param closeTag Regular expression matching the closing HTML tag.
 * @returns Returns where the closing tag is, or undefined when the tag is never closed.
 */
function closingTagOf(
  children: readonly RootContent[],
  open: number,
  openTag: RegExp,
  closeTag: RegExp,
): number | undefined {
  let depth: number = 0;
  for (let j: number = open + NEXT_NODE_OFFSET; j < children.length; j++) {
    const node: RootContent = children[j];
    if (node.type !== 'html') {
      continue;
    }
    if (openTag.test(node.value)) {
      depth++;
    } else if (closeTag.test(node.value)) {
      if (depth === EMPTY_LENGTH) {
        return j;
      }
      depth--;
    }
  }
  return undefined;
}

/**
 * Remark plugin that transforms inline <sub> and <sup> HTML tags
 * into custom mdast nodes that can be parsed by the mark schemas.
 */
export const remarkSubSup: $Remark<'remarkSubSup', undefined> = $remark(
  'remarkSubSup',
  (): (() => (tree: Root) => Root) =>
    (): ((tree: Root) => Root) =>
    (tree: Root): Root => {
      // First pass: handle complete <sub>...</sub> and <sup>...</sup> in single html nodes
      visit(
        tree,
        'html',
        (node: Html, index: number | undefined, parent: Parent | undefined): void => {
          if (index === undefined || !parent) return;

          const html: string = node.value;

          // Check for subscript: <sub>...</sub>
          const subMatch: RegExpMatchArray | null = /^<sub>(.+?)<\/sub>$/i.exec(html);
          if (subMatch) {
            const content: string = subMatch[1];
            const newNode: SubSupNode = {
              type: 'subscript',
              children: [{ type: 'text', value: content }],
            };
            parent.children[index] = newNode as unknown as RootContent;
            return;
          }

          // Check for superscript: <sup>...</sup>
          const supMatch: RegExpMatchArray | null = /^<sup>(.+?)<\/sup>$/i.exec(html);
          if (supMatch) {
            const content: string = supMatch[1];
            const newNode: SubSupNode = {
              type: 'superscript',
              children: [{ type: 'text', value: content }],
            };
            parent.children[index] = newNode as unknown as RootContent;
            return;
          }
        },
      );

      // Second pass: handle split inline HTML (separate open/close tags), wherever phrasing stands.
      // The visit goes on into the nodes made here, so a tag nested inside another is made too.
      visit(tree, (visited: UnistNode): void => {
        if (!PHRASING_PARENTS.has(visited.type)) return;
        const node: Parent = visited as Parent;
        if (!node.children || node.children.length === EMPTY_LENGTH) return;

        // Transform subscript sequences
        let transformed: RootContent[] = transformInlineHtml(
          node.children,
          /^<sub>$/i,
          /^<\/sub>$/i,
          'subscript',
        );

        // Transform superscript sequences
        transformed = transformInlineHtml(transformed, /^<sup>$/i, /^<\/sup>$/i, 'superscript');

        node.children = transformed;
      });

      return tree;
    },
);

/**
 * Reads a subscript or superscript into the document: the mark over everything it holds, other marks
 * and all.
 * @param state The parser's state.
 * @param node The subscript or superscript.
 * @param markType The mark to put over what it holds.
 */
function readSubSup(state: ParserState, node: MarkdownNode, markType: MarkType): void {
  state.openMark(markType);
  state.next(node.children ?? []);
  state.closeMark(markType);
}

/**
 * Opens a subscript or superscript in the serialiser's tree, or keeps it open, for a node it marks.
 * It spans every node it marks, so text inside it that another mark also covers (bold, say) is
 * written inside it too; the raw HTML node it was written as before held only the first node's text,
 * and lost the rest (#1724, #1748). The text of a node with no other mark is written by this mark
 * alone, as {@link PLAIN_TEXT}; a node with other marks is left to them and to its own runner.
 * @param state The serialiser's state.
 * @param mark The mark.
 * @param node The node it marks.
 * @param type Which kind of mark.
 * @returns Returns true when this mark wrote the node.
 */
function writeSubSup(
  state: SerializerState,
  mark: Mark,
  node: ProseMirrorNode,
  type: SubSupNode['type'],
): boolean {
  state.withMark(mark, type);
  if (!node.isText || node.marks.length > 1) {
    return false;
  }
  state.addNode(PLAIN_TEXT, undefined, node.text ?? '');
  return true;
}

/**
 * Builds the handler that writes a subscript or superscript as its tags either side of what it holds.
 * One straight inside a paragraph that holds only its own plain text writes that text as it is: that
 * is how the editor always wrote it, and how a paragraph's `<sub>` opened, so such a file saves
 * unchanged. Anything else (other marks inside, or a heading or table cell around it, where the
 * file's tags opened as raw HTML until now) is written as the text around it would be, escaped where
 * markdown needs it. Raw text would not do there: a `|` would end a table cell.
 * @param type Which kind of mark.
 * @returns Returns the handler, with the peek the serialiser asks for the first character it writes.
 */
function subSupHandler(type: SubSupNode['type']): Handle {
  const tag: string = TAG_OF[type];
  const handle: Handle = (
    node: WrittenSubSup,
    parent: Parents | undefined,
    state: State,
    info: Info,
  ): string => {
    const only: PhrasingContent | PlainTextNode | undefined =
      node.children.length === 1 ? node.children[0] : undefined;
    if (only?.type === PLAIN_TEXT && parent?.type === 'paragraph') {
      return `<${tag}>${only.value}</${tag}>`;
    }
    const phrasing: Parents = {
      type: 'paragraph',
      children: node.children.map((child: PhrasingContent | PlainTextNode): PhrasingContent =>
        child.type === PLAIN_TEXT ? { type: 'text', value: child.value } : child,
      ),
    };
    const tracker: ReturnType<State['createTracker']> = state.createTracker(info);
    const open: string = tracker.move(`<${tag}>`);
    const inside: string = tracker.move(
      state.containerPhrasing(phrasing, { ...tracker.current(), before: '>', after: '<' }),
    );
    return open + inside + tracker.move(`</${tag}>`);
  };
  return Object.assign(handle, { peek: (): string => '<' });
}

/**
 * Subscript mark schema.
 * Handles <sub> tags for pasting, markdown parsing, and serialization.
 */
export const subscriptMark: $Mark = $mark('subscript', (): MarkSchema => ({
  parseDOM: [{ tag: 'sub' }],
  toDOM: (): DOMOutputSpec => ['sub', DOM_CONTENT_HOLE],
  parseMarkdown: {
    match: (node: MarkdownNode): boolean => node.type === 'subscript',
    runner: readSubSup,
  },
  toMarkdown: {
    match: (mark: Mark): boolean => mark.type.name === 'subscript',
    runner: (state: SerializerState, mark: Mark, node: ProseMirrorNode): boolean =>
      writeSubSup(state, mark, node, 'subscript'),
  },
}));

/**
 * Superscript mark schema.
 * Handles <sup> tags for pasting, markdown parsing, and serialization.
 */
export const superscriptMark: $Mark = $mark('superscript', (): MarkSchema => ({
  parseDOM: [{ tag: 'sup' }],
  toDOM: (): DOMOutputSpec => ['sup', DOM_CONTENT_HOLE],
  parseMarkdown: {
    match: (node: MarkdownNode): boolean => node.type === 'superscript',
    runner: readSubSup,
  },
  toMarkdown: {
    match: (mark: Mark): boolean => mark.type.name === 'superscript',
    runner: (state: SerializerState, mark: Mark, node: ProseMirrorNode): boolean =>
      writeSubSup(state, mark, node, 'superscript'),
  },
}));

/**
 * Registers the handlers that write subscript and superscript.
 * @param ctx The editor's context.
 * @returns Returns the plugin's (empty) teardown.
 */
const subSupStringifyHandlers: MilkdownPlugin = (ctx: Ctx): (() => void) => {
  // mdast has no subscript or superscript of its own, so its handler map does not name them.
  const handlers: Readonly<Record<SubSupNode['type'], Handle>> = {
    subscript: subSupHandler('subscript'),
    superscript: subSupHandler('superscript'),
  };
  ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => ({
    ...previous,
    handlers: { ...previous.handlers, ...handlers },
  }));
  return (): void => undefined;
};

/**
 * Builds the change that finishes a typed `~text~` or `^text^`: the opening delimiter goes, and the
 * text between is marked as it stands. The text is not typed again, so it keeps the marks it has and
 * does not pick up those of the text before it: `^sup^~sub~` makes a superscript and then a
 * subscript, not a subscript inside the superscript (#1724). What is typed next is not marked, as
 * after bold's `**`.
 * @param state The editor's state.
 * @param start Where the opening delimiter is.
 * @param content The text between the delimiters.
 * @param markType The mark to put over it.
 * @returns Returns the change.
 */
function markTyped(
  state: EditorView['state'],
  start: number,
  content: string,
  markType: MarkType,
): Transaction {
  return state.tr
    .delete(start, start + DELIMITER_OFFSET)
    .addMark(start, start + content.length, markType.create())
    .removeStoredMark(markType);
}

/**
 * Plugin key for the subscript/superscript text input handler.
 */
const subSupPluginKey: PluginKey = new PluginKey('subscriptSuperscriptInput');

/**
 * ProseMirror plugin that handles ~text~ for subscript and ^text^ for superscript.
 * Uses handleTextInput which runs BEFORE input rules, allowing us to intercept
 * single-tilde patterns before GFM strikethrough (which matches ~{1,2}) can claim them.
 */
export const subscriptSuperscriptInputPlugin: $Prose = $prose((ctx: Ctx): Plugin => {
  const subMarkType: MarkType = subscriptMark.type(ctx);
  const supMarkType: MarkType = superscriptMark.type(ctx);

  return new Plugin({
    key: subSupPluginKey,
    props: {
      handleTextInput(view: EditorView, from: number, to: number, text: string): boolean {
        // Only check when typing a closing delimiter
        if (text !== '~' && text !== '^') {
          return false;
        }

        const state: EditorView['state'] = view.state;
        const $from: ResolvedPos = state.doc.resolve(from);
        const textBefore: string = $from.parent.textBetween(
          Math.max(EMPTY_LENGTH, $from.parentOffset - TEXT_LOOKBEHIND),
          $from.parentOffset,
          undefined,
          '\ufffc',
        );

        if (text === '~') {
          // Look for ~text pattern (single tilde, not double)
          // Match: not preceded by ~, then ~, then content without ~
          const match: RegExpMatchArray | null = /(?:^|[^~])~([^~]+)$/.exec(textBefore);
          if (match) {
            const content: string = match[1];
            const matchStart: number = textBefore.length - content.length - DELIMITER_OFFSET;
            const absoluteStart: number = from - (textBefore.length - matchStart);

            // Check character before the opening ~ to ensure it's not another ~
            const charBeforeMatch: string = textBefore[matchStart - DELIMITER_OFFSET];
            if (charBeforeMatch === '~') {
              // This is ~~text, let strikethrough handle it
              return false;
            }

            view.dispatch(markTyped(state, absoluteStart, content, subMarkType));
            return true;
          }
        }

        if (text === '^') {
          // Look for ^text pattern
          const match: RegExpMatchArray | null = /(?:^|[^^])\^([^^]+)$/.exec(textBefore);
          if (match) {
            const content: string = match[1];
            const matchStart: number = textBefore.length - content.length - DELIMITER_OFFSET;
            const absoluteStart: number = from - (textBefore.length - matchStart);

            view.dispatch(markTyped(state, absoluteStart, content, supMarkType));
            return true;
          }
        }

        return false;
      },
    },
  });
});

/**
 * Combined plugin array for subscript and superscript support.
 */
export const subscriptSuperscriptPlugin: MilkdownPlugin[] = [
  ...remarkSubSup,
  subscriptMark,
  superscriptMark,
  subSupStringifyHandlers,
  subscriptSuperscriptInputPlugin,
];
