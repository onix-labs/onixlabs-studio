import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http2 from 'node:http2';
import { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, isModalWindow, modalWindow } from './helpers';

/**
 * Makes a self-signed certificate for `localhost` with `openssl`, for this run only. Test only: it is
 * no real key, and it is deleted when the suite ends.
 * @returns Returns the folder, the certificate and its key.
 */
function makeCertificate(): {
  readonly folder: string;
  readonly cert: Buffer;
  readonly key: Buffer;
} {
  const folder: string = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-e2e-h2-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      'server.key',
      '-out',
      'server.pem',
      '-days',
      '3650',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { cwd: folder, stdio: 'ignore' },
  );
  return {
    folder,
    cert: fs.readFileSync(path.join(folder, 'server.pem')),
    key: fs.readFileSync(path.join(folder, 'server.key')),
  };
}

/**
 * Builds a request as a collection file holds it.
 * @param id The request's id.
 * @param name Its name.
 * @param url Where it goes.
 * @param extra Its settings, if any.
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
 * Sets settings and reloads, as a user's saved settings would be read at launch.
 * @param app The launched application.
 * @param page The main window.
 * @param settings The settings.
 */
async function withSettings(
  app: ElectronApplication,
  page: Page,
  settings: Readonly<Record<string, unknown>>,
): Promise<void> {
  await page.evaluate((extra: Readonly<Record<string, unknown>>): void => {
    const stored: Record<string, unknown> = JSON.parse(
      localStorage.getItem('settings') ?? '{}',
    ) as Record<string, unknown>;
    localStorage.setItem('settings', JSON.stringify({ ...stored, ...extra }));
  }, settings);
  const stale: readonly Page[] = app.windows().filter(isModalWindow);
  await page.reload();
  await modalWindow(app, stale);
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
 * Finds the panel of an open request by its name.
 * @param page The main window.
 * @param name The request's name.
 * @returns Returns the request's panel.
 */
async function requestPanel(page: Page, name: string): Promise<Locator> {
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
 * Opens a saved request from the tree and sends it, waiting for its outcome.
 * @param page The main window.
 * @param name The request's name.
 * @returns Returns the request's panel.
 */
async function sendSaved(page: Page, name: string): Promise<Locator> {
  await page.locator('app-api-explorer-panel [role="treeitem"]', { hasText: name }).first().click();
  const panel: Locator = await requestPanel(page, name);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel.locator('.request__status, .request__failure')).toBeVisible({
    timeout: 15_000,
  });
  return panel;
}

/**
 * The API Explorer's HTTP/2 (#1674) against a server of the test's own that offers HTTP/2 and
 * HTTP/1.1 by ALPN, and answers with the version it was spoken to in.
 */
test.describe('the API Explorer over HTTP/2', () => {
  let folder: string;
  let server: http2.Http2SecureServer;
  let url: string;

  test.beforeAll(async () => {
    const certificate: ReturnType<typeof makeCertificate> = makeCertificate();
    folder = certificate.folder;
    server = http2.createSecureServer(
      { cert: certificate.cert, key: certificate.key, allowHTTP1: true },
      (request: http2.Http2ServerRequest, reply: http2.Http2ServerResponse): void => {
        reply.setHeader('content-type', 'application/json');
        reply.end(JSON.stringify({ spokenIn: `HTTP ${request.httpVersion}` }));
      },
    );
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    url = `https://localhost:${(server.address() as AddressInfo).port}/`;
  });

  test.afterAll(() => {
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  /**
   * Writes the test's collection file.
   * @param scratch The test's folder.
   * @returns Returns the file.
   */
  function writeDocument(scratch: string): string {
    const file: string = path.join(scratch, 'h2.api.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [{ id: 'c1', parentId: null, name: 'Protocols' }],
        requests: [
          savedRequest('r1', 'As offered', url),
          savedRequest('r2', 'Old protocol only', url, { allowHttp2: false }),
        ],
        environments: [],
        activeEnvironmentId: null,
      }),
    );
    return file;
  }

  test('usesHttp2WhenTheServerOffersIt_unlessTheRequestSaysHttp11Only', async ({
    app,
    page,
    scratch,
  }) => {
    // Localhost's self-signed certificate is accepted under the default policy.
    await openDocument(app, page, writeDocument(scratch));

    const offered: Locator = await sendSaved(page, 'As offered');
    await expect(offered.locator('.request__status')).toContainText('200');
    await expect(offered.locator('[data-testid="response-protocol"]')).toHaveText('HTTP/2');
    await expect(offered.locator('.request__payload')).toContainText('HTTP 2.0');

    const forced: Locator = await sendSaved(page, 'Old protocol only');
    await expect(forced.locator('.request__status')).toContainText('200');
    await expect(forced.locator('[data-testid="response-protocol"]')).toHaveText('HTTP/1.1');
    await expect(forced.locator('.request__payload')).toContainText('HTTP 1.1');
  });

  test('theAllowHttp2Setting_turnedOff_sendsEverythingAsHttp11', async ({ app, page, scratch }) => {
    await withSettings(app, page, { 'apiExplorer.allowHttp2': false });
    await openDocument(app, page, writeDocument(scratch));

    const offered: Locator = await sendSaved(page, 'As offered');
    await expect(offered.locator('.request__status')).toContainText('200');
    await expect(offered.locator('[data-testid="response-protocol"]')).toHaveText('HTTP/1.1');
    await expect(offered.locator('.request__payload')).toContainText('HTTP 1.1');
  });
});
