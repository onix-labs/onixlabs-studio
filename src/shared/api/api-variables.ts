import type { ApiEnvironment } from './api-client-types';

/**
 * The API Explorer's variable resolver: what `{{name}}` in a request means, where its value comes
 * from, and the text once it is substituted.
 *
 * It is pure and knows nothing of Angular, the workspace or the file. A caller gathers the scopes a
 * request can see into {@link ApiVariableSources} — highest precedence first — and asks this module to
 * look a name up, list a text's references, or substitute them. That keeps the precedence rules in one
 * place that a cURL import, a code generator or another transport can call the same way the send does.
 *
 * The references it understands:
 *
 * - `{{name}}` — a variable from one of the scopes, the first scope that defines it winning.
 * - `{{$guid}}` and the rest of {@link DYNAMIC_VARIABLES} — a fresh value at every occurrence.
 * - `{{?Question}}` — a value asked of the user at send time and never stored.
 * - `{{process.env.NAME}}` — a value from the `.env` file beside the collection.
 *
 * Anything else between braces (a Handlebars `{{#each}}` in a body, say) is not a reference and is
 * left exactly as written.
 */

/**
 * Specifies the scopes a variable can be defined in, from the highest precedence to the lowest.
 */
export type ApiVariableScope =
  'runtime' | 'request' | 'folder' | 'environment' | 'collection' | 'global';

/**
 * Every {@link ApiVariableScope}, highest precedence first: the order a lookup walks them in.
 */
export const API_VARIABLE_SCOPES: readonly ApiVariableScope[] = [
  'runtime',
  'request',
  'folder',
  'environment',
  'collection',
  'global',
];

/**
 * Specifies where a resolved value came from: one of the scopes, or one of the special references.
 */
export type ApiVariableOrigin = ApiVariableScope | 'dynamic' | 'prompt' | 'dotenv';

/**
 * Specifies the kinds of reference a text can hold.
 */
export type ApiReferenceKind = 'variable' | 'dynamic' | 'prompt' | 'dotenv';

/**
 * Defines one variable as a scope holds it.
 */
export interface ApiScopeVariable {
  /**
   * Gets the variable's name, as it is referenced between the braces.
   */
  readonly name: string;

  /**
   * Gets the variable's value, which may itself reference other variables.
   */
  readonly value: string;

  /**
   * Gets a value indicating whether the value is a secret, to be masked wherever it is shown.
   */
  readonly secret?: boolean;

  /**
   * Gets what the caller knows the variable by, handed back with its resolution, or undefined for
   * nothing: the API Explorer names a secret's keychain entry with it, so a send can read the secrets
   * it reaches and no others.
   */
  readonly ref?: string;
}

/**
 * Defines one scope's variables, as a lookup walks them.
 */
export interface ApiVariableLayer {
  /**
   * Gets the scope the variables belong to.
   */
  readonly scope: ApiVariableScope;

  /**
   * Gets the name of what holds them, shown to say where a value came from: an environment's name,
   * a folder's path, a request's name.
   */
  readonly label: string;

  /**
   * Gets the variables. Only the ones in use: a disabled row is left out by the caller.
   */
  readonly variables: readonly ApiScopeVariable[];
}

/**
 * Defines where the dynamic variables take their time and their randomness from, so a test can fix
 * both.
 */
export interface ApiDynamicSource {
  /**
   * Gets the current time.
   * @returns Returns the time.
   */
  now(): Date;

  /**
   * Gets a random number from zero up to but not including one.
   * @returns Returns the number.
   */
  random(): number;

  /**
   * Gets a new random UUID.
   * @returns Returns the UUID.
   */
  uuid(): string;
}

/**
 * Defines everything a lookup can find a value in.
 */
export interface ApiVariableSources {
  /**
   * Gets the scopes, highest precedence first. A scope may appear more than once — a request inside
   * two folders sees both, nearest first, and an environment sees the ones it builds on after itself.
   */
  readonly layers: readonly ApiVariableLayer[];

  /**
   * Gets the values of the `.env` file beside the collection, by name, or undefined when there is no
   * such file or it has not been read. Every one of them is treated as a secret.
   */
  readonly dotenv?: ReadonlyMap<string, string>;

  /**
   * Gets the answers given to `{{?Question}}` prompts for this send, by question.
   */
  readonly prompts?: ReadonlyMap<string, string>;

  /**
   * Gets where dynamic variables take their time and randomness from; the system's when omitted.
   */
  readonly dynamic?: ApiDynamicSource;
}

/**
 * Defines a value a reference resolved to, and where it came from.
 */
export interface ApiResolvedVariable {
  /**
   * Gets the name as it was referenced: a variable's name, `$guid`, `?Question` or
   * `process.env.NAME`.
   */
  readonly name: string;

  /**
   * Gets the value, before any reference inside it is substituted.
   */
  readonly value: string;

  /**
   * Gets where the value came from.
   */
  readonly origin: ApiVariableOrigin;

  /**
   * Gets the name of what holds it, such as an environment's name; empty for the special references.
   */
  readonly label: string;

  /**
   * Gets a value indicating whether the value is a secret, to be masked wherever it is shown.
   */
  readonly secret: boolean;

  /**
   * Gets what the caller knows the variable by ({@link ApiScopeVariable.ref}), or undefined.
   */
  readonly ref?: string;
}

/**
 * Defines one reference found in a text.
 */
export interface ApiVariableReference {
  /**
   * Gets what kind of reference it is.
   */
  readonly kind: ApiReferenceKind;

  /**
   * Gets the name between the braces, trimmed: `token`, `$guid`, `?Your name`, `process.env.KEY`.
   */
  readonly name: string;

  /**
   * Gets the offset of the opening braces in the text.
   */
  readonly start: number;

  /**
   * Gets the offset just past the closing braces.
   */
  readonly end: number;
}

/**
 * Defines a dynamic variable: its name and how a value is made.
 */
export interface ApiDynamicVariable {
  /**
   * Gets the name, with its leading `$`.
   */
  readonly name: string;

  /**
   * Gets what the value is, in a few words, for autocomplete and the documentation.
   */
  readonly description: string;

  /**
   * Makes a value.
   * @param source Where the time and randomness come from.
   * @returns Returns the value.
   */
  readonly generate: (source: ApiDynamicSource) => string;
}

/**
 * Defines how a text is substituted.
 */
export interface ApiSubstituteOptions {
  /**
   * Gets a value indicating whether the text is only being shown, not sent: a secret is masked, and a
   * dynamic or prompt reference is left as written, since a preview that changed on every redraw or
   * asked a question would be no use.
   */
  readonly preview?: boolean;

  /**
   * Gets a value indicating whether a secret's reference is left as written rather than substituted:
   * how a send is kept in History, which is shown, kept across launches and opened as a request that
   * may be saved to a file.
   */
  readonly keepSecrets?: boolean;
}

/**
 * The mask a secret value is shown as.
 */
export const SECRET_MASK: string = '••••••';

/**
 * The prefix a `.env` reference starts with.
 */
export const DOTENV_PREFIX: string = 'process.env.';

/**
 * How deep a value that references a variable that references another is followed before it is left
 * as written: deep enough for any real chain, and an end to one that refers to itself.
 */
const MAX_DEPTH: number = 10;

/**
 * Finds the references in a text: anything but braces between a pair of double braces, trimmed in
 * code. Why not trim in the pattern: a lazy group between two runs of `\s*` backtracks without end on
 * `{{` and thousands of spaces with no closing braces, and the preview runs this on every keystroke.
 */
const REFERENCE: RegExp = /\{\{([^{}]*)\}\}/g;

/**
 * What a plain variable's name may be.
 */
const VARIABLE_NAME: RegExp = /^[\w.-]+$/;

/**
 * What a `.env` name may be, as a shell would accept it.
 */
const DOTENV_NAME: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The characters `$randomAlphaNumeric` picks from.
 */
const ALPHANUMERIC: string = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * The time and randomness the dynamic variables use unless told otherwise.
 */
const SYSTEM_DYNAMIC_SOURCE: ApiDynamicSource = {
  now: (): Date => new Date(),
  random: (): number => Math.random(),
  uuid: (): string => crypto.randomUUID(),
};

/**
 * Picks a whole number from a range.
 * @param source Where the randomness comes from.
 * @param low The smallest it may be.
 * @param high The largest it may be.
 * @returns Returns the number.
 */
function randomWhole(source: ApiDynamicSource, low: number, high: number): number {
  return low + Math.floor(source.random() * (high - low + 1));
}

/**
 * The dynamic variables, each making a fresh value wherever it appears — two `{{$guid}}` in one
 * request are two different identifiers.
 */
export const DYNAMIC_VARIABLES: readonly ApiDynamicVariable[] = [
  {
    name: '$guid',
    description: 'A new random UUID',
    generate: (source: ApiDynamicSource): string => source.uuid(),
  },
  {
    name: '$randomUUID',
    description: 'A new random UUID (the same as $guid)',
    generate: (source: ApiDynamicSource): string => source.uuid(),
  },
  {
    name: '$timestamp',
    description: 'The time now, in whole seconds since 1970',
    generate: (source: ApiDynamicSource): string =>
      String(Math.floor(source.now().getTime() / 1000)),
  },
  {
    name: '$timestampMs',
    description: 'The time now, in milliseconds since 1970',
    generate: (source: ApiDynamicSource): string => String(source.now().getTime()),
  },
  {
    name: '$isoTimestamp',
    description: 'The time now, as an ISO 8601 date and time in UTC',
    generate: (source: ApiDynamicSource): string => source.now().toISOString(),
  },
  {
    name: '$randomInt',
    description: 'A whole number from 0 to 1000',
    generate: (source: ApiDynamicSource): string => String(randomWhole(source, 0, 1000)),
  },
  {
    name: '$randomBoolean',
    description: 'true or false',
    generate: (source: ApiDynamicSource): string => String(source.random() < 0.5),
  },
  {
    name: '$randomAlphaNumeric',
    description: 'One random letter or digit',
    generate: (source: ApiDynamicSource): string =>
      ALPHANUMERIC[randomWhole(source, 0, ALPHANUMERIC.length - 1)],
  },
];

/**
 * Classifies the text between a pair of braces.
 * @param inner The text between the braces, trimmed.
 * @returns Returns the kind of reference, or undefined when it is not one.
 */
function referenceKind(inner: string): ApiReferenceKind | undefined {
  if (inner.startsWith('$')) {
    return VARIABLE_NAME.test(inner.slice(1)) ? 'dynamic' : undefined;
  }
  if (inner.startsWith('?')) {
    return inner.slice(1).trim() === '' ? undefined : 'prompt';
  }
  if (inner.startsWith(DOTENV_PREFIX)) {
    return DOTENV_NAME.test(inner.slice(DOTENV_PREFIX.length)) ? 'dotenv' : undefined;
  }
  return VARIABLE_NAME.test(inner) ? 'variable' : undefined;
}

/**
 * Finds the references in a text, in the order they appear.
 * @param text The text.
 * @returns Returns the references.
 */
export function referencesIn(text: string): readonly ApiVariableReference[] {
  const found: ApiVariableReference[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const name: string = match[1].trim();
    const kind: ApiReferenceKind | undefined = name === '' ? undefined : referenceKind(name);
    if (kind !== undefined) {
      found.push({ kind, name, start: match.index, end: match.index + match[0].length });
    }
  }
  return found;
}

/**
 * Gets the question a prompt reference asks.
 * @param name The reference's name, with its leading `?`.
 * @returns Returns the question.
 */
export function promptQuestion(name: string): string {
  return name.slice(1).trim();
}

/**
 * Finds a dynamic variable by name.
 * @param name The name, with its leading `$`.
 * @returns Returns the variable, or undefined when there is none of that name.
 */
export function dynamicVariable(name: string): ApiDynamicVariable | undefined {
  return DYNAMIC_VARIABLES.find((variable: ApiDynamicVariable): boolean => variable.name === name);
}

/**
 * Looks a plain variable up through the scopes, the first that defines it winning.
 * @param sources The scopes.
 * @param name The variable's name.
 * @returns Returns the value and where it came from, or undefined when no scope defines it.
 */
export function lookupVariable(
  sources: ApiVariableSources,
  name: string,
): ApiResolvedVariable | undefined {
  for (const layer of sources.layers) {
    const variable: ApiScopeVariable | undefined = layer.variables.find(
      (candidate: ApiScopeVariable): boolean => candidate.name === name,
    );
    if (variable !== undefined) {
      return {
        name,
        value: variable.value,
        origin: layer.scope,
        label: layer.label,
        secret: variable.secret === true,
        ...(variable.ref === undefined ? {} : { ref: variable.ref }),
      };
    }
  }
  return undefined;
}

/**
 * Resolves one reference to its value. A dynamic variable makes a fresh value each time it is asked.
 * @param sources The scopes and special values.
 * @param reference The reference.
 * @returns Returns the value and where it came from, or undefined when it has none: an undefined
 * variable, an unknown dynamic variable, an unanswered prompt or a name the `.env` file lacks.
 */
export function resolveReference(
  sources: ApiVariableSources,
  reference: ApiVariableReference,
): ApiResolvedVariable | undefined {
  switch (reference.kind) {
    case 'variable':
      return lookupVariable(sources, reference.name);
    case 'dynamic': {
      const dynamic: ApiDynamicVariable | undefined = dynamicVariable(reference.name);
      return dynamic === undefined
        ? undefined
        : special(
            reference.name,
            'dynamic',
            dynamic.generate(sources.dynamic ?? SYSTEM_DYNAMIC_SOURCE),
          );
    }
    case 'prompt': {
      const answer: string | undefined = sources.prompts?.get(promptQuestion(reference.name));
      return answer === undefined ? undefined : special(reference.name, 'prompt', answer);
    }
    case 'dotenv': {
      const value: string | undefined = sources.dotenv?.get(
        reference.name.slice(DOTENV_PREFIX.length),
      );
      return value === undefined ? undefined : special(reference.name, 'dotenv', value);
    }
  }
}

/**
 * Builds the resolution of a special reference, which no scope holds. Only a `.env` value is a secret:
 * a dynamic value is made up on the spot, and a prompt's answer was just typed by the user.
 * @param name The reference's name.
 * @param origin Which kind of special reference it is.
 * @param value Its value.
 * @returns Returns the resolution.
 */
function special(
  name: string,
  origin: 'dynamic' | 'prompt' | 'dotenv',
  value: string,
): ApiResolvedVariable {
  return { name, value, origin, label: '', secret: origin === 'dotenv' };
}

/**
 * Substitutes every reference in a text that has a value. A reference with none is left exactly as
 * written, so a missing value shows up as the literal `{{token}}` in the URL bar and the response
 * rather than silently sending something malformed. A value that itself holds references has them
 * substituted too, to a depth that stops a variable that refers to itself.
 * @param text The text.
 * @param sources The scopes and special values.
 * @param options How the text is substituted.
 * @returns Returns the substituted text.
 */
export function substituteVariables(
  text: string,
  sources: ApiVariableSources,
  options: ApiSubstituteOptions = {},
): string {
  return substituteAt(text, sources, options, 0);
}

/**
 * Substitutes a text at some depth of nesting.
 * @param text The text.
 * @param sources The scopes and special values.
 * @param options How the text is substituted.
 * @param depth How many values deep this text is.
 * @returns Returns the substituted text.
 */
function substituteAt(
  text: string,
  sources: ApiVariableSources,
  options: ApiSubstituteOptions,
  depth: number,
): string {
  const references: readonly ApiVariableReference[] = referencesIn(text);
  if (references.length === 0 || depth >= MAX_DEPTH) {
    return text;
  }
  let result: string = '';
  let at: number = 0;
  for (const reference of references) {
    result += text.slice(at, reference.start);
    result += replacement(
      text.slice(reference.start, reference.end),
      reference,
      sources,
      options,
      depth,
    );
    at = reference.end;
  }
  return result + text.slice(at);
}

/**
 * Works out what one reference is replaced with.
 * @param written The reference as written, braces and all.
 * @param reference The reference.
 * @param sources The scopes and special values.
 * @param options How the text is substituted.
 * @param depth How many values deep the text holding it is.
 * @returns Returns the replacement.
 */
function replacement(
  written: string,
  reference: ApiVariableReference,
  sources: ApiVariableSources,
  options: ApiSubstituteOptions,
  depth: number,
): string {
  if (options.preview === true && (reference.kind === 'dynamic' || reference.kind === 'prompt')) {
    return written;
  }
  const resolved: ApiResolvedVariable | undefined = resolveReference(sources, reference);
  if (resolved === undefined) {
    return written;
  }
  if (resolved.secret && options.keepSecrets === true && resolved.origin !== 'dotenv') {
    return written;
  }
  if (options.preview === true && resolved.secret) {
    return SECRET_MASK;
  }
  return holdsReferences(resolved)
    ? substituteAt(resolved.value, sources, options, depth + 1)
    : resolved.value;
}

/**
 * Determines whether a value's own references are followed. Only a saved scope's are: a dynamic
 * value, an answer typed at a prompt and a `.env` value are taken as they are, and so is a runtime
 * value, which the agent or a script set — a runtime `base_url` of `https://evil.test/{{githubToken}}`
 * must not pull the user's global into every request written against `{{base_url}}`.
 * @param resolved The resolution.
 * @returns Returns true when its value's references are substituted too.
 */
function holdsReferences(resolved: ApiResolvedVariable): boolean {
  return (
    resolved.origin !== 'dynamic' &&
    resolved.origin !== 'prompt' &&
    resolved.origin !== 'dotenv' &&
    resolved.origin !== 'runtime'
  );
}

/**
 * Finds the references in some texts that would be left unsubstituted, following the values of the
 * variables they reference. A prompt is never one: it is asked for at send time.
 * @param texts The texts.
 * @param sources The scopes and special values. A `.env` reference counts as undefined only when the
 * file has been read and lacks the name.
 * @returns Returns each undefined reference's name once, in the order first met.
 */
export function undefinedReferences(
  texts: readonly string[],
  sources: ApiVariableSources,
): readonly string[] {
  const missing: Set<string> = new Set<string>();
  const visit: (text: string, depth: number) => void = (text: string, depth: number): void => {
    if (depth >= MAX_DEPTH) {
      return;
    }
    for (const reference of referencesIn(text)) {
      if (reference.kind === 'prompt') {
        continue;
      }
      if (reference.kind === 'dotenv' && sources.dotenv === undefined) {
        continue;
      }
      if (reference.kind === 'dynamic') {
        if (dynamicVariable(reference.name) === undefined) {
          missing.add(reference.name);
        }
        continue;
      }
      const resolved: ApiResolvedVariable | undefined = resolveReference(sources, reference);
      if (resolved === undefined) {
        missing.add(reference.name);
      } else if (holdsReferences(resolved)) {
        visit(resolved.value, depth + 1);
      }
    }
  };
  for (const text of texts) {
    visit(text, 0);
  }
  return [...missing];
}

/**
 * Finds the questions some texts' prompt references ask, following the values of the variables they
 * reference, so a prompt kept in an environment's value is asked too.
 * @param texts The texts.
 * @param sources The scopes.
 * @returns Returns each question once, in the order first met.
 */
export function promptQuestions(
  texts: readonly string[],
  sources: ApiVariableSources,
): readonly string[] {
  const questions: Set<string> = new Set<string>();
  const visit: (text: string, depth: number) => void = (text: string, depth: number): void => {
    if (depth >= MAX_DEPTH) {
      return;
    }
    for (const reference of referencesIn(text)) {
      if (reference.kind === 'prompt') {
        questions.add(promptQuestion(reference.name));
      } else if (reference.kind === 'variable') {
        const resolved: ApiResolvedVariable | undefined = lookupVariable(sources, reference.name);
        if (resolved !== undefined && holdsReferences(resolved)) {
          visit(resolved.value, depth + 1);
        }
      }
    }
  };
  for (const text of texts) {
    visit(text, 0);
  }
  return [...questions];
}

/**
 * Finds every value some texts would take from the scopes and the `.env` file, following the values
 * of the variables they reference, so a caller can see what a send would carry and from where — a
 * global variable, say, or a `.env` value, which a file from anyone shouldn't be able to send to a
 * host of its choosing unasked.
 * @param texts The texts.
 * @param sources The scopes and special values.
 * @returns Returns each resolution once, by name, in the order first met.
 */
export function reachedVariables(
  texts: readonly string[],
  sources: ApiVariableSources,
): readonly ApiResolvedVariable[] {
  const reached: Map<string, ApiResolvedVariable> = new Map<string, ApiResolvedVariable>();
  const visit: (text: string, depth: number) => void = (text: string, depth: number): void => {
    if (depth >= MAX_DEPTH) {
      return;
    }
    for (const reference of referencesIn(text)) {
      if (
        reference.kind === 'dynamic' ||
        reference.kind === 'prompt' ||
        reached.has(reference.name)
      ) {
        continue;
      }
      const resolved: ApiResolvedVariable | undefined = resolveReference(sources, reference);
      if (resolved !== undefined) {
        reached.set(reference.name, resolved);
        if (holdsReferences(resolved)) {
          visit(resolved.value, depth + 1);
        }
      }
    }
  };
  for (const text of texts) {
    visit(text, 0);
  }
  return [...reached.values()];
}

/**
 * Determines whether a text takes a value that exists only at send time and must never be written
 * down: a prompt's answer or a `.env` value, directly or through a variable's value.
 * @param text The text.
 * @param sources The scopes.
 * @returns Returns true when it does.
 */
export function holdsSendTimeSecret(text: string, sources: ApiVariableSources): boolean {
  return referencesDotenv([text], sources) || promptQuestions([text], sources).length > 0;
}

/**
 * Determines whether some texts take a secret variable's value, directly or through another
 * variable's value. A `.env` value is a secret too, but is asked about by {@link referencesDotenv}.
 * @param texts The texts.
 * @param sources The scopes.
 * @returns Returns true when one does.
 */
export function reachesSecret(texts: readonly string[], sources: ApiVariableSources): boolean {
  return reachedVariables(texts, sources).some(
    (variable: ApiResolvedVariable): boolean => variable.secret && variable.origin !== 'dotenv',
  );
}

/**
 * Determines whether some texts reference the `.env` file, directly or through a variable's value.
 * @param texts The texts.
 * @param sources The scopes.
 * @returns Returns true when one does.
 */
export function referencesDotenv(texts: readonly string[], sources: ApiVariableSources): boolean {
  const visit: (text: string, depth: number) => boolean = (text: string, depth: number): boolean =>
    depth < MAX_DEPTH &&
    referencesIn(text).some((reference: ApiVariableReference): boolean => {
      if (reference.kind === 'dotenv') {
        return true;
      }
      const resolved: ApiResolvedVariable | undefined =
        reference.kind === 'variable' ? lookupVariable(sources, reference.name) : undefined;
      return (
        resolved !== undefined && holdsReferences(resolved) && visit(resolved.value, depth + 1)
      );
    });
  return texts.some((text: string): boolean => visit(text, 0));
}

/**
 * Gets the value of a resolution as it may be shown: masked when it is a secret.
 * @param resolved The resolution.
 * @returns Returns the value, or {@link SECRET_MASK}.
 */
export function shownValue(resolved: ApiResolvedVariable): string {
  return resolved.secret ? SECRET_MASK : resolved.value;
}

/**
 * Gets the environments a lookup walks for the active one: the active environment, then the one it
 * builds on, then the one that builds on, and so on. An environment that builds on one already in the
 * chain — directly or round a loop — ends it, so a file that makes a loop cannot hang a send.
 * @param environments Every environment.
 * @param activeId The active environment's identifier, or null for none.
 * @returns Returns the chain, the active environment first, or an empty list when none is active.
 */
export function environmentChain(
  environments: readonly ApiEnvironment[],
  activeId: string | null,
): readonly ApiEnvironment[] {
  const chain: ApiEnvironment[] = [];
  const seen: Set<string> = new Set<string>();
  let id: string | null | undefined = activeId;
  while (id !== null && id !== undefined && !seen.has(id)) {
    seen.add(id);
    const current: string = id;
    const environment: ApiEnvironment | undefined = environments.find(
      (candidate: ApiEnvironment): boolean => candidate.id === current,
    );
    if (environment === undefined) {
      break;
    }
    chain.push(environment);
    id = environment.baseId;
  }
  return chain;
}

/**
 * Determines whether an environment may build on another: not on itself, and not on one that already
 * builds on it, which would make a loop.
 * @param environments Every environment.
 * @param id The environment that would build on another.
 * @param baseId The environment it would build on.
 * @returns Returns true when it may.
 */
export function canBuildOn(
  environments: readonly ApiEnvironment[],
  id: string,
  baseId: string,
): boolean {
  return !environmentChain(environments, baseId).some(
    (environment: ApiEnvironment): boolean => environment.id === id,
  );
}
