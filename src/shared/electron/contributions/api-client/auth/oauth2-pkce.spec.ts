import { describe, expect, it } from 'vitest';
import { codeChallenge, newCodeVerifier, newState, sameState } from './oauth2-pkce';

describe('codeChallenge', () => {
  it('codeChallenge_rfc7636AppendixBExample_isThePublishedChallenge', () => {
    expect(codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});

describe('newCodeVerifier', () => {
  it('newCodeVerifier_isFortyThreeUnreservedCharacters_andFreshEachTime', () => {
    const one: string = newCodeVerifier();
    const two: string = newCodeVerifier();

    expect([/^[A-Za-z0-9._~-]{43}$/.test(one), one === two]).toEqual([true, false]);
  });
});

describe('sameState', () => {
  it.each([
    ['the same state', 'abc', 'abc', true],
    ['another state', 'abc', 'abd', false],
    ['a longer state', 'abc', 'abcd', false],
    ['no state', 'abc', null, false],
  ])(
    'sameState_with_%s_says_%s',
    (_case: string, sent: string, received: string | null, same: boolean) => {
      expect(sameState(sent, received)).toBe(same);
    },
  );

  it('newState_isFreshEachTime', () => {
    expect(newState()).not.toBe(newState());
  });
});
