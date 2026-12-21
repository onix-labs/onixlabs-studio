import * as fs from 'node:fs';
import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerMessageBoxWith, documentTab, messageBoxesAsked, MOD } from './helpers';
import { openMarkdownFile, reopenFromDisk, saveDocument, selectText } from './markdown-editor';

/**
 * A Mermaid diagram and an HTML image are atoms: the editor draws them, and edits their source in a
 * text box of their own over the block (#1608, #1609). These edit them for real — committed, cancelled,
 * undone, saved with the box still open — then save, reopen from the disk and compare, with two of each
 * so an edit cannot land on the wrong one.
 */

/**
 * The first diagram's source.
 */
const FIRST_DIAGRAM: string = 'graph TD\n  A --> B';

/**
 * The second diagram's source.
 */
const SECOND_DIAGRAM: string = 'graph LR\n  X --> Y';

/**
 * The first image's markup.
 */
const FIRST_IMAGE: string = '<img src="one.png" width="100">';

/**
 * The second image's markup.
 */
const SECOND_IMAGE: string = '<img src="two.png" width="50">';

/**
 * A file with two diagrams and two images between paragraphs.
 */
const ATOMS: string = [
  '# Atoms',
  '',
  'Edit me',
  '',
  '```mermaid',
  FIRST_DIAGRAM,
  '```',
  '',
  FIRST_IMAGE,
  '',
  'Between the atoms.',
  '',
  '```mermaid',
  SECOND_DIAGRAM,
  '```',
  '',
  SECOND_IMAGE,
  '',
  'The end.',
  '',
].join('\n');

/**
 * The name of the file the suite edits.
 */
const NAME: string = 'ATOMS.md';

/**
 * Finds a diagram block by its place in the document.
 * @param editor The editor's document.
 * @param index The diagram's place, from 0.
 * @returns Returns the block.
 */
function diagram(editor: Locator, index: number): Locator {
  return editor.locator('.mermaid-block').nth(index);
}

/**
 * Finds an HTML image block by its place in the document.
 * @param editor The editor's document.
 * @param index The image's place, from 0.
 * @returns Returns the block.
 */
function image(editor: Locator, index: number): Locator {
  return editor.locator('.html-image-block').nth(index);
}

/**
 * Opens a block's source box by clicking the drawn block, and waits for the box to have the keyboard.
 * @param page The main application window.
 * @param block The block.
 * @param box The class of the block's source box.
 * @returns Returns the source box.
 */
async function openSource(page: Page, block: Locator, box: string): Promise<Locator> {
  await expect(block).toHaveClass(/rendered/);
  await block.click();
  const source: Locator = block.locator(`textarea.${box}`);
  await expect(source).toBeFocused();
  return source;
}

/**
 * Expects the four atoms to hold their sources.
 * @param editor The editor's document.
 * @param sources The diagrams' and images' sources, in the document's order.
 */
async function expectAtoms(
  editor: Locator,
  sources: { diagrams: readonly string[]; images: readonly string[] },
): Promise<void> {
  for (const [index, value] of sources.diagrams.entries()) {
    await expect(diagram(editor, index)).toHaveAttribute('data-value', value);
  }
  for (const [index, value] of sources.images.entries()) {
    await expect(image(editor, index)).toHaveAttribute('data-value', value);
  }
}

test.describe('markdown atom blocks (#1609)', () => {
  test('secondDiagramAndFirstImage_edited_saveReopenAndSaveAgainExactly', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor } = await openMarkdownFile(app, page, scratch, NAME, ATOMS, 'The end.');
    const newDiagram: string = 'graph LR\n  X --> Z\n  Z --> Y';
    const newImage: string = '<img src="one.png" width="240" alt="One">';

    await (await openSource(page, diagram(editor, 1), 'mermaid-editor')).fill(newDiagram);
    await editor.locator('p', { hasText: 'Edit me' }).click();
    await (await openSource(page, image(editor, 0), 'html-image-editor')).fill(newImage);
    await editor.locator('p', { hasText: 'Edit me' }).click();
    await saveDocument(page, NAME);

    const saved: string = ATOMS.replace(SECOND_DIAGRAM, newDiagram).replace(FIRST_IMAGE, newImage);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);

    const reopened: Locator = await reopenFromDisk(page, file, 'The end.');
    await expectAtoms(reopened, {
      diagrams: [FIRST_DIAGRAM, newDiagram],
      images: [newImage, SECOND_IMAGE],
    });
    // Both diagrams draw again from what was read back.
    await expect(reopened.locator('.mermaid-block svg')).toHaveCount(2);

    // An edit elsewhere writes the atoms back as they were read.
    await selectText(reopened, 'Edit me', 'end');
    await page.keyboard.type('!');
    await saveDocument(page, NAME);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved.replace('Edit me', 'Edit me!'));
  });

  test('escapeInASourceBox_dropsTheEdit', async ({ app, page, scratch }) => {
    const { file, editor } = await openMarkdownFile(app, page, scratch, NAME, ATOMS, 'The end.');

    await (await openSource(page, diagram(editor, 0), 'mermaid-editor')).fill('graph TD\n  Q');
    await page.keyboard.press('Escape');
    await expect(diagram(editor, 0)).toHaveClass(/rendered/);
    await (await openSource(page, image(editor, 1), 'html-image-editor')).fill('<img src="q.png">');
    await page.keyboard.press('Escape');
    await expect(image(editor, 1)).toHaveClass(/rendered/);

    await expectAtoms(editor, {
      diagrams: [FIRST_DIAGRAM, SECOND_DIAGRAM],
      images: [FIRST_IMAGE, SECOND_IMAGE],
    });
    await expect(documentTab(page, NAME).locator('.dock-tab__dirty')).toBeHidden();
    await selectText(editor, 'Edit me', 'end');
    await page.keyboard.type('!');
    await saveDocument(page, NAME);
    expect(fs.readFileSync(file, 'utf8')).toBe(ATOMS.replace('Edit me', 'Edit me!'));
  });

  test('undoAfterASourceEdit_bringsBackTheOldSource', async ({ app, page, scratch }) => {
    const { file, editor } = await openMarkdownFile(app, page, scratch, NAME, ATOMS, 'The end.');
    await selectText(editor, 'Edit me', 'end');
    await page.keyboard.type('!');

    await (await openSource(page, diagram(editor, 0), 'mermaid-editor')).fill('graph TD\n  U');
    await selectText(editor, 'The end.', 'end');
    await expect(diagram(editor, 0)).toHaveAttribute('data-value', 'graph TD\n  U');
    await page.keyboard.press(`${MOD}+z`);

    // The diagram's edit is undone first, and the typing before it stays.
    await expect(diagram(editor, 0)).toHaveAttribute('data-value', FIRST_DIAGRAM);
    await expect(editor.locator('p', { hasText: 'Edit me' })).toHaveText('Edit me!');
    await saveDocument(page, NAME);
    expect(fs.readFileSync(file, 'utf8')).toBe(ATOMS.replace('Edit me', 'Edit me!'));
  });

  test('saveWithTheSourceBoxStillOpen_writesWhatIsInIt', async ({ app, page, scratch }) => {
    // Found here (#1726): the source box kept every key to itself, Ctrl+S included, so saving from
    // the keyboard while it was open did nothing on Linux and Windows, where the page's shortcuts are
    // all there is. The box now lets Studio's shortcuts through, and the save takes what is in it.
    const { file, editor } = await openMarkdownFile(app, page, scratch, NAME, ATOMS, 'The end.');
    const source: Locator = await openSource(page, image(editor, 1), 'html-image-editor');
    await source.fill('<img src="two.png" width="75">');
    await expect(source).toBeFocused();

    await page.keyboard.press(`${MOD}+s`);

    await expect
      .poll((): string => fs.readFileSync(file, 'utf8'))
      .toBe(ATOMS.replace(SECOND_IMAGE, '<img src="two.png" width="75">'));
    // The box is still open with what was typed in it.
    await expect(source).toHaveValue('<img src="two.png" width="75">');
  });

  test('closeWithTheSourceBoxStillOpen_asksBeforeDroppingWhatIsInIt', async ({
    app,
    page,
    scratch,
  }) => {
    // The close chord leaves the box too (#1726), and the box's text is not in the document until
    // something asks for it: closing must ask for it, or a clean file closes without a word.
    const { file, editor } = await openMarkdownFile(app, page, scratch, NAME, ATOMS, 'The end.');
    const source: Locator = await openSource(page, diagram(editor, 0), 'mermaid-editor');
    await source.fill('graph TD\n  A --> C');
    await answerMessageBoxWith(app, 'Cancel');

    await page.keyboard.press(`${MOD}+w`);

    await expect.poll((): Promise<readonly string[]> => messageBoxesAsked(app)).toHaveLength(1);
    await expect(documentTab(page, NAME)).toBeVisible();
    await expect(source).toHaveValue('graph TD\n  A --> C');
    expect(fs.readFileSync(file, 'utf8')).toBe(ATOMS);
  });
});
