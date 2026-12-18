import {
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import {
  AgentBoardChannel,
  type BoardProjectChoice,
  type BoardProjectResult,
  type BoardProjectStatus,
  type BoardProjectStatusChange,
} from '@shared/api/agent-board-channels';
import type { Bridge } from '@shared/api/bridge';
import type { ForgeRepositoryRef } from '@shared/api/forge-types';
import { ForgeRepository } from '@shared/angular/services/forge-repository/forge-repository';
import { Log } from '@shared/angular/services/log/log';
import { Workspace } from '@shared/angular/services/workspace/workspace';

/**
 * How a board stands before the main process has said.
 */
const UNLINKED: BoardProjectStatus = { state: 'unlinked' };

/**
 * Describes the workspace being followed. The main process works out its repository from the folder's
 * own remotes; this only waits until the window knows there is one, so a folder in none costs nothing.
 */
interface FollowedWorkspace {
  /**
   * Gets the workspace's root.
   */
  readonly root: string;

  /**
   * Gets the repository the window sees it in, as `host/owner/name`, so a change of remote follows
   * afresh.
   */
  readonly repository: string;
}

/**
 * The GitHub project a workspace's agent work board is kept in step with (#1681), as this window sees
 * it: how the sync stands, the projects it could be linked to, and linking, unlinking and creating one.
 *
 * The main process does the syncing, for as long as a window has the workspace open: this follows the
 * workspace once its folder and its repository on the host are known, and stops when the view goes. A
 * workspace whose `.studio/board.json` links no project costs nothing to follow: the main process reads
 * the file and stops there.
 *
 * Provided per workspace, beside the {@link import('./workspace-board').WorkspaceBoard} it feeds.
 */
@Injectable()
export class WorkspaceBoardProject {
  /**
   * Holds the workspace whose root is followed.
   */
  private readonly workspace: Workspace = inject(Workspace);

  /**
   * Holds the workspace's repository on its host.
   */
  private readonly forge: ForgeRepository = inject(ForgeRepository);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the generic transport, or undefined outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the workspace followed now, or null while none is.
   */
  private followed: FollowedWorkspace | null = null;

  /**
   * Holds how the sync stands.
   */
  private readonly current: WritableSignal<BoardProjectStatus> =
    signal<BoardProjectStatus>(UNLINKED);

  /**
   * Holds the projects listed, or null until they are.
   */
  private readonly listed: WritableSignal<readonly BoardProjectChoice[] | null> = signal<
    readonly BoardProjectChoice[] | null
  >(null);

  /**
   * Holds what went wrong with the last thing asked of the project, or null when nothing did.
   */
  private readonly failure: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether a link, an unlink or a creation is under way.
   */
  private readonly working: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets how the sync stands.
   */
  public readonly status: Signal<BoardProjectStatus> = this.current.asReadonly();

  /**
   * Gets the projects the board could be linked to, or null until they have been listed.
   */
  public readonly choices: Signal<readonly BoardProjectChoice[] | null> = this.listed.asReadonly();

  /**
   * Gets what went wrong with the last thing asked of the project, or null when nothing did.
   */
  public readonly error: Signal<string | null> = this.failure.asReadonly();

  /**
   * Gets whether a link, an unlink or a creation is under way.
   */
  public readonly busy: Signal<boolean> = this.working.asReadonly();

  public constructor() {
    if (this.bridge === undefined) {
      return;
    }
    const stopListening: () => void = this.bridge.on(
      AgentBoardChannel.ProjectChanged,
      (change: unknown): void => {
        if (isStatusChange(change) && change.root === this.followed?.root) {
          this.current.set(change.status);
        }
      },
    );
    effect((): void => {
      const root: string | null = this.workspace.root()?.path ?? null;
      const reference: ForgeRepositoryRef | null = this.forge.repositoryRef();
      untracked((): void => this.follow(root, reference));
    });
    inject(DestroyRef).onDestroy((): void => {
      stopListening();
      this.follow(null, null);
    });
  }

  /**
   * Lists the projects the board could be linked to: the repository owner's open ones.
   * @returns Returns a promise that settles once they are listed, or the failure is known.
   */
  public async listProjects(): Promise<void> {
    const followed: FollowedWorkspace | null = this.followed;
    if (followed === null || this.bridge === undefined) {
      return;
    }
    const listed: BoardProjectResult<readonly BoardProjectChoice[]> | null = await this.ask(
      AgentBoardChannel.ProjectList,
      followed.root,
    );
    if (listed?.ok === true) {
      this.listed.set(listed.value);
    } else {
      this.listed.set([]);
    }
  }

  /**
   * Links the board to a project, or unlinks it, writing `.studio/board.json`.
   * @param choice The project, or null to unlink.
   * @returns Returns a promise that settles once it is done, or the failure is known.
   */
  public link(choice: BoardProjectChoice | null): Promise<void> {
    return this.change(
      AgentBoardChannel.ProjectLink,
      choice === null ? null : { owner: choice.owner, number: choice.number },
    );
  }

  /**
   * Creates a project for the repository with the board's columns, and links the board to it.
   * @returns Returns a promise that settles once it is done, or the failure is known.
   */
  public create(): Promise<void> {
    return this.change(AgentBoardChannel.ProjectCreate);
  }

  /**
   * Uses, on this computer, the project the workspace's committed settings link, as the status
   * described it: until then Studio sends nothing to it.
   * @returns Returns a promise that settles once it is done, or the failure is known.
   */
  public accept(): Promise<void> {
    // The project the user was shown goes with it, so a link changed meanwhile is not accepted unseen.
    const shown: BoardProjectStatus['awaiting'] = this.current().awaiting;
    return shown === undefined
      ? Promise.resolve()
      : this.change(AgentBoardChannel.ProjectAccept, {
          owner: shown.owner,
          number: shown.number,
          public: shown.public,
        });
  }

  /**
   * Asks the main process to link, unlink or create, and shows what it answers.
   * @param channel The request.
   * @param extra What it is sent beyond the workspace and its repository.
   * @returns Returns a promise that settles once it is answered.
   */
  private async change(channel: AgentBoardChannel, ...extra: unknown[]): Promise<void> {
    const followed: FollowedWorkspace | null = this.followed;
    if (followed === null || this.working()) {
      return;
    }
    this.working.set(true);
    try {
      const answer: BoardProjectResult<BoardProjectStatus> | null = await this.ask(
        channel,
        followed.root,
        ...extra,
      );
      if (answer?.ok === true && this.followed === followed) {
        this.current.set(answer.value);
      }
    } finally {
      this.working.set(false);
    }
  }

  /**
   * Sends a request to the main process, keeping what went wrong to show.
   * @param channel The request.
   * @param args What it is sent.
   * @returns Returns the answer, or null when it could not be sent.
   */
  private async ask<T>(
    channel: AgentBoardChannel,
    ...args: unknown[]
  ): Promise<BoardProjectResult<T> | null> {
    try {
      const answer: BoardProjectResult<T> | null =
        (await this.bridge?.invoke<BoardProjectResult<T> | null>(channel, ...args)) ?? null;
      this.failure.set(answer === null || answer.ok ? null : answer.error);
      return answer;
    } catch (error: unknown) {
      this.log.error('WorkspaceBoardProject', `${channel} failed`, error);
      this.failure.set('Studio could not reach the GitHub project.');
      return null;
    }
  }

  /**
   * Follows the workspace for this window, once its folder and repository are known, and stops
   * following the one before.
   * @param root The workspace's root, or null when it has none.
   * @param reference Its repository on the host, or null when it is in none.
   */
  private follow(root: string | null, reference: ForgeRepositoryRef | null): void {
    const next: FollowedWorkspace | null =
      root === null || reference === null
        ? null
        : { root, repository: `${reference.host}/${reference.owner}/${reference.name}` };
    if (sameWorkspace(this.followed, next)) {
      return;
    }
    if (this.followed !== null) {
      void this.bridge?.invoke<void>(AgentBoardChannel.ProjectUnfollow, this.followed.root);
    }
    this.followed = next;
    this.current.set(UNLINKED);
    this.listed.set(null);
    this.failure.set(null);
    if (next === null) {
      return;
    }
    void this.bridge
      ?.invoke<BoardProjectStatus | null>(AgentBoardChannel.ProjectFollow, next.root)
      .then((status: BoardProjectStatus | null): void => {
        if (status !== null && this.followed === next) {
          this.current.set(status);
        }
      })
      .catch((error: unknown): void => {
        this.log.error('WorkspaceBoardProject', `Could not follow ${next.root}`, error);
      });
  }
}

/**
 * Determines whether two followed workspaces are the same.
 * @param left One, or null.
 * @param right The other, or null.
 * @returns Returns true when they are.
 */
function sameWorkspace(left: FollowedWorkspace | null, right: FollowedWorkspace | null): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.root === right.root && left.repository === right.repository;
}

/**
 * Determines whether a pushed message is a change in how a workspace's sync stands.
 * @param value The message.
 * @returns Returns true when it is.
 */
function isStatusChange(value: unknown): value is BoardProjectStatusChange {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { root, status } = value as Record<string, unknown>;
  return (
    typeof root === 'string' &&
    typeof status === 'object' &&
    status !== null &&
    typeof (status as Record<string, unknown>)['state'] === 'string'
  );
}
