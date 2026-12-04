import type * as MonacoApi from 'monaco-editor';

/**
 * A token the interpreter emitted: the text it covers and its token name (without the postfix).
 */
export interface MonarchToken {
  readonly text: string;
  readonly token: string;
}

/**
 * The shape of an action object in a grammar, as far as the interpreter follows it.
 */
interface MonarchAction {
  readonly token: string;
  readonly next?: string;
  readonly switchTo?: string;
}

/**
 * A rule compiled for the interpreter: its anchored expression, the token for each group (one entry
 * when the rule names a single token), and where a match moves the state.
 */
export interface CompiledMonarchRule {
  readonly regex: RegExp;
  readonly tokens: readonly string[];
  readonly next: string | undefined;
  readonly switchTo: string | undefined;
}

/**
 * Substitutes a grammar's `@attribute` references in a rule's source, as Monarch does.
 * @param grammar The grammar.
 * @param source The rule's source.
 * @returns Returns the substituted source.
 */
function substitute(grammar: MonacoApi.languages.IMonarchLanguage, source: string): string {
  return source.replace(/@(\w+)/g, (match: string, attribute: string): string => {
    const value: unknown = (grammar as unknown as Record<string, unknown>)[attribute];
    // Monarch leaves a reference to nothing as it is, which a Less variable such as `@(` relies on.
    return typeof value === 'string' ? value : match;
  });
}

/**
 * Reads an action, whether a bare token name or an object.
 * @param action The action.
 * @returns Returns the action as an object.
 */
function actionOf(action: string | MonarchAction): MonarchAction {
  return typeof action === 'string' ? { token: action } : action;
}

/**
 * Compiles a state's rules, expanding its includes, the way Monarch does.
 * @param grammar The grammar.
 * @param state The state name.
 * @returns Returns the state's rules in order.
 */
export function compileMonarchState(
  grammar: MonacoApi.languages.IMonarchLanguage,
  state: string,
): CompiledMonarchRule[] {
  const rules: unknown[] | undefined = (grammar.tokenizer as Record<string, unknown[]>)[state];
  if (rules === undefined) {
    throw new Error(`The grammar has no state '${state}'`);
  }
  return rules.flatMap((rule: unknown): CompiledMonarchRule[] => {
    if (!Array.isArray(rule)) {
      return compileMonarchState(grammar, (rule as { include: string }).include.slice(1));
    }
    const [pattern, action, next] = rule as [
      string | RegExp,
      string | MonarchAction | readonly (string | MonarchAction)[],
      string | undefined,
    ];
    const source: string = typeof pattern === 'string' ? pattern : pattern.source;
    const regex: RegExp = new RegExp(`^(?:${substitute(grammar, source)})`);
    const actions: readonly MonarchAction[] = Array.isArray(action)
      ? action.map(actionOf)
      : [actionOf(action as string | MonarchAction)];
    const moving: MonarchAction | undefined = actions.find(
      (candidate: MonarchAction): boolean =>
        candidate.next !== undefined || candidate.switchTo !== undefined,
    );
    return [
      {
        regex,
        tokens: actions.map((candidate: MonarchAction): string => candidate.token),
        next: next ?? moving?.next,
        switchTo: moving?.switchTo,
      },
    ];
  });
}

/**
 * Tokenizes lines against a grammar with a minimal Monarch interpreter: at each position the first
 * rule of the current state that matches wins, and a character nothing matches takes the default
 * token. Enough of Monarch for the CSS family's grammars: tokens, a token per group, `next` (including
 * `@pop` and `@popall`), `switchTo` and `include`; an embedded language is not entered.
 * @param grammar The grammar.
 * @param lines The source lines.
 * @returns Returns the tokens, across every line.
 */
export function monarchTokenize(
  grammar: MonacoApi.languages.IMonarchLanguage,
  ...lines: string[]
): MonarchToken[] {
  const tokens: MonarchToken[] = [];
  const stack: string[] = ['root'];
  const compiled: Map<string, CompiledMonarchRule[]> = new Map<string, CompiledMonarchRule[]>();
  for (const line of lines) {
    let position: number = 0;
    while (position < line.length) {
      const rest: string = line.slice(position);
      const state: string = stack[stack.length - 1];
      if (!compiled.has(state)) {
        compiled.set(state, compileMonarchState(grammar, state));
      }
      let rule: CompiledMonarchRule | undefined;
      let found: RegExpExecArray | null = null;
      for (const candidate of compiled.get(state) ?? []) {
        found = candidate.regex.exec(rest);
        if (found !== null) {
          rule = candidate;
          break;
        }
      }
      if (rule === undefined || found === null) {
        position++;
        continue;
      }
      const groups: RegExpExecArray = found;
      const text: string = groups[0];
      if (text === '' && rule.next === undefined && rule.switchTo === undefined) {
        throw new Error(`No progress in state '${state}' at '${rest}'`);
      }
      if (rule.tokens.length === 1) {
        if (text !== '') {
          tokens.push({ text, token: rule.tokens[0] });
        }
      } else {
        rule.tokens.forEach((token: string, index: number): void => {
          const group: string = groups[index + 1] ?? '';
          if (group !== '') {
            tokens.push({ text: group, token });
          }
        });
      }
      if (rule.switchTo !== undefined) {
        stack[stack.length - 1] = rule.switchTo.slice(1);
      } else if (rule.next === '@popall') {
        stack.splice(1);
      } else if (rule.next === '@pop') {
        if (stack.length > 1) {
          stack.pop();
        }
      } else if (rule.next !== undefined) {
        stack.push(rule.next.slice(1));
      }
      position += text.length;
    }
  }
  return tokens;
}

/**
 * Gets the token name the first token with the given text was given.
 * @param tokens The tokens.
 * @param text The token text.
 * @returns Returns the token name, or undefined when no token has that text.
 */
export function monarchTokenOf(tokens: readonly MonarchToken[], text: string): string | undefined {
  return tokens.find((token: MonarchToken): boolean => token.text === text)?.token;
}
