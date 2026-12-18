/**
 * Keeps the escapes and character references a saved document needs to read back as itself (#1660).
 *
 * - Milkdown's text handler writes the spaces and tabs a text ends with as they are, so the serialiser
 *   does not write them as `&#x20;`, and escapes the rest. Here the same is done for all the
 *   whitespace a text ends with, and spaces before a line ending, which the parser drops, are dropped
 *   (`[a ](x)` at the end of a paragraph would otherwise change on the next save).
 * - A blank line inside the text of a paragraph is written as it is, as it was before
 *   mdast-util-to-markdown 2.2: pasted text with blank lines in it is saved as paragraphs (`one` and
 *   `two`), not as one paragraph holding `&#xA;&#xA;`. Inside a link or bold text, where a blank
 *   line would break the construct, the serialiser still writes it as character references.
 * - The math extension marks every `$` in text as needing an escape, but in a form the serialiser
 *   drops whenever the next character is escaped too, so `$~$` was saved as `$\~\$`, which reopens as
 *   inline math (a backslash escapes nothing inside it). One rule that names no neighbour mends it.
 *
 * Bold, italic and struck-through text need little here. Since mdast-util-to-markdown 2.2 the
 * serialiser checks that every run of `*`, `_` and `~` opens and closes where it should, and writes a
 * neighbouring character as a character reference where it would not (`**x.**&#x79;`); Milkdown's
 * bold and italic handlers, and the GFM strikethrough handler, take part in that check. It judges
 * each run's markers on their own, though, so where bold and italic share an edge (`***bar***`) it
 * sees `**` beside `*` rather than the one run `***`, and writes a letter beside them as a reference
 * it does not need: a file's `foo***bar***baz` was saved as `fo&#x6F;***bar***&#x62;az`. Such a
 * reference is written as its letter again wherever the document reads back the same without it.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import type { Parents, Root, Text } from 'mdast';
import {
  defaultHandlers,
  type Handle,
  type Info,
  type State,
  type Unsafe,
} from 'mdast-util-to-markdown';
import remarkParse from 'remark-parse';
import type { Options as StringifyOptions } from 'remark-stringify';
import { unified } from 'unified';

/**
 * Matches the whitespace a text ends with.
 */
const TRAILING_WHITESPACE: RegExp = /\s+$/u;

/**
 * Matches the spaces and tabs a text ends with.
 */
const SPACES_AT_END: RegExp = /[ \t]+$/u;

/**
 * Matches text that starts with a line ending.
 */
const LINE_ENDING_START: RegExp = /^[\r\n]/u;

/**
 * Holds the escape rule that gives every `$` in text its backslash. It names neither the character
 * before nor after, which is what keeps the serialiser from dropping it (see the file comment).
 */
const DOLLAR_IN_TEXT: Unsafe = { character: '$', inConstruct: 'phrasing' };

/**
 * Matches a character reference that sits between a letter or digit and a run of two `*` or more,
 * as the serialiser writes one beside bold and italic that share an edge. The reference's own code is
 * captured, in the first group before a run and in the second after one.
 */
const REFERENCE_BESIDE_RUN: RegExp =
  /(?<=[\p{L}\p{N}])&#x([0-9A-F]{1,6});(?=\*\*)|(?<=\*\*)&#x([0-9A-F]{1,6});(?=[\p{L}\p{N}])/gu;

/**
 * Matches a letter or digit.
 */
const WORD_CHARACTER: RegExp = /^[\p{L}\p{N}]$/u;

/**
 * Holds the largest code point there is.
 */
const LAST_CODE_POINT: number = 0x10ffff;

/**
 * Builds the plugin that keeps a save's escapes. Use it before the conventions plugin, which wraps the
 * text handler this sets.
 */
export const markdownEscapesPlugin: MilkdownPlugin = (ctx: Ctx): (() => void) => {
  ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => ({
    ...previous,
    unsafe: [...(previous.unsafe ?? []), DOLLAR_IN_TEXT],
    handlers: {
      ...previous.handlers,
      text: textHandler,
      root: withoutNeedlessReferences(previous.handlers?.root ?? defaultHandlers.root),
    },
  }));
  return (): void => undefined;
};

/**
 * Wraps the document's handler so a letter the serialiser wrote as a character reference beside bold
 * and italic that share an edge is written as itself, wherever the document reads back the same
 * without the reference (see the file comment). Each such reference sits between a letter and the
 * markers, so the letter can change how only those markers open and close; reading the document back
 * shows whether it did.
 * @param handle The document's handler.
 * @returns Returns the wrapped handler.
 */
function withoutNeedlessReferences(handle: Handle): Handle {
  return (node: Root, parent: Parents | undefined, state: State, info: Info): string => {
    const written: string = handle(node, parent, state, info);
    REFERENCE_BESIDE_RUN.lastIndex = 0;
    if (!REFERENCE_BESIDE_RUN.test(written)) {
      return written;
    }
    const plain: string = written.replace(
      REFERENCE_BESIDE_RUN,
      (reference: string, before: string | undefined, after: string | undefined): string => {
        const code: number = parseInt(before ?? after ?? '', 16);
        // Written so a code that is not a number is refused too.
        if (!(code <= LAST_CODE_POINT)) {
          return reference;
        }
        const character: string = String.fromCodePoint(code);
        return WORD_CHARACTER.test(character) ? character : reference;
      },
    );
    return plain !== written && shapeOf(plain) === shapeOf(written) ? plain : written;
  };
}

/**
 * Describes what a markdown document reads as: its tree, without the places its nodes came from.
 * @param markdown The markdown.
 * @returns Returns the description.
 */
function shapeOf(markdown: string): string {
  const tree: Root = unified().use(remarkParse).parse(markdown);
  return JSON.stringify(tree, (key: string, value: unknown): unknown =>
    key === 'position' ? undefined : value,
  );
}

/**
 * Writes text with the characters markdown would read as syntax escaped, and the whitespace it ends
 * with as it is: escaped, a trailing space would be written `&#x20;`. Spaces straight before a line
 * ending are left out: the parser drops them, so a save that kept them would change on the next
 * (`[a ](x)` at the end of a paragraph), and two or more would read back as a line break.
 * @param node The text.
 * @param parent The text's parent.
 * @param state The serialiser's state.
 * @param info The characters around the text.
 * @returns Returns the markdown.
 */
function textHandler(node: Text, parent: Parents | undefined, state: State, info: Info): string {
  const value: string = LINE_ENDING_START.test(info.after)
    ? node.value.replace(SPACES_AT_END, '')
    : node.value;
  if (parent?.type !== 'paragraph') {
    return escapeText(value, state, info);
  }
  const unsafe: Unsafe[] = state.unsafe;
  state.unsafe = unsafe.filter((pattern: Unsafe): boolean => !isLineEndingInText(pattern));
  try {
    return escapeText(value, state, info);
  } finally {
    state.unsafe = unsafe;
  }
}

/**
 * Tells whether an escape rule is one of those mdast-util-to-markdown 2.2 added to write a line ending
 * beside another in text as a character reference, so no blank line is written inside a paragraph.
 * Before 2.2 no rule named a line ending in text at all.
 * @param pattern The escape rule.
 * @returns Returns true for one of those rules.
 */
function isLineEndingInText(pattern: Unsafe): boolean {
  return (
    (pattern.character === '\n' || pattern.character === '\r') && pattern.inConstruct === 'phrasing'
  );
}

/**
 * Escapes text, leaving the whitespace it ends with as it is.
 * @param value The text.
 * @param state The serialiser's state.
 * @param info The characters around the text.
 * @returns Returns the markdown.
 */
function escapeText(value: string, state: State, info: Info): string {
  const trailing: string = TRAILING_WHITESPACE.exec(value)?.[0] ?? '';
  const body: string = value.slice(0, value.length - trailing.length);
  if (body.length === 0) {
    return value;
  }
  // The empty encode list keeps the serialiser from writing a space as a character reference.
  return state.safe(body, { ...info, after: trailing + info.after, encode: [] }) + trailing;
}
