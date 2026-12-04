import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  answerMessageBoxWith,
  answerOpenDialogWith,
  isModalWindow,
  messageBoxesAsked,
  modalWindow,
  ribbonButton,
} from './helpers';

/**
 * The secret the test keeps, which must reach the server and never the file.
 */
const SECRET: string = 's3cret-e2e-token';

/**
 * Writes an API document with one collection holding one request, which inherits its auth.
 * @param file Where.
 * @param url The address the request is sent to.
 */
function writeDocument(file: string, url: string): void {
  fs.writeFileSync(
    file,
    JSON.stringify({
      kind: 'onixlabs.studio.api',
      version: 2,
      folders: [{ id: 'shop', parentId: null, name: 'Shop' }],
      requests: [
        {
          id: 'whoami',
          parentId: 'shop',
          name: 'Who Am I',
          method: 'GET',
          url,
          params: [],
          headers: [],
          body: { kind: 'none', text: '', fields: [] },
          auth: { kind: 'inherit' },
          description: '',
        },
      ],
      environments: [],
      activeEnvironmentId: null,
    }),
  );
}

/**
 * Opens an API document from the welcome screen, opening the welcome screen first when a tab is
 * already open.
 * @param app The launched application.
 * @param page The main window.
 * @param file The document.
 */
async function openDocument(app: ElectronApplication, page: Page, file: string): Promise<void> {
  if ((await page.locator('app-title-strip-tab').count()) > 0) {
    await page.getByRole('button', { name: 'Welcome' }).click();
  }
  await answerOpenDialogWith(app, file);
  const welcome: Page = await modalWindow(app);
  await welcome.getByText('Open Directory or File').click();
  await expect(page.locator('app-api-explorer-view')).toBeVisible();
}

/**
 * Finds a dialog in a modal window of its own by its test id, waiting for it to appear.
 * @param app The launched application.
 * @param testId The test id of an element only that dialog has.
 * @returns Returns the dialog's window.
 */
async function dialogWith(app: ElectronApplication, testId: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async (): Promise<boolean> => {
        for (const window of app.windows().filter(isModalWindow)) {
          const count: number = await window
            .locator(`[data-testid="${testId}"]`)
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
 * Opens the collection's Variables, Headers and Auth dialog.
 * @param app The launched application.
 * @param page The main window.
 * @returns Returns the dialog's form.
 */
async function collectionDialog(app: ElectronApplication, page: Page): Promise<Locator> {
  await page
    .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'Shop' })
    .first()
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Variables, Headers and Auth…', exact: true }).click();
  const dialog: Page = await dialogWith(app, 'folder-scope');
  return dialog.locator('[data-testid="folder-scope"]');
}

/**
 * Secrets (#1665), against a server that says what auth it was sent. In the Linux container there is
 * no keyring, so Studio's secret store keeps a secret in memory until it quits, as it does on any
 * desktop without one: the document is reopened within the same launch.
 */
test.describe('the API Explorer secrets', () => {
  let server: http.Server;
  let url: string;

  test.beforeEach(async () => {
    server = http.createServer((request: http.IncomingMessage, reply: http.ServerResponse) => {
      reply.setHeader('content-type', 'application/json');
      reply.end(JSON.stringify({ authorization: request.headers.authorization ?? 'none' }));
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/whoami`;
  });

  test.afterEach(() => {
    server.close();
  });

  test('aVariableMarkedSecret_isSavedWithoutItsValue_andAfterReopeningIsSentWithIt', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    writeDocument(file, url);
    await openDocument(app, page, file);

    // A collection variable, typed in and then marked secret, which the collection's auth uses.
    const form: Locator = await collectionDialog(app, page);
    const cells: Locator = form.locator('app-property-grid app-text-field input');
    await cells.nth(0).fill('token');
    await cells.nth(1).fill(SECRET);
    await form.locator('[data-testid="property-grid-secret"] button').first().click();
    await expect(form.locator('[data-testid="secret-field"]')).toHaveAttribute(
      'data-state',
      'kept',
    );
    await form.getByRole('tab', { name: 'Auth' }).click();
    await form.locator('[data-testid="auth-scheme"] select').selectOption('bearer');
    await form.locator('[data-testid="auth-token"] input').fill('{{token}}');
    await form.locator('[data-testid="folder-scope-done"]').click();

    await (await ribbonButton(page, 'Save')).click();
    await expect
      .poll((): string => fs.readFileSync(file, 'utf8'), { timeout: 15_000 })
      .toContain('"secret": true');
    const saved: string = fs.readFileSync(file, 'utf8');
    expect(saved).not.toContain(SECRET);
    expect((JSON.parse(saved) as { id?: unknown }).id).toEqual(expect.any(String));

    // Closed and opened again: the secret comes from the keychain, not the file.
    await page.locator('app-title-strip-tab').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Close Tab' }).click();
    await expect(page.locator('app-api-explorer-view')).toBeHidden();
    await openDocument(app, page, file);
    await answerMessageBoxWith(app, 'Send');

    await page
      .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'Who Am I' })
      .first()
      .click();
    const panel: Locator = page.locator('app-api-request-panel').first();
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.request__status')).toContainText('200', { timeout: 15_000 });

    await expect(panel.locator('.request__payload')).toContainText(`Bearer ${SECRET}`);
    // An opened file's request carrying a secret is asked about first, naming where it goes.
    expect(await messageBoxesAsked(app)).toEqual([`Send these values to ${new URL(url).origin}?`]);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(SECRET);
  });
});
