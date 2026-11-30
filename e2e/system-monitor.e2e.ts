import { ElectronApplication, Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures';
import { modalWindow } from './helpers';

/**
 * Where an element is on the page.
 */
type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;

/**
 * Sizes the main window narrower than its usual least width.
 * @param app The launched application.
 * @param page The main application window.
 * @param width The width, in pixels.
 */
async function setWidth(app: ElectronApplication, page: Page, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, value: number): void => {
    const window: Electron.BrowserWindow | undefined = BrowserWindow.getAllWindows().find(
      (candidate: Electron.BrowserWindow): boolean => candidate.isVisible(),
    );
    window?.setMinimumSize(300, 300);
    window?.setSize(value, 600);
  }, width);
  await expect.poll((): Promise<number> => page.evaluate((): number => innerWidth)).toBe(width);
}

/**
 * Gets where an element is drawn.
 * @param element The element.
 * @returns Returns its box.
 */
async function boxOf(element: Locator): Promise<Box> {
  const box: Box | null = await element.boundingBox();
  if (box === null) {
    throw new Error('The element is not drawn.');
  }
  return box;
}

/**
 * Determines whether two boxes share any of the page.
 * @param first The one box.
 * @param second The other.
 * @returns Returns true when they overlap.
 */
function overlaps(first: Box, second: Box): boolean {
  return (
    first.x < second.x + second.width &&
    second.x < first.x + first.width &&
    first.y < second.y + second.height &&
    second.y < first.y + first.height
  );
}

test.describe('the System Monitor on a narrow view (#1577)', () => {
  test('theOverviewsCards_keepTheirHeadingsClearOfTheirFigures', async ({
    app,
    page,
  }, testInfo: TestInfo) => {
    const welcome: Page = await modalWindow(app);
    await welcome.getByRole('tab', { name: 'Tools & Settings' }).click();
    await welcome
      .locator('.welcome__tool')
      .filter({ has: welcome.locator('.welcome__tool-title', { hasText: /^System Monitor$/ }) })
      .click();
    const overview: Locator = page.locator('app-system-monitor-overview-tab');
    await expect(overview).toBeVisible();
    // Readings, not placeholders, so the figures are as wide as they are in use.
    await expect(
      page.locator('app-system-monitor-memory-card .dashboard-card__badges'),
    ).toContainText(/\d/);

    await setWidth(app, page, 440);
    expect((await boxOf(overview)).width).toBeLessThanOrEqual(440);

    const cards: Locator = overview.locator('.dashboard-card');
    await expect(cards).toHaveCount(8);
    for (const card of await cards.all()) {
      const name: string = (await card.getAttribute('aria-label')) ?? '';
      const head: Locator = card.locator('.dashboard-card__head');
      await head.scrollIntoViewIfNeeded();
      await head.screenshot({ path: testInfo.outputPath(`${name}.png`) });

      const titles: Box = await boxOf(card.locator('.dashboard-card__titles'));
      const badges: Box = await boxOf(card.locator('.dashboard-card__badges'));
      expect(overlaps(titles, badges), `${name}'s heading and figures`).toBe(false);
      // The heading is wide enough to read: its title fits its width, its subtitle its two lines.
      const title: Locator = card.locator('.dashboard-card__title');
      expect(
        await title.evaluate(
          (element: Element): boolean => element.scrollWidth <= element.clientWidth,
        ),
        `${name}'s title fits`,
      ).toBe(true);
      const subtitle: Locator = card.locator('.dashboard-card__subtitle');
      expect(
        await subtitle.evaluate(
          (element: Element): boolean => element.scrollHeight <= element.clientHeight,
        ),
        `${name}'s subtitle is not cut off`,
      ).toBe(true);
    }
  });
});
