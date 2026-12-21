import { createHash, createHmac, randomUUID } from 'node:crypto';
import releaseVariant from '@jitl/quickjs-wasmfile-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
  type DisposableFail,
  type DisposableSuccess,
  type ExecutePendingJobsResult,
} from 'quickjs-emscripten-core';
import { ApiMatchResult, ApiRegexMatcher, evaluateAssertions } from '@shared/api/api-assertions';
import {
  ApiAssertionResult,
  ApiConsoleLevel,
  ApiConsoleLine,
  ApiRequestEdit,
  ApiScriptOutcome,
  ApiScriptRun,
  ApiTestResult,
  clip,
  MAX_CONSOLE_LINE_CHARS,
  MAX_CONSOLE_LINES,
  MAX_SCRIPT_VALUE_CHARS,
  MAX_SCRIPT_WRITES,
  MAX_SHOWN_VALUE_CHARS,
  MAX_TESTS,
  SCRIPT_MEMORY_LIMIT_BYTES,
  SCRIPT_TIME_LIMIT_MS,
} from '@shared/api/api-scripts';
import { SCRIPT_PRELUDE } from './api-script-prelude';

/**
 * Defines the limits a run keeps to.
 */
export interface ScriptSandboxLimits {
  /**
   * Gets the longest the script may run, in milliseconds; the `matches` assertions share as long again.
   */
  readonly timeMs: number;

  /**
   * Gets the most memory a sandbox may use, in bytes.
   */
  readonly memoryBytes: number;
}

/**
 * The limits a run keeps to unless a caller (a spec) says otherwise.
 */
export const DEFAULT_SANDBOX_LIMITS: ScriptSandboxLimits = {
  timeMs: SCRIPT_TIME_LIMIT_MS,
  memoryBytes: SCRIPT_MEMORY_LIMIT_BYTES,
};

/**
 * The deepest the sandbox's own stack may grow, in bytes. Well inside the host's, so a script that
 * recurses for ever hits QuickJS's "stack overflow" before the WebAssembly host's stack runs out.
 */
const STACK_BYTES: number = 256 * 1024;

/**
 * Defines what evaluating or calling something in a context comes to: a value, or what it threw.
 */
type ContextResult = DisposableSuccess<QuickJSHandle> | DisposableFail<QuickJSHandle>;

/**
 * The longest one `matches` pattern may run, in milliseconds.
 */
const PATTERN_TIME_LIMIT_MS: number = 250;

/**
 * How long collecting a script's results may take, once the script itself has stopped.
 */
const COLLECT_TIME_LIMIT_MS: number = 200;

/**
 * The longest the collected results may be, in characters, before they are refused as too large.
 */
const MAX_RESULT_CHARS: number = 16 * 1024 * 1024;

/**
 * The characters an HTTP header name (a token) may hold.
 */
const TOKEN_CHARS: string =
  "!#$%&'*+-.^_`|~0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * The hashes `crypto.hmac` and the digest helpers accept.
 */
const HASHES: ReadonlySet<string> = new Set<string>(['md5', 'sha1', 'sha256', 'sha384', 'sha512']);

/**
 * The encodings a digest may be written in.
 */
const DIGEST_ENCODINGS: ReadonlySet<string> = new Set<string>(['hex', 'base64', 'base64url']);

/**
 * The longest string a host callback copies out of the sandbox, in characters: a crypto helper's
 * argument. Hashing more than this in a loop would hold the thread between interrupt checks.
 */
const MAX_HOST_ARGUMENT_CHARS: number = 1024 * 1024;

/**
 * The file name a script runs as, which its errors' stacks name.
 */
const SCRIPT_FILE: string = 'script.js';

/**
 * Loads a fresh QuickJS WebAssembly module: its own memory, sharing nothing with any other run.
 * @returns Returns a promise resolving the module.
 */
function loadModule(): Promise<QuickJSWASMModule> {
  return newQuickJSWASMModuleFromVariant(releaseVariant);
}

/**
 * Makes a runtime with the run's memory and stack limits.
 * @param module The module.
 * @param limits The limits.
 * @returns Returns the runtime.
 */
function limitedRuntime(module: QuickJSWASMModule, limits: ScriptSandboxLimits): QuickJSRuntime {
  const runtime: QuickJSRuntime = module.newRuntime();
  runtime.setMemoryLimit(limits.memoryBytes);
  runtime.setMaxStackSize(STACK_BYTES);
  return runtime;
}

/**
 * Lets go of a runtime and everything in it. A run the host had to stop (its WebAssembly stack ran
 * out) can leave QuickJS unable to tidy up after itself; the module is thrown away either way.
 * @param disposables The context and runtime, in that order.
 */
function release(...disposables: readonly { dispose(): void }[]): void {
  for (const disposable of disposables) {
    try {
      disposable.dispose();
    } catch {
      // Why: a module that failed mid-run is dropped whole below; there is nothing more to free.
    }
  }
}

/**
 * Makes the matcher `matches` assertions use: each pattern runs in a QuickJS context of its own,
 * stopped after {@link PATTERN_TIME_LIMIT_MS}, and all of them together after the run's time limit,
 * so a pattern from a collection file that backtracks for ever can't hold up the main process.
 * @param module The module.
 * @param limits The limits.
 * @returns Returns the matcher, and what lets go of it.
 */
function sandboxMatcher(
  module: QuickJSWASMModule,
  limits: ScriptSandboxLimits,
): { readonly matcher: ApiRegexMatcher; readonly dispose: () => void } {
  const runtime: QuickJSRuntime = limitedRuntime(module, limits);
  const overall: number = Date.now() + limits.timeMs;
  const matcher: ApiRegexMatcher = (
    pattern: string,
    flags: string,
    text: string,
  ): ApiMatchResult => {
    const now: number = Date.now();
    if (now >= overall) {
      return 'timeout';
    }
    runtime.setInterruptHandler(
      shouldInterruptAfterDeadline(Math.min(now + PATTERN_TIME_LIMIT_MS, overall)),
    );
    const context: QuickJSContext = runtime.newContext();
    try {
      for (const [name, value] of [
        ['__pattern', pattern],
        ['__flags', flags],
        ['__text', text],
      ] as const) {
        const handle: QuickJSHandle = context.newString(value);
        context.setProp(context.global, name, handle);
        handle.dispose();
      }
      const result: ContextResult = context.evalCode('new RegExp(__pattern, __flags).test(__text)');
      if (result.error !== undefined) {
        const error: { readonly name?: string } = context.dump(result.error) as {
          readonly name?: string;
        };
        result.error.dispose();
        return error.name === 'SyntaxError' ? 'invalid' : 'timeout';
      }
      const matched: boolean = context.dump(result.value) === true;
      result.value.dispose();
      return matched ? 'match' : 'no-match';
    } catch {
      return 'timeout';
    } finally {
      release(context);
    }
  };
  return { matcher, dispose: (): void => release(runtime) };
}

/**
 * Checks a run's assertions against its response.
 * @param run The run.
 * @param module The module the `matches` patterns run in.
 * @param limits The limits.
 * @returns Returns how each enabled one came out.
 */
function checkAssertions(
  run: ApiScriptRun,
  module: QuickJSWASMModule,
  limits: ScriptSandboxLimits,
): readonly ApiAssertionResult[] {
  if (run.response === undefined || run.assertions.length === 0) {
    return [];
  }
  const { matcher, dispose } = sandboxMatcher(module, limits);
  try {
    return evaluateAssertions(run.assertions, run.response, matcher);
  } finally {
    dispose();
  }
}

/**
 * Runs a request's script, and checks its assertions, each in a sandbox of its own.
 *
 * The sandbox is QuickJS compiled to WebAssembly, loaded fresh for each run, so nothing one run does
 * is seen by the next. A script reaches nothing of the host's — no `require`, no `process`, no file
 * system, no network, no timers — except the script API the prelude defines, whose only ways out are
 * a console line and the hashing helpers. It is stopped after {@link ScriptSandboxLimits.timeMs} and
 * when it uses more than {@link ScriptSandboxLimits.memoryBytes}; what it writes and sets is capped.
 * @param run The run.
 * @param limits The limits; the defaults unless a spec says otherwise.
 * @param load Loads a fresh QuickJS module; by default from the package's own `.wasm` file.
 * @returns Returns a promise resolving what the run came to. It never rejects.
 */
export async function runScriptInSandbox(
  run: ApiScriptRun,
  limits: ScriptSandboxLimits = DEFAULT_SANDBOX_LIMITS,
  load: () => Promise<QuickJSWASMModule> = loadModule,
): Promise<ApiScriptOutcome> {
  let module: QuickJSWASMModule;
  try {
    module = await load();
  } catch (error: unknown) {
    return failed(`The script sandbox couldn't be started: ${describe(error)}`);
  }
  const assertions: readonly ApiAssertionResult[] = checkAssertions(run, module, limits);
  if (run.script.trim() === '') {
    return { ...failed(undefined), assertions };
  }
  return { ...runScript(run, module, limits), assertions };
}

/**
 * Builds an outcome with nothing in it but, perhaps, an error.
 * @param error Why the run stopped, or undefined.
 * @returns Returns the outcome.
 */
function failed(error: string | undefined): ApiScriptOutcome {
  return {
    tests: [],
    assertions: [],
    console: [],
    consoleCut: false,
    runtime: {},
    edits: [],
    ...(error === undefined ? {} : { error }),
  };
}

/**
 * Runs a script in a fresh context.
 * @param run The run.
 * @param module The module.
 * @param limits The limits.
 * @returns Returns what the script came to, less the assertions.
 */
function runScript(
  run: ApiScriptRun,
  module: QuickJSWASMModule,
  limits: ScriptSandboxLimits,
): ApiScriptOutcome {
  const runtime: QuickJSRuntime = limitedRuntime(module, limits);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + limits.timeMs));
  const context: QuickJSContext = runtime.newContext();
  const console: ConsoleSink = new ConsoleSink();
  try {
    installHost(context, run, {
      console,
      deadline: Date.now() + limits.timeMs,
      timeMs: limits.timeMs,
    });
    const prelude: ContextResult = context.evalCode(SCRIPT_PRELUDE, 'prelude.js');
    if (prelude.error !== undefined) {
      const reason: string = errorText(context, prelude.error, limits);
      prelude.error.dispose();
      return failed(`The script API couldn't be set up: ${reason}`);
    }
    const collect: QuickJSHandle = prelude.value;
    const error: string | undefined = evaluate(context, runtime, run.script, limits);
    // However the script ended, what it did before then is kept: a test that ran, a variable set.
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + COLLECT_TIME_LIMIT_MS));
    const collected: Collected = readCollected(context, collect);
    collect.dispose();
    return {
      tests: collected.tests,
      assertions: [],
      console: console.lines,
      consoleCut: console.cut,
      runtime: collected.runtime,
      edits: run.phase === 'pre' ? collected.edits : [],
      ...(error === undefined ? {} : { error }),
    };
  } catch (error: unknown) {
    // The WebAssembly host itself gave out — its stack, most likely. The module is dropped whole.
    return { ...failed(`The script was stopped: ${describe(error)}`), console: console.lines };
  } finally {
    release(context, runtime);
  }
}

/**
 * Runs the user's script, then any promise work it queued.
 * @param context The context.
 * @param runtime Its runtime.
 * @param script The script.
 * @param limits The limits, for saying which one was reached.
 * @returns Returns why the script stopped, or undefined when it finished.
 */
function evaluate(
  context: QuickJSContext,
  runtime: QuickJSRuntime,
  script: string,
  limits: ScriptSandboxLimits,
): string | undefined {
  const result: ContextResult = context.evalCode(script, SCRIPT_FILE);
  if (result.error !== undefined) {
    const reason: string = errorText(context, result.error, limits);
    result.error.dispose();
    return reason;
  }
  result.value.dispose();
  const jobs: ExecutePendingJobsResult = runtime.executePendingJobs();
  if (jobs.error !== undefined) {
    const reason: string = errorText(jobs.error.context, jobs.error, limits);
    jobs.error.dispose();
    return reason;
  }
  return undefined;
}

/**
 * Defines what the prelude's collecting function hands back, once checked.
 */
interface Collected {
  /**
   * Gets the tests.
   */
  readonly tests: readonly ApiTestResult[];

  /**
   * Gets the runtime variables set.
   */
  readonly runtime: Readonly<Record<string, string>>;

  /**
   * Gets the changes made to the request.
   */
  readonly edits: readonly ApiRequestEdit[];
}

/**
 * Calls the prelude's collecting function and checks what it hands back: the script could have
 * reached anything the prelude keeps, so it is read as hostile.
 * @param context The context.
 * @param collect The collecting function.
 * @returns Returns the checked results; empty ones when they can't be read.
 */
function readCollected(context: QuickJSContext, collect: QuickJSHandle): Collected {
  const none: Collected = { tests: [], runtime: {}, edits: [] };
  const result: ContextResult = context.callFunction(collect, context.undefined);
  if (result.error !== undefined) {
    result.error.dispose();
    return none;
  }
  const text: unknown =
    context.typeof(result.value) === 'string' ? context.getString(result.value) : '';
  result.value.dispose();
  if (typeof text !== 'string' || text.length > MAX_RESULT_CHARS) {
    return none;
  }
  try {
    const parsed: Record<string, unknown> = JSON.parse(text) as Record<string, unknown>;
    return {
      tests: readTests(parsed['tests']),
      runtime: readRuntime(parsed['runtime']),
      edits: readEdits(parsed['edits']),
    };
  } catch {
    return none;
  }
}

/**
 * Checks the tests a script recorded.
 * @param value The tests as collected.
 * @returns Returns the tests.
 */
function readTests(value: unknown): readonly ApiTestResult[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (entry: unknown): entry is Record<string, unknown> =>
        typeof entry === 'object' && entry !== null,
    )
    .slice(0, MAX_TESTS)
    .map((entry: Record<string, unknown>): ApiTestResult => {
      const message: unknown = entry['message'];
      return {
        name: clip(String(entry['name']), MAX_SHOWN_VALUE_CHARS),
        passed: entry['passed'] === true,
        ...(typeof message === 'string' ? { message: clip(message, MAX_SHOWN_VALUE_CHARS) } : {}),
      };
    });
}

/**
 * Checks the runtime variables a script set.
 * @param value The variables as collected.
 * @returns Returns them, by name.
 */
function readRuntime(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(
        (entry: [string, unknown]): entry is [string, string] =>
          entry[0].trim() !== '' &&
          typeof entry[1] === 'string' &&
          entry[1].length <= MAX_SCRIPT_VALUE_CHARS,
      )
      .slice(0, MAX_SCRIPT_WRITES),
  );
}

/**
 * Checks the changes a pre-request script made to its request.
 * @param value The changes as collected.
 * @returns Returns the changes that are what they claim to be.
 */
function readEdits(value: unknown): readonly ApiRequestEdit[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const edits: ApiRequestEdit[] = [];
  for (const entry of value.slice(0, MAX_SCRIPT_WRITES)) {
    const edit: ApiRequestEdit | undefined = readEdit(entry);
    if (edit !== undefined) {
      edits.push(edit);
    }
  }
  return edits;
}

/**
 * Checks one change a pre-request script made to its request.
 * @param value The change as collected.
 * @returns Returns the change, or undefined when it isn't one.
 */
function readEdit(value: unknown): ApiRequestEdit | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const edit: Record<string, unknown> = value as Record<string, unknown>;
  const text: (key: string) => string | undefined = (key: string): string | undefined => {
    const field: unknown = edit[key];
    return typeof field === 'string' && field.length <= MAX_SCRIPT_VALUE_CHARS ? field : undefined;
  };
  const written: string | undefined = text('value');
  const name: string | undefined = text('name');
  switch (edit['kind']) {
    case 'url':
    case 'method':
    case 'body':
      return written === undefined ? undefined : { kind: edit['kind'], value: written };
    case 'header':
      return name === undefined ||
        !isHeaderName(name) ||
        (written === undefined && edit['value'] !== null) ||
        (written !== undefined && !isHeaderValue(written))
        ? undefined
        : { kind: 'header', name, value: written ?? null };
    case 'query':
      return name === undefined || (written === undefined && edit['value'] !== null)
        ? undefined
        : { kind: 'query', name, value: written ?? null };
    default:
      return undefined;
  }
}

/**
 * Determines whether a header name is an HTTP token: letters, digits and `!#$%&'*+-.^_\`|~`.
 * @param name The name.
 * @returns Returns true when it is one.
 */
function isHeaderName(name: string): boolean {
  return name !== '' && [...name].every((char: string): boolean => TOKEN_CHARS.includes(char));
}

/**
 * Determines whether a header value can go on the wire: no line break and no NUL, which would let a
 * script add headers of its own choosing.
 * @param value The value.
 * @returns Returns true when it can.
 */
function isHeaderValue(value: string): boolean {
  return !value.includes('\r') && !value.includes('\n') && !value.includes('\0');
}

/**
 * Collects a script's console lines, keeping no more than the caps allow.
 */
class ConsoleSink {
  /**
   * Gets the lines kept.
   */
  public readonly lines: ApiConsoleLine[] = [];

  /**
   * Gets or sets whether a line was dropped or cut.
   */
  public cut: boolean = false;

  /**
   * Determines whether no more lines are kept.
   * @returns Returns true when the console is full.
   */
  public full(): boolean {
    return this.lines.length >= MAX_CONSOLE_LINES;
  }

  /**
   * Keeps a line, if there is room.
   * @param level Which method wrote it.
   * @param text What it wrote, or an empty string when it was too long to copy.
   * @param length How long the line was in the sandbox.
   */
  public write(level: ApiConsoleLevel, text: string, length: number = text.length): void {
    if (this.full()) {
      this.cut = true;
      return;
    }
    if (length > MAX_CONSOLE_LINE_CHARS) {
      this.cut = true;
    }
    this.lines.push({
      level,
      text:
        text === '' && length > 0
          ? `(a line of ${length} characters, too long to show)`
          : clip(text, MAX_CONSOLE_LINE_CHARS),
    });
  }
}

/**
 * Gives the context the three things the prelude takes from the host, and nothing else: the run as
 * JSON text, a console line, and the hashing helpers.
 *
 * QuickJS checks its interrupt only every few thousand operations, so a host callback handed a huge
 * string in a loop could hold the thread far past the time limit. Each callback therefore checks the
 * run's deadline itself, reads a string's length before copying it, and refuses one over
 * {@link MAX_HOST_ARGUMENT_CHARS}; the console stops copying once it is full.
 * @param context The context.
 * @param run The run.
 * @param host Where console lines go, and when the run's time is up.
 */
function installHost(
  context: QuickJSContext,
  run: ApiScriptRun,
  host: { readonly console: ConsoleSink; readonly deadline: number; readonly timeMs: number },
): void {
  const input: QuickJSHandle = context.newString(
    JSON.stringify({
      phase: run.phase,
      request: run.request,
      response: run.response,
      variables: run.variables,
      limits: {
        writes: MAX_SCRIPT_WRITES,
        value: MAX_SCRIPT_VALUE_CHARS,
        tests: MAX_TESTS,
        shown: MAX_SHOWN_VALUE_CHARS,
        line: MAX_CONSOLE_LINE_CHARS,
      },
    }),
  );
  context.setProp(context.global, '__input', input);
  input.dispose();
  const inTime: () => void = (): void => {
    if (Date.now() >= host.deadline) {
      throw new Error(timeLimitText(host.timeMs));
    }
  };

  const log: QuickJSHandle = context.newFunction(
    '__log',
    (level: QuickJSHandle, text: QuickJSHandle): void => {
      inTime();
      if (host.console.full()) {
        host.console.cut = true;
        return;
      }
      const kind: unknown = context.dump(level);
      const length: number = lengthOf(context, text);
      // Why: the prelude cuts a line before it gets here, but a script can reach past the prelude
      // (by changing String.prototype), so an over-long line is never copied out of the sandbox.
      host.console.write(
        kind === 'info' || kind === 'warn' || kind === 'error' ? kind : 'log',
        length > MAX_CONSOLE_LINE_CHARS + 1 ? '' : (boundedText(context, text) ?? ''),
        length,
      );
    },
  );
  context.setProp(context.global, '__log', log);
  log.dispose();

  const crypto: QuickJSHandle = context.newFunction(
    '__crypto',
    (...args: QuickJSHandle[]): QuickJSHandle => {
      inTime();
      return context.newString(
        cryptoHelper(
          args.map((arg: QuickJSHandle): string | undefined => boundedText(context, arg)),
        ),
      );
    },
  );
  context.setProp(context.global, '__crypto', crypto);
  crypto.dispose();
}

/**
 * Reads a string's length inside the sandbox, without copying the string out.
 * @param context The context.
 * @param handle The handle.
 * @returns Returns the length, or zero when it isn't a string.
 */
function lengthOf(context: QuickJSContext, handle: QuickJSHandle | undefined): number {
  if (handle === undefined || context.typeof(handle) !== 'string') {
    return 0;
  }
  const length: QuickJSHandle = context.getProp(handle, 'length');
  const value: number = context.getNumber(length);
  length.dispose();
  return value;
}

/**
 * Copies a string out of the sandbox, when it is one and no longer than the host takes.
 * @param context The context.
 * @param handle The handle.
 * @returns Returns the text, or undefined when it isn't a string.
 * @throws {@link Error} When it is longer than {@link MAX_HOST_ARGUMENT_CHARS}; the error is thrown
 * into the script.
 */
function boundedText(
  context: QuickJSContext,
  handle: QuickJSHandle | undefined,
): string | undefined {
  if (handle === undefined || context.typeof(handle) !== 'string') {
    return undefined;
  }
  if (lengthOf(context, handle) > MAX_HOST_ARGUMENT_CHARS) {
    throw new Error('A crypto helper takes at most 1 MiB of text in each argument.');
  }
  return context.getString(handle);
}

/**
 * Does what the script's `crypto` helpers ask, in the host.
 * @param args The operation, then its arguments, as text.
 * @returns Returns the result.
 * @throws {@link Error} When the operation or an argument isn't one the helpers take; the error is
 * thrown into the script.
 */
export function cryptoHelper(args: readonly (string | undefined)[]): string {
  const [operation, first, second, third, fourth] = args;
  switch (operation) {
    case 'uuid':
      return randomUUID();
    case 'base64encode':
      return Buffer.from(first ?? '', 'utf8').toString('base64');
    case 'base64decode':
      return Buffer.from(first ?? '', 'base64').toString('utf8');
    case 'md5':
    case 'sha1':
    case 'sha256':
    case 'sha384':
    case 'sha512':
      return createHash(operation)
        .update(first ?? '', 'utf8')
        .digest(digestEncoding(second));
    case 'hmac': {
      const hash: string = (first ?? '').toLowerCase().replace('-', '');
      if (!HASHES.has(hash)) {
        throw new Error('crypto.hmac takes md5, sha1, sha256, sha384 or sha512.');
      }
      return createHmac(hash, second ?? '')
        .update(third ?? '', 'utf8')
        .digest(digestEncoding(fourth));
    }
    default:
      throw new Error('Unknown crypto helper.');
  }
}

/**
 * Reads the encoding a digest is written in.
 * @param value The encoding asked for, or undefined for hex.
 * @returns Returns the encoding.
 * @throws {@link Error} When it isn't hex, base64 or base64url.
 */
function digestEncoding(value: string | undefined): 'hex' | 'base64' | 'base64url' {
  const encoding: string = value ?? 'hex';
  if (!DIGEST_ENCODINGS.has(encoding)) {
    throw new Error('A digest is written as hex, base64 or base64url.');
  }
  return encoding as 'hex' | 'base64' | 'base64url';
}

/**
 * Says why a script stopped, in words: a limit it reached, or the error it threw and the line.
 * @param context The context the error is in.
 * @param error The error.
 * @param limits The limits.
 * @returns Returns the words.
 */
function errorText(
  context: QuickJSContext,
  error: QuickJSHandle,
  limits: ScriptSandboxLimits,
): string {
  const dumped: unknown = context.dump(error);
  const value: Record<string, unknown> =
    typeof dumped === 'object' && dumped !== null ? (dumped as Record<string, unknown>) : {};
  const name: string = typeof value['name'] === 'string' ? value['name'] : 'Error';
  const message: string = typeof value['message'] === 'string' ? value['message'] : String(dumped);
  if (
    (name === 'InternalError' && message === 'interrupted') ||
    message === timeLimitText(limits.timeMs)
  ) {
    return timeLimitText(limits.timeMs);
  }
  if (name === 'InternalError' && message === 'out of memory') {
    return `The script used more than ${limits.memoryBytes / (1024 * 1024)} MB and was stopped.`;
  }
  const line: string | undefined = lineOf(typeof value['stack'] === 'string' ? value['stack'] : '');
  return clip(
    `${name}: ${message}${line === undefined ? '' : ` (line ${line})`}`,
    MAX_SHOWN_VALUE_CHARS,
  );
}

/**
 * Words the time limit having been reached.
 * @param timeMs The limit, in milliseconds.
 * @returns Returns the words.
 */
function timeLimitText(timeMs: number): string {
  return `The script ran for longer than ${timeMs / 1000} s and was stopped.`;
}

/**
 * Finds the line of the script an error's stack points at.
 * @param stack The stack.
 * @returns Returns the line number, or undefined when the stack names none in the script.
 */
function lineOf(stack: string): string | undefined {
  const at: number = stack.indexOf(`${SCRIPT_FILE}:`);
  if (at < 0) {
    return undefined;
  }
  let end: number = at + SCRIPT_FILE.length + 1;
  while (end < stack.length && stack[end] >= '0' && stack[end] <= '9') {
    end += 1;
  }
  const digits: string = stack.slice(at + SCRIPT_FILE.length + 1, end);
  return digits === '' ? undefined : digits;
}

/**
 * Describes a host-side error.
 * @param error The error.
 * @returns Returns its message.
 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
