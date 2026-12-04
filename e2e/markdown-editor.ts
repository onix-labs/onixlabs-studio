import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect } from './fixtures';
import {
  documentTab,
  explorerRow,
  isModalWindow,
  MOD,
  modalWindow,
  openFolderFromWelcome,
} from './helpers';

/**
 * Shared helpers for the markdown editor's end-to-end tests (#1609): opening, saving and reopening a
 * file, pasting markdown, placing a selection by its text, reading the ribbon's pressed buttons, and
 * reading where the caret is — in the prose, or in a fence's real Monaco editor. The reorder, caret and
 * fence suites (#1605, #1606, #1607) build on these.
 */

/**
 * A markdown file open in the editor.
 */
export interface OpenMarkdown {
  /**
   * Gets the file's absolute path.
   */
  readonly file: string;

  /**
   * Gets the editor's editable document.
   */
  readonly editor: Locator;
}

/**
 * Finds the editable document of the markdown editor in a window: a file opened from a folder shows
 * in the folder's document well, a new file in a tab of its own, so neither is named.
 * @param page The window.
 * @returns Returns the editor's ProseMirror root.
 */
export function markdownEditor(page: Page): Locator {
  return page.locator('app-markdown-editor .ProseMirror[contenteditable="true"]');
}

/**
 * Writes a markdown file into a folder, opens the folder as the workspace, and opens the file in the
 * markdown editor, waiting until the editor shows a piece of its text.
 * @param app The launched application.
 * @param page The main application window.
 * @param scratch The folder.
 * @param name The file's name.
 * @param content The file's content.
 * @param shows A piece of text the editor shows once the file has loaded.
 * @returns Returns the file's path and the editor.
 */
export async function openMarkdownFile(
  app: ElectronApplication,
  page: Page,
  scratch: string,
  name: string,
  content: string,
  shows: string,
): Promise<OpenMarkdown> {
  const file: string = path.join(scratch, name);
  fs.writeFileSync(file, content);
  await openFolderFromWelcome(app, page, scratch);
  await explorerRow(page, file).dblclick();
  const editor: Locator = markdownEditor(page);
  await expect(editor).toContainText(shows);
  return { file, editor };
}

/**
 * Saves the active document from the keyboard, and waits for its tab to read as saved.
 * @param page The main application window.
 * @param fileName The name on the document's tab.
 */
export async function saveDocument(page: Page, fileName: string): Promise<void> {
  await page.keyboard.press(`${MOD}+s`);
  await expect(documentTab(page, fileName).locator('.dock-tab__dirty')).toBeHidden();
}

/**
 * Closes a document's tab and opens the file again from the File Explorer, so what the editor shows
 * next is read back from the disk.
 * @param page The main application window.
 * @param file The file's absolute path.
 * @param shows A piece of text the editor shows once the file has loaded again.
 * @returns Returns the reopened editor.
 */
export async function reopenFromDisk(page: Page, file: string, shows: string): Promise<Locator> {
  const name: string = path.basename(file);
  await documentTab(page, name).hover();
  await documentTab(page, name).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(documentTab(page, name)).toBeHidden();
  await explorerRow(page, file).dblclick();
  const editor: Locator = markdownEditor(page);
  await expect(editor).toContainText(shows);
  return editor;
}

/**
 * Pastes markdown into an editor the way the clipboard does, which the editor parses as markdown.
 * @param editor The editor's document.
 * @param markdown The markdown.
 * @param shows An element the pasted markdown draws, waited for once it is pasted.
 */
export async function pasteMarkdown(
  editor: Locator,
  markdown: string,
  shows: Locator,
): Promise<void> {
  await editor.click();
  await editor.evaluate((element: Element, text: string): void => {
    const data: DataTransfer = new DataTransfer();
    data.setData('text/plain', text);
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, markdown);
  await expect(shows).toBeVisible();
}

/**
 * Sets settings and reloads, so the welcome screen opens again under them.
 * @param app The launched application.
 * @param page The main window.
 * @param settings The settings to set.
 * @returns Returns the fresh welcome screen.
 */
export async function withSettings(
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
 * Where a selection placed by {@link selectText} goes within the text it names.
 *
 * - `range`: the whole text is selected.
 * - `start`, `end`: a caret just before or just after it.
 * - `inside`: a caret after its first character.
 */
export type TextSelectionAt = 'range' | 'start' | 'end' | 'inside';

/**
 * Selects a piece of text in the editor, the way a pointer or the arrows would leave it, by setting the
 * window's selection: ProseMirror reads the browser's selection back as its own. The text may span
 * several text nodes (a mark's edge), but it must appear in the document exactly once, so a test
 * cannot select a different place by accident.
 * @param editor The editor's document.
 * @param text The text.
 * @param at Where the selection goes within the text.
 */
export async function selectText(
  editor: Locator,
  text: string,
  at: TextSelectionAt = 'range',
): Promise<void> {
  const found: string | null = await editor.evaluate(
    (root: Element, [needle, where]: readonly [string, TextSelectionAt]): string | null => {
      const nodes: Text[] = [];
      const walker: TreeWalker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node: Node | null = walker.nextNode(); node !== null; node = walker.nextNode()) {
        nodes.push(node as Text);
      }
      const whole: string = nodes.map((node: Text): string => node.data).join('');
      const first: number = whole.indexOf(needle);
      if (first < 0) {
        return `"${needle}" is not in the document`;
      }
      if (whole.slice(first + 1).includes(needle)) {
        return `"${needle}" is in the document more than once`;
      }
      /**
       * Finds the text node and offset of a character offset into the document's text. An offset on
       * the boundary of two nodes resolves into the earlier one, as a caret after a mark's last
       * character sits.
       * @param offset The offset into the document's text.
       * @returns Returns the node and the offset within it.
       */
      const locate: (offset: number) => [Text, number] = (offset: number): [Text, number] => {
        let before: number = 0;
        for (const node of nodes) {
          if (offset <= before + node.data.length) {
            return [node, offset - before];
          }
          before += node.data.length;
        }
        const last: Text = nodes[nodes.length - 1];
        return [last, last.data.length];
      };
      const start: number =
        where === 'end' ? first + needle.length : where === 'inside' ? first + 1 : first;
      const end: number = where === 'range' ? first + needle.length : start;
      (root as HTMLElement).focus();
      const range: Range = document.createRange();
      range.setStart(...locate(start));
      range.setEnd(...locate(end));
      const selection: Selection | null = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return null;
    },
    [text, at] as const,
  );
  if (found !== null) {
    throw new Error(found);
  }
}

/**
 * The ribbon's format toggles, by their labels.
 */
export const RIBBON_TOGGLES: readonly string[] = [
  'Bold',
  'Italic',
  'Strike',
  'Code',
  'Bullets',
  'Numbers',
  'Tasks',
];

/**
 * What the markdown ribbon shows for a selection: the toggles pressed, and the Style field's block.
 */
export interface RibbonState {
  /**
   * Gets the labels of the pressed toggles, in the order of {@link RIBBON_TOGGLES}.
   */
  readonly pressed: readonly string[];

  /**
   * Gets the block the Style field shows.
   */
  readonly style: string;
}

/**
 * Reads what the markdown ribbon shows. The ribbon must be wide enough to show every group: a toggle
 * scooped into the overflow flyout is not drawn, and would read as not pressed.
 * @param page The main application window.
 * @returns Returns the pressed toggles and the Style field's block.
 */
export async function ribbonState(page: Page): Promise<RibbonState> {
  const read: RibbonState & { readonly missing: readonly string[] } = await page.evaluate(
    (labels: readonly string[]): RibbonState & { readonly missing: readonly string[] } => {
      const ribbon: Element | null = document.querySelector('app-markdown-ribbon');
      const pressed: string[] = [];
      const missing: string[] = [];
      for (const label of labels) {
        const button: Element | null =
          ribbon?.querySelector(`button[aria-label="${label}"][aria-pressed]`) ??
          Array.from(ribbon?.querySelectorAll('button[aria-pressed]') ?? []).find(
            (candidate: Element): boolean => candidate.textContent?.trim() === label,
          ) ??
          null;
        if (button === null) {
          missing.push(label);
        } else if (button.getAttribute('aria-pressed') === 'true') {
          pressed.push(label);
        }
      }
      const style: string =
        ribbon?.querySelector('select[aria-label="Style"] .dropdown__label')?.textContent?.trim() ??
        '';
      return { pressed, style, missing };
    },
    RIBBON_TOGGLES,
  );
  // A toggle not found would read as not pressed, so a renamed or hidden one fails here instead.
  if (read.missing.length > 0) {
    throw new Error(`The ribbon has no toggle named ${read.missing.join(', ')}`);
  }
  return { pressed: read.pressed, style: read.style };
}

/**
 * Where the keyboard is in a markdown editor's window: in a fence's Monaco editor, in the prose, or
 * elsewhere.
 */
export type CaretPlace =
  | {
      /**
       * Gets the kind: the caret is in a fence's Monaco editor.
       */
      readonly in: 'fence';

      /**
       * Gets the fence's place among the document's fences, from 0.
       */
      readonly fence: number;

      /**
       * Gets the caret's line in the fence, from 1.
       */
      readonly line: number;

      /**
       * Gets the caret's column, from 1.
       */
      readonly column: number;

      /**
       * Gets the selected text, empty for a caret.
       */
      readonly selected: string;
    }
  | {
      /**
       * Gets the kind: the caret is in the prose.
       */
      readonly in: 'prose';

      /**
       * Gets the text of the block the caret is in.
       */
      readonly block: string;
    }
  | {
      /**
       * Gets the kind: the keyboard is somewhere else.
       */
      readonly in: 'elsewhere';
    };

/**
 * Reads where the keyboard is in a window holding a markdown editor. A fence's editor is read through
 * Monaco itself, so its line and column are Monaco's, not guessed from where its caret is drawn.
 * @param window The window.
 * @returns Returns where the caret is.
 */
export function caretPlace(window: Page): Promise<CaretPlace> {
  return window.evaluate((): CaretPlace => {
    /**
     * The parts of a fence's Monaco editor read here.
     */
    interface FenceEditor {
      /**
       * Determines whether the editor has the keyboard.
       * @returns Returns true when it has.
       */
      hasTextFocus(): boolean;

      /**
       * Gets the element the editor is mounted in.
       * @returns Returns the element.
       */
      getContainerDomNode(): HTMLElement;

      /**
       * Gets the caret's position.
       * @returns Returns the line and column, or null for none.
       */
      getPosition(): { lineNumber: number; column: number } | null;

      /**
       * Gets the selection.
       * @returns Returns the selected range, or null for none.
       */
      getSelection(): unknown;

      /**
       * Gets the editor's text model.
       * @returns Returns the model, or null for none.
       */
      getModel(): { getValueInRange(range: unknown): string } | null;
    }
    const monaco: { editor: { getEditors(): readonly FenceEditor[] } } | undefined = (
      window as unknown as { monaco?: { editor: { getEditors(): readonly FenceEditor[] } } }
    ).monaco;
    const focused: FenceEditor | undefined = monaco?.editor
      .getEditors()
      .find((editor: FenceEditor): boolean => editor.hasTextFocus());
    const fence: Element | null =
      focused?.getContainerDomNode().closest('.milkdown-monaco-code-block') ?? null;
    if (focused !== undefined && fence !== null) {
      const fences: Element[] = Array.from(
        fence.closest('.ProseMirror')?.querySelectorAll('.milkdown-monaco-code-block') ?? [],
      );
      const position: { lineNumber: number; column: number } | null = focused.getPosition();
      const selection: unknown = focused.getSelection();
      return {
        in: 'fence',
        fence: fences.indexOf(fence),
        line: position?.lineNumber ?? 0,
        column: position?.column ?? 0,
        selected: selection === null ? '' : (focused.getModel()?.getValueInRange(selection) ?? ''),
      };
    }
    const active: Element | null = document.activeElement;
    if (active?.classList.contains('ProseMirror') === true) {
      const at: Node | null = document.getSelection()?.focusNode ?? null;
      const holder: Element | null =
        at === null ? null : at.nodeType === Node.ELEMENT_NODE ? (at as Element) : at.parentElement;
      const block: Element | null =
        holder?.closest('p, h1, h2, h3, h4, h5, h6, li, td, th') ?? holder;
      return { in: 'prose', block: block?.textContent ?? '' };
    }
    return { in: 'elsewhere' };
  });
}

/**
 * Where a caret in a fence is expected: any part left out may be anything.
 */
export interface FenceCaret {
  /**
   * Gets the caret's line, from 1.
   */
  readonly line?: number;

  /**
   * Gets the caret's column, from 1.
   */
  readonly column?: number;

  /**
   * Gets the selected text, empty for a caret.
   */
  readonly selected?: string;
}

/**
 * Waits for the caret to be in a fence's editor, where expected.
 * @param window The window.
 * @param fence The fence's place among the document's fences, from 0.
 * @param step The step being checked, named in a failure.
 * @param at Where in the fence, as far as it matters.
 * @param timeout How long to wait, in milliseconds, when not the usual.
 */
export async function expectCaretInFence(
  window: Page,
  fence: number,
  step: string,
  at: FenceCaret = {},
  timeout?: number,
): Promise<void> {
  await expect
    .poll((): Promise<CaretPlace> => caretPlace(window), { message: step, timeout })
    .toEqual({
      in: 'fence',
      fence,
      line: at.line ?? expect.any(Number),
      column: at.column ?? expect.any(Number),
      selected: at.selected ?? expect.any(String),
    });
}

/**
 * Waits for the caret to be in the prose, in a block holding a piece of text.
 * @param window The window.
 * @param text A piece of the block's text.
 * @param step The step being checked, named in a failure.
 */
export async function expectCaretInProse(window: Page, text: string, step: string): Promise<void> {
  await expect
    .poll((): Promise<CaretPlace> => caretPlace(window), { message: step })
    .toEqual({ in: 'prose', block: expect.stringContaining(text) });
}

/**
 * Puts the caret of the fence editor that has the keyboard at a line and column, through Monaco.
 * @param window The window.
 * @param line The line, from 1.
 * @param column The column, from 1.
 */
export async function placeFenceCaret(window: Page, line: number, column: number): Promise<void> {
  await window.evaluate(
    ([lineNumber, at]: readonly number[]): void => {
      /**
       * The parts of a fence's Monaco editor used here.
       */
      interface FenceEditor {
        /**
         * Determines whether the editor has the keyboard.
         * @returns Returns true when it has.
         */
        hasTextFocus(): boolean;

        /**
         * Moves the caret.
         * @param position The line and column to move it to.
         */
        setPosition(position: { lineNumber: number; column: number }): void;

        /**
         * Scrolls a position into view.
         * @param position The line and column to show.
         */
        revealPosition(position: { lineNumber: number; column: number }): void;
      }
      const editor: FenceEditor | undefined = (
        window as unknown as { monaco: { editor: { getEditors(): readonly FenceEditor[] } } }
      ).monaco.editor
        .getEditors()
        .find((candidate: FenceEditor): boolean => candidate.hasTextFocus());
      if (editor === undefined) {
        throw new Error('No fence editor has the keyboard');
      }
      editor.setPosition({ lineNumber, column: at });
      editor.revealPosition({ lineNumber, column: at });
    },
    [line, column],
  );
}

/**
 * Enters a fence by clicking its code, and waits for its editor to have the keyboard.
 * @param window The window.
 * @param editor The editor's document.
 * @param fence The fence's place among the document's fences, from 0.
 */
export async function enterFence(window: Page, editor: Locator, fence: number): Promise<void> {
  const block: Locator = editor.locator('.milkdown-monaco-code-block').nth(fence);
  await block.scrollIntoViewIfNeeded();
  await block.locator('.milkdown-monaco-code-block__body').click();
  await expect(block.locator('.monaco-editor.focused')).toBeVisible();
  await expectCaretInFence(window, fence, `entered fence ${fence}`);
}

/**
 * Counts the live Monaco editors in a markdown editor's fences: an idle fence is a static placeholder,
 * so a document holds at most one.
 * @param editor The editor's document.
 * @returns Returns how many fences have a live editor.
 */
export function liveFenceEditors(editor: Locator): Promise<number> {
  return editor.locator('.milkdown-monaco-code-block .monaco-editor').count();
}
