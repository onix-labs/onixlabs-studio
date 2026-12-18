import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TabListTab } from '@shared/angular/components/forms/tab-list/tab-list';
import type { ApiRequest } from '@shared/api/api-client-types';
import { ApiEventStreams, EventStreamState } from '../../api-connections/api-event-streams';
import { ApiSockets, SocketState } from '../../api-connections/api-sockets';
import { ApiFind } from '../../api-find/api-find';
import { ApiRequestOpener } from '../../api-request-opener/api-request-opener';
import { ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiRequestPanel } from './api-request-panel';

/**
 * The panel's members these tests read, which its template binds. The template itself is left out:
 * its editors are Monaco, which jsdom cannot host.
 */
interface PanelHandlers {
  kind(): string | null;
  sectionTabs(): readonly TabListTab[];
  shownSection(): string;
  section: WritableSignal<string>;
  sending(): boolean;
  responseVisible(): boolean;
  action(): { readonly label: string };
  request(): ApiRequest | undefined;
  send(): void;
  setKind(value: string): void;
  setGraphqlVariables(variables: string): void;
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

  public substitute(text: string): string {
    return text;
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
 * The tab's event streams, recording what the panel asks of them.
 */
class FakeStreams {
  public readonly states: WritableSignal<ReadonlyMap<string, EventStreamState>> = signal<
    ReadonlyMap<string, EventStreamState>
  >(new Map<string, EventStreamState>());

  public readonly calls: string[] = [];

  public stateOf(id: string): EventStreamState | undefined {
    return this.states().get(id);
  }

  public start(id: string): Promise<void> {
    this.calls.push(`start:${id}`);
    this.states.set(
      new Map<string, EventStreamState>([
        [id, { streamId: 's', running: true, startedAt: 0, events: [], count: 0 }],
      ]),
    );
    return Promise.resolve();
  }

  public stop(id: string): void {
    this.calls.push(`stop:${id}`);
  }
}

/**
 * The tab's sockets, recording what the panel asks of them.
 */
class FakeSockets {
  public readonly states: WritableSignal<ReadonlyMap<string, SocketState>> = signal<
    ReadonlyMap<string, SocketState>
  >(new Map<string, SocketState>());

  public readonly calls: string[] = [];

  public stateOf(id: string): SocketState | undefined {
    return this.states().get(id);
  }

  public connect(id: string): Promise<void> {
    this.calls.push(`connect:${id}`);
    this.states.set(
      new Map<string, SocketState>([[id, { socketId: 'w', status: 'open', log: [], count: 0 }]]),
    );
    return Promise.resolve();
  }

  public disconnect(id: string): void {
    this.calls.push(`disconnect:${id}`);
  }
}

describe('ApiRequestPanel request kinds (#1673)', () => {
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
  let streams: FakeStreams;
  let sockets: FakeSockets;
  let fixture: ComponentFixture<ApiRequestPanel>;
  let panel: PanelHandlers;

  beforeEach(() => {
    workspace = new FakeWorkspace(request);
    streams = new FakeStreams();
    sockets = new FakeSockets();
    TestBed.overrideComponent(ApiRequestPanel, { set: { template: '', imports: [] } });
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiWorkspace, useValue: workspace },
        { provide: ApiEventStreams, useValue: streams },
        { provide: ApiSockets, useValue: sockets },
        { provide: ApiFind, useValue: { attach: (): void => undefined } },
        { provide: ApiRequestOpener, useValue: { retitle: (): void => undefined } },
      ],
    });
    fixture = TestBed.createComponent(ApiRequestPanel);
    fixture.componentRef.setInput('panel', { id: 'request-1' });
    panel = fixture.componentInstance as unknown as PanelHandlers;
    panel.section.set('params');
  });

  /**
   * Lists the tab strip's sections.
   * @returns Returns their values.
   */
  function sections(): readonly string[] {
    return panel.sectionTabs().map((tab: TabListTab): string => tab.value);
  }

  it('offersEachKindItsOwnSections_andFallsBackToTheKindsFirst', () => {
    expect(sections()).toEqual([
      'params',
      'auth',
      'headers',
      'body',
      'variables',
      'tests',
      'scripts',
      'examples',
      'docs',
      'settings',
    ]);

    panel.setKind('graphql');
    expect(sections()).toEqual([
      'query',
      'operation',
      'schema',
      'auth',
      'headers',
      'variables',
      'tests',
      'scripts',
      'examples',
      'docs',
      'settings',
    ]);
    expect(panel.shownSection()).toBe('query');

    panel.setKind('websocket');
    expect(sections()[0]).toBe('messages');
    expect(panel.shownSection()).toBe('params');
  });

  it('setKind_givesAGraphqlRequestAnEmptyOperation_andWritesNoKindForHttp', () => {
    panel.setKind('graphql');
    panel.setGraphqlVariables('{"a":1}');
    expect(workspace.requests()[0].graphql).toEqual({
      query: '',
      variables: '{"a":1}',
      operationName: '',
    });

    panel.setKind('http');
    expect(workspace.requests()[0].kind).toBeUndefined();
    expect(workspace.requests()[0].graphql?.variables).toBe('{"a":1}');
  });

  it('send_startsAndStopsAnEventStream', () => {
    panel.setKind('sse');
    expect(panel.action().label).toBe('Start');
    expect(panel.responseVisible()).toBe(false);

    panel.send();
    expect(panel.sending()).toBe(true);
    expect(panel.responseVisible()).toBe(true);
    expect(panel.action().label).toBe('Stop');
    panel.send();

    expect(streams.calls).toEqual(['start:request-1', 'stop:request-1']);
    expect(workspace.sent).toEqual([]);
  });

  it('send_connectsAndDisconnectsAWebSocket', () => {
    panel.setKind('websocket');
    expect(panel.action().label).toBe('Connect');

    panel.send();
    expect(panel.action().label).toBe('Disconnect');
    panel.send();

    expect(sockets.calls).toEqual(['connect:request-1', 'disconnect:request-1']);
  });

  it('send_sendsAGraphqlRequestThroughTheWorkspace', () => {
    panel.setKind('graphql');

    panel.send();

    expect(workspace.sent).toEqual(['request-1']);
  });

  it('send_doesNothingForAKindFromANewerBuild', () => {
    workspace.updateRequest('request-1', { kind: 'mqtt' as never });

    panel.send();

    expect(panel.kind()).toBeNull();
    expect(workspace.sent).toEqual([]);
  });
});
