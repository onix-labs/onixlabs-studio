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
 * Finishes the work on a repository's board that its host says has finished (#1756, #1773): the parts of
 * issues that closed become done, and the issues' own entries are marked merged or closed, as their
 * cards show them, then forgotten a week on. Without it, a claimed issue that closed before the host's
 * recent lists reach back to it went back to the stage its worker last reported, and stayed there.
 *
 * An issue is known closed when the host's recently updated issues say so, or when it is missing from
 * the repository's open issues read in full. An issue's own entry is also finished when the pull request
 * for the branch its worker named merged, and none for it is still open. The host is asked only while
 * some entry is unsettled; a host that cannot answer leaves the board as it was.
 * @param request Sends a read to the repository's host.
 * @param repository The repository.
 * @param store The store of boards.
 * @param key The repository's board key.
 * @returns Returns how many entries were finished or forgotten.
 */
export async function settleBoard(
  request: BoardHostRequest,
  repository: HostedRepositoryRef,
  store: AgentBoardStore,
  key: string,
): Promise<number> {
  const unsettled: readonly AgentBoardEntry[] = (await store.read(key)).entries.filter(
    (entry: AgentBoardEntry): boolean =>
      entry.part === undefined ? entry.finished === undefined : entry.stage !== 'done',
  );
  if (unsettled.length === 0) {
    return 0;
  }
  try {
    const recent: readonly HostedIssue[] | null = await listed(
      'issues',
      request('listIssues', { repository, state: 'all', brief: true, limit: RECENT_READ_LIMIT }),
    );
    // A host that cannot list the issues, not signed in say, is asked nothing more.
    if (recent === null) {
      return 0;
    }
    const known: ReadonlyMap<number, HostedIssue> = new Map<number, HostedIssue>(
      recent.map((issue: HostedIssue): [number, HostedIssue] => [issue.number, issue]),
    );
    const open: ReadonlySet<number> | null = unsettled.some(
      (entry: AgentBoardEntry): boolean => !known.has(entry.issue),
    )
      ? await openIssues(request, repository)
      : null;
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
    const finished: readonly FinishedIssue[] = [
      ...new Set<number>(unsettled.map((entry: AgentBoardEntry): number => entry.issue)),
    ]
      .map((issue: number): FinishedIssue | null =>
        finishOf(issue, known.get(issue), open, unsettled, pullRequests),
      )
      .filter((finish: FinishedIssue | null): finish is FinishedIssue => finish !== null);
    return await store.settle(key, finished);
  } catch (error: unknown) {
    logger.error('settle-board', 'Could not read which issues finished', error);
    return 0;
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
 * Works out whether, and how, an issue's work on the board finished.
 * @param issue The issue's number.
 * @param read The issue as the host's recent issues hold it, or undefined when they do not.
 * @param open The repository's open issues, read in full, or null when they could not be.
 * @param entries The board's unsettled entries.
 * @param pullRequests The repository's recently updated pull requests.
 * @returns Returns how it finished, or null while it is still being worked.
 */
function finishOf(
  issue: number,
  read: HostedIssue | undefined,
  open: ReadonlySet<number> | null,
  entries: readonly AgentBoardEntry[],
  pullRequests: readonly HostedPullRequest[],
): FinishedIssue | null {
  // An issue missing from the open ones read in full is closed: one deleted or moved away is as gone.
  const closed: boolean =
    read === undefined ? open !== null && !open.has(issue) : read.state === 'closed';
  const own: AgentBoardEntry | undefined = entries.find(
    (entry: AgentBoardEntry): boolean => entry.issue === issue && entry.part === undefined,
  );
  const branchMerged: boolean = own?.branch !== undefined && hasMerged(own.branch, pullRequests);
  if (!closed && !branchMerged) {
    return null;
  }
  const mergedClosing: boolean = pullRequests.some(
    (pullRequest: HostedPullRequest): boolean =>
      pullRequest.state === 'merged' && pullRequest.closesIssues?.includes(issue) === true,
  );
  const at: number = read === undefined ? NaN : Date.parse(read.closedAt ?? read.updatedAt);
  return {
    issue,
    finished: branchMerged || (closed && mergedClosing) ? 'merged' : 'closed',
    closed,
    ...(Number.isNaN(at) || !closed ? {} : { at }),
  };
}

/**
 * Determines whether the work on a branch merged: a pull request proposing it from this repository
 * merged, and none for it is still open — the same pull request the board's card follows.
 * @param branch The branch.
 * @param pullRequests The repository's recently updated pull requests.
 * @returns Returns true when it merged.
 */
function hasMerged(branch: string, pullRequests: readonly HostedPullRequest[]): boolean {
  const proposing: readonly HostedPullRequest[] = pullRequests.filter(
    (pullRequest: HostedPullRequest): boolean =>
      pullRequest.headRef === branch && pullRequest.fromFork !== true,
  );
  return (
    proposing.some((pullRequest: HostedPullRequest): boolean => pullRequest.state === 'merged') &&
    !proposing.some(
      (pullRequest: HostedPullRequest): boolean => (pullRequest.state ?? 'open') === 'open',
    )
  );
}

/**
 * Reads the numbers of all the repository's open issues, or learns that it cannot. A host may count
 * pull requests among the issues it pages through, as GitHub does, so a list of open issues cut short by
 * its limit can come back shorter than the limit: the list counts as whole only when its open issues and
 * open pull requests together fall short of it.
 * @param request Sends a read to the repository's host.
 * @param repository The repository.
 * @returns Returns the open issues' numbers, or null when they could not all be read.
 */
async function openIssues(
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
  return new Set<number>(issues.map((issue: HostedIssue): number => issue.number));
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
