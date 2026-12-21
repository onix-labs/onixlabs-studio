import type { VcsWorktree } from '@shared/api/version-control-protocol';
import { vi } from 'vitest';
import { Settings } from '@shared/angular/services/settings/settings';
import { UpstreamConfirmation } from '@shared/angular/services/upstream-confirmation/upstream-confirmation';
import { TestBed } from '@angular/core/testing';
import { DirectoryWatch } from '@shared/angular/services/directory-watch/directory-watch';
import { Notification, Notifications } from '@shared/angular/services/notifications/notifications';
import { DirectoryChangeEvent } from '@shared/api/file-channels';
import {
  GitMergeMode,
  GitOperationState,
  RepositoryCapabilities,
} from '@shared/api/source-control-channels';
import { SourceControl } from '../source-control/source-control';
import {
  FileDiff,
  MutationResult,
  ParsedRefs,
  ParsedStatus,
  PushTarget,
  SourceControlProvider,
} from '../source-control/source-control-provider';
import { SourceControlProviders } from '../source-control/source-control-providers';
import { Repository, WORKING_NODE_ID } from './repository';
import { GitBranch, GitCommit, GitFileChange, GitStash, GraphNode } from './repository-data';
import type { MergedBranchesDeletion } from './merged-branches-deletion';

/**
 * Builds a file change with a working-tree target.
 * @param path The file path.
 * @returns Returns the file change.
 */
function workingFile(path: string): GitFileChange {
  return {
    path,
    status: 'modified',
    additions: 0,
    deletions: 0,
    language: '',
    original: '',
    modified: '',
    target: { kind: 'working', staged: false },
  };
}

/**
 * A canned provider whose data the repository tests load and select against.
 */
class FakeProvider implements SourceControlProvider {
  public ignore(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public stopTracking(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  /**
   * Holds the working-tree content each path reads as, for the conflict-marker check (#1321).
   */
  public workingFiles: Map<string, string> = new Map<string, string>();

  /**
   * Holds each conflicted file settled whole, with how.
   */
  public resolutions: [string, string][] = [];

  public resolveConflict(path: string, resolution: string): Promise<MutationResult> {
    this.resolutions.push([path, resolution]);
    return Promise.resolve({ success: true });
  }

  public readWorkingFile(path: string): Promise<string> {
    return Promise.resolve(this.workingFiles.get(path) ?? '');
  }

  public constructor(public readonly root: string) {}

  /**
   * Holds the conflicted paths reported by {@link getStatus}, so a spec can put the working tree in
   * the middle of a merge and take it out again.
   */
  public conflicted: readonly GitFileChange[] = [];

  /**
   * Holds the operation state reported by {@link getOperationState}.
   */
  public operation: GitOperationState = { kind: null };

  /**
   * Holds the staged changes reported by {@link getStatus}.
   */
  public staged: readonly GitFileChange[] = [workingFile('staged.ts')];

  public getStatus(): Promise<ParsedStatus> {
    return Promise.resolve({
      branch: 'main',
      upstream: 'origin/main',
      ahead: 1,
      behind: 0,
      staged: [...this.staged],
      unstaged: [workingFile('unstaged.ts')],
      conflicted: [...this.conflicted],
    });
  }

  public getOperationState(): Promise<GitOperationState> {
    return Promise.resolve(this.operation);
  }

  public getCommits(): Promise<GitCommit[]> {
    return Promise.resolve([makeCommit('c2', ['c1']), makeCommit('c1', [])]);
  }

  /**
   * Holds the current branch's upstream returned by {@link getRefs}; undefined means no upstream.
   */
  public upstream: string | undefined = undefined;

  /**
   * Holds the remotes returned by {@link getRefs}.
   */
  public remoteNames: readonly string[] = [];

  /**
   * Holds how many commits the current branch has that its upstream lacks.
   */
  public ahead: number = 1;

  /**
   * Holds how many commits its upstream has that the branch lacks.
   */
  public behind: number = 0;

  public getRefs(): Promise<ParsedRefs> {
    return Promise.resolve({
      branches: [
        {
          name: 'main',
          current: true,
          upstream: this.upstream,
          ahead: this.ahead,
          behind: this.behind,
          tip: 'c2',
        },
        ...this.extraBranches,
      ],
      remotes: this.remoteNames.map((name: string) => ({ name, url: '', branches: [] })),
      tags: [],
      ...(this.defaultBranch === undefined ? {} : { defaultBranch: this.defaultBranch }),
    });
  }

  /**
   * Holds further local branches a test adds beside `main`.
   */
  public extraBranches: readonly GitBranch[] = [];

  /**
   * Holds the default branch returned by {@link getRefs}; undefined is a plugin that does not say.
   */
  public defaultBranch: string | undefined = undefined;

  public getStashes(): Promise<GitStash[]> {
    return Promise.resolve([]);
  }

  public getWorktrees(): Promise<VcsWorktree[]> {
    return Promise.resolve([]);
  }

  public addWorktree(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public removeWorktree(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public pruneWorktrees(): Promise<MutationResult> {
    return Promise.resolve({ success: true });
  }

  public getCommitFiles(commit: GitCommit): Promise<GitFileChange[]> {
    return Promise.resolve([
      {
        ...workingFile(`${commit.hash}.ts`),
        target: { kind: 'commit', hash: commit.hash, parent: null },
      },
    ]);
  }

  public getFileDiff(): Promise<FileDiff> {
    return Promise.resolve({ original: 'before', modified: 'after' });
  }

  public readonly calls: string[] = [];

  /**
   * Holds what {@link fetchRef} resolves to, so a failed fetch can be driven from a test.
   */
  public fetchRefResult: MutationResult = { success: true };

  /**
   * Makes the next discard fail with this message, so error surfacing can be exercised.
   */
  public failNextDiscardWith: string | null = null;

  public discard(paths: readonly string[]): Promise<MutationResult> {
    this.calls.push(`discard:${paths.join(',')}`);
    if (this.failNextDiscardWith !== null) {
      const error: string = this.failNextDiscardWith;
      this.failNextDiscardWith = null;
      return Promise.resolve({ success: false, error });
    }
    return Promise.resolve({ success: true });
  }

  /**
   * Makes the next stage fail with this message, so the selective-commit abort path can be exercised.
   */
  public failNextStageWith: string | null = null;

  public stage(paths: readonly string[]): Promise<MutationResult> {
    this.calls.push(`stage:${paths.join(',')}`);
    if (this.failNextStageWith !== null) {
      const error: string = this.failNextStageWith;
      this.failNextStageWith = null;
      return Promise.resolve({ success: false, error });
    }
    return Promise.resolve({ success: true });
  }

  public unstage(paths: readonly string[]): Promise<MutationResult> {
    this.calls.push(`unstage:${paths.join(',')}`);
    return Promise.resolve({ success: true });
  }

  public commit(message: string): Promise<MutationResult> {
    this.calls.push(`commit:${message}`);
    return Promise.resolve({ success: true });
  }

  public stash(): Promise<MutationResult> {
    this.calls.push('stash');
    return Promise.resolve({ success: true });
  }

  public applyStash(index: number): Promise<MutationResult> {
    this.calls.push(`applyStash:${index}`);
    return Promise.resolve({ success: true });
  }

  public popStash(index: number): Promise<MutationResult> {
    this.calls.push(`popStash:${index}`);
    return Promise.resolve({ success: true });
  }

  public dropStash(index: number): Promise<MutationResult> {
    this.calls.push(`dropStash:${index}`);
    return Promise.resolve({ success: true });
  }

  public checkout(branch: string): Promise<MutationResult> {
    this.calls.push(`checkout:${branch}`);
    return Promise.resolve({ success: true });
  }

  public createBranch(name: string, checkout: boolean): Promise<MutationResult> {
    this.calls.push(`createBranch:${name}:${checkout}`);
    return Promise.resolve({ success: true });
  }

  public fetch(): Promise<MutationResult> {
    this.calls.push('fetch');
    return Promise.resolve({ success: true });
  }

  public fetchRef(remote: string, sourceRef: string, localBranch: string): Promise<MutationResult> {
    this.calls.push(`fetchRef:${remote}:${sourceRef}:${localBranch}`);
    return Promise.resolve(this.fetchRefResult);
  }

  /**
   * Makes the next pull fail with this message, so the sync abort path can be exercised.
   */
  public failNextPullWith: string | null = null;

  public pull(): Promise<MutationResult> {
    this.calls.push('pull');
    if (this.failNextPullWith !== null) {
      const error: string = this.failNextPullWith;
      this.failNextPullWith = null;
      return Promise.resolve({ success: false, error });
    }
    return Promise.resolve({ success: true });
  }

  /**
   * Makes the next push fail with this message, so failure toasts can be exercised.
   */
  public failNextPushWith: string | null = null;

  /**
   * Makes the next push fail with this whole outcome, code and all.
   */
  public nextPushResult: MutationResult | null = null;

  public push(target?: PushTarget): Promise<MutationResult> {
    this.calls.push(
      `push:${target?.remote ?? ''}/${target?.branch ?? ''}:${String(target?.setUpstream ?? '')}`,
    );
    if (this.nextPushResult !== null) {
      const result: MutationResult = this.nextPushResult;
      this.nextPushResult = null;
      return Promise.resolve(result);
    }
    if (this.failNextPushWith !== null) {
      const error: string = this.failNextPushWith;
      this.failNextPushWith = null;
      return Promise.resolve({ success: false, error });
    }
    return Promise.resolve({ success: true });
  }

  /**
   * Makes the next tag push fail with this message, so failure toasts can be exercised.
   */
  public failNextTagPushWith: string | null = null;

  public createTag(name: string, commit: string, message?: string): Promise<MutationResult> {
    this.calls.push(`createTag:${name}@${commit}:${message ?? ''}`);
    return Promise.resolve({ success: true });
  }

  public deleteTag(name: string): Promise<MutationResult> {
    this.calls.push(`deleteTag:${name}`);
    return Promise.resolve({ success: true });
  }

  /**
   * Makes the next remote tag delete fail with this message, so the abort path can be exercised.
   */
  public failNextRemoteTagDeleteWith: string | null = null;

  public deleteRemoteTag(remote: string, name: string): Promise<MutationResult> {
    this.calls.push(`deleteRemoteTag:${remote}:${name}`);
    if (this.failNextRemoteTagDeleteWith !== null) {
      const error: string = this.failNextRemoteTagDeleteWith;
      this.failNextRemoteTagDeleteWith = null;
      return Promise.resolve({ success: false, error });
    }
    return Promise.resolve({ success: true });
  }

  /**
   * Holds the remote branches whose delete fails, by name, with the failure's message.
   */
  public failingRemoteBranches: ReadonlyMap<string, string> = new Map<string, string>();

  public deleteRemoteBranch(
    remote: string,
    name: string,
    expected: string,
  ): Promise<MutationResult> {
    this.calls.push(`deleteRemoteBranch:${remote}:${name}@${expected}`);
    const error: string | undefined = this.failingRemoteBranches.get(name);
    return Promise.resolve(error === undefined ? { success: true } : { success: false, error });
  }

  public pushTag(remote: string, name: string): Promise<MutationResult> {
    this.calls.push(`pushTag:${remote}:${name}`);
    return this.tagPushOutcome();
  }

  public pushAllTags(remote: string): Promise<MutationResult> {
    this.calls.push(`pushAllTags:${remote}`);
    return this.tagPushOutcome();
  }

  /**
   * Resolves a tag push, consuming a queued failure when one is set.
   * @returns Returns the outcome.
   */
  private tagPushOutcome(): Promise<MutationResult> {
    if (this.failNextTagPushWith !== null) {
      const error: string = this.failNextTagPushWith;
      this.failNextTagPushWith = null;
      return Promise.resolve({ success: false, error });
    }
    return Promise.resolve({ success: true });
  }

  public fetchRemote(remote: string): Promise<MutationResult> {
    this.calls.push(`fetchRemote:${remote}`);
    return Promise.resolve({ success: true });
  }

  public pruneRemote(remote: string): Promise<MutationResult> {
    this.calls.push(`pruneRemote:${remote}`);
    return Promise.resolve({ success: true });
  }

  public addRemote(name: string, url: string): Promise<MutationResult> {
    this.calls.push(`addRemote:${name}:${url}`);
    return Promise.resolve({ success: true });
  }

  public removeRemote(name: string): Promise<MutationResult> {
    this.calls.push(`removeRemote:${name}`);
    return Promise.resolve({ success: true });
  }

  public checkoutTracking(remoteBranch: string, localBranch: string): Promise<MutationResult> {
    this.calls.push(`checkoutTracking:${remoteBranch}:${localBranch}`);
    return Promise.resolve({ success: true });
  }

  /**
   * Holds what an unforced {@link deleteBranch} resolves to, so the unmerged refusal can be driven.
   */
  /**
   * Holds the outcome the merge, rebase, and operation commands report, so a spec can make one stop
   * on conflicts instead of succeeding.
   */
  public integrationOutcome: Promise<MutationResult> | null = null;

  public deleteBranchOutcome: Promise<MutationResult> | null = null;

  public deleteBranch(name: string, force: boolean): Promise<MutationResult> {
    this.calls.push(`deleteBranch:${name}:${force}`);
    return this.deleteBranchOutcome ?? Promise.resolve({ success: true });
  }

  public merge(branch: string, mode: GitMergeMode): Promise<MutationResult> {
    this.calls.push(`merge:${branch}:${mode}`);
    return this.integrationOutcome ?? Promise.resolve({ success: true });
  }

  public rebase(onto: string): Promise<MutationResult> {
    this.calls.push(`rebase:${onto}`);
    return this.integrationOutcome ?? Promise.resolve({ success: true });
  }

  public continueOperation(): Promise<MutationResult> {
    this.calls.push('continueOperation');
    return this.integrationOutcome ?? Promise.resolve({ success: true });
  }

  public skipOperation(): Promise<MutationResult> {
    this.calls.push('skipOperation');
    return this.integrationOutcome ?? Promise.resolve({ success: true });
  }

  public abortOperation(): Promise<MutationResult> {
    this.calls.push('abortOperation');
    return this.integrationOutcome ?? Promise.resolve({ success: true });
  }

  public renameBranch(from: string, to: string): Promise<MutationResult> {
    this.calls.push(`renameBranch:${from}:${to}`);
    return Promise.resolve({ success: true });
  }

  public setUpstream(branch: string, upstream: string | null): Promise<MutationResult> {
    this.calls.push(`setUpstream:${branch}:${upstream ?? ''}`);
    return Promise.resolve({ success: true });
  }

  public close(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Builds a commit with the given hash and parents.
 * @param hash The commit hash.
 * @param parents The parent hashes.
 * @returns Returns the commit.
 */
function makeCommit(hash: string, parents: readonly string[]): GitCommit {
  return {
    hash,
    shortHash: hash,
    summary: `Commit ${hash}`,
    body: '',
    author: 'Test',
    email: 't@example.com',
    relativeDate: 'now',
    isoDate: 'now',
    parents: [...parents],
    refs: [],
    files: [],
  };
}

describe('Repository', () => {
  let repository: Repository;
  let provider: FakeProvider;
  let notifications: Notifications;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: {
            create: (root: string): SourceControlProvider => {
              provider = new FakeProvider(root);
              return provider;
            },
          },
        },
      ],
    });
    repository = TestBed.inject(Repository);
    notifications = TestBed.inject(Notifications);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
  });

  afterEach(async () => {
    // Stops the auto-fetch clock, and drops settings a test changed: they persist in localStorage.
    await repository.close();
    localStorage.removeItem('settings');
  });

  it('bind_fetchesOnLoad_unlessFetchOnLoadIsOff', async () => {
    expect(provider.calls).toContain('fetch');

    await repository.close();
    TestBed.inject(Settings).set('versionControl.fetchOnLoad', false);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();

    expect(provider.calls).not.toContain('fetch');
  });

  it('autoFetch_fetchesOnceTheIntervalHasPassed_andNotWhenOff', async () => {
    vi.useFakeTimers();
    try {
      TestBed.inject(Settings).set('versionControl.fetchOnLoad', false);
      TestBed.inject(Settings).set('versionControl.autoFetchMinutes', 5);
      await repository.close();
      repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });

      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(provider.calls).not.toContain('fetch');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(provider.calls).toContain('fetch');

      provider.calls.length = 0;
      TestBed.inject(Settings).set('versionControl.autoFetchMinutes', 0);
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(provider.calls).not.toContain('fetch');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('what a background fetch brought (#1494)', () => {
    /**
     * Runs one background fetch, as the auto-fetch clock would, after the branch was read.
     * @param ahead The branch's commits its upstream lacks, after the fetch.
     * @param behind The upstream's commits the branch lacks, after the fetch.
     */
    async function fetchBringing(ahead: number, behind: number): Promise<void> {
      vi.useFakeTimers();
      try {
        TestBed.inject(Settings).set('versionControl.fetchOnLoad', false);
        TestBed.inject(Settings).set('versionControl.autoFetchMinutes', 5);
        await repository.close();
        repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
        // Binding makes a new provider: the branch it starts with tracks origin/main, level with it.
        provider.upstream = 'origin/main';
        provider.ahead = 0;
        provider.behind = 0;
        await repository.refresh();
        provider.ahead = ahead;
        provider.behind = behind;
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      } finally {
        vi.useRealTimers();
      }
    }

    it('newCommitsUpstream_areRecorded_withPull', async () => {
      await fetchBringing(0, 3);

      const entry: Notification | undefined = notifications
        .history()
        .find((notification: Notification): boolean => notification.type === 'git.incoming');
      expect(entry?.title).toBe('3 commits to pull on origin/main');
      expect(entry?.actions.map((action) => action.label)).toEqual(['Pull']);
      // History only by default: nothing pops up for it.
      expect(notifications.toasts().some((toast) => toast.type === 'git.incoming')).toBe(false);
    });

    it('aBranchThatHasDiverged_popsUp', async () => {
      await fetchBringing(2, 1);

      expect(notifications.toasts().find((toast) => toast.type === 'git.diverged')?.title).toBe(
        'main and origin/main have diverged',
      );
    });

    it('aFetchThatBroughtNothingNew_saysNothing', async () => {
      await fetchBringing(0, 0);

      expect(
        notifications.history().some((notification) => notification.type?.startsWith('git.')),
      ).toBe(false);
    });
  });

  it('bind_thenRefresh_loadsBranchesCommitsStatusAndName', () => {
    expect(repository.isBound()).toBe(true);
    expect(repository.repoName()).toBe('repo');
    expect(repository.commits().length).toBe(2);
    expect(repository.currentBranch()?.name).toBe('main');
    expect(repository.changeCount()).toBe(2);
  });

  it('refresh_whenTheWorkingTreeIsMidMerge_surfacesTheOperationAndItsConflicts', async () => {
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'merge', target: 'topic' };

    await repository.refresh();

    expect(repository.operationInFlight()).toBe(true);
    expect(repository.operation().target).toBe('topic');
    expect(repository.conflicted().map((file: GitFileChange): string => file.path)).toEqual([
      'both.ts',
    ]);
    // A conflicted path is a change the working tree is carrying, so it counts among them.
    expect(repository.changeCount()).toBe(3);
  });

  it('canContinueOperation_onlyOnceTheLastConflictIsResolved', async () => {
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'rebase', branch: 'topic', target: 'main', step: 2, total: 5 };
    await repository.refresh();

    expect(repository.canContinueOperation()).toBe(false);

    provider.conflicted = [];
    await repository.refresh();

    expect(repository.canContinueOperation()).toBe(true);
  });

  it('markResolved_refusesAFileStillHoldingConflicts_andSaysHowMany_untilAskedAnyway', async () => {
    // #1321: staging a file with git's markers still in it would commit the markers.
    provider.conflicted = [workingFile('src/both.ts')];
    provider.operation = { kind: 'merge', target: 'topic' };
    provider.workingFiles.set(
      'src/both.ts',
      '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> topic\n<<<<<<< HEAD\nc\n=======\nd\n>>>>>>> topic\n',
    );
    await repository.refresh();

    const refused: MutationResult = await repository.markResolved(repository.conflicted()[0]);

    expect(refused.success).toBe(false);
    expect(refused.error).toContain('both.ts still has 2 conflicts');
    expect(provider.calls).not.toContain('stage:src/both.ts');
    expect(repository.conflictsLeft().get('src/both.ts')).toBe(2);

    await repository.markResolved(repository.conflicted()[0], true);

    expect(provider.calls).toContain('stage:src/both.ts');
  });

  it('markResolved_stagesAFileWithNoMarkersLeft', async () => {
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'merge', target: 'topic' };
    provider.workingFiles.set('both.ts', 'settled\n');
    await repository.refresh();

    expect((await repository.markResolved(repository.conflicted()[0])).success).toBe(true);
    expect(provider.calls).toContain('stage:both.ts');
  });

  it('resolveConflict_asksThePluginToSettleTheFileWhole', async () => {
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'rebase', branch: 'topic', target: 'main' };
    await repository.refresh();

    await repository.resolveConflict(repository.conflicted()[0], 'yours');

    expect(provider.resolutions).toEqual([['both.ts', 'yours']]);
    // In a rebase the user's own work is the branch being replayed, whatever git calls it.
    expect(repository.conflictSides()).toEqual({ yours: 'topic', theirs: 'main' });
  });

  it('conflictProgress_countsTheFilesResolved_andStartsAgainForTheRebasesNextCommit', async () => {
    provider.operation = { kind: 'rebase', branch: 'topic', target: 'main', step: 1, total: 3 };
    provider.conflicted = [workingFile('a.ts'), workingFile('b.ts'), workingFile('c.ts')];
    await repository.refresh();
    expect(repository.conflictProgress()).toEqual({ resolved: 0, total: 3 });

    provider.conflicted = [workingFile('c.ts')];
    await repository.refresh();
    expect(repository.conflictProgress()).toEqual({ resolved: 2, total: 3 });

    // The next commit's conflicts are new ones, not more of the same.
    provider.operation = { kind: 'rebase', branch: 'topic', target: 'main', step: 2, total: 3 };
    provider.conflicted = [workingFile('d.ts')];
    await repository.refresh();
    expect(repository.conflictProgress()).toEqual({ resolved: 0, total: 1 });

    provider.operation = { kind: null };
    provider.conflicted = [];
    await repository.refresh();
    expect(repository.conflictProgress()).toEqual({ resolved: 0, total: 0 });
  });

  it('refreshStatus_readsTheOperationTooSoAResolvedConflictIsNoticed', async () => {
    // Resolving a conflict means editing a file, which is working-tree churn and takes the cheap
    // refresh. If that pass did not read the operation state, the panel would go on reporting the
    // merge as stuck on a conflict that had already been settled.
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'merge', target: 'topic' };
    await repository.refresh();

    provider.conflicted = [];
    provider.operation = { kind: null };
    await repository.refreshStatus();

    expect(repository.conflicted()).toEqual([]);
    expect(repository.operationInFlight()).toBe(false);
  });

  it('close_clearsAnOperationInFlight', async () => {
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'merge' };
    await repository.refresh();

    await repository.close();

    expect(repository.operationInFlight()).toBe(false);
    expect(repository.conflicted()).toEqual([]);
  });

  it('merge_passesTheModeThrough', async () => {
    await repository.merge('topic');
    await repository.merge('topic', 'no-ff');
    await repository.merge('topic', 'squash');

    expect(provider.calls.filter((call: string): boolean => call.startsWith('merge:'))).toEqual([
      'merge:topic:default',
      'merge:topic:no-ff',
      'merge:topic:squash',
    ]);
  });

  it('merge_whenItStopsOnConflicts_refreshesWithoutRaisingAnError', async () => {
    // The merge did what it was asked as far as it could, and the working tree has changed — so the
    // panel must reload to show the conflicts, and must not report a failure it will also be showing
    // as a state of its own.
    provider.integrationOutcome = Promise.resolve({
      success: false,
      error: 'Automatic merge failed',
      code: 'conflicted',
    });
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'merge', target: 'topic' };

    const result: MutationResult = await repository.merge('topic');

    expect(result.code).toBe('conflicted');
    expect(repository.lastError()).toBeNull();
    expect(repository.operationInFlight()).toBe(true);
    expect(repository.conflicted().length).toBe(1);
  });

  it('merge_whenItFailsOutright_surfacesTheErrorAndStillReloads', async () => {
    // A refusal is not a conflict: it reaches the error surface like any other failure. The reload
    // happens regardless, since a merge that got part-way has still moved the working tree.
    provider.integrationOutcome = Promise.resolve({ success: false, error: 'refusing to merge' });

    await repository.merge('topic');

    expect(repository.lastError()).toBe('refusing to merge');
    expect(repository.operationInFlight()).toBe(false);
  });

  it('rebaseAndTheOperationCommands_reachTheProvider', async () => {
    await repository.rebase('main');
    await repository.continueOperation();
    await repository.skipOperation();
    await repository.abortOperation();

    expect(provider.calls).toContain('rebase:main');
    expect(provider.calls).toContain('continueOperation');
    expect(provider.calls).toContain('skipOperation');
    expect(provider.calls).toContain('abortOperation');
  });

  it('abortOperation_clearsTheStateItWasStartedFrom', async () => {
    provider.conflicted = [workingFile('both.ts')];
    provider.operation = { kind: 'merge' };
    await repository.refresh();

    provider.conflicted = [];
    provider.operation = { kind: null };
    await repository.abortOperation();

    expect(repository.operationInFlight()).toBe(false);
    expect(repository.conflicted()).toEqual([]);
  });

  it('selectedFiles_whenWorkingSelected_areStagedThenUnstaged', () => {
    expect(repository.isWorkingSelected()).toBe(true);
    expect(repository.selectedFiles().map((file: GitFileChange): string => file.path)).toEqual([
      'staged.ts',
      'unstaged.ts',
    ]);
  });

  it('selectNode_whenCommitSelected_lazilyLoadsItsFiles', async () => {
    repository.selectNode('c2');
    await Promise.resolve();
    await Promise.resolve();

    expect(repository.selectedCommit()?.hash).toBe('c2');
    expect(repository.selectedFiles().map((file: GitFileChange): string => file.path)).toEqual([
      'c2.ts',
    ]);
  });

  it('graph_whenWorkingTreeDirty_isStillJustTheHistory', () => {
    // The working tree is shown on the branch it belongs to, not as a row above the history.
    const graph: readonly GraphNode[] = repository.graph();

    expect(graph.map((node: GraphNode): string => node.id)).toEqual(['c2', 'c1']);
    expect(repository.changeCount()).toBeGreaterThan(0);
  });

  it('graph_rowsAreNumberedFromTheTip', () => {
    // Nothing is prepended, so the newest commit is row zero.
    expect(repository.graph()[0].row).toBe(0);
  });

  it('loadDiff_returnsTheProvidersDiff', async () => {
    const diff: FileDiff = await repository.loadDiff(workingFile('staged.ts'));

    expect(diff).toEqual({ original: 'before', modified: 'after' });
  });

  it('discard_callsTheProviderWithTheFilePath', async () => {
    await repository.discard(workingFile('unstaged.ts'));

    expect(provider.calls).toContain('discard:unstaged.ts');
    expect(repository.lastError()).toBeNull();
  });

  it('failedOperation_surfacesLastError_andDismissClears', async () => {
    provider.failNextDiscardWith = 'Authentication required.';

    await repository.discard(workingFile('unstaged.ts'));
    expect(repository.lastError()).toBe('Authentication required.');

    repository.dismissError();
    expect(repository.lastError()).toBeNull();
  });

  it('successfulOperation_clearsAnEarlierError', async () => {
    provider.failNextDiscardWith = 'boom';
    await repository.discard(workingFile('unstaged.ts'));
    expect(repository.lastError()).toBe('boom');

    await repository.discard(workingFile('unstaged.ts'));
    expect(repository.lastError()).toBeNull();
  });

  it('stageAll_callsTheProviderWithNoPaths', async () => {
    await repository.stageAll();

    expect(provider.calls).toContain('stage:');
  });

  it('commit_usesTheDraftMessageThenClearsItOnSuccess', async () => {
    repository.setCommitMessage('Add feature');

    const result: MutationResult = await repository.commit();

    expect(result.success).toBe(true);
    expect(provider.calls).toContain('commit:Add feature');
    expect(repository.commitMessage()).toBe('');
  });

  it('close_clearsTheRepository', async () => {
    await repository.close();

    expect(repository.isBound()).toBe(false);
    expect(repository.commits().length).toBe(0);
    expect(repository.changeCount()).toBe(0);
  });

  it('push_thatGoesThrough_isRecordedForWhatFollowsIt (#1495)', async () => {
    provider.upstream = 'origin/main';
    await repository.refresh();
    expect(repository.lastPush()).toBeNull();

    provider.failNextPushWith = 'rejected';
    await repository.push();
    expect(repository.lastPush()).toBeNull();

    await repository.push();
    expect(repository.lastPush()).toMatchObject({ root: '/repo', branch: 'main' });
  });

  it('push_whenCurrentBranchHasUpstream_pushesWithoutSettingUpstream', async () => {
    provider.upstream = 'origin/main';
    await repository.refresh();

    await repository.push();

    // The branch is named rather than left to HEAD, and its upstream is not re-claimed.
    expect(provider.calls).toContain('push:origin/main:false');
  });

  it('push_whenCurrentBranchHasNoUpstream_setsUpstreamToTheDefaultRemote', async () => {
    // Default Remote (origin) wins when the repository has it, wherever it is listed.
    provider.upstream = undefined;
    provider.remoteNames = ['upstream', 'origin'];
    await repository.refresh();

    await repository.push();

    expect(provider.calls).toContain('push:origin/main:true');
  });

  it('push_whenTheDefaultRemoteIsMissing_setsUpstreamToTheFirstRemote', async () => {
    TestBed.inject(Settings).set('versionControl.defaultRemote', 'fork');
    provider.upstream = undefined;
    provider.remoteNames = ['upstream', 'origin'];
    await repository.refresh();

    await repository.push();

    expect(provider.calls).toContain('push:upstream/main:true');
  });

  it('push_whenTheDefaultRemoteIsChanged_usesIt', async () => {
    TestBed.inject(Settings).set('versionControl.defaultRemote', 'upstream');
    provider.upstream = undefined;
    provider.remoteNames = ['origin', 'upstream'];
    await repository.refresh();

    await repository.push();

    expect(provider.calls).toContain('push:upstream/main:true');
  });

  it('push_whenSetUpstreamIsAsk_asksFirst_andPushOnlyLeavesTheUpstreamUnset', async () => {
    TestBed.inject(Settings).set('versionControl.setUpstreamOnPush', 'ask');
    provider.upstream = undefined;
    provider.remoteNames = ['origin'];
    await repository.refresh();
    const confirmation: UpstreamConfirmation = TestBed.inject(UpstreamConfirmation);

    const pushed: Promise<MutationResult> = repository.push();
    await Promise.resolve();
    expect(confirmation.pending()).toEqual({ branch: 'main', remote: 'origin' });
    confirmation.answer('push-only');
    await pushed;

    expect(provider.calls).toContain('push:origin/main:false');
  });

  it('push_whenTheUpstreamQuestionIsCancelled_pushesNothingAndSaysNothing', async () => {
    TestBed.inject(Settings).set('versionControl.setUpstreamOnPush', 'ask');
    provider.upstream = undefined;
    provider.remoteNames = ['origin'];
    await repository.refresh();
    const before: number = notifications.history().length;

    const pushed: Promise<MutationResult> = repository.push();
    await Promise.resolve();
    TestBed.inject(UpstreamConfirmation).answer('cancel');
    const outcome: MutationResult = await pushed;

    expect(outcome.code).toBe('cancelled');
    expect(provider.calls.some((call: string): boolean => call.startsWith('push:'))).toBe(false);
    expect(notifications.history().length).toBe(before);
  });

  it('push_whenNoUpstreamAndNoRemotes_defaultsTheUpstreamToOrigin', async () => {
    provider.upstream = undefined;
    provider.remoteNames = [];
    await repository.refresh();

    await repository.push();

    expect(provider.calls).toContain('push:origin/main:true');
  });

  it('commitFiles_resetsTheIndexStagesExactlyTheGivenFilesAndCommits', async () => {
    repository.setCommitMessage('feat: selected files');
    provider.calls.length = 0;

    const result: MutationResult = await repository.commitFiles(['a.ts', 'new.ts']);

    expect(result.success).toBe(true);
    expect(provider.calls.slice(0, 3)).toEqual([
      'unstage:',
      'stage:a.ts,new.ts',
      'commit:feat: selected files',
    ]);
    expect(repository.commitMessage()).toBe('');
  });

  it('commitFiles_whenAFileWasRenamed_stagesItsOldPathToo', async () => {
    // #825: the panel lists a rename under its new path, but the commit resets the index first, so
    // staging that path alone committed the file under both names and left the deletion behind.
    provider.staged = [
      { ...workingFile('b.ts'), status: 'renamed', previousPath: 'a.ts' },
      workingFile('c.ts'),
    ];
    await repository.refresh();
    repository.setCommitMessage('refactor: rename a to b');
    provider.calls.length = 0;

    const result: MutationResult = await repository.commitFiles(['b.ts', 'c.ts']);

    expect(result.success).toBe(true);
    expect(provider.calls.slice(0, 3)).toEqual([
      'unstage:',
      'stage:b.ts,a.ts,c.ts',
      'commit:refactor: rename a to b',
    ]);
  });

  it('commitAndPushFiles_whenAFileWasRenamed_stagesItsOldPathToo', async () => {
    provider.staged = [{ ...workingFile('b.ts'), status: 'renamed', previousPath: 'a.ts' }];
    await repository.refresh();
    repository.setCommitMessage('refactor: rename a to b');
    provider.calls.length = 0;

    await repository.commitAndPushFiles(['b.ts']);

    expect(provider.calls).toContain('stage:b.ts,a.ts');
  });

  it('commitFiles_withNoFiles_failsWithoutTouchingTheProvider', async () => {
    provider.calls.length = 0;

    const result: MutationResult = await repository.commitFiles([]);

    expect(result.success).toBe(false);
    expect(provider.calls).toEqual([]);
  });

  it('commitFiles_whenStagingFails_surfacesTheErrorAndSkipsTheCommit', async () => {
    repository.setCommitMessage('feat: will fail');
    provider.failNextStageWith = 'index locked';

    const result: MutationResult = await repository.commitFiles(['a.ts']);

    expect(result.success).toBe(false);
    expect(repository.lastError()).toBe('index locked');
    expect(provider.calls.some((call: string): boolean => call.startsWith('commit:'))).toBe(false);
    expect(repository.commitMessage()).toBe('feat: will fail');
  });

  it('commitAndPushFiles_pushesOnlyAfterASuccessfulCommit', async () => {
    repository.setCommitMessage('feat: ship it');
    provider.calls.length = 0;

    const result: MutationResult = await repository.commitAndPushFiles(['a.ts']);

    expect(result.success).toBe(true);
    const commitIndex: number = provider.calls.findIndex((call: string): boolean =>
      call.startsWith('commit:'),
    );
    const pushIndex: number = provider.calls.findIndex((call: string): boolean =>
      call.startsWith('push:'),
    );
    expect(commitIndex).toBeGreaterThanOrEqual(0);
    expect(pushIndex).toBeGreaterThan(commitIndex);
  });

  it('commitAndPushFiles_whenTheCommitFails_doesNotPush', async () => {
    repository.setCommitMessage('feat: no push');
    provider.failNextStageWith = 'boom';

    const result: MutationResult = await repository.commitAndPushFiles(['a.ts']);

    expect(result.success).toBe(false);
    expect(provider.calls.some((call: string): boolean => call.startsWith('push:'))).toBe(false);
  });

  it('push_whenItSucceeds_raisesASuccessToast', async () => {
    await repository.push();

    const toast: Notification = notifications.toasts()[0];
    expect(toast.severity).toBe('success');
    expect(toast.title).toBe('Pushed main');
    expect(toast.detail).toBe('repo');
  });

  it('push_whenItFails_raisesAStickyErrorToastWithTheDetail', async () => {
    provider.failNextPushWith = 'Authentication required.';

    await repository.push();

    const toast: Notification = notifications.toasts()[0];
    expect(toast.severity).toBe('error');
    expect(toast.sticky).toBe(true);
    expect(toast.title).toBe('Push failed — repo');
    expect(toast.detail).toBe('Authentication required.');
  });

  it('push_whenTheSshKeyIsRejected_explainsIt_withTheCommand_andGitsOwnWords (#1255)', async () => {
    provider.nextPushResult = {
      success: false,
      error: "github.com didn't accept your SSH key. (the plugin's English)",
      code: 'ssh-key-rejected',
      sshHost: { host: 'github.com' },
      output: 'git@github.com: Permission denied (publickey).',
    };

    await repository.push();

    const toast: Notification = notifications.toasts()[0];
    expect(toast.title).toBe('Push failed — repo');
    expect(toast.detail).toContain(
      "github.com didn't accept your SSH key. If the key has a passphrase",
    );
    expect(toast.commands?.length).toBe(1);
    expect(toast.commands?.[0]).toMatch(/^ssh-add/);
    expect(toast.output).toBe('git@github.com: Permission denied (publickey).');
  });

  it('push_whenRetriedAfterAFailure_replacesTheFailureToast', async () => {
    provider.failNextPushWith = 'offline';
    await repository.push();

    await repository.push();

    expect(notifications.toasts().length).toBe(1);
    expect(notifications.toasts()[0].severity).toBe('success');
  });

  it('fetch_whenItSucceeds_raisesAnInfoToast', async () => {
    await repository.fetch();

    const toast: Notification = notifications.toasts()[0];
    expect(toast.severity).toBe('info');
    expect(toast.title).toBe('Fetched all remotes');
  });

  it('commit_whenTheRepositoryHasARemote_raisesAToastOfferingPush', async () => {
    provider.remoteNames = ['origin'];
    await repository.refresh();
    repository.setCommitMessage('feat: toast');

    await repository.commit();

    const toast: Notification = notifications.toasts()[0];
    expect(toast.severity).toBe('success');
    expect(toast.title).toBe('Committed to main');
    expect(toast.actions.map((action): string => action.label)).toEqual(['Push']);
  });

  it('commit_whenTheRepositoryHasNoRemote_raisesAToastWithoutActions', async () => {
    repository.setCommitMessage('feat: no remote');

    await repository.commit();

    expect(notifications.toasts()[0].actions).toEqual([]);
  });

  it('committedToast_whenItsPushActionRuns_pushesTheBranch', async () => {
    provider.remoteNames = ['origin'];
    await repository.refresh();
    repository.setCommitMessage('feat: push me');
    await repository.commit();

    notifications.toasts()[0].actions[0].run();

    expect(provider.calls.some((call: string): boolean => call.startsWith('push:'))).toBe(true);
  });

  it('commitAndPushFiles_raisesOnlyThePushToast', async () => {
    repository.setCommitMessage('feat: combined');

    await repository.commitAndPushFiles(['a.ts']);

    const titles: readonly string[] = notifications
      .toasts()
      .map((toast: Notification): string => toast.title);
    expect(titles).toEqual(['Pushed main']);
  });

  it('applyStash_restoresTheStashAndSelectsTheWorkingTree', async () => {
    repository.selectNode('c2');

    await repository.applyStash(2);

    expect(provider.calls).toContain('applyStash:2');
    // The point of restoring is to work on what came back, so the selection follows it.
    expect(repository.selectedNodeId()).toBe(WORKING_NODE_ID);
  });

  it('popStash_restoresTheStashAndSelectsTheWorkingTree', async () => {
    repository.selectNode('c2');

    await repository.popStash(0);

    expect(provider.calls).toContain('popStash:0');
    expect(repository.selectedNodeId()).toBe(WORKING_NODE_ID);
  });

  it('dropStash_deletesTheStashWithoutMovingTheSelection', async () => {
    repository.selectNode('c2');

    await repository.dropStash(1);

    expect(provider.calls).toContain('dropStash:1');
    // Nothing was restored, so there is no reason to leave the commit the user was reading.
    expect(repository.selectedNodeId()).toBe('c2');
  });

  it('createBranch_checksTheNewBranchOutUnlessToldNotTo', async () => {
    await repository.createBranch('feature/one');
    expect(provider.calls).toContain('createBranch:feature/one:true');

    await repository.createBranch('feature/two', false);
    expect(provider.calls).toContain('createBranch:feature/two:false');
  });

  describe('branch housekeeping', () => {
    it('deleteBranch_defaultsToUnforced', async () => {
      await repository.deleteBranch('develop');

      expect(provider.calls).toContain('deleteBranch:develop:false');
    });

    it('deleteBranch_passesTheFailureCodeThrough_soTheCallerCanOfferToForceIt', async () => {
      provider.deleteBranchOutcome = Promise.resolve({
        success: false,
        error: 'not fully merged',
        code: 'branch-not-merged',
      });

      const result: MutationResult = await repository.deleteBranch('develop');

      expect(result.code).toBe('branch-not-merged');
    });

    it('renameBranch_reachesTheProvider', async () => {
      await repository.renameBranch('develop', 'feature/renamed');

      expect(provider.calls).toContain('renameBranch:develop:feature/renamed');
    });

    it('setUpstream_andClearUpstream_differOnlyInWhatTheyPass', async () => {
      await repository.setUpstream('develop', 'origin/develop');
      await repository.clearUpstream('develop');

      expect(provider.calls).toContain('setUpstream:develop:origin/develop');
      expect(provider.calls).toContain('setUpstream:develop:');
    });
  });

  describe('remotes', () => {
    it('fetchRemote_fetchesOneRatherThanAllOfThem', async () => {
      await repository.fetchRemote('origin');

      expect(provider.calls).toContain('fetchRemote:origin');
      expect(notifications.toasts()[0].title).toBe('Fetched origin');
    });

    it('pruneRemote_dropsBranchesDeletedUpstream', async () => {
      await repository.pruneRemote('origin');

      expect(provider.calls).toContain('pruneRemote:origin');
      expect(notifications.toasts()[0].title).toBe('Pruned origin');
    });

    it('addRemote_andRemoveRemote_reachTheProvider', async () => {
      await repository.addRemote('upstream', 'https://example.com/u.git');
      await repository.removeRemote('upstream');

      expect(provider.calls).toContain('addRemote:upstream:https://example.com/u.git');
      expect(provider.calls).toContain('removeRemote:upstream');
    });

    it('checkoutTracking_createsALocalBranchTrackingTheRemoteOne', async () => {
      await repository.checkoutTracking('origin/release', 'release');

      expect(provider.calls).toContain('checkoutTracking:origin/release:release');
    });

    it('checkoutTracking_whenTheLocalBranchExists_checksItOutInstead', async () => {
      // `main` is the fixture's local branch. Refusing under `-b` would be git's answer, not a useful
      // one — the branch asked for is the branch delivered.
      await repository.checkoutTracking('origin/main', 'main');

      expect(provider.calls).toContain('checkout:main');
      expect(
        provider.calls.some((call: string): boolean => call.startsWith('checkoutTracking:')),
      ).toBe(false);
    });
  });

  describe('branch-named push, pull and sync', () => {
    /**
     * Builds a branch that is not the checked-out one.
     * @param upstream The branch's upstream, or undefined for none.
     * @returns Returns the branch.
     */
    function otherBranch(upstream: string | undefined): GitBranch {
      return { name: 'develop', current: false, upstream, ahead: 0, behind: 2, tip: 'c1' };
    }

    it('pushBranch_namesTheBranch_soOneThatIsNotCheckedOutCanBePushed', async () => {
      provider.remoteNames = ['origin'];
      await repository.refresh();

      await repository.pushBranch(otherBranch('origin/develop'));

      expect(provider.calls).toContain('push:origin/develop:false');
    });

    it('pushBranch_whenTheBranchHasNoUpstream_claimsOne', async () => {
      provider.remoteNames = ['origin'];
      await repository.refresh();

      await repository.pushBranch(otherBranch(undefined));

      expect(provider.calls).toContain('push:origin/develop:true');
    });

    it('pushBranch_namesTheBranchInItsToast_notWhicheverIsCheckedOut', async () => {
      await repository.pushBranch(otherBranch('origin/develop'));

      expect(notifications.toasts()[0].title).toBe('Pushed develop');
    });

    it('pullBranch_offTheWorkingTree_fastForwardsFromTheUpstreamInsteadOfMerging', async () => {
      provider.remoteNames = ['origin'];
      await repository.refresh();

      await repository.pullBranch(otherBranch('origin/develop'));

      // A merge needs a working tree, which a branch that is not checked out does not have.
      expect(provider.calls).toContain('fetchRef:origin:develop:develop');
      expect(provider.calls).not.toContain('pull');
    });

    it('pullBranch_forTheCheckedOutBranch_pullsProperly', async () => {
      await repository.pullBranch({
        name: 'main',
        current: true,
        upstream: 'origin/main',
        ahead: 0,
        behind: 1,
        tip: 'c2',
      });

      expect(provider.calls).toContain('pull');
    });

    it('pullBranch_whenTheBranchHasNoUpstream_saysSoRatherThanGuessing', async () => {
      const result: MutationResult = await repository.pullBranch(otherBranch(undefined));

      expect(result.success).toBe(false);
      expect(result.error).toContain('no upstream');
    });

    it('splitsAnUpstreamOnItsRemote_notOnItsFirstSlash', async () => {
      // Branch names contain slashes; only knowing the remotes tells the two apart.
      provider.remoteNames = ['origin'];
      await repository.refresh();

      await repository.pullBranch({
        name: 'feature/thing',
        current: false,
        upstream: 'origin/feature/thing',
        ahead: 0,
        behind: 1,
        tip: 'c1',
      });

      expect(provider.calls).toContain('fetchRef:origin:feature/thing:feature/thing');
    });

    it('syncBranch_fastForwardsThenPushes', async () => {
      provider.remoteNames = ['origin'];
      await repository.refresh();

      await repository.syncBranch(otherBranch('origin/develop'));

      expect(provider.calls.filter((call: string): boolean => call.includes('develop'))).toEqual([
        'fetchRef:origin:develop:develop',
        'push:origin/develop:false',
      ]);
    });

    it('syncBranch_whenTheFastForwardFails_doesNotPush', async () => {
      provider.remoteNames = ['origin'];
      provider.fetchRefResult = { success: false, error: 'Not a fast-forward.' };
      await repository.refresh();

      const result: MutationResult = await repository.syncBranch(otherBranch('origin/develop'));

      expect(result.success).toBe(false);
      expect(provider.calls.some((call: string): boolean => call.startsWith('push:'))).toBe(false);
    });
  });

  describe('sync', () => {
    it('pullsBeforePushing_soThePushIsNotRefusedForBeingBehind', async () => {
      await repository.sync();

      expect(provider.calls.filter((call: string): boolean => call.startsWith('p'))).toEqual([
        'pull',
        'push:origin/main:true',
      ]);
    });

    it('whenThePullFails_stopsThere_ratherThanPublishingAHalfFinishedMerge', async () => {
      provider.failNextPullWith = 'Merge conflict.';

      const result: MutationResult = await repository.sync();

      expect(result.success).toBe(false);
      expect(provider.calls.some((call: string): boolean => call.startsWith('push'))).toBe(false);
    });

    it('whenItSucceeds_raisesOneToastForTheWholeThing', async () => {
      await repository.sync();

      // A sync is one command as far as the user is concerned, so it reports once.
      expect(notifications.toasts().length).toBe(1);
      expect(notifications.toasts()[0].title).toBe('Synced main');
    });

    it('whenThePullFails_reportsItAsTheSyncsFailure', async () => {
      provider.failNextPullWith = 'Merge conflict.';

      await repository.sync();

      const toast: Notification = notifications.toasts()[0];
      expect(toast.severity).toBe('error');
      expect(toast.title).toContain('Sync failed');
      expect(toast.detail).toBe('Merge conflict.');
    });
  });

  describe('tags', () => {
    it('createTag_withNoMessage_createsALightweightTagAtTheCurrentHead', async () => {
      await repository.createTag('v1.0.0');

      expect(provider.calls).toContain('createTag:v1.0.0@HEAD:');
    });

    it('createTag_withAMessage_annotatesItAtTheGivenCommit', async () => {
      await repository.createTag('v1.0.0', 'c2', 'First release');

      expect(provider.calls).toContain('createTag:v1.0.0@c2:First release');
    });

    it('deleteTag_removesItLocally', async () => {
      await repository.deleteTag('v0.9.0');

      expect(provider.calls).toContain('deleteTag:v0.9.0');
    });

    it('deleteTagEverywhere_deletesOnTheRemoteBeforeDeletingLocally', async () => {
      await repository.deleteTagEverywhere('v0.9.0', 'origin');

      // The order is the point: the remote is the step that can fail.
      expect(provider.calls.filter((call: string): boolean => call.includes('Tag'))).toEqual([
        'deleteRemoteTag:origin:v0.9.0',
        'deleteTag:v0.9.0',
      ]);
    });

    it('deleteTagEverywhere_whenTheRemoteRefuses_leavesTheLocalTagAlone', async () => {
      provider.failNextRemoteTagDeleteWith = 'Authentication required.';

      const result: MutationResult = await repository.deleteTagEverywhere('v0.9.0', 'origin');

      // Nothing was lost, so the tag is still there to try again with.
      expect(result.success).toBe(false);
      expect(provider.calls).not.toContain('deleteTag:v0.9.0');
    });

    it('deleteTagEverywhere_whenTheRemoteRefuses_raisesAnErrorToast', async () => {
      provider.failNextRemoteTagDeleteWith = 'Authentication required.';

      await repository.deleteTagEverywhere('v0.9.0', 'origin');

      const toast: Notification = notifications.toasts()[0];
      expect(toast.severity).toBe('error');
      expect(toast.detail).toBe('Authentication required.');
    });

    it('deleteTagEverywhere_whenItSucceeds_namesTheTagAndRemoteInItsToast', async () => {
      await repository.deleteTagEverywhere('v0.9.0', 'origin');

      expect(notifications.toasts()[0].title).toBe('Deleted tag v0.9.0 on origin');
    });

    it('deleteTagEverywhere_whenNoRemoteIsNamed_usesTheDefaultRemote', async () => {
      provider.remoteNames = ['upstream', 'origin'];
      await repository.refresh();

      await repository.deleteTagEverywhere('v0.9.0');

      expect(provider.calls).toContain('deleteRemoteTag:origin:v0.9.0');
    });

    it('defaultBranch_isWhatThePluginNamed (#887)', async () => {
      provider.defaultBranch = 'trunk';

      await repository.refresh();

      expect(repository.defaultBranch()).toBe('trunk');
    });

    it('deleteMergedBranches_forcesEachLocalDelete_andLeavesTheRemoteAloneUnlessAsked (#887)', async () => {
      const deletion: MergedBranchesDeletion = await repository.deleteMergedBranches(
        [
          {
            name: 'squashed',
            merge: { kind: 'pull-request', number: 7 },
            remoteBranch: { remote: 'origin', name: 'squashed', expected: 's1' },
          },
          { name: 'done', merge: { kind: 'local', into: 'main' } },
        ],
        false,
      );

      // Git cannot see a squash merge, so an unforced delete would refuse the branch Studio knows is merged.
      expect(provider.calls.filter((call: string): boolean => call.includes('Branch'))).toEqual([
        'deleteBranch:squashed:true',
        'deleteBranch:done:true',
      ]);
      expect(deletion).toEqual({ deleted: ['squashed', 'done'], deletedOnRemote: [], failed: [] });
      expect(notifications.toasts()[0]).toMatchObject({
        severity: 'success',
        title: 'Deleted merged branches',
        detail: 'squashed, done',
      });
    });

    it('deleteMergedBranches_withRemotes_deletesEachOnTheRemoteFirst (#887)', async () => {
      const deletion: MergedBranchesDeletion = await repository.deleteMergedBranches(
        [
          {
            name: 'feature',
            merge: { kind: 'local', into: 'main' },
            remoteBranch: { remote: 'origin', name: 'feature', expected: 'f1' },
          },
          { name: 'local-only', merge: { kind: 'local', into: 'main' } },
        ],
        true,
      );

      expect(provider.calls.filter((call: string): boolean => call.includes('Branch'))).toEqual([
        'deleteRemoteBranch:origin:feature@f1',
        'deleteBranch:feature:true',
        'deleteBranch:local-only:true',
      ]);
      expect(deletion.deletedOnRemote).toEqual(['origin/feature']);
      expect(notifications.toasts()[0].title).toBe(
        'Deleted merged branches here and on the remote',
      );
    });

    it('deleteMergedBranches_whenTheRemoteRefusesTheLease_keepsThatLocalBranch_andSaysWhy (#887)', async () => {
      // The remote's branch moved since it was found merged, so the leased delete is refused.
      provider.failingRemoteBranches = new Map<string, string>([['locked', 'stale info']]);

      const deletion: MergedBranchesDeletion = await repository.deleteMergedBranches(
        [
          {
            name: 'locked',
            merge: { kind: 'local', into: 'main' },
            remoteBranch: { remote: 'origin', name: 'locked', expected: 'l1' },
          },
          { name: 'done', merge: { kind: 'local', into: 'main' } },
        ],
        true,
      );

      expect(provider.calls).not.toContain('deleteBranch:locked:true');
      expect(deletion.deleted).toEqual(['done']);
      expect(deletion.failed).toEqual([{ name: 'locked', error: 'stale info' }]);
      expect(notifications.toasts()[0]).toMatchObject({
        severity: 'error',
        detail: 'locked: stale info',
      });
    });

    it('deleteMergedBranches_skipsABranchCheckedOutInAnotherWorktree_beforeTouchingTheRemote (#887)', async () => {
      provider.extraBranches = [
        {
          name: 'elsewhere',
          current: false,
          ahead: 0,
          behind: 0,
          tip: 'e1',
          otherWorktree: '/work/other',
        },
      ];
      await repository.refresh();

      const deletion: MergedBranchesDeletion = await repository.deleteMergedBranches(
        [
          {
            name: 'elsewhere',
            merge: { kind: 'local', into: 'main' },
            remoteBranch: { remote: 'origin', name: 'elsewhere', expected: 'e1' },
          },
        ],
        true,
      );

      expect(provider.calls.filter((call: string): boolean => call.includes('Branch'))).toEqual([]);
      expect(deletion.failed).toEqual([
        { name: 'elsewhere', error: 'It is checked out in /work/other.' },
      ]);
    });

    it('pushTag_whenNoRemoteIsNamed_usesTheDefaultRemote', async () => {
      provider.remoteNames = ['upstream', 'origin'];
      await repository.refresh();

      await repository.pushTag('v1.0.0');

      expect(provider.calls).toContain('pushTag:origin:v1.0.0');
    });

    it('pushTag_whenARemoteIsNamed_pushesToThatOne', async () => {
      provider.remoteNames = ['upstream', 'origin'];
      await repository.refresh();

      await repository.pushTag('v1.0.0', 'origin');

      expect(provider.calls).toContain('pushTag:origin:v1.0.0');
    });

    it('pushTag_whenTheRepositoryHasNoRemotes_fallsBackToOrigin', async () => {
      await repository.pushTag('v1.0.0');

      expect(provider.calls).toContain('pushTag:origin:v1.0.0');
    });

    it('pushTag_whenItSucceeds_namesTheTagInItsToast', async () => {
      await repository.pushTag('v1.0.0');

      const toast: Notification = notifications.toasts()[0];
      expect(toast.severity).toBe('success');
      expect(toast.title).toBe('Pushed tag v1.0.0');
    });

    it('pushAllTags_whenItSucceeds_saysSoInItsToast', async () => {
      await repository.pushAllTags();

      expect(notifications.toasts()[0].title).toBe('Pushed all tags');
    });

    it('pushTag_whenItFails_raisesAnErrorToastRatherThanFailingSilently', async () => {
      provider.failNextTagPushWith = 'Authentication required.';

      await repository.pushTag('v1.0.0');

      const toast: Notification = notifications.toasts()[0];
      expect(toast.severity).toBe('error');
      expect(toast.detail).toBe('Authentication required.');
    });
  });

  describe('checkoutRef', () => {
    it('fetchesTheRefIntoALocalBranch_thenChecksItOut', async () => {
      await repository.checkoutRef('origin', 'refs/pull/7/head', 'feature/thing');

      expect(provider.calls).toContain('fetchRef:origin:refs/pull/7/head:feature/thing');
      expect(provider.calls).toContain('checkout:feature/thing');
    });

    it('doesNotCheckOut_whenTheFetchFailed', async () => {
      // Checking out after a failed fetch would land on whatever that branch name happened to mean
      // locally, which is not what the user asked for.
      provider.fetchRefResult = { success: false, error: 'no such ref' };

      const result: MutationResult = await repository.checkoutRef(
        'origin',
        'refs/pull/9/head',
        'x',
      );

      expect(result.success).toBe(false);
      expect(provider.calls).not.toContain('checkout:x');
    });
  });
});

describe('Repository visibility gating', () => {
  it('setActive_whileHidden_defersExternalRefreshesAndReplaysTheStrongestKindOnReactivation', async () => {
    // The repository model is the expensive crawl (status, refs, log, stashes, graph) and feeds
    // panels nobody can see while its tab is hidden; watch-driven refreshes defer and settle once.
    let watchCallback: ((event: DirectoryChangeEvent) => void) | null = null;
    let commitReads: number = 0;
    class CountingProvider extends FakeProvider {
      public override getCommits(): Promise<GitCommit[]> {
        commitReads += 1;
        return super.getCommits();
      }
    }
    TestBed.configureTestingModule({
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: {
            create: (root: string): SourceControlProvider => new CountingProvider(root),
          },
        },
        {
          provide: DirectoryWatch,
          useValue: {
            watch: (
              _root: string,
              onChange: (event: DirectoryChangeEvent) => void,
            ): (() => void) => {
              watchCallback = onChange;
              return (): void => undefined;
            },
          },
        },
      ],
    });
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
    const readsAfterBind: number = commitReads;

    // A .git-touching burst while hidden: nothing runs, not even after the debounce window.
    repository.setActive(false);
    watchCallback!({ root: '/repo', directories: ['/repo/.git'], overflow: false });
    await new Promise((resolve: (value: void) => void): void => {
      setTimeout(resolve, 600);
    });
    expect(commitReads).toBe(readsAfterBind);

    // Reactivation replays the deferred full refresh exactly once.
    repository.setActive(true);
    await new Promise((resolve: (value: void) => void): void => {
      setTimeout(resolve, 600);
    });
    expect(commitReads).toBe(readsAfterBind + 1);
  });
});

describe('Repository linked worktrees (#1677)', () => {
  it('aLinkedWorktreesOwnGitDirectory_isWatchedToo_andAChangeThereReadsEverything', async () => {
    const watched: Map<string, (event: DirectoryChangeEvent) => void> = new Map<
      string,
      (event: DirectoryChangeEvent) => void
    >();
    const released: string[] = [];
    let commitReads: number = 0;
    class LinkedProvider extends FakeProvider {
      public override getWorktrees(): Promise<VcsWorktree[]> {
        return Promise.resolve([
          { path: '/repo', branch: 'main', head: 'a', main: true, locked: false, prunable: false },
          {
            path: '/repo/.studio/worktrees/fix',
            branch: 'fix',
            head: 'b',
            main: false,
            locked: false,
            prunable: false,
            gitDir: '/repo/.git/worktrees/fix',
          },
        ]);
      }

      public override getCommits(): Promise<GitCommit[]> {
        commitReads += 1;
        return super.getCommits();
      }
    }
    TestBed.configureTestingModule({
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new LinkedProvider(root) },
        },
        {
          provide: DirectoryWatch,
          useValue: {
            watch: (
              root: string,
              onChange: (event: DirectoryChangeEvent) => void,
            ): (() => void) => {
              watched.set(root, onChange);
              return (): void => void released.push(root);
            },
          },
        },
      ],
    });
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo/.studio/worktrees/fix', name: 'fix', trust: 'trusted' });
    await repository.refresh();
    const reads: number = commitReads;

    expect([...watched.keys()]).toEqual([
      '/repo/.studio/worktrees/fix',
      '/repo/.git/worktrees/fix',
    ]);

    watched.get('/repo/.git/worktrees/fix')?.({
      root: '/repo/.git/worktrees/fix',
      directories: ['/repo/.git/worktrees/fix'],
      overflow: false,
    });
    await new Promise((resolve: (value: void) => void): void => {
      setTimeout(resolve, 600);
    });
    expect(commitReads).toBe(reads + 1);

    await repository.close();
    expect(released).toContain('/repo/.git/worktrees/fix');
  });
});

describe('Repository capabilities', () => {
  it('supports_isTrueWhileUnknown_thenFollowsWhatThePluginConfirmed', async () => {
    let answer: (value: RepositoryCapabilities | null) => void = (): void => undefined;
    TestBed.configureTestingModule({
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new FakeProvider(root) },
        },
        {
          provide: SourceControl,
          useValue: {
            client: {
              describe: (): Promise<RepositoryCapabilities | null> =>
                new Promise<RepositoryCapabilities | null>(
                  (resolve: (value: RepositoryCapabilities | null) => void): void => {
                    answer = resolve;
                  },
                ),
            },
          },
        },
      ],
    });
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });

    // Not yet known: nothing is hidden for a plugin that is merely slow to answer.
    expect(repository.supports('stash')).toBe(true);

    answer({ pluginId: 'onixlabs.git', displayName: 'Git', capabilities: ['tags', 'remotes'] });
    await Promise.resolve();
    await Promise.resolve();

    expect(repository.supports('tags')).toBe(true);
    expect(repository.supports('stash')).toBe(false);
  });
});

describe('Repository history (#882)', () => {
  /**
   * The history's requests, and how many commits the repository has to give.
   */
  let reads: { limit: number; all: boolean; path?: string }[];
  let total: number;

  /**
   * A provider holding a long linear history, recording what each read asks for.
   */
  class HistoryProvider extends FakeProvider {
    public override getCommits(
      limit: number = 500,
      all: boolean = false,
      path?: string,
    ): Promise<GitCommit[]> {
      reads.push({ limit, all, ...(path === undefined ? {} : { path }) });
      const count: number = Math.min(limit, total);
      return Promise.resolve(
        Array.from({ length: count }, (_: unknown, index: number): GitCommit => {
          const commit: GitCommit = makeCommit(
            `c${index}`,
            index + 1 < total ? [`c${index + 1}`] : [],
          );
          return index === 0 ? { ...commit, refs: [{ name: 'HEAD', kind: 'head' }] } : commit;
        }),
      );
    }
  }

  /**
   * Binds a repository whose plugin confirmed the given capabilities, and waits for its first read.
   * @param capabilities The capabilities.
   * @returns Returns the repository.
   */
  async function bound(capabilities: readonly string[]): Promise<Repository> {
    TestBed.configureTestingModule({
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new HistoryProvider(root) },
        },
        {
          provide: SourceControl,
          useValue: {
            client: {
              describe: (): Promise<RepositoryCapabilities | null> =>
                Promise.resolve({
                  pluginId: 'onixlabs.git',
                  displayName: 'Git',
                  capabilities,
                } as RepositoryCapabilities),
            },
          },
        },
      ],
    });
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
    return repository;
  }

  beforeEach(() => {
    reads = [];
    total = 1200;
    localStorage.removeItem('repository.historyScope');
  });

  it('showHistoryOf_narrowsEveryReadToThePath_untilCleared', async () => {
    // #1044: Show History from an explorer. Load More and refreshes keep to the path.
    const repository: Repository = await bound(['pathHistory']);

    await repository.showHistoryOf('src/a.ts');
    expect(repository.historyPath()).toBe('src/a.ts');
    expect(reads.at(-1)).toEqual({ limit: 500, all: false, path: 'src/a.ts' });
    await repository.loadMoreHistory();
    expect(reads.at(-1)).toEqual({ limit: 1000, all: false, path: 'src/a.ts' });
    await repository.refresh();
    expect(reads.at(-1)?.path).toBe('src/a.ts');

    await repository.clearHistoryPath();
    expect(repository.historyPath()).toBeNull();
    expect(reads.at(-1)).toEqual({ limit: 500, all: false });
  });

  it('bind_startsWithTheWholeHistory_evenAfterAPathWasShown', async () => {
    const repository: Repository = await bound(['pathHistory']);
    await repository.showHistoryOf('src/a.ts');

    repository.bind({ root: '/other', name: 'other', trust: 'trusted' });

    expect(repository.historyPath()).toBeNull();
  });

  it('readsOnePage_andSaysThereMayBeMore_whenItStoppedAtTheLimit', async () => {
    const repository: Repository = await bound([]);

    expect(reads.at(-1)).toEqual({ limit: 500, all: false });
    expect(repository.commits().length).toBe(500);
    expect(repository.hasMoreHistory()).toBe(true);
  });

  it('loadMore_readsAnotherPage_untilTheHistoryRunsOut', async () => {
    const repository: Repository = await bound([]);

    await repository.loadMoreHistory();
    expect(reads.at(-1)?.limit).toBe(1000);
    expect(repository.commits().length).toBe(1000);

    await repository.loadMoreHistory();
    expect(repository.commits().length).toBe(1200);
    expect(repository.hasMoreHistory()).toBe(false);
  });

  it('allBranches_isReadWhenThePluginCanReadThem_andIsRemembered', async () => {
    const repository: Repository = await bound(['allBranchHistory']);

    repository.setHistoryScope('all');
    await Promise.resolve();

    expect(reads.at(-1)).toEqual({ limit: 500, all: true });
    expect(localStorage.getItem('repository.historyScope')).toBe('all');
  });

  it('allBranches_isNotAskedOfAPluginThatCannotReadThem', async () => {
    const repository: Repository = await bound([]);

    repository.setHistoryScope('all');
    await Promise.resolve();

    expect(reads.at(-1)).toEqual({ limit: 500, all: false });
  });

  it('aNewScope_startsFromTheFirstPageAgain', async () => {
    const repository: Repository = await bound(['allBranchHistory']);
    await repository.loadMoreHistory();

    repository.setHistoryScope('all');
    await Promise.resolve();

    expect(reads.at(-1)?.limit).toBe(500);
  });

  it('headCommit_isTheCommitHeadPointsAt', async () => {
    const repository: Repository = await bound([]);

    expect(repository.headCommit()).toBe('c0');
  });
});

describe('Repository graph colours (#882)', () => {
  it('aBranchLine_takesItsBranchsColour_andAMergeLine_theMergedBranchs', async () => {
    // m merges b into a; b branched from base. Both lines between the lanes run down b's lane.
    class ForkProvider extends FakeProvider {
      public override getCommits(): Promise<GitCommit[]> {
        return Promise.resolve([
          makeCommit('m', ['a', 'b']),
          makeCommit('b', ['base']),
          makeCommit('a', ['base']),
          makeCommit('base', []),
        ]);
      }
    }
    TestBed.configureTestingModule({
      providers: [
        Repository,
        {
          provide: SourceControlProviders,
          useValue: { create: (root: string): SourceControlProvider => new ForkProvider(root) },
        },
      ],
    });
    const repository: Repository = TestBed.inject(Repository);
    repository.bind({ root: '/repo', name: 'repo', trust: 'trusted' });
    await repository.refresh();
    const node: (id: string) => GraphNode = (id: string): GraphNode =>
      repository.graph().find((candidate: GraphNode): boolean => candidate.id === id)!;

    const branchLine: GraphNode['edges'][number] = node('b').edges[0];
    const mergeLine: GraphNode['edges'][number] = node('m').edges[1];

    expect(node('b').color).not.toBe(node('base').color);
    expect(branchLine).toMatchObject({ merge: false, color: node('b').color });
    expect(mergeLine).toMatchObject({ merge: true, color: node('b').color });
    expect(node('m').edges[0]).toMatchObject({ merge: false, color: node('m').color });
  });
});
