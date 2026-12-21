// The GitHub REST client behind the hosting protocol (#820). Moved from core's forge contribution
// (#432), which it replaces: the same requests, entity-tag cache and rate-limit ledger, now answering
// the protocol's host-neutral types, plus the account and repository listing #805 is built against.
import type { HostingListOptions } from './protocol';
import { Clock, EtagCache, RateLimitLedger } from './budget';
import { GitHubAuth, ResolvedCredential } from './auth';
import { debug } from './log';
import { GitHubProjects } from './projects';
import {
  HostedAccount,
  HostedAuthStatus,
  HostedCheckStatus,
  HostedCiRun,
  HostedCiRunStatus,
  HostedCloseReason,
  HostedIdentity,
  HostedIssue,
  HostedIssueComment,
  HostedIssueEdit,
  HostedIssueType,
  HostedLabel,
  HostedPullRequest,
  HostedPullRequestEdit,
  HostedRepository,
  HostedRepositoryRef,
  HostingAuthMode,
  HostingCapability,
  HostingErrorCode,
} from './protocol';

/**
 * The most reads of issues' blockers in flight at once (#1693), clear of GitHub's limit on concurrent
 * requests.
 */
const BLOCKER_READS: number = 6;

/**
 * The most reads of pull requests' checks in flight at once (#1679), for the same reason. Each pull
 * request's checks take two requests.
 */
const CHECK_READS: number = 6;

/**
 * Runs a task for each item, at most a given number at once, so a long list never fires all its requests
 * together.
 * @param items The items.
 * @param limit The most tasks in flight at once.
 * @param task The task.
 * @returns Returns each task's result, in the items' order.
 */
async function pooled<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<readonly R[]> {
  const results: R[] = new Array<R>(items.length);
  let next: number = 0;
  const worker: () => Promise<void> = async (): Promise<void> => {
    while (next < items.length) {
      const index: number = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, (): Promise<void> => worker()),
  );
  return results;
}

/**
 * How many of an issue's blockers are read: GitHub's largest page.
 */
const BLOCKER_PAGE_SIZE: number = 100;

/**
 * How many entries a list request asks for. One page is deliberate: a panel's sections are a glance at
 * what is open, not a browser, and paging would cost rate-limit budget for rows nobody scrolls to.
 */
const PAGE_SIZE: number = 50;

/**
 * Holds the most items GitHub returns in one page; a larger limit is read a page at a time.
 */
const MAX_PER_PAGE: number = 100;

/**
 * Holds the largest list a request may ask for, bounding untrusted input.
 */
const MAX_LIST_LIMIT: number = 1000;

/**
 * How many repositories each page of a listing asks for: GitHub's maximum.
 */
const REPOSITORY_PAGE_SIZE: number = 100;

/**
 * The most pages a repository listing reads (#805). Unlike a panel's glance at what is open, the
 * repository browser is a browser — but an account with thousands of repositories would spend the
 * rate-limit budget on pages nobody scrolls to, so a listing stops at a thousand.
 */
const REPOSITORY_PAGE_LIMIT: number = 10;

/**
 * The API version header GitHub asks integrations to pin.
 */
const API_VERSION: string = '2022-11-28';

/**
 * The most labels or milestones an edit reads when it checks a name against what the repository has:
 * three pages, far more than a repository keeps.
 */
const NAME_LIST_LIMIT: number = 300;

/**
 * The check-run conclusions that mean the user has something to fix.
 */
const FAILING_CONCLUSIONS: readonly string[] = [
  'failure',
  'timed_out',
  'action_required',
  'startup_failure',
];

/**
 * Describes what a request produced: its result, or why it failed.
 */
export type Outcome<T> =
  | { readonly ok: true; readonly result: T }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code?: HostingErrorCode;
      readonly retryAt?: string;
    };

/**
 * Describes a fetch response, as much of one as this reads.
 */
export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  header(name: string): string | null;
}

/**
 * Performs an HTTP request. Injected so the client is testable without a network.
 */
export type Http = (
  url: string,
  init: {
    readonly method?: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
  },
) => Promise<HttpResponse>;

/**
 * The state kept per host: its cache and budget, both of which belong to the credential they were
 * filled against and are dropped when it changes.
 */
interface HostState {
  readonly cache: EtagCache;
  readonly ledger: RateLimitLedger;
  seenToken: string | null;
}

/**
 * The raw account shape, as much of it as this reads.
 */
interface RawUser {
  readonly login?: unknown;
  readonly name?: unknown;
  readonly type?: unknown;
}

/**
 * The raw repository shape, as much of it as this reads.
 */
interface RawRepository {
  readonly full_name?: unknown;
  readonly language?: unknown;
  readonly stargazers_count?: unknown;
  readonly fork?: unknown;
  readonly archived?: unknown;
  readonly forks_count?: unknown;
  readonly open_issues_count?: unknown;
  readonly topics?: unknown;
  readonly license?: { readonly spdx_id?: unknown; readonly name?: unknown } | null;
  readonly homepage?: unknown;
  readonly pushed_at?: unknown;
  readonly name?: unknown;
  readonly owner?: RawUser;
  readonly description?: unknown;
  readonly private?: unknown;
  readonly default_branch?: unknown;
  readonly clone_url?: unknown;
  readonly ssh_url?: unknown;
  readonly html_url?: unknown;
  readonly updated_at?: unknown;
  readonly has_issues?: unknown;
  readonly permissions?: { readonly push?: unknown; readonly triage?: unknown };
}

/**
 * The raw pull-request shape, as much of it as this reads.
 */
interface RawPullRequest {
  readonly node_id?: unknown;
  readonly number?: unknown;
  readonly title?: unknown;
  readonly html_url?: unknown;
  readonly draft?: unknown;
  readonly state?: unknown;
  readonly merged_at?: unknown;
  readonly user?: RawUser;
  readonly body?: unknown;
  readonly head?: {
    readonly ref?: unknown;
    readonly sha?: unknown;
    readonly repo?: RawRepoRef | null;
  };
  readonly base?: { readonly repo?: RawRepoRef | null };
}

/**
 * The raw shape of the repository a pull request's head or base branch lives in, as much as this reads.
 */
interface RawRepoRef {
  readonly id?: unknown;
  readonly full_name?: unknown;
}

/**
 * The raw issue shape, as much of it as this reads.
 */
interface RawIssue {
  readonly id?: unknown;
  readonly number?: unknown;
  readonly title?: unknown;
  readonly html_url?: unknown;
  readonly user?: RawUser;
  readonly pull_request?: unknown;
  readonly labels?: readonly { readonly name?: unknown }[];
  readonly assignees?: readonly RawUser[];
  readonly state?: unknown;
  readonly body?: unknown;
  readonly created_at?: unknown;
  readonly updated_at?: unknown;
  readonly closed_at?: unknown;
  readonly comments?: unknown;
  readonly milestone?: { readonly title?: unknown } | null;
  readonly type?: { readonly name?: unknown } | null;
  readonly issue_dependencies_summary?: { readonly blocked_by?: unknown } | null;
}

/**
 * The raw issue-type shape, as much of it as this reads.
 */
interface RawIssueType {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly is_enabled?: unknown;
}

/**
 * The raw label shape, as much of it as this reads.
 */
interface RawLabel {
  readonly name?: unknown;
  readonly description?: unknown;
}

/**
 * The raw milestone shape, as much of it as this reads.
 */
interface RawMilestone {
  readonly number?: unknown;
  readonly title?: unknown;
}

/**
 * The comment fields read from GitHub's issue-comments endpoint.
 */
interface RawIssueComment {
  readonly id?: unknown;
  readonly user?: RawUser;
  readonly body?: unknown;
  readonly created_at?: unknown;
  readonly html_url?: unknown;
}

/**
 * The raw workflow-run shape, as much of it as this reads.
 */
interface RawWorkflowRun {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly status?: unknown;
  readonly conclusion?: unknown;
  readonly html_url?: unknown;
  readonly head_branch?: unknown;
  readonly event?: unknown;
  readonly run_started_at?: unknown;
  readonly created_at?: unknown;
}

/**
 * Reads a value as a string, falling back when it is absent or another type. The API is external input:
 * every field is treated as optional-and-possibly-wrong rather than trusted to match the documentation.
 * @param value The value to read.
 * @param fallback The value to use when it is not a string.
 * @returns Returns the string.
 */
function asString(value: unknown, fallback: string = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Reads a value as a number, falling back when it is absent or another type.
 * @param value The value to read.
 * @param fallback The value to use when it is not a number.
 * @returns Returns the number.
 */
function asNumber(value: unknown, fallback: number = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Reads a value as an identifier string: a number or a string, as GitHub issues them.
 * @param value The value to read.
 * @returns Returns the identifier, or an empty string when it is neither.
 */
function asId(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : asString(value);
}

/**
 * Rolls a commit's checks up to one status.
 *
 * GitHub reports CI through **two** systems and shows the union of them: check runs (the Checks API,
 * which GitHub Actions and most Apps use) and commit statuses (the older Status API, which Codecov,
 * Vercel, Travis and Jenkins still use). Reading only the first makes a pull request whose Actions pass
 * but whose commit status failed show green here and red on GitHub.
 * @param runs The check runs for the commit.
 * @param statusState The combined state of the commit's statuses, or an empty string when it has none —
 * the combined-status endpoint reports `pending` for a commit with no statuses at all, and taking that
 * at face value would leave every repository that uses only Actions pulsing for ever.
 * @returns Returns the rolled-up status.
 */
export function rollUpChecks(
  runs: readonly { readonly status?: unknown; readonly conclusion?: unknown }[],
  statusState: string = '',
): HostedCheckStatus {
  if (runs.length === 0 && statusState.length === 0) {
    return 'none';
  }
  const failed: boolean =
    runs.some((run): boolean => FAILING_CONCLUSIONS.includes(asString(run.conclusion))) ||
    statusState === 'failure' ||
    statusState === 'error';
  if (failed) {
    return 'failed';
  }
  const running: boolean =
    runs.some((run): boolean => asString(run.status) !== 'completed') || statusState === 'pending';
  return running ? 'running' : 'succeeded';
}

/**
 * Maps a workflow run's status and conclusion onto a CI run's lifecycle. GitHub splits the two — a
 * finished run reports `completed` with the outcome in `conclusion`.
 * @param status The run's status.
 * @param conclusion The run's conclusion, present once it has completed.
 * @returns Returns the run status.
 */
export function mapRunStatus(status: string, conclusion: string): HostedCiRunStatus {
  if (status !== 'completed') {
    return status === 'queued' || status === 'requested' || status === 'waiting'
      ? 'queued'
      : 'running';
  }
  switch (conclusion) {
    case 'success':
      return 'succeeded';
    case 'cancelled':
    case 'skipped':
      return 'cancelled';
    default:
      return 'failed';
  }
}

/**
 * Resolves a host to its REST API origin: github.com's API lives on its own hostname, and a GitHub
 * Enterprise server serves it under `/api/v3` on the same host.
 * @param host The host.
 * @returns Returns the API origin.
 */
export function originFor(host: string): string {
  return host === 'github.com' || host === 'www.github.com'
    ? 'https://api.github.com'
    : `https://${host}/api/v3`;
}

/**
 * Resolves a host to its GraphQL endpoint: on github.com's API host, and under `/api/graphql` — not
 * `/api/v3` — on a GitHub Enterprise server.
 * @param host The host.
 * @returns Returns the endpoint's URL.
 */
export function graphqlUrlFor(host: string): string {
  return host === 'github.com' || host === 'www.github.com'
    ? 'https://api.github.com/graphql'
    : `https://${host}/api/graphql`;
}

/**
 * Builds the API path of a repository.
 * @param repository The repository.
 * @returns Returns the path, with each segment encoded so a hostile name cannot extend it.
 */
function repoPath(repository: HostedRepositoryRef): string {
  return `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
}

/**
 * Speaks GitHub's REST API for every host the plugin serves.
 *
 * Failures are returned rather than thrown, and coded so a surface can answer each the right way: a 401
 * with "sign in", a 404 with "not found", an exhausted budget with when to try again.
 */
export class GitHubHosting {
  /**
   * Holds each host's cache and budget.
   */
  private readonly hosts: Map<string, HostState> = new Map<string, HostState>();

  /**
   * Gets the client of GitHub Projects (#1681), which speaks GraphQL through this client's credential.
   */
  public readonly projects: GitHubProjects = new GitHubProjects(
    (host: string, query: string, variables: Readonly<Record<string, unknown>>) =>
      this.graphql(host, query, variables),
  );

  /**
   * Initializes the client.
   * @param http The fetch used to reach the API.
   * @param auth Resolves each host's credential.
   * @param now The clock the rate-limit ledger reads.
   */
  public constructor(
    private readonly http: Http,
    private readonly auth: GitHubAuth,
    private readonly now: Clock = Date.now,
  ) {}

  /**
   * Says how the plugin is signed in to a host, checking the credential against it.
   * @param host The host.
   * @returns Returns the status.
   */
  public async authStatus(host: string): Promise<Outcome<HostedAuthStatus>> {
    const credential: ResolvedCredential | null = await this.auth.resolve(host);
    if (credential === null) {
      return {
        ok: true,
        result: {
          authenticated: false,
          mode: null,
          identity: null,
          detail: notSignedInDetail(host, this.auth.choiceFor(host)),
        },
      };
    }
    const identity: Outcome<HostedIdentity> = await this.identity(host);
    if (!identity.ok) {
      return {
        ok: true,
        result: {
          authenticated: false,
          mode: credential.mode,
          identity: null,
          detail: identity.error,
        },
      };
    }
    return {
      ok: true,
      result: {
        authenticated: true,
        mode: credential.mode,
        identity: identity.result,
        detail:
          credential.mode === 'cli'
            ? `Signed in as ${identity.result.login} using the GitHub CLI's login.`
            : `Signed in as ${identity.result.login}.`,
      },
    };
  }

  /**
   * Lists the accounts the signed-in user can act as: themselves, then their organisations.
   * @param host The host.
   * @returns Returns the accounts.
   */
  public async listAccounts(host: string): Promise<Outcome<readonly HostedAccount[]>> {
    const user: Outcome<unknown> = await this.get(host, '/user');
    if (!user.ok) {
      return user;
    }
    const raw: RawUser = user.result ?? {};
    const orgs: Outcome<unknown> = await this.get(
      host,
      `/user/orgs?per_page=${REPOSITORY_PAGE_SIZE}`,
    );
    const organisations: readonly RawUser[] =
      orgs.ok && Array.isArray(orgs.result) ? (orgs.result as readonly RawUser[]) : [];
    return {
      ok: true,
      result: [
        { login: asString(raw.login), name: nameOf(raw), kind: 'user' as const },
        ...organisations.map((org: RawUser): HostedAccount => ({
          login: asString(org.login),
          name: nameOf(org),
          kind: 'organization',
        })),
      ].filter((account: HostedAccount): boolean => account.login.length > 0),
    };
  }

  /**
   * Lists an account's repositories, most recently updated first. The signed-in user's own account
   * lists what they own, private included; any other is listed as an organisation.
   * @param host The host.
   * @param account The account's login.
   * @returns Returns the repositories.
   */
  public async listRepositories(
    host: string,
    account: string,
  ): Promise<Outcome<readonly HostedRepository[]>> {
    const me: Outcome<HostedIdentity> = await this.identity(host);
    if (!me.ok) {
      return me;
    }
    // The user's own listing is what they own and what they collaborate on (#805); an organisation's
    // is listed under the organisation, so its repositories are not read twice.
    const path: string =
      me.result.login.toLowerCase() === account.toLowerCase()
        ? '/user/repos?affiliation=owner,collaborator&sort=updated'
        : `/orgs/${encodeURIComponent(account)}/repos?sort=updated`;
    const listed: Outcome<readonly RawRepository[]> = await this.pages<RawRepository>(host, path);
    if (!listed.ok) {
      return listed;
    }
    // Starring is a fact about the user, not the repository, so it is a listing of its own. A failure
    // to read it leaves the repositories unmarked rather than failing the listing.
    const starred: Outcome<readonly RawRepository[]> = await this.pages<RawRepository>(
      host,
      '/user/starred?sort=updated',
    );
    const stars: ReadonlySet<string> | null = starred.ok
      ? new Set<string>(starred.result.map((repo: RawRepository): string => fullName(repo)))
      : null;
    return {
      ok: true,
      result: listed.result.map((repo: RawRepository) =>
        toRepository(host, repo, stars === null ? undefined : stars.has(fullName(repo))),
      ),
    };
  }

  /**
   * Lists every repository the signed-in user starred, whoever owns it (#805).
   * @param host The host.
   * @returns Returns the repositories, each marked starred.
   */
  public async listStarredRepositories(
    host: string,
  ): Promise<Outcome<readonly HostedRepository[]>> {
    const starred: Outcome<readonly RawRepository[]> = await this.pages<RawRepository>(
      host,
      '/user/starred?sort=updated',
    );
    return starred.ok
      ? {
          ok: true,
          result: starred.result.map((repo: RawRepository) => toRepository(host, repo, true)),
        }
      : starred;
  }

  /**
   * Reads every page of a list endpoint, up to {@link REPOSITORY_PAGE_LIMIT}: a page shorter than
   * {@link REPOSITORY_PAGE_SIZE} is the last.
   * @param host The host.
   * @param path The endpoint, with its query, without paging.
   * @returns Returns every entry, in order.
   */
  private async pages<T>(host: string, path: string): Promise<Outcome<readonly T[]>> {
    const entries: T[] = [];
    for (let page: number = 1; page <= REPOSITORY_PAGE_LIMIT; page += 1) {
      const listed: Outcome<unknown> = await this.get(
        host,
        `${path}&per_page=${REPOSITORY_PAGE_SIZE}&page=${page}`,
      );
      if (!listed.ok) {
        return listed;
      }
      const batch: readonly T[] = Array.isArray(listed.result) ? (listed.result as T[]) : [];
      entries.push(...batch);
      if (batch.length < REPOSITORY_PAGE_SIZE) {
        break;
      }
    }
    return { ok: true, result: entries };
  }

  /**
   * Creates a repository under the signed-in user or one of their organisations.
   * @param host The host.
   * @param account The owning account's login.
   * @param name The repository's name.
   * @param isPrivate Whether it is private.
   * @param description Its description, when it has one.
   * @returns Returns the repository created.
   */
  public async createRepository(
    host: string,
    account: string,
    name: string,
    isPrivate: boolean,
    description: string | undefined,
  ): Promise<Outcome<HostedRepository>> {
    const me: Outcome<HostedIdentity> = await this.identity(host);
    if (!me.ok) {
      return me;
    }
    const path: string =
      me.result.login.toLowerCase() === account.toLowerCase()
        ? '/user/repos'
        : `/orgs/${encodeURIComponent(account)}/repos`;
    const created: Outcome<unknown> = await this.send(host, 'POST', path, {
      name,
      private: isPrivate,
      ...(description === undefined ? {} : { description }),
    });
    return created.ok ? { ok: true, result: toRepository(host, created.result ?? {}) } : created;
  }

  /**
   * Says what a repository allows: Issues only when they are turned on, and re-running or cancelling
   * CI only for a user who can push. Issue types belong to organisations, and GitHub sets one only for
   * a user who can push, dropping it without a word for anyone else, so they are offered only then.
   * @param repository The repository.
   * @returns Returns the capabilities.
   */
  public async describeRepository(
    repository: HostedRepositoryRef,
  ): Promise<Outcome<{ readonly capabilities: readonly HostingCapability[] }>> {
    const read: Outcome<unknown> = await this.get(repository.host, repoPath(repository));
    if (!read.ok) {
      return read;
    }
    const raw: RawRepository = read.result ?? {};
    const issues: boolean = raw.has_issues !== false;
    const canPush: boolean = raw.permissions?.push === true;
    // Closing someone else's issue takes triage; anyone signed in may open one or comment.
    const canTriage: boolean = canPush || raw.permissions?.triage === true;
    return {
      ok: true,
      result: {
        capabilities: [
          'pullRequests',
          // A pull request can come from a fork, so opening one needs no push access here.
          'createPullRequest',
          'ciRuns',
          ...(issues ? (['issues', 'subIssues', 'createIssue', 'commentOnIssue'] as const) : []),
          ...(issues && canTriage ? (['setIssueState', 'editSubIssues'] as const) : []),
          // Labels, assignees and milestones take triage, on issues and pull requests alike, so editing
          // is offered on the pull requests of a repository with Issues turned off too.
          ...(canTriage ? (['editIssue'] as const) : []),
          ...(canPush ? (['ciRerun', 'ciCancel', 'editPullRequest'] as const) : []),
          // Adding the repository's issues to a project, and linking a new one to it, takes push; the
          // project's own permissions, and the sign-in's `project` scope, are GitHub's to judge.
          ...(issues && canPush ? (['projects'] as const) : []),
          ...(issues && canPush && raw.owner?.type === 'Organization'
            ? (['issueTypes'] as const)
            : []),
        ],
      },
    };
  }

  /**
   * Lists a repository's open pull requests, most recently updated first.
   * @param repository The repository.
   * @returns Returns the pull requests.
   */
  public async listPullRequests(
    repository: HostedRepositoryRef,
    options: HostingListOptions = {},
  ): Promise<Outcome<readonly HostedPullRequest[]>> {
    const listed: Outcome<readonly unknown[]> = await this.getPages(
      repository.host,
      `${repoPath(repository)}/pulls?state=${options.state === 'all' ? 'all' : 'open'}&sort=updated&direction=desc`,
      options.limit,
      (body: unknown): readonly unknown[] => (Array.isArray(body) ? body : []),
    );
    if (!listed.ok) {
      return listed;
    }
    const raw: readonly RawPullRequest[] = listed.result as readonly RawPullRequest[];
    // Checks are a request per pull request, so several are fetched at once rather than in series, but
    // never a whole page at once (#1679): a hundred at a time trips GitHub's limit on concurrent
    // requests. Only open pull requests' checks are worth reading, and none for a brief list.
    const checks: readonly HostedCheckStatus[] = await pooled(
      raw,
      CHECK_READS,
      (pull: RawPullRequest): Promise<HostedCheckStatus> => {
        const sha: string = asString(pull.head?.sha);
        return sha.length === 0 || options.brief === true || asString(pull.state, 'open') !== 'open'
          ? Promise.resolve<HostedCheckStatus>('none')
          : this.checksFor(repository, sha);
      },
    );
    return {
      ok: true,
      result: raw.map((pull: RawPullRequest, index: number): HostedPullRequest =>
        toPullRequest(pull, checks[index], repository),
      ),
    };
  }

  /**
   * Lists a repository's open issues, most recently updated first.
   * @param repository The repository.
   * @returns Returns the issues.
   */
  public async listIssues(
    repository: HostedRepositoryRef,
    options: HostingListOptions = {},
  ): Promise<Outcome<readonly HostedIssue[]>> {
    const listed: Outcome<readonly unknown[]> = await this.getPages(
      repository.host,
      `${repoPath(repository)}/issues?state=${options.state === 'all' ? 'all' : 'open'}&sort=updated&direction=desc`,
      options.limit,
      (body: unknown): readonly unknown[] => (Array.isArray(body) ? body : []),
    );
    if (!listed.ok) {
      return listed;
    }
    return {
      ok: true,
      result:
        options.brief === true
          ? issuesOf(listed.result)
          : await this.withBlockers(repository, listed.result),
    };
  }

  /**
   * Maps raw issues to the protocol's, reading which open issues block each open one that GitHub says has
   * any (#1693). Only those are asked about, at most {@link BLOCKER_READS} at a time so a long backlog's
   * first read stays clear of GitHub's limit on concurrent requests; a failed read leaves that issue's
   * `blockedBy` out rather than failing the listing.
   * @param repository The repository.
   * @param body The raw issues.
   * @returns Returns the issues.
   */
  private async withBlockers(
    repository: HostedRepositoryRef,
    body: unknown,
  ): Promise<readonly HostedIssue[]> {
    const raw: readonly RawIssue[] = rawIssuesOf(body);
    const issues: HostedIssue[] = raw.map(toIssue);
    const asked: readonly number[] = raw
      .map((issue: RawIssue, index: number): number => {
        const blocked: unknown = issue.issue_dependencies_summary?.blocked_by;
        return issues[index].state === 'open' && typeof blocked === 'number' && blocked > 0
          ? index
          : -1;
      })
      .filter((index: number): boolean => index >= 0);
    await pooled(asked, BLOCKER_READS, async (index: number): Promise<void> => {
      const blockers: readonly number[] = await this.openBlockersOf(
        repository,
        issues[index].number,
      );
      if (blockers.length > 0) {
        issues[index] = { ...issues[index], blockedBy: blockers };
      }
    });
    return issues;
  }

  /**
   * Reads which open issues block one issue.
   * @param repository The repository.
   * @param issue The issue's number.
   * @returns Returns their numbers, or none when they cannot be read.
   */
  private async openBlockersOf(
    repository: HostedRepositoryRef,
    issue: number,
  ): Promise<readonly number[]> {
    const listed: Outcome<unknown> = await this.get(
      repository.host,
      `${repoPath(repository)}/issues/${issueNumber(issue)}/dependencies/blocked_by?per_page=${BLOCKER_PAGE_SIZE}`,
    );
    if (!listed.ok || !Array.isArray(listed.result)) {
      return [];
    }
    return (listed.result as readonly RawIssue[])
      .filter((blocker: RawIssue): boolean => asString(blocker.state) === 'open')
      .map((blocker: RawIssue): number => asNumber(blocker.number))
      .filter((number: number): boolean => number > 0);
  }

  /**
   * Lists an issue's comments, oldest first.
   * @param repository The repository.
   * @param issue The issue's number.
   * @returns Returns the comments.
   */
  public async listIssueComments(
    repository: HostedRepositoryRef,
    issue: number,
  ): Promise<Outcome<readonly HostedIssueComment[]>> {
    const listed: Outcome<unknown> = await this.get(
      repository.host,
      `${repoPath(repository)}/issues/${issueNumber(issue)}/comments?per_page=${PAGE_SIZE}`,
    );
    if (!listed.ok) {
      return listed;
    }
    const raw: readonly RawIssueComment[] = Array.isArray(listed.result)
      ? (listed.result as readonly RawIssueComment[])
      : [];
    return { ok: true, result: raw.map(toComment) };
  }

  /**
   * Lists an issue's sub-issues.
   * @param repository The repository.
   * @param issue The parent issue's number.
   * @returns Returns the sub-issues.
   */
  public async listSubIssues(
    repository: HostedRepositoryRef,
    issue: number,
  ): Promise<Outcome<readonly HostedIssue[]>> {
    const listed: Outcome<unknown> = await this.get(
      repository.host,
      `${repoPath(repository)}/issues/${issueNumber(issue)}/sub_issues?per_page=${PAGE_SIZE}`,
    );
    return listed.ok
      ? { ok: true, result: await this.withBlockers(repository, listed.result) }
      : listed;
  }

  /**
   * Lists a repository's recent workflow runs, most recent first.
   * @param repository The repository.
   * @returns Returns the runs.
   */
  public async listCiRuns(
    repository: HostedRepositoryRef,
    options: HostingListOptions = {},
  ): Promise<Outcome<readonly HostedCiRun[]>> {
    const branch: string =
      options.branch === undefined ? '' : `?branch=${encodeURIComponent(options.branch)}`;
    const listed: Outcome<readonly unknown[]> = await this.getPages(
      repository.host,
      `${repoPath(repository)}/actions/runs${branch}`,
      options.limit,
      (body: unknown): readonly unknown[] => {
        const runs: unknown =
          body !== null && typeof body === 'object'
            ? (body as { readonly workflow_runs?: unknown }).workflow_runs
            : undefined;
        return Array.isArray(runs) ? runs : [];
      },
    );
    if (!listed.ok) {
      return listed;
    }
    const raw: readonly RawWorkflowRun[] = listed.result as readonly RawWorkflowRun[];
    return {
      ok: true,
      result: raw.map((run: RawWorkflowRun): HostedCiRun => ({
        id: asId(run.id),
        name: asString(run.name, 'Workflow'),
        status: mapRunStatus(asString(run.status), asString(run.conclusion)),
        url: asString(run.html_url),
        branch: asString(run.head_branch).length === 0 ? null : asString(run.head_branch),
        event: asString(run.event),
        // A queued run has no start time yet; its creation time is the closest honest answer.
        startedAt: asString(run.run_started_at, asString(run.created_at)),
      })),
    };
  }

  /**
   * Opens an issue. A type is checked against the organisation's before anything is sent, and against
   * the issue GitHub answers with afterwards, since GitHub drops one it will not set rather than refuse.
   * @param repository The repository.
   * @param title Its title.
   * @param body Its body, as GitHub markdown, when it has one.
   * @param type Its type's name, when it has one.
   * @returns Returns the issue opened.
   */
  public async createIssue(
    repository: HostedRepositoryRef,
    title: string,
    body: string | undefined,
    type?: string,
  ): Promise<Outcome<HostedIssue>> {
    if (title.trim().length === 0) {
      return { ok: false, error: 'An issue needs a title.', code: 'refused' };
    }
    const known: Outcome<string | null> =
      type === undefined ? { ok: true, result: null } : await this.knownIssueType(repository, type);
    if (!known.ok) {
      return known;
    }
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      'POST',
      `${repoPath(repository)}/issues`,
      {
        title,
        ...(body === undefined ? {} : { body }),
        ...(known.result === null ? {} : { type: known.result }),
      },
    );
    if (!sent.ok) {
      return sent;
    }
    const opened: HostedIssue = toIssue(sent.result ?? {});
    return known.result === null
      ? { ok: true, result: opened }
      : typeApplied(opened, known.result, `GitHub opened #${opened.number} (${opened.url})`);
  }

  /**
   * Comments on an issue or a pull request. GitHub keeps a pull request's conversation on the issue it
   * is, so one endpoint serves both.
   * @param repository The repository.
   * @param issue The issue's or pull request's number.
   * @param body The comment, as GitHub markdown.
   * @returns Returns the comment written.
   */
  public async commentOnIssue(
    repository: HostedRepositoryRef,
    issue: number,
    body: string,
  ): Promise<Outcome<HostedIssueComment>> {
    if (body.trim().length === 0) {
      return { ok: false, error: 'A comment needs a body.', code: 'refused' };
    }
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      'POST',
      `${repoPath(repository)}/issues/${issueNumber(issue)}/comments`,
      { body },
    );
    return sent.ok ? { ok: true, result: toComment(sent.result ?? {}) } : sent;
  }

  /**
   * Closes or reopens an issue, recording why one was closed. A duplicate names its original, which
   * GitHub takes by the issue's internal id rather than its number, so the original is read first —
   * which also refuses an original that does not exist before anything is changed.
   * @param repository The repository.
   * @param issue The issue's number.
   * @param state Whether it should be open or closed.
   * @param reason Why it is being closed, when it is.
   * @param duplicateOf The original issue's number, when closing as a duplicate.
   * @returns Returns the issue as it now is.
   */
  public async setIssueState(
    repository: HostedRepositoryRef,
    issue: number,
    state: 'open' | 'closed',
    reason: HostedCloseReason | undefined,
    duplicateOf?: number,
  ): Promise<Outcome<HostedIssue>> {
    let duplicate: { readonly duplicate_issue_id: number } | undefined;
    if (state === 'closed' && reason === 'duplicate') {
      const original: Outcome<number> = await this.issueId(repository, duplicateOf ?? 0);
      if (!original.ok) {
        return original;
      }
      duplicate = { duplicate_issue_id: original.result };
    }
    const stateReason: string | undefined =
      state === 'open' ? 'reopened' : reason === 'notPlanned' ? 'not_planned' : reason;
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      'PATCH',
      `${repoPath(repository)}/issues/${issueNumber(issue)}`,
      {
        state,
        ...(stateReason === undefined ? {} : { state_reason: stateReason }),
        ...duplicate,
      },
    );
    return sent.ok ? { ok: true, result: toIssue(sent.result ?? {}) } : sent;
  }

  /**
   * Reads an issue's internal id from its number.
   * @param repository The repository.
   * @param issue The issue's number.
   * @returns Returns the id, or why it could not be read.
   */
  private async issueId(repository: HostedRepositoryRef, issue: number): Promise<Outcome<number>> {
    if (issueNumber(issue) === 0) {
      return { ok: false, error: 'Name the issue this one duplicates.', code: 'refused' };
    }
    const read: Outcome<unknown> = await this.get(
      repository.host,
      `${repoPath(repository)}/issues/${issueNumber(issue)}`,
    );
    if (!read.ok) {
      return read.code === 'not-found'
        ? {
            ...read,
            error: `There is no issue #${issue} in ${repository.owner}/${repository.name}.`,
          }
        : read;
    }
    const id: unknown = (read.result as RawIssue | null)?.id;
    return typeof id === 'number'
      ? { ok: true, result: id }
      : { ok: false, error: `GitHub did not say which issue #${issue} is.`, code: 'not-found' };
  }

  /**
   * Lists the labels a repository's issues and pull requests can carry.
   * @param repository The repository.
   * @returns Returns the labels.
   */
  public async listLabels(
    repository: HostedRepositoryRef,
  ): Promise<Outcome<readonly HostedLabel[]>> {
    const listed: Outcome<readonly unknown[]> = await this.getPages(
      repository.host,
      `${repoPath(repository)}/labels`,
      NAME_LIST_LIMIT,
      (body: unknown): readonly unknown[] => (Array.isArray(body) ? body : []),
    );
    if (!listed.ok) {
      return listed;
    }
    return {
      ok: true,
      result: (listed.result as readonly RawLabel[])
        .map((label: RawLabel): HostedLabel => {
          const description: string = asString(label.description);
          return {
            name: asString(label.name),
            ...(description.length === 0 ? {} : { description }),
          };
        })
        .filter((label: HostedLabel): boolean => label.name.length > 0),
    };
  }

  /**
   * Lists the types the repository's issues can be. GitHub keeps them on the organisation, so a
   * repository a person owns has none, nor does an Enterprise Server without the feature; either is
   * refused with the reason rather than answered with an empty list that looks like a choice.
   * @param repository The repository.
   * @returns Returns the enabled types.
   */
  public async listIssueTypes(
    repository: HostedRepositoryRef,
  ): Promise<Outcome<readonly HostedIssueType[]>> {
    const listed: Outcome<unknown> = await this.get(
      repository.host,
      `/orgs/${encodeURIComponent(repository.owner)}/issue-types`,
    );
    if (!listed.ok) {
      return listed.code === 'not-found' || listed.code === 'forbidden'
        ? this.issueTypesUnavailable(repository)
        : listed;
    }
    const raw: readonly RawIssueType[] = Array.isArray(listed.result)
      ? (listed.result as readonly RawIssueType[])
      : [];
    return {
      ok: true,
      result: raw
        .filter((type: RawIssueType): boolean => type.is_enabled !== false)
        .map((type: RawIssueType): HostedIssueType => {
          const description: string = asString(type.description);
          return {
            name: asString(type.name),
            ...(description.length === 0 ? {} : { description }),
          };
        })
        .filter((type: HostedIssueType): boolean => type.name.length > 0),
    };
  }

  /**
   * Says why GitHub would not list an owner's issue types, which it answers alike (404, or 403) for an
   * owner with none and for a sign-in not allowed to read them. The repository says which owner it is:
   * a person has no types at all, while an organisation's are kept from a classic token without
   * `read:org` and a fine-grained one without the organisation's Issue Types permission. Read only on
   * this failure, so the listing costs one request when it works.
   * @param repository The repository.
   * @returns Returns the failure.
   */
  private async issueTypesUnavailable(repository: HostedRepositoryRef): Promise<Outcome<never>> {
    const read: Outcome<unknown> = await this.get(repository.host, repoPath(repository));
    const ownerType: string = read.ok
      ? asString((read.result as RawRepository | null)?.owner?.type)
      : '';
    if (ownerType === 'User') {
      return {
        ok: false,
        error: `${repository.owner} is a personal account, which has no issue types: GitHub keeps them on organisations.`,
        code: 'unsupported',
      };
    }
    const permission: string =
      'The sign-in may lack permission to read them: a classic token needs the read:org scope (for the GitHub CLI, `gh auth refresh -s read:org`), and a fine-grained token needs the organisation’s Issue Types permission (read).';
    return {
      ok: false,
      error:
        ownerType === 'Organization'
          ? `GitHub would not list the issue types of ${repository.owner}. ${permission} GitHub Enterprise Server may also not offer issue types.`
          : `GitHub would not list issue types for ${repository.owner}. Issue types belong to organisations, so a repository a person owns has none, and GitHub Enterprise Server may not offer them. ${permission}`,
      code: ownerType === 'Organization' ? 'forbidden' : 'unsupported',
    };
  }

  /**
   * Resolves an issue type's name to the organisation's own spelling, refusing one it does not have.
   * Matched without regard to case, as labels are.
   * @param repository The repository.
   * @param name The type's name.
   * @returns Returns the organisation's name for it, or why it was refused.
   */
  private async knownIssueType(
    repository: HostedRepositoryRef,
    name: string,
  ): Promise<Outcome<string>> {
    const listed: Outcome<readonly HostedIssueType[]> = await this.listIssueTypes(repository);
    if (!listed.ok) {
      return listed;
    }
    const names: readonly string[] = listed.result.map(
      (type: HostedIssueType): string => type.name,
    );
    const match: string | undefined = names.find(
      (candidate: string): boolean => candidate.toLowerCase() === name.trim().toLowerCase(),
    );
    if (match === undefined) {
      return {
        ok: false,
        error:
          names.length === 0
            ? `${repository.owner} has no issue types turned on.`
            : `${repository.owner} has no issue type “${name}”. Its issue types are: ${names.join(', ')}.`,
        code: 'refused',
      };
    }
    return { ok: true, result: match };
  }

  /**
   * Edits an issue, or a pull request's issue side, changing only what the edit names. Labels and
   * assignees are added to and removed from what the issue has now, so one it did not mention is kept;
   * a label or milestone the repository does not have is refused, naming those it does, rather than
   * created by mistake.
   * @param repository The repository.
   * @param issue The issue's or pull request's number.
   * @param edit What to change.
   * @returns Returns the issue as it now is.
   */
  public async updateIssue(
    repository: HostedRepositoryRef,
    issue: number,
    edit: HostedIssueEdit,
  ): Promise<Outcome<HostedIssue>> {
    if (edit.title?.trim().length === 0) {
      return { ok: false, error: 'An issue needs a title.', code: 'refused' };
    }
    const patch: Record<string, unknown> = {
      ...(edit.title === undefined ? {} : { title: edit.title }),
      ...(edit.body === undefined ? {} : { body: edit.body }),
    };
    const touchesLabels: boolean =
      (edit.addLabels?.length ?? 0) > 0 || (edit.removeLabels?.length ?? 0) > 0;
    const touchesAssignees: boolean =
      (edit.addAssignees?.length ?? 0) > 0 || (edit.removeAssignees?.length ?? 0) > 0;
    if (touchesLabels || touchesAssignees) {
      const read: Outcome<unknown> = await this.get(
        repository.host,
        `${repoPath(repository)}/issues/${issueNumber(issue)}`,
      );
      if (!read.ok) {
        return read;
      }
      const current: HostedIssue = toIssue((read.result as RawIssue | null) ?? {});
      if (touchesLabels) {
        const added: Outcome<readonly string[]> = await this.knownLabels(
          repository,
          edit.addLabels ?? [],
        );
        if (!added.ok) {
          return added;
        }
        patch['labels'] = merged(current.labels, added.result, edit.removeLabels ?? []);
      }
      if (touchesAssignees) {
        patch['assignees'] = merged(
          current.assignees,
          edit.addAssignees ?? [],
          edit.removeAssignees ?? [],
        );
      }
    }
    if (edit.milestone !== undefined) {
      const milestone: Outcome<number | null> =
        edit.milestone === null
          ? { ok: true, result: null }
          : await this.milestoneNumber(repository, edit.milestone);
      if (!milestone.ok) {
        return milestone;
      }
      patch['milestone'] = milestone.result;
    }
    if (edit.type !== undefined) {
      const type: Outcome<string | null> =
        edit.type === null
          ? { ok: true, result: null }
          : await this.knownIssueType(repository, edit.type);
      if (!type.ok) {
        return type;
      }
      patch['type'] = type.result;
    }
    if (Object.keys(patch).length === 0) {
      return { ok: false, error: 'The edit names nothing to change.', code: 'refused' };
    }
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      'PATCH',
      `${repoPath(repository)}/issues/${issueNumber(issue)}`,
      patch,
    );
    if (!sent.ok) {
      return sent;
    }
    const edited: HostedIssue = toIssue(sent.result ?? {});
    return 'type' in patch
      ? typeApplied(edited, patch['type'] as string | null, `GitHub saved the edit to #${issue}`)
      : { ok: true, result: edited };
  }

  /**
   * Makes one issue a sub-issue of another. GitHub takes the child by its internal id, so it is read
   * first, which also refuses a child that does not exist before anything is changed.
   * @param repository The repository.
   * @param issue The parent's number.
   * @param subIssue The child's number.
   * @returns Returns the parent as it now is.
   */
  public async addSubIssue(
    repository: HostedRepositoryRef,
    issue: number,
    subIssue: number,
  ): Promise<Outcome<HostedIssue>> {
    return this.editSubIssue(repository, issue, subIssue, 'POST', 'sub_issues');
  }

  /**
   * Takes a sub-issue off its parent.
   * @param repository The repository.
   * @param issue The parent's number.
   * @param subIssue The child's number.
   * @returns Returns the parent as it now is.
   */
  public async removeSubIssue(
    repository: HostedRepositoryRef,
    issue: number,
    subIssue: number,
  ): Promise<Outcome<HostedIssue>> {
    return this.editSubIssue(repository, issue, subIssue, 'DELETE', 'sub_issue');
  }

  /**
   * Adds or removes a sub-issue: the two share everything but the method and the endpoint's name.
   * @param repository The repository.
   * @param issue The parent's number.
   * @param subIssue The child's number.
   * @param method POST to add, DELETE to remove.
   * @param endpoint GitHub's name for the endpoint: `sub_issues` to add, `sub_issue` to remove.
   * @returns Returns the parent as it now is.
   */
  private async editSubIssue(
    repository: HostedRepositoryRef,
    issue: number,
    subIssue: number,
    method: 'POST' | 'DELETE',
    endpoint: 'sub_issues' | 'sub_issue',
  ): Promise<Outcome<HostedIssue>> {
    if (issueNumber(issue) === 0 || issueNumber(subIssue) === 0) {
      return { ok: false, error: 'Name both the parent issue and its sub-issue.', code: 'refused' };
    }
    if (issue === subIssue) {
      return { ok: false, error: 'An issue cannot be its own sub-issue.', code: 'refused' };
    }
    const child: Outcome<number> = await this.issueId(repository, subIssue);
    if (!child.ok) {
      return child;
    }
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      method,
      `${repoPath(repository)}/issues/${issueNumber(issue)}/${endpoint}`,
      { sub_issue_id: child.result },
    );
    return sent.ok ? { ok: true, result: toIssue(sent.result ?? {}) } : sent;
  }

  /**
   * Resolves the labels an edit adds to the repository's own names, refusing any it does not have.
   * GitHub matches label names without regard to case, so this does too, and sends the repository's
   * spelling.
   * @param repository The repository.
   * @param wanted The labels to add.
   * @returns Returns the repository's names for them, or why one was refused.
   */
  private async knownLabels(
    repository: HostedRepositoryRef,
    wanted: readonly string[],
  ): Promise<Outcome<readonly string[]>> {
    if (wanted.length === 0) {
      return { ok: true, result: [] };
    }
    const listed: Outcome<readonly HostedLabel[]> = await this.listLabels(repository);
    if (!listed.ok) {
      return listed;
    }
    const names: readonly string[] = listed.result.map((label: HostedLabel): string => label.name);
    const resolved: string[] = [];
    for (const name of wanted) {
      const match: string | undefined = names.find(
        (candidate: string): boolean => candidate.toLowerCase() === name.toLowerCase(),
      );
      if (match === undefined) {
        return {
          ok: false,
          error: `${repository.owner}/${repository.name} has no label “${name}”. Its labels are: ${names.join(', ') || '(none)'}.`,
          code: 'refused',
        };
      }
      resolved.push(match);
    }
    return { ok: true, result: resolved };
  }

  /**
   * Resolves a milestone's title to the number GitHub takes, among the repository's open milestones.
   * @param repository The repository.
   * @param title The milestone's title.
   * @returns Returns its number, or why it was refused.
   */
  private async milestoneNumber(
    repository: HostedRepositoryRef,
    title: string,
  ): Promise<Outcome<number>> {
    const listed: Outcome<readonly unknown[]> = await this.getPages(
      repository.host,
      `${repoPath(repository)}/milestones?state=open`,
      NAME_LIST_LIMIT,
      (body: unknown): readonly unknown[] => (Array.isArray(body) ? body : []),
    );
    if (!listed.ok) {
      return listed;
    }
    const milestones: readonly RawMilestone[] = listed.result as readonly RawMilestone[];
    const match: RawMilestone | undefined = milestones.find(
      (milestone: RawMilestone): boolean =>
        asString(milestone.title).toLowerCase() === title.toLowerCase(),
    );
    if (match === undefined || typeof match.number !== 'number') {
      const titles: string = milestones
        .map((milestone: RawMilestone): string => asString(milestone.title))
        .filter((name: string): boolean => name.length > 0)
        .join(', ');
      return {
        ok: false,
        error: `${repository.owner}/${repository.name} has no open milestone “${title}”. Its open milestones are: ${titles || '(none)'}.`,
        code: 'refused',
      };
    }
    return { ok: true, result: match.number };
  }

  /**
   * Opens a pull request from `head` into `base`.
   * @param repository The repository.
   * @param request What to open: its title, branches, body and whether it is a draft.
   * @returns Returns the pull request opened.
   */
  public async createPullRequest(
    repository: HostedRepositoryRef,
    request: {
      readonly title: string;
      readonly head: string;
      readonly base: string;
      readonly body?: string;
      readonly draft?: boolean;
    },
  ): Promise<Outcome<HostedPullRequest>> {
    if (
      request.title.trim().length === 0 ||
      request.head.length === 0 ||
      request.base.length === 0
    ) {
      return {
        ok: false,
        error: 'A pull request needs a title, a head branch and a base branch.',
        code: 'refused',
      };
    }
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      'POST',
      `${repoPath(repository)}/pulls`,
      {
        title: request.title,
        head: request.head,
        base: request.base,
        ...(request.body === undefined ? {} : { body: request.body }),
        ...(request.draft === true ? { draft: true } : {}),
      },
    );
    // Checks start only after it is opened, so a fresh pull request has none to report yet.
    return sent.ok
      ? { ok: true, result: toPullRequest(sent.result ?? {}, 'none', repository) }
      : sent;
  }

  /**
   * Edits a pull request, changing only what the edit names. Its title, description and base go
   * through the REST API; whether it is a draft can only be changed through GraphQL, by the pull
   * request's node id, and only when it is not already what was asked.
   * @param repository The repository.
   * @param pullRequest The pull request's number.
   * @param edit What to change.
   * @returns Returns the pull request as it now is.
   */
  public async updatePullRequest(
    repository: HostedRepositoryRef,
    pullRequest: number,
    edit: HostedPullRequestEdit,
  ): Promise<Outcome<HostedPullRequest>> {
    if (edit.title?.trim().length === 0) {
      return { ok: false, error: 'A pull request needs a title.', code: 'refused' };
    }
    if (edit.base?.trim().length === 0) {
      return { ok: false, error: 'Name the branch it should merge into.', code: 'refused' };
    }
    const patch: Record<string, unknown> = {
      ...(edit.title === undefined ? {} : { title: edit.title }),
      ...(edit.body === undefined ? {} : { body: edit.body }),
      ...(edit.base === undefined ? {} : { base: edit.base }),
    };
    if (Object.keys(patch).length === 0 && edit.draft === undefined) {
      return { ok: false, error: 'The edit names nothing to change.', code: 'refused' };
    }
    const path: string = `${repoPath(repository)}/pulls/${issueNumber(pullRequest)}`;
    let pull: RawPullRequest;
    if (Object.keys(patch).length > 0) {
      const sent: Outcome<unknown> = await this.send(repository.host, 'PATCH', path, patch);
      if (!sent.ok) {
        return sent;
      }
      pull = (sent.result as RawPullRequest | null) ?? {};
    } else {
      const read: Outcome<unknown> = await this.get(repository.host, path);
      if (!read.ok) {
        return read;
      }
      pull = (read.result as RawPullRequest | null) ?? {};
    }
    if (edit.draft !== undefined && edit.draft !== (pull.draft === true)) {
      const nodeId: string = asString(pull.node_id);
      if (nodeId.length === 0) {
        return {
          ok: false,
          error: `GitHub did not say which pull request #${pullRequest} is.`,
          code: 'not-found',
        };
      }
      const mutation: string = edit.draft
        ? 'mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { clientMutationId } }'
        : 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }';
      const changed: Outcome<unknown> = await this.graphql(repository.host, mutation, {
        id: nodeId,
      });
      if (!changed.ok) {
        return changed;
      }
      pull = { ...pull, draft: edit.draft };
    }
    const sha: string = asString(pull.head?.sha);
    const checks: HostedCheckStatus =
      sha.length === 0 ? 'none' : await this.checksFor(repository, sha);
    return { ok: true, result: toPullRequest(pull, checks, repository) };
  }

  /**
   * Re-runs or cancels a workflow run. The run id must be all digits: it reaches the request path, and
   * anything else could extend it.
   * @param repository The repository.
   * @param runId The run.
   * @param action Which command.
   * @returns Returns nothing on success.
   */
  public async runCommand(
    repository: HostedRepositoryRef,
    runId: string,
    action: 'rerun' | 'cancel',
  ): Promise<Outcome<Readonly<Record<string, never>>>> {
    if (!/^\d+$/.test(runId)) {
      return { ok: false, error: 'Invalid workflow run.', code: 'refused' };
    }
    const sent: Outcome<unknown> = await this.send(
      repository.host,
      'POST',
      `${repoPath(repository)}/actions/runs/${runId}/${action}`,
    );
    return sent.ok ? { ok: true, result: {} } : sent;
  }

  /**
   * Reads the account the host's credential authenticates as.
   * @param host The host.
   * @returns Returns the identity.
   */
  private async identity(host: string): Promise<Outcome<HostedIdentity>> {
    const read: Outcome<unknown> = await this.get(host, '/user');
    if (!read.ok) {
      return read;
    }
    const user: RawUser = read.result ?? {};
    const login: string = asString(user.login);
    return login.length === 0
      ? { ok: false, error: 'GitHub returned an account with no login.' }
      : { ok: true, result: { login, name: nameOf(user) } };
  }

  /**
   * Reads the rolled-up check status for a commit. A failure is swallowed to `none` rather than failing
   * the whole listing: a missing badge is a far smaller loss than an empty section.
   * @param repository The repository.
   * @param sha The commit.
   * @returns Returns the rolled-up status.
   */
  private async checksFor(
    repository: HostedRepositoryRef,
    sha: string,
  ): Promise<HostedCheckStatus> {
    const base: string = `${repoPath(repository)}/commits/${encodeURIComponent(sha)}`;
    const [checks, statuses]: [Outcome<unknown>, Outcome<unknown>] = await Promise.all([
      this.get(repository.host, `${base}/check-runs`),
      this.get(repository.host, `${base}/status`),
    ]);
    const wrapper: { readonly check_runs?: unknown } = checks.ok ? (checks.result ?? {}) : {};
    const runs: readonly { status?: unknown; conclusion?: unknown }[] = Array.isArray(
      wrapper.check_runs,
    )
      ? (wrapper.check_runs as readonly { status?: unknown; conclusion?: unknown }[])
      : [];
    return rollUpChecks(runs, statuses.ok ? readStatusState(statuses.result) : '');
  }

  /**
   * Gets a host's cache and budget, dropping both when its credential has changed — a different
   * credential sees different things at the same URL, and carries its own budget.
   * @param host The host.
   * @param token The credential about to be used.
   * @returns Returns the state.
   */
  private stateFor(host: string, token: string): HostState {
    let state: HostState | undefined = this.hosts.get(host);
    if (state === undefined) {
      state = { cache: new EtagCache(), ledger: new RateLimitLedger(this.now), seenToken: null };
      this.hosts.set(host, state);
    }
    if (state.seenToken !== token) {
      state.cache.clear();
      state.ledger.clear();
      state.seenToken = token;
    }
    return state;
  }

  /**
   * Performs an authenticated write with an optional JSON body.
   * @param host The host.
   * @param method The method.
   * @param path The API path.
   * @param body The body, when there is one.
   * @returns Returns the parsed response body, or why the request failed.
   */
  private async send(
    host: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Outcome<unknown>> {
    return this.sendTo(host, method, `${originFor(host)}${path}`, body);
  }

  /**
   * Performs a GraphQL request: the only way to change some things, such as whether a pull request is
   * a draft. GraphQL answers a failed operation with 200 and an `errors` list, so that is read too.
   * @param host The host.
   * @param query The query or mutation.
   * @param variables Its variables.
   * @returns Returns the response's `data`, or why the request failed.
   */
  private async graphql(
    host: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
  ): Promise<Outcome<unknown>> {
    const sent: Outcome<unknown> = await this.sendTo(host, 'POST', graphqlUrlFor(host), {
      query,
      variables,
    });
    if (!sent.ok) {
      return sent;
    }
    const answer: { readonly data?: unknown; readonly errors?: unknown } =
      (sent.result as { readonly data?: unknown; readonly errors?: unknown } | null) ?? {};
    if (Array.isArray(answer.errors) && answer.errors.length > 0) {
      const first: { readonly message?: unknown; readonly type?: unknown } =
        (answer.errors[0] as { readonly message?: unknown; readonly type?: unknown } | null) ?? {};
      if (asString(first.type) === 'RATE_LIMITED') {
        return rateLimited(null);
      }
      return {
        ok: false,
        error: asString(first.message, 'GitHub refused the change.'),
        // A sign-in without a scope the request needs (`project`, say) is refused as one not allowed.
        ...(asString(first.type) === 'FORBIDDEN' || asString(first.type) === 'INSUFFICIENT_SCOPES'
          ? { code: 'forbidden' as const }
          : {}),
      };
    }
    return { ok: true, result: answer.data ?? null };
  }

  /**
   * Performs an authenticated write to a full URL with an optional JSON body.
   * @param host The host, whose credential is used.
   * @param method The method.
   * @param url The URL.
   * @param body The body, when there is one.
   * @returns Returns the parsed response body, or why the request failed.
   */
  private async sendTo(
    host: string,
    method: string,
    url: string,
    body?: unknown,
  ): Promise<Outcome<unknown>> {
    const credential: ResolvedCredential | null = await this.auth.resolve(host);
    if (credential === null) {
      return notSignedIn(host, this.auth.choiceFor(host));
    }
    debug('github', `${method} ${url}`);
    let response: HttpResponse;
    try {
      response = await this.http(url, {
        method,
        headers: {
          ...headers(credential.token),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error: unknown) {
      return { ok: false, error: messageOf(error) };
    }
    if (!response.ok) {
      // A write refused for going too fast (a secondary limit) says when to try again; GitHub asks that
      // nothing more is sent until then (#1681).
      const until: number | null = retryAfter(response, this.now());
      return until !== null && (response.status === 429 || response.status === 403)
        ? rateLimited(until)
        : failure(response.status, credential.mode);
    }
    try {
      return { ok: true, result: response.status === 204 ? null : await response.json() };
    } catch {
      // A run command answers 202 with an empty body, which is a success with nothing to read.
      return { ok: true, result: null };
    }
  }

  /**
   * Performs an authenticated GET and returns its parsed body.
   * @param host The host.
   * @param path The API path, including any query string.
   * @returns Returns the parsed body, or why it could not be read.
   */
  /**
   * Reads a list a page at a time until it has the items asked for or GitHub has no more: up to
   * {@link MAX_PER_PAGE} a page, so a limit of 50 is one request and 250 is three. Each page is its
   * own conditional request, so an unchanged list still costs no rate-limit budget.
   * @param host The host.
   * @param path The list's path, with any query already on it.
   * @param limit The most items wanted, or undefined for the plugin's own page.
   * @param itemsOf Reads the items out of one page's body.
   * @returns Returns the items, at most `limit` of them.
   */
  private async getPages(
    host: string,
    path: string,
    limit: number | undefined,
    itemsOf: (body: unknown) => readonly unknown[],
  ): Promise<Outcome<readonly unknown[]>> {
    const wanted: number = clampLimit(limit);
    const perPage: number = Math.min(wanted, MAX_PER_PAGE);
    const joiner: string = path.includes('?') ? '&' : '?';
    const items: unknown[] = [];
    for (let page: number = 1; items.length < wanted; page++) {
      const read: Outcome<unknown> = await this.get(
        host,
        `${path}${joiner}per_page=${perPage}${page > 1 ? `&page=${page}` : ''}`,
      );
      if (!read.ok) {
        return read;
      }
      const batch: readonly unknown[] = itemsOf(read.result);
      items.push(...batch);
      if (batch.length < perPage) {
        break;
      }
    }
    return { ok: true, result: items.slice(0, wanted) };
  }

  private async get(host: string, path: string): Promise<Outcome<unknown>> {
    const credential: ResolvedCredential | null = await this.auth.resolve(host);
    if (credential === null) {
      return notSignedIn(host, this.auth.choiceFor(host));
    }
    const state: HostState = this.stateFor(host, credential.token);
    const blockedUntil: number | null = state.ledger.blockedUntil();
    if (blockedUntil !== null) {
      // Refused here rather than sent and refused by GitHub: spending a request to be told the budget
      // is gone is the one thing that cannot help.
      return rateLimited(blockedUntil);
    }
    const url: string = `${originFor(host)}${path}`;
    const etag: string | null = state.cache.tagFor(url);
    debug('github', `GET ${url}${etag === null ? '' : ' (conditional)'}`);
    let response: HttpResponse;
    try {
      response = await this.http(url, {
        headers: {
          ...headers(credential.token),
          // GitHub does not charge a conditional request that answers 304, so a poll costs nothing
          // while nothing has changed.
          ...(etag === null ? {} : { 'if-none-match': etag }),
        },
      });
    } catch (error: unknown) {
      return { ok: false, error: messageOf(error) };
    }
    state.ledger.record(
      response.header('x-ratelimit-remaining'),
      response.header('x-ratelimit-reset'),
      response.header('retry-after'),
    );
    if (response.status === 304 && state.cache.has(url)) {
      return { ok: true, result: state.cache.bodyFor(url) };
    }
    if (!response.ok) {
      const exhausted: number | null = state.ledger.blockedUntil();
      // A 403 is what both an exhausted budget and a missing scope look like; the headers tell them
      // apart, and the two are answered differently — one by waiting, one by the user.
      return response.status === 403 && exhausted !== null
        ? rateLimited(exhausted)
        : failure(response.status, credential.mode);
    }
    try {
      const body: unknown = await response.json();
      state.cache.store(url, response.header('etag'), body);
      return { ok: true, result: body };
    } catch (error: unknown) {
      return { ok: false, error: messageOf(error) };
    }
  }
}

/**
 * Builds the headers every request carries.
 * @param token The credential.
 * @returns Returns the headers.
 */
function headers(token: string): Readonly<Record<string, string>> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': API_VERSION,
  };
}

/**
 * Reads an account's display name, or null when it has none.
 * @param user The raw account.
 * @returns Returns the name.
 */
function nameOf(user: RawUser): string | null {
  const name: string = asString(user.name);
  return name.length === 0 ? null : name;
}

/**
 * Adds and removes names from a list, as an edit to an issue's labels or assignees does: what it has
 * now, without the removed (matched regardless of case, as GitHub matches them), with the added, and
 * each name once.
 * @param current What the issue has now.
 * @param added The names to add.
 * @param removed The names to remove.
 * @returns Returns the new list.
 */
export function merged(
  current: readonly string[],
  added: readonly string[],
  removed: readonly string[],
): readonly string[] {
  const gone: ReadonlySet<string> = new Set(
    removed.map((name: string): string => name.toLowerCase()),
  );
  const result: string[] = [];
  for (const name of [...current, ...added]) {
    const key: string = name.toLowerCase();
    if (!gone.has(key) && !result.some((kept: string): boolean => kept.toLowerCase() === key)) {
      result.push(name);
    }
  }
  return result;
}

/**
 * Validates an issue number before it reaches a request path: anything that is not a positive whole
 * number becomes zero, which GitHub answers with a plain 404.
 * @param value The number.
 * @returns Returns it, or zero.
 */
function issueNumber(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * Maps a raw repository to the protocol's.
 * @param host The host it is on.
 * @param raw The raw repository.
 * @returns Returns the repository.
 */
function toRepository(host: string, raw: RawRepository, starred?: boolean): HostedRepository {
  const description: string = asString(raw.description);
  const defaultBranch: string = asString(raw.default_branch);
  const language: string = asString(raw.language);
  return {
    ref: { host, owner: asString(raw.owner?.login), name: asString(raw.name) },
    description: description.length === 0 ? null : description,
    private: raw.private === true,
    defaultBranch: defaultBranch.length === 0 ? null : defaultBranch,
    cloneUrl: asString(raw.clone_url),
    ...(typeof raw.ssh_url === 'string' && raw.ssh_url.length > 0 ? { sshUrl: raw.ssh_url } : {}),
    webUrl: asString(raw.html_url),
    updatedAt: asString(raw.updated_at),
    // The 1.2 details (#805). Each is left out when GitHub did not send it, so a reader can tell "not a
    // fork" from "not said".
    ...(raw.language === undefined ? {} : { language: language.length === 0 ? null : language }),
    ...(typeof raw.stargazers_count === 'number' ? { stars: raw.stargazers_count } : {}),
    ...(typeof raw.fork === 'boolean' ? { fork: raw.fork } : {}),
    ...(typeof raw.archived === 'boolean' ? { archived: raw.archived } : {}),
    ...(starred === undefined ? {} : { starred }),
    ...(typeof raw.forks_count === 'number' ? { forks: raw.forks_count } : {}),
    ...(typeof raw.open_issues_count === 'number' ? { openIssues: raw.open_issues_count } : {}),
    ...(Array.isArray(raw.topics)
      ? {
          topics: raw.topics.filter(
            (topic: unknown): topic is string => typeof topic === 'string' && topic.length > 0,
          ),
        }
      : {}),
    ...(raw.license === undefined ? {} : { license: licenseName(raw.license) }),
    ...(raw.homepage === undefined ? {} : { homepage: nonEmpty(raw.homepage) }),
    ...(raw.pushed_at === undefined ? {} : { pushedAt: nonEmpty(raw.pushed_at) }),
  };
}

/**
 * Names a repository's licence: its SPDX id, or — for a licence GitHub does not recognise, which it
 * marks `NOASSERTION` — the name it gives instead.
 * @param license The raw licence, or null for none.
 * @returns Returns the name, or null when there is no licence.
 */
function licenseName(
  license: { readonly spdx_id?: unknown; readonly name?: unknown } | null,
): string | null {
  if (license === null) {
    return null;
  }
  const spdx: string = asString(license.spdx_id);
  if (spdx.length > 0 && spdx !== 'NOASSERTION') {
    return spdx;
  }
  return nonEmpty(license.name);
}

/**
 * Reads an optional string GitHub may send empty: an empty string or a non-string reads as none.
 * @param value The raw value.
 * @returns Returns the string, or null.
 */
function nonEmpty(value: unknown): string | null {
  const text: string = asString(value);
  return text.length === 0 ? null : text;
}

/**
 * Names a raw repository as `owner/name`, lowercased, for matching it against the user's starred list.
 * @param raw The raw repository.
 * @returns Returns its full name.
 */
function fullName(raw: RawRepository): string {
  const named: string = asString(raw.full_name);
  return (
    named.length > 0 ? named : `${asString(raw.owner?.login)}/${asString(raw.name)}`
  ).toLowerCase();
}

/**
 * Reads a page of GitHub's issues, leaving out the pull requests its issues endpoint lists among them.
 * @param body The raw page.
 * @returns Returns the raw issues.
 */
function rawIssuesOf(body: unknown): readonly RawIssue[] {
  return (Array.isArray(body) ? (body as readonly RawIssue[]) : []).filter(
    (issue: RawIssue): boolean => issue.pull_request === undefined,
  );
}

/**
 * Maps a page of GitHub's issues to the protocol's, without their blockers.
 * @param body The raw page.
 * @returns Returns the issues.
 */
function issuesOf(body: unknown): readonly HostedIssue[] {
  return rawIssuesOf(body).map(toIssue);
}

/**
 * Maps a raw pull request to the protocol's.
 * @param pull The raw pull request.
 * @param checks The combined state of its checks.
 * @param repository The repository it was opened in, which its closing references are read against.
 * @returns Returns the pull request.
 */
function toPullRequest(
  pull: RawPullRequest,
  checks: HostedCheckStatus,
  repository: HostedRepositoryRef,
): HostedPullRequest {
  const closes: readonly number[] = closingReferences(asString(pull.body), repository);
  const fork: boolean | undefined = isFromFork(pull);
  return {
    number: asNumber(pull.number),
    title: asString(pull.title, '(untitled)'),
    author: asString(pull.user?.login, 'unknown'),
    url: asString(pull.html_url),
    draft: pull.draft === true,
    state:
      asString(pull.state) === 'closed'
        ? typeof pull.merged_at === 'string'
          ? 'merged'
          : 'closed'
        : 'open',
    headRef: asString(pull.head?.ref),
    ...(asString(pull.head?.sha).length === 0 ? {} : { headSha: asString(pull.head?.sha) }),
    // GitHub publishes every pull request's head under this ref on the base repository, which is
    // what makes a fork's pull request checkoutable at all.
    fetchRef: `refs/pull/${asNumber(pull.number)}/head`,
    checks,
    ...(closes.length === 0 ? {} : { closesIssues: closes }),
    ...(fork === undefined ? {} : { fromFork: fork }),
  };
}

/**
 * Matches GitHub's closing keywords in a pull request's description (#1679): `close`, `fix` or `resolve`
 * in any tense and case, then a colon or spaces on the same line, then the issue as `#12`,
 * `owner/name#12` or the issue's URL. Only the issue directly after the keyword counts, as on GitHub, so
 * `Closes #1, #2` closes #1.
 */
const CLOSING_REFERENCE: RegExp =
  /(?<![\w/-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::[ \t]*|[ \t]+)(?:([\w.-]+)\/([\w.-]+)#|https?:\/\/([^\s/]+)\/([\w.-]+)\/([\w.-]+)\/issues\/|#)(\d{1,9})(?![\w-])/gi;

/**
 * Matches what GitHub reads no closing keywords in: fenced code blocks, inline code spans and quoted
 * lines.
 */
const NOT_READ_FOR_KEYWORDS: RegExp =
  /^ {0,3}(```|~~~)[^]*?(?:^ {0,3}\1|(?![^]))|`[^`\n]*`|^ {0,3}>.*$/gm;

/**
 * Reads the issues a pull request's description says it closes, by GitHub's closing keywords. A
 * reference to another repository's issue, or an issue URL on another host, is left out: it is not one
 * of this repository's. Keywords in code and in quoted lines are ignored, as GitHub ignores them.
 * @param body The description.
 * @param repository The repository the pull request was opened in.
 * @returns Returns the issues' numbers, each once, in the order named.
 */
export function closingReferences(
  body: string,
  repository: HostedRepositoryRef,
): readonly number[] {
  const numbers: Set<number> = new Set<number>();
  const read: string = body.replace(NOT_READ_FOR_KEYWORDS, ' ');
  for (const match of read.matchAll(CLOSING_REFERENCE)) {
    const owner: string | undefined = match[1] ?? match[4];
    const name: string | undefined = match[2] ?? match[5];
    const host: string | undefined = match[3];
    const elsewhere: boolean =
      (host !== undefined && host.toLowerCase() !== repository.host.toLowerCase()) ||
      (owner !== undefined &&
        name !== undefined &&
        (owner.toLowerCase() !== repository.owner.toLowerCase() ||
          name.toLowerCase() !== repository.name.toLowerCase()));
    const number: number = Number(match[6]);
    if (!elsewhere && number > 0) {
      numbers.add(number);
    }
  }
  return [...numbers];
}

/**
 * Works out whether a pull request's head branch lives in another repository than its base. GitHub
 * leaves the head's repository null once a fork is deleted; the base can never be, so that counts as
 * a fork too.
 * @param pull The raw pull request.
 * @returns Returns whether it comes from a fork, or undefined when GitHub did not say.
 */
function isFromFork(pull: RawPullRequest): boolean | undefined {
  const head: RawRepoRef | null | undefined = pull.head?.repo;
  const base: RawRepoRef | null | undefined = pull.base?.repo;
  if (head === null) {
    return true;
  }
  if (head === undefined || base === undefined || base === null) {
    return undefined;
  }
  // By id where both carry one, which survives a rename; by full name otherwise.
  if (head.id !== undefined && base.id !== undefined) {
    return head.id !== base.id;
  }
  const headName: string = asString(head.full_name).toLowerCase();
  const baseName: string = asString(base.full_name).toLowerCase();
  return headName.length === 0 || baseName.length === 0 ? undefined : headName !== baseName;
}

/**
 * Maps a raw issue comment to the protocol's.
 * @param comment The raw comment.
 * @returns Returns the comment.
 */
function toComment(comment: RawIssueComment): HostedIssueComment {
  return {
    id: asId(comment.id),
    author: asString(comment.user?.login, 'unknown'),
    body: asString(comment.body),
    createdAt: asString(comment.created_at),
    url: asString(comment.html_url),
  };
}

/**
 * Maps a raw issue to the protocol's.
 * @param issue The raw issue.
 * @returns Returns the issue.
 */
function toIssue(issue: RawIssue): HostedIssue {
  return {
    number: asNumber(issue.number),
    title: asString(issue.title, '(untitled)'),
    author: asString(issue.user?.login, 'unknown'),
    url: asString(issue.html_url),
    labels: (issue.labels ?? [])
      .map((label: { readonly name?: unknown }): string => asString(label.name))
      .filter((name: string): boolean => name.length > 0),
    assignees: (issue.assignees ?? [])
      .map((user: RawUser): string => asString(user.login))
      .filter((login: string): boolean => login.length > 0),
    state: asString(issue.state) === 'closed' ? 'closed' : 'open',
    body: asString(issue.body),
    createdAt: asString(issue.created_at),
    updatedAt: asString(issue.updated_at),
    ...(asString(issue.closed_at).length === 0 ? {} : { closedAt: asString(issue.closed_at) }),
    commentCount: asNumber(issue.comments),
    ...(asString(issue.milestone?.title).length === 0
      ? {}
      : { milestone: asString(issue.milestone?.title) }),
    ...(asString(issue.type?.name).length === 0 ? {} : { type: asString(issue.type?.name) }),
  };
}

/**
 * Checks GitHub set the type it was asked to, since it drops a type it will not set (for a user who
 * cannot push) without an error: a write that did less than asked is reported, not passed off as done.
 * @param issue The issue as GitHub answered.
 * @param wanted The type asked for, or null when it was to be cleared.
 * @param done What did happen, said first so the caller does not repeat it.
 * @returns Returns the issue, or the failure.
 */
function typeApplied(
  issue: HostedIssue,
  wanted: string | null,
  done: string,
): Outcome<HostedIssue> {
  if ((issue.type ?? null) === wanted) {
    return { ok: true, result: issue };
  }
  return {
    ok: false,
    error: `${done}, but did not ${wanted === null ? 'clear its type' : `set its type to ${wanted}`}. Setting a type needs push access to the repository.`,
    code: 'forbidden',
  };
}

/**
 * Reads the combined state out of a commit-status response, treating a commit with no statuses as
 * having no state at all rather than as pending.
 * @param body The parsed response body.
 * @returns Returns the combined state, or an empty string when the commit carries no statuses.
 */
function readStatusState(body: unknown): string {
  const wrapper: { readonly state?: unknown; readonly statuses?: unknown } = body ?? {};
  const statuses: readonly unknown[] = Array.isArray(wrapper.statuses) ? wrapper.statuses : [];
  return statuses.length === 0 ? '' : asString(wrapper.state);
}

/**
 * Says a host is not signed in to, and what to do about it — in terms of the way the user chose to
 * sign in, so a user who chose a token is not sent to the CLI, nor one who chose the CLI to a token.
 * @param host The host.
 * @param choice How the user chose to sign in to it, or undefined when the plugin decides.
 * @returns Returns the message.
 */
export function notSignedInDetail(host: string, choice: HostingAuthMode | undefined): string {
  switch (choice) {
    case 'cli':
      return `Not signed in to ${host}. Sign in with the GitHub CLI (\`gh auth login\`), or choose another way to sign in under Settings → Version Control → Hosting → GitHub.`;
    case 'studio':
      return `Not signed in to ${host}. Add a token under Settings → Version Control → Hosting → GitHub, or choose another way to sign in there.`;
    default:
      return `Not signed in to ${host}. Sign in with the GitHub CLI (\`gh auth login\`), or add a token under Settings → Version Control → Hosting → GitHub.`;
  }
}

/**
 * Builds the failure for a host with no credential.
 * @param host The host.
 * @param choice How the user chose to sign in to it, or undefined when the plugin decides.
 * @returns Returns the failure.
 */
function notSignedIn(host: string, choice: HostingAuthMode | undefined): Outcome<never> {
  return { ok: false, error: notSignedInDetail(host, choice), code: 'unauthorized' };
}

/**
 * Reads when GitHub says to try again after refusing a request for going too fast: its Retry-After
 * header, in seconds, or failing that the time its rate limit resets, when none of it is left.
 * @param response The response.
 * @param now The time now, in epoch milliseconds.
 * @returns Returns when to try again, in epoch milliseconds, or null when it does not say.
 */
function retryAfter(response: HttpResponse, now: number): number | null {
  const seconds: number = Number.parseInt(response.header('retry-after') ?? '', 10);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return now + seconds * 1000;
  }
  const reset: number = Number.parseInt(response.header('x-ratelimit-reset') ?? '', 10);
  return response.header('x-ratelimit-remaining') === '0' && Number.isFinite(reset)
    ? reset * 1000
    : null;
}

/**
 * Builds the failure for an exhausted budget.
 * @param until When it resets, in epoch milliseconds, or null when GitHub did not say.
 * @returns Returns the failure.
 */
function rateLimited(until: number | null): Outcome<never> {
  if (until === null) {
    return { ok: false, error: 'GitHub’s rate limit is exhausted.', code: 'rate-limited' };
  }
  return {
    ok: false,
    error: 'GitHub’s rate limit is exhausted.',
    code: 'rate-limited',
    retryAt: new Date(until).toISOString(),
  };
}

/**
 * Describes an HTTP failure in terms the user can act on.
 * @param status The status code.
 * @param mode How the rejected credential was obtained, which is what the user has to fix.
 * @returns Returns the failure.
 */
function failure(status: number, mode: HostingAuthMode): Outcome<never> {
  switch (status) {
    case 401:
      return {
        ok: false,
        error:
          mode === 'cli'
            ? 'GitHub rejected the GitHub CLI’s login. Sign in again with `gh auth login`.'
            : 'GitHub rejected the token saved in Studio. Replace it under Settings → Version Control → Hosting → GitHub.',
        code: 'unauthorized',
      };
    case 403:
      return {
        ok: false,
        error: 'GitHub refused the request — the credential may lack the permission it needs.',
        code: 'forbidden',
      };
    case 404:
      return {
        ok: false,
        error:
          'Not found on GitHub. The repository may be private and the credential unable to see it.',
        code: 'not-found',
      };
    default:
      return { ok: false, error: `GitHub returned HTTP ${status}.` };
  }
}

/**
 * Reads an error's message without assuming it is an Error.
 * @param error The caught value.
 * @returns Returns the message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Bounds a requested list length: the plugin's own page when none is given, and never more than
 * {@link MAX_LIST_LIMIT}.
 * @param limit The requested length, untrusted.
 * @returns Returns the length to read.
 */
function clampLimit(limit: number | undefined): number {
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? Math.min(Math.floor(limit), MAX_LIST_LIMIT)
    : PAGE_SIZE;
}

/**
 * Reads the list options a request carries, keeping only well-formed ones.
 * @param params The request's parameters, untrusted.
 * @returns Returns the options.
 */
export function listOptions(params: unknown): HostingListOptions {
  const record: Record<string, unknown> =
    params !== null && typeof params === 'object' ? (params as Record<string, unknown>) : {};
  const limit: unknown = record['limit'];
  const state: unknown = record['state'];
  const branch: unknown = record['branch'];
  const brief: unknown = record['brief'];
  return {
    ...(brief === true ? { brief } : {}),
    ...(typeof limit === 'number' && limit > 0 ? { limit } : {}),
    ...(state === 'open' || state === 'all' ? { state } : {}),
    ...(typeof branch === 'string' && branch.length > 0 ? { branch } : {}),
  };
}
