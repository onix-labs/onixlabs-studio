import { ChangeDetectionStrategy, Component, input, InputSignal } from '@angular/core';
import { EditParameter } from '@shared/api/database-engine-protocol';
import { Alert } from '@shared/angular/components/alert/alert';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Textarea } from '@shared/angular/components/forms/textarea/textarea';
import { Toggle } from '@shared/angular/components/forms/toggle/toggle';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Icon } from '@shared/angular/icons/icon';
import { ResultEditor } from '../result-editor';
import { ParameterKind, parameterKind, parameterText } from '../result-edits';

/**
 * The dialogs' own text, marked for translation once and bound by the template.
 */
interface EditDialogText {
  readonly editTitle: string;
  readonly editLabel: string;
  readonly value: string;
  readonly setNull: string;
  readonly keyNotNull: string;
  readonly done: string;
  readonly cancel: string;
  readonly reviewTitle: string;
  readonly reviewLabel: string;
  readonly reviewMessage: string;
  readonly preparing: string;
  readonly applying: string;
  readonly apply: string;
  readonly parameters: string;
}

/**
 * How each kind of bound value is named beside it in the review.
 */
const KIND_LABELS: Readonly<Record<ParameterKind, string>> = {
  null: $localize`:The kind of a NULL value bound to a statement, in the edit review:null`,
  text: $localize`:The kind of a text value bound to a statement, in the edit review:text`,
  number: $localize`:The kind of a number bound to a statement, in the edit review:number`,
  boolean: $localize`:The kind of a true or false value bound to a statement, in the edit review:boolean`,
  integer: $localize`:The kind of a large whole number bound to a statement, in the edit review:integer`,
  date: $localize`:The kind of a date or time bound to a statement, in the edit review:date or time`,
};

/**
 * The results grid's two editing dialogs (#1100): Edit Value, which sets one cell's pending value, and
 * the review, which shows the exact statements the pending changes become — every value a parameter,
 * listed as the engine binds it — with Apply, the one way any of it is written.
 */
@Component({
  selector: 'app-result-edit-dialogs',
  imports: [AppIcon, Alert, Button, ButtonRow, Modal, ModalContent, SettingRow, Textarea, Toggle],
  templateUrl: './result-edit-dialogs.html',
  styleUrl: './result-edit-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ResultEditDialogs {
  /**
   * Gets the editor whose dialogs these are.
   */
  public readonly editor: InputSignal<ResultEditor> = input.required<ResultEditor>();

  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the dialogs' text.
   */
  protected readonly text: EditDialogText = {
    editTitle: $localize`:The title of the dialog changing one value in the results grid:Edit Value`,
    editLabel: $localize`:The accessible name of the dialog changing one value in the results grid:Edit value`,
    value: $localize`:The label of the field holding a cell's new value:Value`,
    setNull: $localize`:A switch setting a cell's new value to NULL:NULL`,
    keyNotNull: $localize`:Why a key column's value cannot be set to NULL:A key column can't be NULL.`,
    done: $localize`:The button keeping a cell's new value as a pending change:Done`,
    cancel: $localize`:Closes a dialog without doing anything:Cancel`,
    reviewTitle: $localize`:The title of the dialog reviewing the statements that save cell edits:Apply Changes?`,
    reviewLabel: $localize`:The accessible name of the dialog reviewing cell edits:Apply changes`,
    reviewMessage: $localize`:Explains the edit review before anything is saved:These statements run together in one transaction. If one fails, or doesn't change exactly one row, none of them is saved.`,
    preparing: $localize`:Shown while the engine writes the statements that save cell edits:Preparing the statements…`,
    applying: $localize`:Shown while the statements that save cell edits run:Saving…`,
    apply: $localize`:The button running the statements that save cell edits:Apply`,
    parameters: $localize`:Introduces the values bound to a statement's placeholders:Parameters`,
  };

  /**
   * Writes a bound value as the review shows it, with its kind.
   * @param parameter The parameter.
   * @returns Returns the text.
   */
  protected parameterLabel(parameter: EditParameter): string {
    return `${parameterText(parameter.value)} (${KIND_LABELS[parameterKind(parameter.value)]})`;
  }
}
