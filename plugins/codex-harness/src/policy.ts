// How Studio's permission settings become Codex's: the sandbox a turn runs in, when Codex asks before
// acting, and what this harness answers when it does.
//
// Codex has its own sandbox and its own approval machinery, and the app-server protocol routes every
// approval to the client. That is what lets this harness do what the Claude harness does: put each
// action to Studio's permission prompt, under the user's posture and per-tool policy, with Studio
// keeping the audit record.
//
// ## The one invariant (#1169)
//
// ⛔ **Nothing runs or writes outside the sandbox unless Run outside the sandbox granted it.** Every rule
// below exists to keep that true against what the Codex this plugin bundles (0.162.1) actually does,
// read from its source rather than from its documentation:
//
//   - Under `untrusted`, a command or patch the user approved, which the sandbox then stops, is retried
//     **with no sandbox and no second approval** (`core/src/tools/orchestrator.rs`, the retry after a
//     sandbox denial; `should_bypass_approval` returns true once approved). So approving a command is,
//     in effect, approving it to run outside the sandbox. Every command approval is therefore decided
//     under Run outside the sandbox, as well as under the shell's own permission.
//   - A command the model asks to run unsandboxed from the start (`require_escalated`) arrives as an
//     ordinary approval: its justification is the only trace, and the model words that. So nothing is
//     read from a reason to let a command off Run outside the sandbox; the reason is read only to say,
//     in the audit, that a retry certainly left.
//   - A patch is approved before it runs and, stopped by the sandbox, retried outside it the same way
//     (`ApplyPatchRuntime` keeps the retry; only `never` stops it). What its paths resolve to can change
//     between the approval and the write — a sandboxed command can turn a workspace folder into a link
//     to `~/.ssh` — so checking them is not enough: every file change is decided under Run outside the
//     sandbox too. The paths are still checked, as a refusal no answer can override.
//   - Under `never`, Codex asks nothing, refuses a request to leave the sandbox outright, and retries
//     nothing (`prompt_is_rejected_by_policy`, `wants_no_sandbox_approval`). That is the one policy
//     under which the sandbox holds without this harness answering, so it is used where Run outside the
//     sandbox is Denied and nothing else needs asking: Allow All with no tool Denied.
//
// What that costs, stated where it is decided: where Run outside the sandbox is Ask, each command and
// each file change Codex asks about is put on the unsandboxed card rather than the shell's or the
// edit's, because a yes may let it leave; where it is Denied (and `never` cannot be used), they are
// declined, and only what Codex runs without asking (its known-safe reads) runs.
//
// The rest of the model maps as the design note (Decision: the agent permission model, §6) says:
//
//   - **The network** is one switch in Codex, not a host list: on while the user's own allowed list is
//     empty (the development hosts only ever widen), off once they list hosts. A request for more of it
//     is decided under Run outside the sandbox, and the card says Codex cannot limit it to one host.
//   - **Excluded commands** are the user's standing yes to Run outside the sandbox for one command, so
//     a command that is exactly one of them is decided under the shell's permission alone.
//   - **The audit** says a command ran inside the sandbox when it never asked and no Codex rule of the
//     user's could have let it out, outside it when a retry without the sandbox was allowed, and nothing
//     when it cannot be known.
//
// ⛔ The write area is a fixed boundary in both harnesses: a request for more folders to write to is
// declined here rather than put to the user, because widening it is a settings decision, not a prompt.
//
// ⚠️ One way out this harness cannot close: the user's own Codex rules (`$CODEX_HOME/rules`, and a
// project's `.codex/rules`). A command a rule allows outright runs without asking, and Codex runs it
// outside the sandbox when every part of it is allowed by a rule (`Skip { bypass_sandbox: true }` in
// `exec_policy.rs`). Those rules are the user's own configuration of Codex, outside Studio's settings;
// moving `CODEX_HOME` away from them would move the user's sign-in too. Where rule files exist, the
// audit claims nothing about where an unasked command ran. That check looks only in those two
// folders; Codex may also load rules from a parent folder's `.codex` or a system location
// (unconfirmed), which it would not see.
//
// ⚠️ An excluded command (`npx ng build`) runs the project's own code outside the sandbox — its build
// scripts and `node_modules` — and the agent can edit that code while sandboxed. The same is true of
// the Claude harness; excluding a command trusts whatever it runs.

import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { excludedCommandOf, excludedCommandsOf } from './excluded-commands';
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
 * The reason the bundled Codex (0.162.1) gives when it asks to retry a command the sandbox stopped,
 * without the sandbox. Read only for the audit: it marks a run that certainly left the sandbox.
 */
export const SANDBOX_RETRY_REASON: string = 'command failed; retry without sandbox?';

/**
 * The prefix of the approval id a later Codex gives a retry without the sandbox. Not sent by 0.162.1;
 * read, like the reason above, only for the audit.
 */
export const SANDBOX_RETRY_PREFIX: string = 'sandbox-retry:';

/**
 * The Studio tools a Codex file change stands for, whose policies decide it together.
 */
const FILE_CHANGE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit'];

/**
 * The folder names Codex's sandbox keeps read-only wherever they are (`PROTECTED_METADATA_PATH_NAMES`
 * in 0.162.1). A patch into one is stopped by the sandbox and then retried outside it, so it is
 * declined before it starts.
 */
const SANDBOX_READ_ONLY_NAMES: readonly string[] = ['.git', '.agents', '.codex', '.aws'];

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
   * Gets when Codex asks before acting. `untrusted` asks for everything but known-safe reads, so the
   * question reaches Studio's prompt; `never` asks nothing and keeps everything in the sandbox, used
   * only where nothing would be asked and nothing may leave (see the note at the top).
   */
  readonly approvalPolicy: 'untrusted' | 'never';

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
   * Gets whether the command ran inside the sandbox once accepted, as far as can be known: false for a
   * retry without the sandbox, undefined when an approval may or may not have let it leave.
   */
  readonly sandboxed: boolean | undefined;

  /**
   * Gets whether it was decided as one of the user's excluded commands, which is what its audit record
   * says however it was then allowed.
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
 * What a file change is known to touch, from the item Codex starts before asking to apply it.
 */
export interface FileChangeRequest {
  /**
   * Gets the paths it writes, deletes or moves to, as Codex named them; null when Codex has not said.
   */
  readonly paths: readonly string[] | null;

  /**
   * Gets the folder Codex asks to be allowed to write to for the rest of the session, if any.
   */
  readonly grantRoot: unknown;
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
 * user's allowed paths. It asks before everything else (`untrusted`) — except under Allow All with Run
 * outside the sandbox Denied and no tool Denied, where nothing would be asked and nothing may leave,
 * which is exactly what `never` does.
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
  const anyToolDenied: boolean = [COMMAND_TOOL, ...FILE_CHANGE_TOOLS].some(
    (tool: string): boolean => turn.toolPolicies[tool] === 'deny',
  );
  const sealed: boolean =
    !readOnly &&
    turn.permissionPosture === 'auto-all' &&
    turn.toolPolicies[RUN_UNSANDBOXED] === 'deny' &&
    !anyToolDenied;
  return {
    sandbox: readOnly ? 'read-only' : 'workspace-write',
    writableRoots: readOnly
      ? []
      : [...(turn.workspaceRoot === null ? [] : [turn.workspaceRoot]), ...turn.allowedWritePaths],
    networkAccess,
    approvalPolicy: sealed ? 'never' : 'untrusted',
    webSearch:
      confined || turn.toolPolicies['WebSearch'] === 'deny' || turn.mode === 'chat'
        ? 'disabled'
        : 'default',
  };
}

/**
 * Decides the shell's own permission for a command: its level, then the posture.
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
 * Determines whether an approval is Codex asking to retry a command without the sandbox, after the
 * sandbox stopped it: a run that certainly leaves. Read for the audit only — never to let a command
 * off a permission.
 * @param params The approval request's parameters.
 * @returns Returns true for a retry without the sandbox.
 */
export function isSandboxRetry(params: Readonly<Record<string, unknown>>): boolean {
  const approvalId: unknown = params['approvalId'];
  return (
    params['reason'] === SANDBOX_RETRY_REASON ||
    (typeof approvalId === 'string' && approvalId.startsWith(SANDBOX_RETRY_PREFIX))
  );
}

/**
 * Decides a command approval. ⛔ Any command Codex asks about may end up running outside the sandbox —
 * asked to from the start, or retried there without a second approval once the sandbox stops it — so
 * every one needs both the shell's permission and Run outside the sandbox. One card asks for both: the
 * unsandboxed card when Run outside the sandbox needs asking, since a yes there is a yes to the
 * command, and the shell's card when only the shell does.
 *
 * A command that is exactly one of the user's excluded commands has Run outside the sandbox from the
 * exclusion, so only the shell's permission decides it. A request to write to a running process's
 * input is never one: what it writes is not the command.
 *
 * Nothing else in the request is read to let a command off: not its reason, which the model writes,
 * nor `additionalPermissions`, which the Rust side sends but the generated TypeScript schema omits as
 * experimental. Every one is decided as though it may leave, because it may.
 * @param turn The turn.
 * @param params The approval request's parameters.
 * @param drawsCard Whether Studio draws the card for a run outside the sandbox.
 * @returns Returns how to answer it.
 */
export function decideCommandApproval(
  turn: TurnRequest,
  params: Readonly<Record<string, unknown>>,
  drawsCard: boolean,
): CommandApproval {
  const command: string = typeof params['command'] === 'string' ? params['command'] : '';
  const detail: string = command.length > 0 ? command : textOf(params['reason'], 'a command');
  const sandboxed: boolean | undefined = isSandboxRetry(params) ? false : undefined;
  const shell: Decision = decideCommand(turn);
  if (shell.kind === 'decline') {
    return { decision: shell, detail, sandboxed, excluded: false };
  }
  const kind: unknown = params['kind'];
  const startsACommand: boolean = kind === undefined || kind === null || kind === 'command';
  if (startsACommand && excludedCommandOf(command, turn) !== null) {
    return {
      decision: shell.kind === 'accept' ? { kind: 'accept', source: 'excluded' } : shell,
      detail,
      sandboxed,
      excluded: true,
    };
  }
  const outside: Decision = decideUnsandboxed(turn, drawsCard);
  if (outside.kind !== 'accept') {
    return { decision: outside, detail, sandboxed, excluded: false };
  }
  return {
    decision: shell.kind === 'accept' ? outside : shell,
    detail,
    sandboxed,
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
 * Decides Run outside the sandbox, in the Claude harness's order: a turn that may not act refuses; a
 * Denied shell refuses (for a command); a Denied Run outside the sandbox refuses; a Studio too old to
 * draw its card refuses; Allow All, or Allowed outside Prompt All, grants; anything else is put to the
 * user on the card for a run outside the sandbox.
 *
 * A Studio older than protocol 1.18 is refused before anything grants: it would draw an ordinary tool
 * card and offer to allow leaving the sandbox always, and it has no audit field to say a run left.
 * @param turn The turn.
 * @param drawsCard Whether Studio draws the card for a run outside the sandbox.
 * @param forCommand Whether it is a command asking, which a Denied shell refuses; a file change is not.
 * @returns Returns the decision.
 */
export function decideUnsandboxed(
  turn: TurnRequest,
  drawsCard: boolean,
  forCommand: boolean = true,
): Decision {
  const refusal: Decision | null = refuseWhenNotActing(turn);
  if (refusal !== null) {
    return refusal;
  }
  if (forCommand && (turn.toolPolicies[COMMAND_TOOL] ?? 'ask') === 'deny') {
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
  if (!drawsCard) {
    return {
      kind: 'decline',
      reason: `This version of Studio cannot ask about ${RUN_UNSANDBOXED}, so it is declined.`,
    };
  }
  if (unsandboxedAllowed(policy, turn.permissionPosture)) {
    return {
      kind: 'accept',
      source: turn.permissionPosture === 'auto-all' ? 'posture' : 'policy',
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
    return { decision: { kind: 'decline', reason: WRITE_AREA_FIXED }, detail: '', grant: {} };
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
 * Decides a request to change files.
 *
 * ⛔ A patch the user approves, which the sandbox then stops, is retried outside it without a second
 * approval (Codex 0.162.1: `ApplyPatchRuntime` keeps `escalate_on_failure` and asks for no further
 * approval under `untrusted`; only `never` stops the retry). And what a path resolves to can change
 * between the approval and the write: a sandboxed command can turn a folder in the workspace into a
 * link to `~/.ssh` after the paths were checked. So, like a command, every file change needs Run outside
 * the sandbox as well as the file tools' own permission.
 *
 * Before that, the boundary refuses outright what no answer should allow: a patch Codex has not said
 * the files of, a patch asking for a folder to be made writable, and a patch touching anything outside
 * the write area, on the denied write paths, or in a folder the sandbox keeps read-only — as written,
 * and as its links resolve now. Then the file tools' levels together (one Codex request may touch
 * several files, so a Deny on any of them refuses it), then the posture, combined with Run outside the
 * sandbox on one card: the unsandboxed card when it needs asking, the edit card when only the edit does.
 * @param turn The turn.
 * @param policy The turn's confinement.
 * @param change What the change is known to touch.
 * @param drawsCard Whether Studio draws the card for a run outside the sandbox.
 * @param cwd The folder Codex resolves a relative path against: the thread's working directory.
 * @returns Returns the decision.
 */
export function decideFileChange(
  turn: TurnRequest,
  policy: TurnPolicy,
  change: FileChangeRequest,
  drawsCard: boolean,
  cwd: string,
): Decision {
  const edit: Decision = decideEdit(turn, policy, change, cwd);
  if (edit.kind === 'decline') {
    return edit;
  }
  // `false`: a Denied shell is a level for commands, and the file tools' own levels (decided above)
  // are what a file change answers to, as they are for Claude.
  const outside: Decision = decideUnsandboxed(turn, drawsCard, false);
  // Run outside the sandbox first: a decline stands, and its card asks for both. Granted, the edit's own
  // answer decides.
  return outside.kind === 'accept' ? edit : outside;
}

/**
 * Says what a file change's card shows: the files it touches, which is also what a session grant
 * remembers.
 * @param change What the change is known to touch.
 * @param fallback What to show when Codex has not said.
 * @returns Returns the detail.
 */
export function fileChangeDetail(change: FileChangeRequest, fallback: string): string {
  if (change.paths === null || change.paths.length === 0) {
    return fallback;
  }
  // A long patch would make the card a wall of paths: the first few, and how many more.
  const shown: readonly string[] = change.paths.slice(0, CARD_PATHS);
  const more: number = change.paths.length - shown.length;
  return `Change ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * The most paths a file change's card names before it says how many more there are.
 */
const CARD_PATHS: number = 3;

/**
 * Decides the boundary and the file tools' own permission for a file change, without Run outside the
 * sandbox; see {@link decideFileChange}.
 * @param turn The turn.
 * @param policy The turn's confinement.
 * @param change What the change is known to touch.
 * @param cwd The folder a relative path is resolved against.
 * @returns Returns the decision.
 */
function decideEdit(
  turn: TurnRequest,
  policy: TurnPolicy,
  change: FileChangeRequest,
  cwd: string,
): Decision {
  const refusal: Decision | null = refuseWhenNotActing(turn);
  if (refusal !== null) {
    return refusal;
  }
  if (change.grantRoot !== undefined && change.grantRoot !== null) {
    return { kind: 'decline', reason: WRITE_AREA_FIXED };
  }
  if (change.paths === null || change.paths.length === 0) {
    return {
      kind: 'decline',
      reason: 'Blocked: Codex did not say which files the change touches, so it cannot be checked.',
    };
  }
  for (const path of change.paths) {
    const blocked: string | null = writeBlocked(path, cwd, policy.writableRoots, turn);
    if (blocked !== null) {
      return { kind: 'decline', reason: blocked };
    }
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
  if (policies.every((level: 'allow' | 'ask' | 'deny'): boolean => level === 'allow')) {
    return { kind: 'accept', source: 'policy' };
  }
  return { kind: 'ask', tool: EDIT_TOOL };
}

/**
 * Reads the paths a file-change item touches: each change's path, and where a move takes it.
 * @param item The item, as Codex starts it.
 * @returns Returns the paths, or null when the item does not say.
 */
export function fileChangePaths(item: Readonly<Record<string, unknown>>): readonly string[] | null {
  const changes: unknown = item['changes'];
  if (!Array.isArray(changes)) {
    return null;
  }
  const paths: string[] = [];
  for (const entry of changes as readonly unknown[]) {
    const change: Readonly<Record<string, unknown>> = recordOf(entry);
    const path: unknown = change['path'];
    if (typeof path !== 'string' || path.length === 0) {
      return null;
    }
    paths.push(path);
    const kind: Readonly<Record<string, unknown>> = recordOf(change['kind']);
    for (const key of ['movePath', 'move_path']) {
      const moved: unknown = kind[key];
      if (typeof moved === 'string' && moved.length > 0) {
        paths.push(moved);
      }
    }
  }
  return paths;
}

/**
 * Says why a write to a path is refused, if it is: outside the write area, on the denied write paths,
 * or in a folder the sandbox keeps read-only — as written, and as its links resolve.
 * @param path The path, absolute or relative to the base.
 * @param base The folder a relative path is resolved against.
 * @param roots The write area.
 * @param turn The turn, for its denied write paths.
 * @returns Returns the reason, or null when the write is inside the boundary.
 */
function writeBlocked(
  path: string,
  base: string,
  roots: readonly string[],
  turn: TurnRequest,
): string | null {
  if (path.includes('\0') || (!isAbsolute(path) && base.length === 0)) {
    return WRITE_AREA_FIXED;
  }
  const absolute: string = resolve(base, path);
  for (const candidate of [absolute, realPathOf(absolute)]) {
    // A root is matched as written or as its own links resolve (on macOS /tmp is /private/tmp), but the
    // path must be inside one both as written and as resolved.
    if (
      !roots.some(
        (root: string): boolean =>
          isWithin(candidate, root) || isWithin(candidate, realPathOf(root)),
      )
    ) {
      return WRITE_AREA_FIXED;
    }
    const segments: readonly string[] = candidate.split(sep);
    const readOnly: string | undefined = SANDBOX_READ_ONLY_NAMES.find((name: string): boolean =>
      segments.includes(name),
    );
    if (readOnly !== undefined) {
      return `Blocked: Codex's sandbox keeps ${readOnly} folders read-only, so the change is not applied.`;
    }
    const denied: string | undefined = turn.deniedWritePaths.find((entry: string): boolean =>
      isAbsolute(entry) ? isWithin(candidate, entry) : containsSegments(segments, entry),
    );
    if (denied !== undefined) {
      return `Blocked: "${path}" is on your denied write paths and cannot be written to.`;
    }
  }
  return null;
}

/**
 * Determines whether a path's segments contain a relative entry's, in order and next to each other:
 * `.env` anywhere, and `config/secrets` as those two folders together anywhere.
 * @param segments The path's segments.
 * @param entry The relative entry.
 * @returns Returns true when the path contains it.
 */
function containsSegments(segments: readonly string[], entry: string): boolean {
  const wanted: readonly string[] = entry
    .split(/[\\/]+/)
    .filter((part: string): boolean => part !== '');
  if (wanted.length === 0) {
    return false;
  }
  for (let start: number = 0; start + wanted.length <= segments.length; start += 1) {
    if (wanted.every((part: string, index: number): boolean => segments[start + index] === part)) {
      return true;
    }
  }
  return false;
}

/**
 * Determines whether a path is a folder or inside it.
 * @param path The absolute path.
 * @param folder The folder.
 * @returns Returns true when it is.
 */
function isWithin(path: string, folder: string): boolean {
  const between: string = relative(resolve(folder), path);
  return between === '' || (!between.startsWith('..') && !isAbsolute(between));
}

/**
 * Resolves the links a path passes through: the deepest part of it that exists, resolved, with the rest
 * appended. A path that does not exist yet is written through its existing parent, which is where a
 * link would take it.
 * @param path The absolute path.
 * @returns Returns the path as the sandbox sees it.
 */
function realPathOf(path: string): string {
  let existing: string = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return resolve(realpathSync(existing), ...rest.reverse());
    } catch {
      const parent: string = dirname(existing);
      if (parent === existing) {
        return path;
      }
      rest.push(existing.slice(parent.length).replace(/^[\\/]+/, ''));
      existing = parent;
    }
  }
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
    'Run each on its own, with no other command joined to it, with `sandbox_permissions` set to',
    '"require_escalated" and a justification. They still ask for permission as any command does. Do',
    'not ask to leave the sandbox for any other command because you expect it to fail: try it first.',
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
