import { DestroyRef, inject, Service, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { ApiStreamUpdate, ServerSentEvent } from '@shared/api/api-client-streams';
import { ApiRequest, HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { closeWhenGone, connectionId, keepLatest } from './api-connections';

/**
 * The most events a stream's log keeps; the oldest are dropped first, so a chatty stream left running
 * doesn't grow without bound.
 */
export const MAX_STREAM_EVENTS: number = 2000;

/**
 * One event as the log shows it.
 */
export interface StreamedEvent extends ServerSentEvent {
  /**
   * Gets the event's place in the stream, from 1, which stays its own when older ones are dropped.
   */
  readonly index: number;

  /**
   * Gets when it arrived, in epoch milliseconds.
   */
  readonly at: number;

  /**
   * Gets whether its data was cut to what is shown.
   */
  readonly truncated?: boolean;
}

/**
 * The head of a stream's response, as the log shows it.
 */
export type StreamHead = Extract<ApiStreamUpdate, { kind: 'head' }>;

/**
 * Where a request's event stream stands.
 */
export interface EventStreamState {
  /**
   * Gets the id the engine knows the stream by.
   */
  readonly streamId: string;

  /**
   * Gets whether the stream is running.
   */
  readonly running: boolean;

  /**
   * Gets when it was started, in epoch milliseconds.
   */
  readonly startedAt: number;

  /**
   * Gets the response's head, once it has come.
   */
  readonly head?: StreamHead;

  /**
   * Gets the events so far, oldest first, up to {@link MAX_STREAM_EVENTS} and `MAX_LOG_LENGTH`.
   */
  readonly events: readonly StreamedEvent[];

  /**
   * Gets how many events have come, including any dropped from the log.
   */
  readonly count: number;

  /**
   * Gets how the stream ended, once it has.
   */
  readonly outcome?: HttpOutcome;
}

/**
 * The server-sent event streams of one API Explorer tab, by the request they were started from.
 *
 * A stream runs in the main process; this holds what it has shown so far, so a request's tab can be
 * left and come back to without losing the events. Nothing reconnects: when the server ends a stream,
 * or the user stops it, it stays ended until it is started again — which starts afresh, without a
 * `Last-Event-ID`. A stream is stopped when its request's tab is closed, the request is deleted, or the
 * API Explorer tab is closed.
 */
@Service()
export class ApiEventStreams {
  /**
   * Holds the request engine's client.
   */
  private readonly http: ApiHttp = inject(ApiHttp);

  /**
   * Holds the API workspace the requests are read and resolved from.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds each request's stream, by request id.
   */
  private readonly states: WritableSignal<ReadonlyMap<string, EventStreamState>> = signal<
    ReadonlyMap<string, EventStreamState>
  >(new Map<string, EventStreamState>());

  /**
   * Listens for every stream's updates, and stops this tab's streams when what they belong to goes.
   */
  public constructor() {
    const stop: () => void = this.http.onStreamUpdate(
      (id: string, updates: readonly ApiStreamUpdate[]): void => {
        this.apply(id, updates);
      },
    );
    inject(DestroyRef).onDestroy(stop);
    closeWhenGone(
      (): readonly string[] =>
        [...this.states().entries()]
          .filter(([, state]: [string, EventStreamState]): boolean => state.running)
          .map(([id]: [string, EventStreamState]): string => id),
      (requestId: string): void => {
        this.stop(requestId);
      },
    );
  }

  /**
   * Gets a request's stream. Reactive.
   * @param requestId The request's id.
   * @returns Returns the stream, or undefined when none has been started this session.
   */
  public stateOf(requestId: string): EventStreamState | undefined {
    return this.states().get(requestId);
  }

  /**
   * Starts a request's event stream, after the same questions a send asks.
   * @param requestId The request's id.
   * @returns Returns a promise resolving when the stream has ended.
   */
  public async start(requestId: string): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request === undefined || this.stateOf(requestId)?.running === true) {
      return;
    }
    const streamId: string = connectionId();
    this.set(requestId, {
      streamId,
      running: true,
      startedAt: Date.now(),
      events: [],
      count: 0,
    });
    // Prepared as a send is: its questions, its .env, its values from this computer and its
    // collection's files are all asked about first (#1667).
    const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
      await this.workspace.prepareConnection(request);
    if (
      this.stateOf(requestId)?.streamId !== streamId ||
      this.stateOf(requestId)?.running !== true
    ) {
      // Stopped, or started again, while the questions were open.
      return;
    }
    let outcome: HttpOutcome;
    if ('failure' in prepared) {
      outcome = {
        kind: 'failure',
        id: streamId,
        message: prepared.failure,
        cancelled: prepared.cancelled,
        durationMs: 0,
      };
    } else {
      const resolved: ResolvedHttpRequest = { ...prepared.resolved, id: streamId };
      const accept: boolean = !Object.keys(resolved.headers).some(
        (name: string): boolean => name.toLowerCase() === 'accept',
      );
      outcome = await this.http
        .stream({
          ...resolved,
          // What a browser's EventSource asks for, unless the user asked for something else.
          headers: {
            ...(accept ? { Accept: 'text/event-stream' } : {}),
            'Cache-Control': 'no-cache',
            ...resolved.headers,
          },
        })
        .catch((error: unknown): HttpOutcome => ({
          kind: 'failure',
          id: streamId,
          message: error instanceof Error ? error.message : String(error),
          cancelled: false,
          durationMs: 0,
        }));
    }
    const state: EventStreamState | undefined = this.stateOf(requestId);
    if (state?.streamId === streamId) {
      this.set(requestId, { ...state, running: false, outcome });
    }
    this.log.info('api-explorer.streams', 'Event stream ended', { requestId, kind: outcome.kind });
  }

  /**
   * Stops a request's event stream. Harmless when it isn't running.
   * @param requestId The request's id.
   */
  public stop(requestId: string): void {
    const state: EventStreamState | undefined = this.stateOf(requestId);
    if (state?.running === true) {
      this.http.cancel(state.streamId);
      // At once, so the button reads Start again; the events stay, and how it ended follows.
      this.set(requestId, { ...state, running: false });
    }
  }

  /**
   * Clears a request's events, keeping the stream running if it is.
   * @param requestId The request's id.
   */
  public clear(requestId: string): void {
    const state: EventStreamState | undefined = this.stateOf(requestId);
    if (state !== undefined) {
      this.set(requestId, { ...state, events: [] });
    }
  }

  /**
   * Applies a batch of updates the engine pushed, to the stream it is for, if it is this tab's: the
   * log is rebuilt once for the batch, its oldest events dropped beyond the log's limits.
   * @param streamId The stream's id.
   * @param updates The updates, oldest first.
   */
  private apply(streamId: string, updates: readonly ApiStreamUpdate[]): void {
    const entry: [string, EventStreamState] | undefined = [...this.states().entries()].find(
      ([, state]: [string, EventStreamState]): boolean => state.streamId === streamId,
    );
    if (entry === undefined) {
      return;
    }
    const [requestId, state] = entry;
    let head: StreamHead | undefined = state.head;
    let count: number = state.count;
    const added: StreamedEvent[] = [];
    for (const update of updates) {
      if (update.kind === 'head') {
        head = update;
      } else {
        count += 1;
        added.push({
          ...update.event,
          index: count,
          at: update.at,
          ...(update.truncated === true ? { truncated: true } : {}),
        });
      }
    }
    this.set(requestId, {
      ...state,
      ...(head === undefined ? {} : { head }),
      count,
      events: keepLatest(
        state.events,
        added,
        (event: StreamedEvent): number => event.data.length + event.event.length + event.id.length,
        MAX_STREAM_EVENTS,
      ),
    });
  }

  /**
   * Records a request's stream.
   * @param requestId The request's id.
   * @param state The stream.
   */
  private set(requestId: string, state: EventStreamState): void {
    this.states.update(
      (states: ReadonlyMap<string, EventStreamState>): ReadonlyMap<string, EventStreamState> =>
        new Map<string, EventStreamState>([...states, [requestId, state]]),
    );
  }
}
