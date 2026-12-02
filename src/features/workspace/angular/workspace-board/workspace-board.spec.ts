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
import { WorkspaceBoard } from './workspace-board';

/**
 * Builds a section of items.
 * @param items The items.
 * @returns Returns the section.
 */
function sectionOf<T>(items: readonly T[]): ForgeSection<T> {
  return { state: 'ready', items, stale: false, message: null };
}

describe('WorkspaceBoard (#1683)', () => {
  let reference: WritableSignal<ForgeRepositoryRef | null>;
  let entries: WritableSignal<readonly AgentBoardEntry[]>;
  let calls: string[];

  beforeEach(() => {
    reference = signal<ForgeRepositoryRef | null>(null);
    entries = signal<readonly AgentBoardEntry[]>([]);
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
      issues: signal<ForgeSection<ForgeIssue>>(sectionOf([issue as ForgeIssue])),
      pullRequests: signal<ForgeSection<ForgePullRequest>>(sectionOf<ForgePullRequest>([])),
      mergedPullRequests: signal<readonly ForgePullRequest[]>([]),
      loadIssues: (): Promise<void> => Promise.resolve(void calls.push('issues')),
      loadPullRequests: (): Promise<void> => Promise.resolve(void calls.push('pull requests')),
      loadMergedPullRequests: (): Promise<void> => Promise.resolve(void calls.push('merged')),
      watch: (key: string): void => void calls.push(`watch ${key}`),
      unwatch: (key: string): void => void calls.push(`unwatch ${key}`),
    };
    const boards: Partial<AgentBoards> = {
      watch: (): typeof entries => entries,
    };
    TestBed.configureTestingModule({
      providers: [
        WorkspaceBoard,
        { provide: ForgeRepository, useValue: forge },
        { provide: AgentBoards, useValue: boards },
      ],
    });
  });

  it('board_isNoneOutsideARepositoryOnAHost', () => {
    expect(TestBed.inject(WorkspaceBoard).board()).toBeNull();
  });

  it('board_isTheRepositorysIssues_withWhatTheAgentsSaid', () => {
    const board: WorkspaceBoard = TestBed.inject(WorkspaceBoard);
    reference.set({ provider: 'GitHub', host: 'github.com', owner: 'onix-labs', name: 'studio' });
    entries.set([{ issue: 3, stage: 'testing', worker: 'Agent 1', updatedAt: Date.now() }]);

    const built: Board | null = board.board();

    expect(built?.repository).toBe('onix-labs/studio');
    expect(built?.cards.map((card): string => `${card.issue} ${card.stage}`)).toEqual([
      '3 testing',
    ]);
    expect(board.hasIssues()).toBe(true);
  });

  it('keepsTheIssuesAndPullRequestsCurrent_untilDestroyed', () => {
    TestBed.inject(WorkspaceBoard);
    expect(calls).toEqual(['issues', 'pull requests', 'watch issues', 'watch pullRequests']);

    TestBed.resetTestingModule();

    expect(calls).toContain('unwatch issues');
    expect(calls).toContain('unwatch pullRequests');
  });
});
