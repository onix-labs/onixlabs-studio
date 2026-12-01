import * as fs from 'node:fs';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  documentTab,
  editorLines,
  explorerRow,
  isModalWindow,
  answerMessageBoxWith,
  messageBoxesAsked,
  modalWindow,
  MOD,
  openFolderFromWelcome,
  ribbonButton,
} from './helpers';
import { adoptFakeHarnessConnection, seedFakeHarness } from './seeded-installs';

/**
 * Turns on Open Tabs in New Windows (#1587) and reloads, so the welcome screen opens again under it.
 * @param app The launched application.
 * @param page The main application window.
 * @param also Other settings to set at the same time.
 */
async function withTabWindows(
  app: ElectronApplication,
  page: Page,
  also: Record<string, unknown> = {},
): Promise<void> {
  await page.evaluate((extra: Record<string, unknown>): void => {
    const stored: Record<string, unknown> = JSON.parse(
      localStorage.getItem('settings') ?? '{}',
    ) as Record<string, unknown>;
    localStorage.setItem(
      'settings',
      JSON.stringify({ ...stored, 'application.tabWindows': true, ...extra }),
    );
  }, also);
  const stale: readonly Page[] = app.windows().filter(isModalWindow);
  await page.reload();
  await modalWindow(app, stale);
}

/**
 * Opens a tab from the welcome screen.
 * @param app The launched application.
 * @param page The main application window.
 * @param action The welcome screen's action.
 * @param view The view the tab shows.
 */
async function openTab(
  app: ElectronApplication,
  page: Page,
  action: string,
  view: string,
): Promise<void> {
  if ((await page.locator('app-title-strip-tab').count()) > 0) {
    await page.getByRole('button', { name: 'Welcome' }).click();
  }
  const welcome: Page = await modalWindow(app);
  await welcome.getByText(action).click();
  await expect(page.locator(view)).toBeVisible();
}

/**
 * Moves a tab into a new Studio window from its menu.
 * @param app The launched application.
 * @param page The main application window.
 * @param type The tab's type.
 * @returns Returns the new window.
 */
async function moveToNewWindow(app: ElectronApplication, page: Page, type: string): Promise<Page> {
  const tab: Locator = page.locator('app-title-strip-tab', {
    has: page.locator(`[role="tab"][data-tab-type="${type}"]`),
  });
  const opened: Promise<Page> = app.waitForEvent('window', {
    predicate: (window: Page): boolean => window.url().includes('studio-panel'),
  });
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open Tab in New Window' }).click();
  return opened;
}

test.describe('Studio windows (#1587)', () => {
  test('aTabsMenu_offersNoNewWindow_untilTheSettingIsOn', async ({ app, page }) => {
    await openTab(app, page, 'New Code File', 'app-code-view');

    await page.locator('app-title-strip-tab').first().click({ button: 'right' });

    await expect(page.getByRole('menuitem', { name: 'Close Tab' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Open Tab in New Window' })).toHaveCount(0);
  });

  test('aMovedTab_getsAWholeStudioWindow_andComesBackWhenItCloses', async ({ app, page }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New Code File', 'app-code-view');
    await page.locator('app-code-view .monaco-editor .view-lines').click();
    await page.keyboard.type('kept across windows');
    await openTab(app, page, 'New Terminal', 'app-terminal .terminal.xterm');

    const window: Page = await moveToNewWindow(app, page, 'code');

    // The new window is a whole Studio surface: its own title strip with its tab, the ribbon and
    // status strip of that tab, and the tab itself, with its unsaved text.
    await expect(window.locator('app-title-strip-container')).toBeVisible();
    await expect(
      window.locator('app-title-strip-tab [role="tab"][data-tab-type="code"]'),
    ).toBeVisible();
    await expect(window.locator('app-ribbon-strip-container')).toBeVisible();
    await expect(window.locator('app-status-strip-container')).toBeVisible();
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'kept across windows',
    );

    // The first window keeps its own tab, ribbon and status strip, and no longer shows the moved one.
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(1);
    await expect(
      page.locator('app-title-strip-tab [role="tab"][data-tab-type="terminal"]'),
    ).toBeVisible();
    await expect(page.locator('app-code-view')).toHaveCount(0);

    // Typing and the status strip work in the new window: the caret's column follows the typing.
    await window.locator('app-code-view .monaco-editor .view-lines').click();
    await window.keyboard.press(`${MOD}+End`);
    await window.keyboard.type('!');
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'kept across windows!',
    );
    await expect(window.locator('app-status-strip-container')).toContainText('Col 21');

    // Undo carries on in the new window, back past what was typed before the move.
    await window.keyboard.press(`${MOD}+Z`);
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).not.toContainText('!');
    await window.keyboard.press(`${MOD}+Z`);
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).not.toContainText(
      'kept across windows',
    );
    await window.keyboard.press(`${MOD}+Shift+Z`);
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'kept across windows',
    );
    await window.keyboard.press(`${MOD}+Shift+Z`);

    await window.close();
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(2);
    await expect(page.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'kept across windows!',
    );
  });

  test('aWindowWhoseLastTabCloses_closesWithIt', async ({ app, page }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New Code File', 'app-code-view');
    await openTab(app, page, 'New Terminal', 'app-terminal .terminal.xterm');
    const window: Page = await moveToNewWindow(app, page, 'terminal');
    await expect(window.locator('app-terminal .terminal.xterm')).toBeVisible();

    const closed: Promise<void> = window.waitForEvent('close');
    await window.locator('app-title-strip-tab').getByRole('button', { name: 'Close tab' }).click();
    // A terminal still running its shell asks first.
    const ask: Locator = page.locator('app-terminal-confirm-modal');
    if (await ask.isVisible().catch((): boolean => false)) {
      await ask.getByRole('button', { name: /Close/ }).click();
    }

    await closed;
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(1);
  });
});

/**
 * Records what every terminal prints, from now on. Terminals in every window print through the first
 * window's bridge, so this hears them all.
 * @param page The main application window.
 */
async function recordTerminals(page: Page): Promise<void> {
  await page.evaluate((): void => {
    const studio: {
      bridge: { on: (channel: string, listener: (...args: unknown[]) => void) => () => void };
      e2eTerminal?: string[];
    } = window as never;
    const recorded: string[] = [];
    studio.e2eTerminal = recorded;
    studio.bridge.on('terminal:data', (_id: unknown, data: unknown): void => {
      recorded.push(data as string);
    });
  });
}

/**
 * Reads what the terminals have printed so far.
 * @param page The main application window.
 * @returns Returns the output.
 */
function terminalOutput(page: Page): Promise<string> {
  return page.evaluate((): string =>
    (window as never as { e2eTerminal: string[] }).e2eTerminal.join(''),
  );
}

/**
 * Types a command into a window's terminal and runs it.
 * @param window The window showing the terminal.
 * @param command The command.
 */
async function runIn(window: Page, command: string): Promise<void> {
  await window.locator('app-terminal .terminal.xterm:visible').click();
  await window.keyboard.type(command);
  await window.keyboard.press('Enter');
}

/**
 * Closes a window as the user does, through the window itself rather than by taking it away: a Studio
 * window asks about its tabs as it closes.
 * @param app The launched application.
 * @param which The first window, or the newest Studio window of its own.
 */
async function closeAsTheUserDoes(
  app: ElectronApplication,
  which: 'first' | 'newest',
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, target: 'first' | 'newest'): void => {
    const windows: Electron.BrowserWindow[] = BrowserWindow.getAllWindows().sort(
      (a: Electron.BrowserWindow, b: Electron.BrowserWindow): number => a.id - b.id,
    );
    const window: Electron.BrowserWindow | undefined =
      target === 'first'
        ? windows[0]
        : windows
            .filter((candidate: Electron.BrowserWindow): boolean =>
              candidate.webContents.getURL().includes('studio-panel'),
            )
            .at(-1);
    window?.close();
  }, which);
}

/**
 * Reads whether the first window is on screen.
 * @param app The launched application.
 * @returns Returns true when it is.
 */
function firstWindowShows(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(({ BrowserWindow }): boolean => {
    const first: Electron.BrowserWindow | undefined = BrowserWindow.getAllWindows().sort(
      (a: Electron.BrowserWindow, b: Electron.BrowserWindow): number => a.id - b.id,
    )[0];
    return first?.isVisible() ?? false;
  });
}

test.describe('closing Studio windows (#1587)', () => {
  test('closingAWindow_closesItsTabs_askingAboutUnsavedWork_andLeavesTheOthers', async ({
    app,
    page,
  }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New Code File', 'app-code-view');
    await page.locator('app-code-view .monaco-editor .view-lines').click();
    await page.keyboard.type('not saved');
    await openTab(app, page, 'New Terminal', 'app-terminal .terminal.xterm');
    const window: Page = await moveToNewWindow(app, page, 'code');
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'not saved',
    );
    await answerMessageBoxWith(app, "Don't Save");
    const closed: Promise<void> = window.waitForEvent('close');

    await closeAsTheUserDoes(app, 'newest');

    await closed;
    expect(await messageBoxesAsked(app)).toHaveLength(1);
    // The tab closed with its window, rather than coming back to the first.
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(1);
    await expect(page.locator('app-code-view')).toHaveCount(0);
    await expect(page.locator('app-terminal .terminal.xterm')).toBeVisible();
  });

  test('withMoveItsTabsChosen_closingAWindow_bringsItsTabsHome_unasked', async ({ app, page }) => {
    await withTabWindows(app, page, { 'application.whenAWindowCloses': 'move-tabs' });
    await openTab(app, page, 'New Code File', 'app-code-view');
    await page.locator('app-code-view .monaco-editor .view-lines').click();
    await page.keyboard.type('coming home');
    await openTab(app, page, 'New Terminal', 'app-terminal .terminal.xterm');
    const window: Page = await moveToNewWindow(app, page, 'code');
    await answerMessageBoxWith(app, 'Cancel');
    const closed: Promise<void> = window.waitForEvent('close');

    await closeAsTheUserDoes(app, 'newest');

    await closed;
    expect(await messageBoxesAsked(app)).toHaveLength(0);
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(2);
    await expect(page.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'coming home',
    );
  });

  test('keepingAnUnsavedTab_keepsItsWindowOpen', async ({ app, page }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New Code File', 'app-code-view');
    await page.locator('app-code-view .monaco-editor .view-lines').click();
    await page.keyboard.type('kept');
    await openTab(app, page, 'New Markdown File', 'app-markdown-view');
    const window: Page = await moveToNewWindow(app, page, 'code');
    await answerMessageBoxWith(app, 'Cancel');

    await closeAsTheUserDoes(app, 'newest');

    await expect.poll((): Promise<readonly string[]> => messageBoxesAsked(app)).toHaveLength(1);
    await expect(window.locator('app-code-view')).toBeVisible();
    expect(window.isClosed()).toBe(false);
  });

  test('closingTheFirstWindow_whileAnotherIsOpen_hidesIt_andStudioCarriesOn', async ({
    app,
    page,
  }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New Markdown File', 'app-markdown-view');
    await openTab(app, page, 'New Code File', 'app-code-view');
    const window: Page = await moveToNewWindow(app, page, 'code');

    await closeAsTheUserDoes(app, 'first');

    // The first window's tab closed and the window hid; the other is still a whole Studio window.
    await expect.poll((): Promise<boolean> => firstWindowShows(app)).toBe(false);
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(0);
    await window.locator('app-code-view .monaco-editor .view-lines').click();
    await window.keyboard.type('still working');
    await expect(window.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'still working',
    );
    await expect(window.locator('app-ribbon-strip-container')).toBeVisible();

    // A tab opened from there opens there, and the first window stays hidden.
    await window.getByRole('button', { name: 'Welcome' }).click();
    const welcome: Page = await modalWindow(app);
    await welcome.getByText('New Terminal').click();
    await expect(window.locator('app-terminal .terminal.xterm')).toBeVisible();
    expect(await firstWindowShows(app)).toBe(false);
  });
});

/**
 * Moves a tab into another open window from its menu.
 * @param page The window the tab is in.
 * @param type The tab's type.
 * @param number The number of the window it moves to.
 */
async function moveToWindow(page: Page, type: string, number: number): Promise<void> {
  await page
    .locator('app-title-strip-tab', { has: page.locator(`[role="tab"][data-tab-type="${type}"]`) })
    .click({ button: 'right' });
  await page
    .getByRole('menuitem', { name: new RegExp(`^Move Tab to Window ${number}\\b`) })
    .click();
}

test.describe('moving tabs between open windows (#1587)', () => {
  test('aTabMovesToAnyOtherWindow_namedByNumberAndTab_andAnEmptiedWindowCloses', async ({
    app,
    page,
  }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New Code File', 'app-code-view');
    await page.locator('app-code-view .monaco-editor .view-lines').click();
    await page.keyboard.type('travelling');
    await openTab(app, page, 'New Markdown File', 'app-markdown-view');
    await openTab(app, page, 'New Terminal', 'app-terminal .terminal.xterm');
    const second: Page = await moveToNewWindow(app, page, 'code');
    const third: Page = await moveToNewWindow(app, page, 'markdown');

    // The third window offers the other two, numbered in order and named by their active tabs.
    await third.locator('app-title-strip-tab').click({ button: 'right' });
    const items: Locator = third.getByRole('menuitem', { name: /^Move Tab to Window/ });
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toHaveText(/Move Tab to Window 1 — /);
    await expect(items.nth(1)).toHaveText(/Move Tab to Window 2 — /);
    await third.keyboard.press('Escape');

    // Its only tab moves to the second window, and the emptied window closes.
    const closed: Promise<void> = third.waitForEvent('close');
    await moveToWindow(third, 'markdown', 2);
    await closed;
    await expect(second.locator('app-title-strip-tab [role="tab"]')).toHaveCount(2);

    // The code tab goes home to the first window, its text intact, and that window comes forward.
    await moveToWindow(second, 'code', 1);
    await expect
      .poll((): Promise<boolean> =>
        app.evaluate(({ BrowserWindow }): boolean => {
          const first: Electron.BrowserWindow | undefined = BrowserWindow.getAllWindows().sort(
            (a: Electron.BrowserWindow, b: Electron.BrowserWindow): number => a.id - b.id,
          )[0];
          return BrowserWindow.getFocusedWindow() === first;
        }),
      )
      .toBe(true);
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(2);
    await expect(page.locator('app-code-view .monaco-editor .view-lines')).toContainText(
      'travelling',
    );
    await expect(second.locator('app-title-strip-tab [role="tab"]')).toHaveCount(1);
    await expect(second.locator('app-markdown-view')).toBeVisible();
  });
});

test.describe('a workspace moved to its own window (#1587)', () => {
  test('keepsItsFolder_itsUnsavedEdit_andItsShell', async ({ app, page, scratch }) => {
    const file: string = path.join(scratch, 'notes.txt');
    fs.writeFileSync(file, 'first line\n');
    await withTabWindows(app, page);
    await recordTerminals(page);
    await openFolderFromWelcome(app, page, scratch);
    await explorerRow(page, file).dblclick();
    await expect(editorLines(page)).toContainText('first line');
    await editorLines(page).click();
    await page.keyboard.press(`${MOD}+Home`);
    await page.keyboard.type('edited ');
    await documentTab(page, 'Terminal').click();
    await expect(page.locator('app-terminal .terminal.xterm:visible')).toBeVisible();
    await expect.poll((): Promise<string> => terminalOutput(page)).not.toBe('');
    await runIn(page, 'kept=41; echo started$((kept))');
    await expect.poll((): Promise<string> => terminalOutput(page)).toContain('started41');
    // A window's only tab cannot move, so the workspace needs company.
    await openTab(app, page, 'New Code File', 'app-code-view');

    const window: Page = await moveToNewWindow(app, page, 'directory');

    // The new window shows the same workspace: its folder, the edit not yet saved, and the shell
    // that is still running, which remembers what it was told before the move.
    await expect(window.locator('app-directory-view')).toBeVisible();
    await expect(explorerRow(window, file)).toBeVisible();
    await expect(editorLines(window)).toContainText('edited first line');
    await expect(window.locator('app-terminal .terminal.xterm:visible')).toBeVisible();
    await runIn(window, 'echo $((kept + 1))moved');
    await expect.poll((): Promise<string> => terminalOutput(page)).toContain('42moved');
    expect(fs.readFileSync(file, 'utf8')).toBe('first line\n');
    await expect(page.locator('app-directory-view')).toHaveCount(0);

    // The edit made before the move can be undone in the new window.
    await editorLines(window).click();
    for (let step: number = 0; step < 3; step++) {
      await window.keyboard.press(`${MOD}+Z`);
    }
    await expect(editorLines(window)).not.toContainText('edited');
    await expect(editorLines(window)).toContainText('first line');
    for (let step: number = 0; step < 3; step++) {
      await window.keyboard.press(`${MOD}+Shift+Z`);
    }
    await expect(editorLines(window)).toContainText('edited first line');

    // Closing the window brings the workspace home, still the same.
    await window.close();
    await expect(page.locator('app-title-strip-tab [role="tab"]')).toHaveCount(2);
    await page.locator('app-title-strip-tab [role="tab"][data-tab-type="directory"]').click();
    await expect(editorLines(page)).toContainText('edited first line');
    await documentTab(page, 'Terminal').click();
    await runIn(page, 'echo $((kept + 2))home');
    await expect.poll((): Promise<string> => terminalOutput(page)).toContain('43home');
  });
});

/**
 * Opens a tool from the welcome screen's Tools & Settings page.
 * @param app The launched application.
 * @param page The main application window.
 * @param title The tool's card title.
 * @param view The view the tab shows.
 */
async function openTool(
  app: ElectronApplication,
  page: Page,
  title: string,
  view: string,
): Promise<void> {
  if ((await page.locator('app-title-strip-tab').count()) > 0) {
    await page.getByRole('button', { name: 'Welcome' }).click();
  }
  const welcome: Page = await modalWindow(app);
  await welcome.getByRole('tab', { name: 'Tools & Settings' }).click();
  await welcome
    .locator('.welcome__tool')
    .filter({ has: welcome.locator('.welcome__tool-title', { hasText: new RegExp(`^${title}$`) }) })
    .click();
  await expect(page.locator(view)).toBeVisible();
}

test.describe('tools moved to their own window (#1587)', () => {
  let server: http.Server;
  let url: string;

  test.beforeEach(async () => {
    server = http.createServer((_request: http.IncomingMessage, reply: http.ServerResponse) => {
      reply.setHeader('content-type', 'application/json');
      reply.end(JSON.stringify({ kept: 'across windows' }));
    });
    await new Promise<void>((resolve: () => void): void => {
      server.listen(0, '127.0.0.1', resolve);
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  test.afterEach(() => {
    server.close();
  });

  test('anApiExplorer_keepsItsRequestAndItsResponse', async ({ app, page }) => {
    await withTabWindows(app, page);
    await openTab(app, page, 'New API Explorer', 'app-api-explorer-view');
    await page.getByRole('button', { name: 'Request', exact: true }).click();
    const request: Locator = page.locator('app-api-request-panel').last();
    await request.locator('.request__url input').fill(url);
    await request.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(request.locator('.request__status')).toContainText('200');
    await openTab(app, page, 'New Code File', 'app-code-view');

    const window: Page = await moveToNewWindow(app, page, 'api-explorer');

    const moved: Locator = window.locator('app-api-request-panel:visible').last();
    await expect(moved.locator('.request__url input')).toHaveValue(url);
    await expect(moved.locator('.request__status')).toContainText('200');
    await expect(page.locator('app-api-explorer-view')).toHaveCount(0);
  });

  test('aSystemMonitor_staysOnThePageItWasShowing', async ({ app, page }) => {
    await withTabWindows(app, page);
    await openTool(app, page, 'System Monitor', 'app-system-monitor-view');
    await (await ribbonButton(page, 'Memory')).click();
    await expect(page.locator('app-system-monitor-memory-tab')).toBeVisible();
    await openTab(app, page, 'New Code File', 'app-code-view');

    const window: Page = await moveToNewWindow(app, page, 'system-monitor');

    await expect(window.locator('app-system-monitor-memory-tab')).toBeVisible();
    await expect(window.locator('app-system-monitor-overview-tab')).toHaveCount(0);
  });
});

/**
 * Sends a prompt and waits for the fake agent's echo of it.
 * @param chat The conversation surface.
 * @param prompt The prompt.
 */
async function ask(chat: Locator, prompt: string): Promise<void> {
  await chat.getByRole('textbox', { name: 'Message the agent' }).fill(prompt);
  await chat.getByRole('button', { name: 'Send', exact: true }).click();
  // The first turn waits for the agent to start.
  await expect(chat.getByRole('log', { name: 'Conversation' })).toContainText(`echo: ${prompt}`, {
    timeout: 30_000,
  });
  await expect(chat.getByRole('button', { name: 'Stop' })).toBeHidden();
}

test.describe('an agent moved to its own window (#1587)', () => {
  test.use({ seedUserData: { write: (dir: string): void => seedFakeHarness(dir) } });

  test('keepsItsConversation_andAnswersInItsNewWindow', async ({ app, page }) => {
    // The connection first: adopting it saves the settings, which would put back the switch.
    await adoptFakeHarnessConnection(await modalWindow(app));
    await withTabWindows(app, page);
    await (await modalWindow(app)).getByText('New Agent').click();

    await ask(page.locator('app-agent-chat'), 'before the move');
    // A window keeps at least one tab, so the agent's has company.
    await openTab(app, page, 'New Code File', 'app-code-view');

    const window: Page = await moveToNewWindow(app, page, 'agent');

    // The conversation came with it, and its agent answers there: the chat in the new window shows
    // what streams in (#1587).
    const moved: Locator = window.locator('app-agent-chat');
    await expect(moved.getByRole('log', { name: 'Conversation' })).toContainText(
      'echo: before the move',
    );
    await ask(moved, 'after the move');
  });

  test('missionControl_isOneAWindow_showingOnlyThatWindowsAgents', async ({ app, page }) => {
    await adoptFakeHarnessConnection(await modalWindow(app));
    await withTabWindows(app, page);
    await (await modalWindow(app)).getByText('New Agent').click();
    await ask(page.locator('app-agent-chat'), 'stays here');
    // A second agent, asked nothing until it is alone in a window of its own: an inactive tab's chat
    // stays mounted, so two in one window cannot be told apart by what is on screen.
    await page.getByRole('button', { name: 'Welcome' }).click();
    await (await modalWindow(app)).getByText('New Agent').click();
    await expect(page.locator('app-agent-chat')).toHaveCount(2);

    // The second agent, the one in front, moves to a window of its own.
    const opened: Promise<Page> = app.waitForEvent('window', {
      predicate: (window: Page): boolean => window.url().includes('studio-panel'),
    });
    await page
      .locator('app-title-strip-tab', { has: page.locator('[role="tab"][data-tab-type="agent"]') })
      .last()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Tab in New Window' }).click();
    const window: Page = await opened;
    await ask(window.locator('app-agent-chat'), 'goes there');

    /**
     * Gets the agents a window's Mission Control shows.
     * @param surface The window.
     * @returns Returns its Mission Control's columns.
     */
    const columns: (surface: Page) => Locator = (surface: Page): Locator =>
      surface.locator('app-mission-control-view app-mission-control-agent-tile:visible');

    await page.getByRole('button', { name: 'Mission Control', exact: true }).click();
    await expect(columns(page)).toHaveCount(1);
    await expect(columns(page)).toContainText('echo: stays here');

    await window.getByRole('button', { name: 'Mission Control', exact: true }).click();
    await expect(columns(window)).toHaveCount(1);
    await expect(columns(window)).toContainText('echo: goes there');
    // The first window keeps its own Mission Control.
    await expect(page.locator('[role="tab"][data-tab-type="mission-control"]')).toHaveCount(1);
    await expect(window.locator('[role="tab"][data-tab-type="mission-control"]')).toHaveCount(1);
  });
});
