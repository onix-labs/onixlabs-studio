import { describe, expect, it } from 'vitest';
import { renderMarkdownBlocks } from '@shared/angular/components/markdown-renderer/markdown-blocks';
import { inertDocs } from './inert-docs';

/**
 * Renders docs made inert to the HTML the Docs tab shows.
 * @param markdown The docs.
 * @returns Returns the HTML.
 */
function rendered(markdown: string): string {
  return renderMarkdownBlocks(inertDocs(markdown))
    .map((block) => (block.kind === 'html' ? block.html : block.code))
    .join('');
}

describe('inertDocs (#1675)', () => {
  it('shows an image as a link to it, so reading the docs fetches nothing', () => {
    const html: string = rendered('Look: ![a beacon](https://tracker.test/pixel.png)\n');

    expect(html).not.toContain('<img');
    expect(html).toContain('<a href="https://tracker.test/pixel.png">a beacon</a>');
  });

  it('shows raw HTML as text, an image tag and a style included', () => {
    const html: string = rendered(
      '<img src="https://tracker.test/a.png">\n\n<p style="background:url(https://tracker.test/b)">x</p>\n',
    );

    expect(html).not.toContain('<img');
    expect(html).not.toContain('<p style');
    expect(html).toContain('&lt;img');
  });

  it('keeps fenced code, autolinks and ordinary markdown as they are', () => {
    const docs: string =
      '# Title\n\n<https://example.test>\n\n```html\n<img src="x">\n![a](b)\n```\n';

    expect(inertDocs(docs)).toBe(docs);
    expect(rendered(docs)).toContain('<a href="https://example.test">');
  });

  it('is quick on a long adversarial line', () => {
    const started: number = performance.now();
    inertDocs(`${'<a'.repeat(100_000)}${'!['.repeat(100_000)}<${'a'.repeat(200_000)}`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
