import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { isModalWindow, openTabFromWelcome } from './helpers';

/**
 * Describes the part of a main-process `BrowserWindow` this test reaches: its page, to send it the
 * menu's command as the application menu does.
 */
interface MenuTarget {
  /**
   * Gets the window's page.
   */
  readonly webContents: {
    /**
     * Sends a message to the page.
     * @param channel The channel.
     * @param args The message.
     */
    send(channel: string, ...args: unknown[]): void;
  };
}

/**
 * Opens Help › About as the application menu does: by sending its command to the main window. No e2e
 * drives the native menu.
 * @param app The launched application.
 * @param page The main application window.
 * @returns Returns the About dialog's window.
 */
async function openAbout(app: ElectronApplication, page: Page): Promise<Page> {
  const handle: unknown = await app.browserWindow(page);
  await (handle as { evaluate(fn: (window: MenuTarget) => void): Promise<void> }).evaluate(
    (window: MenuTarget): void => {
      window.webContents.send('menu:command', 'core.help.about');
    },
  );
  let found: Page | undefined;
  await expect
    .poll(
      async (): Promise<boolean> => {
        for (const window of app.windows().filter(isModalWindow)) {
          const count: number = await window
            .locator('[data-testid="about-dialog"]')
            .count()
            .catch((): number => 0);
          if (count > 0) {
            found = window;
            return true;
          }
        }
        return false;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return found!;
}

/**
 * Shows a section of the dialog, and waits for its pane.
 * @param about The dialog's window.
 * @param id The section's identifier.
 * @returns Returns the section's pane.
 */
async function visit(about: Page, id: string): Promise<Locator> {
  await about.locator(`[role="option"][data-list-id="${id}"]`).click();
  const pane: Locator = about.locator(`[data-testid="about-section-${id}"]`);
  await expect(pane).toBeVisible();
  return pane;
}

test.describe('About', () => {
  test('visitsEverySection_filtersTheThirdPartyTable_andReadsALicence (#1614)', async ({
    app,
    page,
  }) => {
    await openTabFromWelcome(app, page, 'New Code File', 'app-code-view');
    const about: Page = await openAbout(app, page);

    // About: a packaged-style build records when it was built.
    const overview: Locator = about.locator('[data-testid="about-section-overview"]');
    await expect(overview.locator('[data-testid="about-version"]')).not.toBeEmpty();
    await expect(overview.locator('[data-testid="about-build-date"]')).not.toHaveText(
      'Development build',
    );

    // Licence: what LICENSE says, read when the renderer was built.
    const licenceFile: readonly string[] = fs
      .readFileSync(path.join(__dirname, '..', 'LICENSE'), 'utf8')
      .split(/\r?\n/)
      .map((line: string): string => line.trim())
      .filter(Boolean);
    const licence: Locator = await visit(about, 'licence');
    await expect(licence.locator('[data-testid="about-licence-title"]')).toContainText(
      licenceFile[0],
    );
    await expect(licence.locator('[data-testid="about-licence-copyright"]').first()).toHaveText(
      licenceFile.find((line: string): boolean => /^Copyright\s+(\([cC]\)|©|\d)/.test(line)) ?? '',
    );

    // Components: the runtimes, V8 included.
    const components: Locator = await visit(about, 'components');
    await expect(components.locator('[data-testid="about-component-V8"] dd')).toHaveText(
      /^\s*\d+\.\d+/,
    );

    // Third-party software: the list the build wrote, narrowed by a search, with a row's licence.
    const thirdParty: Locator = await visit(about, 'third-party');
    const rows: Locator = thirdParty.locator('.table-row');
    await expect(rows.first()).toBeVisible();
    await thirdParty.locator('[data-testid="about-third-party-search"] input').fill('dompurify');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('.third-party__name')).toHaveText('dompurify');
    await rows.first().click();
    await expect(thirdParty.locator('[data-testid="about-third-party-text"] pre')).toContainText(
      'Apache License',
    );

    // Fonts and artwork: the credits CC BY asks to reach the user.
    const artwork: Locator = await visit(about, 'artwork');
    await expect(artwork.getByText(/Hero Patterns by Steve Schoger/)).toBeVisible();

    // Plugins: installed separately, under their own terms.
    const plugins: Locator = await visit(about, 'plugins');
    await expect(plugins.locator('[data-testid="about-plugins-terms"]')).toContainText(
      'under their own terms',
    );
  });
});
