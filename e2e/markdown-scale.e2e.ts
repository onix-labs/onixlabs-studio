import * as fs from 'node:fs';
import * as path from 'node:path';
import { CDPSession, ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openFolderFromWelcome } from './helpers';
import { selectText } from './markdown-editor';
import {
  closeDocument,
  editorLeftovers,
  heapInUse,
  keystrokeTimes,
  LARGE_BYTES,
  LARGE_LAST_HEADING,
  largeDocument,
  percentile,
  startKeystrokeTiming,
  timeToReady,
} from './markdown-scale';
import { SOAK } from './soak';

/**
 * The markdown editor at scale (#1609 item 11): a 1 MB document of 500 headings and 200 fences. How long
 * it takes to be ready and how long a keystroke takes to show run with every pull request; the heap
 * after 50 opens and closes runs with the soak, on a schedule.
 *
 * The budgets pin what the editor does today with room to spare, so a slow runner does not fail them
 * but a regression of several times does. The numbers measured are attached to each run's report and
 * printed to its log. Measured in Docker when written, across runs on a quiet and a busy machine: ready
 * in 4.2–17 s (5.3–23.6 s at worst over 50 opens); keystrokes 56–240 ms at the median, with the
 * slowest 0.5–2.4 s; the heap 35.7 MB after the first open and close and 85.6 MB after the fiftieth.
 */

/**
 * The longest the large document may take to be ready, in milliseconds: over three times the slowest
 * seen.
 */
const READY_BUDGET: number = 60_000;

/**
 * The longest any keystroke may take to show, in milliseconds: past a quarter of a second a typist sees
 * the editor stall. The editor is well over it today (see the pinned test).
 */
const KEYSTROKE_BUDGET: number = 250;

/**
 * The most the heap may grow over 50 opens and closes of the large document, in megabytes, measured
 * from after the first: three times the 50 MB it grows by today (about 1 MB an open, #1747).
 */
const HEAP_GROWTH_BUDGET: number = 150;

/**
 * The name of the large document's file.
 */
const NAME: string = 'LARGE.md';

/**
 * How many times the soak opens and closes the large document.
 */
const CYCLES: number = 50;

/**
 * Writes the large document into a folder, opens the folder and the document, and times it.
 * @param app The launched application.
 * @param page The main application window.
 * @param scratch The folder.
 * @returns Returns the editor and how long it took to be ready, in milliseconds.
 */
async function openLarge(
  app: ElectronApplication,
  page: Page,
  scratch: string,
): Promise<{ readonly editor: Locator; readonly ms: number }> {
  const content: string = largeDocument();
  expect(content.length).toBeGreaterThanOrEqual(LARGE_BYTES * 0.99);
  const file: string = path.join(scratch, NAME);
  fs.writeFileSync(file, content);
  await openFolderFromWelcome(app, page, scratch);
  return timeToReady(page, file, LARGE_LAST_HEADING);
}

/**
 * Types into the middle of the large document, timing each keystroke.
 * @param page The main application window.
 * @param editor The editor's document.
 * @returns Returns each keystroke's time, in milliseconds.
 */
async function typeIntoTheMiddle(page: Page, editor: Locator): Promise<readonly number[]> {
  await selectText(editor, 'section250:', 'end');
  await startKeystrokeTiming(page);
  const typed: string = ' typed into the middle of a large document';
  await page.keyboard.type(typed, { delay: 50 });
  await expect(editor).toContainText(`section250:${typed}`);
  await expect
    .poll(async (): Promise<number> => (await keystrokeTimes(page)).length)
    .toBe(typed.length);
  const times: readonly number[] = await keystrokeTimes(page);
  const measured: string = `keystrokes median ${percentile(times, 50)} ms, p95 ${percentile(times, 95)} ms, max ${percentile(times, 100)} ms`;
  console.log(`SCALE ${measured}`);
  test.info().annotations.push({ type: 'measured', description: measured });
  return times;
}

test.describe('the markdown editor at scale', () => {
  test('aLargeDocument_isReadyWithinItsBudget_whole_andTakesTyping', async ({
    app,
    page,
    scratch,
  }) => {
    test.setTimeout(180_000);

    const { editor, ms }: { editor: Locator; ms: number } = await openLarge(app, page, scratch);

    const measured: string = `ready ${ms} ms`;
    console.log(`SCALE ${measured}`);
    test.info().annotations.push({ type: 'measured', description: measured });
    expect(ms).toBeLessThan(READY_BUDGET);
    await expect(editor.locator('h1, h2, h3')).toHaveCount(500);
    await expect(editor.locator('.milkdown-monaco-code-block')).toHaveCount(200);
    // The keystroke times are logged and attached on every run, but not held to a budget here: the
    // budget is the fixme test below's, until #1747 is fixed. What is checked is that the typing lands.
    await typeIntoTheMiddle(page, editor);
  });

  // #1747: typing in a 1 MB document stalls. Most keys show in 56–240 ms, but one in each run took
  // 0.5–2.4 s (measured in Docker). Marked fixme rather than as an expected failure: it rests on
  // timing, so on a fast enough runner an expected failure would pass and turn the suite red. The test
  // above logs the same numbers (as SCALE) on every run; once #1747 is fixed this becomes a `test`.
  test.fixme('typingInALargeDocument_keepsUpWithTheTypist (#1747: typing in a 1 MB document stalls)', async ({
    app,
    page,
    scratch,
  }) => {
    test.setTimeout(180_000);
    const { editor }: { editor: Locator } = await openLarge(app, page, scratch);

    const times: readonly number[] = await typeIntoTheMiddle(page, editor);

    expect(percentile(times, 100)).toBeLessThan(KEYSTROKE_BUDGET);
  });

  test('aLargeDocument_openedAndClosedFiftyTimes_givesItsMemoryBack', async ({
    app,
    page,
    scratch,
  }) => {
    test.skip(!SOAK, 'Runs with the soak, on a schedule: set STUDIO_SOAK=1.');
    // About 15 s an open in Docker, so 50 take some 13 minutes.
    test.setTimeout(30 * 60_000);
    const file: string = path.join(scratch, NAME);
    fs.writeFileSync(file, largeDocument());
    await openFolderFromWelcome(app, page, scratch);
    const session: CDPSession = await page.context().newCDPSession(page);
    const before: Awaited<ReturnType<typeof editorLeftovers>> = await editorLeftovers(page);

    const ready: number[] = [];
    let baseline: number = 0;
    for (let cycle: number = 1; cycle <= CYCLES; cycle++) {
      ready.push((await timeToReady(page, file, LARGE_LAST_HEADING)).ms);
      await closeDocument(page, NAME);
      if (cycle === 1) {
        // From after the first, so what is loaded once and kept (Monaco, the grammars) is not counted.
        baseline = await heapInUse(session);
      }
    }
    const after: number = await heapInUse(session);

    const measured: string = `heap after 1 cycle ${baseline} MB, after ${CYCLES} ${after} MB; ready median ${percentile(ready, 50)} ms, max ${percentile(ready, 100)} ms`;
    console.log(`SCALE ${measured}`);
    test.info().annotations.push({ type: 'measured', description: measured });
    expect(await editorLeftovers(page)).toEqual(before);
    expect(after - baseline).toBeLessThan(HEAP_GROWTH_BUDGET);
    expect(percentile(ready, 100)).toBeLessThan(READY_BUDGET);
  });
});
