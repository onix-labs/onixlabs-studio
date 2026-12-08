import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { answerOpenDialogWith, answerTrustPrompt, modalWindow } from './helpers';
import { GIT, GITHUB, INSTALLED_VERSION, writeInstalledTree } from './seeded-installs';

/**
 * The repository the workspace's remote names. Nothing is read from it: the board's columns show
 * without a sign-in, and its one card is the issue an agent claimed.
 */
const REMOTE: string = 'https://github.com/acme/demo.git';

/**
 * Runs Git in the fixture repository.
 * @param repository The repository.
 * @param args The arguments.
 */
function git(repository: string, ...args: readonly string[]): void {
  execFileSync('git', args, { cwd: repository, encoding: 'utf8' });
}

/**
 * Makes a repository with one commit and a GitHub remote, so the workspace is in a repository on a
 * host and has a board.
 * @param repository The directory to make it in.
 */
function writeRepository(repository: string): void {
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'config', 'user.name', 'E2E');
  git(repository, 'config', 'user.email', 'e2e@example.invalid');
  git(repository, 'config', 'commit.gpgsign', 'false');
  git(repository, 'remote', 'add', 'origin', REMOTE);
  fs.writeFileSync(path.join(repository, 'README.md'), '# Demo\n');
  git(repository, 'add', '-A');
  git(repository, 'commit', '-qm', 'first');
}

/**
 * Writes the workspace's board settings, as a team would commit them.
 * @param repository The repository.
 * @param settings The file's contents.
 */
function writeBoardSettings(repository: string, settings: string): void {
  fs.mkdirSync(path.join(repository, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(repository, '.studio', 'board.json'), settings);
}

/**
 * Seeds Git and GitHub as installed, and what agents have said on the board, which is what puts cards on
 * it without reading anything from GitHub.
 * @param userDataDir The isolated userData directory.
 * @param entries The board's entries, as the store keeps them.
 */
function seedBoard(userDataDir: string, entries: readonly Record<string, unknown>[]): void {
  fs.writeFileSync(
    path.join(userDataDir, 'plugins.json'),
    JSON.stringify(
      [GIT, GITHUB].map((plugin) => ({
        id: plugin.id,
        version: INSTALLED_VERSION,
        installedPath: writeInstalledTree(userDataDir, plugin, INSTALLED_VERSION),
      })),
    ),
  );
  fs.writeFileSync(
    path.join(userDataDir, 'agent-boards.json'),
    JSON.stringify({ 'github.com/acme/demo': entries }),
  );
}

/**
 * Seeds an agent's claim on issue 12 at Testing.
 * @param userDataDir The isolated userData directory.
 */
function seed(userDataDir: string): void {
  seedBoard(userDataDir, [
    { issue: 12, stage: 'testing', worker: 'Agent 1', note: 'Testing it.', updatedAt: 1 },
  ]);
}

/**
 * Seeds three parts of issue 12 (#1756), worked by three agents at different stages, one of them done,
 * and issue 30 claimed as a whole at Review.
 * @param userDataDir The isolated userData directory.
 */
function seedParts(userDataDir: string): void {
  seedBoard(userDataDir, [
    { issue: 12, part: 'Spike 1', stage: 'in-progress', worker: 'Agent 1', updatedAt: 3 },
    { issue: 12, part: 'Spike 2', stage: 'testing', worker: 'Agent 2', updatedAt: 2 },
    { issue: 12, part: 'Spike 3', stage: 'done', worker: 'Agent 4', updatedAt: 2 },
    { issue: 30, stage: 'review', worker: 'Agent 3', updatedAt: 1 },
  ]);
}

/**
 * Opens the repository as a workspace and trusts it.
 * @param app The launched application.
 * @param page The main application window.
 * @param repository The repository.
 */
async function openTrusted(
  app: ElectronApplication,
  page: Page,
  repository: string,
): Promise<void> {
  await answerOpenDialogWith(app, repository);
  const welcome: Page = await modalWindow(app);
  await welcome.getByText('Open Directory or File').click();
  await expect(page.locator('app-directory-view')).toBeVisible();
  await answerTrustPrompt(app, 'Trust');
}

/**
 * Opens the Board panel from View › Panels.
 * @param page The main application window.
 * @returns Returns the board.
 */
async function openBoard(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'View', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Panels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Board', exact: true }).click();
  const board: Locator = page.locator('app-board-panel app-agent-board');
  await expect(board).toBeVisible();
  return board;
}

/**
 * Reads each column's name and how many cards it holds.
 * @param board The board.
 * @returns Returns them, as `Name count`.
 */
function columns(board: Locator): Promise<readonly string[]> {
  return board
    .locator('.board__column')
    .evaluateAll((elements: Element[]): string[] =>
      elements.map(
        (column: Element): string =>
          `${column.querySelector('.board__column-title')?.textContent?.trim()} ${column.querySelectorAll('app-agent-board-card').length}`,
      ),
    );
}

/**
 * The workspace's Board panel, with the team's columns from `.studio/board.json` (#1680).
 */
test.describe('the workspace board', () => {
  test.use({ seedUserData: { write: seed } });

  test('board_takesItsColumnsFromBoardJson_andFollowsItsChangesLive', async ({
    app,
    page,
    scratch,
  }) => {
    writeRepository(scratch);
    await openTrusted(app, page, scratch);

    const board: Locator = await openBoard(page);

    // Without the file: a column per stage, the claimed issue in Testing.
    await expect
      .poll(() => columns(board))
      .toEqual([
        'Open 0',
        'In Progress 0',
        'Testing 1',
        'Done 0',
        'Pull Request 0',
        'Review 0',
        'Merged 0',
        'Closed 0',
      ]);

    writeBoardSettings(
      scratch,
      JSON.stringify({
        columns: [
          { name: 'Backlog', stages: ['open'] },
          { name: 'Doing', stages: ['in-progress', 'testing'] },
          { name: 'Shipping', stages: ['pull-request', 'review'] },
          { name: 'Done', stages: ['merged', 'closed'] },
        ],
        maxAgents: 3,
      }),
    );

    await expect
      .poll(() => columns(board), { timeout: 20_000 })
      .toEqual(['Backlog 0', 'Doing 1', 'Shipping 0', 'Done 0']);
    await expect(board.locator('.board__agents')).toHaveText(/of 3 agents working/);

    // A column renamed in the file is renamed on the board.
    writeBoardSettings(
      scratch,
      JSON.stringify({
        columns: [
          { name: 'Backlog', stages: ['open'] },
          { name: 'Building', stages: ['in-progress', 'testing'] },
          { name: 'Shipping', stages: ['pull-request', 'review'] },
          { name: 'Done', stages: ['merged', 'closed'] },
        ],
      }),
    );

    await expect
      .poll(() => columns(board), { timeout: 20_000 })
      .toEqual(['Backlog 0', 'Building 1', 'Shipping 0', 'Done 0']);

    // A file with a problem leaves Studio's columns, and says what is wrong.
    writeBoardSettings(
      scratch,
      JSON.stringify({ columns: [{ name: 'Backlog', stages: ['open'] }] }),
    );

    await expect(board.locator('app-alert')).toContainText(
      'The stage "in-progress" is in no column.',
      {
        timeout: 20_000,
      },
    );
    expect(await columns(board)).toHaveLength(8);
  });
});

/**
 * Parts of one issue as cards of their own (#1756): each at its own stage, and the issue's tag on a
 * part card narrowing the board to that issue.
 */
test.describe('parts on the workspace board', () => {
  test.use({ seedUserData: { write: seedParts } });

  test('partsOfOneIssue_standInTheirOwnColumns_andTheIssueTagFiltersToThem', async ({
    app,
    page,
    scratch,
  }) => {
    writeRepository(scratch);
    await openTrusted(app, page, scratch);

    const board: Locator = await openBoard(page);

    // The parts of #12 stand apart: In Progress, Testing and Done; #30 is in Review.
    await expect
      .poll(() => columns(board))
      .toEqual([
        'Open 0',
        'In Progress 1',
        'Testing 1',
        'Done 1',
        'Pull Request 0',
        'Review 1',
        'Merged 0',
        'Closed 0',
      ]);
    const spike: Locator = board.locator('app-agent-board-card', { hasText: 'Spike 1' });
    await expect(spike.locator('.board-card__title')).toHaveText('Spike 1');
    await expect(spike.locator('.board-card__issue-tag')).toHaveText('#12 · 1/3');

    // The tag shows only #12's cards...
    await spike.locator('.board-card__issue-tag button').click();
    await expect
      .poll(() => columns(board))
      .toEqual([
        'Open 0',
        'In Progress 1',
        'Testing 1',
        'Done 1',
        'Pull Request 0',
        'Review 0',
        'Merged 0',
        'Closed 0',
      ]);

    // ...until the toolbar's button naming it is pressed.
    await board.getByRole('button', { name: 'Only #12' }).click();
    await expect.poll(() => columns(board)).toContain('Review 1');
  });
});
