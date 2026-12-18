import { signal, Signal, WritableSignal } from '@angular/core';
import type { BoardProjectChoice, BoardProjectStatus } from '@shared/api/agent-board-channels';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentHost, AgentHosts } from '@shared/angular/services/agent-hosts/agent-hosts';
import {
  Board,
  BoardCard,
  DEFAULT_BOARD_COLUMNS,
} from '@shared/angular/services/agent-board/agent-board';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import {
  REPOSITORY_WORKTREES,
  RepositoryWorktree,
  RepositoryWorktrees,
} from '@shared/angular/services/repository-worktrees/repository-worktrees';
import { Shell } from '@shared/angular/services/shell/shell';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { WorkspaceBoard } from '../../workspace-board/workspace-board';
import { WorkspaceBoardProject } from '../../workspace-board/workspace-board-project';
import { BoardPanel } from './board-panel';

/**
 * Builds a worktree.
 * @param branch The branch it has checked out.
 * @param more The rest.
 * @returns Returns the worktree.
 */
function worktreeOf(branch: string, more: Partial<RepositoryWorktree> = {}): RepositoryWorktree {
  return {
    id: `/repo/.studio/worktrees/${branch}`,
    label: branch,
    path: `/repo/.studio/worktrees/${branch}`,
    branch,
    changes: 0,
    current: false,
    main: false,
    missing: false,
    ...more,
  };
}

/**
 * Builds an agent host as far as finding a conversation goes.
 * @param tabId The tab it is in.
 * @param session Its agent session.
 * @param windowId The window it is shown in.
 * @returns Returns the host.
 */
function hostOf(tabId: string, session: string, windowId: string = 'main'): AgentHost {
  return {
    tabId,
    windowId,
    agent: { agentSession: signal<string>(session) } as Partial<Agent> as Agent,
  } as Partial<AgentHost> as AgentHost;
}

describe('BoardPanel (#1680)', () => {
  let fixture: ComponentFixture<BoardPanel>;
  let board: WritableSignal<Board | null>;
  let opened: string[];

  /**
   * Shows one card on the board.
   * @param card The card.
   */
  function show(card: Partial<BoardCard>): void {
    board.set({
      repository: 'onix-labs/studio',
      columns: DEFAULT_BOARD_COLUMNS,
      cards: [{ issue: 7, title: 'Seven', labels: [], stage: 'in-progress', updated: '', ...card }],
    });
    fixture.detectChanges();
  }

  /**
   * Right-clicks the card and reads its menu.
   * @returns Returns the menu's items.
   */
  function menu(): HTMLButtonElement[] {
    (fixture.nativeElement as HTMLElement)
      .querySelector('app-agent-board-card')
      ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    return [...document.querySelectorAll<HTMLButtonElement>('.app-menu-panel__item')];
  }

  /**
   * Reads the labels of the card's menu.
   * @returns Returns them.
   */
  function labels(): readonly string[] {
    const items: readonly string[] = menu().map(
      (item: HTMLButtonElement): string => item.textContent?.trim() ?? '',
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    return items;
  }

  /**
   * Chooses an item from the card's menu.
   * @param label The item's label.
   */
  function choose(label: string): void {
    menu()
      .find((item: HTMLButtonElement): boolean => item.textContent?.trim() === label)
      ?.click();
    fixture.detectChanges();
  }

  beforeEach(() => {
    board = signal<Board | null>(null);
    opened = [];
    const worktrees: Signal<readonly RepositoryWorktree[] | null> = signal<
      readonly RepositoryWorktree[] | null
    >([
      worktreeOf('main', { main: true, current: true, path: '/repo', id: '/repo' }),
      worktreeOf('feat/seven'),
      worktreeOf('feat/gone', { missing: true }),
      worktreeOf('feat/outside', {
        path: '/elsewhere/feat-outside',
        id: '/elsewhere/feat-outside',
      }),
      worktreeOf('feat/escape', {
        path: '/repo/.studio/worktrees/../../elsewhere',
        id: '/repo/.studio/worktrees/../../elsewhere',
      }),
    ]);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: WorkspaceBoard,
          useValue: { board, attach: (): (() => void) => (): void => undefined },
        },
        {
          provide: Shell,
          useValue: {
            openExternal: (url: string): Promise<void> =>
              Promise.resolve(void opened.push(`browser ${url}`)),
          },
        },
        {
          provide: REPOSITORY_WORKTREES,
          useValue: {
            worktrees,
            open: (id: string): void => void opened.push(`worktree ${id}`),
          } as Partial<RepositoryWorktrees>,
        },
        { provide: Agent, useValue: { agentSession: signal<string>('own-session') } },
        {
          provide: AgentHosts,
          useValue: {
            hosts: signal<readonly AgentHost[]>([
              hostOf('tab-2', 'other-session'),
              hostOf('tab-3', 'far-session', 'another-window'),
            ]),
          },
        },
        { provide: SHELL_WINDOW, useValue: 'main' },
        {
          provide: Tabs,
          useValue: { activate: (id: string): void => void opened.push(`tab ${id}`) },
        },
        {
          provide: DockReveal,
          useValue: { open: (id: string): void => void opened.push(`panel ${id}`) },
        },
      ],
    });
    fixture = TestBed.createComponent(BoardPanel);
    const panel: Partial<DockPanel> = { id: 'board' };
    fixture.componentRef.setInput('panel', panel);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });

  it('aCardWithNothingToOpen_hasNoMenu', () => {
    show({});

    expect(labels()).toEqual([]);
  });

  it('aCardsIssueAndPullRequest_openInTheBrowser', () => {
    show({
      url: 'https://github.com/onix-labs/studio/issues/7',
      pullRequest: {
        number: 9,
        checks: 'passing',
        url: 'https://github.com/onix-labs/studio/pull/9',
      },
    });
    expect(labels()).toEqual(['Open Issue', 'Open Pull Request']);

    choose('Open Issue');
    choose('Open Pull Request');

    expect(opened).toEqual([
      'browser https://github.com/onix-labs/studio/issues/7',
      'browser https://github.com/onix-labs/studio/pull/9',
    ]);
  });

  it('aCardOnAWorktreesBranch_opensTheWorktreeAsAWorkspace', () => {
    show({ branch: 'feat/seven' });

    choose('Open Worktree');

    expect(opened).toEqual(['worktree /repo/.studio/worktrees/feat/seven']);
  });

  it('aCardOnTheWorkspacesOwnBranch_orAMissingWorktree_orNone_offersNoWorktree', () => {
    show({ branch: 'main' });
    expect(labels()).toEqual([]);

    show({ branch: 'feat/gone' });
    expect(labels()).toEqual([]);

    show({ branch: 'feat/elsewhere' });
    expect(labels()).toEqual([]);
  });

  it('aWorktreeOutsideTheRepositorysStudioWorktreesFolder_isNotOffered', () => {
    show({ branch: 'feat/outside' });
    expect(labels()).toEqual([]);

    show({ branch: 'feat/escape' });
    expect(labels()).toEqual([]);
  });

  it('aCardReportedFromThisWorkspacesAgent_showsItsAgentPanel', () => {
    show({ conversation: 'own-session' });

    choose('Open Conversation');

    expect(opened).toEqual(['panel agent']);
  });

  it('aCardReportedFromAnotherTabsAgent_bringsThatTabToTheFront', () => {
    show({ conversation: 'other-session' });

    choose('Open Conversation');

    expect(opened).toEqual(['tab tab-2']);
  });

  it('aCardReportedFromAConversationNotOpenInThisWindow_offersNone', () => {
    show({ conversation: 'far-session' });
    expect(labels()).toEqual([]);

    show({ conversation: 'closed-session' });
    expect(labels()).toEqual([]);
  });
});

describe('BoardPanel: the GitHub project (#1681)', () => {
  let fixture: ComponentFixture<BoardPanel>;
  let status: WritableSignal<BoardProjectStatus>;
  let choices: WritableSignal<readonly BoardProjectChoice[] | null>;
  let calls: string[];

  /**
   * Opens the menu of where the board is kept and reads it.
   * @returns Returns its items' labels.
   */
  function openMenu(): readonly string[] {
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.board__project button')
      ?.click();
    fixture.detectChanges();
    return [...document.querySelectorAll<HTMLButtonElement>('.app-menu-panel__item')].map(
      (item: HTMLButtonElement): string => item.textContent?.trim() ?? '',
    );
  }

  /**
   * Chooses an item from the open menu.
   * @param label The item's label.
   */
  function choose(label: string): void {
    [...document.querySelectorAll<HTMLButtonElement>('.app-menu-panel__item')]
      .find((item: HTMLButtonElement): boolean => item.textContent?.trim() === label)
      ?.click();
    fixture.detectChanges();
  }

  beforeEach(() => {
    status = signal<BoardProjectStatus>({ state: 'unlinked' });
    choices = signal<readonly BoardProjectChoice[] | null>(null);
    calls = [];
    const project: Partial<WorkspaceBoardProject> = {
      status,
      choices,
      busy: signal<boolean>(false),
      error: signal<string | null>(null),
      listProjects: (): Promise<void> => Promise.resolve(void calls.push('list')),
      create: (): Promise<void> => Promise.resolve(void calls.push('create')),
      accept: (): Promise<void> => Promise.resolve(void calls.push('accept')),
      link: (choice: BoardProjectChoice | null): Promise<void> =>
        Promise.resolve(void calls.push(`link ${choice === null ? 'none' : choice.number}`)),
    };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: WorkspaceBoard,
          useValue: {
            board: signal<Board>({
              repository: 'octo/app',
              columns: DEFAULT_BOARD_COLUMNS,
              cards: [],
            }),
            attach: (): (() => void) => (): void => undefined,
          },
        },
        { provide: WorkspaceBoardProject, useValue: project },
        {
          provide: Shell,
          useValue: {
            openExternal: (url: string): Promise<void> => Promise.resolve(void calls.push(url)),
          },
        },
        { provide: AgentHosts, useValue: { hosts: signal<readonly AgentHost[]>([]) } },
        { provide: SHELL_WINDOW, useValue: 'main' },
        { provide: Tabs, useValue: {} },
        { provide: DockReveal, useValue: {} },
      ],
    });
    fixture = TestBed.createComponent(BoardPanel);
    fixture.componentRef.setInput('panel', { id: 'board' });
    fixture.detectChanges();
  });

  afterEach(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });

  it('menu_unlinked_offersToCreateOrLink_andListsTheProjectsAsItOpens', () => {
    expect(openMenu()).toEqual(['Create a GitHub project', 'Link to a GitHub project']);
    expect(calls).toEqual(['list']);

    choose('Create a GitHub project');

    expect(calls).toEqual(['list', 'create']);
  });

  it('menu_linked_offersToOpenOrUnlinkTheProject', () => {
    status.set({
      state: 'synced',
      title: 'App board',
      url: 'https://github.com/orgs/octo/projects/3',
    });
    fixture.detectChanges();

    expect(openMenu()).toEqual(['Open on GitHub', 'Unlink from GitHub']);
    choose('Open on GitHub');
    openMenu();
    choose('Unlink from GitHub');

    expect(calls).toEqual(['https://github.com/orgs/octo/projects/3', 'link none']);
  });

  it('menu_awaiting_offersToUseTheCommittedProjectHere', () => {
    status.set({
      state: 'awaiting',
      awaiting: { owner: 'octo', number: 3, public: false },
      problem: 'Studio sends nothing to it from this computer until you choose to use it.',
    });
    fixture.detectChanges();

    expect(openMenu()).toEqual(['Use this project here', 'Unlink from GitHub']);
    choose('Use this project here');

    expect(calls).toEqual(['accept']);
  });

  it('menu_awaitingAPublicProject_saysItIsPublic', () => {
    status.set({ state: 'awaiting', awaiting: { owner: 'octo', number: 3, public: true } });
    fixture.detectChanges();

    expect(openMenu()[0]).toBe('Use this public project anyway');
  });
});
