import { Board, BoardCard, BoardStage } from './agent-board';

/**
 * How far back "yesterday" reaches: a day before now.
 */
const DAY: number = 24 * 60 * 60_000;

/**
 * The stages a card is being worked at, as "today" counts them.
 */
const WORKING_STAGES: readonly BoardStage[] = ['in-progress', 'testing'];

/**
 * Describes a board's standup summary (#1693): the three questions a standup answers.
 */
export interface BoardStandup {
  /**
   * Gets the cards that moved since this time yesterday, the most recent first.
   */
  readonly yesterday: readonly BoardCard[];

  /**
   * Gets the cards being worked now: In Progress or Testing.
   */
  readonly today: readonly BoardCard[];

  /**
   * Gets the cards waiting on other issues.
   */
  readonly blocked: readonly BoardCard[];

  /**
   * Gets the cards waiting on the user.
   */
  readonly needsYou: readonly BoardCard[];
}

/**
 * Builds a board's standup summary (#1693): what moved since this time yesterday, what is being worked
 * now and by whom, and what is held up — by another issue, then by the user.
 * @param board The board.
 * @param now The time now, in milliseconds since the epoch.
 * @returns Returns the summary.
 */
export function buildStandup(board: Board, now: number): BoardStandup {
  const cards: readonly BoardCard[] = board.cards;
  return {
    yesterday: cards
      .filter((card: BoardCard): boolean => card.movedAt !== undefined && card.movedAt >= now - DAY)
      .sort(
        (left: BoardCard, right: BoardCard): number => (right.movedAt ?? 0) - (left.movedAt ?? 0),
      ),
    today: cards.filter((card: BoardCard): boolean => WORKING_STAGES.includes(card.stage)),
    blocked: cards.filter((card: BoardCard): boolean => card.blockedBy !== undefined),
    needsYou: cards.filter((card: BoardCard): boolean => card.needsYou !== undefined),
  };
}
