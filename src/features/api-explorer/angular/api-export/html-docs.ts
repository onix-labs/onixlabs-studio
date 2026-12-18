import type { ApiExample } from '@shared/api/api-client-bytes';
import type { ApiFolder, ApiRequest, HttpAuth, HttpField } from '@shared/api/api-client-types';
import {
  MarkdownBlock,
  renderMarkdownBlocks,
} from '@shared/angular/components/markdown-renderer/markdown-blocks';
import { CollectionTree, foldersIn, named, requestsIn } from './collection-tree';
import { inertDocs } from './inert-docs';

/**
 * Writes a collection's documentation as one HTML page (#1675): a contents list, then each request
 * with its method and address, its docs read as markdown, its query, headers and body as written, how
 * it signs in, and the responses kept as its examples.
 *
 * The page stands alone — its styles are in it and it loads nothing — so it can be put anywhere and
 * opened anywhere. It is written to be shared, so it never says more than the collection file does:
 * no secret's value (the document it is made from has none), no variable resolved, and of an auth
 * only its scheme. The docs' HTML is the markdown renderer's, which sanitises it, and everything
 * else on the page is escaped. The same collection makes the same page, byte for byte, so it can be
 * kept in a repository beside the collection.
 */

/**
 * The longest example body shown, in characters; a longer one is cut, and says so.
 */
const MAX_EXAMPLE_CHARS: number = 20_000;

/**
 * The page's styles: legible in light and dark, and printable.
 */
const STYLES: string = `
:root { color-scheme: light dark; --muted: #6b7280; --rule: #d1d5db; --code: #f3f4f6; }
@media (prefers-color-scheme: dark) { :root { --muted: #9ca3af; --rule: #374151; --code: #1f2937; } }
body { font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 60rem; margin: 2rem auto; padding: 0 1.25rem; }
h1 { font-size: 1.9rem; margin-bottom: 0.25rem; }
h2 { font-size: 1.3rem; margin: 2.5rem 0 0.5rem; padding-top: 1rem; border-top: 1px solid var(--rule); }
h3 { font-size: 1rem; margin: 1.25rem 0 0.4rem; }
nav ul { list-style: none; padding-left: 1.1rem; }
nav > ul { padding-left: 0; }
.path { color: var(--muted); font-size: 0.85rem; }
.line { display: flex; gap: 0.6rem; align-items: baseline; flex-wrap: wrap; }
.method { font: 600 0.8rem ui-monospace, monospace; padding: 0.1rem 0.45rem; border-radius: 0.3rem; border: 1px solid currentColor; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
pre { background: var(--code); padding: 0.75rem; border-radius: 0.4rem; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
table { border-collapse: collapse; width: 100%; font-size: 0.9rem; }
th, td { text-align: left; padding: 0.3rem 0.5rem; border-bottom: 1px solid var(--rule); vertical-align: top; }
th { color: var(--muted); font-weight: 600; }
.muted { color: var(--muted); }
`;

/**
 * Escapes text for HTML, in text and in a quoted attribute alike.
 * @param text The text.
 * @returns Returns it escaped.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders a request's docs: the markdown renderer's sanitised HTML for prose, and each fenced block
 * as escaped code.
 * @param markdown The docs.
 * @returns Returns the HTML.
 */
function docsHtml(markdown: string): string {
  return renderMarkdownBlocks(inertDocs(markdown))
    .map((block: MarkdownBlock): string =>
      block.kind === 'html'
        ? block.html
        : `<pre><code${block.lang === '' ? '' : ` class="language-${escapeHtml(block.lang)}"`}>${escapeHtml(block.code)}</code></pre>`,
    )
    .join('\n');
}

/**
 * What is shown in place of a value that looks like a credential.
 */
const HIDDEN: string = '(hidden)';

/**
 * Determines whether a row's name says its value is a credential: `Authorization`, a cookie, or a
 * name that mentions a token, a secret, a password or a key.
 * @param name The row's name.
 * @returns Returns true when it does.
 */
export function isCredentialName(name: string): boolean {
  const lower: string = name.toLowerCase();
  return (
    lower === 'authorization' ||
    lower === 'proxy-authorization' ||
    lower === 'cookie' ||
    lower === 'set-cookie' ||
    ['token', 'secret', 'password', 'passwd', 'api-key', 'apikey', 'api_key', 'session'].some(
      (word: string): boolean => lower.includes(word),
    )
  );
}

/**
 * Renders name/value rows as a table, the disabled ones left out, and the value of one whose name
 * looks like a credential hidden: a page made to be shared never carries one, whether or not it was
 * marked a secret. A value that is only a `{{variable}}` is shown, since it says nothing itself.
 * @param heading The table's heading.
 * @param rows The rows.
 * @returns Returns the HTML, or nothing when no row is on.
 */
function rowsHtml(heading: string, rows: readonly HttpField[]): string {
  const shown: readonly HttpField[] = named(rows).filter((row: HttpField): boolean => row.enabled);
  if (shown.length === 0) {
    return '';
  }
  const body: string = shown
    .map((row: HttpField): string => {
      const hidden: boolean =
        isCredentialName(row.name) && !/^\{\{[^{}]*\}\}$/.test(row.value.trim());
      const value: string = hidden
        ? `<span class="muted">${HIDDEN}</span>`
        : `<code>${escapeHtml(row.value)}</code>`;
      return `<tr><td><code>${escapeHtml(row.name)}</code></td><td>${value}</td></tr>`;
    })
    .join('');
  return `<h3>${escapeHtml(heading)}</h3><table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody>${body}</tbody></table>`;
}

/**
 * Describes how a request signs in, by its scheme alone.
 * @param auth The auth.
 * @returns Returns the description.
 */
function authText(auth: HttpAuth): string {
  switch (auth.kind) {
    case 'none':
      return 'None';
    case 'inherit':
      return 'Inherited from the folder or collection';
    case 'bearer':
      return 'Bearer token';
    case 'basic':
      return 'Basic';
    case 'api-key':
      return `API key in the ${auth.in === 'query' ? 'query' : 'headers'}`;
    case 'oauth2':
      return 'OAuth 2.0';
    case 'oauth1':
      return 'OAuth 1.0a';
    case 'digest':
      return 'Digest';
    case 'aws-sigv4':
      return 'AWS Signature';
    default:
      return 'Other';
  }
}

/**
 * Renders a request's body as written.
 * @param request The request.
 * @returns Returns the HTML, or nothing for no body.
 */
function bodyHtml(request: ApiRequest): string {
  if (request.kind === 'graphql' && request.graphql !== undefined) {
    return `<h3>Query</h3><pre><code>${escapeHtml(request.graphql.query)}</code></pre>`;
  }
  switch (request.body.kind) {
    case 'json':
    case 'xml':
    case 'text':
      return request.body.text.trim() === ''
        ? ''
        : `<h3>Body <span class="muted">(${request.body.kind.toUpperCase()})</span></h3><pre><code>${escapeHtml(request.body.text)}</code></pre>`;
    case 'form':
    case 'urlencoded':
      return rowsHtml('Body', request.body.fields);
    case 'binary':
      return '<h3>Body</h3><p class="muted">A file.</p>';
    default:
      return '';
  }
}

/**
 * Renders the responses kept as a request's examples.
 * @param examples The examples.
 * @returns Returns the HTML, or nothing for none.
 */
function examplesHtml(examples: readonly ApiExample[] | undefined): string {
  if (examples === undefined || examples.length === 0) {
    return '';
  }
  return examples
    .map((example: ApiExample): string => {
      const cut: boolean = example.body.length > MAX_EXAMPLE_CHARS;
      const body: string = cut ? example.body.slice(0, MAX_EXAMPLE_CHARS) : example.body;
      return [
        `<h3>Example: ${escapeHtml(example.name)} <span class="muted">${example.status} ${escapeHtml(example.statusText)}</span></h3>`,
        example.bodyBase64 !== undefined
          ? '<p class="muted">A body that isn’t text.</p>'
          : body === ''
            ? ''
            : `<pre><code>${escapeHtml(body)}</code></pre>`,
        cut ? '<p class="muted">Cut short.</p>' : '',
      ].join('');
    })
    .join('');
}

/**
 * Names what a request sends with, for its badge: the method, or its kind for one that isn't HTTP.
 * @param request The request.
 * @returns Returns the badge's text.
 */
function badgeOf(request: ApiRequest): string {
  switch (request.kind) {
    case 'websocket':
      return 'WS';
    case 'grpc':
      return 'gRPC';
    case 'graphql':
      return 'GraphQL';
    default:
      return request.method;
  }
}

/**
 * Renders one request.
 * @param request The request.
 * @param anchor Its anchor on the page.
 * @param folders The folders it is in, below the collection.
 * @returns Returns the HTML.
 */
function requestHtml(request: ApiRequest, anchor: string, folders: readonly string[]): string {
  return [
    `<section id="${anchor}">`,
    `<h2>${escapeHtml(request.name)}</h2>`,
    folders.length === 0 ? '' : `<div class="path">${folders.map(escapeHtml).join(' / ')}</div>`,
    `<div class="line"><span class="method">${escapeHtml(badgeOf(request))}</span><code>${escapeHtml(request.url)}</code></div>`,
    request.description.trim() === ''
      ? ''
      : `<div class="docs">${docsHtml(request.description)}</div>`,
    rowsHtml('Query', request.params),
    rowsHtml('Headers', request.headers),
    bodyHtml(request),
    `<h3>Auth</h3><p>${escapeHtml(authText(request.auth))}</p>`,
    examplesHtml(request.examples),
    '</section>',
  ].join('\n');
}

/**
 * Writes a collection's documentation as one HTML page.
 * @param tree The collection. No variable is read from it, and of an auth only the scheme.
 * @returns Returns the page.
 */
export function toHtmlDocs(tree: CollectionTree): string {
  const sections: string[] = [];
  let count: number = 0;
  const seen: Set<string> = new Set<string>([tree.collection.id]);
  const contents: (parentId: string, names: readonly string[]) => string = (
    parentId: string,
    names: readonly string[],
  ): string => {
    const items: string[] = [];
    for (const folder of foldersIn(tree, parentId)) {
      if (seen.has(folder.id)) {
        continue;
      }
      seen.add(folder.id);
      items.push(
        `<li>${escapeHtml(folder.name)}${contents(folder.id, [...names, folder.name])}</li>`,
      );
    }
    for (const request of requestsIn(tree, parentId)) {
      count += 1;
      const anchor: string = `request-${count}`;
      sections.push(requestHtml(request, anchor, names));
      items.push(`<li><a href="#${anchor}">${escapeHtml(request.name)}</a></li>`);
    }
    return items.length === 0 ? '' : `<ul>${items.join('')}</ul>`;
  };
  const collection: ApiFolder = tree.collection;
  const nav: string = contents(collection.id, []);
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // Nothing on the page is fetched or run: the docs' HTML is sanitised, and this says so to the
    // browser too.
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`,
    `<title>${escapeHtml(collection.name)}</title>`,
    `<style>${STYLES}</style>`,
    '</head>',
    '<body>',
    `<h1>${escapeHtml(collection.name)}</h1>`,
    `<p class="muted">${count === 1 ? '1 request' : `${count} requests`}. Values of headers and query parameters that look like credentials are hidden; images in the docs are shown as links.</p>`,
    nav === '' ? '' : `<nav>${nav}</nav>`,
    ...sections,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
