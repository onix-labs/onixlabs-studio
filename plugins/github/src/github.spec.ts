import { describe, expect, it } from 'vitest';
import { GitHubAuth } from './auth';
import {
  closingReferences,
  GitHubHosting,
  graphqlUrlFor,
  Http,
  HttpResponse,
  listOptions,
  mapRunStatus,
  merged,
  notSignedInDetail,
  Outcome,
  rollUpChecks,
} from './github';
import {
  HostedAccount,
  HostedAuthStatus,
  HostedCiRun,
  HostedIssue,
  HostedIssueComment,
  HostedIssueType,
  HostedLabel,
  HostedPullRequest,
  HostedRepository,
  HostedRepositoryRef,
  HostingCapability,
} from './protocol';

/**
 * The repository every test reads.
 */
const REPOSITORY: HostedRepositoryRef = {
  host: 'github.com',
  owner: 'onix-labs',
  name: 'onixlabs-studio',
};

/**
 * One canned response, matched by a fragment of the requested URL.
 */
interface Route {
  readonly match: string;
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
}

/**
 * Records the requests made and replies from a route table, so the client runs with no network.
 */
class FakeHttp {
  /**
   * Gets each request, in order.
   */
  public readonly requests: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }[] = [];

  /**
   * Holds the routes answered, first match wins.
   */
  private readonly routes: Route[];

  /**
   * Initializes the fake.
   * @param routes The routes to answer.
   */
  public constructor(routes: readonly Route[]) {
    this.routes = [...routes];
  }

  /**
   * Gets the URLs requested, in order.
   * @returns Returns the URLs.
   */
  public get urls(): readonly string[] {
    return this.requests.map((request) => request.url);
  }

  /**
   * Replaces the route matching a fragment, so a later call can answer differently.
   * @param route The replacement route.
   */
  public setRoute(route: Route): void {
    const index: number = this.routes.findIndex((candidate) => candidate.match === route.match);
    if (index === -1) {
      this.routes.push(route);
    } else {
      this.routes[index] = route;
    }
  }

  /**
   * Gets the fetch to hand the client.
   * @returns Returns the fetch.
   */
  public get fetch(): Http {
    return (url, init): Promise<HttpResponse> => {
      this.requests.push({
        url,
        method: init.method ?? 'GET',
        headers: { ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      const route: Route | undefined = this.routes.find((candidate) =>
        url.includes(candidate.match),
      );
      if (route === undefined) {
        return Promise.reject(new Error(`No route for ${url}`));
      }
      const headers: Record<string, string> = route.headers ?? {};
      return Promise.resolve({
        ok: route.status >= 200 && route.status < 300,
        status: route.status,
        json: (): Promise<unknown> => Promise.resolve(route.body),
        header: (name: string): string | null => headers[name.toLowerCase()] ?? null,
      });
    };
  }
}

/**
 * Builds a resolver whose only credential is Studio's — no CLI — read afresh each time.
 * @param token Reads the token, or null for none.
 * @returns Returns the resolver.
 */
function studioOnly(token: () => string | null): GitHubAuth {
  return new GitHubAuth(
    () => Promise.resolve(null),
    () => Promise.resolve(token()),
  );
}

/**
 * Builds a client over a route table with a token present.
 * @param routes The routes to answer.
 * @param token The token, or null for none.
 * @param now The clock.
 * @returns Returns the client and its fake transport.
 */
function setup(
  routes: readonly Route[],
  token: string | null = 'ghp_test',
  now: () => number = Date.now,
): { github: GitHubHosting; http: FakeHttp } {
  const http: FakeHttp = new FakeHttp(routes);
  return {
    github: new GitHubHosting(
      http.fetch,
      studioOnly(() => token),
      now,
    ),
    http,
  };
}

describe('rollUpChecks', () => {
  it('reportsNone_whenNeitherSystemHasReported', () => {
    expect(rollUpChecks([], '')).toBe('none');
  });

  it('reportsFailed_whenAnyCheckFailed_evenAlongsideRunningOnes', () => {
    expect(
      rollUpChecks([
        { status: 'completed', conclusion: 'success' },
        { status: 'in_progress', conclusion: null },
        { status: 'completed', conclusion: 'failure' },
      ]),
    ).toBe('failed');
  });

  it('reportsRunning_whenAnythingIsStillGoingAndNothingFailed', () => {
    expect(
      rollUpChecks([
        { status: 'completed', conclusion: 'success' },
        { status: 'queued', conclusion: null },
      ]),
    ).toBe('running');
  });

  it('reportsSucceeded_whenEverythingCompletedWithoutFailing', () => {
    expect(
      rollUpChecks([
        { status: 'completed', conclusion: 'success' },
        { status: 'completed', conclusion: 'skipped' },
        { status: 'completed', conclusion: 'neutral' },
      ]),
    ).toBe('succeeded');
  });

  it('treatsTimedOutAndActionRequiredAsFailures', () => {
    expect(rollUpChecks([{ status: 'completed', conclusion: 'timed_out' }])).toBe('failed');
    expect(rollUpChecks([{ status: 'completed', conclusion: 'action_required' }])).toBe('failed');
  });

  it('readsCommitStatuses_theOtherSystemGitHubShows', () => {
    // Actions green, Codecov (or any Status-API reporter) red: GitHub shows the union.
    expect(rollUpChecks([{ status: 'completed', conclusion: 'success' }], 'failure')).toBe(
      'failed',
    );
    expect(rollUpChecks([], 'error')).toBe('failed');
    expect(rollUpChecks([{ status: 'completed', conclusion: 'success' }], 'pending')).toBe(
      'running',
    );
    expect(rollUpChecks([{ status: 'completed', conclusion: 'success' }], 'success')).toBe(
      'succeeded',
    );
    // An absent state is silence, not pending.
    expect(rollUpChecks([{ status: 'completed', conclusion: 'success' }], '')).toBe('succeeded');
  });
});

describe('mapRunStatus', () => {
  it('mapsQueuedRunningAndCompletedRuns', () => {
    expect(mapRunStatus('queued', '')).toBe('queued');
    expect(mapRunStatus('requested', '')).toBe('queued');
    expect(mapRunStatus('waiting', '')).toBe('queued');
    expect(mapRunStatus('in_progress', '')).toBe('running');
    expect(mapRunStatus('completed', 'success')).toBe('succeeded');
    expect(mapRunStatus('completed', 'failure')).toBe('failed');
    expect(mapRunStatus('completed', 'cancelled')).toBe('cancelled');
    expect(mapRunStatus('completed', 'skipped')).toBe('cancelled');
    expect(mapRunStatus('completed', 'timed_out')).toBe('failed');
  });
});

describe('GitHubHosting', () => {
  describe('authStatus', () => {
    it('readsTheAuthenticatedAccount_andSaysHowItSignedIn', async () => {
      const { github, http } = setup([
        { match: '/user', status: 200, body: { login: 'matthew', name: 'Matthew Layton' } },
      ]);

      const status: Outcome<HostedAuthStatus> = await github.authStatus('github.com');

      expect(status).toEqual({
        ok: true,
        result: {
          authenticated: true,
          mode: 'studio',
          identity: { login: 'matthew', name: 'Matthew Layton' },
          detail: 'Signed in as matthew.',
        },
      });
      expect(http.urls[0]).toBe('https://api.github.com/user');
    });

    it('sendsTheBearerTokenAndPinsTheApiVersion', async () => {
      const { github, http } = setup([{ match: '/user', status: 200, body: { login: 'm' } }]);

      await github.authStatus('github.com');

      expect(http.requests[0].headers['authorization']).toBe('Bearer ghp_test');
      expect(http.requests[0].headers['x-github-api-version']).toBe('2022-11-28');
    });

    it('saysNotSignedIn_withoutARequest_whenThereIsNoCredential', async () => {
      const { github, http } = setup([], null);

      const status: Outcome<HostedAuthStatus> = await github.authStatus('github.com');

      expect(status.ok && status.result.authenticated).toBe(false);
      expect(status.ok && status.result.mode).toBeNull();
      expect(http.urls).toEqual([]);
    });

    it('saysNotSignedIn_whenTheCredentialIsRejected', async () => {
      const { github } = setup([{ match: '/user', status: 401, body: {} }]);

      const status: Outcome<HostedAuthStatus> = await github.authStatus('github.com');

      expect(status.ok && status.result.authenticated).toBe(false);
      // The test's credential is the token Studio keeps, so that is what the user is sent to fix.
      expect(status.ok && status.result.detail).toBe(
        'GitHub rejected the token saved in Studio. Replace it under Settings → Version Control → Hosting → GitHub.',
      );
    });

    it('notSignedIn_pointsAtTheWayTheUserChoseToSignIn', () => {
      // A user who chose a token is not sent to the CLI, nor one who chose the CLI to a token.
      expect(notSignedInDetail('github.com', 'studio')).toBe(
        'Not signed in to github.com. Add a token under Settings → Version Control → Hosting → GitHub, or choose another way to sign in there.',
      );
      expect(notSignedInDetail('github.com', 'cli')).toContain('`gh auth login`');
      expect(notSignedInDetail('github.com', 'cli')).not.toContain('Add a token');
      expect(notSignedInDetail('github.com', undefined)).toContain('`gh auth login`');
      expect(notSignedInDetail('github.com', undefined)).toContain('add a token');
    });

    it('servesAGitHubEnterpriseHostUnderApiV3', async () => {
      const { github, http } = setup([{ match: '/user', status: 200, body: { login: 'm' } }]);

      await github.authStatus('ghe.example.com');

      expect(http.urls[0]).toBe('https://ghe.example.com/api/v3/user');
    });
  });

  describe('failures', () => {
    it('codesEachFailureSoASurfaceCanAnswerItTheRightWay', async () => {
      const codes: Record<number, string | undefined> = {};
      for (const status of [401, 403, 404, 500]) {
        const { github } = setup([{ match: '/issues', status, body: {} }]);
        const outcome: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);
        codes[status] = outcome.ok ? 'ok' : outcome.code;
      }

      // A 403 without budget headers is a missing permission, not a sign-in problem.
      expect(codes).toEqual({
        401: 'unauthorized',
        403: 'forbidden',
        404: 'not-found',
        500: undefined,
      });
    });

    it('codesNoCredentialAsUnauthorized', async () => {
      const { github } = setup([], null);

      const outcome: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(outcome).toMatchObject({ ok: false, code: 'unauthorized' });
    });

    it('reportsANetworkError_withoutCodingItAsUnauthorized', async () => {
      const { github } = setup([]);

      const outcome: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(outcome.ok).toBe(false);
      expect(outcome.ok === false && outcome.code).toBeUndefined();
    });

    it('resolvesTheCredentialPerRequest_soAPastedTokenTakesEffectImmediately', async () => {
      const http: FakeHttp = new FakeHttp([{ match: '/issues', status: 200, body: [] }]);
      let token: string | null = null;
      const github: GitHubHosting = new GitHubHosting(
        http.fetch,
        studioOnly(() => token),
      );

      const before: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);
      token = 'ghp_pasted';
      const after: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(before.ok).toBe(false);
      expect(after.ok).toBe(true);
    });
  });

  describe('accounts and repositories', () => {
    it('listAccounts_listsTheUserThenTheirOrganisations', async () => {
      const { github } = setup([
        { match: '/user/orgs', status: 200, body: [{ login: 'onix-labs' }] },
        { match: '/user', status: 200, body: { login: 'matthew', name: 'Matthew' } },
      ]);

      const accounts: Outcome<readonly HostedAccount[]> = await github.listAccounts('github.com');

      expect(accounts).toEqual({
        ok: true,
        result: [
          { login: 'matthew', name: 'Matthew', kind: 'user' },
          { login: 'onix-labs', name: null, kind: 'organization' },
        ],
      });
    });

    it('listRepositories_readsTheUsersOwn_andAnOrganisationsByItsName', async () => {
      const repository: unknown = {
        name: 'studio',
        owner: { login: 'onix-labs' },
        description: 'An IDE',
        private: true,
        default_branch: 'main',
        clone_url: 'https://github.com/onix-labs/studio.git',
        ssh_url: 'git@github.com:onix-labs/studio.git',
        html_url: 'https://github.com/onix-labs/studio',
        updated_at: '2026-10-05T10:00:00Z',
      };
      const { github, http } = setup([
        { match: '/user/repos', status: 200, body: [] },
        { match: '/user/starred', status: 200, body: [] },
        { match: '/orgs/onix-labs/repos', status: 200, body: [repository] },
        { match: '/user', status: 200, body: { login: 'matthew' } },
      ]);

      await github.listRepositories('github.com', 'Matthew');
      const org: Outcome<readonly HostedRepository[]> = await github.listRepositories(
        'github.com',
        'onix-labs',
      );

      // #805: the user's own listing includes what they collaborate on.
      expect(
        http.urls.some((url) => url.includes('/user/repos?affiliation=owner,collaborator')),
      ).toBe(true);
      expect(org).toEqual({
        ok: true,
        result: [
          {
            ref: { host: 'github.com', owner: 'onix-labs', name: 'studio' },
            description: 'An IDE',
            private: true,
            defaultBranch: 'main',
            cloneUrl: 'https://github.com/onix-labs/studio.git',
            sshUrl: 'git@github.com:onix-labs/studio.git',
            webUrl: 'https://github.com/onix-labs/studio',
            updatedAt: '2026-10-05T10:00:00Z',
            starred: false,
          },
        ],
      });
    });

    it('listRepositories_readsEveryPage_untilAShortOne', async () => {
      // #805: a browser, not a glance — a hundred was where the list used to stop.
      const page: (count: number, from: number) => unknown[] = (count: number, from: number) =>
        Array.from({ length: count }, (_value: unknown, index: number) => ({
          name: `repo-${from + index}`,
          owner: { login: 'matthew' },
          updated_at: '2026-10-05T10:00:00Z',
        }));
      const { github, http } = setup([
        {
          match: 'affiliation=owner,collaborator&sort=updated&per_page=100&page=1',
          status: 200,
          body: page(100, 0),
        },
        {
          match: 'affiliation=owner,collaborator&sort=updated&per_page=100&page=2',
          status: 200,
          body: page(30, 100),
        },
        { match: '/user/starred', status: 200, body: [] },
        { match: '/user', status: 200, body: { login: 'matthew' } },
      ]);

      const listed: Outcome<readonly HostedRepository[]> = await github.listRepositories(
        'github.com',
        'matthew',
      );

      expect(listed.ok && listed.result.length).toBe(130);
      expect(http.urls.filter((url) => url.includes('/user/repos')).length).toBe(2);
    });

    it('listRepositories_carriesTheDetails_andMarksWhatTheUserStarred', async () => {
      const raw: (name: string, extra: Record<string, unknown>) => unknown = (
        name: string,
        extra: Record<string, unknown>,
      ) => ({
        name,
        full_name: `Onix-Labs/${name}`,
        owner: { login: 'Onix-Labs' },
        updated_at: '2026-10-05T10:00:00Z',
        ...extra,
      });
      const { github } = setup([
        {
          match: '/orgs/onix-labs/repos',
          status: 200,
          body: [
            raw('studio', {
              language: 'TypeScript',
              stargazers_count: 12,
              fork: false,
              archived: false,
            }),
            raw('old-fork', { language: null, stargazers_count: 0, fork: true, archived: true }),
          ],
        },
        { match: '/user/starred', status: 200, body: [{ full_name: 'onix-labs/studio' }] },
        { match: '/user', status: 200, body: { login: 'matthew' } },
      ]);

      const listed: Outcome<readonly HostedRepository[]> = await github.listRepositories(
        'github.com',
        'onix-labs',
      );

      expect(
        listed.ok &&
          listed.result.map(({ ref, language, stars, fork, archived, starred }) => ({
            name: ref.name,
            language,
            stars,
            fork,
            archived,
            starred,
          })),
      ).toEqual([
        {
          name: 'studio',
          language: 'TypeScript',
          stars: 12,
          fork: false,
          archived: false,
          starred: true,
        },
        { name: 'old-fork', language: null, stars: 0, fork: true, archived: true, starred: false },
      ]);
    });

    it('listRepositories_carriesTheFullerDetails_readingGitHubsEmptyValuesAsNone', async () => {
      const { github } = setup([
        {
          match: '/orgs/onix-labs/repos',
          status: 200,
          body: [
            {
              name: 'studio',
              owner: { login: 'Onix-Labs' },
              updated_at: '2026-10-05T10:00:00Z',
              forks_count: 3,
              open_issues_count: 7,
              topics: ['ide', 'electron', 42],
              license: { spdx_id: 'MIT', name: 'MIT License' },
              homepage: 'https://onixlabs.io',
              pushed_at: '2026-10-04T09:00:00Z',
            },
            {
              name: 'custom',
              owner: { login: 'Onix-Labs' },
              updated_at: '2026-10-05T10:00:00Z',
              license: { spdx_id: 'NOASSERTION', name: 'Other' },
              homepage: '',
              pushed_at: null,
            },
            {
              name: 'bare',
              owner: { login: 'Onix-Labs' },
              updated_at: '2026-10-05T10:00:00Z',
              license: null,
            },
          ],
        },
        { match: '/user/starred', status: 200, body: [] },
        { match: '/user', status: 200, body: { login: 'matthew' } },
      ]);

      const listed: Outcome<readonly HostedRepository[]> = await github.listRepositories(
        'github.com',
        'onix-labs',
      );

      expect(
        listed.ok &&
          listed.result.map(
            ({
              ref,
              forks,
              openIssues,
              topics,
              license,
              homepage,
              pushedAt,
            }: HostedRepository) => ({
              name: ref.name,
              forks,
              openIssues,
              topics,
              license,
              homepage,
              pushedAt,
            }),
          ),
      ).toEqual([
        {
          name: 'studio',
          forks: 3,
          openIssues: 7,
          topics: ['ide', 'electron'],
          license: 'MIT',
          homepage: 'https://onixlabs.io',
          pushedAt: '2026-10-04T09:00:00Z',
        },
        // An unrecognised licence reads by its name; an empty homepage and an unpushed repository read
        // as none.
        {
          name: 'custom',
          forks: undefined,
          openIssues: undefined,
          topics: undefined,
          license: 'Other',
          homepage: null,
          pushedAt: null,
        },
        // What GitHub did not send is left out, not invented.
        {
          name: 'bare',
          forks: undefined,
          openIssues: undefined,
          topics: undefined,
          license: null,
          homepage: undefined,
          pushedAt: undefined,
        },
      ]);
    });

    it('listStarredRepositories_readsEveryStar_markedStarred', async () => {
      const { github } = setup([
        {
          match: '/user/starred',
          status: 200,
          body: [
            {
              name: 'angular',
              owner: { login: 'angular' },
              language: 'TypeScript',
              stargazers_count: 99000,
              updated_at: '2026-10-05T10:00:00Z',
            },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedRepository[]> =
        await github.listStarredRepositories('github.com');

      expect(
        listed.ok && listed.result.map(({ ref, starred, stars }) => ({ ref, starred, stars })),
      ).toEqual([
        {
          ref: { host: 'github.com', owner: 'angular', name: 'angular' },
          starred: true,
          stars: 99000,
        },
      ]);
    });

    it('createRepository_postsUnderTheRightAccount', async () => {
      const { github, http } = setup([
        {
          match: '/orgs/onix-labs/repos',
          status: 201,
          body: { name: 'new', owner: { login: 'onix-labs' } },
        },
        { match: '/user', status: 200, body: { login: 'matthew' } },
      ]);

      const created: Outcome<HostedRepository> = await github.createRepository(
        'github.com',
        'onix-labs',
        'new',
        true,
        undefined,
      );

      const post: (typeof http.requests)[number] | undefined = http.requests.find(
        (request) => request.method === 'POST',
      );
      expect(post?.url).toBe('https://api.github.com/orgs/onix-labs/repos');
      expect(JSON.parse(post?.body ?? '{}')).toEqual({ name: 'new', private: true });
      expect(created.ok && created.result.ref.name).toBe('new');
    });
  });

  describe('describeRepository', () => {
    it('allowsIssuesOnlyWhenTurnedOn_andCiCommandsOnlyForAUserWhoCanPush', async () => {
      const read: (body: unknown) => Promise<readonly HostingCapability[]> = async (
        body: unknown,
      ): Promise<readonly HostingCapability[]> => {
        const { github } = setup([
          { match: '/repos/onix-labs/onixlabs-studio', status: 200, body },
        ]);
        const described: Outcome<{ readonly capabilities: readonly HostingCapability[] }> =
          await github.describeRepository(REPOSITORY);
        return described.ok ? described.result.capabilities : [];
      };

      expect(
        await read({
          has_issues: true,
          permissions: { push: true },
          owner: { login: 'onix-labs', type: 'Organization' },
        }),
      ).toEqual([
        'pullRequests',
        'createPullRequest',
        'ciRuns',
        'issues',
        'subIssues',
        'createIssue',
        'commentOnIssue',
        'setIssueState',
        'editSubIssues',
        'editIssue',
        'ciRerun',
        'ciCancel',
        'editPullRequest',
        'projects',
        'issueTypes',
      ]);
      // Adding the repository's issues to a project takes push (#1681).
      expect(
        await read({
          has_issues: true,
          permissions: { triage: true },
          owner: { login: 'onix-labs', type: 'Organization' },
        }),
      ).not.toContain('projects');
      // Issue types belong to organisations (#1634): a person's repository has none.
      expect(
        await read({
          has_issues: true,
          permissions: { push: true },
          owner: { login: 'matthew', type: 'User' },
        }),
      ).not.toContain('issueTypes');
      // GitHub sets a type only for a user who can push.
      expect(
        await read({
          has_issues: true,
          permissions: { triage: true },
          owner: { login: 'onix-labs', type: 'Organization' },
        }),
      ).not.toContain('issueTypes');
      // #819's acceptance: Issues turned off on the repository.
      expect(await read({ has_issues: false, permissions: { push: false } })).toEqual([
        'pullRequests',
        'createPullRequest',
        'ciRuns',
      ]);
    });

    it('letsAnyoneOpenOrCommentOnIssues_butClosingThemTakesTriage', async () => {
      const read: (body: unknown) => Promise<readonly HostingCapability[]> = async (
        body: unknown,
      ): Promise<readonly HostingCapability[]> => {
        const { github } = setup([
          { match: '/repos/onix-labs/onixlabs-studio', status: 200, body },
        ]);
        const described: Outcome<{ readonly capabilities: readonly HostingCapability[] }> =
          await github.describeRepository(REPOSITORY);
        return described.ok ? described.result.capabilities : [];
      };

      const outsider: readonly HostingCapability[] = await read({ has_issues: true });
      const triager: readonly HostingCapability[] = await read({
        has_issues: true,
        permissions: { push: false, triage: true },
      });

      expect(outsider).toContain('createIssue');
      expect(outsider).toContain('commentOnIssue');
      expect(outsider).not.toContain('setIssueState');
      expect(triager).toContain('setIssueState');
      expect(triager).not.toContain('ciRerun');
      // Editing labels, assignees, milestones and sub-issues takes triage too (#1156); editing a pull
      // request itself takes push.
      expect(outsider).not.toContain('editIssue');
      expect(outsider).not.toContain('editSubIssues');
      expect(triager).toContain('editIssue');
      expect(triager).toContain('editSubIssues');
      expect(triager).not.toContain('editPullRequest');
    });

    it('offersEditingAPullRequestsLabels_evenWithIssuesTurnedOff', async () => {
      const { github } = setup([
        {
          match: '/repos/onix-labs/onixlabs-studio',
          status: 200,
          body: { has_issues: false, permissions: { triage: true } },
        },
      ]);

      const described: Outcome<{ readonly capabilities: readonly HostingCapability[] }> =
        await github.describeRepository(REPOSITORY);

      expect(described.ok && described.result.capabilities).toEqual([
        'pullRequests',
        'createPullRequest',
        'ciRuns',
        'editIssue',
      ]);
    });
  });

  describe('list options (#1233)', () => {
    /**
     * Builds a page of raw issues.
     * @param count How many.
     * @param from The first number.
     * @returns Returns the issues.
     */
    function issuesPage(count: number, from: number): readonly unknown[] {
      return Array.from({ length: count }, (_unused: unknown, index: number): unknown => ({
        id: from + index,
        number: from + index,
        title: `Issue ${from + index}`,
        state: 'open',
        user: { login: 'm' },
      }));
    }

    it('readsAsManyPagesAsTheLimitNeeds_andStopsAtAShortPage', async () => {
      const { github, http } = setup([
        { match: 'page=2', status: 200, body: issuesPage(10, 101) },
        { match: '/issues', status: 200, body: issuesPage(100, 1) },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY, {
        limit: 150,
      });

      expect(listed.ok ? listed.result.length : -1).toBe(110);
      expect(http.urls).toHaveLength(2);
      expect(http.urls[0]).toContain('per_page=100');
      expect(http.urls[1]).toContain('page=2');
    });

    it('asksForEveryState_andForOneBranchsRuns_whenTold', async () => {
      const { github, http } = setup([
        { match: '/issues', status: 200, body: [] },
        { match: '/actions/runs', status: 200, body: { workflow_runs: [] } },
      ]);

      await github.listIssues(REPOSITORY, { state: 'all', limit: 25 });
      await github.listCiRuns(REPOSITORY, { branch: 'feature/x' });

      expect(http.urls[0]).toContain('state=all');
      expect(http.urls[0]).toContain('per_page=25');
      expect(http.urls[1]).toContain('branch=feature%2Fx');
    });

    it('listOptions_keepsOnlyWellFormedOptions', () => {
      expect(listOptions({ limit: 50, state: 'all', branch: 'main' })).toEqual({
        limit: 50,
        state: 'all',
        branch: 'main',
      });
      expect(listOptions({ limit: -1, state: 'closed', branch: '' })).toEqual({});
      expect(listOptions({ brief: true })).toEqual({ brief: true });
      expect(listOptions({ brief: 'yes' })).toEqual({});
    });
  });

  describe('pull requests', () => {
    it('mapsPullRequests_withTheRefToFetch_andRollsUpTheirChecks', async () => {
      const { github } = setup([
        {
          match: '/pulls',
          status: 200,
          body: [
            {
              number: 7,
              title: 'Add the thing',
              html_url: 'https://github.com/onix-labs/onixlabs-studio/pull/7',
              draft: false,
              user: { login: 'matthew' },
              head: { ref: 'feature/thing', sha: 'abc123' },
            },
          ],
        },
        {
          match: '/check-runs',
          status: 200,
          body: { check_runs: [{ status: 'completed', conclusion: 'success' }] },
        },
        { match: '/status', status: 200, body: { state: 'pending', statuses: [] } },
      ]);

      const listed: Outcome<readonly HostedPullRequest[]> =
        await github.listPullRequests(REPOSITORY);

      expect(listed).toEqual({
        ok: true,
        result: [
          {
            number: 7,
            title: 'Add the thing',
            author: 'matthew',
            url: 'https://github.com/onix-labs/onixlabs-studio/pull/7',
            draft: false,
            state: 'open',
            headRef: 'feature/thing',
            // The commit the head points at (#887), so a merged pull request can mark only the local
            // branch still sitting at what it merged.
            headSha: 'abc123',
            fetchRef: 'refs/pull/7/head',
            checks: 'succeeded',
          },
        ],
      });
    });

    it('marksAPullRequestFailed_whenOnlyItsCommitStatusFailed', async () => {
      const { github } = setup([
        {
          match: '/pulls',
          status: 200,
          body: [{ number: 7, title: 'X', head: { ref: 'f', sha: 'abc' }, user: { login: 'm' } }],
        },
        {
          match: '/check-runs',
          status: 200,
          body: { check_runs: [{ status: 'completed', conclusion: 'success' }] },
        },
        {
          match: '/status',
          status: 200,
          body: { state: 'failure', statuses: [{ state: 'failure', context: 'codecov' }] },
        },
      ]);

      const listed: Outcome<readonly HostedPullRequest[]> =
        await github.listPullRequests(REPOSITORY);

      expect(listed.ok && listed.result[0].checks).toBe('failed');
    });

    it('degradesTheBadgeRatherThanTheListing_whenChecksCannotBeRead', async () => {
      const { github } = setup([
        {
          match: '/pulls',
          status: 200,
          body: [{ number: 7, title: 'X', head: { ref: 'f', sha: 'abc' }, user: { login: 'm' } }],
        },
        { match: '/check-runs', status: 500, body: {} },
        { match: '/status', status: 500, body: {} },
      ]);

      const listed: Outcome<readonly HostedPullRequest[]> =
        await github.listPullRequests(REPOSITORY);

      expect(listed.ok && listed.result[0].checks).toBe('none');
    });

    it('survivesFieldsTheApiOmits_andEscapesTheRepositoryIntoThePath', async () => {
      const { github, http } = setup([{ match: '/pulls', status: 200, body: [{}] }]);

      const listed: Outcome<readonly HostedPullRequest[]> = await github.listPullRequests({
        ...REPOSITORY,
        owner: 'a b',
        name: 'c d',
      });

      expect(listed.ok && listed.result[0]).toEqual({
        number: 0,
        title: '(untitled)',
        author: 'unknown',
        url: '',
        draft: false,
        state: 'open',
        headRef: '',
        fetchRef: 'refs/pull/0/head',
        checks: 'none',
      });
      expect(http.urls[0]).toContain('/repos/a%20b/c%20d/pulls');
    });

    it('saysWhichIssuesItCloses_andWhetherItComesFromAFork (#1679)', async () => {
      const { github } = setup([
        {
          match: '/pulls',
          status: 200,
          body: [
            {
              number: 7,
              body: 'Closes #12.\n\nfixes: onix-labs/onixlabs-studio#13',
              head: { ref: 'fix', repo: { id: 2, full_name: 'someone/onixlabs-studio' } },
              base: { repo: { id: 1, full_name: 'onix-labs/onixlabs-studio' } },
            },
            {
              number: 8,
              body: 'Part of #12',
              head: { ref: 'fix', repo: { id: 1 } },
              base: { repo: { id: 1 } },
            },
            // A deleted fork leaves the head's repository null.
            { number: 9, head: { ref: 'fix', repo: null }, base: { repo: { id: 1 } } },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedPullRequest[]> =
        await github.listPullRequests(REPOSITORY);

      const [forked, own, deleted]: readonly HostedPullRequest[] = listed.ok ? listed.result : [];
      expect(forked.closesIssues).toEqual([12, 13]);
      expect(forked.fromFork).toBe(true);
      expect(own.closesIssues).toBeUndefined();
      expect(own.fromFork).toBe(false);
      expect(deleted.fromFork).toBe(true);
    });

    it('readsChecksOnlyForOpenPullRequests_andNoneForABriefList (#1679)', async () => {
      const page: readonly unknown[] = [
        { number: 1, state: 'open', head: { ref: 'a', sha: 'sha1' } },
        { number: 2, state: 'closed', merged_at: '2026-12-01T00:00:00Z', head: { sha: 'sha2' } },
        { number: 3, state: 'closed', head: { ref: 'c', sha: 'sha3' } },
      ];
      const routes: readonly Route[] = [
        { match: '/pulls', status: 200, body: page },
        { match: '/check-runs', status: 200, body: { check_runs: [] } },
        { match: '/status', status: 200, body: { state: 'success', statuses: [] } },
      ];
      const full: { github: GitHubHosting; http: FakeHttp } = setup(routes);
      await full.github.listPullRequests(REPOSITORY, { state: 'all' });
      const checked: readonly string[] = full.http.urls.filter((url: string): boolean =>
        url.includes('/commits/'),
      );
      expect(checked.every((url: string): boolean => url.includes('sha1'))).toBe(true);
      expect(checked.length).toBeGreaterThan(0);

      const brief: { github: GitHubHosting; http: FakeHttp } = setup(routes);
      await brief.github.listPullRequests(REPOSITORY, { state: 'all', brief: true });
      expect(brief.http.urls.filter((url: string): boolean => url.includes('/commits/'))).toEqual(
        [],
      );
    });

    it('readsAWholePagesChecks_aFewAtATime (#1679)', async () => {
      const { github } = setup([
        {
          match: '/pulls',
          status: 200,
          body: Array.from({ length: 20 }, (_: unknown, index: number) => ({
            number: index + 1,
            head: { ref: `b${index}`, sha: `sha${index}` },
          })),
        },
        {
          match: '/check-runs',
          status: 200,
          body: { check_runs: [{ status: 'completed', conclusion: 'failure' }] },
        },
        { match: '/status', status: 200, body: { state: 'success', statuses: [] } },
      ]);

      const listed: Outcome<readonly HostedPullRequest[]> =
        await github.listPullRequests(REPOSITORY);

      // Every one is still read, in order, however many are in flight at once.
      expect(
        listed.ok && listed.result.map((pull: HostedPullRequest): string => pull.checks),
      ).toEqual(Array.from({ length: 20 }, (): string => 'failed'));
    });
  });

  describe('closingReferences (#1679)', () => {
    it.each<[string, readonly number[]]>([
      ['Closes #12', [12]],
      ['CLOSED #12', [12]],
      ['close #12', [12]],
      ['Fix #12, fixes #13 and Fixed #14', [12, 13, 14]],
      ['Resolves: #12', [12]],
      ['resolved #12\nResolve #12', [12]],
      ['Closes https://github.com/onix-labs/onixlabs-studio/issues/12', [12]],
      ['Closes ONIX-LABS/OnixLabs-Studio#12', [12]],
      // Only the first issue after a keyword counts, as on GitHub.
      ['Closes #12, #13', [12]],
      ['Closes #12 and `Closes #13`', [12]],
      ['Fixes #12\n```\nCloses #13\n```\nResolves #14', [12, 14]],
    ])('reads %j as closing %j', (body: string, expected: readonly number[]) => {
      expect(closingReferences(body, REPOSITORY)).toEqual(expected);
    });

    it.each<string>([
      'Part of #12',
      'Encloses #12',
      'prefix #12',
      'Closes #12abc',
      'Closes someone/elsewhere#12',
      'Closes https://github.com/someone/elsewhere/issues/12',
      'Closes #0',
      'Closes 12',
      'Closes\n#12',
      '> Closes #12',
      '`Fixes #12`',
      '```\nCloses #12\n```',
      'Closes https://elsewhere.example.com/onix-labs/onixlabs-studio/issues/12',
    ])('reads %j as closing nothing', (body: string) => {
      expect(closingReferences(body, REPOSITORY)).toEqual([]);
    });
  });

  describe('issues', () => {
    it('mapsIssues_andLeavesOutThePullRequestsTheEndpointAlsoReturns', async () => {
      const { github } = setup([
        {
          match: '/issues',
          status: 200,
          body: [
            {
              number: 12,
              title: 'Something is broken',
              html_url: 'https://github.com/onix-labs/onixlabs-studio/issues/12',
              user: { login: 'matthew' },
              labels: [{ name: 'bug' }, { name: 'area:git' }],
              assignees: [{ login: 'matthew' }],
              state: 'open',
              body: 'Steps to reproduce are in the log.',
              created_at: '2026-08-01T10:00:00Z',
              updated_at: '2026-08-02T11:30:00Z',
              comments: 3,
              milestone: { title: 'v0.13' },
            },
            { number: 13, title: 'A pull request', user: { login: 'm' }, pull_request: {} },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(listed).toEqual({
        ok: true,
        result: [
          {
            number: 12,
            title: 'Something is broken',
            author: 'matthew',
            url: 'https://github.com/onix-labs/onixlabs-studio/issues/12',
            labels: ['bug', 'area:git'],
            assignees: ['matthew'],
            state: 'open',
            body: 'Steps to reproduce are in the log.',
            createdAt: '2026-08-01T10:00:00Z',
            updatedAt: '2026-08-02T11:30:00Z',
            commentCount: 3,
            milestone: 'v0.13',
          },
        ],
      });
    });

    it('mapsAClosedIssue_withNoMilestoneAsAbsent', async () => {
      const { github } = setup([
        {
          match: '/issues',
          status: 200,
          body: [
            {
              number: 9,
              title: 'Done',
              user: { login: 'm' },
              state: 'closed',
              closed_at: '2026-08-03T09:00:00Z',
              milestone: null,
            },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);
      const issue: HostedIssue | undefined = listed.ok ? listed.result[0] : undefined;

      expect(issue?.state).toBe('closed');
      expect(issue?.closedAt).toBe('2026-08-03T09:00:00Z');
      expect(issue?.milestone).toBeUndefined();
      expect(issue?.commentCount).toBe(0);
    });

    it('listIssueComments_readsTheConversation_withStringIds', async () => {
      const { github } = setup([
        {
          match: '/issues/12/comments',
          status: 200,
          body: [
            {
              id: 5001,
              user: { login: 'matthew' },
              body: 'Reproduced on main.',
              created_at: '2026-08-02T09:00:00Z',
              html_url: 'https://example.com/9#issuecomment-5001',
            },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedIssueComment[]> = await github.listIssueComments(
        REPOSITORY,
        12,
      );

      expect(listed.ok && listed.result[0]).toEqual({
        id: '5001',
        author: 'matthew',
        body: 'Reproduced on main.',
        createdAt: '2026-08-02T09:00:00Z',
        url: 'https://example.com/9#issuecomment-5001',
      });
    });

    it('listSubIssues_readsTheParentsSubIssues', async () => {
      const { github, http } = setup([
        {
          match: '/issues/12/sub_issues',
          status: 200,
          body: [{ number: 14, title: 'Part one', user: { login: 'm' } }],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listSubIssues(REPOSITORY, 12);

      expect(http.urls[0]).toContain('/repos/onix-labs/onixlabs-studio/issues/12/sub_issues');
      expect(listed.ok && listed.result.map((issue) => issue.number)).toEqual([14]);
    });

    it('listIssues_readsTheOpenIssuesBlockingEachOneThatHasAny (#1693)', async () => {
      const { github, http } = setup([
        {
          match: '/issues/12/dependencies/blocked_by',
          status: 200,
          body: [
            { number: 10, state: 'open' },
            { number: 9, state: 'closed' },
          ],
        },
        {
          match: '/issues',
          status: 200,
          body: [
            { number: 12, title: 'Waits', issue_dependencies_summary: { blocked_by: 1 } },
            { number: 10, title: 'Free', issue_dependencies_summary: { blocked_by: 0 } },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(listed.ok && listed.result.map((issue) => issue.blockedBy)).toEqual([[10], undefined]);
      expect(
        http.urls.filter((url: string): boolean => url.includes('/dependencies/')),
      ).toHaveLength(1);
    });

    it('listIssues_brief_readsNoBlockers_andLeavesOutPullRequests (#1679)', async () => {
      const { github, http } = setup([
        { match: '/dependencies/blocked_by', status: 200, body: [{ number: 10, state: 'open' }] },
        {
          match: '/issues',
          status: 200,
          body: [
            { number: 12, title: 'Waits', issue_dependencies_summary: { blocked_by: 1 } },
            { number: 13, title: 'A pull request', pull_request: {} },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY, {
        state: 'all',
        brief: true,
      });

      expect(listed.ok && listed.result.map((issue) => issue.number)).toEqual([12]);
      expect(http.urls.filter((url: string): boolean => url.includes('/dependencies/'))).toEqual(
        [],
      );
    });

    it('listIssues_whenTheBlockersCannotBeRead_listsTheIssueWithoutThem (#1693)', async () => {
      const { github } = setup([
        { match: '/issues/12/dependencies/blocked_by', status: 500, body: {} },
        {
          match: '/issues',
          status: 200,
          body: [{ number: 12, title: 'Waits', issue_dependencies_summary: { blocked_by: 2 } }],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(listed.ok && listed.result[0]?.number).toBe(12);
      expect(listed.ok && listed.result[0]?.blockedBy).toBeUndefined();
    });

    it('listIssues_asksOnlyAboutOpenIssues_aHundredBlockersAPage (#1693)', async () => {
      const { github, http } = setup([
        { match: '/dependencies/blocked_by', status: 200, body: [{ number: 10, state: 'open' }] },
        {
          match: '/issues',
          status: 200,
          body: [
            { number: 12, title: 'Waits', issue_dependencies_summary: { blocked_by: 1 } },
            {
              number: 11,
              title: 'Done',
              state: 'closed',
              issue_dependencies_summary: { blocked_by: 1 },
            },
          ],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);
      const asked: readonly string[] = http.urls.filter((url: string): boolean =>
        url.includes('/dependencies/'),
      );

      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('/issues/12/dependencies/blocked_by?per_page=100');
      expect(listed.ok && listed.result.map((issue) => issue.blockedBy)).toEqual([[10], undefined]);
    });

    it('listIssues_readsAtMostSixIssuesBlockersAtOnce (#1693)', async () => {
      let reading: number = 0;
      let most: number = 0;
      const issues: readonly unknown[] = Array.from(
        { length: 20 },
        (_: unknown, index: number) => ({
          number: index + 1,
          title: `Waits ${index + 1}`,
          issue_dependencies_summary: { blocked_by: 1 },
        }),
      );
      const fetch: Http = (url: string): Promise<HttpResponse> => {
        const blockers: boolean = url.includes('/dependencies/');
        if (blockers) {
          reading += 1;
          most = Math.max(most, reading);
        }
        return new Promise<HttpResponse>((resolve) => {
          setTimeout((): void => {
            if (blockers) {
              reading -= 1;
            }
            resolve({
              ok: true,
              status: 200,
              json: (): Promise<unknown> =>
                Promise.resolve(blockers ? [{ number: 99, state: 'open' }] : issues),
              header: (): string | null => null,
            });
          });
        });
      };
      const github: GitHubHosting = new GitHubHosting(
        fetch,
        studioOnly(() => 'ghp_test'),
        Date.now,
      );

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(most).toBe(6);
      expect(listed.ok && listed.result.every((issue) => issue.blockedBy?.[0] === 99)).toBe(true);
    });

    it('listSubIssues_readsTheirBlockersToo (#1693)', async () => {
      const { github } = setup([
        {
          match: '/issues/14/dependencies/blocked_by',
          status: 200,
          body: [{ number: 13, state: 'open' }],
        },
        {
          match: '/issues/12/sub_issues',
          status: 200,
          body: [{ number: 14, title: 'Part two', issue_dependencies_summary: { blocked_by: 1 } }],
        },
      ]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listSubIssues(REPOSITORY, 12);

      expect(listed.ok && listed.result[0]?.blockedBy).toEqual([13]);
    });

    it('turnsAnIssueNumberThatIsNotOneIntoZero_ratherThanAPathSegment', async () => {
      const { github, http } = setup([{ match: '/comments', status: 200, body: [] }]);

      await github.listIssueComments(REPOSITORY, Number.NaN);

      expect(http.urls[0]).toContain('/issues/0/comments');
    });
  });

  describe('CI runs', () => {
    it('mapsRuns_withStringIds_andABranchlessRunAsNull', async () => {
      const { github } = setup([
        {
          match: '/actions/runs',
          status: 200,
          body: {
            workflow_runs: [
              {
                id: 99,
                name: 'CI',
                status: 'completed',
                conclusion: 'failure',
                html_url: 'https://github.com/onix-labs/onixlabs-studio/actions/runs/99',
                head_branch: 'main',
                event: 'push',
                run_started_at: '2026-08-24T10:00:00Z',
              },
              { id: 1, status: 'queued', created_at: '2026-08-24T09:00:00Z' },
            ],
          },
        },
      ]);

      const listed: Outcome<readonly HostedCiRun[]> = await github.listCiRuns(REPOSITORY);

      expect(listed.ok && listed.result).toEqual([
        {
          id: '99',
          name: 'CI',
          status: 'failed',
          url: 'https://github.com/onix-labs/onixlabs-studio/actions/runs/99',
          branch: 'main',
          event: 'push',
          startedAt: '2026-08-24T10:00:00Z',
        },
        {
          id: '1',
          name: 'Workflow',
          status: 'queued',
          url: '',
          branch: null,
          event: '',
          // A queued run has not started; its creation time is the closest honest answer.
          startedAt: '2026-08-24T09:00:00Z',
        },
      ]);
    });

    it('runCommand_postsTheCommand_andRefusesARunIdThatIsNotDigits', async () => {
      const { github, http } = setup([
        { match: '/actions/runs/99/cancel', status: 202, body: undefined },
      ]);

      const cancelled: Outcome<Readonly<Record<string, never>>> = await github.runCommand(
        REPOSITORY,
        '99',
        'cancel',
      );
      const smuggled: Outcome<Readonly<Record<string, never>>> = await github.runCommand(
        REPOSITORY,
        '99/../../x',
        'rerun',
      );

      expect(cancelled).toEqual({ ok: true, result: {} });
      expect(http.requests[0].method).toBe('POST');
      expect(smuggled).toMatchObject({ ok: false, code: 'refused' });
      expect(http.requests.length).toBe(1);
    });
  });
});

describe('writing', () => {
  const ISSUE_BODY: unknown = {
    number: 12,
    title: 'Fix login',
    html_url: 'https://github.com/onix-labs/onixlabs-studio/issues/12',
    user: { login: 'matthew' },
    labels: [],
    assignees: [],
    state: 'open',
    body: 'It breaks.',
    created_at: '2026-10-06T09:00:00Z',
    updated_at: '2026-10-06T09:00:00Z',
    comments: 0,
  };

  it('createIssue_postsTheTitleAndBody_andAnswersWithTheIssue', async () => {
    const { github, http } = setup([{ match: '/issues', status: 201, body: ISSUE_BODY }]);

    const created: Outcome<HostedIssue> = await github.createIssue(
      REPOSITORY,
      'Fix login',
      'It breaks.',
    );

    expect(http.requests[0].method).toBe('POST');
    expect(http.urls[0]).toBe('https://api.github.com/repos/onix-labs/onixlabs-studio/issues');
    expect(JSON.parse(http.requests[0].body ?? '{}')).toEqual({
      title: 'Fix login',
      body: 'It breaks.',
    });
    expect(created).toMatchObject({ ok: true, result: { number: 12, title: 'Fix login' } });
  });

  it('createIssue_refusesAnEmptyTitle_withoutARequest', async () => {
    const { github, http } = setup([]);

    expect(await github.createIssue(REPOSITORY, '   ', undefined)).toMatchObject({
      ok: false,
      code: 'refused',
    });
    expect(http.requests).toEqual([]);
  });

  it('commentOnIssue_postsToTheIssuesConversation_whichAPullRequestSharesToo', async () => {
    const { github, http } = setup([
      {
        match: '/issues/7/comments',
        status: 201,
        body: { id: 5, user: { login: 'matthew' }, body: 'Done.', created_at: 'x', html_url: 'u' },
      },
    ]);

    const comment: Outcome<HostedIssueComment> = await github.commentOnIssue(
      REPOSITORY,
      7,
      'Done.',
    );

    expect(http.requests[0].method).toBe('POST');
    expect(JSON.parse(http.requests[0].body ?? '{}')).toEqual({ body: 'Done.' });
    expect(comment).toEqual({
      ok: true,
      result: { id: '5', author: 'matthew', body: 'Done.', createdAt: 'x', url: 'u' },
    });
  });

  it('setIssueState_patchesTheState_withGitHubsWordForTheReason', async () => {
    const { github, http } = setup([
      { match: '/issues/12', status: 200, body: { ...(ISSUE_BODY as object), state: 'closed' } },
    ]);

    const closed: Outcome<HostedIssue> = await github.setIssueState(
      REPOSITORY,
      12,
      'closed',
      'notPlanned',
    );
    await github.setIssueState(REPOSITORY, 12, 'open', undefined);

    expect(http.requests[0].method).toBe('PATCH');
    expect(JSON.parse(http.requests[0].body ?? '{}')).toEqual({
      state: 'closed',
      state_reason: 'not_planned',
    });
    expect(JSON.parse(http.requests[1].body ?? '{}')).toEqual({
      state: 'open',
      state_reason: 'reopened',
    });
    expect(closed).toMatchObject({ ok: true, result: { state: 'closed' } });
  });

  it('setIssueState_asADuplicate_readsTheOriginalsId_andNamesItToGitHub', async () => {
    // GitHub takes the original by its internal id, not its number.
    const { github, http } = setup([
      { match: '/issues/7', status: 200, body: { ...(ISSUE_BODY as object), id: 4242, number: 7 } },
      { match: '/issues/12', status: 200, body: { ...(ISSUE_BODY as object), state: 'closed' } },
    ]);

    const closed: Outcome<HostedIssue> = await github.setIssueState(
      REPOSITORY,
      12,
      'closed',
      'duplicate',
      7,
    );

    expect(http.requests.map((request) => request.method)).toEqual(['GET', 'PATCH']);
    expect(http.requests[0].url).toContain('/issues/7');
    expect(JSON.parse(http.requests[1].body ?? '{}')).toEqual({
      state: 'closed',
      state_reason: 'duplicate',
      duplicate_issue_id: 4242,
    });
    expect(closed).toMatchObject({ ok: true, result: { state: 'closed' } });
  });

  it('setIssueState_asADuplicateOfAMissingIssue_changesNothing_andSaysWhichIssue', async () => {
    const { github, http } = setup([{ match: '/issues/99', status: 404, body: {} }]);

    const closed: Outcome<HostedIssue> = await github.setIssueState(
      REPOSITORY,
      12,
      'closed',
      'duplicate',
      99,
    );

    expect(http.requests.map((request) => request.method)).toEqual(['GET']);
    expect(closed).toMatchObject({ ok: false, code: 'not-found' });
    expect(closed.ok ? '' : closed.error).toContain('#99');
  });

  it('setIssueState_asADuplicateOfNothing_isRefused_withoutAskingGitHub', async () => {
    const { github, http } = setup([]);

    const closed: Outcome<HostedIssue> = await github.setIssueState(
      REPOSITORY,
      12,
      'closed',
      'duplicate',
    );

    expect(http.requests).toEqual([]);
    expect(closed).toMatchObject({ ok: false, code: 'refused' });
  });

  it('createPullRequest_postsTheBranches_andAnswersWithThePullRequest', async () => {
    const { github, http } = setup([
      {
        match: '/pulls',
        status: 201,
        body: {
          number: 851,
          title: 'Add writes',
          html_url: 'https://github.com/onix-labs/onixlabs-studio/pull/851',
          draft: true,
          user: { login: 'matthew' },
          head: { ref: 'feat/851', sha: 'abc' },
        },
      },
    ]);

    const opened: Outcome<HostedPullRequest> = await github.createPullRequest(REPOSITORY, {
      title: 'Add writes',
      head: 'feat/851',
      base: 'main',
      draft: true,
    });

    expect(JSON.parse(http.requests[0].body ?? '{}')).toEqual({
      title: 'Add writes',
      head: 'feat/851',
      base: 'main',
      draft: true,
    });
    expect(opened).toEqual({
      ok: true,
      result: {
        number: 851,
        title: 'Add writes',
        author: 'matthew',
        url: 'https://github.com/onix-labs/onixlabs-studio/pull/851',
        draft: true,
        state: 'open',
        headRef: 'feat/851',
        headSha: 'abc',
        fetchRef: 'refs/pull/851/head',
        checks: 'none',
      },
    });
  });

  it('aWriteGitHubRefuses_saysWhy', async () => {
    const { github } = setup([{ match: '/issues', status: 403, body: {} }]);

    expect(await github.createIssue(REPOSITORY, 'Fix login', undefined)).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
  });
});

describe('editing (#1156)', () => {
  const ISSUE: Record<string, unknown> = {
    id: 9012,
    number: 12,
    title: 'Fix login',
    html_url: 'https://github.com/onix-labs/onixlabs-studio/issues/12',
    user: { login: 'matthew' },
    labels: [{ name: 'bug' }, { name: 'area:agent' }],
    assignees: [{ login: 'matthew' }],
    state: 'open',
    body: 'It breaks.',
    created_at: '2026-11-10T09:00:00Z',
    updated_at: '2026-11-10T09:00:00Z',
    comments: 0,
  };
  const LABELS: readonly unknown[] = [
    { name: 'bug', description: 'Something is broken' },
    { name: 'epic', description: '' },
    { name: 'area:agent' },
  ];
  const PULL: Record<string, unknown> = {
    node_id: 'PR_kwDO123',
    number: 7,
    title: 'Add edits',
    html_url: 'https://github.com/onix-labs/onixlabs-studio/pull/7',
    draft: true,
    state: 'open',
    user: { login: 'matthew' },
    head: { ref: 'feat/1156', sha: 'abc' },
  };
  const CHECKS: readonly Route[] = [
    { match: '/commits/abc/check-runs', status: 200, body: { check_runs: [] } },
    { match: '/commits/abc/status', status: 200, body: { statuses: [] } },
  ];

  /**
   * Reads the body a request sent.
   * @param http The fake transport.
   * @param index Which request.
   * @returns Returns the parsed body.
   */
  function sentBody(http: FakeHttp, index: number): unknown {
    return JSON.parse(http.requests[index]?.body ?? '{}');
  }

  it('listLabels_namesEachLabel_withItsDescriptionWhenItHasOne', async () => {
    const { github } = setup([{ match: '/labels', status: 200, body: LABELS }]);

    const labels: Outcome<readonly HostedLabel[]> = await github.listLabels(REPOSITORY);

    expect(labels).toEqual({
      ok: true,
      result: [
        { name: 'bug', description: 'Something is broken' },
        { name: 'epic' },
        { name: 'area:agent' },
      ],
    });
  });

  it('updateIssue_withATitleAndBody_patchesOnlyThose_withoutReadingFirst', async () => {
    const { github, http } = setup([{ match: '/issues/12', status: 200, body: ISSUE }]);

    const edited: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, {
      title: 'Fix sign-in',
      body: 'New body.',
    });

    expect(http.requests.map((request) => request.method)).toEqual(['PATCH']);
    expect(sentBody(http, 0)).toEqual({ title: 'Fix sign-in', body: 'New body.' });
    expect(edited).toMatchObject({ ok: true, result: { number: 12 } });
  });

  it('updateIssue_addsAndRemovesLabels_keepingTheOnesItDidNotMention', async () => {
    // The bug a whole-list replace would have: an agent adding `epic` silently drops `area:agent`.
    const { github, http } = setup([
      { match: '/labels', status: 200, body: LABELS },
      { match: '/issues/12', status: 200, body: ISSUE },
    ]);

    await github.updateIssue(REPOSITORY, 12, { addLabels: ['EPIC'], removeLabels: ['Bug'] });

    expect(http.requests.map((request) => request.method)).toEqual(['GET', 'GET', 'PATCH']);
    // GitHub matches names regardless of case; the repository's own spelling is what is sent.
    expect(sentBody(http, 2)).toEqual({ labels: ['area:agent', 'epic'] });
  });

  it('updateIssue_withALabelTheRepositoryDoesNotHave_changesNothing_andNamesTheOnesItDoes', async () => {
    const { github, http } = setup([
      { match: '/labels', status: 200, body: LABELS },
      { match: '/issues/12', status: 200, body: ISSUE },
    ]);

    const edited: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, {
      addLabels: ['enhancement'],
    });

    expect(http.requests.map((request) => request.method)).toEqual(['GET', 'GET']);
    expect(edited).toMatchObject({ ok: false, code: 'refused' });
    expect(edited.ok ? '' : edited.error).toContain('“enhancement”');
    expect(edited.ok ? '' : edited.error).toContain('bug, epic, area:agent');
  });

  it('updateIssue_assignsAndUnassigns_keepingTheOthers', async () => {
    const { github, http } = setup([{ match: '/issues/12', status: 200, body: ISSUE }]);

    await github.updateIssue(REPOSITORY, 12, {
      addAssignees: ['octocat', 'matthew'],
      removeAssignees: [],
    });

    expect(sentBody(http, 1)).toEqual({ assignees: ['matthew', 'octocat'] });
  });

  it('updateIssue_setsAMilestoneByTitle_andClearsOneWithNull', async () => {
    const { github, http } = setup([
      {
        match: '/milestones',
        status: 200,
        body: [
          { number: 3, title: 'v1.0' },
          { number: 4, title: 'Beta 11' },
        ],
      },
      { match: '/issues/12', status: 200, body: ISSUE },
    ]);

    await github.updateIssue(REPOSITORY, 12, { milestone: 'beta 11' });
    await github.updateIssue(REPOSITORY, 12, { milestone: null });

    expect(http.urls[0]).toContain('/milestones?state=open');
    expect(sentBody(http, 1)).toEqual({ milestone: 4 });
    expect(sentBody(http, 2)).toEqual({ milestone: null });
  });

  it('updateIssue_withAMilestoneTheRepositoryDoesNotHave_isRefused_namingTheOpenOnes', async () => {
    const { github, http } = setup([
      { match: '/milestones', status: 200, body: [{ number: 3, title: 'v1.0' }] },
    ]);

    const edited: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, {
      milestone: 'v2.0',
    });

    expect(http.requests.map((request) => request.method)).toEqual(['GET']);
    expect(edited).toMatchObject({ ok: false, code: 'refused' });
    expect(edited.ok ? '' : edited.error).toContain('v1.0');
  });

  describe('issue types (#1634)', () => {
    const TYPES: readonly unknown[] = [
      { name: 'Task', description: 'A specific piece of work', is_enabled: true },
      { name: 'Epic', description: '', is_enabled: true },
      { name: 'Retired', is_enabled: false },
    ];
    const TYPED: Record<string, unknown> = { ...ISSUE, type: { name: 'Epic' } };

    it('listIssueTypes_readsTheOrganisations_enabledOnes', async () => {
      const { github, http } = setup([{ match: '/issue-types', status: 200, body: TYPES }]);

      const types: Outcome<readonly HostedIssueType[]> = await github.listIssueTypes(REPOSITORY);

      expect(http.urls[0]).toBe('https://api.github.com/orgs/onix-labs/issue-types');
      expect(types).toEqual({
        ok: true,
        result: [{ name: 'Task', description: 'A specific piece of work' }, { name: 'Epic' }],
      });
    });

    it('listIssueTypes_forAPersonalAccount_saysItHasNone', async () => {
      const { github } = setup([
        { match: '/issue-types', status: 404, body: {} },
        {
          match: '/repos/onix-labs/onixlabs-studio',
          status: 200,
          body: { owner: { login: 'onix-labs', type: 'User' } },
        },
      ]);

      const types: Outcome<readonly HostedIssueType[]> = await github.listIssueTypes(REPOSITORY);

      expect(types).toEqual({
        ok: false,
        error:
          'onix-labs is a personal account, which has no issue types: GitHub keeps them on organisations.',
        code: 'unsupported',
      });
    });

    it.each([403, 404])(
      'listIssueTypes_refusedForAnOrganisation_(%i)_namesTheSignInsPermission',
      async (status: number) => {
        // A classic token without read:org cannot read an organisation's types, and GitHub says so
        // with the same answers it gives an owner that has none.
        const { github } = setup([
          { match: '/issue-types', status, body: {} },
          {
            match: '/repos/onix-labs/onixlabs-studio',
            status: 200,
            body: { owner: { login: 'onix-labs', type: 'Organization' } },
          },
        ]);

        const types: Outcome<readonly HostedIssueType[]> = await github.listIssueTypes(REPOSITORY);

        expect(types).toMatchObject({ ok: false, code: 'forbidden' });
        expect(types.ok ? '' : types.error).toContain(
          'GitHub would not list the issue types of onix-labs',
        );
        expect(types.ok ? '' : types.error).toContain('read:org');
        expect(types.ok ? '' : types.error).toContain('Issue Types permission');
      },
    );

    it('listIssueTypes_whenTheOwnerCannotBeRead_givesEveryReason', async () => {
      const { github } = setup([
        { match: '/issue-types', status: 404, body: {} },
        { match: '/repos/onix-labs/onixlabs-studio', status: 500, body: {} },
      ]);

      const types: Outcome<readonly HostedIssueType[]> = await github.listIssueTypes(REPOSITORY);

      expect(types).toMatchObject({ ok: false, code: 'unsupported' });
      expect(types.ok ? '' : types.error).toContain('Issue types belong to organisations');
      expect(types.ok ? '' : types.error).toContain('read:org');
    });

    it('createIssue_withAType_sendsTheOrganisationsSpelling', async () => {
      const { github, http } = setup([
        { match: '/issue-types', status: 200, body: TYPES },
        { match: '/issues', status: 201, body: TYPED },
      ]);

      const created: Outcome<HostedIssue> = await github.createIssue(
        REPOSITORY,
        'Windows',
        undefined,
        'epic',
      );

      expect(sentBody(http, 1)).toEqual({ title: 'Windows', type: 'Epic' });
      expect(created).toMatchObject({ ok: true, result: { number: 12, type: 'Epic' } });
    });

    it('createIssue_withATypeTheOrganisationDoesNotHave_opensNothing', async () => {
      const { github, http } = setup([{ match: '/issue-types', status: 200, body: TYPES }]);

      const created: Outcome<HostedIssue> = await github.createIssue(
        REPOSITORY,
        'Windows',
        undefined,
        'Retired',
      );

      expect(http.requests.map((request) => request.method)).toEqual(['GET']);
      expect(created).toMatchObject({ ok: false, code: 'refused' });
      expect(created.ok ? '' : created.error).toBe(
        'onix-labs has no issue type “Retired”. Its issue types are: Task, Epic.',
      );
    });

    it('createIssue_whoseTypeGitHubDropped_saysSo_andThatTheIssueWasOpened', async () => {
      // GitHub drops a type from a user who cannot push, without an error.
      const { github } = setup([
        { match: '/issue-types', status: 200, body: TYPES },
        { match: '/issues', status: 201, body: ISSUE },
      ]);

      const created: Outcome<HostedIssue> = await github.createIssue(
        REPOSITORY,
        'Windows',
        undefined,
        'Epic',
      );

      expect(created).toMatchObject({ ok: false, code: 'forbidden' });
      expect(created.ok ? '' : created.error).toBe(
        'GitHub opened #12 (https://github.com/onix-labs/onixlabs-studio/issues/12), but did not set its type to Epic. Setting a type needs push access to the repository.',
      );
    });

    it('updateIssue_setsATypeByName_andClearsOneWithNull', async () => {
      const { github, http } = setup([
        { match: '/issue-types', status: 200, body: TYPES },
        { match: '/issues/12', status: 200, body: TYPED },
      ]);

      const set: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, { type: 'EPIC' });
      http.setRoute({ match: '/issues/12', status: 200, body: ISSUE });
      const cleared: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, {
        type: null,
      });

      expect(sentBody(http, 1)).toEqual({ type: 'Epic' });
      expect(set).toMatchObject({ ok: true, result: { type: 'Epic' } });
      // Clearing needs no listing.
      expect(http.requests.map((request) => request.method)).toEqual(['GET', 'PATCH', 'PATCH']);
      expect(sentBody(http, 2)).toEqual({ type: null });
      expect(cleared.ok && cleared.result.type).toBeUndefined();
    });

    it('updateIssue_whoseTypeGitHubDidNotChange_isAFailure_notASuccess', async () => {
      const { github } = setup([{ match: '/issues/12', status: 200, body: TYPED }]);

      const cleared: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, {
        type: null,
      });

      expect(cleared).toMatchObject({ ok: false, code: 'forbidden' });
      expect(cleared.ok ? '' : cleared.error).toContain('did not clear its type');
    });

    it('updateIssue_whereTheOwnerHasNoTypes_changesNothing', async () => {
      const { github, http } = setup([
        { match: '/issue-types', status: 404, body: {} },
        {
          match: '/repos/onix-labs/onixlabs-studio',
          status: 200,
          body: { owner: { login: 'onix-labs', type: 'User' } },
        },
      ]);

      const edited: Outcome<HostedIssue> = await github.updateIssue(REPOSITORY, 12, {
        title: 'Windows',
        type: 'Epic',
      });

      expect(http.requests.map((request) => request.method)).toEqual(['GET', 'GET']);
      expect(edited).toMatchObject({ ok: false, code: 'unsupported' });
    });

    it('listIssues_showsEachIssuesType', async () => {
      const { github } = setup([{ match: '/issues', status: 200, body: [TYPED, ISSUE] }]);

      const listed: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

      expect(listed.ok && listed.result.map((issue) => issue.type)).toEqual(['Epic', undefined]);
    });
  });

  it.each([
    ['nothing', {}],
    ['an empty title', { title: '  ' }],
  ])('updateIssue_with %s_isRefused_withoutAskingGitHub', async (_label: string, edit: object) => {
    const { github, http } = setup([]);

    expect(await github.updateIssue(REPOSITORY, 12, edit)).toMatchObject({
      ok: false,
      code: 'refused',
    });
    expect(http.requests).toEqual([]);
  });

  it('addSubIssue_readsTheChildsId_andPostsItToTheParent', async () => {
    // GitHub takes the child by its internal id, not its number.
    const { github, http } = setup([
      { match: '/issues/1/sub_issues', status: 201, body: { ...ISSUE, number: 1 } },
      { match: '/issues/12', status: 200, body: ISSUE },
    ]);

    const parent: Outcome<HostedIssue> = await github.addSubIssue(REPOSITORY, 1, 12);

    expect(http.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      'GET https://api.github.com/repos/onix-labs/onixlabs-studio/issues/12',
      'POST https://api.github.com/repos/onix-labs/onixlabs-studio/issues/1/sub_issues',
    ]);
    expect(sentBody(http, 1)).toEqual({ sub_issue_id: 9012 });
    expect(parent).toMatchObject({ ok: true, result: { number: 1 } });
  });

  it('removeSubIssue_deletesItFromTheParent', async () => {
    const { github, http } = setup([
      { match: '/issues/1/sub_issue', status: 200, body: { ...ISSUE, number: 1 } },
      { match: '/issues/12', status: 200, body: ISSUE },
    ]);

    await github.removeSubIssue(REPOSITORY, 1, 12);

    expect(http.requests[1]?.method).toBe('DELETE');
    expect(http.urls[1]).toBe(
      'https://api.github.com/repos/onix-labs/onixlabs-studio/issues/1/sub_issue',
    );
    expect(sentBody(http, 1)).toEqual({ sub_issue_id: 9012 });
  });

  it('addSubIssue_ofItself_isRefused_withoutAskingGitHub', async () => {
    const { github, http } = setup([]);

    expect(await github.addSubIssue(REPOSITORY, 12, 12)).toMatchObject({
      ok: false,
      code: 'refused',
    });
    expect(http.requests).toEqual([]);
  });

  it('addSubIssue_ofAMissingIssue_changesNothing_andSaysWhich', async () => {
    const { github, http } = setup([{ match: '/issues/99', status: 404, body: {} }]);

    const parent: Outcome<HostedIssue> = await github.addSubIssue(REPOSITORY, 1, 99);

    expect(http.requests.map((request) => request.method)).toEqual(['GET']);
    expect(parent.ok ? '' : parent.error).toContain('#99');
  });

  it('updatePullRequest_patchesTheTitleBodyAndBase_andReportsItsChecks', async () => {
    const { github, http } = setup([
      ...CHECKS,
      { match: '/pulls/7', status: 200, body: { ...PULL, title: 'Edit issues' } },
    ]);

    const edited: Outcome<HostedPullRequest> = await github.updatePullRequest(REPOSITORY, 7, {
      title: 'Edit issues',
      body: 'Closes #1156.',
      base: 'release',
    });

    expect(http.requests[0]?.method).toBe('PATCH');
    expect(sentBody(http, 0)).toEqual({
      title: 'Edit issues',
      body: 'Closes #1156.',
      base: 'release',
    });
    expect(http.urls.some((url) => url.includes('graphql'))).toBe(false);
    expect(edited).toMatchObject({
      ok: true,
      result: { number: 7, title: 'Edit issues', checks: 'none' },
    });
  });

  it('updatePullRequest_markingADraftReady_goesThroughGraphQL_byItsNodeId', async () => {
    // REST cannot change whether a pull request is a draft.
    const { github, http } = setup([
      ...CHECKS,
      { match: '/graphql', status: 200, body: { data: { markPullRequestReadyForReview: {} } } },
      { match: '/pulls/7', status: 200, body: PULL },
    ]);

    const edited: Outcome<HostedPullRequest> = await github.updatePullRequest(REPOSITORY, 7, {
      draft: false,
    });

    expect(http.requests[0]?.method).toBe('GET');
    expect(http.requests[1]?.url).toBe('https://api.github.com/graphql');
    const sent: { query: string; variables: unknown } = sentBody(http, 1) as {
      query: string;
      variables: unknown;
    };
    expect(sent.query).toContain('markPullRequestReadyForReview');
    expect(sent.variables).toEqual({ id: 'PR_kwDO123' });
    expect(edited).toMatchObject({ ok: true, result: { draft: false } });
  });

  it('updatePullRequest_toTheDraftStateItIsAlreadyIn_sendsNoMutation', async () => {
    const { github, http } = setup([...CHECKS, { match: '/pulls/7', status: 200, body: PULL }]);

    await github.updatePullRequest(REPOSITORY, 7, { draft: true });

    expect(http.urls.some((url) => url.includes('graphql'))).toBe(false);
  });

  it('aWriteRefusedForGoingTooFast_isRateLimited_untilTheTimeGitHubGives', async () => {
    // GitHub's secondary limits answer a write with 403 or 429 and Retry-After, in seconds (#1681).
    const { github } = setup(
      [{ match: '/graphql', status: 403, body: {}, headers: { 'retry-after': '60' } }],
      'ghp_test',
      () => 1_000_000,
    );

    expect(
      await github.projects.setFields('github.com', 'P', 'I', [{ field: 'F', text: 'x' }]),
    ).toEqual({
      ok: false,
      error: 'GitHub’s rate limit is exhausted.',
      code: 'rate-limited',
      retryAt: new Date(1_060_000).toISOString(),
    });
  });

  it('aGraphQLRateLimit_isRateLimited', async () => {
    const { github } = setup([
      {
        match: '/graphql',
        status: 200,
        body: { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] },
      },
    ]);

    expect(await github.projects.list(REPOSITORY)).toMatchObject({
      ok: false,
      code: 'rate-limited',
    });
  });

  it('projects_aSignInWithoutTheProjectScope_isForbidden_andToldHowToGiveIt', async () => {
    // GraphQL answers a token without a scope the request needs with a 200 and an errors list (#1681).
    const { github } = setup([
      {
        match: '/graphql',
        status: 200,
        body: {
          errors: [
            {
              type: 'INSUFFICIENT_SCOPES',
              message: 'Your token has not been granted the required scopes to execute this query.',
            },
          ],
        },
      },
    ]);

    const listed: Outcome<unknown> = await github.projects.list(REPOSITORY);

    expect(listed).toMatchObject({ ok: false, code: 'forbidden' });
    expect(listed.ok ? '' : listed.error).toContain('`gh auth refresh -s project`');
  });

  it('updatePullRequest_whenGraphQLAnswersWithErrors_saysWhy', async () => {
    // GraphQL reports a refused mutation with a 200 and an errors list.
    const { github } = setup([
      ...CHECKS,
      {
        match: '/graphql',
        status: 200,
        body: { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible' }] },
      },
      { match: '/pulls/7', status: 200, body: { ...PULL, draft: false } },
    ]);

    expect(await github.updatePullRequest(REPOSITORY, 7, { draft: true })).toEqual({
      ok: false,
      error: 'Resource not accessible',
      code: 'forbidden',
    });
  });

  it.each([
    ['nothing', {}],
    ['an empty title', { title: '' }],
    ['an empty base', { base: ' ' }],
  ])(
    'updatePullRequest_with %s_isRefused_withoutAskingGitHub',
    async (_label: string, edit: object) => {
      const { github, http } = setup([]);

      expect(await github.updatePullRequest(REPOSITORY, 7, edit)).toMatchObject({
        ok: false,
        code: 'refused',
      });
      expect(http.requests).toEqual([]);
    },
  );

  it('graphqlUrlFor_anEnterpriseServer_isUnderApiGraphql_notApiV3', () => {
    expect(graphqlUrlFor('github.com')).toBe('https://api.github.com/graphql');
    expect(graphqlUrlFor('git.example.com')).toBe('https://git.example.com/api/graphql');
  });

  it('merged_addsRemovesAndKeepsEachNameOnce_regardlessOfCase', () => {
    expect(merged(['bug', 'area:agent'], ['Epic', 'BUG'], ['Area:Agent'])).toEqual(['bug', 'Epic']);
  });
});

describe('conditional requests and the rate limit', () => {
  /**
   * The issues route, which every test here reads through.
   * @param overrides The route fields to vary.
   * @returns Returns the route.
   */
  function issuesRoute(overrides: Partial<Route> = {}): Route {
    return { match: '/issues', status: 200, body: [], ...overrides };
  }

  it('revalidatesWithTheEntityTagItWasGiven_andServesTheCachedBodyOnNotModified', async () => {
    const body: unknown = [{ number: 1, title: 'Cached', user: { login: 'm' } }];
    const { github, http } = setup([issuesRoute({ body, headers: { etag: 'W/"abc"' } })]);
    await github.listIssues(REPOSITORY);

    http.setRoute({ match: '/issues', status: 304, body: undefined });
    const second: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

    expect(http.requests[0].headers['if-none-match']).toBeUndefined();
    expect(http.requests[1].headers['if-none-match']).toBe('W/"abc"');
    // A 304 carries no body; reading one would look like an emptied section.
    expect(second.ok && second.result.map((issue) => issue.title)).toEqual(['Cached']);
  });

  it('dropsTheCacheWhenTheCredentialChanges', async () => {
    // Two accounts do not see the same things at the same URL.
    const http: FakeHttp = new FakeHttp([issuesRoute({ headers: { etag: 'W/"abc"' } })]);
    let token: string = 'ghp_one';
    const github: GitHubHosting = new GitHubHosting(
      http.fetch,
      studioOnly(() => token),
    );
    await github.listIssues(REPOSITORY);

    token = 'ghp_two';
    await github.listIssues(REPOSITORY);

    expect(http.requests[1].headers['if-none-match']).toBeUndefined();
  });

  it('stopsAskingOnceTheBudgetIsNearlySpent_andSaysWhenItResumes', async () => {
    const { github, http } = setup(
      [issuesRoute({ headers: { 'x-ratelimit-remaining': '5', 'x-ratelimit-reset': '4000' } })],
      'ghp_test',
      () => 1_000_000,
    );

    await github.listIssues(REPOSITORY);
    const refused: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

    // Refused here, not sent; and a reserve is held back for whatever the user does next.
    expect(http.urls.length).toBe(1);
    expect(refused).toMatchObject({
      ok: false,
      code: 'rate-limited',
      retryAt: new Date(4_000_000).toISOString(),
    });
  });

  it('recoversOnItsOwn_onceTheWindowHasRolledOver', async () => {
    let now: number = 1_000_000;
    const { github } = setup(
      [issuesRoute({ headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4000' } })],
      'ghp_test',
      () => now,
    );
    await github.listIssues(REPOSITORY);
    expect((await github.listIssues(REPOSITORY)).ok).toBe(false);

    now = 4_000_001;

    expect((await github.listIssues(REPOSITORY)).ok).toBe(true);
  });

  it('tellsAnExhaustedBudgetApartFromAMissingPermission_bothOfWhichAre403', async () => {
    const limited: { github: GitHubHosting; http: FakeHttp } = setup(
      [
        issuesRoute({
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4000' },
        }),
      ],
      'ghp_test',
      () => 1_000_000,
    );
    const scoped: { github: GitHubHosting; http: FakeHttp } = setup([issuesRoute({ status: 403 })]);

    expect(await limited.github.listIssues(REPOSITORY)).toMatchObject({ code: 'rate-limited' });
    expect(await scoped.github.listIssues(REPOSITORY)).toMatchObject({ code: 'forbidden' });
  });

  it('honoursRetryAfter_theSecondaryLimitsOwnMechanism', async () => {
    const { github } = setup(
      [issuesRoute({ status: 403, headers: { 'retry-after': '60' } })],
      'ghp_test',
      () => 1_000_000,
    );

    const outcome: Outcome<readonly HostedIssue[]> = await github.listIssues(REPOSITORY);

    expect(outcome).toMatchObject({ retryAt: new Date(1_060_000).toISOString() });
  });

  it('keepsEachHostsBudgetApart', async () => {
    const { github, http } = setup(
      [
        {
          match: 'api.github.com',
          status: 200,
          body: [],
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4000' },
        },
        { match: 'ghe.example.com', status: 200, body: [] },
      ],
      'ghp_test',
      () => 1_000_000,
    );
    await github.listIssues(REPOSITORY);

    const enterprise: Outcome<readonly HostedIssue[]> = await github.listIssues({
      ...REPOSITORY,
      host: 'ghe.example.com',
    });

    expect(enterprise.ok).toBe(true);
    expect(http.urls.length).toBe(2);
  });
});
