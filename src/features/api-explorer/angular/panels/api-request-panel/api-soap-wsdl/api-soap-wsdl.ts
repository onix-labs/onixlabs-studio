import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import {
  TextField,
  TextFieldCompleter,
} from '@shared/angular/components/forms/text-field/text-field';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Icon } from '@shared/angular/icons/icon';
import { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { ApiWsdl, WsdlState } from '../../../api-soap/api-wsdl';
import type { WsdlOperation } from '../../../api-soap/wsdl';

/**
 * Determines whether where a WSDL came from is an address, rather than a file's name.
 * @param from Where it came from.
 * @returns Returns true for an `http://` or `https://` address, or one holding a variable.
 */
function isAddress(from: string): boolean {
  return /^https?:\/\//i.test(from) || from.startsWith('{{');
}

/**
 * A SOAP request's WSDL section: a WSDL read from an address — fetched as the request would be sent,
 * after the same questions — or from a file chosen in the main process's dialog, and its operations,
 * each of which can fill the request, or all of which can be added as requests of their own.
 */
@Component({
  selector: 'app-api-soap-wsdl',
  imports: [AppIcon, Button, TextField],
  templateUrl: './api-soap-wsdl.html',
  styleUrl: '../api-grpc-service/api-grpc-service.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiSoapWsdl {
  /**
   * Gets the SOAP request.
   */
  public readonly request: InputSignal<ApiRequest> = input.required<ApiRequest>();

  /**
   * Gets what offers variable names after `{{` in the address field.
   */
  public readonly completer: InputSignal<TextFieldCompleter | null> =
    input<TextFieldCompleter | null>(null);

  /**
   * Holds the WSDLs the tab's requests have read.
   */
  private readonly wsdl: ApiWsdl = inject(ApiWsdl);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the address typed but not yet loaded, or null to show the one last read.
   */
  private readonly typed: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the name of the folder the last Add All made, to say where the requests went.
   */
  protected readonly added: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the texts of the section, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'address'
      | 'load'
      | 'open'
      | 'hint'
      | 'operations'
      | 'none'
      | 'use'
      | 'useHint'
      | 'addAll'
      | 'addAllHint',
      string
    >
  > = {
    address: $localize`:Accessible name and placeholder of the field holding a WSDL's address:WSDL address`,
    load: $localize`:Button that fetches a WSDL from its address:Load`,
    open: $localize`:Button that opens a WSDL file in a dialog:Open File…`,
    hint: $localize`:Says how a WSDL is read:The WSDL is fetched with this request's headers, auth and settings. Schemas in other files are not fetched, and a WSDL with a DOCTYPE is refused.`,
    operations: $localize`:Heading of the list of a WSDL's operations:Operations`,
    none: $localize`:Shown when a WSDL has no SOAP operations:This WSDL has no SOAP 1.1 or 1.2 operations.`,
    use: $localize`:Button that fills a SOAP request from one of a WSDL's operations:Use`,
    useHint: $localize`:Tooltip of the button that fills a SOAP request from a WSDL operation:Fill this request's address, version, action and envelope from this operation`,
    addAll: $localize`:Button that adds a request for every operation of a WSDL:Add All as Requests`,
    addAllHint: $localize`:Tooltip of Add All as Requests:Add a request for each operation, in a new folder beside this request`,
  };

  /**
   * Gets what is known of the request's WSDL.
   */
  protected readonly state: Signal<WsdlState | undefined> = computed((): WsdlState | undefined =>
    this.wsdl.stateOf(this.request().id),
  );

  /**
   * Gets the address shown in the field: what was typed, else the address last read from.
   */
  protected readonly address: Signal<string> = computed((): string => {
    const typed: string | null = this.typed();
    if (typed !== null) {
      return typed;
    }
    const from: string = this.request().soap?.wsdl ?? '';
    return isAddress(from) ? from : '';
  });

  /**
   * Gets the WSDL's operations, once it is read.
   */
  protected readonly operations: Signal<readonly WsdlOperation[]> = computed(
    (): readonly WsdlOperation[] => {
      const state: WsdlState | undefined = this.state();
      return state?.kind === 'ready' ? state.description.operations : [];
    },
  );

  /**
   * Records the address typed.
   * @param value The address.
   */
  protected type(value: string): void {
    this.typed.set(value);
  }

  /**
   * Reads the WSDL at the address shown.
   */
  protected load(): void {
    this.added.set(null);
    void this.wsdl.loadFromUrl(this.request().id, this.address());
  }

  /**
   * Reads a WSDL from a file the user chooses.
   */
  protected open(): void {
    this.added.set(null);
    void this.wsdl.loadFromFile(this.request().id);
  }

  /**
   * Fills the request from an operation.
   * @param operation The operation.
   */
  protected use(operation: WsdlOperation): void {
    void this.wsdl.use(this.request().id, operation);
  }

  /**
   * Adds a request for every operation.
   */
  protected addAll(): void {
    void this.wsdl.addAll(this.request().id).then((folder: ApiFolder | null): void => {
      this.added.set(folder?.name ?? null);
    });
  }

  /**
   * Describes where an operation is, for its row.
   * @param operation The operation.
   * @returns Returns the service, port and version.
   */
  protected whereText(operation: WsdlOperation): string {
    return `${operation.service} / ${operation.port} · SOAP ${operation.version}`;
  }

  /**
   * Says where the last Add All put its requests.
   * @param folder The folder's name.
   * @returns Returns the words.
   */
  protected addedText(folder: string): string {
    return $localize`:Shown after a WSDL's operations were added as requests; the placeholder is the new folder's name:Added to the folder ${folder}:folder:.`;
  }
}
