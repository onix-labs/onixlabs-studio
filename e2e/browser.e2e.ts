import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator } from '@playwright/test';
import { expect, test } from './fixtures';
import { openTabFromWelcome } from './helpers';
import { invoke } from './seeded-installs';

/**
 * Stands in for the operating system's own opener, recording what it is handed rather than opening a
 * browser on the machine running the tests.
 * @param app The launched application.
 */
async function recordSystemOpens(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }): void => {
    const opened: string[] = [];
    (globalThis as unknown as { openedBySystem: string[] }).openedBySystem = opened;
    (shell as unknown as { openExternal: unknown }).openExternal = (url: string): Promise<void> => {
      opened.push(url);
      return Promise.resolve();
    };
  });
}

/**
 * Reads what the operating system's opener was handed.
 * @param app The launched application.
 * @returns Returns the addresses, in order.
 */
function openedBySystem(app: ElectronApplication): Promise<readonly string[]> {
  return app.evaluate(
    (): readonly string[] => (globalThis as unknown as { openedBySystem: string[] }).openedBySystem,
  );
}

/**
 * Reads a file, or nothing when it is not there yet.
 * @param file The file.
 * @returns Returns its text.
 */
function readIfThere(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/**
 * Settings › Application › Browser (#1060): the browser every web address opens in. A program the user
 * points at stands in for a browser here; it writes down the address it is handed.
 */
test.describe('browser', () => {
  test('browserSetting_opensEveryLinkInTheChosenBrowser_andBrowseWithOverridesItOnce', async ({
    app,
    page,
    scratch,
  }) => {
    const log: string = path.join(scratch, 'opened.txt');
    const fakeBrowser: string = path.join(scratch, 'fake-browser.sh');
    fs.writeFileSync(fakeBrowser, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\n`, {
      mode: 0o755,
    });
    await recordSystemOpens(app);
    const userData: string = await app.evaluate(({ app: electronApp }): string =>
      electronApp.getPath('userData'),
    );

    // With nothing chosen, a link goes to the system's default, as it always did.
    await invoke(page, 'shell:open-external', 'https://example.com/before', 'studio');
    expect(await openedBySystem(app)).toEqual(['https://example.com/before']);

    await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.locator('app-settings-view .tree-name', { hasText: /^Browser$/ }).click();
    const choice: Locator = page.locator('[data-testid="browser-choice"] select');
    await expect(choice).toHaveValue('system');

    await choice.selectOption('custom');
    await page.locator('[data-testid="browser-path"] input').fill(fakeBrowser);

    // The choice reaches the main process, which keeps it for the next launch.
    await expect
      .poll((): unknown => {
        const stored: string = readIfThere(path.join(userData, 'startup-preferences.json'));
        return stored.length > 0
          ? (JSON.parse(stored) as { settings?: unknown }).settings
          : undefined;
      })
      .toMatchObject({ browser: 'custom', browserPath: fakeBrowser });

    await invoke(page, 'shell:open-external', 'https://example.com/chosen', 'content');
    await expect.poll((): string => readIfThere(log)).toContain('https://example.com/chosen');

    // Browse With: the system's default, just this once.
    await invoke(page, 'shell:open-external', 'https://example.com/once', 'content', 'system');
    await expect
      .poll((): Promise<readonly string[]> => openedBySystem(app))
      .toEqual(['https://example.com/before', 'https://example.com/once']);
    expect(readIfThere(log)).not.toContain('https://example.com/once');

    // A mail link is never handed to a browser.
    await invoke(page, 'shell:open-external', 'mailto:someone@example.com', 'content');
    await expect
      .poll((): Promise<readonly string[]> => openedBySystem(app))
      .toContain('mailto:someone@example.com');
  });
});
