// The shapes of a request's tests and scripts (#1669): the assertions a request carries, what a
// script is handed and what it hands back, and the limits every run keeps to. Shared by the API
// Explorer, which builds a run, and the main process, which runs it in a QuickJS sandbox. Keep this
// module platform-neutral (no Node or DOM dependencies).

/**
 * Specifies how an assertion compares its subject with its value.
 */
export type ApiAssertionOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'notContains'
  | 'matches'
  | 'isDefined'
  | 'isUndefined'
  | 'isJson'
  | 'isEmpty'
  | 'length';

/**
 * The operators, in the order the Tests tab offers them.
 */
export const API_ASSERTION_OPERATORS: readonly ApiAssertionOperator[] = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'notContains',
  'matches',
  'isDefined',
  'isUndefined',
  'isJson',
  'isEmpty',
  'length',
];

/**
 * The operators that take no value: they say something of the subject alone.
 */
export const UNARY_ASSERTION_OPERATORS: ReadonlySet<ApiAssertionOperator> =
  new Set<ApiAssertionOperator>(['isDefined', 'isUndefined', 'isJson', 'isEmpty']);

/**
 * Defines one row of a request's Tests tab: a part of the response, compared with a value.
 */
export interface ApiAssertion {
  /**
   * Gets the stable identifier of the row.
   */
  readonly id: string;

  /**
   * Gets what is tested: `res.status`, `res.responseTime`, `res.body`, `res.body.<path>` or
   * `res.headers.<name>`.
   */
  readonly subject: string;

  /**
   * Gets how the subject is compared.
   */
  readonly operator: ApiAssertionOperator;

  /**
   * Gets what the subject is compared with; it may hold `{{variables}}`. Ignored by the operators that
   * take none.
   */
  readonly value: string;

  /**
   * Gets whether the row is checked.
   */
  readonly enabled: boolean;
}

/**
 * Defines how one assertion came out after a send.
 */
export interface ApiAssertionResult {
  /**
   * Gets the identifier of the assertion.
   */
  readonly id: string;

  /**
   * Gets the subject, as written.
   */
  readonly subject: string;

  /**
   * Gets the operator.
   */
  readonly operator: ApiAssertionOperator;

  /**
   * Gets the value compared with, its variables substituted.
   */
  readonly expected: string;

  /**
   * Gets whether it passed.
   */
  readonly passed: boolean;

  /**
   * Gets what the subject was, as text cut to {@link MAX_SHOWN_VALUE_CHARS}, or undefined when it had
   * no value. Kept for this session only: a body value may be anything the server sent.
   */
  readonly actual?: string;

  /**
   * Gets why it failed or couldn't be checked, when it did.
   */
  readonly message?: string;
}

/**
 * Defines how one `test(…)` in a post-response script came out.
 */
export interface ApiTestResult {
  /**
   * Gets the test's name.
   */
  readonly name: string;

  /**
   * Gets whether it passed.
   */
  readonly passed: boolean;

  /**
   * Gets why it failed, when it did.
   */
  readonly message?: string;
}

/**
 * Specifies which `console` method wrote a line.
 */
export type ApiConsoleLevel = 'log' | 'info' | 'warn' | 'error';

/**
 * Defines one line a script wrote to its console.
 */
export interface ApiConsoleLine {
  /**
   * Gets which method wrote it.
   */
  readonly level: ApiConsoleLevel;

  /**
   * Gets what it wrote, cut to {@link MAX_CONSOLE_LINE_CHARS}.
   */
  readonly text: string;
}

/**
 * Specifies when a script runs: before the request is sent, or after its response arrives.
 */
export type ApiScriptPhase = 'pre' | 'post';

/**
 * Defines one change a pre-request script made to its request, applied in order.
 */
export type ApiRequestEdit =
  | { readonly kind: 'url'; readonly value: string }
  | { readonly kind: 'method'; readonly value: string }
  | { readonly kind: 'header'; readonly name: string; readonly value: string | null }
  | { readonly kind: 'query'; readonly name: string; readonly value: string | null }
  | { readonly kind: 'body'; readonly value: string };

/**
 * Defines the request a script sees as `req`.
 */
export interface ApiScriptRequest {
  /**
   * Gets the method.
   */
  readonly method: string;

  /**
   * Gets the address: as written before the send, or as sent after it.
   */
  readonly url: string;

  /**
   * Gets the headers: the request's own before the send, or what was sent after it, less the auth's.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the query parameters the request lists, before the send; empty after it, when they are
   * already in the address.
   */
  readonly query: Readonly<Record<string, string>>;

  /**
   * Gets the body text, or null for none.
   */
  readonly body: string | null;
}

/**
 * Defines the response a post-response script sees as `res`.
 */
export interface ApiScriptResponse {
  /**
   * Gets the status code.
   */
  readonly status: number;

  /**
   * Gets the status text.
   */
  readonly statusText: string;

  /**
   * Gets the headers, lower-cased.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the body text, cut to {@link MAX_SCRIPT_BODY_CHARS}.
   */
  readonly body: string;

  /**
   * Gets the milliseconds the response took.
   */
  readonly responseTime: number;
}

/**
 * Defines one run handed to the main process: a script, or a response's assertions, or both.
 */
export interface ApiScriptRun {
  /**
   * Gets when the run happens.
   */
  readonly phase: ApiScriptPhase;

  /**
   * Gets the script, or an empty string for none.
   */
  readonly script: string;

  /**
   * Gets the request the script sees.
   */
  readonly request: ApiScriptRequest;

  /**
   * Gets the response, after a send; undefined before one.
   */
  readonly response?: ApiScriptResponse;

  /**
   * Gets the variables `variables.get` reads, by name, already resolved. Only the document's own
   * scopes and the runtime: never the globals or the `.env` file, which aren't the document's.
   */
  readonly variables: Readonly<Record<string, string>>;

  /**
   * Gets the assertions checked against the response, their values already substituted.
   */
  readonly assertions: readonly ApiAssertion[];
}

/**
 * Defines what a run gives back.
 */
export interface ApiScriptOutcome {
  /**
   * Gets how each `test(…)` came out.
   */
  readonly tests: readonly ApiTestResult[];

  /**
   * Gets how each enabled assertion came out.
   */
  readonly assertions: readonly ApiAssertionResult[];

  /**
   * Gets what the script wrote to its console.
   */
  readonly console: readonly ApiConsoleLine[];

  /**
   * Gets whether the console wrote more than was kept.
   */
  readonly consoleCut: boolean;

  /**
   * Gets the runtime variables the script set, by name.
   */
  readonly runtime: Readonly<Record<string, string>>;

  /**
   * Gets the changes a pre-request script made to its request.
   */
  readonly edits: readonly ApiRequestEdit[];

  /**
   * Gets why the script stopped, when it threw, ran out of time or memory, or couldn't run.
   */
  readonly error?: string;
}

/**
 * Defines what one send's tests and scripts came to, as the request's tab and the history show it.
 */
export interface ApiTestReport {
  /**
   * Gets how each enabled assertion came out.
   */
  readonly assertions: readonly ApiAssertionResult[];

  /**
   * Gets how each `test(…)` came out.
   */
  readonly tests: readonly ApiTestResult[];

  /**
   * Gets what the scripts wrote to their consoles, the pre-request script's first; absent from the
   * history.
   */
  readonly console?: readonly ApiConsoleLine[];

  /**
   * Gets why a script stopped, by phase, when one did.
   */
  readonly errors?: Readonly<Partial<Record<ApiScriptPhase, string>>>;

  /**
   * Gets true when the request's scripts weren't run because the user didn't allow them.
   */
  readonly notAllowed?: boolean;

  /**
   * Gets true when the request's scripts weren't run because they are too long to show in a question
   * and the user hasn't read them in the Scripts tab.
   */
  readonly unread?: boolean;
}

/**
 * The longest a script may run, in milliseconds, before it is stopped.
 */
export const SCRIPT_TIME_LIMIT_MS: number = 1000;

/**
 * The most memory a script's sandbox may use, in bytes.
 */
export const SCRIPT_MEMORY_LIMIT_BYTES: number = 32 * 1024 * 1024;

/**
 * The longest a script may be, in characters.
 */
export const MAX_SCRIPT_CHARS: number = 256 * 1024;

/**
 * The most of a response body a script is handed, in characters.
 */
export const MAX_SCRIPT_BODY_CHARS: number = 2 * 1024 * 1024;

/**
 * The most assertions a request may carry.
 */
export const MAX_ASSERTIONS: number = 200;

/**
 * The longest an assertion's subject or value may be, in characters.
 */
export const MAX_ASSERTION_TEXT_CHARS: number = 4096;

/**
 * The most console lines a run keeps.
 */
export const MAX_CONSOLE_LINES: number = 200;

/**
 * The longest console line a run keeps, in characters.
 */
export const MAX_CONSOLE_LINE_CHARS: number = 2000;

/**
 * The most tests a run keeps.
 */
export const MAX_TESTS: number = 500;

/**
 * The most runtime variables a run may set, and changes it may make to its request.
 */
export const MAX_SCRIPT_WRITES: number = 200;

/**
 * The longest a value a script writes may be, in characters: a variable, a header, a body.
 */
export const MAX_SCRIPT_VALUE_CHARS: number = 1024 * 1024;

/**
 * The longest a test's name, a message or a value shown in a result may be, in characters.
 */
export const MAX_SHOWN_VALUE_CHARS: number = 500;

/**
 * Cuts a text to a length, marking where it was cut.
 * @param text The text.
 * @param limit The most characters kept.
 * @returns Returns the text, or its start and an ellipsis.
 */
export function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

/**
 * Determines whether a value is an assertion operator.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isAssertionOperator(value: unknown): value is ApiAssertionOperator {
  return (API_ASSERTION_OPERATORS as readonly unknown[]).includes(value);
}

/**
 * Cleans the assertions read from a file, or handed over by the renderer: a row that isn't one is
 * dropped, text is cut to {@link MAX_ASSERTION_TEXT_CHARS}, and no more than {@link MAX_ASSERTIONS}
 * are kept.
 * @param value The list as read.
 * @param newId Mints an identifier for a row with none.
 * @returns Returns the assertions, or undefined when the value is not a list.
 */
export function sanitizeAssertions(
  value: unknown,
  newId: () => string,
): readonly ApiAssertion[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .filter(
      (row: unknown): row is Record<string, unknown> =>
        typeof row === 'object' &&
        row !== null &&
        typeof (row as Record<string, unknown>)['subject'] === 'string' &&
        isAssertionOperator((row as Record<string, unknown>)['operator']),
    )
    .slice(0, MAX_ASSERTIONS)
    .map((row: Record<string, unknown>): ApiAssertion => ({
      id: typeof row['id'] === 'string' && row['id'] !== '' ? row['id'] : newId(),
      subject: (row['subject'] as string).slice(0, MAX_ASSERTION_TEXT_CHARS),
      operator: row['operator'] as ApiAssertionOperator,
      value:
        typeof row['value'] === 'string' ? row['value'].slice(0, MAX_ASSERTION_TEXT_CHARS) : '',
      enabled: row['enabled'] !== false,
    }));
}

/**
 * Keeps a script read from a file, or nothing when it isn't text or is too long to be one.
 * @param value The script as read.
 * @returns Returns the script, or undefined.
 */
export function sanitizeScript(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_SCRIPT_CHARS ? value : undefined;
}

/**
 * Reads a record of text by text, keeping only entries whose value is text.
 * @param value The record as handed over.
 * @param limit The most entries kept.
 * @returns Returns the record.
 */
function textRecord(value: unknown, limit: number): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const entries: [string, string][] = Object.entries(value as Record<string, unknown>)
    .filter((entry: [string, unknown]): entry is [string, string] => typeof entry[1] === 'string')
    .slice(0, limit);
  return Object.fromEntries(entries);
}

/**
 * Reads the request a run hands over.
 * @param value The request as handed over.
 * @returns Returns the request, or undefined when it isn't one.
 */
function scriptRequest(value: unknown): ApiScriptRequest | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const request: Record<string, unknown> = value as Record<string, unknown>;
  if (typeof request['method'] !== 'string' || typeof request['url'] !== 'string') {
    return undefined;
  }
  const body: unknown = request['body'];
  return {
    method: request['method'],
    url: request['url'],
    headers: textRecord(request['headers'], 1000),
    query: textRecord(request['query'], 1000),
    body: typeof body === 'string' ? body : null,
  };
}

/**
 * Reads the response a run hands over.
 * @param value The response as handed over.
 * @returns Returns the response, or undefined when there is none or it isn't one.
 */
function scriptResponse(value: unknown): ApiScriptResponse | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const response: Record<string, unknown> = value as Record<string, unknown>;
  if (typeof response['status'] !== 'number' || typeof response['body'] !== 'string') {
    return undefined;
  }
  return {
    status: response['status'],
    statusText: typeof response['statusText'] === 'string' ? response['statusText'] : '',
    headers: textRecord(response['headers'], 1000),
    body: response['body'].slice(0, MAX_SCRIPT_BODY_CHARS),
    responseTime: typeof response['responseTime'] === 'number' ? response['responseTime'] : 0,
  };
}

/**
 * Reads a run the renderer hands the main process, which treats it as hostile: anything that isn't
 * what it claims to be is refused, and every list and text is bounded.
 * @param value The run as handed over.
 * @returns Returns the run, or undefined when it isn't one.
 */
export function sanitizeScriptRun(value: unknown): ApiScriptRun | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const run: Record<string, unknown> = value as Record<string, unknown>;
  const phase: unknown = run['phase'];
  const script: unknown = run['script'];
  const request: ApiScriptRequest | undefined = scriptRequest(run['request']);
  if (
    (phase !== 'pre' && phase !== 'post') ||
    typeof script !== 'string' ||
    script.length > MAX_SCRIPT_CHARS ||
    request === undefined
  ) {
    return undefined;
  }
  const response: ApiScriptResponse | undefined = scriptResponse(run['response']);
  return {
    phase,
    script,
    request,
    ...(response === undefined ? {} : { response }),
    variables: textRecord(run['variables'], 5000),
    assertions: sanitizeAssertions(run['assertions'], (): string => '') ?? [],
  };
}
