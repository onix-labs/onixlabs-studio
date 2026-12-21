import { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { modalWindow, ribbonButton, setWidth } from './helpers';

/**
 * Gets Mission Control's view.
 * @param page The main application window.
 * @returns Returns the view.
 */
function missionControl(page: Page): Locator {
  return page.locator('app-mission-control-view');
}

/**
 * Gets the lanes Mission Control shows, one per agent shown.
 * @param page The main application window.
 * @returns Returns the lanes.
 */
function lanes(page: Page): Locator {
  return missionControl(page).locator('.split-panel--scrolls > app-split-pane:visible');
}

/**
 * Gets the widths of the lanes shown, in order.
 * @param page The main application window.
 * @returns Returns the widths, in whole pixels.
 */
async function laneWidths(page: Page): Promise<readonly number[]> {
  return lanes(page).evaluateAll((elements: Element[]): number[] =>
    elements.map((element: Element): number => Math.round(element.getBoundingClientRect().width)),
  );
}

/**
 * Gets how far past its width the row of lanes reaches, which it scrolls to show.
 * @param page The main application window.
 * @returns Returns the overflow, in pixels.
 */
async function overflow(page: Page): Promise<number> {
  return missionControl(page)
    .locator('.split-panel--scrolls')
    .evaluate((row: Element): number => row.scrollWidth - row.clientWidth);
}

/**
 * Mission Control's agents in a scrolling row of lanes, one locked group each (#1689).
 */
test.describe('Mission Control lanes', () => {
  test.beforeEach(async ({ app, page }) => {
    await setWidth(app, page, 1280);
    for (let opened: number = 1; opened <= 3; opened += 1) {
      await (await modalWindow(app)).getByText('New Agent').click();
      await expect(page.locator('app-agent-view')).toHaveCount(opened);
      if (opened < 3) {
        await page.getByRole('button', { name: 'Welcome', exact: true }).click();
      }
    }
    await page.getByRole('button', { name: 'Mission Control', exact: true }).click();
    // A new agent has nothing to watch, so Mission Control opens with it hidden.
    await expect(missionControl(page).getByText('Every agent is hidden')).toBeVisible();
    await (await ribbonButton(page, 'Hide Empty')).click();
    await page.keyboard.press('Escape');
    await expect(lanes(page)).toHaveCount(3);
  });

  test('theLanes_stopAtTheirMinimum_andTheRowScrolls_andShareTheRoomWhenItIsEnough', async ({
    app,
    page,
  }) => {
    // Three lanes of at least 400 pixels do not fit beside the Agents list in 1280.
    expect(await laneWidths(page)).toEqual([400, 400, 400]);
    expect(await overflow(page)).toBeGreaterThan(0);

    await setWidth(app, page, 1920);

    await expect.poll(() => overflow(page)).toBe(0);
    const widths: readonly number[] = await laneWidths(page);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    expect(widths[0]).toBeGreaterThan(400);
  });

  test('aDividerSizesTheLaneBeforeIt_andTheWidthOutlivesHidingTheAgent', async ({ page }) => {
    const divider: Locator = missionControl(page)
      .locator('.split-panel--scrolls > app-split-divider:not(.split-divider--hidden)')
      .first();
    const box: { x: number; y: number; width: number; height: number } =
      (await divider.boundingBox())!;
    const x: number = box.x + box.width / 2;
    const y: number = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 4 });
    await page.mouse.move(x + 120, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => laneWidths(page)).toEqual([520, 400, 400]);

    // Hidden from its header, the agent leaves the row and the others share the room.
    await lanes(page).first().getByRole('button', { name: 'Hide agent column' }).click();
    await expect(lanes(page)).toHaveCount(2);

    // Shown again from the Agents list, it comes back at the width it was given.
    await missionControl(page)
      .locator('app-mission-control-panel')
      .getByRole('button', { name: 'Show agent column' })
      .click();
    await expect(lanes(page)).toHaveCount(3);
    await expect.poll(() => laneWidths(page)).toEqual([520, 400, 400]);

    // Reset Widths forgets it, and the lane takes its share again.
    await (await ribbonButton(page, 'Reset Widths')).click();
    await page.keyboard.press('Escape');
    await expect.poll(() => laneWidths(page)).toEqual([400, 400, 400]);
  });

  test('anAgentsGroup_cannotBeDragged', async ({ page }) => {
    const title: { x: number; y: number; width: number } = (await lanes(page)
      .first()
      .locator('.dock-tab-group__title')
      .boundingBox())!;
    await page.mouse.move(title.x + title.width / 2, title.y + 6);
    await page.mouse.down();
    await page.mouse.move(title.x + title.width / 2 + 40, title.y + 60, { steps: 4 });
    await page.mouse.move(200, 400, { steps: 8 });

    await expect(page.locator('.dock-overlay__ghost:visible')).toHaveCount(0);
    await page.mouse.up();
    await expect(lanes(page)).toHaveCount(3);
  });
});
