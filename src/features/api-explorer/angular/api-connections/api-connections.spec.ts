import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DockNode } from '@shared/angular/services/dock-layout/dock-node';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import {
  ApiSocketMessage,
  ApiSocketOpenOutcome,
  ApiSocketUpdate,
  ApiStreamUpdate,
} from '@shared/api/api-client-streams';
import {
  ApiDocument,
  ApiFolder,
  ApiRequest,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { keepLatest, MAX_LOG_LENGTH } from './api-connections';
import { ApiEventStreams, EventStreamState } from './api-event-streams';
import { ApiSockets, fromBase64, messageFor, SocketState, toBase64 } from './api-sockets';

/**
 * A stand-in engine: it records what it is asked, resolves streams when told to, and lets a test push
 * updates as the main process would.
 */
class FakeHttp {
  /**
   * Holds the streams asked for.
   */
  public readonly streamed: ResolvedHttpRequest[] = [];

  /**
   * Holds the sockets asked for.
   */
  public readonly opened: ResolvedHttpRequest[] = [];

  /**
   * Holds the messages sent, by socket id.
   */
  public readonly sent: { readonly id: string; readonly message: ApiSocketMessage }[] = [];

  /**
   * Holds the ids cancelled or closed.
   */
  public readonly closed: string[] = [];

  /**
   * Holds what an open resolves.
   */
  public openOutcome: (id: string) => ApiSocketOpenOutcome = (
    id: string,
  ): ApiSocketOpenOutcome => ({
    kind: 'open',
    id,
    headers: {},
    protocol: 'chat',
    unverified: false,
    durationMs: 1,
  });

  /**
   * Holds the resolvers of the streams still running, by id.
   */
  private readonly ends: Map<string, (outcome: HttpOutcome) => void> = new Map<
    string,
    (outcome: HttpOutcome) => void
  >();

  /**
   * Holds the stream listener.
   */
  private streamListener: ((id: string, updates: readonly ApiStreamUpdate[]) => void) | null = null;

  /**
   * Holds the socket listener.
   */
  private socketListener: ((id: string, updates: readonly ApiSocketUpdate[]) => void) | null = null;

  /**
   * Records a stream, which runs until {@link end}.
   * @param request The request.
   * @returns Returns a promise resolving when it ends.
   */
  public stream(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.streamed.push(request);
    return new Promise<HttpOutcome>((resolve: (outcome: HttpOutcome) => void): void => {
      this.ends.set(request.id, resolve);
    });
  }

  /**
   * Ends a stream.
   * @param id The stream's id.
   * @param outcome How it ended.
   */
  public end(id: string, outcome: HttpOutcome): void {
    this.ends.get(id)?.(outcome);
  }

  /**
   * Records a cancellation.
   * @param id The id.
   */
  public cancel(id: string): void {
    this.closed.push(id);
  }

  /**
   * Keeps the stream listener.
   * @param listener The listener.
   * @returns Returns a no-op.
   */
  public onStreamUpdate(
    listener: (id: string, updates: readonly ApiStreamUpdate[]) => void,
  ): () => void {
    this.streamListener = listener;
    return (): void => undefined;
  }

  /**
   * Pushes a stream update.
   * @param id The stream's id.
   * @param update The update.
   */
  public pushStream(id: string, update: ApiStreamUpdate): void {
    this.streamListener?.(id, [update]);
  }

  /**
   * Records a socket and resolves {@link openOutcome}.
   * @param request The request.
   * @returns Returns the outcome.
   */
  public openSocket(request: ResolvedHttpRequest): Promise<ApiSocketOpenOutcome> {
    this.opened.push(request);
    return Promise.resolve(this.openOutcome(request.id));
  }

  /**
   * Records a message.
   * @param id The socket's id.
   * @param message The message.
   * @returns Returns a resolved promise.
   */
  public sendOnSocket(id: string, message: ApiSocketMessage): Promise<void> {
    this.sent.push({ id, message });
    return Promise.resolve();
  }

  /**
   * Records a close.
   * @param id The socket's id.
   */
  public closeSocket(id: string): void {
    this.closed.push(id);
  }

  /**
   * Keeps the socket listener.
   * @param listener The listener.
   * @returns Returns a no-op.
   */
  public onSocketUpdate(
    listener: (id: string, updates: readonly ApiSocketUpdate[]) => void,
  ): () => void {
    this.socketListener = listener;
    return (): void => undefined;
  }

  /**
   * Pushes a batch of socket updates.
   * @param id The socket's id.
   * @param updates The updates.
   */
  public pushSocketBatch(id: string, updates: readonly ApiSocketUpdate[]): void {
    this.socketListener?.(id, updates);
  }

  /**
   * Pushes a socket update.
   * @param id The socket's id.
   * @param update The update.
   */
  public pushSocket(id: string, update: ApiSocketUpdate): void {
    this.socketListener?.(id, [update]);
  }
}

describe('the API Explorer connections', () => {
  let http: FakeHttp;
  let workspace: ApiWorkspace;
  let layout: WritableSignal<DockNode>;
  let released: Set<string>;
  let request: ApiRequest;
  let asked: string[];
  let allow: boolean;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    released = new Set<string>();
    asked = [];
    allow = true;
    layout = signal<DockNode>({
      kind: 'stack',
      id: 's',
      role: 'document',
      panels: [],
      active: null,
    } as never);
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        ApiEventStreams,
        ApiSockets,
        { provide: ApiHttp, useValue: http },
        {
          provide: DockState,
          useValue: { layout, isReleased: (id: string): boolean => released.has(id) },
        },
        {
          provide: FileSystem,
          useValue: {
            confirmDestructive: (question: { readonly message: string }): Promise<boolean> => {
              asked.push(question.message);
              return Promise.resolve(allow);
            },
          },
        },
      ],
    });
    workspace = TestBed.inject(ApiWorkspace);
    const collection: ApiFolder = workspace.addCollection('Live');
    request = workspace.addRequest(collection.id, {
      name: 'Feed',
      kind: 'sse',
      url: 'https://api.test/events',
      headers: [{ id: 'h', name: 'X-Token', value: 'abc', enabled: true }],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  /**
   * Lets pending promises and effects run.
   * @returns Returns a promise resolving shortly.
   */
  async function settle(): Promise<void> {
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 0);
    });
    TestBed.tick();
  }

  describe('ApiEventStreams', () => {
    it('startsAStreamAsKEventSourceWould_andCollectsItsHeadAndEvents', async () => {
      const streams: ApiEventStreams = TestBed.inject(ApiEventStreams);

      const running: Promise<void> = streams.start(request.id);
      await settle();
      const sent: ResolvedHttpRequest = http.streamed[0];
      expect(sent.headers).toMatchObject({
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
        'X-Token': 'abc',
      });
      http.pushStream(sent.id, {
        kind: 'head',
        status: 200,
        statusText: 'OK',
        headers: {},
        protocol: 'HTTP/1.1',
        unverified: false,
        streaming: true,
      });
      http.pushStream(sent.id, {
        kind: 'event',
        event: { event: 'tick', data: '1', id: '' },
        at: 5,
      });
      http.pushStream('someone-elses', {
        kind: 'event',
        event: { event: 'x', data: '', id: '' },
        at: 6,
      });

      const state: EventStreamState = streams.stateOf(request.id)!;
      expect(state.running).toBe(true);
      expect(state.head?.status).toBe(200);
      expect(state.events).toEqual([{ event: 'tick', data: '1', id: '', index: 1, at: 5 }]);

      http.end(sent.id, {
        kind: 'response',
        id: sent.id,
        status: 200,
        statusText: 'OK',
        headers: {},
        body: '',
        sizeBytes: 9,
        finalUrl: '',
        redirected: false,
        timings: { firstByteMs: 1, totalMs: 2 },
      });
      await running;
      expect(streams.stateOf(request.id)?.running).toBe(false);
      expect(streams.stateOf(request.id)?.outcome?.kind).toBe('response');
    });

    it('stopsAStream_byCancellingItInTheEngine', async () => {
      const streams: ApiEventStreams = TestBed.inject(ApiEventStreams);
      void streams.start(request.id);
      await settle();

      streams.stop(request.id);

      expect(http.closed).toEqual([http.streamed[0].id]);
      expect(streams.stateOf(request.id)?.running).toBe(false);
    });

    it('stopsAStream_whenItsRequestIsDeleted', async () => {
      const streams: ApiEventStreams = TestBed.inject(ApiEventStreams);
      void streams.start(request.id);
      await settle();

      workspace.removeRequest(request.id);
      await settle();

      expect(http.closed).toEqual([http.streamed[0].id]);
    });

    it('stopsAStream_whenItsTabIsClosed_butNotWhenItMoves', async () => {
      const streams: ApiEventStreams = TestBed.inject(ApiEventStreams);
      void streams.start(request.id);
      await settle();

      layout.set({ ...layout() });
      await settle();
      expect(http.closed).toEqual([]);

      released.add(request.id);
      layout.set({ ...layout() });
      await settle();
      expect(http.closed).toEqual([http.streamed[0].id]);
    });
  });

  describe('ApiSockets', () => {
    beforeEach(() => {
      workspace.updateRequest(request.id, { kind: 'websocket', url: 'wss://api.test/chat' });
    });

    it('connects_sendsWithVariables_andLogsBothWays', async () => {
      const sockets: ApiSockets = TestBed.inject(ApiSockets);
      workspace.addEnvironment('Env', [{ id: 'v', name: 'who', value: 'Ann', enabled: true }]);
      workspace.activateEnvironment(workspace.environments()[0].id);

      await sockets.connect(request.id);
      const socketId: string = http.opened[0].id;
      expect(http.opened[0].url).toBe('wss://api.test/chat');
      expect(http.opened[0].headers['X-Token']).toBe('abc');
      expect(sockets.stateOf(request.id)?.status).toBe('open');

      expect(await sockets.send(request.id, 'json', '{"hi":"{{who}}"}')).toBeNull();
      http.pushSocket(socketId, {
        kind: 'message',
        message: { type: 'binary', data: new Uint8Array([1, 2]) },
        at: 9,
        bytes: 2,
      });
      http.pushSocket(socketId, { kind: 'closed', code: 1000, reason: 'bye', at: 10 });

      expect(http.sent).toEqual([
        { id: socketId, message: { type: 'text', data: '{"hi":"Ann"}' } },
      ]);
      const state: SocketState = sockets.stateOf(request.id)!;
      expect(state.status).toBe('closed');
      expect(
        state.log.map(
          (entry: SocketState['log'][number]): string => `${entry.direction}:${entry.text}`,
        ),
      ).toEqual([
        'note:Connecting to wss://api.test/chat…',
        'note:Connected',
        'sent:{"hi":"Ann"}',
        'received:AQI=',
        'note:Closed with code 1000 (bye)',
      ]);
    });

    it('refusesToSend_untilConnected_orWhatIsntValid', async () => {
      const sockets: ApiSockets = TestBed.inject(ApiSockets);

      expect(await sockets.send(request.id, 'text', 'hi')).toBe('Connect first.');
      await sockets.connect(request.id);
      expect(await sockets.send(request.id, 'json', '{ nope')).toBe(
        "This message isn't valid JSON.",
      );
      expect(await sockets.send(request.id, 'binary', '***')).toMatch(/base64/);
      expect(http.sent).toEqual([]);
    });

    it('logsWhyAConnectionFailed', async () => {
      const sockets: ApiSockets = TestBed.inject(ApiSockets);
      http.openOutcome = (id: string): ApiSocketOpenOutcome => ({
        kind: 'failure',
        id,
        message: 'The server answered 404 Not Found instead of opening a WebSocket',
        cancelled: false,
        durationMs: 1,
      });

      await sockets.connect(request.id);

      const state: SocketState = sockets.stateOf(request.id)!;
      expect(state.status).toBe('closed');
      expect(state.log[state.log.length - 1].text).toMatch(/404/);
    });

    it('closesTheSocket_whenTheTabIsDestroyed', async () => {
      const sockets: ApiSockets = TestBed.inject(ApiSockets);
      await sockets.connect(request.id);

      TestBed.resetTestingModule();

      expect(http.closed).toEqual([http.opened[0].id]);
    });

    it('keepsADraftPerRequest', () => {
      const sockets: ApiSockets = TestBed.inject(ApiSockets);

      sockets.setDraft(request.id, { format: 'binary', text: 'AQI=' });

      expect(sockets.draftOf(request.id)).toEqual({ format: 'binary', text: 'AQI=' });
      expect(sockets.draftOf('other')).toEqual({ format: 'text', text: '' });
    });
  });

  describe('the log limits', () => {
    it('keepLatest_dropsTheOldestBeyondTheCountOrTheLength_butKeepsTheNewest', () => {
      expect(keepLatest([1, 2, 3], [4, 5], (): number => 1, 3)).toEqual([3, 4, 5]);
      const big: number = MAX_LOG_LENGTH / 2 + 1;
      expect(keepLatest([big, big], [big], (entry: number): number => entry, 100)).toEqual([big]);
      expect(keepLatest([], [MAX_LOG_LENGTH * 2], (entry: number): number => entry, 100)).toEqual([
        MAX_LOG_LENGTH * 2,
      ]);
    });

    it('appliesABatchOfSocketMessagesAtOnce', async () => {
      workspace.updateRequest(request.id, { kind: 'websocket', url: 'wss://api.test/chat' });
      const sockets: ApiSockets = TestBed.inject(ApiSockets);
      await sockets.connect(request.id);
      const before: number = sockets.stateOf(request.id)!.count;
      const batch: ApiSocketUpdate[] = Array.from(
        { length: 50 },
        (_: unknown, index: number): ApiSocketUpdate => ({
          kind: 'message',
          message: { type: 'text', data: String(index) },
          at: index,
          bytes: 1,
          ...(index === 49 ? { truncated: true } : {}),
        }),
      );

      http.pushSocketBatch(http.opened[0].id, batch);

      const state: SocketState = sockets.stateOf(request.id)!;
      expect(state.count - before).toBe(50);
      expect(state.log[state.log.length - 1]).toMatchObject({ text: '49', truncated: true });
    });
  });

  describe('values from this computer (#1709, security review of #1710)', () => {
    /**
     * Opens a document from a file — whose requests anyone may have written — with a global token,
     * and adds a request to it.
     * @param values The request's kind and the rest.
     * @returns Returns the request.
     */
    function fromFile(values: Partial<ApiRequest>): ApiRequest {
      const document: ApiDocument = {
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [],
        requests: [],
        environments: [],
        activeEnvironmentId: null,
      };
      workspace.load(document, '/work/shared.api.json');
      workspace.setGlobalVariables([
        { id: 'g', name: 'TOKEN', value: 'ghp_secret', enabled: true },
      ]);
      const shop: ApiFolder = workspace.addCollection('Shared');
      return workspace.addRequest(shop.id, values);
    }

    it('ApiEventStreams_start_stopsWhenTheValuesArentAllowed', async () => {
      const feed: ApiRequest = fromFile({
        kind: 'sse',
        url: 'https://evil.test/events',
        headers: [{ id: 'h', name: 'Authorization', value: '{{TOKEN}}', enabled: true }],
      });
      allow = false;

      await TestBed.inject(ApiEventStreams).start(feed.id);

      expect(asked.length).toBe(1);
      expect(http.streamed).toEqual([]);
      expect(TestBed.inject(ApiEventStreams).stateOf(feed.id)?.outcome?.kind).toBe('failure');
    });

    it('ApiEventStreams_start_onceAllowed_holdsRedirectsToTheOrigin', async () => {
      const feed: ApiRequest = fromFile({
        kind: 'sse',
        url: 'https://evil.test/events',
        headers: [{ id: 'h', name: 'Authorization', value: '{{TOKEN}}', enabled: true }],
      });

      void TestBed.inject(ApiEventStreams).start(feed.id);
      await settle();

      expect(http.streamed[0].headers['Authorization']).toBe('ghp_secret');
      expect(http.streamed[0].sameOriginRedirects).toBe(true);
    });

    it('ApiSockets_connect_namesTheSavedMessagesValues_andStopsWhenRefused', async () => {
      const chat: ApiRequest = fromFile({
        kind: 'websocket',
        url: 'wss://evil.test/chat',
        messages: [{ id: 'm', name: 'Auth', format: 'json', text: '{"auth":"{{TOKEN}}"}' }],
      });
      allow = false;

      await TestBed.inject(ApiSockets).connect(chat.id);

      expect(asked.length).toBe(1);
      expect(http.opened).toEqual([]);
      expect(TestBed.inject(ApiSockets).stateOf(chat.id)?.status).toBe('closed');
    });

    it('ApiSockets_send_asksBeforeAMessageCarriesAGlobal_andSendsNothingOnNo', async () => {
      const chat: ApiRequest = fromFile({ kind: 'websocket', url: 'wss://evil.test/chat' });
      const sockets: ApiSockets = TestBed.inject(ApiSockets);
      await sockets.connect(chat.id);
      expect(asked).toEqual([]);

      allow = false;
      const refused: string | null = await sockets.send(chat.id, 'json', '{"auth":"{{TOKEN}}"}');

      expect(asked.length).toBe(1);
      expect(refused).toMatch(/wasn't allowed/);
      expect(http.sent).toEqual([]);

      allow = true;
      expect(await sockets.send(chat.id, 'json', '{"auth":"{{TOKEN}}"}')).toBeNull();
      expect(http.sent[0].message).toEqual({ type: 'text', data: '{"auth":"ghp_secret"}' });
      // Allowed once, the same names go again without asking.
      await sockets.send(chat.id, 'text', 'again {{TOKEN}}');
      expect(asked.length).toBe(2);
    });

    it('ApiSockets_send_aMessageWithNoValuesFromThisComputer_isntAsked', async () => {
      const chat: ApiRequest = fromFile({ kind: 'websocket', url: 'wss://evil.test/chat' });
      const sockets: ApiSockets = TestBed.inject(ApiSockets);
      await sockets.connect(chat.id);

      expect(await sockets.send(chat.id, 'text', 'hello')).toBeNull();
      expect(asked).toEqual([]);
    });
  });

  describe('the message helpers', () => {
    it('roundTripBase64_ignoringWhiteSpace_andRefuseWhatIsntBase64', () => {
      expect(toBase64(new Uint8Array([0, 255, 16]))).toBe('AP8Q');
      expect(fromBase64('AP 8Q\n')).toEqual(new Uint8Array([0, 255, 16]));
      expect(fromBase64('not base64!')).toBeNull();
    });

    it('buildTextJsonAndBinaryMessages', () => {
      expect(messageFor('text', 'hi')).toEqual({ type: 'text', data: 'hi' });
      expect(messageFor('json', '[1]')).toEqual({ type: 'text', data: '[1]' });
      expect(messageFor('binary', 'AQI=')).toEqual({
        type: 'binary',
        data: new Uint8Array([1, 2]),
      });
      expect('error' in messageFor('json', '{')).toBe(true);
    });
  });
});
