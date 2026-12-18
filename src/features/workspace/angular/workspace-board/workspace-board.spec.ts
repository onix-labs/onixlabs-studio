import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type { ForgeIssue, ForgePullRequest, ForgeRepositoryRef } from '@shared/api/forge-types';
import { AgentBoards } from '@shared/angular/services/agent-board/agent-boards';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import {
  ForgeRepository,
  ForgeSection,
} from '@shared/angular/services/forge-repository/forge-repository';
import { Repository } from '@shared/angular/services/repository/repository';
import { GitRemote } from '@shared/angular/services/repository/repository-data';
import type { BoardConfigRead } from '@shared/api/board-config';
import { WorkspaceBoard } from './workspace-board';
import { WorkspaceBoardSettings } from './workspace-board-settings';

/**
 * Builds a section of items.
 * @param items The items.
 * @returns Returns the section.
 */
function sectionOf<T>(items: readonly T[]): ForgeSection<T> {
  return { state: 'ready', items, stale: false, message: null };
}

const REFERENCE: ForgeRepositoryRef = {
  provider: 'GitHub',
  host: 'github.com',
  owner: 'onix-labs',
  name: 'studio',
};

describe('WorkspaceBoard (#1683)', () => {
  let reference: WritableSignal<ForgeRepositoryRef | null>;
  let remotes: WritableSignal<readonly GitRemote[]>;
  let entries: WritableSignal<readonly AgentBoardEntry[]>;
  let viewActive: WritableSignal<boolean>;
  let issues: WritableSignal<ForgeSection<ForgeIssue>>;
  let recentIssues: WritableSignal<readonly ForgeIssue[]>;
  let calls: string[];
  let settings: WritableSignal<BoardConfigRead>;
  let following: number;

  beforeEach(() => {
    settings = signal<BoardConfigRead>({ config: {} });
    following = 0;
    reference = signal<ForgeRepositoryRef | null>(null);
    remotes = signal<readonly GitRemote[]>([]);
    entries = signal<readonly AgentBoardEntry[]>([]);
    viewActive = signal<boolean>(true);
    recentIssues = signal<readonly ForgeIssue[]>([]);
    calls = [];
    const issue: Partial<ForgeIssue> = {
      number: 3,
      title: 'Fix it',
      labels: [],
      state: 'open',
      updatedAt: new Date().toISOString(),
    };
    const forge: Partial<ForgeRepository> = {
      isAvailable: true,
      repositoryRef: reference,
      issues: (issues = signal<ForgeSection<ForgeIssue>>(sectionOf([issue as ForgeIssue]))),
      recentIssues,
      viewActive,
      pullRequests: signal<ForgeSection<ForgePullRequest>>(sectionOf<ForgePullRequest>([])),
      mergedPullRequests: signal<readonly ForgePullRequest[]>([]),
      detect: (): Promise<ForgeRepositoryRef | null> => {
        calls.push('detect');
        return Promise.resolve(null);
      },
      loadIssues: (): Promise<void> => Promise.resolve(void calls.push('issues')),
      loadPullRequests: (): Promise<void> => Promise.resolve(void calls.push('pull requests')),
      loadMergedPullRequests: (): Promise<void> => Promise.resolve(void calls.push('merged')),
      loadRecentIssues: (): Promise<void> => Promise.resolve(void calls.push('recent')),
      watch: (key: string, owner: string, whileHidden?: boolean): void =>
        void calls.push(`watch ${key} ${owner}${whileHidden === true ? ' hidden' : ''}`),
      unwatch: (key: string, owner: string): void => void calls.push(`unwatch ${key} ${owner}`),
    };
    const boards: Partial<AgentBoards> = {
      watch: (): typeof entries => entries,
    };
    TestBed.configureTestingModule({
      providers: [
        WorkspaceBoard,
        { provide: ForgeRepository, useValue: forge },
        { provide: AgentBoards, useValue: boards },
        { provide: Repository, useValue: { remotes } },
        {
          provide: WorkspaceBoardSettings,
          useValue: {
            settings,
            follow: (): (() => void) => {
              following++;
              return (): void => void following--;
            },
          } satisfies Partial<WorkspaceBoardSettings>,
        },
      ],
    });
  });

  it('board_isNoneOutsideARepositoryOnAHost', () => {
    expect(TestBed.inject(WorkspaceBoard).board()).toBeNull();
  });

  it('board_isTheRepositorysIssues_withWhatTheAgentsSaid', () => {
    const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
    reference.set(REFERENCE);
    entries.set([{ issue: 3, stage: 'testing', worker: 'Agent 1', updatedAt: Date.now() }]);

    const built: Board | null = board.board();

    expect(built?.repository).toBe('onix-labs/studio');
    expect(built?.cards.map((card): string => `${card.issue} ${card.stage}`)).toEqual([
      '3 testing',
    ]);
  });

  it('readsNothingOfTheRepository_untilSomethingShowsTheBoard_butFindsWhichItIs', () => {
    TestBed.inject(WorkspaceBoard);
    remotes.set([{ name: 'origin', url: 'https://github.com/onix-labs/studio.git' } as GitRemote]);
    TestBed.tick();

    expect(calls).toEqual(['detect']);
  });

  it('whileShown_readsAndWatchesTheRepository_onceItIsKnown_andStopsWhenNothingShowsIt', () => {
    const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
    const first: () => void = board.attach();
    const second: () => void = board.attach();
    TestBed.tick();
    // Kept current even while the workspace is hidden: it is watched only while shown.
    expect(calls).toEqual([
      'watch issues agent-board hidden',
      'watch pullRequests agent-board hidden',
      'watch mergedPullRequests agent-board hidden',
    ]);

    reference.set(REFERENCE);
    TestBed.tick();
    expect(calls).toContain('issues');
    expect(calls).toContain('pull requests');
    expect(calls).toContain('merged');

    first();
    first();
    expect(calls.some((call: string): boolean => call.startsWith('unwatch'))).toBe(false);

    second();
    expect(calls).toContain('unwatch issues agent-board');
    expect(calls).toContain('unwatch pullRequests agent-board');
    expect(calls).toContain('unwatch mergedPullRequests agent-board');
  });

  describe('while shown anywhere (#1679)', () => {
    /**
     * Counts the calls made.
     * @param call The call.
     * @returns Returns how many times it was made.
     */
    function count(call: string): number {
      return calls.filter((made: string): boolean => made === call).length;
    }

    it('thePanel_keepsItCurrentOnlyWhileTheWorkspaceIsInFront', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      viewActive.set(false);
      board.attach();
      TestBed.tick();
      expect(calls).toEqual([]);

      viewActive.set(true);
      TestBed.tick();
      expect(count('watch issues agent-board hidden')).toBe(1);
      expect(count('issues')).toBe(1);

      viewActive.set(false);
      TestBed.tick();
      expect(count('unwatch issues agent-board')).toBe(1);
    });

    it('missionControl_keepsItCurrentWhileItIsInFront_whereverTheWorkspaceIs', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      viewActive.set(false);
      const missionControl: WritableSignal<boolean> = signal<boolean>(true);
      board.attach();
      board.attach(missionControl);
      TestBed.tick();
      expect(count('watch issues agent-board hidden')).toBe(1);

      missionControl.set(false);
      TestBed.tick();
      expect(count('unwatch issues agent-board')).toBe(1);

      missionControl.set(true);
      TestBed.tick();
      expect(count('watch issues agent-board hidden')).toBe(2);
    });

    it('nothingIsRun_onceEverySurfaceHasGone', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      const detach: () => void = board.attach();
      TestBed.tick();
      detach();
      calls = [];

      viewActive.set(false);
      TestBed.tick();
      viewActive.set(true);
      TestBed.tick();

      expect(calls).toEqual([]);
    });
  });

  describe('claimed issues no longer open (#1679)', () => {
    it('readsRecentIssues_onceEachTimeTheMissingClaimsChange_andShowsItClosed', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      board.attach();
      TestBed.tick();
      const recent: () => number = (): number =>
        calls.filter((call: string): boolean => call === 'recent').length;
      expect(recent()).toBe(0);

      entries.set([{ issue: 8, stage: 'testing', worker: 'A', updatedAt: 1 }]);
      TestBed.tick();
      expect(recent()).toBe(1);

      // A report on the same claim changes nothing that is missing.
      entries.set([{ issue: 8, stage: 'review', worker: 'A', updatedAt: 2 }]);
      TestBed.tick();
      expect(recent()).toBe(1);
      expect(calls.some((call: string): boolean => call.includes('recentIssues'))).toBe(false);

      recentIssues.set([
        {
          number: 8,
          title: 'Gone',
          labels: [],
          state: 'closed',
          updatedAt: '',
        } as Partial<ForgeIssue> as ForgeIssue,
      ]);
      expect(board.board()?.cards.find((card): boolean => card.issue === 8)?.stage).toBe('closed');

      entries.set([
        { issue: 8, stage: 'review', worker: 'A', updatedAt: 2 },
        { issue: 9, stage: 'testing', worker: 'B', updatedAt: 3 },
      ]);
      TestBed.tick();
      expect(recent()).toBe(2);
    });

    it('readsNoRecentIssues_beforeTheOpenOnesWereRead', () => {
      issues.set({ state: 'loading', items: [], stale: false, message: null });
      entries.set([{ issue: 3, stage: 'testing', worker: 'A', updatedAt: 1 }]);
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      board.attach();
      TestBed.tick();

      expect(calls).not.toContain('recent');
    });

    it('readsNoRecentIssues_forClaimsStudioAlreadyFoundFinished (#1773)', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      board.attach();
      TestBed.tick();

      entries.set([{ issue: 8, stage: 'review', worker: 'A', updatedAt: 1, finished: 'merged' }]);
      TestBed.tick();

      expect(calls).not.toContain('recent');
      expect(board.board()?.cards.find((card): boolean => card.issue === 8)?.stage).toBe('merged');
    });
  });

  it('rereadsMergedPullRequests_onlyWhenTheBranchesTheAgentsNamedChange', () => {
    const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
    reference.set(REFERENCE);
    board.attach();
    TestBed.tick();
    const merged: () => number = (): number =>
      calls.filter((call: string): boolean => call === 'merged').length;
    const before: number = merged();

    entries.set([{ issue: 3, stage: 'testing', worker: 'A', updatedAt: 1 }]);
    TestBed.tick();
    expect(merged()).toBe(before);

    entries.set([{ issue: 3, stage: 'testing', worker: 'A', branch: 'fix/3', updatedAt: 2 }]);
    TestBed.tick();
    expect(merged()).toBe(before + 1);

    entries.set([{ issue: 3, stage: 'review', worker: 'A', branch: 'fix/3', updatedAt: 3 }]);
    TestBed.tick();
    expect(merged()).toBe(before + 1);
  });

  describe('the team’s board settings (#1680)', () => {
    it('board_hasTheTeamsColumnsAndLimit_andFollowsThemLive', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      reference.set(REFERENCE);
      expect(board.board()?.columns.length).toBe(8);

      settings.set({
        config: {
          columns: [
            { name: 'To do', stages: ['open'] },
            {
              name: 'Doing',
              stages: ['in-progress', 'testing', 'pull-request', 'review', 'merged', 'closed'],
            },
          ],
          maxAgents: 2,
        },
      });

      expect(board.board()?.columns.map((column): string => column.title)).toEqual([
        'To do',
        'Doing',
      ]);
      expect(board.board()?.agentLimit).toBe(2);

      settings.set({ config: {}, problem: 'It is not valid JSON.' });
      expect(board.board()?.columns.length).toBe(8);
      expect(board.board()?.settingsProblem).toBe('It is not valid JSON.');
    });

    it('settings_areFollowedOnlyWhileTheBoardIsShown', () => {
      const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
      expect(following).toBe(0);

      const detach: () => void = board.attach();
      TestBed.tick();
      expect(following).toBe(1);

      viewActive.set(false);
      TestBed.tick();
      expect(following).toBe(0);

      viewActive.set(true);
      TestBed.tick();
      expect(following).toBe(1);

      detach();
      expect(following).toBe(0);
    });
  });
});
