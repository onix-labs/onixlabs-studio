import * as fs from 'node:fs';
import * as path from 'node:path';
import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  documentTab,
  explorerRow,
  MOD,
  modalWindow,
  openFolderFromWelcome,
  openTabFromWelcome,
  ribbonButton,
} from './helpers';

/**
 * A file in conventions other than the editor's defaults: front matter, `-` bullets, a `---`
 * divider, tilde fences and CRLF line endings, with a diagram and an HTML image to edit.
 */
const NOTES: string = [
  '---',
  'title: Notes',
  'tags: [a, b]',
  '---',
  '',
  '# Notes',
  '',
  'Edit me',
  '',
  '- one',
  '- two',
  '',
  '---',
  '',
  '~~~js',
  'const a_b = 1;',
  '~~~',
  '',
  '~~~mermaid',
  'graph TD',
  '  A --> B',
  '~~~',
  '',
  '<img src="pic.png" width="100">',
  '',
].join('\r\n');

/**
 * Opens the notes file in a folder, in the markdown editor.
 * @param app The launched application.
 * @param page The main application window.
 * @param scratch The folder.
 * @returns Returns the file's path and the editor.
 */
async function openNotes(
  app: Parameters<typeof openFolderFromWelcome>[0],
  page: Page,
  scratch: string,
): Promise<{ file: string; editor: Locator }> {
  const file: string = path.join(scratch, 'NOTES.md');
  fs.writeFileSync(file, NOTES);
  await openFolderFromWelcome(app, page, scratch);
  await explorerRow(page, file).dblclick();
  const editor: Locator = page.locator('app-markdown-editor .ProseMirror');
  await expect(editor).toContainText('Edit me');
  return { file, editor };
}

/**
 * Saves the document from the keyboard, and waits for its tab to read as saved.
 * @param page The main application window.
 */
async function save(page: Page): Promise<void> {
  await page.keyboard.press(`${MOD}+s`);
  await expect(documentTab(page, 'NOTES.md').locator('.dock-tab__dirty')).toBeHidden();
}

/**
 * The markdown editor writes a file back as the file was written, and keeps edits made in its
 * diagram and HTML block editors (#1608).
 */
test.describe('markdown fidelity', () => {
  test('oneCharacterTyped_changesOnlyThatLine_ofACrlfFileWithFrontMatter', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor } = await openNotes(app, page, scratch);
    await expect(editor.locator('pre.front-matter')).toContainText('title: Notes');

    await editor.locator('p', { hasText: 'Edit me' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await save(page);

    expect(fs.readFileSync(file, 'utf8')).toBe(NOTES.replace('Edit me', 'Edit me!'));
  });

  test('diagramAndHtmlImageEdits_areSaved_andSurviveAReopen', async ({ app, page, scratch }) => {
    const { file, editor } = await openNotes(app, page, scratch);

    await editor.locator('.mermaid-block.rendered').click();
    await page.locator('textarea.mermaid-editor').fill('graph TD\n  A --> C');
    await editor.locator('p', { hasText: 'Edit me' }).click();
    await editor.locator('.html-image-block.rendered').click();
    await page.locator('textarea.html-image-editor').fill('<img src="pic.png" width="240">');
    await editor.locator('p', { hasText: 'Edit me' }).click();
    await save(page);

    const saved: string = NOTES.replace('A --> B', 'A --> C').replace('width="100"', 'width="240"');
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);

    // Reopened from the disk, the document shows the edits.
    await documentTab(page, 'NOTES.md').hover();
    await documentTab(page, 'NOTES.md').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(documentTab(page, 'NOTES.md')).toBeHidden();
    await explorerRow(page, file).dblclick();
    await expect(editor.locator('.mermaid-block')).toHaveAttribute(
      'data-value',
      'graph TD\n  A --> C',
    );
    await expect(editor.locator('.html-image-block')).toHaveAttribute(
      'data-value',
      '<img src="pic.png" width="240">',
    );
  });

  test('oneRowTable_fromTheTableDialog_savesAsAHeaderOnlyTable (#1660)', async ({
    app,
    page,
    scratch,
  }) => {
    // The Table dialog is the markdown tab's; a file in a workspace has the tool strip instead.
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    const editor: Locator = page.locator('app-markdown-view .ProseMirror[contenteditable="true"]');
    await editor.click();
    await page.keyboard.type('Before');

    await (await ribbonButton(page, 'Table')).click();
    const dialog: Page = await modalWindow(app);
    await dialog.getByRole('spinbutton', { name: 'Rows' }).fill('1');
    await dialog.getByRole('spinbutton', { name: 'Columns' }).fill('2');
    await dialog.getByRole('button', { name: 'Insert', exact: true }).click();
    await expect(editor.locator('table tr')).toHaveCount(1);
    await editor.locator('th').first().click();
    await page.keyboard.type('Name');
    await expect(editor.locator('th').first()).toHaveText('Name');

    const file: string = path.join(scratch, 'TABLE.md');
    await app.evaluate(({ dialog: native }, target: string): void => {
      (native as unknown as { showSaveDialog: unknown }).showSaveDialog = (): Promise<unknown> =>
        Promise.resolve({ canceled: false, filePath: target });
    }, file);
    await page.keyboard.press(`${MOD}+s`);
    await expect.poll((): boolean => fs.existsSync(file)).toBe(true);

    // GFM reads a header row and its delimiter row as a whole table.
    await expect
      .poll((): string => fs.readFileSync(file, 'utf8'))
      .toMatch(/^Before\n\n\| Name \| +\|\n\| :-+ \| :-+ \|\n/);
  });
});
