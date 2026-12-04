import { readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import type { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import { SCRIPT_TIME_LIMIT_MS } from '@shared/api/api-scripts';

/**
 * Defines QuickJS's WebAssembly once compiled: a `WebAssembly.Module`, which the main process's type
 * library (no DOM) doesn't name. It is only ever handed on, to a worker and then to QuickJS.
 */
export type CompiledQuickJs = object;

/**
 * Defines the one part of the `WebAssembly` global the runner uses.
 */
interface WebAssemblyCompiler {
  /**
   * Compiles a module.
   * @param bytes The module's bytes.
   * @returns Returns a promise resolving the compiled module.
   */
  compile(bytes: Uint8Array): Promise<CompiledQuickJs>;
}

/**
 * The `WebAssembly` global, as far as the runner uses it.
 */
const WEB_ASSEMBLY: WebAssemblyCompiler = (
  globalThis as unknown as { readonly WebAssembly: WebAssemblyCompiler }
).WebAssembly;

/**
 * Defines what runs a request script and resolves what it came to; it never rejects.
 */
export type ScriptRunner = (run: ApiScriptRun) => Promise<ApiScriptOutcome>;

/**
 * Defines what the main process hands a script worker.
 */
export interface ScriptWorkerData {
  /**
   * Gets the run, already checked by the main process.
   */
  readonly run: ApiScriptRun;

  /**
   * Gets QuickJS, compiled once by the main process and shared with each worker.
   */
  readonly module: CompiledQuickJs;
}

/**
 * Defines what options a script worker is started with: what it is handed, and its heap limit.
 */
export type ScriptWorkerOptions = Pick<WorkerOptions, 'workerData' | 'resourceLimits'>;

/**
 * Defines where a worker runner gets its workers and QuickJS from.
 */
export interface ScriptWorkerSources {
  /**
   * Starts a worker running the script worker's code.
   */
  readonly start: (options: ScriptWorkerOptions) => Worker;

  /**
   * Compiles QuickJS.
   */
  readonly module: () => Promise<CompiledQuickJs>;

  /**
   * Gets how long a worker may take, in milliseconds, before it is ended whatever it is doing.
   */
  readonly hardLimitMs?: number;
}

/**
 * How long a worker may take before it is ended: the script's limit, as long again for the `matches`
 * patterns, and room to start the worker and load QuickJS. Past it the worker is stuck somewhere the
 * interrupt can't reach (a huge `JSON.parse`, say), and ending it is the only way out.
 */
const HARD_LIMIT_MS: number = SCRIPT_TIME_LIMIT_MS * 2 + 3000;

/**
 * The most heap a script worker may use, in megabytes. QuickJS has its own 32 MB limit; this bounds
 * what the host side of a run (the copies it makes) can take.
 */
const WORKER_HEAP_MB: number = 256;

/**
 * Builds the outcome of a run that ended without a result.
 * @param error Why.
 * @returns Returns the outcome.
 */
function stopped(error: string): ApiScriptOutcome {
  return {
    tests: [],
    assertions: [],
    console: [],
    consoleCut: false,
    runtime: {},
    edits: [],
    error,
  };
}

/**
 * Makes the runner the API client uses: each run on a worker thread of its own, so the main thread
 * never waits on a script, ended outright if it outlives {@link HARD_LIMIT_MS}.
 *
 * QuickJS's WebAssembly is compiled here, once, and handed to each worker.
 * @param sources How a worker is started, and where QuickJS comes from.
 * @returns Returns the runner.
 */
export function createWorkerRunner(sources: ScriptWorkerSources): ScriptRunner {
  let module: Promise<CompiledQuickJs> | undefined;
  const limit: number = sources.hardLimitMs ?? HARD_LIMIT_MS;
  return async (run: ApiScriptRun): Promise<ApiScriptOutcome> => {
    let worker: Worker;
    try {
      module ??= sources.module();
      const data: ScriptWorkerData = { run, module: await module };
      worker = sources.start({
        workerData: data,
        resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
      });
    } catch (error: unknown) {
      module = undefined;
      return stopped(
        `The script sandbox couldn't be started: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return settle(worker, limit);
  };
}

/**
 * Waits for a worker's outcome, ending it when it takes too long or fails.
 * @param worker The worker.
 * @param limit How long it may take, in milliseconds.
 * @returns Returns a promise resolving the outcome; it never rejects.
 */
function settle(worker: Worker, limit: number): Promise<ApiScriptOutcome> {
  return new Promise<ApiScriptOutcome>((resolve: (outcome: ApiScriptOutcome) => void): void => {
    let done: boolean = false;
    const finish: (outcome: ApiScriptOutcome) => void = (outcome: ApiScriptOutcome): void => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      resolve(outcome);
      void worker.terminate();
    };
    const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
      finish(stopped('The script took too long and was stopped.'));
    }, limit);
    worker.once('message', (outcome: ApiScriptOutcome): void => {
      finish(outcome);
    });
    worker.once('error', (error: Error): void => {
      finish(stopped(`The script was stopped: ${error.message}`));
    });
    worker.once('exit', (): void => {
      finish(stopped('The script was stopped.'));
    });
  });
}

/**
 * Finds the worker's bundle beside the main bundle. In a packaged build that is inside the app's asar
 * archive, which a worker can't be started from, so electron-builder unpacks this one file
 * (`asarUnpack` in electron-builder.yml) and it is started from the unpacked copy. It needs nothing
 * else from the archive: QuickJS's JavaScript is bundled into it, and its WebAssembly is handed over.
 * @returns Returns the path.
 */
export function scriptWorkerPath(): string {
  return join(__dirname, 'api-script-worker.js').replace(
    `${sep}app.asar${sep}`,
    `${sep}app.asar.unpacked${sep}`,
  );
}

/**
 * Makes the runner the application uses: the worker from {@link scriptWorkerPath}, and QuickJS's
 * WebAssembly from its package.
 * @returns Returns the runner.
 */
export function defaultScriptRunner(): ScriptRunner {
  return createWorkerRunner({
    start: (options: ScriptWorkerOptions): Worker => new Worker(scriptWorkerPath(), options),
    module: (): Promise<CompiledQuickJs> =>
      WEB_ASSEMBLY.compile(
        readFileSync(require.resolve('@jitl/quickjs-wasmfile-release-sync/wasm')),
      ),
  });
}
