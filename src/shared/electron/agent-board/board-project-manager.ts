import { BrowserWindow, ipcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import {
  AgentBoardChannel,
  agentBoardKey,
  type BoardProjectAwaiting,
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
import { logger } from '../logger';
import { WorkspaceContext } from '../workspace-context';
import type { BoardProjectConsentSource } from './board-project-consents';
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
   * Works out a workspace's repository on the host from its own remotes, or null when it is in none.
   */
  readonly resolveRepository: (root: string) => Promise<HostedRepositoryRef | null>;

  /**
   * Determines whether the user trusted a folder. Working out a folder's repository runs its version
   * control on it, so nothing is asked of an untrusted one.
   */
  readonly trusted: (root: string) => boolean;

  /**
   * Keeps which project the user accepted for each workspace on this computer.
   */
  readonly consents: BoardProjectConsentSource;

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
 * following a workspace while a window shows it, listing the projects it could be linked to, linking,
 * unlinking or creating one, and accepting on this computer one the committed settings link.
 *
 * A window names only the workspace: its repository is worked out here, from the folder's own remotes,
 * so a window cannot point a request at another repository. Creating or linking a project here is this
 * computer's user choosing it, so it is accepted for this folder as it is written; a link that arrived
 * with the repository waits for {@link accept}.
 *
 * The writes go to the host as the user's (`{ kind: 'user' }`), as every write from Studio's own
 * controls does: the hosting write gate asks about agents' writes, and these are not an agent's. What
 * stands in its place is the acceptance above, without which the sync sends nothing.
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
      (event: IpcMainInvokeEvent, root: unknown): BoardProjectStatus | null =>
        this.follow(event.sender, root),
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
      ): Promise<BoardProjectResult<readonly BoardProjectChoice[]>> => this.list(root),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectLink,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
        project: unknown,
      ): Promise<BoardProjectResult<BoardProjectStatus>> => this.link(root, project),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectCreate,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
      ): Promise<BoardProjectResult<BoardProjectStatus>> => this.create(root),
    );
    ipcMain.handle(
      AgentBoardChannel.ProjectAccept,
      (
        _event: IpcMainInvokeEvent,
        root: unknown,
        shown: unknown,
      ): Promise<BoardProjectResult<BoardProjectStatus>> => this.accept(root, shown),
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
   * @returns Returns how its sync stands, or null when the root is not an open workspace.
   */
  public follow(sender: WebContents, root: unknown): BoardProjectStatus | null {
    if (!this.isOpen(root)) {
      return null;
    }
    const key: string = `${sender.id}\u0000${root}`;
    if (this.following.has(key)) {
      return this.options.sync.statusOf(root);
    }
    this.following.add(key);
    sender.once('destroyed', (): void => this.unfollow(sender.id, root));
    return this.options.sync.follow(root);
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
   * @returns Returns the projects, or why they could not be listed.
   */
  public async list(root: unknown): Promise<BoardProjectResult<readonly BoardProjectChoice[]>> {
    const target: Target | string = await this.target(root);
    if (typeof target === 'string') {
      return { ok: false, error: target };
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
   * Links a workspace's board to a project once it is known to be readable, accepting it on this
   * computer, or unlinks it, and syncs.
   * @param root The workspace's root, untrusted.
   * @param project The project, untrusted, or null to unlink.
   * @returns Returns how the sync then stands, or why it could not be linked.
   */
  public async link(
    root: unknown,
    project: unknown,
  ): Promise<BoardProjectResult<BoardProjectStatus>> {
    const target: Target | string = await this.target(root);
    if (typeof target === 'string') {
      return { ok: false, error: target };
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
   * then links the board to it, accepting it on this computer, and syncs.
   * @param root The workspace's root, untrusted.
   * @returns Returns how the sync then stands, or why the project could not be made.
   */
  public async create(root: unknown): Promise<BoardProjectResult<BoardProjectStatus>> {
    const target: Target | string = await this.target(root);
    if (typeof target === 'string') {
      return { ok: false, error: target };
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
   * Accepts on this computer the project a workspace's committed settings link, as the user was shown
   * it, and syncs. A project other than the one shown, or shown otherwise public or private, is refused.
   * @param root The workspace's root, untrusted.
   * @param shown The project the user was shown, untrusted.
   * @returns Returns how the sync then stands, or why nothing was accepted.
   */
  public async accept(
    root: unknown,
    shown: unknown,
  ): Promise<BoardProjectResult<BoardProjectStatus>> {
    const project: BoardProjectConfig | null = choiceOf(shown);
    const isPublic: unknown =
      typeof shown === 'object' && shown !== null
        ? (shown as Record<string, unknown>)['public']
        : null;
    if (!this.isOpen(root)) {
      return refused();
    }
    if (project === null || typeof isPublic !== 'boolean') {
      return { ok: false, error: 'Studio was not told which project to use.' };
    }
    const awaiting: BoardProjectAwaiting = { ...project, public: isPublic };
    const accepted: BoardProjectStatus | string = await this.options.sync.accept(root, awaiting);
    return typeof accepted === 'string'
      ? { ok: false, error: accepted }
      : { ok: true, value: accepted };
  }

  /**
   * Writes a workspace's link, accepting it on this computer (or forgetting what was accepted, when
   * unlinking), and syncs it.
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
    const key: string = agentBoardKey(
      target.repository.host,
      target.repository.owner,
      target.repository.name,
    );
    if (project === null) {
      await this.options.consents.forget(target.root, key);
    } else {
      await this.options.consents.accept(target.root, key, {
        owner: project.owner,
        number: project.number,
        publicAllowed: false,
      });
    }
    return { ok: true, value: await this.options.sync.sync(target.root) };
  }

  /**
   * Determines whether a window named an open workspace.
   * @param root The root, untrusted.
   * @returns Returns true when it did.
   */
  private isOpen(root: unknown): root is string {
    if (typeof root === 'string' && this.options.workspace.isRoot(root)) {
      return true;
    }
    logger.warn('BoardProjectManager', `Refused a project request for ${String(root)}`);
    return false;
  }

  /**
   * Checks what a window named is an open workspace, and works out its repository from its remotes.
   * @param root The workspace's root, untrusted.
   * @returns Returns the workspace and its repository, or why there is none.
   */
  private async target(root: unknown): Promise<Target | string> {
    if (!this.isOpen(root)) {
      return 'That workspace is not open here.';
    }
    if (!this.options.trusted(root)) {
      return 'This folder is not trusted. Trust it from the status bar first.';
    }
    const repository: HostedRepositoryRef | null = await this.options.resolveRepository(root);
    return repository === null
      ? 'This folder is in no repository on GitHub that Studio can see.'
      : { root, repository };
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
   * Gets its repository, as its remotes name it.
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
 * Builds the answer to a request for a workspace that is not open.
 * @returns Returns the failure.
 */
function refused<T>(): BoardProjectResult<T> {
  return { ok: false, error: 'That workspace is not open here.' };
}
