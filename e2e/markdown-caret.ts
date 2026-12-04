import { Page } from '@playwright/test';
import { expect } from './fixtures';

/**
 * Counts the carets showing in a window holding a markdown editor (#1607, #1609). Several things can
 * draw one — the browser, the drawn caret of the non-Blink styles, Crepe's virtual cursor, a fence's
 * Monaco, the gap cursor and the drop indicator — and the editor must show exactly one wherever the
 * keyboard is. Shared by the caret tour and the suites that need to check it along the way.
 */

/**
 * Identifies one of the things that can draw a caret.
 */
export type CaretKind = 'native' | 'drawn' | 'virtual' | 'gap' | 'monaco' | 'drop';

/**
 * Identifies a blinking style of the Markdown editor's caret.
 */
export type BlinkingStyle = 'blink' | 'smooth' | 'phase' | 'expand' | 'solid';

/**
 * Holds every blinking style: `blink` is the browser's own caret, the rest are drawn by the editor.
 */
export const STYLES: readonly BlinkingStyle[] = ['blink', 'smooth', 'phase', 'expand', 'solid'];

/**
 * Lists every caret showing in a window, by what draws it. A caret counts by its state rather than
 * its pixels, so a blink's off phase does not hide it.
 * @param window The window.
 * @returns Returns what draws each caret showing.
 */
export function caretsIn(window: Page): Promise<readonly CaretKind[]> {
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
export async function expectOneCaret(window: Page, kind: CaretKind, step: string): Promise<void> {
  await expectCarets(window, [kind], step);
}

/**
 * Waits for the carets showing to be exactly those expected.
 * @param window The window.
 * @param kinds What should draw each caret.
 * @param step The step of the tour, named in a failure.
 */
export async function expectCarets(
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
export async function steadyCaretsIn(window: Page): Promise<readonly CaretKind[] | string> {
  const first: readonly CaretKind[] = await caretsIn(window);
  await window.waitForTimeout(100);
  const second: readonly CaretKind[] = await caretsIn(window);
  return first.join() === second.join()
    ? second
    : `changing: [${first.join()}] then [${second.join()}]`;
}

/**
 * Selects text in a window, so it holds a selection of its own while another window is toured.
 * @param window The window.
 */
export async function holdASelection(window: Page): Promise<void> {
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
export async function expectASelectionHeld(window: Page): Promise<void> {
  expect(await window.evaluate((): boolean => document.getSelection()?.isCollapsed === false)).toBe(
    true,
  );
}
