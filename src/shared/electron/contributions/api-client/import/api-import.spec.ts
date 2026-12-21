import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpField,
} from '@shared/api/api-client-types';
import type {
  ApiImportCounts,
  ApiImportOutcome,
  ApiImportResult,
} from '@shared/api/api-import-types';
import { importFile, importText, MAX_IMPORT_BYTES } from './api-import';
import { MAX_REQUESTS } from './import-builder';

/**
 * The folder the fixtures are in: small files, hand-written in each tool's format.
 */
const FIXTURES: string = 'src/shared/electron/contributions/api-client/import/fixtures';

/**
 * Imports a fixture.
 * @param name The fixture's file name.
 * @returns Returns the result.
 */
function fixture(name: string): ApiImportResult {
  return imported(importText(readFileSync(join(FIXTURES, name), 'utf8'), name));
}

/**
 * Unwraps an import that should have succeeded.
 * @param outcome How it ended.
 * @returns Returns the result.
 */
function imported(outcome: ApiImportOutcome): ApiImportResult {
  if (outcome.kind !== 'imported') {
    throw new Error(`expected an import, got ${JSON.stringify(outcome)}`);
  }
  return outcome.result;
}

/**
 * Writes an auth briefly.
 * @param auth The auth.
 * @returns Returns `bearer {{token}}` and the like.
 */
function authOf(auth: HttpAuth): string {
  switch (auth.kind) {
    case 'none':
      return 'none';
    case 'inherit':
      return 'inherit';
    case 'bearer':
      return `bearer ${auth.token}`;
    case 'basic':
      return `basic ${auth.username}:${auth.password}`;
    case 'api-key':
      return `api-key ${auth.in} ${auth.key}=${auth.value}`;
    default:
      return auth.kind;
  }
}

/**
 * Writes rows briefly, an unticked one in brackets.
 * @param rows The rows.
 * @returns Returns `a=1 [b=2]`.
 */
function rowsOf(rows: readonly HttpField[]): string {
  return rows
    .map((row: HttpField): string =>
      row.enabled ? `${row.name}=${row.value}` : `[${row.name}=${row.value}]`,
    )
    .join(' ');
}

/**
 * Draws an import's tree: each collection, its folders (with a slash) and its requests (method,
 * address, auth), indented by depth.
 * @param result The import.
 * @returns Returns the lines.
 */
function tree(result: ApiImportResult): readonly string[] {
  const lines: string[] = [];
  const draw: (parentId: string | null, depth: number) => void = (
    parentId: string | null,
    depth: number,
  ): void => {
    const pad: string = '  '.repeat(depth);
    for (const folder of result.folders.filter(
      (candidate: ApiFolder): boolean => candidate.parentId === parentId,
    )) {
      lines.push(`${pad}${folder.name}${parentId === null ? '' : '/'}`);
      draw(folder.id, depth + 1);
    }
    if (parentId !== null) {
      for (const request of result.requests.filter(
        (candidate: ApiRequest): boolean => candidate.parentId === parentId,
      )) {
        lines.push(`${pad}${request.method} ${request.url} (${authOf(request.auth)})`);
      }
    }
  };
  draw(null, 0);
  return lines;
}

/**
 * Writes the report's notes briefly.
 * @param result The import.
 * @returns Returns `code @ where: detail` for each.
 */
function notes(result: ApiImportResult): readonly string[] {
  return result.notes.map(
    (note: ApiImportResult['notes'][number]): string =>
      `${note.code} @ ${note.where}: ${note.detail}`,
  );
}

/**
 * Writes the environments briefly.
 * @param result The import.
 * @returns Returns `name: a=1 b=2` for each.
 */
function environments(result: ApiImportResult): readonly string[] {
  return result.environments.map(
    (environment: ApiEnvironment): string =>
      `${environment.name}: ${rowsOf(environment.variables)}`,
  );
}

/**
 * Finds a request by name.
 * @param result The import.
 * @param name Its name.
 * @returns Returns the request.
 */
function request(result: ApiImportResult, name: string): ApiRequest {
  const found: ApiRequest | undefined = result.requests.find(
    (candidate: ApiRequest): boolean => candidate.name === name,
  );
  if (found === undefined) {
    throw new Error(`no request named ${name}`);
  }
  return found;
}

/**
 * What each fixture is expected to import to.
 */
interface Expected {
  /**
   * Gets the fixture's file name.
   */
  readonly file: string;

  /**
   * Gets what kind of file it is.
   */
  readonly format: ApiImportResult['format'];

  /**
   * Gets the name it is imported under.
   */
  readonly name: string;

  /**
   * Gets the counts.
   */
  readonly counts: ApiImportCounts;

  /**
   * Gets the tree, as {@link tree} draws it.
   */
  readonly tree: readonly string[];

  /**
   * Gets the environments, as {@link environments} writes them.
   */
  readonly environments: readonly string[];

  /**
   * Gets the report's notes, as {@link notes} writes them.
   */
  readonly notes: readonly string[];
}

/**
 * The spec table: each tool's fixture and the collection it imports to.
 */
const TABLE: readonly Expected[] = [
  {
    file: 'postman-collection.json',
    format: 'postman',
    name: 'Orders API',
    counts: { collections: 1, folders: 2, requests: 7, environments: 1, variables: 2 },
    tree: [
      'Orders API',
      '  Orders/',
      '    GET {{baseUrl}}/orders (bearer {{token}})',
      '    GET {{baseUrl}}/orders/42 (bearer {{token}})',
      '    POST {{baseUrl}}/orders (bearer {{token}})',
      '  Admin/',
      '    POST {{baseUrl}}/admin/invoices (api-key header X-Api-Key={{adminKey}})',
      '    POST {{baseUrl}}/admin/sign-in (none)',
      '    POST {{baseUrl}}/admin/refresh (none)',
      '  POST {{baseUrl}}/graphql (bearer {{token}})',
    ],
    environments: ['Orders API variables: baseUrl=https://api.example.com token='],
    notes: [
      'variables @ Orders API: collection',
      'script @ Orders API: prerequest',
      'examples @ Orders API / Orders / List orders: 1',
      'template @ Orders API / Orders / List orders: {{$guid}}',
      'script @ Orders API / Orders / Get order: test',
      'file @ Orders API / Admin / Upload invoice: invoice',
      'auth @ Orders API / Admin / Refresh: oauth2',
      'method @ Orders API / Trace: TRACE',
    ],
  },
  {
    file: 'postman-environment.json',
    format: 'postman-environment',
    name: 'Staging',
    counts: { collections: 0, folders: 0, requests: 0, environments: 1, variables: 3 },
    tree: [],
    environments: ['Staging: baseUrl=https://staging.example.com token= [legacy=old]'],
    notes: ['secret @ Staging: token'],
  },
  {
    file: 'insomnia.json',
    format: 'insomnia',
    name: 'Weather',
    counts: { collections: 1, folders: 1, requests: 4, environments: 2, variables: 8 },
    tree: [
      'Weather',
      '  Forecasts/',
      '    GET {{base_url}}/now (api-key query appid={{token}})',
      '    GET {{base_url}}/{{api.version}}/forecast (bearer {{token}})',
      '  POST {{base_url}}/reports (none)',
      '  POST {{base_url}}/alerts (none)',
    ],
    environments: [
      'Production: base_url=https://weather.example.com api.version=v2 token={{secret_token}} days=3',
      'Local: base_url=http://localhost:3000 api.version=v2 token=dev days=3',
    ],
    notes: [
      'cookie @ : session (weather.example.com)',
      'request-type @ Stream: grpc request',
      'variables @ Weather / Forecasts: folder',
      'script @ Weather / Forecasts / Daily forecast: pre-request',
      'template @ Weather / Forecasts / Daily forecast: {% uuid %}',
      'auth @ Weather / Alerts feed: digest',
    ],
  },
  {
    file: 'openapi.yaml',
    format: 'openapi',
    name: 'Pet Store',
    counts: { collections: 1, folders: 4, requests: 7, environments: 2, variables: 8 },
    tree: [
      'Pet Store',
      '  pets/',
      '    GET {{baseUrl}}/pets (bearer {{bearerAuth}})',
      '    POST {{baseUrl}}/pets (bearer {{bearerAuth}})',
      '    GET {{baseUrl}}/pets/7 (api-key header X-Api-Key={{apiKey}})',
      '    PUT {{baseUrl}}/pets/7 (bearer {{bearerAuth}})',
      '  owners/',
      '    POST {{baseUrl}}/owners/{{ownerId}}/photo (none)',
      '  health/',
      '    GET {{baseUrl}}/health (bearer {{oauth}})',
      '  remote/',
      '    GET {{baseUrl}}/remote (bearer {{bearerAuth}})',
    ],
    environments: [
      'Production: baseUrl=https://eu.pets.example.com/v1 bearerAuth= apiKey= oauth=',
      'http://localhost:8080/v1: baseUrl=http://localhost:8080/v1 bearerAuth= apiKey= oauth=',
    ],
    notes: [
      'cookie @ Pet Store / List pets: session',
      'file @ Pet Store / Upload a photo: photo',
      'body @ Pet Store / Health: application/octet-stream',
      'oauth @ Pet Store: oauth',
      'method @ Pet Store / Trace it: TRACE',
      'reference @ Pet Store / Remote schema: common.yaml#/components/requestBodies/Remote',
      // A response is read for its example now (#1675), and one elsewhere is never fetched.
      'reference @ Pet Store / Remote schema: https://example.com/responses.yaml#/Ok',
    ],
  },
  {
    file: 'swagger.json',
    format: 'swagger',
    name: 'Library',
    counts: { collections: 1, folders: 1, requests: 3, environments: 1, variables: 3 },
    tree: [
      'Library',
      '  books/',
      '    GET {{baseUrl}}/books (basic {{username}}:{{password}})',
      '    POST {{baseUrl}}/books (basic {{username}}:{{password}})',
      '    POST {{baseUrl}}/books/{{isbn}}/cover (basic {{username}}:{{password}})',
    ],
    environments: ['Library: baseUrl=https://library.example.com/api username= password='],
    notes: ['file @ Library / Upload a cover: image'],
  },
  {
    file: 'recording.har',
    format: 'har',
    name: 'recording',
    counts: { collections: 1, folders: 2, requests: 3, environments: 0, variables: 0 },
    tree: [
      'recording',
      '  shop.example.com/',
      '    GET https://shop.example.com/products (none)',
      '    POST https://shop.example.com/basket (none)',
      '  cdn.example.com/',
      '    PUT https://cdn.example.com/upload?token=a+b (none)',
    ],
    environments: [],
    notes: [
      'file @ recording / PUT /upload: file',
      'method @ recording / PROPFIND /files: PROPFIND',
    ],
  },
  {
    file: 'opencollection.yml',
    format: 'opencollection',
    name: 'Notes Service',
    counts: { collections: 1, folders: 1, requests: 5, environments: 2, variables: 7 },
    tree: [
      'Notes Service',
      '  Notes/',
      '    GET {{host}}/notes/n-1 (bearer {{token}})',
      '    GET {{host}}/notes (api-key header X-Api-Key={{apiKey}})',
      '  POST {{host}}/notes (api-key header X-Api-Key={{apiKey}})',
      '  POST {{host}}/attachments (none)',
      '  POST {{host}}/graphql (api-key header X-Api-Key={{apiKey}})',
    ],
    environments: [
      'Base: host=https://notes.example.com apiKey= pageSize=25',
      'Local: host=http://localhost:4000 apiKey= mode=debug pageSize=25',
    ],
    notes: [
      'secret @ Notes Service / Base: apiKey',
      'script @ Notes Service: before-request',
      'variables @ Notes Service: collection',
      'script @ Notes Service / Notes / List notes: assertions',
      'script @ Notes Service / Create note: tests',
      'examples @ Notes Service / Create note: 1',
      'file @ Notes Service / Attach file: file',
      'auth @ Notes Service / Attach file: awsv4',
      'request-type @ Notes Service / Live: websocket',
    ],
  },
];

describe('importText', () => {
  it.each(TABLE)('$file_importsToTheExpectedCollection', (expected: Expected) => {
    const result: ApiImportResult = fixture(expected.file);

    expect(result.format).toBe(expected.format);
    expect(result.name).toBe(expected.name);
    expect(result.counts).toEqual(expected.counts);
    expect(tree(result)).toEqual(expected.tree);
    expect(environments(result)).toEqual(expected.environments);
    expect(notes(result)).toEqual(expected.notes);
    expect(result.moreNotes).toBe(0);
  });

  it.each(TABLE)('$file_givesEveryThingItMakesANewIdentifier', (expected: Expected) => {
    const result: ApiImportResult = fixture(expected.file);
    const ids: readonly string[] = [
      ...result.folders.map((folder: ApiFolder): string => folder.id),
      ...result.requests.map((one: ApiRequest): string => one.id),
      ...result.environments.map((environment: ApiEnvironment): string => environment.id),
    ];

    expect(new Set<string>(ids).size).toBe(ids.length);
    for (const one of result.requests) {
      expect(result.folders.some((folder: ApiFolder): boolean => folder.id === one.parentId)).toBe(
        true,
      );
    }
  });

  describe('postman', () => {
    const result: ApiImportResult = fixture('postman-collection.json');

    it('theQuery_becomesRows_withTheDisabledOnesUnticked', () => {
      const list: ApiRequest = request(result, 'List orders');

      expect(rowsOf(list.params)).toBe('status=open limit=10 [page=2]');
      expect(rowsOf(list.headers)).toBe(
        'Accept=application/json X-Request-Id={{$guid}} [X-Debug=1]',
      );
    });

    it('aRawBody_keepsItsLanguage_andItsDescription', () => {
      const create: ApiRequest = request(result, 'Create order');

      expect(create.body).toEqual({
        kind: 'json',
        text: '{\n  "item": "book",\n  "quantity": 1\n}',
        fields: [],
      });
      expect(create.description).toBe('Places an order.');
    });

    it('formBodies_keepTheirTextFields', () => {
      expect(rowsOf(request(result, 'Upload invoice').body.fields)).toBe('orderId=42');
      expect(request(result, 'Sign in').body.kind).toBe('urlencoded');
      expect(rowsOf(request(result, 'Sign in').body.fields)).toBe('user=admin [remember=true]');
    });

    it('aGraphqlBody_becomesTheJsonAServerIsSent', () => {
      expect(JSON.parse(request(result, 'Search').body.text)).toEqual({
        query: '{ orders { id } }',
        variables: { first: 5 },
      });
    });

    it('version2_0_authObjects_andAHeaderString_read', () => {
      const v2: ApiImportResult = imported(
        importText(
          JSON.stringify({
            info: {
              name: 'Old',
              schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json',
            },
            item: [
              {
                name: 'Basic',
                request: {
                  method: 'get',
                  header: 'Accept: text/plain\nX-One: 1',
                  auth: { type: 'basic', basic: { username: 'u', password: '{{pw}}' } },
                  url: {
                    protocol: 'https',
                    host: ['api', 'example', 'com'],
                    port: '8443',
                    path: ['v1', 'items'],
                    query: [{ key: 'a', value: '1' }],
                  },
                },
                protocolProfileBehavior: {
                  followRedirects: false,
                  maxRedirects: 5,
                  strictSSL: false,
                },
              },
              { name: 'Plain', request: 'https://example.com/plain?x=%20y' },
            ],
          }),
          'old.json',
        ),
      );

      expect(tree(v2)).toEqual([
        'Old',
        '  GET https://api.example.com:8443/v1/items (basic u:{{pw}})',
        '  GET https://example.com/plain (none)',
      ]);
      expect(rowsOf(request(v2, 'Basic').headers)).toBe('Accept=text/plain X-One=1');
      expect(rowsOf(request(v2, 'Basic').params)).toBe('a=1');
      expect(request(v2, 'Basic').followRedirects).toBe(false);
      expect(request(v2, 'Basic').maxRedirects).toBe(5);
      expect(request(v2, 'Plain').params).toEqual([
        expect.objectContaining({ name: 'x', value: ' y' }),
      ]);
      expect(notes(v2)).toEqual(['setting @ Old / Basic: strictSSL']);
    });

    it('aVersion1Collection_isRefused', () => {
      expect(
        importText(
          JSON.stringify({
            info: {
              name: 'Ancient',
              schema: 'https://schema.getpostman.com/json/collection/v1.0.0/collection.json',
            },
            item: [],
          }),
          'a.json',
        ),
      ).toEqual({ kind: 'failed', code: 'unsupported-version', detail: 'Postman collection 1' });
    });

    it('theGlobals_becomeAnEnvironment', () => {
      const globals: ApiImportResult = imported(
        importText(
          JSON.stringify({
            _postman_variable_scope: 'globals',
            values: [{ key: 'x', value: 1, enabled: true }],
          }),
          'globals.json',
        ),
      );

      expect(environments(globals)).toEqual(['Globals: x=1']);
    });
  });

  describe('insomnia', () => {
    const result: ApiImportResult = fixture('insomnia.json');

    it('variablesAndRows_areConverted', () => {
      const daily: ApiRequest = request(result, 'Daily forecast');

      expect(rowsOf(daily.params)).toBe('days={{days}} [units=metric]');
      expect(rowsOf(daily.headers)).toBe("X-Trace={% uuid 'v4' %}");
    });

    it('aVendorJsonBody_keepsItsContentType', () => {
      const alerts: ApiRequest = request(result, 'Alerts feed');

      expect(alerts.body).toEqual({ kind: 'json', text: '{"data": []}', fields: [] });
      expect(rowsOf(alerts.headers)).toBe('Content-Type=application/vnd.api+json');
    });

    it('aFormBody_keepsItsRows', () => {
      expect(rowsOf(request(result, 'Report').body.fields)).toBe('city=Leeds [note=wet]');
    });

    it('aBearerWithAnotherPrefix_becomesAnAuthorizationHeader', () => {
      const custom: ApiImportResult = imported(
        importText(
          JSON.stringify({
            _type: 'export',
            __export_format: 4,
            resources: [
              { _id: 'wrk', _type: 'workspace', name: 'W' },
              {
                _id: 'fld',
                _type: 'request_group',
                parentId: 'wrk',
                name: 'Signed',
                authentication: { type: 'bearer', token: 't', prefix: 'Token' },
              },
              { _id: 'r1', _type: 'request', parentId: 'fld', name: 'Inherits', url: 'u' },
              {
                _id: 'r2',
                _type: 'request',
                parentId: 'fld',
                name: 'Cookie',
                url: 'u',
                authentication: { type: 'apikey', key: 'sid', value: 'v', addTo: 'cookie' },
              },
              {
                _id: 'r3',
                _type: 'request',
                parentId: 'wrk',
                name: 'Upload',
                method: 'PUT',
                url: 'u',
                settingFollowRedirects: 'off',
                body: { fileName: '/tmp/a.bin' },
              },
            ],
          }),
          'w.json',
        ),
      );

      expect(tree(custom)).toEqual([
        'W',
        '  Signed/',
        '    GET u (api-key header Authorization=Token t)',
        '    GET u (none)',
        '  PUT u (none)',
      ]);
      expect(request(custom, 'Upload').followRedirects).toBe(false);
      expect(notes(custom)).toEqual([
        'cookie @ W / Signed / Cookie: sid',
        'file @ W / Upload: /tmp/a.bin',
      ]);
    });

    it('anInsomnia5File_isRefusedByName', () => {
      expect(importText('type: collection.insomnia.rest/5.0\nname: x\n', 'x.yaml')).toEqual({
        kind: 'failed',
        code: 'unsupported-version',
        detail: 'Insomnia 5',
      });
    });
  });

  describe('openapi', () => {
    const result: ApiImportResult = fixture('openapi.yaml');

    it('parameters_becomeRows_tickedWhenRequired', () => {
      const list: ApiRequest = request(result, 'List pets');

      expect(rowsOf(list.params)).toBe('limit=20 [tag=cat] [tag=dog]');
      expect(rowsOf(list.headers)).toBe('X-Tenant=acme');
    });

    it('aBody_isMadeFromItsSchema_jsonPreferred_readOnlyLeftOut_andCyclesStopped', () => {
      expect(JSON.parse(request(result, 'Add a pet').body.text)).toEqual({
        name: 'Tiddles',
        born: '2024-01-01',
        tags: ['string'],
        owner: { email: 'user@example.com', pets: [] },
      });
    });

    it('aNamedExample_isFollowedThroughItsReference', () => {
      expect(JSON.parse(request(result, 'Replace a pet').body.text)).toEqual({
        name: 'Rex',
        kind: 'dog',
      });
    });

    it('aMultipartBody_keepsItsTextFields', () => {
      const upload: ApiRequest = request(result, 'Upload a photo');

      expect(upload.body.kind).toBe('form');
      expect(rowsOf(upload.body.fields)).toBe('caption=Smiling');
    });

    it('anOperationWithNoSummary_isNamedByItsOperationId_andKeepsItsDescription', () => {
      expect(request(result, 'showPet').description).toBe('Shows one pet.');
    });

    it('aReferenceChainThatGoesRound_isListed_notFollowedForEver', () => {
      const looped: ApiImportResult = imported(
        importText(
          JSON.stringify({
            openapi: '3.1.0',
            info: { title: 'Loop' },
            paths: { '/a': { $ref: '#/x' } },
            x: { $ref: '#/y' },
            y: { $ref: '#/x' },
          }),
          'loop.json',
        ),
      );

      expect(looped.requests).toEqual([]);
      expect(notes(looped)).toEqual(['reference @ Loop / /a: #/x']);
    });

    it('aVendorJsonBody_keepsItsContentType_andAPathServerIsUsed', () => {
      const vendor: ApiImportResult = imported(
        importText(
          JSON.stringify({
            openapi: '3.0.0',
            info: { title: 'V' },
            paths: {
              '/v': {
                servers: [{ url: 'https://other.example.com/' }],
                post: {
                  requestBody: {
                    content: { 'application/vnd.api+json': { example: { a: 1 } } },
                  },
                },
              },
            },
            webhooks: { newPet: {} },
          }),
          'v.json',
        ),
      );

      expect(tree(vendor)).toEqual(['V', '  v/', '    POST https://other.example.com/v (none)']);
      expect(rowsOf(vendor.requests[0].headers)).toBe('Content-Type=application/vnd.api+json');
      expect(environments(vendor)).toEqual(['V: baseUrl=']);
      expect(notes(vendor)).toEqual(['request-type @ V / newPet: webhook']);
    });

    it('anUnknownVersion_isRefused', () => {
      expect(importText('openapi: 4.0.0\ninfo: {title: x}\n', 'x.yaml')).toEqual({
        kind: 'failed',
        code: 'unsupported-version',
        detail: 'OpenAPI 4.0.0',
      });
      expect(importText('{"swagger": "1.2"}', 'x.json')).toEqual({
        kind: 'failed',
        code: 'unsupported-version',
        detail: 'Swagger 1.2',
      });
    });

    it('swagger_bodyAndFormParameters_read', () => {
      const swagger: ApiImportResult = fixture('swagger.json');

      expect(JSON.parse(request(swagger, 'Add a book').body.text)).toEqual({
        title: 'Emma',
        pages: 1,
        available: true,
      });
      expect(rowsOf(request(swagger, 'findBooks').params)).toBe('[author=Austen]');
      expect(rowsOf(request(swagger, 'Upload a cover').body.fields)).toBe('[credit=Studio]');
    });
  });

  describe('har', () => {
    const result: ApiImportResult = fixture('recording.har');

    it('aQuery_isSplitIntoRows_onlyWhenTheRowsSendTheSameBytes', () => {
      expect(rowsOf(request(result, 'GET /products').params)).toBe('q=red shoes page=2');
      expect(request(result, 'PUT /upload').params).toEqual([]);
    });

    it('pseudoAndComputedHeaders_areLeftOut', () => {
      expect(rowsOf(request(result, 'GET /products').headers)).toBe(
        'accept=application/json cookie=session=abc',
      );
      expect(rowsOf(request(result, 'POST /basket').headers)).toBe('Content-Type=application/json');
    });

    it('aBody_isTheRecordedText_underTheRecordedType', () => {
      const upload: ApiRequest = request(result, 'PUT /upload');

      expect(upload.body.kind).toBe('text');
      expect(upload.body.text).toContain('filename="photo.jpg"');
      expect(rowsOf(upload.headers)).toBe('Content-Type=multipart/form-data; boundary=x');
    });

    it('aBase64Body_andParamsWithoutText_read', () => {
      const recorded: ApiImportResult = imported(
        importText(
          JSON.stringify({
            log: {
              pages: [{ title: 'Session' }],
              entries: [
                {
                  request: {
                    method: 'POST',
                    url: 'https://a.example.com/bin',
                    postData: {
                      mimeType: 'application/octet-stream',
                      encoding: 'base64',
                      text: 'AA==',
                    },
                  },
                },
                {
                  request: {
                    method: 'POST',
                    url: 'https://a.example.com/form',
                    postData: {
                      mimeType: 'application/x-www-form-urlencoded',
                      params: [{ name: 'a', value: '1' }],
                    },
                  },
                },
              ],
            },
          }),
          'session.har',
        ),
      );

      expect(recorded.name).toBe('Session');
      expect(request(recorded, 'POST /bin').body.kind).toBe('none');
      expect(rowsOf(request(recorded, 'POST /form').body.fields)).toBe('a=1');
      expect(notes(recorded)).toEqual(['body @ Session / POST /bin: application/octet-stream']);
    });
  });

  describe('opencollection', () => {
    const result: ApiImportResult = fixture('opencollection.yml');

    it('settings_andTheSelectedBodyVariant_read', () => {
      const list: ApiRequest = request(result, 'List notes');

      expect(list.timeoutSeconds).toBe(3);
      expect(list.followRedirects).toBe(false);
      expect(list.maxRedirects).toBe(3);
      expect(rowsOf(list.params)).toBe('limit={{pageSize}} [archived=true]');
      expect(request(result, 'Create note').body.text).toBe('{"text": "Hello"}');
    });

    it('defaults_arePushedDownIntoEachRequest', () => {
      expect(rowsOf(request(result, 'Get note').headers)).toBe(
        'X-Client=studio-tests X-Area=notes',
      );
      expect(request(result, 'Get note').description).toBe('Fetches one note.');
    });

    it('aGraphqlRequest_isPostedAsJson', () => {
      expect(JSON.parse(request(result, 'Search').body.text)).toEqual({
        query: '{ notes { id } }',
        variables: { first: 2 },
      });
    });

    it('aCollectionWhoseRequestsAreInOtherFiles_saysSo', () => {
      const split: ApiImportResult = imported(
        importText('opencollection: 1.0.0\ninfo:\n  name: Split\n', 'opencollection.yml'),
      );

      expect(tree(split)).toEqual(['Split']);
      expect(notes(split)).toEqual(['separate-files @ Split: ']);
    });

    it('aSingleRequestFile_isACollectionOfOne', () => {
      const single: ApiImportResult = imported(
        importText(
          'info:\n  name: Ping\n  type: http\nhttp:\n  method: HEAD\n  url: https://example.com/ping?x=1\n',
          'ping.yml',
        ),
      );

      expect(tree(single)).toEqual(['ping', '  HEAD https://example.com/ping (none)']);
      expect(rowsOf(single.requests[0].params)).toBe('x=1');
    });
  });

  describe('untrusted input', () => {
    it('aProtoKey_pollutesNothing', () => {
      const result: ApiImportResult = imported(
        importText(
          '{"__proto__": {"polluted": true}, "info": {"name": "P", "__proto__": {"x": 1}}, "item": [{"name": "r", "request": {"url": "u", "__proto__": {"method": "DELETE"}}}]}',
          'p.json',
        ),
      );

      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
      expect(tree(result)).toEqual(['P', '  GET u (none)']);
    });

    it('anInheritedName_isNotReadAsAValue', () => {
      const result: ApiImportResult = imported(
        importText('{"info": {"name": "C"}, "item": [{"request": {"url": "u"}}]}', 'c.json'),
      );

      // `constructor` and `toString` are never read off a plain object as if the file had them.
      expect(result.requests[0].name).toBe('Untitled');
      expect(result.requests[0].method).toBe('GET');
    });

    it('aBillionLaughs_isRefused', () => {
      const lines: string[] = ['openapi: 3.0.0', 'a: &a ["x","x","x","x","x","x","x","x","x","x"]'];
      for (let level: number = 1; level < 8; level += 1) {
        const name: string = String.fromCharCode(97 + level);
        const previous: string = String.fromCharCode(96 + level);
        lines.push(`${name}: &${name} [${new Array(10).fill(`*${previous}`).join(',')}]`);
      }

      expect(importText(lines.join('\n'), 'laughs.yaml')).toMatchObject({
        kind: 'failed',
        code: 'too-complex',
      });
    });

    it('deepJson_isRefused', () => {
      expect(importText(`${'{"a":'.repeat(5000)}1${'}'.repeat(5000)}`, 'deep.json')).toMatchObject({
        kind: 'failed',
        code: 'too-complex',
      });
    });

    it.each<[string, string, string]>([
      ['not JSON or YAML', '{"a": ', 'invalid'],
      ['YAML that is not well formed', 'a: [1, 2', 'invalid'],
      ['some other JSON', '{"hello": "world"}', 'not-recognised'],
      ['a list', '[1, 2, 3]', 'not-recognised'],
      ['plain text', 'just some words', 'not-recognised'],
    ])('%s_isRefused', (_name: string, text: string, code: string) => {
      expect(importText(text, 'x')).toMatchObject({ kind: 'failed', code });
    });

    it('jsonWithAComment_isReadAsYaml', () => {
      const result: ApiImportResult = imported(
        importText('{"openapi": "3.0.0", # a comment\n "info": {"title": "C"}}', 'c.json'),
      );

      expect(result.name).toBe('C');
    });

    /**
     * Builds an OpenAPI description whose operations all name one example.
     * @param example The example's value.
     * @param operations How many operations name it.
     * @returns Returns the description as JSON.
     */
    function sharedExample(example: unknown, operations: number): string {
      const paths: Record<string, unknown> = {};
      for (let index: number = 0; index < operations; index += 1) {
        paths[`/p${index}`] = {
          post: {
            requestBody: {
              content: {
                'application/json': { examples: { big: { $ref: '#/components/examples/big' } } },
              },
            },
          },
        };
      }
      return JSON.stringify({
        openapi: '3.0.0',
        info: { title: 'Big' },
        components: { examples: { big: { value: example } } },
        paths,
      });
    }

    it('aLargeExampleNamedByManyOperations_isLeftOutOfEachBody_andSaid', () => {
      const result: ApiImportResult = imported(
        importText(sharedExample(new Array(300_000).fill(1), 200), 'big.json'),
      );

      expect(result.requests).toHaveLength(200);
      expect(result.requests.every((one: ApiRequest): boolean => one.body.text === '')).toBe(true);
      expect(notes(result)).toContain('body-too-large @ Big / POST /p0: 1');
      expect(JSON.stringify(result).length).toBeLessThan(10 * 1024 * 1024);
    });

    it('theImportsTextInAll_isBounded_andTheCutSaid', () => {
      const result: ApiImportResult = imported(
        importText(sharedExample('x'.repeat(900_000), 100), 'wide.json'),
      );

      expect(result.requests.length).toBeLessThan(100);
      expect(result.requests.length).toBeGreaterThan(60);
      expect(notes(result)).toContain('import-too-large @ : 64');
      expect(JSON.stringify(result).length).toBeLessThan(70 * 1024 * 1024);
    });

    it('aRequestHoldingTooMuchText_isLeftOut_andSaid', () => {
      const result: ApiImportResult = imported(
        importText(
          JSON.stringify({
            info: { name: 'Wide' },
            item: [
              {
                name: 'Headers',
                request: {
                  url: 'u',
                  header: new Array(3).fill({ key: 'X-Big', value: 'h'.repeat(900_000) }),
                },
              },
              { name: 'Small', request: { url: 'u' } },
            ],
          }),
          'wide.json',
        ),
      );

      expect(tree(result)).toEqual(['Wide', '  GET u (none)']);
      expect(notes(result)).toEqual(['request-too-large @ Wide / Headers: 2']);
    });

    it('yamlKeysWrittenTwice_areInTheReport', () => {
      const result: ApiImportResult = imported(
        importText('openapi: 3.0.0\ninfo:\n  title: A\n  title: B\npaths: {}\n', 'd.yaml'),
      );

      expect(result.name).toBe('B');
      expect(notes(result)).toEqual(['duplicate-key @ : title']);
    });

    it('tooManyRequests_areCut_andTheCutReported', () => {
      const entries: unknown[] = new Array(MAX_REQUESTS + 5).fill({
        request: { method: 'GET', url: 'https://a.example.com/' },
      });
      const result: ApiImportResult = imported(
        importText(JSON.stringify({ log: { entries } }), 'big.har'),
      );

      expect(result.requests).toHaveLength(MAX_REQUESTS);
      expect(notes(result)).toEqual(['limit @ : requests']);
    });

    it('anUnsupportedMethod_inEveryFormat_isLeftOutAndListed', () => {
      const result: ApiImportResult = imported(
        importText(
          'opencollection: 1.0.0\ninfo: {name: M}\nitems:\n  - info: {name: Copy, type: http}\n    http: {method: COPY, url: u}\n',
          'm.yml',
        ),
      );

      expect(result.requests).toEqual([]);
      expect(notes(result)).toEqual(['method @ M / Copy: COPY']);
    });
  });
});

describe('importFile', () => {
  let folder: string;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'api-import-'));
  });

  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('readsAFile_namingAHarAfterIt', async () => {
    const path: string = join(folder, 'capture.har');
    writeFileSync(path, readFileSync(join(FIXTURES, 'recording.har')));

    const outcome: ApiImportOutcome = await importFile(path);

    expect(imported(outcome).name).toBe('capture');
  });

  it('aFileOverTheLimit_isRefusedUnread', async () => {
    const path: string = join(folder, 'huge.json');
    writeFileSync(path, Buffer.alloc(MAX_IMPORT_BYTES + 1, 0x20));

    expect(await importFile(path)).toEqual({ kind: 'failed', code: 'too-large', detail: '20' });
  });

  it('aMissingFile_isUnreadable', async () => {
    expect(await importFile(join(folder, 'missing.json'))).toMatchObject({
      kind: 'failed',
      code: 'unreadable',
    });
  });
});

describe('OpenAPI responses as examples (#1675)', () => {
  it('keepsEachResponsesExample_theSuccessfulFirst_soAMockServerCanAnswerWithThem', () => {
    const result: ApiImportResult = imported(
      importText(
        [
          'openapi: 3.0.0',
          'info: { title: Pets, version: "1" }',
          'paths:',
          '  /pets/{id}:',
          '    get:',
          '      summary: Get a pet',
          '      responses:',
          "        '404':",
          '          description: Not found',
          '          content:',
          '            application/json:',
          '              example: { error: missing }',
          "        '200':",
          '          description: The pet',
          '          content:',
          '            application/json:',
          '              schema:',
          '                type: object',
          '                properties:',
          '                  name: { type: string, example: Rex }',
          "        '204':",
          '          description: Nothing to say',
        ].join('\n'),
        'pets.yaml',
      ),
    );

    const [request] = result.requests;
    expect(
      request.examples?.map((example) => [example.status, example.name, example.body]),
    ).toEqual([
      [200, '200 The pet', '{\n  "name": "Rex"\n}'],
      [404, '404 Not found', '{\n  "error": "missing"\n}'],
    ]);
    expect(request.examples?.[0].headers).toEqual({ 'content-type': 'application/json' });
  });
});
