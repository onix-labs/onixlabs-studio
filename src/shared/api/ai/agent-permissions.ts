// The agent permission model (#1158, #1168): the permissions a user sets a level for, the posture that
// sits over them, how a workspace's levels merge with the global ones, the order a decision is made in,
// and how all of that becomes the posture and per-tool policies a run carries. Platform-neutral and
// pure, so Settings, the run request and the workspace's own Security & Permissions panel (#1167) read
// one model rather than three copies of it.
//
// The run request keeps the shape the gates and harnesses already read — a posture of `prompt`,
// `auto-edits` or `auto-all` and a sparse map of per-tool policies — so a level reaches every harness
// without a protocol change. This file is the only place that knows how one becomes the other.

import { AiPermissionPosture, AiToolPolicy } from './ai-run-types';
import {
  CERTIFICATE_CHECKS,
  CODE_HOST_WRITES,
  DOCKER_SOCKET,
  LOCAL_NETWORK,
  RUN_UNSANDBOXED,
} from './ai-tool-policy';
import { DELETE_PATH } from './ai-tool-surface';

/**
 * Specifies the posture every agent answers to, chosen on the Mission Control ribbon (D1).
 *
 * - `prompt` (Prompt All): everything that is not Denied asks, an explicit Allowed included (D4).
 * - `custom` (Custom): each permission's own level decides.
 * - `auto-all` (Allow All): everything that is not Denied is allowed, running outside the sandbox
 *   included. The fixed boundaries still hold.
 */
export type AgentPosture = 'prompt' | 'custom' | 'auto-all';

/**
 * Specifies a permission's level: Allowed, Ask or Denied. The stored values are the per-tool policy
 * values the gates read, so a level needs no translation on its way to a run.
 */
export type PermissionLevel = AiToolPolicy;

/**
 * Identifies one permission of the model (the design note's P1–P9, with Certificate Checks beside the
 * other parts of the sandbox a command can be let into).
 */
export type AgentPermissionId =
  | 'fileEdits'
  | 'deleteFiles'
  | 'shell'
  | 'unsandboxed'
  | 'webFetch'
  | 'localNetwork'
  | 'dockerSocket'
  | 'certificateChecks'
  | 'webSearch'
  | 'codeHostWrites';

/**
 * Describes one permission: what it is called, what it covers and which per-tool policies carry it to a
 * run.
 */
export interface AgentPermission {
  /**
   * Gets the permission's stable identity, the key its level is stored under.
   */
  readonly id: AgentPermissionId;

  /**
   * Gets the permission's name, as the Settings table shows it.
   */
  readonly label: string;

  /**
   * Gets a short, plain description of what the permission lets an agent do.
   */
  readonly description: string;

  /**
   * Gets the names the gates know the permission by: the tools it covers, or the name a permission
   * that is not a tool is decided under.
   */
  readonly tools: readonly string[];

  /**
   * Gets the level the permission has until the user sets one.
   */
  readonly defaultLevel: PermissionLevel;

  /**
   * Gets a value indicating whether the permission opens part of the OS sandbox when a session starts,
   * rather than being asked about at the moment of use. Such a permission has no prompt, so its Ask
   * keeps it closed, and an explicit Allowed opens it under every posture (ruled on #1162).
   */
  readonly opensSandbox: boolean;
}

/**
 * Defines the level of each permission, every one present.
 */
export type PermissionLevels = Readonly<Record<AgentPermissionId, PermissionLevel>>;

/**
 * Defines the levels as stored: only those the user set, so a later change to a default reaches
 * everyone who never chose.
 */
export type StoredPermissionLevels = Readonly<Partial<Record<AgentPermissionId, PermissionLevel>>>;

/**
 * Defines what a run carries to the gates: the posture they read and the per-tool policies.
 */
export interface RunPermissions {
  /**
   * Gets the posture the gates decide by.
   */
  readonly permissionPosture: AiPermissionPosture;

  /**
   * Gets the per-tool policies, sparse: a tool with no entry asks.
   */
  readonly toolPolicies: Readonly<Record<string, AiToolPolicy>>;
}

/**
 * Defines the outcome of a migration from the per-tool policies and three postures of earlier builds.
 */
export interface MigratedPermissions {
  /**
   * Gets the posture the user now has.
   */
  readonly posture: AgentPosture;

  /**
   * Gets the levels the user now has, only those that differ from the defaults.
   */
  readonly levels: StoredPermissionLevels;
}

/**
 * The file-editing tools, which File Edits covers as one permission.
 */
const EDIT_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

/**
 * The permissions, in the order Settings lists them: what an agent does to files, then to the shell
 * and the sandbox, then beyond the machine.
 */
export const AGENT_PERMISSIONS: readonly AgentPermission[] = [
  {
    id: 'fileEdits',
    label: 'File Edits',
    description:
      "Create, change and overwrite files, and change an open document without showing the change first. Studio's own tools for creating and renaming files still ask.",
    tools: EDIT_TOOLS,
    defaultLevel: 'allow',
    opensSandbox: false,
  },
  {
    id: 'deleteFiles',
    label: 'Deleting Files',
    description: 'Delete a file or folder through Studio.',
    tools: [DELETE_PATH],
    defaultLevel: 'ask',
    opensSandbox: false,
  },
  {
    id: 'shell',
    label: 'Shell Commands',
    description: 'Run a shell command inside the OS sandbox.',
    tools: ['Bash'],
    defaultLevel: 'ask',
    opensSandbox: false,
  },
  {
    id: 'unsandboxed',
    label: 'Run Outside the Sandbox',
    description:
      'Run a shell command without the OS sandbox, so it can reach any file and any host. Nothing allowed for shell commands covers it. Denied runs the command inside the sandbox instead.',
    tools: [RUN_UNSANDBOXED],
    defaultLevel: 'ask',
    opensSandbox: false,
  },
  {
    id: 'webFetch',
    label: 'Fetch Web Pages',
    description:
      'Read a web page. Which hosts shell commands reach without asking is set by the host lists below. Codex cannot limit its network to some hosts: it has one switch, so any host list turns its network off.',
    tools: ['WebFetch'],
    defaultLevel: 'ask',
    opensSandbox: false,
  },
  {
    id: 'localNetwork',
    label: 'Local Network',
    description:
      'Let sandboxed commands bind and connect to ports on this machine, which reaches anything listening here. There is no prompt for it: Ask keeps it closed, except under Allow All while Run Outside the Sandbox is not Denied. Allowed opens it under every posture. Applies to Claude on macOS.',
    tools: [LOCAL_NETWORK],
    defaultLevel: 'ask',
    opensSandbox: true,
  },
  {
    id: 'dockerSocket',
    label: 'Docker Socket',
    description:
      "Let sandboxed commands reach the container engine, which can read and change whatever a container can mount. There is no prompt for it: Ask keeps it closed, except under Allow All while Run Outside the Sandbox is not Denied. Allowed opens it under every posture. Finds Docker Desktop's socket and DOCKER_HOST. Applies to Claude on macOS.",
    tools: [DOCKER_SOCKET],
    defaultLevel: 'ask',
    opensSandbox: true,
  },
  {
    id: 'certificateChecks',
    label: 'Certificate Checks',
    description:
      "Let sandboxed commands ask macOS's certificate trust service to check secure connections. Go tools such as gh, terraform and gcloud fail every request without it. It is also a way out of the sandbox that its network rules cannot see. There is no prompt for it: Ask keeps it closed, except under Allow All while Run Outside the Sandbox is not Denied. Allowed opens it under every posture. Applies to Claude on macOS.",
    tools: [CERTIFICATE_CHECKS],
    defaultLevel: 'ask',
    opensSandbox: true,
  },
  {
    id: 'webSearch',
    label: 'Web Search',
    description: 'Search the web.',
    tools: ['WebSearch'],
    defaultLevel: 'ask',
    opensSandbox: false,
  },
  {
    id: 'codeHostWrites',
    label: 'Code-Host Writes',
    description:
      'Change things on the code host through Studio, such as opening an issue or re-running a check.',
    tools: [CODE_HOST_WRITES],
    defaultLevel: 'ask',
    opensSandbox: false,
  },
];

/**
 * The levels a stored value may hold.
 */
const LEVELS: readonly PermissionLevel[] = ['allow', 'ask', 'deny'];

/**
 * The postures a stored value may hold.
 */
const POSTURES: readonly AgentPosture[] = ['prompt', 'custom', 'auto-all'];

/**
 * Reads a stored posture, falling back to Prompt All for anything that is not one.
 * @param value The stored value.
 * @returns Returns the posture.
 */
export function readPosture(value: unknown): AgentPosture {
  return POSTURES.includes(value as AgentPosture) ? (value as AgentPosture) : 'prompt';
}

/**
 * Merges a workspace's levels over the global ones (§2: each permission has a global default, which a
 * workspace can override), filling every permission neither sets with its default. Anything stored
 * that is not a permission or not a level is ignored, so a hand-edited value cannot widen anything.
 * @param global The levels set in Settings.
 * @param workspace The levels a workspace overrides, or absent for none.
 * @returns Returns every permission's level.
 */
export function mergePermissionLevels(global: unknown, workspace?: unknown): PermissionLevels {
  const levels: Record<string, PermissionLevel> = {};
  for (const permission of AGENT_PERMISSIONS) {
    levels[permission.id] =
      storedLevel(workspace, permission.id) ??
      storedLevel(global, permission.id) ??
      permission.defaultLevel;
  }
  return levels as PermissionLevels;
}

/**
 * Decides what an agent's use of a permission comes to, in the design note's order (§3): Denied, then
 * the posture's end (Prompt All asks, Allow All allows), then the permission's level. The fixed
 * boundaries come before all of this and a remembered grant after it; both are the gates' business.
 * @param posture The posture.
 * @param levels Every permission's level.
 * @param id The permission.
 * @returns Returns `deny`, `ask` or `allow`.
 */
export function decidePermission(
  posture: AgentPosture,
  levels: PermissionLevels,
  id: AgentPermissionId,
): PermissionLevel {
  const level: PermissionLevel = levels[id];
  const permission: AgentPermission = permissionById(id);
  if (level === 'deny') {
    return 'deny';
  }
  if (posture === 'prompt') {
    return permission.opensSandbox && level === 'allow' ? 'allow' : 'ask';
  }
  if (posture === 'auto-all') {
    // Allow All gives away a part of the sandbox only because it could leave the sandbox anyway, so
    // with leaving Denied an Ask stays closed (ruled on #1162).
    return permission.opensSandbox && level === 'ask' && levels.unsandboxed === 'deny'
      ? 'ask'
      : 'allow';
  }
  return level;
}

/**
 * Turns a posture and levels into what a run carries: the posture the gates read and the per-tool
 * policies. Custom with File Edits Allowed is today's `auto-edits`, so a fresh install's Custom behaves
 * exactly as Allow Edits did (D1). Prompt All sends no Allowed (D4), except for a permission that opens
 * part of the sandbox, which has no prompt to fall back on.
 * @param posture The posture.
 * @param levels Every permission's level.
 * @returns Returns the run's posture and per-tool policies.
 */
export function runPermissions(posture: AgentPosture, levels: PermissionLevels): RunPermissions {
  const toolPolicies: Record<string, AiToolPolicy> = {};
  for (const permission of AGENT_PERMISSIONS) {
    const sent: AiToolPolicy = sentPolicy(posture, permission, levels[permission.id]);
    if (sent !== 'ask') {
      for (const tool of permission.tools) {
        toolPolicies[tool] = sent;
      }
    }
  }
  return { permissionPosture: wirePosture(posture, levels), toolPolicies };
}

/**
 * Carries the settings of an earlier build — three postures and a policy per tool — into a posture and
 * levels, without changing what any agent may do (§6):
 *
 * - Allow Edits becomes Custom with File Edits Allowed: the same behaviour.
 * - Prompt All stays Prompt All, unless an explicit Allow was set on a permission with a prompt. Prompt
 *   All no longer honours one (D4), so that user moves to Custom with the same levels, which is exactly
 *   what they had: everything not Allowed asks.
 * - Allow All stays Allow All.
 * - The four edit tools become File Edits at the strictest of their policies; every other tool's policy
 *   becomes its permission's level.
 * @param posture The stored posture.
 * @param policies The stored per-tool policies.
 * @returns Returns the posture and the levels that differ from the defaults.
 */
export function migratePermissions(posture: unknown, policies: unknown): MigratedPermissions {
  const stored: Readonly<Record<string, PermissionLevel>> = storedPolicies(policies);
  // An unset posture is the default, Prompt All, and is migrated as one.
  const legacy: unknown = posture === 'auto-edits' ? posture : readPosture(posture);
  const promptWithAllow: boolean =
    legacy === 'prompt' &&
    AGENT_PERMISSIONS.some(
      (permission: AgentPermission): boolean =>
        !permission.opensSandbox &&
        permission.tools.some((tool: string): boolean => stored[tool] === 'allow'),
    );
  const migrated: AgentPosture =
    legacy === 'auto-edits' || promptWithAllow ? 'custom' : readPosture(legacy);
  const levels: Partial<Record<AgentPermissionId, PermissionLevel>> = {};
  for (const permission of AGENT_PERMISSIONS) {
    // Under Prompt All a tool with no policy asked, and Custom must keep it asking; elsewhere an unset
    // tool has the permission's default, which for File Edits is what Allow Edits did.
    const unset: PermissionLevel = promptWithAllow ? 'ask' : permission.defaultLevel;
    const level: PermissionLevel = strictest(
      permission.tools.map((tool: string): PermissionLevel => stored[tool] ?? unset),
    );
    if (level !== permission.defaultLevel) {
      levels[permission.id] = level;
    }
  }
  return { posture: migrated, levels };
}

/**
 * Finds a permission by its identity.
 * @param id The permission.
 * @returns Returns the permission.
 */
function permissionById(id: AgentPermissionId): AgentPermission {
  return AGENT_PERMISSIONS.find((permission: AgentPermission): boolean => permission.id === id)!;
}

/**
 * Reads one permission's level from a stored map, if it holds a valid one.
 * @param stored The stored map.
 * @param id The permission.
 * @returns Returns the level, or undefined when none is stored.
 */
function storedLevel(stored: unknown, id: AgentPermissionId): PermissionLevel | undefined {
  if (typeof stored !== 'object' || stored === null) {
    return undefined;
  }
  const value: unknown = (stored as Record<string, unknown>)[id];
  return LEVELS.includes(value as PermissionLevel) ? (value as PermissionLevel) : undefined;
}

/**
 * Decides the policy a run carries for one permission.
 * @param posture The posture.
 * @param permission The permission.
 * @param level Its level.
 * @returns Returns the policy, `ask` meaning none is sent.
 */
function sentPolicy(
  posture: AgentPosture,
  permission: AgentPermission,
  level: PermissionLevel,
): AiToolPolicy {
  if (level !== 'allow') {
    return level;
  }
  if (posture === 'prompt') {
    return permission.opensSandbox ? 'allow' : 'ask';
  }
  // Allowed file edits travel as the posture, `auto-edits`, which is also what lets a document edit
  // skip its preview; sending them as policies as well would only change the audit log's wording.
  return permission.id === 'fileEdits' ? 'ask' : 'allow';
}

/**
 * Decides the posture a run carries.
 * @param posture The posture.
 * @param levels Every permission's level.
 * @returns Returns the posture the gates read.
 */
function wirePosture(posture: AgentPosture, levels: PermissionLevels): AiPermissionPosture {
  if (posture === 'custom') {
    return levels.fileEdits === 'allow' ? 'auto-edits' : 'prompt';
  }
  return posture;
}

/**
 * Reads the stored per-tool policies of an earlier build, dropping anything malformed and every Ask,
 * which an earlier build never kept but treated as no policy at all.
 * @param policies The stored value.
 * @returns Returns the policies.
 */
function storedPolicies(policies: unknown): Readonly<Record<string, PermissionLevel>> {
  if (typeof policies !== 'object' || policies === null || Array.isArray(policies)) {
    return {};
  }
  const result: Record<string, PermissionLevel> = {};
  for (const [tool, value] of Object.entries(policies as Record<string, unknown>)) {
    if (value === 'allow' || value === 'deny') {
      result[tool] = value;
    }
  }
  return result;
}

/**
 * Picks the strictest of several levels: Denied over Ask over Allowed.
 * @param levels The levels.
 * @returns Returns the strictest.
 */
function strictest(levels: readonly PermissionLevel[]): PermissionLevel {
  if (levels.includes('deny')) {
    return 'deny';
  }
  return levels.includes('ask') ? 'ask' : 'allow';
}
