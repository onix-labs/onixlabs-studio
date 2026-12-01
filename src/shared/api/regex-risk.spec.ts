import { describe, expect, it } from 'vitest';
import { canMatchEmpty, regexRisk } from './regex-risk';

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
    ['(a{1,6})*x'],
    ['(a|b)*x'],
    ['(\\d+(\\.\\d+)?)'],
    ['[(a+)]+x'],
    ['\\(a+\\)+x'],
    ['(?=a+)b'],
    ['(a+)?x'],
    ['\\w*\\s*\\w*x'],
    ['\\w*\\w*\\w*'],
    ['(a+){3}x'],
  ])('passes %s', (pattern: string) => {
    expect(regexRisk(pattern, '', false)).toBeUndefined();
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
