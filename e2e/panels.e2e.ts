import { Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { openTabFromWelcome, ribbonButton } from './helpers';

/**
 * Where an element is on the page.
 */
type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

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

  test('tab_reachesTheMainViewBeforeItsPanels_andAPanelSlidingOutStillCoversIt (#1576)', async ({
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

    /**
     * Names what the pointer lands on at a point.
     * @param x The point's x coordinate.
     * @param y The point's y coordinate.
     * @returns Returns 'flyout', 'main' or 'other'.
     */
    function landsOn(x: number, y: number): Promise<string> {
      return page.evaluate(
        ([atX, atY]: number[]): string => {
          const hit: Element | null = document.elementFromPoint(atX, atY);
          if (hit?.closest('.dock-collapsed-strip__flyout')) return 'flyout';
          return hit?.closest('.dock-container__main') ? 'main' : 'other';
        },
        [x, y],
      );
    }

    // The pointer still finds the main view over its own slot, and a panel sliding out over it on top.
    const main: Locator = view.locator('.dock-container__main');
    const before: Box = (await main.boundingBox())!;
    expect(await landsOn(before.x + before.width / 2, before.y + before.height / 2)).toBe('main');
    await outline.getByRole('button', { name: 'Auto Hide' }).click();
    await view.locator('app-dock-collapsed-strip').getByRole('tab', { name: 'Outline' }).click();
    const flyout: Locator = view.locator('.dock-collapsed-strip__flyout');
    await expect(flyout).toBeVisible();
    const over: Box = (await flyout.boundingBox())!;
    const under: Box = (await main.boundingBox())!;
    const left: number = Math.max(over.x, under.x);
    const right: number = Math.min(over.x + over.width, under.x + under.width);
    const top: number = Math.max(over.y, under.y);
    const bottom: number = Math.min(over.y + over.height, under.y + under.height);
    expect(right - left).toBeGreaterThan(20);
    expect(bottom - top).toBeGreaterThan(20);
    expect(await landsOn((left + right) / 2, (top + bottom) / 2)).toBe('flyout');
  });
});
