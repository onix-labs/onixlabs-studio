import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type { HostedIssue, HostedPullRequest } from '@shared/api/hosting-protocol';
import { Board, BoardCard, DEFAULT_BOARD_COLUMNS } from './agent-board';
import { boardSettingsOf, buildBoard } from './build-board';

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
  more: Partial<HostedPullRequest> = {},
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
    ...more,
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
    recentIssues?: readonly HostedIssue[];
    pullRequests?: readonly HostedPullRequest[];
    entries?: readonly AgentBoardEntry[];
  },
): BoardCard | undefined {
  const board: Board = buildBoard({
    repository: 'onix-labs/studio',
    issues: sources.issues ?? [],
    ...(sources.recentIssues === undefined ? {} : { recentIssues: sources.recentIssues }),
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

  describe('facts win over reports (#1679)', () => {
    it('aClaimedIssueClosedWithoutAPullRequest_isClosed', () => {
      const card: BoardCard | undefined = cardOf(1, {
        recentIssues: [{ ...issueOf(1), state: 'closed' }],
        entries: [entryOf(1, { stage: 'testing', note: 'Testing.', needsYou: 'Approve it.' })],
      });

      expect(card).toMatchObject({ stage: 'closed', title: 'Issue 1' });
      expect(card?.worker).toBeUndefined();
      expect(card?.needsYou).toBeUndefined();
    });

    it('aClaimedIssueClosedWithAnOpenPullRequest_isClosed', () => {
      expect(
        cardOf(1, {
          recentIssues: [{ ...issueOf(1), state: 'closed' }],
          pullRequests: [pullRequestOf(9, 'fix/1')],
          entries: [entryOf(1, { stage: 'review', branch: 'fix/1' })],
        })?.stage,
      ).toBe('closed');
    });

    it('aClaimedIssueNotReadAnywhere_staysAtItsReportedStage', () => {
      // Missing from the open issues may only mean it lies beyond those read.
      expect(cardOf(1, { entries: [entryOf(1, { stage: 'testing' })] })?.stage).toBe('testing');
    });

    it('aClaimStudioFoundFinished_staysMergedOrClosed_onceTheFactsNoLongerReachIt (#1773)', () => {
      const merged: BoardCard | undefined = cardOf(1, {
        entries: [
          entryOf(1, { stage: 'review', note: 'PR open, waiting for CI.', finished: 'merged' }),
        ],
      });
      const closed: BoardCard | undefined = cardOf(2, {
        entries: [entryOf(2, { stage: 'testing', branch: 'fix/2', finished: 'closed' })],
      });

      expect(merged?.stage).toBe('merged');
      expect(merged?.worker).toBeUndefined();
      expect(merged?.note).toBeUndefined();
      expect(closed?.stage).toBe('closed');
    });

    it('aClaimStudioFoundFinished_givesWayToFresherFacts (#1773)', () => {
      expect(
        cardOf(1, {
          pullRequests: [pullRequestOf(9, 'fix/1', 'merged')],
          entries: [entryOf(1, { stage: 'review', branch: 'fix/1', finished: 'closed' })],
        })?.stage,
      ).toBe('merged');
    });

    it('aClaimStudioFoundFinished_thatTheHostSaysIsOpen_isAtItsReportedStage (#1773)', () => {
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          entries: [entryOf(1, { stage: 'testing', finished: 'closed' })],
        })?.stage,
      ).toBe('testing');
    });

    it('thePartsOfAnIssueStudioFoundFinished_finishWithIt (#1773)', () => {
      const board: Board = buildBoard({
        repository: 'onix-labs/studio',
        issues: [],
        pullRequests: [],
        entries: [entryOf(1, { finished: 'closed' }), entryOf(1, { part: 'A' })],
        now: NOW,
      });

      expect(board.cards.map((card: BoardCard): string => card.stage)).toEqual([
        'closed',
        'closed',
      ]);
    });

    it('aClaimedIssueRecentlyUpdatedButOpen_staysAtItsReportedStage_withItsTitle', () => {
      expect(
        cardOf(1, { recentIssues: [issueOf(1)], entries: [entryOf(1, { stage: 'testing' })] }),
      ).toMatchObject({ stage: 'testing', title: 'Issue 1' });
    });

    it('theOpenIssuesRead_winOverTheRecentOnes', () => {
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          recentIssues: [{ ...issueOf(1), state: 'closed' }],
          entries: [entryOf(1)],
        })?.stage,
      ).toBe('in-progress');
    });

    it('recentIssuesNobodyClaimed_addNoCards', () => {
      const board: Board = buildBoard({
        repository: 'onix-labs/studio',
        issues: [issueOf(1)],
        recentIssues: [issueOf(2), { ...issueOf(3), state: 'closed' }],
        pullRequests: [],
        entries: [],
        now: NOW,
      });

      expect(board.cards.map((card: BoardCard): number => card.issue)).toEqual([1]);
    });
  });

  describe('pull requests that say they close an issue (#1679)', () => {
    it('anUnclaimedIssue_isPullRequest_withItsBranch', () => {
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          pullRequests: [pullRequestOf(9, 'fix/one', 'open', { closesIssues: [4, 1] })],
        }),
      ).toMatchObject({
        stage: 'pull-request',
        branch: 'fix/one',
        pullRequest: { number: 9, checks: 'failing' },
      });
    });

    it('anIssueKnownOpen_isNotMergedByAPullRequestThatOnlySaysItClosesIt', () => {
      // Reopened since, or merged into a branch that closes nothing: the link stays, the stage does not.
      const card: BoardCard | undefined = cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'fix/one', 'merged', { closesIssues: [1] })],
        entries: [entryOf(1, { stage: 'testing' })],
      });

      expect(card?.stage).toBe('testing');
      expect(card?.pullRequest?.number).toBe(9);
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          pullRequests: [pullRequestOf(9, 'fix/one', 'merged', { closesIssues: [1] })],
        })?.stage,
      ).toBe('open');
    });

    it('anIssueClosedByAPullRequestThatSaysSo_isMerged', () => {
      expect(
        cardOf(1, {
          recentIssues: [{ ...issueOf(1), state: 'closed' }],
          pullRequests: [pullRequestOf(9, 'fix/one', 'merged', { closesIssues: [1] })],
          entries: [entryOf(1)],
        })?.stage,
      ).toBe('merged');
    });

    it('aPullRequestClosedWithoutMerging_linksNothing', () => {
      const card: BoardCard | undefined = cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'fix/one', 'closed', { closesIssues: [1] })],
      });

      expect(card?.stage).toBe('open');
      expect(card?.pullRequest).toBeUndefined();
      expect(card?.branch).toBeUndefined();
    });

    it('aClaimWithNoBranch_linksToo', () => {
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          pullRequests: [pullRequestOf(9, 'fix/one', 'open', { closesIssues: [1] })],
          entries: [entryOf(1, { stage: 'review' })],
        }),
      ).toMatchObject({ stage: 'review', pullRequest: { number: 9 } });
    });

    it('aClaimWithABranch_linksOnlyByItsBranch', () => {
      const card: BoardCard | undefined = cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'someone-else', 'open', { closesIssues: [1] })],
        entries: [entryOf(1, { stage: 'testing', branch: 'fix/1' })],
      });

      expect(card?.stage).toBe('testing');
      expect(card?.pullRequest).toBeUndefined();
      expect(card?.branch).toBe('fix/1');
    });

    it('anIssueNoPullRequestCloses_staysOpen', () => {
      const card: BoardCard | undefined = cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'fix/two', 'open', { closesIssues: [2] })],
      });

      expect(card?.stage).toBe('open');
      expect(card?.pullRequest).toBeUndefined();
    });

    it('aForksPullRequest_links_butShowsNoBranchOfThisRepository', () => {
      const card: BoardCard | undefined = cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'main', 'open', { closesIssues: [1], fromFork: true })],
      });

      expect(card?.stage).toBe('pull-request');
      expect(card?.branch).toBeUndefined();
    });
  });

  describe('forks (#1679)', () => {
    it('aForksBranchOfTheSameName_isNotTheWorkersPullRequest', () => {
      const card: BoardCard | undefined = cardOf(1, {
        issues: [issueOf(1)],
        pullRequests: [pullRequestOf(9, 'fix/1', 'merged', { fromFork: true })],
        entries: [entryOf(1, { stage: 'testing', branch: 'fix/1' })],
      });

      expect(card?.stage).toBe('testing');
      expect(card?.pullRequest).toBeUndefined();
    });

    it('theWorkersOwnPullRequest_winsOverAForksOfTheSameName', () => {
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          pullRequests: [
            pullRequestOf(12, 'fix/1', 'open', { fromFork: true }),
            pullRequestOf(9, 'fix/1', 'open', { fromFork: false }),
          ],
          entries: [entryOf(1, { branch: 'fix/1' })],
        })?.pullRequest?.number,
      ).toBe(9);
    });

    it('aHostThatDoesNotSayWhichAreForks_isTakenAtItsBranchName', () => {
      expect(
        cardOf(1, {
          issues: [issueOf(1)],
          pullRequests: [pullRequestOf(9, 'fix/1')],
          entries: [entryOf(1, { branch: 'fix/1' })],
        })?.pullRequest?.number,
      ).toBe(9);
    });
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

describe('parts of an issue (#1756)', () => {
  /**
   * Builds a board.
   * @param sources What it is built from.
   * @returns Returns its cards.
   */
  function cardsOf(sources: {
    issues?: readonly HostedIssue[];
    recentIssues?: readonly HostedIssue[];
    pullRequests?: readonly HostedPullRequest[];
    entries?: readonly AgentBoardEntry[];
  }): readonly BoardCard[] {
    return buildBoard({
      repository: 'onix-labs/studio',
      issues: sources.issues ?? [],
      ...(sources.recentIssues === undefined ? {} : { recentIssues: sources.recentIssues }),
      pullRequests: sources.pullRequests ?? [],
      entries: sources.entries ?? [],
      now: NOW,
    }).cards;
  }

  /**
   * Reads each card as `part stage`, or `#issue stage` for an issue's own card.
   * @param cards The cards.
   * @returns Returns them, as they are read.
   */
  function stagesOf(cards: readonly BoardCard[]): readonly string[] {
    return cards.map((card: BoardCard): string => `${card.part ?? `#${card.issue}`} ${card.stage}`);
  }

  it('twoClaimedParts_areTwoCards_eachWithItsOwnWorkerAndStage_andTheIssueAsATag', () => {
    const cards: readonly BoardCard[] = cardsOf({
      issues: [issueOf(1)],
      entries: [
        entryOf(1, { part: 'Spike 1', worker: 'Agent 1', stage: 'testing' }),
        entryOf(1, { part: 'Spike 2', worker: 'Agent 2', needsYou: 'Approve it.' }),
      ],
    });

    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({
      issue: 1,
      part: 'Spike 1',
      title: 'Issue 1',
      stage: 'testing',
      worker: { name: 'Agent 1', running: true },
      parts: { done: 0, total: 2 },
    });
    expect(cards[0]?.needsYou).toBeUndefined();
    expect(cards[1]).toMatchObject({
      part: 'Spike 2',
      stage: 'in-progress',
      needsYou: 'Approve it.',
      worker: { name: 'Agent 2', running: false },
    });
  });

  it('aPartReportedDone_isDone_andCounted_whileItsSiblingsStay', () => {
    const cards: readonly BoardCard[] = cardsOf({
      issues: [issueOf(1)],
      entries: [
        entryOf(1, { part: 'A', stage: 'done' }),
        entryOf(1, { part: 'B', stage: 'testing' }),
      ],
    });

    expect(stagesOf(cards)).toEqual(['A done', 'B testing']);
    expect(cards[0]?.worker).toBeUndefined();
    expect(cards.map((card: BoardCard) => card.parts)).toEqual([
      { done: 1, total: 2 },
      { done: 1, total: 2 },
    ]);
  });

  it('theIssueClosing_closesItsOpenParts', () => {
    const closed: HostedIssue = { ...issueOf(1), state: 'closed' };

    const cards: readonly BoardCard[] = cardsOf({
      recentIssues: [closed],
      entries: [entryOf(1, { part: 'A', stage: 'testing' }), entryOf(1, { part: 'B' })],
    });

    expect(stagesOf(cards)).toEqual(['#1 closed', 'A closed', 'B closed']);
    expect(cards[1]?.parts).toEqual({ done: 2, total: 2 });
  });

  it('theIssuesPullRequestMerging_finishesEveryPart_doneOrNot', () => {
    const cards: readonly BoardCard[] = cardsOf({
      recentIssues: [{ ...issueOf(1), state: 'closed' }],
      pullRequests: [pullRequestOf(9, 'feat/1', 'merged', { closesIssues: [1] })],
      entries: [entryOf(1, { part: 'A', stage: 'done' }), entryOf(1, { part: 'B' })],
    });

    expect(stagesOf(cards)).toEqual(['#1 merged', 'A merged', 'B merged']);
    expect(cards[1]?.parts).toEqual({ done: 2, total: 2 });
  });

  it('aPartsOwnBranch_hasItsPullRequest_andTheIssuesClosingOneIsTheIssuesOwnCard', () => {
    const cards: readonly BoardCard[] = cardsOf({
      issues: [issueOf(1)],
      pullRequests: [
        pullRequestOf(9, 'spike/a'),
        pullRequestOf(10, 'feat/1', 'open', { closesIssues: [1] }),
      ],
      entries: [entryOf(1, { part: 'A', branch: 'spike/a' }), entryOf(1, { part: 'B' })],
    });

    expect(stagesOf(cards)).toEqual(['#1 pull-request', 'A pull-request', 'B in-progress']);
    expect(cards.map((card: BoardCard): number | undefined => card.pullRequest?.number)).toEqual([
      10,
      9,
      undefined,
    ]);
  });

  it('anIssueWithPartsButNoClaimOfItsOwn_isShownByItsPartsAlone', () => {
    expect(
      stagesOf(cardsOf({ issues: [issueOf(1), issueOf(2)], entries: [entryOf(1, { part: 'A' })] })),
    ).toEqual(['#2 open', 'A in-progress']);
  });

  it('anUnclaimedIssueWithParts_thatHasAPullRequest_showsItsOwnCard_atReview', () => {
    const cards: readonly BoardCard[] = cardsOf({
      issues: [issueOf(1)],
      pullRequests: [pullRequestOf(10, 'feat/1', 'open', { closesIssues: [1] })],
      entries: [entryOf(1, { part: 'A' })],
    });

    expect(stagesOf(cards)).toEqual(['#1 pull-request', 'A in-progress']);
  });

  it('anIssueClaimedAsAWholeAndInParts_hasItsOwnCardBesideThem', () => {
    const cards: readonly BoardCard[] = cardsOf({
      issues: [issueOf(1)],
      entries: [entryOf(1, { worker: 'Lead', stage: 'review' }), entryOf(1, { part: 'A' })],
    });

    expect(stagesOf(cards)).toEqual(['#1 review', 'A in-progress']);
    expect(cards[0]?.part).toBeUndefined();
    expect(cards[0]?.parts).toBeUndefined();
  });

  it('aPart_isBlockedByTheIssuesItsWorkerNamed_andTheHostLinksToItsIssue', () => {
    const cards: readonly BoardCard[] = cardsOf({
      issues: [{ ...issueOf(1), blockedBy: [3] }, issueOf(2), issueOf(3)],
      entries: [entryOf(1, { part: 'A', blockedBy: [2] }), entryOf(1, { part: 'B' })],
    });

    expect(cards.find((card: BoardCard): boolean => card.part === 'A')?.blockedBy).toEqual([3, 2]);
    expect(cards.find((card: BoardCard): boolean => card.part === 'B')?.blockedBy).toEqual([3]);
  });

  it('aClaimWithoutAPart_isTheIssuesOwnCard_asBefore', () => {
    const card: BoardCard | undefined = cardOf(1, {
      issues: [issueOf(1)],
      entries: [entryOf(1, { stage: 'testing' })],
    });

    expect(card?.part).toBeUndefined();
    expect(card?.parts).toBeUndefined();
    expect(card?.stage).toBe('testing');
  });
});

describe('the team’s board settings (#1680)', () => {
  /**
   * Builds a board with the given settings.
   * @param settings The settings read, or undefined for none.
   * @returns Returns the board.
   */
  function boardWith(settings: Parameters<typeof boardSettingsOf>[0]): Board {
    return buildBoard({
      repository: 'onix-labs/studio',
      issues: [issueOf(1)],
      pullRequests: [],
      entries: [],
      now: NOW,
      ...(settings === undefined ? {} : { settings }),
    });
  }

  it('withoutSettings_hasAColumnPerStage_andNoLimit', () => {
    const board: Board = boardWith(undefined);

    expect(board.columns).toBe(DEFAULT_BOARD_COLUMNS);
    expect(board.columns.map((column): string => column.title)).toEqual([
      'Open',
      'In Progress',
      'Testing',
      'Done',
      'Pull Request',
      'Review',
      'Merged',
      'Closed',
    ]);
    expect(board.agentLimit).toBeUndefined();
    expect(board.settingsProblem).toBeUndefined();
  });

  it('withTheTeamsColumns_hasThem_eachHoldingItsStages', () => {
    const board: Board = boardWith({
      config: {
        columns: [
          { name: 'Waiting', stages: ['open'] },
          { name: 'Doing', stages: ['in-progress', 'testing', 'pull-request', 'review'] },
          { name: 'Done', stages: ['merged', 'closed'] },
        ],
        maxAgents: 3,
      },
    });

    expect(board.columns).toEqual([
      { title: 'Waiting', stages: ['open'] },
      { title: 'Doing', stages: ['in-progress', 'testing', 'pull-request', 'review'] },
      { title: 'Done', stages: ['merged', 'closed'] },
    ]);
    expect(board.agentLimit).toBe(3);
  });

  it('withAProblem_hasStudiosColumns_andSaysWhatIsWrong', () => {
    const board: Board = boardWith({ config: {}, problem: 'It is not valid JSON.' });

    expect(board.columns).toBe(DEFAULT_BOARD_COLUMNS);
    expect(board.settingsProblem).toBe('It is not valid JSON.');
  });
});

describe('what a card opens (#1680)', () => {
  it('aCard_carriesItsIssuesAndPullRequestsAddresses_andTheReportingConversation', () => {
    const card: BoardCard | undefined = cardOf(5, {
      issues: [{ ...issueOf(5), url: 'https://github.com/onix-labs/studio/issues/5' }],
      pullRequests: [
        pullRequestOf(9, 'feat/five', 'open', {
          url: 'https://github.com/onix-labs/studio/pull/9',
        }),
      ],
      entries: [entryOf(5, { branch: 'feat/five', conversation: 'session-1' })],
    });

    expect(card?.url).toBe('https://github.com/onix-labs/studio/issues/5');
    expect(card?.pullRequest?.url).toBe('https://github.com/onix-labs/studio/pull/9');
    expect(card?.conversation).toBe('session-1');
  });

  it('aCardWithoutAddresses_carriesNone', () => {
    const card: BoardCard | undefined = cardOf(5, { entries: [entryOf(5)] });

    expect(card?.url).toBeUndefined();
    expect(card?.conversation).toBeUndefined();
  });

  it('finishedWork_offersNoConversation', () => {
    const card: BoardCard | undefined = cardOf(5, {
      pullRequests: [pullRequestOf(9, 'feat/five', 'merged')],
      entries: [entryOf(5, { branch: 'feat/five', conversation: 'session-1' })],
    });

    expect(card?.stage).toBe('merged');
    expect(card?.conversation).toBeUndefined();
  });
});
