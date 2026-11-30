import { Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { openTabFromWelcome, ribbonButton } from './helpers';

/**
 * Panel flows: the ribbon Tools toggles open and close panels around the editor.
 * (Arrangements persist to localStorage only when a panel is dragged to a new dock position, so
 * persistence is not asserted here.)
 */
test.describe('panels', () => {
  test('outlineToggle_showsAndHidesTheOutlinePanel', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    const panelHeader: Locator = page
      .locator('app-markdown-view')
      .getByText('Outline', { exact: true });
    await expect(panelHeader).toBeHidden();

    // The toggle is deliberately disabled while there is nothing to outline, so give the fresh
    // document a heading first — `# ` is the input rule that promotes the paragraph to an H1.
    const editor: Locator = page.locator('app-markdown-view .ProseMirror[contenteditable="true"]');
    await editor.click();
    await page.keyboard.type('# Overview');
    await expect(editor.locator('h1')).toHaveText('Overview');

    const toggleOn: Locator = await ribbonButton(page, 'Outline');
    await expect(toggleOn).toBeEnabled();
    await toggleOn.click();
    // Dismiss the overflow flyout if it opened — it floats over the content below.
    await page.keyboard.press('Escape');
    await expect(panelHeader).toBeVisible();

    const toggleOff: Locator = await ribbonButton(page, 'Outline');
    await toggleOff.click();
    await page.keyboard.press('Escape');
    await expect(panelHeader).toBeHidden();
  });

  test('tab_reachesTheMainViewBeforeItsPanels_whichStillDrawOverIt (#1576)', async ({
    app,
    page,
  }) => {
    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    const view: Locator = page.locator('app-markdown-view');
    const editor: Locator = view.locator('.ProseMirror[contenteditable="true"]');
    await editor.click();
    await page.keyboard.type('# Overview');
    await (await ribbonButton(page, 'Outline')).click();
    await page.keyboard.press('Escape');
    const outline: Locator = view.locator('app-dock-tab-group', { hasText: 'Outline' });
    await expect(outline).toBeVisible();

    // From the title strip, Tab passes through the shell before reaching the view; the first thing it
    // lands on inside the view must be in the main view, not in the panel docked beside it.
    await page.locator('app-title-strip-tab > [role="tab"]').first().focus();
    let reached: string = 'outside';
    for (let presses: number = 0; presses < 100 && reached === 'outside'; presses += 1) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate((): string => {
        const focused: Element | null = document.activeElement;
        if (focused?.closest('app-markdown-view .dock-container__main')) return 'main';
        return focused?.closest('app-markdown-view') ? 'panel' : 'outside';
      });
    }
    expect(reached).toBe('main');

    // Still where the pointer lands: the main view over its own slot, and the panel over its own.
    /**
     * Names what the pointer lands on at the centre of an element.
     * @param target The element.
     * @returns Returns 'main', 'panel' or 'other'.
     */
    async function landsOn(target: Locator): Promise<string> {
      const box: { x: number; y: number; width: number; height: number } =
        (await target.boundingBox())!;
      return page.evaluate(
        ([x, y]: number[]): string => {
          const hit: Element | null = document.elementFromPoint(x, y);
          if (hit?.closest('.dock-container__main')) return 'main';
          return hit?.closest('app-dock-tab-group') ? 'panel' : 'other';
        },
        [box.x + box.width / 2, box.y + box.height / 2],
      );
    }
    expect(await landsOn(view.locator('.dock-container__main'))).toBe('main');
    expect(await landsOn(outline)).toBe('panel');
  });
});
