import { ElectronApplication, Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures';
import { modalWindow, setWidth } from './helpers';

/**
 * How an Overview card's head is laid out at one moment.
 */
interface HeadLayout {
  /**
   * The card's title.
   */
  readonly name: string;
  /**
   * Whether the title and its subtitle share any of the page with the figures.
   */
  readonly overlapping: boolean;
  /**
   * Whether the figures are on a line of their own beneath the title.
   */
  readonly wrapped: boolean;
  /**
   * Whether the title is drawn whole.
   */
  readonly titleFits: boolean;
  /**
   * Whether the subtitle is drawn whole.
   */
  readonly subtitleFits: boolean;
  /**
   * The head's height, in pixels.
   */
  readonly height: number;
}

/**
 * Reads every Overview card's head at once, so a reading landing part way through cannot mix two
 * layouts.
 * @param overview The Overview.
 * @returns Returns each card's head, in order.
 */
function headLayouts(overview: Locator): Promise<readonly HeadLayout[]> {
  return overview.evaluate((root: Element): HeadLayout[] =>
    Array.from(root.querySelectorAll('.dashboard-card')).map((card: Element): HeadLayout => {
      const part: (selector: string) => Element = (selector: string): Element => {
        const found: Element | null = card.querySelector(selector);
        if (found === null) {
          throw new Error(`The card has no ${selector}.`);
        }
        return found;
      };
      const titles: DOMRect = part('.dashboard-card__titles').getBoundingClientRect();
      const badges: DOMRect = part('.dashboard-card__badges').getBoundingClientRect();
      const title: Element = part('.dashboard-card__title');
      const subtitle: Element = part('.dashboard-card__subtitle');
      return {
        name: card.getAttribute('aria-label') ?? '',
        overlapping:
          titles.left < badges.right &&
          badges.left < titles.right &&
          titles.top < badges.bottom &&
          badges.top < titles.bottom,
        wrapped: badges.top >= titles.bottom,
        titleFits: title.scrollWidth <= title.clientWidth,
        subtitleFits: subtitle.scrollHeight <= subtitle.clientHeight,
        height: part('.dashboard-card__head').getBoundingClientRect().height,
      };
    }),
  );
}

/**
 * Lists what is wrong with the cards' heads.
 * @param layouts The heads.
 * @param wrapped Whether the figures should be beneath the title.
 * @returns Returns a line for each fault, or none.
 */
function faults(layouts: readonly HeadLayout[], wrapped: boolean): readonly string[] {
  return layouts.flatMap((layout: HeadLayout): string[] => [
    ...(layout.overlapping ? [`${layout.name}: the heading and figures overlap`] : []),
    ...(layout.wrapped === wrapped ? [] : [`${layout.name}: wrapped is ${String(layout.wrapped)}`]),
    ...(layout.titleFits ? [] : [`${layout.name}: the title is clipped`]),
  ]);
}

/**
 * Opens the System Monitor on its Overview and waits for a reading.
 * @param app The launched application.
 * @param page The main application window.
 * @returns Returns the Overview.
 */
async function openOverview(app: ElectronApplication, page: Page): Promise<Locator> {
  const welcome: Page = await modalWindow(app);
  await welcome.getByRole('tab', { name: 'Tools & Settings' }).click();
  await welcome
    .locator('.welcome__tool')
    .filter({ has: welcome.locator('.welcome__tool-title', { hasText: /^System Monitor$/ }) })
    .click();
  const overview: Locator = page.locator('app-system-monitor-overview-tab');
  await expect(overview).toBeVisible();
  await expect(overview.locator('.dashboard-card')).toHaveCount(8);
  // Readings, not placeholders, so the figures are as wide as they are in use.
  await expect(
    page.locator('app-system-monitor-memory-card .dashboard-card__badges'),
  ).toContainText(/\d/);
  return overview;
}

/**
 * Saves a picture of each card's head, to check by eye.
 * @param overview The Overview.
 * @param testInfo The running test.
 * @param prefix What the pictures' names start with.
 */
async function pictureHeads(overview: Locator, testInfo: TestInfo, prefix: string): Promise<void> {
  for (const card of await overview.locator('.dashboard-card').all()) {
    const head: Locator = card.locator('.dashboard-card__head');
    await head.scrollIntoViewIfNeeded();
    const name: string = (await card.getAttribute('aria-label')) ?? '';
    await head.screenshot({ path: testInfo.outputPath(`${prefix}-${name}.png`) });
  }
}

test.describe('the System Monitor Overview cards’ heads (#1577)', () => {
  test('onANarrowView_theFiguresDropBeneathTheHeading', async ({
    app,
    page,
  }, testInfo: TestInfo) => {
    const overview: Locator = await openOverview(app, page);

    await setWidth(app, page, 440);

    await expect
      .poll(async (): Promise<readonly string[]> => faults(await headLayouts(overview), true))
      .toEqual([]);
    const layouts: readonly HeadLayout[] = await headLayouts(overview);
    expect(
      layouts
        .filter((layout: HeadLayout): boolean => !layout.subtitleFits)
        .map((layout: HeadLayout): string => layout.name),
      'subtitles cut off',
    ).toEqual([]);
    await pictureHeads(overview, testInfo, 'narrow');
  });

  test('onAWideView_theFiguresStayBesideTheHeadingAsTheReadingsChange', async ({
    app,
    page,
  }, testInfo: TestInfo) => {
    const overview: Locator = await openOverview(app, page);

    await setWidth(app, page, 1920);

    await expect
      .poll(async (): Promise<readonly string[]> => faults(await headLayouts(overview), false))
      .toEqual([]);
    const heights: readonly number[] = (await headLayouts(overview)).map(
      (layout: HeadLayout): number => layout.height,
    );
    for (let sample: number = 0; sample < 6; sample += 1) {
      await page.waitForTimeout(500);
      const layouts: readonly HeadLayout[] = await headLayouts(overview);
      expect(faults(layouts, false)).toEqual([]);
      expect(layouts.map((layout: HeadLayout): number => layout.height)).toEqual(heights);
    }
    await pictureHeads(overview, testInfo, 'wide');
  });
});
