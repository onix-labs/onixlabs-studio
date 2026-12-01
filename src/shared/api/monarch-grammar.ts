// A Monarch grammar a plugin contributes (#765), validated as pure data. Keep this module
// platform-neutral (no Node or DOM dependencies): the main process validates a grammar as it reads it
// from an installed payload, and the renderer registers what passed with Monaco.
//
// A grammar is JSON. Every regular expression is written as a string, as Monaco's Monarch accepts
// them, so nothing in a grammar is code and nothing needs rebuilding in another window's realm: each
// Monaco instance compiles the strings with its own `RegExp`. The validator refuses rather than
// repairs, and reports every problem at once, as the manifest's does. What it checks is what Monaco's
// own compiler would throw on, so a grammar that passes registers without error, plus the limits a
// grammar run on the UI thread needs: bounded sizes, and no pattern of the nested-quantifier shape
// that backtracks catastrophically.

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
 * The most rules a grammar may hold across all its states.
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
  'log',
]);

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
  let failed: boolean = false;
  for (let round: number = 0; round < 5; round++) {
    let expanded: boolean = false;
    text = text.replace(/@(\w+)/g, (_match: string, attribute: string): string => {
      expanded = true;
      const value: unknown = context.source[attribute];
      if (typeof value !== 'string') {
        context.errors.add(
          path,
          value === undefined
            ? `refers to '@${attribute}', which the grammar does not define`
            : `refers to '@${attribute}', which must be a string to be used in a pattern`,
        );
        failed = true;
        return '';
      }
      return value.length === 0 ? '' : `(?:${value})`;
    });
    if (!expanded || failed) {
      break;
    }
  }
  return failed ? null : text.replace(/\uE000/g, '@');
}

/**
 * Finds the end of a character class that opens at `start`, skipping escapes.
 * @param pattern The pattern.
 * @param start The index of the `[`.
 * @returns Returns the index of the closing `]`, or the pattern's length when it never closes.
 */
function classEnd(pattern: string, start: number): number {
  let index: number = start + 1;
  if (pattern[index] === '^') {
    index++;
  }
  // A `]` first in the class is a literal.
  if (pattern[index] === ']') {
    index++;
  }
  while (index < pattern.length && pattern[index] !== ']') {
    index += pattern[index] === '\\' ? 2 : 1;
  }
  return index;
}

/**
 * Reads the quantifier at an index, if there is one.
 * @param pattern The pattern.
 * @param index The index just after an atom.
 * @returns Returns how far the quantifier runs and whether it is unbounded (`*`, `+`, `{n,}`), or
 * null when no quantifier follows.
 */
function quantifierAt(
  pattern: string,
  index: number,
): { readonly length: number; readonly unbounded: boolean } | null {
  const character: string | undefined = pattern[index];
  let length: number;
  let unbounded: boolean;
  if (character === '*' || character === '+') {
    length = 1;
    unbounded = true;
  } else if (character === '?') {
    length = 1;
    unbounded = false;
  } else if (character === '{') {
    const braces: RegExpExecArray | null = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(index));
    if (braces === null) {
      return null;
    }
    length = braces[0].length;
    unbounded = braces[2] !== undefined && braces[3] === '';
  } else {
    return null;
  }
  // A lazy or possessive marker belongs to the quantifier.
  if (pattern[index + length] === '?') {
    length++;
  }
  return { length, unbounded };
}

/**
 * What the shape check knows about one open group of a pattern.
 */
interface GroupShape {
  /**
   * Gets or sets whether the group's contents repeat without bound somewhere.
   */
  repeats: boolean;

  /**
   * Gets or sets whether every alternative finished so far holds a fixed atom: one that must match
   * exactly once, such as the `.` in `(\w+\.)`.
   */
  branchesFixed: boolean;

  /**
   * Gets or sets whether the alternative being read holds a fixed atom.
   */
  branchFixed: boolean;

  /**
   * Gets whether the group is a lookaround, which matches no text of its own.
   */
  readonly lookaround: boolean;
}

/**
 * Determines whether a pattern repeats, without bound, a group that itself repeats without bound and
 * has nothing fixed to separate one repetition from the next, and then asks for more — `(a+)+$`,
 * `(\w+\s*)*;` — the shape that backtracks exponentially on a line that almost matches. Monarch
 * tokenizes on the UI thread, so one such pattern can freeze the editor on a single long line.
 *
 * Two nestings are allowed. One whose every alternative holds a fixed atom (`(\s*\.\s*\w+)*`,
 * `(?:(?:public|private)\s+)*`), because the atom marks where each repetition ends. And one that ends
 * the pattern: Monarch matches from where the line has got to and keeps the first match it finds, so
 * with nothing after it to fail, the greedy first attempt is the match — core's SCSS grammar reads a
 * selector that way. This is a shape check rather than a proof: it catches the textbook cases and the
 * plainly ambiguous ones, which is what a guard on the UI thread needs.
 * @param pattern The substituted pattern.
 * @returns Returns true when the pattern nests unbounded repetition that can backtrack exponentially.
 */
export function nestsUnboundedRepetition(pattern: string): boolean {
  const groups: GroupShape[] = [
    { repeats: false, branchesFixed: true, branchFixed: false, lookaround: false },
  ];
  let index: number = 0;
  while (index < pattern.length) {
    const character: string = pattern[index];
    const group: GroupShape = groups[groups.length - 1];
    let next: number = index + 1;
    let closed: GroupShape | null = null;
    let zeroWidth: boolean = false;
    if (character === '\\') {
      next = index + 2;
      zeroWidth = pattern[index + 1] === 'b' || pattern[index + 1] === 'B';
    } else if (character === '[') {
      next = classEnd(pattern, index) + 1;
    } else if (character === '(') {
      // A group's own prefix — `?:`, `?=`, `?!`, `?<=`, `?<!`, `?<name>` — is not a quantifier.
      const prefix: RegExpExecArray | null = /^\?(?::|=|!|<=|<!|<[A-Za-z_$][\w$]*>)/.exec(
        pattern.slice(index + 1),
      );
      groups.push({
        repeats: false,
        branchesFixed: true,
        branchFixed: false,
        lookaround: prefix !== null && /^\?(=|!|<=|<!)$/.test(prefix[0]),
      });
      index += 1 + (prefix === null ? 0 : prefix[0].length);
      continue;
    } else if (character === '|') {
      group.branchesFixed &&= group.branchFixed;
      group.branchFixed = false;
      index++;
      continue;
    } else if (character === ')') {
      closed = groups.length > 1 ? (groups.pop() ?? null) : null;
    } else {
      zeroWidth = character === '^' || character === '$';
    }
    const quantifier: { readonly length: number; readonly unbounded: boolean } | null =
      quantifierAt(pattern, next);
    const after: number = next + (quantifier?.length ?? 0);
    const parent: GroupShape = groups[groups.length - 1];
    if (closed !== null) {
      const delimited: boolean = closed.branchesFixed && closed.branchFixed;
      if (
        quantifier?.unbounded === true &&
        closed.repeats &&
        !delimited &&
        !/^\)*$/.test(pattern.slice(after))
      ) {
        return true;
      }
      parent.repeats ||= closed.repeats || quantifier?.unbounded === true;
      parent.branchFixed ||= quantifier === null && delimited && !closed.lookaround;
    } else {
      parent.repeats ||= quantifier?.unbounded === true;
      parent.branchFixed ||= quantifier === null && !zeroWidth;
    }
    index = after;
  }
  return false;
}

/**
 * Checks one pattern: its references resolve, it compiles as Monarch compiles it, and it is neither
 * oversized nor of the catastrophically backtracking shape.
 * @param pattern The pattern as written.
 * @param context The grammar.
 * @param path The pattern's path, for failures.
 * @param anchored Whether Monarch anchors it to the whole of what it tests (a case's `~` guard).
 */
function checkPattern(
  pattern: string,
  context: GrammarContext,
  path: string,
  anchored: boolean,
): void {
  const substituted: string | null = substitute(pattern, context, path);
  if (substituted === null) {
    return;
  }
  if (substituted.length > MAX_PATTERN_LENGTH) {
    context.errors.add(path, `is longer than ${MAX_PATTERN_LENGTH} characters`);
    return;
  }
  // A `$S2` reference names part of the current state, filled in as the line is tokenized; any word
  // stands in for it here.
  const concrete: string = substituted.replace(/\$[sS]\d\d?/g, 'x');
  const body: string = concrete.startsWith('^') && !anchored ? concrete.slice(1) : concrete;
  try {
    new RegExp(anchored ? `^${body}$` : `^(?:${body})`, context.flags);
  } catch (error: unknown) {
    context.errors.add(
      path,
      `is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  if (nestsUnboundedRepetition(body)) {
    context.errors.add(
      path,
      'repeats a group that itself repeats without bound, which can freeze the editor',
    );
  }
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
  if ((op === '~' || op === '!~') && !/^(\w|\|)*$/.test(operand) && !operand.includes('$')) {
    checkPattern(operand, context, path, true);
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
  if (goBack !== undefined && (typeof goBack !== 'number' || !Number.isInteger(goBack))) {
    context.errors.add(`${path}.goBack`, 'must be a whole number');
  }
  const bracket: unknown = action['bracket'];
  if (bracket !== undefined && bracket !== '@open' && bracket !== '@close') {
    context.errors.add(`${path}.bracket`, "must be '@open' or '@close'");
  }
  for (const key of ['nextEmbedded', 'log']) {
    const value: unknown = action[key];
    if (value !== undefined && (typeof value !== 'string' || value.length > MAX_STRING_LENGTH)) {
      context.errors.add(`${path}.${key}`, 'must be a string');
    }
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
    if (typeof pattern !== 'string') {
      context.errors.add(`${path}[0]`, 'must be a pattern written as a string');
    } else {
      checkPattern(pattern, context, `${path}[0]`, false);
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
  if (typeof pattern !== 'string') {
    context.errors.add(`${path}.regex`, 'must be a pattern written as a string');
  } else {
    checkPattern(pattern, context, `${path}.regex`, false);
  }
  checkAction(rule['action'], context, `${path}.action`, 0);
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
  let count: number = 0;
  for (const [state, rules] of Object.entries(tokenizer)) {
    const path: string = `tokenizer.${state}`;
    if (!Array.isArray(rules)) {
      errors.add(path, 'must be a list of rules');
      continue;
    }
    count += rules.length;
    if (count > MAX_RULES) {
      errors.add(path, `takes the grammar past ${MAX_RULES} rules`);
      break;
    }
    rules.forEach((rule: unknown, index: number): void =>
      checkRule(rule, context, `${path}[${index}]`),
    );
  }
  return errors.items.length > 0
    ? { grammar: null, errors: errors.items }
    : // Checked above to be JSON of the shape Monarch reads, so it is the grammar as written.
      { grammar: value as MonarchGrammar, errors: [] };
}
