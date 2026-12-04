import { describe, expect, it } from 'vitest';
import { ApiScriptOutcome, ApiScriptRun } from '@shared/api/api-scripts';
import { Worker } from 'node:worker_threads';
import {
  createWorkerRunner,
  ScriptRunner,
  ScriptWorkerOptions,
  scriptWorkerPath,
} from './api-script-runner';

/**
 * The smallest valid WebAssembly module, standing in for QuickJS.
 */
const EMPTY_WASM: Uint8Array<ArrayBuffer> = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

/**
 * A run whose script the stand-in workers read.
 */
const RUN: ApiScriptRun = {
  phase: 'post',
  script: 'hello',
  request: { method: 'GET', url: 'https://api.test/', headers: {}, query: {}, body: null },
  variables: {},
  assertions: [],
};

/**
 * Makes a runner whose worker runs the given code.
 * @param code The worker's code.
 * @param hardLimitMs How long it may take.
 * @returns Returns the runner.
 */
function runner(code: string, hardLimitMs: number = 5000): ScriptRunner {
  return createWorkerRunner({
    start: (options: ScriptWorkerOptions): Worker => new Worker(code, { ...options, eval: true }),
    module: (): Promise<WebAssembly.Module> => WebAssembly.compile(EMPTY_WASM),
    hardLimitMs,
  });
}

describe('scriptWorkerPath', () => {
  it('pointsBesideTheMainBundle_andOutOfTheAsar', () => {
    expect(scriptWorkerPath().endsWith('api-script-worker.js')).toBe(true);
    expect(scriptWorkerPath()).not.toMatch(/app\.asar[\\/]/);
  });
});

describe('createWorkerRunner', () => {
  it('run_handsTheWorkerTheRunAndTheModule_andResolvesWhatItSendsBack', async () => {
    const outcome: ApiScriptOutcome = await runner(`
      const { parentPort, workerData } = require('node:worker_threads');
      parentPort.postMessage({
        tests: [{ name: workerData.run.script, passed: workerData.module instanceof WebAssembly.Module }],
        assertions: [], console: [], consoleCut: false, runtime: {}, edits: [],
      });
    `)(RUN);

    expect(outcome.tests).toEqual([{ name: 'hello', passed: true }]);
  });

  it('run_aWorkerThatNeverAnswers_isEndedAtTheHardLimit_withoutHoldingThisThread', async () => {
    let ticks: number = 0;
    const timer: ReturnType<typeof setInterval> = setInterval((): void => {
      ticks += 1;
    }, 20);
    const started: number = Date.now();

    const outcome: ApiScriptOutcome = await runner('while (true) {}', 400)(RUN);
    clearInterval(timer);

    expect(outcome.error).toBe('The script took too long and was stopped.');
    expect(Date.now() - started).toBeLessThan(3000);
    expect(ticks).toBeGreaterThan(5);
  });

  it('run_aWorkerThatThrows_isReportedAsStopped', async () => {
    const outcome: ApiScriptOutcome = await runner("throw new Error('boom');")(RUN);

    expect(outcome.error).toBe('The script was stopped: boom');
  });

  it('run_aWorkerThatExitsWithoutAnswering_isReportedAsStopped', async () => {
    const outcome: ApiScriptOutcome = await runner('process.exit(0);')(RUN);

    expect(outcome.error).toBe('The script was stopped.');
  });

  it('run_whenQuickJsCantBeLoaded_saysSo', async () => {
    const failing: ScriptRunner = createWorkerRunner({
      start: (options: ScriptWorkerOptions): Worker => new Worker('', { ...options, eval: true }),
      module: (): Promise<WebAssembly.Module> => Promise.reject(new Error('no wasm')),
    });

    expect((await failing(RUN)).error).toBe("The script sandbox couldn't be started: no wasm");
  });
});
