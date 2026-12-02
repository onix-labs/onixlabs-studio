import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { Icon } from '@shared/angular/icons/icon';
import { ApiCertificates } from '@shared/angular/services/api-certificates/api-certificates';

/**
 * Edits a list of certificate files for the API Explorer (#1674): files are added in the file dialog,
 * never typed, and removed one by one. Used for the authorities in Settings and in a collection's TLS
 * dialog, and, without its Add button, for the files collections have been allowed to use.
 */
@Component({
  selector: 'app-certificate-file-list',
  imports: [Button],
  templateUrl: './certificate-file-list.html',
  styleUrl: './certificate-file-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CertificateFileList {
  /**
   * Gets the files.
   */
  public readonly paths: InputSignal<readonly string[]> = input.required<readonly string[]>();

  /**
   * Gets the label of the Add button, or an empty string for a list nothing is added to.
   */
  public readonly addLabel: InputSignal<string> = input<string>('');

  /**
   * Gets what is shown while the list is empty.
   */
  public readonly emptyText: InputSignal<string> = input<string>('');

  /**
   * Reports the files after an edit.
   */
  public readonly pathsChange: OutputEmitterRef<readonly string[]> = output<readonly string[]>();

  /**
   * Reports a file the user chose in the file dialog.
   */
  public readonly chosen: OutputEmitterRef<string> = output<string>();

  /**
   * Holds the file dialog.
   */
  private readonly files: ApiCertificates = inject(ApiCertificates);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the accessible name of a row's remove button.
   * @param path The file the row lists.
   * @returns Returns the name.
   */
  protected removeLabel(path: string): string {
    return $localize`:Accessible name of the button that removes a certificate file from a list:Remove ${path}:path:`;
  }

  /**
   * Opens the file dialog and adds the chosen file.
   * @returns Returns a promise resolving once the dialog has closed.
   */
  protected async add(): Promise<void> {
    const path: string | null = await this.files.choose();
    if (path === null) {
      return;
    }
    this.chosen.emit(path);
    if (!this.paths().includes(path)) {
      this.pathsChange.emit([...this.paths(), path]);
    }
  }

  /**
   * Removes a file.
   * @param path The file.
   */
  protected remove(path: string): void {
    this.pathsChange.emit(this.paths().filter((entry: string): boolean => entry !== path));
  }
}
