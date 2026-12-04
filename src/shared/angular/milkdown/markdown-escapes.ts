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
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import type { Parents, PhrasingContent, Text } from 'mdast';
import type { ConstructName, Handle, Info, State, Unsafe } from 'mdast-util-to-markdown';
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
    },
  }));
  return (): void => undefined;
};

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
    state.attentionEncodeSurroundingInfo = {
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
