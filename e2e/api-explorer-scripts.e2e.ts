import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  answerMessageBoxWith,
  answerOpenDialogWith,
  messageBoxesAsked,
  modalWindow,
} from './helpers';

/**
 * Writes an API document with two requests: one that logs in, whose post-response script keeps the
 * token it gets back as a runtime variable, and one that sends that token.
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
          url: `${base}/login`,
          assertions: [
            { id: 'a1', subject: 'res.status', operator: 'eq', value: '200', enabled: true },
            {
              id: 'a2',
              subject: 'res.body.token',
              operator: 'matches',
              value: '^t-',
              enabled: true,
            },
          ],
          postResponseScript: [
            "test('a token came back', () => expect(res.json()).to.have.property('token'));",
            "variables.set('token', res.json().token);",
            "console.log('kept the token');",
          ].join('\n'),
        }),
        request({
          id: 'me',
          name: 'Who Am I',
          url: `${base}/me`,
          headers: [{ id: 'h1', name: 'Authorization', value: 'Bearer {{token}}', enabled: true }],
        }),
      ],
      environments: [],
      activeEnvironmentId: null,
    }),
  );
}

/**
 * Opens an API document from the welcome screen.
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
 * Opens a saved request from the tree and sends it.
 * @param page The main window.
 * @param name The request's name.
 * @returns Returns the request's panel.
 */
async function send(page: Page, name: string): Promise<Locator> {
  await page.locator('app-api-explorer-panel [role="treeitem"]', { hasText: name }).first().click();
  const panel: Locator = page.locator('app-api-request-panel:visible').first();
  await expect(panel.locator('.request__name input')).toHaveValue(name);
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel.locator('.request__status')).toContainText('200', { timeout: 15_000 });
  return panel;
}

/**
 * Tests and scripts (#1669), against a server that hands out a token and says what it was sent.
 */
test.describe('the API Explorer tests and scripts', () => {
  let server: http.Server;
  let base: string;

  test.beforeEach(async () => {
    server = http.createServer((request: http.IncomingMessage, reply: http.ServerResponse) => {
      reply.setHeader('content-type', 'application/json');
      reply.end(
        JSON.stringify(
          request.url === '/login'
            ? { token: 't-42' }
            : { authorization: request.headers.authorization ?? 'none' },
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

  test('aPostResponseScript_chainsTwoRequestsThroughARuntimeVariable', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    writeDocument(file, base);
    await answerMessageBoxWith(app, 'Run Scripts');
    await openDocument(app, page, file);

    const login: Locator = await send(page, 'Log In');
    const results: Locator = login.locator('[data-testid="show-test-results"]');
    await expect(results).toContainText('Tests 3/3');
    await results.click();
    await expect(login.locator('[data-testid="test-result"]')).toHaveCount(3);
    await expect(login.locator('[data-testid="script-console"]')).toContainText('kept the token');

    const me: Locator = await send(page, 'Who Am I');

    await expect(me.locator('.request__payload')).toContainText('Bearer t-42');
    // A document from a file asks once before its scripts first run.
    expect(await messageBoxesAsked(app)).toEqual([
      'This document has scripts that run when its requests are sent. Run them?',
    ]);
  });
});
