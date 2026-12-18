import * as fs from 'node:fs';
import { ConsoleMessage, ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { documentTab, MOD, ribbonButton } from './helpers';
import {
  caretPlace,
  CaretPlace,
  enterFence,
  expectCaretInFence,
  expectCaretInProse,
  liveFenceEditors,
  OpenMarkdown,
  openMarkdownFile,
  placeFenceCaret,
  saveDocument,
  selectText,
} from './markdown-editor';

/**
 * A fence is edited in a real Monaco editor that mounts when the fence is entered and goes when it is
 * left (#1606, #1609). These drive the real thing at its edges: lines wrapped across several rows,
 * arrows with modifiers, undo on either side of the boundary, a document of many fences, a very long
 * fence, the fence's height as it is entered, and accepting a completion.
 *
 * Not covered: IME composition. Playwright can only fake a composition through the DevTools protocol,
 * which does not raise the composing key events Monaco and ProseMirror read, so a test would pass or
 * fail on the fake rather than the editor.
 */

/**
 * A line long enough to wrap across several rows of a fence at any window size the suite uses.
 */
const LONG_LINE: string = Array.from(
  { length: 60 },
  (_: unknown, index: number): string => `word${index}`,
).join(' ');

/**
 * A file with prose either side of a fence whose first and last lines wrap.
 */
const WRAPPED: string = [
  'Above the fence.',
  '',
  '```text',
  `first ${LONG_LINE}`,
  'middle line',
  `last ${LONG_LINE}`,
  '```',
  '',
  'Below the fence.',
  '',
].join('\n');

/**
 * A file with a fence of lines that wrap with no space to wrap at, and lines indented with tabs.
 */
const SPACELESS: string = [
  'Above the fence.',
  '',
  '```text',
  `https://example.com/${Array.from({ length: 40 }, (_: unknown, index: number): string => `segment${index}`).join('/')}?query=1&next=2`,
  JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 30 }, (_: unknown, index: number): [string, number[]] => [
        `key${index}`,
        [index, index + 1],
      ]),
    ),
  ),
  `\t\tindented ${LONG_LINE}`,
  '\tshort',
  '```',
  '',
  'Below the fence.',
  '',
].join('\n');

/**
 * A file with prose either side of a fence of three short lines.
 */
const SHORT: string = [
  'Above the fence.',
  '',
  '```text',
  'alpha line',
  'middle line',
  'omega line',
  '```',
  '',
  'Below the fence.',
  '',
].join('\n');

/**
 * Opens a file with one fence in it.
 * @param app The launched application.
 * @param page The main application window.
 * @param scratch The folder.
 * @param content The file's content.
 * @returns Returns the file and the editor.
 */
function openFenceFile(
  app: ElectronApplication,
  page: Page,
  scratch: string,
  content: string,
): Promise<OpenMarkdown> {
  return openMarkdownFile(app, page, scratch, 'FENCE.md', content, 'Below the fence.');
}

/**
 * Reads how tall a fence is drawn.
 * @param editor The editor's document.
 * @param fence The fence's place among the document's fences, from 0.
 * @returns Returns the height of the fence's body, in pixels.
 */
async function fenceHeight(editor: Locator, fence: number): Promise<number> {
  const box: { height: number } | null = await editor
    .locator('.milkdown-monaco-code-block__body')
    .nth(fence)
    .boundingBox();
  return box?.height ?? 0;
}

/**
 * Reads how tall the first fence is drawn once its height has settled: two readings in a row the same.
 * The idle fence is coloured, and its font applied, after it is first drawn, so a single reading
 * straight after the file opens could catch it before then.
 * @param editor The editor's document.
 * @returns Returns the settled height of the fence's body, in pixels.
 */
async function settledFenceHeight(editor: Locator): Promise<number> {
  let previous: number = -1;
  let height: number = 0;
  await expect
    .poll(
      async (): Promise<boolean> => {
        height = await fenceHeight(editor, 0);
        const settled: boolean = height > 0 && height === previous;
        previous = height;
        return settled;
      },
      { message: 'the idle fence settles at one height' },
    )
    .toBe(true);
  return height;
}

/**
 * How far, in pixels, a fence's height may move as it is entered or left: a rounding of its line
 * height, not a line.
 */
const HEIGHT_TOLERANCE_PX: number = 2;

/**
 * How long, in milliseconds, an assertion pinning a known defect waits before it is taken to have
 * failed. The defect shows at once; a short wait keeps the pinned tests from spending the suite's time
 * waiting out the usual timeout.
 */
const PINNED_TIMEOUT_MS: number = 2_000;

/**
 * Waits for the first fence to be drawn as tall as it was while idle.
 * @param editor The editor's document.
 * @param idle The fence's height while idle, in pixels.
 * @param timeout How long to wait, in milliseconds, when not the usual.
 */
async function expectFenceHeight(editor: Locator, idle: number, timeout?: number): Promise<void> {
  await expect
    .poll(async (): Promise<number> => Math.abs((await fenceHeight(editor, 0)) - idle), {
      message: `as tall as the idle fence's ${idle}px`,
      timeout,
    })
    .toBeLessThanOrEqual(HEIGHT_TOLERANCE_PX);
}

/**
 * Leaves the fence for the prose below it, by a click, and waits for its editor to go.
 * @param page The main application window.
 * @param editor The editor's document.
 * @param text A piece of the paragraph's text.
 */
async function leaveFenceFor(page: Page, editor: Locator, text: string): Promise<void> {
  await editor.locator('p', { hasText: text }).click();
  await expectCaretInProse(page, text, `back in "${text}"`);
  await expect.poll((): Promise<number> => liveFenceEditors(editor)).toBe(0);
}

test.describe('markdown fence: wrapped lines (#1606)', () => {
  test('firstLine_upFromItsFirstRow_leavesForTheProseAbove', async ({ app, page, scratch }) => {
    const { editor } = await openFenceFile(app, page, scratch, WRAPPED);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 1, 3);

    await page.keyboard.press('ArrowUp');

    await expectCaretInProse(page, 'Above the fence.', 'up from the first row of the first line');
  });

  test('lastLine_downFromItsLastRow_leavesForTheProseBelow', async ({ app, page, scratch }) => {
    const { editor } = await openFenceFile(app, page, scratch, WRAPPED);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 3, `last ${LONG_LINE}`.length + 1);

    await page.keyboard.press('ArrowDown');

    await expectCaretInProse(page, 'Below the fence.', 'down from the last row of the last line');
  });

  test('wrappedFirstLine_upFromALaterRow_staysInTheFence', async ({ app, page, scratch }) => {
    // #1606: "first line" is the model's line, not the row on screen, so Up on the second row of a
    // wrapped first line leaves the fence instead of going up a row.
    const { editor } = await openFenceFile(app, page, scratch, WRAPPED);
    await enterFence(page, editor, 0);
    const end: number = `first ${LONG_LINE}`.length + 1;
    await placeFenceCaret(page, 1, end);

    await page.keyboard.press('ArrowUp');

    await expectCaretInFence(
      page,
      0,
      'up a row within the first line',
      { line: 1 },
      PINNED_TIMEOUT_MS,
    );
    expect(((await caretPlace(page)) as { column: number }).column).toBeLessThan(end);
  });

  test('wrappedLastLine_downFromAnEarlierRow_staysInTheFence', async ({ app, page, scratch }) => {
    // #1606: as above, for Down on the first row of a wrapped last line.
    const { editor } = await openFenceFile(app, page, scratch, WRAPPED);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 3, 2);

    await page.keyboard.press('ArrowDown');

    await expectCaretInFence(
      page,
      0,
      'down a row within the last line',
      { line: 3 },
      PINNED_TIMEOUT_MS,
    );
    expect(((await caretPlace(page)) as { column: number }).column).toBeGreaterThan(2);
  });
});

/**
 * One modified arrow pressed at a fence's edge.
 */
interface EdgeKey {
  /**
   * Gets the chord, as Playwright names it.
   */
  readonly chord: string;

  /**
   * Gets the line the caret starts on, from 1.
   */
  readonly line: number;

  /**
   * Gets the column the caret starts at, from 1.
   */
  readonly column: number;
}

/**
 * Presses modified arrows at a fence's edges, re-placing the caret each time, and expects each to leave
 * the caret in the fence and the code unchanged: a modifier asks the fence's editor for something (a
 * selection, a moved line, a scroll), never to step out. Crepe's own fence editor binds the bare arrows
 * only, for the same reason.
 * @param page The main application window.
 * @param editor The editor's document.
 * @param keys The chords and where each starts.
 */
async function expectModifiedArrowsStayInTheFence(
  page: Page,
  editor: Locator,
  keys: readonly EdgeKey[],
): Promise<void> {
  await enterFence(page, editor, 0);
  for (const key of keys) {
    await placeFenceCaret(page, key.line, key.column);
    await expectCaretInFence(page, 0, `placed for ${key.chord}`, {
      line: key.line,
      column: key.column,
    });
    await page.keyboard.press(key.chord);
    await expectCaretInFence(
      page,
      0,
      `${key.chord} at line ${key.line}, column ${key.column}`,
      {},
      PINNED_TIMEOUT_MS,
    );
  }
  await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('alpha line');
  await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('omega line');
}

test.describe('markdown fence: modified arrows at the edges (#1606)', () => {
  test('shiftArrows_atTheEdges_selectInsideTheFence', async ({ app, page, scratch }) => {
    // #1606: the edge keys do not look at modifiers, so Shift+Up on the first line (and the rest)
    // leaves the fence and drops the selection.
    const { editor } = await openFenceFile(app, page, scratch, SHORT);

    await expectModifiedArrowsStayInTheFence(page, editor, [
      { chord: 'Shift+ArrowUp', line: 1, column: 6 },
      { chord: 'Shift+ArrowDown', line: 3, column: 6 },
      { chord: 'Shift+ArrowLeft', line: 1, column: 1 },
      { chord: 'Shift+ArrowRight', line: 3, column: 'omega line'.length + 1 },
    ]);
    // Shift+Up on the first line selects back to its start, as in any editor.
    await placeFenceCaret(page, 1, 6);
    await page.keyboard.press('Shift+ArrowUp');
    await expectCaretInFence(
      page,
      0,
      'selected to the start',
      { selected: 'alpha' },
      PINNED_TIMEOUT_MS,
    );
  });

  test('altArrows_atTheEdges_stayInTheFence', async ({ app, page, scratch }) => {
    // #1606: Alt+Up is Monaco's "move line up"; on the first line it leaves the fence instead.
    const { editor } = await openFenceFile(app, page, scratch, SHORT);

    await expectModifiedArrowsStayInTheFence(page, editor, [
      { chord: 'Alt+ArrowUp', line: 1, column: 3 },
      { chord: 'Alt+ArrowDown', line: 3, column: 3 },
    ]);
  });

  test('modArrows_atTheEdges_stayInTheFence', async ({ app, page, scratch }) => {
    // #1606: ⌘Up and ⌘Down (Ctrl on Linux and Windows) leave the fence from its first or last line.
    const { editor } = await openFenceFile(app, page, scratch, SHORT);

    await expectModifiedArrowsStayInTheFence(page, editor, [
      { chord: `${MOD}+ArrowUp`, line: 1, column: 3 },
      { chord: `${MOD}+ArrowDown`, line: 3, column: 3 },
    ]);
  });
});

/**
 * Chooses Undo or Redo from macOS's menu bar, as far as a Linux run can: the bar's entry sends its
 * command to the window from the main process, exactly as this does. The bar takes ⌘Z and ⌘⇧Z before
 * the page sees them, so this is also what those keys do on macOS.
 * @param app The launched application.
 * @param page The window.
 * @param role The entry.
 */
async function chooseFromTheMenuBar(
  app: ElectronApplication,
  page: Page,
  role: 'undo' | 'redo',
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [url, command]: readonly [string, string]): void => {
      BrowserWindow.getAllWindows()
        .find(
          (candidate: Electron.BrowserWindow): boolean =>
            !candidate.isDestroyed() && candidate.webContents.getURL() === url,
        )
        ?.webContents.send('menu:command', command);
    },
    [page.url(), `core.edit.${role}`] as const,
  );
}

/**
 * Chooses Undo or Redo from the in-window menu, with the mouse.
 * @param page The window.
 * @param role The entry's name.
 */
async function chooseFromTheWindowMenu(page: Page, role: 'Undo' | 'Redo'): Promise<void> {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  // Each entry's name carries its shortcut.
  await page.getByRole('menuitem', { name: new RegExp(`^${role} `) }).click();
}

test.describe('markdown fence: undo across the boundary (#1606)', () => {
  test('undoAndRedo_fromTheMenuBar_inAFence_runTheDocumentsHistory', async ({
    app,
    page,
    scratch,
  }) => {
    // #1606: macOS's Edit menu ran Undo as the platform's role, which never reaches a fence's editor.
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);
    await page.keyboard.type(' Code');
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line Code');

    await chooseFromTheMenuBar(app, page, 'undo');
    await expect(editor.locator('.milkdown-monaco-code-block')).not.toContainText('Code');
    await expectCaretInFence(page, 0, 'still in the fence after Undo');

    await chooseFromTheMenuBar(app, page, 'redo');
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line Code');
    await saveDocument(page, 'FENCE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(SHORT.replace('middle line', 'middle line Code'));
  });

  test('undo_fromTheMenuBar_inTheProse_isStillThePlatformsUndo', async ({ app, page, scratch }) => {
    const { editor } = await openFenceFile(app, page, scratch, SHORT);
    await selectText(editor, 'Below the fence.', 'end');
    await page.keyboard.type(' Prose');
    await expect(editor.locator('p', { hasText: 'Below the fence. Prose' })).toBeVisible();

    await chooseFromTheMenuBar(app, page, 'undo');

    await expect(editor.locator('p', { hasText: 'Below the fence.' })).toHaveText(
      'Below the fence.',
    );
  });

  test('undo_fromTheWindowMenu_inAFence_runsTheDocumentsHistory', async ({
    app,
    page,
    scratch,
  }) => {
    // Still open: the in-window menu (Linux and Windows) takes the keyboard when it opens, so the
    // fence's editor has gone by the time Undo is chosen, the menu's own button holds the keyboard,
    // and the platform's undo acts on that. macOS's menu bar takes no keyboard (the tests above).
    test.fail();
    const { editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);
    await page.keyboard.type(' Code');
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line Code');

    await chooseFromTheWindowMenu(page, 'Undo');

    await expect(editor.locator('.milkdown-monaco-code-block')).not.toContainText('Code', {
      timeout: PINNED_TIMEOUT_MS,
    });
  });

  test('undoInsideThenOutside_undoesEachSideOnce', async ({ app, page, scratch }) => {
    // #1606: the fence and the document keep two undo histories. Undo in the fence is recorded in the
    // document as one more edit, so the next undo outside undoes that undo rather than the prose
    // typing before it.
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await selectText(editor, 'Below the fence.', 'end');
    await page.keyboard.type(' Prose');
    await expect(editor.locator('p', { hasText: 'Below the fence. Prose' })).toBeVisible();

    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);
    await page.keyboard.type(' Code');
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line Code');
    await page.keyboard.press(`${MOD}+z`);
    await expect(editor.locator('.milkdown-monaco-code-block')).not.toContainText('Code');

    await leaveFenceFor(page, editor, 'Below the fence.');
    await page.keyboard.press(`${MOD}+z`);

    // The prose typing is undone; the fence's typing stays undone rather than coming back.
    await expect(editor.locator('p', { hasText: 'Below the fence.' })).toHaveText(
      'Below the fence.',
      { timeout: PINNED_TIMEOUT_MS },
    );
    await expect(editor.locator('.milkdown-monaco-code-block')).not.toContainText('Code');
    await saveDocument(page, 'FENCE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(SHORT);
  });

  test('undoOutside_afterTypingInTheFence_undoesTheFenceTyping', async ({ app, page, scratch }) => {
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);
    await page.keyboard.type(' Code');
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line Code');

    await leaveFenceFor(page, editor, 'Below the fence.');
    await page.keyboard.press(`${MOD}+z`);

    await expect(editor.locator('.milkdown-monaco-code-block')).not.toContainText('Code');
    await saveDocument(page, 'FENCE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(SHORT);
  });

  test('undoInside_afterLeavingAndComingBack_undoesTheEarlierFenceTyping', async ({
    app,
    page,
    scratch,
  }) => {
    // #1606: the fence's editor, and its undo history, goes when the fence is left, so undo in the
    // fence on coming back has nothing to undo.
    const { editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);
    await page.keyboard.type(' Code');
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line Code');
    await leaveFenceFor(page, editor, 'Below the fence.');

    await enterFence(page, editor, 0);
    await page.keyboard.press(`${MOD}+z`);

    await expect(editor.locator('.milkdown-monaco-code-block')).not.toContainText('Code', {
      timeout: PINNED_TIMEOUT_MS,
    });
  });
});

/**
 * How many fences the many-fences document holds.
 */
const FENCE_COUNT: number = 20;

/**
 * A file of {@link FENCE_COUNT} two-line fences, each followed by a paragraph.
 */
const MANY: string = [
  'Start here.',
  '',
  ...Array.from({ length: FENCE_COUNT }, (_: unknown, index: number): string[] => [
    '```text',
    `fence ${index} first`,
    `fence ${index} second`,
    '```',
    '',
    `After fence ${index}.`,
    '',
  ]).flat(),
].join('\n');

/**
 * Lists where the caret should be after each press of Down from the first paragraph of the
 * many-fences document, in order.
 * @returns Returns each stop.
 */
function stopsGoingDown(): readonly CaretPlace[] {
  return Array.from({ length: FENCE_COUNT }, (_: unknown, index: number): CaretPlace[] => [
    { in: 'fence', fence: index, line: 1, column: 1, selected: '' },
    { in: 'fence', fence: index, line: 2, column: 1, selected: '' },
    { in: 'prose', block: `After fence ${index}.` },
  ]).flat();
}

test.describe('markdown fence: many fences (#1606)', () => {
  test('twentyFences_walkedDownAndUpByArrow_holdOneLiveEditorAtATime', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor } = await openMarkdownFile(
      app,
      page,
      scratch,
      'MANY.md',
      MANY,
      `After fence ${FENCE_COUNT - 1}.`,
    );
    await expect(editor.locator('.milkdown-monaco-code-block')).toHaveCount(FENCE_COUNT);
    await selectText(editor, 'Start here.', 'start');

    const down: readonly CaretPlace[] = stopsGoingDown();
    for (const stop of down) {
      await page.keyboard.press('ArrowDown');
      await expect
        .poll((): Promise<CaretPlace> => caretPlace(page), { message: JSON.stringify(stop) })
        .toEqual(stop);
      await expect.poll((): Promise<number> => liveFenceEditors(editor)).toBeLessThanOrEqual(1);
    }
    await expect.poll((): Promise<number> => liveFenceEditors(editor)).toBe(0);

    // Back up from the last paragraph: Up enters each fence on its last line.
    // Where on the line the caret lands is the browser's choice, so the column is not checked.
    const start: CaretPlace = { in: 'prose', block: 'Start here.' };
    const up: readonly CaretPlace[] = [...down.slice(0, -1).reverse(), start].map(
      (stop: CaretPlace): CaretPlace =>
        stop.in === 'fence' ? { ...stop, column: expect.any(Number) as unknown as number } : stop,
    );
    for (const stop of up) {
      await page.keyboard.press('ArrowUp');
      await expect
        .poll((): Promise<CaretPlace> => caretPlace(page), { message: JSON.stringify(stop) })
        .toEqual(stop);
      await expect.poll((): Promise<number> => liveFenceEditors(editor)).toBeLessThanOrEqual(1);
    }
    await expect.poll((): Promise<number> => liveFenceEditors(editor)).toBe(0);

    // Walking changed nothing: a save writes the file back as it was.
    await page.keyboard.type('!');
    await page.keyboard.press('Backspace');
    await saveDocument(page, 'MANY.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(MANY);
  });
});

/**
 * How many lines the large fence holds: long enough that a fence's editor is far taller than the
 * window, short enough to keep the suite quick.
 */
const LARGE_LINES: number = 2000;

/**
 * A file holding one fence of {@link LARGE_LINES} lines.
 */
const LARGE: string = [
  'Before the big fence.',
  '',
  '```text',
  ...Array.from(
    { length: LARGE_LINES },
    (_: unknown, index: number): string => `line ${index + 1}`,
  ),
  '```',
  '',
  'After the big fence.',
  '',
].join('\n');

/**
 * How long a fence of {@link LARGE_LINES} lines may take to give its editor the keyboard, in
 * milliseconds. Clicking in mounts it well inside a second, so this is ample; when Up was found not to
 * mount it, it had not mounted after 20 seconds either.
 */
const LARGE_MOUNT_TIMEOUT_MS: number = 5_000;

test.describe('markdown fence: a large fence (#1606)', () => {
  test('twoThousandLines_editedAtTheEnd_andLeftByArrow_savesTheEdit', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor } = await openMarkdownFile(
      app,
      page,
      scratch,
      'LARGE.md',
      LARGE,
      'After the big fence.',
    );
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, LARGE_LINES, 1);
    await expectCaretInFence(page, 0, 'on the last line', { line: LARGE_LINES });

    await page.keyboard.press('End');
    await page.keyboard.type(' edited');
    await page.keyboard.press('ArrowDown');
    await expectCaretInProse(page, 'After the big fence.', 'down out of the large fence');

    await saveDocument(page, 'LARGE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(
      LARGE.replace(`line ${LARGE_LINES}\n`, `line ${LARGE_LINES} edited\n`),
    );
    await expect.poll((): Promise<number> => liveFenceEditors(editor)).toBe(0);
  });

  test('upFromTheLineBelow_entersTheLargeFenceOnItsLastLine', async ({ app, page, scratch }) => {
    // When first found, the caret seemed to stay in the fence's placeholder after Up. The cause was
    // the test, not the editor: selectText puts a caret at the start of a paragraph into the end of
    // the text before it, which here is the idle fence's last line, so Up then moved within the
    // fence's highlighted text. From inside the paragraph, Up enters the fence (#1606).
    const { editor } = await openMarkdownFile(
      app,
      page,
      scratch,
      'LARGE.md',
      LARGE,
      'After the big fence.',
    );
    await selectText(editor, 'After the big fence.', 'inside');

    await page.keyboard.press('ArrowUp');

    await expectCaretInFence(
      page,
      0,
      'up into the large fence',
      { line: LARGE_LINES },
      LARGE_MOUNT_TIMEOUT_MS,
    );
  });
});

test.describe('markdown fence: height as it is entered (#1606)', () => {
  test('shortFence_keepsItsHeight_whenEnteredAndLeft', async ({ app, page, scratch }) => {
    const { editor } = await openFenceFile(app, page, scratch, SHORT);
    const idle: number = await settledFenceHeight(editor);

    await enterFence(page, editor, 0);
    await expectFenceHeight(editor, idle);

    await leaveFenceFor(page, editor, 'Below the fence.');
    await expectFenceHeight(editor, idle);
  });

  test('fenceWithLongLines_keepsItsHeight_whenEntered', async ({ app, page, scratch }) => {
    // #1606: the idle fence scrolled a long line sideways while its editor wrapped it, so entering
    // the fence made it taller.
    const { editor } = await openFenceFile(app, page, scratch, WRAPPED);
    const idle: number = await settledFenceHeight(editor);

    await enterFence(page, editor, 0);

    await expectFenceHeight(editor, idle, PINNED_TIMEOUT_MS);
  });

  test('fenceWithSpacelessAndTabbedLines_keepsItsHeight_whenEntered', async ({
    app,
    page,
    scratch,
  }) => {
    // A run with no space (a URL, minified JSON) wraps at the edge, and tabs are as wide, in the
    // idle fence as in its editor.
    const { editor } = await openFenceFile(app, page, scratch, SPACELESS);
    const idle: number = await settledFenceHeight(editor);

    await enterFence(page, editor, 0);

    await expectFenceHeight(editor, idle, PINNED_TIMEOUT_MS);
  });

  test('largeFence_keepsItsHeight_whenEntered', async ({ app, page, scratch }) => {
    const { editor } = await openMarkdownFile(
      app,
      page,
      scratch,
      'LARGE.md',
      LARGE,
      'After the big fence.',
    );
    const idle: number = await settledFenceHeight(editor);

    await enterFence(page, editor, 0);

    await expectFenceHeight(editor, idle);
  });
});

/**
 * How many times the save-straight-after-typing tests repeat what they do: the fault was intermittent,
 * so one pass proves little.
 */
const SAVE_REPEATS: number = 12;

/**
 * Pastes text where the keyboard is, the way the clipboard does.
 * @param page The main application window.
 * @param texts The texts, each pasted in turn without waiting between them.
 */
async function pasteWhereTheKeyboardIs(page: Page, texts: readonly string[]): Promise<void> {
  await page.evaluate((pieces: readonly string[]): void => {
    for (const piece of pieces) {
      const data: DataTransfer = new DataTransfer();
      data.setData('text/plain', piece);
      document.activeElement?.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }
  }, texts);
}

test.describe('markdown fence: saving straight after typing (#1749)', () => {
  test('saveStraightAfterTypingInAFence_savesTheTyping_everyTime', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    // At the end of the last line, where each round's text goes on.
    await placeFenceCaret(page, 3, 'omega line'.length + 1);
    let expected: string = SHORT;
    for (let round: number = 0; round < SAVE_REPEATS; round++) {
      const typed: string = ` t${round}`;
      await page.keyboard.type(typed);
      // No wait between the last keystroke and the save: the save must take the typing with it.
      await page.keyboard.press(`${MOD}+s`);
      expected = expected.replace(/\n```\n/, `${typed}\n\`\`\`\n`);
      await expect(documentTab(page, 'FENCE.md').locator('.dock-tab__dirty')).toBeHidden();
      await expect.poll((): string => fs.readFileSync(file, 'utf8')).toBe(expected);
    }
  });

  test('saveStraightAfterPastingIntoAFence_savesThePaste_everyTime', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    // At the end of the last line, where each round's text goes on.
    await placeFenceCaret(page, 3, 'omega line'.length + 1);
    let expected: string = SHORT;
    for (let round: number = 0; round < SAVE_REPEATS; round++) {
      const pasted: string = ` p${round}`;
      await pasteWhereTheKeyboardIs(page, [pasted]);
      await page.keyboard.press(`${MOD}+s`);
      expected = expected.replace(/\n```\n/, `${pasted}\n\`\`\`\n`);
      await expect(documentTab(page, 'FENCE.md').locator('.dock-tab__dirty')).toBeHidden();
      await expect.poll((): string => fs.readFileSync(file, 'utf8')).toBe(expected);
    }
  });

  test('saveStraightAfterStartingAFenceAndTyping_savesTheCode_everyTime', async ({
    app,
    page,
    scratch,
  }) => {
    // The soak's shape (#1749): a fence typed into being and its code typed at once, then saved.
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await editor.click();
    for (let round: number = 0; round < SAVE_REPEATS; round++) {
      // Each new fence goes in under the first paragraph, above the ones before it.
      await selectText(editor, 'Above the fence.', 'end');
      await page.keyboard.press('Enter');
      await page.keyboard.type('```ts ');
      await page.keyboard.type(`let a${round} = ${round};`);
      await page.keyboard.press(`${MOD}+s`);
      await expect(documentTab(page, 'FENCE.md').locator('.dock-tab__dirty')).toBeHidden();
      await expect
        .poll((): string => fs.readFileSync(file, 'utf8'))
        .toContain(`\`\`\`ts\nlet a${round} = ${round};\n\`\`\``);
    }
  });

  test('twoPastesInQuickSuccession_reachTheFence_withoutAnError', async ({
    app,
    page,
    scratch,
  }) => {
    // #1748: Monaco logged "ERROR Canceled: Canceled" when a second paste reached a fence before the
    // first had finished.
    const errors: string[] = [];
    page.on('console', (message: ConsoleMessage): void => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);

    await pasteWhereTheKeyboardIs(page, [' one', ' two']);

    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText(
      'middle line one two',
    );
    await saveDocument(page, 'FENCE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(SHORT.replace('middle line', 'middle line one two'));
    expect(errors.filter((text: string): boolean => text.includes('Canceled'))).toEqual([]);
  });
});

test.describe('markdown fence: the ribbon and the fence (#1606)', () => {
  test('ribbonBold_withTheCaretInAFence_leavesTheProseSelectedBeforeAlone', async ({
    app,
    page,
    scratch,
  }) => {
    // The ribbon acts on the document's selection. Clicking into a fence must move it there, or Bold
    // would act on the prose selected before.
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await selectText(editor, 'Above the fence.', 'range');
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 3);

    await (await ribbonButton(page, 'Bold')).click();

    await expect(editor.locator('strong')).toHaveCount(0);
    await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('middle line');
    await saveDocument(page, 'FENCE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(SHORT);
  });
});

/**
 * A file with a fence whose language is LaTeX: a listing of LaTeX source, not a `$$` math block.
 */
const LATEX_FENCE: string = [
  'Above the fence.',
  '',
  '```latex',
  '\\begin{document}',
  '\\end{document}',
  '```',
  '',
  'Below the fence.',
  '',
].join('\n');

test.describe('markdown fence: a LaTeX listing (#1606)', () => {
  test('latexFence_showsItsSource_andSavesAsAFence', async ({ app, page, scratch }) => {
    const { file, editor } = await openFenceFile(app, page, scratch, LATEX_FENCE);
    await expect(editor.locator('.milkdown-monaco-code-block__placeholder')).toContainText(
      '\\begin{document}',
    );
    await expect(editor.locator('.milkdown-monaco-code-block__equation')).toHaveCount(0);

    await selectText(editor, 'Below the fence.', 'end');
    await page.keyboard.type('!');
    await saveDocument(page, 'FENCE.md');

    expect(fs.readFileSync(file, 'utf8')).toBe(
      LATEX_FENCE.replace('Below the fence.', 'Below the fence.!'),
    );
  });
});

test.describe('markdown fence: completions (#1606)', () => {
  test('acceptingACompletion_putsTheWordInTheDocument', async ({ app, page, scratch }) => {
    const { file, editor } = await openFenceFile(app, page, scratch, SHORT);
    await enterFence(page, editor, 0);
    await placeFenceCaret(page, 2, 'middle line'.length + 1);

    // The fence's own words are offered: "omega" is on the line below. Tab accepts, by default.
    await page.keyboard.type(' ome');
    await page.keyboard.press('Control+Space');
    const suggestions: Locator = page.getByRole('listbox', { name: 'Suggestions' });
    await expect(suggestions.getByRole('option', { name: /omega/ })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(suggestions).toBeHidden();

    await leaveFenceFor(page, editor, 'Below the fence.');
    await saveDocument(page, 'FENCE.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(SHORT.replace('middle line', 'middle line omega'));
  });
});
