import { effect, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import type { AiClient } from '@shared/api/ai-channels';
import type {
  AiWorkspacePermissions,
  WorkspacePermissionLayer,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import { Ai } from '@shared/angular/services/ai/ai';
import { Log } from '@shared/angular/services/log/log';
import { RepositoryTrust } from '@shared/angular/services/repository-trust/repository-trust';
import { StudioConfig } from '@shared/angular/services/studio/studio-config';

/**
 * Defines a change to a workspace's own permissions: the settings to write, and which widening values
 * the user is accepting or taking back by making it.
 */
export interface WorkspacePermissionChange {
  /**
   * Gets the workspace's settings as they are to be written.
   */
  readonly settings: WorkspacePermissionSettings;

  /**
   * Gets the widening values the user is setting, accepted on this computer once written.
   */
  readonly accept: readonly string[];

  /**
   * Gets the widening values the user is taking back, no longer accepted.
   */
  readonly forget: readonly string[];
}

/**
 * Keeps the renderer's view of each workspace's own agent permissions (#1167): what the workspace's
 * `.studio/workspace.json` sets, and which of its widening values apply on this computer. The main
 * process owns the acceptances and decides what applies; a run reads its workspace's layer from here to
 * merge the levels ({@link import('@shared/api/ai-types').workspaceLevels}), and the main process narrows
 * every run by the file again, so a level the repository narrows holds even before this has read it.
 *
 * The focused workspace's permissions are read again whenever its `.studio` folder is, and whenever a
 * folder's trust changes.
 */
@Service()
export class WorkspacePermissions {
  /**
   * Holds the AI-agent operations, absent outside Electron.
   */
  private readonly client: AiClient | undefined = inject(Ai).client;

  /**
   * Holds the shared configuration of the focused workspace, which is where its permissions are written.
   */
  private readonly studio: StudioConfig = inject(StudioConfig);

  /**
   * Holds the folder-trust seam, whose changes decide whether anything widens.
   */
  private readonly trust: RepositoryTrust = inject(RepositoryTrust);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds each workspace's permissions as last read, by root.
   */
  private readonly byRoot: WritableSignal<ReadonlyMap<string, AiWorkspacePermissions>> = signal<
    ReadonlyMap<string, AiWorkspacePermissions>
  >(new Map<string, AiWorkspacePermissions>());

  /**
   * Gets every workspace's permissions as last read.
   */
  public readonly all: Signal<ReadonlyMap<string, AiWorkspacePermissions>> =
    this.byRoot.asReadonly();

  /**
   * Reads the focused workspace's permissions whenever its `.studio` folder is read, or trust changes.
   */
  public constructor() {
    effect((): void => {
      const root: string | null = this.studio.loadedRoot();
      this.studio.workspacePermissions();
      this.trust.changed();
      if (root !== null) {
        void this.refresh(root);
      }
    });
  }

  /**
   * Gets a workspace's permissions as last read, or undefined before they have been.
   * @param root The workspace root.
   * @returns Returns the permissions.
   */
  public of(root: string): AiWorkspacePermissions | undefined {
    return this.byRoot().get(root);
  }

  /**
   * Gets a workspace's layer as a run merges it, or undefined before it has been read.
   * @param root The workspace root, or null for none.
   * @returns Returns the layer.
   */
  public layer(root: string | null): WorkspacePermissionLayer | undefined {
    const read: AiWorkspacePermissions | undefined = root === null ? undefined : this.of(root);
    return read === undefined ? undefined : { settings: read.settings, applying: read.applying };
  }

  /**
   * Reads a workspace's permissions afresh.
   * @param root The workspace root.
   * @returns Returns a promise that settles once they are read.
   */
  public async refresh(root: string): Promise<void> {
    this.store(await this.client?.getWorkspacePermissions(root).catch(() => null));
  }

  /**
   * Changes the focused workspace's permissions. The file is read afresh first and the change made to
   * what it holds now, so a newer edit (a teammate's deny pulled in a moment ago) is not written over.
   * Then the file is written, and only once that has succeeded are the widening values the user set
   * accepted and those they took back no longer accepted. Refused for a workspace that is not the one
   * whose file is loaded, so a change never lands in another workspace's file.
   * @param root The workspace root the change is for.
   * @param edit Makes the change from the settings the file holds now.
   * @returns Returns a promise resolving to whether the change was made.
   */
  public async change(
    root: string,
    edit: (current: WorkspacePermissionSettings) => WorkspacePermissionChange,
  ): Promise<boolean> {
    if (this.studio.loadedRoot() !== root) {
      this.log.warn('WorkspacePermissions', 'Refused a change for a workspace not loaded', root);
      return false;
    }
    await this.refresh(root);
    const change: WorkspacePermissionChange = edit(this.of(root)?.settings ?? {});
    this.log.info('WorkspacePermissions', 'Changed workspace permissions', root);
    if (!(await this.studio.saveWorkspacePermissions(change.settings))) {
      await this.refresh(root);
      return false;
    }
    return this.decide(root, change.accept, change.forget);
  }

  /**
   * Accepts widening values the workspace's file already holds (Use Here), or stops accepting some.
   * @param root The workspace root.
   * @param accept The values to accept.
   * @param forget The values to stop accepting.
   * @returns Returns a promise resolving to whether the main process answered.
   */
  public async decide(
    root: string,
    accept: readonly string[],
    forget: readonly string[] = [],
  ): Promise<boolean> {
    if (accept.length === 0 && forget.length === 0) {
      await this.refresh(root);
      return true;
    }
    const answer: AiWorkspacePermissions | null | undefined = await this.client
      ?.setWorkspacePermissionConsent({
        workspaceRoot: root,
        accept: [...accept],
        forget: [...forget],
      })
      .catch(() => null);
    this.store(answer);
    return answer !== null && answer !== undefined;
  }

  /**
   * Keeps a workspace's permissions as the main process answered them.
   * @param read The answer, or null/undefined when there was none.
   */
  private store(read: AiWorkspacePermissions | null | undefined): void {
    if (read === null || read === undefined) {
      return;
    }
    this.byRoot.update(
      (
        current: ReadonlyMap<string, AiWorkspacePermissions>,
      ): ReadonlyMap<string, AiWorkspacePermissions> =>
        new Map<string, AiWorkspacePermissions>(current).set(read.workspaceRoot, read),
    );
  }
}
