/**
 * Keeps a markdown file's own conventions when the editor writes it back.
 *
 * The editor does not edit the file's text: it parses the file into a document, and every edit
 * serialises the whole document again. Left to its defaults the serialiser writes one canonical form,
 * so the first keystroke in a file written another way rewrites every line of it. Instead, the
 * file's conventions are read as it opens ({@link detectMarkdownConventions}) and the serialiser is
 * told to write them ({@link markdownConventionsPlugin}).
 *
 * Kept, as the file has them:
 * - line endings (LF or CRLF, from the first line ending; a file mixing both is written with that one);
 * - the bullet (`-`, `*` or `+`), the ordered-list delimiter (`.` or `)`), and whether ordered items
 *   are all numbered alike (`1.` `1.` `1.`) or counted up;
 * - the divider's character, length and spacing (`---`, `***`, `* * *`, `___`);
 * - the code fence character (backticks or tildes);
 * - setext (underlined) or ATX (`#`) level-one and level-two headings, and closing `#`s;
 * - the emphasis and strong markers for new text (existing text keeps its own already); inside a
 *   word, where `_` can neither open nor close, `*` is written instead;
 * - the blank lines between front matter and what follows it;
 * - a ```` ```latex ```` fence, which stays a fence rather than becoming a `$$` block;
 * - an underscore inside a word (`snake_case`), which is no longer escaped.
 *
 * Still normalised, as reviewed decisions (#1608) — each would need the file's own text for that
 * construct, which the document does not keep:
 * - reference links and their definitions become inline links (Milkdown resolves them as it parses);
 * - table cells are re-padded and the delimiter row shortened;
 * - characters the serialiser considers unsafe are escaped, and entities (`&amp;`) are decoded;
 * - a hard break of two trailing spaces is written as a backslash;
 * - an indented code block becomes a fenced one;
 * - list items are indented by one space after the marker;
 * - a bare URL is written as an autolink (`<https://…>`);
 * - runs of blank lines collapse to one, leading spaces of a paragraph go, and the file ends with
 *   exactly one line ending;
 * - each convention is one per file, taken from its first use: a file mixing `-` and `*` lists, or
 *   backtick and tilde fences, is written with the first one throughout;
 * - a setext heading's underline is as long as its text;
 * - an alert whose body starts with a list or other block gains a blank quote line after its marker;
 * - conventions are read once, as the editor is built: a change on disk loaded into an open editor
 *   keeps the conventions it opened with.
 *
 * Also still normalised, as reviewed decisions (#1660), each recorded in the round-trip golden named:
 * - an image title in single quotes is written in double quotes (`corpus__README.md`);
 * - a list that is loose anywhere gets a blank line between every item
 *   (`corpus__docs__language-servers__adding-a-server.md`);
 * - single-tilde strikethrough is written with two (`~a~` becomes `~~a~~`;
 *   `torture__emphasis-variants`);
 * - a code span loses the padding spaces inside its backticks (`` `` a ` b `` `` becomes
 *   ``` ``a ` b`` ```; `torture__code-variants`);
 * - an emoji shortcode is written as its emoji when emoji conversion is on (`:smile:` becomes 😄;
 *   `torture__unicode`);
 * - a list straight after another list of the same kind switches marker (`+` becomes `*`), so the
 *   two do not merge into one (`torture__list-markers-and-spacing`);
 * - a line break straight before inline HTML is written as a space, because some tags opening a
 *   line would start an HTML block;
 * - spaces at the end of a line are dropped, as the parser drops them;
 * - bold, italic or strikethrough that could not otherwise open or close where it stands has the
 *   letter or space beside its markers written as a character reference (`**x.**&#x79;`).
 * Kept since #1660: the markdown in an image's alt text (`![alt *text*](a.png)`), while the alt text
 * is unchanged.
 *
 * A file that uses none of a convention (no lists, say) gets the editor's default for it: `*`
 * bullets, `***` dividers, backtick fences, ATX headings and LF.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import {
  editorStateTimerCtx,
  ParserReady,
  parserCtx,
  remarkStringifyOptionsCtx,
} from '@milkdown/kit/core';
import { codeBlockSchema } from '@milkdown/kit/preset/commonmark';
import { $remark, addTimer } from '@milkdown/kit/utils';
import type { Node as ProseMirrorNode } from '@milkdown/prose/model';
import type { NodeSchema, Parser, SerializerState } from '@milkdown/transformer';
import type { Code, Heading, List, Nodes, Parents, Root } from 'mdast';
import type { Handle, Info, State } from 'mdast-util-to-markdown';
import type { Options as StringifyOptions } from 'remark-stringify';
import remarkFrontmatter from 'remark-frontmatter';
import remarkParse from 'remark-parse';
import { type Compiler, type Processor, unified } from 'unified';
import type { VFile } from 'vfile';
import { FRONT_MATTER_KINDS } from './front-matter-plugin';

/**
 * The conventions a markdown file is written in, as the serialiser takes them.
 */
export interface MarkdownConventions {
  /**
   * Gets the line ending.
   */
  readonly lineEnding: '\n' | '\r\n';

  /**
   * Gets the bullet of an unordered list item.
   */
  readonly bullet: '-' | '*' | '+';

  /**
   * Gets the delimiter after an ordered list item's number.
   */
  readonly bulletOrdered: '.' | ')';

  /**
   * Gets whether ordered list items count up (`1.` `2.`) rather than repeat the first number.
   */
  readonly incrementListMarker: boolean;

  /**
   * Gets the divider's character.
   */
  readonly rule: '-' | '*' | '_';

  /**
   * Gets how many times the divider's character repeats.
   */
  readonly ruleRepetition: number;

  /**
   * Gets whether the divider's characters are spaced (`* * *`).
   */
  readonly ruleSpaces: boolean;

  /**
   * Gets the marker of new emphasis.
   */
  readonly emphasis: '*' | '_';

  /**
   * Gets the marker of new strong text.
   */
  readonly strong: '*' | '_';

  /**
   * Gets the code fence's character.
   */
  readonly fence: '`' | '~';

  /**
   * Gets whether level-one and level-two headings are underlined rather than marked with `#`.
   */
  readonly setext: boolean;

  /**
   * Gets whether a `#` heading is closed with `#`s too.
   */
  readonly closeAtx: boolean;

  /**
   * Gets the blank lines between the front matter and the block after it.
   */
  readonly frontMatterGap: number;
}

/**
 * The conventions the editor writes when a file shows none: its long-standing canonical form.
 */
export const DEFAULT_MARKDOWN_CONVENTIONS: MarkdownConventions = {
  lineEnding: '\n',
  bullet: '*',
  bulletOrdered: '.',
  incrementListMarker: true,
  rule: '*',
  ruleRepetition: 3,
  ruleSpaces: false,
  emphasis: '*',
  strong: '*',
  fence: '`',
  setext: false,
  closeAtx: false,
  frontMatterGap: 1,
};

/**
 * The language a `$$` math block carries in the document. A fence the file wrote as ```` ```latex ````
 * keeps the case it was written in, which is how the two are told apart.
 */
export const MATH_BLOCK_LANGUAGE: string = 'LaTeX';

/**
 * The fewest characters a divider can have.
 */
const MIN_RULE_REPETITION: number = 3;

/**
 * Matches an ATX heading's closing sequence: `#`s after a space at the end of the line.
 */
const CLOSING_ATX: RegExp = /[ \t]#+[ \t]*$/;

/**
 * Matches an underscore the serialiser escaped between two letters or digits. Inside a word an
 * underscore can neither open nor close emphasis, so the escape is noise.
 */
const INTRAWORD_UNDERSCORE: RegExp = /(?<=[\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu;

/**
 * Matches a letter or digit: beside one, an `_` emphasis marker is inside a word.
 */
const WORD_CHARACTER: RegExp = /[\p{L}\p{N}]/u;

/**
 * Describes emphasis or strong text as the serialiser receives it, with the marker it was written in.
 */
interface MarkedNode {
  readonly type: string;
  readonly marker?: string;
  readonly children?: readonly MarkedNode[];
}

/**
 * Reads the conventions a markdown file is written in. Each comes from the first construct that
 * shows it; a convention the file never shows takes {@link DEFAULT_MARKDOWN_CONVENTIONS}' value.
 * @param source The file's text.
 * @returns Returns the conventions.
 */
export function detectMarkdownConventions(source: string): MarkdownConventions {
  const text: string = toLf(source);
  const tree: Root = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, [...FRONT_MATTER_KINDS])
    .parse(text);
  const found: Partial<Record<keyof MarkdownConventions, unknown>> = {};
  const take: Take = <K extends keyof MarkdownConventions>(
    key: K,
    value: MarkdownConventions[K],
  ): void => {
    found[key] ??= value;
  };
  take('lineEnding', lineEndingOf(source));
  const gap: number | undefined = frontMatterGapOf(tree);
  if (gap !== undefined) {
    take('frontMatterGap', gap);
  }
  walk(tree, (node: Nodes): void => {
    const raw: string = sourceOf(text, node);
    if (raw.length === 0) {
      return;
    }
    switch (node.type) {
      case 'list':
        readList(node, text, take);
        break;
      case 'thematicBreak': {
        const character: string = raw.charAt(0);
        take('rule', character as MarkdownConventions['rule']);
        take('ruleRepetition', Math.max(MIN_RULE_REPETITION, raw.split(character).length - 1));
        take('ruleSpaces', /\s/.test(raw.trim()));
        break;
      }
      case 'emphasis':
        take('emphasis', raw.charAt(0) as MarkdownConventions['emphasis']);
        break;
      case 'strong':
        take('strong', raw.charAt(0) as MarkdownConventions['strong']);
        break;
      case 'code':
        readFence(node, raw, take);
        break;
      case 'heading':
        readHeading(node, raw, take);
        break;
      default:
        break;
    }
  });
  return { ...DEFAULT_MARKDOWN_CONVENTIONS, ...(found as Partial<MarkdownConventions>) };
}

/**
 * Records a convention, unless an earlier construct has already shown it.
 */
type Take = <K extends keyof MarkdownConventions>(key: K, value: MarkdownConventions[K]) => void;

/**
 * Visits every node of a tree, parents before their children, in document order.
 * @param node The tree, or a node of it.
 * @param visit Called with each node.
 */
function walk(node: Nodes, visit: (node: Nodes) => void): void {
  visit(node);
  if ('children' in node) {
    for (const child of node.children) {
      walk(child, visit);
    }
  }
}

/**
 * Gets the text a node was parsed from.
 * @param text The file's text.
 * @param node The node.
 * @returns Returns its text, or the empty string for a node with no position.
 */
function sourceOf(text: string, node: Nodes): string {
  const start: number | undefined = node.position?.start.offset;
  const end: number | undefined = node.position?.end.offset;
  return start === undefined || end === undefined ? '' : text.slice(start, end);
}

/**
 * Gets a file's line ending: the first one it has.
 * @param source The file's text.
 * @returns Returns CRLF when the first line ends with one, otherwise LF.
 */
function lineEndingOf(source: string): MarkdownConventions['lineEnding'] {
  const end: number = source.search(/\r\n|\n/);
  return end !== -1 && source.charAt(end) === '\r' ? '\r\n' : '\n';
}

/**
 * Gets the blank lines between a file's front matter and the block after it.
 * @param tree The file's tree.
 * @returns Returns the count, or undefined for a file with no front matter or nothing after it.
 */
function frontMatterGapOf(tree: Root): number | undefined {
  const [first, second] = tree.children;
  const end: number | undefined = first?.position?.end.line;
  const start: number | undefined = second?.position?.start.line;
  if (
    first === undefined ||
    !(FRONT_MATTER_KINDS as readonly string[]).includes(first.type) ||
    end === undefined ||
    start === undefined
  ) {
    return undefined;
  }
  return Math.max(0, start - end - 1);
}

/**
 * Reads a list's bullet, or its delimiter and numbering.
 * @param list The list.
 * @param text The file's text.
 * @param take Records a convention.
 */
function readList(list: List, text: string, take: Take): void {
  const markers: string[] = list.children.map(
    (item: Nodes): string => sourceOf(text, item).split(/[ \t\n]/, 1)[0],
  );
  if (!list.ordered) {
    take('bullet', markers[0].charAt(0) as MarkdownConventions['bullet']);
    return;
  }
  take('bulletOrdered', markers[0].slice(-1) as MarkdownConventions['bulletOrdered']);
  // One item shows no numbering; two or more show whether they count up.
  if (markers.length > 1) {
    take('incrementListMarker', parseInt(markers[1], 10) !== parseInt(markers[0], 10));
  }
}

/**
 * Reads a code block's fence character. An indented code block shows none.
 * @param code The code block.
 * @param raw Its text.
 * @param take Records a convention.
 */
function readFence(code: Code, raw: string, take: Take): void {
  const character: string = raw.trimStart().charAt(0);
  if (character === '`' || character === '~') {
    take('fence', character);
  }
}

/**
 * Reads whether headings are underlined, and whether a `#` heading is closed.
 * @param heading The heading.
 * @param raw Its text.
 * @param take Records a convention.
 */
function readHeading(heading: Heading, raw: string, take: Take): void {
  const atx: boolean = raw.trimStart().startsWith('#');
  // Only the first two levels can be underlined, so only they show which a file prefers.
  if (heading.depth <= 2) {
    take('setext', !atx);
  }
  if (atx) {
    take('closeAtx', CLOSING_ATX.test(raw));
  }
}

/**
 * Builds the plugins that write a document in the given conventions.
 * @param conventions The conventions.
 * @returns Returns the plugins.
 */
export function markdownConventionsPlugin(conventions: MarkdownConventions): MilkdownPlugin[] {
  return [
    stringifyOptions(conventions),
    lfParser,
    ...(conventions.lineEnding === '\r\n' ? crlfSerialiser : []),
    ...latexFenceSchema,
  ];
}

/**
 * Hands the conventions to the serialiser, before it is built.
 * @param conventions The conventions.
 * @returns Returns the plugin.
 */
function stringifyOptions(conventions: MarkdownConventions): MilkdownPlugin {
  return (ctx: Ctx): (() => void) => {
    ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => {
      const handlers: NonNullable<StringifyOptions['handlers']> = previous.handlers ?? {};
      const text: NonNullable<StringifyOptions['handlers']>['text'] = handlers.text;
      return {
        ...previous,
        bullet: conventions.bullet,
        bulletOrdered: conventions.bulletOrdered,
        incrementListMarker: conventions.incrementListMarker,
        rule: conventions.rule,
        ruleRepetition: conventions.ruleRepetition,
        ruleSpaces: conventions.ruleSpaces,
        emphasis: conventions.emphasis,
        strong: conventions.strong,
        fence: conventions.fence,
        setext: conventions.setext,
        closeAtx: conventions.closeAtx,
        join: [
          ...(previous.join ?? []),
          (left: Nodes): number | undefined =>
            (FRONT_MATTER_KINDS as readonly string[]).includes(left.type)
              ? conventions.frontMatterGap
              : undefined,
        ],
        handlers: {
          ...handlers,
          ...flankableHandlers(handlers),
          ...(text === undefined
            ? {}
            : {
                text: (...args: Parameters<typeof text>): string =>
                  text(...args).replace(INTRAWORD_UNDERSCORE, '_'),
              }),
        },
      };
    });
    return (): void => undefined;
  };
}

/**
 * Wraps the emphasis and strong handlers so text marked inside a word (`foo` **bar** `baz`) is written
 * with `*`, the only marker that can open and close there. Written with `_` (a file's convention, or
 * the marker it was typed with), it would read back as plain text with underscores in it.
 * @param handlers The serialiser's handlers.
 * @returns Returns the wrapped handlers, for those present.
 */
function flankableHandlers(
  handlers: NonNullable<StringifyOptions['handlers']>,
): NonNullable<StringifyOptions['handlers']> {
  const wrapped: NonNullable<StringifyOptions['handlers']> = {};
  for (const type of ['emphasis', 'strong'] as const) {
    const handle: Handle | undefined = handlers[type];
    if (handle === undefined) {
      continue;
    }
    // The peek goes with it: without one the serialiser learns what the node starts with by writing
    // it whole, and the attention handler's notes for its neighbours land on the wrong node (#1660).
    const peek: Handle | undefined = (handle as Handle & { readonly peek?: Handle }).peek;
    wrapped[type] = Object.assign(
      (node: MarkedNode, parent: Parents | undefined, state: State, info: Info): string => {
        const inWord: boolean =
          WORD_CHARACTER.test(info.before.slice(-1)) || WORD_CHARACTER.test(info.after.charAt(0));
        return handle(inWord ? asterisked(node) : node, parent, state, info);
      },
      peek === undefined
        ? {}
        : {
            // A peek is told nothing of the text around the node, so its siblings are read instead.
            peek: (
              node: MarkedNode,
              parent: Parents | undefined,
              state: State,
              info: Info,
            ): string =>
              peek(isInWord(node, parent) ? asterisked(node) : node, parent, state, info),
          },
    );
  }
  return wrapped;
}

/**
 * Tells whether text sits straight against a word on either side, read from the text of its
 * neighbours in its parent.
 * @param node The node.
 * @param parent Its parent.
 * @returns Returns true when a letter or digit touches it.
 */
function isInWord(node: MarkedNode, parent: Parents | undefined): boolean {
  const siblings: readonly unknown[] = parent?.children ?? [];
  const index: number = siblings.indexOf(node);
  if (index === -1) {
    return false;
  }
  const textOf: (sibling: unknown) => string = (sibling: unknown): string =>
    typeof sibling === 'object' &&
    sibling !== null &&
    (sibling as { type?: unknown }).type === 'text' &&
    typeof (sibling as { value?: unknown }).value === 'string'
      ? (sibling as { value: string }).value
      : '';
  return (
    WORD_CHARACTER.test(textOf(siblings[index - 1]).slice(-1)) ||
    WORD_CHARACTER.test(textOf(siblings[index + 1]).charAt(0))
  );
}

/**
 * Gives emphasis or strong text, and any emphasis or strong inside it, the `*` marker: the inner
 * markers sit against the outer ones, so inside a word they need `*` as much as the outer does.
 * @param node The emphasis or strong node.
 * @returns Returns the node with `*` markers.
 */
function asterisked(node: MarkedNode): MarkedNode {
  if (node.type !== 'emphasis' && node.type !== 'strong') {
    return node;
  }
  return { ...node, marker: '*', children: node.children?.map(asterisked) };
}

/**
 * Reads every line ending as LF, so a CRLF file parses as any other and its code and HTML hold no
 * stray carriage returns. The parser is wrapped before the editor's first document is parsed with it.
 */
const lfParser: MilkdownPlugin = addTimer(
  async (ctx: Ctx): Promise<void> => {
    await ctx.wait(ParserReady);
    const parse: Parser = ctx.get(parserCtx);
    ctx.set(parserCtx, (markdown: string): ProseMirrorNode => parse(toLf(markdown)));
  },
  editorStateTimerCtx,
  'StudioLfParser',
);

/**
 * Writes CRLF line endings. Converted where the markdown is produced, so every reader of it (the
 * change listener, a save, a copy) gets the file's own line endings.
 */
const crlfSerialiser: MilkdownPlugin[] = $remark(
  'remarkCrlf',
  (): (() => void) =>
    function (this: Processor): void {
      const compile: Compiler = this.compiler as Compiler;
      this.compiler = ((tree: Root, file: VFile): string =>
        String(compile(tree, file)).replace(/\r?\n/g, '\r\n')) as Processor['compiler'];
    },
);

/**
 * Converts every line ending to LF.
 * @param markdown The text.
 * @returns Returns the text with LF line endings.
 */
export function toLf(markdown: string): string {
  return markdown.replace(/\r\n?/g, '\n');
}

/**
 * Writes a code block whose language is exactly `LaTeX` (a `$$` math block, as the editor holds one)
 * as `$$`, and every other code block, ```` ```latex ```` included, as the fence it was.
 */
const latexFenceSchema: MilkdownPlugin[] = codeBlockSchema.extendSchema(
  (previous: (ctx: Ctx) => NodeSchema): ((ctx: Ctx) => NodeSchema) =>
    (ctx: Ctx): NodeSchema => {
      const base: NodeSchema = previous(ctx);
      return {
        ...base,
        toMarkdown: {
          match: base.toMarkdown.match,
          runner: (state: SerializerState, node: ProseMirrorNode): void => {
            if (node.attrs['language'] === MATH_BLOCK_LANGUAGE) {
              state.addNode('math', undefined, node.content.firstChild?.text ?? '');
              return;
            }
            base.toMarkdown.runner(state, node);
          },
        },
      };
    },
);
