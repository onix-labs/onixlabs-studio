import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type { HostedIssue, HostedPullRequest } from '@shared/api/hosting-protocol';
import { Board, BoardCard } from './agent-board';
import { buildBoard } from './build-board';

const NOW: number = Date.parse('2026-12-02T12:00:00Z');

/**
 * Builds an open issue.
 * @param number Its number.
 * @param labels Its labels.
 * @returns Returns the issue.
 */
function issueOf(number: number, labels: readonly string[] = []): HostedIssue {
  return {
    number,
    title: `Issue ${number}`,
    author: 'someone',
    url: '',
    labels,
    assignees: [],
    state: 'open',
    body: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    commentCount: 0,
  };
}

/**
 * Builds a pull request.
 * @param number Its number.
 * @param headRef The branch it proposes.
 * @param state Whether it is open, closed or merged.
 * @returns Returns the pull request.
 */
function pullRequestOf(
  number: number,
  headRef: string,
  state: HostedPullRequest['state'] = 'open',
): HostedPullRequest {
  return {
    number,
    state,
    title: '',
    author: '',
    url: '',
    draft: false,
    headRef,
    fetchRef: '',
    checks: 'failed',
  };
}

/**
 * Builds what an agent said about an issue.
 * @param issue The issue's number.
 * @param more The rest.
 * @returns Returns the entry.
 */
function entryOf(issue: number, more: Partial<AgentBoardEntry> = {}): AgentBoardEntry {
  return { issue, stage: 'in-progress', worker: 'Agent 1', updatedAt: NOW - 4 * 60_000, ...more };
}

/**
 * Builds a board and finds a card on it.
 * @param issue The card's issue.
 * @param sources What the board is built from.
 * @returns Returns the card.
 */
function cardOf(
  issue: number,
  sources: {
    issues?: readonly HostedIssue[];
    pullRequests?: readonly HostedPullRequest[];
    entries?: readonly AgentBoardEntry[];
  },
): BoardCard | undefined {
  const board: Board = buildBoard({
    repository: 'onix-labs/studio',
    issues: sources.issues ?? [],
    pullRequests: sources.pullRequests ?? [],
    entries: sources.entries ?? [],
    now: NOW,
  });
  return board.cards.find((card: BoardCard): boolean => card.issue === issue);
}

describe('buildBoard (#1683)', () => {
  it('anIssueNobodyClaimed_isOpen_agedFromWhenItLastChanged', () => {
    expect(cardOf(1, { issues: [issueOf(1, ['bug', 'docs'])] })).toEqual({
      issue: 1,
      title: 'Issue 1',
      labels: [
        { name: 'bug', tone: 'danger' },
        { name: 'docs', tone: 'neutral' },
      ],
      stage: 'open',
      updated: '2h',
      movedAt: Date.parse('2026-12-02T10:00:00Z'),
    });
  });

  it('aClaimedIssue_isAtItsReportedStage_withItsWorkerNoteAndBranch', () => {
    const card: BoardCard | undefined = cardOf(1, {
      issues: [issueOf(1)],
      entries: [entryOf(1, { stage: 'testing', branch: 'fix/1', note: 'Testing.' })],
    });

    expect(card).toMatchObject({
      stage: 'testing',
      worker: { name: 'Agent 1', running: true },
      branch: 'fix/1',
      note: 'Testing.',
      updated: '4m',
    });
  });

  it('aWorkerWaitingOnTheUser_isNotRunning', () => {
    const card: BoardCard | undefined = cardOf(1, {
      issues: [issueOf(1)],
      entries: [entryOf(1, { needsYou: 'Approve it.' })],
    });

    expect(card?.needsYou).toBe('Approve it.');
    expect(card?.worker?.running).toBe(false);
  });

  it('anOpenPullRequestForTheWorkersBranch_isPullRequest_orReviewWhenTheWorkerSaysSo', () => {
    const pullRequests: readonly HostedPullRequest[] = [pullRequestOf(9, 'fix/1')];

    expect(
      cardOf(1, {
        issues: [issueOf(1)],
        pullRequests,
        entries: [entryOf(1, { stage: 'testing', branch: 'fix/1' })],
      }),
    ).toMatchObject({ stage: 'pull-request', pullRequest: { number: 9, checks: 'failing' } });
    expect(
      cardOf(1, {
        issues: [issueOf(1)],
        pullRequests,
        entries: [entryOf(1, { stage: 'review', branch: 'fix/1' })],
      })?.stage,
    ).toBe('review');
  });

  it('aMergedPullRequest_isMerged_andTheWorkerIsDone', () => {
    const card: BoardCard | undefined = cardOf(1, {
      pullRequests: [pullRequestOf(9, 'fix/1', 'merged')],
      entries: [entryOf(1, { branch: 'fix/1', needsYou: 'stale' })],
    });

    expect(card?.stage).toBe('merged');
    expect(card?.worker).toBeUndefined();
    expect(card?.needsYou).toBeUndefined();
    expect(card?.title).toBe('Issue #1');
  });

  it('aClosedPullRequest_leavesTheWorkersReport', () => {
    expect(
      cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'fix/1', 'closed')],
        entries: [entryOf(1, { stage: 'testing', branch: 'fix/1' })],
      })?.stage,
    ).toBe('testing');
  });

  it('theLatestPullRequestForABranch_isTheOneShown', () => {
    expect(
      cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'fix/1', 'closed'), pullRequestOf(12, 'fix/1')],
        entries: [entryOf(1, { branch: 'fix/1' })],
      })?.pullRequest?.number,
    ).toBe(12);
  });

  it('everyOpenIssueAndEveryClaimedOne_isOnTheBoard_once', () => {
    const board: Board = buildBoard({
      repository: 'onix-labs/studio',
      issues: [issueOf(1), issueOf(2)],
      pullRequests: [],
      entries: [entryOf(2), entryOf(3)],
      now: NOW,
    });

    expect(board.cards.map((card: BoardCard): number => card.issue)).toEqual([1, 2, 3]);
  });

  it('anOpenPullRequestForTheBranch_winsOverAMergedOneOfTheSameName', () => {
    // A branch name reused after an earlier merge is new work, not merged work.
    const card: BoardCard | undefined = cardOf(1, {
      issues: [issueOf(1)],
      pullRequests: [pullRequestOf(30, 'fix/1', 'merged'), pullRequestOf(20, 'fix/1')],
      entries: [entryOf(1, { branch: 'fix/1' })],
    });

    expect(card?.pullRequest?.number).toBe(20);
    expect(card?.stage).toBe('pull-request');
  });

  it('aMergedPullRequest_winsOverAClosedOne', () => {
    expect(
      cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(31, 'fix/1', 'closed'), pullRequestOf(30, 'fix/1', 'merged')],
        entries: [entryOf(1, { branch: 'fix/1' })],
      })?.stage,
    ).toBe('merged');
  });

  describe('blockers (#1693)', () => {
    /**
     * Builds an open issue the host says is blocked.
     * @param number Its number.
     * @param blockedBy The open issues blocking it.
     * @returns Returns the issue.
     */
    function blockedIssueOf(number: number, blockedBy: readonly number[]): HostedIssue {
      return { ...issueOf(number), blockedBy };
    }

    it('aBlockerTheHostLinks_blocksTheCard_evenWhenNotAmongTheIssuesRead', () => {
      expect(cardOf(2, { issues: [blockedIssueOf(2, [1, 900])] })?.blockedBy).toEqual([1, 900]);
    });

    it('aBlockerAWorkerReports_blocksTheCard_whileItIsAmongTheOpenIssuesRead', () => {
      const entries: readonly AgentBoardEntry[] = [entryOf(2, { blockedBy: [1, 900] })];

      expect(cardOf(2, { issues: [issueOf(1), issueOf(2)], entries })?.blockedBy).toEqual([1]);
    });

    it('aBlockerAWorkerReported_thatWasClaimedThenClosed_holdsNothingUp', () => {
      // #1 was claimed and closed without a merged pull request: it has left the open issues read, but
      // its claim stays on the board.
      const entries: readonly AgentBoardEntry[] = [
        entryOf(1, { stage: 'testing' }),
        entryOf(2, { blockedBy: [1] }),
      ];

      expect(cardOf(2, { issues: [issueOf(2)], entries })?.blockedBy).toBeUndefined();
    });

    it('aBlockerAWorkerReported_thatIsAmongTheIssuesReadButClosed_holdsNothingUp', () => {
      const entries: readonly AgentBoardEntry[] = [entryOf(2, { blockedBy: [1] })];

      expect(
        cardOf(2, { issues: [{ ...issueOf(1), state: 'closed' }, issueOf(2)], entries })?.blockedBy,
      ).toBeUndefined();
    });

    it('blockersFromBoth_areCombined_once', () => {
      const card: BoardCard | undefined = cardOf(3, {
        issues: [issueOf(1), issueOf(2), blockedIssueOf(3, [1, 2])],
        entries: [entryOf(3, { blockedBy: [2, 1] })],
      });

      expect(card?.blockedBy).toEqual([1, 2]);
    });

    it('aBlockerWhoseWorkMerged_orThatClosed_holdsNothingUp', () => {
      const issues: readonly HostedIssue[] = [
        issueOf(1),
        { ...issueOf(2), state: 'closed' },
        blockedIssueOf(3, [1, 2]),
      ];
      const entries: readonly AgentBoardEntry[] = [entryOf(1, { branch: 'fix/1' }), entryOf(2)];

      expect(cardOf(3, { issues, entries })?.blockedBy).toEqual([1]);
      expect(
        cardOf(3, { issues, entries, pullRequests: [pullRequestOf(10, 'fix/1', 'merged')] })
          ?.blockedBy,
      ).toBeUndefined();
    });

    it('aChainOfThree_namesEachLink', () => {
      const issues: readonly HostedIssue[] = [
        issueOf(1),
        blockedIssueOf(2, [1]),
        blockedIssueOf(3, [2]),
      ];
      const entries: readonly AgentBoardEntry[] = [entryOf(1)];

      expect(cardOf(1, { issues, entries })?.blockedBy).toBeUndefined();
      expect(cardOf(2, { issues, entries })?.blockedBy).toEqual([1]);
      expect(cardOf(3, { issues, entries })?.blockedBy).toEqual([2]);
    });

    it('aFinishedCard_isNotBlocked', () => {
      const card: BoardCard | undefined = cardOf(2, {
        issues: [issueOf(1)],
        entries: [entryOf(2, { branch: 'fix/2', blockedBy: [1] })],
        pullRequests: [pullRequestOf(11, 'fix/2', 'merged')],
      });

      expect(card?.stage).toBe('merged');
      expect(card?.blockedBy).toBeUndefined();
    });
  });
});
