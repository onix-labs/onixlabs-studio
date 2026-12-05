import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Icon } from '@shared/angular/icons/icon';
import type { ApiExample } from '@shared/api/api-client-bytes';
import type { HttpResponse } from '@shared/api/api-client-types';
import { ApiResponseView } from '../api-response-view/api-response-view';
import { responseOfExample } from '../response-body';

/**
 * The Examples tab of a request (#1672): the responses kept on it with Save as Example, each
 * renamed, removed, or shown as the response view shows a response. They are saved with the request
 * in its `*.api.json` file, without any cookie a server set.
 */
@Component({
  selector: 'app-api-examples',
  imports: [ApiResponseView, Button, TextField],
  templateUrl: './api-examples.html',
  styleUrl: './api-examples.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiExamples {
  /**
   * Gets the request's examples.
   */
  public readonly examples: InputSignal<readonly ApiExample[]> =
    input.required<readonly ApiExample[]>();

  /**
   * Gets the request's name, which a saved body's file is named after.
   */
  public readonly requestName: InputSignal<string> = input<string>('');

  /**
   * Raised with the examples as an edit leaves them.
   */
  public readonly examplesChange: OutputEmitterRef<readonly ApiExample[]> =
    output<readonly ApiExample[]>();

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the words of the tab.
   */
  protected readonly text: Readonly<Record<string, string>> = {
    none: $localize`:Shown when a request has no examples:No examples yet. Send the request, then choose Save as Example on its response to keep it here.`,
    name: $localize`:Accessible name of an example's name:Example name`,
    remove: $localize`:Button that removes an example from a request:Remove Example`,
    list: $localize`:Accessible name of a request's list of examples:Examples`,
  };

  /**
   * Holds the identifier of the example chosen, or null for the first.
   */
  protected readonly chosenId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the example shown: the one chosen, else the first.
   */
  protected readonly chosen: Signal<ApiExample | undefined> = computed(
    (): ApiExample | undefined =>
      this.examples().find((example: ApiExample): boolean => example.id === this.chosenId()) ??
      this.examples()[0],
  );

  /**
   * Gets the example shown, as a response.
   */
  protected readonly shown: Signal<HttpResponse | undefined> = computed(
    (): HttpResponse | undefined => {
      const example: ApiExample | undefined = this.chosen();
      return example === undefined ? undefined : responseOfExample(example);
    },
  );

  /**
   * Renames an example.
   * @param id The example's identifier.
   * @param name Its new name.
   */
  protected rename(id: string, name: string): void {
    this.examplesChange.emit(
      this.examples().map((example: ApiExample): ApiExample =>
        example.id === id ? { ...example, name } : example,
      ),
    );
  }

  /**
   * Removes an example.
   * @param id The example's identifier.
   */
  protected remove(id: string): void {
    this.examplesChange.emit(
      this.examples().filter((example: ApiExample): boolean => example.id !== id),
    );
  }
}
