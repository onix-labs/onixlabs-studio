// The rows the workspace's Security & Permissions panel (#1167) shows for its lists: excluded commands,
// network hosts and write paths, each saying where it comes from and what can be done with it here.
// Pure, so the panel only orchestrates and the rules are specified on their own.

import type {
  AiPermissionGrant,
  AiWorkspaceExclusions,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import { hostEntry, NETWORK_PERMISSION } from '@shared/api/ai-types';
import { excludedCommandMatches } from '@shared/api/excluded-commands';

/**
 * Specifies what a row in one of the panel's lists can have done to it.
 *
 * - `remove`: take it out of this workspace's file (or the user's private list).
 * - `revoke`: forget a permission remembered from a prompt.
 * - `use-here`: accept a widening value the workspace's file holds, on this computer.
 * - `deny-here`: deny, in this workspace, something allowed in every workspace.
 * - `allow-again`: stop denying it in this workspace.
 * - `allow-shared`: allow the repository's shared excluded commands, as reviewed.
 */
export type RowAction =
  'remove' | 'revoke' | 'use-here' | 'deny-here' | 'allow-again' | 'allow-shared';

/**
 * Specifies what a row's value comes to in this workspace.
 *
 * - `allowed`: it applies, letting agents do more.
 * - `denied`: it applies, stopping agents.
 * - `waiting`: the workspace's file widens with it, and it is ignored until accepted here.
 * - `refused`: the workspace's file widens with it, but no workspace may: a write path outside the
 *   workspace, or a host pattern too wide. It is ignored, and only Settings can allow it.
 * - `ignored`: a write path the workspace's file allows. A workspace may allow none, so it never
 *   applies; extra write paths are set in Settings.
 */
export type RowStatus = 'allowed' | 'denied' | 'waiting' | 'refused' | 'ignored';

/**
 * Specifies where a row's value comes from, which decides what can be done with it.
 *
 * - `settings`: Settings, for every workspace.
 * - `development`: the built-in development hosts in Settings.
 * - `workspace`: this workspace's `.studio/workspace.json`, which travels with the repository.
 * - `private`: Studio's own data, for this user in this workspace.
 * - `remembered`: a permission remembered from a prompt for this workspace.
 */
export type RowSource = 'settings' | 'development' | 'workspace' | 'private' | 'remembered';

/**
 * Describes one row of a list.
 */
export interface ListRow {
  /**
   * Gets the row's stable identity.
   */
  readonly id: string;

  /**
   * Gets the value: a command pattern, a host or a path.
   */
  readonly value: string;

  /**
   * Gets what the value comes to here.
   */
  readonly status: RowStatus;

  /**
   * Gets where the value comes from.
   */
  readonly source: RowSource;

  /**
   * Gets what can be done with the row.
   */
  readonly actions: readonly RowAction[];

  /**
   * Gets the remembered grant the row shows, for a `remembered` row.
   */
  readonly grant?: AiPermissionGrant;
}

/**
 * Defines what the host list is built from.
 */
export interface HostSources {
  /**
   * Gets the built-in development hosts left on in Settings.
   */
  readonly development: readonly string[];

  /**
   * Gets the hosts Settings allows.
   */
  readonly allowed: readonly string[];

  /**
   * Gets the hosts Settings denies.
   */
  readonly denied: readonly string[];

  /**
   * Gets the workspace's own settings.
   */
  readonly settings: WorkspacePermissionSettings;

  /**
   * Gets the widening values that apply here.
   */
  readonly applying: readonly string[];

  /**
   * Gets the widening values no workspace may allow.
   */
  readonly refused: readonly string[];

  /**
   * Gets the permissions remembered for this workspace.
   */
  readonly grants: readonly AiPermissionGrant[];
}

/**
 * Defines what the write-path list is built from.
 */
export interface PathSources {
  /**
   * Gets the directories Settings allows writing to.
   */
  readonly allowed: readonly string[];

  /**
   * Gets the paths Settings denies writing to.
   */
  readonly denied: readonly string[];

  /**
   * Gets the workspace's own settings.
   */
  readonly settings: WorkspacePermissionSettings;
}

/**
 * Describes why a command does or does not run outside the sandbox here.
 */
export interface CommandExplanation {
  /**
   * Gets a value indicating whether the command runs outside the sandbox.
   */
  readonly unsandboxed: boolean;

  /**
   * Gets the row that decides it, or undefined when no excluded command matches.
   */
  readonly row?: ListRow;
}

/**
 * Builds the excluded-command rows: the global list, then this user's own for the workspace, then the
 * repository's shared one, which applies only once the user has allowed exactly it.
 * @param global The commands Settings excludes in every workspace.
 * @param lists The workspace's lists, or undefined before they are read.
 * @returns Returns the rows.
 */
export function exclusionRows(
  global: readonly string[],
  lists: AiWorkspaceExclusions | undefined,
): readonly ListRow[] {
  const reviewed: boolean = lists?.sharedReviewed ?? false;
  return [
    ...global.map((pattern: string): ListRow =>
      row('exclusion', pattern, 'allowed', 'settings', []),
    ),
    ...(lists?.private ?? []).map((pattern: string): ListRow =>
      row('exclusion', pattern, 'allowed', 'private', ['remove']),
    ),
    ...(lists?.shared ?? []).map((pattern: string): ListRow =>
      row(
        'exclusion',
        pattern,
        reviewed ? 'allowed' : 'waiting',
        'workspace',
        reviewed ? ['remove'] : ['allow-shared', 'remove'],
      ),
    ),
  ];
}

/**
 * Says why a command does or does not run outside the sandbox here: the first excluded command that
 * applies and matches it, or, failing that, one that would once allowed.
 * @param command The command line.
 * @param rows The excluded-command rows ({@link exclusionRows}).
 * @returns Returns the explanation.
 */
export function explainCommand(command: string, rows: readonly ListRow[]): CommandExplanation {
  const matching: readonly ListRow[] = rows.filter((candidate: ListRow): boolean =>
    excludedCommandMatches(command, candidate.value),
  );
  const applying: ListRow | undefined = matching.find(
    (candidate: ListRow): boolean => candidate.status === 'allowed',
  );
  if (applying !== undefined) {
    return { unsandboxed: true, row: applying };
  }
  return matching.length === 0 ? { unsandboxed: false } : { unsandboxed: false, row: matching[0] };
}

/**
 * Builds the host rows: what Settings allows (marked denied where this workspace denies it), what this
 * workspace allows and denies itself, the hosts remembered for it, and what Settings denies.
 * @param sources What the list is built from.
 * @returns Returns the rows.
 */
export function hostRows(sources: HostSources): readonly ListRow[] {
  const deniedHere: ReadonlySet<string> = new Set<string>(sources.settings.deniedHosts ?? []);
  const global: readonly ListRow[] = [
    ...sources.development.map((host: string): readonly [string, RowSource] => [
      host,
      'development',
    ]),
    ...sources.allowed.map((host: string): readonly [string, RowSource] => [host, 'settings']),
  ].map(([host, source]: readonly [string, RowSource]): ListRow =>
    deniedHere.has(host)
      ? row('host', host, 'denied', source, ['allow-again'])
      : row('host', host, 'allowed', source, ['deny-here']),
  );
  const shown: ReadonlySet<string> = new Set<string>([...sources.development, ...sources.allowed]);
  return [
    ...global,
    ...widening('host', sources.settings.allowedHosts ?? [], hostEntry, sources),
    ...(sources.settings.deniedHosts ?? [])
      .filter((host: string): boolean => !shown.has(host))
      .map((host: string): ListRow => row('host', host, 'denied', 'workspace', ['remove'])),
    ...sources.grants
      .filter((grant: AiPermissionGrant): boolean => grant.tool === NETWORK_PERMISSION)
      .map((grant: AiPermissionGrant): ListRow => ({
        ...row('host', grant.command ?? grant.key, 'allowed', 'remembered', ['revoke']),
        grant,
      })),
    ...sources.denied.map((host: string): ListRow => row('host', host, 'denied', 'settings', [])),
  ];
}

/**
 * Builds the write-path rows: what Settings allows and denies, then what this workspace denies, and any
 * write path its file allows, shown as ignored (a workspace may allow none).
 * @param sources What the list is built from.
 * @returns Returns the rows.
 */
export function pathRows(sources: PathSources): readonly ListRow[] {
  return [
    ...sources.allowed.map((path: string): ListRow => row('path', path, 'allowed', 'settings', [])),
    ...(sources.settings.allowedWritePaths ?? []).map((path: string): ListRow =>
      row('path', path, 'ignored', 'workspace', ['remove']),
    ),
    ...sources.denied.map((path: string): ListRow => row('path', path, 'denied', 'settings', [])),
    ...(sources.settings.deniedWritePaths ?? []).map((path: string): ListRow =>
      row('path', path, 'denied', 'workspace', ['remove']),
    ),
  ];
}

/**
 * Lists the remembered permissions for a workspace that are not hosts, which the host list shows.
 * @param grants Every remembered grant.
 * @param root The workspace root.
 * @returns Returns the workspace's grants.
 */
export function workspaceGrants(
  grants: readonly AiPermissionGrant[],
  root: string,
): readonly AiPermissionGrant[] {
  return grants.filter(
    (grant: AiPermissionGrant): boolean =>
      grant.workspaceRoot === root && grant.tool !== NETWORK_PERMISSION,
  );
}

/**
 * Builds the rows for values the workspace's file allows: each waiting until accepted here, or refused
 * outright when no workspace may allow it.
 * @param kind The list the rows are in.
 * @param values The values.
 * @param entry Names a value's acceptance.
 * @param state Which widening values apply here, and which no workspace may allow.
 * @returns Returns the rows.
 */
function widening(
  kind: string,
  values: readonly string[],
  entry: (value: string) => string,
  state: Pick<HostSources, 'applying' | 'refused'>,
): readonly ListRow[] {
  return values.map((value: string): ListRow => {
    if (state.refused.includes(entry(value))) {
      return row(kind, value, 'refused', 'workspace', ['remove']);
    }
    const accepted: boolean = state.applying.includes(entry(value));
    return row(
      kind,
      value,
      accepted ? 'allowed' : 'waiting',
      'workspace',
      accepted ? ['remove'] : ['use-here', 'remove'],
    );
  });
}

/**
 * Builds a row.
 * @param kind The list the row is in, part of its identity.
 * @param value The value.
 * @param status What it comes to here.
 * @param source Where it comes from.
 * @param actions What can be done with it.
 * @returns Returns the row.
 */
function row(
  kind: string,
  value: string,
  status: RowStatus,
  source: RowSource,
  actions: readonly RowAction[],
): ListRow {
  return {
    id: `${kind}\u0000${source}\u0000${status}\u0000${value}`,
    value,
    status,
    source,
    actions,
  };
}
