// How Studio's permission settings decide what an ACP agent may do.
//
// An ACP agent runs its own tools in its own process, and asks its client before the ones it deems
// risky through `session/request_permission`. That request is where Studio's settings apply: this
// harness decides each one under the user's posture and per-tool policy, and puts the rest to Studio's
// permission card, exactly as the Codex harness decides Codex's approvals. The agent also asks this
// harness to write files for it (`fs/write_text_file`), and those writes are confined to the workspace
// and the user's allowed write paths here — a hard boundary no answer to a prompt can widen.
//
// ⛔ The agent never gets more than Studio granted. A grant answers the one request it was asked for:
// this harness picks an agent's "allow once" option, never "allow always", because "always" would let
// the agent stop asking — and Studio's posture, its per-tool policy and its remembered answers can all
// change before the next time. An agent that offers no "once" option is refused.

import { isWriteDenied, isWriteWithinRoots } from './confinement';
import type { TurnRequest } from './protocol';

/**
 * The permission card's name for a shell command, matching Studio's gateable tool list.
 */
export const COMMAND_TOOL: string = 'Bash';

/**
 * The permission card's name for a file change, matching Studio's gateable tool list.
 */
export const EDIT_TOOL: string = 'Edit';

/**
 * The permission card's name for fetching a web page, matching Studio's gateable tool list.
 */
export const FETCH_TOOL: string = 'WebFetch';

/**
 * The Studio tools a file change stands for, whose policies decide it together.
 */
const FILE_CHANGE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit'];

/**
 * What this harness answers a permission request with, before or instead of asking the user.
 */
export type Decision =
  | { readonly kind: 'accept'; readonly source: 'policy' | 'posture' | 'read' }
  | { readonly kind: 'decline'; readonly reason: string }
  | { readonly kind: 'ask'; readonly tool: string };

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
 * Determines whether a turn keeps the agent off its own tools (#965): a terminal's always, and any
 * turn Studio asks it of — a tool view's. An ACP agent cannot be made to drop its tools, so every
 * action it asks for is refused, and it is left with Studio's.
 * @param turn The turn.
 * @returns Returns true when only Studio's tools may act.
 */
export function withholdsBuiltInTools(turn: TurnRequest): boolean {
  return turn.surface === 'terminal' || turn.builtInTools === 'none';
}

/**
 * Decides a permission request from what the agent says the tool does. ACP names a tool's kind rather
 * than the tool, so the kind picks which of Studio's gateable tools stands for it: `execute` is the
 * shell, `edit`, `delete` and `move` are file changes, `fetch` is a web fetch. A read or a search is
 * allowed, because Studio never gates reading; everything else — an agent's own kind of tool, or a
 * change of its mode — is put to the user by its title, since no setting covers it.
 * @param turn The turn.
 * @param kind The tool call's kind, as the agent reported it.
 * @param title The tool call's title, for the prompt.
 * @returns Returns the decision.
 */
export function decideToolCall(turn: TurnRequest, kind: string, title: string): Decision {
  const refusal: Decision | null = refuseWhenConfined(turn);
  if (refusal !== null) {
    return refusal;
  }
  switch (kind) {
    case 'read':
    case 'search':
      return { kind: 'accept', source: 'read' };
    case 'execute':
      return decideTool(turn, COMMAND_TOOL);
    case 'edit':
    case 'delete':
    case 'move':
      return decideFileChange(turn);
    case 'fetch':
      return decideTool(turn, FETCH_TOOL);
    default:
      if (turn.mode === 'chat') {
        return chatRefusal();
      }
      return turn.permissionPosture === 'auto-all'
        ? { kind: 'accept', source: 'posture' }
        : { kind: 'ask', tool: permissionName(kind, title) };
  }
}

/**
 * Names an action as Studio's permission card and audit log name it: the gateable tool its kind
 * stands for, or the agent's own title for a kind no setting covers.
 * @param kind The tool call's kind.
 * @param title The tool call's title.
 * @returns Returns the name.
 */
export function permissionName(kind: string, title: string): string {
  switch (kind) {
    case 'execute':
      return COMMAND_TOOL;
    case 'edit':
    case 'delete':
    case 'move':
      return EDIT_TOOL;
    case 'fetch':
      return FETCH_TOOL;
    default:
      return title.length > 0 ? title : 'Action';
  }
}

/**
 * Decides an action covered by one of Studio's gateable tools: its per-tool policy first, then the
 * posture.
 * @param turn The turn.
 * @param tool The gateable tool.
 * @returns Returns the decision.
 */
function decideTool(turn: TurnRequest, tool: string): Decision {
  if (turn.mode === 'chat') {
    return chatRefusal();
  }
  const policy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[tool] ?? 'ask';
  if (policy === 'deny') {
    return {
      kind: 'decline',
      reason: `Blocked: the ${tool} tool is set to Deny in your agent settings.`,
    };
  }
  if (policy === 'allow') {
    return { kind: 'accept', source: 'policy' };
  }
  if (turn.permissionPosture === 'auto-all') {
    return { kind: 'accept', source: 'posture' };
  }
  return { kind: 'ask', tool };
}

/**
 * Decides a file change. One change may stand for several of Studio's file tools, so it is decided by
 * their policies together: a Deny on any of them refuses it.
 * @param turn The turn.
 * @returns Returns the decision.
 */
export function decideFileChange(turn: TurnRequest): Decision {
  const refusal: Decision | null = refuseWhenConfined(turn);
  if (refusal !== null) {
    return refusal;
  }
  if (turn.mode === 'chat') {
    return chatRefusal();
  }
  const denied: string | undefined = FILE_CHANGE_TOOLS.find(
    (tool: string): boolean => turn.toolPolicies[tool] === 'deny',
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
  if (FILE_CHANGE_TOOLS.every((tool: string): boolean => turn.toolPolicies[tool] === 'allow')) {
    return { kind: 'accept', source: 'policy' };
  }
  return { kind: 'ask', tool: EDIT_TOOL };
}

/**
 * Checks a file write the agent asks this harness to make against the turn's write area: the
 * workspace and the user's allowed write paths, less the user's denied ones.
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
 * Names the coarse reason an action was allowed, for Studio's audit record: the per-tool policy, the
 * posture, or the user's answer to the prompt.
 * @param decision The decision that allowed it.
 * @returns Returns the source.
 */
export function auditSource(decision: Decision): string {
  return decision.kind === 'accept' ? decision.source : 'gated-or-auto';
}

/**
 * Refuses an action outright when the turn keeps the agent off its own tools.
 * @param turn The turn.
 * @returns Returns the refusal, or null when the turn may act.
 */
function refuseWhenConfined(turn: TurnRequest): Decision | null {
  if (!withholdsBuiltInTools(turn)) {
    return null;
  }
  return {
    kind: 'decline',
    reason:
      turn.surface === 'terminal'
        ? 'This agent can only use the terminal.'
        : 'This agent can only use the tools of the view it is docked to.',
  };
}

/**
 * The refusal for an action that would change something in a chat turn.
 * @returns Returns the refusal.
 */
function chatRefusal(): Decision {
  return {
    kind: 'decline',
    reason: 'Chat mode is read-only — it can inspect but not modify files or run commands.',
  };
}
