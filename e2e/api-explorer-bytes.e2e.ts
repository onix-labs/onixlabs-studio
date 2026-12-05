import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerMessageBoxWith, answerOpenDialogWith, modalWindow } from './helpers';

/**
 * A one-pixel PNG, which the image response sends.
 */
const PIXEL: Buffer = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Builds a request as a collection file holds it.
 * @param id The request's id.
 * @param name Its name.
 * @param url Where it goes.
 * @param extra Its method, body and the rest.
 * @returns Returns the request.
 */
function savedRequest(
  id: string,
  name: string,
  url: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    parentId: 'c1',
    name,
    method: 'GET',
    url,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
    ...extra,
  };
}

/**
 * Opens an API document from the welcome screen, through the open dialog's stub.
 * @param app The launched application.
 * @param page The main window.
 * @param file The document.
 */
async function openDocument(app: ElectronApplication, page: Page, file: string): Promise<void> {
  await answerOpenDialogWith(app, file);
  const welcome: Page = await modalWindow(app);
  await welcome.getByText('Open Directory or File').click();
  await expect(page.locator('app-api-explorer-view')).toBeVisible();
}

/**
 * Opens a saved request from the tree and finds its panel.
 * @param page The main window.
 * @param name The request's name.
 * @returns Returns the request's panel.
 */
async function openRequest(page: Page, name: string): Promise<Locator> {
  await page.locator('app-api-explorer-panel [role="treeitem"]', { hasText: name }).first().click();
  const panels: Locator = page.locator('app-api-request-panel');
  let found: number = -1;
  await expect
    .poll(async (): Promise<number> => {
      const count: number = await panels.count();
      for (let index: number = 0; index < count; index += 1) {
        const value: string = await panels
          .nth(index)
          .locator('.request__name input')
          .inputValue()
          .catch((): string => '');
        if (value === name) {
          found = index;
          return index;
        }
      }
      return -1;
    })
    .toBeGreaterThanOrEqual(0);
  return panels.nth(found);
}

/**
 * The API Explorer's byte path (#1672): a file sent as a form part and as a body, only once the user
 * chose it, and an image response shown from its bytes, with the cookie it set.
 */
test.describe('the API Explorer byte path', () => {
  let server: http.Server;
  let base: string;
  // What the last upload carried, as the server read it.
  let received: { type: string; body: string } = { type: '', body: '' };
  // Every path the server was asked for.
  const asked: string[] = [];

  test.beforeAll(async () => {
    server = http.createServer(
      (request: http.IncomingMessage, reply: http.ServerResponse): void => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer): void => {
          chunks.push(chunk);
        });
        request.on('end', (): void => {
          asked.push(request.url ?? '');
          if (request.url === '/upload') {
            received = {
              type: request.headers['content-type'] ?? '',
              body: Buffer.concat(chunks).toString('utf8'),
            };
            reply.setHeader('content-type', 'application/json');
            reply.end('{"ok":true}');
          } else if (request.url === '/image.png') {
            reply.writeHead(200, {
              'content-type': 'image/png',
              'set-cookie': 'visited=yes; Path=/',
            });
            reply.end(PIXEL);
          } else if (request.url === '/page') {
            reply.setHeader('content-type', 'text/html');
            reply.end(
              `<!doctype html><h1>Hello from the page</h1><a id="away" href="${base}/navigated">Away</a>`,
            );
          } else {
            reply.writeHead(404);
            reply.end();
          }
        });
      },
    );
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test.afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  /**
   * Writes the test's collection file, and a file to upload.
   * @param scratch The test's folder.
   * @returns Returns the document and the file.
   */
  function writeFiles(scratch: string): { readonly document: string; readonly upload: string } {
    const upload: string = path.join(scratch, 'notes.txt');
    fs.writeFileSync(upload, 'the file to send');
    const document: string = path.join(scratch, 'bytes.api.json');
    fs.writeFileSync(
      document,
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [{ id: 'c1', parentId: null, name: 'Bytes' }],
        requests: [
          savedRequest('u1', 'Upload', `${base}/upload`, {
            method: 'POST',
            body: {
              kind: 'form',
              text: '',
              fields: [{ id: 'f1', name: 'title', value: 'Hello', enabled: true }],
            },
          }),
          // A collection naming a file the user never chose: it must not be read.
          savedRequest('b1', 'Raw file', `${base}/upload`, {
            method: 'POST',
            body: { kind: 'binary', text: '', fields: [], file: upload },
          }),
          savedRequest('i1', 'Image', `${base}/image.png`),
          savedRequest('p1', 'Page', `${base}/page`),
        ],
        environments: [],
        activeEnvironmentId: null,
      }),
    );
    return { document, upload };
  }

  /**
   * Shows a request's section.
   * @param panel The request's panel.
   * @param name The section's tab.
   */
  async function showSection(panel: Locator, name: string): Promise<void> {
    await panel
      .getByRole('tablist', { name: 'Request sections' })
      .getByRole('tab', { name, exact: true })
      .click();
  }

  test('uploadsAChosenFile_asAFormPart', async ({ app, page, scratch }) => {
    const { document, upload } = writeFiles(scratch);
    await openDocument(app, page, document);
    const panel: Locator = await openRequest(page, 'Upload');
    await showSection(panel, 'Body');

    await answerOpenDialogWith(app, upload);
    await panel.locator('[data-testid="body-files-add"]').click();
    await expect(panel.locator('[data-testid="body-files"]')).toContainText('notes.txt');
    // The document came from a file, so sending a file from this computer asks first.
    await answerMessageBoxWith(app, 'Send');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(panel.locator('.request__status')).toContainText('200');
    expect(received.type).toMatch(/^multipart\/form-data; boundary=/);
    expect(received.body).toContain('name="title"\r\n\r\nHello');
    expect(received.body).toContain(
      'name="file"; filename="notes.txt"\r\nContent-Type: text/plain\r\n\r\nthe file to send',
    );
  });

  test('refusesAFileTheUserDidNotChoose_untilTheyChooseIt', async ({ app, page, scratch }) => {
    const { document, upload } = writeFiles(scratch);
    await openDocument(app, page, document);
    const panel: Locator = await openRequest(page, 'Raw file');

    received = { type: '', body: '' };
    await answerMessageBoxWith(app, 'Send');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.request__failure')).toContainText('Choose notes.txt again');
    expect(received.body).toBe('');

    await showSection(panel, 'Body');
    await answerOpenDialogWith(app, upload);
    await panel.locator('[data-testid="body-file-choose"]').click();
    await panel.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(panel.locator('.request__status')).toContainText('200');
    expect(received).toEqual({ type: 'text/plain', body: 'the file to send' });
  });

  test('previewsAnImageResponse_andListsTheCookieItSet', async ({ app, page, scratch }) => {
    await openDocument(app, page, writeFiles(scratch).document);
    const panel: Locator = await openRequest(page, 'Image');

    await panel.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(panel.locator('.request__status')).toContainText('200');
    const image: Locator = panel.locator('[data-testid="response-image"] img');
    await expect(image).toBeVisible();
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement): number => element.naturalWidth))
      .toBe(1);

    await panel
      .getByRole('tablist', { name: 'Response sections' })
      .getByRole('tab', { name: 'Cookies' })
      .click();
    await expect(panel.locator('[data-testid="response-cookies"]')).toContainText('visited');
  });

  test('previewsAPage_inItsSandbox', async ({ app, page, scratch }) => {
    await openDocument(app, page, writeFiles(scratch).document);
    const panel: Locator = await openRequest(page, 'Page');

    await panel.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(panel.frameLocator('[data-testid="response-page"]').locator('h1')).toHaveText(
      'Hello from the page',
    );
    await expect(panel.locator('[data-testid="response-page"]')).toHaveAttribute('sandbox', '');

    // A link in the page goes nowhere: whatever the frame shows after, nothing is fetched.
    await panel.frameLocator('[data-testid="response-page"]').locator('#away').click();
    await page.waitForTimeout(1500);
    expect(asked).not.toContain('/navigated');
  });
});
