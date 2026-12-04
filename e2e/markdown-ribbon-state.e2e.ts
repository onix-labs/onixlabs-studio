import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openTabFromWelcome, setWidth } from './helpers';
import {
  enterFence,
  markdownEditor,
  pasteMarkdown,
  RibbonState,
  ribbonState,
  selectText,
  TextSelectionAt,
} from './markdown-editor';

/**
 * The ribbon follows the selection (#1604, #1609): for each place a selection can be, the toggles
 * pressed and the block the Style field names are exactly those that apply there, read from the real
 * ribbon after the real editor has the selection.
 */

/**
 * A document with one of each thing the ribbon reports, each word in it found once.
 */
const DOCUMENT: string = [
  '# Heading one',
  '',
  '## Heading two',
  '',
  '###### Heading six',
  '',
  'Plain **bolded** *slanted* ~~struck~~ `coded` ***doubled*** **half** and *other* end.',
  '',
  '- bullet item',
  '',
  'Between lists.',
  '',
  '- [ ] task item',
  '',
  'Between again.',
  '',
  '1. numbered item',
  '2. **strong number**',
  '',
  '- outer item',
  '  1. inner numbered',
  '',
  '> quoted line',
  '',
  '> - quoted bullet',
  '',
  '> [!NOTE]',
  '> alert line',
  '',
  '```text',
  'fenced code',
  '```',
  '',
  'The end.',
  '',
].join('\n');

/**
 * Opens a new markdown tab, whose ribbon is the markdown ribbon, and pastes the document into it.
 * @param app The launched application.
 * @param page The main application window.
 * @returns Returns the editor.
 */
async function openRibbonDocument(app: ElectronApplication, page: Page): Promise<Locator> {
  await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
  const editor: Locator = markdownEditor(page);
  await pasteMarkdown(editor, DOCUMENT, editor.locator('p', { hasText: 'The end.' }));
  return editor;
}

/**
 * One row of the matrix: where the selection is, and what the ribbon should show.
 */
interface Row {
  /**
   * Gets the text the selection is placed by.
   */
  readonly text: string;

  /**
   * Gets where the selection goes within the text.
   */
  readonly at: TextSelectionAt;

  /**
   * Gets the toggles that should be pressed, in the ribbon's order.
   */
  readonly pressed: readonly string[];

  /**
   * Gets the block the Style field should name.
   */
  readonly style: string;
}

/**
 * The matrix: each selection, and the ribbon it should give.
 */
const ROWS: readonly Row[] = [
  { text: 'Heading one', at: 'inside', pressed: [], style: 'Heading 1' },
  { text: 'Heading two', at: 'inside', pressed: [], style: 'Heading 2' },
  { text: 'Heading six', at: 'inside', pressed: [], style: 'Heading 6' },
  { text: 'Plain', at: 'inside', pressed: [], style: 'Paragraph' },
  { text: 'Plain', at: 'range', pressed: [], style: 'Paragraph' },
  { text: 'bolded', at: 'inside', pressed: ['Bold'], style: 'Paragraph' },
  { text: 'bolded', at: 'range', pressed: ['Bold'], style: 'Paragraph' },
  { text: 'bolded', at: 'end', pressed: ['Bold'], style: 'Paragraph' },
  { text: 'slanted', at: 'inside', pressed: ['Italic'], style: 'Paragraph' },
  { text: 'struck', at: 'inside', pressed: ['Strike'], style: 'Paragraph' },
  { text: 'coded', at: 'inside', pressed: ['Code'], style: 'Paragraph' },
  { text: 'doubled', at: 'inside', pressed: ['Bold', 'Italic'], style: 'Paragraph' },
  { text: 'doubled', at: 'range', pressed: ['Bold', 'Italic'], style: 'Paragraph' },
  // A range only half bold, or half italic, presses neither.
  { text: 'half and other', at: 'range', pressed: [], style: 'Paragraph' },
  { text: 'bullet item', at: 'inside', pressed: ['Bullets'], style: 'Paragraph' },
  { text: 'task item', at: 'inside', pressed: ['Tasks'], style: 'Paragraph' },
  { text: 'numbered item', at: 'inside', pressed: ['Numbers'], style: 'Paragraph' },
  { text: 'strong number', at: 'inside', pressed: ['Bold', 'Numbers'], style: 'Paragraph' },
  // A numbered list inside a bulleted one presses both.
  { text: 'inner numbered', at: 'inside', pressed: ['Bullets', 'Numbers'], style: 'Paragraph' },
  { text: 'outer item', at: 'inside', pressed: ['Bullets'], style: 'Paragraph' },
  { text: 'quoted line', at: 'inside', pressed: [], style: 'Blockquote' },
  { text: 'quoted bullet', at: 'inside', pressed: ['Bullets'], style: 'Blockquote' },
  { text: 'alert line', at: 'inside', pressed: [], style: 'Note' },
  { text: 'The end', at: 'inside', pressed: [], style: 'Paragraph' },
];

test.describe('markdown ribbon state matrix (#1609)', () => {
  test('everySelection_pressesExactlyWhatAppliesThere', async ({ app, page }) => {
    const editor: Locator = await openRibbonDocument(app, page);
    // Wide enough that no group is scooped into the overflow flyout, where its toggles are not drawn.
    await setWidth(app, page, 1800);
    await expect(page.getByRole('button', { name: 'More ribbon groups' })).toBeHidden();

    for (const row of ROWS) {
      const expected: RibbonState = { pressed: row.pressed, style: row.style };
      await selectText(editor, row.text, row.at);
      await expect
        .poll((): Promise<RibbonState> => ribbonState(page), {
          message: `${row.at} "${row.text}"`,
        })
        .toEqual(expected);
    }

    // Across two list items, what they share: the list, and no mark, though one item is bold.
    await selectText(editor, 'numbered item', 'inside');
    await page.keyboard.press('Shift+ArrowDown');
    await expect
      .poll((): Promise<RibbonState> => ribbonState(page), { message: 'across two items' })
      .toEqual({ pressed: ['Numbers'], style: 'Paragraph' });

    // A caret in a fence's editor: the Style field names the code block, and no mark applies.
    await enterFence(page, editor, 0);
    await expect
      .poll((): Promise<RibbonState> => ribbonState(page), { message: 'in the fence' })
      .toEqual({ pressed: [], style: 'Code Block' });
  });

  test('pressingAToggle_followsTheSelectionItChanged', async ({ app, page }) => {
    const editor: Locator = await openRibbonDocument(app, page);
    await setWidth(app, page, 1800);
    const ribbon: Locator = page.locator('app-markdown-ribbon');

    // Each toggle, pressed on a plain word and then released, is pressed and released in turn.
    for (const [label, tag] of [
      ['Bold', 'strong'],
      ['Italic', 'em'],
      ['Strike', 'del'],
      ['Code', 'code'],
    ] as const) {
      await selectText(editor, 'Plain', 'range');
      await ribbon.getByRole('button', { name: label, exact: true }).click();
      await expect(editor.locator(tag, { hasText: 'Plain' })).toBeVisible();
      await expect
        .poll(async (): Promise<readonly string[]> => (await ribbonState(page)).pressed, {
          message: `${label} pressed`,
        })
        .toEqual([label]);

      await ribbon.getByRole('button', { name: label, exact: true }).click();
      await expect(editor.locator(tag, { hasText: 'Plain' })).toHaveCount(0);
      await expect
        .poll(async (): Promise<readonly string[]> => (await ribbonState(page)).pressed, {
          message: `${label} released`,
        })
        .toEqual([]);
    }
  });
});
