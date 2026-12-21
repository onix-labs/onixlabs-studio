/**
 * Builds one CSS escape, as a Monarch pattern: a backslash and the character after it (anything but
 * `[`, as in Monaco's grammars, nor what the guard given refuses), then — only when that character was a
 * hex digit — up to five more hex digits and the one whitespace character that ends the escape, when
 * there is one, as in `\31 0`.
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
 * @param guard A negative lookahead that the text after the backslash must pass, or empty for none.
 * @returns Returns the pattern.
 */
function escape(guard: string): string {
  return `\\\\${guard}[^[](?:(?<!\\\\[0-9a-fA-F])|(?<=\\\\[0-9a-fA-F])(?:[0-9a-fA-F]{5}|[0-9a-fA-F]{0,4}(?![0-9a-fA-F]))(?:\\s|(?!\\s)))`;
}

/**
 * Whitespace, as the CSS family's grammars write their `ws` attribute: none or more spaces, tabs, line
 * ends and form feeds. It matches what Monaco's `[ \t\n\r\f]*` does, but as one optional run rather than
 * a bare `*`: the plugin grammar lint judges patterns by the characters their parts can take, and so
 * reads `@identifier@ws` — an identifier may end in an escape's whitespace — as two unbounded
 * repetitions in a row over the same characters. They are not, since {@link escape} always takes its
 * whitespace when there is some, so one line can be split between them only one way.
 */
export const CSS_WHITESPACE: string = '(?:[ \t\n\r\f]+)?';

/**
 * Builds a CSS identifier pattern for a Monarch grammar's `identifier` attribute: up to two leading
 * hyphens, a first character or escape, then any number of name characters or escapes. It reads what
 * Monaco's own CSS, SCSS and Less patterns read, but cannot backtrack exponentially (see
 * {@link escape}).
 * @param first The character class a name may start with, without its brackets, such as `a-zA-Z`.
 * @param rest The character class the rest of a name may hold, without its brackets; it must not hold
 * a backslash, which only an escape may take.
 * @param guard A negative lookahead that the text after an escape's backslash must pass, such as
 * `(?!})`, or empty (as in Monaco's grammars) for none.
 * @returns Returns the pattern.
 */
export function cssIdentifier(first: string, rest: string, guard: string = ''): string {
  const escaped: string = escape(guard);
  return `-?-?(?:[${first}]|${escaped})(?:[${rest}]|${escaped})*`;
}

/**
 * The identifier pattern of the CSS family's grammars (CSS, SCSS and Less): a name such as `color`,
 * `-webkit-box` or `\31 0`.
 */
export const CSS_IDENTIFIER: string = cssIdentifier('a-zA-Z', '\\w\\-');

/**
 * A name in a rule body that is not a declaration, as in the `foo` of `a { foo }`: what
 * {@link CSS_IDENTIFIER} reads, except that an escape here never takes a `}`, nor a `/` that a `*` or
 * another `/` follows.
 *
 * A grammar reads it, as the default token, after its declaration rule has failed, so that the rule is
 * not tried again from every later character of the name. On a 20,000-character name each of those
 * tries read on to the end of the line, and the line took seconds to colour (#1727). The default token
 * is what those characters were given one by one anyway, and Monaco joins neighbouring tokens of one
 * name, so the colours are unchanged. Nor can skipping the tries change a match: had the declaration
 * matched from a later character of the name, it would have matched from the first, since a name read
 * from there reaches every point one read from further in does. What an escape here leaves alone is
 * all another rule of a rule body starts on (`}` closes it, and `/*` and `//` begin comments), so those
 * still end the name where they did; any other `/`, as in `a\/b`, is read with the name, so that a run
 * of them is read in one pass too.
 */
export const CSS_BODY_NAME: string = cssIdentifier('a-zA-Z', '\\w\\-', '(?!}|/[*/])');
