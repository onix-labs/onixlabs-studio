import type { ApiHeaderLine, ApiTimelineHop } from '@shared/api/api-client-bytes';
import type { ApiCookie } from '@shared/api/api-cookies';
import type { HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import { SECRET_MASK } from '@shared/api/api-variables';

/**
 * The characters HTML escapes, and how.
 */
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Finds a character HTML escapes.
 */
const HTML_SPECIAL: RegExp = /[&<>"']/g;

/**
 * Finds a percent-escape, to write its hex digits in lower case.
 */
const PERCENT_ESCAPE: RegExp = /%[0-9A-F]{2}/g;

/**
 * Encodes text as base64 by its UTF-8 bytes, which `btoa` alone can't do for anything beyond Latin-1.
 * @param text The text.
 * @returns Returns the base64.
 */
export function base64Utf8(text: string): string {
  let binary: string = '';
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * The fewest characters a piece of base64 cut from inside a longer one is masked at: shorter, it
 * would mask text that merely happens to match.
 */
const MIN_EMBEDDED_BASE64: number = 4;

/**
 * Finds a character JSON may write as `\uXXXX`: anything outside printable ASCII.
 */
const NOT_PRINTABLE_ASCII: RegExp = /[^\x20-\x7e]/g;

/**
 * Gets the base64 a value takes inside a longer base64 text, at each of the three alignments it can
 * start at, with the characters that depend on its neighbours cut off; and each in base64url too.
 * @param value The value.
 * @returns Returns the pieces.
 */
function embeddedBase64(value: string): readonly string[] {
  const bytes: number = new TextEncoder().encode(value).length;
  return [0, 1, 2].flatMap((offset: number): readonly string[] => {
    const encoded: string = base64Utf8(`${'\0'.repeat(offset)}${value}`);
    const start: number = Math.ceil((offset * 4) / 3);
    const end: number = Math.floor(((offset + bytes) * 8) / 6);
    const piece: string = encoded.slice(start, end);
    return piece.length < MIN_EMBEDDED_BASE64 ? [] : [piece, base64Url(piece)];
  });
}

/**
 * Writes base64 as base64url.
 * @param base64 The base64.
 * @returns Returns it with `-` and `_` for `+` and `/`, and no padding.
 */
function base64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Writes a value as JSON does when it escapes everything beyond ASCII as `\uXXXX`.
 * @param json The value, JSON-escaped.
 * @param upper Whether the hex digits are upper case.
 * @returns Returns the escaped value.
 */
function unicodeEscaped(json: string, upper: boolean): string {
  return json.replace(NOT_PRINTABLE_ASCII, (character: string): string => {
    const hex: string = character.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${upper ? hex.toUpperCase() : hex}`;
  });
}

/**
 * Gets the ways one secret's value can be written back in a response: as it is, escaped for an
 * address (either case of hex, a form's `+` for a space, or a whole URI's lighter escaping), escaped
 * in JSON (with `\/`, and with `\uXXXX` beyond ASCII) or HTML, or as base64 or base64url, alone or
 * inside a longer base64 text.
 * @param value The value.
 * @returns Returns the forms.
 */
function valueForms(value: string): readonly string[] {
  const component: string = encodeURIComponent(value);
  const json: string = JSON.stringify(value).slice(1, -1);
  const jsonForms: readonly string[] = [json, json.replace(/\//g, '\\/')].flatMap(
    (written: string): readonly string[] => [
      written,
      unicodeEscaped(written, false),
      unicodeEscaped(written, true),
    ],
  );
  return [
    value,
    component,
    component.replace(PERCENT_ESCAPE, (escape: string): string => escape.toLowerCase()),
    component.replace(/%20/g, '+'),
    encodeURI(value),
    ...jsonForms,
    value.replace(HTML_SPECIAL, (character: string): string => HTML_ENTITIES[character]),
    base64Utf8(value),
    base64Url(base64Utf8(value)),
    ...embeddedBase64(value),
  ];
}

/**
 * Gets every form a send's secrets could come back in: each value in every way it can be written, and
 * each header that went out other than as it is kept in History — an `Authorization` header built
 * from secrets, say, whose encoding (Basic's base64 of `user:password`, with the parts from any
 * variables) is only known from what was actually sent. Longest first, so a form that contains
 * another is masked whole.
 * @param values The secrets' values, by key.
 * @param sent The request as it went out.
 * @param kept The request as History keeps it, its secrets left as written.
 * @returns Returns the forms; none when the send carried no secret.
 */
export function secretForms(
  values: ReadonlyMap<string, string>,
  sent: ResolvedHttpRequest,
  kept: ResolvedHttpRequest,
): readonly string[] {
  const plain: readonly string[] = [...values.values()].filter(
    (value: string): boolean => value !== '',
  );
  if (plain.length === 0) {
    return [];
  }
  const headers: readonly string[] = Object.entries(sent.headers)
    .filter(([name, value]: [string, string]): boolean => kept.headers[name] !== value)
    .flatMap(([, value]: [string, string]): readonly string[] => {
      const space: number = value.indexOf(' ');
      return space < 0 ? [value] : [value, value.slice(space + 1)];
    });
  return [...new Set<string>([...plain.flatMap(valueForms), ...headers])]
    .filter((form: string): boolean => form.trim() !== '')
    .sort((a: string, b: string): number => b.length - a.length);
}

/**
 * Masks some values wherever they appear in a text.
 * @param text The text.
 * @param forms The values, longest first.
 * @returns Returns the text with each one written as the mask.
 */
function mask(text: string, forms: readonly string[]): string {
  return forms.reduce(
    (masked: string, form: string): string => masked.split(form).join(SECRET_MASK),
    text,
  );
}

/**
 * Copies an outcome with a send's secrets masked wherever they appear in it — the body, the headers,
 * the address it ended at, a held redirect and a failure's message — for the agent, which is never to
 * see a secret's value, even one a server echoes back, and for History, which keeps the response.
 * @param outcome The outcome.
 * @param forms The secrets' forms, from {@link secretForms}.
 * @returns Returns the masked copy; the outcome itself when there are no secrets.
 */
export function maskSecretValues(outcome: HttpOutcome, forms: readonly string[]): HttpOutcome {
  if (forms.length === 0) {
    return outcome;
  }
  if (outcome.kind === 'failure') {
    return { ...outcome, message: mask(outcome.message, forms) };
  }
  return {
    ...outcome,
    statusText: mask(outcome.statusText, forms),
    headers: Object.fromEntries(
      Object.entries(outcome.headers).map(([name, value]: [string, string]): [string, string] => [
        name,
        mask(value, forms),
      ]),
    ),
    body: mask(outcome.body, forms),
    finalUrl: mask(outcome.finalUrl, forms),
    ...(outcome.heldRedirect === undefined
      ? {}
      : { heldRedirect: mask(outcome.heldRedirect, forms) }),
    // The header lines, the cookies and the timeline (#1672) repeat what went out and came back.
    ...(outcome.headerLines === undefined
      ? {}
      : { headerLines: maskLines(outcome.headerLines, forms) }),
    ...(outcome.cookies === undefined
      ? {}
      : {
          cookies: outcome.cookies.map((cookie: ApiCookie): ApiCookie => ({
            ...cookie,
            value: mask(cookie.value, forms),
          })),
        }),
    ...(outcome.timeline === undefined
      ? {}
      : {
          timeline: outcome.timeline.map((hop: ApiTimelineHop): ApiTimelineHop => ({
            ...hop,
            url: mask(hop.url, forms),
            requestHeaders: maskLines(hop.requestHeaders, forms),
            responseHeaders: maskLines(hop.responseHeaders, forms),
          })),
        }),
  };
}

/**
 * Masks secrets in header lines.
 * @param lines The lines.
 * @param forms The secrets' forms.
 * @returns Returns the masked lines.
 */
function maskLines(
  lines: readonly ApiHeaderLine[],
  forms: readonly string[],
): readonly ApiHeaderLine[] {
  return lines.map(([name, value]: ApiHeaderLine): ApiHeaderLine => [name, mask(value, forms)]);
}
