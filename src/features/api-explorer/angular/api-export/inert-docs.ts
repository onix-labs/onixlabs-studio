/**
 * Makes a request's docs safe to show when they came from a file anyone could have written (#1675):
 * an image becomes a link to it, so nothing is fetched just by reading the docs (an image is how a
 * page tells someone it was read), and raw HTML is shown as the text it is, so no tag can load
 * anything either. Fenced code is left exactly as written.
 *
 * It works line by line, so it is linear in the docs' length whatever they hold.
 */

/**
 * What opens or closes a fenced code block: three or more backticks or tildes, indented by at most
 * three spaces.
 */
const FENCE: RegExp = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Where a tag would start: `<` before a letter, `/`, `!` or `?` — but not an autolink, whose
 * scheme is followed by a colon.
 */
const TAG_START: RegExp = /<(?=[A-Za-z!?/])(?![A-Za-z][A-Za-z0-9+.-]*:)/g;

/**
 * Makes one line outside code inert: an image's `![` becomes a link's `[`, and a tag's `<` an
 * entity.
 * @param line The line.
 * @returns Returns the line.
 */
function inertLine(line: string): string {
  return line.replace(/!\[/g, '[').replace(TAG_START, '&lt;');
}

/**
 * Makes docs inert: images as links, raw HTML as text, fenced code as written.
 * @param markdown The docs.
 * @returns Returns the docs to render.
 */
export function inertDocs(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split('\n')
    .map((line: string): string => {
      const opener: RegExpExecArray | null = FENCE.exec(line);
      if (fence === null) {
        if (opener !== null) {
          fence = opener[1];
          return line;
        }
        return inertLine(line);
      }
      // A fence closes on the same character, at least as long as the one that opened it.
      if (opener !== null && opener[1].startsWith(fence[0]) && opener[1].length >= fence.length) {
        fence = null;
      }
      return line;
    })
    .join('\n');
}
