import { computed, DestroyRef, effect, inject, Injectable, Signal, untracked } from '@angular/core';
import { type AgentBoardEntry, agentBoardKey } from '@shared/api/agent-board-channels';
import type { ForgeIssue, ForgePullRequest, ForgeRepositoryRef } from '@shared/api/forge-types';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { AgentBoards } from '@shared/angular/services/agent-board/agent-boards';
import { buildBoard } from '@shared/angular/services/agent-board/build-board';
import {
  ForgeRepository,
  ForgeSection,
} from '@shared/angular/services/forge-repository/forge-repository';

/**
 * The sections of the workspace's repository the board keeps current.
 */
const WATCHED: readonly string[] = ['issues', 'pullRequests'];

/**
 * The agent work board of the repository a workspace is in (#1683): its open issues and pull requests
 * from its host, and what the agents have said about them, as the cards the Board panel and the
 * workspace's Board tab in Mission Control show.
 *
 * It keeps the repository's issues and pull requests current while the workspace is in front, and
 * re-reads its recent pull requests whenever an agent reports, so a pull request opened for a claimed
 * issue's branch, or merged, shows up.
 *
 * Provided per workspace, beside the {@link ForgeRepository} it reads.
 */
@Injectable()
export class WorkspaceBoard {
  /**
   * Holds the workspace's repository on its host.
   */
  private readonly forge: ForgeRepository = inject(ForgeRepository);

  /**
   * Holds what the agents have said about each repository's issues.
   */
  private readonly boards: AgentBoards = inject(AgentBoards);

  /**
   * Gets the repository's board key, or null while the workspace is in no repository on a host.
   */
  private readonly key: Signal<string | null> = computed((): string | null => {
    const reference: ForgeRepositoryRef | null = this.forge.repositoryRef();
    return reference === null
      ? null
      : agentBoardKey(reference.host, reference.owner, reference.name);
  });

  /**
   * Gets what the agents have said about the repository's issues.
   */
  private readonly entries: Signal<readonly AgentBoardEntry[]> = this.boards.watch(
    (): string | null => this.key(),
  );

  /**
   * Gets the board, or null while the workspace is in no repository on a host.
   */
  public readonly board: Signal<Board | null> = computed((): Board | null => {
    const reference: ForgeRepositoryRef | null = this.forge.repositoryRef();
    if (reference === null) {
      return null;
    }
    const issues: ForgeSection<ForgeIssue> = this.forge.issues();
    const open: ForgeSection<ForgePullRequest> = this.forge.pullRequests();
    return buildBoard({
      repository: `${reference.owner}/${reference.name}`,
      issues: issues.items,
      pullRequests: [...this.forge.mergedPullRequests(), ...open.items],
      entries: this.entries(),
      now: Date.now(),
    });
  });

  /**
   * Gets whether the repository has issues to put on a board, which is when an agent working in it has a
   * Board tab in Mission Control (#1684).
   */
  public readonly hasIssues: Signal<boolean> = computed(
    (): boolean => (this.board()?.cards.length ?? 0) > 0,
  );

  public constructor() {
    if (!this.forge.isAvailable) {
      return;
    }
    void this.forge.loadIssues();
    void this.forge.loadPullRequests();
    for (const key of WATCHED) {
      this.forge.watch(key);
    }
    // An agent's report may name a branch whose pull request has just been opened or merged.
    effect((): void => {
      this.entries();
      untracked((): void => void this.forge.loadMergedPullRequests());
    });
    inject(DestroyRef).onDestroy((): void => {
      for (const key of WATCHED) {
        this.forge.unwatch(key);
      }
    });
  }
}
