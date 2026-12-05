import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { Settings } from '@shared/angular/services/settings/settings';
import type { ApiDotenv } from '@shared/api/api-dotenv';
import {
  ApiDocument,
  ApiFolder,
  ApiHistoryEntry,
  ApiRequest,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiVariablePrompts } from '../api-variable-prompts/api-variable-prompts';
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

  /**
   * Holds the `.env` file's values, or null for no file.
   */
  public dotenvEntries: Record<string, string> | null = null;

  /**
   * Lists the cookies a jar keeps: none (#1672).
   * @returns Returns none.
   */
  public cookies(): Promise<readonly unknown[]> {
    return Promise.resolve([]);
  }

  /**
   * Reads the `.env` file.
   * @returns Returns what it holds.
   */
  public dotenv(): Promise<ApiDotenv> {
    return Promise.resolve({
      found: this.dotenvEntries !== null,
      entries: this.dotenvEntries ?? {},
    });
  }
}

describe('ApiWorkspace request kinds (#1673)', () => {
  let workspace: ApiWorkspace;
  let http: FakeHttp;
  let collection: ApiFolder;
  let asked: string[];
  let allow: boolean;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    http = new FakeHttp();
    asked = [];
    allow = true;
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        { provide: ApiHttp, useValue: http },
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
  describe('with variable scopes, .env and prompts (#1709)', () => {
    /**
     * Opens a document from a file, whose requests may have been written by anyone.
     * @returns Returns the collection.
     */
    function fromFile(): ApiFolder {
      const document: ApiDocument = {
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [],
        requests: [],
        environments: [],
        activeEnvironmentId: null,
      };
      workspace.load(document, '/work/shop.api.json');
      return workspace.addCollection('Shop');
    }

    it('resolve_givesAGraphqlRequestTheAuthAndHeadersItInherits', () => {
      workspace.setFolderAuth(collection.id, { kind: 'bearer', token: 't0k' });
      workspace.setFolderHeaders(collection.id, [newField('X-Tenant', 'shop')]);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'graphql',
        url: 'https://api.test/graphql',
        auth: { kind: 'inherit' },
        graphql: { query: '{ a }', variables: '', operationName: '' },
      });

      expect(workspace.resolve(request).headers).toMatchObject({
        Authorization: 'Bearer t0k',
        'X-Tenant': 'shop',
      });
    });

    it('send_asksBeforeAGraphqlOperationCarriesADotenvValue_andKeepsItAsWrittenInTheHistory', async () => {
      http.dotenvEntries = { KEY: 'file-secret' };
      const shop: ApiFolder = fromFile();
      const request: ApiRequest = workspace.addRequest(shop.id, {
        kind: 'graphql',
        url: 'https://api.test/graphql',
        graphql: { query: '{ a }', variables: '{"key":"{{process.env.KEY}}"}', operationName: '' },
      });

      await workspace.send(request.id);

      expect(asked.length).toBe(1);
      expect(http.sent[0].body).toContain('file-secret');
      expect(http.sent[0].sameOriginRedirects).toBe(true);
      expect(workspace.history()[0].sent?.body).toContain('{{process.env.KEY}}');
      expect(JSON.stringify(workspace.history()[0])).not.toContain('file-secret');
    });

    it('onlyTheUserMaySend_aGraphqlOperationThatReadsTheDotenvOrAsks', () => {
      const reads: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'graphql',
        graphql: { query: '{ a(k: "{{process.env.K}}") }', variables: '', operationName: '' },
      });
      const asks: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'graphql',
        graphql: { query: '{ a }', variables: '{"c":"{{?Code}}"}', operationName: '' },
      });

      expect(workspace.onlyTheUserMaySend(reads)).toBe(true);
      expect(workspace.onlyTheUserMaySend(asks)).toBe(true);
    });

    it('prepareConnection_asksItsQuestions_andCarriesTheAnswers', async () => {
      vi.spyOn(TestBed.inject(ApiVariablePrompts), 'ask').mockResolvedValue(
        new Map<string, string>([['Room', 'lobby']]),
      );
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'websocket',
        url: 'wss://{{host}}/chat/{{?Room}}',
      });

      const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
        await workspace.prepareConnection(request);

      expect('resolved' in prepared && prepared.resolved.url).toBe('wss://api.test/chat/lobby');
      expect('resolved' in prepared && prepared.resolved.id).not.toBe(request.id);
    });

    it('prepareConnection_isRefused_whenItsQuestionsAreCancelled', async () => {
      vi.spyOn(TestBed.inject(ApiVariablePrompts), 'ask').mockResolvedValue(null);
      const request: ApiRequest = workspace.addRequest(collection.id, {
        kind: 'sse',
        url: 'https://api.test/{{?Feed}}',
      });

      expect(await workspace.prepareConnection(request)).toMatchObject({ cancelled: true });
    });

    it('prepareConnection_asksBeforeADotenvValueGoes_andHoldsRedirectsToItsOrigin', async () => {
      http.dotenvEntries = { TOKEN: 'file-token' };
      const shop: ApiFolder = fromFile();
      const request: ApiRequest = workspace.addRequest(shop.id, {
        kind: 'sse',
        url: 'https://api.test/events',
        headers: [newField('Authorization', 'Bearer {{process.env.TOKEN}}')],
      });

      allow = false;
      expect(await workspace.prepareConnection(request)).toMatchObject({ cancelled: false });
      expect(asked.length).toBe(1);

      allow = true;
      const prepared: Awaited<ReturnType<ApiWorkspace['prepareConnection']>> =
        await workspace.prepareConnection(request);
      expect('resolved' in prepared && prepared.resolved.headers['Authorization']).toBe(
        'Bearer file-token',
      );
      expect('resolved' in prepared && prepared.resolved.sameOriginRedirects).toBe(true);
    });

    it('fetch_anIntrospection_goesThroughTheSameApproval', async () => {
      http.dotenvEntries = { TOKEN: 'file-token' };
      const shop: ApiFolder = fromFile();
      const request: ApiRequest = workspace.addRequest(shop.id, {
        kind: 'graphql',
        url: 'https://api.test/graphql',
        auth: { kind: 'bearer', token: '{{process.env.TOKEN}}' },
        graphql: { query: '{ __schema { types { name } } }', variables: '', operationName: '' },
      });
      allow = false;

      const outcome: HttpOutcome = await workspace.fetch(request);

      expect(outcome.kind).toBe('failure');
      expect(asked.length).toBe(1);
      expect(http.sent).toEqual([]);
    });
  });
});
