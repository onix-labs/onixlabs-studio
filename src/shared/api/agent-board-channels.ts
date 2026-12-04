/**
 * Names the IPC channels of the agent work board (#1683). Studio keeps each repository's board in the
 * main process, where the agents' board tools write to it; a window reads it and is told when it changes.
 */
export enum AgentBoardChannel {
  /**
   * Reads a repository's board, by its key (invoke): see {@link AgentBoardSnapshot}.
   */
  Read = 'agent-board:read',

  /**
   * Reports that a repository's board changed (push): see {@link AgentBoardSnapshot}.
   */
  Changed = 'agent-board:changed',
}

/**
 * Names a stage an agent reports itself. The others are facts Studio reads from the repository's host:
 * a pull request, and whether it merged or the issue closed.
 */
export type ReportedStage = 'in-progress' | 'testing' | 'review';

/**
 * The stages an agent may report, in order.
 */
export const REPORTED_STAGES: readonly ReportedStage[] = ['in-progress', 'testing', 'review'];

/**
 * Describes what the agents have said about one issue on a repository's board.
 */
export interface AgentBoardEntry {
  /**
   * Gets the issue's number.
   */
  readonly issue: number;

  /**
   * Gets the stage its worker last reported.
   */
  readonly stage: ReportedStage;

  /**
   * Gets the name its worker goes by.
   */
  readonly worker: string;

  /**
   * Gets the branch its work is on, or undefined when the worker has not said.
   */
  readonly branch?: string;

  /**
   * Gets the latest thing its worker said about it, or undefined when it has said nothing.
   */
  readonly note?: string;

  /**
   * Gets what it waits on the user for, or undefined when it waits on nothing.
   */
  readonly needsYou?: string;

  /**
   * Gets the issues its worker says it waits on (#1693), or undefined when it has named none. GitHub's
   * own "blocked by" links are read beside these.
   */
  readonly blockedBy?: readonly number[];

  /**
   * Gets the identifier of the Studio agent session whose run last claimed or reported it (#1680), or
   * undefined when none is known. The board offers that conversation only while it is still open.
   */
  readonly conversation?: string;

  /**
   * Gets when it last changed, as milliseconds since the epoch.
   */
  readonly updatedAt: number;
}

/**
 * Describes a repository's board as the agents left it.
 */
export interface AgentBoardSnapshot {
  /**
   * Gets the repository's key: see {@link agentBoardKey}.
   */
  readonly key: string;

  /**
   * Gets what the agents have said, one entry per issue they have claimed.
   */
  readonly entries: readonly AgentBoardEntry[];
}

/**
 * Builds the key a repository's board is kept under: its host, owner and name, so every checkout and
 * worktree of one repository shares one board.
 * @param host The repository's host, such as `github.com`.
 * @param owner The repository's owner.
 * @param name The repository's name.
 * @returns Returns the key.
 */
export function agentBoardKey(host: string, owner: string, name: string): string {
  return `${host}/${owner}/${name}`.toLowerCase();
}
