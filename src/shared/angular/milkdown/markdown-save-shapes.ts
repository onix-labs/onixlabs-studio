/**
 * Writes two shapes a save got wrong, so the saved file reads back as what the editor shows.
 *
 * - Inline maths the editor reads with one dollar each side only when the maths neither starts nor
 *   ends with a space and no digit follows it — Crepe's guard turns anything else back into text,
 *   so prices such as `$5 and $10` stay prices. The serialiser writes one dollar whenever it can, so
 *   maths that starts with a line break (`$$\n***$$`) was saved as `$ ***$`, which reopened as text
 *   (#1722). The guard leaves maths with two dollars alone, so such maths is written with two.
 * - Milkdown moves the spaces a link starts or ends with to outside it, as bold needs (`** a**` is not
 *   bold). A link of nothing but spaces was left empty — `[    ](x.png)` was saved as `[](x.png)`,
 *   which reopens as nothing at all, and the link was gone on the next save (#1723). Its spaces are
 *   put back inside it.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import type { Link, Nodes, Parents, Root, RootContent } from 'mdast';
import { type InlineMath, mathToMarkdown } from 'mdast-util-math';
import { defaultHandlers, type Handle, type Info, type State } from 'mdast-util-to-markdown';
import type { Options as StringifyOptions } from 'remark-stringify';

/**
 * Holds the math extension's own handler for inline maths, which this wraps.
 */
const MATH_INLINE: Handle = mathInlineHandle();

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
 * Matches text of whitespace alone.
 */
const ONLY_WHITESPACE: RegExp = /^\s+$/u;

/**
 * Builds the plugin that writes these shapes. The handlers it sets are its own: no other plugin sets
 * or wraps them.
 */
export const markdownSaveShapesPlugin: MilkdownPlugin = (ctx: Ctx): (() => void) => {
  ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => ({
    ...previous,
    handlers: {
      ...previous.handlers,
      inlineMath: inlineMathHandler,
      root: rootHandler,
    },
  }));
  return (): void => undefined;
};

/**
 * Gets the math extension's own handler for inline maths.
 * @returns Returns the handler.
 */
function mathInlineHandle(): Handle {
  const handle: Handle | undefined = mathToMarkdown().handlers?.inlineMath;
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
  // A line ending would let a line that opens with the two dollars start a maths block; it reads as a
  // space in maths anyway, as the extension itself treats it.
  const value: string = inside.replace(LINE_ENDINGS, ' ');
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
 * Writes the document, after putting each link of only spaces back together.
 * @param node The document.
 * @param parent The document's parent: none.
 * @param state The serialiser's state.
 * @param info The characters around the document.
 * @returns Returns the markdown.
 */
function rootHandler(node: Root, parent: Parents | undefined, state: State, info: Info): string {
  mendSpaceLinks(node);
  return defaultHandlers.root(node, parent, state, info);
}

/**
 * Puts back the spaces Milkdown moved out of a link that held nothing else. A link always holds text
 * in the editor, so one with none here lost it all to the move, which left it in the text node
 * straight after.
 * @param parent The node whose descendants to mend.
 */
function mendSpaceLinks(parent: Parents): void {
  const children: RootContent[] = parent.children;
  for (let index: number = 0; index < children.length; index++) {
    const child: RootContent = children[index];
    if (!('children' in child)) {
      continue;
    }
    const next: RootContent | undefined = children[index + 1];
    if (child.type === 'link' && isEmpty(child) && next?.type === 'text') {
      if (ONLY_WHITESPACE.test(next.value ?? '')) {
        child.children = [next];
        children.splice(index + 1, 1);
        continue;
      }
    }
    mendSpaceLinks(child);
  }
}

/**
 * Gets whether a link holds no text at all.
 * @param link The link.
 * @returns Returns true when its children are empty text, or none.
 */
function isEmpty(link: Link): boolean {
  return link.children.every(
    // Milkdown leaves an empty text's value out altogether, whatever its type says.
    (child: Nodes): boolean =>
      child.type === 'text' && ((child.value as string | undefined) ?? '').length === 0,
  );
}
