import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMermaidDiagram } from './mermaid-plugin';

// Mermaid itself is replaced: these specs are about what is done with its error, and a stand-in that
// always fails lets each spec choose the error's text.
vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(),
  },
}));

/**
 * Makes the stand-in mermaid fail its next render with the given message.
 * @param message The error's message.
 * @returns Returns a promise that resolves once the stand-in is primed.
 */
async function failNextRender(message: string): Promise<void> {
  const { default: mermaid } = await import('mermaid');
  vi.mocked(mermaid.render).mockRejectedValueOnce(new Error(message));
}

describe('renderMermaidDiagram', () => {
  beforeEach(() => {
    // The test page has no font list; the render waits on one before it measures text.
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve() },
    });
  });

  it('render_anErrorQuotingMarkup_showsTheMarkupAsText', async () => {
    await failNextRender('Parse error near <img src=x onerror="alert(1)"> & more');

    const html: string = await renderMermaidDiagram('graph TD; A-->B', 'spec-1');
    const host: HTMLDivElement = document.createElement('div');
    host.innerHTML = html;

    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.mermaid-error')?.textContent).toBe(
      'Error rendering diagram: Parse error near <img src=x onerror="alert(1)"> & more',
    );
  });
});
