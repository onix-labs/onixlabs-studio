import { ChipTone } from '@shared/angular/components/chip/chip';
import { boardWorkKey } from '@shared/api/agent-board-channels';
import { BOARD_STAGE_NAMES, BOARD_STAGES, type BoardStage } from '@shared/api/board-config';

export type { BoardStage };

/**
 * Names how a pull request's checks stand.
 */
export type BoardChecks = 'pending' | 'passing' | 'failing' | 'none';

/**
 * Describes who is working a card: the agent in charge, or one of the agents it started.
 */
export interface BoardWorker {
  /**
   * Gets the worker's name, as it is shown.
   */
  readonly name: string;

  /**
   * Gets whether the worker is the agent in charge, rather than one it started.
   */
  readonly parent: boolean;

  /**
   * Gets whether the worker is doing something now, rather than waiting.
   */
  readonly running: boolean;
}

/**
 * Describes a label an issue carries.
 */
export interface BoardLabel {
  /**
   * Gets the label's name.
   */
  readonly name: string;

  /**
   * Gets the tone it is shown in.
   */
  readonly tone: ChipTone;
}

/**
 * Describes a pull request a card's work is in.
 */
export interface BoardPullRequest {
  /**
   * Gets the pull request's number.
   */
  readonly number: number;

  /**
   * Gets how its checks stand.
   */
  readonly checks: BoardChecks;

  /**
   * Gets its address on the host, or undefined when the host gave none.
   */
  readonly url?: string;
}

/**
 * Describes how far the parts of an issue's work have got (#1756): how many there are on the board,
 * and how many of them are done.
 */
export interface BoardParts {
  /**
   * Gets how many of the issue's parts are done: reported done, or finished with the issue.
   */
  readonly done: number;

  /**
   * Gets how many parts of the issue are on the board.
   */
  readonly total: number;
}

/**
 * Describes one card on an agent work board: an issue, or one part of an issue's work (#1756), and how
 * the work on it stands.
 */
export interface BoardCard {
  /**
   * Gets the issue's number: the card's own issue, or the issue a part card is a part of.
   */
  readonly issue: number;

  /**
   * Gets the name of the part of the issue the card is (#1756), or undefined for the issue's own card.
   * A part card leads with it, the issue only a tag beside it.
   */
  readonly part?: string;

  /**
   * Gets how far the issue's parts have got, on a part card, or undefined on the issue's own card.
   */
  readonly parts?: BoardParts;

  /**
   * Gets the issue's title.
   */
  readonly title: string;

  /**
   * Gets the issue's address on the host, or undefined when the issue was not read from it.
   */
  readonly url?: string;

  /**
   * Gets the labels the issue carries.
   */
  readonly labels: readonly BoardLabel[];

  /**
   * Gets the stage the work is at.
   */
  readonly stage: BoardStage;

  /**
   * Gets what the work waits on the user for, or undefined when it waits on nothing.
   */
  readonly needsYou?: string;

  /**
   * Gets the issues it waits on that are neither merged nor closed (#1693), or undefined when it waits
   * on none. Another issue, where {@link needsYou} is a person.
   */
  readonly blockedBy?: readonly number[];

  /**
   * Gets who is working it, or undefined when nobody is.
   */
  readonly worker?: BoardWorker;

  /**
   * Gets the branch its worktree is on, or undefined when it has none.
   */
  readonly branch?: string;

  /**
   * Gets the pull request its work is in, or undefined when there is none yet.
   */
  readonly pullRequest?: BoardPullRequest;

  /**
   * Gets the latest thing its worker said about it, or undefined when nothing has been said.
   */
  readonly note?: string;

  /**
   * Gets the Studio conversation its worker last reported from, by its session's identifier, or
   * undefined when no conversation is known. The conversation the board tools were called in: an agent
   * it started reports through it.
   */
  readonly conversation?: string;

  /**
   * Gets how long ago the card last moved, as it is shown.
   */
  readonly updated: string;

  /**
   * Gets when the card last moved, in milliseconds since the epoch, or undefined when unknown.
   */
  readonly movedAt?: number;
}

/**
 * Describes a column of a board: its name, and the stages it holds.
 */
export interface BoardColumn {
  /**
   * Gets the column's name.
   */
  readonly title: string;

  /**
   * Gets the stages whose cards it holds.
   */
  readonly stages: readonly BoardStage[];
}

/**
 * Describes a board as it is drawn.
 */
export interface Board {
  /**
   * Gets the name of the repository the board is for.
   */
  readonly repository: string;

  /**
   * Gets the GitHub project the board is kept in, or undefined for Studio's own.
   */
  readonly project?: string;

  /**
   * Gets what keeps the GitHub project from matching the board (#1681), in a sentence, or undefined when
   * nothing does.
   */
  readonly projectProblem?: string;

  /**
   * Gets the board's columns, in order.
   */
  readonly columns: readonly BoardColumn[];

  /**
   * Gets what is wrong with the team's board settings, in a sentence, or undefined when nothing is.
   * While something is, the board has Studio's own columns.
   */
  readonly settingsProblem?: string;

  /**
   * Gets how many sub-agents the team lets work in the repository at once, or undefined when it sets no
   * limit.
   */
  readonly agentLimit?: number;

  /**
   * Gets the board's cards.
   */
  readonly cards: readonly BoardCard[];
}

/**
 * Gets the key a card is told apart from every other on its board by: its issue's number, and its
 * part's key on a part card (#1756), several cards sharing one issue.
 * @param card The card.
 * @returns Returns the key.
 */
export function boardCardKey(card: BoardCard): string {
  return boardWorkKey(card.issue, card.part);
}

/**
 * The name each stage is shown by, in the order work moves through them.
 */
export const BOARD_STAGE_TITLES: Readonly<Record<BoardStage, string>> = BOARD_STAGE_NAMES;

/**
 * The tone each stage is shown in.
 */
export const BOARD_STAGE_TONES: Readonly<Record<BoardStage, ChipTone>> = {
  open: 'neutral',
  'in-progress': 'accent',
  testing: 'info',
  done: 'success',
  'pull-request': 'warning',
  review: 'warning',
  merged: 'merged',
  closed: 'success',
};

/**
 * The columns a board has when its team has named none: one per stage.
 */
export const DEFAULT_BOARD_COLUMNS: readonly BoardColumn[] = BOARD_STAGES.map(
  (stage: BoardStage): BoardColumn => ({ title: BOARD_STAGE_TITLES[stage], stages: [stage] }),
);
