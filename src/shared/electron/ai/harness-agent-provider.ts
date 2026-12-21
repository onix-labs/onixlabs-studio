import type { AuditGrantSource } from './agent-audit-log';
import type {
  AiProposedChange,
  AgentContextRef,
  AiEffort,
  AiEvent,
  AiImageRef,
  AiInputChoice,
  AiInputSelection,
  AiModelInfo,
  AiRemoteControlMode,
} from '@shared/api/ai-types';
import type {
  HarnessAnswer,
  HarnessAuthAction,
  HarnessAuthState,
  HarnessCapabilities,
  HarnessModel,
  HarnessTool,
  TurnContextRef,
  TurnImage,
  TurnRequest,
} from '@shared/api/agent-protocol';
import {
  isProtocolCompatible,
  PROJECT_SETTINGS_PROTOCOL_VERSION,
} from '@shared/api/agent-protocol';
import { withholdsBuiltInTools } from '@shared/api/ai-types';
import { logger } from '@shared/electron/logger';
import type {
  AgentAuth,
  AgentModelReport,
  AgentProvider,
  AgentRunContext,
  AgentSession,
  AgentSessionModel,
  AgentSignIn,
  ProviderAvailability,
} from './agent-provider';
import { HarnessHost, HarnessModelReport, HarnessTransport, refusalFor } from './harness-host';
import { describeOffer, invokeTool } from './harness-tools';

/**
 * How long {@link HarnessAgentSession.panicStop} gives a harness to settle its turns before the
 * transport is closed under it, in milliseconds.
 *
 * The same budget the in-core Claude session used, and chosen the same way: generous enough that a
 * healthy interrupt lands well inside it, short enough that Stop still reads as a stop.
 */
const PANIC_CLOSE_GRACE_MS: number = 5_000;

/**
 * Opens a transport to a harness — a spawned process, or a fake in tests.
 */
export type HarnessTransportFactory = () => HarnessTransport;

/**
 * What a harness is, as far as this provider is concerned: how to reach it, and what to call it.
 */
export interface HarnessDefinition {
  /**
   * Gets the connection this harness serves, which is also the provider's identifier.
   */
  readonly id: string;

  /**
   * Gets the human-readable label.
   */
  readonly label: string;

  /**
   * Gets the models it can run, in display order.
   */
  readonly models: readonly AiModelInfo[];

  /**
   * Gets the default model's identifier.
   */
  readonly defaultModelId: string;

  /**
   * Opens a transport to the harness.
   */
  readonly connect: HarnessTransportFactory;

  /**
   * Gets what to do before each turn: starting a local runtime the connection needs, say.
   */
  readonly beforeTurn?: () => Promise<void>;

  /**
   * Gets how the harness maintains a conversation, as its **manifest** declares.
   *
   * ⛔ Not read from the handshake. `AiManager.dispatchLive` asks this before anything has been started,
   * so a value that only exists after a process has spoken arrives too late — and reading it from the
   * handshake produced the worst of both: a transient first turn, then live ones once the answer had
   * been learned.
   */
  readonly sessionModel: AgentSessionModel;

  /**
   * Gets whether the harness can expose its session to another machine, as its **manifest** declares.
   *
   * ⛔ Static for the same reason as {@link sessionModel}: the control is drawn in the agent ribbon from
   * what `listProviders` reported at start-up, long before anything has been spawned.
   */
  readonly remoteControl: boolean;

  /**
   * Gets the settings Studio holds on this harness's behalf, merged into every turn envelope.
   *
   * 🔑 Where a harness learns about the *connection* it serves. The envelope is turn-scoped and says
   * nothing about which endpoint or provider kind a connection points at — facts a harness talking to a
   * plain model API needs before it can build a client at all. They ride here rather than as named wire
   * fields for the reason the bag exists: the protocol must not name one vendor's concepts.
   */
  readonly settings: Readonly<Record<string, unknown>>;
}

/**
 * Runs an agent turn through a harness that speaks the agent protocol in its own process.
 *
 * This is the piece that makes a harness a *provider*: it turns `AgentRunContext` — with its live
 * `AbortSignal`, its bridge object and its three promise-returning callbacks — into the messages the
 * protocol describes, and turns what comes back into the events and prompts Studio already renders.
 *
 * **One harness process per turn**, for now. That is the transient `run` path every provider still
 * takes today; holding one open across turns is what `openSession` is for, and it lands with the live
 * session work rather than here. A `stateless` harness is served correctly by this either way.
 *
 * ⚠️ Capabilities are read from the handshake, so the properties below are only meaningful once a turn
 * has run. Before that they report the conservative answer — no images, no efforts, stateless — because
 * a control offered for a capability the harness turns out not to have is worse than one that appears
 * after the first turn.
 */
export class HarnessAgentProvider implements AgentProvider {
  /**
   * Holds what this provider runs.
   */
  private readonly definition: HarnessDefinition;

  /**
   * Holds what the harness declared at its last handshake, or null before the first one.
   */
  private declared: HarnessCapabilities | null = null;

  /**
   * Initializes a new instance of the {@link HarnessAgentProvider} class.
   * @param definition What the harness is and how to reach it.
   */
  public constructor(definition: HarnessDefinition) {
    this.definition = definition;
  }

  /**
   * Gets the provider's stable identifier.
   */
  public get id(): string {
    return this.definition.id;
  }

  /**
   * Gets the provider's label.
   */
  public get label(): string {
    return this.definition.label;
  }

  /**
   * Gets the models the harness can run.
   */
  public get models(): readonly AiModelInfo[] {
    return this.definition.models;
  }

  /**
   * Gets the default model's identifier.
   */
  public get defaultModelId(): string {
    return this.definition.defaultModelId;
  }

  /**
   * Gets whether the harness accepts image input, as declared.
   */
  public get supportsImages(): boolean {
    return this.declared?.images === true;
  }

  /**
   * Gets the reasoning-effort levels the harness offers, as declared.
   */
  public get supportedEfforts(): readonly AiEffort[] {
    return (this.declared?.efforts ?? []) as readonly AiEffort[];
  }

  /**
   * Gets whether the harness can expose its session to another machine, as its manifest declares.
   *
   * Was hardwired false until the protocol had a message for it. `bridge` was never the answer — that
   * is Studio reaching *in*, where remote control is a harness exposing itself *outward*.
   */
  public get supportsRemoteControl(): boolean {
    return this.definition.remoteControl;
  }

  /**
   * Gets whether the harness can be told to leave an untrusted folder's own settings alone (#1504), as
   * its declared protocol says, or null before it has been started and so declared nothing.
   */
  public get ignoresUntrustedSettings(): boolean | null {
    return this.declared === null
      ? null
      : isProtocolCompatible(
          PROJECT_SETTINGS_PROTOCOL_VERSION,
          this.declared.protocolVersion ?? '',
        );
  }

  /**
   * Gets whether the harness signs its user in, as declared (#1080). Assumed so before the first
   * handshake, because nothing short of starting it can say: a harness that turns out not to answer
   * `auth` settles a sign-in null, and the window says the plugin cannot sign in.
   */
  public get offersSignIn(): boolean {
    return this.declared === null || (this.declared.answers ?? []).includes('auth');
  }

  /**
   * Gets how the harness maintains a conversation, as its manifest declares.
   */
  public get sessionModel(): AgentSessionModel {
    return this.definition.sessionModel;
  }

  /**
   * Opens a live session, held open across turns.
   *
   * Only offered for a harness whose manifest declares `live-harness`; `AiManager` reads
   * {@link sessionModel} before calling, and a `stateless` harness keeps the transient {@link run} path
   * where each turn is its own process.
   *
   * 🔑 The protocol needed nothing new for this. `HarnessHost` already tracks turns by run id and can
   * carry several, `turn.abort` is already what interrupting one turn means, and closing the transport
   * is already how a harness is told to stop. What was missing was a *provider* that keeps one host
   * rather than building and closing one per turn.
   * @param context The context of the turn the session opens for.
   * @returns Returns the live session.
   */
  public openSession(context: AgentRunContext): AgentSession {
    logger.info(
      'HarnessAgentProvider.openSession',
      `Opening a live session for ${this.definition.label}`,
    );
    return new HarnessAgentSession(
      this.definition,
      (capabilities: HarnessCapabilities): void => void (this.declared = capabilities),
      context,
    );
  }

  /**
   * Reports whether the provider can run with the given credential.
   *
   * A harness owns its own authentication — it is another program, and whatever it needs it obtains
   * itself, which is exactly why it can be one. So there is no credential for Studio to check, and the
   * honest answer is that whether it can run is not known until it is started.
   * @returns Returns the availability descriptor.
   */
  public describeAvailability(): ProviderAvailability {
    return { available: true, detail: `${this.definition.label} runs as its own process.` };
  }

  /**
   * Asks the harness what models it can run.
   *
   * Spawns the harness, asks, and closes it again — the same cost as one turn, for something a user
   * triggers from Settings rather than something that runs on a timer.
   *
   * ⚠️ A harness may need a credential to answer (an OpenAI-compatible endpoint has to call `/models`).
   * It asks under the discovery id, so the request path is the ordinary one and the only thing this
   * has to supply is the connection's auth.
   * @param auth The connection's credential.
   * @param settings Settings for this discovery beyond the connection's own, merged over them.
   * @returns Returns what the harness reported, or null when it could not answer.
   */
  public async discoverModels(
    auth: AgentAuth,
    settings: Readonly<Record<string, unknown>> = {},
  ): Promise<AgentModelReport | null> {
    const host: HarnessHost = new HarnessHost(this.definition.connect(), (): void => undefined);
    try {
      // ⛔ The settings matter more here than anywhere else. A discovery carries no turn envelope, so
      // without them a harness asked what it can run has nothing saying which endpoint to ask — which
      // for an OpenAI-compatible connection is the entire question. The caller's extras win, because
      // they are the ones that are specific to this discovery.
      const capabilities: HarnessCapabilities | null = await host.initialize({
        ...this.definition.settings,
        ...settings,
      });
      // ⛔ The host refuses to send `discover` to a harness that did not list it, and answers null
      // instead — so a harness that never heard of the message cannot leave this awaiting a reply that
      // never comes. A settings dialog that says "could not ask" beats one that hangs.
      if (capabilities === null) {
        return null;
      }
      const report: HarnessModelReport | null = await host.discover('discover-1', {
        onEvent: (): void => undefined,
        // ⛔ Only a credential is answerable here. Nothing is watching a settings dialog on the user's
        // behalf, so a harness that stops to ask permission during discovery is refused rather than
        // left blocked — and refused in the shape it asked in.
        onRequest: (request: unknown): Promise<HarnessAnswer> =>
          Promise.resolve(
            (request as { kind?: unknown } | null)?.kind === 'credential'
              ? { kind: 'credential', apiKey: auth.apiKey }
              : refusalFor(request),
          ),
      });
      return report === null || capabilities.guaranteedContextWindows === true
        ? report
        : withoutContextWindows(report);
    } finally {
      host.close();
    }
  }

  /**
   * Signs the harness's user in, checks, or signs them out (#1080).
   *
   * Spawns the harness for the exchange alone and closes it once the exchange settles, as discovery
   * does. Cancelling closes it early, and closing is what stops a sign-in: the harness ends the CLI's
   * login process when its input closes.
   * @param action What to do.
   * @param settings Settings for this exchange beyond the harness's own, merged over them.
   * @param onProgress Receives the states a sign-in passes through before it settles.
   * @returns Returns the settling state, and a way to cancel.
   */
  public signIn(
    action: HarnessAuthAction,
    settings: Readonly<Record<string, unknown>>,
    onProgress: (state: HarnessAuthState) => void,
  ): AgentSignIn {
    const host: HarnessHost = new HarnessHost(this.definition.connect(), (): void => undefined);
    const result: Promise<HarnessAuthState | null> =
      (async (): Promise<HarnessAuthState | null> => {
        try {
          const capabilities: HarnessCapabilities | null = await host.initialize({
            ...this.definition.settings,
            ...settings,
          });
          // ⛔ The host answers null, unsent, for a harness that did not list `auth`: one published
          // before 1.17.0 cannot leave the sign-in window waiting on a reply that never comes.
          return capabilities === null ? null : await host.auth('auth-1', action, onProgress);
        } finally {
          host.close();
        }
      })();
    return { result, cancel: (): void => host.close() };
  }

  /**
   * Runs a single agent turn through the harness.
   * @param context The run context.
   */
  public async run(context: AgentRunContext): Promise<void> {
    await this.definition.beforeTurn?.();
    const host: HarnessHost = new HarnessHost(
      this.definition.connect(),
      (
        requestId: string,
        name: string,
        detail: string,
        source: AuditGrantSource,
        sandboxed?: boolean,
        toolId?: string,
      ): void => {
        // ⚠️ A record naming a turn other than this one is refused rather than relabelled. One process
        // runs one turn today, so the only way to see a foreign id is a harness that invented it, and
        // an audit log that can be written on another run's behalf is not an audit log.
        if (requestId !== context.requestId) {
          logger.warn(
            'HarnessAgentProvider',
            `Discarding an audit record attributed to run '${requestId}' during run '${context.requestId}'`,
          );
          return;
        }
        context.recordAudit(name, detail, source, sandboxed, toolId);
      },
    );
    const abort: () => void = (): void => host.abort(context.requestId);
    context.signal.addEventListener('abort', abort);
    try {
      const capabilities: HarnessCapabilities | null = await host.initialize(
        this.definition.settings,
      );
      if (capabilities === null) {
        throw new Error(`${this.definition.label} could not be started.`);
      }
      this.declared = capabilities;
      refuseUnheededUntrustedWorkspace(context, capabilities, this.definition.label);
      // ⚠️ Stopped during the handshake: an abort sent then named a turn the harness had not been given.
      if (context.signal.aborted) {
        return;
      }
      // Steering is offered only when the harness listed it; otherwise the renderer queues the message
      // for the next turn, exactly as it does for an in-core provider with no steer handler. A harness
      // older than 1.5.0 sends no list at all, which reads as "answers none of the optional messages".
      context.setSteerHandler(
        (capabilities.answers ?? []).includes('steer')
          ? (text: string): boolean => host.steer(context.requestId, text)
          : null,
      );
      await host.runTurn(toTurnRequest(context, this.definition.settings), {
        onEvent: (event: unknown): void => context.emit(event as AiEvent),
        onRequest: (request: unknown, dismiss: AbortSignal): Promise<HarnessAnswer> =>
          answerRequest(request, context, dismiss),
      });
    } finally {
      context.signal.removeEventListener('abort', abort);
      context.setSteerHandler(null);
      host.close();
    }
  }
}

/**
 * A harness held open across turns.
 *
 * The counterpart to {@link HarnessAgentProvider.run}: one process, one handshake, many turns. What
 * makes it worth having is not efficiency — it is that a `live-harness` keeps the conversation in its
 * own memory, so turn two knows about turn one without Studio replaying anything.
 *
 * ⚠️ **Turns are routed by run id, not by "the current turn".** The audit sink and the request handler
 * both look the context up by the id the message carries, because a session can legitimately have more
 * than one turn in flight and crediting a record to whichever was most recent would be a plausible,
 * silent lie. Protocol 1.1.0 put `requestId` on `audit` precisely so this is answerable.
 */
export class HarnessAgentSession implements AgentSession {
  /**
   * Holds what the harness is and how to reach it.
   */
  private readonly definition: HarnessDefinition;

  /**
   * Reports the handshake back to the provider, so its capability getters stop being conservative.
   */
  private readonly onReady: (capabilities: HarnessCapabilities) => void;

  /**
   * Holds the host once the session has started, or null before the first turn.
   */
  private host: HarnessHost | null = null;

  /**
   * Holds the handshake, so a second turn does not repeat it.
   */
  private started: Promise<HarnessHost> | null = null;

  /**
   * Holds the contexts of the turns in flight, by run id.
   */
  private readonly contexts: Map<string, AgentRunContext> = new Map<string, AgentRunContext>();

  /**
   * Holds the run ids in flight, newest last, so {@link interrupt} knows what to stop.
   */
  private readonly inFlight: string[] = [];

  /**
   * Holds the context of the most recently settled turn, which the harness keeps attributing its
   * between-turn work to — the tools a report-back turn runs after a background task settles. Its audit
   * records land on that context rather than being discarded as belonging to a run this session "is not
   * running". Mirrors `HarnessHost`'s idle handlers.
   */
  private idleContext: AgentRunContext | null = null;

  /**
   * Holds the session id the harness reported, or null before it has.
   */
  private sessionId: string | null = null;

  /**
   * Holds whether the session has been closed.
   */
  private closed: boolean = false;

  /**
   * Holds the listeners told when the session ends on its own, and whether they have been.
   */
  private readonly endedListeners: ((reason: string) => void)[] = [];

  private endedReported: boolean = false;

  /**
   * Initializes a new instance of the {@link HarnessAgentSession} class.
   * @param definition What the harness is and how to reach it.
   * @param onReady Reports the handshake back to the provider.
   * @param opening The context of the turn the session opens for, kept only for its label in logs.
   */
  public constructor(
    definition: HarnessDefinition,
    onReady: (capabilities: HarnessCapabilities) => void,
    opening: AgentRunContext,
  ) {
    this.definition = definition;
    this.onReady = onReady;
    // The opening turn's resume id matters to the harness, not here: it rides in that turn's envelope.
    logger.debug(
      'HarnessAgentSession',
      `Session opening for run ${opening.requestId}${opening.resumeSessionId === null ? '' : ', resuming'}`,
    );
  }

  /**
   * Gets the session id the harness reported, or null before it has reported one.
   */
  public get id(): string | null {
    return this.sessionId;
  }

  /**
   * Gets whether the session can still take a turn.
   *
   * ⚠️ A session whose harness ended underneath it is **not** alive, even though nothing asked it to
   * close. `AiManager` checks this before reusing a session precisely because a turn dispatched into a
   * dead one would never settle, leaving the conversation "Working" forever.
   */
  public get alive(): boolean {
    return !this.closed && (this.host === null || this.host.alive);
  }

  /**
   * Runs one turn in the session.
   * @param context The run context.
   */
  public async turn(context: AgentRunContext): Promise<void> {
    await this.definition.beforeTurn?.();
    const host: HarnessHost = await this.start();
    // ⚠️ Stopped while the harness was starting. Nothing was in flight for the stop to reach, so the turn
    // has to be dropped here: dispatching it would run what the user stopped, unwatched, until the panic
    // stop's grace period killed the session for a turn it never saw.
    if (context.signal.aborted) {
      return;
    }
    this.contexts.set(context.requestId, context);
    this.inFlight.push(context.requestId);
    const abort: () => void = (): void => host.abort(context.requestId);
    context.signal.addEventListener('abort', abort);
    try {
      const capabilities: HarnessCapabilities | null = host.capabilities;
      refuseUnheededUntrustedWorkspace(context, capabilities, this.definition.label);
      context.setSteerHandler(
        (capabilities?.answers ?? []).includes('steer')
          ? (text: string): boolean => host.steer(context.requestId, text)
          : null,
      );
      await host.runTurn(toTurnRequest(context, this.definition.settings), {
        onEvent: (event: unknown): void => {
          this.noteSession(event);
          context.emit(event as AiEvent);
        },
        onRequest: (request: unknown, dismiss: AbortSignal): Promise<HarnessAnswer> =>
          answerRequest(request, context, dismiss),
      });
    } finally {
      context.signal.removeEventListener('abort', abort);
      context.setSteerHandler(null);
      this.contexts.delete(context.requestId);
      this.idleContext = context;
      const at: number = this.inFlight.indexOf(context.requestId);
      if (at >= 0) {
        this.inFlight.splice(at, 1);
      }
      // ⛔ The host is NOT closed here. That is the whole difference from a transient run: the process
      // stays up holding the conversation, and only {@link close} ends it.
    }
  }

  /**
   * Re-aims the session's remote-control exposure, in place.
   *
   * ⚠️ A no-op with a warning when the harness did not confirm the capability its manifest claimed.
   * Deliberately **not** the same treatment as a session-model mismatch, which refuses the harness
   * outright: there the symptom is a conversation that silently forgets itself, here it is a toggle
   * that does nothing, and killing a working provider over the second would cost more than the fault.
   * @param mode How the session should now be exposed.
   */
  public setRemoteControl(mode: AiRemoteControlMode): void {
    if (this.host === null) {
      // Nothing started yet: the opening turn's envelope already carries the mode.
      return;
    }
    if (!this.host.setRemoteControl(mode === 'mirror' || mode === 'control' ? mode : 'off')) {
      logger.warn(
        'HarnessAgentSession.setRemoteControl',
        `${this.definition.label} was asked to aim remote control at '${mode}' but did not declare it`,
      );
    }
  }

  /**
   * Stops a task the harness is running in the background.
   *
   * Best-effort by design: the task may have settled between the user pressing Stop and the message
   * arriving, and the harness may have ended. Nothing is emitted here — the task settles through the
   * lifecycle events the harness sends, which is the only account of it that can be right.
   * @param taskId The harness's identifier for the task.
   */
  public stopTask(taskId: string): void {
    if (this.host === null) {
      return;
    }
    if (!this.host.stopTask(taskId)) {
      logger.debug(
        'HarnessAgentSession.stopTask',
        `${this.definition.label} was asked to stop task '${taskId}' but does not answer 'task.stop'`,
      );
    }
  }

  /**
   * Panic-stops the session: asks the harness to stop everything, and closes it outright if it does
   * not.
   *
   * ⛔ The escalation is the point, and it is why this cannot live in {@link HarnessHost}. A per-turn
   * abort reaches only turns a run is awaiting, and the turns that most need stopping — one a
   * background task started, one a remote peer drove — have no run behind them at all. So the harness
   * is asked once, and if it has not gone quiet within the grace period the transport is closed under
   * it, killing the process and with it whatever was wedged.
   *
   * A closed session is not a broken one: `alive` reads false afterwards, so `AiManager` opens a fresh
   * one on the conversation's next turn and resumes from the reported session id.
   */
  public panicStop(): void {
    if (this.closed || this.host === null) {
      return;
    }
    logger.warn(
      'HarnessAgentSession.panicStop',
      `Panic stop: ${this.inFlight.length} turn(s) in flight`,
    );
    // Every turn Studio knows about is stopped through the ordinary path first, so a healthy harness
    // settles them normally and the watchdog below never fires.
    for (const requestId of [...this.inFlight]) {
      this.host.abort(requestId);
    }
    const asked: boolean = this.host.panic();
    setTimeout((): void => {
      if (this.closed || this.inFlight.length === 0) {
        return;
      }
      logger.warn(
        'HarnessAgentSession.panicStop',
        `${this.definition.label} did not settle ${this.inFlight.length} turn(s)` +
          `${asked ? '' : " and does not answer 'panic'"}; closing the session`,
      );
      // Reported before closing: the manager did not ask for this close, and the renderer's task
      // registry needs to hear that the session — and every task it was running — is gone.
      this.reportEnded('stopped');
      void this.close();
    }, PANIC_CLOSE_GRACE_MS);
  }

  /**
   * Registers a listener for the session ending on its own: the harness process exiting between
   * turns, or a panic stop escalating to a close. A close the manager asked for is not reported.
   * @param listener Invoked with the reason, once.
   */
  public onEnded(listener: (reason: string) => void): void {
    this.endedListeners.push(listener);
  }

  /**
   * Tells the listeners the session ended, once.
   * @param reason Why it ended.
   */
  private reportEnded(reason: string): void {
    if (this.endedReported) {
      return;
    }
    this.endedReported = true;
    for (const listener of this.endedListeners.splice(0)) {
      listener(reason);
    }
  }

  /**
   * Interrupts the in-flight turn, leaving the session open for the next one.
   */
  public interrupt(): void {
    const requestId: string | undefined = this.inFlight.at(-1);
    if (requestId === undefined || this.host === null) {
      return;
    }
    logger.debug('HarnessAgentSession.interrupt', `Interrupting run ${requestId}`);
    this.host.abort(requestId);
  }

  /**
   * Ends the session and the process holding it. Idempotent.
   * @returns Returns a promise that resolves once the harness has been told to stop.
   */
  public close(): Promise<void> {
    if (!this.closed) {
      logger.info(
        'HarnessAgentSession.close',
        `Closing the ${this.definition.label} session${this.sessionId === null ? '' : ` (${this.sessionId})`}`,
      );
    }
    this.closed = true;
    this.host?.close();
    return Promise.resolve();
  }

  /**
   * Records the session id the first time the harness reports one.
   *
   * Read from the transcript stream rather than from `turn.completed`, because that is where a
   * `live-harness` reports it: the id exists as soon as the harness has a conversation, which is part
   * way through the first turn, not at the end of it. A session reaped and reopened resumes from this.
   * @param event The streamed event.
   */
  private noteSession(event: unknown): void {
    const typed: { kind?: unknown; sessionId?: unknown } = event ?? {};
    if (typed.kind !== 'session' || typeof typed.sessionId !== 'string') {
      return;
    }
    if (typed.sessionId.length > 0 && typed.sessionId !== this.sessionId) {
      logger.info('HarnessAgentSession', `Session id reported: ${typed.sessionId}`);
      this.sessionId = typed.sessionId;
    }
  }

  /**
   * Starts the harness and completes the handshake, at most once.
   * @returns Returns the host.
   */
  private start(): Promise<HarnessHost> {
    this.started ??= this.handshake();
    return this.started;
  }

  /**
   * Spawns the harness, handshakes, and holds the host.
   * @returns Returns the host.
   */
  private async handshake(): Promise<HarnessHost> {
    const host: HarnessHost = new HarnessHost(
      this.definition.connect(),
      (
        requestId: string,
        name: string,
        detail: string,
        source: AuditGrantSource,
        sandboxed?: boolean,
        toolId?: string,
      ): void => {
        const context: AgentRunContext | undefined =
          this.contexts.get(requestId) ??
          (this.idleContext?.requestId === requestId ? this.idleContext : undefined);
        if (context === undefined) {
          logger.warn(
            'HarnessAgentSession',
            `Discarding an audit record for run '${requestId}', which this session is not running`,
          );
          return;
        }
        context.recordAudit(name, detail, source, sandboxed, toolId);
      },
    );
    this.host = host;
    // The harness ending of its own accord — a crash between turns, most likely — is the session
    // ending; one Studio closed has already been accounted for by whoever closed it.
    host.onClosed((reason: string): void => {
      if (!this.closed) {
        this.reportEnded(`the harness ended: ${reason}`);
      }
    });
    const capabilities: HarnessCapabilities | null = await host.initialize(
      this.definition.settings,
    );
    if (capabilities === null) {
      this.closed = true;
      throw new Error(`${this.definition.label} could not be started.`);
    }
    // ⛔ A harness that contradicts its own manifest is refused rather than reconciled. Studio has
    // already committed to holding a process open on the manifest's word, and a `stateless` harness kept
    // alive would collect turns it has no way to relate to one another — which reads to the user as a
    // model that has forgotten the conversation, with nothing in the logs to say why.
    if (capabilities.sessionModel !== this.definition.sessionModel) {
      this.closed = true;
      host.close();
      throw new Error(
        `${this.definition.label} declares '${capabilities.sessionModel}' at the handshake but ` +
          `'${this.definition.sessionModel}' in its manifest.`,
      );
    }
    // ⚠️ `?? []` because a harness speaking an older minor sends no list at all. Reading that as "the
    // mandatory four only" is what keeps an already-published plugin working, and it means this warns
    // only when a manifest genuinely over-claims rather than on every older harness.
    const declared: boolean = (capabilities.answers ?? []).includes('remote-control');
    if (declared !== this.definition.remoteControl) {
      logger.warn(
        'HarnessAgentSession',
        `${this.definition.label} ${declared ? 'answers' : 'does not answer'} remote control at the ` +
          `handshake but its manifest says ${String(this.definition.remoteControl)}`,
      );
    }
    this.onReady(capabilities);
    return host;
  }
}

/**
 * Reads the file change a permission request proposes (protocol 1.15.0), which a plugin wrote and so is
 * checked rather than trusted: a path, and either a whole content or replacements, each of the right
 * type. Anything else proposes nothing, and the prompt shows the request's name and detail as before.
 * @param value The request's `change`, as the plugin sent it.
 * @returns Returns the change, or undefined for none.
 */
export function readProposedChange(value: unknown): AiProposedChange | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { path, content, edits } = value as Record<string, unknown>;
  if (typeof path !== 'string' || path.length === 0) {
    return undefined;
  }
  if (typeof content === 'string') {
    return { path, content };
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    return undefined;
  }
  const replacements: { oldText: string; newText: string; replaceAll?: boolean }[] = [];
  for (const entry of edits as readonly unknown[]) {
    const fields: Record<string, unknown> =
      typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    if (typeof fields['oldText'] !== 'string' || typeof fields['newText'] !== 'string') {
      return undefined;
    }
    replacements.push({
      oldText: fields['oldText'],
      newText: fields['newText'],
      ...(fields['replaceAll'] === true ? { replaceAll: true } : {}),
    });
  }
  return { path, edits: replacements };
}

/**
 * Puts a harness's question to the user and returns the answer in the protocol's shape.
 *
 * Module-level rather than a method, because a live session answers a question exactly as a transient
 * run does — the only difference between them is how long the process lives, which is not something a
 * permission prompt should know about.
 * @param request The question.
 * @param context The run context the question belongs to.
 * @returns Returns the answer.
 */
export async function answerRequest(
  request: unknown,
  context: AgentRunContext,
  dismiss?: AbortSignal,
): Promise<HarnessAnswer> {
  const asked: Record<string, unknown> = (request ?? {}) as Record<string, unknown>;
  switch (asked['kind']) {
    case 'permission': {
      const granted: boolean = await context.requestPermission(
        text(asked['name'], 'Action'),
        text(asked['detail'], ''),
        dismiss,
        readProposedChange(asked['change']),
      );
      return { kind: 'permission', granted };
    }
    case 'input': {
      const answer: string | null = await context.requestInput(
        text(asked['question'], ''),
        toChoices(asked['choices']),
        dismiss,
        toSelection(asked['selection']),
      );
      return { kind: 'input', answer };
    }
    case 'edit-decision': {
      const decision: string = await context.requestEditDecision(
        text(asked['name'], ''),
        text(asked['detail'], ''),
        asked['hasDiff'] === true,
      );
      return { kind: 'edit-decision', decision: decision === 'yes' ? 'yes' : 'no' };
    }
    case 'bridge': {
      // The same tools by another road, so withheld in an untrusted workspace for the same reason.
      if (context.workspaceRoot !== null && !context.workspaceTrusted) {
        return {
          kind: 'bridge',
          result: null,
          error: 'This folder is not trusted, so Studio offers no tools in it.',
        };
      }
      try {
        const result: unknown = await context.bridge.request(
          text(asked['capability'], ''),
          asked['input'],
          typeof asked['timeoutMs'] === 'number' ? asked['timeoutMs'] : undefined,
        );
        return { kind: 'bridge', result, error: null };
      } catch (error: unknown) {
        return { kind: 'bridge', result: null, error: String(error) };
      }
    }
    case 'tools': {
      // What Studio offers this turn: its instructions, and the tools those instructions describe. A
      // harness whose model brings its own tools — Codex's SDK does — never asks at all; one whose
      // model brings *some* of them names those in `omit` and is given the rest.
      const offer: { systemPrompt: string; tools: readonly HarnessTool[] } = await describeOffer(
        context,
        Array.isArray(asked['omit'])
          ? (asked['omit'] as readonly unknown[]).filter(
              (name: unknown): name is string => typeof name === 'string',
            )
          : [],
      );
      return { kind: 'tools', tools: offer.tools, systemPrompt: offer.systemPrompt };
    }
    case 'tool': {
      const outcome: { result: string | null; error: string | null } = await invokeTool(
        context,
        text(asked['name'], ''),
        asked['input'],
      );
      return { kind: 'tool', result: outcome.result, error: outcome.error };
    }
    case 'credential': {
      // ⛔ Not put to the user. The key was configured in Settings against this connection; asking
      // again once per turn would be a prompt nobody could answer differently. Studio answers from
      // what it already holds, scoped to the connection this turn belongs to — a harness cannot ask
      // for another connection's secret, because it has no way to name one.
      return { kind: 'credential', apiKey: context.auth.apiKey };
    }
    default:
      // The host validated the envelope, not the body. A question Studio has no way to put to the
      // user is denied rather than guessed at.
      logger.warn(
        'HarnessAgentProvider',
        `Denying a request of unknown kind '${text(asked['kind'], 'absent')}'`,
      );
      return { kind: 'permission', granted: false };
  }
}

/**
 * Drops the context windows from a discovery report whose harness did not declare them guaranteed.
 *
 * ⛔ Not a fallback, a refusal. A harness that never said its windows are the provider's own may have
 * guessed them, and a guess shown as a model's capacity is a lie the user cannot see through — every
 * Claude model read 200K once the CLI stopped tagging its 1M models. No window is the honest answer.
 * @param report The report as the harness sent it.
 * @returns Returns the report with every model's window removed.
 */
function withoutContextWindows(report: HarnessModelReport): HarnessModelReport {
  return {
    ...report,
    models: report.models.map(({ id, label }: HarnessModel): HarnessModel =>
      label === undefined ? { id } : { id, label },
    ),
  };
}

/**
 * Reads a field a harness sent as text, refusing anything that is not a string.
 *
 * ⚠️ Not `String(value)`. These strings reach the **permission prompt** — the one surface in Studio
 * where believing a badly-formed thing has consequences — and coercing an object there would put
 * `[object Object]` in front of a person about to grant an action. A harness that sends the wrong type
 * gets the fallback and a prompt that still reads sensibly.
 * @param value The value the harness sent.
 * @param fallback What to use when it is not a string.
 * @returns Returns the text.
 */
function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * Reads the choices on an `input` request, accepting both shapes the wire has carried.
 *
 * Protocol 1.9.0 widened a choice from a bare label to `{ label, description? }`, because `AiInputChoice`
 * has always had somewhere to put the explanation and the wire was flattening it away — which is most
 * of what makes a choice answerable. A string is still read as a label with no description, so every
 * harness published before that keeps working.
 *
 * ⚠️ Anything that is neither is **dropped rather than coerced**, on the same grounds as {@link text}:
 * these reach a prompt the user is about to answer, and `[object Object]` as an option is worse than
 * one option fewer.
 * @param value The `choices` field as the harness sent it.
 * @returns Returns the choices Studio can render.
 */
function toChoices(value: unknown): readonly AiInputChoice[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const choices: AiInputChoice[] = [];
  for (const entry of value as readonly unknown[]) {
    if (typeof entry === 'string') {
      choices.push({ label: entry });
      continue;
    }
    if (entry === null || typeof entry !== 'object') {
      continue;
    }
    const record: Record<string, unknown> = entry as Record<string, unknown>;
    if (typeof record['label'] !== 'string' || record['label'].length === 0) {
      continue;
    }
    choices.push({
      label: record['label'],
      ...(typeof record['description'] === 'string' ? { description: record['description'] } : {}),
    });
  }
  return choices;
}

/**
 * Reads the selection on an `input` request (protocol 1.14.0). Only `'multiple'` changes anything; a
 * harness that omits it, or sends something unknown, asks for one choice as every harness did before.
 * @param value The `selection` field as the harness sent it.
 * @returns Returns `'multiple'`, or undefined for one choice.
 */
function toSelection(value: unknown): AiInputSelection | undefined {
  return value === 'multiple' ? 'multiple' : undefined;
}

/**
 * Refuses a turn in a workspace the user has not trusted on a harness too old to be told to leave the
 * workspace's own configuration alone (#1504). Such a harness ignores `projectSettings`, so it would
 * load the folder's hooks and tool servers, which are commands run on the folder's behalf.
 * @param context The turn.
 * @param capabilities What the harness declared, or null when it is not known.
 * @param label The harness's name, for the message.
 */
export function refuseUnheededUntrustedWorkspace(
  context: AgentRunContext,
  capabilities: HarnessCapabilities | null,
  label: string,
): void {
  if (context.workspaceRoot === null || context.workspaceTrusted) {
    return;
  }
  const declared: string = capabilities?.protocolVersion ?? '';
  if (!isProtocolCompatible(PROJECT_SETTINGS_PROTOCOL_VERSION, declared)) {
    throw new Error(
      `This folder is not trusted, and this version of the ${label} plugin cannot be kept from ` +
        "the folder's own settings, so it does not run here. Update the plugin in the Plugin " +
        'Manager to use it in folders you have not trusted, including to scan them.',
    );
  }
}

/**
 * Builds the turn envelope from a run context, dropping everything that cannot cross a wire.
 *
 * The field names match `AgentRunContext` deliberately, so this reads as a projection rather than a
 * translation. What is *absent* is the interesting part: the abort signal, the bridge and the three
 * callbacks all become messages instead.
 * @param context The run context.
 * @returns Returns the envelope to send.
 */
export function toTurnRequest(
  context: AgentRunContext,
  settings: Readonly<Record<string, unknown>> = {},
): TurnRequest {
  return {
    requestId: context.requestId,
    prompt: context.prompt,
    workspaceRoot: context.workspaceRoot,
    model: context.model,
    agentSessionId: context.agentSessionId,
    effort: context.effort,
    mode: context.mode === 'chat' ? 'chat' : 'agent',
    surface: text(context.surface, 'editor'),
    allowedWritePaths: context.allowedWritePaths,
    deniedWritePaths: context.deniedWritePaths,
    allowedNetworkLocations: context.allowedNetworkLocations,
    // Left out when there are none (#1161), so a harness from before the field reads the request it
    // always did.
    ...((context.trustedNetworkLocations ?? []).length === 0
      ? {}
      : { trustedNetworkLocations: [...(context.trustedNetworkLocations ?? [])] }),
    deniedNetworkLocations: context.deniedNetworkLocations,
    tokenCap: context.tokenCap,
    maxSteps: context.maxSteps,
    requireSandbox: context.requireSandbox,
    autoAllowSandboxedShell: context.autoAllowSandboxedShell,
    resumeSessionId: context.resumeSessionId,
    forkSession: context.forkSession,
    resumeSessionAt: context.resumeSessionAt,
    permissionPosture: context.permissionPosture,
    toolPolicies: { ...context.toolPolicies },
    ...((context.blockedCommands ?? []).length === 0
      ? {}
      : { blockedCommands: [...context.blockedCommands] }),
    // Left out when there are none (#1163), so a harness from before the field reads the request it
    // always did.
    ...((context.excludedCommands ?? []).length === 0
      ? {}
      : { excludedCommands: [...(context.excludedCommands ?? [])] }),
    // A folder the user has not trusted (#1504): the harness loads none of its own configuration.
    ...(context.workspaceRoot !== null && !context.workspaceTrusted
      ? { projectSettings: false }
      : {}),
    // A terminal's or a tool view's agent works through Studio's tools alone (#965).
    ...(withholdsBuiltInTools(context.surface) ? { builtInTools: 'none' as const } : {}),
    images: context.images.map((image: AiImageRef): TurnImage => ({
      mediaType: image.mediaType,
      data: image.data,
      ...(image.name === undefined ? {} : { name: image.name }),
    })),
    contextPaths: context.contextPaths.map((reference: AgentContextRef): TurnContextRef => ({
      path: reference.path,
      kind: reference.kind,
      ...(reference.content === undefined ? {} : { content: reference.content }),
      ...(reference.origin === undefined ? {} : { origin: reference.origin }),
    })),
    remoteControl: context.remoteControl,
    agentShell: context.agentShell,
    owningTabId: context.owningTabId,
    // ⛔ The vendor-specific fields, carried as opaque settings rather than as named ones. A wire field
    // called `claudeExecutable` would be the seam naming a vendor; a plugin that understands a key reads
    // it, and every other plugin ignores a bag it did not put anything in.
    // The harness's own settings first, so a connection-level fact cannot be shadowed by a turn-level
    // one that happens to share a key.
    providerSettings: {
      ...settings,
      claudeExecutable: context.claudeExecutable,
      codexExecutable: context.codexExecutable,
    },
  };
}
