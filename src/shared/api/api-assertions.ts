// Checks a request's declarative assertions (#1669) against its response. Pure: the one thing it
// can't do safely itself — run a regular expression a collection file supplied — it hands to a
// matcher, which the main process backs with the QuickJS sandbox's time limit. Keep this module
// platform-neutral (no Node or DOM dependencies).

import {
  ApiAssertion,
  ApiAssertionResult,
  ApiScriptResponse,
  clip,
  MAX_SHOWN_VALUE_CHARS,
  UNARY_ASSERTION_OPERATORS,
} from './api-scripts';

/**
 * Defines how a `matches` assertion's pattern came out against its text.
 */
export type ApiMatchResult = 'match' | 'no-match' | 'timeout' | 'invalid';

/**
 * Defines what runs a regular expression, within a time limit, for a `matches` assertion.
 */
export type ApiRegexMatcher = (pattern: string, flags: string, text: string) => ApiMatchResult;

/**
 * Defines a value taken from a response: anything JSON can hold, or undefined for nothing there.
 */
type Subject = unknown;

/**
 * Defines one step into a JSON value: a property name or an array index.
 */
type PathStep = string | number;

/**
 * The flags a `/pattern/flags` value may carry; the stateful `g` and `y` are left out, since one test
 * is all an assertion does.
 */
const REGEX_FLAGS: ReadonlySet<string> = new Set<string>(['i', 'm', 's', 'u']);

/**
 * Reads a path such as `data.items[0]["display name"]` into its steps.
 * @param path The path, after `res.body.` (or after `res.body` when it starts with a bracket).
 * @returns Returns the steps, or undefined when the path is malformed.
 */
export function parsePath(path: string): readonly PathStep[] | undefined {
  const steps: PathStep[] = [];
  let at: number = 0;
  let name: string = '';
  // Why: a hand-written scanner rather than a regular expression, so a path from a file can't be
  // shaped to make the reading of it slow.
  while (at < path.length) {
    const char: string = path[at];
    if (char === '.') {
      if (name === '' && (steps.length === 0 || path[at - 1] !== ']')) {
        return undefined;
      }
      if (name !== '') {
        steps.push(name);
        name = '';
      }
      at += 1;
    } else if (char === '[') {
      if (name !== '') {
        steps.push(name);
        name = '';
      }
      const read: { readonly step: PathStep; readonly next: number } | undefined = readBracket(
        path,
        at + 1,
      );
      if (read === undefined) {
        return undefined;
      }
      steps.push(read.step);
      at = read.next;
    } else {
      name += char;
      at += 1;
    }
  }
  if (name !== '') {
    steps.push(name);
  } else if (path.endsWith('.')) {
    return undefined;
  }
  return steps;
}

/**
 * Reads what is inside one pair of brackets: an index, or a quoted name.
 * @param path The path.
 * @param start Where the brackets' contents begin.
 * @returns Returns the step and where reading carries on, or undefined when the brackets are malformed.
 */
function readBracket(
  path: string,
  start: number,
): { readonly step: PathStep; readonly next: number } | undefined {
  const quote: string = path[start];
  if (quote === '"' || quote === "'") {
    const close: number = path.indexOf(quote, start + 1);
    if (close < 0 || path[close + 1] !== ']') {
      return undefined;
    }
    return { step: path.slice(start + 1, close), next: close + 2 };
  }
  const close: number = path.indexOf(']', start);
  const digits: string = close < 0 ? '' : path.slice(start, close).trim();
  if (digits === '' || ![...digits].every((char: string): boolean => char >= '0' && char <= '9')) {
    return undefined;
  }
  return { step: Number(digits), next: close + 1 };
}

/**
 * Parses a body as JSON.
 * @param body The body text.
 * @returns Returns the value, or undefined when the body isn't JSON.
 */
function parseJson(body: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(body) as unknown };
  } catch {
    return undefined;
  }
}

/**
 * Walks into a JSON value.
 * @param value The value.
 * @param steps The steps.
 * @returns Returns what is there, or undefined when nothing is.
 */
function walk(value: unknown, steps: readonly PathStep[]): Subject {
  let current: unknown = value;
  for (const step of steps) {
    if (typeof step === 'number') {
      current = Array.isArray(current) ? (current as unknown[])[step] : undefined;
    } else if (typeof current === 'object' && current !== null && !Array.isArray(current)) {
      current = Object.prototype.hasOwnProperty.call(current, step)
        ? (current as Record<string, unknown>)[step]
        : undefined;
    } else if (Array.isArray(current) && step === 'length') {
      current = current.length;
    } else {
      return undefined;
    }
  }
  return current;
}

/**
 * Finds the value an assertion's subject names in a response.
 * @param subject The subject, such as `res.body.items[0].id`.
 * @param response The response.
 * @returns Returns the value, or undefined when the response has none there; an error when the
 * subject isn't one this build knows.
 */
export function subjectValue(
  subject: string,
  response: ApiScriptResponse,
): { readonly value: Subject } | { readonly error: string } {
  const name: string = subject.trim();
  if (name === 'res.status') {
    return { value: response.status };
  }
  if (name === 'res.statusText') {
    return { value: response.statusText };
  }
  if (name === 'res.responseTime') {
    return { value: response.responseTime };
  }
  if (name === 'res.body') {
    return { value: parseJson(response.body)?.value ?? response.body };
  }
  if (name.startsWith('res.headers.') && name.length > 'res.headers.'.length) {
    const header: string = name.slice('res.headers.'.length).toLowerCase();
    const found: [string, string] | undefined = Object.entries(response.headers).find(
      ([key]: [string, string]): boolean => key.toLowerCase() === header,
    );
    return { value: found?.[1] };
  }
  if (name.startsWith('res.body.') || name.startsWith('res.body[')) {
    const rest: string = name.slice('res.body'.length);
    const steps: readonly PathStep[] | undefined = parsePath(
      rest.startsWith('.') ? rest.slice(1) : rest,
    );
    if (steps === undefined) {
      return { error: `Can't read the path in ${name}.` };
    }
    const parsed: { readonly value: unknown } | undefined = parseJson(response.body);
    return { value: parsed === undefined ? undefined : walk(parsed.value, steps) };
  }
  return {
    error: `Unknown subject ${name}: use res.status, res.responseTime, res.body, res.body.<path> or res.headers.<name>.`,
  };
}

/**
 * Writes a value as an assertion's result shows it.
 * @param value The value.
 * @returns Returns the text, or undefined for no value.
 */
function shown(value: Subject): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return clip(typeof value === 'string' ? value : JSON.stringify(value), MAX_SHOWN_VALUE_CHARS);
}

/**
 * Determines whether two JSON values are the same, deeply.
 * @param left One value.
 * @param right The other.
 * @returns Returns true when they are.
 */
function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }
  const leftKeys: readonly string[] = Object.keys(left);
  const rightKeys: readonly string[] = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key: string): boolean =>
      sameJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

/**
 * Determines whether a value equals what an assertion's value says, reading the value as the kind of
 * thing the subject is: a number as a number, `true` as a boolean, `null` as null, an object or an
 * array as JSON, and anything else as text.
 * @param actual The subject's value.
 * @param expected The assertion's value.
 * @returns Returns true when they are equal.
 */
export function looselyEquals(actual: Subject, expected: string): boolean {
  if (typeof actual === 'number') {
    return expected.trim() !== '' && Number(expected) === actual;
  }
  if (typeof actual === 'boolean') {
    return expected.trim() === String(actual);
  }
  if (actual === null) {
    return expected.trim() === 'null';
  }
  if (typeof actual === 'object') {
    const parsed: { readonly value: unknown } | undefined = parseJson(expected);
    return parsed !== undefined && sameJson(actual, parsed.value);
  }
  return typeof actual === 'string' && actual === expected;
}

/**
 * Reads a value as a number for comparing.
 * @param value The value.
 * @returns Returns the number, or NaN when it isn't one.
 */
function numeric(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  return typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
}

/**
 * Measures a value: a text's characters, an array's items, an object's properties.
 * @param value The value.
 * @returns Returns the length, or undefined when the value has none.
 */
function lengthOf(value: Subject): number | undefined {
  if (typeof value === 'string' || Array.isArray(value)) {
    return value.length;
  }
  return typeof value === 'object' && value !== null ? Object.keys(value).length : undefined;
}

/**
 * Determines whether a value holds another: a text holds a piece of text, an array an item, an
 * object a property name.
 * @param actual The value.
 * @param expected What it should hold.
 * @returns Returns true when it does, or undefined when the value can hold nothing.
 */
function holds(actual: Subject, expected: string): boolean | undefined {
  if (typeof actual === 'string') {
    return actual.includes(expected);
  }
  if (Array.isArray(actual)) {
    return actual.some((item: unknown): boolean => looselyEquals(item, expected));
  }
  if (typeof actual === 'object' && actual !== null) {
    return Object.prototype.hasOwnProperty.call(actual, expected);
  }
  return typeof actual === 'number' || typeof actual === 'boolean'
    ? String(actual).includes(expected)
    : undefined;
}

/**
 * Splits a `matches` value into its pattern and flags: `/abc/i` is `abc` with `i`, and anything not
 * written between slashes is the pattern alone.
 * @param value The value.
 * @returns Returns the pattern and flags, or undefined when the flags aren't ones allowed.
 */
export function splitPattern(
  value: string,
): { readonly pattern: string; readonly flags: string } | undefined {
  const last: number = value.lastIndexOf('/');
  if (!value.startsWith('/') || last <= 0) {
    return { pattern: value, flags: '' };
  }
  const flags: string = value.slice(last + 1);
  if (![...flags].every((flag: string): boolean => REGEX_FLAGS.has(flag))) {
    return undefined;
  }
  return { pattern: value.slice(1, last), flags };
}

/**
 * Checks a `matches` assertion.
 * @param actual The subject's value.
 * @param expected The pattern, plain or as `/pattern/flags`.
 * @param matcher Runs the pattern within a time limit.
 * @returns Returns whether it passed, and why not when it didn't.
 */
function checkMatches(
  actual: Subject,
  expected: string,
  matcher: ApiRegexMatcher,
): { readonly passed: boolean; readonly message?: string } {
  const split: { readonly pattern: string; readonly flags: string } | undefined =
    splitPattern(expected);
  if (split === undefined) {
    return { passed: false, message: 'Only the flags i, m, s and u can be used.' };
  }
  if (actual === undefined) {
    return { passed: false, message: 'There is no value to match.' };
  }
  const text: string = typeof actual === 'string' ? actual : JSON.stringify(actual);
  switch (matcher(split.pattern, split.flags, text)) {
    case 'match':
      return { passed: true };
    case 'no-match':
      return { passed: false };
    case 'timeout':
      return { passed: false, message: 'The pattern took too long and was stopped.' };
    case 'invalid':
      return { passed: false, message: 'The pattern is not a valid regular expression.' };
  }
}

/**
 * Compares two numbers for an ordering operator.
 * @param operator The operator.
 * @param actual The subject's value.
 * @param expected The assertion's value.
 * @returns Returns whether it passed, and why not when the values aren't numbers.
 */
function checkOrder(
  operator: 'gt' | 'gte' | 'lt' | 'lte',
  actual: Subject,
  expected: string,
): { readonly passed: boolean; readonly message?: string } {
  const left: number = numeric(actual);
  const right: number = numeric(expected);
  if (Number.isNaN(left) || Number.isNaN(right)) {
    return { passed: false, message: 'Both sides must be numbers.' };
  }
  switch (operator) {
    case 'gt':
      return { passed: left > right };
    case 'gte':
      return { passed: left >= right };
    case 'lt':
      return { passed: left < right };
    case 'lte':
      return { passed: left <= right };
  }
}

/**
 * Checks one operator against a subject's value.
 * @param assertion The assertion.
 * @param actual The subject's value.
 * @param context The response's body text, for `isJson`, and the matcher.
 * @returns Returns whether it passed, and why not when there is something to say.
 */
function check(
  assertion: ApiAssertion,
  actual: Subject,
  context: { readonly body: string; readonly matcher: ApiRegexMatcher },
): { readonly passed: boolean; readonly message?: string } {
  const expected: string = assertion.value;
  switch (assertion.operator) {
    case 'eq':
      return { passed: looselyEquals(actual, expected) };
    case 'neq':
      return { passed: actual !== undefined && !looselyEquals(actual, expected) };
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return checkOrder(assertion.operator, actual, expected);
    case 'contains':
    case 'notContains': {
      const held: boolean | undefined = holds(actual, expected);
      if (held === undefined) {
        return { passed: false, message: 'There is no value to look in.' };
      }
      return { passed: assertion.operator === 'contains' ? held : !held };
    }
    case 'matches':
      return checkMatches(actual, expected, context.matcher);
    case 'isDefined':
      return { passed: actual !== undefined };
    case 'isUndefined':
      return { passed: actual === undefined };
    case 'isJson':
      return {
        passed:
          assertion.subject.trim() === 'res.body'
            ? parseJson(context.body) !== undefined
            : (typeof actual === 'object' && actual !== null) ||
              (typeof actual === 'string' && parseJson(actual) !== undefined),
      };
    case 'isEmpty':
      return { passed: actual === undefined || actual === null || lengthOf(actual) === 0 };
    case 'length': {
      const length: number | undefined = lengthOf(actual);
      if (length === undefined) {
        return { passed: false, message: 'The value has no length.' };
      }
      return { passed: length === numeric(expected) };
    }
  }
}

/**
 * Checks a request's enabled assertions against its response.
 * @param assertions The assertions, their values already substituted.
 * @param response The response.
 * @param matcher Runs a `matches` pattern within a time limit.
 * @returns Returns how each enabled one came out, in order.
 */
export function evaluateAssertions(
  assertions: readonly ApiAssertion[],
  response: ApiScriptResponse,
  matcher: ApiRegexMatcher,
): readonly ApiAssertionResult[] {
  return assertions
    .filter((assertion: ApiAssertion): boolean => assertion.enabled)
    .map((assertion: ApiAssertion): ApiAssertionResult => {
      const expected: string = UNARY_ASSERTION_OPERATORS.has(assertion.operator)
        ? ''
        : assertion.value;
      const base: Omit<ApiAssertionResult, 'passed'> = {
        id: assertion.id,
        subject: assertion.subject,
        operator: assertion.operator,
        expected,
      };
      const found: { readonly value: Subject } | { readonly error: string } = subjectValue(
        assertion.subject,
        response,
      );
      if ('error' in found) {
        return { ...base, passed: false, message: found.error };
      }
      const actual: string | undefined = shown(found.value);
      const outcome: { readonly passed: boolean; readonly message?: string } = check(
        assertion,
        found.value,
        { body: response.body, matcher },
      );
      return {
        ...base,
        passed: outcome.passed,
        ...(actual === undefined ? {} : { actual }),
        ...(outcome.message === undefined ? {} : { message: outcome.message }),
      };
    });
}
