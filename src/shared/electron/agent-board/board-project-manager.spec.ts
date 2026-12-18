import type { BoardProjectResult, BoardProjectStatus } from '@shared/api/agent-board-channels';
import type { BoardConfigRead, BoardProjectConfig } from '@shared/api/board-config';
import type {
  HostedProject,
  HostingOp,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { WorkspaceContext } from '../workspace-context';
import { BoardProjectManager } from './board-project-manager';
import type { BoardProjectSync, ProjectRequest } from './board-project-sync';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: (): readonly unknown[] => [] },
}));

/**
 * The open workspace.
 */
const ROOT: string = '/work/app';

/**
 * Its repository.
 */
const REPOSITORY: Readonly<Record<string, string>> = {
  host: 'github.com',
  owner: 'octo',
  name: 'app',
};

/**
 * Builds a project the host lists.
 * @param owner Its owner.
 * @param number Its number.
 * @returns Returns the project.
 */
function project(owner: string, number: number): HostedProject {
  return { id: `P${number}`, owner, number, title: `Board ${number}`, url: 'u', closed: false };
}

describe('BoardProjectManager (#1681)', () => {
  let asked: { op: HostingOp; params: unknown }[];
  let answers: Partial<Record<HostingOp, HostingResponse>>;
  let written: (BoardProjectConfig | null)[];
  let synced: number;
  let manager: BoardProjectManager;

  beforeEach(() => {
    asked = [];
    answers = {};
    written = [];
    synced = 0;
    const workspace: WorkspaceContext = new WorkspaceContext();
    workspace.addRoot(ROOT);
    const request: ProjectRequest = <Op extends HostingOp>(
      op: Op,
      params: HostingParams<Op>,
    ): Promise<HostingResponse<Op>> => {
      asked.push({ op, params });
      return Promise.resolve(
        (answers[op] ?? { id: 1, ok: false, error: 'Not answered' }) as HostingResponse<Op>,
      );
    };
    const sync: Partial<BoardProjectSync> = {
      sync: (): Promise<BoardProjectStatus> => {
        synced += 1;
        return Promise.resolve({ state: 'synced', title: 'Board 3' });
      },
    };
    manager = new BoardProjectManager({
      sync: sync as BoardProjectSync,
      workspace,
      request,
      readSettings: (): Promise<BoardConfigRead> =>
        Promise.resolve({
          config: { columns: [{ name: 'All', stages: ['open', 'in-progress'] }] },
        }),
      writeProject: (_root: string, linked: BoardProjectConfig | null): Promise<string | null> => {
        written.push(linked);
        return Promise.resolve(null);
      },
    });
  });

  it('list_isTheRepositoryOwnersProjectsOnly', async () => {
    answers.listProjects = {
      id: 1,
      ok: true,
      result: [project('octo', 3), project('mallory', 4)],
    };

    expect(await manager.list(ROOT, REPOSITORY)).toEqual({
      ok: true,
      value: [{ owner: 'octo', number: 3, title: 'Board 3' }],
    });
  });

  it('list_forAWorkspaceThatIsNotOpen_asksTheHostNothing', async () => {
    expect((await manager.list('/elsewhere', REPOSITORY)).ok).toBe(false);
    expect(asked).toEqual([]);
  });

  it('list_forARepositoryWhoseNameCouldRedirectThePath_asksTheHostNothing', async () => {
    expect((await manager.list(ROOT, { ...REPOSITORY, name: '../other' })).ok).toBe(false);
    expect(asked).toEqual([]);
  });

  it('link_aProjectItCanRead_writesTheLink_andSyncs', async () => {
    answers.readProject = { id: 1, ok: true, result: {} as never };

    const linked: BoardProjectResult<BoardProjectStatus> = await manager.link(ROOT, REPOSITORY, {
      owner: 'octo',
      number: 3,
    });

    expect(linked).toEqual({ ok: true, value: { state: 'synced', title: 'Board 3' } });
    expect(written).toEqual([{ owner: 'octo', number: 3 }]);
    expect(synced).toBe(1);
  });

  it('link_aProjectItCannotRead_writesNothing_andSaysWhy', async () => {
    answers.readProject = { id: 1, ok: false, error: 'Studio needs the project permission.' };

    expect(await manager.link(ROOT, REPOSITORY, { owner: 'octo', number: 3 })).toEqual({
      ok: false,
      error: 'Studio needs the project permission.',
    });
    expect(written).toEqual([]);
  });

  it('link_anotherAccountsProject_isRefused_withoutAskingTheHost', async () => {
    const linked: BoardProjectResult<BoardProjectStatus> = await manager.link(ROOT, REPOSITORY, {
      owner: 'mallory',
      number: 3,
    });

    expect(linked.ok).toBe(false);
    expect(asked).toEqual([]);
    expect(written).toEqual([]);
  });

  it('link_null_unlinks', async () => {
    await manager.link(ROOT, REPOSITORY, null);

    expect(written).toEqual([null]);
  });

  it('create_makesAProjectWithTheBoardsColumns_thenLinksIt', async () => {
    answers.createProject = { id: 1, ok: true, result: project('octo', 7) };

    const created: BoardProjectResult<BoardProjectStatus> = await manager.create(ROOT, REPOSITORY);

    expect(created.ok).toBe(true);
    expect(asked[0]).toEqual({
      op: 'createProject',
      params: {
        repository: { host: 'github.com', owner: 'octo', name: 'app' },
        title: 'app agent board',
        statuses: ['All', 'Testing', 'Done', 'Pull Request', 'Review', 'Merged', 'Closed'],
      },
    });
    expect(written).toEqual([{ owner: 'octo', number: 7 }]);
  });
});
