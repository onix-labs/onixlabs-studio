import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Icon } from '@shared/angular/icons/icon';
import { ApiGrpc, ApiRequest } from '@shared/api/api-client-types';
import type { ApiGrpcMethod, ApiGrpcService as GrpcService } from '@shared/api/api-grpc-types';
import {
  ApiGrpcCalls,
  EMPTY_GRPC,
  findGrpcMethod,
  GrpcServicesState,
} from '../../../api-grpc/api-grpc-calls';
import { ApiGrpcClient } from '../../../api-grpc/api-grpc-client';
import { ApiWorkspace } from '../../../api-workspace/api-workspace';

/**
 * Separates a service's name from a method's in the method picker's values.
 */
const METHOD_SEPARATOR: string = '/';

/**
 * Says which ways a method streams, for the method picker.
 * @param method The method.
 * @returns Returns the words, or an empty string for a unary method.
 */
export function streamingText(
  method: Pick<ApiGrpcMethod, 'clientStreaming' | 'serverStreaming'>,
): string {
  if (method.clientStreaming && method.serverStreaming) {
    return $localize`:Marks a gRPC method where both sides send streams of messages:bidirectional streaming`;
  }
  if (method.clientStreaming) {
    return $localize`:Marks a gRPC method where the client sends a stream of messages:client streaming`;
  }
  return method.serverStreaming
    ? $localize`:Marks a gRPC method where the server answers with a stream of messages:server streaming`
    : $localize`:Marks a gRPC method with one message each way:unary`;
}

/**
 * A gRPC request's Service section: where its services are described — `.proto` files chosen in the
 * main process's dialog, their imports found beside them, or the server's reflection — and the method
 * it calls, picked from the services once they are loaded. Picking a method whose message is still
 * empty fills in an example of it.
 */
@Component({
  selector: 'app-api-grpc-service',
  imports: [AppIcon, Button, Dropdown],
  templateUrl: './api-grpc-service.html',
  styleUrl: './api-grpc-service.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiGrpcServiceSection {
  /**
   * Gets the gRPC request.
   */
  public readonly request: InputSignal<ApiRequest> = input.required<ApiRequest>();

  /**
   * Holds the tab's gRPC calls, which hold each request's services.
   */
  private readonly calls: ApiGrpcCalls = inject(ApiGrpcCalls);

  /**
   * Holds the engine's gRPC client, which shows the `.proto` file dialog.
   */
  private readonly client: ApiGrpcClient = inject(ApiGrpcClient);

  /**
   * Holds the API workspace the request is written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the texts of the section, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'source'
      | 'files'
      | 'noFiles'
      | 'addFiles'
      | 'remove'
      | 'load'
      | 'method'
      | 'pick'
      | 'protoHint'
      | 'reflectionHint'
      | 'loadFirst',
      string
    >
  > = {
    source: $localize`:Label of the picker of where a gRPC request's services are described:Services From`,
    files: $localize`:Heading of a gRPC request's list of .proto files:.proto Files`,
    noFiles: $localize`:Shown when a gRPC request has no .proto files yet:No .proto files chosen yet.`,
    addFiles: $localize`:Button that opens a dialog to choose .proto files:Add Files…`,
    remove: $localize`:Button that removes a .proto file from a gRPC request:Remove`,
    load: $localize`:Button that reads a gRPC request's services from its .proto files or the server:Load Services`,
    method: $localize`:Label of the picker of the gRPC method a request calls:Method`,
    pick: $localize`:Placeholder of the gRPC method picker before one is chosen:Choose a method`,
    protoHint: $localize`:Says how a gRPC request's .proto files are read:Files the chosen ones import are looked for beside them and in the folders above. Google's common types are built in.`,
    reflectionHint: $localize`:Says how a gRPC request's services are learnt by reflection:The server is asked for its services by gRPC reflection, with this request's address, metadata and auth.`,
    loadFirst: $localize`:Shown when a gRPC request's services have not been loaded yet:Load the services to choose a method.`,
  };

  /**
   * Gets where the services are described, for the picker.
   */
  protected readonly sourceOptions: readonly DropdownOption[] = [
    {
      value: 'proto',
      label: $localize`:A gRPC request's services come from .proto files:.proto Files`,
    },
    {
      value: 'reflection',
      label: $localize`:A gRPC request's services come from asking the server:Server Reflection`,
    },
  ];

  /**
   * Gets the request's gRPC part.
   */
  protected readonly grpc: Signal<ApiGrpc> = computed(
    (): ApiGrpc => this.request().grpc ?? EMPTY_GRPC,
  );

  /**
   * Gets what is known of the request's services.
   */
  protected readonly services: Signal<GrpcServicesState | undefined> = computed(
    (): GrpcServicesState | undefined => this.calls.servicesOf(this.request().id),
  );

  /**
   * Gets the methods offered: every method of every loaded service, and the request's own choice
   * when the services haven't been loaded.
   */
  protected readonly methodOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const state: GrpcServicesState | undefined = this.services();
      const grpc: ApiGrpc = this.grpc();
      const options: DropdownOption[] =
        state?.kind === 'ready'
          ? state.services.flatMap((service: GrpcService): DropdownOption[] =>
              service.methods.map((method: ApiGrpcMethod): DropdownOption => ({
                value: `${service.name}${METHOD_SEPARATOR}${method.name}`,
                label: `${service.name} / ${method.name} (${streamingText(method)})`,
              })),
            )
          : [];
      const chosen: string = this.chosen();
      if (
        chosen !== '' &&
        !options.some((option: DropdownOption): boolean => option.value === chosen)
      ) {
        options.unshift({ value: chosen, label: `${grpc.service} / ${grpc.method}` });
      }
      return options;
    },
  );

  /**
   * Gets the picker's value for the request's method.
   */
  protected readonly chosen: Signal<string> = computed((): string => {
    const grpc: ApiGrpc = this.grpc();
    return grpc.service === '' || grpc.method === ''
      ? ''
      : `${grpc.service}${METHOD_SEPARATOR}${grpc.method}`;
  });

  /**
   * Changes where the services are described; those loaded from the other are forgotten.
   * @param value The source picked.
   */
  protected setSource(value: string): void {
    if (value === 'proto' || value === 'reflection') {
      this.update({ source: value });
    }
  }

  /**
   * Asks the user for `.proto` files and adds them to the request.
   * @returns Returns a promise resolving once they are added.
   */
  protected async addFiles(): Promise<void> {
    const paths: readonly string[] = await this.client.pickProtoFiles();
    if (paths.length > 0) {
      this.update({ protoFiles: [...new Set<string>([...this.grpc().protoFiles, ...paths])] });
    }
  }

  /**
   * Removes a `.proto` file from the request.
   * @param path The file's path.
   */
  protected removeFile(path: string): void {
    this.update({
      protoFiles: this.grpc().protoFiles.filter((known: string): boolean => known !== path),
    });
  }

  /**
   * Loads the request's services.
   */
  protected load(): void {
    void this.calls.loadServices(this.request().id);
  }

  /**
   * Chooses the method the request calls. When its message is empty, or is still the example of the
   * method it called before, it becomes an example of the new method's.
   * @param value The picker's value: the service and the method.
   */
  protected setMethod(value: string): void {
    const separator: number = value.lastIndexOf(METHOD_SEPARATOR);
    if (separator <= 0) {
      return;
    }
    const service: string = value.slice(0, separator);
    const method: string = value.slice(separator + 1);
    const state: GrpcServicesState | undefined = this.services();
    const grpc: ApiGrpc = this.grpc();
    const loaded: readonly GrpcService[] = state?.kind === 'ready' ? state.services : [];
    const before: ApiGrpcMethod | undefined = findGrpcMethod(loaded, grpc);
    const after: ApiGrpcMethod | undefined = findGrpcMethod(loaded, { service, method });
    const untouched: boolean =
      ['', '{}'].includes(grpc.message.trim()) || grpc.message === before?.template;
    this.update({
      service,
      method,
      ...(untouched && after !== undefined ? { message: after.template } : {}),
    });
  }

  /**
   * Gets a file's name, for showing it.
   * @param path The file's path.
   * @returns Returns the name.
   */
  protected fileName(path: string): string {
    return path.split(/[\\/]/).pop() ?? path;
  }

  /**
   * Applies a change to the request's gRPC part.
   * @param changes The fields to change.
   */
  private update(changes: Partial<ApiGrpc>): void {
    this.workspace.updateRequest(this.request().id, { grpc: { ...this.grpc(), ...changes } });
  }
}
