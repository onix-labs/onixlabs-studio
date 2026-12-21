import type { ApiHeaderLine } from '@shared/api/api-client-bytes';
import type { HttpResponse } from '@shared/api/api-client-types';

/**
 * Stands for a cookie's value in what the agent is told.
 */
const MASK: string = '••••';

/**
 * Masks one `Set-Cookie`'s value, keeping its name and attributes.
 * @param header The header's value.
 * @returns Returns it with the value masked.
 */
export function maskCookieValue(header: string): string {
  const equals: number = header.indexOf('=');
  const semicolon: number = header.indexOf(';');
  if (equals < 0 || (semicolon >= 0 && semicolon < equals)) {
    return MASK;
  }
  return `${header.slice(0, equals)}=${MASK}${semicolon < 0 ? '' : header.slice(semicolon)}`;
}

/**
 * Gets a response's headers as the agent is told them: every `Set-Cookie` value masked, its name and
 * attributes kept, so the agent can see that a server set a session without being handed it. The
 * cookies are read from the header lines, one each; joined, an `Expires` date's comma can't be told
 * from the comma between two cookies, so without the lines the whole header is masked.
 * @param response The response.
 * @returns Returns the headers.
 */
export function withCookieValuesMasked(response: HttpResponse): Readonly<Record<string, string>> {
  const cookies: readonly string[] = (response.headerLines ?? [])
    .filter(([name]: ApiHeaderLine): boolean => name.toLowerCase() === 'set-cookie')
    .map(([, value]: ApiHeaderLine): string => maskCookieValue(value));
  return Object.fromEntries(
    Object.entries(response.headers).map(([name, value]: [string, string]): [string, string] => [
      name,
      name.toLowerCase() !== 'set-cookie' ? value : cookies.length > 0 ? cookies.join(', ') : MASK,
    ]),
  );
}
