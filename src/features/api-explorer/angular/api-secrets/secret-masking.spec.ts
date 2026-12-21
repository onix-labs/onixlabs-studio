import { describe, expect, it } from 'vitest';
import type { HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import { base64Utf8, maskSecretValues, secretForms } from './secret-masking';

/**
 * Builds a request as it went out or as History keeps it.
 * @param headers Its headers.
 * @returns Returns the request.
 */
function request(headers: Readonly<Record<string, string>> = {}): ResolvedHttpRequest {
  return {
    id: 'r',
    method: 'GET',
    url: 'https://api.test/',
    headers,
    body: null,
    timeoutMs: 0,
    followRedirects: true,
  };
}

/**
 * Builds a response that echoes a text in every place a response can.
 * @param echo The text.
 * @returns Returns the response.
 */
function echoing(echo: string): HttpOutcome {
  return {
    kind: 'response',
    id: 'r',
    status: 200,
    statusText: `OK ${echo}`,
    headers: { echo },
    body: `{"echo":"${echo}"}`,
    sizeBytes: 1,
    finalUrl: `https://api.test/?e=${echo}`,
    redirected: true,
    heldRedirect: `https://other.test/?e=${echo}`,
    timings: { firstByteMs: 1, totalMs: 1 },
  };
}

describe('secret-masking', () => {
  it('base64Utf8_encodesBeyondLatin1_withoutThrowing', () => {
    expect(base64Utf8('pässwörd✓')).toBe(Buffer.from('pässwörd✓', 'utf8').toString('base64'));
  });

  it.each([
    ['as it is', 'a b&c"'],
    ['escaped for an address', encodeURIComponent('a b&c"')],
    ['escaped with lower-case hex', encodeURIComponent('a b&c"').toLowerCase()],
    ['form encoded', 'a+b%26c%22'],
    ['escaped as a whole URI', encodeURI('a b&c"')],
    ['escaped in JSON', 'a b&c\\"'],
    ['escaped in HTML', 'a b&amp;c&quot;'],
    ['as base64', base64Utf8('a b&c"')],
  ])('maskSecretValues_masksAValue_%s', (_case: string, echoed: string) => {
    const forms: readonly string[] = secretForms(
      new Map<string, string>([['k', 'a b&c"']]),
      request(),
      request(),
    );

    expect(JSON.stringify(maskSecretValues(echoing(echoed), forms))).not.toContain(echoed);
  });

  it('secretForms_takesAHeaderBuiltFromSecretsFromWhatWasSent_soBasicFromVariablesIsMasked', () => {
    const pair: string = base64Utf8('ann:pässwörd');
    const forms: readonly string[] = secretForms(
      new Map<string, string>([['k', 'pässwörd']]),
      request({ Authorization: `Basic ${pair}` }),
      request({ Authorization: `Basic ${base64Utf8('ann:{{pw}}')}` }),
    );

    expect(JSON.stringify(maskSecretValues(echoing(`Basic ${pair}`), forms))).not.toContain(pair);
  });

  it('secretForms_leavesAHeaderSentAsItIsKept', () => {
    const forms: readonly string[] = secretForms(
      new Map<string, string>([['k', 'tok']]),
      request({ Accept: 'application/json' }),
      request({ Accept: 'application/json' }),
    );

    expect(forms).not.toContain('application/json');
  });

  it('secretForms_ofASendWithNoSecret_isEmpty', () => {
    expect(
      secretForms(new Map<string, string>(), request({ A: 'x' }), request({ A: 'y' })),
    ).toEqual([]);
  });

  it('maskSecretValues_masksAFailuresMessage', () => {
    const outcome: HttpOutcome = {
      kind: 'failure',
      id: 'r',
      message: 'bad tok',
      cancelled: false,
      durationMs: 0,
    };

    expect(maskSecretValues(outcome, ['tok'])).toMatchObject({ message: 'bad ••••••' });
  });

  it('maskSecretValues_withNoSecrets_isTheOutcomeItself', () => {
    const outcome: HttpOutcome = echoing('x');

    expect(maskSecretValues(outcome, [])).toBe(outcome);
  });

  it.each([0, 1, 2])(
    'maskSecretValues_masksASecretInsideALongerBase64_atAlignment_%i',
    (offset: number) => {
      const secret: string = 'tok-s3cret-value';
      const embedded: string = Buffer.concat([
        Buffer.alloc(offset + 3, 'x'),
        Buffer.from(secret, 'utf8'),
        Buffer.from('-and-more', 'utf8'),
      ]).toString('base64');
      const forms: readonly string[] = secretForms(
        new Map<string, string>([['k', secret]]),
        request(),
        request(),
      );

      const masked: string = JSON.stringify(maskSecretValues(echoing(embedded), forms));

      expect(masked).toContain('••••••');
      expect(masked).not.toContain(embedded);
    },
  );

  it.each([
    ['as base64url', Buffer.from('a/b?c>>', 'utf8').toString('base64url')],
    ['with JSON escaping its slashes', 'a\\/b?c>>'],
    ['with JSON escaping beyond ASCII', 'caf\\u00e9/x'],
    ['with JSON escaping beyond ASCII in upper case', 'caf\\u00E9/x'],
  ])('maskSecretValues_masksAValue_%s', (_case: string, echoed: string) => {
    const value: string = echoed.startsWith('caf') ? 'café/x' : 'a/b?c>>';
    const forms: readonly string[] = secretForms(
      new Map<string, string>([['k', value]]),
      request(),
      request(),
    );

    const masked: HttpOutcome = maskSecretValues(echoing(echoed), forms);

    expect(masked.kind === 'response' ? masked.body : '').not.toContain(echoed);
  });
});
