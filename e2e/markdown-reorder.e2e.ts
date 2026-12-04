import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { explorerRow, openFolderFromWelcome, ribbonButton } from './helpers';

/**
 * A document holding one of each kind of block the handle drags: a paragraph, a list, a fence, a
 * table, an alert and a quote of two paragraphs.
 */
const DOCUMENT: string = [
  '# Reorder',
  '',
  'Alpha',
  '',
  '- one',
  '- two',
  '- three',
  '',
  '```js',
  'const fence = 1;',
  '```',
  '',
  '| head |',
  '| ---- |',
  '| cell |',
  '',
  '> [!NOTE]',
  '> Heads up',
  '',
  '> first quoted',
  '>',
  '> second quoted',
  '',
  'Omega',
  '',
].join('\n');

/**
 * A word found in each top-level block of the document and in no other, in the document's order.
 */
const LANDMARKS: readonly string[] = [
  'Reorder',
  'Alpha',
  'three',
  'fence',
  'cell',
  'Heads up',
  'quoted',
  'Omega',
];

/**
 * Opens the document in a folder, in the markdown editor.
 * @param app The launched application.
 * @param page The main application window.
 * @param scratch The folder.
 * @returns Returns the file's path and the editor.
 */
async function openDocument(
  app: ElectronApplication,
  page: Page,
  scratch: string,
): Promise<{ file: string; editor: Locator }> {
  const file: string = path.join(scratch, 'REORDER.md');
  fs.writeFileSync(file, DOCUMENT);
  await openFolderFromWelcome(app, page, scratch);
  await explorerRow(page, file).dblclick();
  const editor: Locator = page.locator('app-markdown-editor .ProseMirror[contenteditable="true"]');
  await expect(editor).toContainText('Omega');
  await expect(editor.locator('.milkdown-monaco-code-block')).toContainText('fence');
  return { file, editor };
}

/**
 * Reads the order of the document's top-level blocks, each named by its landmark.
 * @param editor The editor.
 * @returns Returns the landmarks, one per top-level block, in the order the blocks are shown.
 */
async function outline(editor: Locator): Promise<readonly string[]> {
  return editor.evaluate(
    (root: Element, landmarks: readonly string[]): string[] =>
      Array.from(root.children).map(
        (child: Element): string =>
          landmarks.find((landmark: string): boolean =>
            (child.textContent ?? '').includes(landmark),
          ) ?? '?',
      ),
    LANDMARKS,
  );
}

/**
 * The element Crepe draws a list item as.
 */
const ITEM: string = '.milkdown-list-item-block';

/**
 * Reads the list's items, in order.
 * @param editor The editor.
 * @returns Returns each item's text, without its bullet.
 */
async function items(editor: Locator): Promise<readonly string[]> {
  return (await editor.locator(ITEM).allTextContents()).map((text: string): string =>
    text.replace(/[^a-z]/gi, ''),
  );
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

  /**
   * The element the handle shows beside, when not the block itself: a quote's first block shares
   * its line with the quote, whose handle Milkdown shows.
   */
  readonly handleBeside?: Locator;

  /**
   * Whether Shift is held through the drag, which drags the whole list, quote or alert.
   */
  readonly shift?: boolean;
}

/**
 * Drags a block by its block handle and drops it on another element: on its lower edge, so it lands
 * after it, or its upper edge, so it lands before it.
 * @param page The application window.
 * @param block The block dragged.
 * @param target The element it is dropped on.
 * @param side Which edge of the target it is dropped on.
 * @param checks The checks made along the way.
 */
async function dragByHandle(
  page: Page,
  block: Locator,
  target: Locator,
  side: 'before' | 'after',
  checks: DragChecks = {},
): Promise<void> {
  // The editor is short: bring the target into view, then the block, which sits near it.
  await target.scrollIntoViewIfNeeded();
  await block.scrollIntoViewIfNeeded();
  await block.hover();
  const handle: Locator = page.locator('.milkdown-block-handle .operation-item').last();
  await expect(handle).toBeVisible();
  // The handle follows the pointer on a throttle, and after a drop it is still beside the block
  // dropped: wait until it sits beside this one.
  await expect
    .poll(async (): Promise<boolean> => {
      const at: { y: number; height: number } | null = await handle.boundingBox();
      const beside: { y: number; height: number } | null = await (
        checks.handleBeside ?? block
      ).boundingBox();
      if (at === null || beside === null) {
        return false;
      }
      const middle: number = at.y + at.height / 2;
      return middle >= beside.y && middle <= beside.y + beside.height;
    })
    .toBe(true);
  const grip: { x: number; y: number; width: number; height: number } | null =
    await handle.boundingBox();
  const over: { x: number; y: number; width: number; height: number } | null =
    await target.boundingBox();
  if (grip === null || over === null) {
    throw new Error('The handle or the target has no box');
  }

  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  checks.beforePress?.();
  await page.mouse.down();
  // After the press: under Playwright a Shift held through the press keeps the drag from starting,
  // and its synthesised drag events carry no modifiers. The reorder follows Shift from the keyboard
  // too, as well as from the press and the drag's start.
  if (checks.shift === true) {
    await page.keyboard.down('Shift');
  }
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 8, { steps: 4 });
  const fraction: number = side === 'after' ? 0.9 : 0.1;
  await page.mouse.move(over.x + over.width / 2, over.y + over.height * fraction, { steps: 8 });
  await checks.whileHeld?.();
  await page.mouse.up();
  if (checks.shift === true) {
    await page.keyboard.up('Shift');
  }
}

/**
 * Checks the reorder has the drag: the held block is the dashed slot, and Crepe's line is hidden.
 * @param page The application window.
 * @param dragged The block expected to be the dashed slot.
 */
async function expectReordering(page: Page, dragged: Locator): Promise<void> {
  await expect(page.locator('app-markdown-editor .milkdown.cdk-reordering')).toHaveCount(1);
  await expect(page.locator('app-markdown-editor .cdk-reorder-dragged')).toHaveCount(1);
  await expect(dragged).toHaveClass(/cdk-reorder-dragged/);
  await expect(page.locator('app-markdown-editor .crepe-drop-cursor')).toBeHidden();
}

/**
 * Checks the reorder has let the drag go: no dashed slot, and nothing marked as reordering.
 * @param page The application window.
 */
async function expectNotReordering(page: Page): Promise<void> {
  await expect(page.locator('app-markdown-editor .milkdown.cdk-reordering')).toHaveCount(0);
  await expect(page.locator('app-markdown-editor .cdk-reorder-dragged')).toHaveCount(0);
}

/**
 * Every kind of block dragged by its real handle reorders with the gap and the dashed slot, nested
 * blocks among the blocks beside them in their own parent (#1605).
 */
test.describe('markdown block reorder', () => {
  test('topLevelParagraph_reordersWithTheDashedSlot', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const alpha: Locator = editor.locator('> p', { hasText: 'Alpha' });

    await dragByHandle(page, alpha, editor.locator('> ul'), 'after', {
      whileHeld: (): Promise<void> => expectReordering(page, alpha),
    });

    await expect
      .poll((): Promise<readonly string[]> => outline(editor))
      .toEqual(['Reorder', 'three', 'Alpha', 'fence', 'cell', 'Heads up', 'quoted', 'Omega']);
    await expectNotReordering(page);
  });

  test('firstAndSecondListItems_eachDragOnlyThemselves_evenInsideHalfASecond', async ({
    app,
    page,
    scratch,
  }) => {
    const { editor } = await openDocument(app, page, scratch);
    const one: Locator = editor.locator(ITEM, { hasText: 'one' });
    const two: Locator = editor.locator(ITEM, { hasText: 'two' });
    const three: Locator = editor.locator(ITEM, { hasText: 'three' });

    // The first item: Milkdown's handle would lift it to the whole list.
    await dragByHandle(page, one, three, 'after', {
      whileHeld: (): Promise<void> => expectReordering(page, one),
    });
    await expect
      .poll((): Promise<readonly string[]> => items(editor))
      .toEqual(['two', 'three', 'one']);
    const firstDropped: number = Date.now();

    // Now first in its turn, straight after the drop.
    await dragByHandle(page, two, one, 'after', {
      beforePress: (): void => {
        // Inside the old deselect window on a quick machine; a slow runner can take longer, which
        // weakens this check without failing it.
        const gap: number = Date.now() - firstDropped;
        test.info().annotations.push({
          type: gap < 500 ? 'timing' : 'timing (slow runner, outside the 500 ms window)',
          description: `second drag pressed ${gap} ms after the first drop`,
        });
      },
      whileHeld: (): Promise<void> => expectReordering(page, two),
    });
    await expect
      .poll((): Promise<readonly string[]> => items(editor))
      .toEqual(['three', 'one', 'two']);

    // The second item.
    await dragByHandle(page, one, three, 'before', {
      whileHeld: (): Promise<void> => expectReordering(page, one),
    });
    await expect
      .poll((): Promise<readonly string[]> => items(editor))
      .toEqual(['one', 'three', 'two']);
    // Only the items moved: the list stayed where it was.
    expect((await outline(editor)).indexOf('three')).toBe(2);
    await expectNotReordering(page);
  });

  test('fence_reordersWithTheDashedSlot', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const fence: Locator = editor.locator('.milkdown-monaco-code-block');

    await dragByHandle(page, fence, editor.locator('> *').filter({ hasText: 'cell' }), 'after', {
      whileHeld: (): Promise<void> => expectReordering(page, fence),
    });

    await expect
      .poll(async (): Promise<number> => (await outline(editor)).indexOf('fence'))
      .toBe(4);
  });

  test('table_reordersWithTheDashedSlot', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const table: Locator = editor.locator('> *').filter({ hasText: 'cell' });

    await dragByHandle(page, table, editor.locator('.milkdown-monaco-code-block'), 'before', {
      whileHeld: (): Promise<void> => expectReordering(page, table),
    });

    await expect.poll(async (): Promise<number> => (await outline(editor)).indexOf('cell')).toBe(3);
  });

  test('alert_reordersWithTheDashedSlot', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const alert: Locator = editor.locator('.github-alert');

    await dragByHandle(page, alert, editor.locator('> blockquote'), 'after', {
      whileHeld: (): Promise<void> => expectReordering(page, alert),
    });

    await expect
      .poll(async (): Promise<number> => (await outline(editor)).indexOf('Heads up'))
      .toBe(6);
  });

  test('quotedBlock_reordersInsideItsQuote', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const first: Locator = editor.locator('blockquote p', { hasText: 'first quoted' });
    const second: Locator = editor.locator('blockquote p', { hasText: 'second quoted' });

    // The quote's first block: the handle beside it means it, not the whole quote.
    await dragByHandle(page, first, second, 'after', {
      handleBeside: editor.locator('> blockquote'),
      whileHeld: (): Promise<void> => expectReordering(page, first),
    });

    await expect(editor.locator('blockquote p')).toHaveText(['second quoted', 'first quoted']);
    expect(await outline(editor)).toEqual(LANDMARKS);

    // The move is one step to undo.
    await (await ribbonButton(page, 'Undo')).click();
    await expect(editor.locator('blockquote p')).toHaveText(['first quoted', 'second quoted']);
  });

  test('shiftDrag_ofAListsFirstItem_movesTheWholeList', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const list: Locator = editor.locator('> ul');

    await dragByHandle(
      page,
      editor.locator(ITEM, { hasText: 'one' }),
      editor.locator('> p', { hasText: 'Alpha' }),
      'before',
      {
        shift: true,
        whileHeld: (): Promise<void> => expectReordering(page, list),
      },
    );

    await expect
      .poll((): Promise<readonly string[]> => outline(editor))
      .toEqual(['Reorder', 'three', 'Alpha', 'fence', 'cell', 'Heads up', 'quoted', 'Omega']);
    expect(await items(editor)).toEqual(['one', 'two', 'three']);
  });

  test('blockDroppedOnAFenceJustEdited_isNotAlsoTypedIntoIt', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const fence: Locator = editor.locator('.milkdown-monaco-code-block');
    // A click brings the fence's Monaco editor up, which on its own takes text dropped on it. It
    // goes again 150 ms after it loses focus, which pressing the handle takes, so the drop most
    // likely lands on the fence's preview; the unit spec covers the drop going no further.
    await fence.click();
    await expect(fence.locator('.monaco-editor')).toBeVisible();
    const table: Locator = editor.locator('> *').filter({ hasText: 'cell' });

    await dragByHandle(page, table, fence, 'before', {
      whileHeld: (): Promise<void> => expectReordering(page, table),
    });

    await expect.poll(async (): Promise<number> => (await outline(editor)).indexOf('cell')).toBe(3);
    const code: string = ((await fence.textContent()) ?? '').replace(/\u00a0/g, ' ');
    expect(code).toContain('const fence = 1;');
    expect(code).not.toContain('cell');
    expect(code).not.toContain('head');
  });

  test('listItem_draggedOutOfItsList_fallsBackToCrepesLine', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);

    await dragByHandle(
      page,
      editor.locator(ITEM, { hasText: 'two' }),
      editor.locator('> p', { hasText: 'Alpha' }),
      'before',
      {
        // Out of its list the move is Crepe's: no gap, no dashed slot, and its line shows instead.
        whileHeld: async (): Promise<void> => {
          await expectNotReordering(page);
          await expect(page.locator('app-markdown-editor .crepe-drop-cursor')).toBeVisible();
        },
      },
    );

    // ProseMirror moved it out: the list it left holds the other two, and it is there once.
    await expect(editor.locator('ul', { hasText: 'three' }).locator(ITEM)).toHaveCount(2);
    await expect(editor.locator(ITEM, { hasText: 'two' })).toHaveCount(1);
    await expect(editor.locator(ITEM)).toHaveCount(3);
    await expectNotReordering(page);
  });

  test('blockDroppedOutsideTheEditor_staysWhereItWas', async ({ app, page, scratch }) => {
    const { editor } = await openDocument(app, page, scratch);
    const alpha: Locator = editor.locator('> p', { hasText: 'Alpha' });

    await dragByHandle(page, alpha, page.locator('app-status-strip-container'), 'after', {});

    await expectNotReordering(page);
    expect(await outline(editor)).toEqual(LANDMARKS);
  });

  test('documentChangedMidDrag_letsTheHeldBlockGo', async ({ app, page, scratch }) => {
    const { file, editor } = await openDocument(app, page, scratch);
    const alpha: Locator = editor.locator('> p', { hasText: 'Alpha' });
    const list: Locator = editor.locator('> ul');

    await dragByHandle(page, alpha, list, 'after', {
      whileHeld: async (): Promise<void> => {
        await expectReordering(page, alpha);
        // An agent, or another program, changes the file while the block is held.
        fs.writeFileSync(file, DOCUMENT.replace('Omega', 'Omega changed'));
        await expect(editor).toContainText('Omega changed');
        const box: { x: number; y: number; width: number; height: number } | null =
          await list.boundingBox();
        if (box !== null) {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
        }
        await expectNotReordering(page);
      },
    });

    await expectNotReordering(page);
    await expect(editor).toContainText('Omega changed');
    // The drop was cancelled: the held block is neither lost nor put in twice.
    await expect(editor.locator('> p', { hasText: 'Alpha' })).toHaveCount(1);
    expect(await outline(editor)).toEqual(LANDMARKS);
  });
});
