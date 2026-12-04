import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { isModalWindow, openTabFromWelcome } from './helpers';

/**
 * Defines a request as the test's server received it.
 */
interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

/**
 * Pastes text into a field the way the clipboard does.
 * @param field The field's input.
 * @param text The text.
 */
async function paste(field: Locator, text: string): Promise<void> {
  await field.click();
  await field.evaluate((element: Element, pasted: string): void => {
    const data: DataTransfer = new DataTransfer();
    data.setData('text/plain', pasted);
    element.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, text);
}

/**
 * Finds the modal window showing a dialog, waiting for it to open.
 * @param app The launched application.
 * @param testId The dialog's test id.
 * @returns Returns the dialog's window.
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
 * cURL commands in the API Explorer, against a server of the test's own that records what it is sent.
 */
test.describe('cURL in the API Explorer', () => {
  let server: http.Server;
  let base: string;
  let received: Received[];

  test.beforeEach(async () => {
    received = [];
    server = http.createServer((request: http.IncomingMessage, reply: http.ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer): void => {
        chunks.push(chunk);
      });
      request.on('end', (): void => {
        received.push({
          method: request.method ?? '',
          url: request.url ?? '',
          headers: request.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        reply.setHeader('content-type', 'application/json');
        reply.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.afterEach(() => {
    server.close();
  });

  test('aCurlCommandPastedIntoTheUrl_becomesTheRequest_andSendsWhatItSays', async ({
    app,
    page,
  }) => {
    await openTabFromWelcome(app, page, 'New API Explorer', 'app-api-explorer-view');
    const panels: Locator = page.locator('app-api-request-panel');
    const before: number = await panels.count();
    await page.getByRole('button', { name: 'Request', exact: true }).click();
    await expect(panels).toHaveCount(before + 1);
    const request: Locator = panels.nth(before);

    await paste(
      request.locator('.request__url input'),
      `curl -X PUT '${base}/orders/7?expand=lines' \\\n` +
        `  -H 'X-Trace: a:b:c' \\\n` +
        `  -H 'Content-Type: application/json' \\\n` +
        `  -u 'ann:s3cret' \\\n` +
        `  --data-raw '{"note":"it'\\''s here"}'`,
    );
    await expect(request.locator('.request__name input')).toHaveValue('7');
    await expect(request.locator('.request__url input')).toHaveValue(`${base}/orders/7`);
    await request.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(request.locator('.request__status')).toContainText('200');

    const sent: Received = received[0];
    expect([
      sent.method,
      sent.url,
      sent.headers['x-trace'],
      sent.headers['content-type'],
      sent.headers.authorization,
      sent.body,
    ]).toEqual([
      'PUT',
      '/orders/7?expand=lines',
      'a:b:c',
      'application/json',
      `Basic ${Buffer.from('ann:s3cret').toString('base64')}`,
      `{"note":"it's here"}`,
    ]);
  });

  test('importCurl_addsARequestThatSends_andGenerateCodeWritesItBack', async ({ app, page }) => {
    await openTabFromWelcome(app, page, 'New API Explorer', 'app-api-explorer-view');
    const panels: Locator = page.locator('app-api-request-panel');
    const before: number = await panels.count();

    await page.getByRole('button', { name: 'cURL', exact: true }).click();
    const importing: Page = await dialogWindow(app, 'import-curl');
    await importing
      .locator('[data-testid="import-curl"] textarea')
      .fill(`curl ${base}/search -d 'q=two words' -d 'page=2' -H 'X-From: import'`);
    await importing.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(panels).toHaveCount(before + 1);
    const request: Locator = panels.nth(before);
    await request.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(request.locator('.request__status')).toContainText('200');

    const sent: Received = received[0];
    expect([sent.method, sent.url, sent.headers['x-from'], sent.body]).toEqual([
      'POST',
      '/search',
      'import',
      'q=two words&page=2',
    ]);

    await page
      .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'search' })
      .first()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Generate Code…', exact: true }).click();
    const code: Page = await dialogWindow(app, 'generate-code');
    await expect(code.locator('[data-testid="generate-code"] .view-lines')).toContainText(
      'X-From:',
    );
  });
});
