// A workspace's own layer of agent permissions (#1167): the levels, hosts and write paths a workspace
// sets in its `.studio/workspace.json`, and how they combine with the global ones from Settings.
//
// The file travels with the checkout, so anyone who can commit to the repository writes it, and so can
// an agent working in it. It is therefore never trusted to widen anything on its own:
//
// - What narrows (a stricter level, a denied host, a denied write path) always applies.
// - What widens (a level less strict than the global one, an allowed host, an allowed write path) applies
//   only once this computer's user has accepted that exact value for that folder. The acceptances are
//   kept in Studio's own data folder, never in the repository, and the main process hands back only
//   those that apply (none at all in a folder the user has not trusted).
//
// Platform-neutral and pure: the renderer merges the levels into a run's permissions with it, the main
// process narrows every run with it again, and the workspace panel explains it with it.

import { sanitizeNetworkLocations } from '../network-locations';
import { AiPermissionPosture, AiToolPolicy } from './ai-run-types';
import {
  AGENT_PERMISSIONS,
  AgentPermission,
  AgentPermissionId,
  PermissionLevel,
  PermissionLevels,
  readLevel,
  RunPermissions,
  StoredPermissionLevels,
} from './agent-permissions';
import { hasHiddenCharacter, normaliseWritePath } from './workspace-permission-safety';

/**
 * Defines the agent permissions a workspace sets for itself, as `.studio/workspace.json` holds them
 * under `permissions`. Every field is optional; a workspace that sets nothing has none.
 */
export interface WorkspacePermissionSettings {
  /**
   * Gets the levels this workspace sets in place of the global ones, only those it sets.
   */
  readonly levels?: StoredPermissionLevels;

  /**
   * Gets the hosts agents in this workspace reach without asking, beyond the global lists.
   */
  readonly allowedHosts?: readonly string[];

  /**
   * Gets the hosts agents in this workspace may never reach.
   */
  readonly deniedHosts?: readonly string[];

  /**
   * Gets write paths an older file allows. A workspace may no longer allow any write path: such an entry
   * never reaches a run, accepted or not, and is read only so the panel can show it as ignored and
   * remove it. Extra write paths are set in Settings.
   */
  readonly allowedWritePaths?: readonly string[];

  /**
   * Gets the paths agents here may never write to: absolute, relative to the workspace, or a bare name
   * matched anywhere (`.env`).
   */
  readonly deniedWritePaths?: readonly string[];
}

/**
 * Defines a workspace's layer as a run reads it: its settings, and which of the values that widen apply
 * on this computer.
 */
export interface WorkspacePermissionLayer {
  /**
   * Gets the workspace's settings, as read from its file.
   */
  readonly settings: WorkspacePermissionSettings;

  /**
   * Gets the widening values ({@link wideningEntries}) that apply: those this computer's user accepted
   * for the folder, and none while the folder is not trusted.
   */
  readonly applying: readonly string[];
}

/**
 * Specifies which layer a permission's level comes from.
 */
export type LevelSource = 'global' | 'workspace';

/**
 * Describes how one permission's level is reached in a workspace: the global level, the workspace's,
 * and which one wins.
 */
export interface WorkspaceLevel {
  /**
   * Gets the permission.
   */
  readonly id: AgentPermissionId;

  /**
   * Gets the global level from Settings, the permission's default where Settings sets none.
   */
  readonly global: PermissionLevel;

  /**
   * Gets the level the workspace sets, or undefined where it uses the global one.
   */
  readonly workspace: PermissionLevel | undefined;

  /**
   * Gets the level agents in the workspace answer to.
   */
  readonly effective: PermissionLevel;

  /**
   * Gets the layer the effective level comes from.
   */
  readonly source: LevelSource;

  /**
   * Gets a value indicating whether the workspace's level would widen the global one and has not been
   * accepted on this computer, so it is ignored.
   */
  readonly waiting: boolean;

  /**
   * Gets a value indicating whether the workspace's level would widen a permission only Settings may
   * widen ({@link isSettingsOnly}), so it is ignored, accepted or not.
   */
  readonly ignored: boolean;
}

/**
 * The most entries one list may hold, bounding what a committed file can make Studio read.
 */
const MAX_ENTRIES: number = 200;

/**
 * The longest write path accepted.
 */
const MAX_PATH_LENGTH: number = 1024;

/**
 * How strict each level is, so two can be compared.
 */
const STRICTNESS: Readonly<Record<PermissionLevel, number>> = { allow: 0, ask: 1, deny: 2 };

/**
 * Names the widening value that a workspace sets a permission to a level that is not Denied.
 * @param id The permission.
 * @param level The level.
 * @returns Returns the entry an acceptance is kept under.
 */
export function levelEntry(id: AgentPermissionId, level: PermissionLevel): string {
  return `level:${id}:${level}`;
}

/**
 * Names the widening value that a workspace allows a host.
 * @param host The host pattern.
 * @returns Returns the entry an acceptance is kept under.
 */
export function hostEntry(host: string): string {
  return `host:${host}`;
}

/**
 * Determines whether one level lets an agent do more than another.
 * @param level The level.
 * @param than The level it is compared with.
 * @returns Returns true when `level` is less strict than `than`.
 */
export function isWider(level: PermissionLevel, than: PermissionLevel): boolean {
  return STRICTNESS[level] < STRICTNESS[than];
}

/**
 * Determines whether a path is absolute on any platform Studio runs on, without Node's `path`, so the
 * renderer can check it too.
 * @param path The path.
 * @returns Returns true for `/x`, `C:\x`, `C:/x` and `\\server\x`.
 */
export function isAbsoluteAnywhere(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/**
 * Reads a workspace's permissions out of its file, keeping only what is well formed: known permissions
 * at known levels, hosts the sandbox accepts, allowed write paths that are absolute, and bounded lists.
 * Anything else is dropped, never guessed at.
 * @param raw The `permissions` value from the file, never trusted.
 * @returns Returns the settings, or undefined when there are none.
 */
export function parseWorkspacePermissions(raw: unknown): WorkspacePermissionSettings | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const record: Record<string, unknown> = raw as Record<string, unknown>;
  const levels: StoredPermissionLevels = parseLevels(record['levels']);
  const settings: WorkspacePermissionSettings = compactWorkspacePermissions({
    levels,
    allowedHosts: sanitizeHosts(record['allowedHosts']),
    deniedHosts: sanitizeHosts(record['deniedHosts']),
    allowedWritePaths: sanitizePaths(record['allowedWritePaths'], true),
    deniedWritePaths: sanitizePaths(record['deniedWritePaths'], false),
  });
  return Object.keys(settings).length === 0 ? undefined : settings;
}

/**
 * Drops the empty parts of a workspace's settings, so a workspace that sets nothing writes nothing.
 * @param settings The settings.
 * @returns Returns the settings with only the parts that hold something.
 */
export function compactWorkspacePermissions(
  settings: WorkspacePermissionSettings,
): WorkspacePermissionSettings {
  const levels: StoredPermissionLevels = settings.levels ?? {};
  return {
    ...(Object.keys(levels).length === 0 ? {} : { levels }),
    ...nonEmpty('allowedHosts', settings.allowedHosts),
    ...nonEmpty('deniedHosts', settings.deniedHosts),
    ...nonEmpty('allowedWritePaths', settings.allowedWritePaths),
    ...nonEmpty('deniedWritePaths', settings.deniedWritePaths),
  };
}

/**
 * Determines whether only Settings may widen a permission: one whose Allowed reaches outside the
 * sandbox (Run Outside the Sandbox, and the parts of the sandbox a command can be let through: Local
 * Network, Docker Socket and Certificate Checks). What then runs is decided, use by use, by files the
 * repository controls (its package scripts, `node_modules/.bin`, a container mounting `/`), so the
 * repository's own file may narrow these but never widen them, accepted or not.
 * @param id The permission.
 * @returns Returns true when only Settings may widen it.
 */
export function isSettingsOnly(id: AgentPermissionId): boolean {
  const gate: string | undefined = AGENT_PERMISSIONS.find(
    (permission: AgentPermission): boolean => permission.id === id,
  )?.gate;
  return gate === 'unsandboxed' || gate === 'sandbox';
}

/**
 * Lists the values in a workspace's settings that could widen what agents may do, each named as its
 * acceptance is kept: every level that is not Denied (whether it widens depends on the global level at
 * the time) and every allowed host. Allowed write paths are not among them: they never apply.
 * @param settings The settings.
 * @returns Returns the entries.
 */
export function wideningEntries(settings: WorkspacePermissionSettings | undefined): string[] {
  if (settings === undefined) {
    return [];
  }
  const levels: string[] = AGENT_PERMISSIONS.flatMap((permission: AgentPermission): string[] => {
    const level: PermissionLevel | undefined = readLevel(settings.levels?.[permission.id]);
    // Why: a permission only Settings may widen is never a value to accept, so none is ever kept.
    return level === undefined || level === 'deny' || isSettingsOnly(permission.id)
      ? []
      : [levelEntry(permission.id, level)];
  });
  return [...levels, ...(settings.allowedHosts ?? []).map(hostEntry)];
}

/**
 * Works out each permission's level in a workspace: the workspace's own where it is as strict as the
 * global one or stricter, or where this computer's user accepted it; otherwise the global one, the
 * workspace's being ignored. So a committed file can narrow but never widen by itself.
 * @param global Every permission's global level.
 * @param layer The workspace's layer, or undefined for none.
 * @returns Returns every permission, in the catalogue's order.
 */
export function resolveWorkspaceLevels(
  global: PermissionLevels,
  layer: WorkspacePermissionLayer | undefined,
): readonly WorkspaceLevel[] {
  return AGENT_PERMISSIONS.map((permission: AgentPermission): WorkspaceLevel => {
    const id: AgentPermissionId = permission.id;
    const globalLevel: PermissionLevel = global[id];
    const workspace: PermissionLevel | undefined = readLevel(layer?.settings.levels?.[id]);
    if (workspace === undefined) {
      return {
        id,
        global: globalLevel,
        workspace,
        effective: globalLevel,
        source: 'global',
        waiting: false,
        ignored: false,
      };
    }
    if (isSettingsOnly(id) && isWider(workspace, globalLevel)) {
      return {
        id,
        global: globalLevel,
        workspace,
        effective: globalLevel,
        source: 'global',
        waiting: false,
        ignored: true,
      };
    }
    const accepted: boolean =
      !isWider(workspace, globalLevel) ||
      (layer?.applying ?? []).includes(levelEntry(id, workspace));
    return accepted
      ? {
          id,
          global: globalLevel,
          workspace,
          effective: workspace,
          source: 'workspace',
          waiting: false,
          ignored: false,
        }
      : {
          id,
          global: globalLevel,
          workspace,
          effective: globalLevel,
          source: 'global',
          waiting: true,
          ignored: false,
        };
  });
}

/**
 * Works out the levels agents in a workspace answer to ({@link resolveWorkspaceLevels}).
 * @param global Every permission's global level.
 * @param layer The workspace's layer, or undefined for none.
 * @returns Returns every permission's level.
 */
export function workspaceLevels(
  global: PermissionLevels,
  layer: WorkspacePermissionLayer | undefined,
): PermissionLevels {
  const levels: Record<string, PermissionLevel> = {};
  for (const resolved of resolveWorkspaceLevels(global, layer)) {
    levels[resolved.id] = resolved.effective;
  }
  return levels as PermissionLevels;
}

/**
 * Narrows what a run carries by a workspace's levels, never widening it: a Denied level denies its
 * tools (and Studio's own tools of its kind), and an Ask level takes back any Allowed its tools were
 * sent with, and File Edits' `auto-edits`. The main process applies this to every run in a workspace
 * whatever the window sent, so a level the repository narrows holds even before the window has read it.
 * @param run What the run carries.
 * @param levels The workspace's stored levels, never trusted.
 * @returns Returns what the run carries, narrowed.
 */
export function narrowRunPermissions(run: RunPermissions, levels: unknown): RunPermissions {
  const parsed: StoredPermissionLevels = parseLevels(levels);
  const toolPolicies: Record<string, AiToolPolicy> = { ...run.toolPolicies };
  let permissionPosture: AiPermissionPosture = run.permissionPosture;
  for (const permission of AGENT_PERMISSIONS) {
    const level: PermissionLevel | undefined = parsed[permission.id];
    if (level === undefined || level === 'allow') {
      continue;
    }
    if (permission.gate === 'edits' && permissionPosture === 'auto-edits') {
      permissionPosture = 'prompt';
    }
    if (level === 'deny') {
      for (const tool of [...permission.tools, ...permission.deniedAlso]) {
        toolPolicies[tool] = 'deny';
      }
      continue;
    }
    for (const tool of permission.tools) {
      if (toolPolicies[tool] === 'allow') {
        delete toolPolicies[tool];
      }
    }
  }
  return { permissionPosture, toolPolicies };
}

/**
 * Reads stored levels, keeping known permissions at known levels.
 * @param value The stored value, never trusted.
 * @returns Returns the levels set.
 */
function parseLevels(value: unknown): StoredPermissionLevels {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  const levels: Partial<Record<AgentPermissionId, PermissionLevel>> = {};
  for (const permission of AGENT_PERMISSIONS) {
    // Why: only the object's own fields, so `__proto__` or `constructor` in the file means nothing.
    const level: PermissionLevel | undefined = Object.hasOwn(value, permission.id)
      ? readLevel((value as Record<string, unknown>)[permission.id])
      : undefined;
    if (level !== undefined) {
      levels[permission.id] = level;
    }
  }
  return levels;
}

/**
 * Cleans a list of write paths: strings of a sane length with no hidden characters, normalised (`.` and
 * `..` resolved, so a path is what it reads as), each once; for allowed paths, only absolute ones, since
 * a directory outside the workspace has no other meaning. A relative path that climbs out of the
 * workspace is dropped.
 * @param value The stored value, never trusted.
 * @param requireAbsolute Whether only absolute paths are kept.
 * @returns Returns the paths.
 */
function sanitizePaths(value: unknown, requireAbsolute: boolean): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const paths: string[] = value
    .filter(
      (entry: unknown): entry is string =>
        typeof entry === 'string' && entry.length <= MAX_PATH_LENGTH,
    )
    .map((entry: string): string | undefined => normaliseWritePath(entry))
    .filter(
      (entry: string | undefined): entry is string =>
        entry !== undefined && (!requireAbsolute || isAbsoluteAnywhere(entry)),
    );
  return bounded([...new Set<string>(paths)]);
}

/**
 * Cleans a list of hosts: the patterns the sandbox accepts, none holding a hidden character, each once.
 * @param value The stored value, never trusted.
 * @returns Returns the hosts.
 */
function sanitizeHosts(value: unknown): readonly string[] {
  return bounded(
    sanitizeNetworkLocations(
      Array.isArray(value)
        ? value.filter(
            (entry: unknown): boolean => typeof entry !== 'string' || !hasHiddenCharacter(entry),
          )
        : value,
    ),
  );
}

/**
 * Bounds a list to {@link MAX_ENTRIES}.
 * @param list The list.
 * @returns Returns at most the first {@link MAX_ENTRIES} entries.
 */
function bounded(list: readonly string[]): readonly string[] {
  return list.slice(0, MAX_ENTRIES);
}

/**
 * Builds a one-field object for a list that holds something, or an empty one.
 * @param key The field.
 * @param list The list.
 * @returns Returns the object to spread.
 */
function nonEmpty(
  key: keyof Omit<WorkspacePermissionSettings, 'levels'>,
  list: readonly string[] | undefined,
): Partial<WorkspacePermissionSettings> {
  return list === undefined || list.length === 0 ? {} : { [key]: list };
}
