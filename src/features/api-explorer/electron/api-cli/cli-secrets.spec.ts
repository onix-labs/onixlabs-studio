import { describe, expect, it } from 'vitest';
import type { ApiDocument } from '@shared/api/api-client-types';
import { authSecretEnvName, secretEnvName, secretKey, secretValues } from './cli-secrets';

/**
 * A document with a secret in each scope, and a plain variable.
 */
const DOCUMENT: ApiDocument = {
  kind: 'onixlabs.studio.api',
  version: 2,
  folders: [
    {
      id: 'shop',
      parentId: null,
      name: 'Shop',
      variables: [{ id: 'c1', name: 'shop-key', value: '', enabled: true, secret: true }],
    },
    {
      id: 'orders',
      parentId: 'shop',
      name: 'Orders',
      variables: [{ id: 'f1', name: 'orders.key', value: '', enabled: true, secret: true }],
    },
  ],
  requests: [
    {
      id: 'r',
      parentId: 'orders',
      name: 'List',
      method: 'GET',
      url: '',
      params: [],
      headers: [],
      body: { kind: 'none', text: '', fields: [] },
      auth: { kind: 'none' },
      description: '',
      variables: [{ id: 'r1', name: 'pin', value: '', enabled: true, secret: true }],
    },
  ],
  environments: [
    {
      id: 'e',
      name: 'Staging',
      variables: [
        { id: 'e1', name: 'token', value: '', enabled: true, secret: true },
        { id: 'e2', name: 'base', value: 'https://x', enabled: true },
      ],
    },
  ],
  activeEnvironmentId: 'e',
};

describe('cli-secrets', () => {
  it('secretEnvName_upperCasesTheName_andUnderscoresTheRest', () => {
    expect(secretEnvName(' api.token-2 ')).toBe('STUDIO_SECRET_API_TOKEN_2');
  });

  it('authSecretEnvName_namesTheOwnerAndTheField', () => {
    expect(authSecretEnvName('My Shop', 'token')).toBe('STUDIO_SECRET_MY_SHOP_TOKEN');
  });

  it('secretValues_readsEachSecretFromItsVariable_inEveryScope', () => {
    const values: ReadonlyMap<string, string> = secretValues(DOCUMENT, {
      STUDIO_SECRET_TOKEN: 't',
      STUDIO_SECRET_SHOP_KEY: 'c',
      STUDIO_SECRET_ORDERS_KEY: 'f',
      STUDIO_SECRET_PIN: 'p',
      STUDIO_SECRET_BASE: 'never read: base is not a secret',
    });

    expect(Object.fromEntries(values)).toEqual({
      [secretKey('environment', 'e', 'e1')]: 't',
      [secretKey('collection', 'shop', 'c1')]: 'c',
      [secretKey('folder', 'orders', 'f1')]: 'f',
      [secretKey('request', 'r', 'r1')]: 'p',
    });
  });

  it('secretValues_leavesOutASecretWhoseVariableIsntSet', () => {
    expect(secretValues(DOCUMENT, {}).size).toBe(0);
  });
});
