import { describe, expect, it } from 'vitest';
import { API_DOCUMENT_KIND, ApiDocument, HttpAuth } from './api-client-types';
import {
  AUTH_SECRET_FIELDS,
  AUTH_SECRET_PLACEHOLDERS,
  authSecretFields,
  documentSecretKey,
  fillAuthSecrets,
  globalSecretKey,
  holdsOwnValue,
  isApiSecretKey,
  looksLikeCredential,
  MAX_SECRET_KEY_LENGTH,
  withAuthSecret,
  withoutSecretValues,
  withSecretPlaceholders,
} from './api-secrets';

/**
 * Builds a document holding a secret in every place one can be, each with a value it must not keep.
 * @returns Returns the document.
 */
function documentWithSecrets(): ApiDocument {
  return {
    kind: API_DOCUMENT_KIND,
    version: 2,
    id: 'doc',
    folders: [
      {
        id: 'c1',
        parentId: null,
        name: 'Shop',
        variables: [
          { id: 'v1', name: 'token', value: 'collection-secret', enabled: true, secret: true },
          { id: 'v2', name: 'host', value: 'api.test', enabled: true },
        ],
        auth: { kind: 'bearer', token: 'folder-secret', secrets: ['token'] },
      },
    ],
    requests: [
      {
        id: 'r1',
        parentId: 'c1',
        name: 'Orders',
        method: 'GET',
        url: 'https://api.test',
        params: [],
        headers: [],
        body: { kind: 'none', text: '', fields: [] },
        auth: { kind: 'basic', username: 'ann', password: 'request-secret', secrets: ['password'] },
        variables: [
          { id: 'v3', name: 'pin', value: 'variable-secret', enabled: true, secret: true },
        ],
        description: '',
      },
    ],
    environments: [
      {
        id: 'e1',
        name: 'Live',
        variables: [
          { id: 'v4', name: 'key', value: 'environment-secret', enabled: true, secret: true },
        ],
      },
    ],
    activeEnvironmentId: 'e1',
  };
}

describe('api-secrets', () => {
  describe('keys', () => {
    it('documentSecretKey_namesTheDocumentScopeOwnerAndItem', () => {
      expect(documentSecretKey('doc', 'environment', 'e1', 'v1')).toBe('doc/doc/environment/e1/v1');
    });

    it('documentSecretKey_encodesEachPart_soNoPartCanHoldTheSeparator', () => {
      const key: string = documentSecretKey('a/b c', 'folder', '', 'x/y');

      expect(key).toBe('doc/a%2Fb%20c/folder/-/x%2Fy');
      expect(isApiSecretKey(key)).toBe(true);
    });

    it('globalSecretKey_namesTheRow', () => {
      expect(globalSecretKey('row 1')).toBe('global/row%201');
    });

    it.each([
      ['a document key', documentSecretKey('d', 'auth', 'r', 'token'), true],
      ['a global key', globalSecretKey('g'), true],
      ['a path', '/Users/ann/key.pem', false],
      ['an unknown scope', 'doc/d/collection/c/v', false],
      ['a missing part', 'doc/d/auth/r', false],
      ['a space', 'global/a b', false],
      ['not text', 42, false],
      ['too long', `global/${'x'.repeat(MAX_SECRET_KEY_LENGTH)}`, false],
    ])('isApiSecretKey_%s_is%s', (_case: string, value: unknown, expected: boolean) => {
      expect(isApiSecretKey(value)).toBe(expected);
    });

    it('isApiSecretKey_answersQuickly_forALongAdversarialKey', () => {
      const adversarial: string = `doc/${'a/'.repeat(250)}`;

      const started: number = performance.now();
      isApiSecretKey(adversarial);

      expect(performance.now() - started).toBeLessThan(50);
    });
  });

  describe('auth', () => {
    it('authSecretFields_keepsOnlyTheFieldsTheSchemeAllows', () => {
      const auth: HttpAuth = {
        kind: 'basic',
        username: 'ann',
        password: '',
        secrets: ['username', 'password'],
      };

      expect(authSecretFields(auth)).toEqual(['password']);
    });

    it('withAuthSecret_marksAndUnmarksAField', () => {
      const marked: HttpAuth = withAuthSecret({ kind: 'bearer', token: 't' }, 'token', true);

      expect(marked).toEqual({ kind: 'bearer', token: 't', secrets: ['token'] });
      expect(withAuthSecret(marked, 'token', false)).toEqual({ kind: 'bearer', token: 't' });
    });

    it('withAuthSecret_leavesAFieldTheSchemeDoesNotAllow', () => {
      const auth: HttpAuth = { kind: 'basic', username: 'ann', password: '' };

      expect(withAuthSecret(auth, 'username', true)).toBe(auth);
    });

    it('fillAuthSecrets_setsOnlyTheSecretFields', () => {
      const auth: HttpAuth = {
        kind: 'basic',
        username: 'ann',
        password: '',
        secrets: ['password'],
      };

      expect(fillAuthSecrets(auth, (): string => 'pw')).toMatchObject({
        username: 'ann',
        password: 'pw',
      });
    });

    it('withSecretPlaceholders_writesEachSecretFieldAsItsPlaceholder', () => {
      const auth: HttpAuth = {
        kind: 'api-key',
        key: 'X-Key',
        value: '',
        in: 'header',
        secrets: ['value'],
      };

      expect(withSecretPlaceholders(auth)).toMatchObject({ key: 'X-Key', value: '{{api_key}}' });
    });
  });

  describe('credentials', () => {
    it.each([
      ['token', 'abc', true],
      ['client_secret', 'abc', true],
      ['password', 'abc', true],
      ['apiKey', 'abc', true],
      ['api_key', 'abc', true],
      ['base_url', 'https://api.test', false],
      ['token', '{{other}}', false],
      ['token', '  ', false],
    ])('looksLikeCredential_%s_%s_is%s', (name: string, value: string, expected: boolean) => {
      expect(looksLikeCredential(name, value)).toBe(expected);
    });

    it('holdsOwnValue_answersQuickly_forALongAdversarialValue', () => {
      const adversarial: string = `${'{{a}} '.repeat(5000)}{{`;

      const started: number = performance.now();
      holdsOwnValue(adversarial);

      expect(performance.now() - started).toBeLessThan(50);
    });
  });

  describe('withoutSecretValues', () => {
    it('withoutSecretValues_leavesNoSecretValueInTheDocument', () => {
      const text: string = JSON.stringify(withoutSecretValues(documentWithSecrets()));

      for (const secret of [
        'collection-secret',
        'folder-secret',
        'request-secret',
        'variable-secret',
        'environment-secret',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('withoutSecretValues_keepsTheFlagsAndThePlainValues', () => {
      const after: ApiDocument = withoutSecretValues(documentWithSecrets());

      expect(after.folders[0].variables).toEqual([
        { id: 'v1', name: 'token', value: '', enabled: true, secret: true },
        { id: 'v2', name: 'host', value: 'api.test', enabled: true },
      ]);
      expect(after.requests[0].auth).toEqual({
        kind: 'basic',
        username: 'ann',
        password: '',
        secrets: ['password'],
      });
    });
  });

  describe('the auth schemes the main process applies (#1668)', () => {
    it('AUTH_SECRET_FIELDS_namesEverySecretFieldOfTheNewSchemes', () => {
      expect([
        AUTH_SECRET_FIELDS['oauth2'],
        AUTH_SECRET_FIELDS['digest'],
        AUTH_SECRET_FIELDS['aws-sigv4'],
        AUTH_SECRET_FIELDS['oauth1'],
        AUTH_SECRET_FIELDS['bearer'],
        AUTH_SECRET_FIELDS['basic'],
        AUTH_SECRET_FIELDS['api-key'],
      ]).toEqual([
        ['clientSecret', 'password'],
        ['password'],
        ['secretAccessKey', 'sessionToken'],
        ['consumerSecret', 'token', 'tokenSecret'],
        ['token'],
        ['password'],
        ['value'],
      ]);
    });

    it('AUTH_SECRET_PLACEHOLDERS_namesEachInSnakeCase_andKeepsTheOldOnes', () => {
      expect([
        AUTH_SECRET_PLACEHOLDERS['clientSecret'],
        AUTH_SECRET_PLACEHOLDERS['secretAccessKey'],
        AUTH_SECRET_PLACEHOLDERS['value'],
        AUTH_SECRET_PLACEHOLDERS['token'],
      ]).toEqual(['client_secret', 'secret_access_key', 'api_key', 'token']);
    });

    it('withSecretPlaceholders_writesAPlaceholderForASecretClientSecret', () => {
      const auth: HttpAuth = withSecretPlaceholders({
        kind: 'oauth2',
        grant: 'client-credentials',
        authUrl: '',
        tokenUrl: 'https://auth.test/token',
        clientId: 'c',
        clientSecret: '',
        scope: '',
        username: '',
        password: '',
        pkce: true,
        clientAuth: 'basic',
        secrets: ['clientSecret'],
      });

      expect(auth).toMatchObject({ clientSecret: '{{client_secret}}' });
    });
  });
});
