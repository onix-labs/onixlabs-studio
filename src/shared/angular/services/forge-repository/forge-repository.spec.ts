import type { HostingListOptions } from '@shared/api/hosting-protocol';
import { Settings } from '@shared/angular/services/settings/settings';
import { vi } from 'vitest';
import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Forge } from '@shared/angular/services/forge/forge';
import { Repository, RepositoryPush } from '@shared/angular/services/repository/repository';
import {
  NotificationRequest,
  Notifications,
} from '@shared/angular/services/notifications/notifications';
import { Shell } from '@shared/angular/services/shell/shell';
import { GitRemote } from '@shared/angular/services/repository/repository-data';
import { MutationResult } from '@shared/angular/services/source-control/source-control-provider';
import {
  ForgeIssue,
  ForgePullRequest,
  ForgeRepositoryCapabilities,
  ForgeRepositoryRef,
  ForgeResult,
  ForgeWorkflowRun,
} from '@shared/api/forge-types';
import { ForgeRepository, ForgeSection } from './forge-repository';

/**
 * The repository the fake forge detects.
 */
const REFERENCE: ForgeRepositoryRef = {
  provider: 'GitHub',
  host: 'github.com',
  owner: 'onix-labs',
  name: 'onixlabs-studio',
};

/**
 * Builds a pull request.
 * @param overrides The fields to vary.
 * @returns Returns the pull request.
 */
function pullRequest(overrides: Partial<ForgePullRequest> = {}): ForgePullRequest {
  return {
    number: 7,
    title: 'Add the thing',
    author: 'matthew',
    url: 'https://github.com/onix-labs/onixlabs-studio/pull/7',
    draft: false,
    headRef: 'feature/thing',
    fetchRef: 'refs/pull/7/head',
    checks: 'succeeded',
    ...overrides,
  };
}

/**
 * Builds a workflow run.
 * @param overrides The fields to vary.
 * @returns Returns the run.
 */
function run(overrides: Partial<ForgeWorkflowRun> = {}): ForgeWorkflowRun {
  return {
    id: '99',
    name: 'CI',
    status: 'succeeded',
    url: 'https://github.com/onix-labs/onixlabs-studio/actions/runs/99',
    branch: 'main',
    event: 'push',
    startedAt: '2026-08-24T10:00:00Z',
    ...overrides,
  };
}

/**
 * A recording stand-in for the forge client.
 */
class FakeForge {
  public readonly isAvailable: boolean = true;

  /**
   * Holds the remote URLs {@link detect} was asked about, in order.
   */
  public readonly detected: string[] = [];

  /**
   * Holds the URLs that resolve to a forge repository; anything else resolves to null.
   */
  public forgeUrls: readonly string[] = ['https://github.com/onix-labs/onixlabs-studio.git'];

  /**
   * Holds what {@link pullRequests} resolves to.
   */
  public pullRequestResult: ForgeResult<readonly ForgePullRequest[]> = {
    ok: true,
    value: [pullRequest()],
  };

  public detect(remoteUrl: string): Promise<ForgeRepositoryRef | null> {
    this.detected.push(remoteUrl);
    return Promise.resolve(this.forgeUrls.includes(remoteUrl) ? REFERENCE : null);
  }

  /**
   * Holds what {@link describe} says the repository allows, or null for no plugin.
   */
  public capabilities: ForgeRepositoryCapabilities | null = {
    provider: 'GitHub',
    capabilities: ['pullRequests', 'issues', 'ciRuns', 'ciRerun', 'ciCancel'],
    closeReasons: [],
  };

  public describe(): Promise<ForgeRepositoryCapabilities | null> {
    return Promise.resolve(this.capabilities);
  }

  /**
   * Counts the reads of each section, so the poll can be observed.
   */
  public readonly readCounts: { pullRequests: number } = { pullRequests: 0 };

  /**
   * Holds the list options each list read was made with, by list.
   */
  public readonly options: Record<string, HostingListOptions[]> = {
    pullRequests: [],
    issues: [],
    runs: [],
  };

  public pullRequests(
    _reference?: ForgeRepositoryRef,
    options: HostingListOptions = {},
  ): Promise<ForgeResult<readonly ForgePullRequest[]>> {
    this.options['pullRequests'].push(options);
    this.readCounts.pullRequests += 1;
    return Promise.resolve(this.pullRequestResult);
  }

  /**
   * Holds what {@link issues} resolves to.
   */
  public issueResult: ForgeResult<readonly ForgeIssue[]> = {
    ok: true,
    value: [
      {
        number: 12,
        title: 'Something is broken',
        author: 'matthew',
        url: 'https://github.com/onix-labs/onixlabs-studio/issues/12',
        labels: ['bug'],
        assignees: [],
        state: 'open',
        body: '',
        createdAt: '2026-08-01T10:00:00Z',
        updatedAt: '2026-08-01T10:00:00Z',
        commentCount: 0,
      },
    ],
  };

  /**
   * Holds what {@link workflowRuns} resolves to.
   */
  public runResult: ForgeResult<readonly ForgeWorkflowRun[]> = { ok: true, value: [run()] };

  /**
   * Holds the run commands issued, in order.
   */
  public readonly commands: string[] = [];

  public issues(
    _reference?: ForgeRepositoryRef,
    options: HostingListOptions = {},
  ): Promise<ForgeResult<readonly ForgeIssue[]>> {
    this.options['issues'].push(options);
    return Promise.resolve(this.issueResult);
  }

  public workflowRuns(
    _reference?: ForgeRepositoryRef,
    options: HostingListOptions = {},
  ): Promise<ForgeResult<readonly ForgeWorkflowRun[]>> {
    this.options['runs'].push(options);
    return Promise.resolve(this.runResult);
  }

  public rerunWorkflowRun(_: ForgeRepositoryRef, runId: number): Promise<ForgeResult<void>> {
    this.commands.push(`rerun:${runId}`);
    return Promise.resolve({ ok: true, value: undefined });
  }

  public cancelWorkflowRun(_: ForgeRepositoryRef, runId: number): Promise<ForgeResult<void>> {
    this.commands.push(`cancel:${runId}`);
    return Promise.resolve({ ok: true, value: undefined });
  }

  public setIssueState(
    _: ForgeRepositoryRef,
    issueNumber: number,
    state: 'open' | 'closed',
    reason?: string,
  ): Promise<ForgeResult<ForgeIssue>> {
    this.commands.push(`${state}:${issueNumber}${reason === undefined ? '' : `:${reason}`}`);
    return Promise.resolve({
      ok: true,
      value: {
        number: issueNumber,
        title: 'Something is broken',
        author: 'matthew',
        url: `https://github.com/onix-labs/onixlabs-studio/issues/${issueNumber}`,
        labels: [],
        assignees: [],
        state,
        body: '',
        createdAt: '2026-08-01T10:00:00Z',
        updatedAt: '2026-10-13T10:00:00Z',
        commentCount: 0,
      },
    });
  }
}

/**
 * A stand-in for this view's repository.
 */
class FakeRepository {
  public readonly remotes: WritableSignal<readonly GitRemote[]> = signal<readonly GitRemote[]>([]);
  public readonly bound: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Holds the arguments of each {@link checkoutRef} call.
   */
  public readonly checkouts: { remote: string; sourceRef: string; local: string }[] = [];

  public isBound(): boolean {
    return this.bound();
  }

  public readonly current: WritableSignal<string> = signal<string>('main');

  /**
   * Holds the last push from Studio, as the repository reports it.
   */
  public readonly lastPush: WritableSignal<RepositoryPush | null> = signal<RepositoryPush | null>(
    null,
  );

  public currentBranch(): { readonly name: string } | undefined {
    return { name: this.current() };
  }

  public checkoutRef(remote: string, sourceRef: string, local: string): Promise<MutationResult> {
    this.checkouts.push({ remote, sourceRef, local });
    return Promise.resolve({ success: true });
  }
}

describe('ForgeRepository', () => {
  let forge: FakeForge;
  let repository: FakeRepository;
  let service: ForgeRepository;
  let raised: NotificationRequest[];

  beforeEach(() => {
    forge = new FakeForge();
    repository = new FakeRepository();
    raised = [];
    TestBed.configureTestingModule({
      providers: [
        ForgeRepository,
        { provide: Forge, useValue: forge },
        { provide: Repository, useValue: repository },
        {
          provide: Notifications,
          useValue: { notify: (request: NotificationRequest): number => raised.push(request) },
        },
        { provide: Shell, useValue: { openExternal: (): Promise<void> => Promise.resolve() } },
      ],
    });
    service = TestBed.inject(ForgeRepository);
  });

  describe('CI for a push from Studio (#1495)', () => {
    /**
     * Starts the watch on a push of main, made at the given time, once the forge is known.
     * @param at When the push began.
     */
    async function pushed(at: string): Promise<void> {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(at));
      TestBed.inject(Settings).set('versionControl.hostingRefreshSeconds', 60);
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
      await service.detect();
      repository.lastPush.set({ root: '/repo', branch: 'main', startedAt: Date.now() });
      TestBed.tick();
    }

    afterEach(() => {
      service.dispose();
      vi.useRealTimers();
    });

    it('aRunThatFails_popsUpWithOpenRunAndReRun', async () => {
      await pushed('2026-11-18T10:00:00Z');
      forge.runResult = {
        ok: true,
        value: [run({ status: 'running', startedAt: '2026-11-18T10:00:20Z' })],
      };
      await vi.advanceTimersByTimeAsync(60_000);
      expect(raised).toEqual([]);

      forge.runResult = {
        ok: true,
        value: [run({ status: 'failed', startedAt: '2026-11-18T10:00:20Z' })],
      };
      await vi.advanceTimersByTimeAsync(60_000);

      expect(raised).toHaveLength(1);
      expect(raised[0]).toMatchObject({ title: 'CI failed on main — CI', type: 'ci.failed' });
      expect(raised[0].actions?.map((action) => action.label)).toEqual(['Open Run', 'Re-run']);
      // Every run finished: the watch is over, and reads nothing more.
      const reads: number = forge.options['runs'].length;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(forge.options['runs']).toHaveLength(reads);
    });

    it('aRunThatPasses_isRecorded_once', async () => {
      await pushed('2026-11-18T10:00:00Z');
      forge.runResult = {
        ok: true,
        value: [run({ status: 'succeeded', startedAt: '2026-11-18T10:00:20Z' })],
      };

      await vi.advanceTimersByTimeAsync(3 * 60_000);

      expect(raised).toEqual([expect.objectContaining({ type: 'ci.passed' })]);
    });

    it('runsFromBeforeThePush_areNotItsRuns', async () => {
      await pushed('2026-11-18T10:00:00Z');
      forge.runResult = {
        ok: true,
        value: [run({ status: 'failed', startedAt: '2026-11-18T09:00:00Z' })],
      };

      await vi.advanceTimersByTimeAsync(60_000);

      expect(raised).toEqual([]);
    });

    it('aPushThatStartsNoRun_isGivenUpOn', async () => {
      await pushed('2026-11-18T10:00:00Z');
      forge.runResult = { ok: true, value: [] };

      await vi.advanceTimersByTimeAsync(11 * 60_000);
      const reads: number = forge.options['runs'].length;
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      expect(forge.options['runs']).toHaveLength(reads);
    });

    it('aRefreshIntervalOfOff_watchesNothing', async () => {
      vi.useFakeTimers();
      TestBed.inject(Settings).set('versionControl.hostingRefreshSeconds', 0);
      repository.lastPush.set({ root: '/repo', branch: 'main', startedAt: Date.now() });
      TestBed.tick();

      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(forge.options['runs']).toEqual([]);
    });
  });

  afterEach(() => {
    localStorage.removeItem('settings');
  });

  describe('list options (#1233)', () => {
    beforeEach(() => {
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
    });

    it('readsTheListSize_ofOpenItems_byDefault', async () => {
      await service.loadPullRequests();
      await service.loadIssues();
      await service.loadWorkflowRuns();

      expect(forge.options['pullRequests'][0]).toEqual({ limit: 50, state: 'open' });
      expect(forge.options['issues'][0]).toEqual({ limit: 50, state: 'open' });
      expect(forge.options['runs'][0]).toEqual({ limit: 50 });
    });

    it('loadMore_asksForAnotherPage', async () => {
      TestBed.inject(Settings).set('versionControl.hostingListSize', 25);

      await service.loadMore('issues');

      expect(forge.options['issues'].at(-1)).toEqual({ limit: 50, state: 'open' });
    });

    it('setListState_showsAllForTheSession_withoutChangingTheSetting', async () => {
      await service.setListState('all');

      expect(service.listState()).toBe('all');
      expect(forge.options['pullRequests'].at(-1)?.state).toBe('all');
      expect(forge.options['issues'].at(-1)?.state).toBe('all');
      expect(TestBed.inject(Settings).get('versionControl.pullRequestAndIssueStates')).toBe('open');
    });

    it('ciRunsScope_currentBranch_asksForThatBranchsRuns', async () => {
      TestBed.inject(Settings).set('versionControl.ciRunsScope', 'branch');
      repository.current.set('feature/x');

      await service.loadWorkflowRuns();

      expect(forge.options['runs'][0]).toEqual({ limit: 50, branch: 'feature/x' });
    });
  });

  describe('detect', () => {
    it('resolvesTheRepositoryFromARemote', async () => {
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);

      await expect(service.detect()).resolves.toEqual(REFERENCE);
      expect(service.repositoryRef()).toEqual(REFERENCE);
      expect(service.hasForge()).toBe(true);
    });

    it('readsWhatTheRepositoryAllows_andSupportsEverythingUntilItKnows', async () => {
      forge.capabilities = {
        provider: 'GitHub',
        capabilities: ['pullRequests', 'ciRuns'],
        closeReasons: [],
      };
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
      // Nothing known yet: a control should not flicker away while the answer is fetched.
      expect(service.supports('issues')).toBe(true);

      await service.detect();
      await Promise.resolve();

      expect(service.supports('pullRequests')).toBe(true);
      expect(service.supports('issues')).toBe(false);
    });

    it('detectsOnItsOwn_whenTheRemotesChange', async () => {
      // The forge sections appear as soon as a plugin can serve them, without being opened first.
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
      TestBed.tick();
      await Promise.resolve();

      expect(forge.detected).toContain('https://github.com/onix-labs/onixlabs-studio.git');
      expect(service.hasForge()).toBe(true);
    });

    it('prefersOrigin_whenSeveralRemotesResolve', async () => {
      // A fork has both; the pull requests a contributor cares about are on the one they push to.
      forge.forgeUrls = ['https://github.com/a/b.git', 'https://github.com/c/d.git'];
      repository.remotes.set([
        { name: 'upstream', url: 'https://github.com/c/d.git', branches: [] },
        { name: 'origin', url: 'https://github.com/a/b.git', branches: [] },
      ]);

      await service.detect();

      expect(forge.detected[0]).toBe('https://github.com/a/b.git');
    });

    it('skipsARemoteWithNoUrl', async () => {
      // A stale refs/remotes entry for a removed remote carries no URL.
      repository.remotes.set([
        { name: 'gone', url: '', branches: [{ name: 'gone/old', commit: 'c1' }] },
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);

      await service.detect();

      expect(forge.detected).toEqual(['https://github.com/onix-labs/onixlabs-studio.git']);
    });

    it('resolvesNull_whenNoRemoteIsOnASupportedForge', async () => {
      repository.remotes.set([
        { name: 'origin', url: 'https://git.example.com/a/b.git', branches: [] },
      ]);

      await expect(service.detect()).resolves.toBeNull();
      expect(service.hasForge()).toBe(false);
    });

    it('resolvesNull_forARepositoryWithNoRemotes', async () => {
      await expect(service.detect()).resolves.toBeNull();
    });
  });

  describe('loadPullRequests', () => {
    beforeEach(() => {
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
    });

    it('readsThePullRequests', async () => {
      await service.loadPullRequests();

      const section: ForgeSection<ForgePullRequest> = service.pullRequests();
      expect(section.state).toBe('ready');
      expect(section.items.map((pull: ForgePullRequest): number => pull.number)).toEqual([7]);
      expect(section.message).toBeNull();
    });

    it('loadMergedPullRequests_readsEveryState_andKeepsOnlyTheMergedOnes (#887)', async () => {
      forge.pullRequestResult = {
        ok: true,
        value: [
          { ...pullRequest(), number: 1, state: 'open' },
          { ...pullRequest(), number: 2, state: 'merged' },
          { ...pullRequest(), number: 3, state: 'closed' },
        ],
      };

      await service.loadMergedPullRequests();

      expect(forge.options['pullRequests'].at(-1)).toEqual({ limit: 100, state: 'all' });
      expect(
        service.mergedPullRequests().map((pull: ForgePullRequest): number => pull.number),
      ).toEqual([2]);
    });

    it('loadRecentIssues_readsOnePageOfEveryState (#1679)', async () => {
      await service.loadRecentIssues();

      expect(forge.options['issues'].at(-1)).toEqual({ limit: 100, state: 'all' });
      expect(service.recentIssues().map((issue: ForgeIssue): number => issue.number)).toEqual([12]);
      // Its own list: the Issues section is not touched.
      expect(service.issues().items).toEqual([]);
    });

    it('reportsNoForge_whenTheRemoteIsNotOnOne', async () => {
      forge.forgeUrls = [];

      await service.loadPullRequests();

      expect(service.pullRequests().state).toBe('no-forge');
      expect(service.pullRequests().message).toContain('supported forge');
    });

    it('reportsNoRepository_whenNothingIsOpen', async () => {
      repository.bound.set(false);

      await service.loadPullRequests();

      expect(service.pullRequests().state).toBe('no-repository');
    });

    it('keepsUnauthorizedDistinctFromAnyOtherFailure', async () => {
      // The two are answered differently: one by signing in, the other by trying again.
      forge.pullRequestResult = { ok: false, error: 'Rejected', unauthorized: true };
      await service.loadPullRequests();
      expect(service.pullRequests().state).toBe('unauthorized');

      forge.pullRequestResult = { ok: false, error: 'Offline', unauthorized: false };
      await service.loadPullRequests();
      expect(service.pullRequests().state).toBe('error');
      expect(service.pullRequests().message).toBe('Offline');
    });

    it('reportsReadyWithNoItems_whenThereAreNoOpenPullRequests', async () => {
      // "The forge says there are none" is a different thing from "the read failed", and only the
      // result type can tell them apart — an empty list cannot.
      forge.pullRequestResult = { ok: true, value: [] };

      await service.loadPullRequests();

      expect(service.pullRequests().state).toBe('ready');
      expect(service.pullRequests().items).toEqual([]);
    });

    it('detectsOnce_thenReusesTheReference', async () => {
      await service.loadPullRequests();
      await service.loadPullRequests();

      expect(forge.detected.length).toBe(1);
    });
  });

  describe('checkout', () => {
    beforeEach(async () => {
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
      await service.detect();
    });

    it('fetchesTheForgesHeadRef_ratherThanCheckingOutABranchName', async () => {
      // A pull request from a fork has its branch in the contributor's repository, not this one; the
      // head ref is the only thing reachable from here.
      await service.checkout(pullRequest());

      expect(repository.checkouts).toEqual([
        { remote: 'origin', sourceRef: 'refs/pull/7/head', local: 'feature/thing' },
      ]);
    });

    it('namesTheLocalBranchAfterTheNumber_whenTheForgeGaveNoHeadRef', async () => {
      await service.checkout(pullRequest({ number: 9, headRef: '' }));

      expect(repository.checkouts[0].local).toBe('pr-9');
    });

    it('failsWithoutTouchingGit_whenNoForgeWasDetected', async () => {
      service.reset();

      const result: MutationResult = await service.checkout(pullRequest());

      expect(result.success).toBe(false);
      expect(repository.checkouts).toEqual([]);
    });
  });

  it('reset_clearsEverythingRead', async () => {
    repository.remotes.set([
      { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
    ]);
    await service.loadPullRequests();
    expect(service.pullRequests().state).toBe('ready');

    service.reset();

    expect(service.repositoryRef()).toBeNull();
    expect(service.hasForge()).toBe(false);
    expect(service.pullRequests().state).toBe('no-repository');
  });

  describe('issues and workflow runs', () => {
    beforeEach(() => {
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
    });

    it('readsTheIssues', async () => {
      await service.loadIssues();

      expect(service.issues().state).toBe('ready');
      expect(service.issues().items.map((issue: ForgeIssue): number => issue.number)).toEqual([12]);
    });

    it('readsTheWorkflowRuns', async () => {
      await service.loadWorkflowRuns();

      expect(service.workflowRuns().state).toBe('ready');
      expect(
        service.workflowRuns().items.map((entry: ForgeWorkflowRun): string => entry.id),
      ).toEqual(['99']);
    });

    it('everySectionReportsTheSameUnhappyState', async () => {
      // A section that said "no forge" differently from its neighbours would be a puzzle rather than
      // a panel, which is why all three share one loader.
      forge.forgeUrls = [];

      await Promise.all([
        service.loadPullRequests(),
        service.loadIssues(),
        service.loadWorkflowRuns(),
      ]);

      expect(service.pullRequests().state).toBe('no-forge');
      expect(service.issues().state).toBe('no-forge');
      expect(service.workflowRuns().state).toBe('no-forge');
    });

    it('rerun_issuesTheCommandAndReReadsTheRuns', async () => {
      await service.loadWorkflowRuns();
      forge.runResult = { ok: true, value: [run({ id: '100', status: 'queued' })] };

      await service.rerun(run());

      expect(forge.commands).toEqual(['rerun:99']);
      // The forge starts a NEW run, so the list is what shows the result.
      expect(
        service.workflowRuns().items.map((entry: ForgeWorkflowRun): string => entry.id),
      ).toEqual(['100']);
    });

    it('cancel_issuesTheCommand', async () => {
      await service.loadWorkflowRuns();

      await service.cancel(run({ id: '42' }));

      expect(forge.commands).toEqual(['cancel:42']);
    });

    it('setIssueState_closesTheIssueAndReReadsTheList', async () => {
      await service.loadIssues();
      forge.issueResult = { ok: true, value: [] };

      const result: ForgeResult<ForgeIssue> = await service.setIssueState(
        12,
        'closed',
        'completed',
      );

      expect(forge.commands).toEqual(['closed:12:completed']);
      expect(result.ok && result.value.state).toBe('closed');
      // The section lists open issues, so a closed one leaves it.
      expect(service.issues().items).toEqual([]);
    });

    it('issueWrites_failWithoutTouchingTheForge_whenNoRepositoryWasDetected', async () => {
      expect((await service.setIssueState(12, 'closed')).ok).toBe(false);
      expect(forge.commands).toEqual([]);
    });

    it('runCommands_failWithoutTouchingTheForge_whenNoRepositoryWasDetected', async () => {
      const result: ForgeResult<void> = await service.rerun(run());

      expect(result.ok).toBe(false);
      expect(forge.commands).toEqual([]);
    });
  });

  describe('staleness, the rate limit, and polling', () => {
    beforeEach(() => {
      repository.remotes.set([
        { name: 'origin', url: 'https://github.com/onix-labs/onixlabs-studio.git', branches: [] },
      ]);
    });

    it('keepsTheLastGoodDataWhenAReadFails_ratherThanBlanking', async () => {
      // Pull requests read a minute ago are still the best answer available; losing them because the
      // network blinked tells the user less than leaving them up does.
      await service.loadPullRequests();
      expect(service.pullRequests().items.length).toBe(1);

      forge.pullRequestResult = { ok: false, error: 'Offline', unauthorized: false };
      await service.loadPullRequests();

      expect(service.pullRequests().state).toBe('error');
      expect(service.pullRequests().items.length).toBe(1);
      expect(service.pullRequests().stale).toBe(true);
    });

    it('clearsOnAnAuthenticationFailure_becauseTheCredentialCanNoLongerSeeIt', async () => {
      await service.loadPullRequests();

      forge.pullRequestResult = { ok: false, error: 'Rejected', unauthorized: true };
      await service.loadPullRequests();

      expect(service.pullRequests().items).toEqual([]);
      expect(service.pullRequests().stale).toBe(false);
    });

    it('reportsRateLimited_distinctlyFromAnyOtherFailure_andSaysHowLong', async () => {
      await service.loadPullRequests();
      forge.pullRequestResult = {
        ok: false,
        error: 'Rate limit exhausted.',
        unauthorized: false,
        retryAt: Date.now() + 12 * 60_000,
      };

      await service.loadPullRequests();

      expect(service.pullRequests().state).toBe('rate-limited');
      expect(service.pullRequests().message).toContain('12 minutes');
      // Still showing what it had, since none of it stopped being true.
      expect(service.pullRequests().items.length).toBe(1);
    });

    it('doesNotBlankWhileLoading', async () => {
      // A poll that emptied the section for the length of a request would make an idle panel flicker.
      await service.loadPullRequests();
      forge.pullRequestResult = { ok: true, value: [pullRequest()] };

      const pending: Promise<void> = service.loadPullRequests();
      // Read mid-flight: the section is loading, and still holding what it had.
      const duringLoad: number = service.pullRequests().items.length;
      await pending;

      expect(duringLoad).toBe(1);
    });

    it('pollsNothingUntilASectionIsWatched', async () => {
      vi.useFakeTimers();
      try {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(forge.readCounts.pullRequests).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('pollsAWatchedSection_andStopsWhenItIsUnwatched', async () => {
      vi.useFakeTimers();
      try {
        service.watch('pullRequests', 'panel');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(forge.readCounts.pullRequests).toBe(1);

        service.unwatch('pullRequests', 'panel');
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(forge.readCounts.pullRequests).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('stopsPollingWhileTheViewIsNotTheOneInFront', async () => {
      // Every view stays mounted while hidden, so a live panel says nothing about anyone looking.
      vi.useFakeTimers();
      try {
        service.watch('pullRequests', 'panel');
        service.setActive(false);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(forge.readCounts.pullRequests).toBe(0);

        service.setActive(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(forge.readCounts.pullRequests).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keepsPollingWhileHidden_onlyWhatAnOwnerAskedToBeKeptCurrentWhileHidden (#1679)', async () => {
      // The board shown in Mission Control, with its workspace behind it.
      vi.useFakeTimers();
      try {
        service.watch('pullRequests', 'board', true);
        service.watch('issues', 'panel');
        service.setActive(false);
        const issueReads: number = forge.options['issues'].length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(forge.readCounts.pullRequests).toBe(1);
        expect(forge.options['issues']).toHaveLength(issueReads);

        service.unwatch('pullRequests', 'board');
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(forge.readCounts.pullRequests).toBe(1);

        service.setActive(true);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(forge.options['issues']).toHaveLength(issueReads + 1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('pollsTheBoardsSections_mergedPullRequestsAndRecentIssues (#1679)', async () => {
      vi.useFakeTimers();
      try {
        service.watch('mergedPullRequests', 'board', true);
        service.watch('recentIssues', 'board', true);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(forge.options['pullRequests'].at(-1)).toEqual({ limit: 100, state: 'all' });
        expect(forge.options['issues'].at(-1)).toEqual({ limit: 100, state: 'all' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('oneOwnerLettingGo_leavesAnotherOwnersWatch_andViceVersa', async () => {
      // The Repository panel unwatches everything as it goes; the Board must keep being kept current.
      vi.useFakeTimers();
      try {
        service.watch('pullRequests', 'panel');
        service.watch('pullRequests', 'board');

        service.unwatchAll('panel');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(forge.readCounts.pullRequests).toBe(1);

        service.watch('pullRequests', 'panel');
        service.unwatchAll('board');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(forge.readCounts.pullRequests).toBe(2);

        service.unwatch('pullRequests', 'panel');
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(forge.readCounts.pullRequests).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('dispose_stopsThePoll', async () => {
      vi.useFakeTimers();
      try {
        service.watch('pullRequests', 'panel');
        service.dispose();
        await vi.advanceTimersByTimeAsync(5 * 60_000);

        expect(forge.readCounts.pullRequests).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('watch_ignoresASectionThatIsNotForgeBacked', async () => {
      vi.useFakeTimers();
      try {
        service.watch('tags', 'panel');
        await vi.advanceTimersByTimeAsync(5 * 60_000);

        expect(forge.readCounts.pullRequests).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
