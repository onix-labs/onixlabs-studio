import {
  type AgentBoardSnapshot,
  agentBoardKey,
  type BoardProjectAwaiting,
  type BoardProjectStatus,
} from '@shared/api/agent-board-channels';
import type { BoardConfig, BoardConfigRead, BoardProjectConfig } from '@shared/api/board-config';
import {
  EMPTY_PROJECT_SYNC_MEMORY,
  missingProjectFields,
  type ProjectCard,
  type ProjectCardMemory,
  projectAdditions,
  projectCardsOf,
  type ProjectItemChange,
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
import type { BoardProjectConsent, BoardProjectConsentSource } from './board-project-consents';
import { type BoardProjectMemorySource, projectMemoryKey } from './board-project-memories';

/**
 * Sends one hosting request as the user: the sync acts on a project the user accepted on this computer.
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
 * How long the sync waits after the host says to slow down without saying for how long, in
 * milliseconds.
 */
export const PROJECT_BACKOFF_MS: number = 5 * 60_000;

/**
 * How long, per page of the project read, before the project is read again, in milliseconds. A page is
 * a hundred items with their fields, a point or two of GitHub's GraphQL budget (5,000 an hour, shared
 * with everything else the sign-in does); spacing reads by their pages holds any project to at most
 * 360 pages an hour, and a small one to a read a minute on the poll, however often agents move cards.
 */
export const PROJECT_PAGE_SPACING_MS: number = 10_000;

/**
 * How many items one page of a project's read holds.
 */
const ITEMS_PER_PAGE: number = 100;

/**
 * How many of the repository's issues and pull requests each sync reads: one page of each.
 */
const READ_LIMIT: number = 100;

/**
 * What a sync says of a folder the user has not trusted.
 */
const UNTRUSTED: string =
  'This folder is not trusted, so Studio sends nothing to the GitHub project from it. Trust it from the status bar first.';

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
   * Works out a workspace's repository on the host from its own remotes, or null when it is in none.
   */
  readonly resolveRepository: (root: string) => Promise<HostedRepositoryRef | null>;

  /**
   * Determines whether the user trusted a folder.
   */
  readonly trusted: (root: string) => boolean;

  /**
   * Keeps which project the user accepted for each workspace on this computer.
   */
  readonly consents: BoardProjectConsentSource;

  /**
   * Keeps what each project's sync remembers, so it outlives a restart.
   */
  readonly memories: BoardProjectMemorySource;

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
   * Gets or sets its repository on the host, once worked out.
   */
  repository: HostedRepositoryRef | null;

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
   * Gets or sets when the host said the sync may next send anything, in milliseconds since the epoch.
   */
  pausedUntil: number;

  /**
   * Gets or sets when the project may next be read, in milliseconds since the epoch: reads are spaced
   * by how many pages the last one took.
   */
  nextReadAt: number;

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
 * Thrown inside a sync when the host says to slow down: the sync stops there, and the workspace waits.
 */
class SlowDown extends Error {
  /**
   * Initialises a new instance of the {@link SlowDown} class.
   * @param until When to try again, in milliseconds since the epoch.
   */
  public constructor(public readonly until: number) {
    super('GitHub asked Studio to slow down.');
  }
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
 * and pull requests and the agents' reports — and applies {@link planProjectSync}'s rules.
 *
 * It sends nothing until every guard passes, in this order: the folder is trusted; it is in a repository
 * on the host, worked out here from its own remotes; the project belongs to the repository's owner; the
 * user on this computer accepted that project for this folder and repository (the link is committed, so
 * anyone who can push sets it); the host has not asked it to slow down; and a public project for a
 * private repository was accepted as such. It runs only while a window has the workspace open.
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
   * Follows a workspace for one more window, syncing it now and on the poll. One workspace is one
   * repository, worked out from its remotes, however many windows follow it.
   * @param root The workspace's root.
   * @returns Returns how its sync stands now.
   */
  public follow(root: string): BoardProjectStatus {
    const current: Followed | undefined = this.followed.get(root);
    if (current !== undefined) {
      current.followers += 1;
      return current.status;
    }
    const every: (callback: () => void, ms: number) => () => void = this.options.every ?? repeating;
    const followed: Followed = {
      repository: null,
      followers: 1,
      memory: EMPTY_PROJECT_SYNC_MEMORY,
      linked: null,
      status: UNLINKED,
      running: null,
      queued: null,
      pausedUntil: 0,
      nextReadAt: 0,
      stopPoll: (): void => undefined,
      stopSettle: (): void => undefined,
    };
    this.followed.set(root, followed);
    followed.stopPoll = every((): void => void this.syncWhenDue(root), PROJECT_POLL_MS);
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
   * Accepts, for this computer, the project a followed workspace's settings link — and, where its
   * status said so, that it is public while the repository is private — then syncs. What the user was
   * shown must be what is waiting now: a link or a project's visibility that changed since is refused.
   * @param root The workspace's root.
   * @param shown The project the user was shown, and whether it was shown as public.
   * @returns Returns how it then stands, or why nothing was accepted.
   */
  public async accept(
    root: string,
    shown: BoardProjectAwaiting,
  ): Promise<BoardProjectStatus | string> {
    const followed: Followed | undefined = this.followed.get(root);
    const awaiting: BoardProjectAwaiting | undefined = followed?.status.awaiting;
    const repository: HostedRepositoryRef | null = await this.options.resolveRepository(root);
    const link: BoardProjectConfig | undefined = (await this.options.readSettings(root)).config
      .project;
    if (followed === undefined || repository === null || link === undefined) {
      return 'There is no GitHub project to use here.';
    }
    if (
      awaiting === undefined ||
      !sameProject(awaiting, shown) ||
      awaiting.public !== shown.public ||
      !sameProject(awaiting, link)
    ) {
      return 'The project linked here changed. Look at it again before using it.';
    }
    await this.options.consents.accept(root, keyOf(repository), {
      owner: link.owner,
      number: link.number,
      publicAllowed: awaiting.public,
    });
    return this.sync(root);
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
      if (error instanceof SlowDown) {
        followed.pausedUntil = error.until;
        status = { ...followed.status, state: 'problem', problem: pausedProblem(error.until) };
      } else {
        logger.error('BoardProjectSync', `Could not sync the project of ${root}`, error);
        status = {
          ...followed.status,
          state: 'problem',
          problem: 'The project could not be synced.',
        };
      }
    }
    this.report(root, followed, status);
    return status;
  }

  /**
   * Makes one sync: checks every guard, then reads the project and the repository, adds what the
   * project lacks, and changes the cards the rules say to.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @returns Returns how it then stands.
   * @throws {@link SlowDown} When the host says to slow down.
   */
  private async pass(root: string, followed: Followed): Promise<BoardProjectStatus> {
    const config: BoardConfig = (await this.options.readSettings(root)).config;
    const link: BoardProjectConfig | undefined = config.project;
    if (link === undefined) {
      followed.linked = null;
      followed.memory = EMPTY_PROJECT_SYNC_MEMORY;
      return UNLINKED;
    }
    if (!this.options.trusted(root)) {
      return { state: 'problem', problem: UNTRUSTED };
    }
    // Worked out afresh each time: a remote changed since names another repository.
    const repository: HostedRepositoryRef | null = await this.options.resolveRepository(root);
    followed.repository = repository;
    if (repository === null) {
      return {
        state: 'problem',
        problem: 'This folder is in no repository on GitHub that Studio can see.',
      };
    }
    // Only a project of the repository's owner: its work must not go to someone else's.
    if (link.owner.toLowerCase() !== repository.owner.toLowerCase()) {
      return {
        state: 'problem',
        problem: `.studio/board.json links a project of ${link.owner}, but only a project of ${repository.owner}, who owns the repository, is kept in step.`,
      };
    }
    const consent: BoardProjectConsent | undefined = await this.options.consents.get(
      root,
      keyOf(repository),
    );
    if (!accepts(consent, link)) {
      return awaitingConsent(link, false);
    }
    const linked: string = projectMemoryKey(
      root,
      keyOf(repository),
      `${link.owner.toLowerCase()}/${link.number}`,
    );
    if (followed.linked !== linked) {
      followed.linked = linked;
      followed.memory = await this.options.memories.load(linked);
    }
    if (followed.pausedUntil > this.now()) {
      return { ...followed.status, state: 'problem', problem: pausedProblem(followed.pausedUntil) };
    }
    const read: HostingResponse<'readProject'> = this.checked(
      await this.options.request('readProject', {
        repository,
        project: { owner: link.owner, number: link.number },
      }),
    );
    if (!read.ok) {
      return { state: 'problem', problem: read.error };
    }
    followed.nextReadAt = this.now() + readPages(read.result) * PROJECT_PAGE_SPACING_MS;
    const named: Pick<BoardProjectStatus, 'title' | 'url'> = {
      title: read.result.project.title,
      url: read.result.project.url,
    };
    // A private repository's work on a public project shows to anyone: only if the user said so here.
    // Either not said is taken the careful way: a repository private, a project public.
    if (
      read.result.repositoryPrivate !== false &&
      read.result.project.public !== false &&
      consent?.publicAllowed !== true
    ) {
      return { ...named, ...awaitingConsent(link, true) };
    }
    return this.write(followed, repository, config, read.result, named);
  }

  /**
   * Makes a sync's writes, once every guard has passed.
   * @param followed The workspace.
   * @param repository Its repository.
   * @param config The team's board settings.
   * @param read The project, as read.
   * @param named The project's title and address.
   * @returns Returns how the sync then stands.
   * @throws {@link SlowDown} When the host says to slow down.
   */
  private async write(
    followed: Followed,
    repository: HostedRepositoryRef,
    config: BoardConfig,
    read: HostedProjectBoard,
    named: Pick<BoardProjectStatus, 'title' | 'url'>,
  ): Promise<BoardProjectStatus> {
    const cards: readonly ProjectCard[] | string = await this.cardsOf(repository);
    if (typeof cards === 'string') {
      return { ...named, state: 'problem', problem: cards };
    }
    const budget: { left: number } = { left: PROJECT_WRITES_PER_SYNC };
    const problems: string[] = [];
    const board: HostedProjectBoard = await this.prepare(repository, read, cards, budget, problems);
    const plan: ProjectSyncPlan = planProjectSync(cards, board, config, followed.memory);
    const before: ProjectSyncMemory = followed.memory;
    followed.memory = await this.apply(repository, board, plan, followed.memory, budget, problems);
    // Written only when it changed: a quiet poll costs no disk write.
    if (followed.linked !== null && serialised(followed.memory) !== serialised(before)) {
      await this.options.memories.save(followed.linked, followed.memory);
    }
    problems.push(...plan.problems);
    return problems.length === 0
      ? { ...named, state: 'synced', syncedAt: this.now() }
      : { ...named, state: 'problem', problem: problems[0], syncedAt: this.now() };
  }

  /**
   * Works out the cards from the repository and the agents' reports.
   * @param repository The repository.
   * @returns Returns the cards, or why the repository could not be read.
   * @throws {@link SlowDown} When the host says to slow down.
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
      this.options.boards().read(keyOf(repository)),
    ]);
    for (const response of [open, recent, pulls] as readonly HostingResponse[]) {
      this.checked(response);
      if (!response.ok) {
        return response.error;
      }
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
   * @throws {@link SlowDown} When the host says to slow down.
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
      const added: HostingResponse<'addProjectFields'> = this.checked(
        await this.options.request('addProjectFields', {
          repository,
          projectId: board.project.id,
          names: missing,
        }),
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
      const added: HostingResponse<'addProjectItem'> = this.checked(
        await this.options.request('addProjectItem', {
          repository,
          projectId: board.project.id,
          issue,
        }),
      );
      if (!added.ok) {
        problems.push(added.error);
        break;
      }
      // An issue already on the project comes back as its item, with its values: kept, not doubled.
      const at: number = items.findIndex(
        (item: HostedProjectItem): boolean => item.id === added.result.id,
      );
      if (at >= 0) {
        items[at] = added.result;
      } else {
        items.push(added.result);
      }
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
   * @throws {@link SlowDown} When the host says to slow down; what was made by then is kept.
   */
  private async apply(
    repository: HostedRepositoryRef,
    board: HostedProjectBoard,
    plan: ProjectSyncPlan,
    before: ProjectSyncMemory,
    budget: { left: number },
    problems: string[],
  ): Promise<ProjectSyncMemory> {
    const memory: Map<number, ProjectCardMemory> = new Map<number, ProjectCardMemory>(plan.memory);
    const done: Set<ProjectItemChange> = new Set<ProjectItemChange>();
    try {
      for (const change of plan.changes) {
        if (budget.left <= 0) {
          break;
        }
        budget.left -= 1;
        if (await this.change(repository, board, change, problems)) {
          done.add(change);
          if (change.movedBack) {
            logger.info('BoardProjectSync', `Put #${change.issue} back where its agent has it`);
          }
        }
      }
    } finally {
      const undone: readonly ProjectItemChange[] = plan.changes.filter(
        (change: ProjectItemChange): boolean => !done.has(change),
      );
      for (const change of undone) {
        const previous: ProjectCardMemory | undefined = before.get(change.issue);
        if (previous === undefined) {
          memory.delete(change.issue);
        } else {
          memory.set(change.issue, previous);
        }
      }
    }
    return memory;
  }

  /**
   * Makes one card's change.
   * @param repository The repository.
   * @param board The project.
   * @param change The change.
   * @param problems Collects what went wrong.
   * @returns Returns true when it was made.
   * @throws {@link SlowDown} When the host says to slow down.
   */
  private async change(
    repository: HostedRepositoryRef,
    board: HostedProjectBoard,
    change: ProjectItemChange,
    problems: string[],
  ): Promise<boolean> {
    const set: HostingResponse<'setProjectItemFields'> = this.checked(
      await this.options.request('setProjectItemFields', {
        repository,
        projectId: board.project.id,
        item: change.item,
        values: change.values,
      }),
    );
    if (!set.ok) {
      problems.push(set.error);
    }
    return set.ok;
  }

  /**
   * Passes on a response, unless the host said in it to slow down.
   * @param response The response.
   * @returns Returns the response.
   * @throws {@link SlowDown} When the host said to slow down.
   */
  private checked<T extends HostingResponse>(response: T): T {
    if (!response.ok && response.code === 'rate-limited') {
      const at: number = response.retryAt === undefined ? Number.NaN : Date.parse(response.retryAt);
      throw new SlowDown(
        Number.isFinite(at) && at > this.now() ? at : this.now() + PROJECT_BACKOFF_MS,
      );
    }
    return response;
  }

  /**
   * Syncs, a little after an agent moved a card, every followed workspace of the board's repository.
   * @param key The board's key.
   */
  private boardChanged(key: string): void {
    const after: (callback: () => void, ms: number) => () => void = this.options.after ?? once;
    for (const [root, followed] of this.followed) {
      if (
        followed.repository !== null &&
        keyOf(followed.repository) === key &&
        followed.linked !== null
      ) {
        followed.stopSettle();
        followed.stopSettle = after((): void => void this.syncWhenDue(root), PROJECT_SETTLE_MS);
      }
    }
  }

  /**
   * Syncs a followed workspace from the poll or after an agent moved a card: now, if the project's last
   * read is spaced far enough behind for its size, or else once it is. What the user asks for — linking,
   * accepting — is synced at once, through {@link sync}.
   * @param root The workspace's root.
   * @returns Returns how the sync then stands, or null when it waits for its time.
   */
  public async syncWhenDue(root: string): Promise<BoardProjectStatus | null> {
    const followed: Followed | undefined = this.followed.get(root);
    if (followed === undefined) {
      return null;
    }
    if (followed.nextReadAt > this.now()) {
      this.syncAt(root, followed, followed.nextReadAt);
      return null;
    }
    return this.sync(root);
  }

  /**
   * Syncs a followed workspace at a given time, in place of any sync already waiting.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @param at When, in milliseconds since the epoch.
   */
  private syncAt(root: string, followed: Followed, at: number): void {
    const after: (callback: () => void, ms: number) => () => void = this.options.after ?? once;
    followed.stopSettle();
    followed.stopSettle = after((): void => void this.sync(root), Math.max(0, at - this.now()));
  }

  /**
   * Records how a workspace's sync stands, telling the listeners when that changed.
   * @param root The workspace's root.
   * @param followed The workspace.
   * @param status How it stands.
   */
  private report(root: string, followed: Followed, status: BoardProjectStatus): void {
    const changed: boolean = JSON.stringify(followed.status) !== JSON.stringify(status);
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
 * Builds a repository's board key.
 * @param repository The repository.
 * @returns Returns the key.
 */
function keyOf(repository: HostedRepositoryRef): string {
  return agentBoardKey(repository.host, repository.owner, repository.name);
}

/**
 * Counts the pages a project's read took: one per hundred items, and every page there is to read when
 * it stopped short.
 * @param board The project, as read.
 * @returns Returns the pages.
 */
export function readPages(board: HostedProjectBoard): number {
  return Math.max(1, Math.ceil(board.items.length / ITEMS_PER_PAGE));
}

/**
 * Writes a sync's memory as text, to tell whether it changed.
 * @param memory The memory.
 * @returns Returns the text.
 */
function serialised(memory: ProjectSyncMemory): string {
  return JSON.stringify([...memory]);
}

/**
 * Determines whether two projects are the same one.
 * @param left One project.
 * @param right The other.
 * @returns Returns true when they are.
 */
function sameProject(
  left: { readonly owner: string; readonly number: number },
  right: { readonly owner: string; readonly number: number },
): boolean {
  return left.owner.toLowerCase() === right.owner.toLowerCase() && left.number === right.number;
}

/**
 * Determines whether what the user accepted here covers the project the settings link.
 * @param consent What was accepted, if anything.
 * @param link The project linked.
 * @returns Returns true when it does.
 */
function accepts(consent: BoardProjectConsent | undefined, link: BoardProjectConfig): boolean {
  return (
    consent?.owner.toLowerCase() === link.owner.toLowerCase() && consent.number === link.number
  );
}

/**
 * Builds the status of a project waiting on this computer's say-so.
 * @param link The project.
 * @param isPublic Whether what waits is its being public while the repository is private.
 * @returns Returns the status.
 */
function awaitingConsent(link: BoardProjectConfig, isPublic: boolean): BoardProjectStatus {
  return {
    state: 'awaiting',
    awaiting: { owner: link.owner, number: link.number, public: isPublic },
    problem: isPublic
      ? `Project ${link.number} of ${link.owner} is public, and this repository is private: its agents' names, branches and notes would show to anyone. Studio sends nothing to it until you choose to use it anyway.`
      : `.studio/board.json links project ${link.number} of ${link.owner}. Studio sends nothing to it from this computer until you choose to use it.`,
  };
}

/**
 * Says the sync is waiting because the host asked it to slow down.
 * @param until When it tries again, in milliseconds since the epoch.
 * @returns Returns the problem.
 */
function pausedProblem(until: number): string {
  return `GitHub asked Studio to slow down; it tries again after ${new Date(until).toLocaleTimeString()}.`;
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
