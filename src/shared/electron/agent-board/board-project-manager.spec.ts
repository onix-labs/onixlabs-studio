import type { BoardProjectResult, BoardProjectStatus } from '@shared/api/agent-board-channels';
import type { BoardConfigRead, BoardProjectConfig } from '@shared/api/board-config';
import type {
  HostedProject,
  HostedRepositoryRef,
  HostingOp,
  HostingParams,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { WorkspaceContext } from '../workspace-context';
import { BoardProjectManager } from './board-project-manager';
import type { BoardProjectConsent, BoardProjectConsentSource } from './board-project-consents';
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
 * Its repository, as its remotes name it.
 */
const REPOSITORY: HostedRepositoryRef = { host: 'github.com', owner: 'octo', name: 'app' };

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
  let consented: Map<string, BoardProjectConsent>;
  let repository: HostedRepositoryRef | null;
  let synced: number;
  let accepted: unknown[];
  let trusted: boolean;
  let manager: BoardProjectManager;

  beforeEach(() => {
    asked = [];
    answers = {};
    written = [];
    consented = new Map<string, BoardProjectConsent>();
    repository = REPOSITORY;
    synced = 0;
    accepted = [];
    trusted = true;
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
      accept: (_root: string, shown: unknown): Promise<BoardProjectStatus> => {
        accepted.push(shown);
        return Promise.resolve({ state: 'synced' });
      },
    };
    const consents: BoardProjectConsentSource = {
      get: (root: string, key: string) => Promise.resolve(consented.get(`${root} ${key}`)),
      accept: (root: string, key: string, consent: BoardProjectConsent) =>
        Promise.resolve(void consented.set(`${root} ${key}`, consent)),
      forget: (root: string, key: string) =>
        Promise.resolve(void consented.delete(`${root} ${key}`)),
    };
    manager = new BoardProjectManager({
      sync: sync as BoardProjectSync,
      workspace,
      request,
      readSettings: (): Promise<BoardConfigRead> =>
        Promise.resolve({
          config: { columns: [{ name: 'All', stages: ['open', 'in-progress'] }] },
        }),
      resolveRepository: (): Promise<HostedRepositoryRef | null> => Promise.resolve(repository),
      trusted: (): boolean => trusted,
      consents,
      writeProject: (_root: string, linked: BoardProjectConfig | null): Promise<string | null> => {
        written.push(linked);
        return Promise.resolve(null);
      },
    });
  });

  it('list_isTheRepositoryOwnersProjectsOnly_forTheRepositoryItsRemotesName', async () => {
    answers.listProjects = {
      id: 1,
      ok: true,
      result: [project('octo', 3), project('mallory', 4)],
    };

    expect(await manager.list(ROOT)).toEqual({
      ok: true,
      value: [{ owner: 'octo', number: 3, title: 'Board 3' }],
    });
    expect(asked[0].params).toEqual({ repository: REPOSITORY });
  });

  it('list_forAWorkspaceThatIsNotOpen_asksTheHostNothing', async () => {
    expect((await manager.list('/elsewhere')).ok).toBe(false);
    expect(asked).toEqual([]);
  });

  it('list_forAFolderInNoRepository_asksTheHostNothing', async () => {
    repository = null;

    expect((await manager.list(ROOT)).ok).toBe(false);
    expect(asked).toEqual([]);
  });

  it('link_aProjectItCanRead_writesTheLink_acceptsItHere_andSyncs', async () => {
    answers.readProject = { id: 1, ok: true, result: {} as never };

    const linked: BoardProjectResult<BoardProjectStatus> = await manager.link(ROOT, {
      owner: 'octo',
      number: 3,
    });

    expect(linked).toEqual({ ok: true, value: { state: 'synced', title: 'Board 3' } });
    expect(written).toEqual([{ owner: 'octo', number: 3 }]);
    expect(consented.get(`${ROOT} github.com/octo/app`)).toEqual({
      owner: 'octo',
      number: 3,
      publicAllowed: false,
    });
    expect(synced).toBe(1);
  });

  it('link_aProjectItCannotRead_writesNothing_andSaysWhy', async () => {
    answers.readProject = { id: 1, ok: false, error: 'Studio needs the project permission.' };

    expect(await manager.link(ROOT, { owner: 'octo', number: 3 })).toEqual({
      ok: false,
      error: 'Studio needs the project permission.',
    });
    expect(written).toEqual([]);
    expect(consented.size).toBe(0);
  });

  it('link_anotherAccountsProject_isRefused_withoutAskingTheHost', async () => {
    const linked: BoardProjectResult<BoardProjectStatus> = await manager.link(ROOT, {
      owner: 'mallory',
      number: 3,
    });

    expect(linked.ok).toBe(false);
    expect(asked).toEqual([]);
    expect(written).toEqual([]);
  });

  it('link_null_unlinks_andForgetsWhatWasAcceptedHere', async () => {
    consented.set(`${ROOT} github.com/octo/app`, { owner: 'octo', number: 3, publicAllowed: true });

    await manager.link(ROOT, null);

    expect(written).toEqual([null]);
    expect(consented.size).toBe(0);
  });

  it('create_makesAProjectWithTheBoardsColumns_thenLinksAndAcceptsIt', async () => {
    answers.createProject = { id: 1, ok: true, result: project('octo', 7) };

    const created: BoardProjectResult<BoardProjectStatus> = await manager.create(ROOT);

    expect(created.ok).toBe(true);
    expect(asked[0]).toEqual({
      op: 'createProject',
      params: {
        repository: REPOSITORY,
        title: 'app agent board',
        statuses: ['All', 'Testing', 'Done', 'Pull Request', 'Review', 'Merged', 'Closed'],
      },
    });
    expect(written).toEqual([{ owner: 'octo', number: 7 }]);
    expect(consented.get(`${ROOT} github.com/octo/app`)?.number).toBe(7);
  });

  it('accept_passesWhatTheUserWasShownToTheSync_forAnOpenWorkspaceOnly', async () => {
    const shown: unknown = { owner: 'octo', number: 3, public: true };

    expect((await manager.accept('/elsewhere', shown)).ok).toBe(false);
    expect((await manager.accept(ROOT, { owner: 'octo', number: 3 })).ok).toBe(false);
    expect((await manager.accept(ROOT, shown)).ok).toBe(true);
    expect(accepted).toEqual([shown]);
  });

  it('anUntrustedFolder_isNotLookedInto_norAskedAbout', async () => {
    trusted = false;
    let resolved: number = 0;
    const looked: BoardProjectManager = new BoardProjectManager({
      ...(manager as unknown as { options: object }).options,
      resolveRepository: (): Promise<HostedRepositoryRef | null> => {
        resolved += 1;
        return Promise.resolve(REPOSITORY);
      },
    } as never);

    expect((await looked.list(ROOT)).ok).toBe(false);
    expect((await looked.create(ROOT)).ok).toBe(false);
    expect(resolved).toBe(0);
    expect(asked).toEqual([]);
  });
});
