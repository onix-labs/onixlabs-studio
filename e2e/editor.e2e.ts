import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MOD, openTabFromWelcome, ribbonButton } from './helpers';

/**
 * Opens a new markdown file and types one paragraph per entry.
 * @param app The application.
 * @param page The application window.
 * @param paragraphs The paragraphs' text.
 * @returns Returns the editor.
 */
async function writeParagraphs(
  app: ElectronApplication,
  page: Page,
  paragraphs: readonly string[],
): Promise<Locator> {
  await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
  const editor: Locator = page.locator('app-markdown-view .ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(paragraphs.join('\n'));
  await expect(editor.locator('> p')).toHaveText([...paragraphs]);
  return editor;
}

/**
 * The checks a drag by the block handle makes along the way.
 */
interface DragChecks {
  /**
   * Checks made just before the handle is pressed.
   */
  readonly beforePress?: () => void;

  /**
   * Checks made while the block is held over its target.
   */
  readonly whileHeld?: () => Promise<void>;
}

/**
 * Drags a paragraph by its block handle and drops it on the lower half of another, so it lands
 * after that one.
 * @param page The application window.
 * @param editor The editor.
 * @param dragged The dragged paragraph's text.
 * @param target The text of the paragraph it is dropped after.
 * @param checks The checks made along the way.
 */
async function dragByHandle(
  page: Page,
  editor: Locator,
  dragged: string,
  target: string,
  checks: DragChecks = {},
): Promise<void> {
  const block: Locator = editor.locator('> p', { hasText: dragged });
  await block.hover();
  const handle: Locator = page.locator('.milkdown-block-handle .operation-item').last();
  await expect(handle).toBeVisible();
  // The handle follows the pointer on a throttle, and after a drop it is still beside the block
  // dropped: wait until it sits beside this one.
  await expect
    .poll(async (): Promise<boolean> => {
      const at: { y: number; height: number } | null = await handle.boundingBox();
      const beside: { y: number; height: number } | null = await block.boundingBox();
      if (at === null || beside === null) {
        return false;
      }
      const middle: number = at.y + at.height / 2;
      return middle >= beside.y && middle <= beside.y + beside.height;
    })
    .toBe(true);
  const grip: { x: number; y: number; width: number; height: number } | null =
    await handle.boundingBox();
  const over: { x: number; y: number; width: number; height: number } | null = await editor
    .locator('> p', { hasText: target })
    .boundingBox();
  if (grip === null || over === null) {
    throw new Error('The handle or the target has no box');
  }

  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  checks.beforePress?.();
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 8, { steps: 4 });
  await page.mouse.move(over.x + over.width / 2, over.y + over.height * 0.9, { steps: 8 });
  await checks.whileHeld?.();
  await page.mouse.up();
}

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

  test('markdownEditor_paragraphDraggedByItsBlockHandle_opensAGapAndMovesThere', async ({
    app,
    page,
  }) => {
    const editor: Locator = await writeParagraphs(app, page, ['Alpha', 'Bravo', 'Charlie']);

    await dragByHandle(page, editor, 'Alpha', 'Charlie', {
      whileHeld: async (): Promise<void> => {
        // The reorder took the drag over: the held block is the dashed slot, and Crepe's line is gone.
        await expect(page.locator('app-markdown-view .milkdown.cdk-reordering')).toHaveCount(1);
        await expect(editor.locator('.cdk-reorder-dragged')).toHaveText('Alpha');
        await expect(page.locator('app-markdown-view .crepe-drop-cursor')).toBeHidden();
      },
    });

    await expect(editor.locator('> p')).toHaveText(['Bravo', 'Charlie', 'Alpha']);
    await expect(editor.locator('.cdk-reorder-dragged')).toHaveCount(0);
  });

  test('markdownEditor_secondDragStraightAfterTheFirst_isReorderedToo', async ({ app, page }) => {
    const editor: Locator = await writeParagraphs(app, page, ['Alpha', 'Bravo', 'Charlie']);
    await dragByHandle(page, editor, 'Alpha', 'Charlie');
    await expect(editor.locator('> p')).toHaveText(['Bravo', 'Charlie', 'Alpha']);
    const firstDropped: number = Date.now();

    await dragByHandle(page, editor, 'Bravo', 'Alpha', {
      beforePress: (): void => {
        // Within half a second of the first drop, when the old deselect window swallowed the drag.
        expect(Date.now() - firstDropped).toBeLessThan(500);
      },
      whileHeld: async (): Promise<void> => {
        await expect(editor.locator('.cdk-reorder-dragged')).toHaveText('Bravo');
      },
    });

    await expect(editor.locator('> p')).toHaveText(['Charlie', 'Alpha', 'Bravo']);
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
