import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { ApiEnvironment } from '@shared/api/api-client-types';
import type { ApiTestReport } from '@shared/api/api-scripts';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiRunner, type ApiRunData } from '../api-runner/api-runner';
import { totalsOf } from '../api-runner/collection-run';
import type { ApiRunReportFormat } from '../api-runner/run-reports';
import type { ApiRunReport, ApiRunStep } from '../api-runner/run-types';
import { aStep } from '../api-runner/run.testing';
import { ApiRunnerDialogs } from './api-runner-dialogs';

/**
 * The dialog's handlers, which its template binds. The template is left out: the dialog is a modal,
 * which opens a window of its own.
 */
interface DialogHandlers {
  environment(): string | null;
  progress(): string;
  endText(report: ApiRunReport): string;
  countsText(report: ApiRunReport): string;
  dataText(data: ApiRunData): string;
  stepReport(step: ApiRunStep): ApiTestReport | null;
  setIterations(value: number): void;
  setDelay(value: number): void;
  start(): void;
  chooseData(): void;
  save(format: ApiRunReportFormat): void;
}

/**
 * Builds a finished report.
 * @param steps Its steps.
 * @param end How it ended.
 * @returns Returns the report.
 */
function reportOf(
  steps: readonly ApiRunStep[],
  end: ApiRunReport['end'] = 'finished',
): ApiRunReport {
  return {
    name: 'Shop',
    environment: null,
    startedAt: 0,
    durationMs: 1,
    iterations: 1,
    steps,
    skipped: [],
    end,
    totals: totalsOf(steps),
  };
}

describe('ApiRunnerDialogs', () => {
  let dialogs: DialogHandlers;
  let runner: {
    report: WritableSignal<ApiRunReport | null>;
    planned: WritableSignal<number>;
    iterations: WritableSignal<number>;
    delayMs: WritableSignal<number>;
    start: ReturnType<typeof vi.fn>;
    chooseData: ReturnType<typeof vi.fn>;
    saveReport: ReturnType<typeof vi.fn>;
  };
  let environment: WritableSignal<ApiEnvironment | null>;

  beforeEach(() => {
    runner = {
      report: signal<ApiRunReport | null>(null),
      planned: signal<number>(4),
      iterations: signal<number>(1),
      delayMs: signal<number>(0),
      start: vi.fn(() => Promise.resolve(null)),
      chooseData: vi.fn(() => Promise.resolve()),
      saveReport: vi.fn(() => Promise.resolve(true)),
    };
    environment = signal<ApiEnvironment | null>({ id: 'e', name: 'Local', variables: [] });
    TestBed.overrideComponent(ApiRunnerDialogs, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiRunner, useValue: runner },
        { provide: ApiWorkspace, useValue: { activeEnvironment: environment } },
      ],
    });
    const fixture: ComponentFixture<ApiRunnerDialogs> = TestBed.createComponent(ApiRunnerDialogs);
    dialogs = fixture.componentInstance as unknown as DialogHandlers;
  });

  it('environment_namesTheActiveOne_orNone', () => {
    expect(dialogs.environment()).toBe('Local');
    environment.set(null);
    expect(dialogs.environment()).toBeNull();
  });

  it('progress_countsTheSendsMadeOfThosePlanned', () => {
    runner.report.set(reportOf([aStep()]));

    expect(dialogs.progress()).toBe('1 of 4');
  });

  it.each([
    ['finished', [aStep()], 'Every request passed'],
    ['finished', [], 'Nothing ran: no request here has one of those tags'],
    ['finished', [aStep({ passed: false })], 'Some requests failed'],
    ['stopped', [], 'Stopped at the first failure'],
    ['cancelled', [], 'Cancelled'],
  ] as const)('endText_%s', (end, steps, expected: string) => {
    expect(dialogs.endText(reportOf(steps, end))).toBe(expected);
  });

  it('countsText_saysRequestsAndChecksPassed', () => {
    const report: ApiRunReport = reportOf([
      aStep({ tests: [{ name: 't', passed: true }] }),
      aStep({ passed: false }),
    ]);

    expect(dialogs.countsText(report)).toBe('1 of 2 requests passed, 1 of 1 checks passed');
  });

  it('dataText_saysHowManyIterationsTheFileMakes', () => {
    expect(dialogs.dataText({ name: 'u.csv', rows: [{}] })).toBe('u.csv: one row, one iteration');
    expect(dialogs.dataText({ name: 'u.csv', rows: [{}, {}] })).toBe(
      'u.csv: 2 rows, one iteration each',
    );
  });

  it('stepReport_isTheStepsChecks_orNullWithNone', () => {
    expect(dialogs.stepReport(aStep())).toBeNull();
    expect(dialogs.stepReport(aStep({ tests: [{ name: 't', passed: false }] }))).toEqual({
      assertions: [],
      tests: [{ name: 't', passed: false }],
    });
  });

  it('handlers_driveTheRunner', () => {
    dialogs.setIterations(3);
    dialogs.setDelay(200);
    dialogs.start();
    dialogs.chooseData();
    dialogs.save('junit');

    expect(runner.iterations()).toBe(3);
    expect(runner.delayMs()).toBe(200);
    expect(runner.start).toHaveBeenCalled();
    expect(runner.chooseData).toHaveBeenCalled();
    expect(runner.saveReport).toHaveBeenCalledWith('junit');
  });
});
