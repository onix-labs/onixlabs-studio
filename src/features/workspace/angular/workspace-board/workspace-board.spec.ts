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
import { WorkspaceBoard } from './workspace-board';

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
  let calls: string[];

  beforeEach(() => {
    reference = signal<ForgeRepositoryRef | null>(null);
    remotes = signal<readonly GitRemote[]>([]);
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
      detect: (): Promise<ForgeRepositoryRef | null> => {
        calls.push('detect');
        return Promise.resolve(null);
      },
      loadIssues: (): Promise<void> => Promise.resolve(void calls.push('issues')),
      loadPullRequests: (): Promise<void> => Promise.resolve(void calls.push('pull requests')),
      loadMergedPullRequests: (): Promise<void> => Promise.resolve(void calls.push('merged')),
      watch: (key: string, owner: string): void => void calls.push(`watch ${key} ${owner}`),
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
    expect(calls).toEqual(['watch issues agent-board', 'watch pullRequests agent-board']);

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
});
