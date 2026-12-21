import { DestroyRef, inject, Service } from '@angular/core';
import { AiRuntime } from '@shared/angular/services/ai-runtime/ai-runtime';
import { Log } from '@shared/angular/services/log/log';
import { READ_API_RUN_RESULTS, RUN_API_COLLECTION } from '@shared/api/ai-types';
import { ApiRunner } from './api-runner';
import { clampWhole } from './collection-run';
import { parseTags } from './run-plan';
import { runSummary } from './run-reports';
import {
  MAX_RUN_DELAY_MS,
  MAX_RUN_ITERATIONS,
  type ApiRunReport,
  type ApiRunStep,
} from './run-types';

/**
 * Defines what the run capabilities hand back to the agent.
 */
export interface RunResult {
  /**
   * Gets whether there is a run to report.
   */
  readonly ok: boolean;

  /**
   * Gets why there isn't, when there isn't.
   */
  readonly error?: string;

  /**
   * Gets the run summed up: how it ended, the counts, and what failed and why.
   */
  readonly summary?: string;
}

/**
 * The agent's way into the collection runner (#1670): start a run of a collection or folder, and read
 * the last run's results. The run is the runner's own, so it shows in the run dialog where the user
 * can cancel it, and each send in it is the agent's — checked and asked about as one sent alone is.
 * Results reach the agent as a summary — status codes, checks and what a failed check found, never
 * a whole response body or a variable's value.
 *
 * Provided by the API Explorer view and made with it, so the capabilities live as long as the tab.
 */
@Service()
export class ApiRunnerAgent {
  /**
   * Holds the runner the capabilities drive.
   */
  private readonly runner: ApiRunner = inject(ApiRunner);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Registers the capabilities, and releases them when the tab goes: the registry is the
   * application's, and a stale handler would run a closed tab's collection.
   */
  public constructor() {
    const runtime: AiRuntime = inject(AiRuntime);
    const releases: readonly (() => void)[] = [
      runtime.registerCapability(RUN_API_COLLECTION, (input: unknown): Promise<RunResult> =>
        this.run(input),
      ),
      runtime.registerCapability(READ_API_RUN_RESULTS, (): RunResult => this.read()),
    ];
    inject(DestroyRef).onDestroy((): void => {
      for (const release of releases) {
        release();
      }
    });
  }

  /**
   * Runs a collection or folder for the agent.
   * @param input The arguments: `folder` (an id), and optionally `iterations`, `delay_ms`,
   * `stop_on_failure` and `tags`.
   * @returns Returns a promise resolving the run's summary, or why it couldn't run.
   */
  public async run(input: unknown): Promise<RunResult> {
    const args: Record<string, unknown> =
      typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
    const folder: unknown = args['folder'];
    if (typeof folder !== 'string' || folder === '') {
      return { ok: false, error: 'Say which collection or folder to run, by its id.' };
    }
    const tags: unknown = args['tags'];
    const ran: ApiRunReport | string = await this.runner.runForAgent(folder, {
      iterations: clampWhole(numberOr(args['iterations'], 1), 1, MAX_RUN_ITERATIONS),
      delayMs: clampWhole(numberOr(args['delay_ms'], 0), 0, MAX_RUN_DELAY_MS),
      bail: args['stop_on_failure'] === true,
      tags: Array.isArray(tags)
        ? parseTags(tags.filter((tag: unknown): tag is string => typeof tag === 'string').join(','))
        : [],
    });
    if (typeof ran === 'string') {
      return { ok: false, error: ran };
    }
    this.log.info('api-explorer.runner', 'Agent ran a collection', { end: ran.end });
    return { ok: true, summary: runSummary(ran) };
  }

  /**
   * Reads the last run's results for the agent.
   * @returns Returns the summary, or that nothing has been run.
   */
  public read(): RunResult {
    const report: ApiRunReport | null = this.runner.report();
    if (report === null) {
      return { ok: false, error: 'No collection has been run in this tab yet.' };
    }
    // A run of the user's wasn't masked for the agent as it went: why a send failed can quote what
    // went out, so it is left to the run dialog.
    const shown: ApiRunReport = this.runner.ranByAgent() ? report : withoutErrors(report);
    return {
      ok: true,
      summary: `${this.runner.running() ? 'Still running. So far:\n' : ''}${runSummary(shown)}`,
    };
  }
}

/**
 * Replaces why each step of a run failed with a note that the reason is in the run dialog.
 * @param report The report.
 * @returns Returns the report without the reasons.
 */
export function withoutErrors(report: ApiRunReport): ApiRunReport {
  return {
    ...report,
    steps: report.steps.map((step: ApiRunStep): ApiRunStep =>
      step.error === undefined
        ? step
        : { ...step, error: 'it failed; the reason is shown to the user in the run dialog' },
    ),
  };
}

/**
 * Reads a number the agent passed, or a default when it passed none.
 * @param value The value.
 * @param fallback The default.
 * @returns Returns the number.
 */
function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' ? value : fallback;
}
