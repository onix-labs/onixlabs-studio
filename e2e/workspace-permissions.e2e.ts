import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, answerTrustPrompt, modalWindow } from './helpers';

/**
 * Writes the workspace's `.studio/workspace.json` as a repository would commit it: Web Search Allowed
 * (which widens the default, Ask) and one host denied (which narrows).
 * @param folder The workspace folder.
 */
function commitPermissions(folder: string): void {
  fs.mkdirSync(path.join(folder, '.studio'), { recursive: true });
  fs.writeFileSync(
    path.join(folder, '.studio', 'workspace.json'),
    JSON.stringify({
      version: 1,
      runConfigurations: [],
      permissions: { levels: { webSearch: 'allow' }, deniedHosts: ['uploads.example.com'] },
    }),
  );
}

/**
 * Reads the permissions the workspace's file holds now.
 * @param folder The workspace folder.
 * @returns Returns the `permissions` value.
 */
function permissionsInFile(folder: string): unknown {
  const text: string = fs.readFileSync(path.join(folder, '.studio', 'workspace.json'), 'utf8');
  return (JSON.parse(text) as { permissions?: unknown }).permissions;
}

/**
 * Opens the folder as a workspace and trusts it.
 * @param app The launched application.
 * @param page The main application window.
 * @param folder The folder.
 */
async function openTrusted(app: ElectronApplication, page: Page, folder: string): Promise<void> {
  await answerOpenDialogWith(app, folder);
  const welcome: Page = await modalWindow(app);
  await welcome.getByText('Open Directory or File').click();
  await expect(page.locator('app-directory-view')).toBeVisible();
  await answerTrustPrompt(app, 'Trust');
}

/**
 * Opens the Security & Permissions panel from View › Panels.
 * @param page The main application window.
 * @returns Returns the panel.
 */
async function openPanel(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Panels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Security & Permissions', exact: true }).click();
  const panel: Locator = page.locator('app-permissions-panel');
  await expect(panel.locator('.permissions')).toBeVisible();
  return panel;
}

/**
 * Finds a permission's row in the panel's table.
 * @param panel The panel.
 * @param label The permission's name.
 * @returns Returns the row.
 */
function permissionRow(panel: Locator, label: string): Locator {
  return panel.locator('tr.table-row').filter({
    has: panel.page().locator('.permissions__label', { hasText: label }),
  });
}

/**
 * The workspace's Security & Permissions panel (#1167): what the repository's file sets, what applies
 * here, and changing a level in place.
 */
test.describe('the workspace Security & Permissions panel', () => {
  test('panel_showsWhatTheFileSets_andALevelChangedHereIsWrittenAndUsed', async ({
    app,
    page,
    scratch,
  }) => {
    commitPermissions(scratch);
    await openTrusted(app, page, scratch);

    const panel: Locator = await openPanel(page);

    // The committed Allowed for Web Search would let agents do more, so it waits for Use Here.
    const webSearch: Locator = permissionRow(panel, 'Web Search');
    await expect(webSearch).toContainText('Settings');
    await expect(webSearch.getByRole('button', { name: /Use this workspace/ })).toBeVisible();
    await expect(panel.locator('.permissions__notice')).toContainText('1 thing');
    // The committed denied host narrows, so it applies at once.
    await expect(panel.locator('tr.table-row', { hasText: 'uploads.example.com' })).toContainText(
      'Denied',
    );

    // Change a level in place: Shell Commands Allowed for this workspace.
    const shell: Locator = permissionRow(panel, 'Shell Commands');
    await shell.getByRole('radio', { name: 'Allowed' }).click();

    await expect(shell.getByRole('radio', { name: 'Allowed' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(shell).toContainText('this workspace');
    await expect
      .poll(() => permissionsInFile(scratch))
      .toEqual({
        levels: { webSearch: 'allow', shell: 'allow' },
        deniedHosts: ['uploads.example.com'],
      });

    // Use the committed level here: it is accepted on this computer and applies.
    await webSearch.getByRole('button', { name: /Use this workspace/ }).click();
    await expect(webSearch).toContainText('this workspace');
    await expect(panel.locator('.permissions__notice')).toHaveCount(0);

    // Why a command runs outside the sandbox: exclude it for me here, then check it.
    await panel.getByLabel('Command to exclude in this workspace, for you').fill('npx ng:*');
    await panel.getByRole('button', { name: 'Exclude for Me', exact: true }).click();
    await panel.getByLabel('Command to check').fill('npx ng test');
    await expect(panel.locator('.permissions__why')).toContainText(
      'Runs outside the sandbox here: excluded by npx ng:*',
    );
  });
});
