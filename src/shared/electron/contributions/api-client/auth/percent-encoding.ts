/**
 * Percent-encodes text as RFC 3986 has it: every byte of its UTF-8 but the unreserved characters
 * (`A-Z a-z 0-9 - . _ ~`), in upper-case hex. Both AWS Signature Version 4 and OAuth 1.0a (RFC 5849
 * §3.6) sign text encoded this way; `encodeURIComponent` alone leaves `!'()*` as they are.
 * @param text The text.
 * @returns Returns the encoded text.
 */
export function rfc3986(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character: string): string => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Decodes percent-encoded text, leaving `+` as it is and text that isn't valid encoding as written.
 * @param text The text.
 * @returns Returns the decoded text.
 */
export function percentDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Splits a query string (without its `?`) into its names and values, decoded. A pair with no `=` has
 * an empty value; `+` is kept as `+` unless the caller asks for it to be a space, as an HTML form's
 * body has it.
 * @param query The query string.
 * @param plusIsSpace Whether `+` stands for a space.
 * @returns Returns the pairs, in order, the empty ones left out.
 */
export function queryPairs(query: string, plusIsSpace: boolean = false): [string, string][] {
  return query
    .split('&')
    .filter((pair: string): boolean => pair !== '')
    .map((pair: string): [string, string] => {
      const at: number = pair.indexOf('=');
      const name: string = at < 0 ? pair : pair.slice(0, at);
      const value: string = at < 0 ? '' : pair.slice(at + 1);
      const decode: (part: string) => string = (part: string): string =>
        percentDecode(plusIsSpace ? part.replace(/\+/g, ' ') : part);
      return [decode(name), decode(value)];
    });
}
