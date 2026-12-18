import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type {
  HostedIssue,
  HostedPullRequest,
  HostedRepositoryRef,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { AgentBoardStore } from './agent-board-store';
import {
  type BoardHostOp,
  type BoardHostRequest,
  repositoryOfBoardKey,
  settleBoard,
} from './settle-board';

const REPOSITORY: HostedRepositoryRef = { host: 'github.com', owner: 'acme', name: 'demo' };

const KEY: string = 'github.com/acme/demo';

const DAY: number = 24 * 60 * 60 * 1_000;

/**
 * Describes what the fake host holds, and what it was asked.
 */
interface FakeHost {
  /**
   * Gets or sets its recently updated issues, or null when it cannot list them.
   */
  recent: readonly Partial<HostedIssue>[] | null;

  /**
   * Gets or sets its open issues, or null when it cannot list them.
   */
  open: readonly number[] | null;

  /**
   * Gets or sets its pull requests, of every state.
   */
  pullRequests: readonly Partial<HostedPullRequest>[];

  /**
   * Gets what it was asked, as `op state`.
   */
  readonly asked: string[];
}

describe('settleBoard (#1773)', () => {
  let folder: string;
  let clock: number;
  let store: AgentBoardStore;
  let host: FakeHost;

  /**
   * Answers a read the way a hosting plugin does, from {@link host}.
   * @param op The operation.
   * @param params Its parameters.
   * @returns Returns the answer.
   */
  const request: BoardHostRequest = <Op extends BoardHostOp>(
    op: Op,
    params: HostingParams<Op>,
  ): Promise<HostingResponse<Op>> => {
    host.asked.push(`${op} ${params.state ?? 'open'}`);
    const refused: unknown = { id: 1, ok: false, error: 'Not signed in.' };
    const result: unknown =
      op === 'listPullRequests'
        ? host.pullRequests.filter(
            (pullRequest: Partial<HostedPullRequest>): boolean =>
              params.state === 'all' || (pullRequest.state ?? 'open') === 'open',
          )
        : params.state === 'all'
          ? host.recent
          : host.open?.map((number: number): Partial<HostedIssue> => ({ number, state: 'open' }));
    return Promise.resolve(
      (result === null || result === undefined
        ? refused
        : { id: 1, ok: true, result }) as HostingResponse<Op>,
    );
  };

  /**
   * Settles the test's board.
   * @returns Returns how many entries were finished or forgotten.
   */
  function settle(): Promise<number> {
    return settleBoard(request, REPOSITORY, store, KEY);
  }

  /**
   * Reads each entry, as `issue part stage finished`.
   * @returns Returns them, in issue order.
   */
  async function board(): Promise<readonly string[]> {
    return (await store.read(KEY)).entries
      .map(
        (entry: AgentBoardEntry): string =>
          `${entry.issue} ${entry.part ?? '-'} ${entry.stage} ${entry.finished ?? '-'}`,
      )
      .sort();
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'settle-board-'));
    clock = 10 * DAY;
    store = new AgentBoardStore(join(folder, 'boards.json'), (): number => clock);
    host = { recent: [], open: [], pullRequests: [], asked: [] };
  });

  afterEach(async () => {
    await store.flush();
    await rm(folder, { recursive: true, force: true });
  });

  it('anIssueTheRecentIssuesSayClosed_isFinishedClosed_datedWhenItClosed', async () => {
    clock = 9 * DAY;
    await store.update(KEY, 12, { stage: 'review', branch: 'fix/12' });
    clock = 10 * DAY;
    host.recent = [
      {
        number: 12,
        state: 'closed',
        updatedAt: '1970-01-11T00:00:00Z',
        closedAt: '1970-01-10T12:00:00Z',
      },
    ];

    expect(await settle()).toBe(1);

    const entry: AgentBoardEntry | undefined = (await store.read(KEY)).entries[0];
    expect(entry?.finished).toBe('closed');
    expect(entry?.updatedAt).toBe(Date.parse('1970-01-10T12:00:00Z'));
  });

  it('anIssueClosedByAMergedPullRequest_isFinishedMerged', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];
    host.pullRequests = [{ number: 40, state: 'merged', headRef: 'other', closesIssues: [12] }];

    await settle();

    expect(await board()).toEqual(['12 - review merged']);
  });

  it('aClaimMissingFromEverythingOpen_atTwoSettlingsRunning_isClosed_datedThen', async () => {
    // Stored before the fix: last reported weeks ago, and closed since, beyond the recent issues.
    clock = DAY;
    await store.update(KEY, 12, { stage: 'review', note: 'PR open, waiting for CI.' });
    await store.update(KEY, 13, { stage: 'testing' });
    clock = 20 * DAY;
    host.recent = [];
    host.open = [13, 14];

    // Once is not enough: the read may have skipped it.
    expect(await settle()).toBe(0);
    clock = 20 * DAY + 60_000;
    expect(await settle()).toBe(1);

    expect(await board()).toEqual(['12 - review closed', '13 - testing -']);
    // Dated when it was found closed, not by its last report: kept for its week, not forgotten at once.
    const entry: AgentBoardEntry | undefined = (await store.read(KEY)).entries.find(
      (candidate: AgentBoardEntry): boolean => candidate.issue === 12,
    );
    expect(entry?.updatedAt).toBe(20 * DAY + 60_000);
  });

  it('settlingsAskedForAtOnce_shareOneRead_soTheyCannotBothCountAsAMiss', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    host.recent = [];
    host.open = [13];

    // A window, an agent's read and a full board's claim, all at once.
    await Promise.all([settle(), settle(), settle()]);

    expect(host.asked.filter((asked: string): boolean => asked === 'listIssues all')).toHaveLength(
      1,
    );
    expect(await board()).toEqual(['12 - review -']);
    // The next settling, after that one, is the second miss.
    await settle();
    expect(await board()).toEqual(['12 - review closed']);
  });

  it('issuesFinishedAlone_areCheckedAgainstTheRecentListsOnly_neverAllTheOpenOnes', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];
    await settle();
    host.asked.length = 0;
    // Gone from the recent lists, as it is days after it closed.
    host.recent = [];

    await settle();
    await settle();

    expect(host.asked).not.toContain('listIssues open');
    expect(host.asked).not.toContain('listPullRequests open');
    expect(await board()).toEqual(['12 - review closed']);
  });

  it('aHostThatFailsMidway_stillLetsTheBoardForgetOldWork', async () => {
    await store.update(KEY, 12, {});
    await store.update(KEY, 13, {});
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];
    await settle();
    clock = 30 * DAY;
    const failing: BoardHostRequest = <Op extends BoardHostOp>(
      op: Op,
      params: HostingParams<Op>,
    ): Promise<HostingResponse<Op>> =>
      op === 'listPullRequests' ? Promise.reject(new Error('reset')) : request(op, params);

    expect(await settleBoard(failing, REPOSITORY, store, KEY)).toBe(1);

    expect(await board()).toEqual(['13 - in-progress -']);
  });

  it('aClaimMissedByOneRead_butBackInTheNext_isNotClosed', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    host.recent = [];
    // A read paged by most recently updated skipped issue 12 while it was being updated.
    host.open = [13];
    await settle();

    host.open = [12, 13];
    await settle();
    host.open = [13];
    await settle();

    expect(await board()).toEqual(['12 - review -']);
  });

  it('aClaimOnAPullRequestsNumber_followsThatPullRequest_andIsNeverTakenForMissing', async () => {
    await store.update(KEY, 40, { stage: 'review' });
    await store.update(KEY, 41, { stage: 'review' });
    // Neither is an issue, so neither is among the issues, open or recent.
    host.recent = [];
    host.open = [];
    host.pullRequests = [
      { number: 40, state: 'open', headRef: 'feat/a' },
      { number: 41, state: 'merged', headRef: 'feat/b' },
    ];

    await settle();
    clock += 60_000;
    await settle();

    expect(await board()).toEqual(['40 - review -', '41 - review merged']);
  });

  it('anIssueFinished_thatTheHostSaysIsOpenAgain_isPutBackToWork', async () => {
    await store.update(KEY, 12, { stage: 'review', worker: 'Agent 1' });
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];
    await settle();
    expect(await board()).toEqual(['12 - review closed']);

    host.recent = [{ number: 12, state: 'open', updatedAt: '1970-01-11T00:00:00Z' }];
    expect(await settle()).toBe(1);

    expect(await board()).toEqual(['12 - review -']);
  });

  it('workReportedWhileTheHostIsRead_isLeftForTheNextSettling', async () => {
    clock = 9 * DAY;
    await store.update(KEY, 12, { stage: 'review' });
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];
    const reading: BoardHostRequest = request;
    const racing: BoardHostRequest = async <Op extends BoardHostOp>(
      op: Op,
      params: HostingParams<Op>,
    ): Promise<HostingResponse<Op>> => {
      // The issue is claimed again, reopened say, while the host is being read.
      clock += 1;
      await store.update(KEY, 12, { stage: 'in-progress', worker: 'Agent 2' });
      return reading(op, params);
    };

    await settleBoard(racing, REPOSITORY, store, KEY);

    expect(await board()).toEqual(['12 - in-progress -']);
  });

  it('forgetsWorkFinishedOverAWeekAgo_evenWithNothingToAskTheHost', async () => {
    await store.update(KEY, 12, {});
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];
    await settle();
    host.asked.length = 0;
    clock = 30 * DAY;

    host.recent = null;
    expect(await settle()).toBe(1);

    expect(await board()).toEqual([]);
  });

  it('aClaimMissingFromTheOpenIssues_isLeft_whenTheyCouldNotAllBeRead', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    // The open issues and open pull requests together reach the limit: there may be more of them.
    host.open = Array.from({ length: 600 }, (_: unknown, i: number): number => i + 100);
    host.pullRequests = Array.from(
      { length: 400 },
      (_: unknown, i: number): Partial<HostedPullRequest> => ({ number: i + 1_000, state: 'open' }),
    );

    expect(await settle()).toBe(0);
    expect(await board()).toEqual(['12 - review -']);
  });

  it('aClaimMissingFromTheOpenIssues_isLeft_whenTheHostCannotListThem', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    host.open = null;

    expect(await settle()).toBe(0);
  });

  it('aBranchWhosePullRequestMerged_doesNotFinishAnIssueStillOpen_norItsParts', async () => {
    await store.update(KEY, 12, { stage: 'review', branch: 'feat/12' });
    await store.update(KEY, 12, { stage: 'testing' }, 'Spike');
    // A pull request that only refers to the issue merged; the issue goes on.
    host.recent = [{ number: 12, state: 'open', updatedAt: '1970-01-10T00:00:00Z' }];
    host.pullRequests = [{ number: 40, state: 'merged', headRef: 'feat/12', fromFork: false }];

    expect(await settle()).toBe(0);

    expect(await board()).toEqual(['12 - review -', '12 Spike testing -']);
  });

  it('aClosedIssueWhoseBranchMerged_isMerged_butOnlyWhereTheHostSaysItIsNotAFork', async () => {
    await store.update(KEY, 12, { branch: 'feat/12' });
    await store.update(KEY, 13, { branch: 'feat/13' });
    host.recent = [
      { number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' },
      { number: 13, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' },
    ];
    // A host from before fork reporting says nothing of #41's origin.
    host.pullRequests = [
      { number: 40, state: 'merged', headRef: 'feat/12', fromFork: false },
      { number: 41, state: 'merged', headRef: 'feat/13' },
    ];

    await settle();

    expect(await board()).toEqual(['12 - in-progress merged', '13 - in-progress closed']);
  });

  it('aBranchWithAPullRequestStillOpen_orOneFromAFork_isNotFinished', async () => {
    await store.update(KEY, 12, { branch: 'feat/12' });
    await store.update(KEY, 13, { branch: 'feat/13' });
    host.recent = [
      { number: 12, state: 'open', updatedAt: '1970-01-10T00:00:00Z' },
      { number: 13, state: 'open', updatedAt: '1970-01-10T00:00:00Z' },
    ];
    host.pullRequests = [
      { number: 40, state: 'merged', headRef: 'feat/12' },
      { number: 41, state: 'open', headRef: 'feat/12' },
      { number: 42, state: 'merged', headRef: 'feat/13', fromFork: true },
    ];

    expect(await settle()).toBe(0);
  });

  it('thePartsOfAClosedIssue_areDone', async () => {
    await store.update(KEY, 12, {}, 'A');
    host.recent = [{ number: 12, state: 'closed', updatedAt: '1970-01-10T00:00:00Z' }];

    await settle();

    expect(await board()).toEqual(['12 A done -']);
  });

  it('aHostThatCannotListIssues_isAskedNothingMore_andTheBoardIsLeft', async () => {
    await store.update(KEY, 12, { stage: 'review' });
    host.recent = null;

    expect(await settle()).toBe(0);
    expect(host.asked).toEqual(['listIssues all']);
  });

  it('aBoardWithNothingUnsettled_asksTheHostNothing', async () => {
    await store.update(KEY, 12, { stage: 'done' }, 'A');

    expect(await settle()).toBe(0);
    expect(host.asked).toEqual([]);
  });

  it('theOpenIssues_areReadOnlyForClaimsTheRecentOnesDoNotPlace', async () => {
    await store.update(KEY, 12, {});
    host.recent = [{ number: 12, state: 'open', updatedAt: '1970-01-10T00:00:00Z' }];

    await settle();

    expect(host.asked).toEqual(['listIssues all', 'listPullRequests all']);
  });

  it('repositoryOfBoardKey_readsTheHostOwnerAndName', () => {
    expect(repositoryOfBoardKey('github.com/acme/demo')).toEqual(REPOSITORY);
    expect(repositoryOfBoardKey('gitlab.example/group/sub/demo')).toEqual({
      host: 'gitlab.example',
      owner: 'group/sub',
      name: 'demo',
    });
    expect(repositoryOfBoardKey('github.com/acme')).toBeNull();
    expect(repositoryOfBoardKey('github.com//demo')).toBeNull();
  });
});
