import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { ApiSocketMessage } from '@shared/api/api-client-streams';

/**
 * The GUID RFC 6455 appends to a handshake's key before hashing it into the accept value.
 */
const HANDSHAKE_GUID: string = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * The frame opcodes (RFC 6455 §5.2) the client reads and writes.
 */
export const enum Opcode {
  Continuation = 0x0,
  Text = 0x1,
  Binary = 0x2,
  Close = 0x8,
  Ping = 0x9,
  Pong = 0xa,
}

/**
 * The close code for a normal closure.
 */
export const NORMAL_CLOSURE: number = 1000;

/**
 * The close code reported when the connection ended without a close frame (never sent on the wire).
 */
export const ABNORMAL_CLOSURE: number = 1006;

/**
 * The close code for a frame that breaks the protocol.
 */
const PROTOCOL_ERROR: number = 1002;

/**
 * The close code for a text message that isn't UTF-8.
 */
const INVALID_PAYLOAD: number = 1007;

/**
 * The close code for a message larger than the client will read.
 */
const MESSAGE_TOO_BIG: number = 1009;

/**
 * The most frames one message may be split into; a server sending endless continuations is cut off.
 */
const MAX_FRAGMENTS: number = 4096;

/**
 * How long a close handshake is waited for before the connection is dropped, in milliseconds.
 */
const CLOSE_TIMEOUT_MS: number = 5_000;

/**
 * Makes the `Sec-WebSocket-Key` of an opening handshake: sixteen random bytes, as base64.
 * @returns Returns the key.
 */
export function webSocketKey(): string {
  return randomBytes(16).toString('base64');
}

/**
 * Works out the `Sec-WebSocket-Accept` a server must answer a key with.
 * @param key The key the handshake sent.
 * @returns Returns the accept value.
 */
export function acceptFor(key: string): string {
  return createHash('sha1').update(`${key}${HANDSHAKE_GUID}`).digest('base64');
}

/**
 * Builds one frame as a client sends it: final, and masked (RFC 6455 §5.3 requires a client's frames
 * to be).
 * @param opcode The frame's opcode.
 * @param payload The frame's payload.
 * @param mask The four-byte masking key; random unless a test gives one.
 * @returns Returns the frame.
 */
export function encodeFrame(
  opcode: Opcode,
  payload: Uint8Array,
  mask: Uint8Array = randomBytes(4),
): Buffer {
  const length: number = payload.byteLength;
  const lengthBytes: number = length < 126 ? 0 : length < 0x10000 ? 2 : 8;
  const header: Buffer = Buffer.alloc(2 + lengthBytes + 4);
  header[0] = 0x80 | opcode;
  if (lengthBytes === 0) {
    header[1] = 0x80 | length;
  } else if (lengthBytes === 2) {
    header[1] = 0x80 | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header.set(mask.subarray(0, 4), 2 + lengthBytes);
  const masked: Buffer = Buffer.alloc(length);
  for (let index: number = 0; index < length; index += 1) {
    masked[index] = payload[index] ^ mask[index % 4];
  }
  return Buffer.concat([header, masked]);
}

/**
 * One frame as it was read.
 */
export interface Frame {
  /**
   * Gets whether the frame ends its message.
   */
  readonly fin: boolean;

  /**
   * Gets the frame's opcode.
   */
  readonly opcode: Opcode;

  /**
   * Gets the frame's payload, unmasked.
   */
  readonly payload: Buffer;

  /**
   * Gets how many bytes the whole frame took on the wire, head included.
   */
  readonly size: number;
}

/**
 * A frame that breaks the protocol or the client's limit, with the close code that says which.
 */
export class FrameError extends Error {
  /**
   * Initializes a new instance of the {@link FrameError} class.
   * @param message What was wrong, fit to show the user.
   * @param code The close code to send.
   */
  public constructor(
    message: string,
    public readonly code: number,
  ) {
    super(message);
    this.name = 'FrameError';
  }
}

/**
 * Whose frames a reader reads: a server's, which must not be masked (RFC 6455 §5.1), or a client's,
 * which must be — as a test server reads them.
 */
export type FrameSender = 'server' | 'client';

/**
 * The most bytes a frame's head takes: two, eight more for the longest length, and four for a mask.
 */
const MAX_HEAD_BYTES: number = 14;

/**
 * Reads frames from the bytes a connection delivers, in pieces cut anywhere.
 *
 * The pieces are kept as they came and joined once, when a frame's last byte has arrived: joining
 * each piece onto everything unread would copy a large frame, dripped in small pieces, over and over
 * (a 32 MiB frame in 16 KB pieces would be some 32 GB of copying on the main process's thread).
 */
export class FrameReader {
  /**
   * Holds the pieces not yet read as a frame, oldest first.
   */
  private pieces: Buffer[] = [];

  /**
   * Holds how many bytes {@link pieces} hold.
   */
  private length: number = 0;

  /**
   * Initializes a new instance of the {@link FrameReader} class.
   * @param maxPayload The largest payload read; a frame claiming more is refused before it arrives.
   * @param sender Whose frames are read; a server's unless a test reads a client's.
   */
  public constructor(
    private readonly maxPayload: number,
    private readonly sender: FrameSender = 'server',
  ) {}

  /**
   * Reads the next bytes.
   * @param chunk The bytes.
   * @returns Returns the frames they completed, in order.
   * @throws {FrameError} When a frame breaks the protocol or is over the limit.
   */
  public push(chunk: Uint8Array): Frame[] {
    if (chunk.byteLength > 0) {
      this.pieces.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      this.length += chunk.byteLength;
    }
    const frames: Frame[] = [];
    for (;;) {
      const frame: Frame | null = this.next();
      if (frame === null) {
        return frames;
      }
      frames.push(frame);
    }
  }

  /**
   * Copies the first bytes buffered, without taking them.
   * @param count How many, at most.
   * @returns Returns them; fewer when fewer are buffered.
   */
  private peek(count: number): Buffer {
    const wanted: number = Math.min(count, this.length);
    const out: Buffer = Buffer.alloc(wanted);
    let at: number = 0;
    for (const piece of this.pieces) {
      if (at >= wanted) {
        break;
      }
      at += piece.copy(out, at, 0, Math.min(piece.byteLength, wanted - at));
    }
    return out;
  }

  /**
   * Takes the first bytes buffered, joining the pieces they are in once.
   * @param count How many; no more than are buffered.
   * @returns Returns them.
   */
  private take(count: number): Buffer {
    const out: Buffer = Buffer.alloc(count);
    let at: number = 0;
    while (at < count) {
      const piece: Buffer = this.pieces[0];
      const used: number = piece.copy(out, at, 0, Math.min(piece.byteLength, count - at));
      at += used;
      if (used === piece.byteLength) {
        this.pieces.shift();
      } else {
        this.pieces[0] = piece.subarray(used);
      }
    }
    this.length -= count;
    return out;
  }

  /**
   * Reads one frame from the front of what is buffered.
   * @returns Returns the frame, or null when it hasn't all arrived.
   * @throws {FrameError} When it breaks the protocol or is over the limit.
   */
  private next(): Frame | null {
    const head: Buffer = this.peek(MAX_HEAD_BYTES);
    if (head.byteLength < 2) {
      return null;
    }
    const fin: boolean = (head[0] & 0x80) !== 0;
    if ((head[0] & 0x70) !== 0) {
      // No extension was offered, so none may set a reserved bit.
      throw new FrameError('The server set a reserved bit in a frame', PROTOCOL_ERROR);
    }
    const opcode: Opcode = head[0] & 0x0f;
    const masked: boolean = (head[1] & 0x80) !== 0;
    if (masked !== (this.sender === 'client')) {
      throw new FrameError(
        this.sender === 'server'
          ? 'The server masked a frame, which a server must not do'
          : 'The client sent a frame that was not masked',
        PROTOCOL_ERROR,
      );
    }
    let length: number = head[1] & 0x7f;
    let offset: number = 2;
    if (length === 126) {
      if (head.byteLength < 4) {
        return null;
      }
      length = head.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (head.byteLength < 10) {
        return null;
      }
      const long: bigint = head.readBigUInt64BE(2);
      if (long > BigInt(this.maxPayload)) {
        throw new FrameError('A message was over the size limit', MESSAGE_TOO_BIG);
      }
      length = Number(long);
      offset = 10;
    }
    if (opcode >= Opcode.Close && (length > 125 || !fin)) {
      throw new FrameError(
        'The server sent a control frame that was too long or split',
        PROTOCOL_ERROR,
      );
    }
    if (length > this.maxPayload) {
      throw new FrameError('A message was over the size limit', MESSAGE_TOO_BIG);
    }
    const maskBytes: number = masked ? 4 : 0;
    const size: number = offset + maskBytes + length;
    if (this.length < size) {
      return null;
    }
    const whole: Buffer = this.take(size);
    const payload: Buffer = whole.subarray(offset + maskBytes);
    if (masked) {
      const key: Buffer = whole.subarray(offset, offset + 4);
      for (let index: number = 0; index < payload.byteLength; index += 1) {
        payload[index] ^= key[index % 4];
      }
    }
    return { fin, opcode, payload, size };
  }
}

/**
 * Determines whether a close code may be sent on the wire (RFC 6455 §7.4): the defined ones except
 * those reserved for reporting (1005, 1006, 1015) and 1004, and the ranges for libraries (3000–3999)
 * and applications (4000–4999).
 * @param code The code.
 * @returns Returns true when it may.
 */
export function isValidCloseCode(code: number): boolean {
  return (
    (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999)
  );
}

/**
 * Reads a close frame's payload: its code and reason.
 * @param payload The payload.
 * @returns Returns the code (1005, "no status", when it had none) and the reason.
 * @throws {FrameError} When the payload is one byte, the code may not be sent, or the reason isn't
 * UTF-8.
 */
export function readClose(payload: Buffer): { readonly code: number; readonly reason: string } {
  if (payload.byteLength === 0) {
    return { code: 1005, reason: '' };
  }
  if (payload.byteLength === 1) {
    throw new FrameError('The server sent a close frame with half a code', PROTOCOL_ERROR);
  }
  const code: number = payload.readUInt16BE(0);
  if (!isValidCloseCode(code)) {
    throw new FrameError(`The server closed with a code it may not send (${code})`, PROTOCOL_ERROR);
  }
  try {
    return {
      code,
      reason: new TextDecoder('utf-8', { fatal: true }).decode(payload.subarray(2)),
    };
  } catch {
    throw new FrameError('The server sent a close reason that is not UTF-8', INVALID_PAYLOAD);
  }
}

/**
 * What an open WebSocket tells its owner.
 */
export interface WebSocketListener {
  /**
   * Hears a whole message from the server.
   * @param message The message.
   */
  message(message: ApiSocketMessage): void;

  /**
   * Hears the connection close, once.
   * @param code The close code: the server's, ours, or 1006 when it ended without one.
   * @param reason The close reason.
   * @param error What went wrong, when the close was a fault's.
   */
  closed(code: number, reason: string, error?: string): void;
}

/**
 * A client WebSocket over a connection whose opening handshake is done: it reads the server's frames
 * into messages, answers pings, sends text and binary messages, and closes with the handshake RFC 6455
 * asks for. No extension is offered, so frames are read as they are.
 */
export class WebSocketSession {
  /**
   * Holds the frame reader.
   */
  private readonly reader: FrameReader;

  /**
   * Holds the frames of a message still arriving.
   */
  private fragments: Buffer[] = [];

  /**
   * Holds the opcode of a message still arriving, or null when none is.
   */
  private fragmentOpcode: Opcode | null = null;

  /**
   * Holds how many bytes of a message still arriving have come.
   */
  private fragmentBytes: number = 0;

  /**
   * Holds whether what the server sends is still read: not once it has closed, or broken the protocol.
   */
  private reading: boolean = true;

  /**
   * Holds whether a close frame has been sent, so none is sent twice.
   */
  private closeSent: boolean = false;

  /**
   * Holds whether the owner has heard the close, so it hears it once.
   */
  private ended: boolean = false;

  /**
   * Holds what the close is reported as, once one side has said.
   */
  private closing: { code: number; reason: string; error?: string } | null = null;

  /**
   * Holds the timer that drops a connection whose server doesn't finish the close handshake.
   */
  private closeTimer: ReturnType<typeof setTimeout> | undefined = undefined;

  /**
   * Initializes a new instance of the {@link WebSocketSession} class and starts reading.
   * @param socket The connection, its handshake done.
   * @param head What the server sent after its handshake answer.
   * @param maxMessageBytes The largest message read.
   * @param listener What hears the messages and the close.
   */
  public constructor(
    private readonly socket: Duplex,
    head: Buffer,
    private readonly maxMessageBytes: number,
    private readonly listener: WebSocketListener,
  ) {
    this.reader = new FrameReader(maxMessageBytes);
    socket.on('data', (chunk: Buffer): void => {
      this.read(chunk);
    });
    socket.on('error', (error: Error): void => {
      this.closing ??= { code: ABNORMAL_CLOSURE, reason: '', error: error.message };
    });
    socket.on('close', (): void => {
      this.finish();
    });
    if (head.byteLength > 0) {
      // After the listeners, so a message the server sent with its answer is heard.
      queueMicrotask((): void => {
        this.read(head);
      });
    }
  }

  /**
   * Gets whether messages may still be sent.
   */
  public get open(): boolean {
    return !this.closeSent && !this.ended;
  }

  /**
   * Sends a message.
   * @param message The message.
   * @throws {Error} When the socket is closing or closed.
   */
  public send(message: ApiSocketMessage): void {
    if (!this.open) {
      throw new Error('The WebSocket is closed');
    }
    const payload: Uint8Array =
      message.type === 'text' ? Buffer.from(message.data, 'utf8') : message.data;
    this.socket.write(encodeFrame(message.type === 'text' ? Opcode.Text : Opcode.Binary, payload));
  }

  /**
   * Starts the close handshake, dropping the connection if the server doesn't finish it in time.
   * @param code The close code.
   * @param reason The close reason.
   */
  public close(code: number = NORMAL_CLOSURE, reason: string = ''): void {
    if (this.ended) {
      return;
    }
    this.closing ??= { code, reason };
    this.sendClose(code, reason);
    this.closeTimer ??= setTimeout((): void => {
      this.socket.destroy();
    }, CLOSE_TIMEOUT_MS);
  }

  /**
   * Drops the connection at once, without a close handshake.
   */
  public destroy(): void {
    this.socket.destroy();
  }

  /**
   * Reads bytes from the server.
   * @param chunk The bytes.
   */
  private read(chunk: Buffer): void {
    if (!this.reading) {
      return;
    }
    let frames: Frame[];
    try {
      frames = this.reader.push(chunk);
    } catch (error: unknown) {
      this.fail(error);
      return;
    }
    for (const frame of frames) {
      if (this.ended || !this.reading) {
        return;
      }
      try {
        this.frame(frame);
      } catch (error: unknown) {
        this.fail(error);
        return;
      }
    }
  }

  /**
   * Acts on one frame.
   * @param frame The frame.
   * @throws {FrameError} When it breaks the protocol.
   */
  private frame(frame: Frame): void {
    switch (frame.opcode) {
      case Opcode.Ping:
        if (!this.closeSent) {
          this.socket.write(encodeFrame(Opcode.Pong, frame.payload));
        }
        return;
      case Opcode.Pong:
        return;
      case Opcode.Close: {
        const { code, reason } = readClose(frame.payload);
        this.reading = false;
        this.closing ??= { code, reason };
        // Echo the server's code, as RFC 6455 §5.5.1 asks, then let it close the connection.
        this.sendClose(code === 1005 ? NORMAL_CLOSURE : code, '');
        this.socket.end();
        return;
      }
      case Opcode.Text:
      case Opcode.Binary:
        if (this.fragmentOpcode !== null) {
          throw new FrameError('The server started a message inside another', PROTOCOL_ERROR);
        }
        this.fragmentOpcode = frame.opcode;
        this.collect(frame);
        return;
      case Opcode.Continuation:
        if (this.fragmentOpcode === null) {
          throw new FrameError('The server continued a message it had not started', PROTOCOL_ERROR);
        }
        this.collect(frame);
        return;
      default:
        throw new FrameError(
          `The server sent an unknown opcode (${String(frame.opcode)})`,
          PROTOCOL_ERROR,
        );
    }
  }

  /**
   * Adds a data frame to the message it belongs to, and hands the message over when it ends.
   * @param frame The frame.
   * @throws {FrameError} When the message is over the limit, or text that isn't UTF-8.
   */
  private collect(frame: Frame): void {
    // Each frame's head counts too, so a flood of empty continuations meets the limit as well.
    this.fragmentBytes += frame.size;
    if (this.fragmentBytes > this.maxMessageBytes) {
      throw new FrameError('A message was over the size limit', MESSAGE_TOO_BIG);
    }
    if (this.fragments.length >= MAX_FRAGMENTS) {
      throw new FrameError('A message was split into too many frames', MESSAGE_TOO_BIG);
    }
    this.fragments.push(frame.payload);
    if (!frame.fin) {
      return;
    }
    const data: Buffer = Buffer.concat(this.fragments);
    const opcode: Opcode | null = this.fragmentOpcode;
    this.fragments = [];
    this.fragmentOpcode = null;
    this.fragmentBytes = 0;
    if (opcode === Opcode.Text) {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(data);
      } catch {
        throw new FrameError('The server sent text that is not UTF-8', INVALID_PAYLOAD);
      }
      this.listener.message({ type: 'text', data: text });
    } else {
      this.listener.message({ type: 'binary', data: new Uint8Array(data) });
    }
  }

  /**
   * Closes because of a fault: with the code the fault calls for, and its message as the error.
   * @param error The fault.
   */
  private fail(error: unknown): void {
    this.reading = false;
    this.fragments = [];
    const message: string = error instanceof Error ? error.message : String(error);
    const code: number = error instanceof FrameError ? error.code : PROTOCOL_ERROR;
    this.closing ??= { code, reason: '', error: message };
    this.sendClose(code, '');
    this.socket.end();
    this.closeTimer ??= setTimeout((): void => {
      this.socket.destroy();
    }, CLOSE_TIMEOUT_MS);
  }

  /**
   * Sends a close frame, once.
   * @param code The close code.
   * @param reason The close reason, cut to fit a control frame.
   */
  private sendClose(code: number, reason: string): void {
    if (this.closeSent || this.socket.destroyed || !this.socket.writable) {
      this.closeSent = true;
      return;
    }
    this.closeSent = true;
    const text: Buffer = Buffer.from(reason, 'utf8').subarray(0, 123);
    const payload: Buffer = Buffer.alloc(2 + text.byteLength);
    payload.writeUInt16BE(code, 0);
    text.copy(payload, 2);
    this.socket.write(encodeFrame(Opcode.Close, payload));
  }

  /**
   * Tells the owner the connection has closed, once.
   */
  private finish(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    clearTimeout(this.closeTimer);
    const closing: { code: number; reason: string; error?: string } = this.closing ?? {
      code: ABNORMAL_CLOSURE,
      reason: '',
      error: 'The connection was lost',
    };
    this.listener.closed(closing.code, closing.reason, closing.error);
  }
}
