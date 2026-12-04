import { Buffer } from 'node:buffer';
import { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { ApiSocketMessage } from '@shared/api/api-client-streams';
import {
  acceptFor,
  encodeFrame,
  Frame,
  FrameError,
  FrameReader,
  Opcode,
  readClose,
  WebSocketSession,
} from './api-client-websocket';

/**
 * Builds a frame as a server sends it: unmasked.
 * @param opcode The opcode.
 * @param payload The payload.
 * @param fin Whether it ends its message.
 * @returns Returns the frame.
 */
function serverFrame(opcode: number, payload: Buffer | string, fin: boolean = true): Buffer {
  const data: Buffer = typeof payload === 'string' ? Buffer.from(payload) : payload;
  const length: number = data.byteLength;
  const header: Buffer =
    length < 126
      ? Buffer.from([(fin ? 0x80 : 0) | opcode, length])
      : Buffer.from([(fin ? 0x80 : 0) | opcode, 126, length >> 8, length & 0xff]);
  return Buffer.concat([header, data]);
}

/**
 * Unmasks a frame a client sent, for checking what it said.
 * @param frame The frame.
 * @returns Returns its opcode and payload.
 */
function clientFrame(frame: Buffer): { readonly opcode: number; readonly payload: Buffer } {
  const reader: FrameReader = new FrameReader(1 << 20, 'client');
  const [read]: Frame[] = reader.push(frame);
  return { opcode: read.opcode, payload: read.payload };
}

/**
 * A connection standing in for a server's end: what the client writes is kept, and what the test
 * pushes is what the client reads.
 */
class FakeConnection extends Duplex {
  /**
   * Holds the frames the client wrote.
   */
  public readonly written: Buffer[] = [];

  /**
   * Keeps what the client writes.
   * @param chunk The bytes.
   * @param _encoding Unused.
   * @param callback Says the write is done.
   */
  public override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.written.push(chunk);
    callback();
  }

  /**
   * Reads nothing until the test pushes it.
   */
  public override _read(): void {
    // The test pushes what the server says.
  }

  /**
   * Ends the client's writing, and the connection with it, as a server answering a close would.
   * @param callback Says the end is done.
   */
  public override _final(callback: (error?: Error | null) => void): void {
    callback();
    this.push(null);
  }
}

/**
 * Opens a session over a fake connection, recording what it tells its owner.
 * @param head What the server sent after its answer.
 * @param maxMessageBytes The largest message read.
 * @returns Returns the connection, the session and what was heard.
 */
function open(
  head: Buffer = Buffer.alloc(0),
  maxMessageBytes: number = 1024,
): {
  readonly connection: FakeConnection;
  readonly session: WebSocketSession;
  readonly messages: ApiSocketMessage[];
  readonly closes: { code: number; reason: string; error?: string }[];
} {
  const connection: FakeConnection = new FakeConnection();
  const messages: ApiSocketMessage[] = [];
  const closes: { code: number; reason: string; error?: string }[] = [];
  const session: WebSocketSession = new WebSocketSession(connection, head, maxMessageBytes, {
    message: (message: ApiSocketMessage): void => {
      messages.push(message);
    },
    closed: (code: number, reason: string, error?: string): void => {
      closes.push({ code, reason, ...(error === undefined ? {} : { error }) });
    },
  });
  return { connection, session, messages, closes };
}

/**
 * Waits for the connection's events to be delivered.
 * @returns Returns a promise resolving shortly.
 */
function settle(): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, 10);
  });
}

describe('the WebSocket handshake', () => {
  it('acceptsTheKeyWithTheValueRfc6455Gives', () => {
    // The worked example in RFC 6455 §1.3.
    expect(acceptFor('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });
});

describe('encodeFrame', () => {
  it('masksAShortTextFrame_asAClientMust', () => {
    const frame: Buffer = encodeFrame(Opcode.Text, Buffer.from('Hello'), Buffer.from([1, 2, 3, 4]));

    expect(frame[0]).toBe(0x81);
    expect(frame[1]).toBe(0x80 | 5);
    expect(clientFrame(frame).payload.toString()).toBe('Hello');
  });

  it('statesALongerLengthInTwoOrEightBytes', () => {
    expect(encodeFrame(Opcode.Binary, Buffer.alloc(300))[1]).toBe(0x80 | 126);
    expect(encodeFrame(Opcode.Binary, Buffer.alloc(70_000))[1]).toBe(0x80 | 127);
    expect(clientFrame(encodeFrame(Opcode.Binary, Buffer.alloc(70_000, 7))).payload).toEqual(
      Buffer.alloc(70_000, 7),
    );
  });
});

describe('FrameReader', () => {
  it('readsFramesCutAnywhere', () => {
    const reader: FrameReader = new FrameReader(1024);
    const bytes: Buffer = Buffer.concat([serverFrame(Opcode.Text, 'one'), serverFrame(2, 'two')]);

    expect(reader.push(bytes.subarray(0, 3))).toEqual([]);
    const frames: Frame[] = reader.push(bytes.subarray(3));

    expect(frames.map((frame: Frame): string => frame.payload.toString())).toEqual(['one', 'two']);
  });

  it('refusesAFrameOverTheLimit_beforeItArrives', () => {
    const reader: FrameReader = new FrameReader(100);

    expect((): Frame[] =>
      reader.push(serverFrame(Opcode.Binary, Buffer.alloc(200)).subarray(0, 4)),
    ).toThrow(FrameError);
  });

  it('refusesAReservedBit_sinceNoExtensionWasOffered', () => {
    const reader: FrameReader = new FrameReader(100);

    expect((): Frame[] => reader.push(Buffer.from([0xc1, 0]))).toThrow(/reserved bit/);
  });
});

describe('FrameReader, hardened (security review of #1710)', () => {
  it('refusesAMaskedServerFrame_asRfc6455Asks', () => {
    const reader: FrameReader = new FrameReader(1024);

    expect((): Frame[] => reader.push(encodeFrame(Opcode.Text, Buffer.from('hi')))).toThrow(
      /masked/,
    );
  });

  it('readsALargeFrameDrippedInSmallPieces_withoutCopyingItOverAndOver', () => {
    const reader: FrameReader = new FrameReader(1 << 22);
    const payload: Buffer = Buffer.alloc(1 << 21, 9);
    const header: Buffer = Buffer.alloc(10);
    header[0] = 0x82;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.byteLength), 2);
    const frame: Buffer = Buffer.concat([header, payload]);
    const frames: Frame[] = [];
    const started: number = performance.now();

    for (let at: number = 0; at < frame.byteLength; at += 1024) {
      frames.push(...reader.push(frame.subarray(at, at + 1024)));
    }

    expect(frames.length).toBe(1);
    expect(frames[0].payload.equals(payload)).toBe(true);
    expect(frames[0].size).toBe(frame.byteLength);
    // Quadratic joining took seconds here; linear takes milliseconds.
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('readClose', () => {
  it('refusesHalfACode_aCodeThatMayNotBeSent_andAReasonThatIsntUtf8', () => {
    expect((): unknown => readClose(Buffer.from([0x03]))).toThrow(/half a code/);
    for (const code of [0, 999, 1004, 1005, 1006, 1015, 1100, 2999, 5000]) {
      const payload: Buffer = Buffer.alloc(2);
      payload.writeUInt16BE(code, 0);
      expect((): unknown => readClose(payload)).toThrow(FrameError);
    }
    expect((): unknown => readClose(Buffer.from([0x03, 0xe8, 0xff, 0xfe]))).toThrow(/UTF-8/);
    expect(readClose(Buffer.from([0x0f, 0xa0])).code).toBe(4000);
  });

  it('readsTheCodeAndReason_orNoStatusForAnEmptyPayload', () => {
    const payload: Buffer = Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('bye')]);

    expect(readClose(payload)).toEqual({ code: 1000, reason: 'bye' });
    expect(readClose(Buffer.alloc(0))).toEqual({ code: 1005, reason: '' });
  });
});

describe('WebSocketSession', () => {
  it('handsOverTextAndBinaryMessages_includingOneSentWithTheHandshake', async () => {
    const { connection, messages } = open(serverFrame(Opcode.Text, 'early'));

    connection.push(serverFrame(Opcode.Binary, Buffer.from([1, 2, 3])));
    await settle();

    expect(messages).toEqual([
      { type: 'text', data: 'early' },
      { type: 'binary', data: new Uint8Array([1, 2, 3]) },
    ]);
  });

  it('joinsAFragmentedMessage_answeringAPingInTheMiddle', async () => {
    const { connection, messages } = open();

    connection.push(serverFrame(Opcode.Text, 'Hel', false));
    connection.push(serverFrame(Opcode.Ping, 'are you there'));
    connection.push(serverFrame(Opcode.Continuation, 'lo'));
    await settle();

    expect(messages).toEqual([{ type: 'text', data: 'Hello' }]);
    const pong: { readonly opcode: number; readonly payload: Buffer } = clientFrame(
      connection.written[0],
    );
    expect(pong.opcode).toBe(Opcode.Pong);
    expect(pong.payload.toString()).toBe('are you there');
  });

  it('sendsMaskedTextAndBinary', () => {
    const { connection, session } = open();

    session.send({ type: 'text', data: 'hi' });
    session.send({ type: 'binary', data: new Uint8Array([9]) });

    expect(clientFrame(connection.written[0])).toEqual({
      opcode: Opcode.Text,
      payload: Buffer.from('hi'),
    });
    expect(clientFrame(connection.written[1]).opcode).toBe(Opcode.Binary);
  });

  it('echoesTheServersClose_andReportsItsCodeAndReason', async () => {
    const { connection, session, closes } = open();

    connection.push(
      serverFrame(Opcode.Close, Buffer.concat([Buffer.from([0x0f, 0xa0]), Buffer.from('later')])),
    );
    await settle();

    expect(clientFrame(connection.written[0]).opcode).toBe(Opcode.Close);
    expect(closes).toEqual([{ code: 4000, reason: 'later' }]);
    expect(session.open).toBe(false);
  });

  it('closesWithAReasonWhenAskedTo_andRefusesToSendAfter', async () => {
    const { connection, session, closes } = open();

    session.close(1000, 'done');
    connection.push(serverFrame(Opcode.Close, Buffer.from([0x03, 0xe8])));
    await settle();

    const sent: { readonly opcode: number; readonly payload: Buffer } = clientFrame(
      connection.written[0],
    );
    expect(readClose(sent.payload)).toEqual({ code: 1000, reason: 'done' });
    expect(closes).toEqual([{ code: 1000, reason: 'done' }]);
    expect((): void => session.send({ type: 'text', data: 'late' })).toThrow(/closed/);
  });

  it('closesWithMessageTooBig_whenAMessageIsOverTheLimit', async () => {
    const { connection, closes } = open(Buffer.alloc(0), 4);

    connection.push(serverFrame(Opcode.Text, 'too long'));
    await settle();

    expect(readClose(clientFrame(connection.written[0]).payload).code).toBe(1009);
    expect(closes[0]).toEqual({
      code: 1009,
      reason: '',
      error: 'A message was over the size limit',
    });
  });

  it('failsWith1002_whenTheServerMasksAFrame', async () => {
    const { connection, closes, messages } = open();

    connection.push(encodeFrame(Opcode.Text, Buffer.from('sneaky')));
    await settle();

    expect(messages).toEqual([]);
    expect(readClose(clientFrame(connection.written[0]).payload).code).toBe(1002);
    expect(closes[0].code).toBe(1002);
  });

  it('cutsOffAFloodOfEmptyContinuationFrames', async () => {
    const { connection, closes } = open(Buffer.alloc(0), 1 << 20);

    connection.push(serverFrame(Opcode.Text, 'a', false));
    connection.push(
      Buffer.concat(Array.from({ length: 5000 }, (): Buffer => serverFrame(0, '', false))),
    );
    await settle();

    expect(closes[0]).toMatchObject({
      code: 1009,
      error: 'A message was split into too many frames',
    });
  });

  it('countsFrameHeadsTowardTheSizeLimit', async () => {
    const { connection, closes } = open(Buffer.alloc(0), 100);

    connection.push(serverFrame(Opcode.Text, 'a', false));
    connection.push(
      Buffer.concat(Array.from({ length: 60 }, (): Buffer => serverFrame(0, '', false))),
    );
    await settle();

    expect(closes[0]?.code).toBe(1009);
  });

  it('answersAnInvalidCloseCodeWith1002_ratherThanEchoingIt', async () => {
    const { connection, closes } = open();

    connection.push(serverFrame(Opcode.Close, Buffer.from([0x03, 0xed])));
    await settle();

    expect(readClose(clientFrame(connection.written[0]).payload).code).toBe(1002);
    expect(closes[0].code).toBe(1002);
  });

  it('ignoresWhatTheServerSendsAfterBreakingTheProtocol', async () => {
    const { connection, messages } = open();

    connection.push(Buffer.concat([Buffer.from([0xc1, 0]), serverFrame(Opcode.Text, 'late')]));
    connection.push(serverFrame(Opcode.Text, 'later'));
    await settle();

    expect(messages).toEqual([]);
  });

  it('reportsAnAbnormalClosure_whenTheConnectionIsLostWithoutAClose', async () => {
    const { connection, closes } = open();

    connection.destroy();
    await settle();

    expect(closes).toEqual([{ code: 1006, reason: '', error: 'The connection was lost' }]);
  });
});
