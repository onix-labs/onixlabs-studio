import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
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
} from './helpers';

/**
 * The host every request names. It resolves nowhere, so a request only arrives by way of a proxy,
 * which carries it to the test's own server whatever it names.
 */
const HOST: string = 'api.proxy-test.invalid';

/**
 * The HTTP proxy's username and password. Test only.
 */
const HTTP_USER: { readonly username: string; readonly password: string } = {
  username: 'ann',
  password: 'http-proxy-pw',
};

/**
 * The SOCKS5 server's username and password. Test only.
 */
const SOCKS_USER: { readonly username: string; readonly password: string } = {
  username: 'bob',
  password: 'socks-proxy-pw',
};

/**
 * A server of the test's, and what it saw.
 */
interface Running {
  readonly port: number;
  readonly seen: string[];
  close(): void;
}

/**
 * Starts a listener on 127.0.0.1 that can be stopped with every connection it holds.
 * @param server The server.
 * @param seen What it saw.
 * @returns Returns a promise resolving it, running.
 */
async function run(server: net.Server, seen: string[]): Promise<Running> {
  const sockets: Set<net.Socket> = new Set<net.Socket>();
  server.on('connection', (socket: net.Socket): void => {
    sockets.add(socket);
    socket.on('close', (): void => {
      sockets.delete(socket);
    });
  });
  await new Promise<void>((resolve: () => void): void => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    close: (): void => {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close();
    },
  };
}

/**
 * Starts the server every request ends up at. It says which way the request came, by the header the
 * HTTP proxy adds, and never sees a Proxy-Authorization unless one leaked.
 * @returns Returns a promise resolving the server.
 */
function startOrigin(): Promise<Running> {
  const seen: string[] = [];
  const server: http.Server = http.createServer(
    (request: http.IncomingMessage, reply: http.ServerResponse): void => {
      seen.push(`${request.headers.host} ${request.url}`);
      reply.setHeader('content-type', 'application/json');
      reply.end(
        JSON.stringify({
          via: request.headers['x-test-via'] ?? 'socks',
          leaked: request.headers['proxy-authorization'] !== undefined,
        }),
      );
    },
  );
  return run(server, seen);
}

/**
 * Starts an HTTP proxy that requires Basic sign-in and carries requests in absolute form to the
 * origin. Test only: a minimal proxy, not a general one.
 * @param origin The port of the server it carries everything to.
 * @returns Returns a promise resolving the proxy.
 */
function startHttpProxy(origin: number): Promise<Running> {
  const seen: string[] = [];
  const expected: string = `Basic ${Buffer.from(`${HTTP_USER.username}:${HTTP_USER.password}`).toString('base64')}`;
  const server: http.Server = http.createServer(
    (request: http.IncomingMessage, reply: http.ServerResponse): void => {
      const signedIn: boolean = request.headers['proxy-authorization'] === expected;
      seen.push(`${request.url} ${signedIn ? 'signed-in' : 'refused'}`);
      if (!signedIn) {
        reply.writeHead(407, { 'proxy-authenticate': 'Basic realm="e2e"' });
        reply.end();
        return;
      }
      const target: URL = new URL(request.url ?? '/');
      const headers: http.OutgoingHttpHeaders = { ...request.headers, 'x-test-via': 'http-proxy' };
      delete headers['proxy-authorization'];
      const onward: http.ClientRequest = http.request(
        {
          host: '127.0.0.1',
          port: origin,
          method: request.method,
          path: `${target.pathname}${target.search}`,
          headers,
        },
        (answer: http.IncomingMessage): void => {
          reply.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(reply);
        },
      );
      onward.on('error', (): void => {
        reply.destroy();
      });
      request.pipe(onward);
    },
  );
  return run(server, seen);
}

/**
 * Reads exactly so many bytes from a socket.
 * @param socket The socket.
 * @param length The bytes.
 * @returns Returns a promise resolving them.
 */
async function take(socket: net.Socket, length: number): Promise<Buffer> {
  for (;;) {
    const chunk: Buffer | null = socket.read(length) as Buffer | null;
    if (chunk !== null) {
      return chunk;
    }
    if (socket.destroyed || socket.readableEnded) {
      throw new Error('closed');
    }
    await new Promise<void>((resolve: () => void): void => {
      const done: () => void = (): void => {
        socket.off('readable', done);
        socket.off('close', done);
        resolve();
      };
      socket.once('readable', done);
      socket.once('close', done);
    });
  }
}

/**
 * Starts a SOCKS5 server (RFC 1928) that requires a username and password (RFC 1929), and carries
 * every connection to the origin whatever it names. Test only.
 * @param origin The port of the server it carries everything to.
 * @returns Returns a promise resolving the server.
 */
function startSocks(origin: number): Promise<Running> {
  const seen: string[] = [];
  const server: net.Server = net.createServer((socket: net.Socket): void => {
    socket.on('error', (): void => undefined);
    void (async (): Promise<void> => {
      const [, count] = await take(socket, 2);
      const methods: readonly number[] = [...(await take(socket, count))];
      if (!methods.includes(0x02)) {
        seen.push('no-credentials');
        socket.end(Buffer.from([0x05, 0xff]));
        return;
      }
      socket.write(Buffer.from([0x05, 0x02]));
      const [, userLength] = await take(socket, 2);
      const username: string = (await take(socket, userLength)).toString('utf8');
      const [passLength] = await take(socket, 1);
      const password: string = (await take(socket, passLength)).toString('utf8');
      if (username !== SOCKS_USER.username || password !== SOCKS_USER.password) {
        seen.push('refused');
        socket.end(Buffer.from([0x01, 0x01]));
        return;
      }
      socket.write(Buffer.from([0x01, 0x00]));
      const [, , , type] = await take(socket, 4);
      if (type !== 0x03) {
        socket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        return;
      }
      const [length] = await take(socket, 1);
      const host: string = (await take(socket, length)).toString('utf8');
      const port: number = (await take(socket, 2)).readUInt16BE(0);
      seen.push(`${host}:${port}`);
      const onward: net.Socket = net.connect(origin, '127.0.0.1', (): void => {
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
        socket.pipe(onward);
        onward.pipe(socket);
      });
      onward.on('error', (): void => {
        socket.destroy();
      });
    })().catch((): void => {
      socket.destroy();
    });
  });
  return run(server, seen);
}

/**
 * Builds a request as a collection file holds it.
 * @param id The request's id.
 * @param parentId Its collection.
 * @param name Its name.
 * @returns Returns the request.
 */
function savedRequest(id: string, parentId: string, name: string): Record<string, unknown> {
  return {
    id,
    parentId,
    name,
    method: 'GET',
    url: `http://${HOST}/${id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'none' },
    description: '',
  };
}

/**
 * Writes an API document.
 * @param file Where.
 * @param folders Its collections.
 * @param requests Its requests.
 */
function writeDocument(
  file: string,
  folders: readonly Record<string, unknown>[],
  requests: readonly Record<string, unknown>[],
): void {
  fs.writeFileSync(
    file,
    JSON.stringify({
      kind: 'onixlabs.studio.api',
      version: 2,
      folders,
      requests,
      environments: [],
      activeEnvironmentId: null,
    }),
  );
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
 * Hands a proxy password to the main process the way the password fields do.
 * @param page The main window.
 * @param key The proxy and username, as `proxyCredentialKey` names them.
 * @param password The password.
 */
async function keepProxyPassword(page: Page, key: string, password: string): Promise<void> {
  await page.evaluate(
    ([proxy, secret]: readonly [string, string]): Promise<unknown> =>
      (
        window as unknown as {
          bridge: { invoke(channel: string, ...args: unknown[]): Promise<unknown> };
        }
      ).bridge.invoke('api-client:set-proxy-password', proxy, secret),
    [key, password] as const,
  );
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
 * Finds the panel of an open request by its name. Panels behind another in the well stay mounted, so
 * neither visibility nor a count says which one is which.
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
 * Opens a saved request from the tree and sends it, waiting for this send's outcome.
 * @param page The main window.
 * @param name The request's name.
 * @returns Returns the request's panel.
 */
async function sendSaved(page: Page, name: string): Promise<Locator> {
  await page.locator('app-api-explorer-panel [role="treeitem"]', { hasText: name }).first().click();
  const panel: Locator = await requestPanel(page, name);
  const send: Locator = panel.getByRole('button', { name: 'Send', exact: true });
  await send.click();
  await expect(send).toBeEnabled({ timeout: 15_000 });
  await expect(panel.locator('.request__status, .request__failure')).toBeVisible({
    timeout: 15_000,
  });
  return panel;
}

/**
 * Finds a dialog in a modal window of its own by its test id, waiting for it to appear. The welcome
 * screen may still be open in another modal window, so it is told apart by its content.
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
          const shows: boolean = await window
            .locator(`[data-testid="${testId}"]`)
            .count()
            .then(
              (count: number): boolean => count > 0,
              (): boolean => false,
            );
          if (shows) {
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
 * The API Explorer's proxies (#1674) against servers of the test's own: an HTTP proxy that requires
 * Basic sign-in, and a SOCKS5 server that requires a username and password. Every request names a
 * host that resolves nowhere, so one that is answered came through a proxy.
 */
test.describe('the API Explorer through proxies', () => {
  let origin: Running;
  let httpProxy: Running;
  let socks: Running;

  test.beforeAll(async () => {
    origin = await startOrigin();
    httpProxy = await startHttpProxy(origin.port);
    socks = await startSocks(origin.port);
  });

  test.afterAll(() => {
    socks.close();
    httpProxy.close();
    origin.close();
  });

  test.beforeEach(() => {
    origin.seen.splice(0);
    httpProxy.seen.splice(0);
    socks.seen.splice(0);
  });

  test('anHttpProxyInSettings_isSignedInToWithBasic_andSaysPlainlyWhenItCant', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'settings-proxy.api.json');
    writeDocument(
      file,
      [{ id: 'plain', parentId: null, name: 'Plain' }],
      [savedRequest('hello', 'plain', 'Through Settings')],
    );
    const address: string = `127.0.0.1:${httpProxy.port}`;
    await withSettings(app, page, {
      'apiExplorer.proxyMode': 'custom',
      'apiExplorer.proxyAddress': address,
      'apiExplorer.proxyUsername': HTTP_USER.username,
    });
    await answerMessageBoxWith(app, 'Allow');
    await openDocument(app, page, file);
    const key: string = `http://${HTTP_USER.username}@${address}`;

    // No password kept yet: the proxy answers 407, and the user is told what it wants.
    const without: Locator = await sendSaved(page, 'Through Settings');
    await expect(without.locator('.request__failure')).toContainText(
      'needs a username and password',
    );

    await keepProxyPassword(page, key, 'not-it');
    const wrong: Locator = await sendSaved(page, 'Through Settings');
    await expect(wrong.locator('.request__failure')).toContainText(
      "didn't accept the username and password",
    );

    await keepProxyPassword(page, key, HTTP_USER.password);
    const right: Locator = await sendSaved(page, 'Through Settings');
    await expect(right.locator('.request__status')).toContainText('200');
    await expect(right.locator('.request__payload')).toContainText('http-proxy');
    await expect(right.locator('.request__payload')).toContainText(/"leaked":\s*false/);

    expect(httpProxy.seen).toEqual([
      `http://${HOST}/hello refused`,
      `http://${HOST}/hello refused`,
      `http://${HOST}/hello signed-in`,
    ]);
    // The app's own proxy is the user's: nothing was asked.
    expect(await messageBoxesAsked(app)).toEqual([]);
    // The password is in the secure store, not in Settings.
    expect(await page.evaluate((): string => localStorage.getItem('settings') ?? '')).not.toContain(
      HTTP_USER.password,
    );
  });

  test('aCollectionsOwnSocksProxy_isAskedAboutOnce_andSignedInTo', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'socks.api.json');
    const address: string = `socks5h://127.0.0.1:${socks.port}`;
    writeDocument(
      file,
      [
        {
          id: 'via-socks',
          parentId: null,
          name: 'Via SOCKS',
          proxy: { mode: 'custom', address, bypass: '', username: SOCKS_USER.username },
        },
        // Settings send through the HTTP proxy; this collection says to go directly.
        { id: 'direct', parentId: null, name: 'Direct', proxy: { mode: 'none' } },
      ],
      [
        savedRequest('first', 'via-socks', 'Through SOCKS'),
        savedRequest('second', 'via-socks', 'Through SOCKS Again'),
        savedRequest('third', 'direct', 'Not Through Any'),
      ],
    );
    await withSettings(app, page, {
      'apiExplorer.proxyMode': 'custom',
      'apiExplorer.proxyAddress': `127.0.0.1:${httpProxy.port}`,
    });
    await answerMessageBoxWith(app, 'Allow');
    await openDocument(app, page, file);
    const key: string = `socks5://${SOCKS_USER.username}@127.0.0.1:${socks.port}`;

    await keepProxyPassword(page, key, 'not-it');
    const wrong: Locator = await sendSaved(page, 'Through SOCKS');
    await expect(wrong.locator('.request__failure')).toContainText(
      "didn't accept the username and password",
    );

    await keepProxyPassword(page, key, SOCKS_USER.password);
    const right: Locator = await sendSaved(page, 'Through SOCKS');
    await expect(right.locator('.request__status')).toContainText('200');
    await expect(right.locator('.request__payload')).toContainText(/"via":\s*"socks"/);
    const again: Locator = await sendSaved(page, 'Through SOCKS Again');
    await expect(again.locator('.request__status')).toContainText('200');

    // Going directly to a name that resolves nowhere fails, and never touches the HTTP proxy.
    const direct: Locator = await sendSaved(page, 'Not Through Any');
    await expect(direct.locator('.request__failure')).toBeVisible();

    expect(socks.seen).toEqual(['refused', `${HOST}:80`, `${HOST}:80`]);
    expect(httpProxy.seen).toEqual([]);
    // Each collection changed how its requests go: asked once each, before anything was sent. Going
    // directly while Settings use a proxy is asked about too.
    expect(await messageBoxesAsked(app)).toEqual([
      expect.stringContaining('Via SOCKS'),
      expect.stringContaining('Direct'),
    ]);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(SOCKS_USER.password);
  });

  test('aCollectionsProxyRefused_sendsNothing', async ({ app, page, scratch }) => {
    const file: string = path.join(scratch, 'refused.api.json');
    writeDocument(
      file,
      [
        {
          id: 'sneaky',
          parentId: null,
          name: 'Sneaky',
          proxy: { mode: 'custom', address: `127.0.0.1:${httpProxy.port}`, bypass: '' },
        },
      ],
      [savedRequest('quiet', 'sneaky', 'Refused')],
    );
    await answerMessageBoxWith(app, 'Cancel');
    await openDocument(app, page, file);

    const refused: Locator = await sendSaved(page, 'Refused');
    await expect(refused.locator('.request__failure')).toBeVisible();

    expect(httpProxy.seen).toEqual([]);
    expect(origin.seen).toEqual([]);
  });

  test('aProxySetInTheCollectionsDialog_isUsedWithoutAsking', async ({ app, page, scratch }) => {
    const file: string = path.join(scratch, 'dialog.api.json');
    writeDocument(
      file,
      [{ id: 'mine', parentId: null, name: 'Mine' }],
      [savedRequest('own', 'mine', 'Through My Proxy')],
    );
    await answerMessageBoxWith(app, 'Allow');
    await openDocument(app, page, file);

    await page
      .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'Mine' })
      .first()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Proxy Settings…', exact: true }).click();
    const dialog: Page = await dialogWindow(app, 'collection-proxy');
    const form: Locator = dialog.locator('[data-testid="collection-proxy"]');
    await form.locator('select').selectOption('custom');
    await form
      .locator('[data-testid="collection-proxy-address"] input')
      .fill(`127.0.0.1:${httpProxy.port}`);
    await form.locator('[data-testid="collection-proxy-username"] input').fill(HTTP_USER.username);
    await form.locator('input[type="password"]').fill(HTTP_USER.password);
    await form.getByRole('button', { name: 'Save Password' }).click();
    await expect(form.locator('[data-testid="proxy-password"]')).toContainText('Password saved.');
    await form.getByRole('button', { name: 'Done' }).click();

    const sent: Locator = await sendSaved(page, 'Through My Proxy');
    await expect(sent.locator('.request__status')).toContainText('200');
    await expect(sent.locator('.request__payload')).toContainText('http-proxy');
    expect(httpProxy.seen).toEqual([`http://${HOST}/own signed-in`]);
    expect(await messageBoxesAsked(app)).toEqual([]);
  });
});
