import { Buffer } from 'node:buffer';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import {
  ApiSocketOpenOutcome,
  ApiSocketUpdate,
  ApiStreamUpdate,
} from '@shared/api/api-client-streams';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import { HttpOutcome, ResolvedHttpRequest } from '@shared/api/api-client-types';
import {
  ContributionContext,
  ContributionListener,
  ContributionLogger,
  InvokeHandler,
} from '../main-contribution';
import {
  ApiClientContribution,
  handshakeMismatch,
  isSocketMessage,
  withoutHandshakeHeaders,
} from './api-client.contribution';
import { ApiPassphrases, SecretStorage } from './api-client-passphrases';
import { createApiTransport } from './api-client-transport';
import { acceptFor, FrameReader, Opcode } from './api-client-websocket';

/**
 * Builds a frame as a server sends it: unmasked, and short.
 * @param opcode The opcode.
 * @param payload The payload.
 * @returns Returns the frame.
 */
function serverFrame(opcode: Opcode, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.byteLength]), payload]);
}

/**
 * A window standing in for the renderer that opened a stream or socket: it keeps what is pushed to
 * it, and can be closed.
 */
class FakeSender {
  /**
   * Holds what was pushed, as channel and arguments.
   */
  public readonly pushed: { readonly channel: string; readonly args: unknown[] }[] = [];

  /**
   * Holds the listeners, by event.
   */
  private readonly listeners: Map<string, (() => void)[]> = new Map<string, (() => void)[]>();

  /**
   * Holds whether the window has gone.
   */
  private destroyed: boolean = false;

  /**
   * Keeps a push.
   * @param channel The channel.
   * @param args The arguments.
   */
  public send(channel: string, ...args: unknown[]): void {
    this.pushed.push({ channel, args });
  }

  /**
   * Reports whether the window has gone.
   * @returns Returns true when it has.
   */
  public isDestroyed(): boolean {
    return this.destroyed;
  }

  /**
   * Listens for an event of the window.
   * @param event The event.
   * @param listener The listener.
   */
  public on(event: string, listener: () => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }

  /**
   * Stops listening for an event of the window.
   * @param event The event.
   * @param listener The listener.
   */
  public off(event: string, listener: () => void): void {
    this.listeners.set(
      event,
      (this.listeners.get(event) ?? []).filter((known: () => void): boolean => known !== listener),
    );
  }

  /**
   * Raises an event of the window.
   * @param event The event.
   */
  public emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener();
    }
  }

  /**
   * Closes the window.
   */
  public destroy(): void {
    this.destroyed = true;
    this.emit('destroyed');
  }

  /**
   * Gets the updates pushed on a channel.
   * @param channel The channel.
   * @returns Returns the updates, without their ids.
   */
  public updates<T>(channel: string): T[] {
    return this.pushed
      .filter((push: { readonly channel: string }): boolean => push.channel === channel)
      .flatMap((push: { readonly args: unknown[] }): T[] => push.args[1] as T[]);
  }
}

/**
 * Builds a passphrase store that is never asked anything.
 * @returns Returns the store.
 */
function noSecrets(): ApiPassphrases {
  const storage: SecretStorage = {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (plaintext: string): Buffer => Buffer.from(plaintext),
    decryptString: (encrypted: Buffer): string => encrypted.toString(),
  };
  return new ApiPassphrases((): Promise<SecretStorage> => Promise.resolve(storage), {
    read: (): Promise<Buffer | null> => Promise.resolve(null),
    write: (): Promise<void> => Promise.resolve(),
    remove: (): Promise<void> => Promise.resolve(),
  });
}

/**
 * Waits until a condition holds, or fails.
 * @param condition The condition.
 * @returns Returns a promise resolving when it holds.
 */
async function until(condition: () => boolean): Promise<void> {
  for (let tries: number = 0; tries < 200; tries += 1) {
    if (condition()) {
      return;
    }
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error('Timed out waiting');
}

describe('ApiClientContribution streams and sockets', () => {
  let server: Server;
  let base: string;
  let handlers: Map<string, InvokeHandler>;
  let listeners: Map<string, ContributionListener>;
  let contribution: ApiClientContribution;
  let sender: FakeSender;
  let serverSockets: Duplex[];
  let switchedClosed: boolean = false;

  beforeAll(async () => {
    serverSockets = [];
    server = createServer((request: IncomingMessage, response: ServerResponse): void => {
      if (request.url === '/events') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('event: tick\nid: 1\ndata: one\n\n');
        response.write(': still here\nretry: 500\ndata: two\n');
        response.end('data: lines\n\n');
      } else if (request.url === '/switch') {
        // A plain request answered as if it had asked to switch protocols.
        serverSockets.push(request.socket);
        request.socket.on('close', (): void => {
          switchedClosed = true;
        });
        request.socket.write(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: other\r\nConnection: Upgrade\r\n\r\n',
        );
      } else if (request.url === '/token') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"access_token":"socket-token-1","expires_in":3600}');
      } else if (request.url === '/auth-events') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(`data: ${String(request.headers.authorization)}\n\n`);
      } else if (request.url === '/forever') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: first\n\n');
      } else {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{"error":"no"}');
      }
    });
    server.on('upgrade', (request: IncomingMessage, socket: Duplex): void => {
      serverSockets.push(socket);
      if (request.url === '/refuse') {
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const key: string = String(request.headers['sec-websocket-key']);
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${request.url === '/wrong' ? 'nope' : acceptFor(key)}`,
          `X-Seen-Auth: ${String(request.headers.authorization)}`,
          ...(request.url === '/extension' ? ['Sec-WebSocket-Extensions: permessage-deflate'] : []),
          ...(request.url === '/protocol' ? ['Sec-WebSocket-Protocol: evil'] : []),
          '',
          '',
        ].join('\r\n'),
      );
      socket.write(serverFrame(Opcode.Text, Buffer.from('welcome')));
      const reader: FrameReader = new FrameReader(1 << 20, 'client');
      socket.on('data', (chunk: Buffer): void => {
        for (const frame of reader.push(chunk)) {
          if (frame.opcode === Opcode.Close) {
            socket.end(serverFrame(Opcode.Close, frame.payload));
          } else {
            // Echoes what it is sent, as it was sent.
            socket.write(serverFrame(frame.opcode, frame.payload));
          }
        }
      });
      socket.on('error', (): void => undefined);
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    for (const socket of serverSockets) {
      socket.destroy();
    }
    server.close();
  });

  beforeEach(() => {
    handlers = new Map<string, InvokeHandler>();
    listeners = new Map<string, ContributionListener>();
    const log: ContributionLogger = {
      error: (): void => undefined,
      warn: (): void => undefined,
      info: (): void => undefined,
    };
    const context: ContributionContext = {
      handle: (channel: string, handler: InvokeHandler): void => {
        handlers.set(channel, handler);
      },
      on: (channel: string, listener: ContributionListener): void => {
        listeners.set(channel, listener);
      },
      send: (): void => undefined,
      permission: <T>(): T => {
        throw new Error('none');
      },
      mainWindow: (): null => null,
      log,
    };
    contribution = new ApiClientContribution(
      createApiTransport((): Promise<string> => Promise.resolve('DIRECT')),
      noSecrets(),
      noSecrets(),
    );
    contribution.activate(context);
    sender = new FakeSender();
  });

  /**
   * Builds a resolved request.
   * @param url Where it goes.
   * @param values Anything else.
   * @returns Returns the request.
   */
  function request(url: string, values: Partial<ResolvedHttpRequest> = {}): ResolvedHttpRequest {
    return {
      id: 'r1',
      method: 'GET',
      url,
      headers: {},
      body: null,
      timeoutMs: 5_000,
      followRedirects: true,
      ...values,
    };
  }

  /**
   * Invokes a channel as the fake window.
   * @param channel The channel.
   * @param args The arguments.
   * @returns Returns the handler's answer.
   */
  async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    return (await handlers.get(channel)!({ sender } as never, ...args)) as T;
  }

  it('pushesAStreamsHeadAndEachEvent_thenResolvesItsEnd', async () => {
    const outcome: HttpOutcome = await invoke<HttpOutcome>(
      ApiClientChannel.Stream,
      request(`http://${base}/events`),
    );

    expect(outcome.kind).toBe('response');
    const updates: ApiStreamUpdate[] = sender.updates<ApiStreamUpdate>(
      ApiClientChannel.StreamUpdate,
    );
    expect(updates[0]).toMatchObject({ kind: 'head', status: 200, streaming: true });
    expect(
      updates
        .slice(1)
        .map((update: ApiStreamUpdate): unknown => (update.kind === 'event' ? update.event : null)),
    ).toEqual([
      { event: 'tick', data: 'one', id: '1' },
      { event: 'message', data: 'two\nlines', id: '1', retry: 500 },
    ]);
    expect(outcome.kind === 'response' && outcome.body).toBe('');
  });

  it('readsAnAnswerThatIsNoEventStream_asASendWould', async () => {
    const outcome: HttpOutcome = await invoke<HttpOutcome>(
      ApiClientChannel.Stream,
      request(`http://${base}/missing`),
    );

    expect(outcome).toMatchObject({ kind: 'response', status: 404, body: '{"error":"no"}' });
    expect(sender.updates<ApiStreamUpdate>(ApiClientChannel.StreamUpdate)).toEqual([
      expect.objectContaining({ kind: 'head', streaming: false }),
    ]);
  });

  it('stopsAStreamWhenCancelled_reportingItAsStoppedNotFailed', async () => {
    const pending: Promise<HttpOutcome> = invoke<HttpOutcome>(
      ApiClientChannel.Stream,
      request(`http://${base}/forever`, { id: 's1', timeoutMs: 100 }),
    );
    await until((): boolean => sender.updates(ApiClientChannel.StreamUpdate).length >= 2);
    // Past the timeout, which covers only the wait for the answer to start.
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 200);
    });
    listeners.get(ApiClientChannel.Cancel)!({} as never, 's1');

    expect(await pending).toMatchObject({ kind: 'failure', cancelled: true, message: 'Stopped' });
  });

  it('opensAWebSocket_sendsAndHearsMessagesBothWays_andClosesIt', async () => {
    const opened: ApiSocketOpenOutcome = await invoke<ApiSocketOpenOutcome>(
      ApiClientChannel.SocketOpen,
      request(`ws://${base}/chat`, { id: 'w1', headers: { Authorization: 'Bearer t' } }),
    );

    expect(opened).toMatchObject({ kind: 'open', id: 'w1' });
    expect(opened.kind === 'open' && opened.headers['x-seen-auth']).toBe('Bearer t');
    await invoke(ApiClientChannel.SocketSend, 'w1', { type: 'text', data: 'hello' });
    await invoke(ApiClientChannel.SocketSend, 'w1', {
      type: 'binary',
      data: new Uint8Array([1, 2]),
    });
    await until((): boolean => sender.updates(ApiClientChannel.SocketUpdate).length >= 3);
    listeners.get(ApiClientChannel.SocketClose)!({ sender } as never, 'w1');
    await until((): boolean => sender.updates(ApiClientChannel.SocketUpdate).length >= 4);

    const updates: ApiSocketUpdate[] = sender.updates<ApiSocketUpdate>(
      ApiClientChannel.SocketUpdate,
    );
    expect(
      updates
        .slice(0, 3)
        .map((update: ApiSocketUpdate): unknown =>
          update.kind === 'message' ? update.message : null,
        ),
    ).toEqual([
      { type: 'text', data: 'welcome' },
      { type: 'text', data: 'hello' },
      { type: 'binary', data: new Uint8Array([1, 2]) },
    ]);
    expect(updates[3]).toMatchObject({ kind: 'closed', code: 1000 });
  });

  it('closesTheSocket_whenTheWindowThatOpenedItGoes', async () => {
    await invoke(ApiClientChannel.SocketOpen, request(`ws://${base}/chat`, { id: 'w2' }));

    sender.destroy();
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 50);
    });

    await expect(
      invoke(ApiClientChannel.SocketSend, 'w2', { type: 'text', data: 'anyone?' }),
    ).rejects.toThrow(/not open/);
  });

  it('reportsAServerThatWontSwitch_orAnswersWithTheWrongAccept', async () => {
    expect(await invoke(ApiClientChannel.SocketOpen, request(`ws://${base}/refuse`))).toMatchObject(
      {
        kind: 'failure',
        message: 'The server answered 403 Forbidden instead of opening a WebSocket',
      },
    );
    expect(await invoke(ApiClientChannel.SocketOpen, request(`ws://${base}/wrong`))).toMatchObject({
      kind: 'failure',
      message: "The server's answer didn't open a WebSocket properly",
    });
  });

  it('closesTheConnection_whenAPlainRequestIsAnsweredWithA101', async () => {
    switchedClosed = false;

    const outcome: HttpOutcome = await invoke<HttpOutcome>(
      ApiClientChannel.Send,
      request(`http://${base}/switch`, { id: 'p1' }),
    );

    expect(outcome.kind).toBe('failure');
    await until((): boolean => switchedClosed);
  });

  it('refusesAServerThatTurnsOnAnExtensionOrPicksAnUnofferedSubprotocol', async () => {
    const extension: ApiSocketOpenOutcome = await invoke<ApiSocketOpenOutcome>(
      ApiClientChannel.SocketOpen,
      request(`ws://${base}/extension`),
    );
    const protocol: ApiSocketOpenOutcome = await invoke<ApiSocketOpenOutcome>(
      ApiClientChannel.SocketOpen,
      request(`ws://${base}/protocol`),
    );

    expect(extension.kind === 'failure' && extension.message).toMatch(/extension/);
    expect(protocol.kind === 'failure' && protocol.message).toMatch(/subprotocol/);
  });

  it('letsOnlyTheWindowThatOpenedASocketUseIt', async () => {
    await invoke(ApiClientChannel.SocketOpen, request(`ws://${base}/chat`, { id: 'w4' }));
    const stranger: FakeSender = new FakeSender();

    expect((): unknown =>
      handlers.get(ApiClientChannel.SocketSend)!({ sender: stranger } as never, 'w4', {
        type: 'text',
        data: 'hi',
      }),
    ).toThrow(/not open/);
    listeners.get(ApiClientChannel.SocketClose)!({ sender: stranger } as never, 'w4');
    await invoke(ApiClientChannel.SocketSend, 'w4', { type: 'text', data: 'still mine' });

    listeners.get(ApiClientChannel.SocketClose)!({ sender } as never, 'w4');
  });

  it('closesASocket_whenItsWindowReloads', async () => {
    await invoke(ApiClientChannel.SocketOpen, request(`ws://${base}/chat`, { id: 'w5' }));

    sender.emit('did-navigate');
    await until((): boolean =>
      sender
        .updates<ApiSocketUpdate>(ApiClientChannel.SocketUpdate)
        .some((update: ApiSocketUpdate): boolean => update.kind === 'closed'),
    );

    await expect(
      invoke(ApiClientChannel.SocketSend, 'w5', { type: 'text', data: 'anyone?' }),
    ).rejects.toThrow(/not open/);
  });

  /**
   * An OAuth 2.0 auth whose token endpoint is the test server, under an owner of its own.
   * @returns Returns the signing.
   */
  function oauth2(): ResolvedSigning {
    return {
      kind: 'oauth2',
      grant: 'client-credentials',
      authUrl: '',
      tokenUrl: `http://${base}/token`,
      clientId: 'c',
      clientSecret: 's',
      scope: '',
      username: '',
      password: '',
      pkce: true,
      clientAuth: 'basic',
      owner: `doc#${crypto.randomUUID()}`,
      acquire: true,
    };
  }

  it('opensAnEventStream_withItsOAuth2Token (#1668)', async () => {
    await invoke<HttpOutcome>(
      ApiClientChannel.Stream,
      request(`http://${base}/auth-events`, { signing: oauth2() }),
    );

    const events: unknown[] = sender
      .updates<ApiStreamUpdate>(ApiClientChannel.StreamUpdate)
      .map((update: ApiStreamUpdate): unknown => (update.kind === 'event' ? update.event : null))
      .filter((event: unknown): boolean => event !== null);
    expect(events).toEqual([expect.objectContaining({ data: 'Bearer socket-token-1' })]);
  });

  it('opensAWebSocket_withItsOAuth2TokenOnTheHandshake (#1668)', async () => {
    const opened: ApiSocketOpenOutcome = await invoke<ApiSocketOpenOutcome>(
      ApiClientChannel.SocketOpen,
      request(`ws://${base}/chat`, {
        id: 'w-oauth',
        headers: { authorization: 'typed' },
        signing: oauth2(),
      }),
    );

    expect(opened.kind === 'open' && opened.headers['x-seen-auth']).toBe('Bearer socket-token-1');
    listeners.get(ApiClientChannel.SocketClose)!({ sender } as never, 'w-oauth');
  });

  it.each([
    ['Digest', { kind: 'digest', username: 'u', password: 'p' }],
    [
      'AWS Signature',
      {
        kind: 'aws-sigv4',
        accessKeyId: 'a',
        secretAccessKey: 's',
        sessionToken: '',
        region: 'r',
        service: 'execute-api',
        unsignedPayload: false,
      },
    ],
    [
      'OAuth 1.0a',
      {
        kind: 'oauth1',
        signatureMethod: 'HMAC-SHA1',
        consumerKey: 'k',
        consumerSecret: 's',
        token: '',
        tokenSecret: '',
        realm: '',
      },
    ],
  ])('refusesAWebSocketWhoseAuthIs_%s (#1668)', async (_case: string, signing: object) => {
    const opened: ApiSocketOpenOutcome = await invoke<ApiSocketOpenOutcome>(
      ApiClientChannel.SocketOpen,
      request(`ws://${base}/chat`, { id: 'w-signed', signing: signing as ResolvedSigning }),
    );

    expect([
      opened.kind,
      opened.kind === 'failure' &&
        opened.message.includes("can't be opened with Digest, AWS Signature or OAuth 1.0"),
    ]).toEqual(['failure', true]);
  });

  it('refusesAnAddressThatIsNotAWebSocketOne', async () => {
    expect(await invoke(ApiClientChannel.SocketOpen, request(`http://${base}/chat`))).toMatchObject(
      { kind: 'failure', message: 'A WebSocket address starts with ws:// or wss://' },
    );
  });

  it('refusesToSendWhatIsNotAMessage', async () => {
    await invoke(ApiClientChannel.SocketOpen, request(`ws://${base}/chat`, { id: 'w3' }));

    await expect(
      invoke(ApiClientChannel.SocketSend, 'w3', { type: 'binary', data: 'x' }),
    ).rejects.toThrow(/Not a WebSocket message/);
    listeners.get(ApiClientChannel.SocketClose)!({ sender } as never, 'w3');
  });
});

describe('ApiClientContribution, hardened (security review of #1710)', () => {
  it('handshakeMismatch_refusesAnExtensionOrSubprotocolThatWasntOffered', () => {
    expect(handshakeMismatch({}, { 'sec-websocket-extensions': 'permessage-deflate' })).toMatch(
      /extension/,
    );
    expect(handshakeMismatch({}, { 'sec-websocket-protocol': 'chat' })).toMatch(/not offered/);
    expect(
      handshakeMismatch(
        { 'Sec-WebSocket-Protocol': 'v1, chat' },
        { 'sec-websocket-protocol': 'chat' },
      ),
    ).toBeNull();
    expect(handshakeMismatch({}, {})).toBeNull();
  });
});

describe('the handshake helpers', () => {
  it('leaveOutTheHeadersTheEngineSets', () => {
    expect(
      withoutHandshakeHeaders({
        Upgrade: 'h2c',
        'Sec-WebSocket-Protocol': 'chat',
        'sec-websocket-extensions': 'permessage-deflate',
      }),
    ).toEqual({ 'Sec-WebSocket-Protocol': 'chat' });
  });

  it('checkAMessagesShapeAndSize', () => {
    expect(isSocketMessage({ type: 'text', data: 'ok' }, 10)).toBe(true);
    expect(isSocketMessage({ type: 'text', data: 'far too long' }, 10)).toBe(false);
    expect(isSocketMessage({ type: 'binary', data: new Uint8Array(2) }, 10)).toBe(true);
    expect(isSocketMessage({ type: 'other', data: '' }, 10)).toBe(false);
    expect(isSocketMessage(null, 10)).toBe(false);
  });
});
