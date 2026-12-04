import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, isModalWindow, openTabFromWelcome, ribbonButton } from './helpers';

/**
 * What the test's server was sent.
 */
interface Received {
  /**
   * Gets the method.
   */
  readonly method: string;

  /**
   * Gets the path and query.
   */
  readonly url: string;

  /**
   * Gets the headers, lower-cased.
   */
  readonly headers: http.IncomingHttpHeaders;

  /**
   * Gets the body.
   */
  readonly body: string;
}

/**
 * Finds a dialog by something in it: dialogs open in modal windows of their own, and the welcome
 * screen may still be open in another.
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
          const has: boolean = await window
            .locator(`[data-testid="${testId}"]`)
            .count()
            .then(
              (count: number): boolean => count > 0,
              (): boolean => false,
            );
          if (has) {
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
 * Importing another tool's collection, against a server of the test's own.
 */
test.describe('the API Explorer imports', () => {
  let server: http.Server;
  let baseUrl: string;
  let received: Received[];
  let folder: string;

  test.beforeEach(async () => {
    received = [];
    server = http.createServer((request: http.IncomingMessage, reply: http.ServerResponse) => {
      let body: string = '';
      request.on('data', (chunk: Buffer): void => {
        body += chunk.toString('utf8');
      });
      request.on('end', (): void => {
        received.push({
          method: request.method ?? '',
          url: request.url ?? '',
          headers: request.headers,
          body,
        });
        reply.statusCode = 201;
        reply.setHeader('content-type', 'application/json');
        reply.end('{"created":true}');
      });
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-e2e-import-'));
  });

  test.afterEach(() => {
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  test('aPostmanCollection_imports_withItsReport_andOneOfItsRequestsSends (#1671)', async ({
    app,
    page,
  }) => {
    // A Postman 2.1 collection: its address and token in collection variables, its sign-in on the
    // collection, and a test script that is listed in the report and never run.
    const file: string = path.join(folder, 'shop.postman_collection.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        info: {
          name: 'Shop',
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] },
        variable: [
          { key: 'baseUrl', value: baseUrl },
          { key: 'token', value: 'abc123' },
        ],
        item: [
          {
            name: 'Orders',
            item: [
              {
                name: 'Create order',
                event: [{ listen: 'test', script: { exec: ['pm.test("ran", () => {});'] } }],
                request: {
                  method: 'POST',
                  header: [{ key: 'X-Client', value: 'e2e' }],
                  body: {
                    mode: 'raw',
                    raw: '{"item":"book"}',
                    options: { raw: { language: 'json' } },
                  },
                  url: {
                    raw: '{{baseUrl}}/orders?express=true',
                    query: [{ key: 'express', value: 'true' }],
                  },
                },
              },
            ],
          },
        ],
      }),
    );

    await openTabFromWelcome(app, page, 'New API Explorer', 'app-api-explorer-view');
    await answerOpenDialogWith(app, file);
    await (await ribbonButton(page, 'From File')).click();

    // The report says what came across, and that the script was left out.
    const report: Page = await dialogWith(app, 'import-report');
    await expect(report.locator('[data-testid="import-report"]')).toContainText('Imported Shop');
    await expect(report.locator('[data-testid="import-report-lines"]')).toContainText(
      'A test script was left out',
    );
    await report
      .getByTestId('import-report')
      .getByRole('button', { name: 'Close', exact: true })
      .click();

    const tree: Locator = page.locator('app-api-explorer-panel');
    const row: (name: string) => Locator = (name: string): Locator =>
      tree.getByRole('treeitem', { name, exact: true });
    await expect(row('Shop')).toBeVisible();
    // The collection's variables came across as an environment, which is now the active one.
    await expect(tree.getByRole('treeitem', { name: 'Shop variables active' })).toBeVisible();
    if ((await row('POST Create order').count()) === 0) {
      await row('Orders').click();
    }
    await row('POST Create order').click();

    const request: Locator = page.locator('app-api-request-panel');
    await expect(request).toHaveCount(1);
    await request.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(request.locator('.request__status')).toContainText('201');

    // What the server got is what the collection described, its variables filled in.
    expect(received).toHaveLength(1);
    expect(received[0].method).toBe('POST');
    expect(received[0].url).toBe('/orders?express=true');
    expect(received[0].headers.authorization).toBe('Bearer abc123');
    expect(received[0].headers['x-client']).toBe('e2e');
    expect(received[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(received[0].body)).toEqual({ item: 'book' });
  });
});
