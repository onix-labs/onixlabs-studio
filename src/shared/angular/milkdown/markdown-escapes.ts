// Portions of this file (containerPhrasing) are derived from mdast-util-to-markdown 2.1.2
// (https://github.com/syntax-tree/mdast-util-to-markdown), under the following licence:
//
// The MIT License (MIT)
//
// Copyright (c) Titus Wormer <tituswormer@gmail.com>
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the 'Software'), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

/**
 * Keeps the escapes and character references a saved document needs to read back as itself (#1660).
 *
 * Milkdown replaces three of the serialiser's handlers, and each lost something on the way:
 * - its text handler writes any text that ends in a space, and has no `*`, `_` or `\` in it, exactly
 *   as it is, with nothing escaped. A literal `` ` ``, `$`, or a leading `+` or `#` then reopens as
 *   markdown whenever bold, a link or inline code follows it in the paragraph (`\+ `a`` was saved as
 *   `+ `a``, a bullet list). Here only the trailing whitespace is written as it is — Milkdown's reason
 *   for the shortcut was to keep a trailing space from being written as `&#x20;` — and the text before
 *   it is escaped as usual. Spaces before a line ending, which the parser drops, are dropped here;
 * - its bold and italic handlers dropped the serialiser's check of the characters either side of a
 *   run. Bold that ends in punctuation straight before a letter (`**x.**y`) cannot close in
 *   markdown, so it reopened as literal asterisks. Here the neighbouring letter is written as a
 *   character reference (`**x.**&#x79;`), as the serialiser's own handlers do; strikethrough, whose
 *   handler never had the check, gets it too.
 *
 * And one escape rule is mended: the math extension marks every `$` in text as needing an escape,
 * but in a form the serialiser drops whenever the next character is escaped too, so `$~$` was saved
 * as `$\~\$`, which reopens as inline math (a backslash escapes nothing inside it).
 *
 * mdast-util-to-markdown 2.2 (Milkdown 7.25) rewrote how a paragraph's runs are written: it pairs
 * every run of `*`, `_` and `~` itself, judging each run's markers on their own, and swaps a run's
 * marker where its pairing fails. Files that saved unchanged on 2.1 then changed: `foo***bar***baz`
 * gained references either side, `**a***b*` became `**a**_b_` (an underscore in a file of stars), and
 * a run ending a paragraph before a letter lost a marker's partner. Its `attentionEncodeSurroundingInfo`
 * hook, which the bold and italic handlers here set, is gone too. So the serialiser's own way of
 * writing phrasing is replaced, per save, with 2.1's ({@link containerPhrasing}), which honours the
 * hook; everything else, its escape rules included, is 2.2's.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import type { Parents, PhrasingContent, Root, Text } from 'mdast';
import {
  type ConstructName,
  defaultHandlers,
  type Handle,
  type Info,
  type State,
  type Unsafe,
} from 'mdast-util-to-markdown';
import type { Options as StringifyOptions } from 'remark-stringify';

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
 * Matches a character markdown counts as whitespace beside a run of `*`, `_` or `~`.
 */
const WHITESPACE: RegExp = /^\s$/u;

/**
 * Matches a character markdown counts as punctuation beside a run of `*`, `_` or `~`: Unicode
 * punctuation and symbols, as CommonMark 0.31 defines it.
 */
const PUNCTUATION: RegExp = /^[\p{P}\p{S}]$/u;

/**
 * Matches half of a character that takes two UTF-16 units, on its own.
 */
const LONE_SURROGATE: RegExp = /^[\uD800-\uDFFF]$/;

/**
 * Holds the largest code point a single UTF-16 unit holds. The serialiser encodes a neighbouring
 * character one unit at a time, so one outside this range is never offered for encoding.
 */
const LAST_SINGLE_UNIT: number = 0xffff;

/**
 * Holds the escape rule that gives every `$` in text its backslash. It names neither the character
 * before nor after, which is what keeps the serialiser from dropping it (see the file comment).
 */
const DOLLAR_IN_TEXT: Unsafe = { character: '$', inConstruct: 'phrasing' };

/**
 * Describes what a character is, as markdown sees it beside a run of `*`, `_` or `~`.
 */
type CharacterKind = 'whitespace' | 'punctuation' | 'other';

/**
 * Describes which characters beside a run's markers must be written as character references for the
 * run to open and close: the first or last character inside it, and the one outside it.
 */
interface EncodeSides {
  /**
   * Gets whether the character inside the run is encoded.
   */
  readonly inside: boolean;

  /**
   * Gets whether the character outside the run is encoded.
   */
  readonly outside: boolean;
}

/**
 * Describes bold, italic or struck-through text as the serialiser receives it, with the marker
 * Milkdown records for bold and italic read from the file.
 */
interface AttentionNode {
  /**
   * Gets the node's type.
   */
  readonly type: string;

  /**
   * Gets the marker the file wrote it with, if Milkdown recorded one.
   */
  readonly marker?: string;

  /**
   * Gets the node's children.
   */
  readonly children: PhrasingContent[];
}

/**
 * Describes a run of markers: the construct it enters and the markers either side of it.
 */
interface AttentionRun {
  /**
   * Gets the construct the serialiser enters while writing the run's content. Strikethrough is the
   * GFM extension's, which the serialiser's own list of names does not carry.
   */
  readonly construct: ConstructName | 'strikethrough';

  /**
   * Gets the marker character.
   */
  readonly marker: '*' | '_' | '~';

  /**
   * Gets the markers written either side.
   */
  readonly sequence: string;
}

/**
 * Describes a run just written whose next character takes two UTF-16 units: the run's marker and the
 * last character inside it, for the text after it to decide whether its first character needs
 * encoding.
 */
interface ClosedRun {
  /**
   * Gets the run's marker.
   */
  readonly marker: string;

  /**
   * Gets the last character inside the run.
   */
  readonly inside: string;
}

/**
 * Holds, per serialisation, the run whose next character the following text must settle.
 */
const closedRuns: WeakMap<State, ClosedRun> = new WeakMap<State, ClosedRun>();

/**
 * Describes which characters beside the node just written must be written as character references:
 * the one before it and the one after.
 */
interface SurroundingEncoding {
  /**
   * Gets whether the character before the node is encoded.
   */
  readonly before: boolean;

  /**
   * Gets whether the character after the node is encoded.
   */
  readonly after: boolean;
}

/**
 * Describes the serialiser's state with the note a bold, italic or struck-through run leaves for the
 * phrasing around it, as mdast-util-to-markdown 2.1 had it.
 */
type AttentionState = State & {
  /**
   * Gets or sets which characters beside the run just written to encode, if any.
   */
  attentionEncodeSurroundingInfo?: SurroundingEncoding;
};

/**
 * Describes a handler with the peek the serialiser asks for the first character it writes.
 */
type PeekableHandle = Handle & { readonly peek?: Handle };

/**
 * Builds the plugin that keeps a save's escapes. Use it before the conventions plugin, which wraps the
 * bold, italic and text handlers this sets.
 */
export const markdownEscapesPlugin: MilkdownPlugin = (ctx: Ctx): (() => void) => {
  ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => ({
    ...previous,
    unsafe: [...(previous.unsafe ?? []), DOLLAR_IN_TEXT],
    handlers: {
      ...previous.handlers,
      text: textHandler,
      strong: attentionHandler((node: AttentionNode, state: State): AttentionRun =>
        emphasisRun('strong', node, state.options.strong, 2),
      ),
      emphasis: attentionHandler((node: AttentionNode, state: State): AttentionRun =>
        emphasisRun('emphasis', node, state.options.emphasis, 1),
      ),
      delete: attentionHandler((_node: AttentionNode, state: State): AttentionRun => ({
        construct: 'strikethrough',
        marker: '~',
        // Inside other strikethrough a single tilde is enough, as the GFM extension writes it.
        sequence: (state.stack as readonly string[]).includes('strikethrough') ? '~' : '~~',
      })),
      root: withPhrasingOf21(previous.handlers?.root ?? defaultHandlers.root),
    },
  }));
  return (): void => undefined;
};

/**
 * Wraps the document's handler so the document's phrasing is written as mdast-util-to-markdown 2.1
 * wrote it (see the file comment).
 * @param handle The document's handler.
 * @returns Returns the wrapped handler.
 */
function withPhrasingOf21(handle: Handle): Handle {
  return (node: Root, parent: Parents | undefined, state: State, info: Info): string => {
    state.containerPhrasing = (phrasingParent: Parents, phrasingInfo: Info): string =>
      containerPhrasing(phrasingParent, state, phrasingInfo);
    return handle(node, parent, state, info);
  };
}

/**
 * Writes the children of a node that holds phrasing, joined flush together: a port of
 * mdast-util-to-markdown 2.1.2's `containerPhrasing` (MIT licence, © Titus Wormer). Each child is
 * written by its own handler, told the character before it and the first character the next child
 * writes. A bold, italic or struck-through run that needs a neighbour written as a character
 * reference to open or close says so in `attentionEncodeSurroundingInfo`, and the neighbour is encoded
 * here: the end of the text already written before it, or the start of the next child.
 * @param parent The node whose children to write.
 * @param state The serialiser's state.
 * @param info The characters around the node.
 * @returns Returns the markdown.
 */
function containerPhrasing(parent: Parents, state: AttentionState, info: Info): string {
  const indexStack: number[] = state.indexStack;
  const children: readonly PhrasingContent[] = (parent.children ?? []) as PhrasingContent[];
  const results: string[] = [];
  let before: string = info.before;
  let encodeAfter: string | undefined;
  indexStack.push(-1);
  let tracker: ReturnType<State['createTracker']> = state.createTracker(info);
  children.forEach((child: PhrasingContent, index: number): void => {
    indexStack[indexStack.length - 1] = index;
    const after: string =
      index + 1 < children.length
        ? peekAt(children[index + 1], parent, state, tracker)
        : info.after;
    // Inline HTML straight after a line ending could be read as an HTML block, and nothing escapes
    // it, so the line ending is written as a space.
    if (results.length > 0 && (before === '\r' || before === '\n') && child.type === 'html') {
      results[results.length - 1] = results[results.length - 1].replace(/(\r?\n|\r)$/, ' ');
      before = ' ';
      tracker = state.createTracker(info);
      tracker.move(results.join(''));
    }
    let value: string = state.handle(child, parent, state, {
      ...tracker.current(),
      after,
      before,
    });
    // The run before asked for the character after it to be encoded, and this starts with it still.
    if (encodeAfter !== undefined && encodeAfter === value.slice(0, 1)) {
      value = referenceOf(encodeAfter) + value.slice(1);
    }
    const encoding: SurroundingEncoding | undefined = state.attentionEncodeSurroundingInfo;
    state.attentionEncodeSurroundingInfo = undefined;
    encodeAfter = undefined;
    if (encoding !== undefined) {
      // This run asks for the character before it to be encoded, and the text before ends with it.
      if (
        results.length > 0 &&
        encoding.before &&
        before === results[results.length - 1].slice(-1)
      ) {
        results[results.length - 1] =
          results[results.length - 1].slice(0, -1) + referenceOf(before);
      }
      if (encoding.after) {
        encodeAfter = after;
      }
    }
    tracker.move(value);
    results.push(value);
    before = value.slice(-1);
  });
  indexStack.pop();
  return results.join('');
}

/**
 * Gets the first character a node writes, from its handler's peek where it has one.
 * @param node The node.
 * @param parent The node's parent.
 * @param state The serialiser's state.
 * @param tracker The tracker of where the phrasing has reached.
 * @returns Returns the character, or the empty string for a node no handler writes.
 */
function peekAt(
  node: PhrasingContent,
  parent: Parents,
  state: State,
  tracker: ReturnType<State['createTracker']>,
): string {
  const handlers: Record<string, PeekableHandle | undefined> = state.handlers as Record<
    string,
    PeekableHandle | undefined
  >;
  const handle: PeekableHandle | undefined = handlers[node.type];
  const peek: Handle | undefined = handle?.peek ?? handle;
  return peek === undefined
    ? ''
    : peek(node, parent, state, { before: '', after: '', ...tracker.current() }).charAt(0);
}

/**
 * Writes text with the characters markdown would read as syntax escaped, and the whitespace it ends
 * with as it is: escaped, a trailing space would be written `&#x20;`. Spaces straight before a line
 * ending are left out: the parser drops them, so a save that kept them would change on the next
 * (`[a ](x)` at the end of a paragraph), and two or more would read back as a line break.
 * @param node The text.
 * @param _parent The text's parent.
 * @param state The serialiser's state.
 * @param info The characters around the text.
 * @returns Returns the markdown.
 */
function textHandler(node: Text, _parent: Parents | undefined, state: State, info: Info): string {
  const value: string = LINE_ENDING_START.test(info.after)
    ? node.value.replace(SPACES_AT_END, '')
    : node.value;
  const closed: ClosedRun | undefined = closedRuns.get(state);
  // A peek writes the text with nothing before it; only the text itself settles the run's note.
  if (closed !== undefined && info.before.length > 0) {
    closedRuns.delete(state);
    const first: string = firstCharacterOf(value);
    if (
      info.before.endsWith(closed.marker) &&
      first.length > 1 &&
      encodeSides(first, closed.inside, closed.marker).outside
    ) {
      return referenceOf(first) + escapeText(value.slice(first.length), state, info);
    }
  }
  return escapeText(value, state, info);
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

/**
 * Describes bold or italic text's run: the file's own marker where Milkdown kept it, else the
 * serialiser's option, else `*`.
 * @param construct The construct.
 * @param node The node.
 * @param option The serialiser's option for the marker.
 * @param size How many markers either side.
 * @returns Returns the run.
 */
function emphasisRun(
  construct: 'strong' | 'emphasis',
  node: AttentionNode,
  option: string | null | undefined,
  size: number,
): AttentionRun {
  const marker: '*' | '_' = (node.marker ?? option) === '_' ? '_' : '*';
  return { construct, marker, sequence: marker.repeat(size) };
}

/**
 * Builds a handler for bold, italic or struck-through text that checks the characters either side
 * of its markers, encoding them where the run would otherwise not open or close.
 * @param runOf Describes the node's run.
 * @returns Returns the handler, with the peek the serialiser uses to learn what the node starts with.
 */
function attentionHandler(runOf: (node: AttentionNode, state: State) => AttentionRun): Handle {
  const handle: Handle = (
    node: AttentionNode,
    _parent: Parents | undefined,
    state: State,
    info: Info,
  ): string => {
    const run: AttentionRun = runOf(node, state);
    const exit: () => void = state.enter(run.construct as ConstructName);
    const tracker: ReturnType<State['createTracker']> = state.createTracker(info);
    const before: string = tracker.move(run.sequence);
    let between: string = tracker.move(
      state.containerPhrasing(node as Parents, {
        ...tracker.current(),
        before,
        after: run.marker,
      }),
    );
    // A run that writes nothing inside it (italic over an empty inline HTML node, say) would be
    // written as its markers alone, `**`, which reads back as literal asterisks (#1748). Markdown has
    // no form for it, so only what it holds is written.
    if (between.length === 0) {
      exit();
      closedRuns.delete(state);
      (state as AttentionState).attentionEncodeSurroundingInfo = undefined;
      return between;
    }
    let open: EncodeSides = { inside: false, outside: false };
    let close: EncodeSides = { inside: false, outside: false };
    // Markers of a run nested straight inside (`***a***`) join this run's own, so what decides
    // whether it opens and closes is the content beyond them.
    const head: number = markersAtStart(between, run.marker);
    if (head < between.length) {
      open = encodeSides(
        lastCharacterOf(info.before),
        firstCharacterOf(between.slice(head)),
        run.marker,
      );
      if (open.inside) {
        between = between.slice(0, head) + encodeFirst(between.slice(head));
      }
      const end: number = between.length - markersAtEnd(between, run.marker);
      close = encodeSides(
        firstCharacterOf(info.after),
        lastCharacterOf(between.slice(0, end)),
        run.marker,
      );
      if (close.inside) {
        between = encodeLast(between.slice(0, end)) + between.slice(end);
      }
    }
    const after: string = tracker.move(run.sequence);
    exit();
    // The serialiser encodes the neighbours themselves as it joins this run to them, one UTF-16 unit
    // at a time — so a neighbour that takes two is left as it is. The character after the run is
    // seen here only by its first unit; one that takes two is settled by the text that holds it.
    closedRuns.delete(state);
    const next: string = info.after.charAt(0);
    if (LONE_SURROGATE.test(next) && head < between.length) {
      closedRuns.set(state, {
        marker: run.marker,
        inside: lastCharacterOf(
          between.slice(0, between.length - markersAtEnd(between, run.marker)),
        ),
      });
    }
    (state as AttentionState).attentionEncodeSurroundingInfo = {
      before: open.outside && isSingleUnit(lastCharacterOf(info.before)),
      after: close.outside && isSingleUnit(firstCharacterOf(info.after)),
    };
    return before + between + after;
  };
  return Object.assign(handle, {
    peek: (node: AttentionNode, _parent: Parents | undefined, state: State): string =>
      runOf(node, state).marker,
  });
}

/**
 * Works out which characters beside a run's markers to encode, from what they are. A port of the
 * serialiser's own rule (mdast-util-to-markdown's `encodeInfo`), with whole characters classified
 * rather than UTF-16 units, so an emoji beside a run counts as the symbol it is.
 * @param outside The character outside the run, or the empty string for none.
 * @param inside The character inside the run.
 * @param marker The run's marker.
 * @returns Returns which to encode.
 */
function encodeSides(outside: string, inside: string, marker: string): EncodeSides {
  const outsideKind: CharacterKind = kindOf(outside);
  const insideKind: CharacterKind = kindOf(inside);
  if (outsideKind === 'other') {
    if (insideKind === 'other') {
      // `_` between two letters neither opens nor closes; `*` and `~` do.
      return marker === '_' ? { inside: true, outside: true } : { inside: false, outside: false };
    }
    return insideKind === 'whitespace'
      ? { inside: true, outside: true }
      : { inside: false, outside: true };
  }
  if (outsideKind === 'whitespace') {
    return insideKind === 'whitespace'
      ? { inside: true, outside: true }
      : { inside: false, outside: false };
  }
  return insideKind === 'whitespace'
    ? { inside: true, outside: false }
    : { inside: false, outside: false };
}

/**
 * Tells what a character is, as markdown sees it beside a run. Nothing — the start or end of a line —
 * counts as whitespace.
 * @param character The character, or the empty string.
 * @returns Returns its kind.
 */
function kindOf(character: string): CharacterKind {
  if (character.length === 0 || WHITESPACE.test(character)) {
    return 'whitespace';
  }
  // Half of a character the serialiser split in two: nearly always an emoji or other symbol, and
  // never one that could be encoded.
  if (LONE_SURROGATE.test(character)) {
    return 'punctuation';
  }
  return PUNCTUATION.test(character) ? 'punctuation' : 'other';
}

/**
 * Counts the markers a text starts with.
 * @param text The text.
 * @param marker The marker.
 * @returns Returns how many.
 */
function markersAtStart(text: string, marker: string): number {
  let count: number = 0;
  while (text.charAt(count) === marker) {
    count++;
  }
  return count;
}

/**
 * Counts the markers a text ends with.
 * @param text The text.
 * @param marker The marker.
 * @returns Returns how many.
 */
function markersAtEnd(text: string, marker: string): number {
  let count: number = 0;
  while (count < text.length && text.charAt(text.length - 1 - count) === marker) {
    count++;
  }
  return count;
}

/**
 * Gets the first character of a text, whole even where it takes two UTF-16 units.
 * @param text The text.
 * @returns Returns the character, or the empty string.
 */
function firstCharacterOf(text: string): string {
  const code: number | undefined = text.codePointAt(0);
  return code === undefined ? '' : String.fromCodePoint(code);
}

/**
 * Gets the last character of a text, whole even where it takes two UTF-16 units.
 * @param text The text.
 * @returns Returns the character, or the empty string.
 */
function lastCharacterOf(text: string): string {
  return [...text.slice(-2)].at(-1) ?? '';
}

/**
 * Tells whether a character takes a single UTF-16 unit.
 * @param character The character.
 * @returns Returns true for a character of one unit.
 */
function isSingleUnit(character: string): boolean {
  return (character.codePointAt(0) ?? 0) <= LAST_SINGLE_UNIT && character.length === 1;
}

/**
 * Writes a character as a character reference.
 * @param character The character.
 * @returns Returns the reference.
 */
function referenceOf(character: string): string {
  return `&#x${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()};`;
}

/**
 * Writes a text's first character as a character reference.
 * @param text The text.
 * @returns Returns the text.
 */
function encodeFirst(text: string): string {
  const first: string = firstCharacterOf(text);
  return referenceOf(first) + text.slice(first.length);
}

/**
 * Writes a text's last character as a character reference.
 * @param text The text.
 * @returns Returns the text.
 */
function encodeLast(text: string): string {
  const last: string = lastCharacterOf(text);
  return text.slice(0, text.length - last.length) + referenceOf(last);
}
