import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type {
  HostedCheckStatus,
  HostedIssue,
  HostedPullRequest,
} from '@shared/api/hosting-protocol';
import type { ChipTone } from '@shared/angular/components/chip/chip';
import {
  Board,
  BoardCard,
  BoardChecks,
  BoardLabel,
  BoardPullRequest,
  BoardStage,
  DEFAULT_BOARD_COLUMNS,
} from './agent-board';

/**
 * How each state of a host's checks reads on a card.
 */
const CHECKS: Readonly<Record<HostedCheckStatus, BoardChecks>> = {
  running: 'pending',
  succeeded: 'passing',
  failed: 'failing',
  none: 'none',
};

/**
 * Describes what a board is built from.
 */
export interface BoardSources {
  /**
   * Gets the repository's name, as it is shown: `owner/name`.
   */
  readonly repository: string;

  /**
   * Gets the repository's open issues, as its host lists them.
   */
  readonly issues: readonly HostedIssue[];

  /**
   * Gets its pull requests, open and merged, as its host lists them.
   */
  readonly pullRequests: readonly HostedPullRequest[];

  /**
   * Gets what the agents have said about its issues.
   */
  readonly entries: readonly AgentBoardEntry[];

  /**
   * Gets the time now, in milliseconds since the epoch, which ages are counted to.
   */
  readonly now: number;
}

/**
 * Builds a repository's agent work board (#1683): a card for each open issue and each issue an agent
 * claimed, at the stage the facts and the agents' reports put it.
 *
 * Studio reads what it can see for itself from the host, by the branch an agent said its work is on: a
 * merged pull request puts the work Merged, an open one Pull Request (or Review, when its worker says it
 * is being reviewed), and an issue known to be closed is Closed. Before there is a pull request the
 * worker's own report stands: In Progress, Testing or Review. An issue nobody has claimed is Open.
 * @param sources What the board is built from.
 * @returns Returns the board.
 */
export function buildBoard(sources: BoardSources): Board {
  const entries: ReadonlyMap<number, AgentBoardEntry> = new Map<number, AgentBoardEntry>(
    sources.entries.map((entry: AgentBoardEntry): [number, AgentBoardEntry] => [
      entry.issue,
      entry,
    ]),
  );
  const open: ReadonlyMap<number, HostedIssue> = new Map<number, HostedIssue>(
    sources.issues.map((issue: HostedIssue): [number, HostedIssue] => [issue.number, issue]),
  );
  const numbers: readonly number[] = [...new Set<number>([...open.keys(), ...entries.keys()])];
  return {
    repository: sources.repository,
    columns: DEFAULT_BOARD_COLUMNS,
    cards: numbers.map((issue: number): BoardCard => {
      const entry: AgentBoardEntry | undefined = entries.get(issue);
      return cardOf(
        issue,
        open.get(issue),
        entry,
        pullRequestOf(entry, sources.pullRequests),
        sources.now,
      );
    }),
  };
}

/**
 * Builds one card.
 * @param number The issue's number.
 * @param issue The issue, or undefined when it is no longer open.
 * @param entry What the agents said about it, or undefined when nobody claimed it.
 * @param pullRequest The pull request its work is in, or undefined when there is none.
 * @param now The time now, in milliseconds since the epoch.
 * @returns Returns the card.
 */
function cardOf(
  number: number,
  issue: HostedIssue | undefined,
  entry: AgentBoardEntry | undefined,
  pullRequest: HostedPullRequest | undefined,
  now: number,
): BoardCard {
  const stage: BoardStage = stageOf(issue, entry, pullRequest);
  const finished: boolean = stage === 'merged' || stage === 'closed';
  const moved: number = Math.max(
    entry?.updatedAt ?? 0,
    issue === undefined ? 0 : Date.parse(issue.updatedAt) || 0,
  );
  const shownPullRequest: BoardPullRequest | undefined =
    pullRequest === undefined
      ? undefined
      : { number: pullRequest.number, checks: CHECKS[pullRequest.checks] };
  return {
    issue: number,
    title: issue?.title ?? `Issue #${number}`,
    labels: (issue?.labels ?? []).map(labelOf),
    stage,
    updated: ageOf(moved, now),
    ...(entry === undefined || finished
      ? {}
      : {
          worker: { name: entry.worker, parent: false, running: entry.needsYou === undefined },
        }),
    ...(entry?.needsYou === undefined || finished ? {} : { needsYou: entry.needsYou }),
    ...(entry?.branch === undefined ? {} : { branch: entry.branch }),
    ...(entry?.note === undefined || finished ? {} : { note: entry.note }),
    ...(shownPullRequest === undefined ? {} : { pullRequest: shownPullRequest }),
  };
}

/**
 * Works out the stage a card is at, the host's facts first and the worker's report after.
 * @param issue The issue, or undefined when it is no longer open.
 * @param entry What the agents said about it, or undefined when nobody claimed it.
 * @param pullRequest The pull request its work is in, or undefined when there is none.
 * @returns Returns the stage.
 */
function stageOf(
  issue: HostedIssue | undefined,
  entry: AgentBoardEntry | undefined,
  pullRequest: HostedPullRequest | undefined,
): BoardStage {
  if (pullRequest?.state === 'merged') {
    return 'merged';
  }
  // An issue not among the open ones may only not have been read yet, so only one known closed is.
  if (issue?.state === 'closed') {
    return 'closed';
  }
  if (pullRequest !== undefined && pullRequest.state !== 'closed') {
    return entry?.stage === 'review' ? 'review' : 'pull-request';
  }
  return entry?.stage ?? 'open';
}

/**
 * The order pull requests for one branch are preferred in: work still under way over work merged, and
 * either over a pull request closed without merging. A plugin that predates states lists only open ones.
 */
const PULL_REQUEST_PREFERENCE: Readonly<Record<'open' | 'merged' | 'closed', number>> = {
  open: 0,
  merged: 1,
  closed: 2,
};

/**
 * Finds the pull request an agent's work is in: of those proposing the branch it said it was on, an open
 * one first, else a merged one, else a closed one, and the most recent among them. Matched by branch name
 * alone, since a host does not say whose fork a pull request comes from: a fork's branch of the same
 * name can match.
 * @param entry What the agents said about the issue, or undefined when nobody claimed it.
 * @param pullRequests The repository's pull requests.
 * @returns Returns the pull request, or undefined when there is none.
 */
function pullRequestOf(
  entry: AgentBoardEntry | undefined,
  pullRequests: readonly HostedPullRequest[],
): HostedPullRequest | undefined {
  const branch: string | undefined = entry?.branch;
  if (branch === undefined) {
    return undefined;
  }
  return pullRequests
    .filter((pullRequest: HostedPullRequest): boolean => pullRequest.headRef === branch)
    .reduce<HostedPullRequest | undefined>(
      (best: HostedPullRequest | undefined, pullRequest: HostedPullRequest): HostedPullRequest => {
        if (best === undefined) {
          return pullRequest;
        }
        const rank: number = PULL_REQUEST_PREFERENCE[pullRequest.state ?? 'open'];
        const bestRank: number = PULL_REQUEST_PREFERENCE[best.state ?? 'open'];
        return rank < bestRank || (rank === bestRank && pullRequest.number > best.number)
          ? pullRequest
          : best;
      },
      undefined,
    );
}

/**
 * Shows a label in a tone that says what kind it is, where its name says so.
 * @param name The label's name.
 * @returns Returns the label.
 */
function labelOf(name: string): BoardLabel {
  const lower: string = name.toLowerCase();
  const tone: ChipTone = /bug|defect|regression/.test(lower)
    ? 'danger'
    : lower.includes('security')
      ? 'warning'
      : /feat|enhancement/.test(lower)
        ? 'accent'
        : 'neutral';
  return { name, tone };
}

/**
 * Says how long ago something happened, in the largest whole unit.
 * @param then When it happened, in milliseconds since the epoch; zero when unknown.
 * @param now The time now.
 * @returns Returns the age, such as `4m`, `2h` or `3d`.
 */
function ageOf(then: number, now: number): string {
  if (then <= 0) {
    return '';
  }
  const minutes: number = Math.max(0, Math.floor((now - then) / 60_000));
  if (minutes < 1) {
    return 'now';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours: number = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
