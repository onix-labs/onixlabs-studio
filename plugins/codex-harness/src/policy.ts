// How Studio's permission settings become Codex's: the sandbox a turn runs in, when Codex asks before
// acting, and what this harness answers when it does.
//
// Codex has its own sandbox and its own approval machinery, and the app-server protocol routes every
// approval to the client. That is what lets this harness do what the Claude harness does: put each
// action to Studio's permission prompt, under the user's posture and per-tool policy, with Studio
// keeping the audit record.
//
// ## The same model as the Claude harness (#1169)
//
// The agent permission model (wiki: Decision: the agent permission model) is one model whichever agent
// runs, so this maps Codex's primitives onto it rather than inventing a second one:
//
//   - **Run outside the sandbox** is the permission Codex's requests to leave its sandbox are decided
//     under: a command it asks to run unsandboxed (`require_escalated`), a sandboxed command it asks to
//     retry without the sandbox after the sandbox stopped it, and a request for more network. Ask puts
//     it to the user on the same card the Claude harness uses, Allowed grants it, Denied declines it.
//     Nothing granted to the shell covers it.
//   - **The network** is one switch in Codex, not a host list: on while the user's own allowed list is
//     empty (the development hosts only ever widen), off once they list hosts, since "only these"
//     cannot be expressed. A command that needs the network while it is off asks to leave the sandbox,
//     and the card says Codex cannot limit that to one host.
//   - **Excluded commands** run outside the sandbox when Codex asks to run them there: Codex has no
//     list it takes out of the sandbox by itself, so the exclusion answers Codex's request instead, as
//     the user's standing yes to running that command outside. It still asks as any command does.
//   - **The audit** records whether each command ran inside the sandbox, as the Claude harness does.
//
// ⛔ The write area is a fixed boundary in both harnesses: a request for more folders to write to is
// declined here rather than put to the user, because widening it is a settings decision, not a prompt.

import { excludedCommandsOf, isExcludedCommand } from './excluded-commands';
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
 * Names the permission to run outside the sandbox (#1159), as Studio's policy map and prompt know it.
 * A copy of the name rather than an import, as for the protocol. Its own name is the point: nothing
 * granted to `Bash` reaches it.
 */
export const RUN_UNSANDBOXED: string = 'Run outside the sandbox';

/**
 * The reason Codex gives when it asks to retry a command the sandbox stopped, without the sandbox. Read
 * because the Codex this plugin bundles (0.162) marks the retry no other way.
 */
export const SANDBOX_RETRY_REASON: string = 'command failed; retry without sandbox?';

/**
 * The prefix of the approval id a later Codex gives a retry without the sandbox.
 */
export const SANDBOX_RETRY_PREFIX: string = 'sandbox-retry:';

/**
 * The Studio tools a Codex file change stands for, whose policies decide it together.
 */
const FILE_CHANGE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit'];

/**
 * Says why a request for more folders to write to is declined.
 */
const WRITE_AREA_FIXED: string =
  "Blocked: that is outside the agent's allowed write area (the workspace root and your allowed " +
  'write paths). This is a fixed safety boundary — add the location to your allowed write paths ' +
  'to permit it.';

/**
 * What the user is shown when Codex asks for the network: the request, and the limitation (#1169).
 *
 * ⚠️ Fixed text, because the card remembers a session grant for exactly its detail: a request worded
 * the same way each time is one the user can allow once for the session.
 */
export const NETWORK_REQUEST_DETAIL: string =
  'Codex asks to turn on network access for its commands until this turn ends. Codex cannot limit ' +
  'that to one host, so they could reach any host.';

/**
 * How a turn is confined: the sandbox, the network, and when Codex asks before acting.
 */
export interface TurnPolicy {
  /**
   * Gets the sandbox mode the thread runs in.
   */
  readonly sandbox: 'read-only' | 'workspace-write';

  /**
   * Gets the folders a `workspace-write` sandbox may write to: the workspace and the user's allowed
   * write paths.
   */
  readonly writableRoots: readonly string[];

  /**
   * Gets whether commands may reach the network.
   */
  readonly networkAccess: boolean;

  /**
   * Gets when Codex asks before acting: `untrusted` asks for everything but known-safe reads, and asks
   * again before retrying a command the sandbox stopped without it, so every question reaches this
   * harness. It is the policy under every posture: under Allow All this harness answers for the user,
   * which is how Allow All may leave the sandbox, as it may for Claude, and how a Deny still holds.
   */
  readonly approvalPolicy: 'untrusted';

  /**
   * Gets whether the web search tool is on.
   */
  readonly webSearch: 'disabled' | 'default';
}

/**
 * What this harness answers an approval request with, before or instead of asking the user.
 */
export type Decision =
  | { readonly kind: 'accept'; readonly source: 'policy' | 'posture' | 'excluded' }
  | { readonly kind: 'decline'; readonly reason: string }
  | { readonly kind: 'ask'; readonly tool: string };

/**
 * Where a command Codex asks to run would run.
 *
 *  - `sandboxed`: inside the sandbox, as every command starts;
 *  - `escalated`: outside it from the start, because the model asked to (`require_escalated`) or for
 *    more than the sandbox gives;
 *  - `retry`: outside it, after the sandbox stopped it.
 */
export type CommandReach = 'sandboxed' | 'escalated' | 'retry';

/**
 * How this harness answers one command approval, and what the user is shown if they are asked.
 */
export interface CommandApproval {
  /**
   * Gets the decision.
   */
  readonly decision: Decision;

  /**
   * Gets what the prompt shows: the whole command.
   */
  readonly detail: string;

  /**
   * Gets whether the command runs outside the sandbox once accepted.
   */
  readonly outside: boolean;

  /**
   * Gets whether it runs outside because the user excluded it, which is what its audit record says
   * however it was then allowed.
   */
  readonly excluded: boolean;
}

/**
 * How this harness answers a request for more permissions, and what it grants if it is allowed.
 */
export interface PermissionsApproval {
  /**
   * Gets the decision.
   */
  readonly decision: Decision;

  /**
   * Gets what the prompt shows.
   */
  readonly detail: string;

  /**
   * Gets what is granted when the decision is to accept, as Codex's permission profile spells it.
   */
  readonly grant: Readonly<Record<string, unknown>>;
}

/**
 * Determines whether a turn keeps Codex off its own tools (#965): a terminal's always, and any turn
 * Studio asks it of — a tool view's. Codex cannot drop its shell, so the turn runs read-only, off the
 * network, with every approval declined.
 * @param turn The turn.
 * @returns Returns true when only Studio's tools may act.
 */
export function withholdsBuiltInTools(turn: TurnRequest): boolean {
  return turn.surface === 'terminal' || turn.builtInTools === 'none';
}

/**
 * Builds the confinement a turn runs under.
 *
 * A chat turn and a confined one are read-only. An agent turn writes inside the workspace and the
 * user's allowed paths, and asks before everything else; this harness answers for the user where their
 * policy or posture already decides.
 * @param turn The turn.
 * @returns Returns the policy.
 */
export function policyFor(turn: TurnRequest): TurnPolicy {
  const confined: boolean = withholdsBuiltInTools(turn);
  const readOnly: boolean = confined || turn.mode === 'chat';
  // Codex's sandbox has one network switch, not a host list, so a list the user narrowed the network
  // to cannot be expressed and the honest mapping is to fail closed. The trusted hosts only ever widen,
  // so they never turn it off; a deny list alone narrows nothing this harness can act on.
  const networkAccess: boolean = !confined && turn.allowedNetworkLocations.length === 0;
  return {
    sandbox: readOnly ? 'read-only' : 'workspace-write',
    writableRoots: readOnly
      ? []
      : [...(turn.workspaceRoot === null ? [] : [turn.workspaceRoot]), ...turn.allowedWritePaths],
    networkAccess,
    approvalPolicy: 'untrusted',
    webSearch:
      confined || turn.toolPolicies['WebSearch'] === 'deny' || turn.mode === 'chat'
        ? 'disabled'
        : 'default',
  };
}

/**
 * Decides a request to run a shell command inside the sandbox.
 * @param turn The turn.
 * @returns Returns the decision.
 */
export function decideCommand(turn: TurnRequest): Decision {
  const refusal: Decision | null = refuseWhenNotActing(turn);
  if (refusal !== null) {
    return refusal;
  }
  const policy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[COMMAND_TOOL] ?? 'ask';
  if (policy === 'deny') {
    return {
      kind: 'decline',
      reason: `Blocked: the ${COMMAND_TOOL} tool is set to Deny in your agent settings.`,
    };
  }
  if (policy === 'allow') {
    return { kind: 'accept', source: 'policy' };
  }
  if (turn.permissionPosture === 'auto-all') {
    return { kind: 'accept', source: 'posture' };
  }
  return { kind: 'ask', tool: COMMAND_TOOL };
}

/**
 * Reads where a command Codex asks to run would run, from its approval request.
 *
 * Codex says it in different ways across versions, so each is read: a later one marks a retry by its
 * approval id, the bundled one by its reason, and a managed-network prompt by naming the host it was
 * stopped at. A command asking to run unsandboxed from the start carries the model's justification as
 * its reason, so a reason that is none of those — and not one of the user's own Codex rules asking for
 * approval, which leaves the sandbox as it was — marks a request to leave it.
 *
 * ⚠️ A model that asks to leave the sandbox with no justification cannot be told apart from an ordinary
 * command here: the app-server sends nothing else that says so. Codex's tool asks the model for one,
 * and the guidance this harness adds asks again.
 * @param params The approval request's parameters.
 * @returns Returns where the command would run.
 */
export function commandReach(params: Readonly<Record<string, unknown>>): CommandReach {
  const approvalId: unknown = params['approvalId'];
  const reason: unknown = params['reason'];
  if (
    (typeof approvalId === 'string' && approvalId.startsWith(SANDBOX_RETRY_PREFIX)) ||
    reason === SANDBOX_RETRY_REASON ||
    isPresent(params['networkApprovalContext'])
  ) {
    return 'retry';
  }
  if (isPresent(params['additionalPermissions'])) {
    return 'escalated';
  }
  if (typeof reason === 'string' && reason.trim().length > 0 && !isCodexRuleReason(reason)) {
    return 'escalated';
  }
  return 'sandboxed';
}

/**
 * Decides a command approval: inside the sandbox under the shell's permission, outside it under Run
 * outside the sandbox, and an excluded command outside it under the shell's permission again.
 *
 * Why an excluded command asks as a shell command: excluding it is the user's standing yes to running
 * it outside the sandbox, the only permanent grant of that permission there is, so asking again would
 * ask a question they have already answered. In the Claude harness it runs outside without asking to,
 * and asks as any command does; here it leaves only when Codex asks to, and then asks the same way.
 * @param turn The turn.
 * @param params The approval request's parameters.
 * @param approvedBefore Whether the same command was already allowed to run inside the sandbox, so a
 *   retry of an excluded one is not asked about twice.
 * @param drawsCard Whether Studio draws the card for a run outside the sandbox.
 * @returns Returns how to answer it.
 */
export function decideCommandApproval(
  turn: TurnRequest,
  params: Readonly<Record<string, unknown>>,
  approvedBefore: boolean,
  drawsCard: boolean,
): CommandApproval {
  const command: string = typeof params['command'] === 'string' ? params['command'] : '';
  const detail: string = command.length > 0 ? command : textOf(params['reason'], 'a command');
  const reach: CommandReach = commandReach(params);
  if (reach === 'sandboxed') {
    return { decision: decideCommand(turn), detail, outside: false, excluded: false };
  }
  if (command.length > 0 && isExcludedCommand(command, excludedCommandsOf(turn))) {
    const asShell: Decision =
      reach === 'retry' && approvedBefore && refuseWhenNotActing(turn) === null
        ? { kind: 'accept', source: 'excluded' }
        : decideCommand(turn);
    return {
      decision: asShell.kind === 'accept' ? { kind: 'accept', source: 'excluded' } : asShell,
      detail,
      outside: true,
      excluded: true,
    };
  }
  return {
    decision: decideUnsandboxed(turn, drawsCard),
    detail,
    outside: true,
    excluded: false,
  };
}

/**
 * Determines whether a run outside the sandbox goes ahead without asking. Prompt All always asks, even
 * for a permission set to Allowed (D4, #1158); Allow All always grants it; between the two the
 * permission's own level decides. Reproduced from the Claude harness, so the two answer alike.
 * @param policy The permission's level.
 * @param posture The run's posture.
 * @returns Returns true when it needs no prompt.
 */
export function unsandboxedAllowed(
  policy: 'allow' | 'ask' | 'deny',
  posture: 'prompt' | 'auto-edits' | 'auto-all',
): boolean {
  return posture === 'auto-all' || (posture !== 'prompt' && policy === 'allow');
}

/**
 * Decides a request to run outside the sandbox, in the Claude harness's order: a turn that may not act
 * refuses; a Denied shell refuses; a Denied Run outside the sandbox refuses, which leaves the command
 * as the sandbox left it; Allow All, or Allowed outside Prompt All, grants; anything else is put to the
 * user on the card for a run outside the sandbox.
 *
 * A Studio too old to draw that card is not asked: it would draw an ordinary tool card and offer to
 * allow leaving the sandbox always, which is a grant the model rules out. So it is declined there, as
 * this harness always did.
 * @param turn The turn.
 * @param drawsCard Whether Studio draws the card for a run outside the sandbox.
 * @returns Returns the decision.
 */
export function decideUnsandboxed(turn: TurnRequest, drawsCard: boolean): Decision {
  const refusal: Decision | null = refuseWhenNotActing(turn);
  if (refusal !== null) {
    return refusal;
  }
  if ((turn.toolPolicies[COMMAND_TOOL] ?? 'ask') === 'deny') {
    return {
      kind: 'decline',
      reason: `Blocked: the ${COMMAND_TOOL} tool is set to Deny in your agent settings.`,
    };
  }
  const policy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[RUN_UNSANDBOXED] ?? 'ask';
  if (policy === 'deny') {
    return {
      kind: 'decline',
      reason: `Blocked: ${RUN_UNSANDBOXED} is set to Deny in your agent settings.`,
    };
  }
  if (unsandboxedAllowed(policy, turn.permissionPosture)) {
    return {
      kind: 'accept',
      source: turn.permissionPosture === 'auto-all' ? 'posture' : 'policy',
    };
  }
  if (!drawsCard) {
    return {
      kind: 'decline',
      reason: `This version of Studio cannot ask about ${RUN_UNSANDBOXED}, so it is declined.`,
    };
  }
  return { kind: 'ask', tool: RUN_UNSANDBOXED };
}

/**
 * Decides a request for permissions beyond the sandbox, which Codex makes for the rest of a turn.
 *
 * More of the network is a request to leave the sandbox, and is decided as one; when the turn already
 * has the network there is nothing to widen, so it is granted without asking. More folders to write to
 * are never granted: the write area is a fixed boundary that a prompt cannot widen (and a grant here
 * would let Codex's file changes out too, which no permission allows). The user widens it in Settings,
 * and the reason says so.
 * @param turn The turn.
 * @param policy The turn's confinement.
 * @param params The request's parameters.
 * @param drawsCard Whether Studio draws the card for a run outside the sandbox.
 * @returns Returns how to answer it.
 */
export function decidePermissions(
  turn: TurnRequest,
  policy: TurnPolicy,
  params: Readonly<Record<string, unknown>>,
  drawsCard: boolean,
): PermissionsApproval {
  const requested: Readonly<Record<string, unknown>> = recordOf(params['permissions']);
  const network: boolean = recordOf(requested['network'])['enabled'] === true;
  if (!network) {
    return {
      decision: { kind: 'decline', reason: WRITE_AREA_FIXED },
      detail: NETWORK_REQUEST_DETAIL,
      grant: {},
    };
  }
  const refusal: Decision | null = refuseWhenNotActing(turn);
  const decision: Decision =
    refusal === null && policy.networkAccess
      ? { kind: 'accept', source: 'policy' }
      : decideUnsandboxed(turn, drawsCard);
  return {
    decision,
    detail: NETWORK_REQUEST_DETAIL,
    grant: { network: { enabled: true } },
  };
}

/**
 * Decides a request to change files. One Codex request may touch several files, so it is decided by
 * every file tool's policy together: a Deny on any of them refuses it.
 * @param turn The turn.
 * @returns Returns the decision.
 */
export function decideFileChange(turn: TurnRequest): Decision {
  const refusal: Decision | null = refuseWhenNotActing(turn);
  if (refusal !== null) {
    return refusal;
  }
  const policies: readonly ('allow' | 'ask' | 'deny')[] = FILE_CHANGE_TOOLS.map(
    (tool: string): 'allow' | 'ask' | 'deny' => turn.toolPolicies[tool] ?? 'ask',
  );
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
  if (policies.every((policy: 'allow' | 'ask' | 'deny'): boolean => policy === 'allow')) {
    return { kind: 'accept', source: 'policy' };
  }
  return { kind: 'ask', tool: EDIT_TOOL };
}

/**
 * Adds what the agent needs to know about excluded commands to Studio's instructions, for an agent
 * that holds the shell. Codex runs a command outside its sandbox only when it asks to, so an excluded
 * command is one it must ask for; without being told, it would run it inside and watch it fail. Added
 * only when there are excluded commands, so every other conversation reads as it always did.
 * @param instructions Studio's instructions.
 * @param turn The turn.
 * @returns Returns the instructions the thread runs under.
 */
export function withSandboxGuidance(instructions: string, turn: TurnRequest): string {
  const excluded: readonly string[] = excludedCommandsOf(turn);
  if (excluded.length === 0 || turn.mode === 'chat' || withholdsBuiltInTools(turn)) {
    return instructions;
  }
  const guidance: string = [
    `The user excluded these commands from your sandbox, because they cannot run inside it: ${excluded.join(', ')}.`,
    'Run them with `sandbox_permissions` set to "require_escalated" and a justification. They still',
    'ask for permission as any command does. Do not ask to leave the sandbox for any other command',
    'because you expect it to fail: try it first, and give a justification whenever you do ask.',
  ].join('\n');
  return instructions.length === 0 ? guidance : `${instructions}\n\n${guidance}`;
}

/**
 * Refuses an action outright when the turn may not act at all: a confined turn, or a chat turn.
 * @param turn The turn.
 * @returns Returns the refusal, or null when the turn may act.
 */
function refuseWhenNotActing(turn: TurnRequest): Decision | null {
  if (withholdsBuiltInTools(turn)) {
    return {
      kind: 'decline',
      reason:
        turn.surface === 'terminal'
          ? 'This agent can only use the terminal.'
          : 'This agent can only use the tools of the view it is docked to.',
    };
  }
  if (turn.mode === 'chat') {
    return {
      kind: 'decline',
      reason: 'Chat mode is read-only — it can inspect but not modify files or run commands.',
    };
  }
  return null;
}

/**
 * Determines whether an approval's reason is one of the user's own Codex rules asking for approval,
 * which Codex words as "`<command>` requires approval…". Such a command stays in the sandbox.
 * @param reason The reason.
 * @returns Returns true when the reason is a rule's.
 */
function isCodexRuleReason(reason: string): boolean {
  return reason.startsWith('`') && reason.includes('` requires approval');
}

/**
 * Determines whether a request parameter carries something: present, and neither null nor undefined.
 * @param value The parameter.
 * @returns Returns true when it does.
 */
function isPresent(value: unknown): boolean {
  return value !== null && value !== undefined;
}

/**
 * Reads a record out of an unknown value.
 * @param value The value.
 * @returns Returns the record, empty when the value is not one.
 */
function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * Reads a string, or a fallback.
 * @param value The value.
 * @param fallback What to return when it is not a non-empty string.
 * @returns Returns the string.
 */
function textOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

/**
 * Names the coarse reason an action was allowed, for Studio's audit record: the per-tool policy, the
 * posture, the user's exclusion, or the user's answer to the prompt.
 * @param decision The decision that allowed it.
 * @returns Returns the source.
 */
export function auditSource(decision: Decision): string {
  return decision.kind === 'accept' ? decision.source : 'gated-or-auto';
}
