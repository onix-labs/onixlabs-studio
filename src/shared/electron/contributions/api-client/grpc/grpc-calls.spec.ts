import { Buffer } from 'node:buffer';
import { Metadata, Server, ServerCredentials, type ServerDuplexStream } from '@grpc/grpc-js';
import type { WebContents } from 'electron';
import { parse, type Root, type Type } from 'protobufjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiClientChannel } from '@shared/api/api-client-channels';
import type { ResolvedHttpRequest } from '@shared/api/api-client-types';
import type {
  ApiGrpcDescription,
  ApiGrpcMethod,
  ApiGrpcOutcome,
  ApiGrpcUpdate,
  ResolvedGrpcCall,
} from '@shared/api/api-grpc-types';
import type {
  ContributionContext,
  ContributionListener,
  ContributionLogger,
  InvokeHandler,
} from '../../main-contribution';
import { ApiGrpcCalls, describeError, messageFrom, metadataOf, metadataText } from './grpc-calls';
import type { Route } from '../api-client-proxy';
import { loadProtos } from './grpc-protos';
import { type GreeterServer, startGreeter, writeGreeterProtos } from './grpc-test-server.testing';

/**
 * A window standing in for the renderer that started a call: it keeps what is pushed to it.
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
   * Keeps a push.
   * @param channel The channel.
   * @param args The arguments.
   */
  public send(channel: string, ...args: unknown[]): void {
    this.pushed.push({ channel, args });
  }

  /**
   * Reports whether the window has gone.
   * @returns Returns false: it never goes.
   */
  public isDestroyed(): boolean {
    return false;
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
   * Raises an event of the window.
   * @param event The event.
   */
  public emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener();
    }
  }

  /**
   * Gets the updates pushed for calls.
   * @returns Returns the updates.
   */
  public updates(): ApiGrpcUpdate[] {
    return this.pushed
      .filter(
        (push: { readonly channel: string }): boolean =>
          push.channel === String(ApiClientChannel.GrpcUpdate),
      )
      .flatMap(
        (push: { readonly args: unknown[] }): ApiGrpcUpdate[] => push.args[1] as ApiGrpcUpdate[],
      );
  }
}

/**
 * Waits until a condition holds, or fails.
 * @param condition The condition.
 * @returns Returns a promise resolving when it holds.
 */
async function until(condition: () => boolean): Promise<void> {
  for (let tries: number = 0; tries < 300; tries += 1) {
    if (condition()) {
      return;
    }
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error('Timed out waiting');
}

/**
 * Builds a resolved request for a gRPC server.
 * @param address The server's address.
 * @param extra What else it carries.
 * @returns Returns the request.
 */
function resolved(address: string, extra: Partial<ResolvedHttpRequest> = {}): ResolvedHttpRequest {
  return {
    id: `call-${Math.random()}`,
    method: 'POST',
    url: address,
    headers: {},
    body: null,
    timeoutMs: 5000,
    followRedirects: false,
    ...extra,
  };
}

describe('ApiGrpcCalls', () => {
  let protoPath: string;
  let plain: GreeterServer;
  let reflective: GreeterServer;
  let handlers: Map<string, InvokeHandler>;
  let listeners: Map<string, ContributionListener>;
  let calls: ApiGrpcCalls;
  let sender: FakeSender;
  let tokens: number;
  let proxied: boolean;

  beforeAll(async () => {
    protoPath = writeGreeterProtos();
    plain = await startGreeter(protoPath, false);
    reflective = await startGreeter(protoPath, true);
  });

  afterAll(async () => {
    await plain.stop();
    await reflective.stop();
  });

  beforeEach(() => {
    handlers = new Map<string, InvokeHandler>();
    listeners = new Map<string, ContributionListener>();
    tokens = 0;
    proxied = false;
    sender = new FakeSender();
    calls = new ApiGrpcCalls({
      certificates: {
        read: (): Promise<Buffer> => Promise.reject(new Error('No files here')),
        passphrase: (): Promise<string | undefined> => Promise.resolve(undefined),
      },
      accessToken: (request: ResolvedHttpRequest): Promise<string | undefined> => {
        tokens += 1;
        return Promise.resolve(request.signing?.kind === 'oauth2' ? 'token-1' : undefined);
      },
      watchWindow: (window: WebContents, gone: () => void): (() => void) => {
        (window as unknown as FakeSender).on('destroyed', gone);
        return (): void => undefined;
      },
      routes: (): Promise<readonly Route[]> =>
        Promise.resolve(
          proxied
            ? [{ endpoint: { scheme: 'http', host: 'proxy.test', port: 3128 } }, null]
            : [null],
        ),
    });
    const log: ContributionLogger = {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    } as unknown as ContributionLogger;
    const context: ContributionContext = {
      handle: (channel: string, handler: InvokeHandler): void => {
        handlers.set(channel, handler);
      },
      on: (channel: string, listener: ContributionListener): void => {
        listeners.set(channel, listener);
      },
      log,
    } as unknown as ContributionContext;
    calls.activate(context);
  });

  /**
   * Invokes a channel as the fake window.
   * @param channel The channel.
   * @param args The arguments.
   * @returns Returns what the handler returned.
   */
  function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    // Called from inside a promise, so a handler that throws rejects it, as IPC does.
    return Promise.resolve().then((): unknown =>
      handlers.get(channel)?.({ sender } as unknown as Parameters<InvokeHandler>[0], ...args),
    ) as Promise<T>;
  }

  /**
   * Sends on a channel as the fake window.
   * @param channel The channel.
   * @param args The arguments.
   */
  function send(channel: string, ...args: unknown[]): void {
    listeners.get(channel)?.({ sender } as unknown as Parameters<ContributionListener>[0], ...args);
  }

  /**
   * Builds a call of a method of the test service, its services from the `.proto` files.
   * @param method The method.
   * @param message The first message, as JSON.
   * @param extra What else the request carries.
   * @returns Returns the call.
   */
  function call(
    method: string,
    message: string,
    extra: Partial<ResolvedHttpRequest> = {},
  ): ResolvedGrpcCall {
    return {
      ...resolved(plain.address, extra),
      body: message,
      grpc: { source: 'proto', protoFiles: [protoPath], service: 'demo.Greeter', method },
    };
  }

  it('describes the services in .proto files, with an example of each message', async () => {
    const described: ApiGrpcDescription = await invoke<ApiGrpcDescription>(
      ApiClientChannel.GrpcDescribe,
      {
        ...resolved(plain.address),
        grpc: { source: 'proto', protoFiles: [protoPath] },
      },
    );
    expect(described.kind).toBe('described');
    if (described.kind !== 'described') {
      return;
    }
    expect(described.services.map((service) => service.name)).toEqual(['demo.Greeter']);
    const methods: readonly ApiGrpcMethod[] = described.services[0].methods;
    expect(
      methods.map((method) => [method.name, method.clientStreaming, method.serverStreaming]),
    ).toEqual([
      ['SayHello', false, false],
      ['Countdown', false, true],
      ['Collect', true, false],
      ['Chat', true, true],
    ]);
    const example: Record<string, unknown> = JSON.parse(methods[0].template) as Record<
      string,
      unknown
    >;
    expect(example).toEqual({
      name: '',
      mood: 'MOOD_UNKNOWN',
      tags: [''],
      big: '0',
      nested: { child: {}, label: '' },
      first_choice: '',
      counts: {},
    });
  });

  it('describes the services by asking the server, and calls with what it learnt', async () => {
    const described: ApiGrpcDescription = await invoke<ApiGrpcDescription>(
      ApiClientChannel.GrpcDescribe,
      {
        ...resolved(reflective.address),
        grpc: { source: 'reflection', protoFiles: [] },
      },
    );
    expect(described).toMatchObject({ kind: 'described', services: [{ name: 'demo.Greeter' }] });
    const outcome: ApiGrpcOutcome = await invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, {
      ...resolved(reflective.address),
      body: '{"name":"Ada"}',
      grpc: { source: 'reflection', protoFiles: [], service: 'demo.Greeter', method: 'SayHello' },
    });
    expect(outcome).toMatchObject({ kind: 'status', code: 0 });
    expect(sender.updates().filter((update) => update.kind === 'message')).toMatchObject([
      { text: JSON.stringify({ message: 'Hello Ada' }, null, 2) },
    ]);
  });

  it('says so when a server offers no reflection', async () => {
    const described: ApiGrpcDescription = await invoke<ApiGrpcDescription>(
      ApiClientChannel.GrpcDescribe,
      {
        ...resolved(plain.address),
        grpc: { source: 'reflection', protoFiles: [] },
      },
    );
    expect(described).toEqual({
      kind: 'failure',
      message: "The server doesn't offer reflection. Choose its .proto files instead.",
    });
  });

  it('makes a unary call with metadata and a bearer token, and reports its status', async () => {
    const outcome: ApiGrpcOutcome = await invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('SayHello', '{"name":"Grace","big":"9007199254740993"}', {
        headers: { 'X-Team': 'blue', Authorization: 'Basic replaced', 'trace-bin': 'AAE=' },
        signing: {
          kind: 'oauth2',
          grant: 'client_credentials',
          tokenUrl: 'https://auth.example.com/token',
          clientId: 'id',
          clientSecret: '',
          scope: '',
          audience: '',
          owner: 'doc#req',
          acquire: true,
        } as unknown as ResolvedHttpRequest['signing'],
      }),
    );
    expect(outcome).toMatchObject({ kind: 'status', code: 0, unverified: false });
    expect(tokens).toBe(1);
    const metadata: Metadata | undefined = plain.seen.get('SayHello');
    expect(metadata?.get('x-team')).toEqual(['blue']);
    expect(metadata?.get('authorization')).toEqual(['Bearer token-1']);
    expect(metadata?.get('trace-bin')).toEqual([Buffer.from([0, 1])]);
    const messages: ApiGrpcUpdate[] = sender
      .updates()
      .filter((update) => update.kind === 'message');
    expect(messages).toMatchObject([
      { text: JSON.stringify({ message: 'Hello Grace 9007199254740993' }, null, 2) },
    ]);
  });

  it('reports a status the server gave', async () => {
    const outcome: ApiGrpcOutcome = await invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('SayHello', '{"name":"fail"}'),
    );
    expect(outcome).toMatchObject({ kind: 'status', code: 5, details: 'No such person' });
  });

  it('refuses a message that names a field the type lacks, or is not JSON', async () => {
    expect(
      await invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, call('SayHello', '{"nmae":"x"}')),
    ).toMatchObject({ kind: 'failure', message: 'demo.HelloRequest has no field "nmae"' });
    expect(
      await invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, call('SayHello', '{nope')),
    ).toMatchObject({ kind: 'failure' });
  });

  it('refuses a method it does not know, or an address that is not gRPC', async () => {
    expect(
      await invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, call('Missing', '{}')),
    ).toMatchObject({
      kind: 'failure',
      message: 'demo.Greeter has no method Missing. Load the services again.',
    });
    expect(
      await invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, {
        ...call('SayHello', '{}'),
        url: 'ftp://example.com',
      }),
    ).toMatchObject({
      kind: 'failure',
      message: 'A gRPC address is written grpc://host:port, or grpcs://host:port for TLS.',
    });
  });

  it('refuses an auth that signs each request', async () => {
    expect(
      await invoke<ApiGrpcOutcome>(
        ApiClientChannel.GrpcCall,
        call('SayHello', '{}', {
          signing: {
            kind: 'digest',
            username: 'a',
            password: 'b',
          } as unknown as ResolvedHttpRequest['signing'],
        }),
      ),
    ).toMatchObject({ kind: 'failure' });
  });

  it('streams what a server-streaming call sends', async () => {
    const outcome: ApiGrpcOutcome = await invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('Countdown', '{"from":3}'),
    );
    expect(outcome).toMatchObject({ kind: 'status', code: 0 });
    expect(
      sender
        .updates()
        .filter((update) => update.kind === 'message')
        .map((update): unknown => (update.kind === 'message' ? JSON.parse(update.text) : null)),
    ).toEqual([{ message: '3' }, { message: '2' }, { message: '1' }]);
  });

  it('sends more messages on a client stream, and ends it', async () => {
    const running: Promise<ApiGrpcOutcome> = invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('Collect', '{"name":"one"}'),
    );
    const id: string = await waitForCall();
    await invoke<void>(ApiClientChannel.GrpcSend, id, '{"name":"two"}');
    await expect(invoke<void>(ApiClientChannel.GrpcSend, id, '{"bad":1}')).rejects.toThrow(
      'demo.HelloRequest has no field "bad"',
    );
    send(ApiClientChannel.GrpcEnd, id);
    expect(await running).toMatchObject({ kind: 'status', code: 0 });
    expect(sender.updates().filter((update) => update.kind === 'message')).toMatchObject([
      { text: JSON.stringify({ message: 'Hello one and two' }, null, 2) },
    ]);
  });

  it('talks both ways on a bidirectional call', async () => {
    const running: Promise<ApiGrpcOutcome> = invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('Chat', ''),
    );
    const id: string = await waitForCall();
    await invoke<void>(ApiClientChannel.GrpcSend, id, '{"name":"ping"}');
    await until((): boolean => sender.updates().some((update) => update.kind === 'message'));
    send(ApiClientChannel.GrpcEnd, id);
    expect(await running).toMatchObject({ kind: 'status', code: 0 });
    expect(sender.updates().filter((update) => update.kind === 'message')).toMatchObject([
      { text: JSON.stringify({ message: 'echo ping' }, null, 2) },
    ]);
  });

  it('cancels a call on request, and when its window goes', async () => {
    const running: Promise<ApiGrpcOutcome> = invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('Countdown', '{"from":-1}'),
    );
    const id: string = await waitForCall();
    await until((): boolean => sender.updates().some((update) => update.kind === 'message'));
    send(ApiClientChannel.GrpcCancel, id);
    expect(await running).toMatchObject({ kind: 'status', code: 1 });

    const again: Promise<ApiGrpcOutcome> = invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('Countdown', '{"from":-1}'),
    );
    await waitForCall();
    sender.emit('destroyed');
    expect(await again).toMatchObject({ kind: 'status', code: 1 });
  });

  it('lets only the window that started a call send on it', async () => {
    const running: Promise<ApiGrpcOutcome> = invoke<ApiGrpcOutcome>(
      ApiClientChannel.GrpcCall,
      call('Chat', ''),
    );
    const id: string = await waitForCall();
    const stranger: FakeSender = new FakeSender();
    await expect(
      Promise.resolve().then((): unknown =>
        handlers.get(ApiClientChannel.GrpcSend)?.(
          { sender: stranger } as unknown as Parameters<InvokeHandler>[0],
          id,
          '{}',
        ),
      ),
    ).rejects.toThrow("That call isn't open for more messages");
    // Nor cancel it.
    listeners.get(ApiClientChannel.GrpcCancel)?.(
      { sender: stranger } as unknown as Parameters<ContributionListener>[0],
      id,
    );
    await invoke<void>(ApiClientChannel.GrpcSend, id, '{"name":"still here"}');
    await until((): boolean => sender.updates().some((update) => update.kind === 'message'));
    calls.dispose();
    expect(await running).toMatchObject({ kind: 'status', code: 1 });
  });

  it('refuses a call whose proxy settings send it through a proxy, rather than going directly', async () => {
    proxied = true;
    expect(await invoke<ApiGrpcOutcome>(ApiClientChannel.GrpcCall, call('SayHello', '{}'))).toEqual(
      expect.objectContaining({
        kind: 'failure',
        message:
          "This request's proxy settings send it through http://proxy.test:3128, and a gRPC call can't go through a proxy. Set the collection's proxy to None, or add the host to the bypass list, to call it directly.",
      }),
    );
  });

  it('fails reflection on an answer the server was not asked for', async () => {
    const chatty: Server = new Server();
    const response: Type = parse(
      'syntax = "proto3"; message R { oneof m { L list_services_response = 6; } } message L { repeated S service = 1; } message S { string name = 1; }',
      { keepCase: true },
    ).root.lookupType('R');
    chatty.register(
      '/grpc.reflection.v1.ServerReflection/ServerReflectionInfo',
      (stream: ServerDuplexStream<Buffer, object>): void => {
        stream.on('data', (): void => {
          for (let index: number = 0; index < 3; index += 1) {
            stream.write({ list_services_response: { service: [{ name: 'demo.Greeter' }] } });
          }
        });
      },
      (value: object): Buffer => Buffer.from(response.encode(response.fromObject(value)).finish()),
      (bytes: Buffer): Buffer => bytes,
      'bidi',
    );
    const port: number = await new Promise<number>((resolve: (port: number) => void): void => {
      chatty.bindAsync(
        '127.0.0.1:0',
        ServerCredentials.createInsecure(),
        (_error: Error | null, bound: number): void => {
          resolve(bound);
        },
      );
    });
    const described: ApiGrpcDescription = await invoke<ApiGrpcDescription>(
      ApiClientChannel.GrpcDescribe,
      {
        ...resolved(`grpc://127.0.0.1:${port}`, { timeoutMs: 0 }),
        grpc: { source: 'reflection', protoFiles: [] },
      },
    );
    chatty.forceShutdown();
    expect(described).toMatchObject({ kind: 'failure' });
  });

  /**
   * Waits for a call to be open, and gets its id.
   * @returns Returns a promise resolving the id.
   */
  async function waitForCall(): Promise<string> {
    const open: Map<string, unknown> = (calls as unknown as { calls: Map<string, unknown> }).calls;
    await until((): boolean => open.size > 0);
    return [...open.keys()][0];
  }
});

describe('gRPC helpers', () => {
  it('reads headers as metadata, leaving out what the transport sets', () => {
    const metadata: Metadata = metadataOf(
      {
        'Content-Type': 'x',
        TE: 'y',
        ':path': '/',
        'grpc-timeout': '1S',
        'X-One': '1',
        'a-bin': 'AQ==',
      },
      undefined,
    );
    expect(metadataText(metadata)).toEqual({ 'x-one': '1', 'a-bin': 'AQ==' });
    expect(() => metadataOf({ 'bad key': 'x' }, undefined)).toThrow(
      '"bad key" can\'t be sent as gRPC metadata',
    );
  });

  it('describes a gRPC error by its details', () => {
    expect(describeError({ details: 'Unavailable', message: 'x' })).toBe('Unavailable');
    expect(describeError(new Error('plain'))).toBe('plain');
    expect(describeError('text')).toBe('text');
  });

  it('checks a message against its type', async () => {
    const root: Root = await loadProtos([writeGreeterProtos()]);
    const type: Type = root.lookupType('demo.HelloRequest');
    expect(messageFrom(type, '{"firstChoice":"a","nested":{"child":{"label":"x"}}}')).toEqual({
      value: { firstChoice: 'a', nested: { child: { label: 'x' } } },
    });
    expect(messageFrom(type, '{"nested":{"child":{"oops":1}}}')).toEqual({
      error: 'demo.Nested has no field "oops" (at nested.child)',
    });
    expect(messageFrom(type, '[]')).toEqual({
      error: 'The message should be a JSON object for demo.HelloRequest',
    });
    expect(messageFrom(type, '{"tags":5}')).toEqual({
      error: "The message isn't a HelloRequest: demo.HelloRequest.tags: array expected",
    });
  });
});
