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

  it('aClaimClosedLongAgo_missingFromAllTheOpenIssues_isClosed_andAnOldOneForgotten', async () => {
    // Stored before the fix: last reported two weeks ago, and closed since.
    clock = DAY;
    await store.update(KEY, 12, { stage: 'review', note: 'PR open, waiting for CI.' });
    clock = 10 * DAY;
    await store.update(KEY, 13, { stage: 'testing' });
    clock = 20 * DAY;
    host.recent = [];
    host.open = [13, 14];

    expect(await settle()).toBe(2);

    expect(await board()).toEqual(['13 - testing -']);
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

  it('theWorkOnABranchWhosePullRequestMerged_isFinishedMerged_thoughTheIssueStaysOpen', async () => {
    await store.update(KEY, 12, { stage: 'review', branch: 'feat/12' });
    await store.update(KEY, 12, { stage: 'testing' }, 'Spike');
    host.recent = [{ number: 12, state: 'open', updatedAt: '1970-01-10T00:00:00Z' }];
    host.pullRequests = [{ number: 40, state: 'merged', headRef: 'feat/12' }];

    await settle();

    expect(await board()).toEqual(['12 - review merged', '12 Spike testing -']);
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
