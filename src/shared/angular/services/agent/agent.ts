import {
  computed,
  DestroyRef,
  inject,
  Injector,
  Service,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { AgentControls, AgentPhase, agentControls, agentPhase } from './agent-controls';
import type { ProposedDiff } from '@shared/angular/components/agent-cards/agent-edit-diff/proposed-diff';
import { ProposedChanges } from './proposed-changes';
import type {
  AgentContextRef,
  AgentMode,
  AiConnection,
  AgentSurface,
  AiEditDecision,
  AiEffort,
  AiEvent,
  AiSlashCommand,
  AiImageRef,
  AiInputChoice,
  AiInputSelection,
  AiModelInfo,
  AiPermissionRemember,
  AiProposedChange,
  AiProviderId,
  AiProviderInfo,
  AiSignInRequest,
  AiSignInStatus,
  AiRemoteControlMode,
  AiRunState,
  AiTaskProgressEvent,
  AiTaskStartedEvent,
  AiTaskUpdatedEvent,
  AiTurnStartedEvent,
  RunPermissions,
} from '@shared/api/ai-types';
import { API_KEY_AUTH, runPermissions, workspaceLevels } from '@shared/api/ai-types';
import { isAlwaysDeniedHost, readRequestedHost } from '@shared/api/network-locations';
import { AiRuntime } from '../ai-runtime/ai-runtime';
import { AgentEngine } from '../agent-engine/agent-engine';
import { defaultEffort } from './default-effort';
import { Log } from '@shared/angular/services/log/log';
import { AgentPerf } from '@shared/angular/services/agent-perf/agent-perf';
import {
  NotificationAction,
  Notifications,
} from '@shared/angular/services/notifications/notifications';
import { CoreNotificationType } from '@shared/angular/services/notifications/core-notification-types';
import { AgentTasks } from '@shared/angular/services/agent-tasks/agent-tasks';
import { Persona } from '@shared/angular/services/persona/persona';
import { Settings } from '@shared/angular/services/settings/settings';
import { WorkspacePermissions } from '@shared/angular/services/workspace-permissions/workspace-permissions';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { AGENT_RUN_OWNER } from './agent-run-owner';
import { AGENT_WORKSPACE_ROOT } from './agent-workspace-root';
import { isNotLoggedInReply, looksLikeAuthFailure } from './auth-failure';
import { startingModel } from '@shared/angular/services/agent-engine/engine-options';

/**
 * How long, in milliseconds, streamed text deltas are buffered before they are folded into the
 * transcript.
 *
 * Every flush costs a row rebuild and a render in each view showing the conversation, so this is the
 * multiplier on the whole transcript pipeline. It used to be one frame (16ms), which repaints at
 * display cadence — but text is not animation: nobody reads at 60Hz, and the difference between 30 and
 * 60 updates a second is invisible in prose while the work behind it is exactly double. Halving the
 * rate halves the streaming cost of every mounted view at once, which is what leaves the main thread
 * free enough to keep up with typing.
 */
export const STREAM_FLUSH_MS: number = 33;

/**
 * How long a Stop gives the main process to land a terminal status before the renderer settles the
 * stop locally, in milliseconds. Longer than the main process's own panic escalation (which closes a
 * wedged session and emits the status), so the local landing is the fallback of last resort — the UI
 * must never stay "Working" after the user said stop, whatever the harness is doing.
 */
export const STOP_SETTLE_DEADLINE_MS: number = 8_000;

/**
 * How long a task Stop waits for the provider to settle the task before the renderer stops tracking
 * it, in milliseconds. A harness that heard the stop answers within a second; one that did not — dead,
 * wedged, or a provider that never answered `task.stop` — never will, and a task that cannot be
 * stopped and cannot be dismissed is a row in the tasks menu that lies forever.
 */
export const TASK_STOP_DEADLINE_MS: number = STOP_SETTLE_DEADLINE_MS;

/**
 * How long an adopted report-back turn may go without a single event before the conversation stops
 * showing "Working" for it, in milliseconds. The CLI starts its report within a second of a task
 * settling, but a harness that forwards whole messages is silent while the model thinks, until its
 * first message is complete. 15 seconds proved far too short (it released real reports mid-thought).
 * Releasing is no longer destructive either: a late event re-attaches the turn (`admitsSessionEvent`),
 * so this only bounds the spinner for a report that genuinely never comes.
 *
 * ⚠️ A fallback since #1070. A harness that says when it begins a turn (`turn-started`) retires the
 * deadline for that turn, which then ends on its status however long the model thinks; this now covers
 * an older harness, and a CLI that never resumed at all.
 */
export const ADOPTION_DEADLINE_MS: number = 60_000;

/**
 * Identifies the kind of transcript item.
 *
 * ⛔ `notice` is **not** something the agent said. It is Studio, or the harness underneath it,
 * reporting on its own machinery — a background task settling, housekeeping from a previous session.
 * It was written as `assistant` text until #691, which meant a sentence the model never produced was
 * rendered in the model's voice, indistinguishable from an answer. Anything a user cannot ask the
 * agent about, and the agent would not recognise having said, belongs here.
 */
export type AgentItemKind =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool'
  | 'permission'
  | 'input-request'
  | 'edit-decision'
  | 'workspace-proposal'
  | 'error'
  | 'notice';

/**
 * Identifies where a workspace proposal stands (#876): waiting for the user, made, or put aside.
 */
export type AgentProposalState = 'pending' | 'created' | 'dismissed';

/**
 * Identifies the lifecycle state of a tool item.
 */
export type AgentToolState = 'running' | 'backgrounded' | 'ok' | 'error';

/**
 * A task the agent has started and not yet seen settle — a `run_in_background` command, a subagent, or
 * a local workflow. Live-session state: the registry is rebuilt from the provider's events and never
 * persisted, because a task belongs to the harness session rather than to the transcript.
 */
export interface AgentTask {
  /**
   * Gets the provider's identifier for the task, the key every later event for it carries.
   */
  readonly taskId: string;

  /**
   * Gets the `toolId` of the tool use that launched the task, when one did, joining the task to its
   * tool card in the transcript.
   */
  readonly toolId?: string;

  /**
   * Gets the latest description of what the task is doing, refreshed as progress arrives.
   */
  readonly description: string;

  /**
   * Gets the subagent type, when the task is a Task-tool subagent.
   */
  readonly agentType?: string;

  /**
   * Gets the workflow's name, when the task is a local workflow.
   */
  readonly workflowName?: string;

  /**
   * Gets the name of the last tool the task ran, when it has reported one.
   */
  readonly lastToolName?: string;

  /**
   * Gets the task's running total of tokens consumed.
   */
  readonly tokens: number;

  /**
   * Gets the task's running count of tool uses.
   */
  readonly toolUses: number;

  /**
   * Gets how long the task has been running, in milliseconds, as last reported.
   */
  readonly durationMs: number;

  /**
   * Gets when Studio saw the task start, in epoch milliseconds, so its running time can tick live
   * rather than wait on the provider's next report (#1419).
   */
  readonly startedAt?: number;

  /**
   * Gets the task's lifecycle state as last patched by the provider.
   */
  readonly status: 'pending' | 'running' | 'paused';

  /**
   * Gets whether the task has been moved to the background.
   */
  readonly backgrounded: boolean;

  /**
   * Gets whether the task is ambient housekeeping the transcript hides. It stays in the registry so a
   * tasks surface can list it, but raises no inline note.
   */
  readonly skipTranscript: boolean;
}

/**
 * Identifies the state of a permission request item.
 */
export type AgentPermissionState = 'pending' | 'allowed' | 'denied' | 'dismissed' | 'expired';

/**
 * Identifies the state of an input-request (agent question) item: awaiting the user's answer,
 * answered, or dismissed (the user skipped it, or the run ended before an answer).
 */
export type AgentInputState = 'pending' | 'answered' | 'dismissed';

/**
 * Identifies the state of an edit-decision (staged edit preview) item: awaiting the user's decision,
 * applied, rejected, or dismissed (the run ended before a decision).
 */
export type AgentEditDecisionState = 'pending' | 'applied' | 'rejected' | 'dismissed';

/**
 * A single item in the agent transcript. The fields used depend on {@link kind}: user/assistant/
 * thinking carry {@link text}; tool carries the tool fields; permission carries the permission fields.
 */
export interface AgentItem {
  /**
   * Gets the unique identifier of the item.
   */
  readonly id: string;

  /**
   * Gets the item kind.
   */
  readonly kind: AgentItemKind;

  /**
   * Gets the text content (user/assistant/thinking items).
   */
  readonly text: string;

  /**
   * Gets whether the item is closed to continuation, so streamed text never folds into it. Set on
   * out-of-band notes the agent did not stream — a background-task settle, for instance — which are
   * complete sentences in their own right and must not absorb whatever the agent says next.
   */
  readonly sealed?: boolean;

  /**
   * Gets what a notice has to say beyond its title, or undefined for a notice that is its title
   * alone. A notice renders as a chip on the rail like a tool call — the title on the chip, this
   * behind its expander — so the two are carried apart rather than joined into one sentence the view
   * would have to split back up.
   */
  readonly detail?: string;

  /**
   * Gets the images attached to a user message (pasted or dropped into the composer), rendered as
   * thumbnails and persisted with the transcript.
   */
  readonly images?: readonly AiImageRef[];

  /**
   * Gets when the item was added to the transcript, in epoch milliseconds (#1419). Absent from items
   * saved before entries were timed, which show no time.
   */
  readonly createdAt?: number;

  /**
   * Gets when a tool call finished, in epoch milliseconds, so the transcript can say how long it took
   * (#1419). Absent while it runs (or runs in the background) and from older transcripts.
   */
  readonly endedAt?: number;

  /**
   * Gets the correlation id of a tool use.
   */
  readonly toolId?: string;

  /**
   * Gets the tool's display name.
   */
  readonly toolName?: string;

  /**
   * Gets a one-line summary of the tool input.
   */
  readonly toolDetail?: string;

  /**
   * Gets why the command ran outside the OS sandbox, or undefined when it did not (#1160).
   */
  readonly toolUnsandboxed?: string;

  /**
   * Gets the tool's lifecycle state.
   */
  readonly toolState?: AgentToolState;

  /**
   * Gets the tool's full input, pretty-printed, for the expanded raw-detail view (clamped at the
   * source when enormous).
   */
  readonly toolInput?: string;

  /**
   * Gets the tool's raw output — or its error detail when it failed — for the expanded raw-detail
   * view (clamped at the source when enormous).
   */
  readonly toolOutput?: string;

  /**
   * Gets the id used to answer a permission request.
   */
  readonly permissionId?: string;

  /**
   * Gets the display name of the tool requesting permission.
   */
  readonly permissionName?: string;

  /**
   * Gets a one-line summary of what the gated tool will do.
   */
  readonly permissionDetail?: string;

  /**
   * Gets the permission request's state.
   */
  readonly permissionState?: AgentPermissionState;

  /**
   * Gets a value indicating whether the asking run is workspace-scoped, so the prompt can offer a
   * workspace-remember option.
   */
  readonly permissionHasWorkspace?: boolean;

  /**
   * Gets how a grant can be remembered (#979): for any use of the tool, for the exact command shown,
   * for the session only, or for the one network host shown (#1161). Undefined means any use of the
   * tool.
   */
  readonly permissionRemembers?: 'tool' | 'command' | 'session' | 'session-command' | 'host';

  /**
   * Gets how long the broker remembers the grant (granted permission items only; undefined for a
   * one-off grant).
   */
  readonly permissionRemember?: AiPermissionRemember;

  /**
   * Gets the change a permission to edit or write a file would make, worked out when the request
   * arrived (#891), or undefined for a permission that changes no file.
   */
  readonly permissionDiff?: ProposedDiff;

  /**
   * Gets the id used to answer an input request (an agent question).
   */
  readonly inputId?: string;

  /**
   * Gets the question the agent is asking.
   */
  readonly inputQuestion?: string;

  /**
   * Gets the suggested answers the user can pick from (empty for a free-form question).
   */
  readonly inputChoices?: readonly AiInputChoice[];

  /**
   * Gets how many of the suggested answers the user may pick, or undefined for one.
   */
  readonly inputSelection?: AiInputSelection;

  /**
   * Gets the input request's state.
   */
  readonly inputState?: AgentInputState;

  /**
   * Gets the name the agent suggests for the project's folder (workspace proposals only, #876).
   */
  readonly proposalName?: string;

  /**
   * Gets what the project is, in a line or two (workspace proposals only, when the agent said).
   */
  readonly proposalSummary?: string;

  /**
   * Gets the handoff the workspace's agent starts from, as Markdown (workspace proposals only).
   */
  readonly proposalHandoff?: string;

  /**
   * Gets where the proposal stands (workspace proposals only).
   */
  readonly proposalState?: AgentProposalState;

  /**
   * Gets where the project was made (created workspace proposals only).
   */
  readonly proposalPath?: string;

  /**
   * Gets the answer the user gave (answered input requests only).
   */
  readonly inputAnswer?: string;

  /**
   * Gets the id used to answer an edit-decision request (a staged edit preview).
   */
  readonly decisionId?: string;

  /**
   * Gets the display name of the document a staged edit targets.
   */
  readonly decisionName?: string;

  /**
   * Gets the one-line summary of a staged edit.
   */
  readonly decisionDetail?: string;

  /**
   * Gets the edit decision's state.
   */
  readonly decisionState?: AgentEditDecisionState;

  /**
   * Gets a value indicating whether the staged change is showing as a diff in the document well.
   */
  readonly decisionHasDiff?: boolean;

  /**
   * Gets a value indicating whether the grant also turned on auto-accepting edits for the session
   * (applied edit decisions only).
   */
  readonly decisionAuto?: boolean;

  /**
   * Gets the full failure detail of an error item (the raw provider error), shown in its expandable
   * diagnostics; undefined when the cause line already carries everything.
   */
  readonly errorDetail?: string;

  /**
   * Gets the provider/model readout of an error item (what the failed run was going through).
   */
  readonly errorProvider?: string;

  /**
   * Gets the failed-tool context of an error item (the failing tool's name and its error output),
   * when a tool failure preceded the run's end.
   */
  readonly errorToolContext?: string;

  /**
   * Gets the prompt of the turn that failed, enabling the error item's one-click retry; undefined
   * when the failed turn's prompt is unknown (no retry is offered).
   */
  readonly errorPrompt?: string;

  /**
   * Gets the images the failed turn carried, so its retry resends them with the prompt.
   */
  readonly errorImages?: readonly AiImageRef[];

  /**
   * Gets the context the failed turn carried, so its retry resends it. Held on the item because the
   * turn consumed the conversation's attachments when it started.
   */
  readonly errorContext?: readonly AgentContextRef[];

  /**
   * Gets a value indicating whether the error item's turn has been retried (the retry affordance is
   * spent).
   */
  readonly errorRetried?: boolean;

  /**
   * Gets the provider's identifier for an assistant item's message (the Claude SDK message uuid),
   * anchoring conversation branching: a rewind forks the session resumed up to the last anchored
   * assistant item it keeps. Absent for providers without sessions.
   */
  readonly providerMessageId?: string;

  /**
   * Gets the identifier of the sub-agent this item belongs to — the {@link toolId} of the Task tool
   * item that spawned it — so it renders nested under that lane. Absent for top-level items.
   */
  readonly parentToolId?: string;

  /**
   * Gets the type of the sub-agent a Task tool item spawns (e.g. `Explore`), labelling its lane.
   */
  readonly agentType?: string;

  /**
   * Gets the tokens a sub-agent has consumed so far (input plus output, accumulated across its
   * turns), shown on its lane's status line. Task tool items only.
   */
  readonly agentTokens?: number;
}

/**
 * A conversation branch point: bumped each time the user rewinds (edit-and-resend or retry), carrying
 * the full original transcript so the hosting conversation can preserve the original line as its own
 * reachable record before the edited line continues under a new one.
 */
export interface AgentBranchPoint {
  /**
   * Gets the branch counter (0 before any branch).
   */
  readonly epoch: number;

  /**
   * Gets the full transcript as it stood before the rewind (empty before any branch).
   */
  readonly origin: readonly AgentItem[];

  /**
   * Gets the provider session the original line was on, so its record stays resumable.
   */
  readonly originSessionId: string | null;
}

/**
 * A message the user sent while a run was executing, waiting to dispatch: it is sent automatically
 * when the run completes, and can be edited or removed before then.
 */
export interface AgentQueuedMessage {
  /**
   * Gets the entry's unique identifier.
   */
  readonly id: string;

  /**
   * Gets the queued message text.
   */
  readonly text: string;

  /**
   * Gets the owning tab captured when the message was queued (as for `send`), or undefined to fall
   * back to the last turn's tab when dispatched.
   */
  readonly owningTabId?: string;

  /**
   * Gets the surface captured when the message was queued, or undefined to fall back to the last
   * turn's surface when dispatched.
   */
  readonly surface?: AgentSurface;

  /**
   * Gets the images attached to the queued message, sent with it when it dispatches. Not persisted
   * with the conversation (a restored queue is text-only).
   */
  readonly images?: readonly AiImageRef[];
}

/**
 * Owns a single agent conversation: it drives runs through the {@link AiRuntime} and folds the
 * streamed provider-agnostic events into a structured transcript (text, reasoning, tool activity,
 * inline permission prompts). State is exposed as signals so the hosting view renders the
 * conversation. The provider/model the run goes through is the global selection owned by
 * {@link AgentEngine}.
 *
 * This service is per-conversation, not a singleton: it is provided at the {@link AgentChat}
 * component level so every agent tab and the dockable agent panel each get their own transcript.
 */
@Service({ autoProvided: false })
export class Agent {
  /**
   * Holds the agent runtime the conversation runs through.
   */
  private readonly runtime: AiRuntime = inject(AiRuntime);

  /**
   * Holds the global engine: the registered providers and the app-wide default selection this
   * conversation falls back to until it picks its own provider/model.
   */
  private readonly engine: AgentEngine = inject(AgentEngine);

  /**
   * Holds this conversation's own connection choice, or null to follow the global default. Set per
   * conversation so each agent can run through a different connection.
   */
  private readonly providerOverride: WritableSignal<AiProviderId | null> =
    signal<AiProviderId | null>(null);

  /**
   * Holds this conversation's own model choice, or null to follow the effective provider's default.
   */
  private readonly modelOverride: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the connection this conversation's runs go through: its own choice, or the global default.
   */
  public readonly provider: Signal<AiProviderId> = computed(
    (): AiProviderId => this.providerOverride() ?? this.engine.provider(),
  );

  /**
   * Gets the descriptor of this conversation's effective provider, or undefined before providers load.
   */
  private readonly providerInfo: Signal<AiProviderInfo | undefined> = computed(
    (): AiProviderInfo | undefined =>
      this.engine.providers().find((info: AiProviderInfo): boolean => info.id === this.provider()),
  );

  /**
   * Gets the name of the connection this conversation's runs go through, or null before providers load.
   */
  public readonly providerLabel: Signal<string | null> = computed(
    (): string | null => this.providerInfo()?.label ?? null,
  );

  /**
   * Gets the models offered by this conversation's effective provider, in display order.
   */
  public readonly models: Signal<readonly AiModelInfo[]> = computed(
    (): readonly AiModelInfo[] => this.providerInfo()?.models ?? [],
  );

  /**
   * Gets the model this conversation's runs go through: its own valid choice, else — when it follows
   * the global connection — the global model, else the effective provider's default.
   */
  public readonly model: Signal<string> = computed((): string => {
    const chosen: string | null = this.modelOverride();
    const models: readonly AiModelInfo[] = this.models();
    if (
      chosen !== null &&
      models.some((candidate: AiModelInfo): boolean => candidate.id === chosen)
    ) {
      return chosen;
    }
    if (this.providerOverride() === null) {
      return this.engine.model();
    }
    return startingModel(this.providerInfo());
  });

  /**
   * Selects the connection this conversation's runs go through, resetting its model to that
   * connection's default. Choosing the global connection clears the override so the conversation
   * resumes following the global default.
   * @param id The connection id.
   */
  public setProvider(id: AiProviderId): void {
    this.providerOverride.set(id === this.engine.provider() ? null : id);
    this.modelOverride.set(null);
    this.logger.info('Agent', `Conversation connection selected '${id}'`);
  }

  /**
   * Binds the host's reading of the owning document's language, which scopes the user's standing
   * prompts and skills for every run (#300, #301). A host with no document (the terminal, the
   * standalone agent tab) binds nothing and its runs carry no language.
   * @param source Returns the language, or undefined when the document has none.
   */
  public bindLanguage(source: () => string | undefined): void {
    this.languageSource = source;
  }

  /**
   * Selects the model this conversation's runs go through.
   * @param id The model id.
   */
  public setModel(id: string): void {
    this.modelOverride.set(id);
    this.logger.info('Agent', `Conversation model chosen '${id}'`);
  }

  /**
   * Holds the workspace, used to scope runs to the open folder.
   */
  private readonly workspace: Workspace = inject(Workspace);

  /**
   * Holds a host-provided override for the run's workspace root, or null when the host relies on the
   * global {@link Workspace}. The repository tab provides one returning its bound repository's root.
   */
  private readonly workspaceRootResolver: (() => string | null) | null = inject(
    AGENT_WORKSPACE_ROOT,
    { optional: true },
  );

  /**
   * Holds the host's run-owner resolver, when the host provides one (see {@link AGENT_RUN_OWNER}); it
   * overrides whatever owner a caller passes, so every way into this agent names the same owner.
   */
  private readonly runOwnerResolver: (() => string) | null = inject(AGENT_RUN_OWNER, {
    optional: true,
  });

  /**
   * Holds the settings service, the source of the run's permission posture and token cap.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the injector each workspace's own agent permissions (#1167) are found through when a run
   * is made. Why: found then rather than at construction, so an agent built where no workspace is
   * (a test, a document's own agent) never starts the `.studio` reader those permissions follow.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the user's persona, whose core is resolved against each run's surface and language (#1514).
   */
  private readonly persona: Persona = inject(Persona);

  /**
   * Holds the host's reading of the owning document's language, or null for a host with no document.
   * Bound by the host once (see {@link bindLanguage}) and read at each run start, so a document whose
   * language changes after the panel mounted is scoped by what it is now.
   */
  private languageSource: (() => string | undefined) | null = null;

  /**
   * Holds the application-wide notification store terminal run states are raised to, so a run that
   * ends in a background tab surfaces as a toast (and one the user is watching is still recorded).
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the tab registry, consulted for the owning tab's title and active state when a run ends,
   * and driven by a completion toast's Show action.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the destroy notifier used to unsubscribe this conversation from runtime events.
   */
  private readonly destroyRef: DestroyRef = inject(DestroyRef);

  /**
   * Holds the app-wide task registry this conversation publishes its running tasks to.
   */
  private readonly agentTasks: AgentTasks = inject(AgentTasks);

  /**
   * Holds the structured logger.
   */
  private readonly logger: Log = inject(Log);

  /**
   * Holds the service that works out what a proposed file change would do (#891).
   */
  private readonly proposedChanges: ProposedChanges = inject(ProposedChanges);

  /**
   * Holds the transcript-performance probe (GitHub #408 instrumentation), notified each time the stream
   * buffer folds into the transcript.
   */
  private readonly perf: AgentPerf = inject(AgentPerf);

  /**
   * Holds the ordered transcript.
   */
  private readonly log: WritableSignal<readonly AgentItem[]> = signal<readonly AgentItem[]>([]);

  /**
   * Holds a value indicating whether a run is in flight.
   */
  private readonly busy: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds whether the "not signed in" prompt is pending. Raised when a run through a connection that
   * signs in fails and its provider ({@link AiRuntime.checkSignIn}) finds the sign-in expired or absent;
   * the host shows the sign-in window, and dismissing it or a successful sign-in clears it.
   */
  private readonly needsLoginState: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets whether the "not signed in" prompt is pending.
   */
  public readonly needsLogin: Signal<boolean> = this.needsLoginState.asReadonly();

  /**
   * Gets whether the user can sign in to this conversation's provider from Studio (#1080): its plugin
   * signs users in and its connection uses a sign-in. Gates the sign-in window and `/login`, `/logout`.
   */
  public readonly supportsSignIn: Signal<boolean> = computed(
    (): boolean =>
      this.engine.providers().find((info: AiProviderInfo): boolean => info.id === this.provider())
        ?.supportsSignIn === true,
  );

  /**
   * Gets the name the sign-in window and its commands use for this conversation's provider: the
   * connection's own label, such as "Claude".
   */
  public readonly signInName: Signal<string> = computed(
    (): string => this.engine.connection(this.provider())?.label ?? 'this provider',
  );

  /**
   * Holds how much autonomy the conversation's runs use: `agent` (full tools) or `chat` (read-only).
   * The user's choice persists across new chats within this session.
   */
  private readonly modeState: WritableSignal<AgentMode> = signal<AgentMode>('agent');

  /**
   * Holds the reasoning-effort level the conversation's runs use (#330), or null for the provider
   * default. Set via `/effort`; persists across new chats within this session; ignored by providers
   * that do not offer it.
   */
  private readonly effortState: WritableSignal<AiEffort | null> = signal<AiEffort | null>(null);

  /**
   * Holds whether this conversation's session is exposed via the provider's Remote Control feature
   * (#331). Just on or off: HOW MUCH a peer may do once exposed is the user's global Remote control
   * posture, not a per-agent choice. Persists across new chats within this session; ignored by
   * providers that do not support it.
   */
  private readonly remoteControlState: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the slash commands the live provider has discovered for this conversation (#330), or empty
   * before any are reported / for a provider that reports none. Refreshed when the provider pushes a
   * change; the composer merges them into its `/` menu.
   */
  private readonly discoveredCommandsState: WritableSignal<readonly AiSlashCommand[]> = signal<
    readonly AiSlashCommand[]
  >([]);

  /**
   * Holds the files and folders attached to the conversation's context, passed to each run so the agent
   * can read them with its own file tools. Cleared when the conversation is cleared or restored.
   */
  private readonly contextPathsState: WritableSignal<readonly AgentContextRef[]> = signal<
    readonly AgentContextRef[]
  >([]);

  /**
   * Holds the identifier of the in-flight run, or null when none.
   */
  private activeRequestId: string | null = null;

  /**
   * Holds the run id of the last turn dispatched into this conversation's live session, or null before
   * the first. The harness stamps everything it says between turns — a report-back turn it starts on
   * its own, the prompts that turn raises — with this id, so it is how such an event is recognised as
   * this conversation's even when no turn is active.
   */
  private sessionRequestId: string | null = null;

  /**
   * Holds the prompt of the most recently started turn, attached to an error item when a run fails
   * so its one-click retry can re-run the turn. Null until the first send of this session.
   */
  private lastPrompt: string | null = null;

  /**
   * Holds the images of the most recently started turn, so an error item's retry resends them.
   */
  private lastImages: readonly AiImageRef[] = [];

  /**
   * Holds the attached context of the most recently started turn, so an error item's retry resends it.
   * A turn consumes what was attached, so without this a retry would run stripped of the very files
   * and selections the failed turn was given.
   */
  private lastContext: readonly AgentContextRef[] = [];

  /**
   * Holds the owning tab of the most recently started turn, the fallback for dispatching a queued
   * message that captured none (a restored queue).
   */
  private lastOwningTabId: string | undefined = undefined;

  /**
   * Holds the surface of the most recently started turn, the fallback for dispatching a queued
   * message that captured none (a restored queue).
   */
  private lastSurface: AgentSurface | undefined = undefined;

  /**
   * Holds whether a successful sign-in should re-run the last turn: true when the prompt was raised by a
   * turn that failed for want of a login (so the user gets their answer without re-typing), false when
   * the user opened it themselves via `/login` (nothing to re-run).
   */
  private retryAfterLogin: boolean = false;

  /**
   * Holds the messages waiting to dispatch once the running turn completes.
   */
  private readonly queueState: WritableSignal<readonly AgentQueuedMessage[]> = signal<
    readonly AgentQueuedMessage[]
  >([]);

  /**
   * Holds the latest branch point (see {@link AgentBranchPoint}).
   */
  private readonly branchState: WritableSignal<AgentBranchPoint> = signal<AgentBranchPoint>({
    epoch: 0,
    origin: [],
    originSessionId: null,
  });

  /**
   * Holds the branch anchor the next run forks the resumed session at, or null for an ordinary run.
   * Set by {@link rewind} and consumed by the next {@link startRun}.
   */
  private forkAt: string | null = null;

  /**
   * Holds the stable id of this conversation's live agent session (#327): a live-harness provider routes
   * turns that share it into one held-open session. Reset — closing the old session — when the
   * conversation identity changes (New chat, restore, fork), and closed when the host is destroyed.
   */
  private agentSessionId: string = crypto.randomUUID();

  /**
   * Holds {@link agentSessionId} as a signal, so a surface following the session sees it change.
   */
  private readonly agentSessionState: WritableSignal<string> = signal<string>(this.agentSessionId);

  /**
   * Gets the identifier of this conversation's live agent session, which changes with the conversation
   * (New chat, restore, fork). The agent work board matches it to the session that reported a card
   * (#1680), to offer that conversation while it is open.
   */
  public readonly agentSession: Signal<string> = this.agentSessionState.asReadonly();

  /**
   * Tracks the counter that makes queued-message identifiers unique.
   */
  private queueSequence: number = 0;

  /**
   * Holds the provider session this conversation resumes on its next turn, so the model keeps the
   * earlier turns' context. Null for a fresh conversation; set from the first run's `session` event and
   * updated as the session is resumed, reset on {@link clear}, and rehydrated by {@link restore}.
   */
  private readonly sessionIdState: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Tracks the running counter used to generate unique item identifiers.
   */
  private sequence: number = 0;

  /**
   * Holds the streamed text accumulated since the last transcript flush, or null when none is
   * buffered. Folding once per flush window instead of once per token is what keeps a fast stream
   * from starving the renderer.
   */
  private pendingStream: {
    kind: 'assistant' | 'thinking';
    text: string;
    parentToolId?: string;
    messageUuid?: string;
  } | null = null;

  /**
   * Holds the pending stream-flush timer, or null when none is scheduled.
   */
  private streamFlushTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Holds a value indicating whether the in-flight run is a compaction run, whose streamed text is
   * buffered into {@link compactionText} and folded into a single summary item rather than appended.
   */
  private compacting: boolean = false;

  /**
   * Counts the times the conversation has been replaced (a clear or a restore), so work that outlived
   * one can tell the conversation it began in has gone.
   */
  private conversationEpoch: number = 0;

  /**
   * Accumulates the summary text streamed by a compaction run.
   */
  private compactionText: string = '';

  /**
   * Holds a compaction summary waiting to seed the next turn's fresh session, or null when none is
   * pending. A compaction starts a new provider session (so the context genuinely shrinks rather than
   * the old session refilling the meter on the next turn), which loses the model's memory; this carries
   * the summary into that new session as the next turn's opening context. Consumed once, by the first
   * run after the compaction.
   */
  private pendingContextSeed: string | null = null;

  /**
   * Holds the conversation's brief: standing instructions Studio gives every turn of this conversation
   * alone, on top of the persona's core — what a new project is, and the starter skill it began
   * from (#806). Null for an ordinary conversation; a new chat or a restored one drops it.
   */
  private briefText: string | null = null;

  /**
   * Holds the tokens the conversation currently occupies in the context window: the latest turn's
   * input (the whole re-sent conversation) plus its output. Zero for a fresh conversation and after a
   * compaction, refilling on the next turn.
   */
  private readonly contextTokensState: WritableSignal<number> = signal<number>(0);

  /**
   * Holds the context window each model actually ran with, by model id, as the provider reported it
   * with a turn's usage. A fact about the model rather than the conversation, so it survives clearing
   * and restoring; and it outranks the model list's figure, which many providers do not state at all
   * (Opus 5.5 is listed as plain `opus`, with nothing to say it has a 1M window). It is never written
   * back to the model list: that shows only what a provider states up front.
   */
  private readonly reportedWindowsState: WritableSignal<ReadonlyMap<string, number>> = signal<
    ReadonlyMap<string, number>
  >(new Map<string, number>());

  /**
   * Accumulates the conversation's cost in US dollars across its turns, when the provider reports it
   * (the Claude Agent SDK does; the AI-SDK providers do not, leaving this at zero).
   */
  private readonly costUsdState: WritableSignal<number> = signal<number>(0);

  /**
   * Gets the ordered transcript.
   */
  public readonly items: Signal<readonly AgentItem[]> = this.log.asReadonly();

  /**
   * Gets a value indicating whether the transcript holds any items. A memoized boolean, so readers
   * that only care whether the conversation has started (the Mission Control rail's status label, for
   * one) do not re-run on every streaming append the way a raw `items().length` read would — the
   * value is stable across a run once the first item lands.
   */
  public readonly hasMessages: Signal<boolean> = computed((): boolean => this.log().length > 0);

  /**
   * Gets how many commands in this conversation ran outside the OS sandbox (#1160).
   */
  public readonly unsandboxedRuns: Signal<number> = computed(
    (): number =>
      this.log().filter((item: AgentItem): boolean => item.toolUnsandboxed !== undefined).length,
  );

  /**
   * Gets the messages waiting to dispatch once the running turn completes.
   */
  public readonly queued: Signal<readonly AgentQueuedMessage[]> = this.queueState.asReadonly();

  /**
   * Gets the latest branch point, watched by the hosting conversation so a rewind's original line is
   * preserved as its own record.
   */
  public readonly branch: Signal<AgentBranchPoint> = this.branchState.asReadonly();

  /**
   * Gets a value indicating whether a run is in flight.
   */
  public readonly isRunning: Signal<boolean> = this.busy.asReadonly();

  /**
   * Holds when this conversation last heard from its agent, in epoch milliseconds, or null before it
   * has (#1419). A plain field rather than a signal: it changes on every streamed chunk, and the one
   * reader — the composer's run clock — reads it on its own once-a-second tick.
   */
  private lastActivity: number | null = null;

  /**
   * Holds the conversation's live tasks, keyed by task id in arrival order.
   */
  private readonly taskState: WritableSignal<readonly AgentTask[]> = signal<readonly AgentTask[]>(
    [],
  );

  /**
   * Gets the tasks the agent has started and not yet seen settle. Live-session state only: never
   * persisted, and rebuilt from the provider's events after a resume.
   */
  public readonly tasks: Signal<readonly AgentTask[]> = this.taskState.asReadonly();

  /**
   * Holds the watch over an adopted report-back turn that has yet to produce an event, or null.
   */
  private adoptionWatch: {
    readonly requestId: string;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;

  /**
   * Holds the deadline armed for each task Stop still awaiting the provider's settle, by task id.
   */
  private readonly pendingTaskStops: Map<string, ReturnType<typeof setTimeout>> = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  /**
   * Gets the count of live tasks the transcript does not hide, which is what a status surface counts.
   * Ambient housekeeping tasks stay in {@link tasks} but are deliberately not advertised.
   */
  public readonly visibleTaskCount: Signal<number> = computed(
    (): number =>
      this.taskState().filter((task: AgentTask): boolean => !task.skipTranscript).length,
  );

  /**
   * Gets how much autonomy the conversation's runs use: `agent` (full tools) or `chat` (read-only).
   */
  public readonly mode: Signal<AgentMode> = this.modeState.asReadonly();

  /**
   * Gets the reasoning-effort level the conversation's runs use (#330), or null for the provider default.
   */
  public readonly effort: Signal<AiEffort | null> = this.effortState.asReadonly();

  /**
   * Gets the reasoning-effort level the conversation's runs actually use: the level chosen with
   * `/effort`, else the Default Reasoning Effort setting resolved against what the provider offers,
   * else null for the provider's own default.
   */
  public readonly effectiveEffort: Signal<AiEffort | null> = computed(
    (): AiEffort | null =>
      this.effortState() ??
      defaultEffort(
        this.settings.value('ai.defaultReasoningEffort')(),
        this.providerInfo()?.supportedEfforts ?? [],
      ),
  );

  /**
   * Gets whether this conversation's session is exposed via Remote Control (#331) — the on/off state
   * the agent's own toggle drives.
   */
  public readonly remoteControlEnabled: Signal<boolean> = this.remoteControlState.asReadonly();

  /**
   * Gets the mode this conversation's runs are dispatched with: `off` while the agent is not exposed,
   * and otherwise whatever the user's global Remote control posture says exposure means. Reading the
   * posture here (rather than latching it when the toggle is pressed) means changing it in Settings
   * re-aims every exposed agent, without each having to be toggled off and on again.
   */
  public readonly remoteControl: Signal<AiRemoteControlMode> = computed((): AiRemoteControlMode =>
    this.remoteControlState() ? this.settings.aiRemoteControlPosture() : 'off',
  );

  /**
   * Gets whether the selected provider supports Remote Control, so the UI offers the control only when
   * it would work.
   */
  public readonly supportsRemoteControl: Signal<boolean> = computed(
    (): boolean => this.providerInfo()?.supportsRemoteControl ?? false,
  );

  /**
   * Gets the slash commands the live provider has discovered for this conversation (#330), for the
   * composer's `/` menu. Empty for providers that report none.
   */
  public readonly discoveredCommands: Signal<readonly AiSlashCommand[]> =
    this.discoveredCommandsState.asReadonly();

  /**
   * Gets the files and folders attached to the conversation's context.
   */
  public readonly contextPaths: Signal<readonly AgentContextRef[]> =
    this.contextPathsState.asReadonly();

  /**
   * Gets the estimated tokens the attached context will add to the next turn: the inlined selection
   * text at ~4 characters per token. Files and folders contribute nothing here — what they cost
   * depends on what the agent actually reads, which the next turn's reported usage captures.
   */
  public readonly pendingContextTokens: Signal<number> = computed((): number =>
    Math.ceil(
      this.contextPathsState().reduce(
        (total: number, ref: AgentContextRef): number =>
          total + (ref.kind === 'selection' ? (ref.content?.length ?? 0) : 0),
        0,
      ) / 4,
    ),
  );

  /**
   * Gets the provider session this conversation resumes on its next turn, or null for a fresh
   * conversation. Persisted with the conversation so its memory survives reopening and restart.
   */
  public readonly sessionId: Signal<string | null> = this.sessionIdState.asReadonly();

  /**
   * Gets the tokens the conversation currently occupies in the context window (the latest turn's
   * input plus output). Zero for a fresh conversation and immediately after a compaction.
   */
  public readonly contextTokens: Signal<number> = this.contextTokensState.asReadonly();

  /**
   * Gets the selected model's context window in tokens (the readout's denominator), or zero when it is
   * unknown. Sourced from this conversation's own effective model: the window it last reported running
   * with, else the figure its provider states in the model list. Unknown shows the token count alone,
   * with no percentage, rather than a percentage of a guess.
   */
  public readonly contextWindow: Signal<number> = computed((): number => {
    const id: string = this.model();
    return (
      this.reportedWindowsState().get(id) ??
      this.models().find((model: AiModelInfo): boolean => model.id === id)?.contextWindow ??
      0
    );
  });

  /**
   * Gets a value indicating whether the conversation has filled its context window to the Auto-Compact
   * threshold. Never true while the threshold is Off or the window is unknown: a percentage of a
   * guessed window would compact on a guess.
   */
  public readonly contextAtThreshold: Signal<boolean> = computed((): boolean => {
    const threshold: number = this.settings.value('ai.autoCompactThreshold')();
    const window: number = this.contextWindow();
    return threshold > 0 && window > 0 && (this.contextTokens() / window) * 100 >= threshold;
  });

  /**
   * Holds a value indicating whether the user dismissed the offer to compact; cleared once the
   * context drops below the threshold again, so the next time it fills the offer returns.
   */
  private readonly compactOfferDismissed: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets a value indicating whether to offer compaction (Auto-Compact's At Threshold is Ask): the
   * context is at the threshold, nothing is running, and the offer has not been dismissed.
   */
  public readonly compactOffered: Signal<boolean> = computed(
    (): boolean =>
      this.contextAtThreshold() &&
      this.settings.value('ai.autoCompactMode')() === 'ask' &&
      !this.busy() &&
      !this.compactOfferDismissed(),
  );

  /**
   * Dismisses the offer to compact until the context next fills to the threshold.
   */
  public dismissCompactOffer(): void {
    this.compactOfferDismissed.set(true);
  }

  /**
   * Gets the conversation's accumulated cost in US dollars, or zero when the provider reports no cost.
   */
  public readonly costUsd: Signal<number> = this.costUsdState.asReadonly();

  /**
   * Gets whether this conversation's connection is billed by the token — an API key — so its cost is
   * money spent. A subscription login is a flat fee: a provider may still report what a turn would have
   * cost at API prices (Claude does), but nothing is charged for it, so a surface showing spend reads
   * this before {@link costUsd} (#882).
   */
  public readonly billedPerToken: Signal<boolean> = computed(
    (): boolean =>
      this.settings
        .aiConnections()
        .find((connection: AiConnection): boolean => connection.id === this.provider())?.auth ===
      API_KEY_AUTH,
  );

  /**
   * Gets a value indicating whether the agent is waiting on the user: a permission decision or an
   * answer to a question it asked.
   */
  public readonly awaitingDecision: Signal<boolean> = computed(
    (): boolean =>
      this.log().some(
        (item: AgentItem): boolean =>
          (item.kind === 'permission' && item.permissionState === 'pending') ||
          (item.kind === 'edit-decision' && item.decisionState === 'pending'),
      ) || this.pendingInput() !== undefined,
  );

  /**
   * Gets the conversation's phase — empty, idle, working, or waiting on the user — which is what every
   * control's enablement is derived from.
   */
  public readonly phase: Signal<AgentPhase> = computed((): AgentPhase =>
    agentPhase(this.hasMessages(), this.isRunning(), this.awaitingDecision()),
  );

  /**
   * Gets which of this conversation's controls are enabled, from the one table both the ribbon and the
   * tool strip read.
   */
  public readonly controls: Signal<AgentControls> = computed((): AgentControls =>
    agentControls(this.phase()),
  );

  /**
   * Gets the question the agent is currently waiting on, or undefined when none is pending. At most
   * one question is pending at a time (the run blocks on the answer), so this is the item the
   * composer's answer mode targets.
   */
  public readonly pendingInput: Signal<AgentItem | undefined> = computed(
    (): AgentItem | undefined =>
      this.log().find(
        (item: AgentItem): boolean =>
          item.kind === 'input-request' && item.inputState === 'pending',
      ),
  );

  /**
   * Initializes a new instance of the {@link Agent} class, subscribing to runtime events for the
   * lifetime of the hosting view.
   */
  public constructor() {
    const unsubscribe: () => void = this.runtime.onEvent((event: AiEvent): void =>
      this.onEvent(event),
    );
    // Publish this conversation's tasks app-wide, so the strip can report work that outlives the tab
    // it was started from. Dropped on destroy, so the registry can never name an agent that has gone.
    const unregisterTasks: () => void = this.agentTasks.register(this.agentSessionId, {
      tasks: this.tasks,
      title: (): string => this.conversationTitle(),
      tabId: (): string | undefined => this.lastOwningTabId,
      reveal: (): void => {
        const tabId: string | undefined = this.lastOwningTabId;
        if (tabId !== undefined) {
          this.tabs.activate(tabId);
        }
      },
      stop: (taskId: string): void => this.stopTask(taskId),
    });
    this.destroyRef.onDestroy(unregisterTasks);
    this.destroyRef.onDestroy((): void => {
      unsubscribe();
      for (const pending of this.pendingTaskStops.values()) {
        clearTimeout(pending);
      }
      this.pendingTaskStops.clear();
      this.clearAdoptionWatch();
      // Tie the live session's teardown to the host's lifetime (#327): closing the tab ends its agent's
      // held-open session.
      this.runtime.closeSession(this.agentSessionId);
      this.logger.info('Agent', 'Agent session closed', this.agentSessionId);
    });
  }

  /**
   * Sends a user message. While idle it starts a run; while a run is executing it steers the run with
   * the message where the provider supports it, and otherwise queues the message to dispatch when the
   * run completes. Blank messages are ignored.
   * @param text The user's message.
   * @param owningTabId The identifier of the tab hosting this agent (every host passes its tab id —
   * the content host sets one on each view), so a surface's in-app tools act on that tab; absent only
   * for hosts with no owning tab, such as the Workspace and Repository agent panels, whose read tool
   * falls back to the focused editor.
   * @param surface What this run acts on, which selects the tool set the providers expose; omitted
   * for the editor surface. The standalone agent tab passes `project`, which exposes no in-app tools.
   * @param images The images attached to the message, sent to the model alongside it.
   */
  public send(
    text: string,
    owningTabId?: string,
    surface?: AgentSurface,
    images: readonly AiImageRef[] = [],
  ): void {
    const trimmed: string = text.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (this.busy()) {
      void this.deferSend(trimmed, owningTabId, surface, images);
      return;
    }
    this.push({ kind: 'user', text: trimmed, ...(images.length === 0 ? {} : { images }) });
    this.startRun(trimmed, owningTabId, surface, images);
  }

  /**
   * Sends a user message once the providers have loaded — for a message sent the moment a conversation
   * opens, before anything could have loaded them (#806). Otherwise the same as {@link send}.
   * @param text The user's message.
   * @param owningTabId The owning tab (as for {@link send}).
   * @param surface The run surface (as for {@link send}).
   * @param images The images attached to the message.
   * @returns Resolves once the message has been sent.
   */
  public async sendWhenReady(
    text: string,
    owningTabId?: string,
    surface?: AgentSurface,
    images: readonly AiImageRef[] = [],
  ): Promise<void> {
    await this.engine.whenLoaded;
    this.send(text, owningTabId, surface, images);
  }

  /**
   * Handles a message sent while a run executes: first tries to steer the in-flight run (accepted
   * only when the provider supports streaming input and the run is still open — the message then
   * becomes a further turn in the same run), otherwise queues it to dispatch when the run completes.
   * A compaction run is never steered, and neither is a message carrying images (the steer channel
   * is text-only) — those queue directly.
   * @param text The trimmed message.
   * @param owningTabId The owning tab (as for {@link send}).
   * @param surface The run surface (as for {@link send}).
   * @param images The images attached to the message.
   */
  private async deferSend(
    text: string,
    owningTabId?: string,
    surface?: AgentSurface,
    images: readonly AiImageRef[] = [],
  ): Promise<void> {
    const requestId: string | null = this.activeRequestId;
    const epoch: number = this.conversationEpoch;
    const steered: boolean =
      !this.compacting &&
      images.length === 0 &&
      requestId !== null &&
      (await this.trySteer(requestId, text));
    // The message belongs to the conversation it was typed in. Queuing it now would send it into
    // whatever replaced that conversation, where nobody asked for it.
    if (epoch !== this.conversationEpoch) {
      return;
    }
    if (steered) {
      this.push({ kind: 'user', text });
      this.lastPrompt = text;
      return;
    }
    this.queueSequence += 1;
    const entry: AgentQueuedMessage = {
      id: `queued-${this.queueSequence}`,
      text,
      ...(owningTabId === undefined ? {} : { owningTabId }),
      ...(surface === undefined ? {} : { surface }),
      ...(images.length === 0 ? {} : { images }),
    };
    this.queueState.update(
      (queue: readonly AgentQueuedMessage[]): readonly AgentQueuedMessage[] => [...queue, entry],
    );
    // The run may have ended while the steer attempt was in flight; drain immediately if now idle.
    if (!this.busy()) {
      this.dispatchQueue();
    }
  }

  /**
   * Offers a message to the run in flight. A bridge that fails counts as a refusal, so the message is
   * queued: nothing awaits a send, and a rejection here would lose what the user typed.
   * @param requestId The run to steer.
   * @param text The message.
   * @returns Returns a promise resolving to whether the run took the message.
   */
  private async trySteer(requestId: string, text: string): Promise<boolean> {
    try {
      return await this.runtime.steer(requestId, text);
    } catch (error: unknown) {
      this.logger.warn('Agent', 'Could not steer the run; queuing the message', error);
      return false;
    }
  }

  /**
   * Removes a queued message before it dispatches.
   * @param id The queued entry's identifier.
   */
  public removeQueued(id: string): void {
    this.queueState.update((queue: readonly AgentQueuedMessage[]): readonly AgentQueuedMessage[] =>
      queue.filter((entry: AgentQueuedMessage): boolean => entry.id !== id),
    );
  }

  /**
   * Removes a queued message and returns its text, so the host can load it back into the composer
   * for editing.
   * @param id The queued entry's identifier.
   * @returns Returns the entry's text, or null when it no longer exists.
   */
  public takeQueued(id: string): string | null {
    const entry: AgentQueuedMessage | undefined = this.queueState().find(
      (candidate: AgentQueuedMessage): boolean => candidate.id === id,
    );
    if (entry === undefined) {
      return null;
    }
    this.removeQueued(id);
    return entry.text;
  }

  /**
   * Dispatches the next queued message as a normal turn. No-ops while a run is executing or when the
   * queue is empty; each completed run dispatches the next entry, so a backlog drains one turn at a
   * time.
   */
  private dispatchQueue(): void {
    if (this.busy()) {
      return;
    }
    const next: AgentQueuedMessage | undefined = this.queueState()[0];
    if (next === undefined) {
      return;
    }
    this.queueState.update((queue: readonly AgentQueuedMessage[]): readonly AgentQueuedMessage[] =>
      queue.slice(1),
    );
    const images: readonly AiImageRef[] = next.images ?? [];
    this.push({ kind: 'user', text: next.text, ...(images.length === 0 ? {} : { images }) });
    this.startRun(
      next.text,
      next.owningTabId ?? this.lastOwningTabId,
      next.surface ?? this.lastSurface,
      images,
    );
  }

  /**
   * Rewinds the conversation to a prior user message and re-runs it with new text (unchanged text is
   * a retry of that turn). The transcript truncates to the messages before the rewind point — after
   * publishing the original line as a branch point so the hosting conversation preserves it — and
   * the run forks the provider session resumed up to the last kept assistant message, so discarded
   * turns never reach the model and the original session stays resumable. Without an anchor (no
   * session, or nothing kept) the branch starts a fresh session.
   * @param item The user item to rewind to.
   * @param text The message to resend from that point.
   * @param owningTabId The owning tab (as for {@link send}).
   * @param surface The run surface (as for {@link send}).
   */
  public rewind(item: AgentItem, text: string, owningTabId?: string, surface?: AgentSurface): void {
    const trimmed: string = text.trim();
    if (item.kind !== 'user' || trimmed.length === 0 || this.busy()) {
      return;
    }
    const items: readonly AgentItem[] = this.log();
    const index: number = items.findIndex(
      (candidate: AgentItem): boolean => candidate.id === item.id,
    );
    if (index < 0) {
      return;
    }
    const kept: readonly AgentItem[] = items.slice(0, index);
    this.branchState.update((branch: AgentBranchPoint): AgentBranchPoint => ({
      epoch: branch.epoch + 1,
      origin: items,
      originSessionId: this.sessionIdState(),
    }));
    const anchor: string | undefined = [...kept]
      .reverse()
      .find(
        (candidate: AgentItem): boolean =>
          candidate.kind === 'assistant' &&
          candidate.parentToolId === undefined &&
          candidate.providerMessageId !== undefined,
      )?.providerMessageId;
    this.log.set(kept);
    // A fork is a new conversation line: end the pre-fork live session and mint a fresh id so the
    // forked turn opens its own (it takes the transient resume/fork path via dispatchLive).
    this.resetAgentSession();
    if (anchor === undefined) {
      // Nothing to fork at: the branch starts a fresh session rather than resuming one that still
      // contains the discarded turns.
      this.sessionIdState.set(null);
      this.forkAt = null;
    } else {
      this.forkAt = anchor;
    }
    // The edited message keeps the original's attached images.
    const images: readonly AiImageRef[] = item.images ?? [];
    this.push({ kind: 'user', text: trimmed, ...(images.length === 0 ? {} : { images }) });
    this.startRun(trimmed, owningTabId, surface, images);
  }

  /**
   * Works out the posture and per-tool policies a turn carries from the posture and the permission
   * levels (#1168), with the run's workspace's own levels merged over the global ones (#1167): a level
   * the workspace narrows always wins, and one it widens only once accepted on this computer. The main
   * process narrows the run by the workspace's file again, so a workspace not read yet loses nothing.
   * @returns Returns the run's posture and policies.
   */
  private runPermissions(): RunPermissions {
    return runPermissions(
      this.settings.aiPermissionPosture(),
      workspaceLevels(
        this.settings.aiPermissionLevels(),
        this.injector.get(WorkspacePermissions).layer(this.runWorkspaceRoot()),
      ),
      this.settings.aiDeniedTools(),
    );
  }

  /**
   * Resolves the working directory a run should act within: a host-provided root (e.g. the repository
   * tab's bound repository) when present, otherwise the open folder workspace, or null for neither.
   * @returns Returns the workspace root path, or null.
   */
  public runWorkspaceRoot(): string | null {
    return this.workspaceRootResolver !== null
      ? this.workspaceRootResolver()
      : (this.workspace.root()?.path ?? null);
  }

  /**
   * Starts a run with the current engine selection and settings, recording the turn for retry and
   * queued-dispatch fallbacks. A pending branch anchor (set by {@link rewind}) forks the resumed
   * session at that message, once.
   * @param prompt The prompt to run.
   * @param owningTabId The owning tab (as for {@link send}).
   * @param surface The run surface (as for {@link send}).
   * @param images The images attached to the turn.
   * @param context The context the turn carries; defaults to what is currently attached, which the
   * turn then consumes. Stated only when re-running a turn that already took its own.
   */
  private startRun(
    prompt: string,
    owningTabId?: string,
    surface?: AgentSurface,
    images: readonly AiImageRef[] = [],
    context?: readonly AgentContextRef[],
  ): void {
    const attached: readonly AgentContextRef[] = context ?? this.contextPathsState();
    this.lastPrompt = prompt;
    this.lastImages = images;
    this.lastContext = attached;
    this.lastOwningTabId = owningTabId;
    this.lastSurface = surface;
    const forkAt: string | null = this.forkAt;
    this.forkAt = null;
    // A compaction just before this turn left a summary to seed the new session it started; fold it in
    // ahead of the prompt so the fresh session opens with the memory the summary distils, then consume
    // it so later turns (which resume this session) are not re-seeded.
    const seed: string | null = this.pendingContextSeed;
    this.pendingContextSeed = null;
    const runPrompt: string =
      seed === null
        ? prompt
        : `Summary of the conversation so far, for context:\n\n${seed}\n\n---\n\n${prompt}`;
    // The persona's core (#1514), which replaced prompt profiles (#300): resolved here, where the
    // surface and the owning document's language are both known, and threaded through the run as one
    // string so core applies it in one place for every harness. Memories are not sent; the agent
    // searches for them (#1515).
    const language: string | undefined = this.languageSource?.();
    const standing: string = this.persona.resolve(surface ?? 'editor', language ?? null);
    this.busy.set(true);
    this.activeRequestId = this.runtime.run(this.provider(), runPrompt, {
      agentSessionId: this.agentSessionId,
      ...(language === undefined ? {} : { language }),
      systemPromptExtra: [standing, this.briefText ?? '']
        .filter((layer: string): boolean => layer.trim().length > 0)
        .join('\n\n'),
      workspaceRoot: this.runWorkspaceRoot(),
      model: this.model(),
      ...this.runPermissions(),
      // What they were worked out from, so the main process works them out again with the workspace
      // as it reads it, and a stale view of the workspace here cannot widen the run (#1167).
      permissionModel: {
        posture: this.settings.aiPermissionPosture(),
        levels: this.settings.aiPermissionLevels(),
        deniedTools: this.settings.aiDeniedTools(),
      },
      blockHostCommandLine: this.settings.aiBlockHostCommandLine(),
      allowedWritePaths: this.settings.aiAllowedWritePaths(),
      deniedWritePaths: this.settings.aiDeniedWritePaths(),
      allowedNetworkLocations: this.settings.aiAllowedNetworkLocations(),
      developmentHosts: this.settings.aiDevelopmentHosts(),
      deniedNetworkLocations: this.settings.aiDeniedNetworkLocations(),
      excludedCommands: this.settings.aiExcludedCommands(),
      tokenCap: this.settings.aiTokenCap(),
      maxSteps: this.settings.get('ai.maxStepsPerTurn'),
      requireSandbox: this.settings.get('ai.requireOsSandbox'),
      autoAllowSandboxedShell: this.settings.get('ai.autoAllowSandboxedShell'),
      agentShell: this.settings.aiAgentShell(),
      claudeExecutable: {
        mode: this.settings.aiClaudeExecutable(),
        path: this.settings.aiClaudeExecutablePath(),
      },
      codexExecutable: {
        mode: this.settings.aiCodexExecutable(),
        path: this.settings.aiCodexExecutablePath(),
      },
      runTimeoutMs: this.settings.aiRunTimeoutMinutes() * 60_000,
      agentSessionLifetimeMs: this.settings.aiAgentSessionLifetimeMinutes() * 60_000,
      maxLiveSessions: this.settings.aiMaxLiveSessions(),
      owningTabId: this.runOwnerResolver?.() ?? owningTabId,
      surface,
      mode: this.modeState(),
      ...(this.effectiveEffort() === null ? {} : { effort: this.effectiveEffort()! }),
      ...(this.remoteControl() === 'off' ? {} : { remoteControl: this.remoteControl() }),
      contextPaths: attached,
      resumeSessionId: this.sessionIdState(),
      ...(forkAt === null ? {} : { resumeSessionAt: forkAt, forkSession: true }),
      ...(images.length === 0 ? {} : { images }),
    });
    this.sessionRequestId = this.activeRequestId;
    // The attachments belong to the message that carried them: the turn takes them, and the composer
    // starts clean rather than silently resending them on every later turn.
    this.contextPathsState.set([]);
    this.logger.info(
      'Agent',
      `Prompt dispatched to '${this.provider()}'`,
      this.activeRequestId,
      this.model(),
    );
  }

  /**
   * Sets how much autonomy the conversation's runs use.
   * @param mode The new mode: `agent` (full tools) or `chat` (read-only).
   */
  public setMode(mode: AgentMode): void {
    this.modeState.set(mode);
  }

  /**
   * Sets the reasoning-effort level the conversation's runs use (#330), or null for the provider
   * default. Takes effect on the next turn (and, for a held-open live session, on its next reopen).
   * @param effort The effort level, or null for the provider default.
   */
  public setEffort(effort: AiEffort | null): void {
    this.effortState.set(effort);
  }

  /**
   * Exposes this conversation's session via the provider's Remote Control feature (#331), or stops
   * exposing it. What exposure means is the user's global Remote control posture, not an argument here.
   *
   * The change is pushed onto the held-open live session, which attaches or detaches its bridge in
   * place — even mid-run — so the session appears on (or leaves) claude.ai the moment the toggle
   * lands, with nothing to wait for. When no session is open yet (the agent has not run), the push is
   * a main-process no-op and the first turn's open applies the mode instead; every turn also carries
   * the current mode, so a posture change in Settings lands on an exposed agent by its next turn.
   * @param enabled Whether the session is exposed.
   */
  public setRemoteControlEnabled(enabled: boolean): void {
    if (this.remoteControlState() === enabled) {
      return;
    }
    this.remoteControlState.set(enabled);
    this.logger.info(
      'Agent',
      `Remote control ${enabled ? 'enabled' : 'disabled'}`,
      this.remoteControl(),
    );
    this.runtime.setSessionRemoteControl(this.agentSessionId, this.remoteControl());
  }

  /**
   * Attaches a file or folder to the conversation's context, ignoring a path already attached.
   * @param ref The file or folder to attach.
   */
  public attachContext(ref: AgentContextRef): void {
    if (
      this.contextPathsState().some(
        (existing: AgentContextRef): boolean => existing.path === ref.path,
      )
    ) {
      return;
    }
    this.contextPathsState.update(
      (refs: readonly AgentContextRef[]): readonly AgentContextRef[] => [...refs, ref],
    );
  }

  /**
   * Removes an attached file or folder from the conversation's context.
   * @param path The path to detach.
   */
  public removeContext(path: string): void {
    this.contextPathsState.update((refs: readonly AgentContextRef[]): readonly AgentContextRef[] =>
      refs.filter((ref: AgentContextRef): boolean => ref.path !== path),
    );
  }

  /**
   * Removes everything attached to the conversation's context.
   */
  public clearContext(): void {
    this.contextPathsState.set([]);
  }

  /**
   * Asks the provider to stop one of this conversation's background tasks. A harness that hears it
   * settles the task as `stopped` through the ordinary lifecycle events, and the task leaves
   * {@link tasks} on its own. One that does not answer within {@link TASK_STOP_DEADLINE_MS} is not
   * waited on any longer: the task is untracked with a warning, because a Stop that changes nothing
   * on screen is indistinguishable from a broken button — which is what it was (#709).
   * @param taskId The task to stop.
   */
  public stopTask(taskId: string): void {
    if (!this.tasks().some((task: AgentTask): boolean => task.taskId === taskId)) {
      return;
    }
    this.logger.info('Agent.task', `stop requested task=${taskId}`);
    this.runtime.stopTask(this.agentSessionId, taskId);
    if (this.pendingTaskStops.has(taskId)) {
      // A second press restarts nothing: the first deadline already stands.
      return;
    }
    this.pendingTaskStops.set(
      taskId,
      setTimeout((): void => {
        this.pendingTaskStops.delete(taskId);
        if (this.tasks().some((task: AgentTask): boolean => task.taskId === taskId)) {
          this.untrackTasks(
            [taskId],
            'the provider did not confirm the stop',
            'Background task untracked',
          );
        }
      }, TASK_STOP_DEADLINE_MS),
    );
  }

  /**
   * Stops tracking tasks the provider can no longer settle — one whose Stop went unanswered, or every
   * task of a session that has ended. They leave {@link tasks} (and so the tasks menu), their cards
   * resolve as errors, and the transcript and log both say what happened: the work may still be
   * running somewhere, but Studio can no longer see it.
   * @param taskIds The tasks to untrack.
   * @param why Why Studio is giving up on them, for the log and the note.
   * @param title The notice's title.
   */
  private untrackTasks(taskIds: readonly string[], why: string, title: string): void {
    const named: readonly AgentTask[] = this.tasks().filter((task: AgentTask): boolean =>
      taskIds.includes(task.taskId),
    );
    if (named.length === 0) {
      return;
    }
    for (const task of named) {
      const pending: ReturnType<typeof setTimeout> | undefined = this.pendingTaskStops.get(
        task.taskId,
      );
      if (pending !== undefined) {
        clearTimeout(pending);
        this.pendingTaskStops.delete(task.taskId);
      }
      this.logger.warn(
        'Agent.task',
        `untracked task=${task.taskId} (${why}); it may still be running but is no longer tracked by Studio`,
        task.description,
      );
      this.settleTask(task.taskId, 'untracked');
    }
    const listed: string = named
      .filter((task: AgentTask): boolean => !task.skipTranscript)
      .map((task: AgentTask): string => task.description)
      .join('; ');
    if (listed.length === 0) {
      // Ambient housekeeping never earned a place in the transcript; it leaves as quietly as it ran.
      return;
    }
    this.push({
      kind: 'notice',
      text: title,
      detail: `${listed} — ${why}. It may still be running, but Studio is no longer tracking it.`,
      sealed: true,
    });
  }

  /**
   * Stops the agent — a panic button, not a request. The per-run abort covers a Studio-initiated
   * turn, but an adopted task- or peer-driven turn has no run behind it (its launching run already
   * finished), so the abort alone was a silent no-op exactly when a background task hung. The
   * session-level panic stop reaches those: it stops the session's background tasks, interrupts
   * whatever turn is in flight, and escalates to closing the session if the harness is wedged. A
   * local deadline then guarantees the conversation lands even if no terminal status ever arrives.
   */
  public stop(): void {
    const requestId: string | null = this.activeRequestId;
    this.logger.info('Agent', 'Stop requested', requestId ?? '(no active run)');
    if (requestId !== null) {
      this.runtime.abort(requestId);
    }
    this.runtime.stopAgent(this.agentSessionId);
    // Stop means stop: whatever the stopped session still says on its way down must not re-attach a
    // turn (`admitsSessionEvent`) and put "Working" back. The next message sets this afresh.
    this.sessionRequestId = null;
    if (requestId === null) {
      return;
    }
    setTimeout((): void => {
      if (this.activeRequestId !== requestId) {
        return;
      }
      this.logger.warn(
        'Agent',
        'Stop deadline passed with no terminal status; landing it locally',
        requestId,
      );
      // A compaction ends through its own path, or `compacting` outlives it and the next turn is taken
      // for the summary: its text swallowed, and the transcript replaced with whatever it said.
      if (this.compacting) {
        this.onCompactionStatus('aborted', '');
      } else {
        this.onStatus('aborted', '');
      }
    }, STOP_SETTLE_DEADLINE_MS);
  }

  /**
   * Compacts the conversation: runs a read-only summarisation turn over the current transcript, then
   * replaces the transcript with the single summary it produces. Blank transcripts and concurrent runs
   * are ignored. The summary streams as a live run (the working indicator shows) and lands as one
   * assistant item once complete.
   */
  public compact(): void {
    const history: readonly AgentItem[] = this.log();
    if (this.busy() || history.length === 0) {
      return;
    }
    this.compactOfferDismissed.set(false);
    this.compacting = true;
    this.compactionText = '';
    this.busy.set(true);
    this.logger.info('Agent', 'Compaction run started', history.length);
    this.activeRequestId = this.runtime.run(this.provider(), this.compactionPrompt(history), {
      workspaceRoot: this.runWorkspaceRoot(),
      model: this.model(),
      permissionPosture: 'prompt',
      tokenCap: this.settings.aiTokenCap(),
      maxSteps: this.settings.get('ai.maxStepsPerTurn'),
      requireSandbox: this.settings.get('ai.requireOsSandbox'),
      autoAllowSandboxedShell: this.settings.get('ai.autoAllowSandboxedShell'),
      runTimeoutMs: this.settings.aiRunTimeoutMinutes() * 60_000,
      mode: 'chat',
    });
  }

  /**
   * Ends this conversation's current live session (if any) and mints a fresh session id, so the next
   * turn opens a new session. Called when the conversation identity changes: New chat, restore, fork.
   */
  private resetAgentSession(): void {
    // The `session-ended` that closing raises arrives under the old id, which this conversation stops
    // answering to below, so its tasks would be listed as running for good with a Stop reaching nothing.
    this.untrackTasks(
      this.tasks().map((task: AgentTask): string => task.taskId),
      'its agent session was closed',
      'Background tasks untracked',
    );
    this.runtime.closeSession(this.agentSessionId);
    this.agentSessionId = crypto.randomUUID();
    this.agentSessionState.set(this.agentSessionId);
    this.sessionRequestId = null;
    // A fresh session carries no compaction seed of its own; drop any that a prior compaction left
    // unconsumed so it never leaks into an unrelated conversation (New chat, restore, fork).
    this.pendingContextSeed = null;
  }

  /**
   * Gives up on a compaction in flight, for a transcript that is being replaced. It has no session for
   * {@link resetAgentSession} to end, so it is aborted by name or it runs on, unseen, spending tokens.
   */
  private abandonCompaction(): void {
    if (!this.compacting) {
      return;
    }
    this.compacting = false;
    this.compactionText = '';
    if (this.activeRequestId !== null) {
      this.runtime.abort(this.activeRequestId);
    }
  }

  /**
   * Clears the transcript.
   */
  public clear(): void {
    this.logger.info('Agent', 'Conversation cleared');
    this.conversationEpoch += 1;
    // The turn that needed signing in went with the conversation; a sign-in must not re-send it.
    this.retryAfterLogin = false;
    this.abandonCompaction();
    this.briefText = null;
    this.resetAgentSession();
    this.discardStream();
    this.log.set([]);
    this.activeRequestId = null;
    this.busy.set(false);
    this.contextPathsState.set([]);
    this.sessionIdState.set(null);
    this.contextTokensState.set(0);
    this.compactOfferDismissed.set(false);
    this.costUsdState.set(0);
    this.queueState.set([]);
  }

  /**
   * Gives this conversation a brief: standing instructions sent with every turn, alongside the user's
   * persona's core, until a new chat or a restored conversation replaces it.
   * @param text The brief, or null for none.
   */
  public setBrief(text: string | null): void {
    this.briefText = text === null || text.trim().length === 0 ? null : text;
    this.logger.info('Agent', this.briefText === null ? 'Brief cleared' : 'Brief set');
  }

  /**
   * Replaces the transcript with a restored conversation, ending any in-flight run and reseeding the
   * id counter past the restored items so subsequently appended items keep unique ids. Used to
   * rehydrate a persisted conversation into this session.
   * @param items The restored transcript items.
   * @param sessionId The persisted provider session to resume on the next turn, so the restored
   * conversation keeps its memory; null when the conversation has no session yet.
   * @param queue The persisted queued-message texts, waiting to dispatch after the next completed
   * run (they capture no tab/surface; dispatch falls back to the next turn's).
   */
  public restore(
    items: readonly AgentItem[],
    sessionId: string | null = null,
    queue: readonly string[] = [],
  ): void {
    this.logger.info('Agent', 'Conversation restored', items.length, sessionId);
    this.conversationEpoch += 1;
    this.retryAfterLogin = false;
    this.abandonCompaction();
    this.briefText = null;
    this.resetAgentSession();
    this.activeRequestId = null;
    this.busy.set(false);
    this.contextPathsState.set([]);
    this.sessionIdState.set(sessionId);
    this.queueState.set(
      queue
        .filter((text: string): boolean => text.trim().length > 0)
        .map((text: string): AgentQueuedMessage => {
          this.queueSequence += 1;
          return { id: `queued-${this.queueSequence}`, text };
        }),
    );
    // Usage is not persisted with the conversation; it refills from the next turn's reported counts.
    this.contextTokensState.set(0);
    this.compactOfferDismissed.set(false);
    this.costUsdState.set(0);
    this.discardStream();
    this.sequence = items.reduce((max: number, item: AgentItem): number => {
      const parsed: number = Number.parseInt(item.id.replace(/^item-/, ''), 10);
      return Number.isFinite(parsed) && parsed > max ? parsed : max;
    }, 0);
    // A restored question can no longer be answered (its run is gone), so a persisted pending state
    // is normalised to dismissed rather than locking the composer into answer mode. Choices persisted
    // by the earlier protocol as plain strings are lifted to labelled choices.
    this.log.set(
      items.map((item: AgentItem): AgentItem => {
        if (item.kind === 'edit-decision' && item.decisionState === 'pending') {
          return { ...item, decisionState: 'dismissed' };
        }
        if (item.kind === 'permission' && item.permissionState === 'pending') {
          return { ...item, permissionState: 'expired' };
        }
        if (item.kind !== 'input-request') {
          return item;
        }
        return {
          ...item,
          inputState: item.inputState === 'pending' ? 'dismissed' : item.inputState,
          inputChoices: (item.inputChoices ?? []).map(
            (choice: AiInputChoice | string): AiInputChoice =>
              typeof choice === 'string' ? { label: choice } : choice,
          ),
        };
      }),
    );
  }

  /**
   * Records where a workspace proposal ended up (#876): made, at its path, or put aside.
   * @param item The proposal.
   * @param state Where it stands now.
   * @param path Where the project was made, when it was.
   */
  public settleProposal(item: AgentItem, state: 'created' | 'dismissed', path?: string): void {
    if (item.kind !== 'workspace-proposal' || item.proposalState !== 'pending') {
      return;
    }
    this.update(item.id, (existing: AgentItem): AgentItem => ({
      ...existing,
      proposalState: state,
      ...(path === undefined ? {} : { proposalPath: path }),
    }));
  }

  /**
   * Answers a pending permission request, optionally telling the broker to remember a grant.
   * @param item The permission item.
   * @param granted Whether the user granted permission.
   * @param remember How long the broker remembers a grant (undefined for this one use only; ignored
   * on a denial).
   */
  public respondPermission(
    item: AgentItem,
    granted: boolean,
    remember?: AiPermissionRemember,
  ): void {
    if (item.permissionId === undefined || item.permissionState !== 'pending') {
      return;
    }
    const scope: AiPermissionRemember | undefined = granted ? remember : undefined;
    if (scope === 'always' && item.permissionRemembers === 'host') {
      this.allowHostEverywhere(item.permissionDetail ?? '');
    }
    this.runtime.respondPermission(item.permissionId, granted, scope);
    this.update(item.id, (existing: AgentItem): AgentItem => ({
      ...existing,
      permissionState: granted ? 'allowed' : 'denied',
      ...(scope === undefined ? {} : { permissionRemember: scope }),
    }));
  }

  /**
   * Adds a host the user allowed always, everywhere, to the trusted hosts (#1161), the list that only
   * widens. Not to the allowed network locations: a host there narrows the API tools and turns Codex's
   * network off, which a click on a card must never do. The user sees it in Settings and can take it
   * off there. A host the list cannot hold is left off: main refused it before it was ever shown, so
   * this is the backstop.
   * @param detail The host the card named.
   */
  private allowHostEverywhere(detail: string): void {
    const host: string | null = readRequestedHost(detail);
    const current: readonly string[] = this.settings.aiDevelopmentHosts();
    if (host === null || isAlwaysDeniedHost(host) || current.includes(host)) {
      return;
    }
    this.logger.info('Agent', 'Host allowed always', host);
    this.settings.setAiDevelopmentHosts([...current, host]);
  }

  /**
   * Withdraws a still-pending permission prompt answered elsewhere — a remote peer approved or declined
   * the same tool call from another device (#331). The prompt is settled in the main process already, so this
   * only clears the local UI: the matching item drops its buttons and reads as answered on another
   * device. A no-op when the prompt is already settled or unknown.
   * @param permissionId The id of the permission prompt to withdraw.
   */
  private dismissPermission(permissionId: string): void {
    const item: AgentItem | undefined = this.items().find(
      (candidate: AgentItem): boolean =>
        candidate.permissionId === permissionId && candidate.permissionState === 'pending',
    );
    if (item === undefined) {
      return;
    }
    this.update(item.id, (existing: AgentItem): AgentItem => ({
      ...existing,
      permissionState: 'dismissed',
    }));
  }

  /**
   * Withdraws a still-pending agent question answered elsewhere — a remote peer answered the same
   * `ask_user` prompt from another device (#331). Clears the local UI only (the run is already resolved in
   * the main process): the matching item is marked dismissed. A no-op when already settled or unknown.
   * @param inputId The id of the question to withdraw.
   */
  private dismissInput(inputId: string): void {
    const item: AgentItem | undefined = this.items().find(
      (candidate: AgentItem): boolean =>
        candidate.inputId === inputId && candidate.inputState === 'pending',
    );
    if (item === undefined) {
      return;
    }
    this.update(item.id, (existing: AgentItem): AgentItem => ({
      ...existing,
      inputState: 'dismissed',
    }));
  }

  /**
   * Answers a pending edit decision (a staged edit preview), unblocking the run.
   * @param item The edit-decision item.
   * @param choice The user's decision.
   */
  public respondEditDecision(item: AgentItem, choice: AiEditDecision): void {
    if (item.decisionId === undefined || item.decisionState !== 'pending') {
      return;
    }
    this.runtime.respondEditDecision(item.decisionId, choice);
    this.update(item.id, (existing: AgentItem): AgentItem => ({
      ...existing,
      decisionState: choice === 'no' ? 'rejected' : 'applied',
      ...(choice === 'yes-auto' ? { decisionAuto: true } : {}),
    }));
  }

  /**
   * Answers a pending input request (a question the agent asked), unblocking the run.
   * @param item The input-request item.
   * @param answer The user's answer, or null to decline (the agent is told and continues without
   * one).
   */
  public respondInput(item: AgentItem, answer: string | null): void {
    if (item.inputId === undefined || item.inputState !== 'pending') {
      return;
    }
    this.runtime.respondInput(item.inputId, answer);
    this.update(item.id, (existing: AgentItem): AgentItem =>
      answer === null
        ? { ...existing, inputState: 'dismissed' }
        : { ...existing, inputState: 'answered', inputAnswer: answer },
    );
  }

  /**
   * Folds a streamed event into the transcript.
   * @param event The event.
   */
  private onEvent(event: AiEvent): void {
    // Discovered commands are session-level, not per-turn: correlate them to this conversation by its
    // agent session id (#330), so a discovery answer that arrives between turns — when no run is active
    // — is not dropped by the per-turn request-id filter below.
    if (event.kind === 'commands') {
      if (event.agentSessionId === this.agentSessionId) {
        this.discoveredCommandsState.set(event.commands);
      }
      return;
    }
    // A settled background task is session-level, not per-turn: it can arrive after the launching turn
    // has ended (the conversation is idle, so activeRequestId is null and the per-turn filter below
    // would drop it). Correlate it by agent session id — as for `commands` — and surface it as a
    // spontaneous note plus a notification, keeping the agent's "I'll tell you when it's done" promise.
    // The task lifecycle is session-level for the same reason `commands` and `background-task` are: a
    // task outlives the turn that launched it, so the per-turn filter below would drop every update
    // that arrives once the conversation goes idle — which is most of them.
    if (
      event.kind === 'task-started' ||
      event.kind === 'task-progress' ||
      event.kind === 'task-updated'
    ) {
      if (event.agentSessionId === this.agentSessionId) {
        this.lastActivity = Date.now();
        this.onTaskEvent(event);
      }
      return;
    }
    if (event.kind === 'background-task') {
      if (event.agentSessionId === this.agentSessionId) {
        this.settleTask(event.taskId, event.status, event.toolId);
        // Ambient housekeeping settles silently: it never earned a place in the transcript, so it does
        // not get a note or a notification. It still leaves the registry above.
        if (event.skipTranscript !== true) {
          this.onBackgroundTask(event.status, event.summary, event.requestId);
        } else if (event.status !== 'stopped') {
          this.adoptReportBackTurn(event.requestId);
        }
      }
      return;
    }
    // The provider session ended — reaped, evicted, closed, or stopped — and took its tasks with it. Any
    // still listed will never settle through the lifecycle now; drop them rather than list them as
    // running forever with a Stop that reaches nothing.
    if (event.kind === 'session-ended') {
      if (event.agentSessionId === this.agentSessionId && this.tasks().length > 0) {
        this.untrackTasks(
          this.tasks().map((task: AgentTask): string => task.taskId),
          `the agent session ended (${event.reason})`,
          'Background tasks untracked',
        );
      }
      return;
    }
    // The agent saying it began a turn nobody here prompted (#1070) is session-level for the same reason:
    // it arrives while the conversation is idle, under the last turn's run id.
    if (event.kind === 'turn-started') {
      if (event.agentSessionId === this.agentSessionId) {
        this.onTurnStarted(event);
      }
      return;
    }
    // A message a peer typed while remote-controlling the session (#331) is session-level: it can arrive
    // when no Studio-initiated turn is active (activeRequestId null), so the per-turn filter below would
    // drop it and everything the turn then streams. Echo it as the user's message and adopt the turn so
    // the response and any prompts render here too.
    if (event.kind === 'remote-message') {
      if (event.agentSessionId === this.agentSessionId) {
        this.flushStream();
        // A compaction would take this turn's text for its summary and end on this turn's status, and
        // its reset would close the session the peer is working in. The peer's turn is the live one.
        if (this.compacting) {
          this.abandonCompaction();
          this.push({ kind: 'notice', text: 'Compaction stopped' });
        }
        this.push({ kind: 'user', text: event.text });
        this.activeRequestId = event.requestId;
        this.sessionRequestId = event.requestId;
        this.busy.set(true);
      }
      return;
    }
    // A permission answered elsewhere (a remote peer on another device, #331) withdraws the still-pending
    // local prompt. It is matched by permission id, not the active turn, so it lands whichever turn is
    // in flight — handled ahead of the per-turn filter for the same reason as the events above.
    if (event.kind === 'permission-dismissed') {
      this.dismissPermission(event.permissionId);
      return;
    }
    // An agent question answered elsewhere (a remote peer on another device, #331) withdraws the pending
    // local question — matched by input id, not the active turn, for the same reason as above.
    if (event.kind === 'input-dismissed') {
      this.dismissInput(event.inputId);
      return;
    }
    if (event.requestId !== this.activeRequestId && !this.admitsSessionEvent(event)) {
      return;
    }
    this.lastActivity = Date.now();
    if (this.adoptionWatch?.requestId === event.requestId) {
      // The report-back has begun; the turn now ends the way every turn does, on its status.
      this.clearAdoptionWatch();
    }
    // Anything other than a text delta must land AFTER whatever streamed text is buffered, so the
    // transcript order matches arrival order.
    if (event.kind !== 'text' && event.kind !== 'thinking') {
      this.flushStream();
    }
    // A compaction run's output does not join the transcript: its text is buffered and folded into a
    // single summary item when the run completes.
    if (this.compacting && event.requestId === this.activeRequestId) {
      if (event.kind === 'text') {
        this.compactionText += event.delta;
      } else if (event.kind === 'status') {
        this.onCompactionStatus(event.state, event.detail);
      }
      return;
    }
    switch (event.kind) {
      case 'text':
        this.appendText('assistant', event.delta, event.parentToolId, event.messageUuid);
        break;
      case 'thinking':
        this.appendText('thinking', event.delta, event.parentToolId);
        break;
      case 'tool-start':
        this.push({
          kind: 'tool',
          text: '',
          toolId: event.toolId,
          toolName: event.name,
          toolDetail: event.detail,
          toolState: 'running',
          ...(event.input === undefined ? {} : { toolInput: event.input }),
          ...(event.parentToolId === undefined ? {} : { parentToolId: event.parentToolId }),
          ...(event.agentType === undefined ? {} : { agentType: event.agentType }),
        });
        break;
      case 'tool-unsandboxed':
        this.markUnsandboxed(event.toolId, event.reason);
        break;
      case 'tool-end':
        this.endTool(event.toolId, event.ok, event.output);
        break;
      case 'permission':
        this.push({
          kind: 'permission',
          text: '',
          permissionId: event.permissionId,
          permissionName: event.name,
          permissionDetail: event.detail,
          permissionState: 'pending',
          permissionHasWorkspace: event.hasWorkspace,
          ...(event.remembers === undefined ? {} : { permissionRemembers: event.remembers }),
        });
        if (event.change !== undefined) {
          this.attachProposedDiff(event.permissionId, event.change);
        }
        break;
      case 'workspace-proposal':
        this.push({
          kind: 'workspace-proposal',
          text: '',
          proposalName: event.name,
          ...(event.summary === undefined ? {} : { proposalSummary: event.summary }),
          proposalHandoff: event.handoff,
          proposalState: 'pending',
        });
        break;
      case 'input-request':
        this.push({
          kind: 'input-request',
          text: '',
          inputId: event.inputId,
          inputQuestion: event.question,
          inputChoices: event.choices,
          ...(event.selection === undefined ? {} : { inputSelection: event.selection }),
          inputState: 'pending',
        });
        break;
      case 'edit-decision':
        this.push({
          kind: 'edit-decision',
          text: '',
          decisionId: event.decisionId,
          decisionName: event.name,
          decisionDetail: event.detail,
          decisionState: 'pending',
          decisionHasDiff: event.hasDiff,
        });
        break;
      case 'session':
        // Remember the session so the next turn resumes it and the model keeps this conversation's
        // context. A compaction run's session is ignored above (its events never reach here).
        this.sessionIdState.set(event.sessionId);
        break;
      case 'usage': {
        // A sub-agent's usage lands on its lane's Task tool item and never touches the top-level
        // context meter (its window is separate). Like the meter, each event is a snapshot of the
        // sub-agent's occupancy at that round-trip, not a running total — a sub-agent's context grows
        // monotonically, so the latest snapshot is its peak. Summing them would re-count the re-sent
        // (cached) context on every round-trip and balloon the figure into the millions.
        if (event.parentToolId !== undefined) {
          this.setAgentTokens(event.parentToolId, event.inputTokens + event.outputTokens);
          break;
        }
        // This usage is a snapshot of the context window's occupancy at the turn's final model
        // round-trip (input folds in the whole re-sent conversation), so it stands as the new context
        // size rather than adding to a running total. Cost, in contrast, accumulates. Compaction-run
        // usage never reaches here (handled and returned above), so the meter is not spiked by it.
        this.contextTokensState.set(event.inputTokens + event.outputTokens);
        this.noteReportedWindow(event.contextWindow);
        const cost: number | null = event.costUsd;
        if (cost !== null) {
          this.costUsdState.update((total: number): number => total + cost);
        }
        break;
      }
      case 'status':
        this.onStatus(event.state, event.detail);
        break;
      // 'commands' is session-level and handled at the top of onEvent (before the per-turn filter).
      default:
        break;
    }
  }

  /**
   * Records the context window the current model reported running with, when it reported one.
   * @param window The reported window in tokens, or undefined.
   */
  private noteReportedWindow(window: number | undefined): void {
    const id: string = this.model();
    if (window === undefined || window <= 0 || this.reportedWindowsState().get(id) === window) {
      return;
    }
    this.reportedWindowsState.update(
      (windows: ReadonlyMap<string, number>): ReadonlyMap<string, number> =>
        new Map<string, number>(windows).set(id, window),
    );
  }

  /**
   * Handles a run lifecycle change, ending the run on a terminal state. Every terminal state leaves a
   * visible mark so a run never just stops with no explanation: an error shows its reason, a stop is
   * noted, and a run that completed without producing any output says so.
   * @param state The new state.
   * @param detail A short description carried by the event (the failure reason on an error).
   */
  private onStatus(state: AiRunState, detail: string): void {
    if (state === 'started') {
      return;
    }
    this.busy.set(false);
    this.activeRequestId = null;
    // A question the run never got answered can no longer be answered: mark it dismissed so the
    // composer leaves answer mode and the transcript reads coherently.
    this.dismissPendingInputs();
    if (state === 'error') {
      this.logger.error('Agent', `Run failed: ${this.failureCause(detail)}`);
      this.pushError(detail);
      this.maybePromptLogin(detail);
    } else if (state === 'aborted') {
      this.push({ kind: 'notice', text: 'Stopped' });
    } else if (state === 'completed') {
      // A not-signed-in turn can come back as a completed reply ("Not logged in. Please run /login")
      // rather than a hard error, so the reply is checked here too — otherwise the prompt would only
      // ever appear for failures that reach the error state. The strict match (the reply *is* that
      // message, not one that merely mentions login) guards the removal below.
      if (this.supportsSignIn() && isNotLoggedInReply(this.lastReplyText())) {
        this.logger.warn('Agent', 'Turn returned a sign-in message; prompting sign-in');
        // Drop the sign-in reply so it neither lingers in the transcript nor merges with — and cannot
        // re-trigger this check on — the fresh reply the post-login re-run streams in.
        this.removeLastReply();
        this.retryAfterLogin = true;
        this.needsLoginState.set(true);
      } else if (!this.producedReply()) {
        this.push({ kind: 'notice', text: 'The model returned no output' });
      }
    }
    this.notifyRunEnded(state, detail);
    // A completed run dispatches the next queued message; a failed or stopped run holds the queue so
    // messages never fire into a broken or deliberately-stopped conversation. A run that filled the
    // context to the Auto-Compact threshold compacts first when At Threshold is Automatic; the queue
    // carries on once the compaction lands.
    if (state === 'completed') {
      if (this.contextAtThreshold() && this.settings.get('ai.autoCompactMode') === 'automatic') {
        this.logger.info('Agent', 'Context at the Auto-Compact threshold; compacting');
        this.compact();
        return;
      }
      this.dispatchQueue();
    }
  }

  /**
   * Raises the "not signed in" prompt when a failed run looks like an expired or absent sign-in. The
   * common case is recognised straight from the error text ({@link looksLikeAuthFailure}) so the window
   * appears at once; for wording that is unfamiliar, the provider's own status check backs it up. An
   * ordinary failure (a network blip, a tool error) matches neither, so it never surfaces the window.
   * @param detail The failure detail carried by the error status event.
   */
  private maybePromptLogin(detail: string): void {
    // ⛔ Only where Studio can sign the user in. A 401 from a key-based connection, or from a provider
    // whose plugin has no sign-in, used to open Claude's window regardless.
    if (!this.supportsSignIn()) {
      return;
    }
    if (looksLikeAuthFailure(detail)) {
      this.logger.warn('Agent', 'Run failed with a sign-in error; prompting sign-in');
      this.retryAfterLogin = true;
      this.needsLoginState.set(true);
      return;
    }
    const request: AiSignInRequest | null = this.signInRequest();
    if (request === null) {
      return;
    }
    const epoch: number = this.conversationEpoch;
    void this.runtime
      .checkSignIn(request)
      .then((status: AiSignInStatus): void => {
        if (epoch === this.conversationEpoch && status.supported && !status.signedIn) {
          this.logger.warn('Agent', 'Sign-in expired or absent; prompting sign-in');
          this.retryAfterLogin = true;
          this.needsLoginState.set(true);
        }
      })
      .catch((): void => {
        // A failed status check (for example the login IPC being unavailable) must not swallow the
        // prompt: the run already failed, so err towards offering sign-in.
        if (epoch !== this.conversationEpoch) {
          return;
        }
        this.retryAfterLogin = true;
        this.needsLoginState.set(true);
      });
  }

  /**
   * Dismisses the "not signed in" prompt. Called when the user closes the login modal without
   * signing in.
   */
  public dismissLoginPrompt(): void {
    this.needsLoginState.set(false);
  }

  /**
   * Opens the sign-in modal on the user's own request (the `/login` command), rather than in reaction to
   * a failed turn — so a successful sign-in does not re-run anything.
   */
  public promptLogin(): void {
    this.logger.info('Agent', 'Sign-in requested via /login');
    this.retryAfterLogin = false;
    this.needsLoginState.set(true);
  }

  /**
   * Builds the request that names this conversation's connection to the provider's sign-in, carrying the
   * CLI choice its turns run with so sign-in uses the same one.
   * @returns Returns the request, or null when the conversation's connection no longer exists.
   */
  public signInRequest(): AiSignInRequest | null {
    const connection: AiConnection | undefined = this.engine.connection(this.provider());
    if (connection === undefined) {
      return null;
    }
    return {
      connection,
      claudeExecutable: {
        mode: this.settings.aiClaudeExecutable(),
        path: this.settings.aiClaudeExecutablePath(),
      },
      codexExecutable: {
        mode: this.settings.aiCodexExecutable(),
        path: this.settings.aiCodexExecutablePath(),
      },
    };
  }

  /**
   * Signs the user out of this conversation's provider (the `/logout` command) and closes the live
   * session, so the next turn runs signed out (and surfaces the sign-in prompt). Chiefly a way to
   * exercise the sign-in flow from within the app.
   */
  public async logout(): Promise<void> {
    const name: string = this.signInName();
    this.logger.info('Agent', `Signing out of ${name}`);
    const request: AiSignInRequest | null = this.signInRequest();
    if (request !== null) {
      try {
        await this.runtime.signOut(request);
      } catch (error: unknown) {
        // Still signed in, so the session stays: its caller does not await this, and saying nothing
        // would leave the user believing the sign-out worked.
        this.logger.warn('Agent', `Could not sign out of ${name}`, error);
        this.notifications.notify({
          severity: 'error',
          title: `Could not sign out of ${name}`,
          detail: error instanceof Error ? error.message : String(error),
          actions: [],
          key: 'agent:logout',
          route: 'default',
        });
        return;
      }
    }
    this.resetAgentSession();
    this.notifications.notify({
      severity: 'info',
      title: `Signed out of ${name}`,
      actions: [],
      key: 'agent:logout',
      route: 'default',
    });
  }

  /**
   * Completes a successful in-app sign-in. The turn that failed did so through a live Claude session that
   * was spawned while signed out — an already-running process never picks up the new credentials — so
   * that session is closed (its provider session id is kept, so the conversation's context resumes) and
   * the last prompt is re-run: the fresh session the re-run opens reads the new login. This is why the
   * re-run happens here rather than via the error card's Retry, which a completed "not logged in" turn
   * never leaves.
   */
  public onLoginSucceeded(): void {
    this.logger.info('Agent', 'Sign-in succeeded; reopening the session');
    this.needsLoginState.set(false);
    this.resetAgentSession();
    const retry: boolean = this.retryAfterLogin;
    this.retryAfterLogin = false;
    if (retry && this.lastPrompt !== null && !this.busy()) {
      this.logger.info('Agent', 'Re-running the turn that needed sign-in');
      this.startRun(
        this.lastPrompt,
        this.lastOwningTabId,
        this.lastSurface,
        this.lastImages,
        this.lastContext,
      );
    }
  }

  /**
   * Raises a notification for a run that ended on its own — completed or failed. An aborted run is
   * the user's own Stop and stays silent. When the conversation is on screen (its owning tab, or
   * Mission Control, is active) the outcome is recorded in the history without a toast; otherwise a
   * toast offers to jump to the owning tab.
   * @param state The terminal state.
   * @param detail The failure reason carried by an error event.
   */
  private notifyRunEnded(state: AiRunState, detail: string): void {
    if (state !== 'completed' && state !== 'error') {
      return;
    }
    const tabId: string | undefined = this.lastOwningTabId;
    const label: string = this.conversationTitle();
    const watching: boolean = this.isConversationVisible(tabId);
    const actions: readonly NotificationAction[] =
      tabId === undefined || watching
        ? []
        : [{ label: 'Show', run: (): void => this.tabs.activate(tabId) }];
    const failed: boolean = state === 'error';
    this.notifications.notify({
      severity: failed ? 'error' : 'success',
      title: failed ? `Agent failed — ${label}` : `Agent finished — ${label}`,
      ...(failed ? { detail: this.failureCause(detail) } : {}),
      actions,
      key: `agent:${tabId ?? 'panel'}`,
      route: watching ? 'history-only' : 'default',
      // Seen on the desktop while the user is elsewhere, watching or not (#927).
      desktop: true,
      type: failed ? CoreNotificationType.AgentFailed : CoreNotificationType.AgentFinished,
      ...(tabId === undefined ? {} : { reveal: (): void => this.tabs.activate(tabId) }),
    });
  }

  /**
   * Surfaces a settled background task: appends a spontaneous note to the transcript so the completion
   * the agent promised to report is actually recorded, and raises a notification so a conversation off
   * screen still learns of it. Never touches the run state — the conversation may be idle (the common
   * case, the task outliving its launching turn) or mid next-turn, and either way this is an out-of-band
   * note, not a turn.
   * @param status How the task settled.
   * @param summary The one-line summary of what the task did.
   * @param requestId The request id the settle arrived under, adopted when the agent reports back.
   */
  private onBackgroundTask(
    status: 'completed' | 'failed' | 'stopped',
    summary: string,
    requestId: string,
  ): void {
    // A task the user stopped gets no report: the CLI acknowledges the stop and goes quiet. Adopting a
    // turn it will never start left the conversation "Working…" for good.
    if (status !== 'stopped') {
      this.adoptReportBackTurn(requestId);
    }
    const detail: string = summary.trim();
    const word: string =
      status === 'completed' ? 'finished' : status === 'failed' ? 'failed' : 'was stopped';
    // ⛔ A `notice`, NOT `assistant` (#691). The model did not write this sentence, and rendering it in
    // the model's voice made Studio's own bookkeeping indistinguishable from an answer — worst when the
    // harness reports housekeeping from a previous session, which names internals ("Monitor timeout",
    // "the previous Claude Code process") that read as nonsense addressed to the user. The title goes
    // on the chip and the task's summary behind its expander (#695), which is how every other piece of
    // machinery on the rail reads.
    //
    // Sealed for the same reason it always was: the report the agent is about to stream must start its
    // own message rather than folding into this one.
    this.push({
      kind: 'notice',
      text: `Background task ${word}`,
      ...(detail.length > 0 ? { detail } : {}),
      sealed: true,
    });
    const tabId: string | undefined = this.lastOwningTabId;
    const label: string = this.conversationTitle();
    const watching: boolean = this.isConversationVisible(tabId);
    const actions: readonly NotificationAction[] =
      tabId === undefined || watching
        ? []
        : [{ label: 'Show', run: (): void => this.tabs.activate(tabId) }];
    this.notifications.notify({
      severity: status === 'failed' ? 'warning' : 'info',
      title: `Background task ${word} — ${label}`,
      ...(detail.length > 0 ? { detail } : {}),
      actions,
      key: `agent-task:${tabId ?? 'panel'}`,
      route: watching ? 'history-only' : 'default',
      // Seen on the desktop while the user is elsewhere, watching or not (#927).
      desktop: true,
      type:
        status === 'failed' ? CoreNotificationType.AgentFailed : CoreNotificationType.AgentFinished,
      ...(tabId === undefined ? {} : { reveal: (): void => this.tabs.activate(tabId) }),
    });
  }

  /**
   * Folds a task-lifecycle event into the registry: a start opens an entry, progress and updates merge
   * into it. The provider sends `task-updated` as a **patch** of only what changed, so absent fields are
   * left alone rather than overwritten — replacing the entry wholesale would blank the description and
   * usage every time a status flips.
   * @param event The task-started, task-progress or task-updated event.
   */
  private onTaskEvent(event: AiTaskStartedEvent | AiTaskProgressEvent | AiTaskUpdatedEvent): void {
    this.logger.debug(
      'Agent.task',
      `${event.kind} task=${event.taskId} tool=${
        event.kind === 'task-started' ? (event.toolId ?? 'none') : 'n/a'
      }`,
    );
    this.taskState.update((tasks: readonly AgentTask[]): readonly AgentTask[] => {
      const existing: AgentTask | undefined = tasks.find(
        (task: AgentTask): boolean => task.taskId === event.taskId,
      );
      if (event.kind === 'task-started') {
        const opened: AgentTask = {
          taskId: event.taskId,
          description: event.description,
          tokens: 0,
          toolUses: 0,
          durationMs: 0,
          startedAt: Date.now(),
          status: 'running',
          backgrounded: false,
          skipTranscript: event.skipTranscript === true,
          ...(event.toolId === undefined ? {} : { toolId: event.toolId }),
          ...(event.agentType === undefined ? {} : { agentType: event.agentType }),
          ...(event.workflowName === undefined ? {} : { workflowName: event.workflowName }),
        };
        return existing === undefined ? [...tasks, opened] : tasks;
      }
      // Progress and updates for a task this conversation never saw start are dropped: opening an entry
      // from them would strand a task nothing can settle.
      if (existing === undefined) {
        return tasks;
      }
      const merged: AgentTask =
        event.kind === 'task-progress'
          ? {
              ...existing,
              description: event.description,
              tokens: event.tokens,
              toolUses: event.toolUses,
              durationMs: event.durationMs,
              ...(event.lastToolName === undefined ? {} : { lastToolName: event.lastToolName }),
            }
          : {
              ...existing,
              ...(event.description === undefined ? {} : { description: event.description }),
              ...(event.backgrounded === undefined ? {} : { backgrounded: event.backgrounded }),
              ...(event.status === 'pending' ||
              event.status === 'running' ||
              event.status === 'paused'
                ? { status: event.status }
                : {}),
            };
      return tasks.map((task: AgentTask): AgentTask =>
        task.taskId === event.taskId ? merged : task,
      );
    });
    // A terminal patch settles the task even when no `background-task` follows — a task that ends in
    // the foreground never sends one.
    if (
      event.kind === 'task-updated' &&
      (event.status === 'completed' || event.status === 'failed' || event.status === 'killed')
    ) {
      this.settleTask(event.taskId, event.status === 'completed' ? 'completed' : 'failed');
    }
  }

  /**
   * Removes a settled task from the registry and resolves the tool card it was holding open.
   * @param taskId The settled task's identifier.
   * @param status How it settled.
   * @param toolId The launching tool use, when the settle reported one.
   */
  private settleTask(
    taskId: string,
    status: 'completed' | 'failed' | 'stopped' | 'killed' | 'untracked',
    toolId?: string,
  ): void {
    // A settle the provider reported clears any Stop deadline still armed for the task.
    const pending: ReturnType<typeof setTimeout> | undefined = this.pendingTaskStops.get(taskId);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.pendingTaskStops.delete(taskId);
    }
    const settled: AgentTask | undefined = this.taskState().find(
      (task: AgentTask): boolean => task.taskId === taskId,
    );
    this.taskState.update((tasks: readonly AgentTask[]): readonly AgentTask[] =>
      tasks.filter((task: AgentTask): boolean => task.taskId !== taskId),
    );
    // The card was parked in `backgrounded` while the task ran; now it can say how it went. The settle
    // does not always carry the tool use, so fall back to the one recorded when the task started.
    const card: string | undefined = toolId ?? settled?.toolId;
    if (card === undefined) {
      return;
    }
    const ok: boolean = status === 'completed';
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] =>
      items.map((item: AgentItem): AgentItem =>
        item.kind === 'tool' && item.toolId === card && item.toolState === 'backgrounded'
          ? { ...item, toolState: ok ? 'ok' : 'error', endedAt: Date.now() }
          : item,
      ),
    );
  }

  /**
   * Adopts the turn the CLI starts on its own when a backgrounded task settles (#426), so the report it
   * writes renders in this conversation instead of being dropped.
   *
   * Diagnosed rather than assumed: the harness genuinely does resume by itself a second or two after the
   * settle (`task_notification` → `init` → assistant text → `result`). Nothing was missing from the
   * agent's side; the messages were arriving under the launching turn's request id while
   * {@link activeRequestId} was already null, so the per-turn filter in {@link onEvent} discarded every
   * one of them. Adopting that request id is the whole fix — no synthetic prompt is sent, and no tokens
   * are spent beyond what the harness was already going to spend.
   *
   * Declined in two cases. When the setting is off the conversation stays idle and the caller's note and
   * notification are the whole story. When a turn is already in flight the settle is genuinely
   * out-of-band — the user has moved on and asked for something else — and clobbering
   * {@link activeRequestId} would strand that turn's spinner.
   * @param requestId The request id the settle arrived under, which the report will also arrive under.
   */
  private adoptReportBackTurn(requestId: string): void {
    if (!this.settings.aiReportBackgroundTasks() || this.activeRequestId !== null) {
      return;
    }
    this.flushStream();
    this.activeRequestId = requestId;
    this.busy.set(true);
    // Bounded: a report that never starts must not hold the conversation "Working" forever. The first
    // event under the adopted id clears the watch, and one arriving after the release re-attaches.
    this.clearAdoptionWatch();
    this.adoptionWatch = {
      requestId,
      timer: setTimeout((): void => {
        this.adoptionWatch = null;
        if (this.activeRequestId !== requestId) {
          return;
        }
        this.logger.warn(
          'Agent.task',
          `no report-back arrived for adopted turn ${requestId} within ${ADOPTION_DEADLINE_MS}ms; releasing it`,
        );
        this.activeRequestId = null;
        this.busy.set(false);
        // Nothing failed here, and no status will come along to carry on with what was queued.
        this.dispatchQueue();
      }, ADOPTION_DEADLINE_MS),
    };
  }

  /**
   * Adopts a turn the agent says it began on its own (#1070), on that fact rather than on a guess.
   *
   * 🔑 What retires the timer. A report-back used to be adopted when its task settled, with
   * {@link ADOPTION_DEADLINE_MS} to release it if the agent never resumed — and a model that thought for
   * longer than that before saying anything looked exactly like one that never resumed. Once the agent
   * says it has started, the turn is real, and it ends the way every turn does: on its status. The
   * deadline now covers only a harness that never says, an older one or an agent that did not resume.
   *
   * Declined as {@link adoptReportBackTurn} declines: with background-task reporting off, and while
   * another turn is in flight.
   * @param event The event.
   */
  private onTurnStarted(event: AiTurnStartedEvent): void {
    if (this.activeRequestId === event.requestId) {
      // Already adopted when its task settled; the fact replaces the watch.
      this.logger.debug(
        'Agent.task',
        `turn ${event.requestId} began (${event.reason}); no deadline`,
      );
      this.clearAdoptionWatch();
      return;
    }
    if (this.activeRequestId !== null) {
      return;
    }
    if (event.reason === 'report-back' && !this.settings.aiReportBackgroundTasks()) {
      return;
    }
    this.logger.info(
      'Agent.task',
      `adopted turn ${event.requestId}: the agent began it (${event.reason})`,
    );
    this.flushStream();
    this.clearAdoptionWatch();
    this.activeRequestId = event.requestId;
    this.busy.set(true);
  }

  /**
   * Decides whether an event from outside the active turn is still this conversation's to show, and
   * re-attaches the turn it belongs to when the conversation is idle.
   *
   * 🔥🔥 The per-turn filter used to drop every such event, and two real failures came out of it. A
   * report-back turn that spent longer thinking than {@link ADOPTION_DEADLINE_MS} was released and its
   * whole answer silently discarded — the harness forwarded whole messages, so a model thinking for 20
   * seconds is 20 seconds of nothing. And a question or permission that turn then raised was discarded
   * too, leaving the CLI blocked on an answer nobody could give: the conversation stuck "Working" on the
   * next message until Stop. So:
   * - a prompt from this conversation's session is always shown, whatever turn is active — a prompt
   *   nobody sees blocks the agent forever;
   * - any other content from the session, arriving while the conversation is idle, re-attaches the turn
   *   it came from, so it renders and ends on its own status like every turn — unless the user turned
   *   background-task reporting off.
   * @param event The event, whose run id is not the active one.
   * @returns Returns true when the event should be handled.
   */
  private admitsSessionEvent(event: AiEvent): boolean {
    if (this.sessionRequestId === null || event.requestId !== this.sessionRequestId) {
      return false;
    }
    if (
      event.kind === 'permission' ||
      event.kind === 'input-request' ||
      event.kind === 'edit-decision' ||
      event.kind === 'workspace-proposal'
    ) {
      if (this.activeRequestId === null && !this.compacting) {
        this.reattachTurn(event.requestId);
      }
      return true;
    }
    // With reporting off the user chose a quiet conversation; only prompts, which block, break it.
    if (
      this.activeRequestId === null &&
      this.settings.aiReportBackgroundTasks() &&
      (event.kind === 'text' ||
        event.kind === 'thinking' ||
        event.kind === 'tool-start' ||
        event.kind === 'tool-end')
    ) {
      this.reattachTurn(event.requestId);
      return true;
    }
    return false;
  }

  /**
   * Makes a turn this conversation had stopped listening to the active one again.
   * @param requestId The turn's run id.
   */
  private reattachTurn(requestId: string): void {
    this.logger.info(
      'Agent.task',
      `re-attached turn ${requestId}: the agent is still working in it`,
    );
    this.flushStream();
    this.activeRequestId = requestId;
    this.busy.set(true);
  }

  /**
   * Stands down the watch over an adopted turn, if one is armed.
   */
  private clearAdoptionWatch(): void {
    if (this.adoptionWatch !== null) {
      clearTimeout(this.adoptionWatch.timer);
      this.adoptionWatch = null;
    }
  }

  /**
   * Gets the conversation's display name: its owning tab's title, or a fallback for a conversation with
   * no tab of its own (a docked agent panel).
   * @returns Returns the title to show for this conversation.
   */
  private conversationTitle(): string {
    const tabId: string | undefined = this.lastOwningTabId;
    return this.tabs.tabs().find((tab: Tab): boolean => tab.id === tabId)?.title ?? 'Agent';
  }

  /**
   * Gets whether the conversation is on screen: its owning tab is active, or the Mission Control of
   * its window (which mirrors that window's conversations, #1587) is.
   * @param tabId The owning tab's identifier, when known.
   * @returns Returns whether the conversation is visible.
   */
  private isConversationVisible(tabId: string | undefined): boolean {
    const active: Tab | undefined = this.tabs.activeTab();
    if (active === undefined) {
      return false;
    }
    if (active.id === tabId) {
      return true;
    }
    return (
      active.type === 'mission-control' &&
      (tabId === undefined || this.tabs.windowOf(tabId) === this.tabs.windowOf(active.id))
    );
  }

  /**
   * Condenses a failure detail to its one-line cause for a toast (the structured transcript error
   * item carries the full diagnostics).
   * @param detail The failure detail carried by the status event.
   * @returns Returns the condensed cause.
   */
  private failureCause(detail: string): string {
    const reason: string =
      detail.trim().length > 0 ? detail.trim() : 'The agent run ended with an error.';
    const firstLine: string = reason.split('\n', 1)[0];
    return firstLine.length > 200 ? `${firstLine.slice(0, 197)}…` : firstLine;
  }

  /**
   * Folds a failed run into a structured error item: a one-line cause, the provider/model the run
   * went through, expandable diagnostics (the raw error, plus the failing tool's context when a tool
   * failure preceded the end), and the failed turn's prompt so the item offers a one-click retry.
   * @param detail The failure detail carried by the status event.
   */
  private pushError(detail: string): void {
    const reason: string =
      detail.trim().length > 0 ? detail.trim() : 'The agent run ended with an error.';
    const firstLine: string = reason.split('\n', 1)[0];
    const cause: string = firstLine.length > 200 ? `${firstLine.slice(0, 197)}…` : firstLine;
    const failedTool: AgentItem | undefined = [...this.log()]
      .reverse()
      .find((item: AgentItem): boolean => item.kind === 'tool' && item.toolState === 'error');
    const toolContext: string | undefined =
      failedTool === undefined
        ? undefined
        : `${failedTool.toolName ?? 'tool'}: ${failedTool.toolOutput ?? failedTool.toolDetail ?? 'failed'}`;
    this.push({
      kind: 'error',
      text: cause,
      errorProvider: this.providerReadout(),
      ...(reason === cause ? {} : { errorDetail: reason }),
      ...(toolContext === undefined ? {} : { errorToolContext: toolContext }),
      ...(this.lastPrompt === null ? {} : { errorPrompt: this.lastPrompt }),
      ...(this.lastImages.length === 0 ? {} : { errorImages: this.lastImages }),
      ...(this.lastContext.length === 0 ? {} : { errorContext: this.lastContext }),
    });
  }

  /**
   * Renders the provider/model readout attached to an error item (for example,
   * `Claude (Agent SDK) · claude-opus-4-8`).
   * @returns Returns the readout.
   */
  private providerReadout(): string {
    const id: string = this.provider();
    const label: string =
      this.engine.providers().find((info: AiProviderInfo): boolean => info.id === id)?.label ?? id;
    const model: string = this.model();
    return model.length > 0 ? `${label} · ${model}` : label;
  }

  /**
   * Retries the failed turn an error item records: the same prompt is re-run (resuming the session,
   * so the model keeps the conversation's context) without duplicating the user's message in the
   * transcript. Ignored while a run is in flight, once the item has been retried, or when the item
   * carries no prompt.
   * @param item The error item.
   * @param owningTabId The identifier of the tab hosting this agent (as for {@link send}).
   * @param surface What the run acts on (as for {@link send}).
   */
  public retry(item: AgentItem, owningTabId?: string, surface?: AgentSurface): void {
    const prompt: string | undefined = item.errorPrompt;
    if (
      item.kind !== 'error' ||
      item.errorRetried === true ||
      prompt === undefined ||
      this.busy()
    ) {
      return;
    }
    this.update(item.id, (existing: AgentItem): AgentItem => ({ ...existing, errorRetried: true }));
    this.startRun(prompt, owningTabId, surface, item.errorImages ?? [], item.errorContext ?? []);
  }

  /**
   * Ends a compaction run. On success the whole transcript is replaced with the single summary the run
   * produced; a failed or stopped compaction leaves the transcript untouched and notes what happened.
   * @param state The new state.
   * @param detail A short description carried by the event (the failure reason on an error).
   */
  private onCompactionStatus(state: AiRunState, detail: string): void {
    if (state === 'started') {
      return;
    }
    this.busy.set(false);
    this.activeRequestId = null;
    this.compacting = false;
    const summary: string = this.compactionText.trim();
    if (state === 'error') {
      const reason: string = detail.trim().length > 0 ? detail : 'unknown error';
      this.push({ kind: 'notice', text: 'Compaction failed', detail: reason });
    } else if (state === 'aborted') {
      this.push({ kind: 'notice', text: 'Compaction stopped' });
    } else if (summary.length === 0) {
      this.push({ kind: 'notice', text: 'Compaction produced no summary' });
    } else {
      this.sequence += 1;
      this.log.set([
        {
          id: `item-${this.sequence}`,
          kind: 'assistant',
          text: `**Conversation summary**\n\n${summary}`,
          createdAt: Date.now(),
        },
      ]);
      // Start a genuinely fresh provider session from the summary, rather than leaving the old one to
      // refill the meter on the next turn: end the held-open session and clear the resume id so the
      // next turn opens a new one, and seed that turn with the summary so the model keeps the memory
      // the summary distils. The context readout drops to zero now and refills — small — from the next
      // turn's reported usage.
      this.resetAgentSession();
      this.sessionIdState.set(null);
      this.contextTokensState.set(0);
      this.pendingContextSeed = summary;
      this.compactOfferDismissed.set(false);
      // Messages queued while the summary was written go out now, onto the fresh session.
      this.dispatchQueue();
    }
  }

  /**
   * Builds the summarisation prompt for a compaction run from the current transcript.
   * @param history The transcript to summarise.
   * @returns Returns the prompt.
   */
  private compactionPrompt(history: readonly AgentItem[]): string {
    const transcript: string = history
      .filter((item: AgentItem): boolean => item.kind === 'user' || item.kind === 'assistant')
      .map(
        (item: AgentItem): string => `${item.kind === 'user' ? 'User' : 'Assistant'}: ${item.text}`,
      )
      .join('\n\n');
    return (
      'Summarise the following conversation into a concise briefing that preserves the key facts, ' +
      'decisions, file names, code paths, and any open questions or next steps. Use short markdown ' +
      'sections. Do not use any tools — just write the summary.\n\n' +
      transcript
    );
  }

  /**
   * Gets a value indicating whether the run produced anything after the user's message (any assistant
   * text, reasoning, tool activity, or permission prompt). Used to flag an empty completion.
   * @returns Returns true when the last transcript item is not the user's prompt.
   */
  private producedReply(): boolean {
    const items: readonly AgentItem[] = this.log();
    const last: AgentItem | undefined = items[items.length - 1];
    return last !== undefined && last.kind !== 'user';
  }

  /**
   * Gets the text of the most recent assistant reply in the transcript, or the empty string when the
   * last turn produced none. Used to spot a sign-in message returned as a normal (completed) reply.
   * @returns Returns the last assistant reply's text.
   */
  private lastReplyText(): string {
    const items: readonly AgentItem[] = this.log();
    for (let index: number = items.length - 1; index >= 0; index -= 1) {
      const item: AgentItem = items[index];
      if (item.kind === 'assistant') {
        return item.text;
      }
      if (item.kind === 'user') {
        break;
      }
    }
    return '';
  }

  /**
   * Removes the most recent top-level assistant reply from the transcript (stopping at the user's
   * prompt). Used to drop a not-signed-in reply before the post-login re-run, so it neither lingers nor
   * merges into the re-run's fresh reply.
   */
  private removeLastReply(): void {
    const items: readonly AgentItem[] = this.log();
    for (let index: number = items.length - 1; index >= 0; index -= 1) {
      if (items[index].kind === 'user') {
        return;
      }
      if (items[index].kind === 'assistant') {
        const target: AgentItem = items[index];
        this.log.update((list: readonly AgentItem[]): readonly AgentItem[] =>
          list.filter((item: AgentItem): boolean => item !== target),
        );
        return;
      }
    }
  }

  /**
   * Appends streamed text to the trailing item of the same kind and sub-agent attribution, or starts
   * a new one. Matching on the attribution keeps interleaved parallel sub-agents (and the top-level
   * stream) from merging into one another's items.
   * @param kind The text item kind.
   * @param delta The text chunk.
   * @param parentToolId The sub-agent the text belongs to, or undefined for the top-level stream.
   * @param messageUuid The provider's message id the chunk belongs to (assistant chunks from
   * providers with sessions); the latest one folded into an item is its branch anchor.
   */
  private appendText(
    kind: 'assistant' | 'thinking',
    delta: string,
    parentToolId?: string,
    messageUuid?: string,
  ): void {
    // Deltas are buffered and folded into the transcript at most once per flush window, not once
    // per streamed token: every log write re-runs the transcript's row building, markdown parsing,
    // and autoscroll layout, and a fast stream (or several agents streaming at once) starved the
    // renderer — felt as input lag everywhere in the application. Ordering is preserved: any other
    // transcript mutation flushes the buffer first.
    const pending: typeof this.pendingStream = this.pendingStream;
    if (pending?.kind === kind && pending.parentToolId === parentToolId) {
      pending.text += delta;
      if (messageUuid !== undefined) {
        pending.messageUuid = messageUuid;
      }
    } else {
      this.flushStream();
      this.pendingStream = { kind, text: delta, parentToolId, messageUuid };
    }
    this.streamFlushTimer ??= setTimeout((): void => {
      this.streamFlushTimer = null;
      this.flushStream();
    }, STREAM_FLUSH_MS);
  }

  /**
   * Folds the buffered streamed text into the transcript: into the trailing item when it continues
   * it, or as a new item. A no-op when nothing is buffered.
   */
  private flushStream(): void {
    const pending: typeof this.pendingStream = this.pendingStream;
    if (pending === null) {
      return;
    }
    this.pendingStream = null;
    this.perf.streamFlushed();
    const items: readonly AgentItem[] = this.log();
    const last: AgentItem | undefined = items[items.length - 1];
    if (
      last?.kind === pending.kind &&
      last.parentToolId === pending.parentToolId &&
      last.sealed !== true
    ) {
      // The matched item is the trailing one, so fold the chunk into the tail directly rather than
      // scanning the whole transcript for it (the hot streaming path).
      this.updateLast((existing: AgentItem): AgentItem => ({
        ...existing,
        text: existing.text + pending.text,
        ...(pending.messageUuid === undefined ? {} : { providerMessageId: pending.messageUuid }),
      }));
    } else {
      this.appendItem({
        kind: pending.kind,
        text: pending.text,
        ...(pending.parentToolId === undefined ? {} : { parentToolId: pending.parentToolId }),
        ...(pending.messageUuid === undefined ? {} : { providerMessageId: pending.messageUuid }),
      });
    }
  }

  /**
   * Drops any buffered streamed text and its flush timer, for transcript replacements (a clear, a
   * restore) where flushing would resurrect text of a conversation that is being discarded.
   */
  private discardStream(): void {
    this.pendingStream = null;
    if (this.streamFlushTimer !== null) {
      clearTimeout(this.streamFlushTimer);
      this.streamFlushTimer = null;
    }
  }

  /**
   * Sets a sub-agent's context occupancy on its lane's Task tool item, replacing any prior value. Each
   * round-trip reports the whole re-sent context, so the latest snapshot is the sub-agent's occupancy —
   * accumulating would re-count the cached context every round-trip.
   * @param toolId The Task tool use the tokens belong to.
   * @param tokens The latest snapshot's tokens (input plus output).
   */
  private setAgentTokens(toolId: string, tokens: number): void {
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] =>
      items.map((item: AgentItem): AgentItem =>
        item.kind === 'tool' && item.toolId === toolId ? { ...item, agentTokens: tokens } : item,
      ),
    );
  }

  /**
   * Settles every prompt still pending when the run ended before the user answered. A permission
   * expires rather than dismisses, which reads as answered on another device; left pending it would
   * keep every later turn "waiting" on a run that has gone.
   */
  private dismissPendingInputs(): void {
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] =>
      items.map((item: AgentItem): AgentItem => {
        if (item.kind === 'input-request' && item.inputState === 'pending') {
          return { ...item, inputState: 'dismissed' };
        }
        if (item.kind === 'edit-decision' && item.decisionState === 'pending') {
          return { ...item, decisionState: 'dismissed' };
        }
        if (item.kind === 'permission' && item.permissionState === 'pending') {
          return { ...item, permissionState: 'expired' };
        }
        return item;
      }),
    );
  }

  /**
   * Marks a command as having run outside the sandbox, and why.
   * @param toolId The tool use.
   * @param reason Why it was allowed.
   */
  private markUnsandboxed(toolId: string, reason: string): void {
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] => {
      // From the tail, as `endTool` searches: the command that just ran is nearly always among the latest.
      for (let index: number = items.length - 1; index >= 0; index -= 1) {
        if (items[index].toolId === toolId) {
          const next: AgentItem[] = [...items];
          next[index] = { ...items[index], toolUnsandboxed: reason };
          return next;
        }
      }
      return items;
    });
  }

  /**
   * Marks a tool item complete, attaching its raw output (or error detail) for the expanded
   * raw-detail view.
   * @param toolId The tool correlation id.
   * @param ok Whether the tool succeeded.
   * @param output The tool's raw output or error detail, or undefined for none.
   */
  private endTool(toolId: string, ok: boolean, output?: string): void {
    // A backgrounded tool returns its result the instant it backgrounds — "running in the background"
    // — so taking that at face value would flip the card to done while the work carries on for another
    // half hour. When a live task is registered against this tool use, the card stays live in a
    // `backgrounded` state and only resolves when the task actually settles.
    const backgrounded: boolean = this.tasks().some(
      (task: AgentTask): boolean => task.toolId === toolId,
    );
    this.logger.debug(
      'Agent.task',
      `tool-end tool=${toolId} backgrounded=${String(backgrounded)} liveTasks=[${this.tasks()
        .map((task: AgentTask): string => `${task.taskId}:${task.toolId ?? 'none'}`)
        .join(', ')}]`,
    );
    // ⚠️ Searched from the tail, because this runs for every tool call and the call ending is nearly
    // always among the latest: a `map` over the log made a long transcript quadratic. A tool id names one
    // call, so the search stops at the match, and a tool id nothing holds leaves the log as it was.
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] => {
      let index: number = items.length - 1;
      while (index >= 0 && !(items[index].kind === 'tool' && items[index].toolId === toolId)) {
        index -= 1;
      }
      if (index < 0) {
        return items;
      }
      const next: AgentItem[] = [...items];
      next[index] = {
        ...items[index],
        toolState: backgrounded ? 'backgrounded' : ok ? 'ok' : 'error',
        ...(output === undefined ? {} : { toolOutput: output }),
        // A backgrounded call has not finished; its time comes when the task settles.
        ...(backgrounded ? {} : { endedAt: Date.now() }),
      };
      return next;
    });
  }

  /**
   * Works out the change a permission prompt proposes and puts it on the prompt (#891), once the file
   * has been read. Worked out now rather than when the card draws, so a conversation reopened later
   * shows what was asked, not a diff against whatever the file has since become.
   * @param permissionId The prompt's permission id.
   * @param change The change it proposes.
   */
  private attachProposedDiff(permissionId: string, change: AiProposedChange): void {
    void this.proposedChanges
      .diffOf(change)
      .then((diff: ProposedDiff): void => {
        this.log.update((items: readonly AgentItem[]): readonly AgentItem[] =>
          items.map((item: AgentItem): AgentItem =>
            item.permissionId === permissionId ? { ...item, permissionDiff: diff } : item,
          ),
        );
      })
      .catch((error: unknown): void => {
        // The prompt still stands without its diff; the user can answer from its name and detail.
        this.logger.warn('Agent', 'Could not work out the proposed change', error);
      });
  }

  /**
   * Adds a notice to the transcript: Studio speaking about its own machinery, never the agent. A host
   * uses it for what the user should know about the conversation itself — that a tool view's agent
   * sends what it reads to the provider, for instance (#966).
   * @param text The notice's headline.
   * @param detail The longer explanation, if any.
   */
  public note(text: string, detail?: string): void {
    this.push({ kind: 'notice', text, ...(detail === undefined ? {} : { detail }), sealed: true });
  }

  /**
   * Gets when this conversation last heard from its agent — any event of its run, or a background
   * task's progress — so a stall shows as a quiet spell (#1419).
   * @returns Returns the time in epoch milliseconds, or null before anything has arrived.
   */
  public lastActivityAt(): number | null {
    return this.lastActivity;
  }

  /**
   * Appends a new item with a fresh identifier.
   * @param item The item without its id.
   */
  private push(item: Omit<AgentItem, 'id'>): void {
    // Any buffered streamed text precedes this item chronologically; fold it in first so the
    // transcript order matches arrival order.
    this.flushStream();
    this.appendItem(item);
  }

  /**
   * Appends a new item with a fresh identifier, without touching the stream buffer (the flush path
   * itself appends through here).
   * @param item The item without its id.
   */
  private appendItem(item: Omit<AgentItem, 'id'>): void {
    this.sequence += 1;
    const created: AgentItem = { id: `item-${this.sequence}`, createdAt: Date.now(), ...item };
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] => [...items, created]);
  }

  /**
   * Replaces the item with the given id.
   * @param id The item id.
   * @param map The mapping applied to the item.
   */
  private update(id: string, map: (item: AgentItem) => AgentItem): void {
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] =>
      items.map((item: AgentItem): AgentItem => (item.id === id ? map(item) : item)),
    );
  }

  /**
   * Replaces the trailing item, without scanning the transcript for it. Used by the streaming append,
   * which always folds a chunk into the last item; a single tail copy avoids the whole-array predicate
   * pass on every token. A no-op when the transcript is empty.
   * @param map The mapping applied to the last item.
   */
  private updateLast(map: (item: AgentItem) => AgentItem): void {
    this.log.update((items: readonly AgentItem[]): readonly AgentItem[] => {
      const lastIndex: number = items.length - 1;
      if (lastIndex < 0) {
        return items;
      }
      const next: AgentItem[] = items.slice();
      next[lastIndex] = map(next[lastIndex]);
      return next;
    });
  }
}
