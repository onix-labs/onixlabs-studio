import type {
  AiProposedChange,
  AgentContextRef,
  AgentMode,
  AgentSurface,
  AiEffort,
  AiEvent,
  AiImageRef,
  AiInputChoice,
  AiInputSelection,
  AiModelInfo,
  AiPermissionPosture,
  AiRemoteControlMode,
  AiToolPolicy,
  ClaudeExecutableChoice,
  CodexExecutableChoice,
} from '@shared/api/ai-types';
import type { PersonaQuestion } from '@shared/api/persona-learning-protocol';
import type { PersonaSearchHit, PersonaSearchRequest } from '@shared/api/persona-search';
import type { HarnessAuthAction, HarnessAuthState } from '@shared/api/agent-protocol';
import type { AuditGrantSource } from './agent-audit-log';
import type { HostingOp, HostingParams, HostingResponse } from '@shared/api/hosting-protocol';
import type { RunHosting } from '../hosting/hosting-agent-access';

/**
 * The outcome of an edit-decision round-trip as the provider sees it: apply or don't. The
 * "auto-accept from now on" variant is folded into `yes` by the manager, which records the session
 * flag before settling.
 */
export type EditDecisionOutcome = 'yes' | 'no';

/**
 * Reports whether a provider can currently run, with a reason suitable for display.
 */
export interface ProviderAvailability {
  /**
   * Gets a value indicating whether the provider has what it needs to run.
   */
  readonly available: boolean;

  /**
   * Gets a short human-readable description of the availability.
   */
  readonly detail: string;
}

/**
 * The credential material a provider authenticates a run with.
 *
 * ⛔ One field. It used to carry `hasLocalLogin` and `hasCodexLogin` — core's reading of `~/.claude` and
 * `~/.codex` — which made core the authority on whether two named providers were signed in, and obliged
 * it to learn a new probe for every provider that followed (#653). A harness talks to its provider and
 * checks its own login; the Claude harness already does exactly that before it asks for a key. What core
 * can offer is the one credential core stores.
 */
export interface AgentAuth {
  /**
   * Gets the available API key, or null when none is available.
   */
  readonly apiKey: string | null;
}

/**
 * Lets a provider invoke an in-app capability that lives in the renderer (read/write the live editor,
 * etc.) during a run.
 */
export interface AgentBridge {
  /**
   * Invokes an in-app capability and resolves with its result.
   * @param capability The capability name.
   * @param input The capability input.
   * @param timeoutMs An optional reply timeout (ms) overriding the bridge default, for a capability
   * that legitimately runs longer than a normal request (e.g. running a file and awaiting its exit).
   * @returns Returns the capability's result.
   */
  request(capability: string, input: unknown, timeoutMs?: number): Promise<unknown>;
}

/**
 * A skill offered to a run (#301): what the model is told up front, and how the body is fetched when it
 * asks. Progressive disclosure in two halves — the name and description are listed in the system
 * prompt on every turn, the body only when a model decides the task calls for it.
 */
export interface OfferedSkill {
  /**
   * Gets the skill's name, which is what the model passes to load it.
   */
  readonly name: string;

  /**
   * Gets the description the model reads to decide whether the skill applies.
   */
  readonly description: string;

  /**
   * Loads the skill's instructions, and the absolute paths of any files it bundles.
   * @returns Returns the content, or null when the skill has since gone from the library.
   */
  load(): Promise<{ readonly body: string; readonly files: readonly string[] } | null>;
}

/**
 * The user's persona as a run reaches it (#1515): how many memories it may search, their tags, and
 * the two things it may do — search them, and forget what the user asks it to. Bound to the run's
 * surface and language, so a memory scoped elsewhere is never found.
 */
export interface PersonaAccess {
  /**
   * Gets how many memories are in scope; with none, no persona tool is offered.
   */
  readonly memories: number;

  /**
   * Gets the tags those memories carry, most used first, for the agent to search by.
   */
  readonly tags: readonly string[];

  /**
   * Searches the memories in scope.
   * @param request The search.
   * @returns Returns the hits, best first.
   */
  search(request: PersonaSearchRequest): Promise<readonly PersonaSearchHit[]>;

  /**
   * Gets how many open questions there are about the user (#1519).
   */
  readonly questions: number;

  /**
   * Offers one open question for this conversation to ask, at most once per conversation.
   * @returns Returns the question, or null when there is none or one was already offered.
   */
  offerQuestion(): Promise<PersonaQuestion | null>;

  /**
   * Records the user's answer to an open question, as a memory they wrote.
   * @param questionId The question.
   * @param answer What the user said.
   * @returns Returns true when the question was there.
   */
  answerQuestion(questionId: string, answer: string): Promise<boolean>;

  /**
   * Forgets entries the user asked to have forgotten.
   * @param ids The entries' ids.
   * @returns Returns the names of the entries forgotten; an id that names nothing is skipped.
   */
  forget(ids: readonly string[]): Promise<readonly string[]>;
}

/**
 * Describes the hosted repository a run works in, with the run's own way to reach the plugin serving
 * it (#852). `request` is bound to the run: its permission posture, per-tool policies and permission
 * prompt gate an agent's writes, and a write that goes through is audited — a tool calls it and
 * handles none of that itself.
 */
export interface AgentHosting extends RunHosting {
  /**
   * Sends one request to the plugin serving the repository, as this run.
   * @param op The operation.
   * @param params Its parameters.
   * @returns Returns the plugin's answer, or why it was refused.
   */
  request<Op extends HostingOp>(op: Op, params: HostingParams<Op>): Promise<HostingResponse<Op>>;
}

/**
 * The context for a single agent run: the prompt and scope, the resolved credential, an abort signal,
 * the in-app capability bridge, the permission prompt, and the sink that streams provider-agnostic
 * events back to the renderer.
 */
export interface AgentRunContext {
  /**
   * Gets the identifier correlating this run with its streamed events.
   */
  readonly requestId: string;

  /**
   * Gets the user's prompt.
   */
  readonly prompt: string;

  /**
   * Gets the workspace root the agent should act within, or null for none.
   */
  readonly workspaceRoot: string | null;

  /**
   * Gets whether the user trusts the workspace (#1504). An agent in an untrusted one loads none of the
   * workspace's own configuration, whose hooks would be commands run on its behalf.
   */
  readonly workspaceTrusted: boolean;

  /**
   * Gets the identifier of the model to run the turn with (already resolved to one the provider
   * offers).
   */
  readonly model: string;

  /**
   * Gets the stable identifier of the agent conversation this run belongs to (#327), or null when the
   * run has none. Used to correlate session-level events (e.g. discovered commands) to the conversation
   * independently of the per-turn request id.
   */
  readonly agentSessionId: string | null;

  /**
   * Gets the reasoning-effort level to run the turn at (already clamped to one the provider supports),
   * or null to use the provider default.
   */
  readonly effort: AiEffort | null;

  /**
   * Gets how the session should be exposed via the provider's Remote Control feature (#331). `off`
   * unless the run requested otherwise and the provider supports it. Providers that do not support
   * remote control ignore it.
   */
  readonly remoteControl: AiRemoteControlMode;

  /**
   * Gets how much the agent may do without asking the user first.
   */
  readonly permissionPosture: AiPermissionPosture;

  /**
   * Gets the user's default allow/ask/deny decision per gateable tool, keyed by display name (#309).
   * The gate consults it ahead of the prompt: `deny` refuses even under an auto-allowing posture,
   * `allow` skips the prompt, and a missing entry preserves the posture-driven default. Never empty
   * of meaning — an absent key means "ask".
   */
  readonly toolPolicies: Readonly<Record<string, AiToolPolicy>>;

  /**
   * Gets extra absolute directories the agent may write to beyond the workspace root (#310). Empty
   * when the user configured none.
   */
  readonly allowedWritePaths: readonly string[];

  /**
   * Gets paths the agent may never write to, even inside an allowed root (#310): absolute paths or
   * bare path segments. Empty when the user configured none.
   */
  readonly deniedWritePaths: readonly string[];

  /**
   * Gets the hosts the agent may reach. Empty allows any host.
   */
  readonly allowedNetworkLocations: readonly string[];

  /**
   * Gets the hosts a sandboxed command reaches without asking on top of {@link allowedNetworkLocations}
   * (#1161): the development hosts the user keeps on that list, and the hosts they allowed always for
   * this workspace. Unlike the allowed list they never narrow anything. Absent or empty for none.
   */
  readonly trustedNetworkLocations?: readonly string[];

  /**
   * Gets the hosts the agent may never reach, even when the allowed list would permit them.
   */
  readonly deniedNetworkLocations: readonly string[];

  /**
   * Gets the commands the run's sandbox runs outside it (#1163): the global list joined with the
   * workspace's private list and, once reviewed, its shared one. Absent or empty for none. They still
   * go through the permission flow; only the sandbox is removed.
   */
  readonly excludedCommands?: readonly string[];

  /**
   * Gets the per-request token budget the turn is capped to, or 0 for no cap.
   */
  readonly tokenCap: number;

  /**
   * Gets the most steps the turn may take before the agentic loop stops, or 0 for no limit.
   */
  readonly maxSteps: number;

  /**
   * Gets a value indicating whether shell commands are refused where there is no OS sandbox.
   */
  readonly requireSandbox: boolean;

  /**
   * Gets a value indicating whether a sandboxed shell command runs without asking.
   */
  readonly autoAllowSandboxedShell: boolean;

  /**
   * Gets the absolute path of the shell whose login profile the agent's environment is sourced from
   * (#318), or null to inherit the process environment (already hydrated from the default login shell
   * at startup, #317). Lets the agent's Bash use a different shell's `PATH`/exports than the
   * interactive default.
   */
  readonly agentShell: string | null;

  /**
   * Gets which Claude Code CLI the harness spawns for this run. Only the Claude local-login provider
   * reads it; other providers do not spawn a CLI.
   */
  readonly claudeExecutable: ClaudeExecutableChoice;

  /**
   * Gets which Codex binary the harness starts for this run. Only the Codex harness reads it.
   */
  readonly codexExecutable: CodexExecutableChoice;

  /**
   * Gets the identifier of the editor tab that owns this run, so the in-app editor tools act on that
   * tab's editor; null when the run has no owning editor (the standalone agent tab).
   */
  readonly owningTabId: string | null;

  /**
   * Gets what this run acts on, which selects the tool set the providers expose: the open editor
   * document (`editor`) or the owning terminal (`terminal`).
   */
  readonly surface: AgentSurface;

  /**
   * Gets how much autonomy the agent runs with: `agent` (full tools) or `chat` (read-only — it may
   * inspect but never edits or executes).
   */
  readonly mode: AgentMode;

  /**
   * Gets the language of the document owning this run, or null when it has none. Scopes the user's
   * standing prompts and the skills offered (#300, #301).
   */
  readonly language: string | null;

  /**
   * Gets the user's standing system-prompt text for this run — the persona's core (#1514), which
   * replaced prompt profiles (#300) — or empty when no core entry matches. Appended after Studio's
   * own instructions by `promptForSurface`, never in place of them.
   */
  readonly systemPromptExtra: string;

  /**
   * Gets the skills in scope for this run (#301): the ones a model is told about, and may load. Empty
   * when the library has none that apply, in which case no skill tool is offered either.
   */
  readonly skills: readonly OfferedSkill[];

  /**
   * Gets the user's persona as this run reaches it (#1515), or absent/null when there is none to
   * search — in which case no persona tool is offered and the prompt says nothing of it.
   */
  readonly persona?: PersonaAccess | null;

  /**
   * Gets the hosted repository the run works in and a way to reach the plugin serving it (#852), or
   * null when the workspace is in no repository an installed hosting plugin serves — in which case no
   * hosting tool is offered and the prompt says nothing of them.
   */
  readonly hosting: AgentHosting | null;

  /**
   * Gets the commands the agent may not run (#853): the code host's own command-line tools, when the
   * user keeps agents off them and a hosting plugin serves the run's repository — so the agent goes
   * through the plugin's tools instead. Empty otherwise. Each harness enforces it as it can.
   */
  readonly blockedCommands: readonly string[];

  /**
   * Gets the files and folders the user attached to the run's context, referenced by path for the
   * agent to read with its own file tools. Empty when nothing is attached.
   */
  readonly contextPaths: readonly AgentContextRef[];

  /**
   * Gets the images attached to the turn, sent to the model alongside the prompt. Empty when none
   * are attached (and always empty for providers that report no image support).
   */
  readonly images: readonly AiImageRef[];

  /**
   * Gets the provider session to resume so the model keeps the conversation's prior context, or null
   * to start a fresh session (a conversation's first turn). Providers that do not support session
   * continuation ignore it.
   */
  readonly resumeSessionId: string | null;

  /**
   * Gets the provider message to resume up to (and including) when branching a conversation, or null
   * to resume the whole session. Used with {@link resumeSessionId} and {@link forkSession}.
   */
  readonly resumeSessionAt: string | null;

  /**
   * Gets a value indicating whether the resumed session forks to a new session id rather than
   * continuing, so a branch leaves the original session untouched.
   */
  readonly forkSession: boolean;

  /**
   * Gets the credential the run authenticates with.
   */
  readonly auth: AgentAuth;

  /**
   * Gets the signal that aborts the run when the user stops it.
   */
  readonly signal: AbortSignal;

  /**
   * Gets the bridge to the renderer's in-app capabilities.
   */
  readonly bridge: AgentBridge;

  /**
   * Asks the user to permit a gated action, resolving once they answer (or false if the run aborts).
   * @param name The display name of the action requesting permission.
   * @param detail A one-line summary of what the action will do.
   * @param cancel An optional signal that dismisses the local prompt and resolves false when aborted —
   *   used when a remote peer answers the same permission first, so Studio's prompt clears.
   * @param change The file change the action would make, for the prompt to show (#891).
   * @returns Returns true when the user grants permission.
   */
  requestPermission(
    name: string,
    detail: string,
    cancel?: AbortSignal,
    change?: AiProposedChange,
  ): Promise<boolean>;

  /**
   * Records an executed mutating/exec action to the audit log (#308/#311). Called at the execution
   * point — the Claude `PostToolUse` hook and the AI-SDK `gated` wrapper — so classifier-auto-run
   * commands are captured, not only gated ones; denials never reach here. Read-only and in-app tools
   * must not be reported.
   * @param name The tool's display name.
   * @param detail A one-line summary of what the action targets.
   * @param source The coarse reason the action was allowed.
   * @param sandboxed Whether a shell command ran inside the OS sandbox, when it was one.
   * @param toolId The tool use the record is for, when the harness says.
   */
  recordAudit(
    name: string,
    detail: string,
    source: AuditGrantSource,
    sandboxed?: boolean,
    toolId?: string,
  ): void;

  /**
   * Asks the user a question on the agent's behalf, resolving once they answer (or null when they
   * decline or the run aborts). The provider blocks on the answer exactly as it blocks on a
   * permission decision.
   * @param question The question the agent is asking.
   * @param choices The suggested answers, or empty for a free-form question.
   * @param cancel An optional signal that dismisses the local prompt and resolves null when aborted —
   *   used when a remote peer answers the same question first, so Studio's prompt clears.
   * @param selection How many of the choices the user may pick; one when omitted. Several picks are
   *   answered as their labels joined with ", ".
   * @returns Returns the user's answer, or null when they declined.
   */
  requestInput(
    question: string,
    choices: readonly AiInputChoice[],
    cancel?: AbortSignal,
    selection?: AiInputSelection,
  ): Promise<string | null>;

  /**
   * Asks the user to decide on a staged edit preview (showing as a diff in the document well for
   * code targets), resolving once they apply or reject it — or immediately with `yes` when edits are
   * being auto-accepted for the session. Resolves `no` if the run aborts first.
   * @param name The display name of the document being edited.
   * @param detail A one-line summary of the staged change.
   * @param hasDiff Whether the staged change is showing as a diff in the document well.
   * @returns Returns the decision.
   */
  requestEditDecision(name: string, detail: string, hasDiff: boolean): Promise<EditDecisionOutcome>;

  /**
   * Emits a streamed event for this run.
   * @param event The event to emit (its `requestId` must match this run).
   */
  emit(event: AiEvent): void;

  /**
   * Registers (or clears, with null) the run's mid-run steering handler. A provider that supports
   * streaming input registers a handler that takes an injected user message and returns whether the
   * run accepted it; while no handler is registered, steer requests for this run are refused and the
   * renderer queues the message for after the run instead.
   * @param handler The handler, or null to stop accepting steered messages.
   */
  setSteerHandler(handler: ((text: string) => boolean) | null): void;
}

/**
 * How a provider maintains a conversation, which decides whether it can hold a live session (#324):
 *
 * - `live-harness`: an external agentic runtime (Claude Code, OpenAI Codex) driven as a subprocess that
 *   owns its own loop and tools and can keep a session open across turns.
 * - `stateless`: a raw model endpoint (via the Vercel AI SDK) where Studio owns the loop and the
 *   "session" is the replayed transcript — nothing is held open between turns.
 */
export type AgentSessionModel = 'live-harness' | 'stateless';

/**
 * A provider's live conversation session for one agent, held open across turns (#324; live-harness
 * providers only). This is the **target contract implemented in P3 (#327)** — it is declared here so the
 * seam is fixed, but is **not yet wired at runtime**: today's per-turn {@link AgentProvider.run} still
 * drives every provider. A stateless provider satisfies it trivially (each {@link turn} is one call).
 */
export interface AgentSession {
  /**
   * Gets the provider session id once known (from the first turn's `session` event), or null before.
   */
  readonly id: string | null;

  /**
   * Gets a value indicating whether the session can still take a turn. It goes false when the session is
   * closed, or when its held-open harness has ended underneath it (the subprocess exited, the message
   * stream closed) — a state a caller cannot otherwise see. A turn dispatched to a session that is no
   * longer alive would never settle (nothing remains to stream its events or resolve it), leaving the
   * conversation stuck "Working" forever, so the manager checks this before reusing a held-open session
   * and reopens a fresh one instead when it reads false.
   */
  readonly alive: boolean;

  /**
   * Runs a turn in this session, streaming events through the context until the turn settles and leaving
   * the session open for the next turn.
   * @param context The turn's context.
   */
  turn(context: AgentRunContext): Promise<void>;

  /**
   * Interrupts the in-flight turn, leaving the session open for the next turn (maps to the harness's
   * interrupt — distinct from {@link close}).
   */
  interrupt(): void;

  /**
   * Stops a task the session is running in the background, if the harness supports it. The task settles
   * as `stopped` through the ordinary lifecycle events. Optional: a provider with no task model (the
   * stateless AI-SDK path, Codex) simply does not implement it, and the control degrades to absent.
   * @param taskId The provider's identifier for the task.
   */
  stopTask?(taskId: string): void;

  /**
   * Re-aims the session's Remote Control exposure (#331) in place: attaches, detaches, or changes the
   * mode of its claude.ai/code bridge without ending the session, so a toggle lands immediately — even
   * mid-run — rather than waiting for a session reopen that a held-open harness never performs.
   * Optional: a provider without the feature (the AI-SDK path, Codex) simply does not implement it,
   * and the control degrades to absent.
   * @param mode The remote-control mode the session should now be exposed at.
   */
  setRemoteControl?(mode: AiRemoteControlMode): void;

  /**
   * Panic-stops the session: stops its live background tasks, interrupts whatever turn is in flight
   * (including one no run is awaiting — a task- or peer-driven turn), and escalates to closing the
   * session outright if the harness does not respond. The user's Stop is a promise that everything
   * halts, not a request. Optional: a provider without the graduated path simply does not implement
   * it, and the manager closes the session instead.
   */
  panicStop?(): void;

  /**
   * Registers a listener for the session ending on its own — its harness died between turns, or a
   * panic stop escalated to closing it — so the manager can tell the renderer, whose task registry has
   * nothing left to settle it. Fires at most once, and not for a close the manager itself requested.
   * Optional: a provider that only ever ends when closed has nothing to report.
   * @param listener Invoked with why the session ended.
   */
  onEnded?(listener: (reason: string) => void): void;

  /**
   * Ends the session and releases its resources (the harness subprocess).
   */
  close(): Promise<void>;
}

/**
 * A provider-agnostic agent implementation. Concrete providers (Claude Agent SDK, Vercel AI SDK) wrap
 * their own SDK behind this seam and parse their output into the shared {@link AiEvent} protocol.
 */
export interface AgentProvider {
  /**
   * Gets the provider's stable identifier — the id of the connection it serves.
   */
  readonly id: string;

  /**
   * Gets the provider's human-readable label.
   */
  readonly label: string;

  /**
   * Gets the models the provider can run a turn with, in display order.
   */
  readonly models: readonly AiModelInfo[];

  /**
   * Gets the identifier of the provider's default model (always present in {@link models}).
   */
  readonly defaultModelId: string;

  /**
   * Gets a value indicating whether the provider accepts image input on a turn.
   */
  readonly supportsImages: boolean;

  /**
   * Gets the reasoning-effort levels the provider offers (least to most), or empty when it has none
   * selectable. Surfaced to the renderer so the `/effort` command gates and offers the right levels.
   */
  readonly supportedEfforts: readonly AiEffort[];

  /**
   * Gets a value indicating whether the provider can expose a session to another machine via its own
   * Remote Control feature (#331). Surfaced to the renderer so the remote-control control is offered
   * only where it works.
   */
  readonly supportsRemoteControl: boolean;

  /**
   * Gets a value indicating whether the provider can sign its user in (#1080), so far as is known: a
   * harness that has not yet been asked is assumed able, and one that answered without `auth` is not.
   * Absent means it cannot.
   */
  readonly offersSignIn?: boolean;

  /**
   * Gets whether the provider can be told to leave an untrusted folder's own configuration alone (its
   * hooks, tool servers and settings), which it must before it runs there at all — including to scan
   * the folder before the user trusts it (#1504). Null until known: a harness says so only once it has
   * been started. Absent means it never needs telling.
   */
  readonly ignoresUntrustedSettings?: boolean | null;

  /**
   * Gets how the provider maintains a conversation — whether it can hold a live session (#324).
   * `live-harness` providers will open an {@link AgentSession}; `stateless` providers run per-turn. This
   * is a classification only in P2 (#326); the live-session runtime lands in P3 (#327).
   */
  readonly sessionModel: AgentSessionModel;

  /**
   * Reports whether the provider can run with the given credential.
   * @param auth The resolved credential material.
   * @returns Returns the availability descriptor.
   */
  describeAvailability(auth: AgentAuth): ProviderAvailability;

  /**
   * Runs a single agent turn, streaming events through the context until the turn ends or aborts.
   * @param context The run context.
   */
  run(context: AgentRunContext): Promise<void>;

  /**
   * Opens a live session for one agent, held open across turns (#324/#327). Only `live-harness`
   * providers implement this; `stateless` providers omit it and run per-turn through {@link run}. The
   * runtime wiring lands in P3 — the transient {@link run} path stays the default until then.
   * @param context The context of the turn the session opens for.
   * @returns Returns the live session.
   */
  openSession?(context: AgentRunContext): AgentSession;

  /**
   * Asks the provider what models it can run, or omits it when it cannot say.
   *
   * ⛔ Returns what was *reported*, not a merged result: merging the discovered list into the
   * connection's own, resolving each model's context window and phrasing the outcome for the settings
   * dialog are all core's, and a provider that did them would be a provider that could disagree with
   * another about the same model.
   * @param auth The connection's credential, for a provider that must authenticate to ask.
   * @param settings Settings for this discovery that are not part of the connection — today, the
   * Claude CLI choice, which is an application-wide setting rather than a connection field and so has
   * nowhere else to ride. Merged over the provider's own settings.
   * @returns Returns the report, or null when discovery could not run at all.
   */
  discoverModels?(
    auth: AgentAuth,
    settings?: Readonly<Record<string, unknown>>,
  ): Promise<AgentModelReport | null>;

  /**
   * Signs the provider's user in, reports whether they are signed in, or signs them out (#1080).
   *
   * Optional because only a provider that runs as a harness can, and only when its harness answers
   * `auth`. The result settles null when it cannot, which the caller reads as "this plugin cannot sign
   * anyone in" rather than as signed out.
   * @param action What to do.
   * @param settings Settings for this exchange beyond the provider's own, as for discovery.
   * @param onProgress Receives the states a sign-in passes through before it settles.
   * @returns Returns the settling state, and a way to cancel a sign-in in flight.
   */
  signIn?(
    action: HarnessAuthAction,
    settings: Readonly<Record<string, unknown>>,
    onProgress: (state: HarnessAuthState) => void,
  ): AgentSignIn;
}

/**
 * A sign-in exchange in flight (#1080).
 */
export interface AgentSignIn {
  /**
   * Gets the state that settles the exchange, or null when the provider could not answer.
   */
  readonly result: Promise<HarnessAuthState | null>;

  /**
   * Cancels the exchange. Does nothing once it has settled.
   */
  readonly cancel: () => void;
}

/**
 * What a provider reports when asked what it can run.
 *
 * ⛔ Two fields rather than an array, because a discovery that found nothing is the case a user actually
 * has to act on and "no models" is not a reason. An unreachable local server, a connection with no API
 * key and a gateway answering 403 are three different things to go and fix, and a provider is the only
 * thing that knows which one happened.
 */
export interface AgentModelReport {
  /**
   * Gets the models reported, which may be empty.
   *
   * ⛔ `contextWindow` is the provider's to report (protocol 1.10.0). Core used to resolve it from the
   * model id against a table naming `gpt-4o`, `claude-opus-4-8` and the rest — which is exactly the
   * provider knowledge that cannot live here. Undefined means unknown, and stays unknown: Studio shows
   * no window rather than a default (protocol 1.13.0).
   */
  readonly models: readonly { id: string; label?: string; contextWindow?: number }[];

  /**
   * Gets why the list is empty, or null when the provider has nothing to add.
   *
   * ⚠️ Read only when {@link models} is empty. A provider that reported models is reporting models, and
   * how a successful discovery reads in Settings is core's wording, decided once.
   */
  readonly detail: string | null;
}
