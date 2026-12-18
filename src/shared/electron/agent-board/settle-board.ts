import type { AgentBoardEntry } from '@shared/api/agent-board-channels';
import type {
  HostedIssue,
  HostedPullRequest,
  HostedRepositoryRef,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { logger } from '@shared/electron/logger';
import type { AgentBoardStore, FinishedIssue } from './agent-board-store';

/**
 * Names the reads settling a board makes of the repository's host.
 */
export type BoardHostOp = 'listIssues' | 'listPullRequests';

/**
 * Sends one read to the plugin serving a board's repository: an agent run's own hosting, or Studio's on
 * the user's behalf.
 */
export type BoardHostRequest = <Op extends BoardHostOp>(
  op: Op,
  params: HostingParams<Op>,
) => Promise<HostingResponse<Op>>;

/**
 * Describes a host's answer to a request for a list: the list, or why it could not give it.
 */
type ListAnswer<T> =
  | { readonly ok: true; readonly result: readonly T[] }
  | { readonly ok: false; readonly error: string };

/**
 * How many of the repository's most recently updated issues and pull requests are read: one page, which
 * says when each issue closed lately, and which pull requests merged.
 */
const RECENT_READ_LIMIT: number = 100;

/**
 * The most open issues, and open pull requests, read to learn which claimed issues are no longer open,
 * a page of a hundred at a time; a repository with more is not settled that way.
 */
const OPEN_READ_LIMIT: number = 1_000;

/**
 * Holds, for each store and board, the claimed numbers the last settling found missing from everything
 * open but could not place otherwise. Missing once may be a read that skipped it — a list paged by most
 * recently updated skips an issue updated while it is read — so only one missing twice running is closed.
 */
const missingBefore: WeakMap<AgentBoardStore, Map<string, ReadonlySet<number>>> = new WeakMap<
  AgentBoardStore,
  Map<string, ReadonlySet<number>>
>();

/**
 * Holds, for each store and board, the settling running now.
 */
const inFlight: WeakMap<AgentBoardStore, Map<string, Promise<number>>> = new WeakMap<
  AgentBoardStore,
  Map<string, Promise<number>>
>();

/**
 * Settles the work on a repository's board against what its host says (#1756, #1773): the parts of
 * issues that closed become done, the issues' own entries are marked merged or closed, as their cards
 * show them, and then forgotten a week on; an issue finished that the host says is open again is put
 * back to work. Without it, a claimed issue that closed before the host's recent lists reach back to it
 * went back to the stage its worker last reported, and stayed there.
 *
 * A claimed number is closed when the host's recent issues or pull requests say so — a claim may name a
 * pull request rather than an issue — or when it is missing from every open issue and open pull request,
 * read in full, at two settlings running. It is open when any of those says so. An issue closed by a
 * merged pull request, or whose worker's branch merged, is merged. Work reported while the host was being
 * read is left for the next settling, and the finished work past its week is forgotten either way.
 *
 * One settling of a board runs at a time, whoever asks — a window, an agent reading the board, a claim
 * on a full board: a caller asking while one runs shares it, so two reads of the host can never both
 * count as the two misses that close a claim.
 * @param request Sends a read to the repository's host.
 * @param repository The repository.
 * @param store The store of boards.
 * @param key The repository's board key.
 * @returns Returns how many entries were finished, put back to work, or forgotten.
 */
export function settleBoard(
  request: BoardHostRequest,
  repository: HostedRepositoryRef,
  store: AgentBoardStore,
  key: string,
): Promise<number> {
  let running: Map<string, Promise<number>> | undefined = inFlight.get(store);
  if (running === undefined) {
    running = new Map<string, Promise<number>>();
    inFlight.set(store, running);
  }
  const current: Promise<number> | undefined = running.get(key);
  if (current !== undefined) {
    return current;
  }
  const settling: Promise<number> = settleOnce(request, repository, store, key).finally(
    (): void => {
      running?.delete(key);
    },
  );
  running.set(key, settling);
  return settling;
}

/**
 * Settles a board once: see {@link settleBoard}.
 * @param request Sends a read to the repository's host.
 * @param repository The repository.
 * @param store The store of boards.
 * @param key The repository's board key.
 * @returns Returns how many entries were finished, put back to work, or forgotten.
 */
async function settleOnce(
  request: BoardHostRequest,
  repository: HostedRepositoryRef,
  store: AgentBoardStore,
  key: string,
): Promise<number> {
  const startedAt: number = store.time();
  const entries: readonly AgentBoardEntry[] = (await store.read(key)).entries;
  // The numbers still being worked: an issue's own entry not finished, or a part not done.
  const working: ReadonlySet<number> = new Set<number>(
    entries
      .filter((entry: AgentBoardEntry): boolean =>
        entry.part === undefined ? entry.finished === undefined : entry.stage !== 'done',
      )
      .map((entry: AgentBoardEntry): number => entry.issue),
  );
  // And the issues finished, which the host may say are open again: a reopened issue is updated, so the
  // recent lists alone are asked about them, never the open ones in full.
  const claimed: readonly number[] = [
    ...new Set<number>([
      ...working,
      ...entries
        .filter((entry: AgentBoardEntry): boolean => entry.finished !== undefined)
        .map((entry: AgentBoardEntry): number => entry.issue),
    ]),
  ];
  // Forgetting what finished long ago needs nothing from the host.
  const forgetOnly: () => Promise<number> = (): Promise<number> =>
    store.settle(key, [], [], startedAt);
  if (claimed.length === 0) {
    return forgetOnly();
  }
  try {
    const recent: readonly HostedIssue[] | null = await listed(
      'issues',
      request('listIssues', { repository, state: 'all', brief: true, limit: RECENT_READ_LIMIT }),
    );
    // A host that cannot list the issues, not signed in say, is asked nothing more.
    if (recent === null) {
      return await forgetOnly();
    }
    const pullRequests: readonly HostedPullRequest[] =
      (await listed(
        'pull requests',
        request('listPullRequests', {
          repository,
          state: 'all',
          brief: true,
          limit: RECENT_READ_LIMIT,
        }),
      )) ?? [];
    const issues: ReadonlyMap<number, HostedIssue> = new Map<number, HostedIssue>(
      recent.map((issue: HostedIssue): [number, HostedIssue] => [issue.number, issue]),
    );
    const pulls: ReadonlyMap<number, HostedPullRequest> = new Map<number, HostedPullRequest>(
      pullRequests.map((pull: HostedPullRequest): [number, HostedPullRequest] => [
        pull.number,
        pull,
      ]),
    );
    const open: ReadonlySet<number> | null = [...working].some(
      (number: number): boolean => !issues.has(number) && !pulls.has(number),
    )
      ? await openWork(request, repository)
      : null;
    const missedBefore: ReadonlySet<number> = boardMemory(store).get(key) ?? new Set<number>();
    const missing: Set<number> = new Set<number>();
    const finished: FinishedIssue[] = [];
    const reopened: number[] = [];
    for (const number of claimed) {
      const state: ClaimState = stateOf(
        number,
        issues.get(number),
        pulls.get(number),
        working.has(number) ? open : null,
      );
      if (state.kind === 'open') {
        reopened.push(number);
      } else if (state.kind === 'closed') {
        // Where the host did not say when, dated now, so it shows as finished for its week.
        finished.push(
          finishOf(number, state.at ?? startedAt, entries, pullRequests, pulls.get(number)),
        );
      } else if (state.kind === 'missing') {
        if (missedBefore.has(number)) {
          // When it closed is not known: dated now, so it shows as Closed for its week.
          finished.push(finishOf(number, startedAt, entries, pullRequests, undefined));
        } else {
          missing.add(number);
        }
      }
    }
    boardMemory(store).set(key, missing);
    return await store.settle(key, finished, reopened, startedAt);
  } catch (error: unknown) {
    logger.error('settle-board', 'Could not read which issues finished', error);
    return forgetOnly();
  }
}

/**
 * Reads a repository from its board key (see `agentBoardKey`): its host, then its owner, then its name.
 * @param key The board key.
 * @returns Returns the repository, or null when the key does not name one.
 */
export function repositoryOfBoardKey(key: string): HostedRepositoryRef | null {
  const segments: readonly string[] = key.split('/');
  if (segments.length < 3 || segments.some((segment: string): boolean => segment.length === 0)) {
    return null;
  }
  // A host that nests repositories in groups keeps every segment between host and name as the owner.
  return {
    host: segments[0] ?? '',
    owner: segments.slice(1, -1).join('/'),
    name: segments[segments.length - 1] ?? '',
  };
}

/**
 * Describes what the host says of a claimed number: open; closed, and when where it says; missing from
 * everything open read in full; or unknown.
 */
type ClaimState =
  | { readonly kind: 'open' }
  | { readonly kind: 'closed'; readonly at: number | undefined }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unknown' };

/**
 * Works out what the host says of a claimed number, the recent lists first: an issue, or a pull request
 * claimed by its own number.
 * @param number The claimed number.
 * @param issue The issue of that number among the recent ones, or undefined.
 * @param pull The pull request of that number among the recent ones, or undefined.
 * @param open Every open issue's and pull request's number, read in full, or null when they could not be.
 * @returns Returns its state.
 */
function stateOf(
  number: number,
  issue: HostedIssue | undefined,
  pull: HostedPullRequest | undefined,
  open: ReadonlySet<number> | null,
): ClaimState {
  if (issue !== undefined) {
    return issue.state === 'open'
      ? { kind: 'open' }
      : { kind: 'closed', at: timeOf(issue.closedAt ?? issue.updatedAt) };
  }
  if (pull !== undefined) {
    // A pull request says when it was updated nowhere in a brief list: dated when it was settled.
    return (pull.state ?? 'open') === 'open' ? { kind: 'open' } : { kind: 'closed', at: undefined };
  }
  if (open === null) {
    return { kind: 'unknown' };
  }
  return open.has(number) ? { kind: 'open' } : { kind: 'missing' };
}

/**
 * Works out how a closed claim finished: merged when a merged pull request closes the issue, its worker's
 * branch merged from this repository, or the claim is itself a merged pull request; else closed.
 * @param issue The claimed number.
 * @param at When it finished, or undefined when that is not known.
 * @param entries The board's entries.
 * @param pullRequests The repository's recently updated pull requests.
 * @param pull The claim's own pull request, where the claim names one.
 * @returns Returns how it finished.
 */
function finishOf(
  issue: number,
  at: number | undefined,
  entries: readonly AgentBoardEntry[],
  pullRequests: readonly HostedPullRequest[],
  pull: HostedPullRequest | undefined,
): FinishedIssue {
  const branch: string | undefined = entries.find(
    (entry: AgentBoardEntry): boolean => entry.issue === issue && entry.part === undefined,
  )?.branch;
  const merged: boolean =
    pull?.state === 'merged' ||
    (branch !== undefined && hasMerged(branch, pullRequests)) ||
    pullRequests.some(
      (pullRequest: HostedPullRequest): boolean =>
        pullRequest.state === 'merged' && pullRequest.closesIssues?.includes(issue) === true,
    );
  return {
    issue,
    finished: merged ? 'merged' : 'closed',
    closed: true,
    ...(at === undefined ? {} : { at }),
  };
}

/**
 * Determines whether the work on a branch merged: a pull request proposing it from this repository
 * merged, and none for it is still open. A host that does not say which pull requests come from forks
 * is not taken at its branch name here: a fork's branch of the same name is someone else's work.
 * @param branch The branch.
 * @param pullRequests The repository's recently updated pull requests.
 * @returns Returns true when it merged.
 */
function hasMerged(branch: string, pullRequests: readonly HostedPullRequest[]): boolean {
  const proposing: readonly HostedPullRequest[] = pullRequests.filter(
    (pullRequest: HostedPullRequest): boolean =>
      pullRequest.headRef === branch && pullRequest.fromFork === false,
  );
  return (
    proposing.some((pullRequest: HostedPullRequest): boolean => pullRequest.state === 'merged') &&
    !proposing.some(
      (pullRequest: HostedPullRequest): boolean => (pullRequest.state ?? 'open') === 'open',
    )
  );
}

/**
 * Reads the numbers of all the repository's open issues and open pull requests, or learns that it cannot.
 * A host may count pull requests among the issues it pages through, as GitHub does, so a list of open
 * issues cut short by its limit can come back shorter than the limit: the lists count as whole only when
 * together they fall short of it.
 * @param request Sends a read to the repository's host.
 * @param repository The repository.
 * @returns Returns the open numbers, or null when they could not all be read.
 */
async function openWork(
  request: BoardHostRequest,
  repository: HostedRepositoryRef,
): Promise<ReadonlySet<number> | null> {
  const [issues, pullRequests]: [
    readonly HostedIssue[] | null,
    readonly HostedPullRequest[] | null,
  ] = await Promise.all([
    listed(
      'open issues',
      request('listIssues', { repository, state: 'open', brief: true, limit: OPEN_READ_LIMIT }),
    ),
    listed(
      'open pull requests',
      request('listPullRequests', {
        repository,
        state: 'open',
        brief: true,
        limit: OPEN_READ_LIMIT,
      }),
    ),
  ]);
  if (issues === null || pullRequests === null) {
    return null;
  }
  if (issues.length + pullRequests.length >= OPEN_READ_LIMIT) {
    return null;
  }
  return new Set<number>([
    ...issues.map((issue: HostedIssue): number => issue.number),
    ...pullRequests.map((pull: HostedPullRequest): number => pull.number),
  ]);
}

/**
 * Gets what the last settlings of a store's boards found missing.
 * @param store The store.
 * @returns Returns the numbers missing, by board key.
 */
function boardMemory(store: AgentBoardStore): Map<string, ReadonlySet<number>> {
  let memory: Map<string, ReadonlySet<number>> | undefined = missingBefore.get(store);
  if (memory === undefined) {
    memory = new Map<string, ReadonlySet<number>>();
    missingBefore.set(store, memory);
  }
  return memory;
}

/**
 * Reads a time the host gave.
 * @param text The time, as ISO 8601.
 * @returns Returns it in milliseconds since the epoch, or undefined when it is not one.
 */
function timeOf(text: string): number | undefined {
  const time: number = Date.parse(text);
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Waits for a list the host was asked for.
 * @param what What was asked for, for the log.
 * @param response The host's answer, to come.
 * @returns Returns the list, or null when the host could not give it.
 */
async function listed<T>(
  what: string,
  response: Promise<ListAnswer<T>>,
): Promise<readonly T[] | null> {
  const answer: ListAnswer<T> = await response;
  if (!answer.ok) {
    logger.debug('settle-board', `Could not read the ${what}: ${answer.error}`);
    return null;
  }
  return answer.result;
}
