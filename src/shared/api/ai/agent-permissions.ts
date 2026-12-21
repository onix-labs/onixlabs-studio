// The agent permission model (#1158, #1168): the permissions a user sets a level for, the posture that
// sits over them, how a workspace's levels merge with the global ones, what each comes to at the gates,
// and how all of that becomes the posture and per-tool policies a run carries. Platform-neutral and
// pure, so Settings, the run request and the workspace's own Security & Permissions panel (#1167) read
// one model rather than three copies of it. The migration from earlier builds is beside it, in
// `agent-permission-migration.ts`.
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
import {
  COMMIT_EDIT_PREVIEW,
  CONTROL_CONTAINER,
  CREATE_FILE,
  CREATE_FOLDER,
  DELETE_BINARY_BYTES,
  DELETE_PATH,
  DELETE_RUN_CONFIGURATIONS,
  EDIT_ACTIVE_DOCUMENT,
  EDIT_DOCUMENT,
  INSERT_ACTIVE_DOCUMENT,
  INSERT_BINARY_BYTES,
  OPEN_TERMINAL,
  PATCH_BINARY_BYTES,
  PREVIEW_ACTIVE_DOCUMENT_EDIT,
  PROPOSE_MERGE_RESOLUTION,
  PULL_IMAGE,
  REMOVE_CONTAINER,
  REMOVE_IMAGE,
  REMOVE_VOLUME,
  RENAME_PATH,
  REPLACE_ACTIVE_DOCUMENT,
  REPLACE_DOCUMENT,
  RUN_ACTIVE_DOCUMENT,
  RUN_API_COLLECTION,
  RUN_CONTAINER,
  RUN_DATABASE_QUERY,
  SAVE_DOCUMENT,
  SAVE_RUN_CONFIGURATIONS,
  SCRIPT_API_REQUEST,
  WRITE_BINARY_ASSEMBLY,
  WRITE_TERMINAL_INPUT,
} from './ai-tool-surface';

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
 * Specifies how a permission is decided at the gate, which is what its outcome is worked out from.
 *
 * - `edits`: the file-editing tools, which Allow Edits (`auto-edits`) also allows.
 * - `shell`: the shell, which Auto-Allow Sandboxed Shell Commands also allows.
 * - `unsandboxed`: running outside the sandbox, whose Allowed only counts off Prompt All.
 * - `sandbox`: a part of the sandbox opened when a session starts, with no prompt of its own.
 * - `tool`: any other tool: its policy, then Allow All.
 */
export type PermissionGate = 'edits' | 'shell' | 'unsandboxed' | 'sandbox' | 'tool';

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
   * Gets a short, plain description of what the permission lets an agent do, and where it stops.
   */
  readonly description: string;

  /**
   * Gets the names the gates know the permission by: the tools it covers, or the name a permission
   * that is not a tool is decided under. Each level, Allowed included, is sent under these.
   */
  readonly tools: readonly string[];

  /**
   * Gets Studio's own tools that do the same kind of thing and are refused when the permission is
   * Denied. Allowed does not reach them: they keep asking, as they did before the permission existed,
   * so setting a level never lets more run unasked than it says.
   */
  readonly deniedAlso: readonly string[];

  /**
   * Gets the level the permission has until the user sets one.
   */
  readonly defaultLevel: PermissionLevel;

  /**
   * Gets how the permission is decided at the gate.
   */
  readonly gate: PermissionGate;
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
 * Defines what else, beside the posture and levels, decides what a permission comes to at the gate.
 */
export interface OutcomeContext {
  /**
   * Gets the tools denied outright that are not part of any permission (kept from an earlier build).
   */
  readonly deniedTools?: readonly string[];

  /**
   * Gets a value indicating whether Auto-Allow Sandboxed Shell Commands is on, which lets a shell
   * command that stays in the sandbox run without asking under every posture.
   */
  readonly autoAllowSandboxedShell?: boolean;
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
      'Create, change and overwrite files. Allowed also changes an open document without showing the change first. Studio’s own tools for creating, renaming, saving and changing files, run configurations and merge results still ask unless this is Denied, which refuses them too. For Codex, a file change is also decided under Run Outside the Sandbox, because Codex retries an approved change outside its sandbox without asking again.',
    tools: EDIT_TOOLS,
    deniedAlso: [
      EDIT_ACTIVE_DOCUMENT,
      INSERT_ACTIVE_DOCUMENT,
      REPLACE_ACTIVE_DOCUMENT,
      PREVIEW_ACTIVE_DOCUMENT_EDIT,
      COMMIT_EDIT_PREVIEW,
      EDIT_DOCUMENT,
      REPLACE_DOCUMENT,
      CREATE_FILE,
      CREATE_FOLDER,
      RENAME_PATH,
      PATCH_BINARY_BYTES,
      INSERT_BINARY_BYTES,
      DELETE_BINARY_BYTES,
      WRITE_BINARY_ASSEMBLY,
      SAVE_DOCUMENT,
      SAVE_RUN_CONFIGURATIONS,
      DELETE_RUN_CONFIGURATIONS,
      PROPOSE_MERGE_RESOLUTION,
    ],
    defaultLevel: 'allow',
    gate: 'edits',
  },
  {
    id: 'deleteFiles',
    label: 'Deleting Files',
    description: 'Delete a file or folder through Studio.',
    tools: [DELETE_PATH],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'tool',
  },
  {
    id: 'shell',
    label: 'Shell Commands',
    description:
      'Run a shell command inside the OS sandbox. Studio’s own tools that run things (terminals, documents, containers and images, API collections and scripts, database queries) still ask unless this is Denied, which refuses them too. For Codex, a command is also decided under Run Outside the Sandbox, because Codex retries an approved command outside its sandbox without asking again.',
    tools: ['Bash'],
    deniedAlso: [
      OPEN_TERMINAL,
      WRITE_TERMINAL_INPUT,
      RUN_ACTIVE_DOCUMENT,
      RUN_CONTAINER,
      CONTROL_CONTAINER,
      PULL_IMAGE,
      REMOVE_CONTAINER,
      REMOVE_IMAGE,
      REMOVE_VOLUME,
      RUN_API_COLLECTION,
      SCRIPT_API_REQUEST,
      RUN_DATABASE_QUERY,
    ],
    defaultLevel: 'ask',
    gate: 'shell',
  },
  {
    id: 'unsandboxed',
    label: 'Run Outside the Sandbox',
    description:
      'Run a shell command without the OS sandbox, so it can reach any file and any host. For Claude, nothing allowed for Shell Commands covers it, and Allowed counts only under Custom with File Edits Allowed, or under Allow All. Denied runs the command inside the sandbox instead. For Codex, every command and file change it asks about is decided here too: where this asks, you see the card for running outside the sandbox in place of the shell or edit card, and Denied declines them. Under Allow All with this Denied, Codex runs commands and edits inside its sandbox without asking, unless Shell Commands or File Edits is also Denied, in which case Codex can only read.',
    tools: [RUN_UNSANDBOXED],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'unsandboxed',
  },
  {
    id: 'webFetch',
    label: 'Fetch Web Pages',
    description:
      'Read a web page. Claude only: Codex has no such tool. Which hosts shell commands reach without asking is set by the host lists below. Codex cannot limit its network to some hosts: it has one switch, so any host list turns its network off.',
    tools: ['WebFetch'],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'tool',
  },
  {
    id: 'localNetwork',
    label: 'Local Network',
    description:
      'Let sandboxed commands bind and connect to ports on this machine, which reaches anything listening here. There is no prompt for it: Ask keeps it closed, except under Allow All while Run Outside the Sandbox is not Denied. Allowed opens it under every posture. Applies to Claude on macOS.',
    tools: [LOCAL_NETWORK],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'sandbox',
  },
  {
    id: 'dockerSocket',
    label: 'Docker Socket',
    description:
      "Let sandboxed commands reach the container engine, which can read and change whatever a container can mount. There is no prompt for it: Ask keeps it closed, except under Allow All while Run Outside the Sandbox is not Denied. Allowed opens it under every posture. Finds Docker Desktop's socket and DOCKER_HOST. Applies to Claude on macOS.",
    tools: [DOCKER_SOCKET],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'sandbox',
  },
  {
    id: 'certificateChecks',
    label: 'Certificate Checks',
    description:
      "Let sandboxed commands ask macOS's certificate trust service to check secure connections. Go tools such as gh, terraform and gcloud fail every request without it. It is also a way out of the sandbox that its network rules cannot see. There is no prompt for it: Ask keeps it closed, except under Allow All while Run Outside the Sandbox is not Denied. Allowed opens it under every posture. Applies to Claude on macOS.",
    tools: [CERTIFICATE_CHECKS],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'sandbox',
  },
  {
    id: 'webSearch',
    label: 'Web Search',
    description:
      'Search the web. For Codex only Denied has an effect: Codex never asks before it searches.',
    tools: ['WebSearch'],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'tool',
  },
  {
    id: 'codeHostWrites',
    label: 'Code-Host Writes',
    description:
      'Change things on the code host through Studio, such as opening an issue or re-running a check.',
    tools: [CODE_HOST_WRITES],
    deniedAlso: [],
    defaultLevel: 'ask',
    gate: 'tool',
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
 * Reads a stored posture, falling back to Prompt All for anything that is not one, so a corrupt value
 * is never read as more than the strictest posture.
 * @param value The stored value.
 * @returns Returns the posture.
 */
export function readPosture(value: unknown): AgentPosture {
  return POSTURES.includes(value as AgentPosture) ? (value as AgentPosture) : 'prompt';
}

/**
 * Reads a stored level, if it is one.
 * @param value The stored value.
 * @returns Returns the level, or undefined when the value is not one.
 */
export function readLevel(value: unknown): PermissionLevel | undefined {
  return LEVELS.includes(value as PermissionLevel) ? (value as PermissionLevel) : undefined;
}

/**
 * Picks the strictest of several levels: Denied over Ask over Allowed.
 * @param levels The levels.
 * @returns Returns the strictest.
 */
export function strictestLevel(levels: readonly PermissionLevel[]): PermissionLevel {
  if (levels.includes('deny')) {
    return 'deny';
  }
  return levels.includes('ask') ? 'ask' : 'allow';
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
 * Turns a posture and levels into what a run carries: the posture the gates read and the per-tool
 * policies. Custom with File Edits Allowed is today's `auto-edits`, so a fresh install's Custom behaves
 * exactly as Allow Edits did (D1). Prompt All sends no Allowed (D4), except for a part of the sandbox,
 * which has no prompt to fall back on. A Denied permission also refuses Studio's own tools of its kind.
 * @param posture The posture; anything that is not one is read as Prompt All.
 * @param levels Every permission's level.
 * @param deniedTools Tools denied outright that are not part of any permission.
 * @returns Returns the run's posture and per-tool policies.
 */
export function runPermissions(
  posture: AgentPosture,
  levels: PermissionLevels,
  deniedTools: readonly string[] = [],
): RunPermissions {
  const read: AgentPosture = readPosture(posture);
  const toolPolicies: Record<string, AiToolPolicy> = {};
  // Why: the list comes from stored settings, which a hand edit can leave as anything at all.
  for (const tool of Array.isArray(deniedTools) ? (deniedTools as readonly unknown[]) : []) {
    if (typeof tool === 'string' && tool !== '') {
      toolPolicies[tool] = 'deny';
    }
  }
  for (const permission of AGENT_PERMISSIONS) {
    const sent: AiToolPolicy = sentPolicy(read, permission, levels[permission.id]);
    if (sent === 'ask') {
      continue;
    }
    for (const tool of sent === 'deny'
      ? [...permission.tools, ...permission.deniedAlso]
      : permission.tools) {
      toolPolicies[tool] = sent;
    }
  }
  return { permissionPosture: wirePosture(read, levels), toolPolicies };
}

/**
 * Works out what a permission comes to at the gate — whether an agent goes ahead, asks, or is refused
 * — from exactly what a run carries and the rules the gates apply to it, so what Settings says can
 * never be more than what the gates do. A remembered permission can still let a prompt be skipped.
 * @param posture The posture.
 * @param levels Every permission's level.
 * @param id The permission.
 * @param context What else decides it.
 * @returns Returns `deny`, `ask` or `allow`.
 */
export function permissionOutcome(
  posture: AgentPosture,
  levels: PermissionLevels,
  id: AgentPermissionId,
  context: OutcomeContext = {},
): PermissionLevel {
  const run: RunPermissions = runPermissions(posture, levels, context.deniedTools);
  const permission: AgentPermission = permissionById(id);
  const policy: AiToolPolicy = strictestLevel(
    permission.tools.map((tool: string): AiToolPolicy => run.toolPolicies[tool] ?? 'ask'),
  );
  const wire: AiPermissionPosture = run.permissionPosture;
  if (policy === 'deny') {
    return 'deny';
  }
  switch (permission.gate) {
    case 'edits':
      return wire !== 'prompt' || policy === 'allow' ? 'allow' : 'ask';
    case 'shell':
      return context.autoAllowSandboxedShell === true || wire === 'auto-all' || policy === 'allow'
        ? 'allow'
        : 'ask';
    case 'unsandboxed':
      return wire === 'auto-all' || (wire !== 'prompt' && policy === 'allow') ? 'allow' : 'ask';
    case 'sandbox':
      return policy === 'allow' ||
        (wire === 'auto-all' && run.toolPolicies[RUN_UNSANDBOXED] !== 'deny')
        ? 'allow'
        : 'ask';
    default:
      return wire === 'auto-all' || policy === 'allow' ? 'allow' : 'ask';
  }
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
  return readLevel((stored as Record<string, unknown>)[id]);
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
    return permission.gate === 'sandbox' ? 'allow' : 'ask';
  }
  // Allowed file edits travel as the posture, `auto-edits`, which is also what lets a document edit
  // skip its preview; sending them as policies as well would only change the audit log's wording.
  return permission.gate === 'edits' ? 'ask' : 'allow';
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
