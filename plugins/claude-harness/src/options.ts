// Building the Agent SDK's options for a session: the tool set, the permission gate, the audit hook,
// confinement, the sandbox, the system prompt, and the session's own resume/budget settings.
//
// This is the port of `ClaudeAgentProvider.buildRunOptions`, and the shape is deliberately the same:
//
//   - **structural options are frozen at open** from the turn the session opened with — the working
//     directory, the tool set, the sandbox, the system prompt, resume. Studio's live-session router
//     reopens the session when the working directory or the mode change, and the session reopens
//     itself for a changed sandbox or system prompt, which is what makes freezing them correct rather
//     than merely convenient.
//   - **per-turn closures read the current turn.** The permission gate, the audit hook and the tool
//     handlers all call `getTurn()` on each invocation, so across a held-open session they follow the
//     turn actually running: its posture, its policies, its request id.
//
// The one exception is the model, which is structural but changed live through `Query.setModel`. The
// system prompt and the sandbox are the ones the session watches itself: when either changes, it
// reopens between turns, resuming the same conversation (#955, #1162).

import { homedir } from 'node:os';
import type {
  CanUseTool,
  HookJSONOutput,
  McpSdkServerConfigWithInstance,
  Options,
  PermissionResult,
  PostToolUseHookInput,
  PreToolUseHookInput,
  SandboxSettings,
} from '@anthropic-ai/claude-agent-sdk';
import { blockedCommandMessage, findBlockedCommand } from './blocked-commands';
import { excludedCommandsOf, isExcludedCommand } from './excluded-commands';
import {
  absolutePathsOf,
  CONFINED_WRITE_TOOLS,
  expandNetworkLocations,
  isWriteDenied,
  isWriteWithinRoots,
  writeTargetPath,
} from './confinement';
import { resolveExecutable, runEnvironment, type SessionTemporary } from './environment';
import { coarseGrantSource, prettyToolName, summarizeToolInput } from './format';
import { note } from './log';
import {
  decideReachedHost,
  HOST_REFUSED,
  type HostAsker,
  HostDecisions,
  hostsWithoutAsking,
  NETWORK_PERMISSION,
  reviewRequestedHosts,
  SANDBOX_DENIED_NAMES,
  SANDBOX_NETWORK_TOOL,
} from './network-hosts';
import type { RemoteControlBridge } from './remote-control';
import {
  dockerSocketPaths,
  leavesSandbox,
  osSandboxAvailable,
  RUN_UNSANDBOXED,
  SANDBOX_PERMISSIONS,
  sandboxGuidance,
  type SandboxReach,
  sandboxReach,
  SHELL_TOOL,
  shellRule,
  ShellRuleOutcome,
  UNSANDBOXED_DECLINED,
  unsandboxedAllowed,
  withoutSandboxFlag,
} from './sandbox-rules';
import { STUDIO_TOOL_PREFIX } from './tools';
import type { Choice, ProposedChange, Selection, TurnRequest } from './protocol';

/**
 * Built-in tools auto-allowed whenever the run has something to read: read-only project exploration.
 */
const READ_ONLY_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep'];

/**
 * Built-in file-editing tools auto-allowed under the `auto-edits` posture.
 */
const EDIT_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];

/**
 * Built-in tools the audit log ignores beyond the read-only set: planning and delegation tools, which
 * are not themselves mutating actions. A delegated sub-agent's own tool uses are still audited
 * through their own `PostToolUse` events, so nothing is actually missed.
 */
const AUDIT_SKIP_TOOLS: readonly string[] = ['Task', 'TodoWrite'];

/**
 * The model's built-in clarifying-question tool.
 *
 * 🔑 The one asking path this harness uses, which is why it tells Studio to `omit` its `ask_user` tool:
 * having both would give the model two ways to ask, described differently. It reaches `canUseTool`
 * even under an allow rule, and is answered by returning `{behavior:'allow', updatedInput:{questions,
 * answers}}` — and that is exactly the seam that lets the same question be rendered in Studio *and*
 * forwarded to claude.ai, where the mobile and web clients draw the question card natively.
 */
export const ASK_USER_QUESTION_TOOL: string = 'AskUserQuestion';

/**
 * One suggested answer to a question, as the tool's input carries it.
 */
interface QuestionOption {
  readonly label: string;
  readonly description?: string;
}

/**
 * One question from an `AskUserQuestion` call, reduced to what Studio's input prompt renders.
 */
interface ParsedQuestion {
  readonly question: string;
  readonly options: readonly QuestionOption[];
  readonly selection: Selection;
}

/**
 * What the gate needs from the session in order to decide.
 */
export interface GateContext {
  /**
   * Gets the turn currently running, read per invocation so the gate follows it across a session.
   */
  readonly getTurn: () => TurnRequest;

  /**
   * Gets the session's remote-control bridge, or null when remote control is off or mirror-only.
   */
  readonly getBridge: () => RemoteControlBridge | null;

  /**
   * Gets whether Studio draws the network card (protocol 1.22.0, #1161); absent means it does not.
   */
  readonly drawsNetworkCard?: () => boolean;

  /**
   * Asks Studio to put a permission decision to the user.
   * @param requestId The run the question belongs to.
   * @param name The display name of the action.
   * @param detail A one-line summary of what it will do.
   * @param change The file change it would make, when it writes a file.
   * @returns Returns the decision, and a way to withdraw the question.
   */
  readonly askPermission: (
    requestId: string,
    name: string,
    detail: string,
    change?: ProposedChange,
  ) => { readonly granted: Promise<boolean>; readonly withdraw: () => void };

  /**
   * Asks Studio to put a question to the user.
   * @param requestId The run the question belongs to.
   * @param question The question text.
   * @param choices The suggested answers.
   * @param selection How many of the choices the user may pick.
   * @returns Returns the answer, and a way to withdraw the question.
   */
  readonly askInput: (
    requestId: string,
    question: string,
    choices: readonly Choice[],
    selection: Selection,
  ) => { readonly answer: Promise<string | null>; readonly withdraw: () => void };

  /**
   * Records an executed action to Studio's audit log.
   * @param requestId The run that ran it.
   * @param name The tool's display name.
   * @param detail What it targeted.
   * @param source Why it was allowed.
   * @param sandboxed Whether a shell command ran inside the OS sandbox, when it was one.
   * @param toolId The tool use that ran.
   */
  readonly audit: (
    requestId: string,
    name: string,
    detail: string,
    source: string,
    sandboxed?: boolean,
    toolId?: string,
  ) => void;
}

/**
 * Parses the `questions` array from an `AskUserQuestion` input, defensively — a malformed entry is
 * skipped rather than allowed to derail the turn.
 * @param input The tool input.
 * @returns Returns the usable questions, which may be none.
 */
export function parseQuestions(input: Record<string, unknown>): readonly ParsedQuestion[] {
  const raw: unknown = input['questions'];
  if (!Array.isArray(raw)) {
    return [];
  }
  const questions: ParsedQuestion[] = [];
  for (const item of raw as readonly unknown[]) {
    if (item === null || typeof item !== 'object') {
      continue;
    }
    const record: Record<string, unknown> = item as Record<string, unknown>;
    const question: unknown = record['question'];
    if (typeof question !== 'string' || question.length === 0) {
      continue;
    }
    const options: QuestionOption[] = [];
    if (Array.isArray(record['options'])) {
      for (const candidate of record['options'] as readonly unknown[]) {
        if (candidate === null || typeof candidate !== 'object') {
          continue;
        }
        const option: Record<string, unknown> = candidate as Record<string, unknown>;
        const label: unknown = option['label'];
        if (typeof label !== 'string' || label.length === 0) {
          continue;
        }
        options.push({
          label,
          ...(typeof option['description'] === 'string'
            ? { description: option['description'] }
            : {}),
        });
      }
    }
    // `multiSelect` marks an AND question; Studio draws it as checkboxes and answers with the picked
    // labels joined by ", ", which is the form the tool itself answers a multi-select question in.
    questions.push({
      question,
      options,
      selection: record['multiSelect'] === true ? 'multiple' : 'single',
    });
  }
  return questions;
}

/**
 * Builds the SDK sandbox settings for a session.
 *
 * 🔑 This is where the confinement the permission gate **cannot reach** is expressed. The gate sees a
 * tool's arguments, so it can range-check a file write but not an arbitrary shell command; the OS
 * sandbox sees the syscalls, so it covers `Bash` and the SDK's own web access. Handed to it: the denied
 * write paths (so a shell command cannot write where a file tool may not), the allowed write paths (so
 * a granted shell write to a widened root is not then blocked), the network locations, which have no
 * gate equivalent at all, local ports and the Docker socket when their permissions open them
 * (#1162), and the certificate trust service when its permission does.
 *
 * Every list is omitted when empty, so a user who configured nothing gets precisely the sandbox Studio
 * has always applied, plus the session's temporary folder when it has one, and the cloud metadata
 * names on the denied list, which is never empty (#1161).
 * @param turn The opening turn.
 * @param temporary The session's temporary folder, or null when it has none.
 * @param reach What the sandbox may reach beyond its usual limits.
 * @param dockerSockets The sockets the Docker client talks to.
 * @returns Returns the sandbox settings.
 */
export function sandboxFor(
  turn: TurnRequest,
  temporary: SessionTemporary | null = null,
  reach: SandboxReach = sandboxReach(turn),
  dockerSockets: readonly string[] = dockerSocketPaths(),
): SandboxSettings {
  const sandbox: SandboxSettings = {
    enabled: true,
    // Sandboxed Bash is still gated: the sandbox is defence in depth on top of the prompt, not a
    // replacement for it.
    autoAllowBashIfSandboxed: false,
    // Degrade gracefully where the platform sandbox is missing: run unsandboxed rather than fail.
    failIfUnavailable: false,
  };
  const allowWrite: readonly string[] = [
    ...turn.allowedWritePaths,
    ...(temporary === null ? [] : [temporary.directory]),
  ];
  if (allowWrite.length > 0 || turn.deniedWritePaths.length > 0) {
    sandbox.filesystem = {
      ...(allowWrite.length > 0 ? { allowWrite: [...allowWrite] } : {}),
      ...(absolutePathsOf(turn.deniedWritePaths).length > 0
        ? { denyWrite: absolutePathsOf(turn.deniedWritePaths) }
        : {}),
    };
  }
  const allowLocalBinding: boolean = reach.localPorts === 'allow';
  const allowUnixSockets: readonly string[] = reach.dockerSocket === 'allow' ? dockerSockets : [];
  // The user's list and the hosts that only widen it (#1161), which the sandbox takes as one list.
  const allowedHosts: readonly string[] = hostsWithoutAsking(turn);
  // The metadata names are always on the denied list (#1161), so no allowed wildcard can open one
  // without the gate being asked; the sandbox's denied list wins over its allowed one.
  const deniedHosts: readonly string[] = [
    ...new Set<string>([
      ...expandNetworkLocations(turn.deniedNetworkLocations),
      ...SANDBOX_DENIED_NAMES,
    ]),
  ];
  // Expanded on the way out: the sandbox matches label-for-label, so `*.example.com` reaches it as
  // both itself and the apex it is taken to include. Without that, one list would allow a request
  // through Studio's API tools and block the same request in the shell.
  sandbox.network = {
    ...(allowedHosts.length > 0
      ? { allowedDomains: [...expandNetworkLocations(allowedHosts)] }
      : {}),
    deniedDomains: [...deniedHosts],
    ...(allowLocalBinding ? { allowLocalBinding } : {}),
    ...(allowUnixSockets.length > 0 ? { allowUnixSockets: [...allowUnixSockets] } : {}),
  };
  // macOS's certificate trust service, which Go tools verify TLS through. The SDK keeps it closed
  // because it is a path out that the network rules cannot see, so it opens only when its permission
  // does.
  if (reach.certificateChecks === 'allow') {
    sandbox.enableWeakerNetworkIsolation = true;
  }
  // The commands the user excluded (#1163): handed to the SDK, which runs them outside the sandbox and
  // still through the permission flow. Kept to the patterns this harness understands, so the audit's
  // "ran outside" and the sandbox's agree on every command.
  const excluded: readonly string[] = excludedCommandsOf(turn);
  if (excluded.length > 0) {
    sandbox.excludedCommands = [...excluded];
  }
  return sandbox;
}

/**
 * Sums up what a turn would open the sandbox with, so a session can tell when the one it holds no
 * longer matches: the sandbox is fixed at open, and a permission tightened in Settings has to reach the
 * shell. The levels are in it because Ask and Denied open the same sandbox but tell the agent different
 * things. The temporary folder is not, because it lasts as long as the session does.
 * @param turn The turn.
 * @returns Returns a value that changes when the sandbox would.
 */
export function sandboxSignature(turn: TurnRequest): string {
  return JSON.stringify([sandboxFor(turn), sandboxReach(turn)]);
}

/**
 * Answers the built-in clarifying-question tool: renders each question in Studio and, under remote
 * control, forwards the whole prompt to claude.ai so a peer can answer it natively.
 *
 * Whichever side answers first wins and the other's prompt is dismissed — Studio's through the
 * protocol's `cancel`, claude.ai's through the bridge's own cancel.
 * @param gate What the gate can reach.
 * @param turn The turn in flight.
 * @param input The tool input, carrying its `questions` array.
 * @returns Returns the permission result carrying the answers, or a deny when the user declined.
 */
async function answerQuestions(
  gate: GateContext,
  turn: TurnRequest,
  input: Record<string, unknown>,
): Promise<PermissionResult> {
  const questions: readonly ParsedQuestion[] = parseQuestions(input);
  if (questions.length === 0) {
    // Nothing usable to ask. Allow with the input unchanged so the tool resolves rather than the turn
    // stalling on a malformed call.
    return { behavior: 'allow', updatedInput: input };
  }
  const bridge: RemoteControlBridge | null = gate.getBridge();
  const askLocally: (withdrawn: {
    value: boolean;
  }) => Promise<Record<string, string> | null> = async (withdrawn: {
    value: boolean;
  }): Promise<Record<string, string> | null> => {
    const answers: Record<string, string> = {};
    for (const parsed of questions) {
      const asked: { answer: Promise<string | null>; withdraw: () => void } = gate.askInput(
        turn.requestId,
        parsed.question,
        parsed.options,
        parsed.selection,
      );
      // Registered so a peer answering mid-sequence takes this question off the user's screen
      // rather than leaving them part way through a set that no longer matters.
      pendingWithdraw.push(asked.withdraw);
      const answer: string | null = await asked.answer;
      if (answer === null || withdrawn.value) {
        return null;
      }
      answers[parsed.question] = answer;
    }
    return answers;
  };
  const pendingWithdraw: (() => void)[] = [];
  const withdrawn: { value: boolean } = { value: false };
  if (!bridge?.canPrompt) {
    const answers: Record<string, string> | null = await askLocally(withdrawn);
    return answers === null
      ? { behavior: 'deny', message: 'The user declined to answer.' }
      : { behavior: 'allow', updatedInput: { questions: input['questions'], answers } };
  }
  const peer: { id: string; answer: Promise<Record<string, unknown> | null> } =
    bridge.requestQuestions(input, questions[0]?.question);
  const local: Promise<{ payload: Record<string, unknown> | null; who: 'studio' | 'remote' }> =
    askLocally(withdrawn).then(
      (
        answers: Record<string, string> | null,
      ): { payload: Record<string, unknown> | null; who: 'studio' } => ({
        payload: answers === null ? null : { questions: input['questions'], answers },
        who: 'studio',
      }),
    );
  const remote: Promise<{ payload: Record<string, unknown> | null; who: 'studio' | 'remote' }> =
    peer.answer.then(
      (
        payload: Record<string, unknown> | null,
      ): { payload: Record<string, unknown> | null; who: 'remote' } => ({ payload, who: 'remote' }),
    );
  const winner: { payload: Record<string, unknown> | null; who: 'studio' | 'remote' } =
    await Promise.race([local, remote]);
  if (winner.who === 'remote') {
    withdrawn.value = true;
    for (const withdraw of pendingWithdraw) {
      withdraw();
    }
  } else {
    bridge.cancelQuestion(peer.id);
  }
  // The prompt has settled: return the session to a running turn on claude.ai.
  bridge.clearAction();
  return winner.payload === null
    ? { behavior: 'deny', message: 'The user declined to answer.' }
    : { behavior: 'allow', updatedInput: winner.payload };
}

/**
 * The largest change worth sending with a prompt. A write of a generated file runs to megabytes, and a
 * prompt is not the place for it: past this the prompt shows the path alone, as it always did.
 */
const MAX_CHANGE_LENGTH: number = 512 * 1024;

/**
 * Reads the file change a tool would make from its input (#891), for Studio to show with the prompt:
 * a write's whole content, or an edit's replacements. Any other tool, or input of an unexpected shape,
 * proposes nothing.
 * @param toolName The SDK tool name.
 * @param input The tool's input.
 * @returns Returns the change, or undefined for none.
 */
export function proposedChange(
  toolName: string,
  input: Record<string, unknown>,
): ProposedChange | undefined {
  const path: unknown = input['file_path'];
  if (typeof path !== 'string' || path.length === 0) {
    return undefined;
  }
  let change: ProposedChange | undefined;
  if (toolName === 'Write' && typeof input['content'] === 'string') {
    change = { path, content: input['content'] };
  } else if (toolName === 'Edit') {
    const edit: ProposedChange['edits'] = replacementsOf([input]);
    change = edit === undefined ? undefined : { path, edits: edit };
  } else if (toolName === 'MultiEdit' && Array.isArray(input['edits'])) {
    const edits: ProposedChange['edits'] = replacementsOf(input['edits'] as readonly unknown[]);
    change = edits === undefined ? undefined : { path, edits };
  }
  return change !== undefined && JSON.stringify(change).length <= MAX_CHANGE_LENGTH
    ? change
    : undefined;
}

/**
 * Reads an edit tool's replacements, in its own field names.
 * @param raw The edits as the tool received them.
 * @returns Returns the replacements, or undefined when any is not one.
 */
function replacementsOf(raw: readonly unknown[]): ProposedChange['edits'] {
  const edits: { oldText: string; newText: string; replaceAll?: boolean }[] = [];
  for (const entry of raw) {
    const fields: Record<string, unknown> =
      typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    const oldText: unknown = fields['old_string'];
    const newText: unknown = fields['new_string'];
    if (typeof oldText !== 'string' || typeof newText !== 'string') {
      return undefined;
    }
    edits.push({
      oldText,
      newText,
      ...(fields['replace_all'] === true ? { replaceAll: true } : {}),
    });
  }
  return edits;
}

/**
 * Resolves a tool permission, racing Studio's prompt against the remote peer when a controllable
 * bridge is open.
 *
 * Whichever side answers first wins and the loser's prompt is dismissed. With no controllable bridge —
 * remote control off, or mirror, which is view-only — Studio's prompt alone decides.
 * @param gate What the gate can reach.
 * @param turn The turn in flight.
 * @param displayName The human-facing tool name.
 * @param toolName The raw SDK tool name forwarded to the peer.
 * @param input The tool input forwarded to the peer.
 * @param detail The human-facing detail.
 * @returns Returns true when the tool is approved.
 */
async function decidePermission(
  gate: GateContext,
  turn: TurnRequest,
  displayName: string,
  toolName: string,
  input: Record<string, unknown>,
  detail: string,
): Promise<boolean> {
  const bridge: RemoteControlBridge | null = gate.getBridge();
  const local: { granted: Promise<boolean>; withdraw: () => void } = gate.askPermission(
    turn.requestId,
    displayName,
    detail,
    proposedChange(toolName, input),
  );
  if (!bridge?.canPrompt) {
    return local.granted;
  }
  const peer: { id: string; granted: Promise<boolean> } = bridge.requestPermission(
    toolName,
    input,
    { displayName, description: detail },
  );
  const winner: { granted: boolean; who: 'studio' | 'remote' } = await Promise.race([
    local.granted.then((granted: boolean): { granted: boolean; who: 'studio' } => ({
      granted,
      who: 'studio',
    })),
    peer.granted.then((granted: boolean): { granted: boolean; who: 'remote' } => ({
      granted,
      who: 'remote',
    })),
  ]);
  if (winner.who === 'remote') {
    local.withdraw();
  } else {
    bridge.cancelPermission(peer.id);
  }
  bridge.clearAction();
  return winner.granted;
}

/**
 * Builds the permission gate.
 *
 * The order of the checks is the whole design, and each one is ahead of the next for a reason:
 *
 *  1. **the clarifying question**, which is allowed on every surface and in every mode, because asking
 *     is read-only and the user's answer is itself the gate;
 *  2. **Studio's own tools**, which Studio gates on its own side, so gating them again here would
 *     prompt the user twice for one action;
 *  3. **surface confinement**, so a terminal-docked agent cannot reach the file system at all;
 *  4. **read-only mode**, which denies outright rather than prompting — a chat turn may not act, and
 *     offering the user a way to say yes would contradict the mode they chose;
 *  5. **write confinement**, checked *before* the auto-allow below so an `auto-all` posture is confined
 *     too. A deliberate hard boundary that approving cannot widen: a single yes must not be able to
 *     escape the allowed area, and widening it is a settings decision;
 *  6. **Require OS Sandbox**: with no OS sandbox on this machine, the shell is refused — ahead of the
 *     policy and posture, so an Allowed or auto-all shell still cannot run unprotected;
 *  7. the per-tool **policy** (a Deny stands), then **Auto-Allow Sandboxed Shell Commands**;
 *  8. **a run outside the sandbox** (#1159), a permission of its own that nothing granted to the shell
 *     covers. A Deny of it runs the command sandboxed instead, so the steps from 6 decide that;
 *  9. the **posture**, then the prompt.
 *
 * A host a sandboxed command reaches off the allowed list (#1161) is decided after the mode checks, by
 * its own rules: refused without asking when it is a cloud metadata service or denied, and otherwise
 * put to the user as the network card. The hosts a shell call names up front are reviewed the same way
 * once the call itself has not been refused, and before it is put to the user.
 * @param gate What the gate can reach.
 * @param open The turn the session opened with, which fixes the structural scope.
 * @returns Returns the gate.
 */
export function buildGate(gate: GateContext, open: TurnRequest): CanUseTool {
  const confined: boolean = withholdsBuiltInTools(open);
  const readOnly: boolean = open.mode === 'chat';
  const hasWorkspace: boolean = open.workspaceRoot !== null;
  // The filesystem area a granted write may touch. The first root is the working directory, so a
  // relative target anchors to the workspace. Left empty without a workspace, which keeps the
  // unconfined behaviour a no-workspace run has always had.
  const confinementRoots: readonly string[] = hasWorkspace
    ? [open.workspaceRoot!, ...open.allowedWritePaths]
    : [];
  // Read once per session: whether a sandbox is installed does not change under a running agent.
  const sandboxAvailable: boolean = osSandboxAvailable();
  // What the user decided about hosts this turn, so one host is one prompt whichever road asks.
  const decisions: HostDecisions = new HostDecisions();
  const askerFor: (turn: TurnRequest) => HostAsker = (turn: TurnRequest): HostAsker => ({
    drawsCard: gate.drawsNetworkCard?.() === true,
    ask: (host: string): Promise<boolean> =>
      decidePermission(gate, turn, NETWORK_PERMISSION, SANDBOX_NETWORK_TOOL, { host }, host),
  });
  return async (
    toolName: string,
    requested: Record<string, unknown>,
  ): Promise<PermissionResult> => {
    const turn: TurnRequest = gate.getTurn();
    const unsandboxedPolicy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[RUN_UNSANDBOXED] ?? 'ask';
    const input: Record<string, unknown> =
      leavesSandbox(toolName, requested) && unsandboxedPolicy === 'deny'
        ? withoutSandboxFlag(requested)
        : requested;
    if (toolName === ASK_USER_QUESTION_TOOL) {
      return answerQuestions(gate, turn, input);
    }
    // Studio's own tools carry their policy, their prompt and their audit record on Studio's side —
    // see the note at the top of `tools.ts`. Allowing here is what stops the same action being put to
    // the user twice.
    if (toolName.startsWith(STUDIO_TOOL_PREFIX)) {
      return { behavior: 'allow', updatedInput: input };
    }
    // A terminal's or a tool view's run is confined to what it is docked to: every built-in is denied,
    // because the confinement is about what the agent may *act on*, and a file system is neither. The
    // built-ins are withheld from the model as well (see `buildOptions`); this is the backstop.
    if (confined) {
      return {
        behavior: 'deny',
        message:
          open.surface === 'terminal'
            ? 'This agent can only use the terminal.'
            : 'This agent can only use the tools of the view it is docked to.',
      };
    }
    if (readOnly) {
      return READ_ONLY_TOOLS.includes(toolName)
        ? { behavior: 'allow', updatedInput: input }
        : {
            behavior: 'deny',
            message:
              'Chat mode is read-only — it can inspect but not modify files or run commands.',
          };
    }
    if (toolName === SANDBOX_NETWORK_TOOL) {
      const decision: 'allow' | 'deny' | 'continue' = await decideReachedHost(
        input,
        turn,
        decisions,
        askerFor(turn),
      );
      if (decision === 'allow') {
        return { behavior: 'allow', updatedInput: input };
      }
      if (decision === 'deny') {
        return { behavior: 'deny', message: HOST_REFUSED };
      }
    }
    if (CONFINED_WRITE_TOOLS.includes(toolName)) {
      const target: string | null = writeTargetPath(input);
      if (
        target !== null &&
        confinementRoots.length > 0 &&
        !isWriteWithinRoots(target, confinementRoots)
      ) {
        return {
          behavior: 'deny',
          message:
            `Blocked: "${target}" is outside the agent's allowed write area (the workspace root ` +
            `and your allowed write paths). This is a fixed safety boundary — add the location to ` +
            `your allowed write paths to permit it.`,
        };
      }
      if (
        target !== null &&
        isWriteDenied(target, turn.deniedWritePaths, turn.workspaceRoot ?? homedir())
      ) {
        return {
          behavior: 'deny',
          message: `Blocked: "${target}" is on your denied write paths and cannot be written to.`,
        };
      }
    }
    const shell: ShellRuleOutcome = shellRule(toolName, input, turn, sandboxAvailable);
    if (shell.kind === 'deny') {
      return { behavior: 'deny', message: shell.message };
    }
    const displayName: string = prettyToolName(toolName);
    const policy: 'allow' | 'ask' | 'deny' = turn.toolPolicies[displayName] ?? 'ask';
    if (policy === 'deny') {
      return {
        behavior: 'deny',
        message: `Blocked: the ${displayName} tool is set to Deny in your agent settings.`,
      };
    }
    const call: Record<string, unknown> =
      toolName === SHELL_TOOL
        ? await reviewRequestedHosts(
            input,
            turn,
            decisions,
            askerFor(turn),
            leavesSandbox(toolName, input),
          )
        : input;
    return decideCall(gate, turn, {
      toolName,
      input: call,
      displayName,
      policy,
      shell,
      unsandboxedPolicy,
    });
  };
}

/**
 * What the gate has worked out about a call by the time nothing ahead of it has refused it.
 */
interface PendingCall {
  /**
   * Gets the SDK tool name.
   */
  readonly toolName: string;

  /**
   * Gets the call's input, as it will run.
   */
  readonly input: Record<string, unknown>;

  /**
   * Gets the tool's display name.
   */
  readonly displayName: string;

  /**
   * Gets the tool's policy.
   */
  readonly policy: 'allow' | 'ask' | 'deny';

  /**
   * Gets what the shell rules decided.
   */
  readonly shell: ShellRuleOutcome;

  /**
   * Gets the policy for a run outside the sandbox.
   */
  readonly unsandboxedPolicy: 'allow' | 'ask' | 'deny';
}

/**
 * Decides a call that nothing ahead of it refused: Auto-Allow, a run outside the sandbox, the policy and
 * the posture, and then the prompt. Kept apart from {@link buildGate} so the gate reads as its order.
 * @param gate What the gate can reach.
 * @param turn The turn running.
 * @param call What the gate has worked out about the call.
 * @returns Returns the permission result.
 */
async function decideCall(
  gate: GateContext,
  turn: TurnRequest,
  call: PendingCall,
): Promise<PermissionResult> {
  const { toolName, input, displayName, policy, shell, unsandboxedPolicy }: PendingCall = call;
  if (shell.kind === 'allow') {
    return { behavior: 'allow', updatedInput: input };
  }
  if (leavesSandbox(toolName, input)) {
    if (unsandboxedAllowed(unsandboxedPolicy, turn.permissionPosture)) {
      return { behavior: 'allow', updatedInput: input };
    }
    // The whole command, not the summary: this is the one prompt that must show what it would run,
    // and a session grant is for exactly that command.
    const granted: boolean = await decidePermission(
      gate,
      turn,
      RUN_UNSANDBOXED,
      toolName,
      input,
      typeof input['command'] === 'string' ? input['command'] : summarizeToolInput(input),
    );
    return granted
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: UNSANDBOXED_DECLINED };
  }
  if (
    policy === 'allow' ||
    READ_ONLY_TOOLS.includes(toolName) ||
    turn.permissionPosture === 'auto-all' ||
    (turn.permissionPosture === 'auto-edits' && EDIT_TOOLS.includes(toolName))
  ) {
    // ⛔ `updatedInput` MUST echo the original input: it is what the SDK runs the tool with, and
    // omitting it runs the tool with no arguments and fails as a malformed response.
    return { behavior: 'allow', updatedInput: input };
  }
  const granted: boolean = await decidePermission(
    gate,
    turn,
    displayName,
    toolName,
    input,
    summarizeToolInput(input),
  );
  return granted
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: 'The user declined to run this tool.' };
}

/**
 * Determines whether a turn's agent is kept off this harness's own tools (#965): a terminal's always,
 * and any turn Studio asks it of (protocol 1.16.0) — a tool view's.
 * @param open The turn the session opens with.
 * @returns Returns true when only Studio's tools and the clarifying question are offered.
 */
export function withholdsBuiltInTools(open: TurnRequest): boolean {
  return open.surface === 'terminal' || open.builtInTools === 'none';
}

/**
 * Adds the sandbox guidance to Studio's instructions, for an agent that holds the shell. One that
 * cannot run a command has nothing to be told, and telling it would invite it to try.
 * @param systemPrompt Studio's instructions.
 * @param open The turn the session opens with, which fixes the sandbox.
 * @returns Returns the instructions the session runs under.
 */
export function withSandboxGuidance(systemPrompt: string, open: TurnRequest): string {
  if (open.mode === 'chat' || withholdsBuiltInTools(open)) {
    return systemPrompt;
  }
  const guidance: string = sandboxGuidance(open, osSandboxAvailable(), sandboxReach(open));
  return systemPrompt.length === 0 ? guidance : `${systemPrompt}\n\n${guidance}`;
}

/**
 * Builds the SDK options for a session.
 * @param gate What the permission gate can reach.
 * @param open The turn the session opens with, which fixes the structural options.
 * @param studio The in-process MCP server exposing Studio's tools.
 * @param systemPrompt Studio's instructions for the surface and mode, as the `tools` answer gave them.
 * @param apiKey The API key to authenticate with, or null to use the local Claude login.
 * @param controller The abort controller wired to the SDK query.
 * @param temporary The session's temporary folder, or null when it has none.
 * @returns Returns the options.
 */
export function buildOptions(
  gate: GateContext,
  open: TurnRequest,
  studio: McpSdkServerConfigWithInstance,
  systemPrompt: string,
  apiKey: string | null,
  controller: AbortController,
  temporary: SessionTemporary | null = null,
): Options {
  const readOnly: boolean = open.mode === 'chat';
  const hasReadableContext: boolean = open.workspaceRoot !== null || open.contextPaths.length > 0;
  // Tools the user's policy denies are removed from the model's context outright rather than left to
  // the gate. 🔥 Necessary, not tidy: the Claude Code CLI auto-runs commands its own safety classifier
  // deems harmless — `echo` and the like — **without calling `canUseTool`**, so a gate-only deny would
  // leak them. The gate's deny below stays as a backstop for anything that does reach it.
  // The commands the user keeps agents off (#853) are NOT added here as `Bash(gh:*)` rules: those are
  // fixed when a session opens, so turning the setting off mid-conversation would leave them blocked.
  // The PreToolUse hook below reads the live turn instead, and fires for every Bash call — including
  // the ones the classifier auto-runs (verified in the app, 2026-10-06).
  // A denied run outside the sandbox is not a tool to withhold: it runs sandboxed, which the gate does.
  // Nor are the sandbox's other permissions, which `sandboxFor` applies.
  const disallowedTools: readonly string[] = Object.entries(open.toolPolicies)
    .filter(
      ([tool, value]: [string, string]): boolean =>
        value === 'deny' && !SANDBOX_PERMISSIONS.includes(tool),
    )
    .map(([tool]: [string, string]): string => tool);
  // Read once per session, as the gate does.
  const sandboxAvailable: boolean = osSandboxAvailable();
  const env: Record<string, string> | null = runEnvironment(open.agentShell, apiKey, temporary);
  const executable: string | undefined = resolveExecutable(
    open.providerSettings['claudeExecutable'],
    env ?? process.env,
  );
  note(
    `options: surface=${open.surface} mode=${open.mode} model=${open.model} ` +
      `denied=${disallowedTools.length} roots=${open.allowedWritePaths.length} ` +
      `resume=${String(open.resumeSessionId !== null)}`,
  );
  return {
    model: open.model,
    // `minimal` is not one of the SDK's levels. Studio already clamps to what the handshake declared,
    // so this guards the type rather than the value.
    ...(open.effort !== null && open.effort !== 'minimal'
      ? { effort: open.effort as Options['effort'] }
      : {}),
    // 🔥 Claude Code's thinking display defaults to `omitted`: the model thinks, and the block arrives
    // with its signature and NO text — so every "Thought process" row Studio rendered was empty (#711).
    // `summarized` is the API's summary of the reasoning, not the full trace; there is no cost or
    // privacy trade-off in it, which is why this is not a setting. `adaptive` is already the default
    // where a model supports it, and the CLI accepts it for one that does not: probed 2026-09-16
    // against Haiku 4.5 — the only listed model without `supportsAdaptiveThinking` — and the summary
    // arrived, so it is not gated on the model.
    thinking: { type: 'adaptive', display: 'summarized' },
    cwd: open.workspaceRoot ?? homedir(),
    // ⛔ A folder the user has not trusted (#1504): only their own settings load, never the folder's.
    // Its hooks would be commands, its MCP servers programs, and its CLAUDE.md instructions the user
    // never vetted. Fixed when the session opens, like every other source.
    ...(open.projectSettings === false ? { settingSources: ['user' as const] } : {}),
    ...(open.allowedWritePaths.length > 0
      ? { additionalDirectories: [...open.allowedWritePaths] }
      : {}),
    ...(disallowedTools.length > 0 ? { disallowedTools: [...disallowedTools] } : {}),
    // A confined agent is not shown the built-ins at all (#965), so it cannot reach for them and be
    // refused: only the clarifying question stays. Studio's own tools arrive over MCP regardless.
    ...(withholdsBuiltInTools(open) ? { tools: [ASK_USER_QUESTION_TOOL] } : {}),
    hooks: {
      PreToolUse: [
        {
          hooks: [
            (input): Promise<HookJSONOutput> => {
              // 🔑 Read from the live turn, not the session's first: the setting can change between
              // turns of a held-open session, and the Bash rules above are fixed when it opens.
              const pre: PreToolUseHookInput = input as PreToolUseHookInput;
              const command: unknown =
                pre.tool_name === 'Bash' &&
                typeof pre.tool_input === 'object' &&
                pre.tool_input !== null
                  ? (pre.tool_input as { command?: unknown }).command
                  : undefined;
              const blocked: string | null =
                typeof command === 'string'
                  ? findBlockedCommand(command, gate.getTurn().blockedCommands ?? [])
                  : null;
              if (blocked === null) {
                return Promise.resolve({ continue: true });
              }
              note(`blocked ${blocked} in a Bash command`);
              return Promise.resolve({
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: blockedCommandMessage(blocked),
                },
              });
            },
          ],
        },
      ],
      PostToolUse: [
        {
          hooks: [
            (input): Promise<HookJSONOutput> => {
              try {
                // 🔑 Audited at the **execution point**, not at the gate. `PostToolUse` fires for every
                // tool that actually ran — including the commands the CLI's classifier auto-ran
                // without asking, which a gate-based audit missed entirely — and never fires for a
                // denied tool. The grant path is no longer distinguishable here, so the source is the
                // coarse value computed from the turn's policy and posture.
                const turn: TurnRequest = gate.getTurn();
                const post: PostToolUseHookInput = input as PostToolUseHookInput;
                const raw: string = post.tool_name;
                if (
                  READ_ONLY_TOOLS.includes(raw) ||
                  AUDIT_SKIP_TOOLS.includes(raw) ||
                  raw.startsWith('mcp__')
                ) {
                  return Promise.resolve({ continue: true });
                }
                const displayName: string = prettyToolName(raw);
                const ranInput: Record<string, unknown> =
                  typeof post.tool_input === 'object' && post.tool_input !== null
                    ? (post.tool_input as Record<string, unknown>)
                    : {};
                const left: boolean = leavesSandbox(raw, ranInput);
                // A run outside the sandbox was decided by its own permission, not the shell's, and
                // under Prompt All an Allowed level does not skip the prompt.
                const policy: 'allow' | 'ask' | 'deny' = !left
                  ? (turn.toolPolicies[displayName] ?? 'ask')
                  : turn.permissionPosture === 'prompt'
                    ? 'ask'
                    : (turn.toolPolicies[RUN_UNSANDBOXED] ?? 'ask');
                // A command the user excluded (#1163) ran outside the sandbox without asking to: the
                // SDK took it out, so it is recorded as unsandboxed, and why.
                const excluded: boolean =
                  raw === SHELL_TOOL &&
                  !left &&
                  isExcludedCommand(
                    typeof ranInput['command'] === 'string' ? ranInput['command'] : '',
                    excludedCommandsOf(turn),
                  );
                gate.audit(
                  turn.requestId,
                  displayName,
                  summarizeToolInput(post.tool_input),
                  excluded
                    ? 'excluded'
                    : coarseGrantSource(policy, turn.permissionPosture, EDIT_TOOLS.includes(raw)),
                  raw === SHELL_TOOL ? sandboxAvailable && !left && !excluded : undefined,
                  post.tool_use_id,
                );
              } catch {
                // Auditing is best-effort; it must never disturb the run.
              }
              return Promise.resolve({ continue: true });
            },
          ],
        },
      ],
    },
    sandbox: sandboxFor(open, temporary),
    // ⛔ `snapshot: false` (#955): by default the CLI records a conversation's system prompt on its
    // first request and resends that record on every resume, ignoring a different `append`. Studio's
    // instructions carry the user's prompt profiles and skills, which can change mid-conversation, and
    // the session reopens to apply them — which only works if the prompt is rendered fresh.
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: withSandboxGuidance(systemPrompt, open),
      snapshot: false,
    },
    mcpServers: { studio },
    // Read-only project exploration is auto-allowed when there is something to read; everything else
    // reaches the gate. Studio's own tools are not listed here — the gate allows them by prefix,
    // because their names are not known until Studio has been asked.
    allowedTools: [...(hasReadableContext && !readOnly ? READ_ONLY_TOOLS : [])],
    canUseTool: buildGate(gate, open),
    abortController: controller,
    // Sub-agent text and thinking arrive with `parent_tool_use_id` set, so the renderer can show
    // nested activity as live progress instead of an opaque "Working…" stall.
    forwardSubagentText: true,
    // Replies and thinking stream as they are written (#1070). Without it the harness has only whole
    // messages to forward, so a model that thinks for a minute is a minute of silence, and Studio cannot
    // tell an agent working from one that never started. `events.ts` shows each streamed message once.
    includePartialMessages: true,
    // A branch resumes only up to its anchor and forks to a new session id, so the discarded turns
    // never reach the model and the original session stays resumable.
    ...(open.resumeSessionId !== null ? { resume: open.resumeSessionId } : {}),
    ...(open.resumeSessionId !== null && open.resumeSessionAt !== null
      ? { resumeSessionAt: open.resumeSessionAt }
      : {}),
    ...(open.resumeSessionId !== null && open.forkSession ? { forkSession: true } : {}),
    // Sent as the API-side task budget, so the model paces its tool use and wraps up before the limit
    // rather than being cut off at it.
    ...(open.tokenCap > 0 ? { taskBudget: { total: open.tokenCap } } : {}),
    ...(executable === undefined ? {} : { pathToClaudeCodeExecutable: executable }),
    ...(env === null ? {} : { env }),
  };
}
