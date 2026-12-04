import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  ApiFolder,
  ApiHistoryEntry,
  ApiRequest,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiWorkspace, newField } from './api-workspace';

/**
 * A stand-in engine recording what it was asked to send.
 */
class FakeHttp {
  /**
   * Holds every request handed over, in order.
   */
  public readonly sent: ResolvedHttpRequest[] = [];

  /**
   * Records the send and answers it.
   * @param request The resolved request.
   * @returns Returns a response.
   */
  public send(request: ResolvedHttpRequest): Promise<HttpOutcome> {
    this.sent.push(request);
    return Promise.resolve({
      kind: 'response',
      id: request.id,
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '{"data":{}}',
      sizeBytes: 11,
      finalUrl: request.url,
      redirected: false,
      timings: { firstByteMs: 1, totalMs: 2 },
    });
  }

  /**
   * Ignores a cancellation.
   */
  public cancel(): void {
    // Nothing is in flight in the fake.
  }
}

describe('ApiWorkspace request kinds (#1673)', () => {
  let workspace: ApiWorkspace;
  let http: FakeHttp;
  let collection: ApiFolder;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    TestBed.configureTestingModule({
      providers: [ApiWorkspace, { provide: ApiHttp, useValue: http }],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', false);
    workspace = TestBed.inject(ApiWorkspace);
    collection = workspace.addCollection('Kinds');
    workspace.addEnvironment('Env', [newField('id', '42'), newField('host', 'api.test')]);
    workspace.activateEnvironment(workspace.environments()[0].id);
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  it('addRequest_keepsAKindOperationAndMessages_andWritesNoKindForHttp', () => {
    const graphql: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'graphql',
      graphql: { query: '{ a }', variables: '', operationName: '' },
    });
    const socket: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'websocket',
      messages: [{ id: 'm', name: 'Hi', format: 'text', text: 'hi' }],
    });
    const plain: ApiRequest = workspace.addRequest(collection.id, { kind: 'http' });

    expect(graphql.graphql?.query).toBe('{ a }');
    expect(socket.messages?.length).toBe(1);
    expect('kind' in plain).toBe(false);
  });

  it('resolve_sendsAGraphqlRequestAsAPostOfItsOperation_withVariablesSubstituted', () => {
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'graphql',
      method: 'GET',
      url: 'https://{{host}}/graphql',
      graphql: {
        query: 'query Q($id: ID!) { user(id: $id) { name } }',
        variables: '{ "id": "{{id}}" }',
        operationName: 'Q',
      },
    });

    const resolved: ResolvedHttpRequest = workspace.resolve(request);

    expect(resolved.method).toBe('POST');
    expect(resolved.url).toBe('https://api.test/graphql');
    expect(resolved.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(resolved.body!)).toEqual({
      query: 'query Q($id: ID!) { user(id: $id) { name } }',
      variables: { id: '42' },
      operationName: 'Q',
    });
  });

  it('resolve_keepsAContentTypeTheUserSetOnAGraphqlRequest', () => {
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'graphql',
      headers: [newField('content-type', 'application/graphql+json')],
      graphql: { query: '{ a }', variables: '', operationName: '' },
    });

    expect(workspace.resolve(request).headers).toEqual({
      'content-type': 'application/graphql+json',
    });
  });

  it('send_recordsAGraphqlSendInTheHistoryAsThePostItWas', async () => {
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'graphql',
      url: 'https://api.test/graphql',
      graphql: { query: '{ a }', variables: '', operationName: '' },
    });

    await workspace.send(request.id);

    const [entry]: readonly ApiHistoryEntry[] = workspace.history();
    expect(entry.method).toBe('POST');
    expect(http.sent[0].body).toBe('{"query":"{ a }"}');
  });

  it('send_refusesAnEventStreamOrWebSocket_andAKindFromANewerBuild', async () => {
    const stream: ApiRequest = workspace.addRequest(collection.id, { kind: 'sse' });
    const socket: ApiRequest = workspace.addRequest(collection.id, { kind: 'websocket' });
    const future: ApiRequest = workspace.addRequest(collection.id, {});
    workspace.updateRequest(future.id, { kind: 'grpc' as never });

    const outcomes: (HttpOutcome | null)[] = [
      await workspace.send(stream.id),
      await workspace.send(socket.id),
      await workspace.send(future.id),
    ];

    expect(http.sent).toEqual([]);
    expect(outcomes.map((outcome: HttpOutcome | null): unknown => outcome?.kind)).toEqual([
      'failure',
      'failure',
      'failure',
    ]);
    expect(outcomes[2]?.kind === 'failure' && outcomes[2].message).toMatch(/newer|can't send/);
    expect(workspace.history()).toEqual([]);
  });

  it('fetch_sendsARequestThatIsntSaved_withoutLeavingAnOutcomeOrHistory', async () => {
    const request: ApiRequest = workspace.addRequest(collection.id, {
      kind: 'graphql',
      url: 'https://api.test/graphql',
      graphql: { query: '{ a }', variables: '', operationName: '' },
    });

    const outcome: HttpOutcome = await workspace.fetch({
      ...request,
      graphql: { query: '{ __schema { types { name } } }', variables: '', operationName: '' },
    });

    expect(outcome.kind).toBe('response');
    expect(http.sent[0].id).not.toBe(request.id);
    expect((JSON.parse(http.sent[0].body!) as { query: string }).query).toContain('__schema');
    expect(workspace.outcome(request.id)).toBeNull();
    expect(workspace.history()).toEqual([]);
  });

  it('toDocument_writesTheNewFieldsWithTheRequest', () => {
    workspace.addRequest(collection.id, {
      kind: 'websocket',
      url: 'wss://api.test/chat',
      messages: [{ id: 'm', name: 'Hi', format: 'json', text: '{}' }],
    });

    const saved: ApiRequest = workspace
      .toDocument()
      .requests.find((request: ApiRequest): boolean => request.kind === 'websocket')!;

    expect(saved.messages).toEqual([{ id: 'm', name: 'Hi', format: 'json', text: '{}' }]);
  });
});
