import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardProjectStatus } from '@shared/api/agent-board-channels';
import type { BoardConfigRead } from '@shared/api/board-config';
import type {
  HostedIssue,
  HostedProjectField,
  HostedProjectFieldValue,
  HostedProjectItem,
  HostedPullRequest,
  HostedRepositoryRef,
  HostingOp,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { AgentBoardStore } from './agent-board-store';
import {
  BoardProjectSync,
  PROJECT_WRITES_PER_SYNC,
  type ProjectRequest,
} from './board-project-sync';

/**
 * The repository the board is of.
 */
const REPOSITORY: HostedRepositoryRef = { host: 'github.com', owner: 'octo', name: 'app' };

/**
 * The board's key in the store.
 */
const KEY: string = 'github.com/octo/app';

/**
 * The workspace's root.
 */
const ROOT: string = '/work/app';

/**
 * Builds an open issue.
 * @param number Its number.
 * @returns Returns the issue.
 */
function issue(number: number): HostedIssue {
  return {
    number,
    title: `Issue ${number}`,
    author: 'a',
    url: `https://github.com/octo/app/issues/${number}`,
    labels: [],
    assignees: [],
    state: 'open',
    body: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    commentCount: 0,
  };
}

/**
 * A fake GitHub project, and the repository it is linked to, answering the hosting requests a sync
 * makes. What a person does on GitHub is done to {@link items} directly.
 */
class FakeProject {
  /**
   * Gets or sets the project's fields.
   */
  public fields: HostedProjectField[] = [
    {
      id: 'status',
      name: 'Status',
      kind: 'singleSelect',
      options: [
        'Open',
        'In Progress',
        'Testing',
        'Done',
        'Pull Request',
        'Review',
        'Merged',
        'Closed',
      ].map((name: string) => ({ id: name, name })),
    },
  ];

  /**
   * Gets the project's items.
   */
  public readonly items: HostedProjectItem[] = [];

  /**
   * Gets or sets the repository's open issues.
   */
  public issues: HostedIssue[] = [issue(1), issue(2)];

  /**
   * Gets or sets the repository's pull requests.
   */
  public pullRequests: HostedPullRequest[] = [];

  /**
   * Gets the requests made, by operation.
   */
  public readonly asked: HostingOp[] = [];

  /**
   * Gets or sets a failure to answer every write with.
   */
  public failWrites: string | null = null;

  /**
   * Answers one request.
   */
  public readonly request: ProjectRequest = <Op extends HostingOp>(
    op: Op,
    params: HostingParams<Op>,
  ): Promise<HostingResponse<Op>> => {
    this.asked.push(op);
    return Promise.resolve(
      this.answer(op, params as Record<string, unknown>) as HostingResponse<Op>,
    );
  };

  /**
   * Gets an item's column.
   * @param number The issue.
   * @returns Returns its column, or undefined when it has none or no item.
   */
  public columnOf(number: number): string | undefined {
    return this.itemOf(number)?.values['Status'];
  }

  /**
   * Gets an item's value of a field.
   * @param number The issue.
   * @param field The field's name.
   * @returns Returns the value.
   */
  public valueOf(number: number, field: string): string | undefined {
    return this.itemOf(number)?.values[field];
  }

  /**
   * Moves a card on GitHub, as a person would.
   * @param number The issue.
   * @param column The column.
   */
  public move(number: number, column: string): void {
    const item: HostedProjectItem | undefined = this.itemOf(number);
    if (item !== undefined) {
      (item.values as Record<string, string>)['Status'] = column;
    }
  }

  /**
   * Counts the requests made of an operation.
   * @param op The operation.
   * @returns Returns the count.
   */
  public count(op: HostingOp): number {
    return this.asked.filter((asked: HostingOp): boolean => asked === op).length;
  }

  /**
   * Finds an issue's item.
   * @param number The issue.
   * @returns Returns the item, or undefined when it has none.
   */
  private itemOf(number: number): HostedProjectItem | undefined {
    return this.items.find((item: HostedProjectItem): boolean => item.issue === number);
  }

  /**
   * Answers one request.
   * @param op The operation.
   * @param params Its parameters.
   * @returns Returns the answer.
   */
  private answer(op: HostingOp, params: Record<string, unknown>): HostingResponse {
    const ok: (result: unknown) => HostingResponse = (result: unknown): HostingResponse =>
      ({ id: 1, ok: true, result }) as HostingResponse;
    if (this.failWrites !== null && op !== 'readProject' && !op.startsWith('list')) {
      return { id: 1, ok: false, error: this.failWrites };
    }
    switch (op) {
      case 'readProject':
        return ok({
          project: {
            id: 'P',
            owner: 'octo',
            number: 3,
            title: 'App board',
            url: 'https://p',
            closed: false,
          },
          fields: this.fields,
          statusField: 'status',
          items: this.items.map((item: HostedProjectItem) => ({
            ...item,
            values: { ...item.values },
          })),
        });
      case 'listIssues':
        return ok(this.issues);
      case 'listPullRequests':
        return ok(this.pullRequests);
      case 'addProjectFields':
        for (const name of params['names'] as string[]) {
          this.fields.push({ id: `field:${name}`, name, kind: 'text' });
        }
        return ok(this.fields);
      case 'addProjectItem': {
        const added: HostedProjectItem = {
          id: `item:${String(params['issue'])}`,
          issue: params['issue'] as number,
          values: {},
        };
        this.items.push(added);
        return ok(added);
      }
      case 'setProjectItemFields': {
        const item: HostedProjectItem | undefined = this.items.find(
          (candidate: HostedProjectItem): boolean => candidate.id === params['item'],
        );
        const values: Record<string, string> = item?.values as Record<string, string>;
        for (const value of params['values'] as HostedProjectFieldValue[]) {
          const field: HostedProjectField | undefined = this.fields.find(
            (candidate: HostedProjectField): boolean => candidate.id === value.field,
          );
          if (field === undefined) {
            continue;
          }
          if ('option' in value) {
            values[field.name] =
              field.options?.find((option) => option.id === value.option)?.name ?? '';
          } else if (value.text === null) {
            delete values[field.name];
          } else {
            values[field.name] = value.text;
          }
        }
        return ok({});
      }
      default:
        return { id: 1, ok: false, error: `Not faked: ${op}` };
    }
  }
}

describe('BoardProjectSync (#1681)', () => {
  let folder: string;
  let store: AgentBoardStore;
  let github: FakeProject;
  let settings: BoardConfigRead;
  let sync: BoardProjectSync;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'board-project-'));
    store = new AgentBoardStore(join(folder, 'agent-boards.json'), (): number => 1_000);
    github = new FakeProject();
    settings = { config: { project: { owner: 'octo', number: 3 } } };
    sync = new BoardProjectSync({
      request: github.request,
      boards: (): AgentBoardStore => store,
      readSettings: (): Promise<BoardConfigRead> => Promise.resolve(settings),
      now: (): number => 5_000,
      every: (): (() => void) => (): void => undefined,
      after: (): (() => void) => (): void => undefined,
    });
  });

  afterEach(async () => {
    await store.flush();
    await rm(folder, { recursive: true, force: true });
  });

  /**
   * Follows the workspace, and waits for the sync that starts.
   * @returns Returns how it then stands.
   */
  async function follow(): Promise<BoardProjectStatus> {
    sync.follow(ROOT, REPOSITORY);
    return sync.sync(ROOT);
  }

  it('sync_aWorkspaceLinkingNoProject_asksTheHostNothing', async () => {
    settings = { config: {} };

    expect(await follow()).toEqual({ state: 'unlinked' });
    expect(github.asked).toEqual([]);
  });

  it('sync_first_addsTheFieldsAndACardPerIssue_inTheColumnsStudiosBoardHas', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2', branch: 'fix/2', note: 'Writing it' });

    const status: BoardProjectStatus = await follow();

    expect(status).toEqual({
      state: 'synced',
      title: 'App board',
      url: 'https://p',
      syncedAt: 5_000,
    });
    expect(github.fields.map((field: HostedProjectField): string => field.name)).toEqual([
      'Status',
      'Agent',
      'Branch',
      'Pull request',
      'Note',
      'Needs you',
    ]);
    expect(github.columnOf(1)).toBe('Open');
    expect(github.columnOf(2)).toBe('In Progress');
    expect(github.valueOf(2, 'Agent')).toBe('Agent 2');
    expect(github.valueOf(2, 'Branch')).toBe('fix/2');
    expect(github.valueOf(2, 'Note')).toBe('Writing it');
  });

  it('sync_anAgentMovingItsCard_movesItOnTheProject', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2' });
    await follow();

    await store.update(KEY, 2, { stage: 'testing', needsYou: 'Approve the run' });
    await sync.sync(ROOT);

    expect(github.columnOf(2)).toBe('Testing');
    expect(github.valueOf(2, 'Needs you')).toBe('Approve the run');
  });

  it('sync_aPullRequestOpenedForTheBranch_movesTheCardToPullRequest', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2', branch: 'fix/2' });
    await follow();

    github.pullRequests = [
      {
        number: 9,
        state: 'open',
        title: 'Fix',
        author: 'a',
        url: 'https://github.com/octo/app/pull/9',
        draft: false,
        headRef: 'fix/2',
        fetchRef: 'refs/pull/9/head',
        checks: 'none',
      },
    ];
    await sync.sync(ROOT);

    expect(github.columnOf(2)).toBe('Pull Request');
    expect(github.valueOf(2, 'Pull request')).toBe('https://github.com/octo/app/pull/9');
  });

  it('rule1_anUntrackedCardMovedOnGitHub_isLeftWhereItWasPut', async () => {
    await follow();

    github.move(1, 'Review');
    await sync.sync(ROOT);
    await sync.sync(ROOT);

    expect(github.columnOf(1)).toBe('Review');
  });

  it('rule2_aTrackedCardMovedOnGitHub_isMovedBack_withANoteSayingWhy', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2', note: 'Writing it' });
    await follow();

    github.move(2, 'Closed');
    await sync.sync(ROOT);

    expect(github.columnOf(2)).toBe('In Progress');
    expect(github.valueOf(2, 'Note')).toBe(
      "Moved back to In Progress: Agent 2 is working this. To stop an agent, tell it; moving its card doesn't.",
    );
  });

  it('rule2_theNote_givesWayToTheAgentsNextWords', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2', note: 'Writing it' });
    await follow();
    github.move(2, 'Closed');
    await sync.sync(ROOT);

    await store.update(KEY, 2, { note: 'Written' });
    await sync.sync(ROOT);

    expect(github.valueOf(2, 'Note')).toBe('Written');
  });

  it('rule2_aCardReleasedBeforeItIsMoved_isLeftWhereItWasPut', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2' });
    await follow();

    await store.release(KEY, 2);
    await sync.sync(ROOT);
    github.move(2, 'Closed');
    await sync.sync(ROOT);

    expect(github.columnOf(2)).toBe('Closed');
  });

  it('sync_aLinkToAnotherAccountsProject_isRefused_withoutWriting', async () => {
    settings = { config: { project: { owner: 'mallory', number: 1 } } };

    const status: BoardProjectStatus = await follow();

    expect(status.state).toBe('problem');
    expect(status.problem).toContain('only a project of octo');
    expect(github.asked).toEqual([]);
  });

  it('sync_aHostThatRefuses_saysWhy', async () => {
    github.failWrites = 'Studio needs the project permission on your GitHub sign-in.';

    const status: BoardProjectStatus = await follow();

    expect(status).toMatchObject({
      state: 'problem',
      problem: 'Studio needs the project permission on your GitHub sign-in.',
    });
  });

  it('sync_aChangeNotMade_isTriedAgain_ratherThanTakenForAMoveOnGitHub', async () => {
    await follow();
    github.failWrites = 'GitHub is down.';
    github.move(1, 'Testing');
    await store.update(KEY, 1, { worker: 'Agent 1' });
    await sync.sync(ROOT);

    github.failWrites = null;
    await sync.sync(ROOT);

    expect(github.columnOf(1)).toBe('In Progress');
  });

  it('sync_aLargeRepository_isSpreadOverSeveralSyncs', async () => {
    github.issues = Array.from(
      { length: 2 * PROJECT_WRITES_PER_SYNC + 10 },
      (_: unknown, index: number) => issue(index + 1),
    );

    // Following starts a sync, and the one asked for here follows it: two syncs.
    await follow();
    const afterTwo: number = github.items.length;
    for (let more: number = 0; more < 6; more++) {
      await sync.sync(ROOT);
    }

    expect(afterTwo).toBeLessThan(github.issues.length);
    expect(github.items.length).toBe(github.issues.length);
    expect(
      github.issues.every((open: HostedIssue): boolean => github.columnOf(open.number) === 'Open'),
    ).toBe(true);
  });

  it('follow_bySecondWindow_isOneSync_untilBothLeave', async () => {
    sync.follow(ROOT, REPOSITORY);
    sync.follow(ROOT, REPOSITORY);
    await sync.sync(ROOT);

    sync.unfollow(ROOT);
    expect(sync.statusOf(ROOT).state).toBe('synced');
    sync.unfollow(ROOT);
    expect(sync.statusOf(ROOT)).toEqual({ state: 'unlinked' });
  });

  it('onStatus_hearsHowTheSyncStands', async () => {
    const heard: BoardProjectStatus[] = [];
    sync.onStatus((_root: string, status: BoardProjectStatus): void => {
      heard.push(status);
    });

    await follow();

    expect(heard.at(-1)?.state).toBe('synced');
  });
});
