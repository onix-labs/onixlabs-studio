import { inject, Service } from '@angular/core';
import type { AiClient } from '@shared/api/ai-channels';
import type {
  AgentContextRef,
  AgentMode,
  AgentSurface,
  AiBridgeRequest,
  AiBridgeScope,
  AiConnection,
  AiEditDecision,
  AiEffort,
  AiEvent,
  AiImageRef,
  AiPermissionPosture,
  AiPermissionRemember,
  AiProviderId,
  AiProviderInfo,
  AiRemoteControlMode,
  AiToolPolicy,
  AiPermissionModel,
  ClaudeExecutableChoice,
  CodexExecutableChoice,
  AiSignInProgress,
  AiSignInRequest,
  AiSignInStatus,
} from '@shared/api/ai-types';
import { UNSCOPED_BRIDGE_REQUEST } from '@shared/api/ai-types';
import { Ai } from '@shared/angular/services/ai/ai';
import { Log } from '@shared/angular/services/log/log';

/**
 * A renderer-side in-app capability the agent can invoke through the bridge. Receives the request's
 * input and the run it comes from, and returns the result directly or as a promise (the runtime awaits
 * it either way).
 *
 * ⛔ Resolve "which workspace / which terminal / which document" from `scope`, never from what is
 * focused: the agent asking may be docked in a workspace the user is not looking at.
 */
export type AiCapability = (input: unknown, scope: AiBridgeScope) => unknown;

/**
 * The optional per-run settings for an agent turn. Omitted values fall back to safe defaults (no
 * workspace, provider-default model, ask-every-time posture, no token cap).
 */
export interface AiRunOptions {
  /**
   * Gets the stable identifier of the agent conversation this run belongs to (#327), so a live-harness
   * provider routes its turns into one held-open session. Omitted falls back to the transient path.
   */
  readonly agentSessionId?: string;

  /**
   * Gets the workspace the agent should act within, or null for none.
   */
  readonly workspaceRoot?: string | null;

  /**
   * Gets the identifier of the model to run with; the main process falls back to the provider's
   * default when empty or unknown.
   */
  readonly model?: string;

  /**
   * Gets how much the agent may do without asking the user first.
   */
  readonly permissionPosture?: AiPermissionPosture;

  /**
   * Gets the user's default allow/ask/deny decision per gateable tool, keyed by tool display name.
   * Omitted when the user has set no policies.
   */
  readonly toolPolicies?: Readonly<Record<string, AiToolPolicy>>;

  /**
   * Gets the posture and global levels the run's permissions were worked out from (#1167), so the main
   * process can work them out again with the workspace's permissions as it reads them, and hold the run
   * to the stricter of the two. Omitted by callers that set the policies directly.
   */
  readonly permissionModel?: AiPermissionModel;

  /**
   * Gets whether the agent is kept off the code host's command-line tool while a hosting plugin serves
   * its repository (#853). Omitted means not.
   */
  readonly blockHostCommandLine?: boolean;

  /**
   * Gets extra directories the agent may write to beyond the workspace root (absolute paths).
   */
  readonly allowedWritePaths?: readonly string[];

  /**
   * Gets paths the agent may never write to (absolute paths or bare path segments).
   */
  readonly deniedWritePaths?: readonly string[];

  /**
   * Gets the hosts the agent may reach; empty allows any.
   */
  readonly allowedNetworkLocations?: readonly string[];

  /**
   * Gets the development hosts the agent's shell reaches without asking, which only widen (#1161).
   */
  readonly developmentHosts?: readonly string[];

  /**
   * Gets the hosts the agent may never reach.
   */
  readonly deniedNetworkLocations?: readonly string[];

  /**
   * Gets the commands excluded from the sandbox in every workspace (#1163); main adds the workspace's.
   */
  readonly excludedCommands?: readonly string[];

  /**
   * Gets the per-request token budget, or 0 for the provider default (no cap).
   */
  readonly tokenCap?: number;

  /**
   * Gets the most steps the turn may take, or 0 for no limit.
   */
  readonly maxSteps?: number;

  /**
   * Gets a value indicating whether shell commands are refused where the machine has no OS sandbox
   * (Require OS Sandbox). Absent means on.
   */
  readonly requireSandbox?: boolean;

  /**
   * Gets a value indicating whether a shell command that runs inside the OS sandbox goes ahead without
   * asking (Auto-Allow Sandboxed Shell Commands). Absent means off.
   */
  readonly autoAllowSandboxedShell?: boolean;

  /**
   * Gets the absolute path of the shell whose login profile the agent's environment is sourced from,
   * or omitted/empty to inherit the process environment (hydrated from the default login shell at
   * startup).
   */
  readonly agentShell?: string;

  /**
   * Gets which Claude Code CLI the Claude agent spawns (bundled by default).
   */
  readonly claudeExecutable?: ClaudeExecutableChoice;

  /**
   * Gets which Codex binary the Codex agent starts (bundled by default).
   */
  readonly codexExecutable?: CodexExecutableChoice;

  /**
   * Gets the wall-clock budget the run is aborted after, in milliseconds, or 0/omitted for none.
   */
  readonly runTimeoutMs?: number;

  /**
   * Gets how long the agent's held-open live session may sit idle before idle-reap closes its process
   * (#328), in milliseconds, or 0/omitted to never reap on idle. A reaped session reopens transparently
   * on the next turn.
   */
  readonly agentSessionLifetimeMs?: number;

  /**
   * Gets the most live sessions kept open at once, or 0 for no limit.
   */
  readonly maxLiveSessions?: number;

  /**
   * Gets the reasoning-effort level to run at (#330), or omitted for the provider default. Applied only
   * by providers that offer it.
   */
  readonly effort?: AiEffort;

  /**
   * Gets how the session should be exposed via the provider's Remote Control feature (#331), or omitted
   * for `off`. Applied only by providers that support it.
   */
  readonly remoteControl?: AiRemoteControlMode;

  /**
   * Gets the identifier of the editor tab that owns this run, so the agent's in-app editor tools act
   * on that tab's editor. Omitted for runs with no owning editor (the standalone agent tab).
   */
  readonly owningTabId?: string;

  /**
   * Gets what this run acts on, which selects the tool set the providers expose. Defaults to `editor`
   * when omitted.
   */
  readonly surface?: AgentSurface;

  /**
   * Gets how much autonomy the agent runs with. Defaults to `agent` (full tools); `chat` runs
   * read-only.
   */
  readonly mode?: AgentMode;

  /**
   * Gets the language of the document owning the run, which scopes the user's standing prompts and
   * skills (#300, #301). Omitted when the run has no owning document.
   */
  readonly language?: string;

  /**
   * Gets the user's standing system-prompt text for the run, composed from the matching prompt
   * profiles (#300). Omitted when none applies.
   */
  readonly systemPromptExtra?: string;

  /**
   * Gets the files and folders attached to the run's context, referenced by path for the agent to read
   * with its own file tools. Omitted when nothing is attached.
   */
  readonly contextPaths?: readonly AgentContextRef[];

  /**
   * Gets the provider session to resume so the model keeps the conversation's prior context, or null/
   * omitted to start a fresh session (a conversation's first turn).
   */
  readonly resumeSessionId?: string | null;

  /**
   * Gets the provider message to resume up to (and including) when branching, so discarded turns
   * never reach the model. Used with {@link resumeSessionId} and {@link forkSession}.
   */
  readonly resumeSessionAt?: string;

  /**
   * Gets a value indicating whether the resumed session forks to a new session id rather than
   * continuing (branching keeps the original session untouched).
   */
  readonly forkSession?: boolean;

  /**
   * Gets the images attached to the turn, sent to the model alongside the prompt.
   */
  readonly images?: readonly AiImageRef[];
}

/**
 * Renderer-side runtime for the agent: the single place the streamed event subscription lives, the
 * run/abort surface consumers drive, and the registry that answers the main process's in-app
 * capability requests. Higher-level features (the chat transcript #110, in-app tools #142) build on
 * it. Outside Electron the bridge is absent and every operation degrades to a safe no-op.
 */
@Service()
export class AiRuntime {
  /**
   * Holds the agent client, or undefined when running outside Electron.
   */
  private readonly api: AiClient | undefined = inject(Ai).client;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the event subscribers.
   */
  private readonly listeners: Set<(event: AiEvent) => void> = new Set<(event: AiEvent) => void>();

  /**
   * Holds the registered in-app capability handlers, keyed by name. Each value is its own record —
   * the registration's identity — so a release can tell its own registration from a newer one of the
   * same name.
   */
  private readonly capabilities: Map<string, { readonly handler: AiCapability }> = new Map<
    string,
    { readonly handler: AiCapability }
  >();

  /**
   * Holds the counter that makes run identifiers unique within this session.
   */
  private requestCounter: number = 0;

  /**
   * Gets a value indicating whether a real agent bridge is available (i.e. running in Electron).
   */
  public readonly isAvailable: boolean = this.api !== undefined;

  /**
   * Initializes a new instance of the {@link AiRuntime} class, subscribing to streamed events and
   * in-app capability requests.
   */
  public constructor() {
    this.api?.onEvent((event: AiEvent): void => this.dispatch(event));
    this.api?.onBridgeRequest((request: AiBridgeRequest): void => {
      void this.handleBridgeRequest(request);
    });
  }

  /**
   * Rebuilds the main-process providers from the user's connections and lists them with their
   * availability.
   * @param connections The user's configured connections.
   * @returns Returns the providers (empty outside Electron).
   */
  public listProviders(connections: readonly AiConnection[]): Promise<readonly AiProviderInfo[]> {
    return this.api?.listProviders(connections) ?? Promise.resolve([]);
  }

  /**
   * Starts an agent turn. Events stream back through {@link onEvent}.
   * @param providerId The provider to run through.
   * @param prompt The user's prompt.
   * @param options The per-run settings (workspace, model, permission posture, token cap).
   * @returns Returns the run's identifier (used to correlate events and to abort).
   */
  public run(providerId: AiProviderId, prompt: string, options: AiRunOptions = {}): string {
    this.requestCounter += 1;
    const requestId: string = `run-${this.requestCounter}`;
    this.log.trace('AiRuntime', `Run dispatched to '${providerId}'`, requestId);
    void this.api?.run({
      requestId,
      agentSessionId: options.agentSessionId,
      providerId,
      model: options.model ?? '',
      prompt,
      workspaceRoot: options.workspaceRoot ?? null,
      permissionPosture: options.permissionPosture ?? 'prompt',
      toolPolicies: options.toolPolicies ?? {},
      ...(options.permissionModel === undefined
        ? {}
        : { permissionModel: options.permissionModel }),
      blockHostCommandLine: options.blockHostCommandLine === true,
      allowedWritePaths: options.allowedWritePaths ?? [],
      deniedWritePaths: options.deniedWritePaths ?? [],
      allowedNetworkLocations: options.allowedNetworkLocations ?? [],
      ...((options.developmentHosts ?? []).length === 0
        ? {}
        : { developmentHosts: options.developmentHosts }),
      deniedNetworkLocations: options.deniedNetworkLocations ?? [],
      ...((options.excludedCommands ?? []).length === 0
        ? {}
        : { excludedCommands: options.excludedCommands }),
      tokenCap: options.tokenCap ?? 0,
      ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
      ...(options.requireSandbox === undefined ? {} : { requireSandbox: options.requireSandbox }),
      ...(options.autoAllowSandboxedShell === undefined
        ? {}
        : { autoAllowSandboxedShell: options.autoAllowSandboxedShell }),
      agentShell: options.agentShell ?? '',
      ...(options.claudeExecutable === undefined
        ? {}
        : { claudeExecutable: options.claudeExecutable }),
      ...(options.codexExecutable === undefined
        ? {}
        : { codexExecutable: options.codexExecutable }),
      runTimeoutMs: options.runTimeoutMs ?? 0,
      agentSessionLifetimeMs: options.agentSessionLifetimeMs ?? 0,
      ...(options.maxLiveSessions === undefined
        ? {}
        : { maxLiveSessions: options.maxLiveSessions }),
      ...(options.effort === undefined ? {} : { effort: options.effort }),
      ...(options.remoteControl === undefined ? {} : { remoteControl: options.remoteControl }),
      owningTabId: options.owningTabId ?? null,
      surface: options.surface ?? 'editor',
      mode: options.mode ?? 'agent',
      ...(options.language === undefined ? {} : { language: options.language }),
      ...(options.systemPromptExtra === undefined || options.systemPromptExtra.length === 0
        ? {}
        : { systemPromptExtra: options.systemPromptExtra }),
      contextPaths: options.contextPaths ?? [],
      resumeSessionId: options.resumeSessionId ?? null,
      resumeSessionAt: options.resumeSessionAt ?? null,
      forkSession: options.forkSession ?? false,
      images: options.images ?? [],
    });
    return requestId;
  }

  /**
   * Aborts a running agent turn.
   * @param requestId The identifier of the run to abort.
   */
  public abort(requestId: string): void {
    this.log.trace('AiRuntime', 'Run aborted', requestId);
    void this.api?.abort(requestId);
  }

  /**
   * Stops a task an agent is running in the background. The provider settles it as `stopped`, which
   * arrives through the ordinary task-lifecycle events, so nothing here waits on a confirmation.
   * @param agentSessionId The conversation whose session owns the task.
   * @param taskId The provider's identifier for the task.
   */
  public stopTask(agentSessionId: string, taskId: string): void {
    this.log.debug('AiRuntime', `Stopping task ${taskId} on session ${agentSessionId}`);
    void this.api?.stopTask({ agentSessionId, taskId });
  }

  /**
   * Closes an agent's held-open live session (New chat / tab close); no-op when none is open.
   * @param agentSessionId The agent conversation whose session to close.
   */

  public closeSession(agentSessionId: string): void {
    this.log.trace('AiRuntime', 'Session close requested', agentSessionId);
    void this.api?.closeSession(agentSessionId);
  }

  /**
   * Re-aims an agent's held-open live session's Remote Control exposure (#331) in place — attaching,
   * detaching, or changing the mode of its claude.ai/code bridge without ending the session; no-op in
   * the main process when no session is open (the next turn's open applies the mode instead).
   * @param agentSessionId The agent conversation whose session to re-aim.
   * @param mode The remote-control mode the session should now be exposed at.
   */
  public setSessionRemoteControl(agentSessionId: string, mode: AiRemoteControlMode): void {
    this.log.trace('AiRuntime', 'Session remote control requested', agentSessionId, mode);
    void this.api?.setSessionRemoteControl(agentSessionId, mode);
  }

  /**
   * Panic-stops an agent's held-open live session: stops its background tasks, interrupts the
   * in-flight turn — including an adopted task- or peer-driven turn no run is awaiting, which
   * {@link abort} cannot reach — and escalates to closing the session if the harness does not
   * respond. No-op in the main process when no session is open.
   * @param agentSessionId The agent conversation whose session to stop.
   */
  public stopAgent(agentSessionId: string): void {
    this.log.info('AiRuntime', 'Agent panic stop requested', agentSessionId);
    void this.api?.stopAgent(agentSessionId);
  }

  /**
   * Injects a user message into an in-flight run (mid-run steering).
   * @param requestId The identifier of the run to steer.
   * @param text The user message to inject.
   * @returns Returns true when the run took the message; false when the run has ended, its provider
   * does not support steering, or outside Electron.
   */
  public steer(requestId: string, text: string): Promise<boolean> {
    return this.api?.steer({ requestId, text }) ?? Promise.resolve(false);
  }

  /**
   * Asks whether the user is signed in to a connection's provider, so a failed run can tell an expired
   * or absent sign-in apart from any other failure.
   * @param request The connection to ask about.
   * @returns Returns the status; unsupported outside Electron.
   */
  public async checkSignIn(request: AiSignInRequest): Promise<AiSignInStatus> {
    return (await this.api?.checkSignIn(request)) ?? { supported: false, signedIn: false };
  }

  /**
   * Starts signing in to a connection's provider; progress arrives via {@link onSignInProgress}. No-op
   * outside Electron.
   * @param request The connection to sign in to.
   */
  public startSignIn(request: AiSignInRequest): void {
    this.log.info('AiRuntime', 'Sign-in requested', request.connection.id);
    void this.api?.startSignIn(request);
  }

  /**
   * Cancels the sign-in in flight. No-op when none is running or outside Electron.
   */
  public cancelSignIn(): void {
    void this.api?.cancelSignIn();
  }

  /**
   * Signs the user out of a connection's provider. No-op outside Electron.
   * @param request The connection to sign out of.
   */
  public async signOut(request: AiSignInRequest): Promise<void> {
    this.log.info('AiRuntime', 'Sign-out requested', request.connection.id);
    await this.api?.signOut(request);
  }

  /**
   * Subscribes to the progress of a sign-in.
   * @param listener Receives each {@link AiSignInProgress}.
   * @returns Returns a function that removes the listener (a no-op outside Electron).
   */
  public onSignInProgress(listener: (progress: AiSignInProgress) => void): () => void {
    return this.api?.onSignInProgress(listener) ?? ((): void => undefined);
  }

  /**
   * Subscribes to streamed agent events.
   * @param listener Receives each {@link AiEvent}.
   * @returns Returns a function that removes the listener.
   */
  public onEvent(listener: (event: AiEvent) => void): () => void {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Answers a permission request raised during a run.
   * @param permissionId The identifier carried by the permission event.
   * @param granted Whether the user granted permission.
   * @param remember How long the broker remembers a grant, or undefined for this one use only.
   */
  public respondPermission(
    permissionId: string,
    granted: boolean,
    remember?: AiPermissionRemember,
  ): void {
    this.api?.respondPermission({ permissionId, granted, remember });
  }

  /**
   * Answers an input request (an agent question) raised during a run.
   * @param inputId The identifier carried by the input-request event.
   * @param answer The user's answer, or null when they declined to answer.
   */
  public respondInput(inputId: string, answer: string | null): void {
    this.api?.respondInput({ inputId, answer });
  }

  /**
   * Answers an edit-decision request (a staged edit preview) raised during a run.
   * @param decisionId The identifier carried by the edit-decision event.
   * @param choice The user's decision.
   */
  public respondEditDecision(decisionId: string, choice: AiEditDecision): void {
    this.api?.respondEditDecision({ decisionId, choice });
  }

  /**
   * Registers an in-app capability the agent can invoke through the bridge.
   * @param name The capability name.
   * @param handler The handler invoked with the request input.
   * @returns Returns a function that unregisters the capability — only this registration: once the
   * name has been registered again, releasing a stale registration leaves the newer one in place.
   */
  public registerCapability(name: string, handler: AiCapability): () => void {
    const registration: { readonly handler: AiCapability } = { handler };
    this.capabilities.set(name, registration);
    return (): void => {
      if (this.capabilities.get(name) === registration) {
        this.capabilities.delete(name);
      }
    };
  }

  /**
   * Fans a streamed event out to subscribers.
   * @param event The event.
   */
  private dispatch(event: AiEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /**
   * Runs the handler for an in-app capability request and replies with the result or error.
   * @param request The capability request.
   */
  private async handleBridgeRequest(request: AiBridgeRequest): Promise<void> {
    const handler: AiCapability | undefined = this.capabilities.get(request.capability)?.handler;
    if (handler === undefined) {
      this.log.warn('AiRuntime', `Unknown capability requested '${request.capability}'`);
      this.api?.respondBridge({
        requestId: request.requestId,
        ok: false,
        error: `Unknown capability: ${request.capability}`,
      });
      return;
    }
    try {
      const result: unknown = await handler(
        request.input,
        request.scope ?? UNSCOPED_BRIDGE_REQUEST,
      );
      this.api?.respondBridge({ requestId: request.requestId, ok: true, result });
    } catch (error: unknown) {
      this.log.error('AiRuntime', `Capability '${request.capability}' failed`, error);
      this.api?.respondBridge({
        requestId: request.requestId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
