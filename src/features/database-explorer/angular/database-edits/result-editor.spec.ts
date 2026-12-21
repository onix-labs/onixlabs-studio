import { computed, signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DatabaseValue,
  EditOutcome,
  EditTable,
  ResultSet,
  RowUpdate,
} from '@shared/api/database-engine-protocol';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { DatabaseWorkspace } from '../database-workspace/database-workspace';
import { ResultEditor } from './result-editor';

/**
 * A result read from `users`, keyed by `id`.
 */
const SET: ResultSet = {
  id: 'rs',
  columns: [{ name: 'id' }, { name: 'name' }],
  rows: [
    [1, 'Ada'],
    [2, 'Grace'],
  ],
  totalRows: 2,
  line: 1,
  editable: { table: { name: 'users' }, columns: ['id', 'name'], key: [0] },
};

/**
 * One call the editor made to the workspace.
 */
interface EditCall {
  readonly id: string;
  readonly table: EditTable;
  readonly updates: readonly RowUpdate[];
  readonly apply: boolean;
}

describe('ResultEditor (#1100)', () => {
  let calls: EditCall[];
  let answer: (apply: boolean) => EditOutcome;
  let replaced: ReadonlyMap<number, readonly DatabaseValue[]>[];
  let canEdit: WritableSignal<boolean>;
  let editor: ResultEditor;

  beforeEach(() => {
    calls = [];
    replaced = [];
    answer = (apply: boolean): EditOutcome => ({ statements: [], applied: apply, failed: false });
    canEdit = signal<boolean>(true);
    const workspace: Partial<DatabaseWorkspace> = {
      editRows: (
        id: string,
        table: EditTable,
        updates: readonly RowUpdate[],
        apply: boolean,
      ): Promise<EditOutcome> => {
        calls.push({ id, table, updates, apply });
        return Promise.resolve(answer(apply));
      },
      replaceRows: (
        _id: string,
        _set: string,
        rows: ReadonlyMap<number, readonly DatabaseValue[]>,
      ): void => {
        replaced.push(rows);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        ResultEditor,
        { provide: DatabaseWorkspace, useValue: workspace },
        { provide: Notifications, useValue: { notify: (): void => undefined } },
      ],
    });
    editor = TestBed.inject(ResultEditor);
    editor.attach({
      queryId: computed((): string => 'q1'),
      resultSet: computed((): ResultSet => SET),
      canEdit,
    });
  });

  /**
   * Changes a cell.
   * @param row The row.
   * @param column The column.
   * @param text What is typed.
   */
  function change(row: number, column: number, text: string): void {
    editor.open(row, column);
    editor.setText(text);
    editor.confirm();
  }

  it('isReadOnly_untilTheEngineCanEdit', () => {
    canEdit.set(false);

    editor.open(0, 1);

    expect(editor.target()).toBeUndefined();
    expect(editor.editing()).toBeNull();
  });

  it('opensOnAPendingValue_whenTheCellHasOne', () => {
    change(0, 1, 'Ada L.');

    editor.open(0, 1);

    expect(editor.editing()).toMatchObject({ text: 'Ada L.', isNull: false, nullable: true });
  });

  it('cancel_keepsNothing', () => {
    editor.open(0, 1);
    editor.setText('x');

    editor.cancel();

    expect(editor.count()).toBe(0);
  });

  it('startReview_withNothingPending_opensNothing', async () => {
    await editor.startReview();

    expect(editor.review()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('startReview_whenTheEngineRefuses_saysWhy_andCannotApply', async () => {
    change(0, 1, 'x');
    answer = (): EditOutcome => ({
      statements: [],
      applied: false,
      failed: true,
      message: 'Commit or roll back the open transaction first.',
    });

    await editor.startReview();
    await editor.apply();

    expect(editor.review()).toMatchObject({
      state: 'failed',
      message: 'Commit or roll back the open transaction first.',
    });
    expect(calls.map((call: EditCall): boolean => call.apply)).toEqual([false]);
  });

  it('apply_sendsTheSameChangesTheReviewShowed', async () => {
    change(1, 1, 'Grace H.');
    await editor.startReview();

    await editor.apply();

    expect(calls[1]).toEqual({ ...calls[0], apply: true });
    expect(replaced).toEqual([new Map([[1, [2, 'Grace H.']]])]);
  });

  it('closeReview_isRefusedWhileApplying', async () => {
    change(0, 1, 'x');
    await editor.startReview();

    const applying: Promise<void> = editor.apply();
    editor.closeReview();
    const during: string | undefined = editor.review()?.state;
    await applying;

    expect(during).toBe('applying');
    expect(editor.review()).toBeNull();
  });
});
