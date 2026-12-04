import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { MOD, modalWindow } from './helpers';
import {
  BlinkingStyle,
  CaretKind,
  expectASelectionHeld,
  expectCarets,
  expectOneCaret,
  holdASelection,
  STYLES,
} from './markdown-caret';
import { pasteMarkdown, withSettings } from './markdown-editor';
import { adoptFakeHarnessConnection, seedFakeHarness } from './seeded-installs';

/**
 * The markdown editor shows exactly one caret, wherever it is and however it blinks (#1607, #1609).
 * Several things can draw one — the browser, the drawn caret of the non-Blink styles, Crepe's virtual
 * cursor, a fence's Monaco, the gap cursor and the drop indicator — so a tour of the places a caret
 * goes counts them after every step, for every blinking style, in the main window, the Markdown Prompt
 * Editor's modal and a tab moved to a window of its own, with the main window holding a selection of
 * its own while the others are toured: the case that put a second caret in a child window.
 *
 * The agent's message box is a plain text box, not a markdown editor, so it has no tour of its own:
 * its Write in Markdown button opens the modal toured here.
 */

/**
 * Holds the document the tour walks: a divider first, so that a gap cursor has a place to go, then
 * prose with a mark and a link, a table, a fence and prose after it.
 */
const TOUR_DOCUMENT: string = [
  '---',
  '',
  'Plain **bold** and [a link](https://example.com) here.',
  '',
  '| A | B |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '```js',
  'const x = 1;',
  '```',
  '',
  'After the fence.',
  '',
].join('\n');

/**
 * Walks a caret through prose, a mark's edge, a gap cursor, a table cell, into and out of a fence,
 * the fence's language field and the link tooltip, then through typing, undo and redo, select-all and
 * a fence left by ⌘Enter, expecting exactly one caret at every step.
 * @param window The window the editor is in.
 * @param host The editor's component.
 * @param style The caret's blinking style.
 */
async function tour(window: Page, host: Locator, style: BlinkingStyle): Promise<void> {
  const own: CaretKind = style === 'blink' ? 'native' : 'drawn';
  const editor: Locator = host.locator('.ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible();
  await pasteMarkdown(editor, TOUR_DOCUMENT, editor.getByRole('table'));
  const prose: Locator = editor.locator('p', { hasText: 'Plain' });

  await prose.click();
  await expectOneCaret(window, own, 'in prose');

  // At the end of the bold, the arrows stop once to choose whether typing is bold. The caret is placed
  // by a click rather than walked there, so no key races the browser's own caret movement.
  const bold: Locator = editor.locator('strong');
  const boldBox: { width: number; height: number } | null = await bold.boundingBox();
  await bold.click({ position: { x: (boldBox?.width ?? 1) - 1, y: (boldBox?.height ?? 2) / 2 } });
  await expectOneCaret(window, own, 'at the edge of a mark, inside it');
  await window.keyboard.type('Y');
  await expect(bold).toHaveText('boldY');
  await window.keyboard.press('Backspace');
  await window.keyboard.press('ArrowRight');
  await expectOneCaret(window, own, 'at the edge of a mark, stepped out of it');
  await window.keyboard.type('X');
  await expect(bold).toHaveText('bold');
  await expect(prose).toContainText('boldX and');
  // Back over the X arrives at the edge outside the bold; the next Left steps into it.
  await window.keyboard.press('ArrowLeft');
  await window.keyboard.press('ArrowLeft');
  await expectOneCaret(window, own, 'at the edge of a mark, stepped back into it');
  await window.keyboard.type('Z');
  await expect(bold).toHaveText('boldZ');
  await expect(prose).toContainText('boldZX and');
  await window.keyboard.press('Backspace');
  await window.keyboard.press('Delete');
  await expect(prose).toContainText('bold and');

  await window.keyboard.press('Home');
  await window.keyboard.press('ArrowUp');
  await window.keyboard.press('ArrowUp');
  await expectOneCaret(window, 'gap', 'at a gap cursor');

  // A click from outside a cell selects the cell, which shows no caret; the next puts the caret in it.
  const cell: Locator = editor.getByRole('cell', { name: '1', exact: true });
  await cell.click();
  await expectCarets(window, [], 'on a selected table cell');
  await cell.click();
  await expectOneCaret(window, own, 'in a table cell');

  await host.locator('.milkdown-monaco-code-block').getByText('const x = 1;').click();
  await expectOneCaret(window, 'monaco', 'into a fence');

  await window.keyboard.press('End');
  await window.keyboard.press('ArrowDown');
  await expectOneCaret(window, own, 'out of a fence');

  // Up from the start of the line below the fence goes back in.
  await window.keyboard.press('ArrowUp');
  await expectOneCaret(window, 'monaco', 'back into a fence from the line below');
  await window.keyboard.press('ArrowDown');
  await expectOneCaret(window, own, 'out of the fence again');

  await host.locator('.milkdown-monaco-code-block__language').click();
  await expectOneCaret(window, 'native', 'in the fence language field');

  // The link's preview offers its editor only while the document has focus.
  await prose.click();
  await expectOneCaret(window, own, 'back in prose');
  await editor.locator('a', { hasText: 'a link' }).hover();
  await window.locator('.milkdown-link-preview .link-edit-button').click();
  await expect(window.locator('.milkdown-link-edit input')).toBeFocused();
  await expectOneCaret(window, 'native', 'in the link tooltip');

  await prose.click();
  await expect(window.locator('.milkdown-link-edit input')).toBeHidden();
  await expectOneCaret(window, own, 'back from the link tooltip');

  // Typing, undoing it and redoing it each leave the one caret where the typing was.
  await prose.click();
  await window.keyboard.press('End');
  await window.keyboard.type('Q');
  await expect(prose).toContainText('here.Q');
  await expectOneCaret(window, own, 'after typing');
  await window.keyboard.press(`${MOD}+z`);
  await expect(prose).not.toContainText('here.Q');
  await expectOneCaret(window, own, 'after undo');
  await window.keyboard.press(`${MOD}+Shift+z`);
  await expect(prose).toContainText('here.Q');
  await expectOneCaret(window, own, 'after redo');
  await window.keyboard.press('Backspace');

  // Everything selected shows no caret; an arrow collapses the selection to one.
  await window.keyboard.press(`${MOD}+a`);
  await expectCarets(window, [], 'with everything selected');
  await window.keyboard.press('ArrowRight');
  await expectOneCaret(window, own, 'collapsed after select-all');

  // ⌘Enter leaves a fence for the line after it.
  await host.locator('.milkdown-monaco-code-block').getByText('const x = 1;').click();
  await expectOneCaret(window, 'monaco', 'into a fence again');
  await window.keyboard.press(`${MOD}+Enter`);
  await expectOneCaret(window, own, 'out of a fence by ⌘Enter');
}

test.describe('one markdown caret in the main window (#1607)', () => {
  for (const style of STYLES) {
    test(`${style}_showsOneCaret_atEveryStepOfTheTour`, async ({ app, page }) => {
      const welcome: Page = await withSettings(app, page, {
        'markdownEditor.cursorBlinking': style,
      });
      await welcome.getByText('New Markdown File').click();

      await tour(page, page.locator('app-markdown-view app-markdown-editor'), style);
    });
  }
});

test.describe('one markdown caret in the prompt editor modal (#1607)', () => {
  test.use({ seedUserData: { write: (dir: string): void => seedFakeHarness(dir) } });

  for (const style of STYLES) {
    test(`${style}_showsOneCaret_whileTheMainWindowHoldsASelection`, async ({ app, page }) => {
      // The connection first: adopting it replaces the settings.
      await adoptFakeHarnessConnection(await modalWindow(app));
      const welcome: Page = await withSettings(app, page, {
        'markdownEditor.cursorBlinking': style,
      });
      await welcome.getByText('New Agent').click();
      const chat: Locator = page.locator('app-agent-chat');
      await expect(chat.getByRole('textbox', { name: 'Message the agent' })).toBeVisible();

      await holdASelection(page);
      const opened: Promise<Page> = modalWindow(app, [welcome]);
      // Opened from the keyboard: a click would put the main window's selection down where it lands.
      await chat.getByRole('button', { name: 'Write in Markdown' }).focus();
      await page.keyboard.press('Enter');
      const modal: Page = await opened;
      await expectASelectionHeld(page);

      await tour(modal, modal.locator('app-markdown-editor'), style);
    });
  }
});

test.describe('one markdown caret in a tab moved to its own window (#1607)', () => {
  for (const style of STYLES) {
    test(`${style}_showsOneCaret_whileTheMainWindowHoldsASelection`, async ({ app, page }) => {
      const welcome: Page = await withSettings(app, page, {
        'application.tabWindows': true,
        'markdownEditor.cursorBlinking': style,
      });
      await welcome.getByText('New Markdown File').click();
      await expect(page.locator('app-markdown-view')).toBeVisible();
      // A window keeps at least one tab, so the moved one has company.
      await page.getByRole('button', { name: 'Welcome' }).click();
      await (await modalWindow(app)).getByText('New Code File').click();
      await expect(page.locator('app-code-view')).toBeVisible();

      const opened: Promise<Page> = app.waitForEvent('window', {
        predicate: (window: Page): boolean => window.url().includes('studio-panel'),
      });
      await page
        .locator('app-title-strip-tab', {
          has: page.locator('[role="tab"][data-tab-type="markdown"]'),
        })
        .click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Open Tab in New Window' }).click();
      const window: Page = await opened;
      await holdASelection(page);

      await tour(window, window.locator('app-markdown-view app-markdown-editor'), style);
      await expectASelectionHeld(page);
    });
  }
});
