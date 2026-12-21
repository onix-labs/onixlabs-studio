import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as https from 'node:https';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { TLSSocket } from 'node:tls';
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
 * The passphrase the test's PFX file is locked with.
 */
const PASSPHRASE: string = 'correct horse';

/**
 * A certificate authority and what it signed, made with `openssl` for this run only. Test only: none
 * of it is a real key, and it is deleted when the suite ends.
 */
interface Pki {
  readonly folder: string;
  readonly ca: string;
  readonly serverCert: string;
  readonly serverKey: string;
  readonly clientCert: string;
  readonly clientKey: string;
  readonly clientPfx: string;
}

/**
 * Makes the authority, a server certificate for `localhost` and a client certificate, all signed by
 * the authority, and the client's as a PFX file locked with {@link PASSPHRASE}.
 * @returns Returns the files.
 */
function makePki(): Pki {
  const folder: string = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-e2e-pki-')));
  const openssl: (...args: readonly string[]) => void = (...args: readonly string[]): void => {
    execFileSync('openssl', args, { cwd: folder, stdio: 'ignore' });
  };
  const sign: (name: string, subject: string, extensions: string) => void = (
    name: string,
    subject: string,
    extensions: string,
  ): void => {
    fs.writeFileSync(path.join(folder, `${name}.ext`), `${extensions}\n`);
    openssl(
      'genpkey',
      '-algorithm',
      'RSA',
      '-pkeyopt',
      'rsa_keygen_bits:2048',
      '-out',
      `${name}.key`,
    );
    openssl('req', '-new', '-key', `${name}.key`, '-out', `${name}.csr`, '-subj', subject);
    // A long expiry, so a slow machine's clock is never the reason a test fails.
    openssl(
      'x509',
      '-req',
      '-in',
      `${name}.csr`,
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '3650',
      '-out',
      `${name}.pem`,
      '-extfile',
      `${name}.ext`,
    );
  };
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-days',
    '3650',
    '-subj',
    '/CN=Studio E2E CA',
  );
  sign('server', '/CN=localhost', 'subjectAltName=DNS:localhost,IP:127.0.0.1');
  sign('client', '/CN=Studio E2E Client', 'extendedKeyUsage=clientAuth');
  openssl(
    'pkcs12',
    '-export',
    '-in',
    'client.pem',
    '-inkey',
    'client.key',
    '-out',
    'client.pfx',
    '-passout',
    `pass:${PASSPHRASE}`,
  );
  const at: (name: string) => string = (name: string): string => path.join(folder, name);
  return {
    folder,
    ca: at('ca.pem'),
    serverCert: at('server.pem'),
    serverKey: at('server.key'),
    clientCert: at('client.pem'),
    clientKey: at('client.key'),
    clientPfx: at('client.pfx'),
  };
}

/**
 * Starts an HTTPS server on this machine with the test authority's certificate for `localhost`.
 * @param pki The test's certificates.
 * @param requireClient Whether it refuses a connection without a client certificate the authority
 * signed.
 * @returns Returns the server and its address.
 */
async function startServer(
  pki: Pki,
  requireClient: boolean,
): Promise<{ readonly server: https.Server; readonly url: string }> {
  const server: https.Server = https.createServer(
    {
      cert: fs.readFileSync(pki.serverCert),
      key: fs.readFileSync(pki.serverKey),
      ca: fs.readFileSync(pki.ca),
      requestCert: requireClient,
      rejectUnauthorized: requireClient,
    },
    (request: http.IncomingMessage, reply: http.ServerResponse): void => {
      const peer: string = requireClient
        ? String((request.socket as TLSSocket).getPeerCertificate().subject.CN)
        : 'nobody';
      reply.setHeader('content-type', 'application/json');
      reply.end(JSON.stringify({ client: peer }));
    },
  );
  await new Promise<void>((resolve: () => void): void => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, url: `https://localhost:${(server.address() as AddressInfo).port}/` };
}

/**
 * Builds a request as a collection file holds it.
 * @param id The request's id.
 * @param parentId Its collection.
 * @param name Its name.
 * @param url Where it goes.
 * @param extra Its TLS settings, if any.
 * @returns Returns the request.
 */
function savedRequest(
  id: string,
  parentId: string,
  name: string,
  url: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    parentId,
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
 * Finds the passphrase question, a dialog in a modal window of its own, waiting for it to appear.
 * The welcome screen may still be open in another modal window, so it is told apart by its content.
 * @param app The launched application.
 * @returns Returns the dialog's window.
 */
async function passphraseQuestion(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async (): Promise<boolean> => {
        for (const window of app.windows().filter(isModalWindow)) {
          const asks: boolean = await window
            .locator('[data-testid="passphrase-question"]')
            .count()
            .then(
              (count: number): boolean => count > 0,
              (): boolean => false,
            );
          if (asks) {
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
 * Finds the panel of an open request by its name. Panels behind another in the well stay mounted, and
 * opening a document opens its first request by itself, so neither visibility nor a count says which
 * one is which.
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
 * The API Explorer's TLS (#1674) against servers of the test's own: one that requires a client
 * certificate signed by the test's authority, and one that only presents a certificate the authority
 * signed. Neither authority is one the system trusts, so nothing verifies without the collection's.
 */
test.describe('the API Explorer over TLS', () => {
  let pki: Pki;
  let mutual: { readonly server: https.Server; readonly url: string };
  let plain: { readonly server: https.Server; readonly url: string };

  test.beforeAll(async () => {
    pki = makePki();
    mutual = await startServer(pki, true);
    plain = await startServer(pki, false);
  });

  test.afterAll(() => {
    mutual.server.close();
    plain.server.close();
    fs.rmSync(pki.folder, { recursive: true, force: true });
  });

  test('aCollectionsCertificateAndAuthority_reachAMutualTlsServer', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'secure.api.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [
          {
            id: 'trusting',
            parentId: null,
            name: 'Trusting',
            tls: {
              clientCertificates: [
                {
                  id: 'client',
                  host: 'localhost',
                  format: 'pem',
                  certPath: pki.clientCert,
                  keyPath: pki.clientKey,
                },
              ],
              caPaths: [pki.ca],
            },
          },
          { id: 'bare', parentId: null, name: 'Bare' },
        ],
        requests: [
          savedRequest('r1', 'trusting', 'Mutual with certificate', mutual.url),
          savedRequest('r2', 'trusting', 'Server with authority', plain.url),
          // Not verifying the server, so the missing client certificate is the only thing wrong.
          savedRequest('r3', 'bare', 'Mutual without certificate', mutual.url, {
            verifyTls: false,
          }),
          savedRequest('r4', 'bare', 'Server without authority', plain.url),
          savedRequest('r5', 'bare', 'Server not verified', plain.url, { verifyTls: false }),
        ],
        environments: [],
        activeEnvironmentId: null,
      }),
    );
    // Localhost's certificates would be accepted unverified by default; this suite is about verifying.
    await withSettings(app, page, { 'apiExplorer.acceptSelfSigned': 'never' });
    await answerMessageBoxWith(app, 'Allow');
    await openDocument(app, page, file);

    // The collection names files this machine hasn't allowed: Studio asks before reading them, once.
    const withCertificate: Locator = await sendSaved(page, 'Mutual with certificate');
    await expect(withCertificate.locator('.request__status')).toContainText('200');
    await expect(withCertificate.locator('.request__payload')).toContainText('Studio E2E Client');
    expect(await messageBoxesAsked(app)).toEqual([expect.stringContaining('Trusting')]);

    const withAuthority: Locator = await sendSaved(page, 'Server with authority');
    await expect(withAuthority.locator('.request__status')).toContainText('200');
    await expect(withAuthority.locator('[data-testid="response-unverified"]')).toHaveCount(0);

    // The file turns certificate checks off for two of Bare's requests: that is asked about too.
    const withoutCertificate: Locator = await sendSaved(page, 'Mutual without certificate');
    await expect(withoutCertificate.locator('.request__failure')).toBeVisible();

    const withoutAuthority: Locator = await sendSaved(page, 'Server without authority');
    await expect(withoutAuthority.locator('.request__failure')).toContainText(/certificate/i);

    const notVerified: Locator = await sendSaved(page, 'Server not verified');
    await expect(notVerified.locator('.request__status')).toContainText('200');
    await expect(notVerified.locator('[data-testid="response-unverified"]')).toBeVisible();

    // Once for each collection, and not again for Bare's second unchecked request.
    expect(await messageBoxesAsked(app)).toEqual([
      expect.stringContaining('Trusting'),
      expect.stringContaining('Bare'),
    ]);
  });

  test('aLockedPfxFile_isUnlockedWithThePassphraseAskedFor', async ({ app, page, scratch }) => {
    const file: string = path.join(scratch, 'locked.api.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        kind: 'onixlabs.studio.api',
        version: 2,
        folders: [
          {
            id: 'locked',
            parentId: null,
            name: 'Locked',
            tls: {
              clientCertificates: [
                {
                  id: 'pfx',
                  host: 'localhost',
                  format: 'pfx',
                  certPath: pki.clientPfx,
                  keyPath: '',
                },
              ],
              caPaths: [pki.ca],
            },
          },
        ],
        requests: [savedRequest('r1', 'locked', 'Mutual with PFX', mutual.url)],
        environments: [],
        activeEnvironmentId: null,
      }),
    );
    await withSettings(app, page, {
      'apiExplorer.acceptSelfSigned': 'never',
      'apiExplorer.approvedCertificateFiles': [
        { path: pki.clientPfx, host: 'localhost' },
        { path: pki.ca, host: '' },
      ],
    });
    await answerMessageBoxWith(app, 'Allow');
    await openDocument(app, page, file);

    await page
      .locator('app-api-explorer-panel [role="treeitem"]', { hasText: 'Mutual with PFX' })
      .click();
    const panel: Locator = await requestPanel(page, 'Mutual with PFX');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();

    // The question is a dialog in a window of its own.
    const question: Page = await passphraseQuestion(app);
    await expect(question.locator('[data-testid="passphrase-question"]')).toContainText(
      'client.pfx',
    );
    await question.locator('input[type="password"]').fill(PASSPHRASE);
    await question.getByRole('button', { name: 'Unlock and Send' }).click();

    await expect(panel.locator('.request__status')).toContainText('200', {
      timeout: 15_000,
    });
    // Already allowed in Settings, so nothing was asked about the files.
    expect(await messageBoxesAsked(app)).toEqual([]);
    // The collection file names the files, never the passphrase.
    expect(fs.readFileSync(file, 'utf8')).not.toContain(PASSPHRASE);
  });
});
