import { DestroyRef, inject, Service, signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import {
  ApiSocketMessage,
  ApiSocketOpenOutcome,
  ApiSocketUpdate,
  shownMessage,
} from '@shared/api/api-client-streams';
import { ApiMessageFormat, ApiRequest } from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { closeWhenGone, connectionId, keepLatest } from './api-connections';

/**
 * The most entries a socket's log keeps; the oldest are dropped first.
 */
export const MAX_SOCKET_ENTRIES: number = 2000;

/**
 * Which way a log entry went: a message sent or received, or a note on the connection itself.
 */
export type SocketDirection = 'sent' | 'received' | 'note';

/**
 * One entry of a socket's log.
 */
export interface SocketLogEntry {
  /**
   * Gets the entry's place in the log, from 1.
   */
  readonly index: number;

  /**
   * Gets which way it went.
   */
  readonly direction: SocketDirection;

  /**
   * Gets when, in epoch milliseconds.
   */
  readonly at: number;

  /**
   * Gets whether a message was binary, shown as base64.
   */
  readonly binary: boolean;

  /**
   * Gets the message's text (base64 for binary), or the note's.
   */
  readonly text: string;

  /**
   * Gets the message's size in bytes, or zero for a note.
   */
  readonly bytes: number;

  /**
   * Gets whether the message was cut to what is shown.
   */
  readonly truncated?: boolean;
}

/**
 * Where a request's WebSocket stands.
 */
export type SocketStatus = 'connecting' | 'open' | 'closed';

/**
 * A request's WebSocket, as its tab shows it.
 */
export interface SocketState {
  /**
   * Gets the id the engine knows the socket by.
   */
  readonly socketId: string;

  /**
   * Gets where it stands.
   */
  readonly status: SocketStatus;

  /**
   * Gets the log, oldest first, up to {@link MAX_SOCKET_ENTRIES}.
   */
  readonly log: readonly SocketLogEntry[];

  /**
   * Gets how many entries there have been, including any dropped.
   */
  readonly count: number;

  /**
   * Gets whether the server's certificate went unchecked, once open.
   */
  readonly unverified?: boolean;

  /**
   * Gets the subprotocol the server picked, once open, or an empty string for none.
   */
  readonly protocol?: string;

  /**
   * Gets the address the socket was opened at, after variables, once open: the host its messages'
   * values from this computer are allowed for.
   */
  readonly url?: string;
}

/**
 * A message being written, before it is sent or saved.
 */
export interface SocketDraft {
  /**
   * Gets how it is written.
   */
  readonly format: ApiMessageFormat;

  /**
   * Gets what is written.
   */
  readonly text: string;
}

/**
 * Builds the log entry of a message.
 * @param direction Which way it went.
 * @param message The message, already cut to what is shown.
 * @param at When, in epoch milliseconds.
 * @param bytes Its whole size in bytes.
 * @param truncated Whether it was cut.
 * @returns Returns the entry, without its place.
 */
function logEntry(
  direction: 'sent' | 'received',
  message: ApiSocketMessage,
  at: number,
  bytes: number,
  truncated: boolean,
): Omit<SocketLogEntry, 'index'> {
  return {
    direction,
    at,
    binary: message.type === 'binary',
    text: message.type === 'binary' ? toBase64(message.data) : message.data,
    bytes,
    ...(truncated ? { truncated: true } : {}),
  };
}

/**
 * Builds the log entry of a note on the connection.
 * @param text The note.
 * @param at When, in epoch milliseconds.
 * @returns Returns the entry, without its place.
 */
function noteEntry(text: string, at: number): Omit<SocketLogEntry, 'index'> {
  return { direction: 'note', at, binary: false, text, bytes: 0 };
}

/**
 * Encodes bytes as base64, for showing a binary message.
 * @param bytes The bytes.
 * @returns Returns the base64.
 */
export function toBase64(bytes: Uint8Array): string {
  let binary: string = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Decodes base64 written by the user into bytes, ignoring white space.
 * @param text The base64.
 * @returns Returns the bytes, or null when it isn't base64.
 */
export function fromBase64(text: string): Uint8Array | null {
  const compact: string = text.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    return null;
  }
  try {
    const binary: string = atob(compact);
    return Uint8Array.from(binary, (character: string): number => character.charCodeAt(0));
  } catch {
    return null;
  }
}

/**
 * Builds the message a written one goes as: text for text and JSON, bytes for binary.
 * @param format How it is written.
 * @param text What is written, its `{{variables}}` already substituted.
 * @returns Returns the message, or why it can't be sent.
 */
export function messageFor(
  format: ApiMessageFormat,
  text: string,
): ApiSocketMessage | { readonly error: string } {
  if (format === 'binary') {
    const bytes: Uint8Array | null = fromBase64(text);
    return bytes === null
      ? {
          error: $localize`:Shown when a binary WebSocket message is not valid base64:A binary message is written as base64, and this isn't.`,
        }
      : { type: 'binary', data: bytes };
  }
  if (format === 'json') {
    try {
      JSON.parse(text);
    } catch {
      return {
        error: $localize`:Shown when a JSON WebSocket message does not parse:This message isn't valid JSON.`,
      };
    }
  }
  return { type: 'text', data: text };
}

/**
 * The WebSockets of one API Explorer tab, by the request they were opened from.
 *
 * A socket runs in the main process, through the same transport as any request, so it is checked and
 * proxied the same way; this holds its log both ways so a request's tab can be left and come back to.
 * A socket is closed when its request's tab is closed, the request is deleted, or the API Explorer tab
 * is closed, and when the window it was opened in goes. Nothing reconnects.
 */
@Service()
export class ApiSockets {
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
   * Holds each request's socket, by request id.
   */
  private readonly states: WritableSignal<ReadonlyMap<string, SocketState>> = signal<
    ReadonlyMap<string, SocketState>
  >(new Map<string, SocketState>());

  /**
   * Holds the message being written for each request, by request id, so it outlives its tab being
   * put away and brought back.
   */
  private readonly drafts: WritableSignal<ReadonlyMap<string, SocketDraft>> = signal<
    ReadonlyMap<string, SocketDraft>
  >(new Map<string, SocketDraft>());

  /**
   * Listens for every socket's updates, and closes this tab's sockets when what they belong to goes.
   */
  public constructor() {
    const stop: () => void = this.http.onSocketUpdate(
      (id: string, updates: readonly ApiSocketUpdate[]): void => {
        this.apply(id, updates);
      },
    );
    inject(DestroyRef).onDestroy(stop);
    closeWhenGone(
      (): readonly string[] =>
        [...this.states().entries()]
          .filter(([, state]: [string, SocketState]): boolean => state.status !== 'closed')
          .map(([id]: [string, SocketState]): string => id),
      (requestId: string): void => {
        this.disconnect(requestId);
      },
    );
  }

  /**
   * Gets the message being written for a request. Reactive.
   * @param requestId The request's id.
   * @returns Returns the draft: empty text until something is written.
   */
  public draftOf(requestId: string): SocketDraft {
    return this.drafts().get(requestId) ?? { format: 'text', text: '' };
  }

  /**
   * Records the message being written for a request.
   * @param requestId The request's id.
   * @param draft The draft.
   */
  public setDraft(requestId: string, draft: SocketDraft): void {
    this.drafts.update(
      (drafts: ReadonlyMap<string, SocketDraft>): ReadonlyMap<string, SocketDraft> =>
        new Map<string, SocketDraft>([...drafts, [requestId, draft]]),
    );
  }

  /**
   * Gets a request's socket. Reactive.
   * @param requestId The request's id.
   * @returns Returns the socket, or undefined when none has been opened this session.
   */
  public stateOf(requestId: string): SocketState | undefined {
    return this.states().get(requestId);
  }

  /**
   * Opens a request's WebSocket, after the same questions about its collection a send asks. The log
   * of an earlier connection is kept, so a reconnect reads on from it.
   * @param requestId The request's id.
   * @returns Returns a promise resolving once it has opened or failed to.
   */
  public async connect(requestId: string): Promise<void> {
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    const before: SocketState | undefined = this.stateOf(requestId);
    if (request === undefined || (before !== undefined && before.status !== 'closed')) {
      return;
    }
    const socketId: string = connectionId();
    this.set(requestId, {
      socketId,
      status: 'connecting',
      log: before?.log ?? [],
      count: before?.count ?? 0,
    });
    this.note(
      requestId,
      // The preview, which masks a value from this computer rather than showing it in the log.
      $localize`:Log entry when a WebSocket starts connecting; the placeholder is the address:Connecting to ${this.workspace.preview(request.url, request).trim()}:url:…`,
    );
    // Prepared as a send is: its questions, its .env, its values from this computer and its
    // collection's files are all asked about first (#1667).
    const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
      await this.workspace.prepareConnection(request);
    if (
      this.stateOf(requestId)?.socketId !== socketId ||
      this.stateOf(requestId)?.status !== 'connecting'
    ) {
      return;
    }
    const outcome: ApiSocketOpenOutcome =
      'failure' in prepared
        ? {
            kind: 'failure',
            id: socketId,
            message: prepared.failure,
            cancelled: prepared.cancelled,
            durationMs: 0,
          }
        : await this.http
            .openSocket({ ...prepared.resolved, id: socketId })
            .catch((error: unknown): ApiSocketOpenOutcome => ({
              kind: 'failure',
              id: socketId,
              message: error instanceof Error ? error.message : String(error),
              cancelled: false,
              durationMs: 0,
            }));
    const state: SocketState | undefined = this.stateOf(requestId);
    if (state?.socketId !== socketId || state.status !== 'connecting') {
      // Abandoned while it was opening: the user's Disconnect, or the tab closing.
      if (outcome.kind === 'open') {
        this.http.closeSocket(socketId);
      }
      return;
    }
    if (outcome.kind === 'open') {
      this.set(requestId, {
        ...state,
        status: 'open',
        unverified: outcome.unverified,
        protocol: outcome.protocol,
        ...('resolved' in prepared ? { url: prepared.resolved.url } : {}),
      });
      this.note(requestId, $localize`:Log entry when a WebSocket has opened:Connected`);
    } else {
      this.set(requestId, { ...state, status: 'closed' });
      this.note(
        requestId,
        outcome.cancelled
          ? $localize`:Log entry when connecting a WebSocket was cancelled:Cancelled`
          : outcome.message,
      );
    }
    this.log.info('api-explorer.sockets', 'WebSocket connect finished', {
      requestId,
      kind: outcome.kind,
    });
  }

  /**
   * Sends a message on a request's open WebSocket, its `{{variables}}` substituted, and logs it.
   * @param requestId The request's id.
   * @param format How the message is written.
   * @param text What is written.
   * @returns Returns a promise resolving null once sent, or why it wasn't.
   */
  public async send(
    requestId: string,
    format: ApiMessageFormat,
    text: string,
  ): Promise<string | null> {
    const state: SocketState | undefined = this.stateOf(requestId);
    if (state?.status !== 'open') {
      return $localize`:Shown when a WebSocket message is sent while the socket is not connected:Connect first.`;
    }
    const request: ApiRequest | undefined = this.workspace.request(requestId);
    if (request === undefined) {
      return $localize`:Shown when a WebSocket message is sent while the socket is not connected:Connect first.`;
    }
    // Every message, saved or typed, is prepared as a send is: a value from this computer it carries
    // is allowed for the socket's host first (#1709), however the socket was opened.
    const prepared: { readonly text: string } | { readonly failure: string } =
      await this.workspace.prepareMessage(request, text, state.url ?? request.url);
    if ('failure' in prepared) {
      return prepared.failure;
    }
    if (this.stateOf(requestId)?.socketId !== state.socketId) {
      // Closed, or connected again, while the question was open.
      return $localize`:Shown when a WebSocket message is sent while the socket is not connected:Connect first.`;
    }
    const message: ApiSocketMessage | { readonly error: string } = messageFor(
      format,
      prepared.text,
    );
    if ('error' in message) {
      return message.error;
    }
    try {
      await this.http.sendOnSocket(state.socketId, message);
    } catch (error: unknown) {
      return error instanceof Error ? error.message : String(error);
    }
    // The log shows the preview, which masks a value from the .env file rather than showing it.
    const shown: ApiSocketMessage =
      message.type === 'text'
        ? { type: 'text', data: this.workspace.preview(text, request) }
        : message;
    this.entry(requestId, shown, Date.now());
    return null;
  }

  /**
   * Closes a request's WebSocket, or abandons it while it is connecting. Harmless when it is closed.
   * @param requestId The request's id.
   */
  public disconnect(requestId: string): void {
    const state: SocketState | undefined = this.stateOf(requestId);
    if (state === undefined || state.status === 'closed') {
      return;
    }
    this.http.closeSocket(state.socketId);
    if (state.status === 'connecting') {
      this.set(requestId, { ...state, status: 'closed' });
      this.note(
        requestId,
        $localize`:Log entry when connecting a WebSocket was cancelled:Cancelled`,
      );
    }
  }

  /**
   * Clears a request's log, leaving its socket as it is.
   * @param requestId The request's id.
   */
  public clear(requestId: string): void {
    const state: SocketState | undefined = this.stateOf(requestId);
    if (state !== undefined) {
      this.set(requestId, { ...state, log: [] });
    }
  }

  /**
   * Applies a batch of updates the engine pushed, to the socket it is for, if it is this tab's: the
   * log is rebuilt once for the batch.
   * @param socketId The socket's id.
   * @param updates The updates, oldest first.
   */
  private apply(socketId: string, updates: readonly ApiSocketUpdate[]): void {
    const entry: [string, SocketState] | undefined = [...this.states().entries()].find(
      ([, state]: [string, SocketState]): boolean => state.socketId === socketId,
    );
    if (entry === undefined) {
      return;
    }
    const [requestId] = entry;
    const added: Omit<SocketLogEntry, 'index'>[] = [];
    let closed: boolean = false;
    for (const update of updates) {
      if (update.kind === 'message') {
        added.push(
          logEntry('received', update.message, update.at, update.bytes, update.truncated === true),
        );
        continue;
      }
      closed = true;
      const reason: string = update.reason === '' ? '' : ` (${update.reason})`;
      const code: number = update.code;
      added.push(
        noteEntry(
          update.error === undefined
            ? $localize`:Log entry when a WebSocket closed; the placeholders are the close code and the reason in brackets, if any:Closed with code ${code}:code:${reason}:reason:`
            : $localize`:Log entry when a WebSocket closed because of a fault; the placeholders are the close code and what went wrong:Closed with code ${code}:code:: ${update.error}:error:`,
          update.at,
        ),
      );
    }
    if (closed) {
      const state: SocketState | undefined = this.stateOf(requestId);
      if (state !== undefined) {
        this.set(requestId, { ...state, status: 'closed' });
      }
    }
    this.append(requestId, added);
  }

  /**
   * Logs a message the user sent, cut to what is shown as a received one is.
   * @param requestId The request's id.
   * @param message The message.
   * @param at When, in epoch milliseconds.
   */
  private entry(requestId: string, message: ApiSocketMessage, at: number): void {
    const shown: ReturnType<typeof shownMessage> = shownMessage(message);
    this.append(requestId, [logEntry('sent', shown.message, at, shown.bytes, shown.truncated)]);
  }

  /**
   * Logs a note on the connection.
   * @param requestId The request's id.
   * @param text The note.
   * @param at When, in epoch milliseconds; now unless given.
   */
  private note(requestId: string, text: string, at: number = Date.now()): void {
    this.append(requestId, [noteEntry(text, at)]);
  }

  /**
   * Adds entries to a request's log, dropping the oldest beyond its limits.
   * @param requestId The request's id.
   * @param entries The entries, without their places, oldest first.
   */
  private append(requestId: string, entries: readonly Omit<SocketLogEntry, 'index'>[]): void {
    const state: SocketState | undefined = this.stateOf(requestId);
    if (state === undefined || entries.length === 0) {
      return;
    }
    const numbered: SocketLogEntry[] = entries.map(
      (entry: Omit<SocketLogEntry, 'index'>, offset: number): SocketLogEntry => ({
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
        (entry: SocketLogEntry): number => entry.text.length,
        MAX_SOCKET_ENTRIES,
      ),
    });
  }

  /**
   * Records a request's socket.
   * @param requestId The request's id.
   * @param state The socket.
   */
  private set(requestId: string, state: SocketState): void {
    this.states.update(
      (states: ReadonlyMap<string, SocketState>): ReadonlyMap<string, SocketState> =>
        new Map<string, SocketState>([...states, [requestId, state]]),
    );
  }
}
