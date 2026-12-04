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
 * Gets the ways one secret's value can be written back in a response: as it is, escaped for an
 * address (either case of hex, a form's `+` for a space, or a whole URI's lighter escaping), escaped
 * in JSON or HTML, or as base64.
 * @param value The value.
 * @returns Returns the forms.
 */
function valueForms(value: string): readonly string[] {
  const component: string = encodeURIComponent(value);
  return [
    value,
    component,
    component.replace(PERCENT_ESCAPE, (escape: string): string => escape.toLowerCase()),
    component.replace(/%20/g, '+'),
    encodeURI(value),
    JSON.stringify(value).slice(1, -1),
    value.replace(HTML_SPECIAL, (character: string): string => HTML_ENTITIES[character]),
    base64Utf8(value),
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
  };
}
