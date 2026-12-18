import { describe, expect, it } from 'vitest';
import type { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { CollectionTree } from './collection-tree';
import { escapeHtml, toHtmlDocs } from './html-docs';

/**
 * Makes a request.
 * @param id Its id.
 * @param parentId Where it is.
 * @param extra Anything else it has.
 * @returns Returns the request.
 */
function request(id: string, parentId: string, extra: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id,
    parentId,
    name: id,
    method: 'GET',
    url: `https://example.test/${id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: '',
    ...extra,
  };
}

/**
 * A collection with a folder, three requests, docs, rows and an example.
 */
const SHOP: ApiFolder = { id: 'shop', parentId: null, name: 'Shop <API>' };

/**
 * The tree the page is made from.
 */
const TREE: CollectionTree = {
  collection: SHOP,
  folders: [SHOP, { id: 'admin', parentId: 'shop', name: 'Admin' }],
  requests: [
    request('basket', 'shop', {
      name: 'Get basket',
      description:
        '# Basket\n\nReturns the **basket**.\n\n<script>alert(1)</script>\n\n```json\n{"a": "<b>"}\n```\n',
      params: [
        { id: 'p', name: 'page', value: '{{page}}', enabled: true },
        { id: 'q', name: 'off', value: '1', enabled: false },
      ],
      headers: [{ id: 'h', name: 'Accept', value: 'application/json', enabled: true }],
      auth: { kind: 'basic', username: 'me', password: 'hunter2' },
      examples: [
        {
          id: 'x',
          name: 'Full',
          savedAt: 0,
          status: 200,
          statusText: 'OK',
          headers: {},
          body: '{"items": []}',
        },
      ],
    }),
    request('add', 'shop', {
      name: 'Add item',
      method: 'POST',
      body: { kind: 'json', text: '{"sku": "A1"}', fields: [] },
    }),
    request('users', 'admin', { name: 'List users' }),
    request('elsewhere', 'other', { name: 'Not in this collection' }),
  ],
  environment: null,
};

describe('toHtmlDocs', () => {
  const page: string = toHtmlDocs(TREE);

  it('lists every request of the collection, folders and all, and nothing outside it', () => {
    expect(page).toContain('<title>Shop &lt;API&gt;</title>');
    expect(page).toContain('<p class="muted">3 requests. Values of headers');
    expect(page).toContain('<li>Admin<ul><li><a href="#request-1">List users</a></li></ul></li>');
    expect(page).toContain('<a href="#request-2">Get basket</a>');
    expect(page).not.toContain('Not in this collection');
    expect(page).toContain('<div class="path">Admin</div>');
  });

  it('renders the docs as markdown, without anything that runs', () => {
    expect(page).toContain('<h1>Basket</h1>');
    expect(page).toContain('<strong>basket</strong>');
    expect(page).not.toContain('<script>');
    expect(page).toContain(
      '<pre><code class="language-json">{&quot;a&quot;: &quot;&lt;b&gt;&quot;}',
    );
    expect(page).toContain(`default-src 'none'`);
  });

  it('shows the rows that are on, the body, and of an auth its scheme alone', () => {
    expect(page).toContain('<code>page</code></td><td><code>{{page}}</code>');
    expect(page).not.toContain('<code>off</code>');
    expect(page).toContain('<h3>Auth</h3><p>Basic</p>');
    expect(page).not.toContain('hunter2');
    expect(page).toContain('{&quot;sku&quot;: &quot;A1&quot;}');
    expect(page).toContain('Example: Full <span class="muted">200 OK</span>');
  });

  it('hides the value of a header that looks like a credential, unless it is only a variable', () => {
    const tree: CollectionTree = {
      ...TREE,
      requests: [
        request('creds', 'shop', {
          headers: [
            { id: '1', name: 'Authorization', value: 'Bearer abc123', enabled: true },
            { id: '2', name: 'X-Api-Key', value: '{{key}}', enabled: true },
            { id: '3', name: 'X-Session-Token', value: 'zzz', enabled: true },
          ],
          params: [{ id: '4', name: 'client_secret', value: 's3', enabled: true }],
        }),
      ],
    };

    const page: string = toHtmlDocs(tree);

    expect(page).not.toContain('abc123');
    expect(page).not.toContain('zzz');
    expect(page).not.toContain('s3');
    expect(page).toContain('<code>{{key}}</code>');
    expect(page).toContain('(hidden)');
  });

  it('shows an image in the docs as a link, so opening the page fetches nothing', () => {
    const page: string = toHtmlDocs({
      ...TREE,
      requests: [request('img', 'shop', { description: '![pixel](https://tracker.test/p.png)' })],
    });

    expect(page).not.toContain('<img');
    expect(page).toContain('href="https://tracker.test/p.png"');
  });

  it('makes the same page for the same collection', () => {
    expect(toHtmlDocs(structuredClone(TREE))).toBe(page);
  });
});

describe('escapeHtml', () => {
  it('escapes every character that could end text or an attribute', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });
});
