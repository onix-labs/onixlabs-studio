import {
  computed,
  effect,
  inject,
  Service,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Settings } from '@shared/angular/services/settings/settings';
import { installedContributions, PluginContribution } from '@shared/api/plugin-channels';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { Forge } from '@shared/angular/services/forge/forge';
import { Log } from '@shared/angular/services/log/log';
import { Repository, RepositoryPush } from '@shared/angular/services/repository/repository';
import { CoreNotificationType } from '@shared/angular/services/notifications/core-notification-types';
import {
  NotificationAction,
  Notifications,
} from '@shared/angular/services/notifications/notifications';
import { Shell } from '@shared/angular/services/shell/shell';
import { MutationResult } from '@shared/angular/services/source-control/source-control-provider';
import { GitRemote } from '@shared/angular/services/repository/repository-data';
import {
  ForgeCloseReason,
  ForgeIssue,
  ForgeIssueComment,
  ForgePullRequest,
  ForgeRepositoryCapabilities,
  ForgeRepositoryRef,
  ForgeResult,
  ForgeWorkflowRun,
} from '@shared/api/forge-types';
import type { HostingCapability } from '@shared/api/hosting-protocol';

/**
 * The remote names preferred when a repository has several, in order. A fork typically has both, and
 * the pull requests a contributor cares about are the ones on the repository they push to.
 */
const PREFERRED_REMOTES: readonly string[] = ['origin', 'upstream'];

/**
 * Identifies what a forge-backed section is currently showing, so the panel can render one of four
 * genuinely different situations rather than collapsing them all into an empty list.
 */
export type ForgeSectionState =
  'no-repository' | 'no-forge' | 'unauthorized' | 'rate-limited' | 'loading' | 'error' | 'ready';

/**
 * Holds one forge-backed section's data and the state it is in.
 */
export interface ForgeSection<T> {
  /**
   * Gets what the section is currently showing.
   */
  readonly state: ForgeSectionState;

  /**
   * Gets the items read. A transient failure keeps the last good ones rather than emptying the
   * section — data that was true a minute ago is worth more than a blank list — so this can be
   * populated in a state other than `ready`. {@link stale} is what says which.
   */
  readonly items: readonly T[];

  /**
   * Gets a value indicating whether {@link items} are left over from an earlier read that has since
   * failed, so the panel can show them while saying they are not current.
   */
  readonly stale: boolean;

  /**
   * Gets the message explaining an unhappy state, or null when there is nothing to explain.
   */
  readonly message: string | null;
}

/**
 * The close reasons every host records, offered until a repository says what else it allows.
 */
const BASIC_CLOSE_REASONS: readonly ForgeCloseReason[] = ['completed', 'notPlanned'];

/**
 * The empty section, before anything has been asked for.
 */
const IDLE: ForgeSection<never> = {
  state: 'no-repository',
  items: [],
  message: null,
  stale: false,
};

/**
 * How often a watched section is re-read. Long enough that an idle workspace is not chattering at the
 * forge, short enough that a pull request opened elsewhere shows up without being asked for. The cost
 * of a tick is near zero either way: the request is conditional, and GitHub does not charge a 304
 * against the budget.
 */
const POLL_INTERVAL_MS: number = 60_000;

/**
 * How many of the most recently updated pull requests are read for their merges (#887): one page,
 * which reaches back past every branch a person is likely still to have lying around, at the cost of a
 * single request.
 */
const MERGED_PULL_REQUEST_LOOKBACK: number = 100;

/**
 * How many of the most recently updated issues of every state are read to learn what became of claimed
 * issues no longer open (#1679): one page, like {@link MERGED_PULL_REQUEST_LOOKBACK}, since an issue
 * closed lately was updated lately.
 */
const RECENT_ISSUE_LOOKBACK: number = 100;

/**
 * Names the hosting lists Load More can grow.
 */
export type ForgeListKind = 'pullRequests' | 'issues' | 'runs';

/**
 * Names which pull requests and issues a list shows: only open ones, or every state.
 */
export type ForgeListState = 'open' | 'all';

/**
 * Specifies how long a push's CI runs are watched before the watch gives up (#1495).
 */
const CI_WATCH_MS: number = 60 * 60_000;

/**
 * Specifies how long to wait for a push's first CI run before deciding it starts none.
 */
const CI_FIRST_RUN_MS: number = 10 * 60_000;

/**
 * Specifies how far before the push a run may appear to start and still be the push's, allowing for
 * the host's clock and this machine's disagreeing.
 */
const CI_CLOCK_SLACK_MS: number = 60_000;

/**
 * Specifies how many of the branch's runs each check reads.
 */
const CI_RUNS_READ: number = 20;

/**
 * Lists the statuses of a run that has finished.
 */
const FINISHED: ReadonlySet<ForgeWorkflowRun['status']> = new Set<ForgeWorkflowRun['status']>([
  'succeeded',
  'failed',
  'cancelled',
]);

/**
 * Describes the watch on a push's CI runs.
 */
interface CiWatch {
  /**
   * Gets the push being followed.
   */
  readonly push: RepositoryPush;

  /**
   * Gets the runs already told, by identifier.
   */
  readonly announced: Set<string>;

  /**
   * Gets the check's timer, once started.
   */
  timer: ReturnType<typeof setInterval> | null;
}

/**
 * Holds this workspace's forge-backed view of its repository: which repository the remote names on a
 * forge, and what that forge says about it (#433).
 *
 * Provided per view alongside {@link Repository}, for the same reason: a dock panel is destroyed when
 * another tool in its stack activates, so state owned by the Pull Requests section would be thrown
 * away and re-fetched every time the user switched tools — which on a rate-limited API is not merely
 * wasteful but self-defeating.
 *
 * Detection follows the repository's remotes, so the sections come and go with the folder the tab has
 * open, and a repository with no forge remote reports that rather than showing sections that could
 * never populate.
 */
@Service()
export class ForgeRepository {
  /**
   * Holds the forge client.
   */
  private readonly forge: Forge = inject(Forge);

  /**
   * Holds this view's repository, whose remotes name the forge repository.
   */
  private readonly repository: Repository = inject(Repository);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the settings store, whose Default Remote is tried first.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the plugin client, watched for hosting plugins arriving or leaving.
   */
  private readonly plugins: Plugins = inject(Plugins);

  /**
   * Holds what the detected repository allows, or null until it is known.
   */
  private readonly capabilitiesSignal: WritableSignal<ReadonlySet<HostingCapability> | null> =
    signal<ReadonlySet<HostingCapability> | null>(null);

  /**
   * Holds the reasons the detected repository's issues may be closed for.
   */
  private readonly closeReasonsSignal: WritableSignal<readonly ForgeCloseReason[]> =
    signal<readonly ForgeCloseReason[]>(BASIC_CLOSE_REASONS);

  /**
   * Gets the reasons the detected repository's issues may be closed for. Until that is known, the two
   * every host records; `duplicate` only once the repository's plugin is known to support it.
   */
  public readonly closeReasons: Signal<readonly ForgeCloseReason[]> =
    this.closeReasonsSignal.asReadonly();

  /**
   * Gets the installed hosting plugins' ids, joined — what changes when one is installed or removed.
   */
  private readonly installedHosting: Signal<string> = computed((): string =>
    installedContributions(this.plugins.plugins(), 'hosting')
      .map((contribution: PluginContribution): string => contribution.id)
      .join('\u0000'),
  );

  /**
   * Reads the current time, for describing how long a rate limit has left. Overridable in tests.
   */
  protected now: () => number = Date.now;

  /**
   * Holds the detected forge repository, or null when the remotes name none.
   */
  private readonly detected: WritableSignal<ForgeRepositoryRef | null> =
    signal<ForgeRepositoryRef | null>(null);

  /**
   * Holds the pull-request section's state.
   */
  private readonly pullRequestSection: WritableSignal<ForgeSection<ForgePullRequest>> =
    signal<ForgeSection<ForgePullRequest>>(IDLE);

  /**
   * Gets the detected forge repository, or null when the remotes name none.
   */
  public readonly repositoryRef: Signal<ForgeRepositoryRef | null> = this.detected.asReadonly();

  /**
   * Holds the issue section's state.
   */
  private readonly issueSection: WritableSignal<ForgeSection<ForgeIssue>> =
    signal<ForgeSection<ForgeIssue>>(IDLE);

  /**
   * Holds the workflow-run section's state.
   */
  private readonly runSection: WritableSignal<ForgeSection<ForgeWorkflowRun>> =
    signal<ForgeSection<ForgeWorkflowRun>>(IDLE);

  /**
   * Gets the pull-request section.
   */
  public readonly pullRequests: Signal<ForgeSection<ForgePullRequest>> =
    this.pullRequestSection.asReadonly();

  /**
   * Gets the issue section.
   */
  public readonly issues: Signal<ForgeSection<ForgeIssue>> = this.issueSection.asReadonly();

  /**
   * Holds the most recent pull requests of every state, read for their merges (#887).
   */
  private readonly mergedPullRequestSection: WritableSignal<ForgeSection<ForgePullRequest>> =
    signal<ForgeSection<ForgePullRequest>>(IDLE);

  /**
   * Gets the repository's recently merged pull requests, for marking the local branches they merged.
   */
  public readonly mergedPullRequests: Signal<readonly ForgePullRequest[]> = computed(
    (): readonly ForgePullRequest[] =>
      this.mergedPullRequestSection().items.filter(
        (pullRequest: ForgePullRequest): boolean => pullRequest.state === 'merged',
      ),
  );

  /**
   * Holds the most recently updated issues of every state, read for what became of claimed ones (#1679).
   */
  private readonly recentIssueSection: WritableSignal<ForgeSection<ForgeIssue>> =
    signal<ForgeSection<ForgeIssue>>(IDLE);

  /**
   * Gets the repository's most recently updated issues of every state, so the agent work board can tell
   * a claimed issue closed since from one merely beyond the open issues read.
   */
  public readonly recentIssues: Signal<readonly ForgeIssue[]> = computed(
    (): readonly ForgeIssue[] => this.recentIssueSection().items,
  );

  /**
   * Holds how many pages of each list Load More has asked for; one page is Hosting List Size items.
   */
  private readonly pagesSignal: WritableSignal<Readonly<Record<ForgeListKind, number>>> = signal<
    Readonly<Record<ForgeListKind, number>>
  >({ pullRequests: 1, issues: 1, runs: 1 });

  /**
   * Holds this session's choice of open or all pull requests and issues, made from the panel, or null
   * to follow the PR and Issue States setting. Never written to the setting.
   */
  private readonly stateOverride: WritableSignal<ForgeListState | null> =
    signal<ForgeListState | null>(null);

  /**
   * Gets which pull requests and issues are listed: this session's choice, else the setting.
   */
  public readonly listState: Signal<ForgeListState> = computed(
    (): ForgeListState =>
      this.stateOverride() ?? this.settings.value('versionControl.pullRequestAndIssueStates')(),
  );

  /**
   * Gets the workflow-run section.
   */
  public readonly workflowRuns: Signal<ForgeSection<ForgeWorkflowRun>> =
    this.runSection.asReadonly();

  /**
   * Gets the remote the detected repository was found on, which is where a pull request's head is
   * fetched from. Null when nothing was detected.
   */
  private readonly detectedRemote: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets a value indicating whether the forge backend is reachable at all.
   */
  public readonly isAvailable: boolean = this.forge.isAvailable;

  /**
   * Initializes the service, detecting the forge whenever the repository's remotes change or a hosting
   * plugin is installed or removed — so the forge sections appear as soon as a plugin can serve them,
   * and disappear with it, rather than waiting to be opened to find out.
   */
  public constructor() {
    // Hosting Refresh Interval: restart the poll at the new pace, or stop it when Off.
    effect((): void => {
      this.settings.value('versionControl.hostingRefreshSeconds')();
      untracked((): void => {
        this.stopPoll();
        this.syncPoll();
      });
    });
    // A push from Studio: follow the CI runs it starts (#1495).
    effect((): void => {
      const push: RepositoryPush | null = this.repository.lastPush();
      if (push !== null) {
        untracked((): void => this.watchCi(push));
      }
    });
    effect((): void => {
      this.repository.remotes();
      this.installedHosting();
      untracked((): void => {
        if (this.repository.isBound()) {
          void this.detect();
        }
      });
    });
  }

  /**
   * Determines whether the detected repository allows something. True while it is not yet known, so a
   * control does not flicker away and back while the answer is fetched.
   * @param capability The capability.
   * @returns Returns true when it is allowed or not yet known.
   */
  public supports(capability: HostingCapability): boolean {
    const known: ReadonlySet<HostingCapability> | null = this.capabilitiesSignal();
    return known === null || known.has(capability);
  }

  /**
   * Resolves which repository this workspace's remotes name on a forge, remembering it for the
   * listing calls. Safe to call repeatedly; the answer only changes when the remotes do.
   * @returns Returns the detected repository, or null when the remotes name none.
   */
  public async detect(): Promise<ForgeRepositoryRef | null> {
    const remotes: readonly GitRemote[] = this.repository.remotes();
    const preferred: string = this.settings.get('versionControl.defaultRemote').trim();
    const ordered: readonly GitRemote[] = [...remotes].sort(
      (left: GitRemote, right: GitRemote): number =>
        rank(left.name, preferred) - rank(right.name, preferred),
    );
    for (const remote of ordered) {
      if (remote.url.length === 0) {
        continue;
      }
      const reference: ForgeRepositoryRef | null = await this.forge.detect(remote.url);
      if (reference !== null) {
        this.log.debug(
          'forge',
          `Remote '${remote.name}' is ${reference.owner}/${reference.name} on ${reference.provider}`,
        );
        this.detected.set(reference);
        this.detectedRemote.set(remote.name);
        void this.loadCapabilities(reference);
        return reference;
      }
    }
    this.detected.set(null);
    this.detectedRemote.set(null);
    this.capabilitiesSignal.set(null);
    this.closeReasonsSignal.set(BASIC_CLOSE_REASONS);
    return null;
  }

  /**
   * Reads what a detected repository allows, unless another detection has superseded it meanwhile.
   * @param reference The repository.
   * @returns Returns a promise that settles once it has been read.
   */
  private async loadCapabilities(reference: ForgeRepositoryRef): Promise<void> {
    const described: ForgeRepositoryCapabilities | null = await this.forge.describe(reference);
    if (this.detected() === reference) {
      this.capabilitiesSignal.set(
        described === null ? null : new Set<HostingCapability>(described.capabilities),
      );
      this.closeReasonsSignal.set(described?.closeReasons ?? BASIC_CLOSE_REASONS);
    }
  }

  /**
   * Reads the repository's open pull requests into {@link pullRequests}, detecting the forge first
   * when it has not been already.
   * @returns Returns a promise that resolves once the section has settled.
   */
  public loadPullRequests(): Promise<void> {
    return this.load(this.pullRequestSection, (reference: ForgeRepositoryRef) =>
      this.forge.pullRequests(reference, {
        limit: this.limitFor('pullRequests'),
        state: this.listState(),
      }),
    );
  }

  /**
   * Reads one page of the repository's pull requests of every state into
   * {@link mergedPullRequests}, for marking the local branches they merged (#887): a squash or rebase
   * merge leaves a branch's tip unreachable from the default branch, so ancestry alone never finds it.
   * Asks nothing of a repository whose hosting plugin does not list pull requests.
   * @returns Returns a promise that resolves once the list has settled.
   */
  public loadMergedPullRequests(): Promise<void> {
    if (!this.supports('pullRequests')) {
      return Promise.resolve();
    }
    return this.load(this.mergedPullRequestSection, (reference: ForgeRepositoryRef) =>
      // Brief: only their states and heads are wanted, and checks would cost a request apiece (#1679).
      this.forge.pullRequests(reference, {
        limit: MERGED_PULL_REQUEST_LOOKBACK,
        state: 'all',
        brief: true,
      }),
    );
  }

  /**
   * Reads one page of the repository's issues of every state into {@link recentIssues}, most recently
   * updated first. Asks nothing of a repository whose hosting plugin does not list issues.
   * @returns Returns a promise that resolves once the list has settled.
   */
  public loadRecentIssues(): Promise<void> {
    if (!this.supports('issues')) {
      return Promise.resolve();
    }
    return this.load(this.recentIssueSection, (reference: ForgeRepositoryRef) =>
      // Brief: only their states are wanted, and blockers would cost a request apiece.
      this.forge.issues(reference, { limit: RECENT_ISSUE_LOOKBACK, state: 'all', brief: true }),
    );
  }

  /**
   * Reads the repository's open issues into {@link issues}.
   * @returns Returns a promise that resolves once the section has settled.
   */
  public loadIssues(): Promise<void> {
    return this.load(this.issueSection, (reference: ForgeRepositoryRef) =>
      this.forge.issues(reference, { limit: this.limitFor('issues'), state: this.listState() }),
    );
  }

  /**
   * Gets how many items a list asks for: Hosting List Size times the pages Load More has asked for.
   * @param kind The list.
   * @returns Returns the limit.
   */
  private limitFor(kind: ForgeListKind): number {
    return this.settings.get('versionControl.hostingListSize') * this.pagesSignal()[kind];
  }

  /**
   * Determines whether a list may have more to show: it came back as full as it was asked to be.
   * @param kind The list.
   * @returns Returns true when Load More is worth offering.
   */
  public canLoadMore(kind: ForgeListKind): boolean {
    const items: number =
      kind === 'pullRequests'
        ? this.pullRequestSection().items.length
        : kind === 'issues'
          ? this.issueSection().items.length
          : this.runSection().items.length;
    return items > 0 && items >= this.limitFor(kind);
  }

  /**
   * Reads one more page of a list (Load More).
   * @param kind The list.
   * @returns Returns a promise that resolves once the list has settled.
   */
  public loadMore(kind: ForgeListKind): Promise<void> {
    this.pagesSignal.update(
      (
        pages: Readonly<Record<ForgeListKind, number>>,
      ): Readonly<Record<ForgeListKind, number>> => ({
        ...pages,
        [kind]: pages[kind] + 1,
      }),
    );
    this.log.info('forge', `Loading more ${kind}`, this.limitFor(kind));
    return kind === 'pullRequests'
      ? this.loadPullRequests()
      : kind === 'issues'
        ? this.loadIssues()
        : this.loadWorkflowRuns();
  }

  /**
   * Shows open or all pull requests and issues for this session, without changing the PR and Issue
   * States setting, and re-reads both lists from their first page.
   * @param state The state to show.
   * @returns Returns a promise that resolves once both lists have settled.
   */
  public async setListState(state: ForgeListState): Promise<void> {
    this.stateOverride.set(
      state === this.settings.get('versionControl.pullRequestAndIssueStates') ? null : state,
    );
    this.pagesSignal.update(
      (
        pages: Readonly<Record<ForgeListKind, number>>,
      ): Readonly<Record<ForgeListKind, number>> => ({
        ...pages,
        pullRequests: 1,
        issues: 1,
      }),
    );
    this.log.info('forge', `Showing ${state} pull requests and issues for this session`);
    await Promise.all([this.loadPullRequests(), this.loadIssues()]);
  }

  /**
   * Reads one issue's comments.
   *
   * Not a section: a section is something the panel keeps current, and a conversation is read when an
   * issue is opened and then left alone. The detected repository is required, so this answers a
   * failure rather than detecting on demand — anything with an issue in front of it has detected one
   * already.
   *
   * @param issueNumber The issue whose comments to read.
   * @returns Returns the comments, or the reason they could not be read.
   */
  public issueComments(issueNumber: number): Promise<ForgeResult<readonly ForgeIssueComment[]>> {
    return this.onDetected((reference: ForgeRepositoryRef) =>
      this.forge.issueComments(reference, issueNumber),
    );
  }

  /**
   * Closes or reopens an issue, then re-reads the issue list, so the Issues section stops (or starts)
   * showing it.
   * @param issueNumber The issue.
   * @param state The state to put it in.
   * @param reason Why it is being closed; ignored when reopening.
   * @param duplicateOf The original issue's number, when closing as a duplicate.
   * @returns Returns the issue as it now stands, or the reason it could not be changed.
   */
  public async setIssueState(
    issueNumber: number,
    state: 'open' | 'closed',
    reason?: ForgeCloseReason,
    duplicateOf?: number,
  ): Promise<ForgeResult<ForgeIssue>> {
    const result: ForgeResult<ForgeIssue> = await this.onDetected((reference: ForgeRepositoryRef) =>
      this.forge.setIssueState(reference, issueNumber, state, reason, duplicateOf),
    );
    if (result.ok) {
      await this.loadIssues();
    } else {
      this.log.error('forge', `Could not set issue #${issueNumber} ${state}`, result.error);
    }
    return result;
  }

  /**
   * Comments on an issue.
   * @param issueNumber The issue.
   * @param body The comment, as Markdown.
   * @returns Returns the posted comment, or the reason it could not be posted.
   */
  public async commentOnIssue(
    issueNumber: number,
    body: string,
  ): Promise<ForgeResult<ForgeIssueComment>> {
    const result: ForgeResult<ForgeIssueComment> = await this.onDetected(
      (reference: ForgeRepositoryRef) => this.forge.commentOnIssue(reference, issueNumber, body),
    );
    if (!result.ok) {
      this.log.error('forge', `Could not comment on issue #${issueNumber}`, result.error);
    }
    return result;
  }

  /**
   * Runs a request against the detected repository, answering a failure when there is none rather
   * than detecting on demand: anything with an issue in front of it has detected one already.
   * @param act The request.
   * @returns Returns its result, or why there is nothing to ask.
   */
  private onDetected<T>(
    act: (reference: ForgeRepositoryRef) => Promise<ForgeResult<T>>,
  ): Promise<ForgeResult<T>> {
    const reference: ForgeRepositoryRef | null = this.detected();
    if (reference === null) {
      return Promise.resolve({
        ok: false,
        error: 'This repository has no remote on a supported forge.',
        unauthorized: false,
      });
    }
    return act(reference);
  }

  /**
   * Reads the repository's recent CI/CD workflow runs into {@link workflowRuns}.
   * @returns Returns a promise that resolves once the section has settled.
   */
  public loadWorkflowRuns(): Promise<void> {
    // CI Runs Scope: one branch's runs, the checked-out one, or every branch's.
    const branch: string | undefined =
      this.settings.get('versionControl.ciRunsScope') === 'branch'
        ? this.repository.currentBranch()?.name
        : undefined;
    return this.load(this.runSection, (reference: ForgeRepositoryRef) =>
      this.forge.workflowRuns(reference, {
        limit: this.limitFor('runs'),
        ...(branch === undefined ? {} : { branch }),
      }),
    );
  }

  /**
   * Reads one section, detecting the forge first when it has not been already. Shared by all three so
   * their states cannot drift apart — a section that reported "no forge" differently from its
   * neighbours would be a puzzle rather than a panel.
   * @param section The section to fill.
   * @param read The forge read that fills it.
   * @returns Returns a promise that resolves once the section has settled.
   */
  private async load<T>(
    section: WritableSignal<ForgeSection<T>>,
    read: (reference: ForgeRepositoryRef) => Promise<ForgeResult<readonly T[]>>,
  ): Promise<void> {
    if (!this.repository.isBound()) {
      section.set(IDLE);
      return;
    }
    const reference: ForgeRepositoryRef | null = this.detected() ?? (await this.detect());
    if (reference === null) {
      section.set({
        state: 'no-forge',
        items: [],
        message: 'This repository has no remote on a supported forge.',
        stale: false,
      });
      return;
    }
    const previous: ForgeSection<T> = section();
    // Loading keeps whatever is on screen rather than blanking it. A poll that emptied the section
    // for the length of a request would make an idle panel flicker once a minute.
    section.set({ ...previous, state: 'loading', message: null });
    section.set(sectionFor(await read(reference), previous, this.now()));
  }

  /**
   * Checks out a pull request's head as a local branch.
   *
   * The head is fetched from the remote the repository was detected on, under the ref the forge
   * publishes it as — not by branch name, which would fail for every pull request opened from a fork.
   *
   * @param pullRequest The pull request to check out.
   * @returns Returns the outcome, or a failure when there is nothing to check out against.
   */
  public checkout(pullRequest: ForgePullRequest): Promise<MutationResult> {
    const remote: string | null = this.detectedRemote();
    if (remote === null) {
      return Promise.resolve({ success: false, error: 'No forge remote for this repository.' });
    }
    // Named for the branch the contributor opened it from, falling back to the number when the forge
    // did not say — a local branch called `pull-request` would be useless with two of them open.
    const local: string =
      pullRequest.headRef.length > 0 ? pullRequest.headRef : `pr-${pullRequest.number}`;
    this.log.info('forge', `Checking out pull request #${pullRequest.number} as '${local}'`);
    return this.repository.checkoutRef(remote, pullRequest.fetchRef, local);
  }

  /**
   * Re-runs a workflow run, then re-reads the section — the forge starts a *new* run rather than
   * mutating this one, so the list is what shows the result.
   * @param run The run to re-run.
   * @returns Returns the outcome.
   */
  public rerun(run: ForgeWorkflowRun): Promise<ForgeResult<void>> {
    return this.command((reference: ForgeRepositoryRef) =>
      this.forge.rerunWorkflowRun(reference, run.id),
    );
  }

  /**
   * Cancels a workflow run in flight, then re-reads the section.
   * @param run The run to cancel.
   * @returns Returns the outcome.
   */
  public cancel(run: ForgeWorkflowRun): Promise<ForgeResult<void>> {
    return this.command((reference: ForgeRepositoryRef) =>
      this.forge.cancelWorkflowRun(reference, run.id),
    );
  }

  /**
   * Runs a workflow-run command against the detected repository and re-reads the run list, so the
   * panel shows what the command did rather than what it showed before.
   * @param act The command to run.
   * @returns Returns the outcome.
   */
  private async command(
    act: (reference: ForgeRepositoryRef) => Promise<ForgeResult<void>>,
  ): Promise<ForgeResult<void>> {
    const reference: ForgeRepositoryRef | null = this.detected();
    if (reference === null) {
      return { ok: false, error: 'No forge repository for this workspace.', unauthorized: false };
    }
    const result: ForgeResult<void> = await act(reference);
    if (result.ok) {
      await this.loadWorkflowRuns();
    } else {
      this.log.error('forge', 'Workflow run command failed', result.error);
    }
    return result;
  }

  /**
   * Holds the section keys currently being watched — those a user has open in front of them — each with
   * the owners watching it (#1683), and whether each keeps it current while this view is hidden. A key
   * is kept current while any owner watches it, so one surface letting go (the Repository panel closing)
   * never stops another (the Board) being kept current.
   */
  private readonly watched: Map<string, Map<string, boolean>> = new Map<
    string,
    Map<string, boolean>
  >();

  /**
   * Holds the poll timer, or null while nothing is being watched.
   */
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * Holds whether the view this belongs to is the one the user is looking at.
   */
  private readonly viewActiveSignal: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Gets whether the view this belongs to is the one the user is looking at.
   */
  public readonly viewActive: Signal<boolean> = this.viewActiveSignal.asReadonly();

  /**
   * Holds the reads a section key runs, so the poll can re-run whichever are watched.
   */
  private readonly readers: ReadonlyMap<string, () => Promise<void>> = new Map<
    string,
    () => Promise<void>
  >([
    ['pullRequests', (): Promise<void> => this.loadPullRequests()],
    ['issues', (): Promise<void> => this.loadIssues()],
    ['actions', (): Promise<void> => this.loadWorkflowRuns()],
    ['mergedPullRequests', (): Promise<void> => this.loadMergedPullRequests()],
  ]);

  /**
   * Begins watching a section for an owner, so it is kept current while the user has it open.
   * @param key The section key.
   * @param owner Who watches it: each surface its own name.
   * @param whileHidden Whether to keep it current while this view is hidden too: for an owner shown
   * elsewhere (the board in Mission Control), which watches only while it is shown.
   */
  public watch(key: string, owner: string, whileHidden: boolean = false): void {
    if (!this.readers.has(key)) {
      return;
    }
    const owners: Map<string, boolean> = this.watched.get(key) ?? new Map<string, boolean>();
    owners.set(owner, whileHidden);
    this.watched.set(key, owners);
    this.syncPoll();
  }

  /**
   * Stops an owner watching a section. The section stays watched while another owner watches it.
   * @param key The section key.
   * @param owner Who stops watching it.
   */
  public unwatch(key: string, owner: string): void {
    const owners: Map<string, boolean> | undefined = this.watched.get(key);
    owners?.delete(owner);
    if (owners?.size === 0) {
      this.watched.delete(key);
    }
    this.syncPoll();
  }

  /**
   * Stops an owner watching everything, for a surface going away. Other owners' watches stay.
   * @param owner Who stops watching.
   */
  public unwatchAll(owner: string): void {
    for (const key of [...this.watched.keys()]) {
      this.unwatch(key, owner);
    }
    this.syncPoll();
  }

  /**
   * Records whether the view this belongs to is the active tab. A workspace in the background keeps
   * its panel mounted — the shell mounts every view and hides the inactive ones — so the panel being
   * alive is not enough to mean anyone is looking at it.
   * @param active Whether the view is active.
   */
  public setActive(active: boolean): void {
    // Untracked: this is called from effects, which must not come to depend on what they set.
    if (untracked(this.viewActive) === active) {
      return;
    }
    this.viewActiveSignal.set(active);
    this.syncPoll();
  }

  /**
   * Gets the section keys the poll re-reads now: every watched one while the view is in front, else
   * only those an owner keeps current while it is hidden.
   * @returns Returns the keys.
   */
  private polledKeys(): readonly string[] {
    const active: boolean = untracked(this.viewActive);
    return [...this.watched.entries()]
      .filter(
        ([, owners]: [string, Map<string, boolean>]): boolean =>
          active || [...owners.values()].includes(true),
      )
      .map(([key]: [string, Map<string, boolean>]): string => key);
  }

  /**
   * Starts or stops the poll to match what is being watched. Nothing watched, or nobody looking,
   * means no timer at all — an idle workspace must not talk to the forge.
   */
  private syncPoll(): void {
    const seconds: number = this.settings.get('versionControl.hostingRefreshSeconds');
    const wanted: boolean = this.polledKeys().length > 0 && seconds > 0;
    if (wanted && this.timer === null) {
      this.timer = setInterval(
        (): void => this.poll(),
        seconds > 0 ? seconds * 1000 : POLL_INTERVAL_MS,
      );
    } else if (!wanted) {
      this.stopPoll();
    }
  }

  /**
   * Stops the poll, if it is running.
   */
  private stopPoll(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Re-reads every watched section. Cheap by construction: each read is conditional, so an unchanged
   * section costs no rate-limit budget, and a section whose budget *is* spent is refused in the main
   * process without a request — which is also how it recovers, once the window rolls over.
   */
  private poll(): void {
    for (const key of this.polledKeys()) {
      void this.readers.get(key)?.();
    }
  }

  /**
   * Stops the poll and forgets what was being watched. Called when the view is destroyed.
   */
  public dispose(): void {
    this.watched.clear();
    this.syncPoll();
    this.stopCiWatch();
  }

  /**
   * Holds the CI watch for the last push from Studio, or null when none is being watched.
   */
  private ciWatch: CiWatch | null = null;

  /**
   * Holds the notification store, told how the watched CI runs ended.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the shell, which opens a run's page in the browser.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Starts following the CI runs a push from Studio starts (#1495), replacing the watch on any earlier
   * push: checked at the Hosting Refresh Interval, until every run has finished, none has started
   * within {@link CI_FIRST_RUN_MS}, or {@link CI_WATCH_MS} has passed. A refresh interval of Off
   * watches nothing, as it reads nothing else from the host.
   * @param push The push.
   */
  private watchCi(push: RepositoryPush): void {
    this.stopCiWatch();
    const seconds: number = this.settings.get('versionControl.hostingRefreshSeconds');
    if (seconds <= 0 || !this.supports('ciRuns')) {
      return;
    }
    const watch: CiWatch = { push, announced: new Set<string>(), timer: null };
    watch.timer = setInterval((): void => void this.checkCi(watch), seconds * 1000);
    this.ciWatch = watch;
    this.log.info('ForgeRepository', `Watching CI for ${push.branch}`);
  }

  /**
   * Checks the watched push's runs once, telling the user of each that has finished.
   * @param watch The watch.
   * @returns Returns a promise that resolves once the check is done.
   */
  private async checkCi(watch: CiWatch): Promise<void> {
    const elapsed: number = Date.now() - watch.push.startedAt;
    const reference: ForgeRepositoryRef | null = this.detected();
    if (this.ciWatch !== watch || reference === null || elapsed > CI_WATCH_MS) {
      this.stopCiWatch(watch);
      return;
    }
    const read: ForgeResult<readonly ForgeWorkflowRun[]> = await this.forge.workflowRuns(
      reference,
      {
        branch: watch.push.branch,
        limit: CI_RUNS_READ,
      },
    );
    if (this.ciWatch !== watch || !read.ok) {
      return;
    }
    // Runs carry their branch and start, not their commit: those that began after the push are its.
    const runs: readonly ForgeWorkflowRun[] = read.value.filter(
      (run: ForgeWorkflowRun): boolean =>
        run.branch === watch.push.branch &&
        Date.parse(run.startedAt) >= watch.push.startedAt - CI_CLOCK_SLACK_MS,
    );
    if (runs.length === 0) {
      if (elapsed > CI_FIRST_RUN_MS) {
        this.stopCiWatch(watch);
      }
      return;
    }
    for (const run of runs) {
      if (!watch.announced.has(run.id) && FINISHED.has(run.status)) {
        watch.announced.add(run.id);
        this.announceCi(watch.push.branch, run);
      }
    }
    if (runs.every((run: ForgeWorkflowRun): boolean => FINISHED.has(run.status))) {
      this.stopCiWatch(watch);
    }
  }

  /**
   * Tells the user how one CI run ended: failed pops up with Open Run and Re-run; passed goes to the
   * history; cancelled says nothing, since somebody chose it.
   * @param branch The branch pushed.
   * @param run The run.
   */
  private announceCi(branch: string, run: ForgeWorkflowRun): void {
    const open: NotificationAction = {
      label: 'Open Run',
      run: (): void => void this.shell.openExternal(run.url, 'studio'),
    };
    if (run.status === 'succeeded') {
      this.notifications.notify({
        severity: 'success',
        title: `CI passed on ${branch}`,
        detail: run.name,
        actions: [open],
        key: `ci:${run.id}`,
        type: CoreNotificationType.CiPassed,
      });
    } else if (run.status === 'failed') {
      this.notifications.notify({
        severity: 'error',
        title: `CI failed on ${branch} — ${run.name}`,
        actions: this.supports('ciRerun')
          ? [open, { label: 'Re-run', run: (): void => void this.rerun(run) }]
          : [open],
        key: `ci:${run.id}`,
        type: CoreNotificationType.CiFailed,
        desktop: true,
        reveal: open.run,
      });
    }
  }

  /**
   * Stops the CI watch.
   * @param watch The watch to stop, or undefined for whichever is running.
   */
  private stopCiWatch(watch?: CiWatch): void {
    const current: CiWatch | null = this.ciWatch;
    if (current === null || (watch !== undefined && watch !== current)) {
      return;
    }
    if (current.timer !== null) {
      clearInterval(current.timer);
    }
    this.ciWatch = null;
  }

  /**
   * Clears everything read, for a view whose repository has gone away.
   */
  public reset(): void {
    this.stopCiWatch();
    this.detected.set(null);
    this.detectedRemote.set(null);
    this.capabilitiesSignal.set(null);
    this.closeReasonsSignal.set(BASIC_CLOSE_REASONS);
    this.pullRequestSection.set(IDLE);
    this.issueSection.set(IDLE);
    this.recentIssueSection.set(IDLE);
    this.runSection.set(IDLE);
  }

  /**
   * Gets a value indicating whether any forge section is worth showing at all — that is, whether the
   * repository is on a forge Studio can talk to.
   */
  public readonly hasForge: Signal<boolean> = computed((): boolean => this.detected() !== null);
}

/**
 * Ranks a remote name against the preferred order — the Default Remote setting first, then `origin`
 * and `upstream` — so the remote the user pushes to is tried before anything else.
 * @param name The remote name.
 * @param preferred The Default Remote setting, or empty for none.
 * @returns Returns the rank; unlisted remotes sort last.
 */
function rank(name: string, preferred: string): number {
  if (preferred.length > 0 && name === preferred) {
    return -1;
  }
  const index: number = PREFERRED_REMOTES.indexOf(name);
  return index === -1 ? PREFERRED_REMOTES.length : index;
}

/**
 * Maps a forge read onto a section state.
 *
 * A failure keeps whatever the section last held, marked stale, rather than replacing it with an
 * error: the pull requests read a minute ago are still the best answer available, and blanking them
 * because the network blinked would lose more than it tells. The exception is an authentication
 * failure, which clears — data the credential can no longer see should not stay on screen.
 *
 * The three failure kinds stay distinct because each is answered differently: sign in, wait, or retry.
 *
 * @param result The read's outcome.
 * @param previous The section as it was, whose items survive a transient failure.
 * @param now The clock, for describing how long a rate limit has left to run.
 * @returns Returns the section.
 */
function sectionFor<T>(
  result: ForgeResult<readonly T[]>,
  previous: ForgeSection<T>,
  now: number,
): ForgeSection<T> {
  if (result.ok) {
    return { state: 'ready', items: result.value, message: null, stale: false };
  }
  if (result.unauthorized) {
    return { state: 'unauthorized', items: [], message: result.error, stale: false };
  }
  const kept: readonly T[] = previous.items;
  if (result.retryAt !== undefined) {
    return {
      state: 'rate-limited',
      items: kept,
      message: `${result.error} Trying again ${describeWait(result.retryAt, now)}.`,
      stale: kept.length > 0,
    };
  }
  return { state: 'error', items: kept, message: result.error, stale: kept.length > 0 };
}

/**
 * Describes how long there is to wait, in the terms a person would use.
 * @param retryAt The epoch milliseconds to wait until.
 * @param now The current epoch milliseconds.
 * @returns Returns the phrase.
 */
function describeWait(retryAt: number, now: number): string {
  const minutes: number = Math.ceil((retryAt - now) / 60_000);
  if (minutes <= 1) {
    return 'in under a minute';
  }
  return minutes < 60 ? `in ${minutes} minutes` : 'in about an hour';
}
