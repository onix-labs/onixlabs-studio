import { describe, expect, it } from 'vitest';
import { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { CollectionTree } from './collection-tree';
import { OpenApiExport, toOpenApi } from './openapi-export';
import { toPostman } from './postman-export';

/**
 * The collection the requests are in.
 */
const COLLECTION: ApiFolder = { id: 'c1', parentId: null, name: 'Kinds' };

/**
 * Builds a request of the collection.
 * @param id Its id.
 * @param name Its name.
 * @param values Its kind and the rest.
 * @returns Returns the request.
 */
function request(id: string, name: string, values: Partial<ApiRequest>): ApiRequest {
  return {
    id,
    parentId: 'c1',
    name,
    method: 'GET',
    url: 'https://api.test/x',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...values,
  };
}

/**
 * A collection with one request of each kind.
 */
const TREE: CollectionTree = {
  collection: COLLECTION,
  folders: [COLLECTION],
  requests: [
    request('g', 'Who', {
      kind: 'graphql',
      url: 'https://api.test/graphql',
      graphql: { query: '{ me { id } }', variables: '', operationName: '' },
    }),
    request('s', 'Feed', { kind: 'sse', url: 'https://api.test/events' }),
    request('w', 'Chat', { kind: 'websocket', url: 'wss://api.test/chat' }),
  ],
  environment: null,
};

describe('exporting the request kinds (#1673)', () => {
  it('toOpenApi_writesGraphqlAsAPost_anEventStreamAsAGet_andReportsAWebSocketLeftOut', () => {
    const exported: OpenApiExport = toOpenApi(TREE);
    const paths: Record<string, Record<string, unknown>> = (
      exported.document as { paths: Record<string, Record<string, unknown>> }
    ).paths;

    expect(Object.keys(paths['/graphql'])).toEqual(['post']);
    expect(Object.keys(paths['/events'])).toEqual(['get']);
    expect(paths['/chat']).toBeUndefined();
    expect(exported.skipped).toEqual(['Chat']);
  });

  it('toPostman_writesGraphqlAsAPostWithItsQuery_andLeavesOutAWebSocket', () => {
    const items: readonly Record<string, unknown>[] = (
      toPostman(TREE, 'id') as { item: Record<string, unknown>[] }
    ).item;

    expect(items.map((item: Record<string, unknown>): unknown => item['name'])).toEqual([
      'Who',
      'Feed',
    ]);
    const graphql: Record<string, unknown> = items[0]['request'] as Record<string, unknown>;
    expect(graphql['method']).toBe('POST');
    expect(JSON.stringify(graphql['body'])).toContain('me { id }');
  });
});
