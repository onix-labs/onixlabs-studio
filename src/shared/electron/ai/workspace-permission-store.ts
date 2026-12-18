import { app } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type {
  AiWorkspacePermissions,
  WorkspacePermissionLayer,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import { hostEntry, wideningEntries, writePathEntry } from '@shared/api/ai-types';
import { parseWorkspace, STUDIO_DIR, STUDIO_WORKSPACE_FILE } from '@shared/api/studio';
import { logger } from '@shared/electron/logger';

/**
 * The file (under userData) the acceptances live in.
 */
const STORE_FILE: string = 'agent-workspace-permissions.json';

/**
 * The most acceptances kept for one workspace, bounding the file.
 */
const MAX_ACCEPTED: number = 1000;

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
 * Keeps, in Studio's own data folder, which widening values of each workspace's own agent permissions
 * this computer's user accepted (#1167), and reads the permissions themselves from the workspace's
 * `.studio/workspace.json`.
 *
 * The file is committed, so a clone, a pull or an agent's edit can change it: what it narrows applies
 * at once, and what it widens only once the user here accepted that exact value for that folder, and
 * only while the folder is trusted. An acceptance lasts until the user takes the value back in the
 * panel, so a branch without the value and a branch with it can be switched between; a value the user
 * never accepted waits however it arrives. Best-effort like the other agent stores: a corrupt or
 * unwritable file forgets, which only ever narrows.
 */
export class WorkspacePermissionStore {
  /**
   * Holds each workspace's accepted values, by root.
   */
  private accepted: Map<string, Set<string>> = new Map<string, Set<string>>();

  /**
   * Tracks whether the persisted acceptances have been loaded.
   */
  private loaded: boolean = false;

  /**
   * Initializes a new instance of the {@link WorkspacePermissionStore} class.
   * @param readSettings Reads a workspace's permissions; injected so the store is testable without one.
   */
  public constructor(
    private readonly readSettings: (
      root: string,
    ) => WorkspacePermissionSettings = readWorkspacePermissions,
  ) {}

  /**
   * Reads a workspace's permissions, and which of its widening values apply here.
   * @param root The workspace root.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the workspace's permissions.
   */
  public describe(root: string, trusted: boolean): AiWorkspacePermissions {
    this.ensureLoaded();
    const settings: WorkspacePermissionSettings = this.readSettings(root);
    const kept: ReadonlySet<string> = this.accepted.get(root) ?? new Set<string>();
    // In the file's order, so the panel lists them as the file does.
    const accepted: readonly string[] = wideningEntries(settings).filter((entry: string): boolean =>
      kept.has(entry),
    );
    return {
      workspaceRoot: root,
      trusted,
      settings,
      accepted,
      applying: trusted ? accepted : [],
    };
  }

  /**
   * Gets a workspace's layer as a run reads it.
   * @param root The workspace root.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the layer.
   */
  public layer(root: string, trusted: boolean): WorkspacePermissionLayer {
    const described: AiWorkspacePermissions = this.describe(root, trusted);
    return { settings: described.settings, applying: described.applying };
  }

  /**
   * Gets the lists a workspace adds to a run.
   * @param root The workspace root.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the lists.
   */
  public runLists(root: string, trusted: boolean): WorkspaceRunLists {
    const layer: WorkspacePermissionLayer = this.layer(root, trusted);
    const applying: ReadonlySet<string> = new Set<string>(layer.applying);
    return {
      deniedHosts: layer.settings.deniedHosts ?? [],
      allowedHosts: (layer.settings.allowedHosts ?? []).filter((host: string): boolean =>
        applying.has(hostEntry(host)),
      ),
      deniedWritePaths: (layer.settings.deniedWritePaths ?? []).map((path: string): string =>
        deniedPathFor(root, path),
      ),
      allowedWritePaths: (layer.settings.allowedWritePaths ?? []).filter(
        (path: string): boolean => isAbsolute(path) && applying.has(writePathEntry(path)),
      ),
    };
  }

  /**
   * Accepts, or stops accepting, widening values for a workspace. Only values the file holds right now
   * are accepted, so an acceptance never waits for a value to arrive; and nothing is accepted for a
   * folder the user has not trusted. Stopping always succeeds.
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
    const present: ReadonlySet<string> = new Set<string>(wideningEntries(this.readSettings(root)));
    const entries: Set<string> = new Set<string>(this.accepted.get(root) ?? []);
    for (const entry of strings(forget)) {
      entries.delete(entry);
    }
    const accepting: readonly string[] = strings(accept);
    if (!trusted && accepting.length > 0) {
      logger.warn('WorkspacePermissionStore', `Refused to accept values for untrusted ${root}`);
    }
    for (const entry of trusted ? accepting : []) {
      if (present.has(entry) && entries.size < MAX_ACCEPTED) {
        entries.add(entry);
      } else if (!present.has(entry)) {
        logger.warn(
          'WorkspacePermissionStore',
          `Ignored accepting ${entry}: the file no longer holds it`,
        );
      }
    }
    if (entries.size === 0) {
      this.accepted.delete(root);
    } else {
      this.accepted.set(root, entries);
    }
    this.persist();
    return this.describe(root, trusted);
  }

  /**
   * Loads the persisted acceptances once.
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
      for (const [root, value] of Object.entries(workspaces as Record<string, unknown>)) {
        const entries: readonly string[] = strings(
          typeof value === 'object' && value !== null
            ? (value as Record<string, unknown>)['accepted']
            : undefined,
        );
        if (isAbsolute(root) && entries.length > 0) {
          this.accepted.set(root, new Set<string>(entries.slice(0, MAX_ACCEPTED)));
        }
      }
    } catch {
      // A missing file is a fresh install; a corrupt one forgets, and nothing widens.
    }
  }

  /**
   * Persists the acceptances. Best-effort.
   */
  private persist(): void {
    const workspaces: Record<string, { readonly accepted: readonly string[] }> = {};
    for (const [root, entries] of this.accepted) {
      workspaces[root] = { accepted: [...entries].sort() };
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
 * Reads the agent permissions a workspace's `.studio/workspace.json` holds, through the same defensive
 * parser every save goes through.
 * @param root The workspace root.
 * @returns Returns the permissions, empty when there is no file or it cannot be read.
 */
export function readWorkspacePermissions(root: string): WorkspacePermissionSettings {
  if (!isAbsolute(root)) {
    return {};
  }
  try {
    // Read synchronously, as the other agent stores are: a small file, once per run.
    const text: string = readFileSync(join(root, STUDIO_DIR, STUDIO_WORKSPACE_FILE), 'utf8');
    return parseWorkspace(JSON.parse(text)).permissions ?? {};
  } catch {
    return {};
  }
}

/**
 * Makes a denied path one the write gate understands: an absolute path as it is, a bare name as it is
 * (matched as any segment), and a path relative to the workspace made absolute within it.
 * @param root The workspace root.
 * @param path The denied path as the file holds it.
 * @returns Returns the entry for the run's deny list.
 */
function deniedPathFor(root: string, path: string): string {
  if (isAbsolute(path) || !/[\\/]/.test(path)) {
    return path;
  }
  return resolve(root, path.split(/[\\/]/).join(sep));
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
