import { randomUUID } from 'node:crypto';
import { app, BrowserWindow, ipcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { logger } from '@shared/electron/logger';
import { liveSessionBusyReason, trackTaskEvent } from './live-session-activity';
import { proposedOriginal } from './proposed-original';
import type {
  AiProposedChange,
  AgentContextRef,
  AgentMode,
  AgentSurface,
  AiConnection,
  AiDiscoverModelsRequest,
  AiDiscoverModelsResult,
  AiEditDecisionReply,
  AiEffort,
  AiEvent,
  AiStopTaskRequest,
  AiTextEvent,
  AiThinkingEvent,
  AiImageRef,
  AiInputChoice,
  AiInputSelection,
  AiRemoteControlMode,
  AiInputReply,
  AiModelInfo,
  AiPermissionGrant,
  AiPermissionPosture,
  AiPermissionReply,
  AiProviderInfo,
  AiRevokePermissionGrant,
  AiWorkspaceExclusions,
  AiWorkspacePermissions,
  AiRunRequest,
  AiRunState,
  AiSteerRequest,
  ClaudeExecutableChoice,
  CodexExecutableChoice,
  RunPermissions,
  AiSignInProgress,
  AiSignInRequest,
  AiSignInStatus,
} from '@shared/api/ai-types';
import {
  isAgentSurface,
  narrowRunPermissions,
  NETWORK_PERMISSION,
  SEED_CONNECTIONS,
} from '@shared/api/ai-types';

/**
 * The permission postures accepted from the renderer, used to validate the untrusted run request.
 */
const PERMISSION_POSTURES: readonly AiPermissionPosture[] = ['prompt', 'auto-edits', 'auto-all'];
import { AiChannel } from '@shared/api/ai-channels';
import {
  isAlwaysDeniedHost,
  readRequestedHost,
  sanitizeNetworkLocations,
} from '@shared/api/network-locations';
import type {
  AgentAuth,
  AgentModelReport,
  AgentProvider,
  AgentRunContext,
  AgentSession,
  EditDecisionOutcome,
  OfferedSkill,
  PersonaAccess,
  ProviderAvailability,
} from './agent-provider';
import { AiAuthManager } from './ai-auth-manager';
import {
  AgentProviderRegistry,
  coreAgentProviders,
  toHarnessDescriptor,
} from './agent-provider-registry';
import { contributedAgentHarnesses } from '../contributions/plugins/contributed';
import type { NodeRuntimeSpec } from '../contributions/plugins/plugin-loader';
import type { HarnessTransport } from './harness-host';
import { HarnessProcess, type HarnessSpawnSpec } from './harness-process';
import {
  isConnection,
  sanitizeClaudeExecutable,
  sanitizeCodexExecutable,
  sanitizeConnections,
} from './connection-guard';
import { AgentAuditLog, type AuditGrantSource } from './agent-audit-log';
import { readRemoteNotificationsEnabled, writeRemoteNotificationsEnabled } from './claude-settings';
// The sign-in window is core's and the sign-in is the plugin's (#1080): the window asks, through the
// connection's provider, and the plugin drives its vendor's own login.
import { SignInDriver } from './agent-sign-in';
import { sanitizeToolPolicies } from './tool-policy';
import type { HostingAgentAccess, RunHosting } from '../hosting/hosting-agent-access';
import { bindAgentHosting } from './agent-hosting';
import { sanitizeWritePaths } from './write-confinement';
import { sanitizeAgentShell } from '@shared/electron/shell-env';
import { mergeModels, type ReportedModel } from './model-merge';
import {
  PermissionRuleStore,
  permissionRuleKey,
  permissionRuleScope,
  permissionRuleTool,
  permissionSessionKey,
} from './permission-rule-store';
import { RendererBridge } from './renderer-bridge';
import { sanitizeLanguage, sanitizePromptExtra } from './prompt-guard';
import { retirementFor, type Retirement } from './live-session-retirement';
import { checkRunRoot, type OpenRoots, type RunRootCheck } from './run-root-guard';
import { ExcludedCommandStore } from './excluded-command-store';
import { WorkspacePermissionStore, WorkspaceRunLists } from './workspace-permission-store';
import { sanitizeExcludedCommands } from '@shared/api/excluded-commands';
import type { SkillOfferer } from './skills/skill-library';
import { bindPersona, type PersonaQuestionSource } from './persona/persona-access';
import { announcePersonaChange } from './persona/persona-handlers';
import type { PersonaLibrary } from './persona/persona-library';

import { FolderTrustSource, mayRunIn } from '../repository-trust';
/**
 * A pending permission prompt: the resolver, plus the tool and workspace the request was for so a
 * remembered grant can be recorded when the reply arrives.
 */
interface PendingPermission {
  /**
   * Settles the prompt.
   */
  readonly settle: (granted: boolean) => void;

  /**
   * Gets the display name of the tool that asked.
   */
  readonly name: string;

  /**
   * Gets the workspace root of the asking run, or null for none.
   */
  readonly workspaceRoot: string | null;

  /**
   * Gets the key a workspace or always grant is remembered by, or null when the grant can only be
   * remembered for the session (#979).
   */
  readonly ruleKey: string | null;

  /**
   * Gets the key a session grant for this prompt is held under.
   */
  readonly sessionKey: string;
}

/**
 * The result of building providers from a set of connections: the provider map keyed by connection id
 * and the connection map the run path resolves credentials through.
 */
interface BuiltProviders {
  /**
   * Gets the registered providers, keyed by connection id.
   */
  readonly providers: Map<string, AgentProvider>;

  /**
   * Gets the connections the providers were built from, keyed by connection id.
   */
  readonly connections: Map<string, AiConnection>;
}

/**
 * Defines what a run's workspace adds to it of its own permissions (#1167).
 */
interface RunWorkspaceLayer {
  /**
   * Gets the levels the workspace sets, which narrow the run whatever the window sent.
   */
  readonly levels: unknown;

  /**
   * Gets the hosts and write paths the workspace adds.
   */
  readonly lists: WorkspaceRunLists;
}

/**
 * What a run with no workspace, or one whose permissions could not be read, gets from it: nothing.
 */
const EMPTY_WORKSPACE_LAYER: RunWorkspaceLayer = {
  levels: undefined,
  lists: { deniedHosts: [], allowedHosts: [], deniedWritePaths: [], allowedWritePaths: [] },
};

/**
 * Caps a run's wall-clock budget at two hours, bounding an untrusted request.
 */
const MAX_RUN_TIMEOUT_MS: number = 7_200_000;

/**
 * Caps a live session's idle-reap lifetime at seven days, bounding an untrusted request (the longest
 * offered setting is one day). A session left idle this long is reaped regardless.
 */
const MAX_SESSION_LIFETIME_MS: number = 7 * 24 * 60 * 60 * 1000;

/**
 * The most live-harness sessions kept open at once (#328) until a run says otherwise — the Maximum Live
 * Agent Sessions setting's default. Beyond this the least-recently-used session is reaped, a
 * memory-pressure safety valve that applies even under an "indefinite" lifetime. A reaped session
 * reopens transparently on its next turn.
 */
const DEFAULT_MAX_LIVE_SESSIONS: number = 16;

/**
 * The largest cap a run request may set, bounding untrusted input (the largest offered setting is 64).
 */
const MAX_LIVE_SESSIONS_CEILING: number = 64;

/**
 * The steps a turn may take when its request names no limit — the Maximum Agent Steps per Turn
 * setting's default.
 */
const DEFAULT_MAX_STEPS: number = 16;

/**
 * The window streamed deltas merge over before the renderer sees them (see `emit`). Matches the
 * renderer transcript's own flush cadence, so batching here costs no visible latency there.
 */
const DELTA_FLUSH_MS: number = 33;

/**
 * Kill switch for persistent live sessions (#327). When true, a live-harness turn for a known agent
 * conversation routes into a held-open session (kept alive across turns; a Stop interrupts the turn but
 * not the session); closed on New chat / tab close / shutdown. When false, every turn takes the
 * transient per-turn path (the pre-#327 behaviour) and the registry stays empty — the escape hatch if a
 * held-open session ever misbehaves.
 */
const LIVE_SESSIONS_ENABLED: boolean = true;

/**
 * A held-open live session for one agent conversation, plus the frozen fields it was opened with. A
 * later turn that differs on any of these is incompatible (the session's options are bound at open), so
 * the old session is closed and a fresh one opened. The mutable fields track idle-reap state (#328).
 */
interface LiveSessionEntry {
  /**
   * The provider's live session handle.
   */
  readonly session: AgentSession;

  /**
   * The connection id the session runs through.
   */
  readonly providerId: string;

  /**
   * The surface the session was opened for.
   */
  readonly surface: AgentSurface;

  /**
   * The workspace root the session was opened for.
   */
  readonly workspaceRoot: string | null;

  /**
   * The autonomy mode the session was opened for.
   */
  readonly mode: AgentMode;

  /**
   * The agent shell the session was opened for.
   */
  readonly agentShell: string | null;

  /**
   * How long the session may sit idle before idle-reap closes it, in milliseconds, or 0 for never
   * (indefinite). Refreshed from each turn's request so it tracks the current setting.
   */
  lifetimeMs: number;

  /**
   * The armed idle-reap timer, or null while a turn is running or the lifetime is indefinite.
   */
  reapTimer: NodeJS.Timeout | null;

  /**
   * When the session was last active (epoch ms), so the memory-pressure valve can reap the
   * least-recently-used session.
   */
  lastActivity: number;

  /**
   * The id of the last run dispatched into the session, so the `session-ended` event it leaves behind
   * carries a run id like every other event.
   */
  lastRequestId: string;

  /**
   * How many turns are running in the session now — what decides whether it can be ended at once or
   * must be left to finish (#881).
   */
  activeTurns: number;

  /**
   * Whether the session is to end as soon as its running turns settle, because the harness it runs on
   * was updated or removed (#881).
   */
  retiring: boolean;

  /**
   * The background tasks the session has started and not yet seen settle, by task id. A session with
   * one running is not idle, whatever its turns are doing, so idle-reap leaves it be.
   */
  readonly liveTasks: Set<string>;
}

/**
 * The wall-clock budget of a run: the time remaining, the armed timer, and the pause depth (several
 * user prompts can overlap when parallel sub-agents ask concurrently — the clock resumes when the
 * last one settles).
 */
interface RunClock {
  /**
   * Gets the configured limit (for the timeout message).
   */
  readonly limitMs: number;

  /**
   * The budget left when the clock was last (re)armed.
   */
  remainingMs: number;

  /**
   * When the running timer was armed (epoch ms), or 0 while paused.
   */
  armedAt: number;

  /**
   * The armed timeout, or null while paused.
   */
  timer: NodeJS.Timeout | null;

  /**
   * How many user prompts currently hold the clock paused.
   */
  pauseDepth: number;
}

/**
 * What the transcript says about why a command was let out of the sandbox.
 */
const UNSANDBOXED_REASONS: Readonly<Record<AuditGrantSource, string>> = {
  policy: 'Ran outside the sandbox: its permission is set to Allowed.',
  posture: 'Ran outside the sandbox: Allow All is on.',
  'gated-or-auto': 'Ran outside the sandbox: you allowed it.',
  excluded: 'Ran outside the sandbox: you excluded this command from it.',
};

/**
 * Coordinates the agent subsystem in the main process: authentication (delegated to
 * {@link AiAuthManager}), a registry of {@link AgentProvider}s behind one seam, and the run/abort
 * lifecycle that streams provider-agnostic events to the renderer. Mirrors the other IPC managers
 * (register + windowGetter + `ipcMain.handle`/`webContents.send`).
 */
export class AiManager {
  /**
   * Holds the function returning the window agent events are sent to.
   */
  private readonly windowGetter: () => BrowserWindow | null;

  /**
   * Holds the agent credential manager.
   */
  private readonly auth: AiAuthManager = new AiAuthManager();

  /**
   * Holds the registered providers, keyed by connection id. Rebuilt from the user's connections each
   * time the renderer lists providers, so the user's own connections become runnable.
   */
  private providers: Map<string, AgentProvider>;

  /**
   * Holds the connections the providers were built from, keyed by connection id, so a run resolves the
   * per-connection credential (its auth kind) and the run path stays connection-driven.
   */
  private connections: Map<string, AiConnection>;

  /**
   * Holds the abort controllers of in-flight runs, keyed by request id.
   */
  private readonly runs: Map<string, AbortController> = new Map<string, AbortController>();

  /**
   * Holds the most live sessions kept open at once, as the latest run request set it (Maximum Live
   * Agent Sessions), or 0 for no limit.
   */
  private liveSessionCap: number = DEFAULT_MAX_LIVE_SESSIONS;

  /**
   * Holds the held-open live sessions of live-harness agents (#327), keyed by the renderer's stable
   * `agentSessionId`. Each outlives its turns; closed on New chat / tab close (via `closeSession`) or
   * shutdown. Empty while {@link LIVE_SESSIONS_ENABLED} is false.
   */
  private readonly liveSessions: Map<string, LiveSessionEntry> = new Map<
    string,
    LiveSessionEntry
  >();

  /**
   * Holds the bridge to the renderer's in-app capabilities.
   */
  private readonly bridge: RendererBridge;

  /**
   * Holds the skill library, asked at each run start for the skills in scope (#301).
   */
  private readonly skills: SkillOfferer;

  /**
   * Holds the agents' way to the installed hosting plugins (#852), or null where there is none (a
   * test, or a build without hosting).
   */
  private readonly hosting: HostingAgentAccess | null;

  /**
   * Holds the user's persona (#1515), searched by a run's agent; null in a test or a build without one.
   */
  private readonly persona: PersonaLibrary | null;

  /**
   * Gets the open questions about the user (#1519); read when a run starts, because the service that
   * holds them is made after this one.
   */
  private readonly personaQuestions: () => PersonaQuestionSource | null;

  /**
   * Holds the open workspace roots, which a run's root must be or lie inside (#810).
   */
  private readonly openRoots: OpenRoots;

  /**
   * Holds the trust store a run's workspace is read from (#1504): an agent in an untrusted one loads
   * none of the workspace's own configuration.
   */
  private readonly trust: FolderTrustSource;

  /**
   * Holds the sign-in driver, which asks a connection's provider to sign its user in and streams the
   * progress to the renderer's sign-in window (#1080).
   */
  private readonly signIn: SignInDriver = new SignInDriver((progress: AiSignInProgress): void => {
    this.windowGetter()?.webContents.send(AiChannel.SignInProgress, progress);
  });

  /**
   * Holds the pending permission prompts, keyed by permission id.
   */
  private readonly permissions: Map<string, PendingPermission> = new Map<
    string,
    PendingPermission
  >();

  /**
   * Holds the persisted permission rules (the broker's workspace/always grants).
   */
  private readonly rules: PermissionRuleStore = new PermissionRuleStore();

  /**
   * Holds each workspace's excluded commands (#1163): the private list, and the shared list reviewed.
   */
  private readonly exclusions: ExcludedCommandStore = new ExcludedCommandStore();

  /**
   * Holds each workspace's own agent permissions (#1167): read from its `.studio/workspace.json`, with
   * the widening values this computer's user accepted.
   */
  private readonly workspacePermissions: WorkspacePermissionStore = new WorkspacePermissionStore();

  /**
   * Holds the append-only audit log of granted agent actions (#308), created lazily on first grant so
   * `app.getPath` is only read once Electron is ready.
   */
  private auditLog: AgentAuditLog | null = null;

  /**
   * Holds the tools granted for the rest of this app session, dying with the process.
   */
  private readonly sessionAllowed: Set<string> = new Set<string>();

  /**
   * Holds the resolvers of pending edit-decision prompts, keyed by decision id.
   */
  private readonly editDecisions: Map<string, (choice: EditDecisionOutcome) => void> = new Map<
    string,
    (choice: EditDecisionOutcome) => void
  >();

  /**
   * Tracks whether the user chose to auto-accept edit previews for the rest of this app session
   * ("Yes, and automatically accept edits"). Dies with the process.
   */
  private autoAcceptEdits: boolean = false;

  /**
   * Holds the resolvers of pending input requests (agent questions), keyed by input id.
   */
  private readonly inputs: Map<string, (answer: string | null) => void> = new Map<
    string,
    (answer: string | null) => void
  >();

  /**
   * Holds the mid-run steering handlers of in-flight runs that accept injected user messages, keyed
   * by request id. Only providers with streaming input register one (the Claude Agent SDK); a steer
   * request for a run with no handler is refused so the renderer queues the message instead.
   */
  private readonly steers: Map<string, (text: string) => boolean> = new Map<
    string,
    (text: string) => boolean
  >();

  /**
   * Holds the wall-clock budgets of in-flight runs that have one, keyed by request id.
   */
  private readonly clocks: Map<string, RunClock> = new Map<string, RunClock>();

  /**
   * Counts the user prompts still open per request id — permissions, questions, edit decisions. Unlike
   * {@link clocks} this covers a turn the harness started on its own, which has no run and no clock: a
   * session waiting on the user is not idle, and reaping it would take the prompt down with it.
   */
  private readonly openPrompts: Map<string, number> = new Map<string, number>();

  /**
   * Holds the runs whose wall-clock budget expired, so their abort lands as a structured timeout
   * error rather than a plain stop.
   */
  private readonly timedOut: Set<string> = new Set<string>();

  /**
   * Owns which harness runs a connection. Open: a descriptor is registered rather than named in a
   * branch, which is what lets a harness arrive from somewhere other than this compilation (#653).
   */
  private readonly harnesses: AgentProviderRegistry = new AgentProviderRegistry();

  /**
   * Initializes a new instance of the {@link AiManager} class.
   * @param windowGetter A function that returns the window agent events are sent to.
   * @param skills The skill library runs draw their in-scope skills from.
   * @param openRoots The open workspace roots, which a run's root must be or lie inside.
   * @param trust The trust store a run's workspace is read from.
   * @param hosting The agents' way to the installed hosting plugins, or null for none.
   */
  public constructor(
    windowGetter: () => BrowserWindow | null,
    skills: SkillOfferer,
    openRoots: OpenRoots,
    trust: FolderTrustSource,
    hosting: HostingAgentAccess | null = null,
    persona: PersonaLibrary | null = null,
    personaQuestions: () => PersonaQuestionSource | null = (): null => null,
  ) {
    this.windowGetter = windowGetter;
    this.skills = skills;
    this.hosting = hosting;
    this.persona = persona;
    this.personaQuestions = personaQuestions;
    this.openRoots = openRoots;
    this.trust = trust;
    this.bridge = new RendererBridge(windowGetter);

    // Contributed harnesses, and nothing else. `coreAgentProviders()` is empty — every provider is a
    // plugin now (#653) — so a connection is runnable only once one is installed and the connection
    // names it. The loop below is therefore the whole supply of harnesses, not the first half of it.
    for (const harness of contributedAgentHarnesses(harnessNodeRuntime)) {
      this.harnesses.register(
        toHarnessDescriptor(
          harness,
          // ⛔ The whole spec, never a rebuild of it. Picking fields off by hand is how
          // `ELECTRON_RUN_AS_NODE` was lost: the harness then ran as a second Studio, whose
          // single-instance lock handed the entry point to the open window to display (#697).
          (spec: HarnessSpawnSpec): HarnessTransport => new HarnessProcess(spec),
        ),
      );
    }
    for (const descriptor of coreAgentProviders()) {
      this.harnesses.register(descriptor);
    }

    // Build from the seeded connections so the subsystem is populated before the renderer has listed
    // the user's own; the first `listProviders` call replaces them.
    //
    // ⚠️ The seeds are **connection templates, not working agents.** They carry a label, an auth kind
    // and a model list — the parts a user would otherwise have to type — and none of them names a
    // harness, so every one of them builds no provider until the user installs a plugin and points
    // the connection at it. That is what makes a fresh binary have no working agents while still not
    // making the first one a blank form.
    const built: BuiltProviders = this.buildProviders(SEED_CONNECTIONS);
    this.providers = built.providers;
    this.connections = built.connections;
    logger.info(
      'AiManager',
      `Registered ${this.harnesses.registered().length} harness(es); ` +
        `${this.providers.size} of ${SEED_CONNECTIONS.length} seeded connection(s) are runnable`,
    );
  }

  /**
   * Builds one provider per connection, asking the registry which harness serves each.
   *
   * The mapping used to be a three-way `if` on `connection.auth` here. It is the same mapping, moved
   * behind {@link AgentProviderRegistry} so the set of harnesses is open (#653): a `claude-login`
   * connection runs through the Claude Agent SDK, a `codex-login` one through Codex, and everything
   * else through the generic AI-SDK adapter, which is registered last and serves whatever is left.
   *
   * Whatever connections the user configures are built exactly as given — none is privileged, and an
   * empty list yields no providers.
   * @param connections The connections to build providers from.
   * @returns Returns the built provider map and connection map.
   */
  private buildProviders(connections: readonly AiConnection[]): BuiltProviders {
    const providers: Map<string, AgentProvider> = new Map<string, AgentProvider>();
    for (const connection of connections) {
      const provider: AgentProvider | null = this.harnesses.providerFor(connection);
      if (provider === null) {
        // The registry has already said why. Skipping leaves the connection listed but unrunnable,
        // which is honest: building something arbitrary for it would be worse.
        continue;
      }
      providers.set(connection.id, provider);
    }
    return {
      providers,
      connections: new Map<string, AiConnection>(
        connections.map((connection: AiConnection): [string, AiConnection] => [
          connection.id,
          connection,
        ]),
      ),
    };
  }

  /**
   * Rebuilds the providers from exactly the user's connections (adding, editing, or removing any of
   * them is honoured verbatim — no connection is re-seeded). Provider instances hold no cross-run state
   * (sessions resume via the per-run session id), so rebuilding wholesale is safe and never disturbs an
   * in-flight run, which owns its own abort controller and executing promise.
   * @param connections The user's connections.
   */
  private rebuildProviders(connections: readonly AiConnection[]): void {
    const built: BuiltProviders = this.buildProviders(connections);
    this.providers = built.providers;
    this.connections = built.connections;
    logger.info(
      'AiManager.rebuildProviders',
      `Rebuilt providers from ${connections.length} connection(s)`,
    );
  }

  /**
   * Registers the agent IPC handlers (per-connection auth, provider listing, and run/abort).
   */
  public register(): void {
    logger.info('AiManager', 'Registering agent IPC handlers');
    this.auth.register();
    this.bridge.register();
    ipcMain.on(AiChannel.PermissionReply, (_event: IpcMainEvent, reply: unknown): void => {
      logger.trace('AiManager.register', 'PermissionReply received');
      if (this.isPermissionReply(reply)) {
        this.resolvePermission(reply);
      }
    });
    ipcMain.handle(AiChannel.ListPermissionGrants, (): readonly AiPermissionGrant[] =>
      this.rules.list(),
    );
    ipcMain.handle(
      AiChannel.RevokePermissionGrant,
      (_event: IpcMainInvokeEvent, request: unknown): boolean =>
        this.isGrantRevocation(request) ? this.revokeGrant(request) : false,
    );
    ipcMain.handle(AiChannel.TakeNarrowedGrants, (): readonly string[] =>
      this.rules.takeNarrowed(),
    );
    ipcMain.handle(
      AiChannel.GetWorkspaceExclusions,
      (_event: IpcMainInvokeEvent, root: unknown): Promise<AiWorkspaceExclusions | null> =>
        this.isExclusionRoot(root) ? this.exclusions.describe(root) : Promise.resolve(null),
    );
    ipcMain.handle(
      AiChannel.SetPrivateExclusions,
      (_event: IpcMainInvokeEvent, request: unknown): Promise<AiWorkspaceExclusions | null> => {
        const root: unknown = this.field(request, 'workspaceRoot');
        return this.isExclusionRoot(root)
          ? this.exclusions.setPrivate(root, this.field(request, 'patterns'))
          : Promise.resolve(null);
      },
    );
    ipcMain.handle(
      AiChannel.ReviewSharedExclusions,
      (_event: IpcMainInvokeEvent, request: unknown): Promise<AiWorkspaceExclusions | null> => {
        const root: unknown = this.field(request, 'workspaceRoot');
        return this.isExclusionRoot(root)
          ? this.exclusions.reviewShared(root, this.field(request, 'patterns'))
          : Promise.resolve(null);
      },
    );
    ipcMain.handle(
      AiChannel.GetWorkspacePermissions,
      (_event: IpcMainInvokeEvent, root: unknown): AiWorkspacePermissions | null =>
        this.isExclusionRoot(root)
          ? this.workspacePermissions.describe(root, mayRunIn(this.trust, root))
          : null,
    );
    ipcMain.handle(
      AiChannel.SetWorkspacePermissionConsent,
      (_event: IpcMainInvokeEvent, request: unknown): AiWorkspacePermissions | null => {
        const root: unknown = this.field(request, 'workspaceRoot');
        return this.isExclusionRoot(root)
          ? this.workspacePermissions.decide(
              root,
              this.field(request, 'accept'),
              this.field(request, 'forget'),
              mayRunIn(this.trust, root),
            )
          : null;
      },
    );
    ipcMain.on(AiChannel.InputReply, (_event: IpcMainEvent, reply: unknown): void => {
      logger.trace('AiManager.register', 'InputReply received');
      if (this.isInputReply(reply)) {
        this.resolveInput(reply);
      }
    });
    ipcMain.on(AiChannel.EditDecisionReply, (_event: IpcMainEvent, reply: unknown): void => {
      logger.trace('AiManager.register', 'EditDecisionReply received');
      if (this.isEditDecisionReply(reply)) {
        this.resolveEditDecision(reply);
      }
    });
    ipcMain.handle(
      AiChannel.ListProviders,
      (_event: IpcMainInvokeEvent, connections: unknown): readonly AiProviderInfo[] => {
        logger.trace('AiManager.register', 'ListProviders invoked');
        return this.listProviders(sanitizeConnections(connections));
      },
    );
    ipcMain.handle(
      AiChannel.DiscoverModels,
      (_event: IpcMainInvokeEvent, request: unknown): Promise<AiDiscoverModelsResult> => {
        logger.trace('AiManager.register', 'DiscoverModels invoked');
        return this.isDiscoverModelsRequest(request)
          ? this.discoverModels(request.connection, request.claudeExecutable)
          : Promise.resolve({
              ok: false,
              models: [],
              added: 0,
              detail: 'Invalid discovery request.',
            });
      },
    );
    ipcMain.handle(AiChannel.Run, (_event: IpcMainInvokeEvent, request: unknown): void => {
      logger.trace('AiManager.register', 'Run invoked');
      if (this.isRunRequest(request)) {
        // A run that fails before its turn is under way has nothing else to report it, and the
        // renderer would show it Working for ever.
        void this.run(request).catch((error: unknown): void => {
          logger.error('AiManager', `Agent run ${request.requestId} could not start`, error);
          this.finish(
            request.requestId,
            'error',
            error instanceof Error ? error.message : String(error),
          );
        });
      } else {
        logger.warn('AiManager.register', 'Rejected malformed run request');
      }
    });
    ipcMain.handle(AiChannel.Abort, (_event: IpcMainInvokeEvent, requestId: unknown): void => {
      logger.trace('AiManager.register', 'Abort invoked');
      if (typeof requestId === 'string') {
        this.abort(requestId);
      }
    });
    ipcMain.handle(AiChannel.Steer, (_event: IpcMainInvokeEvent, request: unknown): boolean => {
      logger.trace('AiManager.register', 'Steer invoked');
      if (!this.isSteerRequest(request)) {
        return false;
      }
      const accepted: boolean = this.steers.get(request.requestId)?.(request.text) ?? false;
      if (!accepted) {
        logger.debug(
          'AiManager.register',
          `Steer for run ${request.requestId} refused (no active handler); renderer will queue it`,
        );
      }
      return accepted;
    });
    ipcMain.handle(AiChannel.StopTask, (_event: IpcMainInvokeEvent, request: unknown): void => {
      logger.trace('AiManager.register', 'StopTask invoked');
      // The renderer is untrusted: validate both fields rather than trusting the payload's shape.
      const payload: Partial<AiStopTaskRequest> = request ?? {};
      const agentSessionId: unknown = payload.agentSessionId;
      const taskId: unknown = payload.taskId;
      if (typeof agentSessionId === 'string' && typeof taskId === 'string') {
        this.stopTask(agentSessionId, taskId);
      }
    });
    ipcMain.handle(AiChannel.CloseSession, (_event: IpcMainInvokeEvent, id: unknown): void => {
      logger.trace('AiManager.register', 'CloseSession invoked');
      if (typeof id === 'string') {
        this.closeSession(id);
      }
    });
    ipcMain.handle(AiChannel.StopAgent, (_event: IpcMainInvokeEvent, id: unknown): void => {
      logger.trace('AiManager.register', 'StopAgent invoked');
      if (typeof id === 'string') {
        this.stopAgent(id);
      }
    });
    ipcMain.handle(
      AiChannel.SetSessionRemoteControl,
      (_event: IpcMainInvokeEvent, id: unknown, mode: unknown): void => {
        logger.trace('AiManager.register', 'SetSessionRemoteControl invoked');
        // The renderer is untrusted: only a well-formed id and a known mode reach the session.
        if (typeof id === 'string' && (mode === 'off' || mode === 'mirror' || mode === 'control')) {
          this.setSessionRemoteControl(id, mode);
        }
      },
    );
    ipcMain.handle(AiChannel.GetRemoteNotifications, (): boolean =>
      readRemoteNotificationsEnabled(),
    );
    ipcMain.handle(
      AiChannel.SetRemoteNotifications,
      (_event: IpcMainInvokeEvent, enabled: unknown): void =>
        writeRemoteNotificationsEnabled(enabled === true),
    );
    ipcMain.handle(
      AiChannel.CheckSignIn,
      (_event: IpcMainInvokeEvent, request: unknown): Promise<AiSignInStatus> => {
        logger.trace('AiManager.register', 'CheckSignIn invoked');
        const target: SignInTarget | null = this.signInTarget(request);
        return target === null
          ? Promise.resolve({ supported: false, signedIn: false })
          : this.signIn.check(target.provider, target.settings);
      },
    );
    ipcMain.handle(AiChannel.StartSignIn, (_event: IpcMainInvokeEvent, request: unknown): void => {
      logger.trace('AiManager.register', 'StartSignIn invoked');
      const target: SignInTarget | null = this.signInTarget(request);
      if (target === null) {
        this.windowGetter()?.webContents.send(AiChannel.SignInProgress, {
          phase: 'error',
          message: 'No agent plugin runs this configuration.',
        } satisfies AiSignInProgress);
        return;
      }
      this.signIn.start(target.provider, target.settings);
    });
    ipcMain.handle(AiChannel.CancelSignIn, (): void => {
      logger.trace('AiManager.register', 'CancelSignIn invoked');
      this.signIn.cancel();
    });
    ipcMain.handle(
      AiChannel.SignOut,
      async (_event: IpcMainInvokeEvent, request: unknown): Promise<void> => {
        logger.trace('AiManager.register', 'SignOut invoked');
        const target: SignInTarget | null = this.signInTarget(request);
        if (target !== null) {
          await this.signIn.signOut(target.provider, target.settings);
        }
      },
    );
  }

  /**
   * Ends the live sessions running on a harness that was updated or removed, so none goes on running
   * the version that was replaced (#881).
   *
   * ⛔ Never in the middle of a turn. An idle session ends now; one with a turn running is marked, lets
   * the turn finish, and ends as it settles. Either way the conversation is not lost: its next turn
   * opens a fresh session, which resumes from the session id onto whatever is installed now — or is
   * refused, in words, when the harness is gone.
   * @param harnessId The harness that changed.
   */
  public retireHarnessSessions(harnessId: string): void {
    const retirement: Retirement = retirementFor(this.liveSessions, this.connections, harnessId);
    for (const key of retirement.endNow) {
      const entry: LiveSessionEntry | undefined = this.liveSessions.get(key);
      if (entry !== undefined) {
        logger.info(
          'AiManager',
          `Ending idle live session ${key}: its harness ${harnessId} changed`,
        );
        this.endSession(key, entry, 'retired');
      }
    }
    for (const key of retirement.afterTurn) {
      const entry: LiveSessionEntry | undefined = this.liveSessions.get(key);
      if (entry !== undefined) {
        logger.info(
          'AiManager',
          `Live session ${key} will end when its turn finishes: its harness ${harnessId} changed`,
        );
        entry.retiring = true;
      }
    }
  }

  /**
   * Aborts every in-flight run (called on shutdown).
   */
  public disposeAll(): void {
    logger.info(
      'AiManager.disposeAll',
      `Shutting down: aborting ${this.runs.size} run(s) and closing ${this.liveSessions.size} live session(s)`,
    );
    if (this.deltaFlushTimer !== null) {
      clearTimeout(this.deltaFlushTimer);
      this.deltaFlushTimer = null;
    }
    this.flushPendingDelta();
    for (const controller of this.runs.values()) {
      controller.abort();
    }
    this.runs.clear();
    for (const entry of this.liveSessions.values()) {
      this.clearReap(entry);
      this.closeQuietly(entry.session);
    }
    this.liveSessions.clear();
    for (const requestId of [...this.clocks.keys()]) {
      this.dropClock(requestId);
    }
    this.signIn.dispose();
  }

  /**
   * Resolves the credential material for a connection from its auth kind.
   * @param connectionId The connection id.
   * @returns Returns the {@link AgentAuth}.
   */
  private authForConnection(connectionId: string): AgentAuth {
    const connection: AiConnection | undefined = this.connections.get(connectionId);
    return connection === undefined
      ? { apiKey: null }
      : this.auth.authFor(connectionId, connection.auth);
  }

  /**
   * Rebuilds the providers from the user's connections, then lists them and their current availability
   * (resolved per connection).
   * @param connections The user's connections.
   * @returns Returns the provider descriptors.
   */
  private listProviders(connections: readonly AiConnection[]): readonly AiProviderInfo[] {
    this.rebuildProviders(connections);
    const infos: AiProviderInfo[] = [];
    for (const connection of this.connections.values()) {
      const provider: AgentProvider | undefined = this.providers.get(connection.id);
      if (provider === undefined) {
        continue;
      }
      const availability: ProviderAvailability = provider.describeAvailability(
        this.authForConnection(connection.id),
      );
      infos.push({
        id: connection.id,
        label: provider.label,
        available: availability.available,
        detail: availability.detail,
        models: provider.models,
        defaultModelId: provider.defaultModelId,
        supportsImages: provider.supportsImages,
        supportedEfforts: provider.supportedEfforts,
        supportsRemoteControl: provider.supportsRemoteControl,
        ...(provider.ignoresUntrustedSettings === false ? { ignoresUntrustedSettings: false } : {}),
        // ⚠️ A key-based connection has nothing to sign in to, whatever its plugin can do.
        supportsSignIn:
          provider.offersSignIn === true &&
          connection.auth !== 'api-key' &&
          connection.auth !== 'none',
      });
    }
    return infos;
  }

  /**
   * Discovers a connection's models and returns the merged list, or the existing list unchanged when
   * discovery cannot run.
   *
   * 🔑 **The provider is asked first, and there is no longer a vendor branch behind it.** This used to
   * fall back to reading the connection's *auth kind* to decide which vendor to talk to — spawning the
   * Claude SDK for a `claude-login` connection, reading the Codex catalogue for a `codex-login` one —
   * which was core knowing a vendor's identity, the last place it did. A harness knows what it can
   * run, so it is asked rather than inferred about (#653).
   *
   * What remains behind it is not a vendor branch: an HTTP `/models` call is how *any* OpenAI-shaped
   * endpoint answers, and it is the only thing left to try for a connection with no harness at all.
   * @param connection The connection to discover models for.
   * @returns Returns the discovery result.
   */
  private discoverModels(
    connection: AiConnection,
    executable: unknown,
  ): Promise<AiDiscoverModelsResult> {
    logger.debug(
      'AiManager.discoverModels',
      `Discovering models for connection ${connection.id} (auth ${connection.auth})`,
    );
    // ⛔ Routed on the connection that ARRIVED, never on the cached provider map. Discovery is asked
    // from the settings editor, about a connection the user is in the middle of changing, and the map
    // is rebuilt only by `listProviders` — so a harness chosen seconds ago is not in it yet. Reading
    // the map made "Runs through: Claude" followed by Refresh fall straight through to the HTTP path,
    // which then asked a *subscription* connection for an API key it does not need (#697).
    const provider: AgentProvider | null = this.harnesses.providerFor(connection);
    if (provider?.discoverModels !== undefined) {
      // The CLI choice is an application setting rather than a connection field, so it has nowhere
      // to ride except here. A harness that does not understand the key ignores a bag it put nothing
      // in, which is the whole reason `providerSettings` is opaque.
      return this.discoverThroughProvider(connection, provider, {
        claudeExecutable: sanitizeClaudeExecutable(executable),
      });
    }
    // ⛔ No fallback. Core used to discover models itself over HTTP for any connection no harness
    // served, which meant core carried the endpoints, the response shapes and the model table for
    // every provider it had ever supported — the exact thing #653 set out to remove. A connection with
    // no harness has no agent, so there is nothing to ask.
    logger.debug(
      'AiManager.discoverModels',
      `No harness runs connection ${connection.id}; nothing to ask for models`,
    );
    return Promise.resolve({
      ok: false,
      models: connection.models,
      added: 0,
      detail:
        'No agent plugin runs this configuration. Install one in Plugins, then add the ' +
        'configuration from its provider page in Settings.',
    });
  }

  /**
   * Discovers a connection's models by asking the provider that runs it, then merges what it reported
   * into the connection's own list.
   *
   * ⛔ The merge and the wording are here rather than in the provider: a provider reports what it can
   * run, and what that *means* for the user's list is one decision made once. The context window is
   * **not** — that moved onto the report (protocol 1.10.0), because resolving it here obliged core to
   * keep a table of which models which providers have.
   * @param connection The connection to discover for.
   * @param provider The provider that runs it.
   * @param settings Settings for this discovery beyond the connection's own.
   * @returns Returns the discovery result.
   */
  private async discoverThroughProvider(
    connection: AiConnection,
    provider: AgentProvider,
    settings: Readonly<Record<string, unknown>> = {},
  ): Promise<AiDiscoverModelsResult> {
    let report: AgentModelReport | null;
    try {
      // ⛔ The credential comes from the connection that arrived, for the reason the provider does: the
      // cached map holds only what `listProviders` last saw, and this one may be newer than that (#697).
      report = await provider.discoverModels!(
        this.auth.authFor(connection.id, connection.auth),
        settings,
      );
    } catch (error: unknown) {
      logger.warn('AiManager.discoverThroughProvider', `${provider.label} failed`, error);
      return {
        ok: false,
        models: connection.models,
        added: 0,
        detail: `${provider.label} could not list its models: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (report === null) {
      return {
        ok: false,
        models: connection.models,
        added: 0,
        detail: `${provider.label} could not be asked for its models.`,
      };
    }
    const reported: readonly ReportedModel[] = report.models;
    if (reported.length === 0) {
      return {
        ok: false,
        models: connection.models,
        added: 0,
        // 🔑 The provider's own reason wins when it gave one. "Could not reach your Ollama server at
        // http://127.0.0.1:11434" is something a user can go and fix; "reported no models" is not, and
        // the in-core discovery this replaces has always distinguished the two.
        detail: report.detail ?? `${provider.label} reported no models. Add models manually.`,
      };
    }
    const merged: AiModelInfo[] = mergeModels(connection.models, reported);
    const added: number = merged.length - connection.models.length;
    logger.info(
      'AiManager.discoverThroughProvider',
      `${provider.label} reported ${reported.length} model(s), ${added} new`,
    );
    return {
      ok: true,
      models: merged,
      added,
      detail:
        added === 0
          ? `${provider.label} reported ${reported.length} model(s); none were new.`
          : `Added ${added} model(s) from ${provider.label}.`,
    };
  }

  /**
   * Resolves the provider a renderer sign-in request reaches, validating the untrusted payload.
   * @param value The payload.
   * @returns Returns the provider and settings, or null when no provider runs the connection.
   */
  private signInTarget(value: unknown): SignInTarget | null {
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    const request: Partial<AiSignInRequest> = value;
    // ⛔ Routed on the connection that arrived, never on the cached map, for discovery's reason (#697):
    // the map is rebuilt only by `listProviders`. And on the provider that runs it, naming no vendor.
    const provider: AgentProvider | null = isConnection(request.connection)
      ? this.harnesses.providerFor(request.connection)
      : null;
    if (provider === null) {
      return null;
    }
    return {
      provider,
      settings: { claudeExecutable: sanitizeClaudeExecutable(request.claudeExecutable) },
    };
  }

  /**
   * Determines whether a value is a well-formed discover-models request (its connection carries the
   * fields discovery reads).
   * @param value The value to test.
   * @returns Returns true when the value is a discover-models request.
   */
  private isDiscoverModelsRequest(value: unknown): value is AiDiscoverModelsRequest {
    if (typeof value !== 'object' || value === null || !('connection' in value)) {
      return false;
    }
    return isConnection(value.connection);
  }

  /**
   * Starts an agent turn, streaming its events to the renderer.
   * @param request The run request.
   */
  private async run(request: AiRunRequest): Promise<void> {
    logger.trace(
      'AiManager.run',
      `Run request ${request.requestId} for provider ${request.providerId}`,
    );
    // ⛔ The root becomes the agent's working directory, the root of its write confinement, and the
    // scope stamped on every capability request — so an untrusted renderer must not get to name it.
    const rootCheck: RunRootCheck = checkRunRoot(request.workspaceRoot, this.openRoots);
    if (!rootCheck.ok) {
      logger.warn(
        'AiManager.run',
        `Refused run ${request.requestId}: root ${request.workspaceRoot} is not an open workspace`,
      );
      this.emit({
        requestId: request.requestId,
        kind: 'status',
        state: 'error',
        detail: rootCheck.detail,
      });
      return;
    }
    const provider: AgentProvider | undefined = this.providers.get(request.providerId);
    const connection: AiConnection | undefined = this.connections.get(request.providerId);
    if (provider === undefined || connection === undefined) {
      logger.warn('AiManager.run', `Unknown provider requested: ${request.providerId}`);
      // ⚠️ Two quite different causes reach here, and naming the connection id explains only one of
      // them. Since core stopped shipping providers (#653) the common case on a fresh install is that
      // *nothing* can run a turn — and "Unknown provider: claude" would send that user looking at
      // their connection rather than at the Plugin Manager.
      this.emit({
        requestId: request.requestId,
        kind: 'status',
        state: 'error',
        detail:
          this.providers.size === 0
            ? 'No AI provider is installed. Install one from the Plugin Manager, then add a ' +
              'configuration from its provider page in Settings.'
            : `Unknown provider: ${request.providerId}`,
      });
      return;
    }
    // Resolve the requested model against what the provider offers, falling back to its default; this
    // guards against a stale or unknown id arriving from the renderer.
    const model: string = provider.models.some(
      (candidate: AiModelInfo): boolean => candidate.id === request.model,
    )
      ? request.model
      : provider.defaultModelId;
    const workspaceTrusted: boolean =
      request.workspaceRoot !== null && mayRunIn(this.trust, request.workspaceRoot);
    // The workspace's own permissions (#1167), read here for the run's root whatever the window sent:
    // what the repository's file narrows always holds, and what it widens only once accepted here.
    const workspace: RunWorkspaceLayer = this.workspaceLayerFor(
      request.workspaceRoot ?? null,
      workspaceTrusted,
    );
    // Validate the posture and clamp the token cap; the request comes from the renderer.
    const requested: RunPermissions = {
      permissionPosture: PERMISSION_POSTURES.includes(request.permissionPosture)
        ? request.permissionPosture
        : 'prompt',
      toolPolicies: sanitizeToolPolicies(request.toolPolicies),
    };
    const { permissionPosture, toolPolicies }: RunPermissions = narrowRunPermissions(
      requested,
      workspace.levels,
    );
    const allowedWritePaths: readonly string[] = sanitizeWritePaths(
      [
        ...sanitizeWritePaths(request.allowedWritePaths, true),
        ...workspace.lists.allowedWritePaths,
      ],
      true,
    );
    // ⛔ Studio's own user-data directory is always denied (#979): it holds the plugins Studio loads at
    // launch and the settings that decide what it trusts, so an agent writing there could run code
    // outside every agent boundary on the next start.
    const deniedWritePaths: readonly string[] = [
      ...sanitizeWritePaths(request.deniedWritePaths, false),
      ...sanitizeWritePaths(workspace.lists.deniedWritePaths, false),
      app.getPath('userData'),
    ];
    const allowedNetworkLocations: readonly string[] = sanitizeNetworkLocations(
      request.allowedNetworkLocations,
    );
    const deniedNetworkLocations: readonly string[] = sanitizeNetworkLocations([
      ...sanitizeNetworkLocations(request.deniedNetworkLocations),
      ...workspace.lists.deniedHosts,
    ]);
    // Kept apart from the allowed list (#1161): the development hosts, and the hosts the user allowed
    // always for this workspace, only ever widen. A harness whose network is one switch reads a
    // non-empty allowed list as "only these", and must be narrowed only by hosts the user chose.
    const trustedNetworkLocations: readonly string[] = [
      ...new Set<string>([
        ...sanitizeNetworkLocations(request.developmentHosts),
        ...sanitizeNetworkLocations(this.rules.allowedHosts(request.workspaceRoot ?? null)),
        ...sanitizeNetworkLocations(workspace.lists.allowedHosts),
      ]),
    ];
    // Excluded commands (#1163): the global list the renderer sends, joined here, in main, with the
    // workspace's own — read for the run's root rather than whichever workspace has focus, and with the
    // repository's shared list only once the user has reviewed exactly it.
    const excludedCommands: readonly string[] = sanitizeExcludedCommands([
      ...sanitizeExcludedCommands(request.excludedCommands),
      ...(await this.exclusions.applying(request.workspaceRoot ?? null).catch((error: unknown) => {
        logger.warn('AiManager.run', "Could not read the workspace's excluded commands", error);
        return [];
      })),
    ]);
    const tokenCap: number =
      typeof request.tokenCap === 'number' && request.tokenCap > 0
        ? Math.floor(request.tokenCap)
        : 0;
    // Maximum Agent Steps per Turn: a whole number, 0 for no limit; anything else is the default.
    const maxSteps: number =
      typeof request.maxSteps === 'number' &&
      Number.isFinite(request.maxSteps) &&
      request.maxSteps >= 0
        ? Math.floor(request.maxSteps)
        : DEFAULT_MAX_STEPS;
    // Require OS Sandbox defaults to on and Auto-Allow to off: only an explicit boolean changes either.
    const requireSandbox: boolean = request.requireSandbox !== false;
    const autoAllowSandboxedShell: boolean = request.autoAllowSandboxedShell === true;
    const mode: AgentMode = request.mode === 'chat' ? 'chat' : 'agent';
    // Honour the requested reasoning effort only when the provider actually offers it (#330); an
    // unknown or unsupported level from the renderer falls back to the provider default.
    const effort: AiEffort | null =
      request.effort !== undefined && provider.supportedEfforts.includes(request.effort)
        ? request.effort
        : null;
    // Honour the requested remote-control mode only when the provider supports the feature (#331); an
    // unknown mode, or any request to a provider without support, falls back to `off`.
    const remoteControl: AiRemoteControlMode =
      provider.supportsRemoteControl &&
      (request.remoteControl === 'mirror' || request.remoteControl === 'control')
        ? request.remoteControl
        : 'off';
    const agentShell: string | null = sanitizeAgentShell(request.agentShell);
    const claudeExecutable: ClaudeExecutableChoice = sanitizeClaudeExecutable(
      request.claudeExecutable,
    );
    const codexExecutable: CodexExecutableChoice = sanitizeCodexExecutable(request.codexExecutable);
    const contextPaths: readonly AgentContextRef[] = this.sanitizeContextPaths(
      request.contextPaths,
    );
    // Images only reach providers that declared image support; the composer rejects them earlier,
    // this is the backstop for an untrusted request.
    const images: readonly AiImageRef[] = provider.supportsImages
      ? this.sanitizeImages(request.images)
      : [];
    const surface: AgentSurface = request.surface ?? 'editor';
    const language: string | null = sanitizeLanguage(request.language);
    // The user's layers (#300, #301). The prompt text was resolved by the renderer, which owns the
    // profiles; the skills are resolved here, because the library is on disk and main owns it.
    const systemPromptExtra: string = sanitizePromptExtra(request.systemPromptExtra);
    // Registered before the first wait, so a Stop arriving during it has something to reach.
    const controller: AbortController = new AbortController();
    this.runs.set(request.requestId, controller);
    const skills: readonly OfferedSkill[] = await this.skills.offer(surface, language);
    // The persona's memories in the run's scope (#1515). A failure costs the run its persona, never
    // the run.
    const persona: PersonaAccess | null =
      this.persona === null
        ? null
        : await bindPersona(
            this.persona,
            surface,
            language,
            (): void => announcePersonaChange(),
            this.personaQuestions(),
            request.agentSessionId ?? request.requestId,
          );
    if (skills.length > 0) {
      logger.debug(
        'AiManager.run',
        `Run ${request.requestId}: ${skills.length} skill(s) in scope for ${surface}/${language ?? '-'}`,
      );
    }
    // The hosted repository the run works in (#852), found from the workspace's remotes. A failure
    // here costs the run its hosting tools, never the run.
    const runHosting: RunHosting | null =
      this.hosting === null
        ? null
        : await this.hosting.resolve(request.workspaceRoot ?? null).catch((error: unknown) => {
            logger.warn('AiManager.run', "Could not find the run's hosted repository", error);
            return null;
          });
    logger.debug(
      'AiManager.run',
      `Run ${request.requestId}: model ${model}, mode ${mode}, posture ${permissionPosture}, surface ${request.surface ?? 'editor'}`,
    );
    if (controller.signal.aborted) {
      logger.debug('AiManager.run', `Run ${request.requestId} was stopped before it started`);
      this.finish(request.requestId, 'aborted', '');
      return;
    }
    // Arm the wall-clock budget when one is set; expiry aborts through the ordinary abort path and
    // finish() turns the stop into a structured timeout error.
    const runTimeoutMs: number =
      typeof request.runTimeoutMs === 'number' && Number.isFinite(request.runTimeoutMs)
        ? Math.min(Math.max(Math.floor(request.runTimeoutMs), 0), MAX_RUN_TIMEOUT_MS)
        : 0;
    if (runTimeoutMs > 0) {
      logger.debug(
        'AiManager.run',
        `Arming wall-clock budget of ${runTimeoutMs}ms for run ${request.requestId}`,
      );
      this.startClock(request.requestId, runTimeoutMs, controller);
    }
    const context: AgentRunContext = {
      requestId: request.requestId,
      prompt: request.prompt,
      workspaceRoot: request.workspaceRoot,
      workspaceTrusted,
      model,
      agentSessionId: request.agentSessionId ?? null,
      effort,
      remoteControl,
      permissionPosture,
      toolPolicies,
      allowedWritePaths,
      deniedWritePaths,
      allowedNetworkLocations,
      trustedNetworkLocations,
      deniedNetworkLocations,
      excludedCommands,
      tokenCap,
      maxSteps,
      requireSandbox,
      autoAllowSandboxedShell,
      agentShell,
      claudeExecutable,
      codexExecutable,
      owningTabId: request.owningTabId ?? null,
      surface,
      mode,
      language,
      systemPromptExtra,
      skills,
      persona,
      blockedCommands:
        request.blockHostCommandLine === true && runHosting !== null
          ? runHosting.commandLineTools
          : [],
      hosting:
        runHosting === null || this.hosting === null
          ? null
          : bindAgentHosting(this.hosting, runHosting, {
              permissionPosture,
              toolPolicies,
              ask: (tool: string, summary: string): Promise<boolean> =>
                this.requestPermission(
                  request.requestId,
                  controller.signal,
                  request.workspaceRoot,
                  tool,
                  summary,
                ),
              audit: (tool: string, detail: string, source: AuditGrantSource): void =>
                this.recordAudit(tool, detail, request.workspaceRoot, source),
            }),
      contextPaths,
      images,
      resumeSessionId:
        typeof request.resumeSessionId === 'string' && request.resumeSessionId.length > 0
          ? request.resumeSessionId
          : null,
      resumeSessionAt:
        typeof request.resumeSessionAt === 'string' && request.resumeSessionAt.length > 0
          ? request.resumeSessionAt
          : null,
      forkSession: request.forkSession === true,
      auth: this.authForConnection(connection.id),
      signal: controller.signal,
      bridge: {
        // ⛔ The scope is stamped HERE, from the run's request, so every provider — the AI-SDK path and
        // a harness plugin alike — reaches the renderer as the run it is. Tool input cannot override
        // it; it is what keeps a workspace's agent inside its own workspace.
        request: (capability: string, input: unknown, timeoutMs?: number): Promise<unknown> =>
          this.bridge.request(capability, input, timeoutMs, {
            owningTabId: request.owningTabId ?? null,
            surface,
            workspaceRoot: request.workspaceRoot ?? null,
          }),
      },
      requestPermission: (
        name: string,
        detail: string,
        cancel?: AbortSignal,
        change?: AiProposedChange,
      ): Promise<boolean> =>
        this.requestPermission(
          request.requestId,
          controller.signal,
          request.workspaceRoot,
          name,
          detail,
          cancel,
          change,
        ),
      recordAudit: (
        name: string,
        detail: string,
        source: AuditGrantSource,
        sandboxed?: boolean,
        toolId?: string,
      ): void => {
        this.recordAudit(name, detail, request.workspaceRoot, source, sandboxed);
        if (sandboxed === false) {
          this.reportUnsandboxed(request.requestId, detail, source, toolId);
        }
      },
      requestInput: (
        question: string,
        choices: readonly AiInputChoice[],
        cancel?: AbortSignal,
        selection?: AiInputSelection,
      ): Promise<string | null> =>
        this.requestInput(
          request.requestId,
          controller.signal,
          question,
          choices,
          cancel,
          selection,
        ),
      requestEditDecision: (
        name: string,
        detail: string,
        hasDiff: boolean,
      ): Promise<EditDecisionOutcome> =>
        this.requestEditDecision(request.requestId, controller.signal, name, detail, hasDiff),
      emit: (event: AiEvent): void => this.emit(event),
      setSteerHandler: (handler: ((text: string) => boolean) | null): void => {
        if (handler === null) {
          this.steers.delete(request.requestId);
        } else {
          this.steers.set(request.requestId, handler);
        }
      },
    };
    this.emit({
      requestId: request.requestId,
      kind: 'status',
      state: 'started',
      detail: provider.label,
    });
    // Route the turn into a held-open live session when one applies (#327); otherwise run it transiently
    // through the provider as today. `finish` is per-turn cleanup either way and never closes the session.
    logger.info('AiManager', `Running agent turn ${request.requestId} (${provider.label})`);
    const turn: Promise<void> =
      this.dispatchLive(request, context, provider) ?? provider.run(context);
    void turn
      .then((): void =>
        this.finish(request.requestId, controller.signal.aborted ? 'aborted' : 'completed', ''),
      )
      .catch((error: unknown): void => {
        logger.error('AiManager', `Agent turn ${request.requestId} failed`, error);
        this.finish(
          request.requestId,
          'error',
          error instanceof Error ? error.message : String(error),
        );
      });
  }

  /**
   * Routes a turn into a held-open live session when the live path applies (#327), returning the turn's
   * promise; returns null to fall back to the transient per-turn run. The live path applies only for a
   * live-harness provider that can open a session, with the kill switch on and a routing key present.
   * Routing: a compatible live entry continues (its `resumeSessionId` is ignored — context is in-process);
   * an incompatible entry is closed and reopened; otherwise a new session is opened and registered. A
   * fresh conversation starts a clean session; a restored / rewound / post-restart turn carries a
   * `resumeSessionId`, which the provider turns into the SDK `resume` at open, so the reopened session
   * cold-starts back onto its persisted context (#328).
   * @param request The run request.
   * @param context The assembled run context.
   * @param provider The resolved provider.
   * @returns Returns the turn promise, or null to run transiently.
   */
  private dispatchLive(
    request: AiRunRequest,
    context: AgentRunContext,
    provider: AgentProvider,
  ): Promise<void> | null {
    const key: string | undefined = request.agentSessionId;
    if (
      !LIVE_SESSIONS_ENABLED ||
      provider.sessionModel !== 'live-harness' ||
      provider.openSession === undefined ||
      key === undefined ||
      key.length === 0
    ) {
      return null;
    }
    this.liveSessionCap = this.liveSessionCapFor(request);
    const existing: LiveSessionEntry | undefined = this.liveSessions.get(key);
    if (existing !== undefined) {
      // Continue the held-open session only when it is still alive AND compatible. A session whose
      // harness ended underneath it between turns (its pump exited with no in-flight turn to carry the
      // failure) stays registered but can no longer take a turn — reusing it would leave the run stuck
      // "Working" forever. Treat a dead session like an incompatible one: drop it and reopen, which
      // cold-starts back onto its persisted context via the turn's `resumeSessionId`.
      if (existing.session.alive && this.isCompatibleTurn(existing, request, context)) {
        logger.debug('AiManager.dispatchLive', `Continuing live session ${key}`);
        existing.lifetimeMs = this.reapLifetimeMs(request);
        return this.runLiveTurn(key, existing, context);
      }
      logger.debug(
        'AiManager.dispatchLive',
        `Dropping ${existing.session.alive ? 'incompatible' : 'dead'} live session ${key} to reopen`,
      );
      this.dropSession(key, existing, 'reopened');
    }
    // No compatible live session, so open one. The opening context carries any `resumeSessionId` (a
    // restored / rewound / post-restart turn), which the provider turns into the SDK `resume` at open —
    // so a reopened conversation cold-starts back onto its persisted session and keeps its model context
    // (#328). A fresh conversation has no resume id and starts clean. Either way the session is
    // registered and held open for subsequent turns.
    logger.info(
      'AiManager.dispatchLive',
      `Opening live session ${key} (${provider.label}${context.resumeSessionId !== null ? ', resuming' : ''})`,
    );
    const session: AgentSession = provider.openSession(context);
    const entry: LiveSessionEntry = {
      session,
      providerId: request.providerId,
      surface: context.surface,
      workspaceRoot: context.workspaceRoot,
      mode: context.mode,
      agentShell: context.agentShell,
      lifetimeMs: this.reapLifetimeMs(request),
      reapTimer: null,
      lastActivity: Date.now(),
      lastRequestId: context.requestId,
      activeTurns: 0,
      retiring: false,
      liveTasks: new Set<string>(),
    };
    this.liveSessions.set(key, entry);
    // A session that ends on its own — harness crashed between turns, panic stop escalated — leaves
    // the registry the same way as one this manager ended, so the renderer hears about it either way.
    session.onEnded?.((reason: string): void => {
      if (this.liveSessions.get(key) === entry) {
        logger.info('AiManager.dispatchLive', `Live session ${key} ended on its own: ${reason}`);
        this.endSession(key, entry, reason);
      }
    });
    // Memory-pressure valve: keep at most the cap open, reaping the least-recently-used.
    this.reapOverflow(key);
    return this.runLiveTurn(key, entry, context);
  }

  /**
   * Runs a turn in a live session, managing its idle-reap timer: the timer is cleared while the turn
   * runs (an active session is never reaped) and re-armed when the turn settles (the session is idle
   * again). A turn that fails is evicted by {@link trackLiveTurn}, so the re-arm is skipped for it.
   * @param key The conversation's live-session key.
   * @param entry The live session entry.
   * @param context The turn's context.
   * @returns Returns the turn promise.
   */
  private runLiveTurn(
    key: string,
    entry: LiveSessionEntry,
    context: AgentRunContext,
  ): Promise<void> {
    this.clearReap(entry);
    entry.lastActivity = Date.now();
    entry.lastRequestId = context.requestId;
    entry.activeTurns += 1;
    return this.trackLiveTurn(key, entry.session, this.startTurn(entry.session, context)).finally(
      (): void => {
        entry.activeTurns -= 1;
        const current: LiveSessionEntry | undefined = this.liveSessions.get(key);
        // Its harness was updated or removed during the turn: the turn was let finish, and now the
        // session ends, so the next turn resumes on whatever is installed now (#881).
        if (current === entry && entry.retiring && entry.activeTurns === 0) {
          logger.info(
            'AiManager',
            `Ending live session ${key} now its turn is over: harness changed`,
          );
          this.endSession(key, entry, 'retired');
          return;
        }
        // Idle again: re-arm the reap for whichever entry is still registered (a failed turn was evicted).
        if (current !== undefined) {
          current.lastActivity = Date.now();
          this.armReap(key, current);
        }
      },
    );
  }

  /**
   * Starts a turn in a session, so one that throws rather than rejects is carried the same way: the
   * caller has already counted the turn, and only a settling promise uncounts it.
   * @param session The session.
   * @param context The turn's context.
   * @returns Returns the turn promise.
   */
  private async startTurn(session: AgentSession, context: AgentRunContext): Promise<void> {
    await session.turn(context);
  }

  /**
   * Reads the live-session cap a run request carries (Maximum Live Agent Sessions): 0 for no limit, a
   * whole number up to {@link MAX_LIVE_SESSIONS_CEILING}, or the current cap when the request names none.
   * @param request The run request.
   * @returns Returns the cap, or 0 for no limit.
   */
  private liveSessionCapFor(request: AiRunRequest): number {
    const value: number | undefined = request.maxLiveSessions;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return this.liveSessionCap;
    }
    return Math.min(Math.floor(value), MAX_LIVE_SESSIONS_CEILING);
  }

  /**
   * Clamps a run request's session-lifetime to a bounded, non-negative millisecond budget (0 means
   * never reap on idle).
   * @param request The run request.
   * @returns Returns the idle-reap lifetime in milliseconds, or 0 for indefinite.
   */
  private reapLifetimeMs(request: AiRunRequest): number {
    const value: number | undefined = request.agentSessionLifetimeMs;
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.min(Math.floor(value), MAX_SESSION_LIFETIME_MS)
      : 0;
  }

  /**
   * Arms (or re-arms) a session's idle-reap timer for its remaining lifetime; a no-op when the lifetime
   * is indefinite. On expiry the session is closed and dropped — its next turn reopens it transparently
   * via cold-start resume.
   * @param key The conversation's live-session key.
   * @param entry The live session entry.
   */
  private armReap(key: string, entry: LiveSessionEntry): void {
    this.clearReap(entry);
    if (entry.lifetimeMs <= 0) {
      return;
    }
    entry.reapTimer = setTimeout((): void => {
      entry.reapTimer = null;
      // Reap only if still the registered session (a turn or close may have replaced it meanwhile).
      if (this.liveSessions.get(key) !== entry) {
        return;
      }
      // Quiet is not idle (see liveSessionBusyReason): look again a lifetime later.
      const busy: string | null = this.busyReason(entry);
      if (busy !== null) {
        logger.debug('AiManager.armReap', `Not reaping live session ${key}: ${busy}`);
        this.armReap(key, entry);
        return;
      }
      logger.info('AiManager.armReap', `Idle-reaping live session ${key}`);
      this.endSession(key, entry, 'idle');
    }, entry.lifetimeMs);
  }

  /**
   * Says why a live session is not idle even though no Studio turn is running in it, or null when it
   * genuinely is idle.
   * @param entry The live session entry.
   * @returns Returns the reason the session is busy, or null.
   */
  private busyReason(entry: LiveSessionEntry): string | null {
    return liveSessionBusyReason({
      activeTurns: entry.activeTurns,
      liveTasks: entry.liveTasks,
      promptOpen: this.openPrompts.has(entry.lastRequestId),
    });
  }

  /**
   * Keeps a live session's bookkeeping current from the events it emits: the background tasks it is
   * running, and when it was last active. Activity re-arms an armed idle-reap timer, because a session
   * can be working with no Studio turn in flight — the turn the harness starts on its own to report a
   * settled task back, which arrives under the session's last run id.
   * @param event The event about to be sent.
   */
  private noteSessionActivity(event: AiEvent): void {
    if (event.kind === 'session-ended') {
      return;
    }
    const found: readonly [string, LiveSessionEntry] | null = this.sessionOf(event);
    if (found === null) {
      return;
    }
    const [key, entry] = found;
    trackTaskEvent(entry.liveTasks, event);
    entry.lastActivity = Date.now();
    if (entry.reapTimer !== null) {
      this.armReap(key, entry);
    }
  }

  /**
   * Finds the live session an event came from: by its agent session id when it carries one (the
   * session-level events), otherwise by the run id, which a between-turn event shares with the
   * session's last run.
   * @param event The event.
   * @returns Returns the session's key and entry, or null when no live session emitted it.
   */
  private sessionOf(event: AiEvent): readonly [string, LiveSessionEntry] | null {
    const agentSessionId: unknown = (event as { agentSessionId?: unknown }).agentSessionId;
    if (typeof agentSessionId === 'string') {
      const entry: LiveSessionEntry | undefined = this.liveSessions.get(agentSessionId);
      return entry === undefined ? null : [agentSessionId, entry];
    }
    for (const [key, entry] of this.liveSessions) {
      if (entry.lastRequestId === event.requestId) {
        return [key, entry];
      }
    }
    return null;
  }

  /**
   * Clears a session's armed idle-reap timer, if any.
   * @param entry The live session entry.
   */
  private clearReap(entry: LiveSessionEntry): void {
    if (entry.reapTimer !== null) {
      clearTimeout(entry.reapTimer);
      entry.reapTimer = null;
    }
  }

  /**
   * Reaps the least-recently-used live sessions until at most {@link liveSessionCap} remain — the
   * memory-pressure safety valve (#328), applied even under an indefinite lifetime; a cap of 0 (no
   * limit) reaps nothing. The just-opened session (identified by key) is never the victim.
   * @param keepKey The key of the session that must stay open (the one just opened).
   */
  private reapOverflow(keepKey: string): void {
    while (this.liveSessionCap > 0 && this.liveSessions.size > this.liveSessionCap) {
      let oldestKey: string | null = null;
      let oldest: LiveSessionEntry | null = null;
      for (const [entryKey, entry] of this.liveSessions) {
        if (entryKey === keepKey) {
          continue;
        }
        // An idle session is always the victim before a busy one; between two of a kind, the older.
        const busy: boolean = this.busyReason(entry) !== null;
        const oldestBusy: boolean = oldest !== null && this.busyReason(oldest) !== null;
        if (
          oldest === null ||
          (oldestBusy && !busy) ||
          (oldestBusy === busy && entry.lastActivity < oldest.lastActivity)
        ) {
          oldestKey = entryKey;
          oldest = entry;
        }
      }
      if (oldestKey === null || oldest === null) {
        return;
      }
      logger.debug(
        'AiManager.reapOverflow',
        `Live session cap (${this.liveSessionCap}) exceeded; reaping least-recently-used session ${oldestKey}`,
      );
      this.dropSession(oldestKey, oldest, 'evicted');
    }
  }

  /**
   * Closes a live session, clears its reap timer, and removes it from the registry.
   * @param key The conversation's live-session key.
   * @param entry The live session entry.
   */
  private dropSession(key: string, entry: LiveSessionEntry, reason: string = 'closed'): void {
    this.endSession(key, entry, reason);
  }

  /**
   * Ends a live session however it is leaving — reaped, evicted, closed, dropped to reopen — and tells
   * the renderer so, under the conversation's id.
   *
   * 🔑 The renderer holds state on the session's behalf that only the session can settle: the
   * background tasks it was running. Every path that closed a session used to do so silently, and a
   * task the session died under stayed listed as running forever, with a Stop that could reach nothing.
   * One exit, one event, so no future path can forget to say the session is gone.
   * @param key The conversation's live-session key (its agent session id).
   * @param entry The live session entry.
   * @param reason Why it ended, for the log and the renderer's note.
   */
  private endSession(key: string, entry: LiveSessionEntry, reason: string): void {
    this.clearReap(entry);
    if (this.liveSessions.get(key) === entry) {
      this.liveSessions.delete(key);
    }
    this.closeQuietly(entry.session);
    this.emit({
      requestId: entry.lastRequestId,
      kind: 'session-ended',
      agentSessionId: key,
      reason,
    });
  }

  /**
   * Closes a session nothing is left waiting on, so a harness failing to close is a line in the log and
   * not an unhandled rejection: the session is already gone from Studio's point of view.
   * @param session The session.
   */
  private closeQuietly(session: AgentSession): void {
    void session.close().catch((error: unknown): void => {
      logger.warn('AiManager', 'A live session failed to close', error);
    });
  }

  /**
   * Wraps a live-session turn so a rejection evicts the session: a turn only rejects when its held-open
   * stream failed (the session is then dead), so drop it from the registry and close it, and the next
   * turn for that conversation opens a fresh session. A normal Stop resolves the turn (the session
   * survives), so this passes through untouched. The rejection is re-thrown so the run still lands as an
   * error.
   * @param key The conversation's live-session key.
   * @param session The session the turn ran in.
   * @param turn The turn promise.
   * @returns Returns the turn promise, evicting the session on failure.
   */
  private trackLiveTurn(key: string, session: AgentSession, turn: Promise<void>): Promise<void> {
    return turn.catch((error: unknown): never => {
      logger.warn('AiManager', 'Live session turn failed; evicting session', error);
      const entry: LiveSessionEntry | undefined = this.liveSessions.get(key);
      if (entry?.session === session) {
        this.endSession(key, entry, 'evicted');
      } else {
        this.closeQuietly(session);
      }
      throw error;
    });
  }

  /**
   * Reports whether a turn can continue an existing live session: the session's options are bound at
   * open, so the frozen fields must match. A mismatch means the session must be reopened.
   * @param entry The live session entry.
   * @param request The run request.
   * @param context The assembled run context.
   * @returns Returns true when the turn is compatible with the open session.
   */
  private isCompatibleTurn(
    entry: LiveSessionEntry,
    request: AiRunRequest,
    context: AgentRunContext,
  ): boolean {
    return (
      entry.providerId === request.providerId &&
      entry.surface === context.surface &&
      entry.workspaceRoot === context.workspaceRoot &&
      entry.mode === context.mode &&
      entry.agentShell === context.agentShell
    );
  }

  /**
   * Closes an agent's held-open live session and drops it from the registry; a no-op when none is open.
   * Called on New chat / tab close from the renderer.
   * @param agentSessionId The agent conversation whose session to close.
   */
  private stopTask(agentSessionId: string, taskId: string): void {
    const entry: LiveSessionEntry | undefined = this.liveSessions.get(agentSessionId);
    // No session, or a provider with no task model: nothing to stop, and nothing to report — the task
    // either never existed here or has already settled through its own lifecycle events.
    if (entry?.session.stopTask === undefined) {
      logger.debug('AiManager.stopTask', `No live session able to stop task ${taskId}`);
      return;
    }
    logger.info('AiManager.stopTask', `Stopping task ${taskId} on session ${agentSessionId}`);
    entry.session.stopTask(taskId);
  }

  /**
   * Closes an agent's held-open live session and drops it from the registry; a no-op when none is open.
   * Called on New chat / tab close from the renderer.
   * @param agentSessionId The agent conversation whose session to close.
   */
  private closeSession(agentSessionId: string): void {
    const entry: LiveSessionEntry | undefined = this.liveSessions.get(agentSessionId);
    if (entry !== undefined) {
      logger.info('AiManager.closeSession', `Closing live session ${agentSessionId}`);
      this.dropSession(agentSessionId, entry);
    }
  }

  /**
   * Panic-stops an agent's held-open live session. The per-run abort cannot reach a turn no run is
   * awaiting (a task- or peer-driven adopted turn — its launching run has already finished, so there
   * is no controller registered under its request id), which left Stop dead exactly when a background
   * task hung. The session's own graduated stop covers those: tasks stopped, turn interrupted, and
   * the session closed outright if the harness does not respond. A provider without the graduated
   * path gets the outright close, which kills its subprocess and settles everything; either way the
   * conversation's next turn reopens and resumes. No-op when no session is open.
   * @param agentSessionId The agent conversation whose session to stop.
   */
  private stopAgent(agentSessionId: string): void {
    const entry: LiveSessionEntry | undefined = this.liveSessions.get(agentSessionId);
    if (entry === undefined) {
      logger.debug('AiManager.stopAgent', `No live session to panic-stop for ${agentSessionId}`);
      return;
    }
    logger.warn('AiManager.stopAgent', `Panic stop for session ${agentSessionId}`);
    if (entry.session.panicStop !== undefined) {
      entry.session.panicStop();
    } else {
      this.dropSession(agentSessionId, entry);
    }
  }

  /**
   * Re-aims a held-open live session's Remote Control exposure (#331) in place, so a toggle (or a
   * posture change) lands immediately — even mid-run — instead of waiting for a session reopen that a
   * held-open harness never performs. A no-op when no session is open (the next turn's open applies
   * the requested mode instead) or the session's provider does not implement the feature.
   * @param agentSessionId The agent conversation whose session to re-aim.
   * @param mode The remote-control mode the session should now be exposed at.
   */
  private setSessionRemoteControl(agentSessionId: string, mode: AiRemoteControlMode): void {
    const entry: LiveSessionEntry | undefined = this.liveSessions.get(agentSessionId);
    if (entry?.session.setRemoteControl === undefined) {
      logger.debug(
        'AiManager.setSessionRemoteControl',
        `No live session able to re-aim remote control for ${agentSessionId}`,
      );
      return;
    }
    logger.info(
      'AiManager.setSessionRemoteControl',
      `Re-aiming remote control to '${mode}' on session ${agentSessionId}`,
    );
    entry.session.setRemoteControl(mode);
  }

  /**
   * Ends a run: drops its controller and emits a terminal status event.
   * @param requestId The run's identifier.
   * @param state The terminal state.
   * @param detail A short description.
   */
  private finish(requestId: string, state: AiRunState, detail: string): void {
    logger.trace('AiManager.finish', `Run ${requestId} finished with state ${state}`);
    this.runs.delete(requestId);
    this.steers.delete(requestId);
    const clock: RunClock | undefined = this.clocks.get(requestId);
    this.dropClock(requestId);
    // An expired budget aborted the run; land it as a structured timeout error so the renderer's
    // error card (with its retry) explains what happened.
    if (this.timedOut.delete(requestId)) {
      const minutes: number = clock === undefined ? 0 : Math.round(clock.limitMs / 60_000);
      this.emit({
        requestId,
        kind: 'status',
        state: 'error',
        detail: `The run exceeded its ${minutes === 1 ? '1-minute' : `${minutes}-minute`} time limit and was stopped.`,
      });
      return;
    }
    this.emit({ requestId, kind: 'status', state, detail });
  }

  /**
   * Arms a run's wall-clock budget; expiry marks the run timed out and aborts it.
   * @param requestId The run's identifier.
   * @param limitMs The budget in milliseconds.
   * @param controller The run's abort controller.
   */
  private startClock(requestId: string, limitMs: number, controller: AbortController): void {
    const clock: RunClock = {
      limitMs,
      remainingMs: limitMs,
      armedAt: 0,
      timer: null,
      pauseDepth: 0,
    };
    this.clocks.set(requestId, clock);
    this.armClock(requestId, clock, controller);
  }

  /**
   * Arms (or re-arms) a clock's timer for its remaining budget.
   * @param requestId The run's identifier.
   * @param clock The clock to arm.
   * @param controller The run's abort controller.
   */
  private armClock(requestId: string, clock: RunClock, controller: AbortController): void {
    clock.armedAt = Date.now();
    clock.timer = setTimeout((): void => {
      logger.warn('AiManager.armClock', `Run ${requestId} exceeded its time budget; aborting`);
      this.timedOut.add(requestId);
      controller.abort();
    }, clock.remainingMs);
  }

  /**
   * Pauses a run's clock while a user prompt is open (nested prompts stack; the clock resumes when
   * the last one settles). A run without a budget is unaffected.
   * @param requestId The run's identifier.
   */
  private pauseClock(requestId: string): void {
    this.openPrompts.set(requestId, (this.openPrompts.get(requestId) ?? 0) + 1);
    const clock: RunClock | undefined = this.clocks.get(requestId);
    if (clock === undefined) {
      return;
    }
    clock.pauseDepth += 1;
    if (clock.pauseDepth === 1 && clock.timer !== null) {
      clearTimeout(clock.timer);
      clock.timer = null;
      clock.remainingMs = Math.max(0, clock.remainingMs - (Date.now() - clock.armedAt));
      clock.armedAt = 0;
    }
  }

  /**
   * Resumes a run's clock once a user prompt settles (the last of any overlapping prompts re-arms
   * the timer for the remaining budget).
   * @param requestId The run's identifier.
   */
  private resumeClock(requestId: string): void {
    const open: number = (this.openPrompts.get(requestId) ?? 0) - 1;
    if (open > 0) {
      this.openPrompts.set(requestId, open);
    } else {
      this.openPrompts.delete(requestId);
    }
    const clock: RunClock | undefined = this.clocks.get(requestId);
    if (clock === undefined || clock.pauseDepth === 0) {
      return;
    }
    clock.pauseDepth -= 1;
    if (clock.pauseDepth === 0) {
      const controller: AbortController | undefined = this.runs.get(requestId);
      if (controller !== undefined) {
        this.armClock(requestId, clock, controller);
      }
    }
  }

  /**
   * Drops a run's clock, clearing any armed timer.
   * @param requestId The run's identifier.
   */
  private dropClock(requestId: string): void {
    const clock: RunClock | undefined = this.clocks.get(requestId);
    if (clock?.timer != null) {
      clearTimeout(clock.timer);
    }
    this.clocks.delete(requestId);
  }

  /**
   * Aborts an in-flight run.
   * @param requestId The run's identifier.
   */
  private abort(requestId: string): void {
    logger.trace('AiManager.abort', `Aborting run ${requestId}`);
    this.runs.get(requestId)?.abort();
  }

  /**
   * Holds the delta merged in the open flush window: the first event of its stream (whose identity
   * fields tag the merged send) and the concatenated delta text.
   */
  private pendingDelta: { readonly base: AiTextEvent | AiThinkingEvent; delta: string } | null =
    null;

  /**
   * Holds the open delta flush window's timer, or null when no window is open.
   */
  private deltaFlushTimer: NodeJS.Timeout | null = null;

  /**
   * Sends an event to the renderer, coalescing streamed deltas.
   *
   * The AI-SDK and Codex providers emit one event per model token; each used to be its own
   * `webContents.send` — a structured clone and a renderer wakeup per token, which the renderer
   * then buffered onto its own 33ms flush anyway. Delta events (text and thinking) now ride a
   * matching window in main: the first sends immediately (first-token latency stays zero), the
   * flood behind it merges into one event per window, and any non-delta event flushes the merged
   * delta first so ordering is exactly what the provider emitted. The Claude harness streams too since
   * #1070; the whole message that follows its deltas carries only its uuid, as an empty delta.
   * @param event The event to send.
   */
  private emit(event: AiEvent): void {
    this.noteSessionActivity(event);
    if (event.kind === 'text' || event.kind === 'thinking') {
      this.emitDelta(event);
      return;
    }
    this.flushPendingDelta();
    this.send(event);
  }

  /**
   * Sends or merges one streamed delta (see {@link emit}).
   * @param event The delta event.
   */
  private emitDelta(event: AiTextEvent | AiThinkingEvent): void {
    if (this.deltaFlushTimer === null) {
      // Leading edge: send now, open the window.
      this.send(event);
      this.deltaFlushTimer = setTimeout((): void => {
        this.deltaFlushTimer = null;
        this.flushPendingDelta();
      }, DELTA_FLUSH_MS);
      return;
    }
    const pending: { readonly base: AiTextEvent | AiThinkingEvent; delta: string } | null =
      this.pendingDelta;
    // Deltas merge only within one stream: same run, same kind, same sub-agent lane, same message.
    if (
      pending !== null &&
      (pending.base.requestId !== event.requestId ||
        pending.base.kind !== event.kind ||
        pending.base.parentToolId !== event.parentToolId ||
        (pending.base.kind === 'text' &&
          event.kind === 'text' &&
          pending.base.messageUuid !== event.messageUuid))
    ) {
      this.flushPendingDelta();
    }
    if (this.pendingDelta === null) {
      this.pendingDelta = { base: event, delta: event.delta };
    } else {
      this.pendingDelta.delta += event.delta;
    }
  }

  /**
   * Sends whatever delta has merged in the open window, if any.
   */
  private flushPendingDelta(): void {
    const pending: { readonly base: AiTextEvent | AiThinkingEvent; delta: string } | null =
      this.pendingDelta;
    if (pending === null) {
      return;
    }
    this.pendingDelta = null;
    this.send({ ...pending.base, delta: pending.delta });
  }

  /**
   * Sends an event to the renderer.
   * @param event The event to send.
   */
  private send(event: AiEvent): void {
    this.windowGetter()?.webContents.send(AiChannel.Event, event);
  }

  /**
   * Asks the user to permit a gated action, first consulting the permission broker: a session grant
   * or a persisted workspace/always rule resolves immediately with no prompt. Otherwise a permission
   * event is emitted and the renderer's answer awaited. Resolves to false if the run aborts before
   * the user answers.
   * @param requestId The run the prompt belongs to.
   * @param signal The run's abort signal.
   * @param workspaceRoot The run's workspace root, or null for none.
   * @param name The display name of the action.
   * @param detail A one-line summary of the action.
   * @param cancel An optional signal that dismisses this prompt and resolves false when aborted — raised
   *   when a remote peer answers the same permission first, so Studio's still-visible prompt is cleared
   *   via a `permission-dismissed` event (distinct from a run abort, which tears the whole run down).
   * @param change The file change the action would make, carried to the prompt so it can be shown
   *   (#891).
   * @returns Returns true when the user grants permission (or a remembered rule already does).
   */
  private requestPermission(
    requestId: string,
    signal: AbortSignal,
    workspaceRoot: string | null,
    name: string,
    detail: string,
    cancel?: AbortSignal,
    change?: AiProposedChange,
  ): Promise<boolean> {
    // A network prompt names one host (#1161). The harness checks it too, but this is where the card
    // is drawn: anything that is not exactly a host, or is a host nobody may reach, is refused
    // without asking, so the user is never shown a request they cannot read or should never grant.
    if (name === NETWORK_PERMISSION) {
      const host: string | null = readRequestedHost(detail);
      if (host !== detail || isAlwaysDeniedHost(detail)) {
        logger.warn('AiManager.requestPermission', `Refused a network request for "${detail}"`);
        return Promise.resolve(false);
      }
    }
    // A command tool's rule names its exact command (#979); a session grant still covers the tool.
    const ruleKey: string | null = permissionRuleKey(name, detail);
    const sessionKey: string = permissionSessionKey(name, detail);
    if (
      this.sessionAllowed.has(sessionKey) ||
      (ruleKey !== null && this.rules.isAllowed(ruleKey, workspaceRoot))
    ) {
      logger.debug('AiManager.requestPermission', `Auto-granted "${name}" from a remembered rule`);
      return Promise.resolve(true);
    }
    logger.trace('AiManager.requestPermission', `Prompting user for "${name}"`);
    const permissionId: string = randomUUID();
    // The run is blocked on the user: its wall clock pauses until the prompt settles.
    this.pauseClock(requestId);
    return new Promise<boolean>((resolve: (granted: boolean) => void): void => {
      const settle: (granted: boolean) => void = (granted: boolean): void => {
        if (this.permissions.delete(permissionId)) {
          this.resumeClock(requestId);
          resolve(granted);
        }
      };
      this.permissions.set(permissionId, { settle, name, workspaceRoot, ruleKey, sessionKey });
      if (signal.aborted) {
        settle(false);
        return;
      }
      // A remote peer answered first: dismiss the still-open local prompt and clear its UI.
      if (cancel !== undefined) {
        if (cancel.aborted) {
          settle(false);
          return;
        }
        cancel.addEventListener(
          'abort',
          (): void => {
            if (this.permissions.has(permissionId)) {
              this.emit({ requestId, kind: 'permission-dismissed', permissionId });
            }
            settle(false);
          },
          { once: true },
        );
      }
      signal.addEventListener('abort', (): void => settle(false), { once: true });
      const prompt: (proposed?: AiProposedChange) => void = (proposed?: AiProposedChange): void =>
        this.emit({
          requestId,
          kind: 'permission',
          permissionId,
          name,
          detail,
          hasWorkspace: workspaceRoot !== null,
          remembers: permissionRuleScope(name, detail),
          ...(proposed === undefined ? {} : { change: proposed }),
        });
      if (change === undefined) {
        prompt();
        return;
      }
      void proposedOriginal(change.path, workspaceRoot).then((original: string | null): void => {
        // The prompt may have been answered from elsewhere or aborted while the file was read.
        if (this.permissions.has(permissionId)) {
          prompt({ ...change, original });
        }
      });
    });
  }

  /**
   * Records an executed mutating/exec action to the audit log (#308/#311), stamping the moment here so
   * the log stays a pure sink. Best-effort by construction (the log swallows its own IO errors).
   * @param name The tool's display name.
   * @param detail The one-line target summary.
   * @param workspaceRoot The run's workspace root, or null for none.
   * @param source The coarse reason the action was allowed.
   * @param sandboxed Whether a shell command ran inside the OS sandbox, when it was one.
   */
  private recordAudit(
    name: string,
    detail: string,
    workspaceRoot: string | null,
    source: AuditGrantSource,
    sandboxed?: boolean,
  ): void {
    logger.trace('AiManager.recordAudit', `Auditing executed action "${name}"`);
    this.auditLog ??= new AgentAuditLog(app.getPath('userData'));
    this.auditLog.record({
      at: new Date().toISOString(),
      tool: name,
      target: detail,
      workspaceRoot,
      source,
      ...(sandboxed === undefined ? {} : { sandboxed }),
    });
  }

  /**
   * Reports a command that ran outside the sandbox (#1160): a line in `studio.log` for whoever reads it
   * later, and the transcript's mark on the call, each saying why it was allowed.
   * @param requestId The run that ran it.
   * @param detail The command's summary.
   * @param source The coarse reason it was allowed.
   * @param toolId The tool use, when the harness says.
   */
  private reportUnsandboxed(
    requestId: string,
    detail: string,
    source: AuditGrantSource,
    toolId?: string,
  ): void {
    logger.info('AiManager', `Ran outside the sandbox (${source}): ${detail}`);
    if (toolId !== undefined) {
      this.emit({
        requestId,
        kind: 'tool-unsandboxed',
        toolId,
        reason: UNSANDBOXED_REASONS[source],
      });
    }
  }

  /**
   * Resolves the pending permission prompt matching a reply, recording a remembered grant with the
   * broker first. Only grants are remembered — a denial's remember scope is ignored.
   * @param reply The renderer's reply.
   */
  private resolvePermission(reply: AiPermissionReply): void {
    const pending: PendingPermission | undefined = this.permissions.get(reply.permissionId);
    if (pending === undefined) {
      return;
    }
    if (reply.granted && reply.remember !== undefined) {
      logger.debug(
        'AiManager.resolvePermission',
        `Remembering grant for "${pending.name}" (scope ${reply.remember})`,
      );
      if (
        reply.remember === 'session' ||
        // A host allowed always, everywhere, goes on the trusted hosts, which the renderer writes and
        // every later run carries (#1161); here it only needs to hold until that run starts.
        (reply.remember === 'always' && pending.name === NETWORK_PERMISSION)
      ) {
        this.sessionAllowed.add(pending.sessionKey);
      } else if (pending.ruleKey === null) {
        // The prompt only offered the session; a longer scope cannot name the whole command.
        logger.warn(
          'AiManager.resolvePermission',
          `Ignoring ${reply.remember} grant for "${pending.name}": only the session can remember it`,
        );
      } else {
        this.rules.remember(pending.ruleKey, reply.remember, pending.workspaceRoot);
      }
    }
    pending.settle(reply.granted);
  }

  /**
   * Revokes a remembered grant, with any session grant for its tool: a session grant covers the whole
   * tool, so leaving one behind would let the next use through with no prompt after the user had just
   * asked for one (#1164).
   * @param request The grant to revoke.
   * @returns Returns false when the revocation could not be saved.
   */
  private revokeGrant(request: AiRevokePermissionGrant): boolean {
    this.sessionAllowed.delete(permissionRuleTool(request.key));
    // A network host's session grant is held under the host itself (#1161).
    this.sessionAllowed.delete(request.key);
    return this.rules.revoke(request.key, request.workspaceRoot);
  }

  /**
   * Asks the user a question on the agent's behalf by emitting an input-request event and awaiting the
   * renderer's answer. Resolves to null if the user declines to answer or the run aborts first.
   * @param requestId The run the question belongs to.
   * @param signal The run's abort signal.
   * @param question The question the agent is asking.
   * @param choices The suggested answers, or empty for a free-form question.
   * @param cancel An optional signal that dismisses this question and resolves null when aborted —
   *   raised when a remote peer answers the same question first, so Studio's still-visible prompt is
   *   cleared via an `input-dismissed` event (distinct from a run abort, which tears the run down).
   * @param selection How many of the choices the user may pick; one when omitted.
   * @returns Returns the user's answer, or null when they declined.
   */
  private requestInput(
    requestId: string,
    signal: AbortSignal,
    question: string,
    choices: readonly AiInputChoice[],
    cancel?: AbortSignal,
    selection?: AiInputSelection,
  ): Promise<string | null> {
    const inputId: string = randomUUID();
    // The run is blocked on the user: its wall clock pauses until the question settles.
    this.pauseClock(requestId);
    return new Promise<string | null>((resolve: (answer: string | null) => void): void => {
      const settle: (answer: string | null) => void = (answer: string | null): void => {
        if (this.inputs.delete(inputId)) {
          this.resumeClock(requestId);
          resolve(answer);
        }
      };
      this.inputs.set(inputId, settle);
      if (signal.aborted) {
        settle(null);
        return;
      }
      // A remote peer answered first: dismiss the still-open local question and clear its UI.
      if (cancel !== undefined) {
        if (cancel.aborted) {
          settle(null);
          return;
        }
        cancel.addEventListener(
          'abort',
          (): void => {
            if (this.inputs.has(inputId)) {
              this.emit({ requestId, kind: 'input-dismissed', inputId });
            }
            settle(null);
          },
          { once: true },
        );
      }
      signal.addEventListener('abort', (): void => settle(null), { once: true });
      this.emit({
        requestId,
        kind: 'input-request',
        inputId,
        question,
        choices,
        ...(selection === undefined ? {} : { selection }),
      });
    });
  }

  /**
   * Resolves the pending input request matching a reply.
   * @param reply The renderer's reply.
   */
  private resolveInput(reply: AiInputReply): void {
    this.inputs.get(reply.inputId)?.(reply.answer);
  }

  /**
   * Asks the user to decide on a staged edit preview by emitting an edit-decision event and awaiting
   * the renderer's answer — or resolves `yes` immediately while edits are auto-accepted for the
   * session. Resolves `no` if the run aborts before the user answers.
   * @param requestId The run the decision belongs to.
   * @param signal The run's abort signal.
   * @param name The display name of the document being edited.
   * @param detail A one-line summary of the staged change.
   * @param hasDiff Whether the staged change is showing as a diff in the document well.
   * @returns Returns the decision.
   */
  private requestEditDecision(
    requestId: string,
    signal: AbortSignal,
    name: string,
    detail: string,
    hasDiff: boolean,
  ): Promise<EditDecisionOutcome> {
    if (this.autoAcceptEdits) {
      return Promise.resolve('yes');
    }
    const decisionId: string = randomUUID();
    // The run is blocked on the user: its wall clock pauses until the decision settles.
    this.pauseClock(requestId);
    return new Promise<EditDecisionOutcome>(
      (resolve: (choice: EditDecisionOutcome) => void): void => {
        const settle: (choice: EditDecisionOutcome) => void = (
          choice: EditDecisionOutcome,
        ): void => {
          if (this.editDecisions.delete(decisionId)) {
            this.resumeClock(requestId);
            resolve(choice);
          }
        };
        this.editDecisions.set(decisionId, settle);
        if (signal.aborted) {
          settle('no');
          return;
        }
        signal.addEventListener('abort', (): void => settle('no'), { once: true });
        this.emit({ requestId, kind: 'edit-decision', decisionId, name, detail, hasDiff });
      },
    );
  }

  /**
   * Resolves the pending edit decision matching a reply, recording the session auto-accept flag
   * when the user chose "yes, and automatically accept edits".
   * @param reply The renderer's reply.
   */
  private resolveEditDecision(reply: AiEditDecisionReply): void {
    // ⛔ Only an answer to a decision actually open counts: a stale or forged reply must not be able to
    // switch off every later edit prompt.
    const settle: ((choice: EditDecisionOutcome) => void) | undefined = this.editDecisions.get(
      reply.decisionId,
    );
    if (settle === undefined) {
      return;
    }
    if (reply.choice === 'yes-auto') {
      logger.debug(
        'AiManager.resolveEditDecision',
        'Auto-accepting edits for the rest of the session',
      );
      this.autoAcceptEdits = true;
    }
    settle(reply.choice === 'no' ? 'no' : 'yes');
  }

  /**
   * Narrows an untrusted IPC payload to a {@link AiEditDecisionReply}.
   * @param value The payload.
   * @returns Returns true when the payload has the required shape.
   */
  private isEditDecisionReply(value: unknown): value is AiEditDecisionReply {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const record: Record<string, unknown> = value as Record<string, unknown>;
    return (
      typeof record['decisionId'] === 'string' &&
      (record['choice'] === 'yes' || record['choice'] === 'yes-auto' || record['choice'] === 'no')
    );
  }

  /**
   * Narrows an untrusted IPC payload to a {@link AiInputReply}.
   * @param value The payload.
   * @returns Returns true when the payload has the required shape.
   */
  private isInputReply(value: unknown): value is AiInputReply {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const record: Record<string, unknown> = value as Record<string, unknown>;
    return (
      typeof record['inputId'] === 'string' &&
      (typeof record['answer'] === 'string' || record['answer'] === null)
    );
  }

  /**
   * Narrows an untrusted IPC payload to a {@link AiSteerRequest}.
   * @param value The payload.
   * @returns Returns true when the payload has the required shape.
   */
  private isSteerRequest(value: unknown): value is AiSteerRequest {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const record: Record<string, unknown> = value as Record<string, unknown>;
    return (
      typeof record['requestId'] === 'string' &&
      typeof record['text'] === 'string' &&
      record['text'].length > 0
    );
  }

  /**
   * Reads a run's workspace's own permissions (#1167). A failure to read them costs the run nothing the
   * workspace would widen, and nothing it would narrow is lost silently: it is logged.
   * @param root The run's workspace root, or null for none.
   * @param trusted Whether the user trusts the folder.
   * @returns Returns the workspace's levels and lists, empty for none.
   */
  private workspaceLayerFor(root: string | null, trusted: boolean): RunWorkspaceLayer {
    if (root === null) {
      return EMPTY_WORKSPACE_LAYER;
    }
    try {
      return {
        levels: this.workspacePermissions.layer(root, trusted).settings.levels,
        lists: this.workspacePermissions.runLists(root, trusted),
      };
    } catch (error: unknown) {
      logger.error('AiManager.run', "Could not read the workspace's own permissions", error);
      return EMPTY_WORKSPACE_LAYER;
    }
  }

  /**
   * Determines whether a root an exclusion request names is one Studio keeps exclusions for: an
   * absolute path that is an open workspace root or lies inside one, as a run's root must be.
   * @param root The untrusted root.
   * @returns Returns true when the request may proceed.
   */
  private isExclusionRoot(root: unknown): root is string {
    return typeof root === 'string' && root !== '' && checkRunRoot(root, this.openRoots).ok;
  }

  /**
   * Reads a property of an untrusted request.
   * @param value The request.
   * @param key The property.
   * @returns Returns its value, or undefined.
   */
  private field(value: unknown, key: string): unknown {
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined;
  }

  /**
   * Narrows an untrusted IPC payload to a {@link AiRevokePermissionGrant}.
   * @param value The payload.
   * @returns Returns true when it names a grant.
   */
  private isGrantRevocation(value: unknown): value is AiRevokePermissionGrant {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const record: Record<string, unknown> = value as Record<string, unknown>;
    return (
      typeof record['key'] === 'string' &&
      (record['workspaceRoot'] === null || typeof record['workspaceRoot'] === 'string')
    );
  }

  /**
   * Narrows an untrusted IPC payload to a {@link AiPermissionReply}.
   * @param value The payload.
   * @returns Returns true when the payload has the required shape.
   */
  private isPermissionReply(value: unknown): value is AiPermissionReply {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const record: Record<string, unknown> = value as Record<string, unknown>;
    return (
      typeof record['permissionId'] === 'string' &&
      typeof record['granted'] === 'boolean' &&
      (record['remember'] === undefined ||
        record['remember'] === 'session' ||
        record['remember'] === 'workspace' ||
        record['remember'] === 'always')
    );
  }

  /**
   * Narrows an untrusted IPC payload to a {@link AiRunRequest}.
   * @param value The payload.
   * @returns Returns true when the payload has the required shape.
   */
  private isRunRequest(value: unknown): value is AiRunRequest {
    if (value === null || typeof value !== 'object') {
      return false;
    }
    const record: Record<string, unknown> = value as Record<string, unknown>;
    return (
      typeof record['requestId'] === 'string' &&
      (record['agentSessionId'] === undefined || typeof record['agentSessionId'] === 'string') &&
      typeof record['providerId'] === 'string' &&
      typeof record['prompt'] === 'string' &&
      (typeof record['workspaceRoot'] === 'string' || record['workspaceRoot'] === null) &&
      (typeof record['owningTabId'] === 'string' ||
        record['owningTabId'] === null ||
        record['owningTabId'] === undefined) &&
      (record['surface'] === undefined || isAgentSurface(record['surface'])) &&
      (record['mode'] === 'agent' || record['mode'] === 'chat' || record['mode'] === undefined) &&
      (record['contextPaths'] === undefined || Array.isArray(record['contextPaths'])) &&
      (record['images'] === undefined || Array.isArray(record['images'])) &&
      (record['runTimeoutMs'] === undefined || typeof record['runTimeoutMs'] === 'number') &&
      (record['agentSessionLifetimeMs'] === undefined ||
        typeof record['agentSessionLifetimeMs'] === 'number') &&
      (record['maxLiveSessions'] === undefined || typeof record['maxLiveSessions'] === 'number') &&
      (record['requireSandbox'] === undefined || typeof record['requireSandbox'] === 'boolean') &&
      (record['autoAllowSandboxedShell'] === undefined ||
        typeof record['autoAllowSandboxedShell'] === 'boolean') &&
      (record['effort'] === undefined || typeof record['effort'] === 'string') &&
      (record['remoteControl'] === undefined || typeof record['remoteControl'] === 'string')
    );
  }

  /**
   * Validates and normalises the attached images from an untrusted run request: only well-formed
   * base64 entries with an allowed media type survive, capped in count and per-image size.
   * @param value The untrusted `images` value.
   * @returns Returns the sanitised images (empty when none are valid).
   */
  private sanitizeImages(value: unknown): readonly AiImageRef[] {
    if (!Array.isArray(value)) {
      return [];
    }
    const allowedTypes: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    // The largest Size per Image choice (16 MB) as base64, which inflates by ~4/3, plus a little
    // slack; the composer enforces the chosen, usually smaller, cap already.
    const maxDataLength: number = 22_500_000;
    return (
      value
        .filter((entry: unknown): entry is AiImageRef => {
          if (entry === null || typeof entry !== 'object') {
            return false;
          }
          const record: Record<string, unknown> = entry as Record<string, unknown>;
          return (
            typeof record['mediaType'] === 'string' &&
            allowedTypes.includes(record['mediaType']) &&
            typeof record['data'] === 'string' &&
            record['data'].length > 0 &&
            record['data'].length <= maxDataLength &&
            /^[A-Za-z0-9+/=]+$/.test(record['data']) &&
            (record['name'] === undefined || typeof record['name'] === 'string')
          );
        })
        // The largest Images per Message choice; the composer enforces the chosen count already.
        .slice(0, 16)
    );
  }

  /**
   * Validates and normalises the attached context references from an untrusted run request, dropping
   * any entry that is not a well-formed `{ path, kind }` pair.
   * @param value The untrusted `contextPaths` value.
   * @returns Returns the sanitised references (empty when none are valid).
   */
  private sanitizeContextPaths(value: unknown): readonly AgentContextRef[] {
    if (!Array.isArray(value)) {
      return [];
    }
    // Selection content is inlined into the prompt, so its size is bounded here.
    const maxSelectionChars: number = 200_000;
    return value
      .filter((entry: unknown): entry is AgentContextRef => {
        if (entry === null || typeof entry !== 'object') {
          return false;
        }
        const record: Record<string, unknown> = entry as Record<string, unknown>;
        if (typeof record['path'] !== 'string' || record['path'].length === 0) {
          return false;
        }
        if (record['kind'] === 'file' || record['kind'] === 'folder') {
          return true;
        }
        return (
          record['kind'] === 'selection' &&
          typeof record['content'] === 'string' &&
          record['content'].length > 0 &&
          record['content'].length <= maxSelectionChars
        );
      })
      .map((ref: AgentContextRef): AgentContextRef =>
        // Content rides only on selections; strip any stray payload from path references.
        ref.kind === 'selection'
          ? {
              path: ref.path,
              kind: ref.kind,
              content: ref.content,
              ...(ref.origin === 'repository' ? { origin: ref.origin } : {}),
            }
          : { path: ref.path, kind: ref.kind },
      );
  }
}

/**
 * Builds how to run a harness's JavaScript entry point: through the Electron binary in Node mode, the
 * same way a Node-based decoder or language server is run, so a harness shipped as a bundle needs no
 * Node on the machine.
 * @param entryPoint The entry point to run.
 * @returns Returns the command and arguments.
 */
function harnessNodeRuntime(entryPoint: string): NodeRuntimeSpec {
  return {
    command: process.execPath,
    args: [entryPoint],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

/**
 * The provider a sign-in request reaches, and the settings it carries.
 */
interface SignInTarget {
  /**
   * Gets the provider that runs the connection.
   */
  readonly provider: AgentProvider;

  /**
   * Gets the settings for the exchange beyond the provider's own.
   */
  readonly settings: Readonly<Record<string, unknown>>;
}
