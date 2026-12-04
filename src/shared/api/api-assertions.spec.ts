import { describe, expect, it } from 'vitest';
import {
  ApiMatchResult,
  evaluateAssertions,
  parsePath,
  splitPattern,
  subjectValue,
} from './api-assertions';
import {
  ApiAssertion,
  ApiAssertionOperator,
  ApiAssertionResult,
  ApiScriptResponse,
} from './api-scripts';

/**
 * The response the assertions are checked against.
 */
const RESPONSE: ApiScriptResponse = {
  status: 201,
  statusText: 'Created',
  headers: { 'content-type': 'application/json; charset=utf-8', 'x-empty': '' },
  body: JSON.stringify({
    id: 7,
    name: 'Widget',
    tags: ['new', 'blue'],
    price: 9.5,
    active: true,
    owner: null,
    meta: { 'display name': 'The Widget', nested: { deep: [10, 20] } },
    empty: [],
    blank: '',
    json: '{"a":1}',
  }),
  responseTime: 120,
};

/**
 * A matcher that runs the pattern with the platform's engine; the time limit is the sandbox's, and is
 * specified with it.
 * @param pattern The pattern.
 * @param flags The flags.
 * @param text The text.
 * @returns Returns how it came out.
 */
function plainMatcher(pattern: string, flags: string, text: string): ApiMatchResult {
  try {
    return new RegExp(pattern, flags).test(text) ? 'match' : 'no-match';
  } catch {
    return 'invalid';
  }
}

/**
 * Checks one assertion against {@link RESPONSE}.
 * @param subject The subject.
 * @param operator The operator.
 * @param value The value.
 * @returns Returns the result.
 */
function check(
  subject: string,
  operator: ApiAssertionOperator,
  value: string = '',
): ApiAssertionResult {
  const assertion: ApiAssertion = { id: 'a', subject, operator, value, enabled: true };
  return evaluateAssertions([assertion], RESPONSE, plainMatcher)[0];
}

describe('evaluateAssertions', () => {
  it.each<[string, ApiAssertionOperator, string, boolean]>([
    // eq
    ['res.status', 'eq', '201', true],
    ['res.status', 'eq', '200', false],
    ['res.body.name', 'eq', 'Widget', true],
    ['res.body.active', 'eq', 'true', true],
    ['res.body.owner', 'eq', 'null', true],
    ['res.body.tags', 'eq', '["new","blue"]', true],
    ['res.body.meta.nested', 'eq', '{"deep":[10,20]}', true],
    ['res.headers.Content-Type', 'eq', 'application/json; charset=utf-8', true],
    // neq
    ['res.status', 'neq', '200', true],
    ['res.status', 'neq', '201', false],
    ['res.body.missing', 'neq', 'x', false],
    // gt, gte, lt, lte
    ['res.status', 'gt', '200', true],
    ['res.status', 'gt', '201', false],
    ['res.status', 'gte', '201', true],
    ['res.responseTime', 'lt', '500', true],
    ['res.responseTime', 'lt', '120', false],
    ['res.body.price', 'lte', '9.5', true],
    ['res.body.name', 'gt', '1', false],
    // contains, notContains
    ['res.body.name', 'contains', 'idg', true],
    ['res.body.tags', 'contains', 'blue', true],
    ['res.body.meta', 'contains', 'nested', true],
    ['res.headers.content-type', 'contains', 'json', true],
    ['res.body.tags', 'notContains', 'red', true],
    ['res.body.tags', 'notContains', 'new', false],
    ['res.body.missing', 'contains', 'x', false],
    // matches
    ['res.body.name', 'matches', '^Wid', true],
    ['res.body.name', 'matches', '/^widget$/i', true],
    ['res.body.name', 'matches', '^widget$', false],
    ['res.status', 'matches', '^2\\d\\d$', true],
    // isDefined, isUndefined
    ['res.body.id', 'isDefined', '', true],
    ['res.body.owner', 'isDefined', '', true],
    ['res.body.missing', 'isDefined', '', false],
    ['res.body.missing', 'isUndefined', '', true],
    ['res.headers.x-missing', 'isUndefined', '', true],
    // isJson
    ['res.body', 'isJson', '', true],
    ['res.body.json', 'isJson', '', true],
    ['res.body.name', 'isJson', '', false],
    ['res.body.meta', 'isJson', '', true],
    // isEmpty
    ['res.body.empty', 'isEmpty', '', true],
    ['res.body.blank', 'isEmpty', '', true],
    ['res.headers.x-empty', 'isEmpty', '', true],
    ['res.body.owner', 'isEmpty', '', true],
    ['res.body.tags', 'isEmpty', '', false],
    // length
    ['res.body.tags', 'length', '2', true],
    ['res.body.name', 'length', '6', true],
    ['res.body.meta', 'length', '2', true],
    ['res.body.tags', 'length', '3', false],
    ['res.body.id', 'length', '1', false],
  ])('%s %s %s → %s', (subject, operator, value, passed) => {
    const result: ApiAssertionResult = check(subject, operator, value);

    expect(result.passed).toBe(passed);
  });

  it('aPassingRow_saysWhatTheSubjectWas', () => {
    const result: ApiAssertionResult = check('res.body.meta["display name"]', 'eq', 'The Widget');

    expect(result).toEqual({
      id: 'a',
      subject: 'res.body.meta["display name"]',
      operator: 'eq',
      expected: 'The Widget',
      passed: true,
      actual: 'The Widget',
    });
  });

  it('aUnaryOperator_ignoresItsValue', () => {
    expect(check('res.body.id', 'isDefined', 'ignored').expected).toBe('');
  });

  it('aDisabledRow_isNotChecked', () => {
    const results: readonly ApiAssertionResult[] = evaluateAssertions(
      [{ id: 'a', subject: 'res.status', operator: 'eq', value: '500', enabled: false }],
      RESPONSE,
      plainMatcher,
    );

    expect(results).toEqual([]);
  });

  it('anUnknownSubject_failsAndSaysWhichSubjectsThereAre', () => {
    expect(check('response.code', 'eq', '1').message).toContain('Unknown subject response.code');
  });

  it('aMalformedPath_failsAndSaysSo', () => {
    expect(check('res.body.tags[x]', 'eq', '1').message).toContain("Can't read the path");
  });

  it('anOrderingOperator_onText_saysBothSidesMustBeNumbers', () => {
    expect(check('res.body.name', 'gt', '1').message).toBe('Both sides must be numbers.');
  });

  it('matches_withAPatternThatTimesOut_failsAndSaysSo', () => {
    const results: readonly ApiAssertionResult[] = evaluateAssertions(
      [{ id: 'a', subject: 'res.body.name', operator: 'matches', value: '(a+)+$', enabled: true }],
      RESPONSE,
      (): ApiMatchResult => 'timeout',
    );

    expect(results[0]).toMatchObject({
      passed: false,
      message: 'The pattern took too long and was stopped.',
    });
  });

  it('matches_withAnInvalidPattern_failsAndSaysSo', () => {
    expect(check('res.body.name', 'matches', '(').message).toBe(
      'The pattern is not a valid regular expression.',
    );
  });

  it('matches_withAStatefulFlag_isRefused', () => {
    expect(check('res.body.name', 'matches', '/W/g').message).toBe(
      'Only the flags i, m, s and u can be used.',
    );
  });

  it('aBodyThatIsNotJson_isTextForResBody_andHasNoPaths', () => {
    const text: ApiScriptResponse = { ...RESPONSE, body: 'plain text' };

    expect(subjectValue('res.body', text)).toEqual({ value: 'plain text' });
    expect(subjectValue('res.body.a', text)).toEqual({ value: undefined });
  });
});

describe('parsePath', () => {
  it.each<[string, readonly (string | number)[] | undefined]>([
    ['a', ['a']],
    ['a.b.c', ['a', 'b', 'c']],
    ['a[0].b', ['a', 0, 'b']],
    ['[2]', [2]],
    ['a["x y"]', ['a', 'x y']],
    ["a['x.y'][1]", ['a', 'x.y', 1]],
    ['a..b', undefined],
    ['a.', undefined],
    ['a[', undefined],
    ['a[-1]', undefined],
    ['a["x]', undefined],
  ])('%s', (path, steps) => {
    expect(parsePath(path)).toEqual(steps);
  });

  it('aLongAdversarialPath_isReadQuickly', () => {
    const started: number = performance.now();

    parsePath(`${'['.repeat(50_000)}${'a.'.repeat(50_000)}`);

    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('splitPattern', () => {
  it.each<[string, { readonly pattern: string; readonly flags: string } | undefined]>([
    ['abc', { pattern: 'abc', flags: '' }],
    ['/abc/', { pattern: 'abc', flags: '' }],
    ['/a/b/im', { pattern: 'a/b', flags: 'im' }],
    ['/abc/y', undefined],
    ['/', { pattern: '/', flags: '' }],
  ])('%s', (value, split) => {
    expect(splitPattern(value)).toEqual(split);
  });
});
