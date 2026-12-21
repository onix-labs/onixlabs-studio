import { describe, expect, it } from 'vitest';
import type { HttpResponse } from '@shared/api/api-client-types';
import { maskCookieValue, withCookieValuesMasked } from './agent-cookies';

/**
 * Builds a response with headers.
 * @param headers The headers.
 * @param lines The header lines, or undefined.
 * @returns Returns the response.
 */
function response(
  headers: Record<string, string>,
  lines?: readonly (readonly [string, string])[],
): HttpResponse {
  return {
    kind: 'response',
    id: 'r',
    status: 200,
    statusText: 'OK',
    headers,
    body: '',
    sizeBytes: 0,
    finalUrl: 'https://a.test/',
    redirected: false,
    timings: { firstByteMs: 0, totalMs: 0 },
    ...(lines === undefined ? {} : { headerLines: lines }),
  };
}

describe('agent cookies', () => {
  it('maskCookieValue_keepsTheNameAndAttributes', () => {
    expect(maskCookieValue('sid=secret; Path=/; HttpOnly')).toBe('sid=••••; Path=/; HttpOnly');
    expect(maskCookieValue('sid=secret')).toBe('sid=••••');
    expect(maskCookieValue('nonsense')).toBe('••••');
    expect(maskCookieValue('a; b=c')).toBe('••••');
  });

  it('withCookieValuesMasked_masksEachCookieFromTheLines', () => {
    const masked: Readonly<Record<string, string>> = withCookieValuesMasked(
      response({ 'set-cookie': 'a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT, b=2', other: 'x' }, [
        ['set-cookie', 'a=1; Expires=Wed, 21 Oct 2099 07:28:00 GMT'],
        ['set-cookie', 'b=2'],
        ['other', 'x'],
      ]),
    );

    expect(masked).toEqual({
      'set-cookie': 'a=••••; Expires=Wed, 21 Oct 2099 07:28:00 GMT, b=••••',
      other: 'x',
    });
  });

  it('withCookieValuesMasked_withoutLines_masksTheWholeHeader', () => {
    expect(withCookieValuesMasked(response({ 'Set-Cookie': 'a=1, b=2' }))).toEqual({
      'Set-Cookie': '••••',
    });
  });
});
