import type { HttpAuth, HttpOutcome } from '@shared/api/api-client-types';
import { authSecretFields } from '@shared/api/api-secrets';
import { SECRET_MASK } from '@shared/api/api-variables';

/**
 * Gets every form a send's secrets could come back in: each value as it is, as it goes in an
 * address, and — for a Basic password — the encoded `username:password` pair the header carried.
 * Longest first, so a value that contains another is masked whole.
 * @param values The secrets' values, by key.
 * @param auth The auth the send went with, its secrets filled in.
 * @returns Returns the forms.
 */
export function secretForms(
  values: ReadonlyMap<string, string>,
  auth: HttpAuth,
): readonly string[] {
  const plain: readonly string[] = [...values.values()].filter(
    (value: string): boolean => value !== '',
  );
  const basic: readonly string[] =
    auth.kind === 'basic' && authSecretFields(auth).includes('password') && auth.password !== ''
      ? [btoa(`${auth.username}:${auth.password}`)]
      : [];
  return [
    ...new Set<string>([
      ...plain,
      ...plain.map((value: string): string => encodeURIComponent(value)),
      ...basic,
    ]),
  ].sort((a: string, b: string): number => b.length - a.length);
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
 * see a secret's value, even one a server echoes back.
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
