import type { ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import type { ApiTestReport } from '@shared/api/api-scripts';
import {
  MAX_RUN_DELAY_MS,
  MAX_RUN_ITERATIONS,
  type ApiRunEnd,
  type ApiRunEntry,
  type ApiRunOptions,
  type ApiRunPlan,
  type ApiRunReport,
  type ApiRunRow,
  type ApiRunSent,
  type ApiRunStep,
  type ApiRunTotals,
} from './run-types';

/**
 * Defines one iteration of a run, as the one sending its requests is told it.
 */
export interface ApiRunIteration {
  /**
   * Gets which iteration it is, from one.
   */
  readonly index: number;

  /**
   * Gets the data file's row for it, or undefined when the run has no data.
   */
  readonly row?: ApiRunRow;
}

/**
 * Defines what is run: the plan, how, and against which environment.
 */
export interface ApiRunJob {
  /**
   * Gets the requests to send.
   */
  readonly plan: ApiRunPlan;

  /**
   * Gets how the run goes.
   */
  readonly options: ApiRunOptions;

  /**
   * Gets the name of the environment it runs against, or null for none.
   */
  readonly environment: string | null;
}

/**
 * Defines how a run sends its requests, waits between them and says how it is going. The API
 * Explorer sends through its workspace, with the questions a send asks; the command line sends
 * through the transport directly.
 */
export interface ApiRunExecutor {
  /**
   * Sends one request.
   * @param request The request.
   * @param iteration The iteration it is sent in.
   * @returns Returns a promise resolving what it came to; it never rejects.
   */
  send(request: ApiRequest, iteration: ApiRunIteration): Promise<ApiRunSent>;

  /**
   * Waits between two requests.
   * @param ms How long, in milliseconds.
   * @param signal Ends the wait early when the run is cancelled.
   * @returns Returns a promise resolving once the time is up or the run is cancelled.
   */
  wait(ms: number, signal: AbortSignal): Promise<void>;

  /**
   * Says how the run is going, after each send.
   * @param report The report so far.
   */
  progress?(report: ApiRunReport): void;

  /**
   * Gets the time, in epoch milliseconds; the clock by default.
   */
  now?(): number;
}

/**
 * Waits a while, ending early when a signal is raised: how a run waits between requests.
 * @param ms How long, in milliseconds.
 * @param signal Ends the wait early.
 * @returns Returns a promise resolving once the time is up or the signal is raised.
 */
export function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done: () => void = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer: ReturnType<typeof setTimeout> = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });
}

/**
 * Keeps a number within a range, reading anything that isn't a finite number as the lowest.
 * @param value The number.
 * @param low The lowest it may be.
 * @param high The highest it may be.
 * @returns Returns the number, kept within the range and made whole.
 */
export function clampWhole(value: number, low: number, high: number): number {
  return Number.isFinite(value) ? Math.min(high, Math.max(low, Math.floor(value))) : low;
}

/**
 * Works out how many iterations a run makes: one a row when there is data, else as many as asked.
 * @param options How the run goes.
 * @returns Returns the count.
 */
export function iterationCount(options: ApiRunOptions): number {
  return options.data === undefined
    ? clampWhole(options.iterations, 1, MAX_RUN_ITERATIONS)
    : Math.min(options.data.length, MAX_RUN_ITERATIONS);
}

/**
 * Runs a collection or folder: its requests in order, once an iteration, waiting between them, and
 * stopping at the first failure when asked to. Cancelling stops it before the next request; the one
 * under way is the sender's to cancel.
 * @param job What is run.
 * @param executor How its requests are sent.
 * @param signal Cancels the run.
 * @returns Returns a promise resolving what the run came to; it never rejects.
 */
export async function runCollection(
  job: ApiRunJob,
  executor: ApiRunExecutor,
  signal: AbortSignal,
): Promise<ApiRunReport> {
  const now: () => number = (): number => executor.now?.() ?? Date.now();
  const startedAt: number = now();
  const steps: ApiRunStep[] = [];
  const delayMs: number = clampWhole(job.options.delayMs, 0, MAX_RUN_DELAY_MS);
  const iterations: number = iterationCount(job.options);
  let end: ApiRunEnd = 'finished';
  run: for (let index: number = 1; index <= iterations; index += 1) {
    const row: ApiRunRow | undefined = job.options.data?.[index - 1];
    for (const entry of job.plan.entries) {
      if (steps.length > 0 && delayMs > 0) {
        await executor.wait(delayMs, signal);
      }
      if (signal.aborted) {
        end = 'cancelled';
        break run;
      }
      const sent: ApiRunSent = await executor.send(
        entry.request,
        row === undefined ? { index } : { index, row },
      );
      if (signal.aborted && sent.outcome.kind === 'failure' && sent.outcome.cancelled) {
        end = 'cancelled';
        break run;
      }
      const step: ApiRunStep = stepOf(entry, index, sent);
      steps.push(step);
      executor.progress?.(reportOf(job, { steps, startedAt, now: now() }));
      if (job.options.bail && !step.passed) {
        end = 'stopped';
        break run;
      }
    }
  }
  return reportOf(job, { steps, startedAt, now: now(), end });
}

/**
 * Puts a run's report together.
 * @param job What is run.
 * @param state The sends so far, when it started and the time now, and how it ended, if it has.
 * @returns Returns the report.
 */
export function reportOf(
  job: ApiRunJob,
  state: {
    readonly steps: readonly ApiRunStep[];
    readonly startedAt: number;
    readonly now: number;
    readonly end?: ApiRunEnd;
  },
): ApiRunReport {
  return {
    name: job.plan.name,
    environment: job.environment,
    startedAt: state.startedAt,
    durationMs: Math.max(0, state.now - state.startedAt),
    iterations: iterationCount(job.options),
    steps: [...state.steps],
    skipped: job.plan.skipped,
    ...(state.end === undefined ? {} : { end: state.end }),
    totals: totalsOf(state.steps),
  };
}

/**
 * Counts a run's sends and checks, and the ones that failed.
 * @param steps The sends.
 * @returns Returns the counts.
 */
export function totalsOf(steps: readonly ApiRunStep[]): ApiRunTotals {
  let checks: number = 0;
  let failedChecks: number = 0;
  for (const step of steps) {
    const all: readonly { readonly passed: boolean }[] = [...step.assertions, ...step.tests];
    checks += all.length;
    failedChecks += all.filter(
      (check: { readonly passed: boolean }): boolean => !check.passed,
    ).length;
  }
  return {
    requests: steps.length,
    failedRequests: steps.filter((step: ApiRunStep): boolean => !step.passed).length,
    checks,
    failedChecks,
  };
}

/**
 * Says what one send came to as a step of the run.
 * @param entry The request and where it sits.
 * @param iteration Which iteration it was sent in.
 * @param sent What it came to.
 * @returns Returns the step.
 */
export function stepOf(entry: ApiRunEntry, iteration: number, sent: ApiRunSent): ApiRunStep {
  const outcome: HttpOutcome = sent.outcome;
  const report: ApiTestReport | undefined = sent.report;
  const error: string | undefined =
    outcome.kind === 'failure' ? outcome.message : reportProblem(report);
  const checksPassed: boolean = [...(report?.assertions ?? []), ...(report?.tests ?? [])].every(
    (check: { readonly passed: boolean }): boolean => check.passed,
  );
  return {
    iteration,
    requestId: entry.request.id,
    name: entry.request.name,
    folder: entry.folders.join(' / '),
    method: sent.method,
    url: sent.url,
    status: outcome.kind === 'response' ? outcome.status : null,
    statusText: outcome.kind === 'response' ? outcome.statusText : '',
    durationMs: Math.round(
      outcome.kind === 'response' ? outcome.timings.totalMs : outcome.durationMs,
    ),
    ...(error === undefined ? {} : { error }),
    assertions: report?.assertions ?? [],
    tests: report?.tests ?? [],
    passed: outcome.kind === 'response' && error === undefined && checksPassed,
  };
}

/**
 * Says why a response's checks couldn't all be made: a script stopped, or the request's scripts
 * weren't run.
 * @param report How its tests and scripts came out, or undefined.
 * @returns Returns why, or undefined when nothing stood in the way.
 */
function reportProblem(report: ApiTestReport | undefined): string | undefined {
  if (report === undefined) {
    return undefined;
  }
  const stopped: readonly string[] = Object.values(report.errors ?? {}).filter(
    (reason: string | undefined): reason is string => reason !== undefined && reason !== '',
  );
  if (stopped.length > 0) {
    return stopped.join(' ');
  }
  if (report.notAllowed === true || report.unread === true) {
    return $localize`:Shown in an API collection run when a request's scripts did not run because the user did not allow them:Its scripts weren't run, so its tests weren't checked.`;
  }
  return undefined;
}
