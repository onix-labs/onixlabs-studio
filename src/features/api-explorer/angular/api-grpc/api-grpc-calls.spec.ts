import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DockNode } from '@shared/angular/services/dock-layout/dock-node';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import {
  ApiFolder,
  ApiRequest,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import type {
  ApiGrpcDescription,
  ApiGrpcOutcome,
  ApiGrpcUpdate,
  ResolvedGrpcCall,
  ResolvedGrpcDescribe,
} from '@shared/api/api-grpc-types';
import { asHttpRequest } from '../api-graphql/as-http-request';
import { ApiHttp } from '../api-http/api-http';
import { ApiWsdl, WsdlState } from '../api-soap/api-wsdl';
import { ORDERS_WSDL } from '../api-soap/wsdl.testing';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import {
  ApiGrpcCalls,
  EMPTY_GRPC,
  findGrpcMethod,
  GrpcCallState,
  GrpcServicesState,
  outcomeNote,
} from './api-grpc-calls';
import { ApiGrpcClient } from './api-grpc-client';

/**
 * A stand-in HTTP engine: it records what is sent and answers with what a test sets.
 */
class FakeHttp {
  /**
   * Holds what was sent.
   */
  public readonly sent: ResolvedHttpRequest[] = [];

  /**
   * Holds what a send answers.
   */
  public answer: (request: ResolvedHttpRequest) => HttpOutcome = (
    request: ResolvedHttpRequest,
  ): HttpOutcome => ({
    kind: 'response',
    id: request.id,
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/xml' },
    body: ORDERS_WSDL,
    sizeBytes: ORDERS_WSDL.length,
    finalUrl: request.url,
    redirected: false,
    timings: { firstByteMs: 1, totalMs: 1 },
  });

  /**
   * Records a send and answers it.
   * @param request The request.
   * @returns Returns the answer.
   */
  public send(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.sent.push(request);
    return Promise.resolve(this.answer(request));
  }

  /**
   * Does nothing: nothing is in flight.
   */
  public cancel(): void {
    // Nothing to cancel.
  }
}

/**
 * A stand-in gRPC engine: it records what it is asked, ends calls when told to, and lets a test push
 * updates as the main process would.
 */
class FakeGrpc {
  /**
   * Holds the descriptions asked for.
   */
  public readonly described: ResolvedGrpcDescribe[] = [];

  /**
   * Holds the calls made.
   */
  public readonly called: ResolvedGrpcCall[] = [];

  /**
   * Holds the messages sent on streams, and the ends and cancels, in order.
   */
  public readonly events: string[] = [];

  /**
   * Holds what a description answers.
   */
  public description: ApiGrpcDescription = {
    kind: 'described',
    services: [
      {
        name: 'demo.Greeter',
        methods: [
          {
            name: 'SayHello',
            clientStreaming: false,
            serverStreaming: false,
            inputType: 'demo.HelloRequest',
            outputType: 'demo.HelloReply',
            template: '{\n  "name": ""\n}',
          },
          {
            name: 'Chat',
            clientStreaming: true,
            serverStreaming: true,
            inputType: 'demo.HelloRequest',
            outputType: 'demo.HelloReply',
            template: '{\n  "name": ""\n}',
          },
        ],
      },
    ],
  };

  /**
   * Holds the WSDL file the dialog gives, or null for a cancel.
   */
  public wsdlFile: { readonly name: string; readonly text: string } | null = null;

  /**
   * Holds the resolvers of calls still running, by id.
   */
  private readonly ends: Map<string, (outcome: ApiGrpcOutcome) => void> = new Map<
    string,
    (outcome: ApiGrpcOutcome) => void
  >();

  /**
   * Holds the update listener.
   */
  private listener: ((id: string, updates: readonly ApiGrpcUpdate[]) => void) | null = null;

  /**
   * Records a description.
   * @param request The request.
   * @returns Returns {@link description}.
   */
  public describe(request: ResolvedGrpcDescribe): Promise<ApiGrpcDescription> {
    this.described.push(request);
    return Promise.resolve(this.description);
  }

  /**
   * Records a call, which runs until {@link end}.
   * @param call The call.
   * @returns Returns a promise resolving when it ends.
   */
  public call(call: ResolvedGrpcCall): Promise<ApiGrpcOutcome> {
    this.called.push(call);
    return new Promise<ApiGrpcOutcome>((resolve: (outcome: ApiGrpcOutcome) => void): void => {
      this.ends.set(call.id, resolve);
    });
  }

  /**
   * Ends a call with a status.
   * @param id The call's id.
   * @param code The status code.
   * @param details The status's details.
   */
  public finish(id: string, code: number, details: string = ''): void {
    this.ends.get(id)?.({
      kind: 'status',
      id,
      code,
      details,
      trailers: {},
      unverified: false,
      durationMs: 1,
    });
  }

  /**
   * Records a message sent on a stream.
   * @param id The call's id.
   * @param message The message.
   * @returns Returns a resolved promise.
   */
  public send(id: string, message: string): Promise<void> {
    this.events.push(`send:${message}`);
    return Promise.resolve();
  }

  /**
   * Records an end.
   */
  public end(): void {
    this.events.push('end');
  }

  /**
   * Records a cancel.
   */
  public cancel(): void {
    this.events.push('cancel');
  }

  /**
   * Keeps the update listener.
   * @param listener The listener.
   * @returns Returns a no-op.
   */
  public onUpdate(listener: (id: string, updates: readonly ApiGrpcUpdate[]) => void): () => void {
    this.listener = listener;
    return (): void => undefined;
  }

  /**
   * Pushes updates.
   * @param id The call's id.
   * @param updates The updates.
   */
  public push(id: string, updates: readonly ApiGrpcUpdate[]): void {
    this.listener?.(id, updates);
  }

  /**
   * Gives the WSDL file set.
   * @returns Returns {@link wsdlFile}.
   */
  public openWsdlFile(): Promise<{ readonly name: string; readonly text: string } | null> {
    return Promise.resolve(this.wsdlFile);
  }
}

describe('gRPC and SOAP in the renderer (#1673)', () => {
  let http: FakeHttp;
  let asked: string[];
  let allow: boolean;
  let grpc: FakeGrpc;
  let workspace: ApiWorkspace;
  let collection: ApiFolder;
  let layout: WritableSignal<DockNode>;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    asked = [];
    allow = true;
    grpc = new FakeGrpc();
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
        ApiGrpcCalls,
        ApiWsdl,
        { provide: ApiHttp, useValue: http },
        { provide: ApiGrpcClient, useValue: grpc },
        { provide: DockState, useValue: { layout, isReleased: (): boolean => false } },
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
    collection = workspace.addCollection('RPC');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  /**
   * Lets pending promises and effects run.
   * @returns Returns a promise resolving shortly.
   */
  async function settle(): Promise<void> {
    for (let round: number = 0; round < 5; round += 1) {
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 0);
      });
    }
    TestBed.tick();
  }

  describe('the workspace', () => {
    it('resolve_sendsASoapEnvelopeAsAPost_withItsVersionsHeaders', () => {
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        method: 'GET',
        url: 'http://svc.test/orders',
        soap: { version: '1.1', action: 'urn:orders/Get' },
        body: { kind: 'xml', text: '<e>{{who}}</e>', fields: [] },
        variables: [{ id: 'v', name: 'who', value: 'Ada', enabled: true }],
      });
      const resolved: ResolvedHttpRequest = workspace.resolve(request);
      expect(resolved.method).toBe('POST');
      expect(resolved.body).toBe('<e>Ada</e>');
      expect(resolved.headers).toEqual({
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: '"urn:orders/Get"',
      });
    });

    it('resolve_carriesAGrpcMessageAsTheBody', () => {
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:50051',
        grpc: { ...EMPTY_GRPC, message: '{"name":"{{who}}"}' },
        variables: [{ id: 'v', name: 'who', value: 'Ada', enabled: true }],
      });
      expect(workspace.resolve(request).body).toBe('{"name":"Ada"}');
      expect(workspace.requestTexts(request)).toContain('{"name":"{{who}}"}');
    });

    it('send_sendsSoap_butLeavesAGrpcCallToItsTab', async () => {
      const soap: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        url: 'http://svc.test/orders',
        soap: { version: '1.2', action: 'a' },
        body: { kind: 'xml', text: '<e/>', fields: [] },
      });
      const call: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:1',
        grpc: EMPTY_GRPC,
      });
      expect((await workspace.send(soap.id))?.kind).toBe('response');
      expect(http.sent[0].headers['Content-Type']).toBe(
        'application/soap+xml; charset=utf-8; action="a"',
      );
      expect(await workspace.send(call.id)).toMatchObject({ kind: 'failure' });
      expect(http.sent).toHaveLength(1);
    });

    it('asHttpRequest_writesSoapAsThePostItIs_andGrpcAsNothing', () => {
      const soap: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        url: 'http://svc.test/orders',
        soap: { version: '1.1', action: 'urn:x' },
        headers: [{ id: 'h', name: 'X-One', value: '1', enabled: true }],
        body: { kind: 'xml', text: '<e/>', fields: [] },
      });
      expect(asHttpRequest(soap)).toMatchObject({
        method: 'POST',
        body: { kind: 'xml', text: '<e/>' },
        headers: [
          { name: 'X-One', value: '1' },
          { name: 'Content-Type', value: 'text/xml; charset=utf-8' },
          { name: 'SOAPAction', value: '"urn:x"' },
        ],
      });
      expect(asHttpRequest({ ...soap, kind: 'grpc' })).toBeNull();
    });
  });

  describe('ApiGrpcCalls', () => {
    it('loadServices_readsProtoFilesWithoutSendingAnything', async () => {
      const calls: ApiGrpcCalls = TestBed.inject(ApiGrpcCalls);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:1',
        grpc: { ...EMPTY_GRPC, protoFiles: ['/protos/a.proto'] },
      });
      await calls.loadServices(request.id);
      expect(grpc.described[0].grpc).toEqual({ source: 'proto', protoFiles: ['/protos/a.proto'] });
      expect(calls.servicesOf(request.id)).toMatchObject({ kind: 'ready' });
      const state: GrpcServicesState | undefined = calls.servicesOf(request.id);
      expect(
        state?.kind === 'ready' &&
          findGrpcMethod(state.services, { service: 'demo.Greeter', method: 'Chat' })
            ?.clientStreaming,
      ).toBe(true);
    });

    it('loadServices_asksTheServer_asASendIsPrepared', async () => {
      const calls: ApiGrpcCalls = TestBed.inject(ApiGrpcCalls);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:1',
        headers: [{ id: 'h', name: 'x-team', value: 'blue', enabled: true }],
        grpc: { ...EMPTY_GRPC, source: 'reflection' },
      });
      grpc.description = { kind: 'failure', message: 'No reflection' };
      await calls.loadServices(request.id);
      expect(grpc.described[0]).toMatchObject({
        url: 'grpc://localhost:1',
        headers: { 'x-team': 'blue' },
        grpc: { source: 'reflection' },
      });
      expect(calls.servicesOf(request.id)).toEqual({ kind: 'failed', message: 'No reflection' });
    });

    it('start_callsTheMethod_logsBothWays_andEndsWithTheStatus', async () => {
      const calls: ApiGrpcCalls = TestBed.inject(ApiGrpcCalls);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:1',
        grpc: { ...EMPTY_GRPC, service: 'demo.Greeter', method: 'Chat', message: '{"name":"a"}' },
      });
      const running: Promise<void> = calls.start(request.id);
      await settle();
      const call: ResolvedGrpcCall = grpc.called[0];
      expect(call.body).toBe('{"name":"a"}');
      expect(call.grpc).toEqual({
        source: 'proto',
        protoFiles: [],
        service: 'demo.Greeter',
        method: 'Chat',
      });
      grpc.push(call.id, [
        { kind: 'started', clientStreaming: true, serverStreaming: true, at: 1 },
        { kind: 'metadata', metadata: { 'x-server': 'one' }, at: 2 },
        { kind: 'message', text: '{"message":"echo a"}', bytes: 8, at: 3 },
      ]);
      grpc.push('someone-elses', [{ kind: 'message', text: 'no', bytes: 1, at: 4 }]);
      expect(calls.stateOf(request.id)).toMatchObject({ status: 'open', clientStreaming: true });

      expect(await calls.send(request.id, '{"name":"b"}')).toBeNull();
      calls.end(request.id);
      expect(await calls.send(request.id, '{"name":"c"}')).toMatch(/streaming call/);
      expect(grpc.events).toEqual(['send:{"name":"b"}', 'end']);

      grpc.finish(call.id, 0);
      await running;
      const state: GrpcCallState | undefined = calls.stateOf(request.id);
      expect(state?.status).toBe('ended');
      expect(
        state?.log.map((entry): string => `${entry.direction}:${entry.text.split('\n')[0]}`),
      ).toEqual([
        'note:Calling demo.Greeter/Chat at grpc://localhost:1…',
        'sent:{"name":"a"}',
        'note:Metadata',
        'received:{"message":"echo a"}',
        'sent:{"name":"b"}',
        'note:Finished sending',
        'note:Ended with OK',
      ]);
    });

    it('cancel_stopsACallStarting_orRunning', async () => {
      const calls: ApiGrpcCalls = TestBed.inject(ApiGrpcCalls);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:1',
        grpc: { ...EMPTY_GRPC, service: 'demo.Greeter', method: 'SayHello' },
      });
      const running: Promise<void> = calls.start(request.id);
      await settle();
      calls.cancel(request.id);
      expect(grpc.events).toEqual(['cancel']);
      grpc.finish(grpc.called[0].id, 1, 'Cancelled on client');
      await running;
      expect(calls.stateOf(request.id)?.log.at(-1)?.text).toBe(
        'Ended with CANCELLED: Cancelled on client',
      );
      calls.clear(request.id);
      expect(calls.stateOf(request.id)?.log).toEqual([]);
    });

    it('closesACall_whenItsRequestIsDeleted', async () => {
      const calls: ApiGrpcCalls = TestBed.inject(ApiGrpcCalls);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'grpc',
        url: 'grpc://localhost:1',
        grpc: { ...EMPTY_GRPC, service: 'demo.Greeter', method: 'SayHello' },
      });
      void calls.start(request.id);
      await settle();
      workspace.removeRequest(request.id);
      await settle();
      expect(grpc.events).toEqual(['cancel']);
    });

    it('outcomeNote_saysHowACallEnded', () => {
      expect(
        outcomeNote({ kind: 'failure', id: 'x', message: 'Bad', cancelled: false, durationMs: 0 }),
      ).toBe('Bad');
      expect(
        outcomeNote({ kind: 'failure', id: 'x', message: '', cancelled: true, durationMs: 0 }),
      ).toBe('Cancelled');
      expect(
        outcomeNote({
          kind: 'status',
          id: 'x',
          code: 5,
          details: 'gone',
          trailers: {},
          unverified: false,
          durationMs: 0,
        }),
      ).toBe('Ended with NOT_FOUND: gone');
    });
  });

  describe('ApiWsdl', () => {
    it('loadFromUrl_fetchesTheWsdlAsTheRequestWould_andUseFillsTheRequest', async () => {
      const wsdl: ApiWsdl = TestBed.inject(ApiWsdl);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        url: '',
        soap: { version: '1.1', action: '' },
        headers: [{ id: 'h', name: 'X-Key', value: 'k', enabled: true }],
        params: [{ id: 'p', name: 'q', value: '1', enabled: true }],
        body: { kind: 'xml', text: '', fields: [] },
      });
      await wsdl.loadFromUrl(request.id, 'http://svc.test/orders?wsdl');
      expect(http.sent[0]).toMatchObject({
        method: 'GET',
        url: 'http://svc.test/orders?wsdl',
        headers: { 'X-Key': 'k' },
        body: null,
      });
      const state: WsdlState | undefined = wsdl.stateOf(request.id);
      expect(state?.kind).toBe('ready');
      expect(workspace.request(request.id)?.soap?.wsdl).toBe('http://svc.test/orders?wsdl');
      if (state?.kind !== 'ready') {
        return;
      }
      await wsdl.use(request.id, state.description.operations[2]);
      // Its header would go to the WSDL's host, which isn't the one it was fetched from: asked.
      expect(asked).toEqual(['The WSDL puts this service at localhost.']);
      expect(workspace.request(request.id)).toMatchObject({
        url: 'http://localhost/orders12',
        soap: { version: '1.2', action: 'urn:orders/GetOrder12' },
        body: { kind: 'xml', text: state.description.operations[2].envelope },
      });
    });

    it('loadFromUrl_saysWhyAWsdlCouldntBeRead', async () => {
      const wsdl: ApiWsdl = TestBed.inject(ApiWsdl);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        soap: { version: '1.1', action: '' },
      });
      http.answer = (sent: ResolvedHttpRequest): HttpOutcome => ({
        kind: 'response',
        id: sent.id,
        status: 404,
        statusText: 'Not Found',
        headers: {},
        body: '',
        sizeBytes: 0,
        finalUrl: sent.url,
        redirected: false,
        timings: { firstByteMs: 1, totalMs: 1 },
      });
      await wsdl.loadFromUrl(request.id, 'http://svc.test/missing');
      expect(wsdl.stateOf(request.id)).toEqual({
        kind: 'failed',
        message: 'The server answered 404 instead of a WSDL.',
      });
      grpc.wsdlFile = { name: 'bad.wsdl', text: '<!DOCTYPE x><x/>' };
      await wsdl.loadFromFile(request.id);
      expect(wsdl.stateOf(request.id)).toMatchObject({
        kind: 'failed',
      });
      const failed: WsdlState | undefined = wsdl.stateOf(request.id);
      expect(failed?.kind === 'failed' && failed.message).toMatch(
        /^The WSDL couldn't be read: XML with a DOCTYPE/,
      );
    });

    it('use_asksBeforeAWsdlSendsTheRequestsAuthToAnotherHost_andKeepsTheAddressWhenRefused', async () => {
      const wsdl: ApiWsdl = TestBed.inject(ApiWsdl);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        url: 'https://mine.test/orders',
        soap: { version: '1.1', action: '' },
        auth: { kind: 'basic', username: 'ann', password: 'secret' },
        body: { kind: 'xml', text: '', fields: [] },
      });
      grpc.wsdlFile = { name: 'orders.wsdl', text: ORDERS_WSDL };
      await wsdl.loadFromFile(request.id);
      const state: WsdlState | undefined = wsdl.stateOf(request.id);
      if (state?.kind !== 'ready') {
        throw new Error('Not read');
      }
      allow = false;
      await wsdl.use(request.id, state.description.operations[0]);
      expect(asked).toEqual(['The WSDL puts this service at localhost.']);
      expect(workspace.request(request.id)).toMatchObject({
        url: 'https://mine.test/orders',
        soap: { action: 'urn:orders/GetOrder' },
        body: { text: state.description.operations[0].envelope },
      });
    });

    it('use_asksForAFoldersInheritedAuthToo_butNotWhenTheHostStaysTheSame', async () => {
      const wsdl: ApiWsdl = TestBed.inject(ApiWsdl);
      workspace.setFolderAuth(collection.id, { kind: 'bearer', token: 'tok' });
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        url: 'http://localhost/old',
        soap: { version: '1.1', action: '' },
        body: { kind: 'xml', text: '', fields: [] },
      });
      grpc.wsdlFile = { name: 'orders.wsdl', text: ORDERS_WSDL };
      await wsdl.loadFromFile(request.id);
      const state: WsdlState | undefined = wsdl.stateOf(request.id);
      if (state?.kind !== 'ready') {
        throw new Error('Not read');
      }
      await wsdl.use(request.id, state.description.operations[0]);
      expect(asked).toEqual([]);
      expect(workspace.request(request.id)?.url).toBe('http://localhost/orders');

      workspace.updateRequest(request.id, { url: 'https://mine.test/x' });
      allow = false;
      await wsdl.use(request.id, state.description.operations[0]);
      expect(asked).toHaveLength(1);
      expect(workspace.request(request.id)?.url).toBe('https://mine.test/x');
    });

    it('addAll_leavesOutAnAddressOnAnotherHost_whenTheInheritedAuthMayNotGoThere', async () => {
      const wsdl: ApiWsdl = TestBed.inject(ApiWsdl);
      workspace.setFolderAuth(collection.id, { kind: 'basic', username: 'a', password: 'b' });
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        url: 'https://mine.test/orders',
        soap: { version: '1.1', action: '' },
      });
      grpc.wsdlFile = { name: 'orders.wsdl', text: ORDERS_WSDL };
      await wsdl.loadFromFile(request.id);
      allow = false;
      const folder: ApiFolder | null = await wsdl.addAll(request.id);
      expect(asked).toEqual(['The WSDL puts this service at localhost.']);
      const added: readonly ApiRequest[] = workspace.requestsIn(folder?.id ?? '');
      expect(added.map((item: ApiRequest): string => item.url)).toEqual(['', '', '']);
      expect(added[0].description).toContain('http://localhost/orders');
    });

    it('addAll_addsARequestPerOperation_inANewFolder', async () => {
      const wsdl: ApiWsdl = TestBed.inject(ApiWsdl);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'soap',
        soap: { version: '1.1', action: '' },
      });
      grpc.wsdlFile = { name: 'orders.wsdl', text: ORDERS_WSDL };
      await wsdl.loadFromFile(request.id);
      const folder: ApiFolder | null = await wsdl.addAll(request.id);
      // Nothing would go with them: nothing to ask.
      expect(asked).toEqual([]);
      expect(folder?.name).toBe('Orders');
      expect(
        workspace
          .requestsIn(folder?.id ?? '')
          .map((added: ApiRequest): string => `${added.name}|${added.kind}|${added.url}`),
      ).toEqual([
        'GetOrder (SOAP 1.1)|soap|http://localhost/orders',
        'Ping (SOAP 1.1)|soap|http://localhost/orders',
        'GetOrder (SOAP 1.2)|soap|http://localhost/orders12',
      ]);
    });
  });
});
