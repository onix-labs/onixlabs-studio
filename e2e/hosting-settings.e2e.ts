import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { modalWindow, openTabFromWelcome } from './helpers';
import { GITHUB, seedInstall } from './seeded-installs';

/**
 * Opens Settings and a page under Version Control › Hosting.
 * @param app The launched application.
 * @param page The main window.
 * @param leaf The page's tree row id.
 * @returns Returns the settings view.
 */
async function openHostingPage(
  app: ElectronApplication,
  page: Page,
  leaf: string,
): Promise<Locator> {
  await openTabFromWelcome(app, page, 'New Markdown File', 'app-markdown-view');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings: Locator = page.locator('app-settings-view');
  await settings.locator('[data-tree-id="source-control"]').click();
  await settings.locator('[data-tree-id="source-control-hosting"]').click();
  await settings.locator(`[data-tree-id="${leaf}"]`).click();
  return settings;
}

/**
 * Version Control › Hosting (#1320): General for what applies to every host, then a page per installed
 * hosting plugin listing its hosts, with Manage Account and Add Host as dialogs.
 */
test.describe('hosting settings', () => {
  test.use({ seedUserData: { write: (dir: string): void => seedInstall(dir, GITHUB) } });

  test('hosting_isABranch_withGeneralThenAPagePerInstalledPlugin', async ({
    app,
    page,
  }: {
    app: ElectronApplication;
    page: Page;
  }) => {
    const settings: Locator = await openHostingPage(app, page, 'source-control-hosting-general');

    await expect(settings).toContainText('Hosting Refresh Interval');
    await expect(
      settings.locator('[data-tree-id="source-control-hosting-onixlabs.github"]'),
    ).toHaveText(/GitHub/);
  });

  test('manage_opensManageAccount_withItsButtonsInTheRuledOrder', async ({
    app,
    page,
  }: {
    app: ElectronApplication;
    page: Page;
  }) => {
    const settings: Locator = await openHostingPage(
      app,
      page,
      'source-control-hosting-onixlabs.github',
    );
    const row: Locator = settings.locator('[data-testid="hosting-host-github.com"]');
    await expect(row).toBeVisible();

    await row.getByRole('button', { name: 'Manage github.com' }).click();
    const dialog: Page = await modalWindow(app);

    await expect(dialog.getByRole('heading', { name: 'Manage Account' })).toBeVisible();
    await expect(dialog.locator('[data-testid="manage-account-host"]')).toHaveText(
      'GitHub · github.com',
    );
    await expect(dialog.locator('app-button-row button')).toHaveText([
      'Save',
      'Recheck',
      'Clear',
      'Cancel',
    ]);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll((): boolean => dialog.isClosed()).toBe(true);
  });

  test('addHost_carriesOnIntoManageAccount_andTheHostCanBeRemoved', async ({
    app,
    page,
  }: {
    app: ElectronApplication;
    page: Page;
  }) => {
    const settings: Locator = await openHostingPage(
      app,
      page,
      'source-control-hosting-onixlabs.github',
    );

    await settings.locator('[data-testid="add-host"] button').click();
    const adding: Page = await modalWindow(app);
    await expect(adding.getByRole('heading', { name: 'Add Host' })).toBeVisible();
    // One plugin accepts hosts, so there is nothing to choose between.
    await expect(adding.locator('[data-testid="add-host-served-by"]')).toHaveCount(0);
    await adding.locator('[data-testid="add-host-address"] input').fill('github.example.com');
    await adding.getByRole('button', { name: 'Add', exact: true }).click();

    const managing: Page = await modalWindow(app, [adding]);
    await expect(managing.locator('[data-testid="manage-account-host"]')).toHaveText(
      'GitHub · github.example.com',
    );
    await managing.getByRole('button', { name: 'Cancel' }).click();

    const added: Locator = settings.locator('[data-testid="hosting-host-github.example.com"]');
    await expect(added).toBeVisible();
    await added.getByRole('button', { name: 'Remove github.example.com' }).click();
    await expect(added).toHaveCount(0);
  });
});
