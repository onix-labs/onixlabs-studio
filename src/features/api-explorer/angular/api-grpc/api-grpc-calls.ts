import { DestroyRef, inject, Service, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { MAX_SHOWN_LENGTH } from '@shared/api/api-client-streams';
import { ApiGrpc, ApiRequest, ResolvedHttpRequest } from '@shared/api/api-client-types';
import {
  type ApiGrpcDescription,
  type ApiGrpcMethod,
  type ApiGrpcOutcome,
  type ApiGrpcService,
  type ApiGrpcUpdate,
  grpcStatusName,
} from '@shared/api/api-grpc-types';
import { closeWhenGone, connectionId, keepLatest } from '../api-connections/api-connections';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiGrpcClient } from './api-grpc-client';

/**
 * The most entries a call's log keeps; the oldest are dropped first.
 */
export const MAX_GRPC_ENTRIES: number = 2000;

/**
 * The gRPC part a request starts with when it is made a gRPC request: services from `.proto` files,
 * none chosen yet, and an empty message.
 */
export const EMPTY_GRPC: ApiGrpc = {
  source: 'proto',
  protoFiles: [],
  service: '',
  method: '',
  message: '{}',
};

/**
 * Which way a log entry went: a message sent or received, or a note on the call itself.
 */
export type GrpcDirection = 'sent' | 'received' | 'note';

/**
 * One entry of a call's log.
 */
export interface GrpcLogEntry {
  /**
   * Gets the entry's place in the log, from 1.
   */
  readonly index: number;

  /**
   * Gets which way it went.
   */
  readonly direction: GrpcDirection;

  /**
   * Gets when, in epoch milliseconds.
   */
  readonly at: number;

  /**
   * Gets the message, as JSON, or the note.
   */
  readonly text: string;

  /**
   * Gets the message's size on the wire in bytes, or zero for a sent message or a note.
   */
  readonly bytes: number;

  /**
   * Gets whether the message was cut to what is shown.
   */
  readonly truncated?: boolean;
}

/**
 * Where a request's call stands: being prepared and started, running, or ended.
 */
export type GrpcCallStatus = 'starting' | 'open' | 'ended';

/**
 * A request's gRPC call, as its tab shows it.
 */
export interface GrpcCallState {
  /**
   * Gets the id the engine knows the call by.
   */
  readonly callId: string;

  /**
   * Gets where it stands.
   */
  readonly status: GrpcCallStatus;

  /**
   * Gets whether the client may send more messages while it runs, once it has started.
   */
  readonly clientStreaming: boolean;

  /**
   * Gets whether the client has ended what it sends.
   */
  readonly halfClosed: boolean;

  /**
   * Gets the log, oldest first, up to {@link MAX_GRPC_ENTRIES}.
   */
  readonly log: readonly GrpcLogEntry[];

  /**
   * Gets how many entries there have been, including any dropped.
   */
  readonly count: number;

  /**
   * Gets how the call ended, once it has.
   */
  readonly outcome?: ApiGrpcOutcome;

  /**
   * Gets the address the call went to, after variables: the host its messages' values from this
   * computer are allowed for.
   */
  readonly url?: string;
}

/**
 * What is known of a request's services: being loaded, loaded, or why they couldn't be.
 */
export type GrpcServicesState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly services: readonly ApiGrpcService[]; readonly at: number }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * Finds a method among some services.
 * @param services The services.
 * @param grpc The request's chosen service and method.
 * @returns Returns the method, or undefined when it isn't among them.
 */
export function findGrpcMethod(
  services: readonly ApiGrpcService[],
  grpc: Pick<ApiGrpc, 'service' | 'method'>,
): ApiGrpcMethod | undefined {
  return services
    .find((service: ApiGrpcService): boolean => service.name === grpc.service)
    ?.methods.find((method: ApiGrpcMethod): boolean => method.name === grpc.method);
}

/**
 * Describes how a call ended, for its log: the status's name and details, or why it didn't run.
 * @param outcome How it ended.
 * @returns Returns the note.
 */
export function outcomeNote(outcome: ApiGrpcOutcome): string {
  if (outcome.kind === 'failure') {
    return outcome.cancelled
      ? $localize`:Log entry when a gRPC call was cancelled before it started:Cancelled`
      : outcome.message;
  }
  const status: string = grpcStatusName(outcome.code);
  return outcome.details === '' || outcome.code === 0
    ? $localize`:Log entry when a gRPC call ended; the placeholder is the status, such as OK or NOT_FOUND:Ended with ${status}:status:`
    : $localize`:Log entry when a gRPC call ended with an error; the placeholders are the status and the server's message:Ended with ${status}:status:: ${outcome.details}:details:`;
}

/**
 * The gRPC calls of one API Explorer tab, by the request they were started from, and the services
 * each request has loaded.
 *
 * A call runs in the main process; this holds its log both ways, so a request's tab can be left and
 * come back to. A call is cancelled when its request's tab is closed, the request is deleted, or the
 * API Explorer tab is closed, and when the window it was started in goes.
 */
@Service()
export class ApiGrpcCalls {
  /**
   * Holds the engine's gRPC client.
   */
  private readonly client: ApiGrpcClient = inject(ApiGrpcClient);

  /**
   * Holds the API workspace the requests are read and resolved from.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds each request's call, by request id.
   */
  private readonly states: WritableSignal<ReadonlyMap<string, GrpcCallState>> = signal<
    ReadonlyMap<string, GrpcCallState>
  >(new Map<string, GrpcCallState>());

  /**
   * Holds each request's services, by request id.
   */
  private readonly services: WritableSignal<ReadonlyMap<string, GrpcServicesState>> = signal<
    ReadonlyMap<string, GrpcServicesState>
  >(new Map<string, GrpcServicesState>());

  /**
   * Listens for every call's updates, and cancels this tab's calls when what they belong to goes.
   */
  public constructor() {
    const stop: () => void = this.client.onUpdate(
      (id: string, updates: readonly ApiGrpcUpdate[]): void => {
        this.apply(id, updates);
      },
    );
    inject(DestroyRef).onDestroy(stop);
    closeWhenGone(
      (): readonly string[] =>
        [...this.states().entries()]
          .filter(([, state]: [string, GrpcCallState]): boolean => state.status !== 'ended')
          .map(([id]: [string, GrpcCallState]): string => id),
      (requestId: string): void => {
        this.cancel(requestId);
      },
    );
  }

  /**
   * Gets a request's call. Reactive.
   * @param requestId The request's id.
   * @returns Returns the call, or undefined when none has been made this session.
   */
  public stateOf(requestId: string): GrpcCallState | undefined {
    return this.states().get(requestId);
  }

  /**
   * Gets what is known of a request's services. Reactive.
   * @param requestId The request's id.
   * @returns Returns the state, or undefined when they haven't been loaded this session.
   */
  public servicesOf(requestId: string): GrpcServicesState | undefined {
    return this.services().get(requestId);
  }

  /**
   * Loads a request's services: from its `.proto` files, read in the main process, or from the
   * server's reflection, asked as a request is sent — after the same questions about its values and
   * its collection's files.
   * @param requestId The request's id.
   * @returns Returns a promise resolving once they have loaded, or failed to.
   */
  public async loadServices(requestId: string): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request === undefined) {
      return;
    }
    const grpc: ApiGrpc = request.grpc ?? EMPTY_GRPC;
    this.setServices(requestId, { kind: 'loading' });
    let described: ApiGrpcDescription;
    if (grpc.source === 'proto') {
      // Files on this computer, read in the main process: nothing goes anywhere.
      described = await this.client.describe({
        id: connectionId(),
        method: 'POST',
        url: request.url,
        headers: {},
        body: null,
        timeoutMs: 0,
        followRedirects: false,
        grpc: { source: 'proto', protoFiles: grpc.protoFiles },
      });
    } else {
      const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
        await this.workspace.prepareConnection(request);
      described =
        'failure' in prepared
          ? { kind: 'failure', message: prepared.failure }
          : await this.client.describe({
              ...prepared.resolved,
              grpc: { source: 'reflection', protoFiles: [] },
            });
    }
    this.setServices(
      requestId,
      described.kind === 'described'
        ? { kind: 'ready', services: described.services, at: Date.now() }
        : { kind: 'failed', message: described.message },
    );
    this.log.info('api-explorer.grpc', 'Loaded services', {
      requestId,
      source: grpc.source,
      kind: described.kind,
    });
  }

  /**
   * Starts a request's call, after the same questions a send asks, and logs it until it ends. The log
   * of an earlier call is kept, so a call again reads on from it.
   * @param requestId The request's id.
   * @returns Returns a promise resolving once the call has ended.
   */
  public async start(requestId: string): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    const before: GrpcCallState | undefined = this.stateOf(requestId);
    if (request === undefined || (before !== undefined && before.status !== 'ended')) {
      return;
    }
    const grpc: ApiGrpc = request.grpc ?? EMPTY_GRPC;
    const callId: string = connectionId();
    this.set(requestId, {
      callId,
      status: 'starting',
      clientStreaming: false,
      halfClosed: false,
      log: before?.log ?? [],
      count: before?.count ?? 0,
    });
    const method: string = `${grpc.service}/${grpc.method}`;
    this.note(
      requestId,
      // The preview, which masks a value from this computer rather than showing it in the log.
      $localize`:Log entry when a gRPC call starts; the placeholders are the method and the address:Calling ${method}:method: at ${this.workspace.preview(request.url, request).trim()}:url:…`,
    );
    // Prepared as a send is: its questions, its .env, its values from this computer and its
    // collection's files are all asked about first (#1667).
    const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
      await this.workspace.prepareConnection(request);
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    if (state?.callId !== callId || state.status !== 'starting') {
      // Cancelled while the questions were open.
      return;
    }
    if ('failure' in prepared) {
      this.finish(requestId, callId, {
        kind: 'failure',
        id: callId,
        message: prepared.failure,
        cancelled: prepared.cancelled,
        durationMs: 0,
      });
      return;
    }
    const resolved: ResolvedHttpRequest = prepared.resolved;
    this.set(requestId, { ...state, status: 'open', url: resolved.url });
    if (grpc.message.trim() !== '') {
      this.sent(requestId, this.workspace.preview(grpc.message, request));
    }
    const outcome: ApiGrpcOutcome = await this.client.call({
      ...resolved,
      id: callId,
      grpc: {
        source: grpc.source,
        protoFiles: grpc.protoFiles,
        service: grpc.service,
        method: grpc.method,
      },
    });
    this.finish(requestId, callId, outcome);
  }

  /**
   * Sends one more message on a request's client-streaming or bidirectional call, its `{{variables}}`
   * substituted, and logs it.
   * @param requestId The request's id.
   * @param text The message, as JSON.
   * @returns Returns a promise resolving null once sent, or why it wasn't.
   */
  public async send(requestId: string, text: string): Promise<string | null> {
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (
      state?.status !== 'open' ||
      !state.clientStreaming ||
      state.halfClosed ||
      request === undefined
    ) {
      return $localize`:Shown when a gRPC message is sent while no streaming call is open:Start a streaming call first.`;
    }
    // Every message is prepared as a send is: a value from this computer it carries is allowed for
    // the call's host first.
    const prepared: { readonly text: string } | { readonly failure: string } =
      await this.workspace.prepareMessage(request, text, state.url ?? request.url);
    if ('failure' in prepared) {
      return prepared.failure;
    }
    if (this.stateOf(requestId)?.callId !== state.callId) {
      return $localize`:Shown when a gRPC message is sent while no streaming call is open:Start a streaming call first.`;
    }
    try {
      await this.client.send(state.callId, prepared.text);
    } catch (error: unknown) {
      return error instanceof Error ? error.message : String(error);
    }
    this.sent(requestId, this.workspace.preview(text, request));
    return null;
  }

  /**
   * Ends what the client sends on a request's streaming call, so the server can finish.
   * @param requestId The request's id.
   */
  public end(requestId: string): void {
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    if (state?.status !== 'open' || !state.clientStreaming || state.halfClosed) {
      return;
    }
    this.client.end(state.callId);
    this.set(requestId, { ...state, halfClosed: true });
    this.note(
      requestId,
      $localize`:Log entry when the client has finished sending on a gRPC stream:Finished sending`,
    );
  }

  /**
   * Cancels a request's call, or abandons it while it is starting. Harmless when it has ended.
   * @param requestId The request's id.
   */
  public cancel(requestId: string): void {
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    if (state === undefined || state.status === 'ended') {
      return;
    }
    this.client.cancel(state.callId);
    if (state.status === 'starting') {
      this.finish(requestId, state.callId, {
        kind: 'failure',
        id: state.callId,
        message: '',
        cancelled: true,
        durationMs: 0,
      });
    }
  }

  /**
   * Clears a request's log, leaving its call as it is.
   * @param requestId The request's id.
   */
  public clear(requestId: string): void {
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    if (state !== undefined) {
      this.set(requestId, { ...state, log: [] });
    }
  }

  /**
   * Records how a call ended, if it is still the request's call.
   * @param requestId The request's id.
   * @param callId The call's id.
   * @param outcome How it ended.
   */
  private finish(requestId: string, callId: string, outcome: ApiGrpcOutcome): void {
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    if (state?.callId !== callId || state.status === 'ended') {
      return;
    }
    this.set(requestId, { ...state, status: 'ended', outcome });
    this.note(requestId, outcomeNote(outcome));
    this.log.info('api-explorer.grpc', 'Call ended', {
      requestId,
      kind: outcome.kind,
      ...(outcome.kind === 'status' ? { code: outcome.code } : {}),
    });
  }

  /**
   * Applies a batch of updates the engine pushed, to the call it is for, if it is this tab's.
   * @param callId The call's id.
   * @param updates The updates, oldest first.
   */
  private apply(callId: string, updates: readonly ApiGrpcUpdate[]): void {
    const entry: [string, GrpcCallState] | undefined = [...this.states().entries()].find(
      ([, state]: [string, GrpcCallState]): boolean => state.callId === callId,
    );
    if (entry === undefined) {
      return;
    }
    const [requestId] = entry;
    const added: Omit<GrpcLogEntry, 'index'>[] = [];
    for (const update of updates) {
      switch (update.kind) {
        case 'started': {
          const state: GrpcCallState | undefined = this.stateOf(requestId);
          if (state !== undefined) {
            this.set(requestId, { ...state, clientStreaming: update.clientStreaming });
          }
          break;
        }
        case 'metadata': {
          const pairs: string = Object.entries(update.metadata)
            .map(([key, value]: [string, string]): string => `${key}: ${value}`)
            .join('\n');
          if (pairs !== '') {
            added.push({
              direction: 'note',
              at: update.at,
              text: `${$localize`:Heading of a log entry listing the metadata a gRPC server sent:Metadata`}\n${pairs}`,
              bytes: 0,
            });
          }
          break;
        }
        case 'message':
          added.push({
            direction: 'received',
            at: update.at,
            text: update.text,
            bytes: update.bytes,
            ...(update.truncated === true ? { truncated: true } : {}),
          });
          break;
      }
    }
    this.append(requestId, added);
  }

  /**
   * Logs a message the user sent, cut to what is shown as a received one is.
   * @param requestId The request's id.
   * @param text The message, as it may be shown.
   */
  private sent(requestId: string, text: string): void {
    this.append(requestId, [
      {
        direction: 'sent',
        at: Date.now(),
        text: text.length > MAX_SHOWN_LENGTH ? text.slice(0, MAX_SHOWN_LENGTH) : text,
        bytes: 0,
        ...(text.length > MAX_SHOWN_LENGTH ? { truncated: true } : {}),
      },
    ]);
  }

  /**
   * Logs a note on the call.
   * @param requestId The request's id.
   * @param text The note.
   */
  private note(requestId: string, text: string): void {
    this.append(requestId, [{ direction: 'note', at: Date.now(), text, bytes: 0 }]);
  }

  /**
   * Adds entries to a request's log, dropping the oldest beyond its limits.
   * @param requestId The request's id.
   * @param entries The entries, without their places, oldest first.
   */
  private append(requestId: string, entries: readonly Omit<GrpcLogEntry, 'index'>[]): void {
    const state: GrpcCallState | undefined = this.stateOf(requestId);
    if (state === undefined || entries.length === 0) {
      return;
    }
    const numbered: GrpcLogEntry[] = entries.map(
      (entry: Omit<GrpcLogEntry, 'index'>, offset: number): GrpcLogEntry => ({
        ...entry,
        index: state.count + offset + 1,
      }),
    );
    this.set(requestId, {
      ...state,
      count: state.count + entries.length,
      log: keepLatest(
        state.log,
        numbered,
        (entry: GrpcLogEntry): number => entry.text.length,
        MAX_GRPC_ENTRIES,
      ),
    });
  }

  /**
   * Records a request's call.
   * @param requestId The request's id.
   * @param state The call.
   */
  private set(requestId: string, state: GrpcCallState): void {
    this.states.update(
      (states: ReadonlyMap<string, GrpcCallState>): ReadonlyMap<string, GrpcCallState> =>
        new Map<string, GrpcCallState>([...states, [requestId, state]]),
    );
  }

  /**
   * Records what is known of a request's services.
   * @param requestId The request's id.
   * @param state The state.
   */
  private setServices(requestId: string, state: GrpcServicesState): void {
    this.services.update(
      (states: ReadonlyMap<string, GrpcServicesState>): ReadonlyMap<string, GrpcServicesState> =>
        new Map<string, GrpcServicesState>([...states, [requestId, state]]),
    );
  }
}
