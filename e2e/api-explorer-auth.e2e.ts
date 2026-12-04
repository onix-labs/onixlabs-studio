import { createHash } from 'node:crypto';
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
 * What the test's OAuth 2.0 server was asked, so a test can check the flow.
 */
interface ServerLog {
  /**
   * Gets the forms the token endpoint was sent, with the `Authorization` header each came with.
   */
  readonly tokenRequests: { readonly form: URLSearchParams; readonly authorization: string }[];
}

/**
 * Starts a small OAuth 2.0 authorisation server and API on 127.0.0.1: `/authorize` sends the browser
 * back with a code, `/token` swaps a client's credentials or a code (checking its PKCE verifier) for
 * a token, and `/whoami` says what `Authorization` it was sent.
 * @param log Where what it is asked is written.
 * @returns Returns a promise resolving the server and its origin.
 */
async function startServer(
  log: ServerLog,
): Promise<{ readonly server: http.Server; readonly origin: string }> {
  const challenges: Map<string, string> = new Map<string, string>();
  const server: http.Server = http.createServer(
    (request: http.IncomingMessage, reply: http.ServerResponse): void => {
      const url: URL = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/authorize') {
        const code: string = `code-${challenges.size + 1}`;
        challenges.set(code, url.searchParams.get('code_challenge') ?? '');
        const back: URL = new URL(url.searchParams.get('redirect_uri') ?? '');
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        reply.writeHead(302, { location: back.href }).end();
        return;
      }
      if (url.pathname === '/token') {
        let body: string = '';
        request.on('data', (chunk: Buffer): void => {
          body += chunk.toString('utf8');
        });
        request.on('end', (): void => {
          const form: URLSearchParams = new URLSearchParams(body);
          log.tokenRequests.push({ form, authorization: request.headers.authorization ?? '' });
          reply.setHeader('content-type', 'application/json');
          if (form.get('grant_type') === 'client_credentials') {
            reply.end(JSON.stringify({ access_token: 'cc-token', expires_in: 3600 }));
            return;
          }
          const challenge: string | undefined = challenges.get(form.get('code') ?? '');
          const verified: string = createHash('sha256')
            .update(form.get('code_verifier') ?? '')
            .digest('base64url');
          if (form.get('grant_type') === 'authorization_code' && challenge === verified) {
            reply.end(JSON.stringify({ access_token: 'ac-token', expires_in: 3600 }));
            return;
          }
          reply.statusCode = 400;
          reply.end(JSON.stringify({ error: 'invalid_grant' }));
        });
        return;
      }
      reply.setHeader('content-type', 'application/json');
      reply.end(JSON.stringify({ authorization: request.headers.authorization ?? 'none' }));
    },
  );
  await new Promise<void>((resolve: () => void): void => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/**
 * Writes an API document with one collection whose auth is OAuth 2.0, holding one request that
 * inherits it.
 * @param file Where.
 * @param origin The test server's origin.
 * @param auth What the collection's OAuth 2.0 says besides its endpoints.
 */
function writeDocument(file: string, origin: string, auth: Record<string, unknown>): void {
  fs.writeFileSync(
    file,
    JSON.stringify({
      kind: 'onixlabs.studio.api',
      version: 2,
      folders: [
        {
          id: 'shop',
          parentId: null,
          name: 'Shop',
          auth: {
            kind: 'oauth2',
            authUrl: `${origin}/authorize`,
            tokenUrl: `${origin}/token`,
            clientId: 'studio-e2e',
            scope: 'read',
            username: '',
            password: '',
            clientAuth: 'basic',
            ...auth,
          },
        },
      ],
      requests: [
        {
          id: 'whoami',
          parentId: 'shop',
          name: 'Who Am I',
          method: 'GET',
          url: `${origin}/whoami`,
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
 * Stands in for the system browser, recording the addresses Studio opens rather than opening them.
 * @param app The launched application.
 */
async function recordBrowserOpens(app: ElectronApplication): Promise<void> {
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
 * Reads the addresses Studio opened in the system browser.
 * @param app The launched application.
 * @returns Returns them, in order.
 */
function browserOpens(app: ElectronApplication): Promise<readonly string[]> {
  return app.evaluate(
    (): readonly string[] =>
      (globalThis as unknown as { openedBySystem?: string[] }).openedBySystem ?? [],
  );
}

/**
 * Opens the saved request and presses Send.
 * @param page The main window.
 * @returns Returns the request's panel.
 */
async function pressSend(page: Page): Promise<Locator> {
  await page
    .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'Who Am I' })
    .first()
    .click();
  const panel: Locator = page.locator('app-api-request-panel').first();
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  return panel;
}

/**
 * OAuth 2.0 (#1668), against a local authorisation server.
 */
test.describe('the API Explorer OAuth 2.0 auth', () => {
  let server: http.Server;
  let origin: string;
  let log: ServerLog;

  test.beforeEach(async () => {
    log = { tokenRequests: [] };
    ({ server, origin } = await startServer(log));
  });

  test.afterEach(() => {
    server.close();
  });

  test('clientCredentials_getsATokenAtTheFirstSend_andSendsItAsABearer', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    writeDocument(file, origin, { grant: 'client-credentials', clientSecret: 'shh' });
    await answerMessageBoxWith(app, 'Send');
    await openDocument(app, page, file);

    const panel: Locator = await pressSend(page);

    await expect(panel.locator('.request__status')).toContainText('200', { timeout: 15_000 });
    await expect(panel.locator('.request__payload')).toContainText('Bearer cc-token');
    expect(log.tokenRequests.map((asked) => asked.form.get('grant_type'))).toEqual([
      'client_credentials',
    ]);
    expect(log.tokenRequests[0].authorization).toBe(
      `Basic ${Buffer.from('studio-e2e:shh').toString('base64')}`,
    );
    // A file's request sending a token is asked about first, as a .env value is.
    expect(await messageBoxesAsked(app)).toEqual([`Send these values to ${origin}?`]);
  });

  test('authorisationCode_signsInThroughTheBrowser_andTheLoopbackGetsTheCode', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    writeDocument(file, origin, { grant: 'authorization-code', clientSecret: '', pkce: true });
    await answerMessageBoxWith(app, 'Send');
    await recordBrowserOpens(app);
    await openDocument(app, page, file);

    const panel: Locator = await pressSend(page);
    // The browser Studio opened: the test plays it, following the authorisation server's redirect
    // back to Studio's loopback server.
    await expect
      .poll(async (): Promise<number> => (await browserOpens(app)).length, { timeout: 15_000 })
      .toBe(1);
    const authorize: URL = new URL((await browserOpens(app))[0]);
    const landed: Response = await fetch(authorize);

    expect([
      authorize.origin + authorize.pathname,
      authorize.searchParams.get('code_challenge_method'),
      new URL(authorize.searchParams.get('redirect_uri') ?? '').hostname,
      landed.status,
    ]).toEqual([`${origin}/authorize`, 'S256', '127.0.0.1', 200]);
    await expect(panel.locator('.request__status')).toContainText('200', { timeout: 15_000 });
    await expect(panel.locator('.request__payload')).toContainText('Bearer ac-token');
    expect(log.tokenRequests.map((asked) => asked.form.get('grant_type'))).toEqual([
      'authorization_code',
    ]);
    // The loopback took its one request and closed.
    await expect(fetch(authorize.searchParams.get('redirect_uri') ?? '')).rejects.toThrow();
  });
});
