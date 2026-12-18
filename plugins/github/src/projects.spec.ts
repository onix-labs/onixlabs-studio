import { describe, expect, it } from 'vitest';
import type { Outcome } from './github';
import { GitHubProjects, Graphql } from './projects';
import type {
  HostedProject,
  HostedProjectBoard,
  HostedProjectField,
  HostedProjectItem,
  HostedRepositoryRef,
} from './protocol';

/**
 * The repository the requests are about.
 */
const REPOSITORY: HostedRepositoryRef = { host: 'github.com', owner: 'octo', name: 'app' };

/**
 * A project as GitHub describes one.
 */
const RAW_PROJECT: Readonly<Record<string, unknown>> = {
  id: 'PVT_1',
  number: 3,
  title: 'App board',
  url: 'https://github.com/orgs/octo/projects/3',
  closed: false,
  owner: { login: 'octo' },
};

/**
 * Describes one request the fake GraphQL endpoint was sent.
 */
interface Sent {
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
}

/**
 * Builds a client over a fake GraphQL endpoint answering each request with the next answer given.
 * @param answers The answers, in order.
 * @returns Returns the client and what it sent.
 */
function setup(answers: readonly Outcome<unknown>[]): {
  readonly projects: GitHubProjects;
  readonly sent: Sent[];
} {
  const sent: Sent[] = [];
  const queue: Outcome<unknown>[] = [...answers];
  const graphql: Graphql = (_host, query, variables) => {
    sent.push({ query, variables });
    return Promise.resolve(queue.shift() ?? { ok: false, error: 'No answer left.' });
  };
  return { projects: new GitHubProjects(graphql), sent };
}

/**
 * Builds a successful answer.
 * @param data The answer's data.
 * @returns Returns the outcome.
 */
function data(value: unknown): Outcome<unknown> {
  return { ok: true, result: value };
}

describe('GitHubProjects (#1681)', () => {
  it('list_isTheRepositorysProjectsThenItsOwners_eachOnce_withoutClosedOnes', async () => {
    const { projects } = setup([
      data({
        repository: {
          projectsV2: { nodes: [RAW_PROJECT] },
          owner: {
            projectsV2: {
              nodes: [
                RAW_PROJECT,
                { ...RAW_PROJECT, id: 'PVT_2', number: 4, title: 'Roadmap' },
                { ...RAW_PROJECT, id: 'PVT_3', number: 5, closed: true },
              ],
            },
          },
        },
      }),
    ]);

    const listed: Outcome<readonly HostedProject[]> = await projects.list(REPOSITORY);

    expect(listed).toEqual({
      ok: true,
      result: [
        {
          id: 'PVT_1',
          owner: 'octo',
          number: 3,
          title: 'App board',
          url: 'https://github.com/orgs/octo/projects/3',
          closed: false,
        },
        {
          id: 'PVT_2',
          owner: 'octo',
          number: 4,
          title: 'Roadmap',
          url: 'https://github.com/orgs/octo/projects/3',
          closed: false,
        },
      ],
    });
  });

  it('read_isTheFieldsAndItems_withTheStatusFieldNamed_andOnlyThisRepositorysIssues', async () => {
    const { projects, sent } = setup([
      data({
        repositoryOwner: {
          projectV2: {
            ...RAW_PROJECT,
            fields: {
              nodes: [
                { id: 'F_title', name: 'Title', dataType: 'TITLE' },
                {
                  id: 'F_status',
                  name: 'Status',
                  dataType: 'SINGLE_SELECT',
                  options: [
                    { id: 'O_open', name: 'Open' },
                    { id: 'O_done', name: 'Merged' },
                  ],
                },
                { id: 'F_agent', name: 'Agent', dataType: 'TEXT' },
              ],
            },
            items: {
              pageInfo: { hasNextPage: true, endCursor: 'C1' },
              nodes: [
                {
                  id: 'I_1',
                  content: { number: 12, repository: { nameWithOwner: 'Octo/App' } },
                  fieldValues: {
                    nodes: [
                      { name: 'Open', field: { name: 'Status' } },
                      { text: 'Agent 2', field: { name: 'Agent' } },
                      {},
                    ],
                  },
                },
                {
                  id: 'I_2',
                  content: { number: 12, repository: { nameWithOwner: 'octo/other' } },
                  fieldValues: { nodes: [] },
                },
              ],
            },
          },
        },
      }),
      data({
        repositoryOwner: {
          projectV2: {
            ...RAW_PROJECT,
            fields: { nodes: [] },
            items: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ id: 'I_3', content: null, fieldValues: { nodes: [] } }],
            },
          },
        },
      }),
    ]);

    const read: Outcome<HostedProjectBoard> = await projects.read(REPOSITORY, {
      owner: 'octo',
      number: 3,
    });

    expect(sent.map((request: Sent) => request.variables['cursor'])).toEqual([null, 'C1']);
    expect(read.ok && read.result.statusField).toBe('F_status');
    expect(read.ok && read.result.fields.map((field: HostedProjectField) => field.kind)).toEqual([
      'other',
      'singleSelect',
      'text',
    ]);
    expect(read.ok && read.result.items).toEqual<HostedProjectItem[]>([
      { id: 'I_1', issue: 12, values: { Status: 'Open', Agent: 'Agent 2' } },
      { id: 'I_2', values: {} },
      { id: 'I_3', values: {} },
    ]);
  });

  it('read_aProjectTheUserCannotSee_isNotFound', async () => {
    const { projects } = setup([data({ repositoryOwner: { projectV2: null } })]);

    expect(await projects.read(REPOSITORY, { owner: 'octo', number: 9 })).toMatchObject({
      ok: false,
      code: 'not-found',
    });
  });

  it('create_linksTheProjectToTheRepository_andGivesItsStatusTheColumns', async () => {
    const { projects, sent } = setup([
      data({ repository: { id: 'R_1', owner: { id: 'O_1' } } }),
      data({ createProjectV2: { projectV2: { ...RAW_PROJECT, field: { id: 'F_status' } } } }),
      data({ updateProjectV2Field: {} }),
    ]);

    const created: Outcome<HostedProject> = await projects.create(REPOSITORY, 'App board', [
      'Open',
      'In Progress',
      'Open',
    ]);

    expect(created).toMatchObject({ ok: true, result: { number: 3, owner: 'octo' } });
    expect(sent[1].variables).toEqual({ owner: 'O_1', repository: 'R_1', title: 'App board' });
    expect(sent[2].variables).toEqual({
      field: 'F_status',
      options: [
        { name: 'Open', color: 'GRAY', description: '' },
        { name: 'In Progress', color: 'BLUE', description: '' },
      ],
    });
  });

  it('create_withNoTitle_isRefused_withoutAskingGitHub', async () => {
    const { projects, sent } = setup([]);

    expect(await projects.create(REPOSITORY, ' ', ['Open'])).toMatchObject({ code: 'refused' });
    expect(sent).toEqual([]);
  });

  it('addFields_addsOnlyThoseItLacks_inAnyCase', async () => {
    const fields: unknown = {
      node: { fields: { nodes: [{ id: 'F_agent', name: 'agent', dataType: 'TEXT' }] } },
    };
    const { projects, sent } = setup([data(fields), data({}), data(fields)]);

    await projects.addFields('github.com', 'PVT_1', ['Agent', 'Branch']);

    expect(sent.filter((request: Sent) => request.query.includes('createProjectV2Field'))).toEqual([
      expect.objectContaining({ variables: { project: 'PVT_1', name: 'Branch' } }),
    ]);
  });

  it('addItem_findsTheIssueThenAddsIt', async () => {
    const { projects, sent } = setup([
      data({ repository: { issue: { id: 'ISSUE_12' } } }),
      data({ addProjectV2ItemById: { item: { id: 'I_12' } } }),
    ]);

    expect(await projects.addItem(REPOSITORY, 'PVT_1', 12)).toEqual({
      ok: true,
      result: { id: 'I_12', issue: 12, values: {} },
    });
    expect(sent[1].variables).toEqual({ project: 'PVT_1', content: 'ISSUE_12' });
  });

  it('addItem_anIssueAlreadyOnTheProject_comesBackWithItsValues', async () => {
    const { projects } = setup([
      data({ repository: { issue: { id: 'ISSUE_12' } } }),
      data({
        addProjectV2ItemById: {
          item: {
            id: 'I_12',
            fieldValues: { nodes: [{ name: 'Review', field: { name: 'Status' } }] },
          },
        },
      }),
    ]);

    expect(await projects.addItem(REPOSITORY, 'PVT_1', 12)).toEqual({
      ok: true,
      result: { id: 'I_12', issue: 12, values: { Status: 'Review' } },
    });
  });

  /**
   * Builds one page of a project's items.
   * @param ids The items' identifiers.
   * @param more Whether another page follows.
   * @param repository The repository the items' issues are in.
   * @returns Returns the answer.
   */
  function page(
    ids: readonly string[],
    more: boolean,
    repository: Readonly<Record<string, unknown>> = { id: 'R_1', nameWithOwner: 'octo/old-name' },
  ): Outcome<unknown> {
    return data({
      repository: { id: 'R_1', isPrivate: true },
      repositoryOwner: {
        projectV2: {
          ...RAW_PROJECT,
          public: true,
          fields: { nodes: [] },
          items: {
            pageInfo: { hasNextPage: more, endCursor: more ? `C${ids[0]}` : null },
            nodes: ids.map((id: string, index: number) => ({
              id,
              content: { number: index + 1, repository },
              fieldValues: { nodes: [] },
            })),
          },
        },
      },
    });
  }

  it('read_matchesIssuesByTheRepositorysIdentifier_soARenamedOneIsStillItsOwn', async () => {
    const { projects } = setup([page(['I_1'], false)]);

    const read: Outcome<HostedProjectBoard> = await projects.read(REPOSITORY, {
      owner: 'octo',
      number: 3,
    });

    expect(read.ok && read.result.items).toEqual([{ id: 'I_1', issue: 1, values: {} }]);
    expect(read.ok && read.result.repositoryPrivate).toBe(true);
    expect(read.ok && read.result.project.public).toBe(true);
    expect(read.ok && read.result.complete).toBeUndefined();
  });

  it('read_anotherRepositorysIssueOfTheSameName_isNotOurs', async () => {
    const { projects } = setup([page(['I_1'], false, { id: 'R_2', nameWithOwner: 'octo/app' })]);

    const read: Outcome<HostedProjectBoard> = await projects.read(REPOSITORY, {
      owner: 'octo',
      number: 3,
    });

    expect(read.ok && read.result.items).toEqual([{ id: 'I_1', values: {} }]);
  });

  it('read_pastAThousandItems_readsOn_andSaysWhenItStoppedShort', async () => {
    const pages: Outcome<unknown>[] = Array.from({ length: 50 }, (_: unknown, index: number) =>
      page([`I_${index}`], true),
    );
    const { projects, sent } = setup(pages);

    const read: Outcome<HostedProjectBoard> = await projects.read(REPOSITORY, {
      owner: 'octo',
      number: 3,
    });

    expect(sent).toHaveLength(50);
    expect(read.ok && read.result.items).toHaveLength(50);
    expect(read.ok && read.result.complete).toBe(false);
  });

  it('setFields_sendsEveryChangeInOneRequest_valuesAsVariables', async () => {
    const { projects, sent } = setup([data({})]);

    await projects.setFields('github.com', 'PVT_1', 'I_12', [
      { field: 'F_status', option: 'O_open' },
      { field: 'F_note', text: '"} mutation { deleteEverything' },
      { field: 'F_agent', text: null },
    ]);

    expect(sent).toHaveLength(1);
    expect(sent[0].query).toContain('v0: updateProjectV2ItemFieldValue');
    expect(sent[0].query).toContain('c2: clearProjectV2ItemFieldValue');
    expect(sent[0].query).not.toContain('deleteEverything');
    expect(sent[0].variables).toEqual({
      project: 'PVT_1',
      item: 'I_12',
      f0: 'F_status',
      v0: { singleSelectOptionId: 'O_open' },
      f1: 'F_note',
      v1: { text: '"} mutation { deleteEverything' },
      f2: 'F_agent',
    });
  });

  it('setFields_anIdentifierThatIsNotOne_isRefused_withoutAskingGitHub', async () => {
    const { projects, sent } = setup([]);

    expect(
      await projects.setFields('github.com', 'PVT_1', 'I_12) { x }', [{ field: 'F', text: 'x' }]),
    ).toMatchObject({ code: 'refused' });
    expect(sent).toEqual([]);
  });

  it('aSignInWithoutTheProjectPermission_isToldHowToGiveIt', async () => {
    const { projects } = setup([
      {
        ok: false,
        error: 'Your token has not been granted the required scopes.',
        code: 'forbidden',
      },
    ]);

    const listed: Outcome<readonly HostedProject[]> = await projects.list(REPOSITORY);

    expect(listed).toMatchObject({ ok: false, code: 'forbidden' });
    expect(listed.ok ? '' : listed.error).toContain('gh auth refresh -s project');
  });
});
