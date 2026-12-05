import { inject, Service } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import type {
  ApiGrpcDescription,
  ApiGrpcOutcome,
  ApiGrpcUpdate,
  ResolvedGrpcCall,
  ResolvedGrpcDescribe,
} from '@shared/api/api-grpc-types';
import { Bridge } from '@shared/api/bridge';

/**
 * What every gRPC question comes to outside the desktop application, where there is no engine.
 */
const UNAVAILABLE: string = 'gRPC calls are made only in the desktop application.';

/**
 * The renderer client for the engine's gRPC channels (#1673): a thin, typed wrapper over the generic
 * {@link Bridge}, as `ApiHttp` is for HTTP. Outside Electron each call degrades to a failure rather
 * than throwing.
 */
@Service()
export class ApiGrpcClient {
  /**
   * Holds the IPC transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Describes a server's services.
   * @param request The resolved request and where its services are described.
   * @returns Returns a promise resolving the services, or why there are none; it never rejects.
   */
  public async describe(request: ResolvedGrpcDescribe): Promise<ApiGrpcDescription> {
    this.log.debug('api-explorer.grpc', 'Describing services', { source: request.grpc.source });
    try {
      return (
        (await this.bridge?.invoke<ApiGrpcDescription>(ApiClientChannel.GrpcDescribe, request)) ?? {
          kind: 'failure',
          message: UNAVAILABLE,
        }
      );
    } catch (error: unknown) {
      return { kind: 'failure', message: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Makes a call. What the server sends arrives through {@link onUpdate} while it runs.
   * @param call The call.
   * @returns Returns a promise resolving how it ended; it never rejects.
   */
  public async call(call: ResolvedGrpcCall): Promise<ApiGrpcOutcome> {
    this.log.debug('api-explorer.grpc', 'Starting a call', { id: call.id });
    const failure: (message: string) => ApiGrpcOutcome = (message: string): ApiGrpcOutcome => ({
      kind: 'failure',
      id: call.id,
      message,
      cancelled: false,
      durationMs: 0,
    });
    try {
      return (
        (await this.bridge?.invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, call)) ??
        failure(UNAVAILABLE)
      );
    } catch (error: unknown) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Sends one more message on a streaming call.
   * @param id The call's id.
   * @param message The message, as JSON.
   * @returns Returns a promise resolving once it is sent, or rejecting with why it wasn't.
   */
  public send(id: string, message: string): Promise<void> {
    return this.bridge?.invoke<void>(ApiClientChannel.GrpcSend, id, message) ?? Promise.resolve();
  }

  /**
   * Ends what the client sends on a streaming call.
   * @param id The call's id.
   */
  public end(id: string): void {
    this.bridge?.send(ApiClientChannel.GrpcEnd, id);
  }

  /**
   * Cancels a call, or a description still under way. Harmless when it has ended.
   * @param id The call's id.
   */
  public cancel(id: string): void {
    this.log.debug('api-explorer.grpc', 'Cancelling a call', { id });
    this.bridge?.send(ApiClientChannel.GrpcCancel, id);
  }

  /**
   * Listens to every call's metadata and messages, which come in batches.
   * @param listener Hears the call's id and a batch of updates, oldest first.
   * @returns Returns a function that stops listening.
   */
  public onUpdate(listener: (id: string, updates: readonly ApiGrpcUpdate[]) => void): () => void {
    return (
      this.bridge?.on(ApiClientChannel.GrpcUpdate, (...args: unknown[]): void => {
        listener(args[0] as string, args[1] as readonly ApiGrpcUpdate[]);
      }) ?? ((): void => undefined)
    );
  }

  /**
   * Asks the user for `.proto` files in main's dialog.
   * @returns Returns a promise resolving their paths; none when cancelled or outside Electron.
   */
  public async pickProtoFiles(): Promise<readonly string[]> {
    try {
      return (await this.bridge?.invoke<readonly string[]>(ApiClientChannel.PickProtoFiles)) ?? [];
    } catch (error: unknown) {
      this.log.error('api-explorer.grpc', 'Could not choose .proto files', error);
      return [];
    }
  }

  /**
   * Asks the user for a WSDL file in main's dialog, and reads it there.
   * @returns Returns a promise resolving its name and text, or null when cancelled or outside
   * Electron; rejects when it can't be read.
   */
  public async openWsdlFile(): Promise<{ readonly name: string; readonly text: string } | null> {
    return (
      (await this.bridge?.invoke<{ readonly name: string; readonly text: string } | null>(
        ApiClientChannel.OpenWsdlFile,
      )) ?? null
    );
  }
}
