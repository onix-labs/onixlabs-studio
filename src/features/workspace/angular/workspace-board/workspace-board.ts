import {
  computed,
  DestroyRef,
  effect,
  EffectRef,
  inject,
  Injectable,
  Injector,
  linkedSignal,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import {
  type AgentBoardEntry,
  agentBoardKey,
  type BoardProjectStatus,
} from '@shared/api/agent-board-channels';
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
import { WorkspaceBoardProject } from './workspace-board-project';
import { WorkspaceBoardSettings } from './workspace-board-settings';

/**
 * The sections of the workspace's repository the board keeps current while it is shown.
 */
const WATCHED: readonly string[] = ['issues', 'pullRequests', 'mergedPullRequests'];

/**
 * The name the board watches the repository's sections under, beside the Repository panel's own.
 */
const WATCH_OWNER: string = 'agent-board';

/**
 * How often the cards' ages are worked out again while the board is shown, in milliseconds.
 */
const AGE_TICK_MS: number = 60_000;

/**
 * Describes one surface attached to the board.
 */
interface SurfaceAttachment {
  /**
   * Gets whether the surface shows the board now.
   */
  readonly shown: Signal<boolean>;
}

/**
 * The agent work board of the repository a workspace is in (#1683): its open issues and pull requests
 * from its host, and what the agents have said about them, as the cards the Board panel and the
 * workspace's Board tab in Mission Control show.
 *
 * It costs next to nothing until something shows it: the workspace's remotes are matched to a hosting
 * plugin, so a surface knows there is a board, but only while a surface {@link attach}ed to it is shown
 * are the repository's issues and pull requests read, and re-read at the Hosting Refresh Interval
 * (#1679) — whether that surface is the workspace's own Board panel, with the workspace in front, or
 * the workspace's Board tab in Mission Control, with the workspace behind it. Recent pull requests are
 * also read again whenever the branches the agents named change, so a pull request opened for a claimed
 * issue's branch, or merged, shows up at once; and recent issues of every state are read whenever the
 * claimed issues missing from the open ones change, so one closed without a pull request shows as
 * Closed.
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
   * Holds the team's board settings: its columns and its limit on agents (#1680).
   */
  private readonly settings: WorkspaceBoardSettings = inject(WorkspaceBoardSettings);

  /**
   * Holds the GitHub project the board is kept in step with (#1681), where the view provides one.
   */
  private readonly project: WorkspaceBoardProject | null = inject(WorkspaceBoardProject, {
    optional: true,
  });

  /**
   * Holds the injector the attached effects run in.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the surfaces attached to the board, each by whether it is shown; one surface may attach the
   * same signal more than once, so each attachment is its own entry.
   */
  private readonly surfaces: WritableSignal<readonly SurfaceAttachment[]> = signal<
    readonly SurfaceAttachment[]
  >([]);

  /**
   * Gets whether any attached surface shows the board now.
   */
  private readonly shown: Signal<boolean> = computed((): boolean =>
    this.surfaces().some((surface: SurfaceAttachment): boolean => surface.shown()),
  );

  /**
   * Holds the effect that starts and stops keeping the board current as surfaces show and hide it, or
   * null while nothing is attached — so an unseen board runs nothing at all.
   */
  private follower: EffectRef | null = null;

  /**
   * Holds the effects and timer that keep the board current while it is shown.
   */
  private running: {
    readonly effects: readonly EffectRef[];
    readonly timer: number;
    readonly unfollow: () => void;
  } | null = null;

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
   * Gets the numbers of the open issues last read in full, or null before any were: kept through a
   * re-read or a failed one, so a poll does not briefly take every claim for missing.
   */
  private readonly openNumbers: Signal<ReadonlySet<number> | null> = linkedSignal<
    ForgeSection<ForgeIssue>,
    ReadonlySet<number> | null
  >({
    source: (): ForgeSection<ForgeIssue> => this.forge.issues(),
    computation: (
      issues: ForgeSection<ForgeIssue>,
      previous?: {
        readonly source: ForgeSection<ForgeIssue>;
        readonly value: ReadonlySet<number> | null;
      },
    ): ReadonlySet<number> | null =>
      issues.state === 'ready'
        ? new Set<number>(issues.items.map((issue: ForgeIssue): number => issue.number))
        : (previous?.value ?? null),
  });

  /**
   * Gets the claimed issues missing from the open issues read, as one string, which changes only when
   * one does. Empty until the open issues have been read, so the first read is not taken for every
   * claim having closed.
   */
  private readonly missing: Signal<string> = computed((): string => {
    const open: ReadonlySet<number> | null = this.openNumbers();
    if (open === null) {
      return '';
    }
    // Each issue once, however many of its parts are claimed (#1756); none Studio already found
    // finished, which nothing the host says would move (#1773).
    return [
      ...new Set<number>(
        this.entries()
          .filter((entry: AgentBoardEntry): boolean => entry.finished === undefined)
          .map((entry: AgentBoardEntry): number => entry.issue),
      ),
    ]
      .filter((issue: number): boolean => !open.has(issue))
      .sort((a: number, b: number): number => a - b)
      .join(',');
  });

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
    const board: Board = buildBoard({
      repository: `${reference.owner}/${reference.name}`,
      issues: issues.items,
      recentIssues: this.forge.recentIssues(),
      pullRequests: [...this.forge.mergedPullRequests(), ...open.items],
      entries: this.entries(),
      now: this.now(),
      settings: this.settings.settings(),
    });
    return { ...board, ...this.projectOf() };
  });

  /**
   * Works out what the board says of the GitHub project it is kept in step with (#1681): the project's
   * title, once it is linked, and what keeps it from matching the board — the last sync's problem, or
   * what went wrong linking it.
   * @returns Returns the board's project fields.
   */
  private projectOf(): Pick<Board, 'project' | 'projectProblem'> {
    const status: BoardProjectStatus | undefined = this.project?.status();
    const problem: string | undefined =
      this.project?.error() ??
      (status?.state === 'problem' || status?.state === 'awaiting' ? status.problem : undefined);
    return {
      ...(status !== undefined && status.state !== 'unlinked'
        ? {
            project:
              status.title ??
              $localize`:Toolbar label of the agent work board while its GitHub project has not been read yet:GitHub project`,
          }
        : {}),
      ...(problem === undefined ? {} : { projectProblem: problem }),
    };
  }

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
   * Keeps the board current while a surface attached to it is shown.
   * @param shown Whether the surface shows the board now. By default, while the workspace is the tab in
   * front, as for the workspace's own Board panel: a hidden workspace keeps its panels mounted.
   * @returns Returns a function the surface calls when it goes.
   */
  public attach(shown: Signal<boolean> = this.forge.viewActive): () => void {
    const attachment: SurfaceAttachment = { shown };
    this.surfaces.update((surfaces: readonly SurfaceAttachment[]): readonly SurfaceAttachment[] => [
      ...surfaces,
      attachment,
    ]);
    this.follower ??= effect(
      (): void => {
        const shownNow: boolean = this.shown();
        untracked((): void => (shownNow ? this.start() : this.stop()));
      },
      { injector: this.injector },
    );
    let detached: boolean = false;
    return (): void => {
      if (detached) {
        return;
      }
      detached = true;
      this.surfaces.update((surfaces: readonly SurfaceAttachment[]): readonly SurfaceAttachment[] =>
        surfaces.filter((surface: SurfaceAttachment): boolean => surface !== attachment),
      );
      if (this.surfaces().length === 0) {
        this.follower?.destroy();
        this.follower = null;
        this.stop();
      }
    };
  }

  /**
   * Starts reading the repository's sections, once the repository is known, and keeping them current.
   */
  private start(): void {
    if (!this.forge.isAvailable || this.running !== null) {
      return;
    }
    // Kept current while the workspace is hidden too: the board is watched only while it is shown,
    // and Mission Control shows it from behind the workspace.
    for (const key of WATCHED) {
      this.forge.watch(key, WATCH_OWNER, true);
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
    // A claimed issue missing from the open ones may have closed without a pull request. Read once
    // each time the missing claims change, and each time the board is shown again, rather than every
    // poll: a claim that stays missing for good (one beyond the open issues read) would otherwise cost
    // a read every interval for as long as the board is shown.
    const recent: EffectRef = effect(
      (): void => {
        if (this.forge.repositoryRef() === null || this.missing().length === 0) {
          return;
        }
        untracked((): void => void this.forge.loadRecentIssues());
      },
      { injector: this.injector },
    );
    this.now.set(Date.now());
    const timer: number = window.setInterval((): void => this.now.set(Date.now()), AGE_TICK_MS);
    // The team's columns and limit, read now and again whenever the file changes (#1680).
    const unfollow: () => void = this.settings.follow();
    this.running = { effects: [load, merged, recent], timer, unfollow };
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
    this.running.unfollow();
    this.running = null;
    for (const key of WATCHED) {
      this.forge.unwatch(key, WATCH_OWNER);
    }
  }
}
