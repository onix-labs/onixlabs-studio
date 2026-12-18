// How Studio's permission settings decide what an ACP agent may do — and, first, whether it may run.
//
// ⛔ An ACP agent is not confined. It runs its own tools in its own process with the user's full
// rights, and it asks its client only when its own mode says to. So nothing it asks is a boundary:
// it is a courtesy the agent may stop extending. That decides the shape of this file.
//
// - **Whether a turn runs at all** ({@link refuseTurn}). Until the agent process itself is sandboxed,
//   a turn runs only under the Allow All posture, only once the user has acknowledged on the
//   connection that the agent runs with their full rights, and never where Studio has promised
//   something an unconfined agent cannot keep: a chat turn's read-only, a terminal's or a tool view's
//   own-tools-only, an untrusted folder's settings left alone.
// - **What the agent asks about** ({@link decideToolCall}) is still decided, for the day the gate is
//   relaxed and because a Deny must hold under any posture. A command is asked under Studio's
//   "Run outside the sandbox" permission with the command itself as the detail — never under `Bash`,
//   whose grants are for a sandboxed shell. A change names its files and is refused when any lies
//   outside the write area. A fetch names its host and is held to the network lists. Anything else is
//   named for the agent, not by the agent: an agent's own title never becomes a permission's name.
// - **A grant answers the one request.** This harness picks the agent's "allow once" option, never
//   "allow always", because "always" would let the agent stop asking. An agent that offers no "once"
//   option is refused.

import { isWriteDenied, isWriteWithinRoots } from './confinement';
import type { TurnRequest } from './protocol';

/**
 * The permission a command an agent runs is asked under: Studio's permission to run outside the
 * sandbox, because that is what an ACP agent's command is. Kept in step with Studio's
 * `RUN_UNSANDBOXED`; a harness shares no code with the app.
 */
export const RUN_UNSANDBOXED: string = 'Run outside the sandbox';

/**
 * The shell's gateable name. Not asked under — a grant for a sandboxed shell must not cover an
 * unsandboxed one — but a Deny on it still refuses an agent's command.
 */
const SHELL_TOOL: string = 'Bash';

/**
 * The name the Web Fetch permission's level is sent under, which decides an agent's fetch as it
 * decides Studio's own.
 */
const FETCH_POLICY: string = 'WebFetch';

/**
 * The prefix of the permissions only an ACP agent asks under. Studio remembers a grant for one for the
 * session at most (`UNCONFINED_AGENT_PERMISSION_PREFIX`).
 */
export const PERMISSION_PREFIX: string = 'ACP: ';

/**
 * The permission an agent's change to files is asked under. ACP-specific, so a remembered "Always" for
 * another harness's `Edit` — which that harness confines — never covers it.
 */
export const CHANGE_FILES: string = `${PERMISSION_PREFIX}change files`;

/**
 * The permission an agent's deletion of files is asked under, apart from changes: losing a file is not
 * the same decision as editing one.
 */
export const DELETE_FILES: string = `${PERMISSION_PREFIX}delete files`;

/**
 * The permission an agent's fetch is asked under. ACP-specific, so a grant is remembered for the
 * session at most and never becomes a tool-wide "Always" for another harness's `WebFetch`.
 */
export const FETCH_TOOL: string = `${PERMISSION_PREFIX}fetch web pages`;

/**
 * The Studio tools a file change stands for — the File Edits permission's tools — whose policies decide
 * it together.
 */
const FILE_CHANGE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

/**
 * The tool the Delete Files permission (P2) is sent under, so its level decides an agent's deletion as
 * it decides Studio's own. Kept in step with Studio's `DELETE_PATH`.
 */
const DELETE_TOOL: string = 'delete_path';

/**
 * The hosts a cloud machine answers its own metadata on, credentials included. No agent fetch reaches
 * one, whatever the lists say.
 */
const METADATA_HOSTS: ReadonlySet<string> = new Set<string>([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata',
  'metadata.google.internal',
  'metadata.azure.com',
]);

/**
 * Names the permission for an action no setting covers: the agent's own kind of tool, or a mode
 * change. Named for the agent the user configured, never by the agent's own title, so an agent cannot
 * borrow the name of something the user already allowed.
 * @param agent The agent's name, as the connection's command resolved it.
 * @returns Returns the name.
 */
export function agentActionName(agent: string): string {
  return `${PERMISSION_PREFIX}${agent} action`;
}

/**
 * What this harness answers a permission request with, before or instead of asking the user.
 */
export type Decision =
  | { readonly kind: 'accept'; readonly source: 'policy' | 'posture' | 'read' }
  | { readonly kind: 'decline'; readonly reason: string }
  | { readonly kind: 'ask'; readonly tool: string; readonly detail: string };

/**
 * What an agent's permission request says it would do, as far as Studio can check it.
 */
export interface ToolRequest {
  /**
   * Gets the tool call's kind (`read`, `edit`, `execute`, …).
   */
  readonly kind: string;

  /**
   * Gets the tool call's title, which the agent chose.
   */
  readonly title: string;

  /**
   * Gets the command an `execute` call runs, from its raw input, or null when it named none.
   */
  readonly command: string | null;

  /**
   * Gets the URL a `fetch` call fetches, from its raw input, or null when it named none.
   */
  readonly url: string | null;

  /**
   * Gets the files the call names: its locations and its diffs.
   */
  readonly paths: readonly string[];

  /**
   * Gets the agent's name, for the permission an uncovered action is asked under.
   */
  readonly agent: string;
}

/**
 * One of the choices an agent offers with a permission request.
 */
export interface PermissionOption {
  /**
   * Gets the id the answer names.
   */
  readonly optionId: string;

  /**
   * Gets what the choice does: allow or reject, once or always.
   */
  readonly kind: string;
}

/**
 * Decides whether a turn may run at all, and says why not.
 * @param turn The turn.
 * @param acknowledged Whether the user acknowledged, on the connection, that the agent runs with their
 * full rights.
 * @returns Returns why the turn is refused, or null when it may run.
 */
export function refuseTurn(turn: TurnRequest, acknowledged: boolean): string | null {
  if (turn.projectSettings === false) {
    return (
      "This folder isn't trusted. An ACP agent reads the folder's own settings and tools, and " +
      "Studio can't stop it, so it doesn't run here. Trust the folder to use this agent in it."
    );
  }
  if (turn.surface === 'terminal') {
    return "An ACP agent can't be kept to the terminal's tools, so it doesn't run in a terminal.";
  }
  if (turn.builtInTools === 'none') {
    return "An ACP agent can't be kept to this view's tools, so it doesn't run here.";
  }
  if (turn.mode === 'chat') {
    return "An ACP agent can't be kept read-only, so it doesn't run in chat mode. Switch to agent mode.";
  }
  if (!acknowledged) {
    return (
      'This agent runs with your full user rights, and Studio can\'t sandbox it. Turn on "Runs With ' +
      'Your Full Rights" for this configuration in Settings › AI to use it.'
    );
  }
  if (turn.permissionPosture !== 'auto-all') {
    return (
      "Studio can't sandbox this agent or see what it does without asking, so asking you first " +
      "wouldn't protect you. It only runs when your agent posture is Allow All."
    );
  }
  return null;
}

/**
 * Decides a permission request from what the agent says the tool does. ACP names a tool's kind rather
 * than the tool: `execute` runs a command outside any sandbox, `edit` and `move` change files,
 * `delete` removes them, `fetch` reaches a host. A read or a search is allowed, because Studio never
 * gates reading; anything else is asked under the agent's name, since no setting covers it.
 * @param turn The turn.
 * @param request What the request says it would do.
 * @returns Returns the decision.
 */
export function decideToolCall(turn: TurnRequest, request: ToolRequest): Decision {
  switch (request.kind) {
    case 'read':
    case 'search':
      return { kind: 'accept', source: 'read' };
    case 'execute':
      return decideCommand(turn, request.command);
    case 'edit':
    case 'move':
      return decideChange(turn, request.paths, CHANGE_FILES);
    case 'delete':
      return decideChange(turn, request.paths, DELETE_FILES);
    case 'fetch':
      return decideFetch(turn, request.url);
    default:
      return turn.permissionPosture === 'auto-all'
        ? { kind: 'accept', source: 'posture' }
        : { kind: 'ask', tool: agentActionName(request.agent), detail: request.title };
  }
}

/**
 * Decides a command the agent would run. It runs outside any sandbox, so it is decided as Studio
 * decides one: under "Run outside the sandbox", for that exact command — a grant for the sandboxed
 * shell never covers it, and a Deny on either refuses it.
 * @param turn The turn.
 * @param command The command, or null when the agent did not say.
 * @returns Returns the decision.
 */
export function decideCommand(turn: TurnRequest, command: string | null): Decision {
  if (command === null || command.trim().length === 0) {
    return { kind: 'decline', reason: "Blocked: the agent didn't say what command it would run." };
  }
  const blocked: string | undefined = (turn.blockedCommands ?? []).find((entry: string): boolean =>
    isBlocked(command, entry),
  );
  if (blocked !== undefined) {
    return { kind: 'decline', reason: `Blocked: \`${blocked}\` is on your blocked commands.` };
  }
  for (const tool of [SHELL_TOOL, RUN_UNSANDBOXED]) {
    if (turn.toolPolicies[tool] === 'deny') {
      return { kind: 'decline', reason: `Blocked: ${tool} is set to Deny in your agent settings.` };
    }
  }
  // As Studio's gate counts it: an Allowed level for running outside the sandbox stands only off Prompt
  // All, which asks for everything not Denied.
  if (turn.toolPolicies[RUN_UNSANDBOXED] === 'allow' && turn.permissionPosture !== 'prompt') {
    return { kind: 'accept', source: 'policy' };
  }
  if (turn.permissionPosture === 'auto-all') {
    return { kind: 'accept', source: 'posture' };
  }
  return { kind: 'ask', tool: RUN_UNSANDBOXED, detail: command };
}

/**
 * Determines whether a command is one a blocked-command entry names: the entry's words begin the
 * command, or one of the commands it chains. An entry may end in `:*` or ` *` in Bash rule syntax.
 * @param command The command.
 * @param entry The blocked-command entry.
 * @returns Returns true when the entry blocks the command.
 */
function isBlocked(command: string, entry: string): boolean {
  const prefix: string = entry.replace(/(:\*| \*)$/, '').trim();
  if (prefix.length === 0) {
    return false;
  }
  return command
    .split(/[;&|\n]/)
    .map((part: string): string => part.trim())
    .some((part: string): boolean => part === prefix || part.startsWith(`${prefix} `));
}

/**
 * Decides a change to files: every file it names must be inside the write area and off the denied
 * paths, and a change that names none is refused, because there is nothing to check.
 * @param turn The turn.
 * @param paths The files the change names.
 * @param tool The permission it is asked under.
 * @returns Returns the decision.
 */
export function decideChange(turn: TurnRequest, paths: readonly string[], tool: string): Decision {
  if (paths.length === 0) {
    return {
      kind: 'decline',
      reason: "Blocked: the agent didn't say which files it would change.",
    };
  }
  for (const path of paths) {
    const outside: string | null = refuseWriteOutsideArea(turn, path);
    if (outside !== null) {
      return { kind: 'decline', reason: outside };
    }
  }
  if (tool === DELETE_FILES) {
    return decideDeletion(turn, paths);
  }
  const denied: string | undefined = FILE_CHANGE_TOOLS.find(
    (name: string): boolean => turn.toolPolicies[name] === 'deny',
  );
  if (denied !== undefined) {
    return {
      kind: 'decline',
      reason: `Blocked: the ${denied} tool is set to Deny in your agent settings.`,
    };
  }
  if (turn.permissionPosture === 'auto-all' || turn.permissionPosture === 'auto-edits') {
    return { kind: 'accept', source: 'posture' };
  }
  if (FILE_CHANGE_TOOLS.every((name: string): boolean => turn.toolPolicies[name] === 'allow')) {
    return { kind: 'accept', source: 'policy' };
  }
  return { kind: 'ask', tool, detail: paths.join(', ') };
}

/**
 * Decides a deletion, whose files are already known to be inside the write area, under the Delete Files
 * permission: its level, then Allow All. Allow Edits does not cover it — losing a file is not the same
 * decision as editing one.
 * @param turn The turn.
 * @param paths The files.
 * @returns Returns the decision.
 */
function decideDeletion(turn: TurnRequest, paths: readonly string[]): Decision {
  const policy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[DELETE_TOOL] ?? 'ask';
  if (policy === 'deny') {
    return {
      kind: 'decline',
      reason: 'Blocked: Delete Files is set to Denied in your agent settings.',
    };
  }
  // As Studio's gate counts it: Prompt All asks for everything not Denied, an Allowed level included.
  if (policy === 'allow' && turn.permissionPosture !== 'prompt') {
    return { kind: 'accept', source: 'policy' };
  }
  if (turn.permissionPosture === 'auto-all') {
    return { kind: 'accept', source: 'posture' };
  }
  return { kind: 'ask', tool: DELETE_FILES, detail: paths.join(', ') };
}

/**
 * Decides a fetch: the host must be one the network lists let through, and never a cloud metadata
 * address. ⚠️ This checks only the fetches the agent asks about; the agent's own shell reaches the
 * network as the user does.
 * @param turn The turn.
 * @param url The URL, or null when the agent did not say.
 * @returns Returns the decision.
 */
export function decideFetch(turn: TurnRequest, url: string | null): Decision {
  const host: string | null = hostOf(url);
  if (host === null) {
    return {
      kind: 'decline',
      reason: "Blocked: the agent didn't say which address it would fetch.",
    };
  }
  if (METADATA_HOSTS.has(host) || host.startsWith('169.254.')) {
    return { kind: 'decline', reason: `Blocked: ${host} is a cloud metadata address.` };
  }
  if (turn.deniedNetworkLocations.some((pattern: string): boolean => hostMatches(host, pattern))) {
    return { kind: 'decline', reason: `Blocked: ${host} is on your denied network locations.` };
  }
  const allowed: readonly string[] = [
    ...turn.allowedNetworkLocations,
    ...(turn.trustedNetworkLocations ?? []),
  ];
  if (
    turn.allowedNetworkLocations.length > 0 &&
    !allowed.some((pattern: string): boolean => hostMatches(host, pattern))
  ) {
    return {
      kind: 'decline',
      reason: `Blocked: ${host} is not on your allowed network locations.`,
    };
  }
  const policy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[FETCH_POLICY] ?? 'ask';
  if (policy === 'deny') {
    return {
      kind: 'decline',
      reason: 'Blocked: Web Fetch is set to Denied in your agent settings.',
    };
  }
  if (policy === 'allow') {
    return { kind: 'accept', source: 'policy' };
  }
  if (turn.permissionPosture === 'auto-all') {
    return { kind: 'accept', source: 'posture' };
  }
  return { kind: 'ask', tool: FETCH_TOOL, detail: url ?? host };
}

/**
 * Reads the host out of a URL: lower-cased, without brackets around an IPv6 address.
 * @param url The URL.
 * @returns Returns the host, or null when the value is not an http(s) URL.
 */
export function hostOf(url: string | null): string | null {
  if (url === null) {
    return null;
  }
  try {
    const parsed: URL = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

/**
 * Determines whether a host matches a network-location pattern: the host itself, or `*.example.com`
 * for the domain and everything under it — what a person writing it means.
 * @param host The host, lower-cased.
 * @param pattern The pattern.
 * @returns Returns true when it matches.
 */
export function hostMatches(host: string, pattern: string): boolean {
  const wanted: string = pattern.trim().toLowerCase();
  if (wanted.startsWith('*.')) {
    const domain: string = wanted.slice(2);
    return host === domain || host.endsWith(`.${domain}`);
  }
  return host === wanted;
}

/**
 * Checks a file write against the turn's write area: the workspace and the user's allowed write paths,
 * less the user's denied ones.
 *
 * ⛔ A fixed boundary. A write outside it is refused without asking, because widening it is a
 * settings decision, never a prompt — the same rule Studio applies to its own tools.
 * @param turn The turn.
 * @param path The file the agent would write.
 * @returns Returns why the write is refused, or null when it is inside the area.
 */
export function refuseWriteOutsideArea(turn: TurnRequest, path: string): string | null {
  const roots: readonly string[] = [
    ...(turn.workspaceRoot === null ? [] : [turn.workspaceRoot]),
    ...turn.allowedWritePaths,
  ];
  // No workspace and no allowed paths is no write area at all, not an unbounded one.
  if (roots.length === 0 || !isWriteWithinRoots(path, roots)) {
    return (
      "Blocked: that is outside the agent's allowed write area (the workspace root and your allowed " +
      'write paths). This is a fixed safety boundary — add the location to your allowed write paths ' +
      'to permit it.'
    );
  }
  if (isWriteDenied(path, turn.deniedWritePaths, roots[0])) {
    return 'Blocked: that path is on your denied write paths.';
  }
  return null;
}

/**
 * Picks the agent's option that carries out a decision: its "allow once" for a grant, and its "reject
 * once" — or, failing that, "reject always" — for a refusal.
 *
 * ⛔ Never "allow always": that would let the agent stop asking, and give it more than Studio granted.
 * @param options The options the agent offered.
 * @param granted Whether Studio granted the action.
 * @returns Returns the option's id, or null when none carries the decision out — for a grant, the
 * action is then refused instead.
 */
export function chooseOption(
  options: readonly PermissionOption[],
  granted: boolean,
): string | null {
  const preferences: readonly string[] = granted
    ? ['allow_once']
    : ['reject_once', 'reject_always'];
  for (const kind of preferences) {
    const option: PermissionOption | undefined = options.find(
      (candidate: PermissionOption): boolean => candidate.kind === kind,
    );
    if (option !== undefined) {
      return option.optionId;
    }
  }
  return null;
}

/**
 * Names the permission an action is audited under: the one it would be asked under.
 * @param kind The tool call's kind.
 * @param agent The agent's name.
 * @returns Returns the name.
 */
export function permissionName(kind: string, agent: string): string {
  switch (kind) {
    case 'execute':
      return RUN_UNSANDBOXED;
    case 'edit':
    case 'move':
      return CHANGE_FILES;
    case 'delete':
      return DELETE_FILES;
    case 'fetch':
      return FETCH_TOOL;
    default:
      return agentActionName(agent);
  }
}

/**
 * Names the coarse reason an action was allowed, for Studio's audit record: the per-tool policy, the
 * posture, or the user's answer to the prompt.
 * @param decision The decision that allowed it.
 * @returns Returns the source.
 */
export function auditSource(decision: Decision): string {
  return decision.kind === 'accept' ? decision.source : 'gated-or-auto';
}

/**
 * One of the modes an agent offers a session.
 */
export interface AgentMode {
  /**
   * Gets the mode's id.
   */
  readonly id: string;

  /**
   * Gets the mode's name.
   */
  readonly name: string;
}

/**
 * Words in a mode's id or name that say it acts without asking. Such a mode is never chosen.
 */
const UNASKING_MODE: RegExp = /yolo|bypass|auto|accept|full|trust|dangerous|never|skip/i;

/**
 * Words that say a mode asks before acting, most-asking first.
 */
const ASKING_MODES: readonly RegExp[] = [
  /ask|approv|confirm|manual|prompt/i,
  /default|normal|standard/i,
];

/**
 * Picks the mode a session is pinned to: the one that asks most before acting, judged by its name,
 * since ACP does not say what a mode does. A mode that says it acts without asking is never chosen;
 * when nothing says it asks, the current mode is kept if it is not one of those.
 * @param modes The modes the agent offers.
 * @param current The mode the session is in.
 * @returns Returns the mode's id, or null when every mode acts without asking.
 */
export function chooseAskingMode(modes: readonly AgentMode[], current: string): string | null {
  const safe: readonly AgentMode[] = modes.filter(
    (mode: AgentMode): boolean => !UNASKING_MODE.test(`${mode.id} ${mode.name}`),
  );
  for (const words of ASKING_MODES) {
    const found: AgentMode | undefined = safe.find((mode: AgentMode): boolean =>
      words.test(`${mode.id} ${mode.name}`),
    );
    if (found !== undefined) {
      return found.id;
    }
  }
  if (safe.some((mode: AgentMode): boolean => mode.id === current)) {
    return current;
  }
  return safe[0]?.id ?? null;
}
