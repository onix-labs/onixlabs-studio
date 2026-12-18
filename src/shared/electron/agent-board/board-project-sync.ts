import {
  type AgentBoardSnapshot,
  agentBoardKey,
  type BoardProjectStatus,
} from '@shared/api/agent-board-channels';
import type { BoardConfig, BoardConfigRead, BoardProjectConfig } from '@shared/api/board-config';
import {
  EMPTY_PROJECT_SYNC_MEMORY,
  missingProjectFields,
  type ProjectCard,
  projectAdditions,
  projectCardsOf,
  type ProjectItemChange,
  type ProjectMoveBack,
  planProjectSync,
  type ProjectSyncMemory,
  type ProjectSyncPlan,
} from '@shared/api/board-project';
import type {
  HostedIssue,
  HostedProjectBoard,
  HostedProjectField,
  HostedProjectItem,
  HostedRepositoryRef,
  HostingOp,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { logger } from '../logger';
import type { AgentBoardStore } from './agent-board-store';

/**
 * Sends one hosting request as the user: the sync acts on the project the user linked.
 */
export type ProjectRequest = <Op extends HostingOp>(
  op: Op,
  params: HostingParams<Op>,
) => Promise<HostingResponse<Op>>;

/**
 * How often a followed board's project is read for changes made on the host, in milliseconds. A home
 * machine cannot easily take the host's webhooks, so it asks; once a minute is quick enough to put a
 * card back before anyone wonders, and costs a few GraphQL points an hour.
 */
export const PROJECT_POLL_MS: number = 60_000;

/**
 * How long after an agent moves a card the project is synced, in milliseconds, so a burst of reports
 * is one sync.
 */
export const PROJECT_SETTLE_MS: number = 2_000;

/**
 * The most writes one sync makes: a first sync of a large repository is spread over several, clear of
 * the host's limits on how fast content may be written.
 */
export const PROJECT_WRITES_PER_SYNC: number = 30;

/**
 * How many of the repository's issues and pull requests each sync reads: one page of each.
 */
const READ_LIMIT: number = 100;

/**
 * Describes what the sync needs from its surroundings.
 */
export interface BoardProjectSyncOptions {
  /**
   * Sends hosting requests.
   */
  readonly request: ProjectRequest;

  /**
   * Gets the store of agent work boards, once it is first needed.
   */
  readonly boards: () => AgentBoardStore;

  /**
   * Reads a workspace's board settings.
   */
  readonly readSettings: (root: string) => Promise<BoardConfigRead>;

  /**
   * Reads the time, in milliseconds since the epoch.
   */
  readonly now?: () => number;

  /**
   * Starts a repeating timer; replaceable in specs.
   */
  readonly every?: (callback: () => void, ms: number) => () => void;

  /**
   * Starts a one-off timer; replaceable in specs.
   */
  readonly after?: (callback: () => void, ms: number) => () => void;
}

/**
 * Describes one followed workspace.
 */
interface Followed {
  /**
   * Gets its repository on the host.
   */
  readonly repository: HostedRepositoryRef;

  /**
   * Gets or sets how many windows follow it.
   */
  followers: number;

  /**
   * Gets or sets what the sync remembers of its project.
   */
  memory: ProjectSyncMemory;

  /**
   * Gets or sets the project the memory is of, as `owner/number`.
   */
  linked: string | null;

  /**
   * Gets or sets how the sync last stood.
   */
  status: BoardProjectStatus;

  /**
   * Gets or sets the sync in flight, if one is.
   */
  running: Promise<BoardProjectStatus> | null;

  /**
   * Gets or sets the sync queued to follow the one in flight, if one is: asked for meanwhile, it sees
   * what changed since the one in flight began.
   */
  queued: Promise<BoardProjectStatus> | null;

  /**
   * Gets or sets the function that stops the poll.
   */
  stopPoll: () => void;

  /**
   * Gets or sets the function that cancels a sync waiting for the board to settle.
   */
  stopSettle: () => void;
}

/**
 * Hears that a workspace's project sync changed how it stands.
 */
export type BoardProjectListener = (root: string, status: BoardProjectStatus) => void;

/**
 * What a workspace's board is before its settings are read.
 */
const UNLINKED: BoardProjectStatus = { state: 'unlinked' };

/**
 * Keeps each followed workspace's agent work board in step with the project its `.studio/board.json`
 * names (#1681): when an agent moves a card, a little after, and once a minute for what was moved on the
 * host. Each sync works out every card's stage the way the window's board does — from the host's issues
 * and pull requests and the agents' reports — and applies {@link planProjectSync}'s two rules.
 *
 * It runs only while a window has the workspace open: the window follows it, and stops when it goes.
 * Only a project of the account that owns the repository is kept in step.
 */
export class BoardProjectSync {
  /**
   * Holds the followed workspaces, by root.
   */
  private readonly followed: Map<string, Followed> = new Map<string, Followed>();

  /**
   * Holds the listeners.
   */
  private readonly listeners: Set<BoardProjectListener> = new Set<BoardProjectListener>();

  /**
   * Holds the function that stops listening to the store, while anything is followed.
   */
  private stopListening: (() => void) | null = null;

  /**
   * Initialises a new instance of the {@link BoardProjectSync} class.
   * @param options What the sync needs from its surroundings.
   */
  public constructor(private readonly options: BoardProjectSyncOptions) {}

  /**
   * Listens for changes in how any followed workspace's sync stands.
   * @param listener The listener.
   * @returns Returns a function that stops it listening.
   */
  public onStatus(listener: BoardProjectListener): () => void {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Follows a workspace for one more window, syncing it now and on the poll.
   * @param root The workspace's root.
   * @param repository Its repository on the host.
   * @returns Returns how its sync stood before this.
   */
  public follow(root: string, repository: HostedRepositoryRef): BoardProjectStatus {
    const current: Followed | undefined = this.followed.get(root);
    if (current !== undefined && sameRepository(current.repository, repository)) {
      current.followers += 1;
      return current.status;
    }
    current?.stopPoll();
    current?.stopSettle();
    const every: (callback: () => void, ms: number) => () => void = this.options.every ?? repeating;
    const followed: Followed = {
      repository,
      followers: (current?.followers ?? 0) + 1,
      memory: EMPTY_PROJECT_SYNC_MEMORY,
      linked: null,
      status: UNLINKED,
      running: null,
      queued: null,
      stopPoll: (): void => undefined,
      stopSettle: (): void => undefined,
    };
    this.followed.set(root, followed);
    followed.stopPoll = every((): void => void this.sync(root), PROJECT_POLL_MS);
    this.stopListening ??= this.options
      .boards()
      .onChange((snapshot: AgentBoardSnapshot): void => this.boardChanged(snapshot.key));
    void this.sync(root);
    return followed.status;
  }

  /**
   * Stops following a workspace for one window; once no window follows it, it is no longer synced.
   * @param root The workspace's root.
   */
  public unfollow(root: string): void {
    const followed: Followed | undefined = this.followed.get(root);
    if (followed === undefined) {
      return;
    }
    followed.followers -= 1;
    if (followed.followers <= 0) {
      this.forget(root);
    }
  }

  /**
   * Stops following a workspace for every window: it was closed.
   * @param root The workspace's root.
   */
  public forget(root: string): void {
    const followed: Followed | undefined = this.followed.get(root);
    followed?.stopPoll();
    followed?.stopSettle();
    this.followed.delete(root);
    if (this.followed.size === 0) {
      this.stopListening?.();
      this.stopListening = null;
    }
  }

  /**
   * Gets how a workspace's sync stands.
   * @param root The workspace's root.
   * @returns Returns how it stands, or unlinked when it is not followed.
   */
  public statusOf(root: string): BoardProjectStatus {
    return this.followed.get(root)?.status ?? UNLINKED;
  }

  /**
   * Syncs a followed workspace now, or once more after the sync in flight.
   * @param root The workspace's root.
   * @returns Returns how it then stands.
   */
  public sync(root: string): Promise<BoardProjectStatus> {
    const followed: Followed | undefined = this.followed.get(root);
    if (followed === undefined) {
      return Promise.resolve(UNLINKED);
    }
    // One sync at a time; whatever asks meanwhile shares the one queued after it, which sees its change.
    if (followed.queued !== null) {
      return followed.queued;
    }
    if (followed.running !== null) {
      followed.queued = followed.running.then((): Promise<BoardProjectStatus> => {
        followed.queued = null;
        return this.start(root, followed);
      });
      return followed.queued;
    }
    return this.start(root, followed);
  }

  /**
   * Starts a sync of a followed workspace.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @returns Returns how it then stands.
   */
  private start(root: string, followed: Followed): Promise<BoardProjectStatus> {
    followed.running = this.syncOnce(root, followed).finally((): void => {
      followed.running = null;
    });
    return followed.running;
  }

  /**
   * Syncs a followed workspace once, never throwing: a failure is how the sync stands.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @returns Returns how it then stands.
   */
  private async syncOnce(root: string, followed: Followed): Promise<BoardProjectStatus> {
    let status: BoardProjectStatus;
    try {
      status = await this.pass(root, followed);
    } catch (error: unknown) {
      logger.error('BoardProjectSync', `Could not sync the project of ${root}`, error);
      status = {
        ...followed.status,
        state: 'problem',
        problem: 'The project could not be synced.',
      };
    }
    this.report(root, followed, status);
    return status;
  }

  /**
   * Makes one sync: reads the project and the repository, adds what the project lacks, and changes
   * the cards the rules say to.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @returns Returns how it then stands.
   */
  private async pass(root: string, followed: Followed): Promise<BoardProjectStatus> {
    const config: BoardConfig = (await this.options.readSettings(root)).config;
    const link: BoardProjectConfig | undefined = config.project;
    if (link === undefined) {
      followed.linked = null;
      followed.memory = EMPTY_PROJECT_SYNC_MEMORY;
      return UNLINKED;
    }
    const linked: string = `${link.owner.toLowerCase()}/${link.number}`;
    if (followed.linked !== linked) {
      followed.linked = linked;
      followed.memory = EMPTY_PROJECT_SYNC_MEMORY;
    }
    const repository: HostedRepositoryRef = followed.repository;
    // The link is committed with the repository, so one naming someone else's project is refused: the
    // repository's work would be written there on the user's behalf.
    if (link.owner.toLowerCase() !== repository.owner.toLowerCase()) {
      return {
        state: 'problem',
        problem: `.studio/board.json links a project of ${link.owner}, but only a project of ${repository.owner}, who owns the repository, is kept in step.`,
      };
    }
    const read: HostingResponse<'readProject'> = await this.options.request('readProject', {
      repository,
      project: { owner: link.owner, number: link.number },
    });
    if (!read.ok) {
      return { state: 'problem', problem: read.error };
    }
    const named: Pick<BoardProjectStatus, 'title' | 'url'> = {
      title: read.result.project.title,
      url: read.result.project.url,
    };
    const cards: readonly ProjectCard[] | string = await this.cardsOf(repository);
    if (typeof cards === 'string') {
      return { ...named, state: 'problem', problem: cards };
    }
    const budget: { left: number } = { left: PROJECT_WRITES_PER_SYNC };
    const problems: string[] = [];
    const board: HostedProjectBoard = await this.prepare(
      repository,
      read.result,
      cards,
      budget,
      problems,
    );
    const plan: ProjectSyncPlan = planProjectSync(cards, board, config, followed.memory);
    followed.memory = await this.apply(repository, board, plan, followed.memory, budget, problems);
    problems.push(...plan.problems);
    return problems.length === 0
      ? { ...named, state: 'synced', syncedAt: this.now() }
      : { ...named, state: 'problem', problem: problems[0], syncedAt: this.now() };
  }

  /**
   * Works out the cards from the repository and the agents' reports.
   * @param repository The repository.
   * @returns Returns the cards, or why the repository could not be read.
   */
  private async cardsOf(repository: HostedRepositoryRef): Promise<readonly ProjectCard[] | string> {
    const [open, recent, pulls, snapshot]: [
      HostingResponse<'listIssues'>,
      HostingResponse<'listIssues'>,
      HostingResponse<'listPullRequests'>,
      AgentBoardSnapshot,
    ] = await Promise.all([
      this.options.request('listIssues', {
        repository,
        state: 'open',
        brief: true,
        limit: READ_LIMIT,
      }),
      this.options.request('listIssues', {
        repository,
        state: 'all',
        brief: true,
        limit: READ_LIMIT,
      }),
      this.options.request('listPullRequests', {
        repository,
        state: 'all',
        brief: true,
        limit: READ_LIMIT,
      }),
      this.options.boards().read(agentBoardKey(repository.host, repository.owner, repository.name)),
    ]);
    const failed: HostingResponse | undefined = [open, recent, pulls].find(
      (response: HostingResponse): boolean => !response.ok,
    );
    if (failed !== undefined && !failed.ok) {
      return failed.error;
    }
    return projectCardsOf({
      issues: open.ok
        ? open.result.filter((issue: HostedIssue): boolean => issue.state === 'open')
        : [],
      recentIssues: recent.ok ? recent.result : [],
      pullRequests: pulls.ok ? pulls.result : [],
      entries: snapshot.entries,
    });
  }

  /**
   * Gives the project what the sync writes to: the text fields it lacks, and an item for each card it
   * lacks, as far as the sync's writes allow.
   * @param repository The repository.
   * @param board The project, as read.
   * @param cards The cards.
   * @param budget The writes the sync has left, spent here.
   * @param problems Collects what went wrong.
   * @returns Returns the project with what was added.
   */
  private async prepare(
    repository: HostedRepositoryRef,
    board: HostedProjectBoard,
    cards: readonly ProjectCard[],
    budget: { left: number },
    problems: string[],
  ): Promise<HostedProjectBoard> {
    let fields: readonly HostedProjectField[] = board.fields;
    const missing: readonly string[] = missingProjectFields(fields);
    if (missing.length > 0) {
      budget.left -= missing.length;
      const added: HostingResponse<'addProjectFields'> = await this.options.request(
        'addProjectFields',
        { repository, projectId: board.project.id, names: missing },
      );
      if (added.ok) {
        fields = added.result;
      } else {
        problems.push(added.error);
      }
    }
    const items: HostedProjectItem[] = [...board.items];
    for (const issue of projectAdditions(cards, board)) {
      if (budget.left <= 0) {
        break;
      }
      budget.left -= 1;
      const added: HostingResponse<'addProjectItem'> = await this.options.request(
        'addProjectItem',
        { repository, projectId: board.project.id, issue },
      );
      if (!added.ok) {
        problems.push(added.error);
        break;
      }
      items.push(added.result);
    }
    return { ...board, fields, items };
  }

  /**
   * Makes the plan's changes, as far as the sync's writes allow, and works out what to remember: the
   * plan's memory for the cards changed or left, and the old memory for those not reached or that
   * failed, so the next sync tries them again rather than taking them for moves on the host.
   * @param repository The repository.
   * @param board The project.
   * @param plan The plan.
   * @param before What was remembered before it.
   * @param budget The writes the sync has left.
   * @param problems Collects what went wrong.
   * @returns Returns what to remember.
   */
  private async apply(
    repository: HostedRepositoryRef,
    board: HostedProjectBoard,
    plan: ProjectSyncPlan,
    before: ProjectSyncMemory,
    budget: { left: number },
    problems: string[],
  ): Promise<ProjectSyncMemory> {
    const placed: Map<number, string> = new Map<number, string>(plan.memory.placed);
    const movedBack: Map<number, ProjectMoveBack> = new Map<number, ProjectMoveBack>(
      plan.memory.movedBack,
    );
    for (const change of plan.changes) {
      const done: boolean =
        budget.left > 0 && (await this.change(repository, board, change, problems));
      budget.left -= 1;
      if (!done) {
        restore(placed, before.placed, change.issue);
        restore(movedBack, before.movedBack, change.issue);
      } else if (change.movedBack) {
        logger.info('BoardProjectSync', `Put #${change.issue} back where its agent has it`);
      }
    }
    return { placed, movedBack };
  }

  /**
   * Makes one card's change.
   * @param repository The repository.
   * @param board The project.
   * @param change The change.
   * @param problems Collects what went wrong.
   * @returns Returns true when it was made.
   */
  private async change(
    repository: HostedRepositoryRef,
    board: HostedProjectBoard,
    change: ProjectItemChange,
    problems: string[],
  ): Promise<boolean> {
    const set: HostingResponse<'setProjectItemFields'> = await this.options.request(
      'setProjectItemFields',
      { repository, projectId: board.project.id, item: change.item, values: change.values },
    );
    if (!set.ok) {
      problems.push(set.error);
    }
    return set.ok;
  }

  /**
   * Syncs, a little after an agent moved a card, every followed workspace of the board's repository.
   * @param key The board's key.
   */
  private boardChanged(key: string): void {
    const after: (callback: () => void, ms: number) => () => void = this.options.after ?? once;
    for (const [root, followed] of this.followed) {
      const { host, owner, name } = followed.repository;
      if (agentBoardKey(host, owner, name) === key && followed.linked !== null) {
        followed.stopSettle();
        followed.stopSettle = after((): void => void this.sync(root), PROJECT_SETTLE_MS);
      }
    }
  }

  /**
   * Records how a workspace's sync stands, telling the listeners when that changed.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @param status How it stands.
   */
  private report(root: string, followed: Followed, status: BoardProjectStatus): void {
    const changed: boolean =
      followed.status.state !== status.state ||
      followed.status.problem !== status.problem ||
      followed.status.title !== status.title ||
      followed.status.syncedAt !== status.syncedAt;
    followed.status = status;
    if (changed && this.followed.get(root) === followed) {
      for (const listener of this.listeners) {
        listener(root, status);
      }
    }
  }

  /**
   * Reads the time.
   * @returns Returns the time, in milliseconds since the epoch.
   */
  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

/**
 * Puts one issue's entry of a memory back as it was before.
 * @param target The memory being built.
 * @param before The memory before.
 * @param issue The issue.
 */
function restore<T>(target: Map<number, T>, before: ReadonlyMap<number, T>, issue: number): void {
  const previous: T | undefined = before.get(issue);
  if (previous === undefined) {
    target.delete(issue);
  } else {
    target.set(issue, previous);
  }
}

/**
 * Determines whether two repositories are the same one.
 * @param left One repository.
 * @param right The other.
 * @returns Returns true when they are.
 */
function sameRepository(left: HostedRepositoryRef, right: HostedRepositoryRef): boolean {
  return (
    agentBoardKey(left.host, left.owner, left.name) ===
    agentBoardKey(right.host, right.owner, right.name)
  );
}

/**
 * Starts a repeating timer.
 * @param callback What it calls.
 * @param ms How often, in milliseconds.
 * @returns Returns a function that stops it.
 */
function repeating(callback: () => void, ms: number): () => void {
  const timer: ReturnType<typeof setInterval> = setInterval(callback, ms);
  return (): void => clearInterval(timer);
}

/**
 * Starts a one-off timer.
 * @param callback What it calls.
 * @param ms How long to wait, in milliseconds.
 * @returns Returns a function that cancels it.
 */
function once(callback: () => void, ms: number): () => void {
  const timer: ReturnType<typeof setTimeout> = setTimeout(callback, ms);
  return (): void => clearTimeout(timer);
}
