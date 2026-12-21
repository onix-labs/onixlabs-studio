import * as fs from 'node:fs';
import * as path from 'node:path';
import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  answerMessageBoxWith,
  documentTab,
  editorLines,
  explorerRow,
  isModalWindow,
  messageBoxesAsked,
  MOD,
  modalWindow,
  openFolderFromWelcome,
  ribbonButton,
} from './helpers';

/**
 * Lays out the small project every case opens, and returns the file they edit.
 * @param folder The folder to fill.
 * @returns Returns the absolute path of `src/alpha.ts`.
 */
function writeProject(folder: string): string {
  const alpha: string = path.join(folder, 'src', 'alpha.ts');
  fs.mkdirSync(path.dirname(alpha));
  fs.writeFileSync(alpha, 'export const alpha = 1;\n');
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'first note\n');
  return alpha;
}

/**
 * Opens `src/alpha.ts` from the explorer tree, expanding its folder first.
 * @param page The main application window.
 * @param alpha The file's absolute path.
 */
async function openAlpha(page: Page, alpha: string): Promise<void> {
  await explorerRow(page, path.dirname(alpha)).click();
  await explorerRow(page, alpha).dblclick();
  await expect(editorLines(page)).toContainText('alpha');
}

/**
 * A box on the screen, as Playwright measures one.
 */
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Measures an element once it is laid out, failing the test when it never is. It is asked again until
 * it is: an editor that has just opened may still be laying out its margins, or be re-rendered, between
 * finding the element and measuring it.
 * @param locator The element.
 * @returns Returns its box.
 */
async function boxOf(locator: Locator): Promise<Box> {
  let box: Box | null = null;
  await expect
    .poll(async (): Promise<Box | null> => {
      box = await locator.boundingBox();
      return box;
    })
    .not.toBeNull();
  if (box === null) {
    throw new Error('The element is not laid out');
  }
  return box;
}

/**
 * Gets a box's vertical middle.
 * @param box The box.
 * @returns Returns its middle, in pixels from the top of the window.
 */
function middleOf(box: Box): number {
  return box.y + box.height / 2;
}

/**
 * Types a word into the open document, wherever the caret lands. A letters-only word gives auto-closing
 * nothing to act on, and the tests only ask that it arrives, not where.
 * @param page The main application window.
 * @param word The word to type.
 */
async function typeIntoEditor(page: Page, word: string): Promise<void> {
  await editorLines(page).click();
  await page.keyboard.type(word);
  await expect(editorLines(page)).toContainText(word);
}

/**
 * The everyday file journey, on a real folder through the real main process: only the native dialogs
 * are answered for the user.
 */
test.describe('a folder as a workspace', () => {
  test('openFolder_showsItsTree_andExpandingAFolderShowsItsFiles', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);

    await openFolderFromWelcome(app, page, scratch);

    await expect(explorerRow(page, path.join(scratch, 'notes.txt'))).toBeVisible();
    await expect(explorerRow(page, alpha)).toBeHidden();
    await explorerRow(page, path.dirname(alpha)).click();
    await expect(explorerRow(page, alpha)).toBeVisible();
  });

  test('editAndSave_writesTheFile_andClearsTheDirtyMark', async ({ app, page, scratch }) => {
    const alpha: string = writeProject(scratch);
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);
    const dirty: Locator = documentTab(page, 'alpha.ts').locator('.dock-tab__dirty');
    await expect(dirty).toBeHidden();

    await typeIntoEditor(page, 'edited');
    await expect(dirty).toBeVisible();
    // Typing alone leaves the file alone: nothing reaches the disk until the save.
    expect(fs.readFileSync(alpha, 'utf8')).not.toContain('edited');
    await (await ribbonButton(page, 'Save')).click();

    await expect(dirty).toBeHidden();
    expect(fs.readFileSync(alpha, 'utf8')).toContain('edited');
  });

  test('externalChange_toACleanDocument_followsTheFile_withoutAsking (#1588)', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);

    // As an agent does: one change after another, each simply appearing.
    fs.writeFileSync(alpha, 'export const changedOutside = 2;\n');
    await expect(editorLines(page)).toContainText('changedOutside');
    fs.writeFileSync(alpha, 'export const changedAgain = 3;\n');
    await expect(editorLines(page)).toContainText('changedAgain');

    expect(app.windows().filter(isModalWindow)).toEqual([]);
    await expect(documentTab(page, 'alpha.ts').locator('.dock-tab__dirty')).toBeHidden();
  });

  test('externalChanges_inQuickSuccession_leaveTheMarkdownEditorShowingTheLast (#1596)', async ({
    app,
    page,
    scratch,
  }) => {
    writeProject(scratch);
    const readme: string = path.join(scratch, 'README.md');
    fs.writeFileSync(readme, '# Readme\n\nThe first text.\n');
    await openFolderFromWelcome(app, page, scratch);
    await explorerRow(page, readme).dblclick();
    const editor: Locator = page.locator('app-markdown-editor .ProseMirror');
    await expect(editor).toContainText('The first text.');

    // As an agent does: one write straight after another.
    fs.writeFileSync(readme, '# Readme\n\nThe second text.\n');
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 40);
    });
    fs.writeFileSync(readme, '# Readme\n\nThe third text.\n');

    await expect(editor).toContainText('The third text.');
    await expect(editor).not.toContainText('The second text.');
    await expect(documentTab(page, 'README.md').locator('.dock-tab__dirty')).toBeHidden();
  });

  test('externalChange_toACleanDocument_asks_whenTheSettingSaysAsk', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);
    // Written from the welcome window: the main window follows a change another window makes.
    const welcome: Page = await modalWindow(app);
    await welcome.evaluate((): void => {
      localStorage.setItem('settings', JSON.stringify({ 'textEditor.reloadOnDiskChange': 'ask' }));
    });
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);

    fs.writeFileSync(alpha, 'export const changedOutside = 2;\n');

    const asked: Page = await modalWindow(app);
    await expect(asked.getByText('File Changed on Disk')).toBeVisible();
    await asked.getByRole('button', { name: 'Reload from disk' }).click();
    await expect(editorLines(page)).toContainText('changedOutside');
  });

  test('externalChange_toADirtyDocument_keepsTheEditsUntilTheUserChooses', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);
    await typeIntoEditor(page, 'unsaved');

    fs.writeFileSync(alpha, 'export const changedOutside = 2;\n');

    const asked: Page = await modalWindow(app);
    await expect(asked.getByRole('button', { name: 'Keep my version' })).toBeVisible();
    await expect(editorLines(page)).toContainText('unsaved');
    await asked.getByRole('button', { name: 'Reload from disk' }).click();
    await expect(editorLines(page)).toContainText('changedOutside');
    await expect(editorLines(page)).not.toContainText('unsaved');
    await expect(documentTab(page, 'alpha.ts').locator('.dock-tab__dirty')).toBeHidden();
    expect(fs.readFileSync(alpha, 'utf8')).toBe('export const changedOutside = 2;\n');
  });

  test('externalChange_keepMyVersion_savesOverTheDiskVersion', async ({ app, page, scratch }) => {
    const alpha: string = writeProject(scratch);
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);
    await typeIntoEditor(page, 'unsaved');

    fs.writeFileSync(alpha, 'export const changedOutside = 2;\n');
    const asked: Page = await modalWindow(app);
    await asked.getByRole('button', { name: 'Keep my version' }).click();
    await expect.poll((): number => app.windows().filter(isModalWindow).length).toBe(0);

    await expect(editorLines(page)).toContainText('unsaved');
    await (await ribbonButton(page, 'Save')).click();
    await expect(documentTab(page, 'alpha.ts').locator('.dock-tab__dirty')).toBeHidden();
    expect(fs.readFileSync(alpha, 'utf8')).toContain('unsaved');
  });

  test('externalDelete_marksTheDocument_andTheFileComingBackClearsIt (#1598)', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);
    const mark: Locator = documentTab(page, 'alpha.ts').locator('.dock-tab__deleted');
    await expect(mark).toBeHidden();

    fs.rmSync(alpha);

    await expect(mark).toBeVisible();
    await expect(page.locator('.code-deleted')).toBeVisible();
    // The document keeps its text, and the tab stays open.
    await expect(editorLines(page)).toContainText('alpha');

    fs.writeFileSync(alpha, 'export const alpha = 1;\n');

    await expect(mark).toBeHidden();
    await expect(page.locator('.code-deleted')).toBeHidden();
  });

  test('externalDelete_ofTheFolder_thenSave_putsBothBack (#1598)', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);
    await openFolderFromWelcome(app, page, scratch);
    await openAlpha(page, alpha);

    fs.rmSync(path.dirname(alpha), { recursive: true });
    await expect(documentTab(page, 'alpha.ts').locator('.dock-tab__deleted')).toBeVisible();
    await typeIntoEditor(page, 'kept');
    await (await ribbonButton(page, 'Save')).click();

    await expect(documentTab(page, 'alpha.ts').locator('.dock-tab__deleted')).toBeHidden();
    expect(fs.readFileSync(alpha, 'utf8')).toContain('kept');
  });

  test('externalChange_aboveTheCaret_keepsTheCaretAndABreakpointOnTheirText_asOneUndoStep (#1598)', async ({
    app,
    page,
    scratch,
  }) => {
    const alpha: string = writeProject(scratch);
    fs.writeFileSync(alpha, 'const one = 1;\nconst two = 2;\nconst three = 3;\n');
    await openFolderFromWelcome(app, page, scratch);
    await explorerRow(page, path.dirname(alpha)).click();
    await explorerRow(page, alpha).dblclick();
    // Kept, not previewed: the first click of a double-click previews the file, and keeping it may
    // render its editor afresh, so nothing is measured until it is kept.
    await expect(documentTab(page, 'alpha.ts')).not.toHaveClass(/dock-tab--preview/);
    // Everything is found in the editor showing the file, never another one on the page.
    const editor: Locator = page.locator('.monaco-editor:visible', {
      has: page.locator('.view-line', { hasText: 'const three' }),
    });
    const three: Locator = editor.locator('.view-line', { hasText: 'const three' });
    await expect(three).toBeVisible();
    // A breakpoint on the third line, from its glyph margin, and the caret at that line's end.
    const glyphMargin: Locator = editor.locator('.glyph-margin');
    const marginBox: Box = await boxOf(glyphMargin);
    const lineBox: Box = await boxOf(three);
    await page.mouse.click(marginBox.x + marginBox.width / 2, lineBox.y + lineBox.height / 2);
    const glyph: Locator = editor.locator('.breakpoint-glyph');
    await expect(glyph).toBeVisible();
    await three.click();
    await page.keyboard.press('End');

    fs.writeFileSync(alpha, 'const zero = 0;\nconst one = 1;\nconst two = 2;\nconst three = 3;\n');
    await expect(editor.locator('.view-lines')).toContainText('const zero');

    // Both followed the line down rather than staying on the third.
    await expect
      .poll(async (): Promise<number> => middleOf(await boxOf(glyph)))
      .toBeCloseTo(middleOf(await boxOf(three)), -1);
    const caret: Locator = editor.locator('.cursors-layer .cursor');
    expect(middleOf(await boxOf(caret))).toBeCloseTo(middleOf(await boxOf(three)), -1);

    // The breakpoint itself moved, not just its glyph: a click on the glyph takes it away rather than
    // adding a second.
    await page.mouse.click(marginBox.x + marginBox.width / 2, middleOf(await boxOf(three)));
    await expect(editor.locator('.breakpoint-glyph')).toHaveCount(0);

    // The reload is an undo step of its own: one undo takes it back, whole.
    await three.click();
    await page.keyboard.press(`${MOD}+z`);
    await expect(editor.locator('.view-lines')).not.toContainText('const zero');
    await expect(editor.locator('.view-lines')).toContainText('const three');
  });

  test.describe('closing a document with unsaved changes', () => {
    test('cancel_keepsTheDocumentAndItsChanges', async ({ app, page, scratch }) => {
      const alpha: string = writeProject(scratch);
      await openFolderFromWelcome(app, page, scratch);
      await openAlpha(page, alpha);
      await typeIntoEditor(page, 'unsaved');
      await answerMessageBoxWith(app, 'Cancel');

      await documentTab(page, 'alpha.ts').hover();
      await documentTab(page, 'alpha.ts').getByRole('button', { name: 'Close' }).click();

      await expect
        .poll((): Promise<readonly string[]> => messageBoxesAsked(app))
        .toEqual(['Do you want to save changes to "alpha.ts"?']);
      await expect(documentTab(page, 'alpha.ts')).toBeVisible();
      await expect(editorLines(page)).toContainText('unsaved');
      // Saved here only so the application can close without a prompt of its own.
      await (await ribbonButton(page, 'Save')).click();
      await expect(documentTab(page, 'alpha.ts').locator('.dock-tab__dirty')).toBeHidden();
    });

    test('dontSave_closesIt_andLeavesTheFileAsItWas', async ({ app, page, scratch }) => {
      const alpha: string = writeProject(scratch);
      await openFolderFromWelcome(app, page, scratch);
      await openAlpha(page, alpha);
      await typeIntoEditor(page, 'unsaved');
      await answerMessageBoxWith(app, "Don't Save");

      await documentTab(page, 'alpha.ts').hover();
      await documentTab(page, 'alpha.ts').getByRole('button', { name: 'Close' }).click();

      await expect(documentTab(page, 'alpha.ts')).toBeHidden();
      expect(fs.readFileSync(alpha, 'utf8')).toBe('export const alpha = 1;\n');
    });

    test('save_writesTheFile_andCloses', async ({ app, page, scratch }) => {
      const alpha: string = writeProject(scratch);
      await openFolderFromWelcome(app, page, scratch);
      await openAlpha(page, alpha);
      await typeIntoEditor(page, 'unsaved');
      await answerMessageBoxWith(app, 'Save');

      await documentTab(page, 'alpha.ts').hover();
      await documentTab(page, 'alpha.ts').getByRole('button', { name: 'Close' }).click();

      await expect(documentTab(page, 'alpha.ts')).toBeHidden();
      expect(fs.readFileSync(alpha, 'utf8')).toContain('unsaved');
    });
  });
});
