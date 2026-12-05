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
import { Checkbox } from '@shared/angular/components/forms/checkbox/checkbox';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import { type ApiUploadFile, fileNameOf, type HttpFilePart } from '@shared/api/api-client-bytes';
import type { HttpBody } from '@shared/api/api-client-types';
import { ApiHttp } from '../../api-http/api-http';
import { ApiWorkspace } from '../../api-workspace/api-workspace';

/**
 * Edits the files a request's body sends (#1672): the one file of a File body, or the file parts of a
 * form, beneath its text fields. A file is only ever chosen in main's own dialog — a path can't be
 * typed — because a file is read for a send only when the user chose it there.
 */
@Component({
  selector: 'app-api-body-files',
  imports: [Button, Checkbox, TextField],
  templateUrl: './api-body-files.html',
  styleUrl: './api-body-files.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiBodyFiles {
  /**
   * Gets the body whose files are edited: a `binary` or a `form` body.
   */
  public readonly body: InputSignal<HttpBody> = input.required<HttpBody>();

  /**
   * Raised with the body as an edit leaves it.
   */
  public readonly bodyChange: OutputEmitterRef<HttpBody> = output<HttpBody>();

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the request engine's client, whose dialog a file is chosen in.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the workspace, which names the document a file is chosen for.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Gets the words of the editor.
   */
  protected readonly text: Readonly<Record<string, string>> = {
    choose: $localize`:Button that chooses a file for a request to send:Choose File`,
    noFile: $localize`:Shown when a request's file body has no file chosen:No file chosen`,
    fileHint: $localize`:Says how a request's file body is sent:The file is sent as the body, as it is. Its type goes as the Content-Type unless you set one in Headers.`,
    files: $localize`:Heading of a form body's file parts:Files`,
    add: $localize`:Button that adds a file part to a form body:Add File`,
    field: $localize`:Accessible name and placeholder of a form file part's field name:Field name`,
    remove: $localize`:Button that removes a file part from a form body:Remove`,
    filesHint: $localize`:Says how a form's file parts are sent:Files are sent after the fields. Studio only sends a file you chose here.`,
  };

  /**
   * Gets the form's file parts.
   * @returns Returns the parts.
   */
  protected parts(): readonly HttpFilePart[] {
    return this.body().files ?? [];
  }

  /**
   * Gets a file's name from its path, for showing.
   * @param path The path.
   * @returns Returns the name, or that none is chosen.
   */
  protected nameOf(path: string | undefined): string {
    return path === undefined || path === '' ? this.text['noFile'] : fileNameOf(path);
  }

  /**
   * Chooses the file of a File body.
   * @returns Returns a promise resolving once chosen, or once the user cancelled.
   */
  protected async chooseBodyFile(): Promise<void> {
    const chosen: ApiUploadFile | null = await this.http.pickUploadFile(
      this.workspace.uploadScope(),
    );
    if (chosen !== null) {
      this.bodyChange.emit({ ...this.body(), file: chosen.path });
    }
  }

  /**
   * Adds a file part, choosing its file first; the field is named after the file until renamed.
   * @returns Returns a promise resolving once added, or once the user cancelled.
   */
  protected async addPart(): Promise<void> {
    const chosen: ApiUploadFile | null = await this.http.pickUploadFile(
      this.workspace.uploadScope(),
    );
    if (chosen !== null) {
      this.setParts([
        ...this.parts(),
        { id: crypto.randomUUID(), name: 'file', path: chosen.path, enabled: true },
      ]);
    }
  }

  /**
   * Chooses another file for a part.
   * @param id The part's identifier.
   * @returns Returns a promise resolving once chosen, or once the user cancelled.
   */
  protected async choosePartFile(id: string): Promise<void> {
    const chosen: ApiUploadFile | null = await this.http.pickUploadFile(
      this.workspace.uploadScope(),
    );
    if (chosen !== null) {
      this.editPart(id, { path: chosen.path });
    }
  }

  /**
   * Changes a part.
   * @param id The part's identifier.
   * @param changes What changed.
   */
  protected editPart(
    id: string,
    changes: Partial<Pick<HttpFilePart, 'name' | 'path' | 'enabled'>>,
  ): void {
    this.setParts(
      this.parts().map((part: HttpFilePart): HttpFilePart =>
        part.id === id ? { ...part, ...changes } : part,
      ),
    );
  }

  /**
   * Removes a part.
   * @param id The part's identifier.
   */
  protected removePart(id: string): void {
    this.setParts(this.parts().filter((part: HttpFilePart): boolean => part.id !== id));
  }

  /**
   * Raises the body with new file parts.
   * @param parts The parts.
   */
  private setParts(parts: readonly HttpFilePart[]): void {
    this.bodyChange.emit({ ...this.body(), files: parts });
  }
}
