/**
 * Writes two shapes a save got wrong, so the saved file reads back as what the editor shows.
 *
 * - Inline maths the editor reads with one dollar each side only when the maths neither starts nor
 *   ends with a space and no digit follows it — Crepe's guard turns anything else back into text,
 *   so prices such as `$5 and $10` stay prices. The serialiser writes one dollar whenever it can, so
 *   maths that starts with a line break (`$$\n***$$`) was saved as `$ ***$`, which reopened as text
 *   (#1722). The guard leaves maths with two dollars alone, so such maths is written with two. Crepe
 *   (7.23.1 on) writes a digit after inline maths as a character reference instead (`$x$&#x31;`);
 *   after maths written with two dollars the digit needs no such thing, so it is written as it is
 *   and a file's `$$x$$1` is saved as itself.
 * - Milkdown moves the spaces a link starts or ends with to outside it, as bold needs (`** a**` is not
 *   bold). A link of nothing but spaces was left empty — `[    ](x.png)` was saved as `[](x.png)`,
 *   which reopens as nothing at all, and the link was gone on the next save (#1723). Since 7.23.1
 *   Milkdown drops such a link, URL and all, unless the link wrote its text itself, so here a link
 *   writes text of only spaces itself, and its spaces are then put back inside it.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import { linkSchema } from '@milkdown/kit/preset/commonmark';
import type { Mark, Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { MarkSchema, SerializerState } from '@milkdown/transformer';
import type { Link, Nodes, Parents, Root, RootContent, Text } from 'mdast';
import { type InlineMath, mathToMarkdown } from 'mdast-util-math';
import { defaultHandlers, type Handle, type Info, type State } from 'mdast-util-to-markdown';
import type { Options as StringifyOptions } from 'remark-stringify';

/**
 * Describes a handler with the peek the serialiser asks for the first character it writes.
 */
type PeekableHandle = Handle & { readonly peek?: Handle };

/**
 * Holds the math extension's own handler for inline maths, which this wraps.
 */
const MATH_INLINE: PeekableHandle = mathInlineHandle();

/**
 * Matches the whitespace Crepe's guard refuses straight inside a single dollar.
 */
const EDGE_WHITESPACE: RegExp = /^\s|\s$/u;

/**
 * Matches a digit, which Crepe's guard refuses straight after a single dollar.
 */
const DIGIT: RegExp = /^\d/u;

/**
 * Matches a line ending.
 */
const LINE_ENDINGS: RegExp = /\r\n|[\r\n]/gu;

/**
 * Matches a line ending whose next line opens with two dollars or more, which would start a maths
 * block: up to three spaces of indent, as markdown allows a block.
 */
const LINE_ENDING_BEFORE_FENCE: RegExp = /(?:\r\n|[\r\n])(?=[ \t]{0,3}\$\$)/gu;

/**
 * Matches the end of text that ends a line, where what follows starts a new one.
 */
const ENDS_A_LINE: RegExp = /[\r\n]$/u;

/**
 * Holds the kinds of run Milkdown moves a mark's edge spaces out of. Spaces moved out of a link inside
 * one of these are moved again as the run closes, to after it.
 */
const MARK_RUNS: ReadonlySet<string> = new Set<string>(['strong', 'emphasis', 'delete']);

/**
 * Describes a node's place: its parent, and where among the parent's children it is.
 */
interface Place {
  /**
   * Gets the parent.
   */
  readonly parent: Parents;

  /**
   * Gets the node's index among the parent's children.
   */
  readonly index: number;
}

/**
 * Matches text of whitespace alone.
 */
const ONLY_WHITESPACE: RegExp = /^\s+$/u;

/**
 * Matches a digit written as a character reference at the start of text, as Crepe writes one after
 * inline maths.
 */
const DIGIT_REFERENCE: RegExp = /^&#x3([0-9]);/iu;

/**
 * Builds the handlers that write these shapes. The maths handler is its own: no other plugin sets or
 * wraps it. The document's handler wraps the one already set, and the conventions plugin wraps it in
 * turn.
 */
const saveShapeHandlers: MilkdownPlugin = (ctx: Ctx): (() => void) => {
  ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => ({
    ...previous,
    handlers: {
      ...previous.handlers,
      // The peek tells the text before the maths what character it starts with.
      inlineMath: Object.assign(inlineMathHandler, { peek: MATH_INLINE.peek }),
      root: shapedRoot(previous.handlers?.root ?? defaultHandlers.root),
    },
  }));
  return (): void => undefined;
};

/**
 * Has a link whose text is only spaces write that text itself. Milkdown drops a link that holds
 * nothing but spaces once it has moved them out, unless the link wrote its text itself. Text that
 * inline code also marks is left to the code, which writes it.
 */
const spaceLinkSchema: MilkdownPlugin[] = linkSchema.extendSchema(
  (previous: (ctx: Ctx) => MarkSchema): ((ctx: Ctx) => MarkSchema) =>
    (ctx: Ctx): MarkSchema => {
      const base: MarkSchema = previous(ctx);
      return {
        ...base,
        toMarkdown: {
          match: base.toMarkdown.match,
          runner: (state: SerializerState, mark: Mark, node: ProseMirrorNode): void | boolean => {
            const wrote: void | boolean = base.toMarkdown.runner(state, mark, node);
            if (
              wrote === true ||
              !ONLY_WHITESPACE.test(node.text ?? '') ||
              node.marks.some((each: Mark): boolean => each.type.spec.code === true)
            ) {
              return wrote;
            }
            state.addNode('text', undefined, node.text);
            return true;
          },
        },
      };
    },
);

/**
 * Builds the plugins that write these shapes.
 */
export const markdownSaveShapesPlugin: MilkdownPlugin[] = [saveShapeHandlers, ...spaceLinkSchema];

/**
 * Gets the math extension's own handler for inline maths.
 * @returns Returns the handler.
 */
function mathInlineHandle(): PeekableHandle {
  const handle: PeekableHandle | undefined = mathToMarkdown().handlers?.inlineMath;
  if (handle === undefined) {
    throw new Error('The math extension no longer writes inline maths.');
  }
  return handle;
}

/**
 * Writes inline maths as the math extension does, but with two dollars or more where one would read
 * back as text: maths that starts or ends with whitespace, or that a digit follows.
 * @param node The maths.
 * @param parent The maths' parent.
 * @param state The serialiser's state.
 * @param info The characters around the maths.
 * @returns Returns the markdown.
 */
function inlineMathHandler(
  node: InlineMath,
  parent: Parents | undefined,
  state: State,
  info: Info,
): string {
  const written: string = MATH_INLINE(node, parent, state, info);
  // The extension pads maths that starts or ends with a dollar, so the fence is every leading dollar.
  const fence: number = markersAtStart(written, '$');
  const inside: string = written.slice(fence, written.length - fence);
  if (fence !== 1 || (!EDGE_WHITESPACE.test(inside) && !DIGIT.test(info.after))) {
    return written;
  }
  // A line that opens with two dollars or more can start a maths block. Maths that starts a line and
  // runs on to the next would open one itself, so its line endings are written as spaces; elsewhere
  // only a line ending before such a line is. Maths reads a line ending as a space, except straight
  // after a `%` comment, so the rest are kept.
  const startsALine: boolean = info.before.length === 0 || ENDS_A_LINE.test(info.before);
  const value: string = inside.replace(startsALine ? LINE_ENDINGS : LINE_ENDING_BEFORE_FENCE, ' ');
  const sequence: string = '$'.repeat(fenceFor(value));
  return sequence + value + sequence;
}

/**
 * Finds the shortest run of two dollars or more that the maths does not hold, which can fence it.
 * @param value The maths.
 * @returns Returns how many dollars.
 */
function fenceFor(value: string): number {
  let size: number = 2;
  while (runsOf(value, '$').includes(size)) {
    size++;
  }
  return size;
}

/**
 * Measures each run of a character in a text.
 * @param text The text.
 * @param character The character.
 * @returns Returns the length of each run, in order.
 */
function runsOf(text: string, character: string): number[] {
  const runs: number[] = [];
  let run: number = 0;
  for (const each of text) {
    if (each === character) {
      run++;
    } else if (run > 0) {
      runs.push(run);
      run = 0;
    }
  }
  if (run > 0) {
    runs.push(run);
  }
  return runs;
}

/**
 * Counts the times a text starts with a character.
 * @param text The text.
 * @param character The character.
 * @returns Returns how many.
 */
function markersAtStart(text: string, character: string): number {
  let count: number = 0;
  while (text.charAt(count) === character) {
    count++;
  }
  return count;
}

/**
 * Wraps the document's handler so it writes the document after putting each link of only spaces back
 * together, with a digit after inline maths written as it is.
 * @param handle The document's handler.
 * @returns Returns the wrapped handler.
 */
function shapedRoot(handle: Handle): Handle {
  return (node: Root, parent: Parents | undefined, state: State, info: Info): string => {
    mendSpaceLinks(node, []);
    // Wrapped here, as the document is written, so it wraps Crepe's text handler too, whatever order
    // the plugins set theirs in.
    state.handlers.text = plainDigitsAfterMaths(state.handlers.text);
    return handle(node, parent, state, info);
  };
}

/**
 * Wraps the text handler so a digit straight after inline maths is written as it is, not as the
 * character reference Crepe writes. Inline maths a digit follows is written with two dollars or
 * more (see {@link inlineMathHandler}), which Crepe's guard reads as maths whatever follows.
 * @param handle The text handler.
 * @returns Returns the wrapped handler.
 */
function plainDigitsAfterMaths(handle: Handle): Handle {
  return (node: Text, parent: Parents | undefined, state: State, info: Info): string => {
    const written: string = handle(node, parent, state, info);
    const siblings: readonly Nodes[] = parent?.children ?? [];
    const before: Nodes | undefined = siblings[siblings.indexOf(node) - 1];
    if (before?.type !== 'inlineMath') {
      return written;
    }
    return written.replace(DIGIT_REFERENCE, (reference: string, digit: string): string =>
      textOf(node).startsWith(digit) ? digit : reference,
    );
  };
}

/**
 * Puts back the spaces Milkdown moved out of a link that held nothing else. A link always holds text
 * in the editor, so one with none here lost it all to the move, which left it in the text node
 * straight after — or, where the link ended bold, italic or struck-through text, after that run.
 * @param parent The node whose descendants to mend.
 * @param ancestors The places of the parent and the nodes above it, outermost first.
 */
function mendSpaceLinks(parent: Parents, ancestors: readonly Place[]): void {
  const children: RootContent[] = parent.children;
  for (let index: number = 0; index < children.length; index++) {
    const child: RootContent = children[index];
    if (!('children' in child)) {
      continue;
    }
    const path: readonly Place[] = [...ancestors, { parent, index }];
    if (child.type === 'link' && isEmpty(child)) {
      const spaces: Place | undefined = movedSpaces(path);
      if (spaces !== undefined) {
        const [text] = spaces.parent.children.splice(spaces.index, 1) as Text[];
        child.children = [text];
        continue;
      }
    }
    mendSpaceLinks(child, path);
  }
}

/**
 * Finds the spaces moved out of an empty link: the text straight after it, or — where the link ended
 * a run of marks, which moved them again and left an empty text behind — the text after that run.
 * @param path The places of the link and the nodes above it, outermost first.
 * @returns Returns the place of the spaces, or undefined when what follows is not them.
 */
function movedSpaces(path: readonly Place[]): Place | undefined {
  for (let level: number = path.length - 1; level >= 0; level--) {
    const { parent, index } = path[level];
    const next: RootContent | undefined = parent.children[index + 1];
    const value: string = next?.type === 'text' ? textOf(next) : '';
    if (value.length > 0) {
      return ONLY_WHITESPACE.test(value) ? { parent, index: index + 1 } : undefined;
    }
    const emptiedAtTheEnd: boolean =
      next === undefined || (next.type === 'text' && index + 2 === parent.children.length);
    if (!emptiedAtTheEnd || !MARK_RUNS.has(parent.type)) {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Gets a text node's text.
 * @param text The text node.
 * @returns Returns its text, or the empty string where Milkdown left its value out.
 */
function textOf(text: Text): string {
  // Milkdown leaves an empty text's value out altogether, whatever its type says.
  return text.value ?? '';
}

/**
 * Gets whether a link holds no text at all.
 * @param link The link.
 * @returns Returns true when its children are empty text, or none.
 */
function isEmpty(link: Link): boolean {
  return link.children.every(
    (child: Nodes): boolean => child.type === 'text' && textOf(child).length === 0,
  );
}
