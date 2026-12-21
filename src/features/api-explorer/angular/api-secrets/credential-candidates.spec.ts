import { describe, expect, it } from 'vitest';
import { API_DOCUMENT_KIND, ApiDocument } from '@shared/api/api-client-types';
import { ApiCredential, credentialCandidates, markedSecret } from './credential-candidates';

/**
 * Builds a document with credentials in some places and none in others.
 * @returns Returns the document.
 */
function document(): ApiDocument {
  return {
    kind: API_DOCUMENT_KIND,
    version: 2,
    folders: [
      {
        id: 'c',
        parentId: null,
        name: 'Shop',
        variables: [{ id: 'cv', name: 'client_secret', value: 'cs', enabled: true }],
        auth: { kind: 'bearer', token: '{{token}}' },
      },
    ],
    requests: [
      {
        id: 'r',
        parentId: 'c',
        name: 'Orders',
        method: 'GET',
        url: '',
        params: [],
        headers: [],
        body: { kind: 'none', text: '', fields: [] },
        auth: { kind: 'api-key', key: 'X-Key', value: 'k-123', in: 'header' },
        description: '',
      },
    ],
    environments: [
      {
        id: 'e',
        name: 'Live',
        variables: [
          { id: 'tok', name: 'token', value: 't-1', enabled: true },
          { id: 'host', name: 'host', value: 'api.test', enabled: true },
          { id: 'done', name: 'password', value: '', enabled: true, secret: true },
        ],
      },
    ],
    activeEnvironmentId: 'e',
  };
}

describe('credential-candidates', () => {
  it('credentialCandidates_findsNamedVariablesAndAuthFieldsWithValuesOfTheirOwn', () => {
    expect(credentialCandidates(document())).toEqual([
      { kind: 'variable', scope: 'environment', ownerId: 'e', rowId: 'tok', value: 't-1' },
      { kind: 'variable', scope: 'collection', ownerId: 'c', rowId: 'cv', value: 'cs' },
      { kind: 'auth', ownerId: 'r', field: 'value', value: 'k-123' },
    ]);
  });

  it('markedSecret_flagsTheCandidates_andEmptiesTheirValues', () => {
    const candidates: readonly ApiCredential[] = credentialCandidates(document());

    const marked: ApiDocument = markedSecret(document(), candidates);

    expect(marked.environments[0].variables[0]).toEqual({
      id: 'tok',
      name: 'token',
      value: '',
      enabled: true,
      secret: true,
    });
    expect(marked.environments[0].variables[1].secret).toBeUndefined();
    expect(marked.requests[0].auth).toEqual({
      kind: 'api-key',
      key: 'X-Key',
      value: '',
      in: 'header',
      secrets: ['value'],
    });
    expect(JSON.stringify(marked)).not.toMatch(/t-1|"cs"|k-123/);
  });
});
