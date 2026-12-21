import { describe, expect, it } from 'vitest';
import type {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpField,
} from '@shared/api/api-client-types';
import { CollectionTree } from './collection-tree';
import { OpenApiExport, toOpenApi } from './openapi-export';
import { POSTMAN_SCHEMA, toPostman } from './postman-export';
import { toYaml } from './yaml-writer';

/**
 * Builds a row.
 * @param name The name.
 * @param value The value.
 * @param enabled Whether it is ticked.
 * @returns Returns the row.
 */
function row(name: string, value: string, enabled: boolean = true): HttpField {
  return { id: `${name}-${value}`, name, value, enabled };
}

/**
 * Builds a request.
 * @param values What differs from an empty GET.
 * @returns Returns the request.
 */
function request(
  values: Partial<ApiRequest> & Pick<ApiRequest, 'id' | 'parentId' | 'name'>,
): ApiRequest {
  return {
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...values,
  };
}

const COLLECTION: ApiFolder = { id: 'c', parentId: null, name: 'Orders API' };
const OTHER: ApiFolder = { id: 'o', parentId: null, name: 'Other' };
const FOLDERS: readonly ApiFolder[] = [
  COLLECTION,
  { id: 'f', parentId: 'c', name: 'Orders' },
  { id: 'g', parentId: 'f', name: 'Admin' },
  OTHER,
];
const REQUESTS: readonly ApiRequest[] = [
  request({
    id: 'r1',
    parentId: 'f',
    name: 'List orders',
    url: '{{baseUrl}}/orders?status=open',
    params: [row('limit', '10'), row('page', '2', false), row('', '')],
    headers: [row('Accept', 'application/json'), row('X-Tenant', 'acme')],
    auth: { kind: 'bearer', token: '{{token}}' },
  }),
  request({
    id: 'r2',
    parentId: 'f',
    name: 'Get order',
    url: '{{baseUrl}}/orders/{{orderId}}',
    description: 'Fetches one order.',
    auth: { kind: 'api-key', key: 'X-Api-Key', value: 'secret', in: 'header' },
  }),
  request({
    id: 'r3',
    parentId: 'g',
    name: 'Create order',
    method: 'POST',
    url: '{{baseUrl}}/orders',
    headers: [row('Content-Type', 'application/vnd.api+json')],
    body: { kind: 'json', text: '{"item": "book"}', fields: [] },
    auth: { kind: 'basic', username: 'u', password: 'hunter2' },
    followRedirects: false,
    maxRedirects: 3,
  }),
  request({
    id: 'r4',
    parentId: 'c',
    name: 'Upload',
    method: 'PUT',
    url: 'https://files.example.com/upload',
    body: { kind: 'form', text: '', fields: [row('caption', 'hi'), row('__proto__', 'x')] },
  }),
  request({
    id: 'r5',
    parentId: 'c',
    name: 'List orders again',
    url: '{{baseUrl}}/orders',
  }),
  request({ id: 'r6', parentId: 'o', name: 'Elsewhere', url: 'https://other.example.com/' }),
];
const ENVIRONMENT: ApiEnvironment = {
  id: 'e',
  name: 'Live',
  variables: [row('baseUrl', 'https://api.example.com/v1/'), row('token', 'secret-token')],
};

/**
 * The collection exported in the specs.
 * @param environment The environment, or null.
 * @returns Returns the collection.
 */
function tree(environment: ApiEnvironment | null = ENVIRONMENT): CollectionTree {
  return { collection: COLLECTION, folders: FOLDERS, requests: REQUESTS, environment };
}

describe('toOpenApi', () => {
  const exported: OpenApiExport = toOpenApi(tree());
  const paths: Record<string, Record<string, Record<string, unknown>>> = exported.document[
    'paths'
  ] as Record<string, Record<string, Record<string, unknown>>>;

  it('writesA31Description_withTheCollectionsNameAndItsServers', () => {
    expect(exported.document['openapi']).toBe('3.1.0');
    expect(exported.document['info']).toEqual({ title: 'Orders API', version: '1.0.0' });
    expect(exported.document['servers']).toEqual([
      { url: 'https://api.example.com/v1' },
      { url: 'https://files.example.com' },
    ]);
    // In the tree's order, a folder's folders before its requests.
    expect(exported.document['tags']).toEqual([{ name: 'Orders / Admin' }, { name: 'Orders' }]);
  });

  it('eachRequest_isAnOperation_onlyFromThisCollection', () => {
    expect(Object.keys(paths)).toEqual(['/orders', '/orders/{orderId}', '/upload']);
    expect(Object.keys(paths['/orders'])).toEqual(['post', 'get']);
    expect(JSON.stringify(exported.document)).not.toContain('Elsewhere');
  });

  it('queryHeaderAndPathParameters_areWritten_withoutTheOnesOpenApiDescribesOtherwise', () => {
    const list: Record<string, unknown> = paths['/orders']['get'];

    expect(list['tags']).toEqual(['Orders']);
    expect(list['operationId']).toBe('listOrders');
    expect(list['parameters']).toEqual([
      { name: 'status', in: 'query', required: true, schema: { type: 'string' }, example: 'open' },
      { name: 'limit', in: 'query', required: true, schema: { type: 'string' }, example: '10' },
      { name: 'page', in: 'query', required: false, schema: { type: 'string' }, example: '2' },
      {
        name: 'X-Tenant',
        in: 'header',
        required: true,
        schema: { type: 'string' },
        example: 'acme',
      },
    ]);
    expect(paths['/orders/{orderId}']['get']['parameters']).toEqual([
      { name: 'orderId', in: 'path', required: true, schema: { type: 'string' } },
    ]);
    expect(paths['/orders/{orderId}']['get']['description']).toBe('Fetches one order.');
  });

  it('theAuth_isASecurityScheme_andNoSecretIsWritten', () => {
    expect(exported.document['components']).toEqual({
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' },
        'apiKey_X-Api-Key': { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
        basicAuth: { type: 'http', scheme: 'basic' },
      },
    });
    expect(paths['/orders']['get']['security']).toEqual([{ bearerAuth: [] }]);
    expect(paths['/upload']['put']['security']).toEqual([]);
    const text: string = JSON.stringify(exported.document);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('secret');
  });

  it('bodies_areRequestBodies_underTheirContentType', () => {
    expect(paths['/orders']['post']['requestBody']).toEqual({
      content: { 'application/vnd.api+json': { example: { item: 'book' } } },
    });
    expect(paths['/upload']['put']['requestBody']).toEqual({
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            properties: JSON.parse(
              '{"caption": {"type": "string", "example": "hi"}, "__proto__": {"type": "string", "example": "x"}}',
            ) as unknown,
          },
        },
      },
    });
    expect(({} as Record<string, unknown>)['example']).toBeUndefined();
  });

  it('aRequestToAnotherServer_namesIt', () => {
    expect(paths['/upload']['put']['servers']).toEqual([{ url: 'https://files.example.com' }]);
  });

  it('aSecondRequestWithTheSameMethodAndPath_isReported', () => {
    expect(exported.skipped).toEqual(['List orders again']);
  });

  it('withoutAnEnvironment_aLeadingVariable_isAServerVariable', () => {
    const bare: OpenApiExport = toOpenApi(tree(null));

    expect((bare.document['servers'] as unknown[])[0]).toEqual({
      url: '{baseUrl}',
      variables: { baseUrl: { default: '' } },
    });
  });

  it('aRelativeAddress_goesToTheServerRoot', () => {
    const relative: OpenApiExport = toOpenApi({
      collection: COLLECTION,
      folders: [COLLECTION],
      requests: [request({ id: 'x', parentId: 'c', name: '!!', url: 'health?full=1#top' })],
      environment: null,
    });

    expect(relative.document['servers']).toEqual([{ url: '/' }]);
    expect(Object.keys(relative.document['paths'] as object)).toEqual(['/health']);
    expect(
      (relative.document['paths'] as Record<string, Record<string, Record<string, unknown>>>)[
        '/health'
      ]['get']['operationId'],
    ).toBe('operation');
  });
});

describe('toPostman', () => {
  const collection: Record<string, unknown> = toPostman(tree(), 'id-1') as Record<string, unknown>;
  const items: readonly Record<string, unknown>[] = collection['item'] as Record<string, unknown>[];

  it('writesA21Collection_foldersFirst', () => {
    expect(collection['info']).toEqual({
      _postman_id: 'id-1',
      name: 'Orders API',
      schema: POSTMAN_SCHEMA,
    });
    expect(items.map((item: Record<string, unknown>): unknown => item['name'])).toEqual([
      'Orders',
      'Upload',
      'List orders again',
    ]);
    const orders: readonly Record<string, unknown>[] = items[0]['item'] as Record<
      string,
      unknown
    >[];
    expect(orders.map((item: Record<string, unknown>): unknown => item['name'])).toEqual([
      'Admin',
      'List orders',
      'Get order',
    ]);
  });

  it('aRequest_keepsItsRowsAuthAndAddress_andTheEnvironmentIsNotWritten', () => {
    const list: Record<string, unknown> = (items[0]['item'] as Record<string, unknown>[])[1];

    expect(list['request']).toEqual({
      method: 'GET',
      header: [
        { key: 'Accept', value: 'application/json' },
        { key: 'X-Tenant', value: 'acme' },
      ],
      url: {
        raw: '{{baseUrl}}/orders?status=open&limit=10',
        host: ['{{baseUrl}}'],
        path: ['orders'],
        query: [
          { key: 'limit', value: '10' },
          { key: 'page', value: '2', disabled: true },
        ],
      },
      auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
    });
    expect(JSON.stringify(collection)).not.toContain('secret-token');
  });

  it('bodiesAuthAndSettings_areWritten', () => {
    const admin: Record<string, unknown> = (items[0]['item'] as Record<string, unknown>[])[0];
    const create: Record<string, unknown> = (admin['item'] as Record<string, unknown>[])[0];
    const upload: Record<string, unknown> = items[1];

    expect(create['protocolProfileBehavior']).toEqual({ followRedirects: false, maxRedirects: 3 });
    expect((create['request'] as Record<string, unknown>)['body']).toEqual({
      mode: 'raw',
      raw: '{"item": "book"}',
      options: { raw: { language: 'json' } },
    });
    expect((create['request'] as Record<string, unknown>)['auth']).toEqual({
      type: 'basic',
      basic: [
        { key: 'username', value: 'u', type: 'string' },
        { key: 'password', value: 'hunter2', type: 'string' },
      ],
    });
    expect((upload['request'] as Record<string, unknown>)['url']).toEqual({
      raw: 'https://files.example.com/upload',
      protocol: 'https',
      host: ['files', 'example', 'com'],
      path: ['upload'],
    });
    expect(
      ((upload['request'] as Record<string, unknown>)['body'] as Record<string, unknown>)['mode'],
    ).toBe('formdata');
  });

  it('urlencodedAndApiKey_areWritten', () => {
    const written: Record<string, unknown> = toPostman(
      {
        collection: COLLECTION,
        folders: [COLLECTION],
        requests: [
          request({
            id: 'x',
            parentId: 'c',
            name: 'Sign in',
            method: 'POST',
            url: 'u',
            body: { kind: 'urlencoded', text: '', fields: [row('a', '1', false)] },
            auth: { kind: 'api-key', key: 'k', value: 'v', in: 'query' },
          }),
        ],
        environment: null,
      },
      'id',
    ) as Record<string, unknown>;
    const only: Record<string, unknown> = (written['item'] as Record<string, unknown>[])[0][
      'request'
    ] as Record<string, unknown>;

    expect(only['body']).toEqual({
      mode: 'urlencoded',
      urlencoded: [{ key: 'a', value: '1', disabled: true }],
    });
    expect(only['auth']).toEqual({
      type: 'apikey',
      apikey: [
        { key: 'key', value: 'k', type: 'string' },
        { key: 'value', value: 'v', type: 'string' },
        { key: 'in', value: 'query', type: 'string' },
      ],
    });
  });

  it.each([
    [
      'OAuth 2.0',
      {
        kind: 'oauth2',
        grant: 'authorization-code',
        authUrl: 'https://auth.test/authorize',
        tokenUrl: 'https://auth.test/token',
        clientId: 'client',
        clientSecret: 'written-secret',
        scope: 'read',
        username: '',
        password: '',
        pkce: true,
        clientAuth: 'basic',
      },
      'oauth2',
    ],
    ['Digest', { kind: 'digest', username: 'ann', password: 'written-secret' }, 'digest'],
    [
      'AWS Signature',
      {
        kind: 'aws-sigv4',
        accessKeyId: 'AKID',
        secretAccessKey: 'written-secret',
        sessionToken: '{{session}}',
        region: 'eu-west-2',
        service: 's3',
        unsignedPayload: false,
      },
      'awsv4',
    ],
    [
      'OAuth 1.0a',
      {
        kind: 'oauth1',
        signatureMethod: 'HMAC-SHA1',
        consumerKey: 'key',
        consumerSecret: 'written-secret',
        token: 'written-secret',
        tokenSecret: '{{tokenSecret}}',
        realm: '',
      },
      'oauth1',
    ],
  ])('signedAuth_%s_isWritten_leavingOutASecretWrittenIntoIt (#1668)', (_case, auth, type) => {
    const written: Record<string, unknown> = toPostman(
      {
        collection: COLLECTION,
        folders: [COLLECTION],
        requests: [
          request({ id: 'x', parentId: 'c', name: 'Signed', url: 'u', auth: auth as never }),
        ],
        environment: null,
      },
      'id',
    ) as Record<string, unknown>;
    const only: Record<string, unknown> = (written['item'] as Record<string, unknown>[])[0][
      'request'
    ] as Record<string, unknown>;

    const text: string = JSON.stringify(only['auth']);
    expect((only['auth'] as Record<string, unknown>)['type']).toBe(type);
    expect(text).not.toContain('written-secret');
  });

  it('signedAuth_aSecretWrittenAsAVariable_isKept (#1668)', () => {
    const written: Record<string, unknown> = toPostman(
      {
        collection: COLLECTION,
        folders: [COLLECTION],
        requests: [
          request({
            id: 'x',
            parentId: 'c',
            name: 'Signed',
            url: 'u',
            auth: { kind: 'digest', username: 'ann', password: '{{password}}' },
          }),
        ],
        environment: null,
      },
      'id',
    ) as Record<string, unknown>;
    const only: Record<string, unknown> = (written['item'] as Record<string, unknown>[])[0][
      'request'
    ] as Record<string, unknown>;

    expect(JSON.stringify(only['auth'])).toContain('{{password}}');
  });

  it('signedAuth_oauth2WithPkce_isPostmansPkceGrant (#1668)', () => {
    const written: Record<string, unknown> = toPostman(
      {
        collection: COLLECTION,
        folders: [COLLECTION],
        requests: [
          request({
            id: 'x',
            parentId: 'c',
            name: 'Signed',
            url: 'u',
            auth: {
              kind: 'oauth2',
              grant: 'authorization-code',
              authUrl: 'a',
              tokenUrl: 't',
              clientId: 'c',
              clientSecret: '',
              scope: '',
              username: '',
              password: '',
              pkce: true,
              clientAuth: 'body',
            },
          }),
        ],
        environment: null,
      },
      'id',
    ) as Record<string, unknown>;
    const only: Record<string, unknown> = (written['item'] as Record<string, unknown>[])[0][
      'request'
    ] as Record<string, unknown>;

    expect(JSON.stringify(only['auth'])).toContain(
      '{"key":"grant_type","value":"authorization_code_with_pkce","type":"string"}',
    );
  });
});

describe('toOpenApi, auth the main process applies (#1668)', () => {
  it('oauth2_isAnOAuth2SchemeWithItsFlow_andNoClient', () => {
    const exported: OpenApiExport = toOpenApi({
      collection: COLLECTION,
      folders: [COLLECTION],
      requests: [
        request({
          id: 'x',
          parentId: 'c',
          name: 'List',
          url: 'https://api.test/list',
          auth: {
            kind: 'oauth2',
            grant: 'client-credentials',
            authUrl: '',
            tokenUrl: 'https://auth.test/token',
            clientId: 'the-client',
            clientSecret: 'the-secret',
            scope: 'read write',
            username: '',
            password: '',
            pkce: true,
            clientAuth: 'basic',
          },
        }),
      ],
      environment: null,
    });

    expect(
      (exported.document['components'] as Record<string, Record<string, unknown>>)[
        'securitySchemes'
      ],
    ).toEqual({
      oauth2: {
        type: 'oauth2',
        flows: {
          clientCredentials: {
            tokenUrl: 'https://auth.test/token',
            scopes: { read: '', write: '' },
          },
        },
      },
    });
    expect(JSON.stringify(exported.document)).not.toMatch(/the-client|the-secret/);
  });

  it('digest_isAnHttpDigestScheme', () => {
    const exported: OpenApiExport = toOpenApi({
      collection: COLLECTION,
      folders: [COLLECTION],
      requests: [
        request({
          id: 'x',
          parentId: 'c',
          name: 'List',
          url: 'https://api.test/list',
          auth: { kind: 'digest', username: 'u', password: 'p' },
        }),
      ],
      environment: null,
    });

    expect(JSON.stringify(exported.document['components'])).toContain(
      '"digestAuth":{"type":"http","scheme":"digest"}',
    );
  });
});

describe('toYaml', () => {
  it.each<[string, unknown, string]>([
    ['a bare string', 'hello', 'hello\n'],
    ['a string that reads as a boolean', 'yes', '"yes"\n'],
    ['a string that reads as a number', '1.0', '"1.0"\n'],
    ['a string with a colon', 'a: b', '"a: b"\n'],
    ['a multi-line string', 'a\nb', '"a\\nb"\n'],
    ['null', null, 'null\n'],
    ['a number', 3, '3\n'],
    ['infinity', Infinity, 'null\n'],
    ['an empty object', {}, '{}\n'],
  ])('%s', (_name: string, value: unknown, expected: string) => {
    expect(toYaml(value)).toBe(expected);
  });

  it('nestsMappingsAndLists', () => {
    expect(
      toYaml({
        openapi: '3.1.0',
        paths: {
          '/pets/{id}': { get: { tags: ['a', 'b'], parameters: [{ name: 'id', in: 'path' }] } },
        },
        empty: [],
        flag: true,
        skipped: undefined,
        list: [[1, 2], {}],
      }),
    ).toBe(
      [
        'openapi: "3.1.0"',
        'paths:',
        '  /pets/{id}:',
        '    get:',
        '      tags:',
        '        - a',
        '        - b',
        '      parameters:',
        '        - name: id',
        '          in: path',
        'empty: []',
        'flag: true',
        'list:',
        '  - - 1',
        '    - 2',
        '  - {}',
        '',
      ].join('\n'),
    );
  });
});

describe('exports of inherited auth and collection variables (#1667)', () => {
  const inheriting: CollectionTree = {
    collection: {
      ...COLLECTION,
      auth: { kind: 'bearer', token: '{{token}}' },
      variables: [row('region', 'eu')],
    },
    folders: [
      { ...COLLECTION, auth: { kind: 'bearer', token: '{{token}}' } },
      {
        id: 'f',
        parentId: 'c',
        name: 'Orders',
        auth: { kind: 'basic', username: 'u', password: '{{pw}}' },
      },
    ],
    requests: [
      request({
        id: 'x',
        parentId: 'f',
        name: 'From the folder',
        url: 'https://api.example.com/x',
        auth: { kind: 'inherit' },
      }),
      request({
        id: 'y',
        parentId: 'c',
        name: 'From the collection',
        url: 'https://api.example.com/y',
        auth: { kind: 'inherit' },
      }),
    ],
    environment: null,
  };

  it('toOpenApi_givesARequestThatInherits_theSchemeItIsSentWith', () => {
    const schemes: Record<string, unknown> = (
      toOpenApi(inheriting).document['components'] as Record<string, Record<string, unknown>>
    )['securitySchemes'];

    expect(Object.keys(schemes).sort()).toEqual(['basicAuth', 'bearerAuth']);
  });

  it('toPostman_writesAuthWhereItIsSet_andLeavesItOffARequestThatInherits', () => {
    const written: Record<string, unknown> = toPostman(inheriting, 'id-2') as Record<
      string,
      unknown
    >;
    const text: string = JSON.stringify(written);

    expect(written['auth']).toMatchObject({ type: 'bearer' });
    expect(written['variable']).toEqual([{ key: 'region', value: 'eu' }]);
    const folder: Record<string, unknown> = (written['item'] as Record<string, unknown>[])[0];
    expect(folder['auth']).toMatchObject({ type: 'basic' });
    expect(text).not.toContain('"inherit"');
    expect(
      ((folder['item'] as Record<string, unknown>[])[0]['request'] as Record<string, unknown>)[
        'auth'
      ],
    ).toBeUndefined();
  });
});

describe('toOpenApi credentials', () => {
  it('credentialValues_areNotWritten_butTheirNamesAndVariablesAre', () => {
    const exported: OpenApiExport = toOpenApi({
      collection: COLLECTION,
      folders: [COLLECTION],
      requests: [
        request({
          id: 'x',
          parentId: 'c',
          name: 'Recorded',
          url: '{{host}}/cart?api_key=live-key&page=2&author=Austen',
          params: [row('access_token', '{{token}}')],
          headers: [
            row('Cookie', 'session=abc'),
            row('Proxy-Authorization', 'Basic cHJveHk='),
            row('X-Api-Key', 'k-123'),
            row('X-Custom-Key', 'custom-secret'),
            row('X-Tenant', 'acme'),
          ],
          auth: { kind: 'api-key', key: 'X-Custom-Key', value: 'custom-secret', in: 'header' },
        }),
      ],
      environment: { id: 'e', name: 'Live', variables: [row('host', 'not-an-address-secret')] },
    });
    const text: string = JSON.stringify(exported.document);
    const parameters: readonly Record<string, unknown>[] = (
      exported.document['paths'] as Record<string, Record<string, Record<string, unknown>>>
    )['/cart']['get']['parameters'] as Record<string, unknown>[];

    for (const secret of ['live-key', 'session=abc', 'cHJveHk=', 'k-123', 'custom-secret']) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain('not-an-address-secret');
    expect(
      parameters.map((parameter: Record<string, unknown>): string =>
        'example' in parameter
          ? `${String(parameter['name'])}=${String(parameter['example'])}`
          : String(parameter['name']),
      ),
    ).toEqual([
      'api_key',
      'page=2',
      'author=Austen',
      'access_token={{token}}',
      'Cookie',
      'Proxy-Authorization',
      'X-Api-Key',
      'X-Custom-Key',
      'X-Tenant=acme',
    ]);
    expect((exported.document['servers'] as unknown[])[0]).toEqual({
      url: '{host}',
      variables: { host: { default: '' } },
    });
  });
});
