import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EditParameter } from '@shared/api/database-engine-protocol';
import { CellEditing, EditReview, ResultEditor } from '../result-editor';
import { ResultEditDialogs } from './result-edit-dialogs';

/**
 * The dialogs' protected surface the tests read.
 */
interface DialogInternals {
  parameterLabel(parameter: EditParameter): string;
}

describe('ResultEditDialogs (#1100)', () => {
  let editing: WritableSignal<CellEditing | null>;
  let review: WritableSignal<EditReview | null>;
  let fixture: ComponentFixture<ResultEditDialogs>;

  beforeEach(() => {
    editing = signal<CellEditing | null>(null);
    review = signal<EditReview | null>(null);
    const editor: Partial<ResultEditor> = { editing, review };
    TestBed.configureTestingModule({ imports: [ResultEditDialogs] });
    fixture = TestBed.createComponent(ResultEditDialogs);
    fixture.componentRef.setInput('editor', editor);
    fixture.detectChanges();
  });

  /**
   * Gets the dialogs' internals.
   * @returns Returns them.
   */
  function dialogs(): DialogInternals {
    return fixture.componentInstance as unknown as DialogInternals;
  }

  it('parameterLabel_showsEachValueAsTheEngineBindsIt_withItsKind', () => {
    expect(dialogs().parameterLabel({ name: '$1', value: "O'Brien" })).toBe("'O''Brien' (text)");
    expect(dialogs().parameterLabel({ name: '$2', value: null })).toBe('NULL (null)');
    expect(dialogs().parameterLabel({ name: '$3', value: 42 })).toBe('42 (number)');
    expect(
      dialogs().parameterLabel({
        name: '$4',
        value: { type: 'bigint', value: '9007199254740993' },
      }),
    ).toBe('9007199254740993 (integer)');
  });

  it('opensEachDialog_fromTheEditorsState', () => {
    editing.set({
      row: 0,
      column: 1,
      heading: { name: 'name', type: 'text' },
      text: 'Ada',
      isNull: false,
      nullable: true,
    });
    review.set({
      state: 'failed',
      statements: [
        {
          text: 'UPDATE "users" SET "name" = $1 WHERE "id" = $2',
          parameters: [
            { name: '$1', value: 'Ada L.' },
            { name: '$2', value: 1 },
          ],
        },
      ],
      message: 'Row 1 could not be saved.',
    });

    expect(() => fixture.detectChanges()).not.toThrow();
  });
});
