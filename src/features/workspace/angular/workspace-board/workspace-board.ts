import {
  computed,
  DestroyRef,
  effect,
  EffectRef,
  inject,
  Injectable,
  Injector,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { type AgentBoardEntry, agentBoardKey } from '@shared/api/agent-board-channels';
import type { ForgeIssue, ForgePullRequest, ForgeRepositoryRef } from '@shared/api/forge-types';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { AgentBoards } from '@shared/angular/services/agent-board/agent-boards';
import { buildBoard } from '@shared/angular/services/agent-board/build-board';
import {
  ForgeRepository,
  ForgeSection,
} from '@shared/angular/services/forge-repository/forge-repository';
import { GitRemote } from '@shared/angular/services/repository/repository-data';
import { Repository } from '@shared/angular/services/repository/repository';

/**
 * The sections of the workspace's repository the board keeps current.
 */
const WATCHED: readonly string[] = ['issues', 'pullRequests'];

/**
 * The name the board watches the repository's sections under, beside the Repository panel's own.
 */
const WATCH_OWNER: string = 'agent-board';

/**
 * How often the cards' ages are worked out again while the board is shown, in milliseconds.
 */
const AGE_TICK_MS: number = 60_000;

/**
 * The agent work board of the repository a workspace is in (#1683): its open issues and pull requests
 * from its host, and what the agents have said about them, as the cards the Board panel and the
 * workspace's Board tab in Mission Control show.
 *
 * It costs next to nothing until something shows it: the workspace's remotes are matched to a hosting
 * plugin, so a surface knows there is a board, but only while a surface {@link attach}es — for as long as
 * it shows the board — are the repository's issues and pull requests read and kept current. Recent pull
 * requests are read again whenever the branches the agents named change, so a pull request opened for a
 * claimed issue's branch, or merged, shows up.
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
   * Holds the injector the attached effects run in.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds how many surfaces show the board.
   */
  private attached: number = 0;

  /**
   * Holds the effects and timer that keep the board current while it is shown.
   */
  private running: { readonly effects: readonly EffectRef[]; readonly timer: number } | null = null;

  /**
   * Holds the time the cards' ages are counted to, moved on while the board is shown.
   */
  private readonly now: WritableSignal<number> = signal<number>(Date.now());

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
   * Gets the branches the agents named, as one string, which changes only when one does.
   */
  private readonly branches: Signal<string> = computed((): string =>
    [
      ...new Set<string>(
        this.entries()
          .map((entry: AgentBoardEntry): string | undefined => entry.branch)
          .filter((branch: string | undefined): branch is string => branch !== undefined),
      ),
    ]
      .sort()
      .join('\n'),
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
      now: this.now(),
    });
  });

  public constructor() {
    // Which repository on its host the workspace is in, so a surface knows whether there is a board to
    // show. Matching the remotes to a hosting plugin reads nothing of the repository's issues.
    const repository: Repository = inject(Repository);
    if (this.forge.isAvailable) {
      effect((): void => {
        const remotes: readonly GitRemote[] = repository.remotes();
        if (remotes.length > 0) {
          untracked((): void => void this.forge.detect());
        }
      });
    }
    inject(DestroyRef).onDestroy((): void => this.stop());
  }

  /**
   * Keeps the board current while a surface shows it.
   * @returns Returns a function the surface calls when it no longer shows it.
   */
  public attach(): () => void {
    this.attached += 1;
    if (this.attached === 1) {
      this.start();
    }
    let detached: boolean = false;
    return (): void => {
      if (detached) {
        return;
      }
      detached = true;
      this.attached -= 1;
      if (this.attached === 0) {
        this.stop();
      }
    };
  }

  /**
   * Starts reading the repository's sections, once the repository is known, and keeping them current.
   */
  private start(): void {
    if (!this.forge.isAvailable) {
      return;
    }
    for (const key of WATCHED) {
      this.forge.watch(key, WATCH_OWNER);
    }
    const load: EffectRef = effect(
      (): void => {
        if (this.forge.repositoryRef() === null) {
          return;
        }
        untracked((): void => {
          void this.forge.loadIssues();
          void this.forge.loadPullRequests();
        });
      },
      { injector: this.injector },
    );
    // A pull request may have been opened or merged for a branch an agent has just named.
    const merged: EffectRef = effect(
      (): void => {
        if (this.forge.repositoryRef() === null) {
          return;
        }
        this.branches();
        untracked((): void => void this.forge.loadMergedPullRequests());
      },
      { injector: this.injector },
    );
    this.now.set(Date.now());
    const timer: number = window.setInterval((): void => this.now.set(Date.now()), AGE_TICK_MS);
    this.running = { effects: [load, merged], timer };
  }

  /**
   * Stops keeping the board current.
   */
  private stop(): void {
    if (this.running === null) {
      return;
    }
    for (const running of this.running.effects) {
      running.destroy();
    }
    window.clearInterval(this.running.timer);
    this.running = null;
    for (const key of WATCHED) {
      this.forge.unwatch(key, WATCH_OWNER);
    }
  }
}
