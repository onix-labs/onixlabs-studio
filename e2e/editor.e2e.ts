import { Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { MOD, openTabFromWelcome, ribbonButton } from './helpers';

/**
 * Editing flows: typing into the markdown (Milkdown/ProseMirror) and code (Monaco) editors and
 * observing the document react — word count, caret position, and buffer content.
 */
test.describe('editing', () => {
  test('markdownEditor_typing_updatesTheWordCount', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    const editor: Locator = page.locator('app-markdown-view .ProseMirror[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await expect(page.locator('app-status-strip-container')).toContainText('0 words');

    await editor.click();
    await page.keyboard.type('hello brave new world');

    await expect(page.locator('app-status-strip-container')).toContainText('4 words');
    await expect(editor).toContainText('hello brave new world');
  });

  test('markdownEditor_boldInANumberedList_pressesBoldAndNumbers', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    const editor: Locator = page.locator('app-markdown-view .ProseMirror[contenteditable="true"]');
    await expect(editor).toBeVisible();
    const bold: Locator = await ribbonButton(page, 'Bold');
    const numbers: Locator = await ribbonButton(page, 'Numbers');

    await editor.click();
    await page.keyboard.type('1. plain ');
    await expect(numbers).toHaveAttribute('aria-pressed', 'true');
    await expect(bold).toHaveAttribute('aria-pressed', 'false');

    // Toggled at a collapsed caret, bold is only stored until typed: the button follows it anyway.
    await page.keyboard.press(`${MOD}+b`);
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.type('bold');

    await expect(editor.locator('ol strong')).toHaveText('bold');
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await expect(numbers).toHaveAttribute('aria-pressed', 'true');
    await expect(await ribbonButton(page, 'Bullets')).toHaveAttribute('aria-pressed', 'false');
  });

  test('markdownEditor_fenceChosenByItsBlockHandle_isRemovedWholeByDelete', async ({
    app,
    page,
  }) => {
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    const editor: Locator = page.locator('app-markdown-view .ProseMirror[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('Before');
    await page.keyboard.press('Enter');
    // The fence's input rule fires on the space, and the fence's editor takes the keyboard.
    await page.keyboard.type('```ts ');
    const fence: Locator = editor.locator('.milkdown-monaco-code-block');
    await expect(fence.locator('.monaco-editor')).toBeVisible();
    await page.keyboard.type('const a = 1;');
    await expect(fence).toContainText('const a = 1;');

    await fence.hover();
    const handle: Locator = page.locator('.milkdown-block-handle .operation-item').last();
    await expect(handle).toBeVisible();
    await handle.click();
    await page.keyboard.press('Delete');

    await expect(fence).toHaveCount(0);
    await expect(editor).toContainText('Before');
  });

  test('codeEditor_typing_updatesBufferAndCaretPosition', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const monaco: Locator = page.locator('app-code-view .monaco-editor');
    await expect(monaco).toBeVisible();
    await expect(page.locator('app-status-strip-container')).toContainText('Ln 1');

    await monaco.locator('.view-lines').click();
    await page.keyboard.type('const answer = 42;');

    await expect(monaco.locator('.view-lines')).toContainText('const answer = 42;');
    await expect(page.locator('app-status-strip-container')).toContainText('Col 19');
  });
});
