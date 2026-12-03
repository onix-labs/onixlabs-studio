import { Board, BoardCard, DEFAULT_BOARD_COLUMNS } from './agent-board';
import { BoardStandup, buildStandup } from './standup';

const NOW: number = Date.parse('2026-12-03T09:00:00Z');

/**
 * Builds a card.
 * @param issue Its issue.
 * @param more The rest.
 * @returns Returns the card.
 */
function cardOf(issue: number, more: Partial<BoardCard> = {}): BoardCard {
  return { issue, title: `Issue ${issue}`, labels: [], stage: 'open', updated: '', ...more };
}

/**
 * A fixed board: a little of everything.
 */
const BOARD: Board = {
  repository: 'onix-labs/studio',
  columns: DEFAULT_BOARD_COLUMNS,
  cards: [
    cardOf(1, { stage: 'merged', movedAt: NOW - 3 * 60 * 60_000 }),
    cardOf(2, {
      stage: 'in-progress',
      worker: { name: 'Agent 1', parent: false, running: true },
      note: 'Writing tests.',
      movedAt: NOW - 10 * 60_000,
    }),
    cardOf(3, { stage: 'open', blockedBy: [2], movedAt: NOW - 2 * 24 * 60 * 60_000 }),
    cardOf(4, {
      stage: 'testing',
      worker: { name: 'Agent 2', parent: false, running: false },
      needsYou: 'Approve npm install.',
      movedAt: NOW - 24 * 60 * 60_000,
    }),
    cardOf(5, { stage: 'review' }),
  ],
};

/**
 * Lists the issues of some cards.
 * @param cards The cards.
 * @returns Returns their issue numbers.
 */
function issuesOf(cards: readonly BoardCard[]): readonly number[] {
  return cards.map((card: BoardCard): number => card.issue);
}

describe('buildStandup (#1693)', () => {
  const standup: BoardStandup = buildStandup(BOARD, NOW);

  it('yesterday_isWhatMovedSinceThisTimeYesterday_mostRecentFirst', () => {
    expect(issuesOf(standup.yesterday)).toEqual([2, 1, 4]);
  });

  it('today_isWhatIsBeingWorked', () => {
    expect(issuesOf(standup.today)).toEqual([2, 4]);
  });

  it('blocked_isWhatWaitsOnAnotherIssue_andNeedsYouWhatWaitsOnTheUser', () => {
    expect(issuesOf(standup.blocked)).toEqual([3]);
    expect(issuesOf(standup.needsYou)).toEqual([4]);
  });
});
