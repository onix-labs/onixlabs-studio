import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerMessageBoxWith, answerOpenDialogWith, isModalWindow, modalWindow } from './helpers';

/**
 * The command-line runner, as `npm run build:electron` bundles it.
 */
const CLI: string = path.resolve(__dirname, '..', 'dist-electron', 'electron', 'studio-api.js');

/**
 * Writes an API document with a collection of two requests: one that logs in, whose script keeps the
 * token it gets back, and one that sends it and checks the server saw it.
 * @param file Where.
 * @param base The server's address.
 */
function writeDocument(file: string, base: string): void {
  const request: (values: Record<string, unknown>) => Record<string, unknown> = (
    values: Record<string, unknown>,
  ): Record<string, unknown> => ({
    parentId: 'shop',
    method: 'GET',
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...values,
  });
  fs.writeFileSync(
    file,
    JSON.stringify({
      kind: 'onixlabs.studio.api',
      version: 2,
      folders: [{ id: 'shop', parentId: null, name: 'Shop' }],
      requests: [
        request({
          id: 'login',
          name: 'Log In',
          method: 'POST',
          url: '{{base}}/login',
          tags: ['smoke'],
          assertions: [
            { id: 'a1', subject: 'res.status', operator: 'eq', value: '200', enabled: true },
          ],
          postResponseScript: "variables.set('token', res.json().token);",
        }),
        request({
          id: 'orders',
          name: 'Orders',
          url: '{{base}}/orders',
          tags: ['orders'],
          headers: [{ id: 'h1', name: 'Authorization', value: 'Bearer {{token}}', enabled: true }],
          assertions: [
            {
              id: 'a2',
              subject: 'res.body.auth',
              operator: 'eq',
              value: 'Bearer t-42',
              enabled: true,
            },
          ],
        }),
      ],
      environments: [
        {
          id: 'local',
          name: 'Local',
          variables: [{ id: 'v1', name: 'base', value: base, enabled: true }],
        },
      ],
      activeEnvironmentId: 'local',
    }),
  );
}

/**
 * Finds the modal window that shows an element.
 * @param app The launched application.
 * @param testId The element's test id.
 * @returns Returns the window.
 */
async function dialogWindow(app: ElectronApplication, testId: string): Promise<Page> {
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
 * Runs the command-line runner.
 * @param args Its arguments.
 * @returns Returns a promise resolving its exit code and output.
 */
function runCli(args: readonly string[]): Promise<{ code: number; out: string }> {
  return new Promise<{ code: number; out: string }>(
    (resolve: (result: { code: number; out: string }) => void): void => {
      execFile(
        process.execPath,
        [CLI, ...args],
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
        (error, stdout, stderr) => {
          resolve({ code: error === null ? 0 : (error.code as number), out: `${stdout}${stderr}` });
        },
      );
    },
  );
}

/**
 * Collection runs (#1670), against a server of the test's own that hands out a token and says what it
 * was sent.
 */
test.describe('the API Explorer collection runner', () => {
  let server: http.Server;
  let base: string;

  test.beforeEach(async () => {
    server = http.createServer((request: http.IncomingMessage, reply: http.ServerResponse) => {
      reply.setHeader('content-type', 'application/json');
      reply.end(
        JSON.stringify(
          request.url === '/login'
            ? { token: 't-42' }
            : { auth: request.headers.authorization ?? 'none' },
        ),
      );
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.afterEach(() => {
    server.close();
  });

  test('aCollectionRun_showsEachRequestsResults_andSavesAJUnitReport', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    const report: string = path.join(scratch, 'shop.junit.xml');
    writeDocument(file, base);
    await answerMessageBoxWith(app, 'Run Scripts');
    await answerOpenDialogWith(app, file);
    const welcome: Page = await modalWindow(app);
    await welcome.getByText('Open Directory or File').click();
    await expect(page.locator('app-api-explorer-view')).toBeVisible();

    await page
      .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'Shop' })
      .first()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Run…', exact: true }).click();
    const setup: Page = await dialogWindow(app, 'run-setup');
    await expect(setup.locator('[data-testid="run-setup"]')).toContainText('Local environment');
    await setup.getByRole('button', { name: 'Run', exact: true }).click();

    const dialog: Page = await dialogWindow(app, 'run-summary');
    await expect(dialog.locator('[data-testid="run-summary"]')).toContainText(
      'Every request passed',
      { timeout: 15_000 },
    );
    const steps: Locator = dialog.locator('[data-testid="run-step"]');
    await expect(steps).toHaveCount(2);
    await expect(steps.nth(0)).toContainText('Log In');
    await expect(steps.nth(1)).toContainText('Orders');
    await expect(steps.nth(1)).toHaveAttribute('data-passed', 'true');

    await app.evaluate(({ dialog: native }, target: string): void => {
      (native as unknown as { showSaveDialog: unknown }).showSaveDialog = (): Promise<unknown> =>
        Promise.resolve({ canceled: false, filePath: target });
    }, report);
    await dialog.getByRole('button', { name: 'Save JUnit…', exact: true }).click();
    await expect.poll((): boolean => fs.existsSync(report)).toBe(true);
    const xml: string = fs.readFileSync(report, 'utf8');
    expect(xml).toContain('<testsuites name="Shop" tests="2" failures="0" errors="0"');
    expect(xml).toContain('<testcase name="res.body.auth eq Bearer t-42"');
  });

  test('theCommandLineRunner_runsTheSameCollection_andFailsTheBuildOnAFailedCheck', async ({
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    const report: string = path.join(scratch, 'cli.junit.xml');
    writeDocument(file, base);

    const passed: { code: number; out: string } = await runCli([
      'run',
      file,
      '--env',
      'Local',
      '--tag',
      'smoke',
      '--junit',
      report,
    ]);
    // Orders alone has no token: Log In's script is what sets it.
    const failed: { code: number; out: string } = await runCli(['run', file, '--tag', 'orders']);

    expect(passed.code).toBe(0);
    expect(passed.out).toContain('1/1 requests passed');
    expect(fs.readFileSync(report, 'utf8')).toContain('<testsuites name="Shop" tests="1"');
    expect(failed.code).toBe(1);
    expect(failed.out).toContain('res.body.auth eq Bearer t-42: found Bearer {{token}}');
  });
});
