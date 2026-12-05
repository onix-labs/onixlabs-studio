import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AiRuntime } from '@shared/angular/services/ai-runtime/ai-runtime';
import { READ_API_RUN_RESULTS, RUN_API_COLLECTION } from '@shared/api/ai-types';
import { ApiRunner, type ApiAgentRunOptions } from './api-runner';
import { ApiRunnerAgent, type RunResult } from './api-runner-agent';
import { totalsOf } from './collection-run';
import type { ApiRunReport } from './run-types';
import { aStep } from './run.testing';

/**
 * A finished run of one passing request.
 */
const REPORT: ApiRunReport = {
  name: 'Shop',
  environment: null,
  startedAt: 0,
  durationMs: 5,
  iterations: 1,
  steps: [aStep()],
  skipped: [],
  end: 'finished',
  totals: totalsOf([aStep()]),
};

describe('ApiRunnerAgent', () => {
  let handlers: Map<string, (input: unknown) => unknown>;
  let released: string[];
  let asked: { folder: string; options: ApiAgentRunOptions }[];
  let answer: ApiRunReport | string;
  let report: WritableSignal<ApiRunReport | null>;
  let running: WritableSignal<boolean>;
  let byAgent: WritableSignal<boolean>;

  beforeEach(() => {
    handlers = new Map<string, (input: unknown) => unknown>();
    released = [];
    asked = [];
    answer = REPORT;
    report = signal<ApiRunReport | null>(null);
    running = signal<boolean>(false);
    byAgent = signal<boolean>(true);
    TestBed.configureTestingModule({
      providers: [
        ApiRunnerAgent,
        {
          provide: AiRuntime,
          useValue: {
            registerCapability: (name: string, handler: (input: unknown) => unknown) => {
              handlers.set(name, handler);
              return (): number => released.push(name);
            },
          },
        },
        {
          provide: ApiRunner,
          useValue: {
            report,
            running,
            ranByAgent: byAgent,
            runForAgent: (
              folder: string,
              options: ApiAgentRunOptions,
            ): Promise<ApiRunReport | string> => {
              asked.push({ folder, options });
              return Promise.resolve(answer);
            },
          },
        },
      ],
    });
    TestBed.inject(ApiRunnerAgent);
  });

  it('constructor_registersBothCapabilities_andReleasesThemWithTheTab', () => {
    expect([...handlers.keys()]).toEqual([RUN_API_COLLECTION, READ_API_RUN_RESULTS]);

    TestBed.resetTestingModule();

    expect(released).toEqual([RUN_API_COLLECTION, READ_API_RUN_RESULTS]);
  });

  it('run_passesTheOptionsOn_keptWithinTheirLimits', async () => {
    const result: RunResult = (await handlers.get(RUN_API_COLLECTION)?.({
      folder: 'shop',
      iterations: 5000,
      delay_ms: -1,
      stop_on_failure: true,
      tags: ['smoke', 3, ' orders '],
    })) as RunResult;

    expect(asked).toEqual([
      {
        folder: 'shop',
        options: { iterations: 1000, delayMs: 0, bail: true, tags: ['smoke', 'orders'] },
      },
    ]);
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Passed: Shop');
  });

  it('run_withNoFolder_refuses', async () => {
    const result: RunResult = (await handlers.get(RUN_API_COLLECTION)?.(null)) as RunResult;

    expect(result.ok).toBe(false);
    expect(result.error).toContain('which collection');
    expect(asked).toEqual([]);
  });

  it('run_thatCantStart_saysWhy', async () => {
    answer = 'No collection or folder has the id x.';

    const result: RunResult = (await handlers.get(RUN_API_COLLECTION)?.({
      folder: 'x',
    })) as RunResult;

    expect(result).toEqual({ ok: false, error: answer });
    expect(asked[0].options).toEqual({ iterations: 1, delayMs: 0, bail: false, tags: [] });
  });

  it('read_beforeARun_saysThereIsNone', () => {
    expect(handlers.get(READ_API_RUN_RESULTS)?.({})).toEqual({
      ok: false,
      error: 'No collection has been run in this tab yet.',
    });
  });

  it('read_ofTheUsersRun_leavesOutWhyEachSendFailed', () => {
    const failed: ApiRunReport = {
      ...REPORT,
      steps: [aStep({ passed: false, status: null, error: 'Bearer abc123 refused' })],
    };
    report.set(failed);
    byAgent.set(false);

    const result: RunResult = handlers.get(READ_API_RUN_RESULTS)?.({}) as RunResult;

    expect(result.summary).not.toContain('abc123');
    expect(result.summary).toContain('the reason is shown to the user in the run dialog');
  });

  it('read_ofTheAgentsRun_keepsWhyEachSendFailed', () => {
    report.set({ ...REPORT, steps: [aStep({ passed: false, error: 'ECONNREFUSED' })] });

    const result: RunResult = handlers.get(READ_API_RUN_RESULTS)?.({}) as RunResult;

    expect(result.summary).toContain('ECONNREFUSED');
  });

  it('read_whileARunIsUnderWay_saysSo', () => {
    report.set(REPORT);
    running.set(true);

    const result: RunResult = handlers.get(READ_API_RUN_RESULTS)?.({}) as RunResult;

    expect(result.summary).toMatch(/^Still running/);
  });
});
