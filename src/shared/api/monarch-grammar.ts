import { canMatchEmpty, minimumLength, regexRisk } from './regex-risk';

// A Monarch grammar a plugin contributes (#765), validated as pure data. Keep this module
// platform-neutral (no Node or DOM dependencies): the main process validates a grammar as it reads it
// from an installed payload, and the renderer registers what passed with Monaco.
//
// A grammar is JSON. Every regular expression is written as a string, as Monaco's Monarch accepts
// them, so nothing in a grammar is code and nothing needs rebuilding in another window's realm: each
// Monaco instance compiles the strings with its own `RegExp`. The validator refuses rather than
// repairs, and reports every problem at once, as the manifest's does. What it checks is what Monaco's
// own compiler would throw on, so a grammar that passes registers without error, plus the limits a
// grammar run on the UI thread needs: bounded sizes counted as Monarch expands them, no rule that can
// loop without consuming input, and a lint (`regex-risk.ts`) that blocks the pattern shapes known to
// backtrack catastrophically. The lint is not a guarantee; tokenizing in a worker is later work.

/**
 * A JSON value, as a validated grammar holds them.
 */
export type GrammarValue =
  | string
  | number
  | boolean
  | null
  | readonly GrammarValue[]
  | { readonly [key: string]: GrammarValue };

/**
 * A validated Monarch grammar: the parsed JSON itself, every field one Monarch knows or an attribute a
 * rule refers to. Handed to Monaco as its language definition.
 */
export type MonarchGrammar = Readonly<Record<string, GrammarValue>>;

/**
 * Describes why a grammar was refused: where in it, and what was wrong.
 */
export interface GrammarError {
  /**
   * Gets the path of the offending part, for example `tokenizer.root[2][0]`.
   */
  readonly path: string;

  /**
   * Gets the human-readable reason.
   */
  readonly message: string;
}

/**
 * The outcome of validating a grammar: the grammar when it is sound, otherwise every reason it is not.
 */
export interface GrammarResult {
  /**
   * Gets the validated grammar, or null when it was refused.
   */
  readonly grammar: MonarchGrammar | null;

  /**
   * Gets the reasons it was refused, empty when it was accepted.
   */
  readonly errors: readonly GrammarError[];
}

/**
 * The most bytes a grammar file may hold. Monaco's largest built-in grammars are a few tens of
 * kilobytes; this is several times that.
 */
export const GRAMMAR_MAX_BYTES: number = 512 * 1024;

/**
 * The most states a grammar's tokenizer may have.
 */
const MAX_STATES: number = 256;

/**
 * The most rules a grammar may hold across all its states, counted as Monarch compiles them: an
 * `include` copies the included state's rules into the including one, so a chain of includes can
 * multiply a small file into millions of rules.
 */
const MAX_RULES: number = 8192;

/**
 * The most characters one pattern may have once its attribute references are substituted.
 */
const MAX_PATTERN_LENGTH: number = 16384;

/**
 * The most strings an attribute list (a keyword list) may hold.
 */
const MAX_ATTRIBUTE_ENTRIES: number = 10000;

/**
 * The most characters any one string in a grammar may have, other than a pattern.
 */
const MAX_STRING_LENGTH: number = 4096;

/**
 * How deeply actions may nest — a group of cases holding a group, and so on.
 */
const MAX_ACTION_DEPTH: number = 8;

/**
 * The grammar fields Monarch reads, and the type each must have. Any other top-level field is an
 * attribute: a string a pattern refers to as `@name`, or a list of strings a case tests as `@name`.
 */
const KNOWN_FIELDS: Readonly<Record<string, 'boolean' | 'string'>> = {
  ignoreCase: 'boolean',
  unicode: 'boolean',
  includeLF: 'boolean',
  defaultToken: 'string',
  tokenPostfix: 'string',
  start: 'string',
};

/**
 * The fields an action object may carry beside `token`.
 */
const ACTION_FIELDS: ReadonlySet<string> = new Set<string>([
  'token',
  'next',
  'switchTo',
  'goBack',
  'bracket',
  'nextEmbedded',
]);

/**
 * Matches a state name: Monarch reads dots in one as nesting (`string.double`).
 */
const STATE_NAME_PATTERN: RegExp = /^[A-Za-z_][\w.-]*$/;

/**
 * Matches the targets that only move along the stack a grammar already built: popping can only
 * shorten it and pushing the same state only lengthens it to Monarch's limit, so neither can loop.
 */
const STACK_TARGET_PATTERN: RegExp = /^@(pop|popall|push)$/;

/**
 * Collects validation failures while walking an untrusted grammar.
 */
class GrammarErrors {
  /**
   * Holds the failures found so far.
   */
  public readonly items: GrammarError[] = [];

  /**
   * Records a failure.
   * @param path The path of the offending part.
   * @param message The reason.
   */
  public add(path: string, message: string): void {
    this.items.push({ path, message });
  }
}

/**
 * What the rule walk needs to know about the whole grammar.
 */
interface GrammarContext {
  /**
   * Gets the grammar's fields, for attribute references.
   */
  readonly source: Readonly<Record<string, unknown>>;

  /**
   * Gets the names of the tokenizer's states.
   */
  readonly states: ReadonlySet<string>;

  /**
   * Gets the flags every pattern is compiled with.
   */
  readonly flags: string;

  /**
   * Gets the failure collector.
   */
  readonly errors: GrammarErrors;
}

/**
 * Narrows a value to a plain object.
 * @param value The value.
 * @returns Returns true when it is a plain object.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Substitutes a pattern's `@attribute` references the way Monarch does: `@@` is a literal `@`, and a
 * reference is replaced by the attribute's text, five levels deep at most.
 * @param pattern The pattern as written.
 * @param context The grammar.
 * @param path The pattern's path, for failures.
 * @returns Returns the substituted pattern, or null when a reference is not to a string attribute.
 */
function substitute(pattern: string, context: GrammarContext, path: string): string | null {
  let text: string = pattern.replace(/@@/g, '\uE000');
  for (let round: number = 0; round < 5; round++) {
    let expanded: boolean = false;
    let failure: string | undefined;
    // Counted as the references are filled in, not afterwards: attributes that refer to attributes
    // grow a pattern geometrically, and a few kilobytes of grammar would otherwise build gigabytes.
    let length: number = text.length;
    text = text.replace(/@(\w+)/g, (match: string, attribute: string): string => {
      if (failure !== undefined) {
        return '';
      }
      expanded = true;
      const value: unknown = context.source[attribute];
      if (typeof value !== 'string') {
        failure =
          value === undefined
            ? `refers to '@${attribute}', which the grammar does not define`
            : `refers to '@${attribute}', which must be a string to be used in a pattern`;
        return '';
      }
      length += (value.length === 0 ? 0 : value.length + 4) - match.length;
      if (length > MAX_PATTERN_LENGTH) {
        failure = `is longer than ${MAX_PATTERN_LENGTH} characters once its references are filled in`;
        return '';
      }
      return value.length === 0 ? '' : `(?:${value})`;
    });
    if (failure !== undefined) {
      context.errors.add(path, failure);
      return null;
    }
    if (!expanded) {
      break;
    }
  }
  return text.replace(/\uE000/g, '@');
}

/**
 * Checks one pattern: its references resolve, it compiles as Monarch compiles it, and it is neither
 * oversized nor of a shape the lint in `regex-risk.ts` blocks.
 * @param pattern The pattern as written.
 * @param context The grammar.
 * @param path The pattern's path, for failures.
 * @param anchored Whether Monarch anchors it to the whole of what it tests (a case's `~` guard).
 * @returns Returns the pattern as Monarch compiles it, or undefined when it was refused.
 */
function checkPattern(
  pattern: string,
  context: GrammarContext,
  path: string,
  anchored: boolean,
): string | undefined {
  const substituted: string | null = substitute(pattern, context, path);
  if (substituted === null) {
    return undefined;
  }
  if (substituted.length > MAX_PATTERN_LENGTH) {
    context.errors.add(path, `is longer than ${MAX_PATTERN_LENGTH} characters`);
    return undefined;
  }
  // A `$S2` reference names part of the current state, filled in (escaped) as the line is tokenized,
  // and is empty when the state has fewer parts — so it is checked as empty, the case that can match
  // nothing.
  const concrete: string = substituted.replace(/\$[sS]\d\d?/g, '');
  const body: string = concrete.startsWith('^') && !anchored ? concrete.slice(1) : concrete;
  try {
    new RegExp(anchored ? `^${body}$` : `^(?:${body})`, context.flags);
  } catch (error: unknown) {
    context.errors.add(
      path,
      `is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
  const risk: string | undefined = regexRisk(body, context.flags, anchored);
  if (risk !== undefined) {
    context.errors.add(path, `${risk}, a shape that can freeze the editor`);
    return undefined;
  }
  return body;
}

/**
 * Determines whether a state exists, as Monarch decides it: `@string.double` falls back to `string`.
 * @param state The state name, without its `@`.
 * @param states The tokenizer's states.
 * @returns Returns true when it, or a dotted parent of it, exists.
 */
function stateExists(state: string, states: ReadonlySet<string>): boolean {
  let candidate: string = state;
  while (candidate.length > 0) {
    if (states.has(candidate)) {
      return true;
    }
    const dot: number = candidate.lastIndexOf('.');
    candidate = dot < 0 ? '' : candidate.slice(0, dot);
  }
  return false;
}

/**
 * Checks a state an action moves to with `next` or `switchTo`.
 * @param value The target.
 * @param context The grammar.
 * @param path The target's path, for failures.
 * @param stack Whether the stack operations (`@pop`, `@push`, `@popall`) are allowed.
 */
function checkTarget(value: unknown, context: GrammarContext, path: string, stack: boolean): void {
  if (typeof value !== 'string' || value.length === 0) {
    context.errors.add(path, 'must be a non-empty string naming a state');
    return;
  }
  if (stack && /^@(pop|push|popall)$/.test(value)) {
    return;
  }
  const state: string = value.startsWith('@') ? value.slice(1) : value;
  // A `$` reference is filled in as the line is tokenized, so it cannot be checked here.
  if (!state.includes('$') && !stateExists(state, context.states)) {
    context.errors.add(path, `names the state '${state}', which the grammar does not define`);
  }
}

/**
 * Checks the guard of one case, as Monarch reads it: `@default`, `@eos`, a word list (`@keywords`),
 * a pattern (`~[a-z]+`), or a comparison (`==then`), optionally on a match group (`$1@keywords`).
 * @param guard The case's key.
 * @param context The grammar.
 * @param path The case's path, for failures.
 */
function checkGuard(guard: string, context: GrammarContext, path: string): void {
  if (guard === '@default' || guard === '@' || guard === '' || guard === '@eos') {
    return;
  }
  const scrutinee: RegExpExecArray | null = /^\$(([sS]?)(\d\d?)|#)(.*)$/.exec(guard);
  const test: string = scrutinee === null ? guard : scrutinee[4];
  if (test.length === 0 || /^\w*$/.test(test)) {
    return;
  }
  const operator: RegExpExecArray | null = /^(@|!@|~|!~|==|!=)(.*)$/.exec(test);
  const op: string = operator === null ? '~' : operator[1];
  const operand: string = operator === null ? test : operator[2];
  if (op === '@' || op === '!@') {
    const words: unknown = context.source[operand];
    if (
      !Array.isArray(words) ||
      !words.every((word: unknown): boolean => typeof word === 'string')
    ) {
      context.errors.add(
        path,
        `tests '@${operand}', which must be a list of strings the grammar defines`,
      );
    }
    return;
  }
  if ((op !== '~' && op !== '!~') || /^(\w|\|)*$/.test(operand)) {
    return;
  }
  // Monarch fills these in from the line as it is tokenized, unescaped, so the document's own text
  // would become part of a regular expression.
  if (/\$(#|\d|[sS]\d|@)/.test(operand.replace(/\$\$/g, ''))) {
    context.errors.add(
      path,
      'puts matched text into a pattern ($#, $1, $S2 or $@name), which would run the document as a regular expression',
    );
    return;
  }
  checkPattern(operand.replace(/\$\$/g, '$'), context, path, true);
}

/**
 * Determines whether an action, or any branch of it, moves to a named state: a `next` other than
 * `@pop`, `@popall` or `@push`, or a `switchTo`.
 * @param action The action.
 * @param next The rule's own third element, when it has one.
 * @returns Returns true when it can.
 */
function movesToNamedState(action: unknown, next: unknown = undefined): boolean {
  if (typeof next === 'string' && !STACK_TARGET_PATTERN.test(next)) {
    return true;
  }
  if (Array.isArray(action)) {
    return action.some((entry: unknown): boolean => movesToNamedState(entry));
  }
  if (!isObject(action)) {
    return false;
  }
  if (isObject(action['cases'])) {
    return Object.values(action['cases']).some((entry: unknown): boolean =>
      movesToNamedState(entry),
    );
  }
  const target: unknown = action['next'];
  return (
    action['switchTo'] !== undefined ||
    (typeof target === 'string' && !STACK_TARGET_PATTERN.test(target))
  );
}

/**
 * Determines whether an action, or any branch of it, re-reads what it matched (`@rematch`), which
 * consumes nothing.
 * @param action The action.
 * @returns Returns true when it can.
 */
function rematches(action: unknown): boolean {
  if (action === '@rematch') {
    return true;
  }
  if (Array.isArray(action)) {
    return action.some(rematches);
  }
  if (!isObject(action)) {
    return false;
  }
  return isObject(action['cases'])
    ? Object.values(action['cases']).some(rematches)
    : action['token'] === '@rematch';
}

/**
 * Gets the furthest an action, or any branch of it, steps back with `goBack`.
 * @param action The action.
 * @returns Returns the distance, or zero when it never steps back.
 */
function goesBack(action: unknown): number {
  if (Array.isArray(action)) {
    return Math.max(0, ...action.map(goesBack));
  }
  if (!isObject(action)) {
    return 0;
  }
  if (isObject(action['cases'])) {
    return Math.max(0, ...Object.values(action['cases']).map(goesBack));
  }
  const back: unknown = action['goBack'];
  return typeof back === 'number' ? back : 0;
}

/**
 * Refuses a rule that can match without consuming input and then move to a named state. Monarch keeps
 * going while the state changes, so two such rules sending each other back and forth loop for ever on
 * the interface's thread.
 * @param body The rule's pattern as Monarch compiles it, or undefined when it was refused.
 * @param action The rule's action.
 * @param next The rule's own third element, when it has one.
 * @param context The grammar.
 * @param path The rule's path, for failures.
 */
function checkProgress(
  body: string | undefined,
  action: unknown,
  next: unknown,
  context: GrammarContext,
  path: string,
): void {
  if (body === undefined) {
    return;
  }
  // Monarch judges progress by what was matched, not by where the line has got to, so stepping back
  // as far as the match reached loops on the same text for ever.
  const back: number = goesBack(action);
  if (back > 0 && back >= minimumLength(body, context.flags)) {
    context.errors.add(
      path,
      'goes back as far as its pattern can match, or further, which can loop for ever',
    );
  }
  if (
    (canMatchEmpty(body, context.flags) || rematches(action)) &&
    movesToNamedState(action, next)
  ) {
    context.errors.add(
      path,
      'can match without consuming input and then moves to another state, which can loop for ever',
    );
  }
}

/**
 * Checks an action: a token name, a group of actions (one per match group), an object with a token
 * and where to go next, or a set of cases.
 * @param action The action.
 * @param context The grammar.
 * @param path The action's path, for failures.
 * @param depth How deeply it is nested.
 */
function checkAction(action: unknown, context: GrammarContext, path: string, depth: number): void {
  if (depth > MAX_ACTION_DEPTH) {
    context.errors.add(path, `nests actions more than ${MAX_ACTION_DEPTH} deep`);
    return;
  }
  if (typeof action === 'string') {
    if (action.length > MAX_STRING_LENGTH) {
      context.errors.add(path, `is longer than ${MAX_STRING_LENGTH} characters`);
    }
    return;
  }
  if (Array.isArray(action)) {
    action.forEach((entry: unknown, index: number): void =>
      checkAction(entry, context, `${path}[${index}]`, depth + 1),
    );
    return;
  }
  if (!isObject(action)) {
    context.errors.add(path, 'must be a token name, a list of actions, or an object');
    return;
  }
  if ('cases' in action && !('token' in action)) {
    for (const key of Object.keys(action)) {
      if (key !== 'cases') {
        context.errors.add(`${path}.${key}`, 'is not a field a set of cases may have');
      }
    }
    const cases: unknown = action['cases'];
    if (!isObject(cases)) {
      context.errors.add(`${path}.cases`, 'must be an object of guards and actions');
      return;
    }
    for (const [guard, value] of Object.entries(cases)) {
      const casePath: string = `${path}.cases[${JSON.stringify(guard)}]`;
      checkGuard(guard, context, casePath);
      checkAction(value, context, casePath, depth + 1);
    }
    return;
  }
  for (const key of Object.keys(action)) {
    if (!ACTION_FIELDS.has(key)) {
      context.errors.add(`${path}.${key}`, 'is not a field an action may have');
    }
  }
  const token: unknown = action['token'];
  if (typeof token !== 'string' || token.length > MAX_STRING_LENGTH) {
    context.errors.add(`${path}.token`, 'must be a token name');
  }
  if (action['next'] !== undefined) {
    checkTarget(action['next'], context, `${path}.next`, true);
  }
  if (action['switchTo'] !== undefined) {
    checkTarget(action['switchTo'], context, `${path}.switchTo`, false);
  }
  const goBack: unknown = action['goBack'];
  if (
    goBack !== undefined &&
    (typeof goBack !== 'number' || !Number.isInteger(goBack) || goBack < 0)
  ) {
    context.errors.add(`${path}.goBack`, 'must be a whole number, not negative');
  }
  const bracket: unknown = action['bracket'];
  if (bracket !== undefined && bracket !== '@open' && bracket !== '@close') {
    context.errors.add(`${path}.bracket`, "must be '@open' or '@close'");
  }
  const nextEmbedded: unknown = action['nextEmbedded'];
  if (
    nextEmbedded !== undefined &&
    (typeof nextEmbedded !== 'string' || nextEmbedded.length > MAX_STRING_LENGTH)
  ) {
    context.errors.add(`${path}.nextEmbedded`, 'must be a string');
  }
}

/**
 * Checks one rule: `{ include: '@state' }`, `[pattern, action]`, `[pattern, action, next]`, or
 * `{ regex, action }`.
 * @param rule The rule.
 * @param context The grammar.
 * @param path The rule's path, for failures.
 */
function checkRule(rule: unknown, context: GrammarContext, path: string): void {
  if (Array.isArray(rule)) {
    if (rule.length < 1 || rule.length > 3) {
      context.errors.add(path, 'must be [pattern], [pattern, action] or [pattern, action, next]');
      return;
    }
    const parts: readonly unknown[] = rule;
    const [pattern, action, next]: readonly unknown[] = parts;
    let body: string | undefined;
    if (typeof pattern !== 'string') {
      context.errors.add(`${path}[0]`, 'must be a pattern written as a string');
    } else {
      body = checkPattern(pattern, context, `${path}[0]`, false);
    }
    if (rule.length >= 2) {
      checkAction(action, context, `${path}[1]`, 0);
    }
    if (rule.length === 3) {
      if (typeof action !== 'string' && !isObject(action)) {
        context.errors.add(
          `${path}[2]`,
          'can only follow an action that is a token name or object',
        );
      }
      checkTarget(next, context, `${path}[2]`, true);
    }
    checkProgress(body, action, rule.length === 3 ? next : undefined, context, path);
    return;
  }
  if (!isObject(rule)) {
    context.errors.add(path, 'must be a rule array or an object');
    return;
  }
  if ('include' in rule) {
    const include: unknown = rule['include'];
    for (const key of Object.keys(rule)) {
      if (key !== 'include') {
        context.errors.add(`${path}.${key}`, 'is not a field an include may have');
      }
    }
    if (typeof include !== 'string') {
      context.errors.add(`${path}.include`, 'must name a state');
      return;
    }
    const state: string = include.startsWith('@') ? include.slice(1) : include;
    if (!context.states.has(state)) {
      context.errors.add(
        `${path}.include`,
        `names the state '${state}', which the grammar does not define`,
      );
    }
    return;
  }
  for (const key of Object.keys(rule)) {
    if (key !== 'regex' && key !== 'action') {
      context.errors.add(`${path}.${key}`, 'is not a field a rule may have');
    }
  }
  const pattern: unknown = rule['regex'];
  let body: string | undefined;
  if (typeof pattern !== 'string') {
    context.errors.add(`${path}.regex`, 'must be a pattern written as a string');
  } else {
    body = checkPattern(pattern, context, `${path}.regex`, false);
  }
  checkAction(rule['action'], context, `${path}.action`, 0);
  checkProgress(body, rule['action'], undefined, context, path);
}

/**
 * Names the state a rule includes, or undefined when it is not an include of a string.
 * @param rule The rule.
 * @returns Returns the included state's name.
 */
function includedState(rule: unknown): string | undefined {
  if (!isObject(rule) || typeof rule['include'] !== 'string') {
    return undefined;
  }
  const include: string = rule['include'];
  return include.startsWith('@') ? include.slice(1) : include;
}

/**
 * Counts the rules a tokenizer compiles to, with every `include` expanded as Monarch expands it, and
 * refuses includes that lead back to themselves, which Monarch would follow without end.
 * @param tokenizer The tokenizer's states.
 * @param errors The failure collector.
 */
function checkIncludes(tokenizer: Readonly<Record<string, unknown>>, errors: GrammarErrors): void {
  const counted: Map<string, number> = new Map<string, number>();
  const visiting: Set<string> = new Set<string>();
  let cyclic: boolean = false;
  // Capped as it goes, so an exponential expansion is noticed without ever being built.
  const count: (state: string) => number = (state: string): number => {
    const known: number | undefined = counted.get(state);
    if (known !== undefined) {
      return known;
    }
    if (visiting.has(state)) {
      if (!cyclic) {
        errors.add(`tokenizer.${state}`, 'is included, directly or not, by itself');
      }
      cyclic = true;
      return 0;
    }
    visiting.add(state);
    const rules: unknown = tokenizer[state];
    let total: number = 0;
    for (const rule of Array.isArray(rules) ? rules : []) {
      const included: string | undefined = includedState(rule);
      total += included === undefined || !(included in tokenizer) ? 1 : count(included);
      if (total > MAX_RULES) {
        total = MAX_RULES + 1;
        break;
      }
    }
    visiting.delete(state);
    counted.set(state, total);
    return total;
  };
  let total: number = 0;
  for (const state of Object.keys(tokenizer)) {
    total += count(state);
    if (cyclic) {
      return;
    }
    if (total > MAX_RULES) {
      errors.add(
        'tokenizer',
        `compiles to more than ${MAX_RULES} rules once its includes are expanded`,
      );
      return;
    }
  }
}

/**
 * Checks the grammar's own fields and attributes.
 * @param source The grammar.
 * @param errors The failure collector.
 */
function checkFields(source: Readonly<Record<string, unknown>>, errors: GrammarErrors): void {
  for (const [key, value] of Object.entries(source)) {
    if (key === 'tokenizer' || key === 'brackets') {
      continue;
    }
    const expected: 'boolean' | 'string' | undefined = KNOWN_FIELDS[key];
    if (expected !== undefined) {
      if (typeof value !== expected) {
        errors.add(key, `must be a ${expected}`);
      }
      continue;
    }
    if (!/^\w+$/.test(key)) {
      errors.add(key, 'is not a field Monarch knows, nor an attribute name (letters, digits, _)');
      continue;
    }
    if (typeof value === 'string') {
      if (value.length > MAX_PATTERN_LENGTH) {
        errors.add(key, `is longer than ${MAX_PATTERN_LENGTH} characters`);
      }
      continue;
    }
    if (
      !Array.isArray(value) ||
      !value.every(
        (entry: unknown): boolean => typeof entry === 'string' && entry.length <= MAX_STRING_LENGTH,
      )
    ) {
      errors.add(
        key,
        'is not a field Monarch knows, so must be an attribute: a string or a list of strings',
      );
      continue;
    }
    if (value.length > MAX_ATTRIBUTE_ENTRIES) {
      errors.add(key, `holds more than ${MAX_ATTRIBUTE_ENTRIES} entries`);
    }
  }
  const brackets: unknown = source['brackets'];
  if (brackets !== undefined) {
    if (!Array.isArray(brackets)) {
      errors.add('brackets', 'must be a list of { open, close, token }');
      return;
    }
    brackets.forEach((bracket: unknown, index: number): void => {
      const path: string = `brackets[${index}]`;
      const pair: readonly unknown[] | null = Array.isArray(bracket)
        ? bracket
        : isObject(bracket)
          ? [bracket['open'], bracket['close'], bracket['token']]
          : null;
      if (
        pair?.length !== 3 ||
        !pair.every((part: unknown): boolean => typeof part === 'string' && part.length > 0)
      ) {
        errors.add(path, 'must be { open, close, token }, each a non-empty string');
      } else if (pair[0] === pair[1]) {
        errors.add(path, 'must open and close with different text');
      }
    });
  }
}

/**
 * Validates an untrusted value as a Monarch grammar a plugin contributes.
 *
 * Refuses rather than repairs, and reports every reason at once. A grammar that passes is one Monaco's
 * compiler accepts without throwing: every pattern compiles, every `@attribute` it refers to exists
 * and is the right kind, and every state an `include`, `next` or `switchTo` names exists.
 * @param value The parsed JSON.
 * @returns Returns the grammar, or the reasons it was refused.
 */
export function parseMonarchGrammar(value: unknown): GrammarResult {
  const errors: GrammarErrors = new GrammarErrors();
  if (!isObject(value)) {
    errors.add('grammar', 'must be an object');
    return { grammar: null, errors: errors.items };
  }
  const tokenizer: unknown = value['tokenizer'];
  if (!isObject(tokenizer) || Object.keys(tokenizer).length === 0) {
    errors.add('tokenizer', 'must be an object of states, with at least one');
    return { grammar: null, errors: errors.items };
  }
  const states: ReadonlySet<string> = new Set<string>(Object.keys(tokenizer));
  if (states.size > MAX_STATES) {
    errors.add('tokenizer', `has more than ${MAX_STATES} states`);
    return { grammar: null, errors: errors.items };
  }
  checkFields(value, errors);
  const start: unknown = value['start'];
  if (typeof start === 'string' && !states.has(start)) {
    errors.add('start', `names the state '${start}', which the grammar does not define`);
  }
  const context: GrammarContext = {
    source: value,
    states,
    flags: `${value['ignoreCase'] === true ? 'i' : ''}${value['unicode'] === true ? 'u' : ''}`,
    errors,
  };
  let written: number = 0;
  for (const [state, rules] of Object.entries(tokenizer)) {
    const path: string = `tokenizer.${state}`;
    if (!STATE_NAME_PATTERN.test(state)) {
      errors.add(
        path,
        'is not a state name: letters, digits, _, . and -, not starting with a digit',
      );
      continue;
    }
    if (!Array.isArray(rules)) {
      errors.add(path, 'must be a list of rules');
      continue;
    }
    written += rules.length;
    if (written > MAX_RULES) {
      errors.add(path, `takes the grammar past ${MAX_RULES} rules`);
      break;
    }
    rules.forEach((rule: unknown, index: number): void =>
      checkRule(rule, context, `${path}[${index}]`),
    );
  }
  if (errors.items.length === 0) {
    checkIncludes(tokenizer, errors);
  }
  return errors.items.length > 0
    ? { grammar: null, errors: errors.items }
    : // Checked above to be JSON of the shape Monarch reads, so it is the grammar as written.
      { grammar: value as MonarchGrammar, errors: [] };
}
