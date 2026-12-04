/**
 * The shapes the API Explorer's streaming request kinds (#1673) send between the renderer and the
 * main-process engine — server-sent events and WebSockets — and the parser that reads an event
 * stream. Nothing here depends on Angular or on Electron.
 */

/**
 * One server-sent event, as the stream's fields made it (the HTML standard's "dispatch the event").
 */
export interface ServerSentEvent {
  /**
   * Gets the event's type: what its `event:` field said, or `message` when there was none.
   */
  readonly event: string;

  /**
   * Gets the event's data: its `data:` lines joined with line feeds.
   */
  readonly data: string;

  /**
   * Gets the last event id the stream set, which a reconnect would send as `Last-Event-ID`, or an
   * empty string for none.
   */
  readonly id: string;

  /**
   * Gets the reconnection time, in milliseconds, when this event's block set one.
   */
  readonly retry?: number;
}

/**
 * What the engine pushes about a stream as it runs: the response's head when it arrives, then each
 * event in turn.
 */
export type ApiStreamUpdate =
  | {
      readonly kind: 'head';
      readonly status: number;
      readonly statusText: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly protocol: string;
      readonly unverified: boolean;
      readonly streaming: boolean;
    }
  | { readonly kind: 'event'; readonly event: ServerSentEvent; readonly at: number };

/**
 * A message sent or received on a WebSocket: text, or bytes.
 */
export type ApiSocketMessage =
  | { readonly type: 'text'; readonly data: string }
  | { readonly type: 'binary'; readonly data: Uint8Array };

/**
 * How a WebSocket connection attempt ended: open, or not. A server that answers without switching
 * protocols is a failure whose message says what it answered.
 */
export type ApiSocketOpenOutcome =
  | {
      readonly kind: 'open';
      readonly id: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly protocol: string;
      readonly unverified: boolean;
      readonly durationMs: number;
    }
  | {
      readonly kind: 'failure';
      readonly id: string;
      readonly message: string;
      readonly cancelled: boolean;
      readonly durationMs: number;
    };

/**
 * What the engine pushes about an open WebSocket: a message from the server, or the connection
 * closing, by either side or by a fault.
 */
export type ApiSocketUpdate =
  | { readonly kind: 'message'; readonly message: ApiSocketMessage; readonly at: number }
  | {
      readonly kind: 'closed';
      readonly code: number;
      readonly reason: string;
      readonly error?: string;
      readonly at: number;
    };

/**
 * The byte-order mark an event stream may begin with, which is not part of its first field.
 */
const BYTE_ORDER_MARK: string = '\uFEFF';

/**
 * Reads an event stream (`text/event-stream`) as its text arrives, in pieces cut anywhere, and hands
 * back each event as its block ends. It follows the HTML standard's parsing rules: lines end with CR,
 * LF or CRLF; a line starting with a colon is a comment; `data` lines are joined with line feeds; an
 * `id` holding a NUL is ignored; `retry` must be all digits; and a block with no data dispatches
 * nothing. Reconnecting is the caller's business, and the API Explorer doesn't: a stream that ends is
 * shown as ended.
 */
export class ServerSentEventParser {
  /**
   * Holds the text of a line not yet ended.
   */
  private pending: string = '';

  /**
   * Holds whether the last piece ended with a CR, so an LF starting the next is its pair, not a line.
   */
  private afterCarriageReturn: boolean = false;

  /**
   * Holds whether the stream's first character is still to come, for the byte-order mark.
   */
  private atStart: boolean = true;

  /**
   * Holds the data lines of the block being read.
   */
  private data: string[] = [];

  /**
   * Holds the type the block being read named, or an empty string for none.
   */
  private eventType: string = '';

  /**
   * Holds the last event id, which carries over from block to block.
   */
  private lastEventId: string = '';

  /**
   * Holds the reconnection time the block being read set, if any.
   */
  private retry: number | undefined = undefined;

  /**
   * Reads the next piece of the stream.
   * @param text The piece, already decoded.
   * @returns Returns the events whose blocks it ended, in order.
   */
  public push(text: string): ServerSentEvent[] {
    let input: string = text;
    if (this.atStart && input.length > 0) {
      this.atStart = false;
      if (input.startsWith(BYTE_ORDER_MARK)) {
        input = input.slice(BYTE_ORDER_MARK.length);
      }
    }
    const events: ServerSentEvent[] = [];
    let start: number = 0;
    for (let index: number = 0; index < input.length; index += 1) {
      const character: string = input[index];
      if (character === '\n' && this.afterCarriageReturn && index === start) {
        // The LF of a CRLF whose CR ended the last line.
        this.afterCarriageReturn = false;
        start = index + 1;
        continue;
      }
      this.afterCarriageReturn = false;
      if (character === '\r' || character === '\n') {
        const line: string = this.pending + input.slice(start, index);
        this.pending = '';
        this.line(line, events);
        if (character === '\r') {
          if (input[index + 1] === '\n') {
            index += 1;
          } else if (index + 1 === input.length) {
            this.afterCarriageReturn = true;
          }
        }
        start = index + 1;
      }
    }
    this.pending += input.slice(start);
    return events;
  }

  /**
   * Reads one line of the stream.
   * @param line The line, without its ending.
   * @param events The events dispatched so far, added to when the line ends a block.
   */
  private line(line: string, events: ServerSentEvent[]): void {
    if (line === '') {
      this.dispatch(events);
      return;
    }
    if (line.startsWith(':')) {
      return;
    }
    const colon: number = line.indexOf(':');
    const field: string = colon < 0 ? line : line.slice(0, colon);
    let value: string = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    switch (field) {
      case 'event':
        this.eventType = value;
        return;
      case 'data':
        this.data.push(value);
        return;
      case 'id':
        if (!value.includes('\0')) {
          this.lastEventId = value;
        }
        return;
      case 'retry':
        if (/^\d+$/.test(value)) {
          this.retry = Number(value);
        }
        return;
      default:
        return;
    }
  }

  /**
   * Ends a block: an event when it had data, and nothing when it had none.
   * @param events The events dispatched so far, added to.
   */
  private dispatch(events: ServerSentEvent[]): void {
    if (this.data.length > 0) {
      events.push({
        event: this.eventType === '' ? 'message' : this.eventType,
        data: this.data.join('\n'),
        id: this.lastEventId,
        ...(this.retry === undefined ? {} : { retry: this.retry }),
      });
    }
    this.data = [];
    this.eventType = '';
    this.retry = undefined;
  }
}

/**
 * Determines whether a content type is an event stream's.
 * @param contentType The `content-type` header, if any.
 * @returns Returns true when it is `text/event-stream`, whatever its parameters.
 */
export function isEventStream(contentType: string | undefined): boolean {
  return (contentType ?? '').split(';')[0].trim().toLowerCase() === 'text/event-stream';
}
