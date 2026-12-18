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

  /**
   * Keeps an open workspace's board in step with the project its `.studio/board.json` names (#1681),
   * while the window asking shows the workspace: given the root, answers the
   * {@link BoardProjectStatus} (invoke). The main process works out the repository from the folder's
   * own remotes; the window names none.
   */
  ProjectFollow = 'agent-board:project-follow',

  /**
   * Stops what {@link ProjectFollow} started, for one window (invoke).
   */
  ProjectUnfollow = 'agent-board:project-unfollow',

  /**
   * Reports how a workspace's project sync stands (push): see {@link BoardProjectStatusChange}.
   */
  ProjectChanged = 'agent-board:project-changed',

  /**
   * Lists the projects a workspace's board could be kept in step with (invoke): a
   * {@link BoardProjectResult} of the projects.
   */
  ProjectList = 'agent-board:project-list',

  /**
   * Links a workspace's board to a project, or unlinks it, writing `.studio/board.json` (invoke): a
   * {@link BoardProjectResult} of the status.
   */
  ProjectLink = 'agent-board:project-link',

  /**
   * Creates a project for a workspace's repository with the board's columns, and links the board to it
   * (invoke): a {@link BoardProjectResult} of the status.
   */
  ProjectCreate = 'agent-board:project-create',

  /**
   * Accepts, on this computer, the project a workspace's committed `.studio/board.json` links — and,
   * where the status said so, that it is public while the repository is private — so Studio starts
   * sending the work to it (invoke): a {@link BoardProjectResult} of the status.
   */
  ProjectAccept = 'agent-board:project-accept',
}

/**
 * Names how a board's project sync stands: no project linked; one linked that this computer has not
 * accepted, so nothing is sent to it; one linked and last synced; or one last kept from matching by a
 * problem.
 */
export type BoardProjectState = 'unlinked' | 'awaiting' | 'synced' | 'problem';

/**
 * Describes a project linked in a workspace's committed settings that waits on this computer's say-so
 * before anything is sent to it.
 */
export interface BoardProjectAwaiting {
  /**
   * Gets the login of the account that owns it.
   */
  readonly owner: string;

  /**
   * Gets its number within that account.
   */
  readonly number: number;

  /**
   * Gets whether it is public while the repository is private, which accepting it accepts too.
   */
  readonly public: boolean;
}

/**
 * Describes how a workspace's board stands with the project it is kept in step with (#1681).
 */
export interface BoardProjectStatus {
  /**
   * Gets how the sync stands.
   */
  readonly state: BoardProjectState;

  /**
   * Gets the project's title, once it has been read.
   */
  readonly title?: string;

  /**
   * Gets the project's address in a browser, once it has been read.
   */
  readonly url?: string;

  /**
   * Gets what kept the project from matching the board, in a sentence, when something did.
   */
  readonly problem?: string;

  /**
   * Gets when it was last synced, as milliseconds since the epoch.
   */
  readonly syncedAt?: number;

  /**
   * Gets the project waiting on this computer's say-so, while the state is `awaiting`.
   */
  readonly awaiting?: BoardProjectAwaiting;
}

/**
 * Describes a change in how a workspace's project sync stands.
 */
export interface BoardProjectStatusChange {
  /**
   * Gets the workspace's root.
   */
  readonly root: string;

  /**
   * Gets how it now stands.
   */
  readonly status: BoardProjectStatus;
}

/**
 * Describes a project the board could be kept in step with, as the window lists it.
 */
export interface BoardProjectChoice {
  /**
   * Gets the login of the account that owns it.
   */
  readonly owner: string;

  /**
   * Gets its number within that account.
   */
  readonly number: number;

  /**
   * Gets its title.
   */
  readonly title: string;
}

/**
 * Describes the answer to a project request from a window: what it asked for, or why it failed.
 */
export type BoardProjectResult<T> =
  | {
      /**
       * Marks the request as done.
       */
      readonly ok: true;

      /**
       * Gets what it answered.
       */
      readonly value: T;
    }
  | {
      /**
       * Marks the request as failed.
       */
      readonly ok: false;

      /**
       * Gets why, in terms the window can show the user.
       */
      readonly error: string;
    };

/**
 * Names a stage an agent reports itself. The others are facts Studio reads from the repository's host:
 * a pull request, and whether it merged or the issue closed. `done` is a part's alone (#1756): a part
 * has no pull request of its own to finish it, so its worker says when it is finished.
 */
export type ReportedStage = 'in-progress' | 'testing' | 'review' | 'done';

/**
 * The stages an agent may report, in order.
 */
export const REPORTED_STAGES: readonly ReportedStage[] = [
  'in-progress',
  'testing',
  'review',
  'done',
];

/**
 * Names how an issue's work finished, as its host told Studio (#1773): its pull request merged, or the
 * issue closed without one.
 */
export type BoardFinish = 'merged' | 'closed';

/**
 * The longest a part's name may be.
 */
export const BOARD_PART_LIMIT: number = 120;

/**
 * Describes what the agents have said about one piece of work on a repository's board: an issue, or one
 * part of an issue (#1756) where several agents share it.
 */
export interface AgentBoardEntry {
  /**
   * Gets the issue's number.
   */
  readonly issue: number;

  /**
   * Gets the name of the part of the issue the entry is about (#1756), as it was first claimed, or
   * undefined for the issue's own entry. Each part is its own card, with its own stage and worker.
   */
  readonly part?: string;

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
   * Gets how the issue's own work finished, once its host said so (#1773), or undefined while it is
   * still being worked. Only an issue's own entry finishes this way: a part becomes done instead. Kept
   * so the card stays Merged or Closed once the host's recent lists no longer reach back to it, until
   * the board forgets it.
   */
  readonly finished?: BoardFinish;

  /**
   * Gets when it last changed, as milliseconds since the epoch; once finished, when it finished.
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
   * Gets what the agents have said, one entry per issue, or part of an issue, they have claimed.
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

/**
 * Builds the key a part's name is matched by (#1756): composed (NFC), trimmed, its runs of whitespace
 * single spaces, and in lower case, so " Spike 14 " and "spike 14" are the same part.
 * @param part The part's name.
 * @returns Returns the key, or the empty string when the name is blank.
 */
export function boardPartKey(part: string): string {
  return boardPartName(part).toLowerCase();
}

/**
 * Tidies a part's name as it is kept and shown (#1756): composed (NFC), trimmed, and its runs of
 * whitespace single spaces.
 * @param part The part's name, as given.
 * @returns Returns the name, or the empty string when it is blank.
 */
export function boardPartName(part: string): string {
  return part.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Builds the key a piece of work is kept under on a board: its issue, and its part's key where it is a
 * part (#1756). The issue's own entry is keyed by its number alone, as it was before parts.
 * @param issue The issue's number.
 * @param part The part's name, or undefined for the issue's own entry.
 * @returns Returns the key.
 */
export function boardWorkKey(issue: number, part: string | undefined): string {
  const key: string = part === undefined ? '' : boardPartKey(part);
  return key === '' ? `${issue}` : `${issue}/${key}`;
}
