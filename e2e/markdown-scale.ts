import { CDPSession, Locator, Page } from '@playwright/test';
import { expect } from './fixtures';
import { documentTab, explorerRow } from './helpers';
import { markdownEditor } from './markdown-editor';

/**
 * Shared helpers for the markdown editor's scale and soak suites (#1609 item 11): the large document,
 * timing how long a file takes to be ready, keystroke latency, and reading the renderer's heap.
 */

/**
 * How many headings the large document holds.
 */
export const LARGE_HEADINGS: number = 500;

/**
 * How many fences the large document holds.
 */
export const LARGE_FENCES: number = 200;

/**
 * The size the large document is filled to, in bytes.
 */
export const LARGE_BYTES: number = 1_000_000;

/**
 * Builds the large document: 500 sections, each a heading over prose with marks, a link, inline code and
 * a list, 200 of them with a fence, padded out to 1 MB. Each section's heading and first words are its
 * own, so a test can find any section by its text; the last heading is what shows the file is loaded.
 * @returns Returns the document.
 */
export function largeDocument(): string {
  const fence: (index: number) => string = (index: number): string =>
    [
      '```ts',
      `// Fence ${index}`,
      `export function fence${index}(value: number): number {`,
      '  const doubled: number = value * 2;',
      '  return doubled + 1;',
      '}',
      '```',
    ].join('\n');
  const section: (index: number, filler: string) => string = (
    index: number,
    filler: string,
  ): string =>
    [
      `${'#'.repeat(1 + (index % 3))} Section ${index} heading`,
      '',
      `Opening words of section${index}: some **bold**, some *italic*, \`inline code\` and a [link](https://example.com/${index}).`,
      '',
      `- point one of section ${index}`,
      `- point two of section ${index}`,
      '',
      // Two fences in every five sections make 200 of the 500.
      ...(index % 5 === 0 || index % 5 === 2 ? [fence(index), ''] : []),
      filler,
      '',
    ].join('\n');
  const bare: string = Array.from({ length: LARGE_HEADINGS }, (_: unknown, index: number): string =>
    section(index + 1, ''),
  ).join('\n');
  // The rest of the megabyte, spread evenly as one paragraph of ordinary words per section.
  const words: string = 'The quick brown fox jumps over the lazy dog while the editor keeps up. ';
  const each: number = Math.floor((LARGE_BYTES - bare.length) / LARGE_HEADINGS);
  const filler: string = words
    .repeat(Math.ceil(each / words.length))
    .slice(0, each)
    .trimEnd();
  return Array.from({ length: LARGE_HEADINGS }, (_: unknown, index: number): string =>
    section(index + 1, filler),
  ).join('\n');
}

/**
 * The text the large document's last heading shows, which only a fully loaded editor holds.
 */
export const LARGE_LAST_HEADING: string = `Section ${LARGE_HEADINGS} heading`;

/**
 * Opens a file from the File Explorer and times how long until the editor shows the whole document:
 * from the double click to its last heading being drawn.
 * @param page The main application window.
 * @param file The file's absolute path.
 * @param last A piece of text from the end of the document.
 * @returns Returns the editor and the time taken, in milliseconds.
 */
export async function timeToReady(
  page: Page,
  file: string,
  last: string,
): Promise<{ readonly editor: Locator; readonly ms: number }> {
  const started: number = Date.now();
  await explorerRow(page, file).dblclick();
  const editor: Locator = markdownEditor(page);
  await expect(editor).toContainText(last, { timeout: 120_000 });
  return { editor, ms: Date.now() - started };
}

/**
 * Closes a saved document's tab and waits for it to go. A tab showing unsaved changes would ask
 * whether to save them, in a native box the page cannot see, and stay open: that fails here, by name,
 * rather than as a tab that will not go.
 * @param page The main application window.
 * @param name The name on the tab.
 */
export async function closeDocument(page: Page, name: string): Promise<void> {
  const tab: Locator = documentTab(page, name);
  await expect(
    tab.locator('.dock-tab__dirty'),
    `${name} shows unsaved changes again after it was saved, so closing it would ask to save them`,
  ).toBeHidden();
  await tab.hover();
  await tab.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(tab, `${name} did not close`).toBeHidden({ timeout: 15_000 });
}

/**
 * Starts timing keystrokes in a window: from each key going down to the frame after it is drawn,
 * which is as long as the typist waits to see it. A message posted from the frame's callback runs once
 * the frame is painted, so the time includes everything the key's handling held the page up for.
 * @param page The window.
 */
export async function startKeystrokeTiming(page: Page): Promise<void> {
  await page.evaluate((): void => {
    const samples: number[] = [];
    (window as unknown as { keystrokeSamples: number[] }).keystrokeSamples = samples;
    window.addEventListener(
      'keydown',
      (): void => {
        const down: number = performance.now();
        requestAnimationFrame((): void => {
          const channel: MessageChannel = new MessageChannel();
          channel.port1.onmessage = (): void => {
            samples.push(performance.now() - down);
          };
          channel.port2.postMessage(null);
        });
      },
      { capture: true },
    );
  });
}

/**
 * Reads the keystroke times taken since timing started.
 * @param page The window.
 * @returns Returns each keystroke's time, in milliseconds, in the order typed.
 */
export function keystrokeTimes(page: Page): Promise<readonly number[]> {
  return page.evaluate(
    (): readonly number[] => (window as unknown as { keystrokeSamples: number[] }).keystrokeSamples,
  );
}

/**
 * Gets a percentile of some times.
 * @param times The times.
 * @param percent The percentile, 0–100.
 * @returns Returns the time at that percentile.
 */
export function percentile(times: readonly number[], percent: number): number {
  const sorted: number[] = [...times].sort((a: number, b: number): number => a - b);
  const at: number = Math.min(sorted.length - 1, Math.ceil((percent / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, at)]);
}

/**
 * Collects the renderer's garbage and reads how much of its JavaScript heap is in use.
 * @param session A DevTools session on the window.
 * @returns Returns the heap in use, in megabytes.
 */
export async function heapInUse(session: CDPSession): Promise<number> {
  // Twice: what the first collection frees can leave more for the second.
  await session.send('HeapProfiler.collectGarbage');
  await session.send('HeapProfiler.collectGarbage');
  const usage: { usedSize: number } = await session.send('Runtime.getHeapUsage');
  return Math.round((usage.usedSize / 1_048_576) * 10) / 10;
}

/**
 * Counts what a closed editor must leave nothing of: editors, and Monaco's editors and models.
 * @param page The window.
 * @returns Returns the counts.
 */
export function editorLeftovers(
  page: Page,
): Promise<{ readonly editors: number; readonly monacos: number; readonly models: number }> {
  return page.evaluate((): { editors: number; monacos: number; models: number } => {
    const monaco:
      | { editor: { getEditors(): readonly unknown[]; getModels(): readonly unknown[] } }
      | undefined = (
      window as unknown as {
        monaco?: { editor: { getEditors(): readonly unknown[]; getModels(): readonly unknown[] } };
      }
    ).monaco;
    return {
      editors: document.querySelectorAll('app-markdown-editor .ProseMirror').length,
      monacos: monaco?.editor.getEditors().length ?? 0,
      models: monaco?.editor.getModels().length ?? 0,
    };
  });
}
