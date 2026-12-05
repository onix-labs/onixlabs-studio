import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TabListTab } from '@shared/angular/components/forms/tab-list/tab-list';
import type { ApiRequest, HttpResponse } from '@shared/api/api-client-types';
import { ApiFind } from '../../api-find/api-find';
import { ApiGrpcCalls, EMPTY_GRPC, GrpcCallState } from '../../api-grpc/api-grpc-calls';
import { ApiRequestOpener } from '../../api-request-opener/api-request-opener';
import { emptyEnvelope } from '../../api-soap/soap-request';
import { ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiRequestPanel } from './api-request-panel';

/**
 * The panel's members these tests read, which its template binds.
 */
interface PanelHandlers {
  kind(): string | null;
  sectionTabs(): readonly TabListTab[];
  sending(): boolean;
  responseVisible(): boolean;
  action(): { readonly label: string };
  request(): ApiRequest | undefined;
  send(): void;
  setKind(value: string): void;
  setSoapVersion(value: string): void;
  setSoapAction(value: string): void;
  setEnvelope(value: string): void;
  prettyBody(response: HttpResponse): string;
}

/**
 * The workspace, over one request.
 */
class FakeWorkspace {
  public readonly requests: WritableSignal<readonly ApiRequest[]>;
  public readonly inFlight: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  public readonly activeEnvironment: WritableSignal<string | null> = signal<string | null>(null);
  public sent: string[] = [];

  public constructor(request: ApiRequest) {
    this.requests = signal<readonly ApiRequest[]>([request]);
  }

  public updateRequest(id: string, changes: Partial<ApiRequest>): void {
    this.requests.update((requests: readonly ApiRequest[]): readonly ApiRequest[] =>
      requests.map((request: ApiRequest): ApiRequest =>
        request.id === id ? { ...request, ...changes } : request,
      ),
    );
  }

  public outcome(): null {
    return null;
  }

  public send(id: string): Promise<null> {
    this.sent.push(id);
    return Promise.resolve(null);
  }

  public cancel(): void {
    // Nothing is in flight.
  }
}

/**
 * The tab's gRPC calls, recording what the panel asks of them.
 */
class FakeCalls {
  public readonly states: WritableSignal<ReadonlyMap<string, GrpcCallState>> = signal<
    ReadonlyMap<string, GrpcCallState>
  >(new Map<string, GrpcCallState>());

  public readonly asked: string[] = [];

  public stateOf(id: string): GrpcCallState | undefined {
    return this.states().get(id);
  }

  public start(id: string): Promise<void> {
    this.asked.push(`start:${id}`);
    this.states.set(
      new Map<string, GrpcCallState>([
        [
          id,
          {
            callId: 'c',
            status: 'open',
            clientStreaming: false,
            halfClosed: false,
            log: [],
            count: 0,
          },
        ],
      ]),
    );
    return Promise.resolve();
  }

  public cancel(id: string): void {
    this.asked.push(`cancel:${id}`);
  }
}

describe('ApiRequestPanel gRPC and SOAP (#1673)', () => {
  const request: ApiRequest = {
    id: 'request-1',
    name: 'Thing',
    method: 'GET',
    url: 'https://api.test/thing',
    params: [],
    headers: [],
    auth: { kind: 'none' },
    body: { kind: 'none', text: '', fields: [] },
    description: '',
    parentId: 'c',
  };

  let workspace: FakeWorkspace;
  let calls: FakeCalls;
  let fixture: ComponentFixture<ApiRequestPanel>;
  let panel: PanelHandlers;

  beforeEach(() => {
    workspace = new FakeWorkspace(request);
    calls = new FakeCalls();
    TestBed.overrideComponent(ApiRequestPanel, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiWorkspace, useValue: workspace },
        { provide: ApiGrpcCalls, useValue: calls },
        { provide: ApiFind, useValue: { attach: (): void => undefined } },
        { provide: ApiRequestOpener, useValue: { retitle: (): void => undefined } },
      ],
    });
    fixture = TestBed.createComponent(ApiRequestPanel);
    fixture.componentRef.setInput('panel', { id: 'request-1' });
    panel = fixture.componentInstance as unknown as PanelHandlers;
  });

  /**
   * Lists the tab strip's sections.
   * @returns Returns their values.
   */
  function sections(): readonly string[] {
    return panel.sectionTabs().map((tab: TabListTab): string => tab.value);
  }

  it('makesAGrpcRequest_withItsOwnSections_andCallsFromTheToolStrip', () => {
    panel.setKind('grpc');
    expect(panel.request()?.grpc).toEqual(EMPTY_GRPC);
    expect(sections()).toEqual(['message', 'service', 'auth', 'metadata', 'variables', 'settings']);
    expect(panel.action().label).toBe('Call');
    expect(panel.responseVisible()).toBe(false);

    panel.send();
    expect(calls.asked).toEqual(['start:request-1']);
    expect(panel.sending()).toBe(true);
    expect(panel.responseVisible()).toBe(true);
    expect(panel.action().label).toBe('Cancel');
    panel.send();
    expect(calls.asked).toEqual(['start:request-1', 'cancel:request-1']);
    expect(workspace.sent).toEqual([]);
  });

  it('makesASoapRequest_withAnEnvelope_andSendsItAsASend', () => {
    panel.setKind('soap');
    expect(panel.request()).toMatchObject({
      kind: 'soap',
      soap: { version: '1.1', action: '' },
      body: { kind: 'xml', text: emptyEnvelope('1.1') },
    });
    expect(sections()).toEqual([
      'envelope',
      'wsdl',
      'params',
      'auth',
      'headers',
      'variables',
      'tests',
      'scripts',
      'settings',
    ]);
    panel.send();
    expect(workspace.sent).toEqual(['request-1']);
  });

  it('keepsABodyAlreadyWritten_whenMadeSoap', () => {
    workspace.updateRequest('request-1', { body: { kind: 'text', text: '<mine/>', fields: [] } });
    panel.setKind('soap');
    expect(panel.request()?.body).toEqual({ kind: 'xml', text: '<mine/>', fields: [] });
  });

  it('changesTheEnvelopesNamespace_withItsVersion', () => {
    panel.setKind('soap');
    panel.setSoapVersion('1.2');
    expect(panel.request()?.soap?.version).toBe('1.2');
    expect(panel.request()?.body.text).toBe(emptyEnvelope('1.2'));
    panel.setSoapVersion('9');
    expect(panel.request()?.soap?.version).toBe('1.2');
    panel.setSoapAction('urn:a');
    panel.setEnvelope('<x/>');
    expect(panel.request()).toMatchObject({ soap: { action: 'urn:a' }, body: { text: '<x/>' } });
  });

  it('laysOutASoapAnswer_oneElementToALine', () => {
    panel.setKind('soap');
    const response: HttpResponse = {
      kind: 'response',
      id: 'r',
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/xml; charset=utf-8' },
      body: '<a><b>1</b></a>',
      sizeBytes: 15,
      finalUrl: '',
      redirected: false,
      timings: { firstByteMs: 1, totalMs: 1 },
    };
    expect(panel.prettyBody(response)).toBe('<a>\n  <b>1</b>\n</a>');
    expect(panel.prettyBody({ ...response, body: '<a>' })).toBe('<a>');
  });
});
