import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { NumberField } from '@shared/angular/components/forms/number-field/number-field';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Toggle } from '@shared/angular/components/forms/toggle/toggle';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Icon } from '@shared/angular/icons/icon';
import type { ApiTestReport } from '@shared/api/api-scripts';
import { ApiTestResults } from '../api-test-results/api-test-results';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiRunner, type ApiRunData } from '../api-runner/api-runner';
import type { ApiRunReportFormat } from '../api-runner/run-reports';
import { MAX_RUN_DELAY_MS, MAX_RUN_ITERATIONS } from '../api-runner/run-types';
import type { ApiRunReport, ApiRunStep } from '../api-runner/run-types';

/**
 * The API Explorer's run dialog (#1670): the options of a collection or folder's run — how many
 * times, a data file, a delay, tags, whether to stop at a failure — and then the run's results, one
 * line a send, as they come. Drawn at the view's level, beside the explorer's other dialogs, so a
 * closed tree panel does not take a run with it.
 */
@Component({
  selector: 'app-api-runner-dialogs',
  imports: [
    AppIcon,
    ApiTestResults,
    Button,
    ButtonRow,
    Modal,
    ModalContent,
    NumberField,
    SettingRow,
    TextField,
    Toggle,
  ],
  templateUrl: './api-runner-dialogs.html',
  styleUrl: './api-runner-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiRunnerDialogs {
  /**
   * Holds the runner the dialog shows and drives.
   */
  protected readonly runner: ApiRunner = inject(ApiRunner);

  /**
   * Holds the workspace, whose active environment a run is against.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the most iterations a run may make.
   */
  protected readonly maxIterations: number = MAX_RUN_ITERATIONS;

  /**
   * Gets the longest delay a run may wait between requests.
   */
  protected readonly maxDelay: number = MAX_RUN_DELAY_MS;

  /**
   * Gets the name of the environment a run is against, or null for none.
   */
  protected readonly environment: Signal<string | null> = computed(
    (): string | null => this.workspace.activeEnvironment()?.name ?? null,
  );

  /**
   * Gets the run's report, or null before its first send.
   */
  protected readonly report: Signal<ApiRunReport | null> = this.runner.report;

  /**
   * Gets how many sends the run has made, out of how many.
   */
  protected readonly progress: Signal<string> = computed((): string => {
    const done: number = this.report()?.steps.length ?? 0;
    const planned: number = this.runner.planned();
    return $localize`:How far an API collection run has got; the placeholders are the sends made and the sends planned:${done}:done: of ${planned}:planned:`;
  });

  /**
   * Gets the dialog's texts, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'label'
      | 'iterations'
      | 'delay'
      | 'tags'
      | 'tagsPlaceholder'
      | 'bail'
      | 'bailDescription'
      | 'chooseData'
      | 'clearData'
      | 'run'
      | 'cancel'
      | 'close'
      | 'again'
      | 'junit'
      | 'json'
      | 'html'
      | 'noResponse',
      string
    >
  > = {
    label: $localize`:Accessible name of the dialog that runs an API collection:Run Collection`,
    iterations: $localize`:Label of how many times an API collection run sends its requests:Iterations`,
    delay: $localize`:Label of how long an API collection run waits between requests, in milliseconds:Delay (ms)`,
    tags: $localize`:Label of the tags an API collection run picks requests by:Tags`,
    tagsPlaceholder: $localize`:Placeholder of the tags an API collection run picks requests by:All requests`,
    bail: $localize`:Label of the switch that stops an API collection run at its first failure:Stop at the First Failure`,
    bailDescription: $localize`:Explains the switch that stops an API collection run at its first failure:Stop the run when a request gets no response or a check fails.`,
    chooseData: $localize`:Button that picks a CSV or JSON data file for an API collection run:Choose Data File…`,
    clearData: $localize`:Button that stops an API collection run using a data file:Remove Data File`,
    run: $localize`:Button that starts an API collection run:Run`,
    cancel: $localize`:Button that cancels an API collection run under way:Cancel Run`,
    close: $localize`:Button that closes the API collection run dialog:Close`,
    again: $localize`:Button that goes back to the options of an API collection run to run it again:Run Again`,
    junit: $localize`:Button that saves an API collection run's report as JUnit XML:Save JUnit…`,
    json: $localize`:Button that saves an API collection run's report as JSON:Save JSON…`,
    html: $localize`:Button that saves an API collection run's report as an HTML page:Save HTML…`,
    noResponse: $localize`:Shown in place of a status code when a request in an API collection run got no response:No response`,
  };

  /**
   * Says how a finished run ended, in words.
   * @param report The report.
   * @returns Returns the words.
   */
  protected endText(report: ApiRunReport): string {
    switch (report.end) {
      case 'cancelled':
        return $localize`:Says an API collection run was cancelled:Cancelled`;
      case 'stopped':
        return $localize`:Says an API collection run stopped at its first failure:Stopped at the first failure`;
      default:
        if (report.totals.requests === 0) {
          return $localize`:Says an API collection run sent nothing because no request in it had one of the tags asked for:Nothing ran: no request here has one of those tags`;
        }
        return report.totals.failedRequests === 0
          ? $localize`:Says every request in an API collection run passed:Every request passed`
          : $localize`:Says some requests in an API collection run failed:Some requests failed`;
    }
  }

  /**
   * Says a run's counts in words.
   * @param report The report.
   * @returns Returns the words.
   */
  protected countsText(report: ApiRunReport): string {
    const passed: number = report.totals.requests - report.totals.failedRequests;
    const requests: number = report.totals.requests;
    const checksPassed: number = report.totals.checks - report.totals.failedChecks;
    const checks: number = report.totals.checks;
    return $localize`:The counts of an API collection run; the placeholders are requests passed, requests sent, checks passed and checks made:${passed}:passed: of ${requests}:requests: requests passed, ${checksPassed}:checksPassed: of ${checks}:checks: checks passed`;
  }

  /**
   * Names the data file a run uses and how many iterations it makes.
   * @param data The data file.
   * @returns Returns the words.
   */
  protected dataText(data: ApiRunData): string {
    const name: string = data.name;
    const rows: number = data.rows.length;
    return rows === 1
      ? $localize`:Names the data file an API collection run uses, which has one row; the placeholder is its name:${name}:name:: one row, one iteration`
      : $localize`:Names the data file an API collection run uses and its rows, one iteration each; the placeholders are its name and how many rows:${name}:name:: ${rows}:rows: rows, one iteration each`;
  }

  /**
   * Gets a step's checks as the results the request's own tab shows, or null when it had none.
   * @param step The step.
   * @returns Returns the results, or null.
   */
  protected stepReport(step: ApiRunStep): ApiTestReport | null {
    return step.assertions.length === 0 && step.tests.length === 0
      ? null
      : { assertions: step.assertions, tests: step.tests };
  }

  /**
   * Sets how many times a run sends its requests.
   * @param value The number typed.
   */
  protected setIterations(value: number): void {
    this.runner.iterations.set(value);
  }

  /**
   * Sets how long a run waits between requests.
   * @param value The number typed.
   */
  protected setDelay(value: number): void {
    this.runner.delayMs.set(value);
  }

  /**
   * Starts the run.
   */
  protected start(): void {
    void this.runner.start();
  }

  /**
   * Asks for a data file.
   */
  protected chooseData(): void {
    void this.runner.chooseData();
  }

  /**
   * Saves the run's report.
   * @param format What to write it as.
   */
  protected save(format: ApiRunReportFormat): void {
    void this.runner.saveReport(format);
  }
}
