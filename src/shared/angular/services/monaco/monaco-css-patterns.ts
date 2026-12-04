/**
 * One CSS escape, as a Monarch pattern: a backslash and the character after it (anything but `[`, as
 * in Monaco's grammars), then — only when that character was a hex digit — up to five more hex digits
 * and the one whitespace character that ends the escape, when there is one, as in `\31 0`.
 *
 * Monaco's CSS family writes an escape as `\\([0-9a-fA-F]{1,6}\s?|[^[0-9a-fA-F])` and repeats it
 * alongside the name characters `[\w-]`, which take hex digits too, so a run like `\aaaaaa` can be split
 * between the escape and the name characters many ways. On a line of such escapes that then fails to
 * match (no colon after it, say) the engine tries every split, and the time doubles with each few
 * characters: an 86-character line held the interface thread for about two minutes (#1657). Here every
 * text is read one way only. The backslash is the only way into an escape, which a name character never
 * takes; a hex escape always takes as many hex digits as it can (six, or fewer when no hex digit
 * follows) and the whitespace after it whenever there is some, so a grammar's `@ws` after an
 * identifier never competes for it; and the two lookbehinds, which look only at the backslash and the
 * character just read, pick exactly one of the two endings. What matches is unchanged: the same text,
 * of the same length.
 */
const ESCAPE: string =
  '\\\\[^[](?:(?<!\\\\[0-9a-fA-F])|(?<=\\\\[0-9a-fA-F])(?:[0-9a-fA-F]{5}|[0-9a-fA-F]{0,4}(?![0-9a-fA-F]))(?:\\s|(?!\\s)))';

/**
 * Whitespace, as the CSS family's grammars write their `ws` attribute: none or more spaces, tabs, line
 * ends and form feeds. It matches what Monaco's `[ \t\n\r\f]*` does, but as one optional run rather than
 * a bare `*`: the plugin grammar lint judges patterns by the characters their parts can take, and so
 * reads `@identifier@ws` — an identifier may end in an escape's whitespace — as two unbounded
 * repetitions in a row over the same characters. They are not, since {@link ESCAPE} always takes its
 * whitespace when there is some, so one line can be split between them only one way.
 */
export const CSS_WHITESPACE: string = '(?:[ \t\n\r\f]+)?';

/**
 * Builds a CSS identifier pattern for a Monarch grammar's `identifier` attribute: up to two leading
 * hyphens, a first character or escape, then any number of name characters or escapes. It reads what
 * Monaco's own CSS, SCSS and Less patterns read, but cannot backtrack exponentially (see
 * {@link ESCAPE}).
 * @param first The character class a name may start with, without its brackets, such as `a-zA-Z`.
 * @param rest The character class the rest of a name may hold, without its brackets; it must not hold
 * a backslash, which only an escape may take.
 * @returns Returns the pattern.
 */
export function cssIdentifier(first: string, rest: string): string {
  return `-?-?(?:[${first}]|${ESCAPE})(?:[${rest}]|${ESCAPE})*`;
}

/**
 * The identifier pattern of the CSS family's grammars (CSS, SCSS and Less): a name such as `color`,
 * `-webkit-box` or `\31 0`.
 */
export const CSS_IDENTIFIER: string = cssIdentifier('a-zA-Z', '\\w\\-');
