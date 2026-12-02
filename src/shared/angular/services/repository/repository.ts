import { computed, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { DirectoryChangeEvent } from '@shared/api/file-channels';
import {
  GitMergeMode,
  GitOperationState,
  RepositoryCapabilities,
  RepositoryInfo,
  SourceControlCode,
} from '@shared/api/source-control-channels';
import {
  VcsConflictResolution,
  VcsParams,
  VcsWorktree,
  VersionControlCapability,
} from '@shared/api/version-control-protocol';
import {
  ConflictSides,
  conflictSides,
  conflictsLeftMessage,
  countConflicts,
} from './conflict-resolution';
import { DirectoryWatch } from '@shared/angular/services/directory-watch/directory-watch';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  UpstreamChoice,
  UpstreamConfirmation,
} from '@shared/angular/services/upstream-confirmation/upstream-confirmation';
import {
  NotificationAction,
  Notifications,
} from '@shared/angular/services/notifications/notifications';
import { CoreNotificationType } from '@shared/angular/services/notifications/core-notification-types';
import {
  FileDiff,
  MutationResult,
  ParsedRefs,
  ParsedStatus,
  PushTarget,
  SourceControlProvider,
} from '../source-control/source-control-provider';
import { SourceControl } from '../source-control/source-control';
import { SshFailureNotice, sshFailureNotice } from '../source-control/ssh-failure-notice';
import { SourceControlProviders } from '../source-control/source-control-providers';
import {
  GitBranch,
  GitCommit,
  GitFileChange,
  GitRef,
  GitRemote,
  GitStash,
  GitTag,
  GraphNode,
} from './repository-data';
import type { MergedBranch, MergedRemoteBranch } from './merged-branch';
import type { MergedBranchesDeletion, MergedBranchFailure } from './merged-branches-deletion';

/**
 * What a failed operation says when the plugin gave no reason.
 */
const FAILED_OPERATION: string = 'The operation failed.';

/**
 * Identifies the synthetic graph node that represents the uncommitted working tree, sitting above the
 * first real commit so staged and unstaged changes have a selectable row in the history graph.
 */
export const WORKING_NODE_ID: string = 'working';

/**
 * The number of commits the history loads at first, and how many more each Load More adds (#882).
 */
const LOG_PAGE: number = 500;

/**
 * Holds how often, in milliseconds, the auto-fetch clock looks whether a background fetch is due. The
 * interval itself is the Auto-Fetch Interval setting, read on every tick so a change applies at once.
 */
const AUTO_FETCH_TICK_MS: number = 60_000;

/**
 * Holds the milliseconds in a minute.
 */
const MINUTE_MS: number = 60_000;

/**
 * The storage key remembering whether the history shows every branch or the checked-out one (#882).
 */
const HISTORY_SCOPE_KEY: string = 'repository.historyScope';

/**
 * Names which branches the history shows: the checked-out branch's, or every branch's.
 */
export type HistoryScope = 'current' | 'all';

/**
 * How long, in milliseconds, external on-disk changes are debounced before the repository refreshes,
 * so a burst (a checkout, a build touching many files) refreshes once rather than per file.
 */
const EXTERNAL_REFRESH_DEBOUNCE_MS: number = 500;

/**
 * Specifies the network operations whose outcomes raise a notification toast.
 */
type NetworkOperation =
  | 'fetch'
  | 'fetch-remote'
  | 'prune-remote'
  | 'pull'
  | 'push'
  | 'sync'
  | 'push-tags'
  | 'delete-remote-tag';

/**
 * The display labels of the network operations, used in their failure toasts.
 */
const NETWORK_OPERATION_LABELS: Readonly<Record<NetworkOperation, string>> = {
  fetch: 'Fetch',
  'fetch-remote': 'Fetch',
  'prune-remote': 'Prune',
  pull: 'Pull',
  push: 'Push',
  sync: 'Sync',
  'push-tags': 'Push tags',
  'delete-remote-tag': 'Remote tag delete',
};

/**
 * The lane colours, cycled by lane index, that tint the commit-graph edges and nodes. Drawn from the
 * accent palette in `_variables.scss` so the graph reads as part of the application's colour world.
 */
const LANE_COLORS: readonly string[] = ['#5073b8', '#07b39b', '#ef4e7b', '#f79533', '#a166ab'];

/**
 * Holds a lane's expected next commit while the lane-assignment pass walks the history, or null when
 * the lane is free. Indexed by lane number.
 */
type LaneSlots = (string | null)[];

/**
 * Describes a push from Studio that went through.
 */
export interface RepositoryPush {
  /**
   * Gets the repository's root.
   */
  readonly root: string;

  /**
   * Gets the branch pushed.
   */
  readonly branch: string;

  /**
   * Gets when the push began, as epoch milliseconds: CI runs it started begin after it.
   */
  readonly startedAt: number;
}

/**
 * Represents the model of a single opened repository surfaced by the source-control view: its
 * branches, remotes, tags, stashes, and commit history, together with the working-tree changes and
 * the user's current selection (commit and file) that drives the detail and diff panes.
 *
 * The data is read from a {@link SourceControlProvider} (git today) bound to the repository's root,
 * and local mutations (stage, unstage, commit, stash) are written back through it. The model is
 * scoped per source-control tab (provided by the view), so several repositories can be open at once.
 * Network operations (push, pull, fetch) arrive in a later slice.
 */
@Service()
export class Repository {
  /**
   * Holds the provider factory used to create a backend for an opened repository root.
   */
  private readonly providers: SourceControlProviders = inject(SourceControlProviders);

  /**
   * Holds the directory-watch service the bound root is subscribed to, so changes made to the working
   * tree (or the repository itself) outside the application refresh the model.
   */
  private readonly directoryWatch: DirectoryWatch = inject(DirectoryWatch);

  /**
   * Holds the application-wide notification store network-operation and commit outcomes are raised
   * to, so they surface as toasts wherever the operation was started from.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the source-control client the serving plugin's capabilities are read through.
   */
  private readonly sourceControl: SourceControl = inject(SourceControl);

  /**
   * Holds the settings store: auto-fetch, the default remote, and the history page size.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the question Set Upstream Automatically on Push asks when it is Ask.
   */
  private readonly upstreamConfirmation: UpstreamConfirmation = inject(UpstreamConfirmation);

  /**
   * Holds the auto-fetch clock while a repository is bound, or null.
   */
  private autoFetchTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Holds when the bound repository was last fetched (epoch milliseconds), by the user or in the
   * background, so the next background fetch waits a whole interval from it.
   */
  private lastFetchAt: number = 0;

  /**
   * Holds what the plugin serving the bound repository can do, or null while unknown.
   */
  private readonly capabilitiesSignal: WritableSignal<ReadonlySet<VersionControlCapability> | null> =
    signal<ReadonlySet<VersionControlCapability> | null>(null);

  /**
   * Gets what the plugin serving the bound repository can do, or null while unknown (#818).
   */
  public readonly capabilities: Signal<ReadonlySet<VersionControlCapability> | null> =
    this.capabilitiesSignal.asReadonly();

  /**
   * Holds which branches the history shows, remembered across repositories and restarts.
   */
  private readonly historyScopeSignal: WritableSignal<HistoryScope> =
    signal<HistoryScope>(readHistoryScope());

  /**
   * Gets which branches the history shows (#882).
   */
  public readonly historyScope: Signal<HistoryScope> = this.historyScopeSignal.asReadonly();

  /**
   * Holds the repository-relative path the history is narrowed to, or null for the whole history.
   */
  private readonly historyPathSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the repository-relative path the history is narrowed to, or null for the whole history
   * (#1044).
   */
  public readonly historyPath: Signal<string | null> = this.historyPathSignal.asReadonly();

  /**
   * Holds how many commits the history asks for: one page, plus one for each Load More.
   */
  private readonly historyLimitSignal: WritableSignal<number> = signal<number>(LOG_PAGE);

  /**
   * Gets whether the history stopped at its limit, so there may be older commits to load (#882).
   */
  public readonly hasMoreHistory: Signal<boolean> = computed(
    (): boolean => this.commitsSignal().length >= this.historyLimitSignal(),
  );

  /**
   * Holds whether a Load More is reading.
   */
  private readonly loadingMoreSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets whether the history is loading more commits.
   */
  public readonly loadingMoreHistory: Signal<boolean> = this.loadingMoreSignal.asReadonly();

  /**
   * Holds the disposer of the bound root's directory watch, or null when no repository is bound.
   */
  private watchDisposer: (() => void) | null = null;

  /**
   * Holds the git directory of the linked worktree the bound root is, which is watched beside the root
   * because it lies outside it (#1677), or null when the root is no linked worktree.
   */
  private watchedGitDir: string | null = null;

  /**
   * Holds the disposer of that git directory's watch, or null when none is watched.
   */
  private gitDirWatchDisposer: (() => void) | null = null;

  /**
   * Holds the pending debounced external-refresh timer, or null when none is scheduled.
   */
  private externalRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds the strongest refresh kind accumulated for the pending debounce window, or null when none
   * is pending. A burst that touched `.git` needs the full reload (history, refs, stashes); pure
   * working-tree churn needs only a status pass.
   */
  private pendingExternalKind: 'status' | 'full' | null = null;

  /**
   * Holds whether the hosting view is visible. True by default so a consumer that never wires
   * {@link setActive} behaves exactly as before.
   */
  private active: boolean = true;

  /**
   * Holds the strongest refresh kind deferred while the hosting view was hidden, or null when none
   * is owed (see {@link setActive}).
   */
  private deferredExternalKind: 'status' | 'full' | null = null;

  /**
   * Holds whether an external refresh is currently running, so bursts can never stack overlapping
   * git processes — on a large working tree a status alone can outlast the debounce window.
   */
  private externalRefreshRunning: boolean = false;

  /**
   * Holds the strongest refresh kind that arrived while a refresh was running, replayed once it
   * finishes, or null when none did.
   */
  private externalDirtyKind: 'status' | 'full' | null = null;

  /**
   * Holds the active provider, or null when no repository is bound.
   */
  private provider: SourceControlProvider | null = null;

  /**
   * Holds the bound repository's metadata, or null when none is bound.
   */
  private readonly infoSignal: WritableSignal<RepositoryInfo | null> =
    signal<RepositoryInfo | null>(null);

  /**
   * Holds a value indicating whether the repository's data is currently loading.
   */
  private readonly loadingSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the local branches.
   */
  private readonly branchesSignal: WritableSignal<readonly GitBranch[]> = signal<
    readonly GitBranch[]
  >([]);

  /**
   * Holds the configured remotes.
   */
  private readonly remotesSignal: WritableSignal<readonly GitRemote[]> = signal<
    readonly GitRemote[]
  >([]);

  /**
   * Holds the default branch merges are measured against, or undefined when the plugin did not say
   * (#887).
   */
  private readonly defaultBranchSignal: WritableSignal<string | undefined> = signal<
    string | undefined
  >(undefined);

  /**
   * Holds the tags.
   */
  private readonly tagsSignal: WritableSignal<readonly GitTag[]> = signal<readonly GitTag[]>([]);

  /**
   * Holds the stashes, newest first.
   */
  private readonly stashesSignal: WritableSignal<readonly GitStash[]> = signal<readonly GitStash[]>(
    [],
  );

  /**
   * Holds the commit history, newest first.
   */
  private readonly commitsSignal: WritableSignal<readonly GitCommit[]> = signal<
    readonly GitCommit[]
  >([]);

  /**
   * Holds the staged working-tree changes.
   */
  private readonly stagedSignal: WritableSignal<readonly GitFileChange[]> = signal<
    readonly GitFileChange[]
  >([]);

  /**
   * Holds the unstaged working-tree changes.
   */
  private readonly unstagedSignal: WritableSignal<readonly GitFileChange[]> = signal<
    readonly GitFileChange[]
  >([]);

  /**
   * Holds the paths left conflicted by an unfinished merge or rebase.
   */
  private readonly conflictedSignal: WritableSignal<readonly GitFileChange[]> = signal<
    readonly GitFileChange[]
  >([]);

  /**
   * Holds the conflicts left in each file Mark Resolved refused, by path.
   */
  private readonly conflictsLeftSignal: WritableSignal<ReadonlyMap<string, number>> = signal<
    ReadonlyMap<string, number>
  >(new Map<string, number>());

  /**
   * Holds every path seen conflicted while the current operation (and, for a rebase, its current
   * commit) has been in flight — what "N of M files resolved" counts against.
   */
  private readonly conflictSeenSignal: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Holds which operation, and which commit of it, {@link conflictSeenSignal} was gathered for.
   */
  private conflictEpisode: string = '';

  /**
   * Holds the multi-step operation the working tree is in the middle of.
   */
  private readonly operationSignal: WritableSignal<GitOperationState> = signal<GitOperationState>({
    kind: null,
  });

  /**
   * Holds the lazily-loaded files of each commit, keyed by commit hash.
   */
  private readonly commitFilesSignal: WritableSignal<
    ReadonlyMap<string, readonly GitFileChange[]>
  > = signal<ReadonlyMap<string, readonly GitFileChange[]>>(
    new Map<string, readonly GitFileChange[]>(),
  );

  /**
   * Holds the identifier of the selected graph node (a commit hash or {@link WORKING_NODE_ID}), or
   * null when nothing is selected.
   */
  private readonly selectedNodeSignal: WritableSignal<string | null> = signal<string | null>(
    WORKING_NODE_ID,
  );

  /**
   * Holds the path of the selected file within the selected node, or null to fall back to the node's
   * first file.
   */
  private readonly selectedFileSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the draft commit message bound to the commit panel and used by the commit action.
   */
  private readonly commitMessageSignal: WritableSignal<string> = signal<string>('');

  /**
   * Holds the error message of the most recent failed operation, or null when the last operation
   * succeeded or the message was dismissed. The source-control view surfaces it as a notice.
   */
  private readonly lastErrorSignal: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the bound repository's metadata, or null when none is bound.
   */
  public readonly info: Signal<RepositoryInfo | null> = this.infoSignal.asReadonly();

  /**
   * Gets a value indicating whether a repository is bound.
   */
  public readonly isBound: Signal<boolean> = computed((): boolean => this.infoSignal() !== null);

  /**
   * Gets a value indicating whether the repository's data is loading.
   */
  public readonly loading: Signal<boolean> = this.loadingSignal.asReadonly();

  /**
   * Gets the repository's display name, or an empty string when none is bound.
   */
  public readonly repoName: Signal<string> = computed((): string => this.infoSignal()?.name ?? '');

  /**
   * Gets the local branches.
   */
  public readonly branches: Signal<readonly GitBranch[]> = this.branchesSignal.asReadonly();

  /**
   * Gets the configured remotes.
   */
  public readonly remotes: Signal<readonly GitRemote[]> = this.remotesSignal.asReadonly();

  /**
   * Gets the default branch merges are measured against, or undefined when the plugin did not say —
   * one before protocol 1.6, or a repository with no default branch it could find (#887).
   */
  public readonly defaultBranch: Signal<string | undefined> = this.defaultBranchSignal.asReadonly();

  /**
   * Gets the tags.
   */
  public readonly tags: Signal<readonly GitTag[]> = this.tagsSignal.asReadonly();

  /**
   * Gets the stashes, newest first.
   */
  public readonly stashes: Signal<readonly GitStash[]> = this.stashesSignal.asReadonly();

  /**
   * Holds the repository's worktrees, the main one first (#1677).
   */
  private readonly worktreesSignal: WritableSignal<readonly VcsWorktree[]> = signal<
    readonly VcsWorktree[]
  >([]);

  /**
   * Gets the repository's worktrees, the main one first (#1677): every one git knows of, whoever made
   * it. Empty where the plugin has none.
   */
  public readonly worktrees: Signal<readonly VcsWorktree[]> = this.worktreesSignal.asReadonly();

  /**
   * Gets the commit history, newest first.
   */
  public readonly commits: Signal<readonly GitCommit[]> = this.commitsSignal.asReadonly();

  /**
   * Gets the staged working-tree changes.
   */
  public readonly staged: Signal<readonly GitFileChange[]> = this.stagedSignal.asReadonly();

  /**
   * Gets the unstaged working-tree changes.
   */
  public readonly unstaged: Signal<readonly GitFileChange[]> = this.unstagedSignal.asReadonly();

  /**
   * Gets the paths left conflicted by an unfinished merge or rebase.
   */
  public readonly conflicted: Signal<readonly GitFileChange[]> = this.conflictedSignal.asReadonly();

  /**
   * Gets the multi-step operation the working tree is in the middle of, whose kind is null when it is
   * in none.
   */
  public readonly operation: Signal<GitOperationState> = this.operationSignal.asReadonly();

  /**
   * Gets a value indicating whether an operation is in flight — whether, in other words, the working
   * tree is somewhere git expects to be told how to leave.
   */
  public readonly operationInFlight: Signal<boolean> = computed(
    (): boolean => this.operationSignal().kind !== null,
  );

  /**
   * Gets a value indicating whether the operation in flight can be carried on from here: every
   * conflict it raised has been resolved. Continuing with one outstanding is a refusal waiting to
   * happen, so the surfaces offer it only when this holds.
   */
  public readonly canContinueOperation: Signal<boolean> = computed(
    (): boolean => this.operationSignal().kind !== null && this.conflictedSignal().length === 0,
  );

  /**
   * Gets the conflicts each conflicted file still held when Mark Resolved last refused it, by path
   * (#1321), so its row can say how many are left. A path drops out once it is no longer conflicted.
   */
  public readonly conflictsLeft: Signal<ReadonlyMap<string, number>> =
    this.conflictsLeftSignal.asReadonly();

  /**
   * Gets how far through resolving the user is: the files that were conflicted while this operation
   * (or, for a rebase, this commit of it) has been in flight, and how many of them are resolved.
   */
  public readonly conflictProgress: Signal<{ readonly resolved: number; readonly total: number }> =
    computed((): { readonly resolved: number; readonly total: number } => {
      const total: number = this.conflictSeenSignal().size;
      return { resolved: total - this.conflictedSignal().length, total };
    });

  /**
   * Gets the names of the two sides of the conflicts in flight, the user's own work as "yours"
   * whatever git calls it.
   */
  public readonly conflictSides: Signal<ConflictSides> = computed((): ConflictSides =>
    conflictSides(this.operationSignal(), this.currentBranch()?.name ?? null),
  );

  /**
   * Gets the identifier of the selected graph node, or null when nothing is selected.
   */
  public readonly selectedNodeId: Signal<string | null> = this.selectedNodeSignal.asReadonly();

  /**
   * Holds the last push from Studio that went through, or null before one.
   */
  private readonly pushedSignal: WritableSignal<RepositoryPush | null> =
    signal<RepositoryPush | null>(null);

  /**
   * Gets the last push from Studio that went through (#1495), for what watches what follows one.
   */
  public readonly lastPush: Signal<RepositoryPush | null> = this.pushedSignal.asReadonly();

  /**
   * Gets the current branch, or undefined when the head is detached or no repository is bound.
   */
  public readonly currentBranch: Signal<GitBranch | undefined> = computed(
    (): GitBranch | undefined =>
      this.branchesSignal().find((branch: GitBranch): boolean => branch.current),
  );

  /**
   * Gets the total number of changed files in the working tree (staged, unstaged, and conflicted).
   * A conflicted path counts: it is a file the working tree is carrying that the last commit does not
   * have, which is what the tally means, and leaving it out would report a repository mid-merge as
   * having nothing going on.
   */
  public readonly changeCount: Signal<number> = computed(
    (): number =>
      this.stagedSignal().length + this.unstagedSignal().length + this.conflictedSignal().length,
  );

  /**
   * Gets the commit-graph rows: every commit, each resolved to a lane, colour, and the edges that
   * connect it to its parents.
   *
   * The history is history. The working tree used to lead it as a synthetic row, which put the
   * uncommitted changes in two places at once — the checked-out branch already carries them in the
   * Repository panel, which is where they belong, since they belong to the branch they sit on.
   */
  public readonly graph: Signal<readonly GraphNode[]> = computed((): readonly GraphNode[] =>
    this.buildGraph(this.commitsSignal()),
  );

  /**
   * Gets the selected commit, or null when the working tree (or nothing) is selected.
   */
  public readonly selectedCommit: Signal<GitCommit | null> = computed((): GitCommit | null => {
    const id: string | null = this.selectedNodeSignal();
    if (id === null || id === WORKING_NODE_ID) {
      return null;
    }
    return this.commitsSignal().find((commit: GitCommit): boolean => commit.hash === id) ?? null;
  });

  /**
   * Gets the changed files for the selected node: the selected commit's lazily-loaded files, or the
   * merged working tree (staged then unstaged) when the working node is selected.
   */
  public readonly selectedFiles: Signal<readonly GitFileChange[]> = computed(
    (): readonly GitFileChange[] => {
      const id: string | null = this.selectedNodeSignal();
      if (id === WORKING_NODE_ID) {
        return [...this.stagedSignal(), ...this.unstagedSignal()];
      }
      if (id === null) {
        return [];
      }
      return this.commitFilesSignal().get(id) ?? [];
    },
  );

  /**
   * Gets the file whose diff is shown, defaulting to the first file of the selected node when no file
   * has been explicitly chosen.
   */
  public readonly selectedFile: Signal<GitFileChange | null> = computed(
    (): GitFileChange | null => {
      const files: readonly GitFileChange[] = this.selectedFiles();
      if (files.length === 0) {
        return null;
      }
      const path: string | null = this.selectedFileSignal();
      return files.find((file: GitFileChange): boolean => file.path === path) ?? files[0];
    },
  );

  /**
   * Gets a value indicating whether the working-tree node is selected.
   */
  public readonly isWorkingSelected: Signal<boolean> = computed(
    (): boolean => this.selectedNodeSignal() === WORKING_NODE_ID,
  );

  /**
   * Gets the draft commit message.
   */
  public readonly commitMessage: Signal<string> = this.commitMessageSignal.asReadonly();

  /**
   * Gets the error message of the most recent failed operation, or null when there is none to show.
   */
  public readonly lastError: Signal<string | null> = this.lastErrorSignal.asReadonly();

  /**
   * Binds the repository to an opened root, creating its provider, loading its data, and watching the
   * root so on-disk changes made outside the application keep the status current.
   * @param info The opened repository's metadata.
   */
  public bind(info: RepositoryInfo): void {
    this.log.info('Repository', `Opened repository '${info.name}'`, info.root);
    this.provider = this.providers.create(info.root);
    this.infoSignal.set(info);
    this.selectedNodeSignal.set(WORKING_NODE_ID);
    this.selectedFileSignal.set(null);
    this.historyLimitSignal.set(this.logPage());
    this.historyPathSignal.set(null);
    this.watchDisposer?.();
    this.watchDisposer = this.directoryWatch.watch(info.root, (event: DirectoryChangeEvent): void =>
      this.scheduleExternalRefresh(this.classifyBurst(info.root, event)),
    );
    this.capabilitiesSignal.set(null);
    void this.loadCapabilities(info.root);
    void this.refresh();
    this.startAutoFetch(info.root);
  }

  /**
   * Starts fetching the bound repository in the background: once now when Fetch on Load is on, then
   * whenever the Auto-Fetch Interval has passed since the last fetch.
   * @param root The bound repository's root.
   */
  private startAutoFetch(root: string): void {
    this.stopAutoFetch();
    this.lastFetchAt = Date.now();
    if (this.settings.get('versionControl.fetchOnLoad')) {
      void this.backgroundFetch(root);
    }
    this.autoFetchTimer = setInterval((): void => {
      const minutes: number = this.settings.get('versionControl.autoFetchMinutes');
      if (minutes > 0 && Date.now() - this.lastFetchAt >= minutes * MINUTE_MS) {
        void this.backgroundFetch(root);
      }
    }, AUTO_FETCH_TICK_MS);
  }

  /**
   * Stops the auto-fetch clock.
   */
  private stopAutoFetch(): void {
    if (this.autoFetchTimer !== null) {
      clearInterval(this.autoFetchTimer);
      this.autoFetchTimer = null;
    }
  }

  /**
   * Fetches the bound repository quietly: no toast and no error banner, because the user did not ask.
   * A failure — offline, say — is logged and tried again at the next interval.
   * @param root The repository root the fetch was scheduled for; a fetch for one since closed is
   * dropped.
   * @returns Returns a promise that resolves once the fetch and reload are done.
   */
  private async backgroundFetch(root: string): Promise<void> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null || this.infoSignal()?.root !== root) {
      return;
    }
    this.lastFetchAt = Date.now();
    const before: GitBranch | undefined = this.currentBranch();
    let result: MutationResult;
    try {
      result = await provider.fetch();
    } catch (error: unknown) {
      this.log.info('Repository', 'Background fetch failed; will retry', error);
      return;
    }
    if (this.infoSignal()?.root !== root) {
      return;
    }
    if (result.success) {
      this.log.debug('Repository', 'Background fetch done', root);
      await this.refresh();
      if (this.infoSignal()?.root === root) {
        this.announceIncoming(root, before, this.currentBranch());
      }
    } else {
      this.log.info('Repository', 'Background fetch failed; will retry', result.error);
    }
  }

  /**
   * Tells the user what a background fetch brought (#1494): new commits on the current branch's
   * upstream, or that the branch and its upstream have diverged. Nothing when the fetch brought nothing
   * new for the branch. One notice per branch, updated in place by later fetches.
   * @param root The repository root.
   * @param before The current branch before the fetch.
   * @param after The current branch after it.
   */
  private announceIncoming(
    root: string,
    before: GitBranch | undefined,
    after: GitBranch | undefined,
  ): void {
    if (
      before === undefined ||
      after?.upstream === undefined ||
      before.name !== after.name ||
      before.upstream !== after.upstream ||
      after.behind <= before.behind
    ) {
      return;
    }
    const pull: NotificationAction = { label: 'Pull', run: (): void => void this.pull() };
    const key: string = `git:incoming:${root}:${after.name}`;
    const commits: string = `${after.behind} commit${after.behind === 1 ? '' : 's'}`;
    if (after.ahead > 0) {
      this.notifications.notify({
        severity: 'warning',
        title: `${after.name} and ${after.upstream} have diverged`,
        detail: `${after.ahead} ahead, ${after.behind} behind · ${this.repoName()}`,
        actions: [pull],
        key,
        type: CoreNotificationType.GitDiverged,
      });
      return;
    }
    this.notifications.notify({
      severity: 'info',
      title: `${commits} to pull on ${after.upstream}`,
      detail: this.repoName(),
      actions: [pull],
      key,
      type: CoreNotificationType.GitIncoming,
    });
  }

  /**
   * Gets how many commits the history loads at a time (History Page Size).
   * @returns Returns the page size.
   */
  private logPage(): number {
    const size: number = this.settings.get('versionControl.historyPageSize');
    return size > 0 ? size : LOG_PAGE;
  }

  /**
   * Determines whether the plugin serving the bound repository can do something, so a surface offers
   * only what it supports — a stash to a plugin that has stashes, tags to one that has tags (#818).
   * While the answer is not yet known every capability reads as supported: hiding the controls of a
   * repository whose plugin is merely slow to answer would be worse than briefly offering one it
   * refuses, which it does with a message.
   * @param capability The capability.
   * @returns Returns true when it is supported, or not yet known.
   */
  public supports(capability: VersionControlCapability): boolean {
    return this.capabilitiesSignal()?.has(capability) ?? true;
  }

  /**
   * Reads what the plugin serving a repository can do.
   * @param root The repository root.
   * @returns Returns a promise that settles once read.
   */
  private async loadCapabilities(root: string): Promise<void> {
    const described: RepositoryCapabilities | null =
      (await this.sourceControl.client?.describe(root)) ?? null;
    if (described !== null && this.infoSignal()?.root === root) {
      this.capabilitiesSignal.set(new Set<VersionControlCapability>(described.capabilities));
    }
  }

  /**
   * Classifies a change burst by the refresh it needs: anything touching `.git` (a commit, a branch
   * switch, new refs) or an overflow needs the full reload; pure working-tree churn only moves the
   * status, so history, refs, and stashes need not be re-read (or their graph rebuilt) for it.
   * @param root The repository root.
   * @param event The change burst.
   * @returns Returns the refresh kind the burst needs.
   */
  private classifyBurst(root: string, event: DirectoryChangeEvent): 'status' | 'full' {
    if (event.overflow) {
      return 'full';
    }
    const gitDirectory: string = `${root.replaceAll('\\', '/')}/.git`;
    const touchesGit: boolean = event.directories.some((directory: string): boolean => {
      const normalized: string = directory.replaceAll('\\', '/');
      return normalized === gitDirectory || normalized.startsWith(`${gitDirectory}/`);
    });
    return touchesGit ? 'full' : 'status';
  }

  /**
   * Watches the git directory of the linked worktree the bound root is (#1677): its head, index and
   * state live there, outside the root, so a commit made from the command line would otherwise change
   * nothing the root's watch sees. Any change there reads everything again.
   * @param worktrees The repository's worktrees, as just read.
   */
  private watchOwnGitDir(worktrees: readonly VcsWorktree[]): void {
    const root: string | undefined = this.infoSignal()?.root;
    const normal: (path: string) => string = (path: string): string =>
      path.replaceAll('\\', '/').replace(/\/+$/, '');
    const own: string | null =
      root === undefined
        ? null
        : (worktrees.find(
            (worktree: VcsWorktree): boolean =>
              !worktree.main && normal(worktree.path) === normal(root),
          )?.gitDir ?? null);
    if (own === this.watchedGitDir) {
      return;
    }
    this.gitDirWatchDisposer?.();
    this.gitDirWatchDisposer = null;
    this.watchedGitDir = own;
    if (own !== null) {
      this.log.debug('Repository', "Watching the linked worktree's git directory", own);
      this.gitDirWatchDisposer = this.directoryWatch.watch(own, (): void =>
        this.scheduleExternalRefresh('full'),
      );
    }
  }

  /**
   * Sets whether the hosting view is visible. While hidden, external refreshes defer (strongest
   * kind remembered) instead of running: this model is the expensive crawl — status plus refs, the
   * commit log, stashes and the graph rebuild — and it feeds panels nobody can see while the tab is
   * in the background (the lighter WorkspaceGit stays live for Mission Control's branch reads).
   * Reactivation replays the strongest deferred kind through the ordinary debounced path.
   * @param active Whether the hosting view is visible.
   */
  public setActive(active: boolean): void {
    this.active = active;
    if (active && this.deferredExternalKind !== null) {
      const kind: 'status' | 'full' = this.deferredExternalKind;
      this.deferredExternalKind = null;
      this.scheduleExternalRefresh(kind);
    }
  }

  /**
   * Schedules a coalesced refresh in response to external on-disk changes, so a burst of changes (a
   * checkout, a build) refreshes the repository once rather than per file. The window is not extended
   * by further events — continuous churn refreshes at this cadence instead of starving — and the
   * strongest kind the window accumulated wins. While the hosting view is hidden the refresh defers
   * entirely (see {@link setActive}). The application's own git reads never re-enter here: the main
   * process runs them with optional index writes disabled, so a refresh leaves the repository
   * untouched on disk.
   * @param kind The refresh kind the triggering burst needs.
   */
  private scheduleExternalRefresh(kind: 'status' | 'full'): void {
    if (!this.active) {
      this.deferredExternalKind =
        kind === 'full' || this.deferredExternalKind === 'full' ? 'full' : 'status';
      return;
    }
    this.pendingExternalKind =
      kind === 'full' || this.pendingExternalKind === 'full' ? 'full' : 'status';
    if (this.externalRefreshTimer !== null) {
      return;
    }
    this.externalRefreshTimer = setTimeout((): void => {
      this.externalRefreshTimer = null;
      const pending: 'status' | 'full' = this.pendingExternalKind ?? 'status';
      this.pendingExternalKind = null;
      this.log.debug('Repository', `External change refresh (${pending})`, this.infoSignal()?.root);
      void this.runExternalRefresh(pending);
    }, EXTERNAL_REFRESH_DEBOUNCE_MS);
  }

  /**
   * Runs one external refresh at a time: a kind arriving mid-refresh is remembered (strongest wins)
   * and replayed once the running refresh settles, so sustained churn can never pile up concurrent
   * git processes no matter how slow the repository is.
   * @param kind The refresh kind to run.
   * @returns Returns a promise that resolves once the refresh (and any replay) has started settling.
   */
  private async runExternalRefresh(kind: 'status' | 'full'): Promise<void> {
    if (this.externalRefreshRunning) {
      this.externalDirtyKind =
        kind === 'full' || this.externalDirtyKind === 'full' ? 'full' : 'status';
      return;
    }
    this.externalRefreshRunning = true;
    try {
      if (kind === 'full') {
        await this.refresh();
      } else {
        await this.refreshStatus();
      }
    } finally {
      this.externalRefreshRunning = false;
      const dirty: 'status' | 'full' | null = this.externalDirtyKind;
      this.externalDirtyKind = null;
      if (dirty !== null) {
        void this.runExternalRefresh(dirty);
      }
    }
  }

  /**
   * Reloads only the working-tree status (staged and unstaged changes) from the provider — the cheap
   * pass for bursts that touched no `.git` state. A response arriving after the repository was closed
   * or rebound is discarded.
   * @returns Returns a promise that resolves once the status has been reloaded.
   */
  public async refreshStatus(): Promise<void> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return;
    }
    // The operation state is read on the cheap pass as well as the full one, and deliberately.
    // Resolving a conflict means editing a file, which is pure working-tree churn — so if this pass
    // did not look, the last conflict could be settled and the panel would go on saying the merge was
    // stuck on it until something happened to touch `.git`.
    const [status, operation]: [ParsedStatus, GitOperationState] = await Promise.all([
      provider.getStatus(),
      provider.getOperationState(),
    ]);
    if (this.provider !== provider) {
      return;
    }
    this.stagedSignal.set(status.staged);
    this.unstagedSignal.set(status.unstaged);
    this.applyConflicts(status.conflicted, operation);
  }

  /**
   * Releases the repository, freeing its provider and clearing its data.
   * @returns Returns a promise that resolves once the repository has been released.
   */
  public async close(): Promise<void> {
    this.log.info('Repository', 'Closed repository', this.infoSignal()?.root);
    this.stopAutoFetch();
    this.watchDisposer?.();
    this.watchDisposer = null;
    this.gitDirWatchDisposer?.();
    this.gitDirWatchDisposer = null;
    this.watchedGitDir = null;
    if (this.externalRefreshTimer !== null) {
      clearTimeout(this.externalRefreshTimer);
      this.externalRefreshTimer = null;
    }
    this.pendingExternalKind = null;
    this.externalDirtyKind = null;
    const provider: SourceControlProvider | null = this.provider;
    this.provider = null;
    this.infoSignal.set(null);
    this.branchesSignal.set([]);
    this.remotesSignal.set([]);
    this.defaultBranchSignal.set(undefined);
    this.tagsSignal.set([]);
    this.stashesSignal.set([]);
    this.worktreesSignal.set([]);
    this.commitsSignal.set([]);
    this.stagedSignal.set([]);
    this.unstagedSignal.set([]);
    this.applyConflicts([], { kind: null });
    this.commitFilesSignal.set(new Map<string, readonly GitFileChange[]>());
    this.commitMessageSignal.set('');
    this.historyPathSignal.set(null);
    await (provider?.close() ?? Promise.resolve());
  }

  /**
   * Reloads the repository's status, history, refs, and stashes from the provider.
   * @returns Returns a promise that resolves once the data has been reloaded.
   */
  public async refresh(): Promise<void> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return;
    }
    this.loadingSignal.set(true);
    this.log.trace('Repository', 'Refreshing repository data', this.infoSignal()?.root);
    try {
      const [status, commits, refs, stashes, operation, worktrees]: [
        ParsedStatus,
        readonly GitCommit[],
        ParsedRefs,
        readonly GitStash[],
        GitOperationState,
        readonly VcsWorktree[],
      ] = await Promise.all([
        provider.getStatus(),
        provider.getCommits(
          this.historyLimitSignal(),
          this.readsAllBranches(),
          this.historyPathSignal() ?? undefined,
        ),
        provider.getRefs(),
        provider.getStashes(),
        provider.getOperationState(),
        this.supports('worktrees') ? provider.getWorktrees() : Promise.resolve([]),
      ]);
      // Ignore a response that arrived after the repository was closed or rebound.
      if (this.provider !== provider) {
        return;
      }
      this.stagedSignal.set(status.staged);
      this.unstagedSignal.set(status.unstaged);
      this.applyConflicts(status.conflicted, operation);
      this.commitsSignal.set(commits);
      this.branchesSignal.set(refs.branches);
      this.remotesSignal.set(refs.remotes);
      this.defaultBranchSignal.set(refs.defaultBranch);
      this.tagsSignal.set(refs.tags);
      this.stashesSignal.set(stashes);
      this.worktreesSignal.set(worktrees);
      this.watchOwnGitDir(worktrees);
      this.commitFilesSignal.set(new Map<string, readonly GitFileChange[]>());
      this.log.info(
        'Repository',
        `Refreshed (${commits.length} commits, ${status.staged.length} staged, ${status.unstaged.length} unstaged)`,
        this.infoSignal()?.root,
      );
    } finally {
      if (this.provider === provider) {
        this.loadingSignal.set(false);
      }
    }
  }

  /**
   * Shows the history of every branch, or of the checked-out one, and reads it again (#882).
   * @param scope Which branches to show.
   */
  public setHistoryScope(scope: HistoryScope): void {
    if (scope === this.historyScopeSignal()) {
      return;
    }
    this.historyScopeSignal.set(scope);
    writeHistoryScope(scope);
    this.historyLimitSignal.set(this.logPage());
    void this.reloadHistory();
  }

  /**
   * Reads another page of older commits into the history (#882).
   * @returns Returns a promise that settles once they are read.
   */
  public async loadMoreHistory(): Promise<void> {
    if (!this.hasMoreHistory() || this.loadingMoreSignal()) {
      return;
    }
    this.historyLimitSignal.update((limit: number): number => limit + this.logPage());
    this.loadingMoreSignal.set(true);
    try {
      await this.reloadHistory();
    } finally {
      this.loadingMoreSignal.set(false);
    }
  }

  /**
   * Reads the history alone, at the current scope and limit, leaving the rest of the repository as it
   * is: a change of scope or another page needs no new status or refs.
   */
  private async reloadHistory(): Promise<void> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return;
    }
    const path: string | null = this.historyPathSignal();
    const commits: readonly GitCommit[] = await provider.getCommits(
      this.historyLimitSignal(),
      this.readsAllBranches(),
      path ?? undefined,
    );
    // Ignore an answer for a provider or a path the history has since moved on from.
    if (this.provider === provider && this.historyPathSignal() === path) {
      this.commitsSignal.set(commits);
    }
  }

  /**
   * Narrows the history to one file or folder — only the commits that touched it — and reads it
   * (#1044). Needs a plugin with `pathHistory`; the caller checks {@link supports} first.
   * @param path The repository-relative path, with forward slashes.
   * @returns Returns a promise that settles once the history is read.
   */
  public async showHistoryOf(path: string): Promise<void> {
    this.log.info('Repository', 'History narrowed to a path', path);
    this.historyPathSignal.set(path);
    this.historyLimitSignal.set(this.logPage());
    this.selectedNodeSignal.set(null);
    this.selectedFileSignal.set(null);
    await this.reloadHistory();
  }

  /**
   * Widens the history back to the whole repository (#1044).
   * @returns Returns a promise that settles once the history is read.
   */
  public async clearHistoryPath(): Promise<void> {
    if (this.historyPathSignal() === null) {
      return;
    }
    this.historyPathSignal.set(null);
    this.historyLimitSignal.set(this.logPage());
    await this.reloadHistory();
  }

  /**
   * Gets a commit's changed files, reading them first when they are not loaded yet.
   * @param hash The commit's hash.
   * @returns Returns the files, empty when the commit is not in the loaded history.
   */
  public async filesOf(hash: string): Promise<readonly GitFileChange[]> {
    if (!this.commitFilesSignal().has(hash)) {
      await this.loadCommitFiles(hash);
    }
    return this.commitFilesSignal().get(hash) ?? [];
  }

  /**
   * Determines whether the history reads every branch: when asked to, and the plugin can.
   * @returns Returns true to read every branch.
   */
  private readsAllBranches(): boolean {
    return this.historyScopeSignal() === 'all' && this.supports('allBranchHistory');
  }

  /**
   * Finds the commit HEAD points at, among those loaded.
   * @returns Returns its hash, or null when it is not loaded (or there is no repository).
   */
  public headCommit(): string | null {
    const commits: readonly GitCommit[] = this.commitsSignal();
    const head: GitCommit | undefined =
      commits.find((commit: GitCommit): boolean =>
        commit.refs.some((ref: GitRef): boolean => ref.kind === 'head'),
      ) ?? commits.find((commit: GitCommit): boolean => commit.hash === this.currentBranch()?.tip);
    return head?.hash ?? null;
  }

  /**
   * Selects a graph node (a commit hash or {@link WORKING_NODE_ID}), resetting the file selection and
   * lazily loading the commit's files the first time it is selected.
   * @param nodeId The identifier of the node to select.
   */
  public selectNode(nodeId: string): void {
    this.selectedNodeSignal.set(nodeId);
    this.selectedFileSignal.set(null);
    if (nodeId !== WORKING_NODE_ID && !this.commitFilesSignal().has(nodeId)) {
      void this.loadCommitFiles(nodeId);
    }
  }

  /**
   * Selects a file within the selected node, driving the diff surface.
   * @param path The path of the file to select.
   */
  public selectFile(path: string): void {
    this.selectedFileSignal.set(path);
  }

  /**
   * Loads the two sides of a changed file's diff through the provider.
   * @param file The changed file.
   * @returns Returns the diff content (empty when no repository is bound).
   */
  public loadDiff(file: GitFileChange): Promise<FileDiff> {
    return (
      this.provider?.getFileDiff(file) ??
      Promise.resolve({ original: file.original, modified: file.modified })
    );
  }

  /**
   * Sets the draft commit message.
   * @param message The new draft message.
   */
  public setCommitMessage(message: string): void {
    this.commitMessageSignal.set(message);
  }

  /**
   * Discards a single file's uncommitted changes — restoring a tracked file to `HEAD`, deleting an
   * untracked one — then reloads. Destructive; the caller confirms first.
   * @param file The file whose changes are discarded.
   * @returns Returns the outcome.
   */
  public discard(file: GitFileChange): Promise<MutationResult> {
    return this.discardFiles([file]);
  }

  /**
   * Discards several files' uncommitted changes in one command — restoring tracked files to `HEAD`,
   * deleting untracked ones — then reloads once. Destructive; the caller confirms first. Discarding
   * nothing succeeds without touching the provider, so a caller need not guard an empty selection.
   * @param files The files whose changes are discarded.
   * @returns Returns the outcome.
   */
  public discardFiles(files: readonly GitFileChange[]): Promise<MutationResult> {
    if (files.length === 0) {
      return Promise.resolve({ success: true });
    }
    const paths: readonly string[] = files.map((file: GitFileChange): string => file.path);
    this.log.info('Repository', `Discarding ${paths.length} file(s)`, ...paths);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.discard(paths),
    );
  }

  /**
   * Clears the surfaced error from the most recent operation.
   */
  public dismissError(): void {
    this.lastErrorSignal.set(null);
  }

  /**
   * Stages a single changed file, then reloads.
   * @param file The file to stage.
   * @returns Returns the outcome.
   */
  public stage(file: GitFileChange): Promise<MutationResult> {
    this.log.trace('Repository', `Staging '${file.path}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.stage([file.path]),
    );
  }

  /**
   * Stages every change, then reloads.
   * @returns Returns the outcome.
   */
  public stageAll(): Promise<MutationResult> {
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.stage([]),
    );
  }

  /**
   * Marks a conflicted file resolved, which is what staging it means to git (#1321). The file is read
   * first: one that still holds conflict markers is not staged, and its row is told how many are left,
   * unless the user chose Mark Resolved Anyway for a file whose marker-like text is meant.
   * @param file The conflicted file.
   * @param anyway Whether to stage it whatever it still holds.
   * @returns Returns the outcome; a refusal names the file and how many conflicts it holds.
   */
  public async markResolved(file: GitFileChange, anyway: boolean = false): Promise<MutationResult> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return { success: false, error: 'No repository open' };
    }
    if (!anyway) {
      const left: number = countConflicts(await provider.readWorkingFile(file.path));
      if (left > 0) {
        this.conflictsLeftSignal.set(
          new Map<string, number>(this.conflictsLeftSignal()).set(file.path, left),
        );
        const name: string = file.path.slice(file.path.lastIndexOf('/') + 1);
        this.log.info(
          'Repository',
          `Not marking '${file.path}' resolved: ${left} conflict(s) left`,
        );
        return { success: false, error: conflictsLeftMessage(name, left) };
      }
    }
    this.log.trace('Repository', `Marking '${file.path}' resolved${anyway ? ' anyway' : ''}`);
    return this.stage(file);
  }

  /**
   * Settles a conflicted file whole and marks it resolved (#1321): the user's side, the other side, or
   * for a file one side deleted, kept or deleted. The plugin does git's rebase swap.
   * @param file The conflicted file.
   * @param resolution How to settle it.
   * @returns Returns the outcome.
   */
  public resolveConflict(
    file: GitFileChange,
    resolution: VcsConflictResolution,
  ): Promise<MutationResult> {
    this.log.info('Repository', `Settling '${file.path}' with ${resolution}`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.resolveConflict(file.path, resolution),
    );
  }

  /**
   * Unstages a single changed file, then reloads.
   * @param file The file to unstage.
   * @returns Returns the outcome.
   */
  public unstage(file: GitFileChange): Promise<MutationResult> {
    this.log.trace('Repository', `Unstaging '${file.path}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.unstage([file.path]),
    );
  }

  /**
   * Unstages every change, then reloads.
   * @returns Returns the outcome.
   */
  public unstageAll(): Promise<MutationResult> {
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.unstage([]),
    );
  }

  /**
   * Commits the staged changes with the draft message, clearing the draft on success, then reloads.
   * A successful commit raises a toast offering to push it.
   * @returns Returns the outcome.
   */
  public async commit(): Promise<MutationResult> {
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> =>
        provider.commit(this.commitMessageSignal()),
    );
    if (result.success) {
      this.commitMessageSignal.set('');
      this.notifyCommitted();
    }
    return result;
  }

  /**
   * Commits exactly the given files with the draft message: the index is reset, the files are staged
   * (adding any untracked ones), and the result is committed. The draft is cleared on success and a
   * toast offers to push the commit. A failure part-way leaves the index reflecting the attempted
   * selection; the surfaced error explains what failed and a refresh keeps the panel truthful.
   * @param paths The repository-relative paths to commit; must not be empty.
   * @returns Returns the outcome.
   */
  public async commitFiles(paths: readonly string[]): Promise<MutationResult> {
    const result: MutationResult = await this.performCommitFiles(paths);
    if (result.success) {
      this.notifyCommitted();
    }
    return result;
  }

  /**
   * Commits exactly the given files with the draft message, then pushes the current branch. The push
   * only runs when the commit succeeded, and only the push outcome raises a toast — offering to push
   * a commit already being pushed would be noise.
   * @param paths The repository-relative paths to commit; must not be empty.
   * @returns Returns the outcome of the push, or of the commit when it failed.
   */
  public async commitAndPushFiles(paths: readonly string[]): Promise<MutationResult> {
    const committed: MutationResult = await this.performCommitFiles(paths);
    if (!committed.success) {
      return committed;
    }
    return this.push();
  }

  /**
   * Runs the selective commit shared by {@link commitFiles} and {@link commitAndPushFiles}: the
   * index is reset, the files are staged (adding any untracked ones), the result is committed, and
   * the draft is cleared on success.
   * @param paths The repository-relative paths to commit; must not be empty.
   * @returns Returns the outcome.
   */
  private async performCommitFiles(paths: readonly string[]): Promise<MutationResult> {
    if (paths.length === 0) {
      return { success: false, error: 'No files are selected to commit' };
    }
    const result: MutationResult = await this.mutate(
      async (provider: SourceControlProvider): Promise<MutationResult> => {
        const reset: MutationResult = await provider.unstage([]);
        if (!reset.success) {
          return reset;
        }
        const add: MutationResult = await provider.stage(this.withRenameSources(paths));
        if (!add.success) {
          return add;
        }
        return provider.commit(this.commitMessageSignal());
      },
    );
    if (result.success) {
      this.commitMessageSignal.set('');
    }
    return result;
  }

  /**
   * Adds the old path of every renamed file among the given paths (#825). A rename is listed under its
   * new path, but it is two index entries — the new path added and the old one removed — and the
   * selective commit resets the index before staging. Staging the new path alone would commit the
   * file under both names and leave the old one's deletion behind, unstaged.
   * @param paths The repository-relative paths chosen to commit.
   * @returns Returns them with each rename's old path after it, without duplicates.
   */
  private withRenameSources(paths: readonly string[]): readonly string[] {
    const sources: Map<string, string> = new Map<string, string>();
    for (const change of [...this.stagedSignal(), ...this.unstagedSignal()]) {
      if (change.previousPath !== undefined && change.previousPath !== change.path) {
        sources.set(change.path, change.previousPath);
      }
    }
    const result: string[] = [];
    for (const path of paths) {
      for (const entry of [path, sources.get(path)]) {
        if (entry !== undefined && !result.includes(entry)) {
          result.push(entry);
        }
      }
    }
    return result;
  }

  /**
   * Stashes the working-tree changes, then reloads.
   * @returns Returns the outcome.
   */
  public stash(): Promise<MutationResult> {
    this.log.info('Repository', 'Stashing working-tree changes', this.infoSignal()?.root);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.stash(),
    );
  }

  /**
   * Checks out an existing branch, then reloads and selects the working tree.
   * @param branch The branch name.
   * @returns Returns the outcome.
   */
  public async checkout(branch: string): Promise<MutationResult> {
    this.log.info('Repository', `Checking out branch '${branch}'`, this.infoSignal()?.root);
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> => provider.checkout(branch),
    );
    if (result.success) {
      this.selectNode(WORKING_NODE_ID);
    }
    return result;
  }

  /**
   * Fetches a pull request's head into a local branch and checks it out.
   *
   * Fetching the forge's own head ref rather than checking out a branch name is what makes this work
   * for a pull request opened from a fork: the contributor's branch exists in their repository, not
   * in this one, so there is no branch of that name here to check out — but the forge publishes the
   * head under a ref on this remote either way.
   *
   * @param remote The remote the pull request's head is published on.
   * @param sourceRef The ref carrying the head (GitHub publishes `refs/pull/N/head`).
   * @param localBranch The local branch to create or update.
   * @returns Returns the outcome.
   */
  public async checkoutRef(
    remote: string,
    sourceRef: string,
    localBranch: string,
  ): Promise<MutationResult> {
    this.log.info('Repository', `Checking out '${sourceRef}' as '${localBranch}'`);
    const fetched: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> =>
        provider.fetchRef(remote, sourceRef, localBranch),
    );
    if (!fetched.success) {
      return fetched;
    }
    return this.checkout(localBranch);
  }

  /**
   * Restores a stash onto the working tree, keeping it on the stack, then reloads and selects the
   * working tree so the restored changes are what the user is looking at.
   * @param index The stack index of the stash (0 is the most recent).
   * @returns Returns the outcome.
   */
  public applyStash(index: number): Promise<MutationResult> {
    return this.restoreStash((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.applyStash(index),
    );
  }

  /**
   * Restores a stash onto the working tree and drops it from the stack, then reloads and selects the
   * working tree.
   * @param index The stack index of the stash (0 is the most recent).
   * @returns Returns the outcome.
   */
  public popStash(index: number): Promise<MutationResult> {
    return this.restoreStash((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.popStash(index),
    );
  }

  /**
   * Deletes a stash without restoring it, then reloads. Destructive; the caller confirms first.
   * @param index The stack index of the stash (0 is the most recent).
   * @returns Returns the outcome.
   */
  public dropStash(index: number): Promise<MutationResult> {
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.dropStash(index),
    );
  }

  /**
   * Runs a stash restore, selecting the working tree on success: the point of restoring a stash is to
   * work on what it brought back, so the panel follows the changes rather than leaving the user on
   * whatever commit they had selected.
   * @param restore The restore operation to run.
   * @returns Returns the outcome.
   */
  private async restoreStash(
    restore: (provider: SourceControlProvider) => Promise<MutationResult>,
  ): Promise<MutationResult> {
    const result: MutationResult = await this.mutate(restore);
    if (result.success) {
      this.selectNode(WORKING_NODE_ID);
    }
    return result;
  }

  /**
   * Adds a worktree (#1677), then reloads.
   * @param worktree Its directory, its branch, whether to make the branch and from what, and the folder
   * to keep out of version control first.
   * @returns Returns the outcome.
   */
  public addWorktree(worktree: VcsParams<'addWorktree'>): Promise<MutationResult> {
    this.log.info('Repository', `Adding worktree at '${worktree.path}' on '${worktree.branch}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.addWorktree(worktree),
    );
  }

  /**
   * Removes a worktree and its directory (#1677), then reloads.
   * @param path Its directory.
   * @param force Whether to remove it whatever changes it holds.
   * @returns Returns the outcome.
   */
  public removeWorktree(path: string, force: boolean = false): Promise<MutationResult> {
    this.log.info('Repository', `Removing worktree at '${path}' (force: ${force})`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.removeWorktree(path, force),
    );
  }

  /**
   * Forgets the worktrees whose directories are gone (#1677), then reloads.
   * @returns Returns the outcome.
   */
  public pruneWorktrees(): Promise<MutationResult> {
    this.log.info('Repository', 'Pruning missing worktrees');
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.pruneWorktrees(),
    );
  }

  /**
   * Creates a branch at the current head, optionally checking it out, then reloads.
   * @param name The new branch name.
   * @param checkout Whether to check the new branch out; when false the current branch stays checked
   * out and only the branch list changes.
   * @returns Returns the outcome.
   */
  public createBranch(name: string, checkout: boolean = true): Promise<MutationResult> {
    this.log.info('Repository', `Creating branch '${name}' (checkout: ${checkout})`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.createBranch(name, checkout),
    );
  }

  /**
   * Fetches all remotes, then reloads so ahead/behind and remote refs update. The outcome raises a
   * toast.
   * @returns Returns the outcome.
   */
  public async fetch(): Promise<MutationResult> {
    this.log.info('Repository', 'Fetching all remotes', this.infoSignal()?.root);
    this.lastFetchAt = Date.now();
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> => provider.fetch(),
    );
    this.notifyNetworkOutcome('fetch', result);
    return result;
  }

  /**
   * Pulls the current branch from its upstream, then reloads. The outcome raises a toast.
   * @returns Returns the outcome.
   */
  public async pull(): Promise<MutationResult> {
    const result: MutationResult = await this.runPull();
    this.notifyNetworkOutcome('pull', result);
    return result;
  }

  /**
   * Pushes the current branch, then reloads. A branch with no upstream is pushed with its upstream
   * set to the first configured remote (defaulting to `origin`), so a freshly-created branch publishes
   * without a separate step. The outcome raises a toast.
   * @returns Returns the outcome.
   */
  public async push(): Promise<MutationResult> {
    const result: MutationResult = await this.runPush();
    this.notifyNetworkOutcome('push', result);
    return result;
  }

  /**
   * Pulls and then pushes the current branch, so a branch that has moved on both sides is squared up
   * in one command rather than two.
   *
   * The pull comes first because the push would be refused otherwise: a branch behind its upstream is
   * exactly what a non-fast-forward rejection is. A pull that fails stops the sync there — pushing on
   * top of a failed merge would publish a half-finished state — and its failure is reported as the
   * sync's, since the sync is what the user asked for.
   *
   * @returns Returns the outcome: the pull's failure when there was one, otherwise the push's.
   */
  public async sync(): Promise<MutationResult> {
    this.log.info('Repository', `Syncing '${this.currentBranch()?.name ?? 'HEAD'}'`);
    const pulled: MutationResult = await this.runPull();
    if (!pulled.success) {
      this.notifyNetworkOutcome('sync', pulled);
      return pulled;
    }
    const pushed: MutationResult = await this.runPush();
    this.notifyNetworkOutcome('sync', pushed);
    return pushed;
  }

  /**
   * Pushes a named branch, then reloads. The outcome raises a toast.
   * @param branch The branch to push.
   * @returns Returns the outcome.
   */
  public async pushBranch(branch: GitBranch): Promise<MutationResult> {
    const result: MutationResult = await this.runPush(branch);
    this.notifyNetworkOutcome('push', result, branch.name);
    return result;
  }

  /**
   * Brings a named branch up to date with its upstream, then reloads. The outcome raises a toast.
   * @param branch The branch to update.
   * @returns Returns the outcome.
   */
  public async pullBranch(branch: GitBranch): Promise<MutationResult> {
    const result: MutationResult = await this.runPull(branch);
    this.notifyNetworkOutcome('pull', result, branch.name);
    return result;
  }

  /**
   * Brings a named branch up to date and then publishes it, then reloads. The outcome raises a toast.
   * @param branch The branch to sync.
   * @returns Returns the outcome.
   */
  public async syncBranch(branch: GitBranch): Promise<MutationResult> {
    this.log.info('Repository', `Syncing '${branch.name}'`);
    const pulled: MutationResult = await this.runPull(branch);
    if (!pulled.success) {
      this.notifyNetworkOutcome('sync', pulled, branch.name);
      return pulled;
    }
    const pushed: MutationResult = await this.runPush(branch);
    this.notifyNetworkOutcome('sync', pushed, branch.name);
    return pushed;
  }

  /**
   * Pulls without reporting the outcome, so a caller doing more than one thing can report once rather
   * than once per step.
   *
   * The checked-out branch is pulled, which merges. Any other branch is fast-forwarded from its
   * upstream instead, because that is the only honest reading of "pull" for a branch you are not on:
   * a merge needs a working tree, and git will not give one to a branch that does not have it. A
   * branch that has diverged cannot be fast-forwarded, and git says so rather than inventing a merge.
   *
   * @param branch The branch to update, or undefined for the checked-out one.
   * @returns Returns the outcome.
   */
  private runPull(branch?: GitBranch): Promise<MutationResult> {
    const target: GitBranch | undefined = branch ?? this.currentBranch();
    if (target === undefined || target.current) {
      this.log.info('Repository', `Pulling '${target?.name ?? 'HEAD'}'`);
      return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
        provider.pull(),
      );
    }
    const upstream: { readonly remote: string; readonly branch: string } | null =
      this.splitUpstream(target.upstream);
    if (upstream === null) {
      return Promise.resolve({ success: false, error: `'${target.name}' has no upstream.` });
    }
    this.log.info(
      'Repository',
      `Fast-forwarding '${target.name}' from '${upstream.remote}/${upstream.branch}'`,
    );
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.fetchRef(upstream.remote, upstream.branch, target.name),
    );
  }

  /**
   * Pushes without reporting the outcome, claiming the upstream when the branch has none so a
   * freshly-created branch publishes without a separate step.
   * @param branch The branch to push, or undefined for the checked-out one.
   * @returns Returns the outcome.
   */
  private runPush(branch?: GitBranch): Promise<MutationResult> {
    const target: GitBranch | undefined = branch ?? this.currentBranch();
    const root: string | undefined = this.infoSignal()?.root;
    const startedAt: number = Date.now();
    return this.pushing(target, root, startedAt);
  }

  /**
   * Pushes, then records a push that went through, for what follows a push (#1495: the CI watch).
   * @param target The branch pushed, or undefined for a detached head.
   * @param root The repository root.
   * @param startedAt When the push began.
   * @returns Returns the outcome.
   */
  private async pushing(
    target: GitBranch | undefined,
    root: string | undefined,
    startedAt: number,
  ): Promise<MutationResult> {
    const result: MutationResult = await this.pushNow(target);
    if (result.success && target !== undefined && root !== undefined) {
      this.pushedSignal.set({ root, branch: target.name, startedAt });
    }
    return result;
  }

  /**
   * Pushes without reporting the outcome (see {@link runPush}).
   * @param target The branch to push, or undefined for a detached head.
   * @returns Returns the outcome.
   */
  private pushNow(target: GitBranch | undefined): Promise<MutationResult> {
    if (target === undefined) {
      // Detached, with no branch to name. The bare push is the only thing left to mean.
      this.log.info('Repository', 'Pushing HEAD', this.infoSignal()?.root);
      return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
        provider.push(),
      );
    }
    const upstream: { readonly remote: string; readonly branch: string } | null =
      this.splitUpstream(target.upstream);
    if (upstream === null) {
      this.log.warn(
        'Repository',
        `Branch '${target.name}' has no upstream; setting to '${this.defaultRemote()}'`,
      );
    }
    const push: PushTarget = {
      remote: upstream?.remote ?? this.defaultRemote(),
      branch: target.name,
      setUpstream: upstream === null,
    };
    if (upstream === null && this.settings.get('versionControl.setUpstreamOnPush') === 'ask') {
      return this.pushAfterAsking(push);
    }
    this.log.info('Repository', `Pushing '${target.name}'`, this.infoSignal()?.root);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.push(push),
    );
  }

  /**
   * Pushes a branch with no upstream after asking whether to set one (Set Upstream Automatically on
   * Push is Ask). Cancelling pushes nothing and reports as cancelled, which raises no toast.
   * @param push The push, as it would run with its upstream set.
   * @returns Returns the outcome.
   */
  private async pushAfterAsking(push: PushTarget): Promise<MutationResult> {
    const choice: UpstreamChoice = await this.upstreamConfirmation.ask({
      branch: push.branch,
      remote: push.remote,
    });
    if (choice === 'cancel') {
      this.log.info('Repository', `Push of '${push.branch}' cancelled`);
      return { success: false, code: 'cancelled' };
    }
    const chosen: PushTarget = { ...push, setUpstream: choice === 'set' };
    this.log.info('Repository', `Pushing '${push.branch}'`, chosen.setUpstream);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.push(chosen),
    );
  }

  /**
   * Splits an upstream ref into its remote and branch.
   *
   * Matched against the configured remotes rather than cut at the first slash: both remote names and
   * branch names may contain slashes, so `origin/feature/thing` and a remote literally named
   * `origin/feature` are told apart only by knowing which remotes exist. The longest match wins, for
   * the same reason.
   *
   * When no configured remote matches, the first slash is used after all. A branch that says it has
   * an upstream has one, whatever the remote list currently looks like, and reporting none would send
   * the push off to claim an upstream the branch already had — repointing it silently, which is the
   * one outcome worth going out of the way to avoid.
   *
   * @param upstream The upstream ref, or undefined when the branch has none.
   * @returns Returns the remote and branch, or null when there is no upstream to split.
   */
  private splitUpstream(
    upstream: string | undefined,
  ): { readonly remote: string; readonly branch: string } | null {
    if (upstream === undefined || upstream.length === 0) {
      return null;
    }
    const matches: readonly GitRemote[] = this.remotesSignal()
      .filter((remote: GitRemote): boolean => upstream.startsWith(`${remote.name}/`))
      .sort((left: GitRemote, right: GitRemote): number => right.name.length - left.name.length);
    const remote: GitRemote | undefined = matches[0];
    if (remote !== undefined) {
      return { remote: remote.name, branch: upstream.slice(remote.name.length + 1) };
    }
    const slash: number = upstream.indexOf('/');
    return slash <= 0 || slash === upstream.length - 1
      ? null
      : { remote: upstream.slice(0, slash), branch: upstream.slice(slash + 1) };
  }

  /**
   * Deletes a local branch, then reloads. Destructive; the caller confirms first.
   *
   * An unforced delete git refuses because the branch still holds commits of its own comes back coded
   * rather than merely failed, so the caller can offer to force it. That is a different conversation
   * from any other failure, and the only one with a way past.
   *
   * @param name The branch name.
   * @param force Whether to delete a branch whose commits are not merged anywhere.
   * @returns Returns the outcome.
   */
  public deleteBranch(name: string, force: boolean = false): Promise<MutationResult> {
    this.log.info('Repository', `Deleting branch '${name}'${force ? ' (forced)' : ''}`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.deleteBranch(name, force),
    );
  }

  /**
   * Deletes merged branches in one go (#887), with their copies on the remote when asked, then reloads
   * once and raises one toast for the lot.
   *
   * Each local delete is forced. Every branch here was found merged by Studio (its tip in the default
   * branch, or exactly the commit a merged pull request took), which is a stronger test than git's
   * unforced delete makes: that one asks about the checked-out branch and the upstream, so it refuses a
   * branch merged by squash, or one whose upstream is gone.
   *
   * A branch's remote copy goes first, as a tag's does ({@link deleteTagEverywhere}): when the remote
   * refuses — including because someone pushed to the branch since it was found merged, which the
   * expected commit catches — the local branch is left as it was, so nothing is half-done and the retry
   * is obvious. And before the remote is touched, the local delete is checked against the branches as
   * they are now: one checked out here or in another worktree since the dialog opened is skipped and
   * reported, rather than left deleted on the remote and refused locally.
   * @param branches The merged branches to delete.
   * @param includeRemotes Whether to delete their copies on the remote too.
   * @returns Returns what was deleted, and what was not and why.
   */
  public async deleteMergedBranches(
    branches: readonly MergedBranch[],
    includeRemotes: boolean,
  ): Promise<MergedBranchesDeletion> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return { deleted: [], deletedOnRemote: [], failed: [] };
    }
    this.log.info(
      'Repository',
      `Deleting ${branches.length} merged branches${includeRemotes ? ' and their remote copies' : ''}`,
    );
    const deleted: string[] = [];
    const deletedOnRemote: string[] = [];
    const failed: MergedBranchFailure[] = [];
    // One at a time: each is a git process against the same repository, and a remote may rate-limit.
    for (const branch of branches) {
      const blocker: string | undefined = this.localDeleteBlocker(branch.name);
      if (blocker !== undefined) {
        failed.push({ name: branch.name, error: blocker });
        continue;
      }
      const remote: MergedRemoteBranch | undefined = includeRemotes
        ? branch.remoteBranch
        : undefined;
      if (remote !== undefined) {
        const remoteResult: MutationResult = await provider.deleteRemoteBranch(
          remote.remote,
          remote.name,
          remote.expected,
        );
        if (!remoteResult.success) {
          failed.push({ name: branch.name, error: remoteResult.error ?? FAILED_OPERATION });
          continue;
        }
        deletedOnRemote.push(`${remote.remote}/${remote.name}`);
      }
      const localResult: MutationResult = await provider.deleteBranch(branch.name, true);
      if (localResult.success) {
        deleted.push(branch.name);
      } else {
        failed.push({ name: branch.name, error: localResult.error ?? FAILED_OPERATION });
      }
    }
    const outcome: MergedBranchesDeletion = { deleted, deletedOnRemote, failed };
    this.lastErrorSignal.set(failed[0]?.error ?? null);
    this.notifyMergedBranchesDeleted(outcome);
    await this.refresh();
    return outcome;
  }

  /**
   * Says why git would refuse to delete a local branch as the branches stand now, or nothing when it
   * would not: a branch checked out here, or in another worktree, cannot be deleted (#887).
   * @param name The branch.
   * @returns Returns the reason, or undefined when the delete can go ahead.
   */
  private localDeleteBlocker(name: string): string | undefined {
    const branch: GitBranch | undefined = this.branchesSignal().find(
      (candidate: GitBranch): boolean => candidate.name === name,
    );
    if (branch?.current === true) {
      return $localize`:Why a merged branch was not deleted; it is checked out:It is checked out.`;
    }
    if (branch?.otherWorktree !== undefined) {
      return $localize`:Why a merged branch was not deleted; another worktree has it checked out:It is checked out in ${branch.otherWorktree}:path:.`;
    }
    return undefined;
  }

  /**
   * Raises the toast for Delete Merged Branches: a transient one naming what went, or a sticky error
   * naming each branch left standing and why.
   * @param outcome What was deleted, and what was not.
   */
  private notifyMergedBranchesDeleted(outcome: MergedBranchesDeletion): void {
    if (outcome.failed.length > 0) {
      this.notifications.notify({
        severity: 'error',
        title: $localize`:Toast title when some merged branches could not be deleted:Some merged branches were not deleted`,
        detail: outcome.failed
          .map((failure: MergedBranchFailure): string => `${failure.name}: ${failure.error}`)
          .join('\n'),
        key: this.notificationKey('delete-merged-branches'),
      });
      return;
    }
    if (outcome.deleted.length === 0) {
      return;
    }
    const names: string = outcome.deleted.join(', ');
    this.notifications.notify({
      severity: 'success',
      title:
        outcome.deletedOnRemote.length > 0
          ? $localize`:Toast title after merged branches were deleted locally and on the remote:Deleted merged branches here and on the remote`
          : $localize`:Toast title after merged branches were deleted locally:Deleted merged branches`,
      detail: names,
      key: this.notificationKey('delete-merged-branches'),
    });
  }

  /**
   * Renames a local branch, then reloads.
   * @param from The current branch name.
   * @param to The new branch name.
   * @returns Returns the outcome.
   */
  public renameBranch(from: string, to: string): Promise<MutationResult> {
    this.log.info('Repository', `Renaming branch '${from}' to '${to}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.renameBranch(from, to),
    );
  }

  /**
   * Points a local branch's upstream at a remote-tracking branch, then reloads so the row's
   * ahead/behind counts reflect what it now tracks.
   * @param branch The local branch.
   * @param upstream The remote-tracking branch to track.
   * @returns Returns the outcome.
   */
  public setUpstream(branch: string, upstream: string): Promise<MutationResult> {
    this.log.info('Repository', `Setting the upstream of '${branch}' to '${upstream}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.setUpstream(branch, upstream),
    );
  }

  /**
   * Clears a local branch's upstream, then reloads.
   * @param branch The local branch.
   * @returns Returns the outcome.
   */
  public clearUpstream(branch: string): Promise<MutationResult> {
    this.log.info('Repository', `Clearing the upstream of '${branch}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.setUpstream(branch, null),
    );
  }

  /**
   * Merges a branch into the checked-out one, then reloads.
   * @param branch The branch to merge in.
   * @param mode How the merge records its result.
   * @returns Returns the outcome, coded {@link SourceControlCode.Conflicted} when it stopped on
   * conflicts.
   */
  public merge(branch: string, mode: GitMergeMode = 'default'): Promise<MutationResult> {
    this.log.info('Repository', `Merging '${branch}' (${mode})`);
    return this.integrate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.merge(branch, mode),
    );
  }

  /**
   * Replays the checked-out branch onto another, then reloads. Rewrites history; the caller confirms
   * first.
   * @param onto The branch to replay onto.
   * @returns Returns the outcome, coded {@link SourceControlCode.Conflicted} when it stopped on
   * conflicts.
   */
  public rebase(onto: string): Promise<MutationResult> {
    this.log.info('Repository', `Rebasing onto '${onto}'`);
    return this.integrate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.rebase(onto),
    );
  }

  /**
   * Carries on the operation in flight, then reloads.
   * @returns Returns the outcome.
   */
  public continueOperation(): Promise<MutationResult> {
    this.log.info('Repository', `Continuing ${this.operationSignal().kind ?? 'nothing'}`);
    return this.integrate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.continueOperation(),
    );
  }

  /**
   * Skips the commit the operation in flight is stuck on, then reloads.
   * @returns Returns the outcome.
   */
  public skipOperation(): Promise<MutationResult> {
    this.log.warn('Repository', `Skipping a commit of ${this.operationSignal().kind ?? 'nothing'}`);
    return this.integrate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.skipOperation(),
    );
  }

  /**
   * Abandons the operation in flight, then reloads.
   * @returns Returns the outcome.
   */
  public abortOperation(): Promise<MutationResult> {
    this.log.info('Repository', `Aborting ${this.operationSignal().kind ?? 'nothing'}`);
    return this.integrate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.abortOperation(),
    );
  }

  /**
   * Runs a merge, rebase, or one of the commands that finishes one, and reloads — whatever the
   * outcome.
   *
   * Two things separate this from {@link Repository.mutate}. It reloads on failure as well as
   * success, because an operation that stopped part-way has still changed the working tree, and a
   * panel showing the state before it ran would be showing a repository that no longer exists. And a
   * stop on conflicts is not reported as an error: git did what it was asked as far as it could and
   * is waiting to be told how to finish, which the panel says for itself. Every other failure still
   * reaches the error surface.
   *
   * @param op Invokes the desired provider operation.
   * @returns Returns the outcome.
   */
  private async integrate(
    op: (provider: SourceControlProvider) => Promise<MutationResult>,
  ): Promise<MutationResult> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return { success: false, error: 'No repository open' };
    }
    const result: MutationResult = await op(provider);
    const conflicted: boolean = result.code === SourceControlCode.Conflicted;
    if (result.success || conflicted) {
      this.lastErrorSignal.set(null);
    } else {
      this.lastErrorSignal.set(result.error ?? 'The operation failed.');
      this.log.error('Repository', 'Operation failed', result.error ?? 'The operation failed.');
    }
    await this.refresh();
    return result;
  }

  /**
   * Fetches one remote, then reloads. The outcome raises a toast.
   * @param remote The remote to fetch.
   * @returns Returns the outcome.
   */
  public async fetchRemote(remote: string): Promise<MutationResult> {
    this.log.info('Repository', `Fetching remote '${remote}'`);
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> => provider.fetchRemote(remote),
    );
    this.notifyNetworkOutcome('fetch-remote', result, remote);
    return result;
  }

  /**
   * Prunes one remote's tracking branches that no longer exist on it, then reloads. The outcome
   * raises a toast.
   * @param remote The remote to prune.
   * @returns Returns the outcome.
   */
  public async pruneRemote(remote: string): Promise<MutationResult> {
    this.log.info('Repository', `Pruning remote '${remote}'`);
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> => provider.pruneRemote(remote),
    );
    this.notifyNetworkOutcome('prune-remote', result, remote);
    return result;
  }

  /**
   * Adds a remote, then reloads so the Remote section shows it.
   * @param name The remote name.
   * @param url The remote URL.
   * @returns Returns the outcome.
   */
  public addRemote(name: string, url: string): Promise<MutationResult> {
    this.log.info('Repository', `Adding remote '${name}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.addRemote(name, url),
    );
  }

  /**
   * Removes a remote, then reloads. Destructive; the caller confirms first.
   * @param name The remote name.
   * @returns Returns the outcome.
   */
  public removeRemote(name: string): Promise<MutationResult> {
    this.log.info('Repository', `Removing remote '${name}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.removeRemote(name),
    );
  }

  /**
   * Checks out a remote-tracking branch as a local branch that tracks it, then reloads.
   *
   * A local branch of that name already existing is not a failure to report — it is the branch the
   * user was asking for. It is checked out instead, which is what they meant and what git would have
   * refused to do under `-b`.
   *
   * @param remoteBranch The remote-tracking branch, as `origin/main`.
   * @param localBranch The local branch to create or check out.
   * @returns Returns the outcome.
   */
  public checkoutTracking(remoteBranch: string, localBranch: string): Promise<MutationResult> {
    const existing: boolean = this.branchesSignal().some(
      (branch: GitBranch): boolean => branch.name === localBranch,
    );
    if (existing) {
      this.log.info(
        'Repository',
        `'${localBranch}' already exists locally; checking it out rather than creating it`,
      );
      return this.checkout(localBranch);
    }
    this.log.info('Repository', `Checking out '${localBranch}' tracking '${remoteBranch}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.checkoutTracking(remoteBranch, localBranch),
    );
  }

  /**
   * Creates a tag at a commit, then reloads so the Tags section shows it.
   * @param name The tag name.
   * @param commit The commit to tag; defaults to the current head.
   * @param message The annotation message, or undefined for a lightweight tag. An annotated tag is
   * what a release wants — it is an object in its own right, carrying its author, date and message.
   * @returns Returns the outcome.
   */
  public createTag(
    name: string,
    commit: string = 'HEAD',
    message?: string,
  ): Promise<MutationResult> {
    this.log.info(
      'Repository',
      `Creating ${message === undefined ? 'lightweight' : 'annotated'} tag '${name}' at ${commit}`,
    );
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.createTag(name, commit, message),
    );
  }

  /**
   * Deletes a local tag, then reloads. Destructive; the caller confirms first. Deleting a tag that
   * has been pushed does not delete it on the remote, so this is local-only.
   * @param name The tag name.
   * @returns Returns the outcome.
   */
  public deleteTag(name: string): Promise<MutationResult> {
    this.log.info('Repository', `Deleting tag '${name}'`);
    return this.mutate((provider: SourceControlProvider): Promise<MutationResult> =>
      provider.deleteTag(name),
    );
  }

  /**
   * Deletes a tag on a remote and then locally, so the tag is gone everywhere rather than in one
   * place and not the other.
   *
   * The remote goes first deliberately. A remote delete is the step that can fail — the network, the
   * credential, a protected ref — and doing it first means a failure leaves the local tag exactly
   * where it was, with nothing lost and the retry obvious. The other order would delete the tag from
   * under the user, leave it standing on the remote, and show a panel that disagrees with the forge.
   *
   * @param name The tag name.
   * @param remote The remote to delete on; defaults to the first configured remote.
   * @returns Returns the outcome — the remote failure when there was one, otherwise the local delete.
   */
  public async deleteTagEverywhere(name: string, remote?: string): Promise<MutationResult> {
    const target: string = remote ?? this.defaultRemote();
    this.log.info('Repository', `Deleting tag '${name}' on '${target}' and locally`);
    const remoteResult: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> =>
        provider.deleteRemoteTag(target, name),
    );
    this.notifyNetworkOutcome('delete-remote-tag', remoteResult, `tag ${name} on ${target}`);
    if (!remoteResult.success) {
      return remoteResult;
    }
    return this.deleteTag(name);
  }

  /**
   * Pushes one tag to a remote. The outcome raises a toast — a tag push can fail on authentication
   * as readily as any other network operation, and must not do so silently.
   * @param name The tag name.
   * @param remote The remote to push to; defaults to the first configured remote.
   * @returns Returns the outcome.
   */
  public async pushTag(name: string, remote?: string): Promise<MutationResult> {
    const target: string = remote ?? this.defaultRemote();
    this.log.info('Repository', `Pushing tag '${name}' to '${target}'`);
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> => provider.pushTag(target, name),
    );
    this.notifyNetworkOutcome('push-tags', result, `tag ${name}`);
    return result;
  }

  /**
   * Pushes every local tag to a remote. The outcome raises a toast.
   * @param remote The remote to push to; defaults to the first configured remote.
   * @returns Returns the outcome.
   */
  public async pushAllTags(remote?: string): Promise<MutationResult> {
    const target: string = remote ?? this.defaultRemote();
    this.log.info('Repository', `Pushing all tags to '${target}'`);
    const result: MutationResult = await this.mutate(
      (provider: SourceControlProvider): Promise<MutationResult> => provider.pushAllTags(target),
    );
    this.notifyNetworkOutcome('push-tags', result, 'all tags');
    return result;
  }

  /**
   * Gets the remote to act on when the caller names none: the Default Remote setting when the
   * repository has a remote of that name, else the first configured one, else the setting's name for
   * a repository with no remotes at all — where the push will fail and say so, which is a better
   * answer than refusing locally for a repository that may well have just been given one.
   * @returns Returns the remote name.
   */
  private defaultRemote(): string {
    const preferred: string = this.settings.get('versionControl.defaultRemote').trim() || 'origin';
    const remotes: readonly { readonly name: string }[] = this.remotesSignal();
    if (remotes.some((remote: { readonly name: string }): boolean => remote.name === preferred)) {
      return preferred;
    }
    return remotes[0]?.name ?? preferred;
  }

  /**
   * Applies what a status read says is conflicted, and the operation in flight, keeping the tally of
   * files seen conflicted for the progress line. A new operation, or a rebase moving to its next
   * commit, starts the tally again: those are new conflicts, not more of the same ones.
   * @param conflicted The conflicted files.
   * @param operation The operation in flight.
   */
  private applyConflicts(conflicted: readonly GitFileChange[], operation: GitOperationState): void {
    const episode: string =
      operation.kind === null ? '' : `${operation.kind}:${operation.step ?? ''}`;
    const paths: ReadonlySet<string> = new Set<string>(
      conflicted.map((file: GitFileChange): string => file.path),
    );
    if (episode !== this.conflictEpisode) {
      this.conflictEpisode = episode;
      this.conflictSeenSignal.set(episode === '' ? new Set<string>() : paths);
    } else if ([...paths].some((path: string): boolean => !this.conflictSeenSignal().has(path))) {
      this.conflictSeenSignal.set(new Set<string>([...this.conflictSeenSignal(), ...paths]));
    }
    const left: ReadonlyMap<string, number> = this.conflictsLeftSignal();
    if ([...left.keys()].some((path: string): boolean => !paths.has(path))) {
      this.conflictsLeftSignal.set(
        new Map<string, number>(
          [...left].filter(([path]: [string, number]): boolean => paths.has(path)),
        ),
      );
    }
    this.conflictedSignal.set(conflicted);
    this.operationSignal.set(operation);
  }

  /**
   * Runs a mutating operation against the provider and reloads the repository on success.
   * @param op Invokes the desired provider mutation.
   * @returns Returns the outcome (a failure when no repository is bound).
   */
  private async mutate(
    op: (provider: SourceControlProvider) => Promise<MutationResult>,
  ): Promise<MutationResult> {
    const provider: SourceControlProvider | null = this.provider;
    if (provider === null) {
      return { success: false, error: 'No repository open' };
    }
    const result: MutationResult = await op(provider);
    this.lastErrorSignal.set(result.success ? null : (result.error ?? 'The operation failed.'));
    if (result.success) {
      await this.refresh();
    } else {
      this.log.error('Repository', 'Mutation failed', result.error ?? 'The operation failed.');
    }
    return result;
  }

  /**
   * Raises a toast for a network operation's outcome. Success and failure share a coalescing key, so
   * a retried operation's fresh outcome replaces the stale toast instead of stacking beside it.
   * @param operation The finished operation.
   * @param result The operation's outcome.
   */
  private notifyNetworkOutcome(
    operation: NetworkOperation,
    result: MutationResult,
    subject?: string,
  ): void {
    // A push the user cancelled at the upstream question is no news.
    if (result.code === 'cancelled') {
      return;
    }
    if (result.success) {
      this.notifyNetworkSuccess(operation, subject);
    } else {
      this.notifyNetworkFailure(operation, result);
    }
  }

  /**
   * Raises the transient toast reporting a successful network operation.
   * @param operation The finished operation.
   * @param subject What was pushed, for an operation whose object varies from call to call — one
   * named tag or all of them. The branch-shaped operations name the branch themselves.
   */
  private notifyNetworkSuccess(operation: NetworkOperation, subject?: string): void {
    // The branch-shaped operations can name a branch other than the checked-out one, so a supplied
    // subject wins: a toast reading "Pushed main" for a push of `develop` would be a lie.
    const branch: string = subject ?? this.currentBranch()?.name ?? 'HEAD';
    const titles: Readonly<Record<NetworkOperation, string>> = {
      fetch: 'Fetched all remotes',
      'fetch-remote': `Fetched ${subject ?? 'the remote'}`,
      'prune-remote': `Pruned ${subject ?? 'the remote'}`,
      pull: `Pulled ${branch}`,
      push: `Pushed ${branch}`,
      sync: `Synced ${branch}`,
      'push-tags': `Pushed ${subject ?? 'tags'}`,
      'delete-remote-tag': `Deleted ${subject ?? 'the tag'}`,
    };
    this.notifications.notify({
      // Fetching and pruning report rather than celebrate: neither changes anything the user wrote.
      severity: operation.startsWith('fetch') || operation === 'prune-remote' ? 'info' : 'success',
      title: titles[operation],
      detail: this.repoName(),
      key: this.notificationKey(operation),
    });
  }

  /**
   * Raises the sticky error toast reporting a failed network operation, so an auth or conflict
   * failure never vanishes silently — whichever surface the operation was started from.
   * An SSH failure the plugin coded (#1255) is worded here, in the user's language, with the commands
   * that fix it and git's own output under Show Details.
   * @param operation The failed operation.
   * @param result The failed outcome.
   */
  private notifyNetworkFailure(operation: NetworkOperation, result: MutationResult): void {
    const label: string = NETWORK_OPERATION_LABELS[operation];
    const repo: string = this.repoName();
    const ssh: SshFailureNotice | null = sshFailureNotice(
      result.code,
      result.sshHost,
      window.host?.platform,
    );
    this.notifications.notify({
      severity: 'error',
      title: repo === '' ? `${label} failed` : `${label} failed — ${repo}`,
      detail: ssh?.detail ?? result.error,
      ...(ssh === null ? {} : { commands: ssh.commands, output: result.output ?? result.error }),
      key: this.notificationKey(operation),
    });
  }

  /**
   * Raises the toast reporting a successful commit, offering to push it when the repository has a
   * remote to push to.
   */
  private notifyCommitted(): void {
    const branch: string = this.currentBranch()?.name ?? 'HEAD';
    this.log.info('Repository', `Committed to '${branch}'`, this.infoSignal()?.root);
    const actions: readonly NotificationAction[] =
      this.remotesSignal().length > 0 ? [{ label: 'Push', run: (): void => void this.push() }] : [];
    this.notifications.notify({
      severity: 'success',
      title: `Committed to ${branch}`,
      detail: this.repoName(),
      actions,
      key: this.notificationKey('commit'),
    });
  }

  /**
   * Builds an operation's toast-coalescing key, scoped to the bound root so several open
   * repositories never coalesce each other's outcomes.
   * @param operation The operation the key identifies.
   * @returns Returns the coalescing key.
   */
  private notificationKey(operation: string): string {
    return `source-control:${operation}:${this.infoSignal()?.root ?? ''}`;
  }

  /**
   * Loads a commit's files from the provider and caches them.
   * @param hash The commit hash.
   * @returns Returns a promise that resolves once the files have been loaded.
   */
  private async loadCommitFiles(hash: string): Promise<void> {
    const provider: SourceControlProvider | null = this.provider;
    const commit: GitCommit | undefined = this.commitsSignal().find(
      (candidate: GitCommit): boolean => candidate.hash === hash,
    );
    if (provider === null || commit === undefined) {
      return;
    }
    const files: GitFileChange[] = await provider.getCommitFiles(commit);
    if (this.provider !== provider) {
      return;
    }
    this.log.debug('Repository', `Loaded ${files.length} file(s) for commit ${commit.shortHash}`);
    this.commitFilesSignal.update(
      (
        current: ReadonlyMap<string, readonly GitFileChange[]>,
      ): ReadonlyMap<string, readonly GitFileChange[]> =>
        new Map<string, readonly GitFileChange[]>(current).set(hash, files),
    );
  }

  /**
   * Builds the commit-graph rows from the history, assigning each commit a lane and resolving the
   * edges to its parents.
   * @param commits The commit history, newest first.
   * @returns Returns the ordered graph rows.
   */
  private buildGraph(commits: readonly GitCommit[]): readonly GraphNode[] {
    const placement: Map<string, { lane: number; color: string }> = this.assignLanes(commits);
    const rowOf: Map<string, number> = new Map<string, number>(
      commits.map((commit: GitCommit, index: number): [string, number] => [commit.hash, index]),
    );

    return commits.map((commit: GitCommit, index: number): GraphNode => {
      const place: { lane: number; color: string } = placement.get(commit.hash) ?? {
        lane: 0,
        color: LANE_COLORS[0],
      };
      const edges: GraphNode['edges'] = commit.parents
        .map((parentHash: string, index: number): GraphNode['edges'][number] | null => {
          const parentRow: number | undefined = rowOf.get(parentHash);
          const parentPlace: { lane: number; color: string } | undefined =
            placement.get(parentHash);
          if (parentRow === undefined || parentPlace === undefined) {
            return null;
          }
          const merge: boolean = index > 0;
          return {
            toRow: parentRow,
            toLane: parentPlace.lane,
            color: merge ? parentPlace.color : place.color,
            merge,
          };
        })
        .filter(
          (edge: GraphNode['edges'][number] | null): edge is GraphNode['edges'][number] =>
            edge !== null,
        );

      return {
        id: commit.hash,
        row: index,
        lane: place.lane,
        color: place.color,
        commit,
        refs: commit.refs,
        edges,
      };
    });
  }

  /**
   * Assigns each commit a lane and colour using the standard descending-history sweep: a commit takes
   * the lane that expects it (or a fresh lane), its first parent inherits that lane, and any further
   * parents (a merge) open new lanes.
   * @param commits The commit history, newest first.
   * @returns Returns a map of commit hash to its lane and colour.
   */
  private assignLanes(commits: readonly GitCommit[]): Map<string, { lane: number; color: string }> {
    const placement: Map<string, { lane: number; color: string }> = new Map<
      string,
      { lane: number; color: string }
    >();
    const lanes: LaneSlots = [];

    const allocate: (hash: string) => number = (hash: string): number => {
      const free: number = lanes.indexOf(null);
      if (free !== -1) {
        lanes[free] = hash;
        return free;
      }
      lanes.push(hash);
      return lanes.length - 1;
    };

    for (const commit of commits) {
      let lane: number = lanes.indexOf(commit.hash);
      if (lane === -1) {
        lane = allocate(commit.hash);
      }
      for (let other: number = 0; other < lanes.length; other++) {
        if (other !== lane && lanes[other] === commit.hash) {
          lanes[other] = null;
        }
      }
      placement.set(commit.hash, { lane, color: LANE_COLORS[lane % LANE_COLORS.length] });

      const [first, ...rest]: readonly string[] = commit.parents;
      lanes[lane] = first ?? null;
      for (const parent of rest) {
        if (!lanes.includes(parent)) {
          allocate(parent);
        }
      }
    }

    return placement;
  }
}

/**
 * Reads the remembered history scope.
 * @returns Returns the scope, or the checked-out branch when none is remembered.
 */
function readHistoryScope(): HistoryScope {
  try {
    return globalThis.localStorage?.getItem(HISTORY_SCOPE_KEY) === 'all' ? 'all' : 'current';
  } catch {
    return 'current';
  }
}

/**
 * Remembers the history scope.
 * @param scope The scope.
 */
function writeHistoryScope(scope: HistoryScope): void {
  try {
    globalThis.localStorage?.setItem(HISTORY_SCOPE_KEY, scope);
  } catch {
    // Storage refused (a sandboxed or private context): the choice lasts this session only.
  }
}
