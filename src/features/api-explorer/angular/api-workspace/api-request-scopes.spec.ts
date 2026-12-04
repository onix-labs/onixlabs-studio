import { describe, expect, it } from 'vitest';
import type { ApiFolder, ApiRequest, HttpField } from '@shared/api/api-client-types';
import type { ApiVariableLayer } from '@shared/api/api-variables';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import {
  authTexts,
  blankAuth,
  effectiveAuth,
  effectiveHeaders,
  scopeVariables,
  signingOf,
  upsertField,
  variableLayers,
} from './api-request-scopes';

/**
 * Builds a row.
 * @param name Its name.
 * @param value Its value.
 * @param enabled Whether it is in use.
 * @returns Returns the row.
 */
function field(name: string, value: string, enabled: boolean = true): HttpField {
  return { id: `${name}-${value}`, name, value, enabled };
}

/**
 * Builds a request.
 * @param values The fields to set.
 * @returns Returns the request.
 */
function request(values: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id: 'r1',
    parentId: 'f2',
    name: 'Refund',
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
    ...values,
  };
}

/**
 * The folders from a collection down to a folder two deep.
 */
const PATH: readonly ApiFolder[] = [
  { id: 'c1', parentId: null, name: 'Shop', variables: [field('v', 'collection')] },
  { id: 'f1', parentId: 'c1', name: 'Orders', variables: [field('v', 'outer')] },
  { id: 'f2', parentId: 'f1', name: 'Refunds', variables: [field('v', 'inner')] },
];

describe('api-request-scopes', () => {
  it('variableLayers_walksRuntimeRequestFoldersNearestFirstEnvironmentsCollectionGlobals', () => {
    const layers: readonly ApiVariableLayer[] = variableLayers({
      request: request({ variables: [field('v', 'request')] }),
      path: PATH,
      environments: [
        { id: 'e1', name: 'Dev', variables: [field('v', 'dev')], baseId: 'e2' },
        { id: 'e2', name: 'Base', variables: [field('v', 'base')] },
      ],
      runtime: new Map<string, string>([['v', 'runtime']]),
      globals: [field('v', 'global')],
    });

    expect(
      layers.map((layer: ApiVariableLayer): string => `${layer.scope}:${layer.label}`),
    ).toEqual([
      'runtime:Runtime',
      'request:Refund',
      'folder:Shop / Orders / Refunds',
      'folder:Shop / Orders',
      'environment:Dev',
      'environment:Base',
      'collection:Shop',
      'global:Globals',
    ]);
    expect(
      layers.map((layer: ApiVariableLayer): string => layer.variables[0]?.value ?? ''),
    ).toEqual(['runtime', 'request', 'inner', 'outer', 'dev', 'base', 'collection', 'global']);
  });

  it('variableLayers_withNoRequest_hasNoRequestFolderOrCollectionScope', () => {
    const layers: readonly ApiVariableLayer[] = variableLayers({
      path: [],
      environments: [],
      runtime: new Map<string, string>(),
      globals: [],
    });

    expect(layers.map((layer: ApiVariableLayer): string => layer.scope)).toEqual([
      'runtime',
      'global',
    ]);
  });

  it('scopeVariables_leavesOutDisabledAndUnnamedRows', () => {
    expect(
      scopeVariables([field('a', '1'), field('b', '2', false), field(' ', '3'), field(' c ', '4')]),
    ).toEqual([
      { name: 'a', value: '1' },
      { name: 'c', value: '4' },
    ]);
  });

  it.each([
    { name: 'its own', own: { kind: 'none' as const }, from: null, kind: 'none' },
    {
      name: 'the nearest folder that sets one',
      own: { kind: 'inherit' as const },
      from: 'f1',
      kind: 'basic',
    },
  ])('effectiveAuth_takes_$name', ({ own, from, kind }) => {
    const path: readonly ApiFolder[] = [
      { ...PATH[0], auth: { kind: 'bearer', token: 't' } },
      { ...PATH[1], auth: { kind: 'basic', username: 'u', password: 'p' } },
      { ...PATH[2], auth: { kind: 'inherit' } },
    ];

    const found: ReturnType<typeof effectiveAuth> = effectiveAuth(request({ auth: own }), path);

    expect(found.auth.kind).toBe(kind);
    expect(found.from?.id ?? null).toBe(from);
  });

  it('effectiveAuth_inheritingFromNothing_isNone', () => {
    expect(effectiveAuth(request(), PATH)).toEqual({ auth: { kind: 'none' }, from: null });
  });

  it('effectiveHeaders_collectionThenFoldersThenRequest_theLaterWinningWhateverTheCase', () => {
    const path: readonly ApiFolder[] = [
      { ...PATH[0], headers: [field('X-Tenant', 'shop'), field('Accept', 'text/plain')] },
      { ...PATH[1], headers: [field('x-tenant', 'orders'), field('X-Off', 'no', false)] },
    ];

    const headers: readonly HttpField[] = effectiveHeaders(
      request({ headers: [field('ACCEPT', 'application/json')] }),
      path,
    );

    expect(headers.map((header: HttpField): string => `${header.name}: ${header.value}`)).toEqual([
      'x-tenant: orders',
      'ACCEPT: application/json',
    ]);
  });

  it.each([
    'inherit',
    'none',
    'bearer',
    'basic',
    'api-key',
    'oauth2',
    'digest',
    'aws-sigv4',
    'oauth1',
    'nonsense',
  ])('blankAuth_%s_isThatSchemesEmptyForm', (kind: string) => {
    expect(blankAuth(kind).kind).toBe(kind === 'nonsense' ? 'none' : kind);
  });

  it('blankAuth_oauth2_startsWithTheBrowserSignInAndPkce', () => {
    expect(blankAuth('oauth2')).toMatchObject({ grant: 'authorization-code', pkce: true });
  });

  it('authTexts_givesTheFieldsThatCanHoldReferences', () => {
    expect(authTexts({ kind: 'basic', username: 'u', password: 'p' })).toEqual(['u', 'p']);
    expect(authTexts({ kind: 'api-key', key: 'k', value: 'v', in: 'query' })).toEqual(['k', 'v']);
    expect(authTexts({ kind: 'bearer', token: 't' })).toEqual(['t']);
    expect(authTexts({ kind: 'inherit' })).toEqual([]);
    expect(authTexts({ kind: 'digest', username: 'u', password: 'p' })).toEqual(['u', 'p']);
  });

  it('signingOf_aHeaderScheme_isNone', () => {
    expect(signingOf({ kind: 'bearer', token: 't' }, (text: string): string => text, 'o')).toBe(
      undefined,
    );
  });

  it('signingOf_oauth1_substitutesEveryTextAndKeepsTheChoices', () => {
    const signing: ResolvedSigning | undefined = signingOf(
      {
        kind: 'oauth1',
        signatureMethod: 'PLAINTEXT',
        consumerKey: '{{k}}',
        consumerSecret: '{{s}}',
        token: '',
        tokenSecret: '',
        realm: '',
      },
      (text: string): string => text.replace(/[{}]/g, ''),
      'owner',
    );

    expect(signing).toEqual({
      kind: 'oauth1',
      signatureMethod: 'PLAINTEXT',
      consumerKey: 'k',
      consumerSecret: 's',
      token: '',
      tokenSecret: '',
      realm: '',
    });
  });

  it('signingOf_oauth2_isOwned_andNeverGetsATokenOfItsOwnAccord', () => {
    const signing: ResolvedSigning | undefined = signingOf(
      blankAuth('oauth2'),
      (text: string): string => text,
      'doc#shop',
    );

    expect(signing).toMatchObject({ kind: 'oauth2', owner: 'doc#shop', acquire: false });
  });

  it('upsertField_changesTheFirstOfThatName_orAddsOne', () => {
    const fields: readonly HttpField[] = [field('a', '1', false)];

    expect(upsertField(fields, 'a', '2', (): string => 'new')).toEqual([
      { id: 'a-1', name: 'a', value: '2', enabled: true },
    ]);
    expect(upsertField(fields, 'b', '3', (): string => 'new')).toEqual([
      ...fields,
      { id: 'new', name: 'b', value: '3', enabled: true },
    ]);
  });
});
