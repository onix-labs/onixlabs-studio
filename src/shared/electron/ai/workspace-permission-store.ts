import { app } from 'electron';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  Stats,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { AiWorkspacePermissions, WorkspacePermissionSettings } from '@shared/api/ai-types';
import { hostEntry, isBroadHost, wideningEntries, writePathEntry } from '@shared/api/ai-types';
import { parseWorkspace, STUDIO_WORKSPACE_FILE } from '@shared/api/studio';
import { logger } from '@shared/electron/logger';
import { readStudioFile, StudioFileRead } from '../studio/read-studio-file';
import { workspaceWritePath } from './workspace-write-paths';

/**
 * The file (under userData) the acceptances live in.
 */
const STORE_FILE: string = 'agent-workspace-permissions.json';

/**
 * The most acceptances kept for one workspace, bounding the file.
 */
const MAX_ACCEPTED: number = 1000;

/**
 * How long, in milliseconds, the last good read of a workspace's file stands in for a read that failed
 * (a write in progress, a passing I/O error), rather than the failure being read as the values gone.
 */
const TRANSIENT_MS: number = 60_000;

/**
 * The largest `.git/config` read to tell one checkout from another.
 */
const MAX_GIT_CONFIG_BYTES: number = 65_536;

/**
 * How many folders above a run's root are looked at for an open workspace's narrowing.
 */
const MAX_ANCESTORS: number = 64;

/**
 * Defines the lists a workspace adds to a run (#1167): what it denies always, and what it allows only
 * once accepted on this computer and while the folder is trusted.
 */
export interface WorkspaceRunLists {
  /**
   * Gets the hosts the workspace denies.
   */
  readonly deniedHosts: readonly string[];

  /**
   * Gets the hosts the workspace allows that apply here.
   */
  readonly allowedHosts: readonly string[];

  /**
   * Gets the paths the workspace denies writing to, made absolute where they name a path in it.
   */
  readonly deniedWritePaths: readonly string[];

  /**
   * Gets the directories the workspace allows writing to that apply here.
   */
  readonly allowedWritePaths: readonly string[];
}

/**
 * Defines one read of a workspace's permissions for a run: what applies, and the lists it adds.
 */
export interface WorkspaceRunSnapshot {
  /**
   * Gets the workspace's permissions as they apply here.
   */
  readonly permissions: AiWorkspacePermissions;

  /**
   * Gets the lists the workspace adds to the run.
   */
  readonly lists: WorkspaceRunLists;
}

/**
 * Defines what identifies a folder an acceptance was made in.
 */
export interface FolderIdentity {
  /**
   * Gets the key acceptances are kept under: the folder's real path, links resolved.
   */
  readonly key: string;

  /**
   * Gets what tells this folder from another later made at the same path: the folder's own identity on
   * disk and, for a Git checkout, where its repository is from.
   */
  readonly identity: string;
}

/**
 * Defines what the store depends on, injected so it can be tested without a disk or a home folder.
 */
export interface WorkspacePermissionStoreOptions {
  /**
   * Reads a workspace's permissions from its file: empty when there is none, undefined when it could
   * not be read just now.
   */
  readonly readSettings?: (root: string) => WorkspacePermissionSettings | undefined;

  /**
   * Identifies a folder, or answers undefined when it no longer exists.
   */
  readonly identify?: (root: string) => FolderIdentity | undefined;

  /**
   * Decides the path to hand the write gate for a write path a workspace allows, or undefined when a
   * workspace may not allow it ({@link workspaceWritePath}).
   */
  readonly writePath?: (root: string, path: string) => string | undefined;

  /**
   * Gets the time now, in milliseconds.
   */
  readonly now?: () => number;

  /**
   * Determines whether a folder an acceptance was kept for still exists.
   */
  readonly exists?: (path: string) => boolean;
}

/**
 * What one folder keeps: what identified it when the user accepted, and the values accepted.
 */
interface StoredWorkspace {
  readonly identity: string;
  readonly accepted: Set<string>;
}

/**
 * Keeps, in Studio's own data folder, which widening values of each workspace's own agent permissions
 * this computer's user accepted (#1167), and reads the permissions themselves from the workspace's
 * `.studio/workspace.json`.
 *
 * The file is committed, so a clone, a pull or an agent's edit can change it. What it narrows applies at
 * once. What it widens applies only while:
 * - the user here accepted that exact value for that folder, in the panel;
 * - the value has stayed in the file since: one that leaves it, however briefly and whoever removed it,
 *   is forgotten the next time the file is read, so writing it back asks again;
 * - the folder is the one the user accepted in: the same real path, the same folder on disk, and for a
 *   Git checkout the same repository, so a different checkout made at the same path inherits nothing;
 * - the folder is trusted;
 * - the value is not one a workspace may never widen to: a write path that is not inside the workspace
 *   itself, links resolved ({@link workspaceWritePath}), or a host pattern too wide ({@link isBroadHost}).
 *
 * Best-effort like the other agent stores: a corrupt or unwritable file forgets, which only narrows.
 */
export class WorkspacePermissionStore {
  /**
   * Holds each folder's acceptances, by real path.
   */
  private workspaces: Map<string, StoredWorkspace> = new Map<string, StoredWorkspace>();

  /**
   * Tracks whether the persisted acceptances have been loaded.
   */
  private loaded: boolean = false;

  /**
   * Holds how a workspace's file is read.
   */
  private readonly readSettings: (root: string) => WorkspacePermissionSettings | undefined;

  /**
   * Holds how a folder is identified.
   */
  private readonly identify: (root: string) => FolderIdentity | undefined;

  /**
   * Holds how a write path a workspace allows is decided.
   */
  private readonly writePath: (root: string, path: string) => string | undefined;

  /**
   * Holds the clock.
   */
  private readonly now: () => number;

  /**
   * Holds each workspace's last good read, and when it was made, by root.
   */
  private readonly lastRead: Map<
    string,
    { readonly settings: WorkspacePermissionSettings; readonly at: number }
  > = new Map<string, { readonly settings: WorkspacePermissionSettings; readonly at: number }>();

  /**
   * Holds how a kept folder is checked for.
   */
  private readonly exists: (path: string) => boolean;

  /**
   * Initializes a new instance of the {@link WorkspacePermissionStore} class.
   * @param options What the store depends on; each defaults to the real one.
   */
  public constructor(options: WorkspacePermissionStoreOptions = {}) {
    this.readSettings = options.readSettings ?? readWorkspacePermissions;
    this.identify = options.identify ?? folderIdentity;
    this.writePath = options.writePath ?? workspaceWritePath;
    this.now = options.now ?? Date.now;
    this.exists = options.exists ?? existsSync;
  }

  /**
   * Reads a workspace's permissions, and which of its widening values apply here.
   * @param root The workspace root.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the workspace's permissions.
   */
  public describe(root: string, trusted: boolean): AiWorkspacePermissions {
    const read: WorkspaceRead = this.read(root);
    return this.view(root, trusted, read.settings, read.transient);
  }

  /**
   * Reads a workspace's permissions once for a run: what applies, and the lists it adds.
   * @param root The workspace root.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the snapshot.
   */
  public snapshot(root: string, trusted: boolean): WorkspaceRunSnapshot {
    const permissions: AiWorkspacePermissions = this.describe(root, trusted);
    const applying: ReadonlySet<string> = new Set<string>(permissions.applying);
    const settings: WorkspacePermissionSettings = permissions.settings;
    return {
      permissions,
      lists: {
        deniedHosts: settings.deniedHosts ?? [],
        allowedHosts: (settings.allowedHosts ?? []).filter((host: string): boolean =>
          applying.has(hostEntry(host)),
        ),
        deniedWritePaths: deniedPathsFor(root, settings),
        // Decided afresh for every run, so a link re-pointed since the user accepted a path refuses it.
        allowedWritePaths: (settings.allowedWritePaths ?? [])
          .filter((path: string): boolean => applying.has(writePathEntry(path)))
          .map((path: string): string | undefined => this.writePath(root, path))
          .filter((path: string | undefined): path is string => path !== undefined),
      },
    };
  }

  /**
   * Reads what the open workspaces holding a run's root narrow, for a run in a folder or worktree inside
   * one: their levels, denied hosts and denied paths. Nothing they widen reaches a run they are not the
   * root of.
   * @param root The run's root.
   * @param isOpen Determines whether a folder is an open workspace root or inside one.
   * @returns Returns each holding workspace's settings, nearest first.
   */
  public containing(
    root: string,
    isOpen: (path: string) => boolean,
  ): readonly (WorkspacePermissionSettings & { readonly root: string })[] {
    const found: (WorkspacePermissionSettings & { readonly root: string })[] = [];
    let current: string = root;
    for (let step: number = 0; step < MAX_ANCESTORS; step += 1) {
      const parent: string = dirname(current);
      if (parent === current || !isOpen(parent)) {
        break;
      }
      const settings: WorkspacePermissionSettings = this.read(parent).settings;
      if (Object.keys(settings).length > 0) {
        found.push({ ...settings, root: parent });
      }
      current = parent;
    }
    return found;
  }

  /**
   * Accepts, or stops accepting, widening values for a workspace. Only values the file holds right now
   * are accepted, so an acceptance never waits for a value to arrive; nothing is accepted for a folder
   * the user has not trusted, nor a value a workspace may never widen to. Stopping always succeeds.
   * @param root The workspace root.
   * @param accept The values to accept, never trusted.
   * @param forget The values to stop accepting, never trusted.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the workspace's permissions as they now are.
   */
  public decide(
    root: string,
    accept: unknown,
    forget: unknown,
    trusted: boolean,
  ): AiWorkspacePermissions {
    this.ensureLoaded();
    const read: WorkspaceRead = this.read(root);
    const settings: WorkspacePermissionSettings = read.settings;
    const folder: FolderIdentity | undefined = this.identify(root);
    if (folder === undefined) {
      return this.view(root, trusted, settings, read.transient);
    }
    // Why: a file that could not be read just now has no values to accept against.
    const present: ReadonlySet<string> = new Set<string>(
      read.transient ? [] : wideningEntries(settings),
    );
    const refused: ReadonlySet<string> = new Set<string>(this.refusedOf(root, settings));
    const kept: StoredWorkspace | undefined = this.current(folder);
    const entries: Set<string> = new Set<string>(kept?.accepted ?? []);
    for (const entry of strings(forget)) {
      entries.delete(entry);
    }
    const accepting: readonly string[] = strings(accept);
    if (!trusted && accepting.length > 0) {
      logger.warn('WorkspacePermissionStore', `Refused to accept values for untrusted ${root}`);
    }
    for (const entry of trusted ? accepting : []) {
      if (!present.has(entry) || refused.has(entry)) {
        logger.warn('WorkspacePermissionStore', `Refused to accept ${entry} for ${root}`);
      } else if (entries.size < MAX_ACCEPTED) {
        entries.add(entry);
      }
    }
    this.keep(folder, entries);
    return this.view(root, trusted, settings, read.transient);
  }

  /**
   * Works out what applies from one read of the file, forgetting acceptances the folder no longer earns:
   * all of them when the folder is not the one they were made in, and each value that has left the file.
   * @param root The workspace root.
   * @param trusted Whether the user trusts the folder.
   * @param settings The workspace's settings, as just read.
   * @param transient Whether the file could not be read just now, so the settings are the last good
   * read's and nothing is forgotten for it.
   * @returns Returns the workspace's permissions.
   */
  private view(
    root: string,
    trusted: boolean,
    settings: WorkspacePermissionSettings,
    transient: boolean,
  ): AiWorkspacePermissions {
    this.ensureLoaded();
    const present: readonly string[] = wideningEntries(settings);
    const refused: readonly string[] = this.refusedOf(root, settings);
    const folder: FolderIdentity | undefined = this.identify(root);
    const kept: StoredWorkspace | undefined =
      folder === undefined ? undefined : this.current(folder);
    if (folder !== undefined && kept !== undefined && !transient) {
      const still: Set<string> = new Set<string>(
        [...kept.accepted].filter((entry: string): boolean => present.includes(entry)),
      );
      if (still.size !== kept.accepted.size) {
        logger.info('WorkspacePermissionStore', `Forgot accepted values that left ${root}'s file`);
        this.keep(folder, still);
      }
    }
    // In the file's order, so the panel lists them as the file does.
    const accepted: readonly string[] = present.filter(
      (entry: string): boolean => kept?.accepted.has(entry) === true && !refused.includes(entry),
    );
    return {
      workspaceRoot: root,
      trusted,
      settings,
      accepted,
      applying: trusted ? accepted : [],
      refused,
    };
  }

  /**
   * Reads a workspace's file, standing the last good read in for one that failed just now.
   * @param root The workspace root.
   * @returns Returns the settings, and whether they are the last good read's.
   */
  private read(root: string): WorkspaceRead {
    const settings: WorkspacePermissionSettings | undefined = this.readSettings(root);
    if (settings !== undefined) {
      if (this.lastRead.size > 256) {
        this.lastRead.clear();
      }
      this.lastRead.set(root, { settings, at: this.now() });
      return { settings, transient: false };
    }
    const last:
      { readonly settings: WorkspacePermissionSettings; readonly at: number } | undefined =
      this.lastRead.get(root);
    logger.warn('WorkspacePermissionStore', `Could not read ${root}'s permissions just now`);
    return {
      settings: last !== undefined && this.now() - last.at <= TRANSIENT_MS ? last.settings : {},
      transient: true,
    };
  }

  /**
   * Lists the widening values in a workspace's settings that a workspace may never allow: a host pattern
   * too wide, and a write path not inside the workspace itself.
   * @param root The workspace root.
   * @param settings The settings.
   * @returns Returns the entries.
   */
  private refusedOf(root: string, settings: WorkspacePermissionSettings): readonly string[] {
    return [
      ...(settings.allowedHosts ?? []).filter(isBroadHost).map(hostEntry),
      ...(settings.allowedWritePaths ?? [])
        .filter((path: string): boolean => this.writePath(root, path) === undefined)
        .map(writePathEntry),
    ];
  }

  /**
   * Gets what a folder keeps, forgetting it when the folder is not the one it was kept for.
   * @param folder The folder.
   * @returns Returns what it keeps, or undefined for nothing.
   */
  private current(folder: FolderIdentity): StoredWorkspace | undefined {
    const kept: StoredWorkspace | undefined = this.workspaces.get(folder.key);
    if (kept !== undefined && kept.identity !== folder.identity) {
      logger.warn(
        'WorkspacePermissionStore',
        `Forgot the values accepted in ${folder.key}: it is not the folder they were accepted in`,
      );
      this.workspaces.delete(folder.key);
      this.persist();
      return undefined;
    }
    return kept;
  }

  /**
   * Keeps a folder's acceptances, and persists them.
   * @param folder The folder.
   * @param entries The values accepted.
   */
  private keep(folder: FolderIdentity, entries: ReadonlySet<string>): void {
    if (entries.size === 0) {
      this.workspaces.delete(folder.key);
    } else {
      this.workspaces.set(folder.key, { identity: folder.identity, accepted: new Set(entries) });
    }
    this.persist();
  }

  /**
   * Loads the persisted acceptances once, forgetting those for folders that no longer exist.
   */
  private ensureLoaded(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file(), 'utf8'));
      const workspaces: unknown =
        typeof raw === 'object' && raw !== null
          ? (raw as Record<string, unknown>)['workspaces']
          : null;
      if (typeof workspaces !== 'object' || workspaces === null) {
        return;
      }
      let dropped: boolean = false;
      for (const [key, value] of Object.entries(workspaces as Record<string, unknown>)) {
        const record: Record<string, unknown> =
          typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
        const identity: unknown = record['identity'];
        const entries: readonly string[] = strings(record['accepted']);
        if (
          isAbsolute(key) &&
          typeof identity === 'string' &&
          entries.length > 0 &&
          this.exists(key)
        ) {
          this.workspaces.set(key, {
            identity,
            accepted: new Set<string>(entries.slice(0, MAX_ACCEPTED)),
          });
        } else {
          dropped = true;
        }
      }
      if (dropped) {
        this.persist();
      }
    } catch {
      // A missing file is a fresh install; a corrupt one forgets, and nothing widens.
    }
  }

  /**
   * Persists the acceptances. Best-effort.
   */
  private persist(): void {
    const workspaces: Record<string, { readonly identity: string; readonly accepted: string[] }> =
      {};
    for (const [key, kept] of this.workspaces) {
      workspaces[key] = { identity: kept.identity, accepted: [...kept.accepted].sort() };
    }
    try {
      mkdirSync(dirname(this.file()), { recursive: true });
      writeFileSync(this.file(), JSON.stringify({ workspaces }), {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch (error: unknown) {
      logger.error('WorkspacePermissionStore', 'Failed to persist accepted permissions', error);
    }
  }

  /**
   * Gets the store file path under userData.
   * @returns Returns the absolute file path.
   */
  private file(): string {
    return join(app.getPath('userData'), STORE_FILE);
  }
}

/**
 * Reads the agent permissions a workspace's `.studio/workspace.json` holds, through the bounded reader
 * every committed `.studio` file goes through ({@link readStudioFile}) and the same defensive parser
 * every save goes through. A file that is missing, a link, or not a plain file of a sane size holds no
 * permissions; one that could not be read or parsed just now (a write in progress) answers undefined, so
 * the last good read stands in for it rather than its values being read as gone.
 * @param root The workspace root.
 * @returns Returns the permissions, or undefined when they could not be read just now.
 */
export function readWorkspacePermissions(root: string): WorkspacePermissionSettings | undefined {
  const read: StudioFileRead = readStudioFile(root, STUDIO_WORKSPACE_FILE);
  if (read.kind === 'failed') {
    return undefined;
  }
  if (read.kind !== 'read') {
    return {};
  }
  try {
    return parseWorkspace(JSON.parse(read.text)).permissions ?? {};
  } catch {
    return undefined;
  }
}

/**
 * Identifies a folder: its real path, and what tells it from another later made there — the folder's
 * device, inode and birth time, and for a Git checkout where its repository comes from.
 * @param root The folder.
 * @returns Returns the identity, or undefined when the folder does not exist.
 */
export function folderIdentity(root: string): FolderIdentity | undefined {
  try {
    const key: string = realpathSync(root);
    const stats: Stats = lstatSync(key);
    return {
      key,
      identity: `${stats.dev}:${stats.ino}:${Math.floor(stats.birthtimeMs)}|${repositoryOrigin(key)}`,
    };
  } catch {
    return undefined;
  }
}

/**
 * Reads where a Git checkout's repository comes from, without running Git: the origin's address from
 * `.git/config`, or for a worktree or submodule the `gitdir:` its `.git` file names.
 * @param root The folder's real path.
 * @returns Returns the origin, or an empty string for a folder that is not a checkout.
 */
function repositoryOrigin(root: string): string {
  const dotGit: string = join(root, '.git');
  try {
    const stats: Stats = lstatSync(dotGit);
    if (stats.isFile()) {
      return stats.size > 4096 ? 'checkout' : readFileSync(dotGit, 'utf8').trim();
    }
    if (!stats.isDirectory()) {
      return '';
    }
    const configPath: string = join(dotGit, 'config');
    const configStats: Stats = lstatSync(configPath);
    if (!configStats.isFile() || configStats.size > MAX_GIT_CONFIG_BYTES) {
      return 'checkout';
    }
    const config: string = readFileSync(configPath, 'utf8');
    const section: string = config.split(/^[ \t]*\[remote "origin"\][ \t]*$/m)[1] ?? '';
    const origin: string | undefined = /^[ \t]*url[ \t]*=([^\n]*)$/m.exec(
      section.split(/^[ \t]*\[/m)[0],
    )?.[1];
    return origin?.trim() ?? 'checkout';
  } catch {
    return '';
  }
}

/**
 * Makes a workspace's denied paths ones the write gate understands: an absolute path as it is, a bare
 * name as it is (matched as any segment), and a path relative to the workspace made absolute within it.
 * @param root The workspace root.
 * @param settings The workspace's settings.
 * @returns Returns the entries for the run's deny list.
 */
export function deniedPathsFor(root: string, settings: WorkspacePermissionSettings): string[] {
  return (settings.deniedWritePaths ?? []).map((path: string): string =>
    isAbsolute(path) || !/[\\/]/.test(path) ? path : resolve(root, path.split(/[\\/]/).join(sep)),
  );
}

/**
 * Reads a list of strings from an untrusted value.
 * @param value The value.
 * @returns Returns its non-empty strings.
 */
function strings(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry: unknown): entry is string => typeof entry === 'string' && entry !== '')
    : [];
}

/**
 * Defines one read of a workspace's file.
 */
interface WorkspaceRead {
  /**
   * Gets the settings read, or the last good read's when this one failed.
   */
  readonly settings: WorkspacePermissionSettings;

  /**
   * Gets a value indicating whether the file could not be read just now.
   */
  readonly transient: boolean;
}
