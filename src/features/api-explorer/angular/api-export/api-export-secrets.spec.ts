import { describe, expect, it } from 'vitest';
import type { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { CollectionTree } from './collection-tree';
import { toOpenApi } from './openapi-export';
import { toPostman } from './postman-export';

/**
 * The collection's secret auth and variable, with values in memory here that a real document never
 * holds, to show an export wouldn't write them even then.
 */
const COLLECTION: ApiFolder = {
  id: 'c',
  parentId: null,
  name: 'Shop',
  variables: [{ id: 'v', name: 'apiKey', value: 'leaked-variable', enabled: true, secret: true }],
  auth: { kind: 'bearer', token: 'leaked-token', secrets: ['token'] },
};

/**
 * A request with a secret Basic password.
 */
const REQUEST: ApiRequest = {
  id: 'r',
  parentId: 'c',
  name: 'Orders',
  method: 'GET',
  url: '{{base}}/orders',
  params: [],
  headers: [],
  body: { kind: 'none', text: '', fields: [] },
  auth: { kind: 'basic', username: 'ann', password: 'leaked-password', secrets: ['password'] },
  description: '',
};

/**
 * The collection exported, with an environment whose address is a secret.
 */
const SECRET_TREE: CollectionTree = {
  collection: COLLECTION,
  folders: [],
  requests: [REQUEST],
  environment: {
    id: 'e',
    name: 'Live',
    variables: [
      { id: 'b', name: 'base', value: 'https://leaked.example', enabled: true, secret: true },
    ],
  },
};

describe('exports of secrets (#1665)', () => {
  it('toPostman_writesPlaceholders_andNoSecretValue', () => {
    const text: string = JSON.stringify(toPostman(SECRET_TREE, 'id'));

    expect(text).not.toMatch(/leaked-/);
    expect(text).toContain('{{token}}');
    expect(text).toContain('{{password}}');
  });

  it('toOpenApi_writesNoSecretValue', () => {
    expect(JSON.stringify(toOpenApi(SECRET_TREE).document)).not.toMatch(/leaked/);
  });
});
