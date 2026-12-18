import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, modalWindow, ribbonButton } from './helpers';

/**
 * Makes a request of the document written by {@link writeDocument}.
 * @param id Its id.
 * @param name Its name.
 * @returns Returns the request.
 */
function request(id: string, name: string): Record<string, unknown> {
  return {
    id,
    parentId: 'shop',
    name,
    method: 'GET',
    url: `https://example.test/${id}`,
    params: [],
    headers: [],
    body: { kind: 'none', text: '', fields: [] },
    auth: { kind: 'inherit' },
    description: id === 'first' ? '# Get the first\n\nReturns **one** thing.\n' : '',
  };
}

/**
 * Writes an API document in one file, as builds before #1675 saved them: one collection holding two
 * requests.
 * @param file Where.
 */
function writeDocument(file: string): void {
  fs.writeFileSync(
    file,
    JSON.stringify({
      kind: 'onixlabs.studio.api',
      version: 2,
      id: 'e2e-folder-format',
      folders: [{ id: 'shop', parentId: null, name: 'Shop' }],
      requests: [request('first', 'First'), request('second', 'Second')],
      environments: [],
      activeEnvironmentId: null,
    }),
  );
}

/**
 * Reads every file of a folder, by its path within it. Studio's own temporary files — hidden, and
 * named `.<file>.<id>.tmp`, each renamed over its file as a save lands — are not the folder's, so
 * they are left out; the test lists the folder only once the save has finished in any case.
 * @param folder The folder.
 * @returns Returns each file's text.
 */
function filesOf(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit: (directory: string) => void = (directory: string): void => {
    for (const entry of fs.readdirSync(path.join(folder, directory), { withFileTypes: true })) {
      const relative: string = path.posix.join(directory, entry.name);
      if (entry.name.startsWith('.') && entry.name.endsWith('.tmp')) {
        continue;
      }
      if (entry.isDirectory()) {
        visit(relative);
      } else {
        out[relative] = fs.readFileSync(path.join(folder, relative), 'utf8');
      }
    }
  };
  visit('');
  return out;
}

/**
 * Opens a file from the welcome screen, opening the welcome screen first when a tab is already open.
 * @param app The launched application.
 * @param page The main window.
 * @param file The file.
 */
async function openFile(app: ElectronApplication, page: Page, file: string): Promise<void> {
  if ((await page.locator('app-title-strip-tab').count()) > 0) {
    await page.getByRole('button', { name: 'Welcome' }).click();
  }
  await answerOpenDialogWith(app, file);
  const welcome: Page = await modalWindow(app);
  await welcome.getByText('Open Directory or File').click();
  await expect(page.locator('app-api-explorer-view')).toBeVisible();
}

/**
 * The OpenCollection folder format (#1675): a document saved in one file is moved to a folder with a
 * file for each request, and an edit to one request changes that request's file alone.
 */
test.describe('the API Explorer folder format', () => {
  test('aDocumentFromOneFile_savedAsAFolder_thenOneRequestEdited_changesOnlyThatRequestsFile', async ({
    app,
    page,
    scratch,
  }) => {
    const file: string = path.join(scratch, 'shop.api.json');
    const folder: string = path.join(scratch, 'Shop Folder');
    writeDocument(file);
    await openFile(app, page, file);

    // Saved, a document in one file goes on saving to its file, and is offered the folder format.
    await (await ribbonButton(page, 'Save')).click();
    const offer: Locator = page.locator('app-toast-card', {
      hasText: 'This file holds the whole collection',
    });
    await expect(offer).toBeVisible({ timeout: 15_000 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      kind: 'onixlabs.studio.api',
    });
    const original: string = fs.readFileSync(file, 'utf8');

    // Taken up, the folder is chosen in main's own dialog.
    await app.evaluate(({ dialog }, target: string): void => {
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = (): Promise<unknown> =>
        Promise.resolve({ canceled: false, filePath: target });
    }, folder);
    await offer.getByRole('button', { name: 'Save as Folder…' }).click();
    // The tab takes the folder's name only once main has finished writing it, so the folder is
    // listed after the save, never while a file is still landing.
    const tab: Locator = page.locator('app-title-strip-tab', { hasText: 'Shop Folder' });
    await expect(tab).toBeVisible({ timeout: 15_000 });
    const unsaved: Locator = tab.locator('.tab-dot');
    await expect(unsaved).toBeHidden();
    expect(Object.keys(filesOf(folder)).sort()).toEqual([
      'Shop/First.yml',
      'Shop/Second.yml',
      'Shop/folder.yml',
      'opencollection.yml',
    ]);
    // The file it came from is left exactly as it was.
    expect(fs.readFileSync(file, 'utf8')).toBe(original);

    const before: Record<string, string> = filesOf(folder);
    const panel: Locator = page.locator('app-api-request-panel').first();
    const address: Locator = panel.locator('.request__url input');
    await expect(address).toHaveValue('https://example.test/first');
    await address.fill('https://example.test/changed');
    await expect(unsaved).toBeVisible();
    await (await ribbonButton(page, 'Save')).click();

    // Clean again only once main has answered the save: every file written and renamed into place.
    await expect(unsaved).toBeHidden({ timeout: 15_000 });
    expect(fs.readFileSync(path.join(folder, 'Shop', 'First.yml'), 'utf8')).toContain(
      'url: "https://example.test/changed"',
    );
    const after: Record<string, string> = filesOf(folder);
    const changed: readonly string[] = Object.keys(after).filter(
      (name: string): boolean => after[name] !== before[name],
    );
    expect(changed).toEqual(['Shop/First.yml']);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());

    // Closed and opened again from its opencollection.yml, the folder is the same collection.
    await page.locator('app-title-strip-tab').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Close Tab' }).click();
    await expect(page.locator('app-api-explorer-view')).toBeHidden();
    await openFile(app, page, path.join(folder, 'opencollection.yml'));
    const tree: Locator = page.locator('app-api-explorer-panel');
    await expect(tree.locator('.tree-row').filter({ hasText: 'Second' })).toBeVisible();
    const reopened: Locator = page.locator('app-api-request-panel').first();
    await expect(reopened.locator('.request__url input')).toHaveValue(
      'https://example.test/changed',
    );

    // Its docs, kept in its file as markdown, read as markdown in the Docs tab.
    await reopened.getByRole('tab', { name: 'Docs' }).click();
    const docs: Locator = reopened.locator('[data-testid="request-docs-view"]');
    await expect(docs.locator('h1')).toHaveText('Get the first');
    await expect(docs.locator('strong')).toHaveText('one');
    await reopened.locator('[data-testid="request-docs-edit"]').click();
    await expect(reopened.locator('[data-testid="request-docs-editor"] textarea')).toHaveValue(
      '# Get the first\n\nReturns **one** thing.\n',
    );
  });
});
