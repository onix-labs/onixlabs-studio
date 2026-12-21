import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AiRuntime } from '@shared/angular/services/ai-runtime/ai-runtime';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  CREATE_API_REQUEST,
  LIST_API_REQUESTS,
  SEND_API_REQUEST,
  UPDATE_API_REQUEST,
} from '@shared/api/ai-types';
import { ApiRequest, HttpOutcome } from '@shared/api/api-client-types';
import { ApiHttp } from '../api-http/api-http';
import { ApiRequestOpener } from '../api-request-opener/api-request-opener';
import { ApiWorkspace } from '../api-workspace/api-workspace';
import { ApiAgentCapabilities } from './api-agent-capabilities';

/**
 * A stand-in runtime capturing the capabilities registered against it.
 */
class FakeRuntime {
  /**
   * Holds the registered capability handlers, keyed by name.
   */
  public readonly capabilities: Map<string, (input: unknown) => unknown> = new Map<
    string,
    (input: unknown) => unknown
  >();

  /**
   * Records a capability.
   * @param name The capability name.
   * @param handler The handler.
   * @returns Returns a release that does nothing.
   */
  public registerCapability(name: string, handler: (input: unknown) => unknown): () => void {
    this.capabilities.set(name, handler);
    return (): void => undefined;
  }
}

describe('ApiAgentCapabilities request kinds (#1673)', () => {
  let workspace: ApiWorkspace;
  let runtime: FakeRuntime;
  let sends: number;

  /**
   * Invokes a registered capability by name.
   * @param name The capability.
   * @param input Its arguments.
   * @returns Returns its result.
   */
  async function invoke(name: string, input: unknown = {}): Promise<Record<string, unknown>> {
    return (await runtime.capabilities.get(name)!(input)) as Record<string, unknown>;
  }

  beforeEach(() => {
    globalThis.localStorage?.clear();
    runtime = new FakeRuntime();
    sends = 0;
    TestBed.configureTestingModule({
      providers: [
        ApiWorkspace,
        ApiAgentCapabilities,
        {
          provide: ApiHttp,
          useValue: {
            send: (): Promise<HttpOutcome> => {
              sends += 1;
              return Promise.resolve({
                kind: 'failure',
                id: '',
                message: 'unused',
                cancelled: false,
                durationMs: 0,
              });
            },
            cancel: (): void => undefined,
          },
        },
        { provide: AiRuntime, useValue: runtime },
        {
          provide: ApiRequestOpener,
          useValue: { open: (): void => undefined, retitle: (): void => undefined },
        },
      ],
    });
    TestBed.inject(Settings).set('apiExplorer.sampleContent', false);
    workspace = TestBed.inject(ApiWorkspace);
    TestBed.inject(ApiAgentCapabilities);
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  it('create_makesAGraphqlRequestWithItsOperation', async () => {
    const result: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Who',
      url: 'https://api.test/graphql',
      method: 'POST',
      kind: 'graphql',
      query: '{ me { id } }',
      graphql_variables: '{}',
      operation_name: '',
    });

    const request: ApiRequest = workspace.request(result['id'] as string)!;
    expect(request.kind).toBe('graphql');
    expect(request.graphql).toEqual({ query: '{ me { id } }', variables: '{}', operationName: '' });
  });

  it('create_makesAWebSocketRequest_andIgnoresAKindItDoesntKnow', async () => {
    const socket: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Chat',
      url: 'wss://api.test/chat',
      method: 'GET',
      kind: 'websocket',
    });
    const odd: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Odd',
      url: 'https://api.test',
      kind: 'carrier-pigeon',
    });

    expect(workspace.request(socket['id'] as string)!.kind).toBe('websocket');
    expect('kind' in workspace.request(odd['id'] as string)!).toBe(false);
  });

  it('update_changesOnlyThePartsOfAnOperationItIsGiven_andCanMakeARequestHttpAgain', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Who',
      url: 'https://api.test/graphql',
      kind: 'graphql',
      query: '{ me { id } }',
      graphql_variables: '{"a":1}',
    });
    const id: string = created['id'] as string;

    await invoke(UPDATE_API_REQUEST, { id, query: '{ me { name } }' });
    expect(workspace.request(id)!.graphql).toEqual({
      query: '{ me { name } }',
      variables: '{"a":1}',
      operationName: '',
    });

    await invoke(UPDATE_API_REQUEST, { id, kind: 'http' });
    expect(workspace.request(id)!.kind).toBeUndefined();
  });

  it('list_namesEachRequestsKind_andAGraphqlRequestsOperation', async () => {
    await invoke(CREATE_API_REQUEST, {
      name: 'Who',
      url: 'https://api.test/graphql',
      kind: 'graphql',
      query: '{ a }',
    });
    await invoke(CREATE_API_REQUEST, { name: 'Plain', url: 'https://api.test' });

    const result: Record<string, unknown> = await invoke(LIST_API_REQUESTS);
    const requests: readonly Record<string, unknown>[] = (
      result['collections'] as { requests: Record<string, unknown>[] }[]
    ).flatMap((collection: { requests: Record<string, unknown>[] }) => collection.requests);

    expect(requests.map((request: Record<string, unknown>): unknown => request['kind'])).toEqual([
      'graphql',
      'http',
    ]);
    expect(requests[0]['query']).toBe('{ a }');
  });

  it('send_refusesAnEventStreamOrWebSocket_withoutSendingAnything', async () => {
    const created: Record<string, unknown> = await invoke(CREATE_API_REQUEST, {
      name: 'Feed',
      url: 'https://api.test/events',
      kind: 'sse',
    });

    const result: Record<string, unknown> = await invoke(SEND_API_REQUEST, { id: created['id'] });

    expect(result['ok']).toBe(false);
    expect(result['error']).toMatch(/opened by the user/);
    expect(sends).toBe(0);
  });
});
