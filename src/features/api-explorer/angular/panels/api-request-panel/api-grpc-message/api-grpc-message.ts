import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import type * as MonacoApi from 'monaco-editor';
import { Button } from '@shared/angular/components/forms/button/button';
import { CodeField } from '@shared/angular/components/forms/code-field/code-field';
import { Icon } from '@shared/angular/icons/icon';
import { ApiGrpc, ApiRequest } from '@shared/api/api-client-types';
import type { ApiGrpcMethod } from '@shared/api/api-grpc-types';
import {
  ApiGrpcCalls,
  EMPTY_GRPC,
  findGrpcMethod,
  GrpcCallState,
  GrpcServicesState,
} from '../../../api-grpc/api-grpc-calls';
import { ApiWorkspace } from '../../../api-workspace/api-workspace';
import { streamingText } from '../api-grpc-service/api-grpc-service';

/**
 * A gRPC request's Message section: the message sent, as JSON — the only one of a unary or
 * server-streaming call, the first of a streaming one — and, while a client-streaming or
 * bidirectional call runs, buttons that send the editor's message again and end the stream.
 */
@Component({
  selector: 'app-api-grpc-message',
  imports: [Button, CodeField],
  templateUrl: './api-grpc-message.html',
  styleUrl: '../api-grpc-service/api-grpc-service.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiGrpcMessage {
  /**
   * Gets the gRPC request.
   */
  public readonly request: InputSignal<ApiRequest> = input.required<ApiRequest>();

  /**
   * Emits the message's editor once it is made, so the explorer's Find can search it.
   */
  public readonly editorCreated: OutputEmitterRef<MonacoApi.editor.ICodeEditor> =
    output<MonacoApi.editor.ICodeEditor>();

  /**
   * Holds the tab's gRPC calls.
   */
  private readonly calls: ApiGrpcCalls = inject(ApiGrpcCalls);

  /**
   * Holds the API workspace the request is written to.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds why the last message didn't go, or null when it did.
   */
  protected readonly problem: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the texts of the section, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<'message' | 'example' | 'exampleHint' | 'send' | 'end' | 'streamHint', string>
  > = {
    message: $localize`:Accessible name of a gRPC request's message editor:gRPC message`,
    example: $localize`:Button that fills a gRPC request's message with an example of its method's message:Use Example`,
    exampleHint: $localize`:Tooltip of Use Example:Replace the message with one that has every field of the method's message`,
    send: $localize`:Button that sends the editor's message on a running gRPC stream:Send Message`,
    end: $localize`:Button that ends what the client sends on a gRPC stream:End Stream`,
    streamHint: $localize`:Says how messages are sent on a streaming gRPC call:The message above goes first when the call starts. While it runs, Send Message sends the editor's message again, as it is then; End Stream lets the server finish.`,
  };

  /**
   * Gets the request's gRPC part.
   */
  protected readonly grpc: Signal<ApiGrpc> = computed(
    (): ApiGrpc => this.request().grpc ?? EMPTY_GRPC,
  );

  /**
   * Gets the method the request calls, once its services are loaded.
   */
  protected readonly method: Signal<ApiGrpcMethod | undefined> = computed(
    (): ApiGrpcMethod | undefined => {
      const state: GrpcServicesState | undefined = this.calls.servicesOf(this.request().id);
      return state?.kind === 'ready' ? findGrpcMethod(state.services, this.grpc()) : undefined;
    },
  );

  /**
   * Gets what the method is, in words, once it is known.
   */
  protected readonly methodText: Signal<string> = computed((): string => {
    const method: ApiGrpcMethod | undefined = this.method();
    return method === undefined
      ? ''
      : `${method.inputType} → ${method.outputType}, ${streamingText(method)}`;
  });

  /**
   * Gets the request's call.
   */
  protected readonly call: Signal<GrpcCallState | undefined> = computed(
    (): GrpcCallState | undefined => this.calls.stateOf(this.request().id),
  );

  /**
   * Gets whether more messages may be sent now: a streaming call is running and hasn't ended its
   * side.
   */
  protected readonly streaming: Signal<boolean> = computed((): boolean => {
    const call: GrpcCallState | undefined = this.call();
    return call?.status === 'open' && call.clientStreaming && !call.halfClosed;
  });

  /**
   * Changes the message.
   * @param message The message, as JSON text.
   */
  protected setMessage(message: string): void {
    this.workspace.updateRequest(this.request().id, { grpc: { ...this.grpc(), message } });
  }

  /**
   * Fills the message with an example of the method's.
   */
  protected useExample(): void {
    const method: ApiGrpcMethod | undefined = this.method();
    if (method !== undefined) {
      this.setMessage(method.template);
    }
  }

  /**
   * Sends the editor's message on the running stream.
   * @returns Returns a promise resolving once it is sent, or why not is shown.
   */
  protected async send(): Promise<void> {
    this.problem.set(await this.calls.send(this.request().id, this.grpc().message));
  }

  /**
   * Ends what the client sends.
   */
  protected end(): void {
    this.problem.set(null);
    this.calls.end(this.request().id);
  }
}
