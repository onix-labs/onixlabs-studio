import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { isModalWindow, modalWindow } from './helpers';
import { adoptFakeHarnessConnection, seedFakeHarness } from './seeded-installs';

/**
 * The markdown editor shows exactly one caret, wherever it is and however it blinks (#1607). Several
 * things can draw one — the browser, the drawn caret of the non-Blink styles, Crepe's virtual cursor,
 * a fence's Monaco, the gap cursor and the drop indicator — so a tour of the places a caret goes
 * counts them after every step, in the main window, the Markdown Prompt Editor's modal and a tab moved
 * to a window of its own, with the main window holding a selection of its own while the others are
 * toured: the case that put a second caret in a child window.
 */

/**
 * Identifies one of the things that can draw a caret.
 */
type CaretKind = 'native' | 'drawn' | 'virtual' | 'gap' | 'monaco' | 'drop';

/**
 * Identifies a blinking style of the Markdown editor's caret.
 */
type BlinkingStyle = 'blink' | 'smooth' | 'phase' | 'expand' | 'solid';

const STYLES: readonly BlinkingStyle[] = ['blink', 'smooth', 'phase', 'expand', 'solid'];

/**
 * Holds the styles toured in the other windows: the browser's caret and one drawn caret, which is
 * every way a caret is made there.
 */
const CHILD_WINDOW_STYLES: readonly BlinkingStyle[] = ['blink', 'smooth'];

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
 * Lists every caret showing in a window, by what draws it. A caret counts by its state rather than
 * its pixels, so a blink's off phase does not hide it.
 * @param window The window.
 * @returns Returns what draws each caret showing.
 */
function caretsIn(window: Page): Promise<readonly CaretKind[]> {
  return window.evaluate((): CaretKind[] => {
    const found: CaretKind[] = [];
    const shown: (element: Element) => boolean = (element: Element): boolean =>
      getComputedStyle(element).display !== 'none';
    const painted: (element: Element) => boolean = (element: Element): boolean => {
      const colour: string = getComputedStyle(element).caretColor;
      return colour !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(colour);
    };
    for (const caret of document.querySelectorAll('.markdown-caret')) {
      if (shown(caret)) {
        found.push('drawn');
      }
    }
    for (const caret of document.querySelectorAll(
      '.ProseMirror-focused .prosemirror-virtual-cursor',
    )) {
      if (shown(caret)) {
        found.push('virtual');
      }
    }
    for (const caret of document.querySelectorAll('.ProseMirror-gapcursor')) {
      if (shown(caret)) {
        found.push('gap');
      }
    }
    for (const caret of document.querySelectorAll('.crepe-drop-cursor')) {
      if (shown(caret)) {
        found.push('drop');
      }
    }
    for (const caret of document.querySelectorAll(
      '.monaco-editor.focused .cursors-layer .cursor',
    )) {
      if (shown(caret)) {
        found.push('monaco');
      }
    }
    // The editor's elements can come from the main window's script, so they are told apart by their
    // tag rather than by the window's own element classes.
    const active: Element | null = document.activeElement;
    const field: (HTMLInputElement | HTMLTextAreaElement) | null =
      active !== null && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
        ? (active as HTMLInputElement)
        : null;
    if (field !== null) {
      // Monaco takes its keys through a hidden text area, and draws its cursor itself.
      if (
        field.closest('.monaco-editor') === null &&
        painted(field) &&
        field.selectionStart === field.selectionEnd
      ) {
        found.push('native');
      }
    } else if (active !== null && (active as HTMLElement).isContentEditable) {
      const selection: Selection | null = document.getSelection();
      const at: Node | null = selection?.focusNode ?? null;
      const holder: Element | null =
        at === null ? null : at.nodeType === Node.ELEMENT_NODE ? (at as Element) : at.parentElement;
      if (selection?.isCollapsed === true && holder !== null && painted(holder)) {
        found.push('native');
      }
    }
    return found;
  });
}

/**
 * Waits for exactly one caret to show, drawn by what is expected.
 * @param window The window.
 * @param kind What should draw it.
 * @param step The step of the tour, named in a failure.
 */
async function expectOneCaret(window: Page, kind: CaretKind, step: string): Promise<void> {
  await expectCarets(window, [kind], step);
}

/**
 * Waits for the carets showing to be exactly those expected.
 * @param window The window.
 * @param kinds What should draw each caret.
 * @param step The step of the tour, named in a failure.
 */
async function expectCarets(
  window: Page,
  kinds: readonly CaretKind[],
  step: string,
): Promise<void> {
  await expect
    .poll((): Promise<readonly CaretKind[] | string> => steadyCaretsIn(window), { message: step })
    .toEqual(kinds);
}

/**
 * Lists the carets showing in a window, read twice a moment apart, so that a step cannot pass on a
 * passing moment: a caret that a mount or a focus change is about to add or take away is caught.
 * @param window The window.
 * @returns Returns what draws each caret, or how the carets changed between the readings.
 */
async function steadyCaretsIn(window: Page): Promise<readonly CaretKind[] | string> {
  const first: readonly CaretKind[] = await caretsIn(window);
  await window.waitForTimeout(100);
  const second: readonly CaretKind[] = await caretsIn(window);
  return first.join() === second.join()
    ? second
    : `changing: [${first.join()}] then [${second.join()}]`;
}

/**
 * Pastes markdown into an editor the way the clipboard does, which the editor parses as markdown.
 * @param editor The editor's document.
 * @param markdown The markdown.
 */
async function pasteMarkdown(editor: Locator, markdown: string): Promise<void> {
  await editor.click();
  await editor.evaluate((element: Element, text: string): void => {
    const data: DataTransfer = new DataTransfer();
    data.setData('text/plain', text);
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, markdown);
  await expect(editor.getByRole('table')).toBeVisible();
}

/**
 * Walks a caret through prose, a mark's edge, a gap cursor, a table cell, into and out of a fence,
 * the fence's language field and the link tooltip, expecting exactly one caret at every step.
 * @param window The window the editor is in.
 * @param host The editor's component.
 * @param style The caret's blinking style.
 */
async function tour(window: Page, host: Locator, style: BlinkingStyle): Promise<void> {
  const own: CaretKind = style === 'blink' ? 'native' : 'drawn';
  const editor: Locator = host.locator('.ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible();
  await pasteMarkdown(editor, TOUR_DOCUMENT);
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
}

/**
 * Sets settings and reloads, so the welcome screen opens again under them.
 * @param app The launched application.
 * @param page The main window.
 * @param settings The settings to set.
 * @returns Returns the fresh welcome screen.
 */
async function withSettings(
  app: ElectronApplication,
  page: Page,
  settings: Readonly<Record<string, unknown>>,
): Promise<Page> {
  await page.evaluate((extra: Readonly<Record<string, unknown>>): void => {
    const stored: Record<string, unknown> = JSON.parse(
      localStorage.getItem('settings') ?? '{}',
    ) as Record<string, unknown>;
    localStorage.setItem('settings', JSON.stringify({ ...stored, ...extra }));
  }, settings);
  const stale: readonly Page[] = app.windows().filter(isModalWindow);
  await page.reload();
  return modalWindow(app, stale);
}

/**
 * Selects text in a window, so it holds a selection of its own while another window is toured.
 * @param window The window.
 */
async function holdASelection(window: Page): Promise<void> {
  await window.evaluate((): void => {
    const range: Range = document.createRange();
    range.selectNodeContents(document.body);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await expectASelectionHeld(window);
}

/**
 * Expects a window to hold a selection that is not empty.
 * @param window The window.
 */
async function expectASelectionHeld(window: Page): Promise<void> {
  expect(await window.evaluate((): boolean => document.getSelection()?.isCollapsed === false)).toBe(
    true,
  );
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

  for (const style of CHILD_WINDOW_STYLES) {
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
  for (const style of CHILD_WINDOW_STYLES) {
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
