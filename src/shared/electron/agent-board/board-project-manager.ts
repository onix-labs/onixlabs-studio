import { BrowserWindow, ipcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import {
  AgentBoardChannel,
  type BoardProjectChoice,
  type BoardProjectResult,
  type BoardProjectStatus,
  type BoardProjectStatusChange,
} from '@shared/api/agent-board-channels';
import type { BoardConfigRead, BoardProjectConfig } from '@shared/api/board-config';
import { projectStatusesOf } from '@shared/api/board-project';
import type {
  HostedProject,
  HostedRepositoryRef,
  HostingResponse,
} from '@shared/api/hosting-protocol';
import { asRepository } from '../hosting/hosting-manager';
import { logger } from '../logger';
import { WorkspaceContext } from '../workspace-context';
import type { BoardProjectSync, ProjectRequest } from './board-project-sync';

/**
 * Matches an account's login on the host, as `.studio/board.json` accepts one.
 */
const OWNER_LOGIN: RegExp = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

/**
 * Describes what the manager needs from its surroundings.
 */
export interface BoardProjectManagerOptions {
  /**
   * Gets the sync it serves the windows.
   */
  readonly sync: BoardProjectSync;

  /**
   * Gets the open workspaces, which every request is confined to.
   */
  readonly workspace: WorkspaceContext;

  /**
   * Sends hosting requests as the user.
   */
  readonly request: ProjectRequest;

  /**
   * Reads a workspace's board settings.
   */
  readonly readSettings: (root: string) => Promise<BoardConfigRead>;

  /**
   * Links a workspace's board to a project, or unlinks it, answering what kept it from being written.
   */
  readonly writeProject: (
    root: string,
    project: BoardProjectConfig | null,
  ) => Promise<string | null>;
}

/**
 * Serves the windows the sync between a workspace's agent work board and a project on the host (#1681):
 * following a workspace while a window shows it, listing the projects it could be linked to, linking or
 * unlinking one, and creating one with the board's columns. Every request is confined to an open
 * workspace, and every repository a window names is checked before a request is made for it.
 *
 * A project is linked only when it belongs to the account that owns the repository: the link is
 * committed with the repository, and Studio writes the repository's work to it on the user's behalf, so
 * a link someone else committed must not send that work to a project of theirs.
 */
export class BoardProjectManager {
  /**
   * Holds which windows follow which workspaces, as `window id`, then the root.
   */
  private readonly following: Set<string> = new Set<string>();

  /**
   * Initialises a new instance of the {@link BoardProjectManager} class.
   * @param options What the manager needs from its surroundings.
   */
  public constructor(private readonly options: BoardProjectManagerOptions) {}

  /**
   * Registers the IPC handlers, and tells every window when a sync changes how it stands.
   */
  public register(): void {
    ipcMain.handle(
      AgentBoardChannel.ProjectFollow,
      (event: IpcMainInvokeEvent, root: unknown, repository: unknown): BoardProjectStatus | null =>
        this.follow(event.sender, root, repository),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectUnfollow,
      (event: IpcMainInvokeEvent, root: unknown): void => this.unfollow(event.sender.id, root),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectList,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
        repository: unknown,
      ): Promise<BoardProjectResult<readonly BoardProjectChoice[]>> => this.list(root, repository),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectLink,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
        repository: unknown,
        project: unknown,
      ): Promise<BoardProjectResult<BoardProjectStatus>> => this.link(root, repository, project),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectCreate,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
        repository: unknown,
      ): Promise<BoardProjectResult<BoardProjectStatus>> => this.create(root, repository),
    );
    this.options.sync.onStatus((root: string, status: BoardProjectStatus): void => {
      const change: BoardProjectStatusChange = { root, status };
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(AgentBoardChannel.ProjectChanged, change);
        }
      }
    });
    this.options.workspace.onRootRemoved((root: string): void => this.options.sync.forget(root));
  }

  /**
   * Follows a workspace for a window, until it unfollows or closes.
   * @param sender The window.
   * @param root The workspace's root, untrusted.
   * @param repository Its repository, untrusted.
   * @returns Returns how its sync stands, or null when the request is refused.
   */
  public follow(
    sender: WebContents,
    root: unknown,
    repository: unknown,
  ): BoardProjectStatus | null {
    const target: Target | null = this.target(root, repository);
    if (target === null) {
      return null;
    }
    const key: string = `${sender.id}\u0000${target.root}`;
    if (this.following.has(key)) {
      return this.options.sync.statusOf(target.root);
    }
    this.following.add(key);
    sender.once('destroyed', (): void => this.unfollow(sender.id, target.root));
    return this.options.sync.follow(target.root, target.repository);
  }

  /**
   * Stops a window following a workspace.
   * @param windowId The window's identifier.
   * @param root The workspace's root, untrusted.
   */
  public unfollow(windowId: number, root: unknown): void {
    const key: string = `${windowId}\u0000${String(root)}`;
    if (typeof root === 'string' && this.following.delete(key)) {
      this.options.sync.unfollow(root);
    }
  }

  /**
   * Lists the open projects a workspace's board could be linked to: the repository owner's.
   * @param root The workspace's root, untrusted.
   * @param repository Its repository, untrusted.
   * @returns Returns the projects, or why they could not be listed.
   */
  public async list(
    root: unknown,
    repository: unknown,
  ): Promise<BoardProjectResult<readonly BoardProjectChoice[]>> {
    const target: Target | null = this.target(root, repository);
    if (target === null) {
      return refused();
    }
    const listed: HostingResponse<'listProjects'> = await this.options.request('listProjects', {
      repository: target.repository,
    });
    if (!listed.ok) {
      return { ok: false, error: listed.error };
    }
    return {
      ok: true,
      value: listed.result
        .filter((project: HostedProject): boolean => ownsRepository(project.owner, target))
        .map((project: HostedProject): BoardProjectChoice => ({
          owner: project.owner,
          number: project.number,
          title: project.title,
        })),
    };
  }

  /**
   * Links a workspace's board to a project once it is known to be readable, or unlinks it, and syncs.
   * @param root The workspace's root, untrusted.
   * @param repository Its repository, untrusted.
   * @param project The project, untrusted, or null to unlink.
   * @returns Returns how the sync then stands, or why it could not be linked.
   */
  public async link(
    root: unknown,
    repository: unknown,
    project: unknown,
  ): Promise<BoardProjectResult<BoardProjectStatus>> {
    const target: Target | null = this.target(root, repository);
    if (target === null) {
      return refused();
    }
    if (project === null) {
      return this.write(target, null);
    }
    const choice: BoardProjectConfig | null = choiceOf(project);
    if (choice === null || !ownsRepository(choice.owner, target)) {
      return {
        ok: false,
        error: `Only a project of ${target.repository.owner}, who owns the repository, can be linked.`,
      };
    }
    const read: HostingResponse<'readProject'> = await this.options.request('readProject', {
      repository: target.repository,
      project: choice,
    });
    return read.ok ? this.write(target, choice) : { ok: false, error: read.error };
  }

  /**
   * Creates a project for a workspace's repository, under its owner, whose columns are the board's,
   * then links the board to it and syncs.
   * @param root The workspace's root, untrusted.
   * @param repository Its repository, untrusted.
   * @returns Returns how the sync then stands, or why the project could not be made.
   */
  public async create(
    root: unknown,
    repository: unknown,
  ): Promise<BoardProjectResult<BoardProjectStatus>> {
    const target: Target | null = this.target(root, repository);
    if (target === null) {
      return refused();
    }
    const settings: BoardConfigRead = await this.options.readSettings(target.root);
    if (settings.problem !== undefined) {
      return {
        ok: false,
        error: `.studio/board.json can't be used until it is fixed: ${settings.problem}`,
      };
    }
    const created: HostingResponse<'createProject'> = await this.options.request('createProject', {
      repository: target.repository,
      title: `${target.repository.name} agent board`,
      statuses: projectStatusesOf(settings.config),
    });
    if (!created.ok) {
      return { ok: false, error: created.error };
    }
    logger.info('BoardProjectManager', `Created project ${created.result.url}`);
    return this.write(target, { owner: created.result.owner, number: created.result.number });
  }

  /**
   * Writes a workspace's link and syncs it.
   * @param target The workspace and its repository.
   * @param project The project, or null to unlink.
   * @returns Returns how the sync then stands, or why the link could not be written.
   */
  private async write(
    target: Target,
    project: BoardProjectConfig | null,
  ): Promise<BoardProjectResult<BoardProjectStatus>> {
    const problem: string | null = await this.options.writeProject(target.root, project);
    if (problem !== null) {
      return { ok: false, error: problem };
    }
    return { ok: true, value: await this.options.sync.sync(target.root) };
  }

  /**
   * Checks what a window named: an open workspace, and a repository.
   * @param root The workspace's root, untrusted.
   * @param repository Its repository, untrusted.
   * @returns Returns them, or null when either is not one.
   */
  private target(root: unknown, repository: unknown): Target | null {
    const reference: HostedRepositoryRef | null = asRepository(repository);
    if (typeof root !== 'string' || !this.options.workspace.isRoot(root) || reference === null) {
      logger.warn('BoardProjectManager', `Refused a project request for ${String(root)}`);
      return null;
    }
    return { root, repository: reference };
  }
}

/**
 * Describes the workspace a request is about, and its repository.
 */
interface Target {
  /**
   * Gets the workspace's root.
   */
  readonly root: string;

  /**
   * Gets its repository.
   */
  readonly repository: HostedRepositoryRef;
}

/**
 * Reads a project a window chose.
 * @param value The choice, untrusted.
 * @returns Returns the project, or null when it is not one.
 */
function choiceOf(value: unknown): BoardProjectConfig | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { owner, number } = value as Record<string, unknown>;
  return typeof owner === 'string' &&
    OWNER_LOGIN.test(owner) &&
    typeof number === 'number' &&
    Number.isInteger(number) &&
    number > 0
    ? { owner, number }
    : null;
}

/**
 * Determines whether an account owns a request's repository.
 * @param owner The account's login.
 * @param target The request's workspace and repository.
 * @returns Returns true when it does.
 */
function ownsRepository(owner: string, target: Target): boolean {
  return owner.toLowerCase() === target.repository.owner.toLowerCase();
}

/**
 * Builds the answer to a request for a workspace that is not open, or a repository that is not one.
 * @returns Returns the failure.
 */
function refused<T>(): BoardProjectResult<T> {
  return { ok: false, error: 'That workspace is not open here.' };
}
