import type { ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import type { ApiAssertionResult } from '@shared/api/api-scripts';
import {
  clampWhole,
  iterationCount,
  runCollection,
  stepOf,
  totalsOf,
  waitFor,
  type ApiRunExecutor,
  type ApiRunIteration,
  type ApiRunJob,
} from './collection-run';
import type {
  ApiRunEntry,
  ApiRunOptions,
  ApiRunReport,
  ApiRunSent,
  ApiRunStep,
  ApiRunTotals,
} from './run-types';
import { aRequest, aResponse, aSend, aStep } from './run.testing';

/**
 * A passing assertion.
 */
const PASSED: ApiAssertionResult = {
  id: 'a1',
  subject: 'res.status',
  operator: 'eq',
  expected: '200',
  passed: true,
};

/**
 * A failing assertion.
 */
const FAILED: ApiAssertionResult = { ...PASSED, id: 'a2', passed: false, actual: '500' };

/**
 * The options of a plain run, once through, no wait.
 */
const ONCE: ApiRunOptions = { iterations: 1, delayMs: 0, bail: false, tags: [] };

/**
 * Builds a job of three requests.
 * @param options How it runs.
 * @returns Returns the job.
 */
function jobOf(options: Partial<ApiRunOptions> = {}): ApiRunJob {
  return {
    plan: {
      name: 'Shop',
      entries: ['login', 'list', 'logout'].map((id: string) => ({
        request: aRequest({ id }),
        folders: id === 'list' ? ['Orders'] : [],
      })),
      skipped: ['stream'],
    },
    options: { ...ONCE, ...options },
    environment: 'Local',
  };
}

/**
 * A stand-in sender that records what it was asked to send and answers from a script.
 */
class FakeExecutor implements ApiRunExecutor {
  /**
   * Holds each send, as the request's id and its iteration.
   */
  public readonly sent: { readonly id: string; readonly iteration: ApiRunIteration }[] = [];

  /**
   * Holds each wait asked for, in milliseconds.
   */
  public readonly waits: number[] = [];

  /**
   * Holds each report the run said it had got to.
   */
  public readonly progressed: ApiRunReport[] = [];

  /**
   * Initializes a new instance of the {@link FakeExecutor} class.
   * @param answer What a send of a request comes to.
   */
  public constructor(private readonly answer: (id: string) => ApiRunSent = () => aSend()) {}

  /**
   * Records a send and answers it.
   * @param request The request.
   * @param iteration Its iteration.
   * @returns Returns a promise resolving the answer.
   */
  public send(request: ApiRequest, iteration: ApiRunIteration): Promise<ApiRunSent> {
    this.sent.push({ id: request.id, iteration });
    return Promise.resolve(this.answer(request.id));
  }

  /**
   * Records a wait.
   * @param ms How long.
   * @returns Returns a promise resolved at once.
   */
  public wait(ms: number): Promise<void> {
    this.waits.push(ms);
    return Promise.resolve();
  }

  /**
   * Records how the run is going.
   * @param report The report so far.
   */
  public progress(report: ApiRunReport): void {
    this.progressed.push(report);
  }

  /**
   * Gets a fixed time.
   * @returns Returns zero.
   */
  public now(): number {
    return 1_000;
  }
}

describe('collection-run', () => {
  it('runCollection_sendsEachRequestInOrder_onceAnIteration', async () => {
    const executor: FakeExecutor = new FakeExecutor();

    await runCollection(jobOf({ iterations: 2 }), executor, new AbortController().signal);

    expect(executor.sent.map((send) => `${send.iteration.index}:${send.id}`)).toEqual([
      '1:login',
      '1:list',
      '1:logout',
      '2:login',
      '2:list',
      '2:logout',
    ]);
  });

  it('runCollection_withData_makesAnIterationARow_andHandsEachItsRow', async () => {
    const executor: FakeExecutor = new FakeExecutor();

    const report: ApiRunReport = await runCollection(
      jobOf({ iterations: 5, data: [{ user: 'ann' }, { user: 'bob' }] }),
      executor,
      new AbortController().signal,
    );

    expect(report.iterations).toBe(2);
    expect(executor.sent.map((send) => send.iteration.row?.['user'])).toEqual([
      'ann',
      'ann',
      'ann',
      'bob',
      'bob',
      'bob',
    ]);
  });

  it('runCollection_waitsBetweenRequests_butNotBeforeTheFirst', async () => {
    const executor: FakeExecutor = new FakeExecutor();

    await runCollection(jobOf({ delayMs: 250 }), executor, new AbortController().signal);

    expect(executor.waits).toEqual([250, 250]);
  });

  it('runCollection_withBail_stopsAtTheFirstFailure', async () => {
    const executor: FakeExecutor = new FakeExecutor((id: string) =>
      id === 'list' ? aSend(aResponse(), { assertions: [FAILED], tests: [] }) : aSend(),
    );

    const report: ApiRunReport = await runCollection(
      jobOf({ bail: true, iterations: 3 }),
      executor,
      new AbortController().signal,
    );

    expect(report.end).toBe('stopped');
    expect(report.steps.map((step: ApiRunStep) => step.requestId)).toEqual(['login', 'list']);
  });

  it('runCollection_withoutBail_goesOnPastAFailure', async () => {
    const executor: FakeExecutor = new FakeExecutor((id: string) =>
      id === 'list'
        ? aSend({ kind: 'failure', id, message: 'ECONNREFUSED', cancelled: false, durationMs: 3 })
        : aSend(),
    );

    const report: ApiRunReport = await runCollection(
      jobOf(),
      executor,
      new AbortController().signal,
    );

    expect(report.end).toBe('finished');
    expect(report.totals).toEqual({ requests: 3, failedRequests: 1, checks: 0, failedChecks: 0 });
  });

  it('runCollection_cancelled_stopsBeforeTheNextRequest_andSaysSo', async () => {
    const controller: AbortController = new AbortController();
    const executor: FakeExecutor = new FakeExecutor((id: string) => {
      if (id === 'list') {
        controller.abort();
      }
      return aSend();
    });

    const report: ApiRunReport = await runCollection(jobOf(), executor, controller.signal);

    expect(report.end).toBe('cancelled');
    expect(report.steps).toHaveLength(2);
  });

  it('runCollection_cancelledMidSend_keepsNoStepForTheCancelledSend', async () => {
    const controller: AbortController = new AbortController();
    const executor: FakeExecutor = new FakeExecutor((id: string) => {
      controller.abort();
      return aSend({ kind: 'failure', id, message: 'Cancelled', cancelled: true, durationMs: 0 });
    });

    const report: ApiRunReport = await runCollection(jobOf(), executor, controller.signal);

    expect(report.end).toBe('cancelled');
    expect(report.steps).toHaveLength(0);
  });

  it('runCollection_saysHowItIsGoing_aftereachSend', async () => {
    const executor: FakeExecutor = new FakeExecutor();

    const report: ApiRunReport = await runCollection(
      jobOf(),
      executor,
      new AbortController().signal,
    );

    expect(executor.progressed.map((progress) => progress.steps.length)).toEqual([1, 2, 3]);
    expect(executor.progressed[0].end).toBeUndefined();
    expect(report).toMatchObject({
      name: 'Shop',
      environment: 'Local',
      startedAt: 1_000,
      durationMs: 0,
      skipped: ['stream'],
    });
  });

  it('stepOf_passes_onlyWhenAResponseCame_andEveryCheckPassed', () => {
    const entry: ApiRunEntry = {
      request: aRequest({ id: 'list', name: 'List' }),
      folders: ['Shop', 'Orders'],
    };

    const passed: ApiRunStep = stepOf(
      entry,
      2,
      aSend(aResponse(200, 12.6), { assertions: [PASSED], tests: [] }),
    );
    const failedCheck: ApiRunStep = stepOf(
      entry,
      1,
      aSend(aResponse(), { assertions: [], tests: [{ name: 't', passed: false }] }),
    );

    expect(passed).toMatchObject({
      iteration: 2,
      name: 'List',
      folder: 'Shop / Orders',
      status: 200,
      durationMs: 13,
      passed: true,
    });
    expect(failedCheck.passed).toBe(false);
  });

  it('stepOf_failsWhenAScriptStopped_orWasntAllowedToRun', () => {
    const entry: ApiRunEntry = { request: aRequest({ id: 'r' }), folders: [] };

    const stopped: ApiRunStep = stepOf(
      entry,
      1,
      aSend(aResponse(), { assertions: [], tests: [], errors: { post: 'boom' } }),
    );
    const notRun: ApiRunStep = stepOf(
      entry,
      1,
      aSend(aResponse(), { assertions: [], tests: [], notAllowed: true }),
    );

    expect(stopped).toMatchObject({ passed: false, error: 'boom' });
    expect(notRun.passed).toBe(false);
    expect(notRun.error).toContain('weren');
  });

  it('stepOf_withNoResponse_saysWhy', () => {
    const outcome: HttpOutcome = {
      kind: 'failure',
      id: 'r',
      message: 'ECONNREFUSED',
      cancelled: false,
      durationMs: 4,
    };

    const step: ApiRunStep = stepOf(
      { request: aRequest({ id: 'r' }), folders: [] },
      1,
      aSend(outcome),
    );

    expect(step).toMatchObject({
      status: null,
      statusText: '',
      error: 'ECONNREFUSED',
      durationMs: 4,
      passed: false,
    });
  });

  it('totalsOf_countsSendsAndChecks', () => {
    const totals: ApiRunTotals = totalsOf([
      aStep({ assertions: [PASSED, FAILED], passed: false }),
      aStep({ tests: [{ name: 't', passed: true }] }),
    ]);

    expect(totals).toEqual({ requests: 2, failedRequests: 1, checks: 3, failedChecks: 1 });
  });

  it('iterationCount_keepsAnAskedCountWithinTheLimits', () => {
    expect(iterationCount({ ...ONCE, iterations: 0 })).toBe(1);
    expect(iterationCount({ ...ONCE, iterations: 5000 })).toBe(1000);
    expect(iterationCount({ ...ONCE, iterations: Number.NaN })).toBe(1);
  });

  it('clampWhole_roundsDown_andKeepsWithinRange', () => {
    expect(clampWhole(2.9, 0, 5)).toBe(2);
    expect(clampWhole(-3, 0, 5)).toBe(0);
  });

  it('waitFor_endsEarly_whenTheRunIsCancelled', async () => {
    const controller: AbortController = new AbortController();
    const waiting: Promise<void> = waitFor(60_000, controller.signal);

    controller.abort();

    await expect(waiting).resolves.toBeUndefined();
  });

  it('waitFor_onACancelledRun_endsAtOnce', async () => {
    const controller: AbortController = new AbortController();
    controller.abort();

    await expect(waitFor(60_000, controller.signal)).resolves.toBeUndefined();
  });

  it('waitFor_endsWhenTheTimeIsUp', async () => {
    vi.useFakeTimers();
    try {
      const waiting: Promise<void> = waitFor(100, new AbortController().signal);
      vi.advanceTimersByTime(100);
      await expect(waiting).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
