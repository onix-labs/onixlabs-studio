import { describe, expect, it } from 'vitest';
import type { HttpOutcome } from '@shared/api/api-client-types';
import { maskSecretValues, secretForms } from './secret-masking';

describe('secret-masking', () => {
  it('secretForms_includesTheValueItsAddressFormAndABasicPair_longestFirst', () => {
    const forms: readonly string[] = secretForms(new Map<string, string>([['k', 'a b']]), {
      kind: 'basic',
      username: 'ann',
      password: 'a b',
      secrets: ['password'],
    });

    expect(forms).toEqual([btoa('ann:a b'), 'a%20b', 'a b']);
  });

  it('secretForms_ofAPlainBasicPassword_leavesThePairOut', () => {
    expect(
      secretForms(new Map<string, string>(), { kind: 'basic', username: 'ann', password: 'pw' }),
    ).toEqual([]);
  });

  it('maskSecretValues_masksEveryPlaceAResponseCanEchoThem', () => {
    const outcome: HttpOutcome = {
      kind: 'response',
      id: 'r',
      status: 200,
      statusText: 'OK tok',
      headers: { echo: 'tok' },
      body: '{"t":"tok"}',
      sizeBytes: 1,
      finalUrl: 'https://api.test/?t=tok',
      redirected: true,
      heldRedirect: 'https://other.test/?t=tok',
      timings: { firstByteMs: 1, totalMs: 1 },
    };

    expect(JSON.stringify(maskSecretValues(outcome, ['tok']))).not.toContain('tok');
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
    const outcome: HttpOutcome = {
      kind: 'failure',
      id: 'r',
      message: 'x',
      cancelled: false,
      durationMs: 0,
    };

    expect(maskSecretValues(outcome, [])).toBe(outcome);
  });
});
