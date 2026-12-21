// What a collection run (#1670) needs of a saved request beyond what a send does: the tags it is
// picked by. Shared by the document migration, which cleans what a file says, and the API Explorer
// and its command-line runner, which read it. Keep this module platform-neutral.

/**
 * The most tags a request keeps.
 */
export const MAX_TAGS: number = 50;

/**
 * The longest a tag may be, in characters.
 */
export const MAX_TAG_CHARS: number = 64;

/**
 * Cleans a list of tags: each trimmed, empty ones and repeats (ignoring case) dropped, each cut to
 * {@link MAX_TAG_CHARS} and no more than {@link MAX_TAGS} kept. A tag can't hold a comma, which is
 * what separates tags where they are typed.
 * @param value The tags as read from a file, or as typed.
 * @returns Returns the tags, or undefined when the value is not a list.
 */
export function sanitizeTags(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const seen: Set<string> = new Set<string>();
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      continue;
    }
    const tag: string = item.replaceAll(',', ' ').trim().slice(0, MAX_TAG_CHARS);
    const key: string = tag.toLowerCase();
    if (tag !== '' && !seen.has(key) && tags.length < MAX_TAGS) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
}
