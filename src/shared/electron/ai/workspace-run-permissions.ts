import type {
  AiPermissionModel,
  RunPermissions,
  WorkspacePermissionLayer,
  WorkspacePermissionSettings,
} from '@shared/api/ai-types';
import {
  mergePermissionLevels,
  narrowRunPermissions,
  readPosture,
  runPermissions,
  strictestRun,
  workspaceLevels,
} from '@shared/api/ai-types';
import { logger } from '@shared/electron/logger';
import {
  deniedPathsFor,
  WorkspacePermissionStore,
  WorkspaceRunLists,
  WorkspaceRunSnapshot,
} from './workspace-permission-store';

/**
 * Defines what a run's workspaces make of its permissions (#1167).
 */
export interface WorkspaceRunPermissions {
  /**
   * Gets the posture and per-tool policies the run carries.
   */
  readonly run: RunPermissions;

  /**
   * Gets the hosts and write paths the workspaces add.
   */
  readonly lists: WorkspaceRunLists;
}

/**
 * Defines what the window sent, and where the run is made.
 */
export interface WorkspaceRunRequest {
  /**
   * Gets the posture and policies the window sent, already checked.
   */
  readonly requested: RunPermissions;

  /**
   * Gets what the window worked them out from, never trusted, or undefined when it did not say.
   */
  readonly model: AiPermissionModel | undefined;

  /**
   * Gets the run's root, or null for none.
   */
  readonly root: string | null;

  /**
   * Gets a value indicating whether the user trusts the run's root.
   */
  readonly trusted: boolean;

  /**
   * Determines whether a folder is an open workspace root or inside one.
   */
  readonly isOpen: (path: string) => boolean;
}

/**
 * The lists a run with no workspace gets: none.
 */
const NO_LISTS: WorkspaceRunLists = {
  deniedHosts: [],
  allowedHosts: [],
  deniedWritePaths: [],
  allowedWritePaths: [],
};

/**
 * Works out a run's permissions from its workspaces, in the main process, whatever the window sent:
 *
 * - The run's own workspace's file is read once. What it narrows applies; what it widens applies only
 *   as the store says (accepted here, still in the file, the same folder, trusted, not too wide).
 * - Every open workspace holding the run's root (a nested folder or a worktree) narrows it too.
 * - When the window says what it worked the run out from, the main process works it out again with the
 *   workspace as it reads it, and the run carries the stricter of the two: a window holding an old
 *   acceptance cannot widen a run past what applies now.
 *
 * A file that cannot be read costs the run nothing it would widen; the failure is logged.
 * @param store The workspace permission store.
 * @param request What the window sent, and where the run is made.
 * @returns Returns the run's permissions and the lists the workspaces add.
 */
export function workspaceRunPermissions(
  store: WorkspacePermissionStore,
  request: WorkspaceRunRequest,
): WorkspaceRunPermissions {
  if (request.root === null) {
    return { run: request.requested, lists: NO_LISTS };
  }
  const root: string = request.root;
  let own: WorkspaceRunSnapshot | undefined;
  let containing: readonly (WorkspacePermissionSettings & { readonly root: string })[] = [];
  try {
    own = store.snapshot(root, request.trusted);
    containing = store.containing(root, request.isOpen);
  } catch (error: unknown) {
    logger.error(
      'WorkspaceRunPermissions',
      "Could not read the workspace's own permissions",
      error,
    );
  }
  const narrowing: readonly unknown[] = [
    own?.permissions.settings.levels,
    ...containing.map((settings: WorkspacePermissionSettings): unknown => settings.levels),
  ];
  const narrow: (run: RunPermissions) => RunPermissions = (run: RunPermissions): RunPermissions =>
    narrowing.reduce(
      (narrowed: RunPermissions, levels: unknown): RunPermissions =>
        narrowRunPermissions(narrowed, levels),
      run,
    );
  const layer: WorkspacePermissionLayer | undefined =
    own === undefined
      ? undefined
      : { settings: own.permissions.settings, applying: own.permissions.applying };
  const recomputed: RunPermissions | undefined = recompute(request.model, layer);
  const narrowed: RunPermissions = narrow(request.requested);
  return {
    run: recomputed === undefined ? narrowed : strictestRun(narrowed, narrow(recomputed)),
    lists: {
      deniedHosts: [
        ...(own?.lists.deniedHosts ?? []),
        ...containing.flatMap(
          (settings: WorkspacePermissionSettings): readonly string[] => settings.deniedHosts ?? [],
        ),
      ],
      allowedHosts: own?.lists.allowedHosts ?? [],
      deniedWritePaths: [
        ...(own?.lists.deniedWritePaths ?? []),
        ...containing.flatMap(
          (settings: WorkspacePermissionSettings & { readonly root: string }): string[] =>
            deniedPathsFor(settings.root, settings),
        ),
      ],
      allowedWritePaths: own?.lists.allowedWritePaths ?? [],
    },
  };
}

/**
 * Works a run's permissions out again from what the window says it started from, with the workspace's
 * layer as the main process reads it.
 * @param model What the window says, never trusted.
 * @param layer The workspace's layer.
 * @returns Returns the run's permissions, or undefined when the window said nothing usable.
 */
function recompute(
  model: AiPermissionModel | undefined,
  layer: WorkspacePermissionLayer | undefined,
): RunPermissions | undefined {
  if (typeof model !== 'object' || model === null) {
    return undefined;
  }
  const denied: readonly string[] = Array.isArray(model.deniedTools)
    ? (model.deniedTools as readonly unknown[]).filter(
        (tool: unknown): tool is string => typeof tool === 'string' && tool !== '',
      )
    : [];
  return runPermissions(
    readPosture(model.posture),
    workspaceLevels(mergePermissionLevels(model.levels), layer),
    denied,
  );
}
