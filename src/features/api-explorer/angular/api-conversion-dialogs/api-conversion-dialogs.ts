import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { CodeField } from '@shared/angular/components/forms/code-field/code-field';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { Textarea } from '@shared/angular/components/forms/textarea/textarea';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Icon } from '@shared/angular/icons/icon';
import { CODE_LANGUAGES, CodeLanguageInfo } from '../api-code/code-languages';
import { ApiConversions, CodeVariables } from '../api-conversions/api-conversions';

/**
 * The API Explorer's Import cURL and Generate Code dialogs, raised from the menu, the ribbon and a
 * request's menu in the tree, and drawn here at the view's level so a closed tree panel does not take
 * them with it.
 */
@Component({
  selector: 'app-api-conversion-dialogs',
  imports: [Button, ButtonRow, CodeField, Dropdown, Modal, ModalContent, Textarea],
  templateUrl: './api-conversion-dialogs.html',
  styleUrl: './api-conversion-dialogs.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiConversionDialogs {
  /**
   * Holds the conversions the dialogs show and drive.
   */
  protected readonly conversions: ApiConversions = inject(ApiConversions);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the languages the language picker offers.
   */
  protected readonly languageOptions: readonly DropdownOption[] = CODE_LANGUAGES.map(
    (language: CodeLanguageInfo): DropdownOption => ({ value: language.id, label: language.label }),
  );

  /**
   * Gets the ways variables can be written.
   */
  protected readonly variableOptions: readonly DropdownOption[] = [
    {
      value: 'substitute',
      label: $localize`:Choice in Generate Code that writes the active environment's values in place of variables:Environment Values`,
    },
    {
      value: 'keep',
      label: $localize`:Choice in Generate Code that keeps variables written as {{name}}:Variables as Written`,
    },
  ];

  /**
   * Gets the dialogs' texts, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'importLabel'
      | 'importPlaceholder'
      | 'import'
      | 'cancel'
      | 'codeLabel'
      | 'language'
      | 'variables'
      | 'copy'
      | 'close',
      string
    >
  > = {
    importLabel: $localize`:Accessible name of the Import cURL dialog:Import cURL`,
    importPlaceholder: $localize`:Placeholder of the box a cURL command is pasted into:curl https://api.example.com/orders -H 'Accept: application/json'`,
    import: $localize`:Button that imports a cURL command as a new request:Import`,
    cancel: $localize`:Button that closes a dialog without doing anything:Cancel`,
    codeLabel: $localize`:Accessible name of the Generate Code dialog:Generate Code`,
    language: $localize`:Label of the language picker in Generate Code:Language`,
    variables: $localize`:Label of the picker in Generate Code that says how variables are written:Variables`,
    copy: $localize`:Button that copies generated code to the clipboard:Copy`,
    close: $localize`:Button that closes the Generate Code dialog:Close`,
  };

  /**
   * Sets how the Generate Code dialog writes variables.
   * @param value The choice.
   */
  protected setVariables(value: string): void {
    this.conversions.variables.set(
      value === 'keep' ? 'keep' : ('substitute' satisfies CodeVariables),
    );
  }

  /**
   * Copies the generated code.
   */
  protected copy(): void {
    void this.conversions.copyCode();
  }
}
