// The migration from the permission settings of earlier builds (#1168, the design note's §6): three
// postures and a policy per tool, into a posture and a level per permission. Its one rule is that no
// agent may do anything after it without asking that it had to ask for before; where the new model
// cannot say exactly what the old settings did, it says something stricter.

import {
  AGENT_PERMISSIONS,
  AgentPermission,
  AgentPermissionId,
  AgentPosture,
  PermissionLevel,
  readLevel,
  readPosture,
  StoredPermissionLevels,
  strictestLevel,
} from './agent-permissions';

/**
 * Defines what an earlier build stored, and what this build may already have stored beside it.
 */
export interface LegacyPermissions {
  /**
   * Gets the stored posture: `prompt`, `auto-edits`, `auto-all`, or anything else.
   */
  readonly posture: unknown;

  /**
   * Gets the stored per-tool policies.
   */
  readonly policies: unknown;

  /**
   * Gets levels already stored by this build, before the policies were written again by an earlier one
   * (a downgrade and an upgrade).
   */
  readonly levels?: unknown;

  /**
   * Gets tools already stored as denied by this build.
   */
  readonly deniedTools?: unknown;
}

/**
 * Defines the outcome of a migration.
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

  /**
   * Gets the tools denied outright that are not part of any permission, so that no Deny is lost.
   */
  readonly deniedTools: readonly string[];
}

/**
 * Carries the settings of an earlier build into a posture and levels (§6):
 *
 * - Allow Edits becomes Custom with File Edits Allowed: the same behaviour.
 * - Allow All stays Allow All, and Prompt All stays Prompt All unless an Allow was set that Prompt All
 *   honoured (D4 stops it honouring one). That user moves to Custom with the same levels, except that
 *   File Edits and Run Outside the Sandbox go no higher than Ask: under Prompt All a document edit was
 *   always previewed and a run outside the sandbox always asked, and Custom with them Allowed would do
 *   neither.
 * - The four edit tools become File Edits at the strictest of their policies; a hosting write's Deny
 *   becomes Code-Host Writes Denied; any other tool's Deny is kept as it is.
 * - Levels this build already stored are merged with the migrated ones at the strictest.
 * @param legacy What was stored.
 * @returns Returns the posture, the levels that differ from the defaults, and the kept denials.
 */
export function migratePermissions(legacy: LegacyPermissions): MigratedPermissions {
  const policies: Readonly<Record<string, PermissionLevel>> = storedPolicies(legacy.policies);
  // An unset posture is the default, Prompt All, and is migrated as one.
  const posture: unknown =
    legacy.posture === 'auto-edits' ? 'auto-edits' : readPosture(legacy.posture);
  const promptWithAllow: boolean = posture === 'prompt' && honouredAllow(policies);
  const levels: Partial<Record<AgentPermissionId, PermissionLevel>> = {};
  for (const permission of AGENT_PERMISSIONS) {
    const already: PermissionLevel | undefined = readLevel(levelOf(legacy.levels, permission.id));
    const migrated: PermissionLevel = migratedLevel(permission, policies, promptWithAllow);
    const level: PermissionLevel =
      already === undefined ? migrated : strictestLevel([migrated, already]);
    if (level !== permission.defaultLevel) {
      levels[permission.id] = level;
    }
  }
  return {
    posture: posture === 'auto-edits' || promptWithAllow ? 'custom' : readPosture(posture),
    levels,
    deniedTools: keptDenials(policies, legacy.deniedTools),
  };
}

/**
 * Determines whether Prompt All honoured any of the stored Allows: every tool's Allow but those of
 * running outside the sandbox, which Prompt All always asked about, and the parts of the sandbox, which
 * Prompt All still opens.
 * @param policies The stored policies.
 * @returns Returns true when one was honoured.
 */
function honouredAllow(policies: Readonly<Record<string, PermissionLevel>>): boolean {
  return AGENT_PERMISSIONS.some(
    (permission: AgentPermission): boolean =>
      permission.gate !== 'unsandboxed' &&
      permission.gate !== 'sandbox' &&
      permission.tools.some((tool: string): boolean => policies[tool] === 'allow'),
  );
}

/**
 * Works out one permission's level from the stored policies.
 * @param permission The permission.
 * @param policies The stored policies.
 * @param promptWithAllow Whether a Prompt All user is moving to Custom.
 * @returns Returns the level.
 */
function migratedLevel(
  permission: AgentPermission,
  policies: Readonly<Record<string, PermissionLevel>>,
  promptWithAllow: boolean,
): PermissionLevel {
  // Under Prompt All a tool with no policy asked, and Custom must keep it asking; elsewhere an unset
  // tool has the permission's default, which for File Edits is what Allow Edits did.
  const unset: PermissionLevel = promptWithAllow ? 'ask' : permission.defaultLevel;
  const own: PermissionLevel[] = permission.tools.map(
    (tool: string): PermissionLevel => policies[tool] ?? unset,
  );
  if (permission.id === 'codeHostWrites') {
    own.push(...hostingDenials(policies));
  }
  const level: PermissionLevel = strictestLevel(own);
  const capped: boolean =
    promptWithAllow && (permission.gate === 'edits' || permission.gate === 'unsandboxed');
  return capped ? strictestLevel([level, 'ask']) : level;
}

/**
 * Lists a Deny for each hosting write that had one of its own, which Code-Host Writes now covers.
 * @param policies The stored policies.
 * @returns Returns a Denied level per such write.
 */
function hostingDenials(policies: Readonly<Record<string, PermissionLevel>>): PermissionLevel[] {
  return Object.entries(policies)
    .filter(
      ([tool, level]: [string, PermissionLevel]): boolean =>
        isHostingTool(tool) && level === 'deny',
    )
    .map((): PermissionLevel => 'deny');
}

/**
 * Keeps every Deny of a tool that no permission covers, beside any this build already kept.
 * @param policies The stored policies.
 * @param stored The denials already stored.
 * @returns Returns the denied tools, each once.
 */
function keptDenials(
  policies: Readonly<Record<string, PermissionLevel>>,
  stored: unknown,
): readonly string[] {
  const covered: ReadonlySet<string> = new Set<string>(
    AGENT_PERMISSIONS.flatMap((permission: AgentPermission): readonly string[] => permission.tools),
  );
  const kept: Set<string> = new Set<string>(
    Array.isArray(stored)
      ? stored.filter((tool: unknown): tool is string => typeof tool === 'string' && tool !== '')
      : [],
  );
  for (const [tool, level] of Object.entries(policies)) {
    if (level === 'deny' && tool !== '' && !covered.has(tool) && !isHostingTool(tool)) {
      kept.add(tool);
    }
  }
  return [...kept];
}

/**
 * Determines whether a tool is one of the code host's: a typed hosting operation or a hosting plugin's
 * own tool.
 * @param tool The tool's name.
 * @returns Returns true when it is.
 */
function isHostingTool(tool: string): boolean {
  return tool.startsWith('hosting_') || tool.startsWith('hosting:');
}

/**
 * Reads one entry of a stored level map.
 * @param stored The stored map.
 * @param id The permission.
 * @returns Returns the stored value, unchecked.
 */
function levelOf(stored: unknown, id: AgentPermissionId): unknown {
  return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
    ? (stored as Record<string, unknown>)[id]
    : undefined;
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
