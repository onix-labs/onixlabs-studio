/**
 * How Studio works out where a piece of work on an agent work board is (#1683), from the host's facts
 * and its worker's report: shared by the board the windows draw and by the project board kept in step
 * with it on the host (#1681), so the two never disagree about a card. Platform-neutral, so both
 * processes read it.
 */
import type { AgentBoardEntry } from './agent-board-channels';
import type { BoardStage } from './board-config';
import type { HostedIssue, HostedPullRequest } from './hosting-protocol';

/**
 * Works out the stage a card is at, the host's facts first and the worker's report after.
 * @param issue The issue, or undefined when it was not read.
 * @param entry What the agents said about it, or undefined when nobody claimed it.
 * @param pullRequest The pull request its work is in, or undefined when there is none.
 * @returns Returns the stage.
 */
export function workStageOf(
  issue: HostedIssue | undefined,
  entry: AgentBoardEntry | undefined,
  pullRequest: HostedPullRequest | undefined,
): BoardStage {
  // A part its worker said is done is Done, short of its issue finishing (#1756).
  if (entry?.stage === 'done') {
    return 'done';
  }
  const merged: boolean = pullRequest?.state === 'merged';
  // A pull request found only by its saying it closes the issue does not finish an issue known to be
  // open: the issue was reopened since, or the pull request merged into a branch that closes nothing.
  // The work on the worker's own branch merging is the fact that finishes it.
  if (merged && (entry?.branch !== undefined || issue?.state !== 'open')) {
    return 'merged';
  }
  // An issue not among the open ones may only not have been read yet, so only one known closed is.
  if (issue?.state === 'closed') {
    return 'closed';
  }
  // Studio found the work finished when the host's facts reached back to it (#1773), and kept that
  // for when they no longer do: otherwise the card would go back to the stage its worker last reported.
  // An issue the host says is open again is not finished, whatever was kept.
  if (entry?.finished !== undefined && issue?.state !== 'open') {
    return entry.finished;
  }
  if (pullRequest !== undefined && !merged && pullRequest.state !== 'closed') {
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
 * Finds the pull request an issue's work is in, of an open one first, else a merged one, else a closed
 * one, and the most recent among them.
 *
 * Where its worker named a branch, only pull requests proposing that branch from this repository count:
 * a fork's branch of the same name is someone else's work. A host that does not say which pull requests
 * come from forks is taken at its branch name. Where no worker named one, an open or merged pull request
 * saying it closes the issue counts, from a fork too, since merging it closes the issue just the same.
 * @param issue The issue's number.
 * @param entry What the agents said about the issue, or undefined when nobody claimed it.
 * @param pullRequests The repository's pull requests.
 * @returns Returns the pull request, or undefined when there is none.
 */
export function workPullRequestOf(
  issue: number,
  entry: AgentBoardEntry | undefined,
  pullRequests: readonly HostedPullRequest[],
): HostedPullRequest | undefined {
  const branch: string | undefined = entry?.branch;
  const matches: (pullRequest: HostedPullRequest) => boolean =
    branch === undefined
      ? (pullRequest: HostedPullRequest): boolean =>
          // One closed without merging closes nothing, so it says nothing of the issue's work.
          pullRequest.closesIssues?.includes(issue) === true && pullRequest.state !== 'closed'
      : (pullRequest: HostedPullRequest): boolean =>
          pullRequest.headRef === branch && pullRequest.fromFork !== true;
  return pullRequests
    .filter(matches)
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
