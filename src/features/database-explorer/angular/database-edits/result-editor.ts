import { computed, inject, Injectable, Signal, signal, WritableSignal } from '@angular/core';
import {
  DatabaseValue,
  EditOutcome,
  EditStatement,
  ResultColumn,
  ResultEditable,
  ResultSet,
} from '@shared/api/database-engine-protocol';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { DatabaseWorkspace } from '../database-workspace/database-workspace';
import {
  canEditCell,
  cellEditText,
  cellKey,
  editTarget,
  parseCellText,
  PendingCell,
  PendingCells,
  pendingUpdates,
  PendingUpdates,
  sameValue,
  savedRows,
} from './result-edits';

/**
 * What the editor edits: the query panel's query, the result set it shows, and whether the
 * connection's engine can edit at all.
 */
export interface ResultEditorSource {
  /**
   * Gets the query's id.
   */
  readonly queryId: Signal<string>;

  /**
   * Gets the result set showing.
   */
  readonly resultSet: Signal<ResultSet | undefined>;

  /**
   * Gets whether the connection's engine declares `edit`.
   */
  readonly canEdit: Signal<boolean>;
}

/**
 * The cell whose value is being edited, and what has been entered so far.
 */
export interface CellEditing {
  /**
   * Gets the row's index.
   */
  readonly row: number;

  /**
   * Gets the column's index.
   */
  readonly column: number;

  /**
   * Gets the column, for the dialog's heading.
   */
  readonly heading: ResultColumn;

  /**
   * Gets the text entered.
   */
  readonly text: string;

  /**
   * Gets whether the cell is to be set to NULL, whatever the text.
   */
  readonly isNull: boolean;

  /**
   * Gets whether the column may hold NULL as far as Studio knows: a key column never does.
   */
  readonly nullable: boolean;
}

/**
 * Where the review of the pending changes has got to.
 *
 * - `preparing` — the engine is writing the statements.
 * - `ready` — the statements are shown, waiting for Apply.
 * - `applying` — they are running.
 * - `failed` — they could not be written, or running them failed and was rolled back.
 */
export type EditReviewState = 'preparing' | 'ready' | 'applying' | 'failed';

/**
 * The review of a result set's pending changes: the exact statements that will run, with their
 * parameters as the engine binds them, before anything is written.
 */
export interface EditReview {
  /**
   * Gets where it has got to.
   */
  readonly state: EditReviewState;

  /**
   * Gets the statements, one per changed row.
   */
  readonly statements: readonly EditStatement[];

  /**
   * Gets why it failed, when it did.
   */
  readonly message?: string;
}

/**
 * Edits the cells of one query panel's results (#1100): which cells can be edited, the pending changes
 * and their marks, and the review that shows the exact statements before Apply runs them.
 *
 * Nothing is written until Apply, and only from the review: the engine writes the parameterised
 * UPDATEs, Studio shows them as they will run, and Apply runs that same set in one transaction. When it
 * fails it is rolled back and the pending changes stay, so they can be corrected and tried again. An
 * agent has no tool that reaches any of this.
 *
 * Provided by the query panel, so each panel has its own, and attached to the panel's query and result
 * set with {@link attach}.
 */
@Injectable()
export class ResultEditor {
  private readonly workspace: DatabaseWorkspace = inject(DatabaseWorkspace);
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds what the editor edits, once attached.
   */
  private readonly source: WritableSignal<ResultEditorSource | null> =
    signal<ResultEditorSource | null>(null);

  /**
   * Holds each result set's pending changes, by the result set's id.
   */
  private readonly pendingBySet: WritableSignal<ReadonlyMap<string, PendingCells>> = signal<
    ReadonlyMap<string, PendingCells>
  >(new Map<string, PendingCells>());

  /**
   * Holds the cell being edited, or null while none is.
   */
  public readonly editing: WritableSignal<CellEditing | null> = signal<CellEditing | null>(null);

  /**
   * Holds the review of the pending changes, or null while it is closed.
   */
  public readonly review: WritableSignal<EditReview | null> = signal<EditReview | null>(null);

  /**
   * Gets where the showing result set's rows can be changed, or undefined while it is read-only.
   */
  public readonly target: Signal<ResultEditable | undefined> = computed(
    (): ResultEditable | undefined => {
      const source: ResultEditorSource | null = this.source();
      return source === null ? undefined : editTarget(source.resultSet(), source.canEdit());
    },
  );

  /**
   * Gets the showing result set's pending changes.
   */
  public readonly pending: Signal<PendingCells> = computed((): PendingCells => {
    const id: string | undefined = this.source()?.resultSet()?.id;
    return (id === undefined ? undefined : this.pendingBySet().get(id)) ?? EMPTY;
  });

  /**
   * Gets how many cells of the showing result set have pending changes.
   */
  public readonly count: Signal<number> = computed((): number => this.pending().size);

  /**
   * Attaches the editor to what it edits.
   * @param source The query, its result set, and whether its engine can edit.
   */
  public attach(source: ResultEditorSource): void {
    this.source.set(source);
  }

  /**
   * Forgets every pending change and closes the dialogs, for when the query runs again and its old
   * results are gone.
   */
  public reset(): void {
    this.pendingBySet.set(new Map<string, PendingCells>());
    this.editing.set(null);
    this.review.set(null);
  }

  /**
   * Determines whether a cell can be edited.
   * @param row The row's index.
   * @param column The column's index.
   * @returns Returns true when it can.
   */
  public canEdit(row: number, column: number): boolean {
    const set: ResultSet | undefined = this.source()?.resultSet();
    const target: ResultEditable | undefined = this.target();
    return set !== undefined && target !== undefined && canEditCell(set, target, row, column);
  }

  /**
   * Gets a cell's pending change.
   * @param row The row's index.
   * @param column The column's index.
   * @returns Returns the change, or undefined when the cell has none.
   */
  public pendingAt(row: number, column: number): PendingCell | undefined {
    return this.pending().get(cellKey(row, column));
  }

  /**
   * Opens the editor on a cell, starting from its pending value or the value the query read.
   * @param row The row's index.
   * @param column The column's index.
   */
  public open(row: number, column: number): void {
    const set: ResultSet | undefined = this.source()?.resultSet();
    const heading: ResultColumn | undefined = set?.columns[column];
    if (set === undefined || heading === undefined || !this.canEdit(row, column)) {
      return;
    }
    const value: DatabaseValue =
      this.pendingAt(row, column)?.value ?? set.rows[row]?.[column] ?? null;
    this.editing.set({
      row,
      column,
      heading,
      text: cellEditText(value),
      isNull: value === null,
      nullable: !(this.target()?.key.includes(column) ?? false),
    });
  }

  /**
   * Records the text entered. Typing means a value, so it turns NULL off.
   * @param text The text.
   */
  public setText(text: string): void {
    this.editing.update((editing: CellEditing | null): CellEditing | null =>
      editing === null ? null : { ...editing, text, isNull: false },
    );
  }

  /**
   * Records whether the cell is to be NULL.
   * @param isNull Whether it is.
   */
  public setNull(isNull: boolean): void {
    this.editing.update((editing: CellEditing | null): CellEditing | null =>
      editing === null ? null : { ...editing, isNull },
    );
  }

  /**
   * Closes the cell editor, keeping what was entered as the cell's pending change; a value the same as
   * the one the query read is no change, and drops any pending one.
   */
  public confirm(): void {
    const editing: CellEditing | null = this.editing();
    const set: ResultSet | undefined = this.source()?.resultSet();
    this.editing.set(null);
    if (editing === null || set === undefined) {
      return;
    }
    const original: DatabaseValue = set.rows[editing.row]?.[editing.column] ?? null;
    const value: PendingCell['value'] =
      editing.isNull && editing.nullable ? null : parseCellText(editing.text, original);
    if (sameValue(value, original)) {
      this.revert(editing.row, editing.column);
      return;
    }
    this.change(set.id, (cells: Map<string, PendingCell>): void => {
      cells.set(cellKey(editing.row, editing.column), {
        row: editing.row,
        column: editing.column,
        value,
      });
    });
  }

  /**
   * Closes the cell editor without changing anything.
   */
  public cancel(): void {
    this.editing.set(null);
  }

  /**
   * Drops a cell's pending change, back to the value the query read.
   * @param row The row's index.
   * @param column The column's index.
   */
  public revert(row: number, column: number): void {
    const id: string | undefined = this.source()?.resultSet()?.id;
    if (id !== undefined) {
      this.change(id, (cells: Map<string, PendingCell>): void => {
        cells.delete(cellKey(row, column));
      });
    }
  }

  /**
   * Drops every pending change of the showing result set.
   */
  public revertAll(): void {
    const id: string | undefined = this.source()?.resultSet()?.id;
    if (id !== undefined) {
      this.change(id, (cells: Map<string, PendingCell>): void => cells.clear());
    }
  }

  /**
   * Opens the review: asks the engine for the exact statements the pending changes become, without
   * running them.
   */
  public async startReview(): Promise<void> {
    const prepared: PreparedEdit | undefined = this.prepare();
    if (prepared === undefined || this.review() !== null) {
      return;
    }
    this.review.set({ state: 'preparing', statements: [] });
    const outcome: EditOutcome = await this.workspace.editRows(
      prepared.queryId,
      prepared.target.table,
      prepared.updates.updates,
      false,
    );
    if (this.review()?.state !== 'preparing') {
      return;
    }
    this.review.set(
      outcome.failed
        ? { state: 'failed', statements: outcome.statements, message: outcome.message }
        : { state: 'ready', statements: outcome.statements },
    );
  }

  /**
   * Applies the pending changes: runs the statements the review showed, in one transaction. On
   * success the grid's rows take the new values and the review closes; on failure everything is
   * rolled back, the review says why, and the pending changes stay.
   */
  public async apply(): Promise<void> {
    const prepared: PreparedEdit | undefined = this.prepare();
    if (prepared === undefined || this.review()?.state !== 'ready') {
      return;
    }
    const statements: readonly EditStatement[] = this.review()?.statements ?? [];
    this.review.set({ state: 'applying', statements });
    const outcome: EditOutcome = await this.workspace.editRows(
      prepared.queryId,
      prepared.target.table,
      prepared.updates.updates,
      true,
    );
    if (!outcome.applied) {
      this.review.set({
        state: 'failed',
        statements,
        message: failureText(outcome, prepared.updates),
      });
      return;
    }
    this.workspace.replaceRows(
      prepared.queryId,
      prepared.set.id,
      savedRows(prepared.set, prepared.pending),
    );
    this.change(prepared.set.id, (cells: Map<string, PendingCell>): void => cells.clear());
    this.review.set(null);
    const rows: number = prepared.updates.rows.length;
    this.notifications.notify({
      severity: 'success',
      title:
        rows === 1
          ? $localize`:Notification once cell edits to one row have been saved:Saved the changes to 1 row`
          : $localize`:Notification once cell edits to several rows have been saved:Saved the changes to ${rows}:count: rows`,
    });
  }

  /**
   * Closes the review without applying anything; the pending changes stay.
   */
  public closeReview(): void {
    if (this.review()?.state !== 'applying') {
      this.review.set(null);
    }
  }

  /**
   * Gathers what an edit of the showing result set needs.
   * @returns Returns it, or undefined when there is nothing to edit.
   */
  private prepare(): PreparedEdit | undefined {
    const source: ResultEditorSource | null = this.source();
    const set: ResultSet | undefined = source?.resultSet();
    const target: ResultEditable | undefined = this.target();
    const pending: PendingCells = this.pending();
    if (source === null || set === undefined || target === undefined || pending.size === 0) {
      return undefined;
    }
    return {
      queryId: source.queryId(),
      set,
      target,
      pending,
      updates: pendingUpdates(set, target, pending),
    };
  }

  /**
   * Changes one result set's pending changes.
   * @param setId The result set's id.
   * @param mutate What to do to a copy of them.
   */
  private change(setId: string, mutate: (cells: Map<string, PendingCell>) => void): void {
    this.pendingBySet.update(
      (sets: ReadonlyMap<string, PendingCells>): ReadonlyMap<string, PendingCells> => {
        const cells: Map<string, PendingCell> = new Map<string, PendingCell>(
          sets.get(setId) ?? EMPTY,
        );
        mutate(cells);
        const next: Map<string, PendingCells> = new Map<string, PendingCells>(sets);
        next.set(setId, cells);
        return next;
      },
    );
  }
}

/**
 * What an edit of the showing result set needs: the query, the result set, where its rows can be
 * changed, its pending changes and the updates they become.
 */
interface PreparedEdit {
  readonly queryId: string;
  readonly set: ResultSet;
  readonly target: ResultEditable;
  readonly pending: PendingCells;
  readonly updates: PendingUpdates;
}

/**
 * No pending changes.
 */
const EMPTY: PendingCells = new Map<string, PendingCell>();

/**
 * Says why applying failed, naming the grid's row when one row's update was the cause.
 * @param outcome What applying came to.
 * @param updates The updates sent, with their rows.
 * @returns Returns the text.
 */
function failureText(outcome: EditOutcome, updates: PendingUpdates): string {
  const message: string =
    outcome.message ??
    $localize`:Shown when saving cell edits failed and the engine gave no reason:The changes could not be saved.`;
  const row: number | undefined =
    outcome.failedUpdate === undefined ? undefined : updates.rows[outcome.failedUpdate];
  const nothing: string = $localize`:Said after saving cell edits failed, so all of them were undone:Nothing was saved.`;
  return row === undefined
    ? `${message} ${nothing}`
    : $localize`:Why saving cell edits failed. The first part names the grid row whose update failed, then the database's reason:Row ${row + 1}:row: could not be saved. ${message}:message: ${nothing}:nothing:`;
}
