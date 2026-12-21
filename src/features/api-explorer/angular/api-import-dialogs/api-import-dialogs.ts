import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { ApiImports } from '../api-imports/api-imports';

/**
 * The report an import ends with: what came across, and each thing that didn't or came across
 * differently. Drawn at the view's level, beside the API Explorer's other dialogs, so a closed tree
 * panel does not take it with it.
 */
@Component({
  selector: 'app-api-import-dialogs',
  imports: [Button, ButtonRow, Modal, ModalContent],
  templateUrl: './api-import-dialogs.html',
  styleUrl: './api-import-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiImportDialogs {
  /**
   * Holds the imports whose report is shown.
   */
  protected readonly imports: ApiImports = inject(ApiImports);

  /**
   * Gets the dialog's texts, marked here because a binding can't be.
   */
  protected readonly text: Readonly<Record<'label' | 'close', string>> = {
    label: $localize`:Accessible name of the dialog that reports what an API import brought in:Import Report`,
    close: $localize`:Button that closes the API import report:Close`,
  };
}
