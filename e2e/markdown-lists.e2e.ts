import * as fs from 'node:fs';
import { Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { openMarkdownFile, OpenMarkdown, saveDocument } from './markdown-editor';

/**
 * How many times the lists are typed: the fault needed a key to land inside one frame of a list item
 * being drawn, which a single pass does not always manage.
 */
const ROUNDS: number = 3;

/**
 * Lists typed into the markdown editor at full speed come out as typed (#1774).
 */
test.describe('markdown lists', () => {
  test('aBulletedListTypedAtFullSpeedStraightAfterANumberedOne_holdsExactlyWhatWasTyped', async ({
    app,
    page,
    scratch,
  }) => {
    const { file, editor }: OpenMarkdown = await openMarkdownFile(
      app,
      page,
      scratch,
      'LISTS.md',
      '# Lists\n',
      'Lists',
    );
    await editor.locator('h1').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');

    // No delay between keys: the fault only showed when nothing waited for the editor to catch up.
    const expected: string[] = ['# Lists'];
    for (let round: number = 1; round <= ROUNDS; round++) {
      await page.keyboard.type(`1. alpha${round}`);
      await page.keyboard.press('Enter');
      await page.keyboard.type(`beta${round}`);
      await page.keyboard.press('Enter');
      // Enter on the empty item leaves the numbered list; the bullet is typed straight after.
      await page.keyboard.press('Enter');
      await page.keyboard.type(`- one${round}`);
      await page.keyboard.press('Enter');
      await page.keyboard.type(`two${round}`);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type(`end${round}`);
      if (round < ROUNDS) {
        await page.keyboard.press('Enter');
      }
      // A file with no bullets of its own saves them as the editor's default, `*`.
      expected.push(
        `1. alpha${round}\n2. beta${round}`,
        `* one${round}\n* two${round}`,
        `end${round}`,
      );
    }

    const bullets: Locator = editor.locator('ul');
    await expect(bullets).toHaveCount(ROUNDS);
    await expect(bullets.nth(0).locator('li p')).toHaveText(['one1', 'two1']);
    await expect(editor.locator('ol').nth(0).locator('li p')).toHaveText(['alpha1', 'beta1']);

    await saveDocument(page, 'LISTS.md');
    expect(fs.readFileSync(file, 'utf8')).toBe(`${expected.join('\n\n')}\n`);
  });
});
