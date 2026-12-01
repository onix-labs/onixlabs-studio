import { describe, expect, it } from 'vitest';
import { canMatchEmpty, minimumLength, regexRisk } from './regex-risk';

describe('regexRisk', () => {
  it.each([
    // Nested unbounded repetition with something after it to fail.
    ['(a+)+$'],
    ['(a*)*b'],
    ['(?:\\w+\\s*)*;'],
    ['((ab)+c*)+d'],
    ['((a+)+)x'],
    ['(a+){2,}$'],
    ['(a+|b)+c'],
    // The security review's cases (#1652).
    ['(a|a)*$'],
    ['(a|aa)+$'],
    ['(\\w|\\d)+;'],
    ['(.|\\s)*x'],
    ['(a+a)+$'],
    ['([a-z]+[a-z])*!'],
    ['(a+){30}$'],
    ['(.*a){20}'],
    ['\\w*\\w*\\w*!'],
    ['((a*)\\2)*$'],
    // A string whose body can be split many ways.
    ['"([^"\\\\]+|\\\\.)*"'],
    // The second security review's cases (#1652).
    ['(?:\\w*)(?:\\w*)(?:\\w*)(?:\\w*)!'],
    ['\\w*\\w*!'],
    ['((a{1,10}){1,10}){1,10}$'],
    ['(?:aa?)*$'],
    ['(?:a{1,3})*$'],
    ['(?:ж|ж)*$'],
    ['a*(?<=^b(?:a|a)*)!'],
    ['(?i:a|A)*$'],
    ['(a{1,6})*x'],
    ['(a+){3}x'],
  ])('refuses %s', (pattern: string) => {
    expect(regexRisk(pattern, '', false)).toBeDefined();
  });

  it.each([
    // Settled at the end of the pattern: the first greedy attempt is the match.
    ['(a+)+'],
    ['((a|b+)+)'],
    ['(\\.|#(?=[^{])|%|([a-z][\\w-]*)|:)+'],
    // Delimited: a part each repetition must match once, which the repeated parts cannot.
    ['(\\w+\\s)*;'],
    ['(\\s*\\.\\s*[a-z]+)*(?=\\s*=)'],
    ['(?:(?:public|private)\\s+)*class'],
    ['"([^"\\\\]|\\\\.)*"'],
    // Nothing nested or overlapping.
    ['(a|b)*x'],
    ['(\\d+(\\.\\d+)?)'],
    ['[(a+)]+x'],
    ['\\(a+\\)+x'],
    ['(?=a+)b'],
    ['(a+)?x'],
    ['\\w*\\s*\\w*x'],
    ['\\w*\\w*\\w*'],
    ['\\s+(?:(?:public|private)\\s+)*class'],
  ])('passes %s', (pattern: string) => {
    expect(regexRisk(pattern, '', false)).toBeUndefined();
  });

  it('refusesAGroupSyntaxItCannotRead_ratherThanGuessing', () => {
    expect(regexRisk('(?x:a)', '', false)).toBe('uses a group syntax Studio does not recognise');
    expect(canMatchEmpty('(?x:a)', '')).toBe(true);
  });

  it('readsModifierGroupsAsGroups', () => {
    expect(regexRisk('(?i:abc)x', '', false)).toBeUndefined();
    expect(regexRisk('(?-i:abc)x', 'i', false)).toBeUndefined();
    expect(regexRisk('(?ims-s:a)x', '', false)).toBeUndefined();
    expect(canMatchEmpty('(?i:)', '')).toBe(true);
  });

  it('treatsTheEndOfAnAnchoredGuardAsSomethingThatCanFail', () => {
    expect(regexRisk('(a|aa)+', '', false)).toBeUndefined();
    expect(regexRisk('(a|aa)+', '', true)).toBeDefined();
  });

  it('judgesOverlapWithTheGrammarsFlags', () => {
    expect(regexRisk('(a|B)+x', '', false)).toBeUndefined();
    expect(regexRisk('(a|A)+x', 'i', false)).toBeDefined();
  });
});

describe('minimumLength', () => {
  it.each([
    ['a', 1],
    ['ab|c', 1],
    ['a{3}b?', 3],
    ['(?=abc)', 0],
    ['x*', 0],
    ['(ab)+', 2],
  ])('says %s matches at least %d', (pattern: string, length: number) => {
    expect(minimumLength(pattern, '')).toBe(length);
  });
});

describe('canMatchEmpty', () => {
  it.each([[''], ['a*'], ['(?=.)'], ['$'], ['\\b'], ['a|'], ['(a?)'], ['(?:)']])(
    'says %s can',
    (pattern: string) => {
      expect(canMatchEmpty(pattern, '')).toBe(true);
    },
  );

  it.each([['a'], ['a+'], ['(?=a)b'], ['[^"]'], ['a|b']])('says %s cannot', (pattern: string) => {
    expect(canMatchEmpty(pattern, '')).toBe(false);
  });
});
