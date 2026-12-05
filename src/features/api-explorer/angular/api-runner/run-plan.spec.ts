import type { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { hasAnyTag, parseTags, planRun, tagsText, type ApiRunSource } from './run-plan';
import type { ApiRunEntry, ApiRunPlan } from './run-types';
import { aRequest } from './run.testing';

/**
 * A collection with a folder inside it, and requests at both levels, written out of the tree's order
 * so the plan has to put them in it.
 */
const SOURCE: ApiRunSource = {
  folders: [
    { id: 'shop', parentId: null, name: 'Shop' },
    { id: 'orders', parentId: 'shop', name: 'Orders' },
    { id: 'other', parentId: null, name: 'Other' },
  ] satisfies ApiFolder[],
  requests: [
    aRequest({ id: 'health', parentId: 'shop', tags: ['Smoke'] }),
    aRequest({ id: 'list', parentId: 'orders', tags: ['orders'] }),
    aRequest({ id: 'stream', parentId: 'orders', kind: 'sse' }),
    aRequest({ id: 'create', parentId: 'orders', method: 'POST', tags: ['orders', 'write'] }),
    aRequest({ id: 'elsewhere', parentId: 'other' }),
  ] satisfies ApiRequest[],
};

/**
 * Lists a plan's requests by id.
 * @param plan The plan.
 * @returns Returns the ids, in order.
 */
function ids(plan: ApiRunPlan | null): readonly string[] {
  return (plan?.entries ?? []).map((entry: ApiRunEntry): string => entry.request.id);
}

describe('run-plan', () => {
  it('planRun_ofACollection_putsAFoldersRequestsBeforeItsOwn_inTheTreesOrder', () => {
    const plan: ApiRunPlan | null = planRun(SOURCE, 'shop', []);

    expect(ids(plan)).toEqual(['list', 'create', 'health']);
  });

  it('planRun_ofAFolder_namesTheFoldersBelowIt', () => {
    const plan: ApiRunPlan | null = planRun(SOURCE, 'shop', []);

    expect(plan?.entries[0].folders).toEqual(['Orders']);
  });

  it('planRun_leavesOutEventStreams_andNamesThem', () => {
    const plan: ApiRunPlan | null = planRun(SOURCE, 'orders', []);

    expect(plan?.skipped).toEqual(['stream']);
  });

  it('planRun_sendsSoap_butLeavesOutGrpc_andNamesIt', () => {
    const plan: ApiRunPlan | null = planRun(
      {
        ...SOURCE,
        requests: [
          aRequest({ id: 'soap', parentId: 'other', kind: 'soap' }),
          aRequest({ id: 'rpc', parentId: 'other', kind: 'grpc' }),
        ],
      },
      'other',
      [],
    );

    expect(ids(plan)).toEqual(['soap']);
    expect(plan?.skipped).toEqual(['rpc']);
  });

  it('planRun_withTags_keepsOnlyRequestsWithOneOfThem_ignoringCase', () => {
    const plan: ApiRunPlan | null = planRun(SOURCE, 'shop', ['SMOKE', 'write']);

    expect(ids(plan)).toEqual(['create', 'health']);
  });

  it('planRun_ofNoSuchFolder_isNull', () => {
    expect(planRun(SOURCE, 'missing', [])).toBeNull();
  });

  it('hasAnyTag_withNoTags_picksEveryRequest', () => {
    expect(hasAnyTag(aRequest({ id: 'r' }), [])).toBe(true);
  });

  it('hasAnyTag_ignoresTagsThatArentText', () => {
    const request: ApiRequest = aRequest({ id: 'r', tags: [42 as unknown as string, 'a'] });

    expect(hasAnyTag(request, ['42'])).toBe(false);
  });

  it('parseTags_splitsOnCommas_dropsBlanksAndRepeats', () => {
    expect(parseTags(' smoke, ,Orders, smoke ,orders')).toEqual(['smoke', 'Orders']);
  });

  it('tagsText_writesTagsSeparatedByCommas', () => {
    expect(tagsText(['smoke', 'orders'])).toBe('smoke, orders');
    expect(tagsText(undefined)).toBe('');
  });
});
