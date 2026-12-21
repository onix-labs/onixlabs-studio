import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { agentText } from './agent-chat';
import { answerOpenDialogWith, answerTrustPrompt, modalWindow } from './helpers';
import {
  adoptFakeHarnessConnection,
  FAKE_HOST,
  GIT,
  GIT_CATALOGUE_VERSION,
  GITHUB,
  INSTALLED_VERSION,
  seedFakeHarness,
  seedFakeHosting,
  writeInstalledTree,
} from './seeded-installs';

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
 * @param remote The remote's address: by default one on GitHub, which nothing is read from.
 */
function writeRepository(repository: string, remote: string = REMOTE): void {
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'config', 'user.name', 'E2E');
  git(repository, 'config', 'user.email', 'e2e@example.invalid');
  git(repository, 'config', 'commit.gpgsign', 'false');
  git(repository, 'remote', 'add', 'origin', remote);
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

/**
 * Seeds Git, the fake host with its open issue 12 (#1679), and the fake agent harness, all installed,
 * with nothing yet said on the board.
 * @param userDataDir The isolated userData directory.
 */
function seedHostedAgent(userDataDir: string): void {
  seedFakeHarness(userDataDir);
  const records: Record<string, unknown>[] = JSON.parse(
    fs.readFileSync(path.join(userDataDir, 'plugins.json'), 'utf8'),
  ) as Record<string, unknown>[];
  fs.writeFileSync(
    path.join(userDataDir, 'plugins.json'),
    JSON.stringify([
      ...records,
      seedFakeHosting(userDataDir),
      // At the catalogue's version, so no offer of an update sits over the agent's Send button.
      {
        id: GIT.id,
        version: GIT_CATALOGUE_VERSION,
        installedPath: writeInstalledTree(userDataDir, GIT, GIT_CATALOGUE_VERSION),
      },
    ]),
  );
}

/**
 * Has the workspace's agent run one of Studio's tools on issue 12, the way a model's tool call arrives,
 * and waits for the tool to answer that the issue is at the stage expected.
 * @param chat The workspace's agent conversation.
 * @param name The tool.
 * @param input What it is given.
 * @param stage The stage the tool should report the issue at.
 */
async function runTool(
  chat: Locator,
  name: string,
  input: Readonly<Record<string, unknown>>,
  stage: string,
): Promise<void> {
  await chat
    .getByRole('textbox', { name: 'Message the agent' })
    .fill(`tool ${name} ${JSON.stringify(input)}`);
  // Sent without a pointer: the toast saying the last turn finished may lie over the Send button.
  await chat.getByRole('button', { name: 'Send', exact: true }).dispatchEvent('click');
  await expect(agentText(chat)).toContainText(`offered: true | ran: #12 is ${stage} with Agent 1`, {
    timeout: 30_000,
  });
  await expect(chat.getByRole('button', { name: 'Stop' })).toBeHidden();
}

/**
 * An agent reporting its work through the board's tools (#1679): it claims an issue, reports each
 * stage, and the card moves across the workspace's board as it does, its issue read from the host.
 */
test.describe('an agent reporting on the workspace board', () => {
  test.use({ seedUserData: { write: seedHostedAgent } });

  test('anAgentClaimsAnIssue_andReportsItsStages_andTheCardMovesWithThem', async ({
    app,
    page,
    scratch,
  }) => {
    writeRepository(scratch, `https://${FAKE_HOST}/acme/demo.git`);
    // The connection first: adopting it replaces the settings.
    await adoptFakeHarnessConnection(await modalWindow(app));
    await openTrusted(app, page, scratch);
    const chat: Locator = page.locator('app-agent-panel app-agent-chat');
    await expect(chat.getByRole('textbox', { name: 'Message the agent' })).toBeVisible();

    const board: Locator = await openBoard(page);
    const card: Locator = board.locator('app-agent-board-card', { hasText: 'Make the widget' });

    // The host's open issue, which nobody has claimed yet.
    await expect
      .poll(() => columns(board), { timeout: 30_000 })
      .toEqual([
        'Open 1',
        'In Progress 0',
        'Testing 0',
        'Done 0',
        'Pull Request 0',
        'Review 0',
        'Merged 0',
        'Closed 0',
      ]);

    await runTool(
      chat,
      'board_claim',
      {
        issue: 12,
        worker: 'Agent 1',
        branch: 'feat/widget',
        note: 'Starting on the widget.',
      },
      'in-progress',
    );
    await expect.poll(() => columns(board)).toContain('In Progress 1');
    expect(await columns(board)).toContain('Open 0');
    await expect(card).toContainText('Agent 1');
    await expect(card).toContainText('Starting on the widget.');

    await runTool(
      chat,
      'board_update',
      {
        issue: 12,
        stage: 'testing',
        note: 'Running the tests.',
      },
      'testing',
    );
    await expect.poll(() => columns(board)).toContain('Testing 1');
    expect(await columns(board)).toContain('In Progress 0');
    await expect(card).toContainText('Running the tests.');

    await runTool(
      chat,
      'board_update',
      { issue: 12, stage: 'review', note: 'Under review.' },
      'review',
    );
    await expect.poll(() => columns(board)).toContain('Review 1');
    expect(await columns(board)).toContain('Testing 0');
    await expect(card).toContainText('Agent 1');
    await expect(card).toContainText('Under review.');
  });
});

/**
 * Seeds the fake host and its harness as {@link seedHostedAgent} does, and a board stored before #1773:
 * issue 12 at Testing, and issue 7 left at Review with a stale note, though the host closed it long ago.
 * @param userDataDir The isolated userData directory.
 */
function seedStaleBoard(userDataDir: string): void {
  seedHostedAgent(userDataDir);
  fs.writeFileSync(
    path.join(userDataDir, 'agent-boards.json'),
    JSON.stringify({
      [`${FAKE_HOST}/acme/demo`]: [
        { issue: 12, stage: 'testing', worker: 'Agent 1', updatedAt: 2 },
        {
          issue: 7,
          stage: 'review',
          worker: 'Agent 2',
          note: 'PR open, waiting for CI.',
          updatedAt: 1,
        },
      ],
    }),
  );
}

/**
 * A card whose issue the host closed long ago leaves the board once the board is read (#1773), with no
 * agent releasing it, while the work still in hand stays.
 */
test.describe('a closed issue on the workspace board', () => {
  test.use({ seedUserData: { write: seedStaleBoard } });

  test('aCardWhoseIssueClosedLongAgo_leavesTheBoard_andTheWorkInHandStays', async ({
    app,
    page,
    scratch,
  }) => {
    writeRepository(scratch, `https://${FAKE_HOST}/acme/demo.git`);
    await openTrusted(app, page, scratch);

    const board: Locator = await openBoard(page);

    await expect
      .poll(() => columns(board), { timeout: 30_000 })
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
    await expect(board).not.toContainText('PR open, waiting for CI.');
  });
});
