import { computed, effect, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import type { WorkspacePermissionSettings } from '@shared/api/ai-types';
import { compactWorkspacePermissions } from '@shared/api/ai-types';
import { Bridge } from '@shared/api/bridge';
import { DirectoryChangeEvent } from '@shared/api/file-channels';
import { StudioChannel } from '@shared/api/studio-channels';
import {
  emptySnapshot,
  resolveSelectedRunConfiguration,
  RunConfiguration,
  STUDIO_DIR,
  StudioSnapshot,
  StudioUser,
  StudioWorkspace,
} from '@shared/api/studio';
import { DirectoryWatch } from '@shared/angular/services/directory-watch/directory-watch';
import { Log } from '@shared/angular/services/log/log';
import { ActiveWorkspace } from '@shared/angular/services/workspace/active-workspace';

/**
 * How long, in milliseconds, `.studio` change notifications are ignored after the service writes a
 * file itself, so a save's own directory-change event does not trigger a reload. The window comfortably
 * covers the watcher's coalescing delay while staying short enough that a genuine external edit made
 * moments later is still picked up on the next change.
 */
const SELF_WRITE_GUARD_MS: number = 1000;

/**
 * The renderer-side view of the active workspace's `.studio` persistence. It loads the merged snapshot
 * (shared `workspace.json` plus the developer's `workspace.user.json`) whenever the open root changes,
 * exposes the run configurations and transient selections as signals, and saves changes back through
 * the main-process store. External edits to the `.studio` folder reload the snapshot automatically via
 * the directory watch; the service ignores the change events raised by its own writes.
 *
 * The shared file owns the run configurations; the user file owns only the transient selections
 * (selected configuration, last target, last build configuration), so the two are layered rather than
 * merged — the developer's file can select among the shared configurations but never redefines them.
 */
@Service()
export class StudioConfig {
  /**
   * Holds the app-level active-workspace seam projecting the active tab's open root. This is read
   * rather than the scoped {@link Workspace} because {@link StudioConfig} is an app-level singleton and
   * each directory tab's open folder lives in that tab's own scoped {@link Workspace}; only
   * {@link ActiveWorkspace} resolves the active tab back to its root from here.
   */
  private readonly activeWorkspace: ActiveWorkspace = inject(ActiveWorkspace);

  /**
   * Holds the directory-watch service the `.studio` folder is observed through.
   */
  private readonly directoryWatch: DirectoryWatch = inject(DirectoryWatch);

  /**
   * Holds the generic transport, or undefined outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the current snapshot for the open root, defaulting to an empty snapshot.
   */
  private readonly current: WritableSignal<StudioSnapshot> =
    signal<StudioSnapshot>(emptySnapshot());

  /**
   * Holds the root the current snapshot was loaded for, or null when it is the empty snapshot.
   */
  private readonly loadedFor: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the generation of the current load, so a stale load (the root changed while it was in flight)
   * does not apply its results.
   */
  private generation: number = 0;

  /**
   * Holds the timestamp until which `.studio` change events are treated as the echo of our own write.
   */
  private suppressReloadUntil: number = 0;

  /**
   * Gets the shared run configurations for the active workspace.
   */
  public readonly runConfigurations: Signal<readonly RunConfiguration[]> = computed(
    (): readonly RunConfiguration[] => this.current().workspace.runConfigurations,
  );

  /**
   * Gets the effective selected run configuration, applying the shared-vs-user precedence, or null when
   * there are none.
   */
  public readonly selectedRunConfiguration: Signal<RunConfiguration | null> = computed(
    (): RunConfiguration | null => resolveSelectedRunConfiguration(this.current()),
  );

  /**
   * Gets the id of the last-selected target option, or undefined when none was selected.
   */
  public readonly lastTarget: Signal<string | undefined> = computed(
    (): string | undefined => this.current().user.lastTarget,
  );

  /**
   * Gets the id of the last-selected build configuration, or undefined when none was selected.
   */
  public readonly lastBuildConfiguration: Signal<string | undefined> = computed(
    (): string | undefined => this.current().user.lastBuildConfiguration,
  );

  /**
   * Loads the snapshot when the open root changes and keeps it in step with external `.studio` edits.
   */
  public constructor() {
    effect((onCleanup: (fn: () => void) => void): void => {
      const root: string | null = this.activeWorkspace.rootPath();
      void this.reload(root);
      if (root === null) {
        return;
      }
      const dispose: () => void = this.directoryWatch.watch(
        root,
        (event: DirectoryChangeEvent): void => this.onDirectoryChanged(root, event),
      );
      onCleanup((): void => dispose());
    });
  }

  /**
   * Replaces the shared configuration (the run configurations), persisting it to `workspace.json`.
   * @param workspace The new shared configuration.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public async saveWorkspace(workspace: StudioWorkspace): Promise<void> {
    this.current.set({ workspace, user: this.current().user });
    this.log.info(
      'StudioConfig',
      'Saved workspace configuration',
      workspace.runConfigurations.length,
    );
    await this.persist(StudioChannel.SaveWorkspace, workspace);
  }

  /**
   * Replaces just the run configurations, preserving the rest of the shared configuration (schema
   * version, provider selection), and persists to `workspace.json`.
   * @param configurations The new run configurations.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public saveRunConfigurations(configurations: readonly RunConfiguration[]): Promise<void> {
    return this.saveWorkspace({ ...this.current().workspace, runConfigurations: configurations });
  }

  /**
   * Gets the commands the focused workspace shares as excluded from agents' sandbox (#1163). Whether
   * they apply is the main process's to say: only once the user has reviewed exactly this list.
   */
  public readonly sharedExcludedCommands: Signal<readonly string[]> = computed(
    (): readonly string[] => this.current().workspace.excludedCommands ?? [],
  );

  /**
   * Replaces the focused workspace's shared excluded commands, preserving the rest of the shared
   * configuration, and persists to `workspace.json`.
   * @param patterns The new list; empty removes the field.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public saveExcludedCommands(patterns: readonly string[]): Promise<void> {
    return this.saveWorkspace(withList(this.current().workspace, 'excludedCommands', patterns));
  }

  /**
   * Gets the agent permissions the focused workspace sets for itself (#1167), as its file holds them.
   * Which of them apply is the main process's to say: what widens only once accepted on this computer.
   */
  public readonly workspacePermissions: Signal<WorkspacePermissionSettings | undefined> = computed(
    (): WorkspacePermissionSettings | undefined => this.current().workspace.permissions,
  );

  /**
   * Replaces the focused workspace's agent permissions, preserving the rest of the shared
   * configuration, and persists to `workspace.json`.
   * @param permissions The new permissions; empty ones remove the field.
   * @returns Returns a promise resolving to whether the file was written.
   */
  public async saveWorkspacePermissions(
    permissions: WorkspacePermissionSettings,
  ): Promise<boolean> {
    const compact: WorkspacePermissionSettings = compactWorkspacePermissions(permissions);
    const next: { -readonly [K in keyof StudioWorkspace]: StudioWorkspace[K] } = {
      ...this.current().workspace,
    };
    if (Object.keys(compact).length === 0) {
      Reflect.deleteProperty(next, 'permissions');
    } else {
      next.permissions = compact;
    }
    this.current.set({ workspace: next, user: this.current().user });
    this.log.info('StudioConfig', 'Saved workspace permissions');
    return this.persist(StudioChannel.SaveWorkspace, next);
  }

  /**
   * Gets the root the current snapshot was loaded for, or null before one has loaded (or when no
   * folder is open). A tab compares it with its own root, so it never reads another workspace's
   * snapshot while the focused one is still loading.
   */
  public readonly loadedRoot: Signal<string | null> = computed((): string | null =>
    this.loadedFor(),
  );

  /**
   * Gets the files and folders the focused workspace excludes (#1252), as workspace-relative paths.
   */
  public readonly excludedFiles: Signal<readonly string[]> = computed(
    (): readonly string[] => this.current().workspace.excludedFiles ?? [],
  );

  /**
   * Reads the excluded files and folders of a specific workspace root, which need not be the focused
   * one.
   * @param root The workspace root.
   * @returns Returns the root's excluded paths (empty when it has none, or outside Electron).
   */
  public async loadExcludedFiles(root: string): Promise<readonly string[]> {
    if (root === this.loadedFor()) {
      return this.excludedFiles();
    }
    const snapshot: StudioSnapshot | null = await this.loadSnapshot(root);
    return snapshot?.workspace.excludedFiles ?? [];
  }

  /**
   * Replaces the excluded files and folders of a specific workspace root, preserving the rest of its
   * shared configuration. The loaded root goes through {@link saveWorkspace}, so its snapshot updates at
   * once and a later save of its run configurations keeps the list; another root is written directly.
   * @param root The workspace root.
   * @param paths The new list; empty removes the field.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public async saveExcludedFilesFor(root: string, paths: readonly string[]): Promise<void> {
    if (root === this.loadedFor() && root === this.activeWorkspace.rootPath()) {
      return this.saveWorkspace(withList(this.current().workspace, 'excludedFiles', paths));
    }
    if (this.bridge === undefined) {
      return;
    }
    const snapshot: StudioSnapshot = (await this.loadSnapshot(root)) ?? emptySnapshot();
    this.log.info('StudioConfig', `Saved excluded files for '${root}'`, paths.length);
    await this.bridge.invoke(
      StudioChannel.SaveWorkspace,
      root,
      withList(snapshot.workspace, 'excludedFiles', paths),
    );
  }

  /**
   * Reads the run configurations of a specific workspace root — which need not be the focused one.
   * For an agent docked in a background workspace, which must author THAT workspace's Run dropdown
   * rather than the one the user happens to be looking at.
   * @param root The workspace root.
   * @returns Returns the root's run configurations (empty when it has none, or outside Electron).
   */
  public async loadRunConfigurations(root: string): Promise<readonly RunConfiguration[]> {
    if (root === this.activeWorkspace.rootPath()) {
      return this.runConfigurations();
    }
    const snapshot: StudioSnapshot | null = await this.loadSnapshot(root);
    return snapshot?.workspace.runConfigurations ?? [];
  }

  /**
   * Replaces the run configurations of a specific workspace root, preserving the rest of its shared
   * configuration. The focused root goes through {@link saveRunConfigurations}, so its snapshot updates
   * at once; another root is written directly, and its own view picks the change up from the `.studio`
   * watch.
   * @param root The workspace root.
   * @param configurations The new run configurations.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public async saveRunConfigurationsFor(
    root: string,
    configurations: readonly RunConfiguration[],
  ): Promise<void> {
    if (root === this.activeWorkspace.rootPath()) {
      return this.saveRunConfigurations(configurations);
    }
    if (this.bridge === undefined) {
      return;
    }
    const snapshot: StudioSnapshot = (await this.loadSnapshot(root)) ?? emptySnapshot();
    const workspace: StudioWorkspace = { ...snapshot.workspace, runConfigurations: configurations };
    this.log.info('StudioConfig', `Saved run configurations for '${root}'`, configurations.length);
    await this.bridge.invoke(StudioChannel.SaveWorkspace, root, workspace);
  }

  /**
   * Loads a root's `.studio` snapshot without making it current.
   * @param root The workspace root.
   * @returns Returns the snapshot, or null when there is none or outside Electron.
   */
  private async loadSnapshot(root: string): Promise<StudioSnapshot | null> {
    if (this.bridge === undefined) {
      return null;
    }
    return this.bridge.invoke<StudioSnapshot | null>(StudioChannel.Load, root);
  }

  /**
   * Selects a run configuration, persisting the choice to the per-developer `workspace.user.json`.
   * @param id The id of the run configuration to select, or undefined to clear the selection.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public setSelectedRunConfiguration(id: string | undefined): Promise<void> {
    return this.saveUser({ ...this.current().user, selectedRunConfigurationId: id });
  }

  /**
   * Records the last-selected target option in the per-developer file.
   * @param id The target-option id, or undefined to clear it.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public setLastTarget(id: string | undefined): Promise<void> {
    return this.saveUser({ ...this.current().user, lastTarget: id });
  }

  /**
   * Records the last-selected build configuration in the per-developer file.
   * @param id The build-configuration id, or undefined to clear it.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public setLastBuildConfiguration(id: string | undefined): Promise<void> {
    return this.saveUser({ ...this.current().user, lastBuildConfiguration: id });
  }

  /**
   * Gets the Debug panel's watch expressions.
   */
  public readonly watchExpressions: Signal<readonly string[]> = computed(
    (): readonly string[] => this.current().user.watchExpressions ?? [],
  );

  /**
   * Gets whether the debugger breaks on uncaught exceptions: on until the user says otherwise.
   */
  public readonly breakOnUncaughtExceptions: Signal<boolean> = computed(
    (): boolean => this.current().user.breakOnUncaughtExceptions ?? true,
  );

  /**
   * Gets whether the debugger breaks on every exception: off until the user says otherwise.
   */
  public readonly breakOnAllExceptions: Signal<boolean> = computed(
    (): boolean => this.current().user.breakOnAllExceptions ?? false,
  );

  /**
   * Records which exceptions the debugger breaks on in the per-developer file.
   * @param uncaught Whether it breaks on uncaught exceptions.
   * @param all Whether it breaks on every exception.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public setBreakOnExceptions(uncaught: boolean, all: boolean): Promise<void> {
    return this.saveUser({
      ...this.current().user,
      breakOnUncaughtExceptions: uncaught,
      breakOnAllExceptions: all,
    });
  }

  /**
   * Records the Debug panel's watch expressions in the per-developer file.
   * @param expressions The expressions.
   * @returns Returns a promise that resolves once the write is issued.
   */
  public setWatchExpressions(expressions: readonly string[]): Promise<void> {
    return this.saveUser({ ...this.current().user, watchExpressions: expressions });
  }

  /**
   * Writes the per-developer user configuration, applying it locally first.
   * @param user The new user configuration.
   * @returns Returns a promise that resolves once the write is issued.
   */
  private async saveUser(user: StudioUser): Promise<void> {
    this.current.set({ workspace: this.current().workspace, user });
    await this.persist(StudioChannel.SaveUser, user);
  }

  /**
   * Issues a save over the given channel and suppresses the resulting `.studio` change event so the
   * write does not trigger a reload of what we just wrote.
   * @param channel The save channel.
   * @param payload The shared or user configuration to write.
   * @returns Returns a promise resolving to whether the file was written.
   */
  private async persist(
    channel: StudioChannel,
    payload: StudioWorkspace | StudioUser,
  ): Promise<boolean> {
    const root: string | null = this.activeWorkspace.rootPath();
    if (this.bridge === undefined || root === null) {
      return false;
    }
    this.suppressReloadUntil = Date.now() + SELF_WRITE_GUARD_MS;
    const saved: boolean = await this.bridge.invoke<boolean>(channel, root, payload);
    if (!saved) {
      this.log.error('StudioConfig', `Could not save the configuration in '${root}'`);
    }
    return saved;
  }

  /**
   * Reloads the snapshot for a root, or resets to an empty snapshot when no folder is open. A stale
   * load (the root changed mid-flight) is discarded.
   * @param root The workspace root, or null when no folder is open.
   */
  private async reload(root: string | null): Promise<void> {
    const generation: number = ++this.generation;
    if (this.bridge === undefined || root === null) {
      this.current.set(emptySnapshot());
      this.loadedFor.set(null);
      return;
    }
    const snapshot: StudioSnapshot | null = await this.bridge.invoke<StudioSnapshot | null>(
      StudioChannel.Load,
      root,
    );
    if (generation !== this.generation) {
      return;
    }
    this.current.set(snapshot ?? emptySnapshot());
    this.loadedFor.set(root);
    this.log.debug('StudioConfig', `Loaded .studio snapshot for '${root}'`, snapshot !== null);
  }

  /**
   * Reloads the snapshot when the workspace's `.studio` folder changes on disk, unless the change is
   * the echo of our own recent write.
   * @param root The workspace root the change occurred under.
   * @param event The directory-change event.
   */
  private onDirectoryChanged(root: string, event: DirectoryChangeEvent): void {
    if (Date.now() < this.suppressReloadUntil) {
      return;
    }
    const touchesStudio: boolean =
      event.overflow ||
      event.directories.some((directory: string): boolean => this.isStudioDir(directory));
    if (touchesStudio) {
      void this.reload(root);
    }
  }

  /**
   * Determines whether a changed directory is a workspace's `.studio` folder, comparing the trailing
   * path segment so the check holds regardless of path separator.
   * @param directory The absolute directory path.
   * @returns Returns true when the directory is a `.studio` folder.
   */
  private isStudioDir(directory: string): boolean {
    const segments: string[] = directory.split(/[\\/]/);
    return segments[segments.length - 1] === STUDIO_DIR;
  }
}

/**
 * Replaces one of the shared configuration's optional lists, keeping every other field; an empty list
 * removes the field, so a workspace without one writes the file it always did.
 * @param workspace The shared configuration.
 * @param key The list to replace.
 * @param list The new list.
 * @returns Returns the new shared configuration.
 */
function withList(
  workspace: StudioWorkspace,
  key: 'excludedCommands' | 'excludedFiles',
  list: readonly string[],
): StudioWorkspace {
  const next: { -readonly [K in keyof StudioWorkspace]: StudioWorkspace[K] } = { ...workspace };
  if (list.length === 0) {
    Reflect.deleteProperty(next, key);
  } else {
    next[key] = list;
  }
  return next;
}
