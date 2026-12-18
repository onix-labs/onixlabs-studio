import { inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import type { ApiFolder } from '@shared/api/api-client-types';
import type { FileWriteResult } from '@shared/api/file-channels';
import type {
  ApiImportCounts,
  ApiImportOutcome,
  ApiImportResult,
} from '@shared/api/api-import-types';
import { CollectionTree } from '../api-export/collection-tree';
import { OpenApiExport, toOpenApi } from '../api-export/openapi-export';
import { toPostman } from '../api-export/postman-export';
import { toHtmlDocs } from '../api-export/html-docs';
import { toYaml } from '../api-export/yaml-writer';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { failureText, formatLabel, noteText } from './import-report';

/**
 * The most lines of a report the dialog lists; the rest are counted.
 */
const MAX_REPORT_LINES: number = 200;

/**
 * The formats a collection is exported in.
 */
export type ApiExportFormat = 'openapi' | 'postman' | 'html';

/**
 * One line of an import's report as the dialog shows it.
 */
export interface ApiImportReportLine {
  /**
   * Gets what happened.
   */
  readonly text: string;

  /**
   * Gets where in the file it was, or the empty string for the file as a whole.
   */
  readonly where: string;
}

/**
 * An import's report as the dialog shows it.
 */
export interface ApiImportReport {
  /**
   * Gets the name of what was imported.
   */
  readonly name: string;

  /**
   * Gets the kind of file it was.
   */
  readonly format: string;

  /**
   * Gets how much came across.
   */
  readonly counts: ApiImportCounts;

  /**
   * Gets what did not come across, or came across differently.
   */
  readonly lines: readonly ApiImportReportLine[];

  /**
   * Gets how many more there were than the lines listed.
   */
  readonly more: number;
}

/**
 * Builds the report the dialog shows for an import.
 * @param result The import.
 * @returns Returns the report.
 */
export function reportOf(result: ApiImportResult): ApiImportReport {
  return {
    name: result.name,
    format: formatLabel(result.format),
    counts: result.counts,
    lines: result.notes
      .slice(0, MAX_REPORT_LINES)
      .map((note: ApiImportResult['notes'][number]): ApiImportReportLine => ({
        text: noteText(note),
        where: note.where,
      })),
    more: Math.max(0, result.notes.length - MAX_REPORT_LINES) + result.moreNotes,
  };
}

/**
 * Makes a file name out of a collection's name.
 * @param name The name.
 * @returns Returns it with the characters a file name can't hold replaced.
 */
function fileNameOf(name: string): string {
  const printable: string = [...name]
    .map((char: string): string => (char.charCodeAt(0) < 0x20 ? '-' : char))
    .join('');
  return printable.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'collection';
}

/**
 * The API Explorer's import of other tools' files and export of a collection to them.
 *
 * An import is the main process's work: it asks for the file, reads and converts it, and sends back
 * what it became, which is added to the workspace beside what is there. The report of what did not
 * come across is shown at once, so nothing is left out unsaid.
 *
 * An export is made here, from the workspace, and written where the user says.
 *
 * Provided by the API Explorer view, so each tab imports into its own workspace.
 */
@Service()
export class ApiImports {
  /**
   * Holds the workspace imports go into and exports come from.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the bridge to the main process, which reads the files.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the file system an export is written through.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the notifications a failure is reported through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the report being shown, or null.
   */
  private readonly reportSignal: WritableSignal<ApiImportReport | null> =
    signal<ApiImportReport | null>(null);

  /**
   * Holds whether an import is under way, so a second press doesn't open a second dialog.
   */
  private importing: boolean = false;

  /**
   * Gets the report being shown, or null when the dialog is closed.
   */
  public readonly report: Signal<ApiImportReport | null> = this.reportSignal.asReadonly();

  /**
   * Asks for a file, imports it into the workspace and shows the report — or says why it couldn't.
   * @returns Returns a promise resolving the import, or null when it was cancelled or failed.
   */
  public async importFile(): Promise<ApiImportResult | null> {
    if (this.importing) {
      return null;
    }
    this.importing = true;
    let outcome: ApiImportOutcome;
    try {
      outcome = await this.http.importFile();
    } catch (error: unknown) {
      this.log.warn('api-explorer.imports', 'Import failed', { error });
      outcome = { kind: 'failed', code: 'unreadable', detail: '' };
    } finally {
      this.importing = false;
    }
    switch (outcome.kind) {
      case 'cancelled':
        return null;
      case 'failed':
        this.notifications.notify({
          severity: 'error',
          title: $localize`:Title of the notice when a file can't be imported into the API Explorer:Couldn’t import the file`,
          detail: failureText(outcome.code, outcome.detail),
        });
        return null;
      case 'imported':
        this.workspace.addImported(outcome.result);
        this.reportSignal.set(reportOf(outcome.result));
        return outcome.result;
    }
  }

  /**
   * Closes the report.
   */
  public closeReport(): void {
    this.reportSignal.set(null);
  }

  /**
   * Gathers a collection and what is inside it for an export.
   * @param collectionId The collection's identifier.
   * @returns Returns the collection, or null when there is no such collection.
   */
  private treeOf(collectionId: string): CollectionTree | null {
    const collection: ApiFolder | undefined = this.workspace
      .folders()
      .find((folder: ApiFolder): boolean => folder.id === collectionId && folder.parentId === null);
    return collection === undefined
      ? null
      : {
          collection,
          folders: this.workspace.folders(),
          requests: this.workspace.requests(),
          environment: this.workspace.activeEnvironment(),
        };
  }

  /**
   * Exports a collection to a file the user chooses: an OpenAPI 3.1 description (as YAML when the
   * file is named `.yaml` or `.yml`, otherwise JSON), or a Postman 2.1 collection.
   * @param collectionId The collection's identifier.
   * @param format What to export it as.
   * @returns Returns a promise resolving true when the file was written.
   */
  public async exportCollection(collectionId: string, format: ApiExportFormat): Promise<boolean> {
    const tree: CollectionTree | null = this.treeOf(collectionId);
    if (tree === null) {
      return false;
    }
    const base: string = fileNameOf(tree.collection.name);
    const path: string | null = await this.fileSystem.saveDialog(
      format === 'openapi'
        ? `${base}.openapi.yaml`
        : format === 'html'
          ? `${base}.html`
          : `${base}.postman_collection.json`,
    );
    if (path === null) {
      return false;
    }
    let content: string;
    let skipped: readonly string[] = [];
    if (format === 'html') {
      // The collection's documentation as one page that stands alone (#1675).
      content = toHtmlDocs(tree);
    } else if (format === 'openapi') {
      const exported: OpenApiExport = toOpenApi(tree);
      skipped = exported.skipped;
      content = /\.ya?ml$/i.test(path)
        ? toYaml(exported.document)
        : `${JSON.stringify(exported.document, null, 2)}\n`;
    } else {
      content = `${JSON.stringify(toPostman(tree, crypto.randomUUID()), null, 2)}\n`;
    }
    let result: FileWriteResult;
    try {
      result = await this.fileSystem.write(path, content);
    } catch (error: unknown) {
      this.log.warn('api-explorer.imports', 'Export failed', { path, error });
      result = { success: false };
    }
    const name: string = tree.collection.name;
    if (!result.success) {
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Title of the notice when an API collection can't be exported; the placeholder is its name:Couldn’t export ${name}:name:`,
        detail: $localize`:Detail of the notice when an exported API collection can't be written:The file couldn’t be written.`,
      });
      return false;
    }
    this.log.info('api-explorer.imports', 'Exported a collection', { path, format });
    const left: string = skipped.join(', ');
    this.notifications.notify({
      severity: skipped.length === 0 ? 'success' : 'warning',
      title: $localize`:Title of the notice when an API collection has been exported; the placeholder is its name:Exported ${name}:name:`,
      detail:
        skipped.length === 0
          ? path
          : $localize`:Detail of the notice when some requests could not be exported to OpenAPI, which allows one operation per method and path; the placeholder lists their names:Left out, as another request has the same method and path: ${left}:names:`,
    });
    return true;
  }
}
