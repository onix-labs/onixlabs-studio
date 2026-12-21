import { describe, expect, it } from 'vitest';
import type { ApiDocument, ApiFolder, ApiRequest, HttpField } from '@shared/api/api-client-types';
import { migrateApiDocument } from '@shared/api/api-document-migration';
import { readYaml } from '../import/yaml-reader';
import { sanitize, Untrusted } from '../import/untrusted';
import {
  CollectionFile,
  collectionFiles,
  CollectionReadError,
  fileNameOf,
  readCollectionFiles,
} from './collection-format';

/**
 * Makes a row.
 * @param id Its id.
 * @param name Its name.
 * @param value Its value.
 * @param extra Anything else it has.
 * @returns Returns the row.
 */
function row(id: string, name: string, value: string, extra: Partial<HttpField> = {}): HttpField {
  return { id, name, value, enabled: true, ...extra };
}

/**
 * Makes a plain GET request.
 * @param id Its id.
 * @param parentId Where it is.
 * @param name Its name.
 * @param extra Anything else it has.
 * @returns Returns the request.
 */
function request(
  id: string,
  parentId: string,
  name: string,
  extra: Partial<ApiRequest> = {},
): ApiRequest {
  return {
    id,
    parentId,
    name,
    method: 'GET',
    url: `https://example.com/${id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
    ...extra,
  };
}

/**
 * A document with something of everything a document holds.
 */
const DOCUMENT: ApiDocument = migrateApiDocument({
  kind: 'onixlabs.studio.api',
  version: 3,
  id: 'doc-1',
  folders: [
    {
      id: 'shop',
      parentId: null,
      name: 'Shop',
      headers: [row('fh1', 'X-Shop', 'yes')],
      auth: { kind: 'bearer', token: '{{token}}' },
      variables: [row('fv1', 'token', '', { secret: true }), row('fv2', 'page', '1')],
      proxy: { mode: 'custom', address: 'proxy:8080', bypass: 'localhost' },
    },
    { id: 'admin', parentId: 'shop', name: 'Admin' },
    {
      id: 'billing',
      parentId: null,
      name: 'Billing: v2/beta',
      auth: {
        kind: 'oauth2',
        grant: 'client-credentials',
        accessTokenUrl: 'https://auth.example.com/token',
        clientId: 'studio',
        clientSecret: '',
        scope: '',
        secrets: ['clientSecret'],
      } as unknown as ApiFolder['auth'],
    },
    { id: 'empty', parentId: null, name: 'Shop' },
  ],
  requests: [
    request('basket', 'shop', 'Get Basket', {
      params: [row('p1', 'page', '{{page}}'), row('p2', 'off', '1', { enabled: false })],
      headers: [row('h1', 'Accept', 'application/json')],
      description: '# Basket\n\nReturns the **basket**.\n',
      timeoutSeconds: 30,
      followRedirects: false,
      maxRedirects: 3,
      tags: ['smoke'],
    }),
    request('add', 'shop', 'Add Item', {
      method: 'POST',
      body: { kind: 'json', text: '{\n  "sku": "A1"\n}', fields: [] },
      auth: { kind: 'basic', username: 'me', password: '', secrets: ['password'] },
      variables: [row('rv1', 'sku', 'A1')],
      preRequestScript: 'studio.variables.set("x", 1);\n',
      assertions: [
        { id: 'a1', enabled: true, target: 'status', operator: 'equals', expected: '200' },
      ] as unknown as ApiRequest['assertions'],
    }),
    request('form', 'admin', 'Upload', {
      method: 'PUT',
      body: {
        kind: 'form',
        text: '',
        fields: [row('b1', 'name', 'x'), row('b2', 'hidden', 'y', { enabled: false })],
      },
      auth: { kind: 'api-key', key: 'X-Key', value: 'k', in: 'query' },
    }),
    request('same', 'admin', 'Upload', { auth: { kind: 'none' } }),
    request('gql', 'billing', 'Invoices', {
      kind: 'graphql',
      method: 'POST',
      graphql: { query: 'query { invoices { id } }', variables: '{}', operationName: '' },
    }),
    request('ws', 'billing', 'Live', { kind: 'websocket', url: 'wss://example.com/live' }),
    request('sse', 'billing', 'CON', { kind: 'sse' }),
  ],
  environments: [
    {
      id: 'dev',
      name: 'Dev',
      variables: [row('ev1', 'base', 'http://localhost'), row('ev2', 'key', '', { secret: true })],
    },
    { id: 'stage', name: 'Stage', variables: [], baseId: 'dev' },
  ],
  activeEnvironmentId: 'stage',
});

/**
 * Reads files as the main process does: each parsed and cleaned, by path.
 * @param files The files.
 * @returns Returns their values.
 */
function parsed(files: readonly CollectionFile[]): Map<string, Untrusted> {
  return new Map<string, Untrusted>(
    files.map((file: CollectionFile): [string, Untrusted] => [
      file.path,
      sanitize(readYaml(file.content)),
    ]),
  );
}

/**
 * Reads files back into a document, failing the test when they aren't one.
 * @param files The files.
 * @returns Returns the document.
 */
function readBack(files: readonly CollectionFile[]): ApiDocument {
  const read: ApiDocument | CollectionReadError = readCollectionFiles(parsed(files));
  if (typeof read === 'string') {
    throw new Error(read);
  }
  return migrateApiDocument(read);
}

/**
 * Drops the ids the reader makes up — a header's, a query row's, a form field's — so two documents
 * can be compared by what a user sees.
 * @param document The document.
 * @returns Returns the copy.
 */
function withoutRowIds(document: ApiDocument): unknown {
  const strip: (rows: readonly HttpField[]) => unknown = (rows: readonly HttpField[]): unknown =>
    rows.map((row: HttpField): unknown => ({ ...row, id: undefined }));
  return {
    ...document,
    folders: document.folders
      .map(
        (folder: ApiFolder): ApiFolder =>
          (folder.headers === undefined
            ? folder
            : { ...folder, headers: strip(folder.headers) }) as ApiFolder,
      )
      .sort((a: ApiFolder, b: ApiFolder): number => a.id.localeCompare(b.id)),
    requests: document.requests
      .map((item: ApiRequest): unknown => ({
        ...item,
        params: strip(item.params),
        headers: strip(item.headers),
        body: { ...item.body, fields: strip(item.body.fields) },
      }))
      .sort((a: unknown, b: unknown): number =>
        (a as ApiRequest).id.localeCompare((b as ApiRequest).id),
      ),
  };
}

describe('collectionFiles', () => {
  const files: readonly CollectionFile[] = collectionFiles(DOCUMENT, 'Orders');

  it('writes a file per request and per folder, beside the collection’s own', () => {
    expect(files.map((file: CollectionFile): string => file.path)).toEqual([
      'Billing- v2-beta/CON-.yml',
      'Billing- v2-beta/Invoices.yml',
      'Billing- v2-beta/Live.yml',
      'Billing- v2-beta/folder.yml',
      'Shop (2)/folder.yml',
      'Shop/Add Item.yml',
      'Shop/Admin/Upload (2).yml',
      'Shop/Admin/Upload.yml',
      'Shop/Admin/folder.yml',
      'Shop/Get Basket.yml',
      'Shop/folder.yml',
      'opencollection.yml',
    ]);
  });

  it('round-trips the files byte for byte', () => {
    const again: readonly CollectionFile[] = collectionFiles(readBack(files), 'Orders');
    expect(again).toEqual(files);
  });

  it('reads back the document it wrote, ids and all', () => {
    expect(withoutRowIds(readBack(files))).toEqual(withoutRowIds(DOCUMENT));
    const back: ApiDocument = readBack(files);
    expect(
      back.environments.map((environment): readonly string[] =>
        environment.variables.map((variable: HttpField): string => variable.id),
      ),
    ).toEqual([['ev1', 'ev2'], []]);
  });

  it('writes a request in OpenCollection’s words, with Studio’s own details beside them', () => {
    const basket: CollectionFile | undefined = files.find(
      (file: CollectionFile): boolean => file.path === 'Shop/Get Basket.yml',
    );
    expect(basket?.content).toBe(
      [
        'info:',
        '  name: Get Basket',
        '  type: http',
        '  seq: 2',
        'http:',
        '  method: GET',
        '  url: "https://example.com/basket"',
        '  params:',
        '    - name: page',
        '      value: "{{page}}"',
        '      type: query',
        '    - name: "off"',
        '      value: "1"',
        '      type: query',
        '      disabled: true',
        '  headers:',
        '    - name: Accept',
        '      value: application/json',
        '  auth: inherit',
        'settings:',
        '  timeout: 30000',
        '  followRedirects: false',
        '  maxRedirects: 3',
        'docs: |',
        '  # Basket',
        '',
        '  Returns the **basket**.',
        'extensions:',
        '  studio:',
        '    id: basket',
        '    tags:',
        '      - smoke',
        '',
      ].join('\n'),
    );
  });

  it('writes no secret’s value, only that it is one', () => {
    const root: string =
      files.find((file: CollectionFile): boolean => file.path === 'opencollection.yml')?.content ??
      '';
    expect(root).toContain('    - name: key\n          secret: true');
  });

  it('changes only the file of the request that was edited', () => {
    const edited: ApiDocument = {
      ...DOCUMENT,
      requests: DOCUMENT.requests.map((item: ApiRequest): ApiRequest =>
        item.id === 'add' ? { ...item, url: 'https://example.com/changed' } : item,
      ),
    };
    const after: readonly CollectionFile[] = collectionFiles(edited, 'Orders');
    const changed: readonly string[] = after
      .filter(
        (file: CollectionFile, index: number): boolean => file.content !== files[index].content,
      )
      .map((file: CollectionFile): string => file.path);
    expect(changed).toEqual(['Shop/Add Item.yml']);
  });

  it('writes line feeds only, and the same files for the same document', () => {
    for (const file of files) {
      expect(file.content).not.toContain('\r');
      expect(file.content.endsWith('\n')).toBe(true);
    }
    expect(collectionFiles(structuredClone(DOCUMENT), 'Orders')).toEqual(files);
  });
});

describe('collectionFiles names', () => {
  it('tells apart names a file system would take for the same file', () => {
    const files: readonly CollectionFile[] = collectionFiles(
      {
        ...DOCUMENT,
        folders: [{ id: 'c', parentId: null, name: 'C' }],
        requests: [
          request('a', 'c', 'Straße'),
          request('b', 'c', 'STRASSE'),
          request('k', 'c', 'Kelvin'),
          request('l', 'c', 'Kelvin'),
        ],
      },
      'Orders',
    );

    expect(
      files
        .map((file: CollectionFile): string => file.path)
        .filter((path) => path.startsWith('C/') && !path.endsWith('folder.yml')),
    ).toEqual(['C/Kelvin (2).yml', 'C/Kelvin.yml', 'C/STRASSE (2).yml', 'C/Straße.yml']);
  });
});

describe('readCollectionFiles', () => {
  it('ignores what studio keeps that has the wrong shape, and never unsets a field every request has', () => {
    const read: ApiDocument | CollectionReadError = readCollectionFiles(
      new Map<string, Untrusted>([
        [
          'opencollection.yml',
          { extensions: { studio: { kind: 'onixlabs.studio.api', version: 2 } } },
        ],
        [
          'Pets/a.yml',
          {
            info: { name: 'A', type: 'http', seq: 1 },
            http: { method: 'GET', url: 'https://ok.test/' },
            extensions: {
              studio: {
                id: 42,
                url: { evil: true },
                headers: 'nope',
                timeoutSeconds: 'soon',
                unset: ['name', 'url', 'tags'],
              },
            },
          },
        ],
      ]),
    );
    const request: ApiRequest = (read as ApiDocument).requests[0];

    expect(request.name).toBe('A');
    expect(request.url).toBe('https://ok.test/');
    expect(request.headers).toEqual([]);
    expect(typeof request.id).toBe('string');
    expect(request.timeoutSeconds).toBeUndefined();
  });

  it('declines a folder that isn’t one of Studio’s, or one from a newer build', () => {
    expect(
      readCollectionFiles(
        new Map<string, Untrusted>([['opencollection.yml', { opencollection: '1.0.0' }]]),
      ),
    ).toBe('not-studio');
    expect(
      readCollectionFiles(
        new Map<string, Untrusted>([
          [
            'opencollection.yml',
            { extensions: { studio: { kind: 'onixlabs.studio.api', version: 99 } } },
          ],
        ]),
      ),
    ).toBe('newer');
  });

  it('reads a request written by hand, without Studio’s details, with ids that stay put', () => {
    const files: Map<string, Untrusted> = new Map<string, Untrusted>([
      [
        'opencollection.yml',
        { extensions: { studio: { kind: 'onixlabs.studio.api', version: 2 } } },
      ],
      ['Pets/b.yml', { info: { name: 'B', seq: 2 }, http: { method: 'post', url: 'u' } }],
      ['Pets/a.yml', { info: { name: 'A', seq: 1 }, http: { url: 'v' }, docs: 'Hi' }],
    ]);
    const first: ApiDocument | CollectionReadError = readCollectionFiles(files);
    const second: ApiDocument | CollectionReadError = readCollectionFiles(files);
    expect(first).toEqual(second);
    const document: ApiDocument = first as ApiDocument;
    expect(document.folders.map((folder: ApiFolder): string => folder.name)).toEqual(['Pets']);
    expect(
      document.requests.map((item: ApiRequest): readonly string[] => [
        item.name,
        item.method,
        item.description,
      ]),
    ).toEqual([
      ['A', 'GET', 'Hi'],
      ['B', 'POST', ''],
    ]);
  });
});

describe('fileNameOf', () => {
  it('keeps letters of any script and makes everything else safe on every system', () => {
    expect(fileNameOf('Get / Basket?')).toBe('Get - Basket-');
    expect(fileNameOf('Café 日本')).toBe('Café 日本');
    expect(fileNameOf('  ..  ')).toBe('Untitled');
    expect(fileNameOf('nul')).toBe('nul-');
    expect(fileNameOf('COM¹')).toBe('COM¹-');
    expect(fileNameOf('lpt³.txt')).toBe('lpt³.txt-');
    expect(fileNameOf('con .x')).toBe('con .x-');
    expect(fileNameOf('x'.repeat(100))).toHaveLength(60);
  });

  it('trims a long run of dots and spaces quickly', () => {
    const started: number = performance.now();
    fileNameOf(`${' .'.repeat(50_000)}x${' .'.repeat(50_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
