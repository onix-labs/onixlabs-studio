import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type { BoardColumnConfig, BoardConfigRead } from '@shared/api/board-config';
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
  BoardColumn,
  BoardLabel,
  BoardParts,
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
   * Gets the repository's open issues, as its host lists them. Each is a card.
   */
  readonly issues: readonly HostedIssue[];

  /**
   * Gets the repository's recently updated issues of every state, read only to learn what became of
   * claimed issues no longer among the open ones: one closed since is Closed. They add no cards.
   */
  readonly recentIssues?: readonly HostedIssue[];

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

  /**
   * Gets what was read of the team's board settings (#1680), or undefined for Studio's defaults.
   */
  readonly settings?: BoardConfigRead;
}

/**
 * Builds a repository's agent work board (#1683): a card for each open issue and each issue an agent
 * claimed, at the stage the facts and the agents' reports put it.
 *
 * Studio reads what it can see for itself from the host, and those facts win over any report: a merged
 * pull request puts the work Merged, an issue known to be closed is Closed (with a pull request or
 * without), and an open pull request puts it at Pull Request (or Review, when its worker says it is being
 * reviewed). Before there is a pull request the worker's own report stands: In Progress, Testing or
 * Review. An issue nobody has claimed is Open. Work Studio found finished earlier stays Merged or Closed
 * once the host's recent lists no longer reach back to it (#1773).
 *
 * A card's pull request is the one proposing the branch its worker named, from this repository rather
 * than a fork. When no worker named a branch, it is one whose description says it closes the issue
 * (`Closes #12`), so work done without reporting still moves its card.
 *
 * A card is blocked (#1693) while any issue it waits on — by the host's "blocked by" links or its
 * worker's report, combined — is neither merged nor closed. Each card names only what it waits on
 * directly, so a chain reads link by link.
 *
 * Where several agents share an issue, each claimed part is a card of its own (#1756), moving across
 * the board on its own and counted on every part card's issue tag: see {@link partFactsOf}.
 * @param sources What the board is built from.
 * @returns Returns the board.
 */
export function buildBoard(sources: BoardSources): Board {
  // The issues' own entries; the parts' are cards beside them (#1756).
  const own: ReadonlyMap<number, AgentBoardEntry> = new Map<number, AgentBoardEntry>(
    sources.entries
      .filter((entry: AgentBoardEntry): boolean => entry.part === undefined)
      .map((entry: AgentBoardEntry): [number, AgentBoardEntry] => [entry.issue, entry]),
  );
  const parts: readonly AgentBoardEntry[] = sources.entries.filter(
    (entry: AgentBoardEntry): boolean => entry.part !== undefined,
  );
  const open: ReadonlyMap<number, HostedIssue> = new Map<number, HostedIssue>(
    sources.issues.map((issue: HostedIssue): [number, HostedIssue] => [issue.number, issue]),
  );
  const parted: ReadonlySet<number> = new Set<number>(
    parts.map((entry: AgentBoardEntry): number => entry.issue),
  );
  const numbers: readonly number[] = [
    ...new Set<number>([...open.keys(), ...own.keys(), ...parted]),
  ];
  // The open list is the fresher where both hold an issue; the recent one only fills in the rest.
  const known: ReadonlyMap<number, HostedIssue> = new Map<number, HostedIssue>([
    ...(sources.recentIssues ?? []).map((issue: HostedIssue): [number, HostedIssue] => [
      issue.number,
      issue,
    ]),
    ...open,
  ]);
  const pullRequests: ReadonlyMap<number, HostedPullRequest | undefined> = new Map<
    number,
    HostedPullRequest | undefined
  >(
    numbers.map((issue: number): [number, HostedPullRequest | undefined] => [
      issue,
      pullRequestOf(issue, own.get(issue), sources.pullRequests),
    ]),
  );
  const stages: ReadonlyMap<number, BoardStage> = new Map<number, BoardStage>(
    numbers.map((issue: number): [number, BoardStage] => [
      issue,
      stageOf(known.get(issue), own.get(issue), pullRequests.get(issue)),
    ]),
  );
  const partCards: readonly CardFacts[] = parts.map((entry: AgentBoardEntry): CardFacts =>
    partFactsOf(entry, known.get(entry.issue), stages, open, sources.pullRequests),
  );
  const counts: ReadonlyMap<number, BoardParts> = partCountsOf(partCards);
  // An issue whose work is split into parts that nobody claimed as a whole is shown by its parts alone
  // while it is merely Open: its own card would sit there, unworked, beside the parts being worked. Once
  // it has a pull request, or the host says it moved on, that is the issue's own news, and it shows.
  const issueCards: readonly CardFacts[] = numbers
    .filter(
      (issue: number): boolean =>
        own.has(issue) ||
        !parted.has(issue) ||
        pullRequests.get(issue) !== undefined ||
        stages.get(issue) !== 'open',
    )
    .map((issue: number): CardFacts => ({
      number: issue,
      issue: known.get(issue),
      entry: own.get(issue),
      pullRequest: pullRequests.get(issue),
      stage: stages.get(issue) ?? 'open',
      blockers: blockersOf(issue, known.get(issue), own.get(issue), stages, open),
    }));
  return {
    repository: sources.repository,
    ...boardSettingsOf(sources.settings),
    cards: [
      ...issueCards.map((facts: CardFacts): BoardCard => cardOf(facts, sources.now)),
      ...partCards.map((facts: CardFacts): BoardCard =>
        cardOf({ ...facts, parts: counts.get(facts.number) }, sources.now),
      ),
    ],
  };
}

/**
 * Describes what a card is built from: its issue, what was said about it, and the facts worked out.
 */
interface CardFacts {
  /**
   * Gets the issue's number.
   */
  readonly number: number;

  /**
   * Gets the issue, or undefined when it was not read.
   */
  readonly issue: HostedIssue | undefined;

  /**
   * Gets what the agents said about the card's work, or undefined when nobody claimed it.
   */
  readonly entry: AgentBoardEntry | undefined;

  /**
   * Gets the pull request its work is in, or undefined when there is none.
   */
  readonly pullRequest: HostedPullRequest | undefined;

  /**
   * Gets the stage the work is at.
   */
  readonly stage: BoardStage;

  /**
   * Gets the issues that still hold it up.
   */
  readonly blockers: readonly number[];

  /**
   * Gets how far the issue's parts have got, on a part card, or undefined on the issue's own card.
   */
  readonly parts?: BoardParts | undefined;
}

/**
 * Works out what a part's card is built from (#1756). Once the issue itself is finished — its pull
 * request merged, or it closed — every part finishes with it, at the issue's stage; until then a part
 * reported done is Done, and any other is wherever its own worker and its own branch's pull request put
 * it. A part has a
 * pull request only where its worker named a branch: one that merely closes the issue is the issue's.
 * It is blocked by what its worker named and by what the host says holds up its issue.
 * @param entry What the agents said about the part.
 * @param issue The issue, or undefined when it was not read.
 * @param stages The stage of every issue on the board.
 * @param open The issues read, by number.
 * @param pullRequests The repository's pull requests.
 * @returns Returns the facts.
 */
function partFactsOf(
  entry: AgentBoardEntry,
  issue: HostedIssue | undefined,
  stages: ReadonlyMap<number, BoardStage>,
  open: ReadonlyMap<number, HostedIssue>,
  pullRequests: readonly HostedPullRequest[],
): CardFacts {
  const pullRequest: HostedPullRequest | undefined =
    entry.branch === undefined ? undefined : pullRequestOf(entry.issue, entry, pullRequests);
  const issueStage: BoardStage | undefined = stages.get(entry.issue);
  const stage: BoardStage =
    issueStage !== undefined && isFinished(issueStage)
      ? issueStage
      : stageOf(issue, entry, pullRequest);
  return {
    number: entry.issue,
    issue,
    entry,
    pullRequest,
    stage,
    blockers: blockersOf(entry.issue, issue, entry, stages, open),
  };
}

/**
 * Counts, for each issue with parts, how many there are and how many are done.
 * @param parts The parts' cards, as worked out.
 * @returns Returns the counts, by issue.
 */
function partCountsOf(parts: readonly CardFacts[]): ReadonlyMap<number, BoardParts> {
  const counts: Map<number, BoardParts> = new Map<number, BoardParts>();
  for (const part of parts) {
    const count: BoardParts = counts.get(part.number) ?? { done: 0, total: 0 };
    counts.set(part.number, {
      done: count.done + (isSettled(part.stage) ? 1 : 0),
      total: count.total + 1,
    });
  }
  return counts;
}

/**
 * Determines whether a stage is work nobody is on any more: a part done (#1756), or work finished.
 * @param stage The stage.
 * @returns Returns true when it is.
 */
function isSettled(stage: BoardStage): boolean {
  return stage === 'done' || isFinished(stage);
}

/**
 * Determines whether a stage is finished work: merged or closed.
 * @param stage The stage.
 * @returns Returns true when it is.
 */
function isFinished(stage: BoardStage): boolean {
  return stage === 'merged' || stage === 'closed';
}

/**
 * Works out a board's columns and limit from the team's settings (#1680): its own columns where it named
 * them, else one per stage; and the problem with the settings, if any, which leaves Studio's defaults.
 * @param settings What was read of the team's settings, or undefined for none.
 * @returns Returns the board's columns, and its limit and problem where there are any.
 */
export function boardSettingsOf(
  settings: BoardConfigRead | undefined,
): Pick<Board, 'columns' | 'agentLimit' | 'settingsProblem'> {
  const columns: readonly BoardColumnConfig[] | undefined = settings?.config.columns;
  const agentLimit: number | undefined = settings?.config.maxAgents;
  return {
    columns:
      columns === undefined
        ? DEFAULT_BOARD_COLUMNS
        : columns.map((column: BoardColumnConfig): BoardColumn => ({
            title: column.name,
            stages: column.stages,
          })),
    ...(agentLimit === undefined ? {} : { agentLimit }),
    ...(settings?.problem === undefined ? {} : { settingsProblem: settings.problem }),
  };
}

/**
 * Works out which of the issues a card waits on still hold it up. One the host links counts unless the
 * board knows it finished: the host lists only open blockers, which may lie beyond the issues read. One a
 * worker reported counts only while it is among the open issues read and unfinished: an issue that
 * closed leaves the open ones, and must not hold the card up for good. The trade-off: an open blocker a
 * worker named that lies beyond the issues read reads as done.
 * @param number The card's issue.
 * @param issue The issue, or undefined when it is no longer open.
 * @param entry What the agents said about it, or undefined when nobody claimed it.
 * @param stages The stage of every issue on the board.
 * @param open The issues read, by number.
 * @returns Returns the blockers, in the order named, or an empty list when none holds it up.
 */
function blockersOf(
  number: number,
  issue: HostedIssue | undefined,
  entry: AgentBoardEntry | undefined,
  stages: ReadonlyMap<number, BoardStage>,
  open: ReadonlyMap<number, HostedIssue>,
): readonly number[] {
  const linked: ReadonlySet<number> = new Set<number>(issue?.blockedBy ?? []);
  return [...new Set<number>([...linked, ...(entry?.blockedBy ?? [])])].filter(
    (blocker: number): boolean => {
      if (blocker === number) {
        return false;
      }
      const stage: BoardStage | undefined = stages.get(blocker);
      const unfinished: boolean = stage !== 'merged' && stage !== 'closed';
      if (linked.has(blocker)) {
        return stage === undefined || unfinished;
      }
      return open.get(blocker)?.state === 'open' && unfinished;
    },
  );
}

/**
 * Builds one card.
 * @param facts What it is built from.
 * @param now The time now, in milliseconds since the epoch.
 * @returns Returns the card.
 */
function cardOf(facts: CardFacts, now: number): BoardCard {
  const { number, issue, entry, pullRequest, stage, blockers, parts } = facts;
  const finished: boolean = isSettled(stage);
  const moved: number = Math.max(
    entry?.updatedAt ?? 0,
    issue === undefined ? 0 : Date.parse(issue.updatedAt) || 0,
  );
  // A fork's branch name alone would point at a branch this repository does not have.
  const branch: string | undefined =
    entry?.branch ?? (pullRequest?.fromFork === true ? undefined : pullRequest?.headRef);
  const shownPullRequest: BoardPullRequest | undefined =
    pullRequest === undefined
      ? undefined
      : {
          number: pullRequest.number,
          checks: CHECKS[pullRequest.checks],
          ...(pullRequest.url ? { url: pullRequest.url } : {}),
        };
  return {
    issue: number,
    ...(entry?.part === undefined ? {} : { part: entry.part }),
    ...(parts === undefined ? {} : { parts }),
    title: issue?.title ?? `Issue #${number}`,
    ...(issue?.url ? { url: issue.url } : {}),
    labels: (issue?.labels ?? []).map(labelOf),
    stage,
    updated: ageOf(moved, now),
    ...(moved > 0 ? { movedAt: moved } : {}),
    ...(entry === undefined || finished
      ? {}
      : {
          worker: { name: entry.worker, parent: false, running: entry.needsYou === undefined },
        }),
    ...(entry?.needsYou === undefined || finished ? {} : { needsYou: entry.needsYou }),
    ...(blockers.length === 0 || finished ? {} : { blockedBy: blockers }),
    ...(branch === undefined ? {} : { branch }),
    ...(entry?.note === undefined || finished ? {} : { note: entry.note }),
    ...(entry?.conversation === undefined || finished ? {} : { conversation: entry.conversation }),
    ...(shownPullRequest === undefined ? {} : { pullRequest: shownPullRequest }),
  };
}

/**
 * Works out the stage a card is at, the host's facts first and the worker's report after.
 * @param issue The issue, or undefined when it was not read.
 * @param entry What the agents said about it, or undefined when nobody claimed it.
 * @param pullRequest The pull request its work is in, or undefined when there is none.
 * @returns Returns the stage.
 */
function stageOf(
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
function pullRequestOf(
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
