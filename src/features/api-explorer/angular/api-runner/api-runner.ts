import { inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import type { ApiFolder, ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import type { FileInfo, FileTooLarge, FileWriteResult } from '@shared/api/file-channels';
import type { SendOrigin } from '../api-workspace/api-workspace';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import {
  iterationCount,
  runCollection,
  waitFor,
  type ApiRunExecutor,
  type ApiRunIteration,
} from './collection-run';
import { dataFormatOf, parseRunData, RunDataError } from './run-data';
import { parseTags, planRun } from './run-plan';
import { reportFileName, writeRunReport, type ApiRunReportFormat } from './run-reports';
import type { ApiRunOptions, ApiRunPlan, ApiRunReport, ApiRunRow, ApiRunSent } from './run-types';

/**
 * Specifies what the runner's dialog shows: nothing, the options of a run about to start, or a run's
 * results.
 */
export type ApiRunnerStage = 'closed' | 'setup' | 'results';

/**
 * Defines the collection or folder a run is of.
 */
export interface ApiRunTarget {
  /**
   * Gets its identifier.
   */
  readonly folderId: string;

  /**
   * Gets its name.
   */
  readonly name: string;
}

/**
 * Defines a data file chosen for a run.
 */
export interface ApiRunData {
  /**
   * Gets the file's name.
   */
  readonly name: string;

  /**
   * Gets its rows, one iteration each.
   */
  readonly rows: readonly ApiRunRow[];
}

/**
 * Defines what the agent may say of a run it starts. No data file: the agent doesn't choose files.
 */
export type ApiAgentRunOptions = Omit<ApiRunOptions, 'data'>;

/**
 * The API Explorer's collection runner (#1670): runs a collection or folder — its requests in order,
 * once an iteration or once a row of a data file — through the workspace, so each send asks what a
 * send asks and lands in the history and the request's tab as one pressed by hand would. Holds the
 * options the run dialog edits, the run under way, and the last run's results.
 *
 * Provided by the API Explorer view, so each tab runs its own document.
 */
@Service()
export class ApiRunner {
  /**
   * Holds the workspace the requests are sent through.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the file system a data file is read and a report written through.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the notifications a saved or unsaved report is reported through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds what the dialog shows.
   */
  private readonly stageSignal: WritableSignal<ApiRunnerStage> = signal<ApiRunnerStage>('closed');

  /**
   * Holds the collection or folder the dialog is about.
   */
  private readonly targetSignal: WritableSignal<ApiRunTarget | null> = signal<ApiRunTarget | null>(
    null,
  );

  /**
   * Holds the data file chosen, or null.
   */
  private readonly dataSignal: WritableSignal<ApiRunData | null> = signal<ApiRunData | null>(null);

  /**
   * Holds why the data file chosen can't be used, or null.
   */
  private readonly dataErrorSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the run under way, or the last one's results.
   */
  private readonly reportSignal: WritableSignal<ApiRunReport | null> = signal<ApiRunReport | null>(
    null,
  );

  /**
   * Holds whether a run is under way.
   */
  private readonly runningSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the sends a run is yet to make, for the progress it shows.
   */
  private readonly plannedSignal: WritableSignal<number> = signal<number>(0);

  /**
   * Holds what cancels the run under way.
   */
  private controller: AbortController | null = null;

  /**
   * Holds the request being sent, so cancelling the run cancels it too.
   */
  private sending: string | null = null;

  /**
   * Holds the data row the run set last, so what it set can be told from what a script set since.
   */
  private lastRow: ApiRunRow = {};

  /**
   * Gets or sets how many times a run sends its requests, when it has no data file.
   */
  public readonly iterations: WritableSignal<number> = signal<number>(1);

  /**
   * Gets or sets how long a run waits between requests, in milliseconds.
   */
  public readonly delayMs: WritableSignal<number> = signal<number>(0);

  /**
   * Gets or sets a value indicating whether a run stops at its first failure.
   */
  public readonly bail: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets or sets the tags a request needs one of to be run, as typed: separated by commas.
   */
  public readonly tags: WritableSignal<string> = signal<string>('');

  /**
   * Gets what the dialog shows.
   */
  public readonly stage: Signal<ApiRunnerStage> = this.stageSignal.asReadonly();

  /**
   * Gets the collection or folder the dialog is about, or null.
   */
  public readonly target: Signal<ApiRunTarget | null> = this.targetSignal.asReadonly();

  /**
   * Gets the data file chosen, or null.
   */
  public readonly data: Signal<ApiRunData | null> = this.dataSignal.asReadonly();

  /**
   * Gets why the data file chosen can't be used, or null.
   */
  public readonly dataError: Signal<string | null> = this.dataErrorSignal.asReadonly();

  /**
   * Gets the run under way, or the last one's results, or null before the first run.
   */
  public readonly report: Signal<ApiRunReport | null> = this.reportSignal.asReadonly();

  /**
   * Gets a value indicating whether a run is under way.
   */
  public readonly running: Signal<boolean> = this.runningSignal.asReadonly();

  /**
   * Holds whether the last run was the agent's.
   */
  private readonly byAgentSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets a value indicating whether the last run was the agent's: its sends were masked for the
   * agent as they went, and a run of the user's was not.
   */
  public readonly ranByAgent: Signal<boolean> = this.byAgentSignal.asReadonly();

  /**
   * Gets how many sends the run under way makes in all.
   */
  public readonly planned: Signal<number> = this.plannedSignal.asReadonly();

  /**
   * Opens the run dialog for a collection or folder.
   * @param folderId Its identifier.
   * @returns Returns true when it was opened; false when there is no such folder or a run is under
   * way.
   */
  public open(folderId: string): boolean {
    const folder: ApiFolder | undefined = this.workspace
      .folders()
      .find((candidate: ApiFolder): boolean => candidate.id === folderId);
    if (folder === undefined || this.runningSignal()) {
      return false;
    }
    this.targetSignal.set({ folderId, name: folder.name });
    this.stageSignal.set('setup');
    return true;
  }

  /**
   * Goes back from a run's results to its options, to run it again.
   */
  public again(): void {
    if (!this.runningSignal() && this.targetSignal() !== null) {
      this.stageSignal.set('setup');
    }
  }

  /**
   * Closes the dialog, cancelling a run under way.
   */
  public close(): void {
    this.cancel();
    this.stageSignal.set('closed');
  }

  /**
   * Asks for a data file and reads it: a CSV file whose first line names the variables, or a JSON
   * list of objects. Why one can't be used is said in the dialog.
   * @returns Returns a promise resolving once it is read, or the choice is cancelled.
   */
  public async chooseData(): Promise<void> {
    const path: string | null = await this.fileSystem.pickPath('file');
    if (path === null) {
      return;
    }
    // Read only within Large File Size Limit, so a huge file is refused before it is held whole.
    const read: FileInfo | FileTooLarge | null = await this.fileSystem.readWithinLimit(path);
    if (read === null || 'tooLarge' in read) {
      this.dataErrorSignal.set(
        read === null
          ? $localize`:Shown when the data file chosen for an API collection run can't be read:The file couldn't be read.`
          : $localize`:Shown when a data file for an API collection run is too large:The data file is larger than 10 MB.`,
      );
      return;
    }
    const file: FileInfo = read;
    try {
      const rows: readonly ApiRunRow[] = parseRunData(file.content, dataFormatOf(file.name));
      this.dataSignal.set({ name: file.name, rows });
      this.dataErrorSignal.set(null);
    } catch (error: unknown) {
      if (!(error instanceof RunDataError)) {
        throw error;
      }
      this.log.info('api-explorer.runner', 'Data file refused', { message: error.message });
      this.dataSignal.set(null);
      this.dataErrorSignal.set(error.message);
    }
  }

  /**
   * Forgets the data file chosen.
   */
  public clearData(): void {
    this.dataSignal.set(null);
    this.dataErrorSignal.set(null);
  }

  /**
   * Starts the run the dialog is set up for, showing its results as they come.
   * @returns Returns a promise resolving the run's report, or null when there was nothing to run.
   */
  public async start(): Promise<ApiRunReport | null> {
    const target: ApiRunTarget | null = this.targetSignal();
    if (target === null) {
      return null;
    }
    const data: ApiRunData | null = this.dataSignal();
    return this.run(
      target.folderId,
      {
        iterations: this.iterations(),
        delayMs: this.delayMs(),
        bail: this.bail(),
        tags: parseTags(this.tags()),
        ...(data === null ? {} : { data: data.rows }),
      },
      'user',
    );
  }

  /**
   * Runs a collection or folder for the agent. Each send is the agent's, so it is checked and asked
   * about as the agent's own sends are; the results show in the dialog, where the user can cancel it.
   * @param folderId The collection or folder.
   * @param options How the run goes.
   * @returns Returns a promise resolving the run's report, or why it couldn't start.
   */
  public async runForAgent(
    folderId: string,
    options: ApiAgentRunOptions,
  ): Promise<ApiRunReport | string> {
    if (this.runningSignal()) {
      return 'A run is already under way in this tab. Wait for it to finish, or ask the user to cancel it.';
    }
    if (!this.open(folderId)) {
      return `No collection or folder has the id ${folderId}.`;
    }
    return (await this.run(folderId, options, 'agent')) ?? 'There was nothing to run.';
  }

  /**
   * Cancels the run under way, and the request it is sending.
   */
  public cancel(): void {
    this.controller?.abort();
    if (this.sending !== null) {
      this.workspace.cancel(this.sending);
    }
  }

  /**
   * Saves the last run's report to a file the user chooses.
   * @param format What to write it as.
   * @returns Returns a promise resolving true when it was written.
   */
  public async saveReport(format: ApiRunReportFormat): Promise<boolean> {
    const report: ApiRunReport | null = this.reportSignal();
    if (report === null) {
      return false;
    }
    const path: string | null = await this.fileSystem.saveDialog(
      reportFileName(report.name, format),
    );
    if (path === null) {
      return false;
    }
    let result: FileWriteResult;
    try {
      result = await this.fileSystem.write(path, writeRunReport(report, format));
    } catch (error: unknown) {
      this.log.error('api-explorer.runner', 'Report not written', error);
      result = { success: false };
    }
    if (!result.success) {
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Title of the notice when an API collection run's report can't be saved:Couldn’t save the report`,
        detail: $localize`:Detail of the notice when an API collection run's report can't be written:The file couldn’t be written.`,
      });
      return false;
    }
    this.log.info('api-explorer.runner', 'Saved a run report', { path, format });
    return true;
  }

  /**
   * Runs a collection or folder and keeps its report as it goes.
   * @param folderId The collection or folder.
   * @param options How the run goes.
   * @param origin Who asked for it, whose sends each of its sends is.
   * @returns Returns a promise resolving the report, or null when there was nothing to run.
   */
  private async run(
    folderId: string,
    options: ApiRunOptions,
    origin: SendOrigin,
  ): Promise<ApiRunReport | null> {
    const plan: ApiRunPlan | null = planRun(
      { folders: this.workspace.folders(), requests: this.workspace.requests() },
      folderId,
      options.tags,
    );
    if (plan === null || this.runningSignal()) {
      return null;
    }
    const controller: AbortController = new AbortController();
    const before: ReadonlyMap<string, string> = this.workspace.runtimeVariables();
    this.controller = controller;
    this.runningSignal.set(true);
    this.byAgentSignal.set(origin === 'agent');
    this.reportSignal.set(null);
    this.lastRow = {};
    this.plannedSignal.set(plan.entries.length * iterationCount(options));
    this.stageSignal.set('results');
    this.log.info('api-explorer.runner', 'Run started', {
      origin,
      requests: plan.entries.length,
      data: options.data?.length ?? 0,
    });
    try {
      const report: ApiRunReport = await runCollection(
        { plan, options, environment: this.workspace.activeEnvironment()?.name ?? null },
        this.executor(origin),
        controller.signal,
      );
      this.reportSignal.set(report);
      this.log.info('api-explorer.runner', 'Run ended', { end: report.end, ...report.totals });
      return report;
    } finally {
      if (options.data !== undefined) {
        this.restoreRuntime(before, options.data);
      }
      this.controller = null;
      this.sending = null;
      this.runningSignal.set(false);
    }
  }

  /**
   * Builds how a run sends its requests: through the workspace, a data row's values set as runtime
   * variables first, so they win over every other scope for that iteration.
   * @param origin Who asked for the run.
   * @returns Returns the executor.
   */
  private executor(origin: SendOrigin): ApiRunExecutor {
    return {
      send: (request: ApiRequest, iteration: ApiRunIteration): Promise<ApiRunSent> =>
        this.send(request, iteration, origin),
      wait: waitFor,
      progress: (report: ApiRunReport): void => {
        this.reportSignal.set(report);
      },
    };
  }

  /**
   * Sends one request of a run.
   * @param request The request.
   * @param iteration The iteration, with its data row.
   * @param origin Who asked for the run.
   * @returns Returns a promise resolving what it came to.
   */
  private async send(
    request: ApiRequest,
    iteration: ApiRunIteration,
    origin: SendOrigin,
  ): Promise<ApiRunSent> {
    if (iteration.row !== undefined) {
      this.lastRow = iteration.row;
      for (const [name, value] of Object.entries(iteration.row)) {
        this.workspace.setRuntimeVariable(name, value);
      }
    }
    this.sending = request.id;
    const outcome: HttpOutcome = (await this.workspace.send(request.id, origin)) ?? {
      kind: 'failure',
      id: request.id,
      message: $localize`:Shown in an API collection run when a request was deleted while the run was under way:The request is no longer in the document.`,
      cancelled: false,
      durationMs: 0,
    };
    this.sending = null;
    return {
      outcome,
      // A send that stopped short leaves the last send's results in place; they aren't this one's.
      ...(outcome.kind === 'response' ? { report: this.workspace.testReport(request.id) } : {}),
      url: this.workspace.preview(request.url, request),
      method: request.kind === 'graphql' || request.kind === 'soap' ? 'POST' : request.method,
    };
  }

  /**
   * Puts the runtime variables back after a data-driven run: a variable a data row set goes back to
   * what it was before the run, or away, unless a script changed it since.
   * @param before The runtime variables before the run.
   * @param data The data rows.
   */
  private restoreRuntime(before: ReadonlyMap<string, string>, data: readonly ApiRunRow[]): void {
    const last: ApiRunRow = this.lastRow;
    const after: Map<string, string> = new Map<string, string>(this.workspace.runtimeVariables());
    for (const name of new Set<string>(
      data.flatMap((row: ApiRunRow): string[] => Object.keys(row)),
    )) {
      if (after.get(name) !== last[name]) {
        continue;
      }
      const previous: string | undefined = before.get(name);
      if (previous === undefined) {
        after.delete(name);
      } else {
        after.set(name, previous);
      }
    }
    this.workspace.clearRuntimeVariables();
    for (const [name, value] of after) {
      this.workspace.setRuntimeVariable(name, value);
    }
  }
}
