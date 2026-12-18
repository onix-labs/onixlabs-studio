import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardProjectStatus } from '@shared/api/agent-board-channels';
import type { BoardConfigRead } from '@shared/api/board-config';
import type {
  HostedIssue,
  HostedProjectBoard,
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
import type { ProjectSyncMemory } from '@shared/api/board-project';
import type { BoardProjectConsent, BoardProjectConsentSource } from './board-project-consents';
import type { BoardProjectMemorySource } from './board-project-memories';
import {
  BoardProjectSync,
  PROJECT_BACKOFF_MS,
  PROJECT_POLL_MS,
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
   * Gets or sets whether the project is public.
   */
  public isPublic: boolean = false;

  /**
   * Gets or sets whether the repository is private.
   */
  public repositoryPrivate: boolean | undefined = false;

  /**
   * Gets or sets how many more requests are answered as too fast, and when to try again.
   */
  public slowDown: { count: number; retryAt?: string } = { count: 0 };

  /**
   * Gets or sets the items the project holds beyond those read, so a read sees only part of it.
   */
  public hidden: HostedProjectItem[] = [];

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
    if (this.slowDown.count > 0) {
      this.slowDown.count -= 1;
      return {
        id: 1,
        ok: false,
        error: 'Too fast.',
        code: 'rate-limited',
        ...(this.slowDown.retryAt === undefined ? {} : { retryAt: this.slowDown.retryAt }),
      };
    }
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
            public: this.isPublic,
          },
          ...(this.repositoryPrivate === undefined
            ? {}
            : { repositoryPrivate: this.repositoryPrivate }),
          ...(this.hidden.length > 0 ? { complete: false } : {}),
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
        // GitHub answers an issue already on the project with its item, as it is.
        const existing: HostedProjectItem | undefined = [...this.items, ...this.hidden].find(
          (item: HostedProjectItem): boolean => item.issue === params['issue'],
        );
        if (existing !== undefined) {
          return ok({ ...existing, values: { ...existing.values } });
        }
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

/**
 * Stands in for what this computer's user accepted: nothing, until told.
 */
class FakeConsents implements BoardProjectConsentSource {
  /**
   * Holds what was accepted, by root and repository.
   */
  public readonly accepted: Map<string, BoardProjectConsent> = new Map<
    string,
    BoardProjectConsent
  >();

  /**
   * Reads what was accepted.
   * @param root The root.
   * @param repository The repository's key.
   * @returns Returns it.
   */
  public get(root: string, repository: string): Promise<BoardProjectConsent | undefined> {
    return Promise.resolve(this.accepted.get(`${root} ${repository}`));
  }

  /**
   * Accepts a project.
   * @param root The root.
   * @param repository The repository's key.
   * @param consent What is accepted.
   * @returns Returns a promise that settles at once.
   */
  public accept(root: string, repository: string, consent: BoardProjectConsent): Promise<void> {
    this.accepted.set(`${root} ${repository}`, consent);
    return Promise.resolve();
  }

  /**
   * Forgets a project.
   * @param root The root.
   * @param repository The repository's key.
   * @returns Returns a promise that settles at once.
   */
  public forget(root: string, repository: string): Promise<void> {
    this.accepted.delete(`${root} ${repository}`);
    return Promise.resolve();
  }
}

/**
 * Stands in for the sync memory kept in Studio's data folder: shared by the syncs given it, as one
 * computer's Studio before and after a restart.
 */
class FakeMemories implements BoardProjectMemorySource {
  /**
   * Holds each project's memory, by key.
   */
  public readonly kept: Map<string, ProjectSyncMemory> = new Map<string, ProjectSyncMemory>();

  /**
   * Reads a project's memory.
   * @param key The key.
   * @returns Returns it, empty for none.
   */
  public load(key: string): Promise<ProjectSyncMemory> {
    return Promise.resolve(this.kept.get(key) ?? new Map());
  }

  /**
   * Keeps a project's memory.
   * @param key The key.
   * @param memory The memory.
   * @returns Returns a promise that settles at once.
   */
  public save(key: string, memory: ProjectSyncMemory): Promise<void> {
    this.kept.set(key, memory);
    return Promise.resolve();
  }
}

describe('BoardProjectSync (#1681)', () => {
  let folder: string;
  let store: AgentBoardStore;
  let github: FakeProject;
  let settings: BoardConfigRead;
  let trusted: boolean;
  let clock: number;
  let consents: FakeConsents;
  let memories: FakeMemories;
  let repository: HostedRepositoryRef | null;
  let sync: BoardProjectSync;

  /**
   * Builds a sync over a store, as one computer's Studio.
   * @param boards Its store of boards.
   * @param accepted Its user's accepted projects.
   * @param remembered What its syncs remember.
   * @param request How it reaches the host.
   * @returns Returns the sync.
   */
  function studio(
    boards: AgentBoardStore,
    accepted: FakeConsents,
    remembered: FakeMemories = new FakeMemories(),
    request: ProjectRequest = github.request,
  ): BoardProjectSync {
    return new BoardProjectSync({
      request,
      boards: (): AgentBoardStore => boards,
      readSettings: (): Promise<BoardConfigRead> => Promise.resolve(settings),
      resolveRepository: (): Promise<HostedRepositoryRef | null> => Promise.resolve(repository),
      trusted: (): boolean => trusted,
      consents: accepted,
      memories: remembered,
      now: (): number => clock,
      every: (): (() => void) => (): void => undefined,
      after: (): (() => void) => (): void => undefined,
    });
  }

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'board-project-'));
    store = new AgentBoardStore(join(folder, 'agent-boards.json'), (): number => 1_000);
    github = new FakeProject();
    settings = { config: { project: { owner: 'octo', number: 3 } } };
    trusted = true;
    clock = 5_000;
    consents = new FakeConsents();
    memories = new FakeMemories();
    repository = REPOSITORY;
    await consents.accept(ROOT, KEY, { owner: 'octo', number: 3, publicAllowed: false });
    sync = studio(store, consents, memories);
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
    sync.follow(ROOT);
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

  it('rule2_aCardReleasedBeforeItIsMoved_isLeftWhereItWasPut_andLosesWhatThisStudioWrote', async () => {
    await store.update(KEY, 2, { worker: 'Agent 2' });
    await follow();

    await store.release(KEY, 2);
    await sync.sync(ROOT);
    github.move(2, 'Closed');
    await sync.sync(ROOT);

    expect(github.columnOf(2)).toBe('Closed');
    expect(github.valueOf(2, 'Agent')).toBeUndefined();
  });

  it('sync_aLinkToAnotherAccountsProject_isRefused_withoutAskingTheHost', async () => {
    settings = { config: { project: { owner: 'mallory', number: 1 } } };

    const status: BoardProjectStatus = await follow();

    expect(status.state).toBe('problem');
    expect(status.problem).toContain('only a project of octo');
    expect(github.asked).toEqual([]);
  });

  describe('consent and trust', () => {
    it('sync_aCommittedLinkNobodyHereAccepted_awaitsTheUser_andAsksTheHostNothing', async () => {
      await consents.forget(ROOT, KEY);

      const status: BoardProjectStatus = await follow();

      expect(status).toMatchObject({
        state: 'awaiting',
        awaiting: { owner: 'octo', number: 3, public: false },
      });
      expect(github.asked).toEqual([]);
    });

    it('sync_aLinkChangedToAnotherProject_awaitsTheUserAgain', async () => {
      settings = { config: { project: { owner: 'octo', number: 4 } } };

      expect((await follow()).state).toBe('awaiting');
      expect(github.asked).toEqual([]);
    });

    it('accept_startsTheSync', async () => {
      await consents.forget(ROOT, KEY);
      await follow();

      const status: BoardProjectStatus | string = await sync.accept(ROOT, {
        owner: 'octo',
        number: 3,
        public: false,
      });

      expect(status).toMatchObject({ state: 'synced' });
      expect(github.columnOf(1)).toBe('Open');
    });

    it('sync_anUntrustedFolder_asksTheHostNothing', async () => {
      trusted = false;

      const status: BoardProjectStatus = await follow();

      expect(status.state).toBe('problem');
      expect(status.problem).toContain('not trusted');
      expect(github.asked).toEqual([]);
    });

    it('sync_aPrivateRepositoryOnAPublicProject_awaitsTheUser_andWritesNothing', async () => {
      github.repositoryPrivate = true;
      github.isPublic = true;

      const status: BoardProjectStatus = await follow();

      expect(status).toMatchObject({ state: 'awaiting', awaiting: { public: true } });
      expect(github.asked.filter((op: HostingOp): boolean => op !== 'readProject')).toEqual([]);
    });

    it('accept_ofAPublicProject_saysSo_andThenSyncs', async () => {
      github.repositoryPrivate = true;
      github.isPublic = true;
      await follow();

      await sync.accept(ROOT, { owner: 'octo', number: 3, public: true });

      expect(consents.accepted.get(`${ROOT} ${KEY}`)?.publicAllowed).toBe(true);
      expect(github.columnOf(1)).toBe('Open');
    });

    it('sync_aPublicRepositoryOnAPublicProject_needsNoMoreSayingSo', async () => {
      github.isPublic = true;

      expect((await follow()).state).toBe('synced');
    });
  });

  describe('two Studios on one project', () => {
    it('sync_neitherUndoesTheOther_overManyPolls', async () => {
      const otherFolder: string = await mkdtemp(join(tmpdir(), 'board-project-b-'));
      const otherStore: AgentBoardStore = new AgentBoardStore(
        join(otherFolder, 'agent-boards.json'),
        (): number => 1_000,
      );
      const otherConsents: FakeConsents = new FakeConsents();
      await otherConsents.accept(ROOT, KEY, { owner: 'octo', number: 3, publicAllowed: false });
      const other: BoardProjectSync = studio(otherStore, otherConsents);
      // Machine A's agent works #2; machine B's works #1.
      await store.update(KEY, 2, { worker: 'Agent A', stage: 'testing', note: 'A testing' });
      await otherStore.update(KEY, 1, { worker: 'Agent B', note: 'B writing' });

      await follow();
      other.follow(ROOT);
      for (let poll: number = 0; poll < 3; poll++) {
        await sync.sync(ROOT);
        await other.sync(ROOT);
      }
      const writes: number = github.count('setProjectItemFields');
      await sync.sync(ROOT);
      await other.sync(ROOT);

      expect(github.columnOf(2)).toBe('Testing');
      expect(github.valueOf(2, 'Agent')).toBe('Agent A');
      expect(github.columnOf(1)).toBe('In Progress');
      expect(github.valueOf(1, 'Note')).toBe('B writing');
      // Settled: once each has put its own cards right, a poll writes nothing.
      expect(github.count('setProjectItemFields')).toBe(writes);
      await otherStore.flush();
      await rm(otherFolder, { recursive: true, force: true });
    });
  });

  describe('a project read only in part', () => {
    it('sync_addsNothing_whenSomeCardsWereNotRead', async () => {
      github.hidden = [{ id: 'item:1', issue: 1, values: { Status: 'Review' } }];

      await follow();

      expect(github.count('addProjectItem')).toBe(0);
    });

    it('sync_anIssueAlreadyOnTheProject_keepsItsColumnWhenAdded', async () => {
      github.items.push({ id: 'item:1', issue: 1, values: { Status: 'Review' } });
      github.issues = [issue(1), issue(2)];
      // The read misses #1's item, as when its repository was renamed: adding it finds it.
      github.hidden = [];
      const read: ProjectRequest = github.request;
      const missing: ProjectRequest = <Op extends HostingOp>(
        op: Op,
        params: HostingParams<Op>,
      ): Promise<HostingResponse<Op>> =>
        read(op, params).then((response: HostingResponse<Op>): HostingResponse<Op> => {
          if (op === 'readProject' && response.ok) {
            const board: HostedProjectBoard = response.result as HostedProjectBoard;
            return {
              ...response,
              result: {
                ...board,
                items: board.items.filter((item: HostedProjectItem): boolean => item.issue !== 1),
              },
            };
          }
          return response;
        });
      sync = studio(store, consents, memories, missing);

      await follow();

      expect(github.columnOf(1)).toBe('Review');
      expect(
        github.items.filter((item: HostedProjectItem): boolean => item.issue === 1),
      ).toHaveLength(1);
    });
  });

  describe('slowing down', () => {
    it('sync_toldToSlowDown_sendsNothingUntilTheTimeGiven_thenCarriesOn', async () => {
      github.slowDown = { count: 1, retryAt: new Date(65_000).toISOString() };

      const paused: BoardProjectStatus = await follow();
      const asked: number = github.asked.length;
      clock = 30_000;
      await sync.sync(ROOT);

      expect(paused.problem).toContain('slow down');
      expect(github.asked.length).toBe(asked);

      clock = 70_000;
      expect((await sync.sync(ROOT)).state).toBe('synced');
    });

    it('sync_toldToSlowDownWithoutATime_waitsItsOwnWhile', async () => {
      github.slowDown = { count: 1 };

      await follow();
      const asked: number = github.asked.length;
      clock = 5_000 + PROJECT_BACKOFF_MS - 1;
      await sync.sync(ROOT);

      expect(github.asked.length).toBe(asked);
    });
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

  it('sync_askedForWhileOneRuns_runsOnceMoreAfter_seeingTheChange', async () => {
    sync.follow(ROOT);
    const first: Promise<BoardProjectStatus> = sync.sync(ROOT);
    await store.update(KEY, 2, { worker: 'Agent 2' });
    const second: Promise<BoardProjectStatus> = sync.sync(ROOT);
    const third: Promise<BoardProjectStatus> = sync.sync(ROOT);

    await Promise.all([first, second, third]);

    expect(second).toBe(third);
    expect(github.columnOf(2)).toBe('In Progress');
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
    sync.follow(ROOT);
    sync.follow(ROOT);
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

  describe('after a restart', () => {
    it('sync_workThatFinishedWhileStudioWasClosed_stillReachesItsLastColumn_andLosesItsAgent', async () => {
      await store.update(KEY, 2, { worker: 'Agent 2', note: 'Writing it' });
      await follow();
      sync.forget(ROOT);
      // Closed while Studio was down; the agent's words stay in its board until it is let go.
      github.issues = [issue(1), { ...issue(2), state: 'closed' }];

      const restarted: BoardProjectSync = studio(store, consents, memories);
      restarted.follow(ROOT);
      await restarted.sync(ROOT);

      expect(github.columnOf(2)).toBe('Closed');
      expect(github.valueOf(2, 'Agent')).toBeUndefined();
      expect(github.valueOf(2, 'Note')).toBeUndefined();
    });

    it('sync_aFieldTheAgentClearedWhileStudioWasClosed_isCleared', async () => {
      await store.update(KEY, 2, { worker: 'Agent 2', needsYou: 'A key' });
      await follow();
      sync.forget(ROOT);
      await store.update(KEY, 2, { needsYou: null });

      const restarted: BoardProjectSync = studio(store, consents, memories);
      restarted.follow(ROOT);
      await restarted.sync(ROOT);

      expect(github.valueOf(2, 'Needs you')).toBeUndefined();
    });
  });

  describe('two Studios with agents on the same issue', () => {
    it('sync_theSecondLeavesTheCardAlone_andSaysWhy_ratherThanFightingEveryMinute', async () => {
      const otherFolder: string = await mkdtemp(join(tmpdir(), 'board-project-c-'));
      const otherStore: AgentBoardStore = new AgentBoardStore(
        join(otherFolder, 'agent-boards.json'),
        (): number => 1_000,
      );
      const otherConsents: FakeConsents = new FakeConsents();
      await otherConsents.accept(ROOT, KEY, { owner: 'octo', number: 3, publicAllowed: false });
      const other: BoardProjectSync = studio(otherStore, otherConsents);
      await store.update(KEY, 2, { worker: 'Agent A', stage: 'testing', note: 'A testing' });
      await otherStore.update(KEY, 2, { worker: 'Agent B', note: 'B writing' }, 'Spike 2');

      await follow();
      other.follow(ROOT);
      await other.sync(ROOT);
      for (let poll: number = 0; poll < 2; poll++) {
        await sync.sync(ROOT);
        await other.sync(ROOT);
      }
      const writes: number = github.count('setProjectItemFields');
      await sync.sync(ROOT);
      const otherStatus: BoardProjectStatus = await other.sync(ROOT);

      expect(github.columnOf(2)).toBe('Testing');
      expect(github.valueOf(2, 'Agent')).toBe('Agent A');
      expect(otherStatus.problem).toBe(
        'Another Studio is working #2 too, so this one leaves its card on GitHub alone.',
      );
      expect(github.count('setProjectItemFields')).toBe(writes);
      await otherStore.flush();
      await rm(otherFolder, { recursive: true, force: true });
    });
  });

  describe('the GraphQL budget', () => {
    it('sync_ofAFiveThousandItemProject_readsAtMostThreeHundredAndSixtyPagesAnHour', async () => {
      for (let index: number = 0; index < 5_000; index++) {
        github.items.push({ id: `other:${index}`, values: {} });
      }
      await follow();
      const reads: number = github.count('readProject');

      for (let minute: number = 1; minute <= 60; minute++) {
        clock += PROJECT_POLL_MS;
        await sync.syncWhenDue(ROOT);
      }
      const pages: number = (github.count('readProject') - reads) * 50;

      expect(pages).toBeGreaterThan(0);
      expect(pages).toBeLessThanOrEqual(360);
    });

    it('sync_ofASmallProject_readsOnceAMinute_onThePoll', async () => {
      await follow();
      const reads: number = github.count('readProject');

      for (let minute: number = 1; minute <= 60; minute++) {
        clock += PROJECT_POLL_MS;
        await sync.syncWhenDue(ROOT);
      }

      expect(github.count('readProject') - reads).toBe(60);
    });
  });

  describe('the repository', () => {
    it('sync_isWorkedOutAfreshEachTime_soAChangedRemoteIsSeen', async () => {
      await follow();

      repository = { host: 'github.com', owner: 'someone-else', name: 'app' };
      const status: BoardProjectStatus = await sync.sync(ROOT);

      expect(status.problem).toContain('only a project of someone-else');
    });

    it('sync_aRepositoryThatDoesNotSayItIsPublic_isTakenForPrivate', async () => {
      github.repositoryPrivate = undefined;
      github.isPublic = true;

      expect((await follow()).awaiting?.public).toBe(true);
    });
  });

  it('accept_ofAProjectOtherThanTheOneShown_isRefused', async () => {
    await consents.forget(ROOT, KEY);
    await follow();

    const refused: BoardProjectStatus | string = await sync.accept(ROOT, {
      owner: 'octo',
      number: 4,
      public: false,
    });
    const notShownPublic: BoardProjectStatus | string = await sync.accept(ROOT, {
      owner: 'octo',
      number: 3,
      public: true,
    });

    expect(refused).toBe('The project linked here changed. Look at it again before using it.');
    expect(typeof notShownPublic).toBe('string');
    expect(consents.accepted.size).toBe(0);
  });
});
