import { inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { DatabaseQuery } from '@shared/api/database-document';
import { Icon } from '@shared/angular/icons/icon';
import { OpenOptions } from '@shared/angular/services/tabs/tab';
import { DockFocus } from '@shared/angular/services/dock-layout/dock-focus';
import { DockPanelRegistry } from '@shared/angular/services/dock-layout/dock-panel-registry';
import { StackNode } from '@shared/angular/services/dock-layout/dock-node';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { firstStackOfRole } from '@shared/angular/services/dock-layout/dock-tree';
import { QueryPanel } from '../panels/query-panel/query-panel';
import { DatabaseWorkspace } from '../database-workspace/database-workspace';
import { ExportFormat } from '../database-export/result-export';

/**
 * What an open query panel offers the ribbon for its results: exporting the result set showing, and
 * copying the grid's selected rows.
 */
export interface QueryResultActions {
  /**
   * Gets whether there is a result set to export: one is showing, and the query is not running.
   */
  readonly canExport: Signal<boolean>;

  /**
   * Gets whether there are selected rows to copy.
   */
  readonly canCopy: Signal<boolean>;

  /**
   * Exports the result set showing to a file the user chooses.
   * @param format The file format.
   */
  exportResult(format: ExportFormat): void;

  /**
   * Copies the selected rows to the clipboard as tab-separated text.
   * @param header Whether a header row of the column names comes first.
   */
  copyRows(header: boolean): void;
}

/**
 * Opens queries into the Database Explorer's well — the same shape as the API Explorer's request
 * opener: a query is a `document`-role dock panel whose id is the query's id, so the well tabs, splits,
 * floats and pops queries out with no knowledge that they are SQL.
 */
@Service()
export class DatabaseQueryOpener {
  private readonly registry: DockPanelRegistry = inject(DockPanelRegistry);
  private readonly dockState: DockState = inject(DockState);
  private readonly dockFocus: DockFocus = inject(DockFocus);
  private readonly workspace: DatabaseWorkspace = inject(DatabaseWorkspace);

  /**
   * Opens a query in the well, activating it when it is already open.
   * @param id The query's id.
   * @param options How to open it; in the background — on an agent's account — it goes in behind the
   * query the user is looking at, and nothing takes focus.
   */
  public open(id: string, options?: OpenOptions): void {
    const background: boolean = options?.background === true;
    const query: DatabaseQuery | undefined = this.workspace.query(id);
    const well: StackNode | null = firstStackOfRole(this.dockState.layout(), 'document');
    if (query === undefined || well === null) {
      return;
    }
    if (this.registry.has(id)) {
      if (!background) {
        this.dockState.setActive(well.id, id);
        this.dockFocus.focus(well.id);
      }
      return;
    }
    this.register(id, query.title);
    this.dockState.tabInto(well.id, id, options);
    if (!background) {
      this.dockFocus.focus(well.id);
    }
  }

  /**
   * Holds how each open query panel runs itself, so the ribbon's Execute runs the panel's selection
   * exactly as the panel's own button does.
   */
  private readonly runners: Map<string, () => void> = new Map<string, () => void>();

  /**
   * Holds how each open query panel runs the statement its caret is in.
   */
  private readonly statementRunners: Map<string, () => void> = new Map<string, () => void>();

  /**
   * Records how an open query panel runs itself.
   * @param id The query's id.
   * @param run Runs the panel's selection, or all of it.
   * @param runStatement Runs the statement the panel's caret is in.
   * @returns Returns a function that forgets it again.
   */
  public attach(id: string, run: () => void, runStatement: () => void): () => void {
    this.runners.set(id, run);
    this.statementRunners.set(id, runStatement);
    return (): void => {
      if (this.runners.get(id) === run) {
        this.runners.delete(id);
        this.statementRunners.delete(id);
      }
    };
  }

  /**
   * Holds how each open query panel explains itself.
   */
  private readonly explainers: Map<string, (analyze: boolean) => void> = new Map<
    string,
    (analyze: boolean) => void
  >();

  /**
   * Records how an open query panel explains itself, so the ribbon's Explain explains the panel's
   * selection exactly as the panel's own button does.
   * @param id The query's id.
   * @param explain Explains the panel's selection, or all of it; analyzing when asked.
   * @returns Returns a function that forgets it again.
   */
  public attachExplain(id: string, explain: (analyze: boolean) => void): () => void {
    this.explainers.set(id, explain);
    return (): void => {
      if (this.explainers.get(id) === explain) {
        this.explainers.delete(id);
      }
    };
  }

  /**
   * Holds what each open query panel offers for its results; a signal, so the ribbon's buttons enable
   * as a panel opens and closes.
   */
  private readonly resultActions: WritableSignal<ReadonlyMap<string, QueryResultActions>> = signal<
    ReadonlyMap<string, QueryResultActions>
  >(new Map<string, QueryResultActions>());

  /**
   * Records what an open query panel offers for its results, so the ribbon's Export and Copy act on
   * the panel exactly as its own menus do.
   * @param id The query's id.
   * @param actions What the panel offers.
   * @returns Returns a function that forgets it again.
   */
  public attachResults(id: string, actions: QueryResultActions): () => void {
    this.resultActions.update(
      (current: ReadonlyMap<string, QueryResultActions>): ReadonlyMap<string, QueryResultActions> =>
        new Map<string, QueryResultActions>(current).set(id, actions),
    );
    return (): void => {
      if (this.resultActions().get(id) !== actions) {
        return;
      }
      this.resultActions.update(
        (
          current: ReadonlyMap<string, QueryResultActions>,
        ): ReadonlyMap<string, QueryResultActions> => {
          const next: Map<string, QueryResultActions> = new Map<string, QueryResultActions>(
            current,
          );
          next.delete(id);
          return next;
        },
      );
    };
  }

  /**
   * Gets what an open query panel offers for its results; read in a reactive context, it follows the
   * panel opening and closing.
   * @param id The query's id.
   * @returns Returns the panel's actions, or undefined when the query has no panel open.
   */
  public results(id: string): QueryResultActions | undefined {
    return this.resultActions().get(id);
  }

  /**
   * Explains an open query as its panel would.
   * @param id The query's id.
   * @param analyze Whether to run the statements and report what actually happened.
   */
  public explain(id: string, analyze: boolean): void {
    this.explainers.get(id)?.(analyze);
  }

  /**
   * Runs an open query as its panel would.
   * @param id The query's id.
   */
  public run(id: string): void {
    this.runners.get(id)?.();
  }

  /**
   * Runs the statement an open query's caret is in, as its panel would.
   * @param id The query's id.
   */
  public runStatement(id: string): void {
    this.statementRunners.get(id)?.();
  }

  /**
   * Re-titles an open query's tab.
   * @param id The query's id.
   * @param title The new title.
   */
  public retitle(id: string, title: string): void {
    if (this.registry.has(id)) {
      this.register(id, title);
    }
  }

  /**
   * Registers a query's panel.
   * @param id The query's id.
   * @param title Its tab title.
   */
  private register(id: string, title: string): void {
    this.registry.register({
      id,
      title,
      icon: Icon.DATABASE_QUERY,
      role: 'document',
      component: QueryPanel,
    });
  }
}
