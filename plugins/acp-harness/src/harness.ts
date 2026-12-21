// The harness: an ACP client on one side, Studio's agent protocol on the other.
//
// Studio sends a turn; this starts the agent the connection names (once, and keeps it), opens an ACP
// session in the workspace (once, and keeps it — this is a `live-harness`), and sends the turn as a
// `session/prompt`. What the agent streams back becomes Studio's transcript events (`updates.ts`).
// What it asks for — permission, a file, the user's input — is decided under Studio's settings
// (`policy.ts`) and, where a person must decide, put to Studio's own cards. Stopping a turn is ACP's
// `session/cancel`, and every question still open is answered as refused.
//
// ⛔ The agent is not confined. It runs its own tools with the user's full rights and asks only when its
// own mode says to, so nothing it asks is a boundary. A turn therefore runs only under the Allow All
// posture and once the user has acknowledged that on the connection (`refuseTurn`); the session is
// pinned to the agent's most-asking mode, and an agent that leaves it has its turn stopped; and what it
// does without asking is audited as such, and marked in the transcript as having run outside any
// sandbox. Sandboxing the agent process itself is the follow-up that would let the gate relax.
//
// ⛔ Only the stable ACP v1 surface is used: no ACP v2, no draft Subagent Sessions, nothing behind the
// SDK's `unstable` entry point. Session forking and model listing are not part of it, so a fork starts
// a new session and models are learnt from a session's own options.

import { mkdirSync, realpathSync } from 'node:fs';
import { type FileHandle, open, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute } from 'node:path';
import { type ResolvedCommand, resolveAgentCommand } from './agent-command';
import {
  type AgentLaunch,
  type AgentProcess,
  AUTH_REQUIRED,
  type ConnectionHandlers,
  METHOD_NOT_FOUND,
  RpcError,
} from './connection';
import { elicit, type ElicitationResult, type FieldQuestion } from './elicitation';
import {
  type AgentMode,
  auditSource,
  CHANGE_FILES,
  chooseAskingMode,
  chooseOption,
  type Decision,
  decideChange,
  decideToolCall,
  permissionName,
  type PermissionOption,
  refuseTurn,
  refuseWriteOutsideArea,
  type ToolRequest,
} from './policy';
import { promptBlocks } from './prompt';
import {
  type Answer,
  type HarnessMessage,
  type HarnessModel,
  type HostMessage,
  PROTOCOL_VERSION,
  type Request,
  type StudioTool,
  type TurnRequest,
} from './protocol';
import type { StudioMcpServer, StudioToolBridge } from './studio-mcp';
import {
  type ContextUsage,
  record,
  records,
  type SlashCommand,
  text,
  UpdateTranslator,
} from './updates';

/**
 * The ACP protocol version this harness speaks: the stable v1.
 */
export const ACP_PROTOCOL_VERSION: number = 1;

/**
 * The environment variable the stdio relay reads the tool server's URL from.
 */
export const RELAY_URL_VARIABLE: string = 'STUDIO_MCP_URL';

/**
 * The environment variable the stdio relay reads the tool server's token from.
 */
export const RELAY_TOKEN_VARIABLE: string = 'STUDIO_MCP_TOKEN';

/**
 * The name Studio's tools are given to the agent under.
 */
const STUDIO_SERVER: string = 'studio';

/**
 * How many of the agent's last diagnostic lines are kept, to say why it stopped.
 */
const STDERR_LINES: number = 5;

/**
 * The model id a connection uses to leave the choice to the agent.
 */
export const DEFAULT_MODEL: string = 'default';

/**
 * The tool kinds that change something: a command, or a file. One that completes without the agent
 * having asked is audited as such.
 */
const ACTING_KINDS: ReadonlySet<string> = new Set<string>(['execute', 'edit', 'delete', 'move']);

/**
 * The longest permission detail a card shows; an agent's command or title past it is cut.
 */
const MAX_DETAIL_LENGTH: number = 2000;

/**
 * Names that suggest a file holds secrets, so reading one is audited.
 */
const SECRET_FILE: RegExp =
  /^(\.env(\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials(\.json)?|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|keystore|jks))$/i;

/**
 * Folders whose files are secrets, so reading one is audited.
 */
const SECRET_FOLDER: RegExp =
  /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.azure|\.config[\\/]gcloud)([\\/]|$)/i;

/**
 * How much an agent may do in one turn before it is stopped. An agent is a program Studio does not
 * control, and one that floods the transcript or the user with questions is stopped rather than
 * served.
 */
export interface HarnessLimits {
  /**
   * Gets the most `session/update` notifications a turn takes.
   */
  readonly updates: number;

  /**
   * Gets the most permission requests a turn takes.
   */
  readonly permissions: number;

  /**
   * Gets the most elicitations a turn takes.
   */
  readonly elicitations: number;

  /**
   * Gets the largest file the agent may read through Studio, in bytes.
   */
  readonly readBytes: number;
}

/**
 * The limits a harness runs with unless told otherwise.
 */
export const DEFAULT_LIMITS: HarnessLimits = {
  updates: 20_000,
  permissions: 100,
  elicitations: 10,
  readBytes: 10 * 1024 * 1024,
};

/**
 * What a {@link AcpHarness} is built from.
 */
export interface AcpHarnessOptions {
  /**
   * Sends one protocol message to Studio.
   * @param message The message.
   */
  send(message: HarnessMessage): void;

  /**
   * Starts an agent; `spawnAgent` outside tests.
   * @param launch How to start it.
   * @param handlers What the connection tells its owner.
   * @param onStderr Receives the agent's diagnostic output.
   * @returns Returns the process.
   */
  spawn(
    launch: AgentLaunch,
    handlers: ConnectionHandlers,
    onStderr: (line: string) => void,
  ): AgentProcess;

  /**
   * Starts the loopback server that gives the agent Studio's tools; `startStudioMcpServer` outside
   * tests.
   * @param bridge How the server reaches Studio.
   * @returns Returns the server.
   */
  startTools(bridge: StudioToolBridge): Promise<StudioMcpServer>;

  /**
   * Gets how an agent that speaks MCP only over stdio reaches the tool server: this harness's own entry
   * point, run as a relay.
   */
  readonly relay: { readonly command: string; readonly args: readonly string[] };

  /**
   * Gets the environment agents run with and are found on.
   */
  readonly env: Readonly<Record<string, string | undefined>>;

  /**
   * Writes a diagnostic line, which Studio keeps in its log.
   * @param message The line.
   */
  note(message: string): void;

  /**
   * Decides whether a turn may run at all; {@link refuseTurn} outside tests, which replace it only to
   * exercise the permission flow the gate keeps unreachable today.
   * @param turn The turn.
   * @param acknowledged Whether the user acknowledged the agent runs with their full rights.
   * @returns Returns why the turn is refused, or null when it may run.
   */
  gate?(turn: TurnRequest, acknowledged: boolean): string | null;

  /**
   * Gets the limits to run with; {@link DEFAULT_LIMITS} when omitted.
   */
  readonly limits?: Partial<HarnessLimits>;
}

/**
 * A question Studio owes this harness an answer to.
 */
interface Awaiting {
  /**
   * Gets the run the question belongs to.
   */
  readonly requestId: string;

  /**
   * Gets what was asked, so a stopped turn can answer it as refused.
   */
  readonly kind: Request['kind'];

  /**
   * Settles the question.
   */
  readonly resolve: (answer: Answer) => void;
}

/**
 * The turn in flight.
 */
interface Running {
  /**
   * Gets the turn.
   */
  readonly turn: TurnRequest;

  /**
   * Gets whether the turn has been stopped, by Studio or by this harness.
   */
  cancelled: boolean;

  /**
   * Gets why this harness stopped the turn, or null when it did not: the turn then fails with it.
   */
  stopped: string | null;

  /**
   * Gets the file contents a change the user (or their settings) allowed this turn would write, keyed
   * by path and text, so the write that carries out that exact change is not put to them again — and
   * a write of anything else is.
   */
  readonly grantedWrites: Set<string>;

  /**
   * Gets the tool calls the agent asked permission for.
   */
  readonly asked: Set<string>;

  /**
   * Counts what the agent has sent this turn, against {@link HarnessLimits}.
   */
  readonly counts: { updates: number; permissions: number; elicitations: number };
}

/**
 * What the harness knows of one tool call, from the updates that named it.
 */
interface ToolCallInfo {
  /**
   * Gets its kind.
   */
  kind: string;

  /**
   * Gets its title.
   */
  title: string;

  /**
   * Gets its raw input, when it has reported one.
   */
  rawInput: unknown;

  /**
   * Gets the files it names.
   */
  readonly paths: Set<string>;

  /**
   * Gets the diffs it last reported: what a change would write to each file.
   */
  diffs: Record<string, unknown>[];
}

/**
 * Why a tool call the agent asked about was allowed, kept until it completes for the audit record.
 */
interface Allowed {
  /**
   * Gets the permission it was decided under.
   */
  readonly name: string;

  /**
   * Gets what it did.
   */
  readonly detail: string;

  /**
   * Gets why it was allowed.
   */
  readonly source: string;
}

/**
 * The mode a session is pinned to, by whichever means the agent offers modes.
 */
type PinnedMode =
  | { readonly by: 'mode'; readonly id: string }
  | { readonly by: 'option'; readonly configId: string; readonly id: string };

/**
 * Describes an error for a message.
 * @param error The error.
 * @returns Returns its message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Cuts text to a length, marking the cut.
 * @param value The text.
 * @param limit The longest it may be.
 * @returns Returns the text, cut when it was longer.
 */
function clamp(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/**
 * Keys a granted write by its file and its text.
 * @param path The file.
 * @param content The text.
 * @returns Returns the key.
 */
function writeKey(path: string, content: string): string {
  return `${path}\u0000${content}`;
}

/**
 * Hosts one ACP agent for Studio.
 */
export class AcpHarness {
  /**
   * The options the harness was built with.
   */
  private readonly options: AcpHarnessOptions;

  /**
   * The limits it runs with.
   */
  private readonly limits: HarnessLimits;

  /**
   * The questions Studio owes answers to, by call id.
   */
  private readonly awaiting: Map<string, Awaiting> = new Map<string, Awaiting>();

  /**
   * Counts questions asked, so each gets its own correlation id.
   */
  private calls: number = 0;

  /**
   * The turn in flight, or null between turns.
   */
  private running: Running | null = null;

  /**
   * The running agent, or null before the first turn and after it stops.
   */
  private agent: AgentProcess | null = null;

  /**
   * The command line the running agent was started from, so a change of command restarts it.
   */
  private agentLine: string | null = null;

  /**
   * The running agent's name, for messages.
   */
  private agentName: string = 'The agent';

  /**
   * The capabilities the running agent declared at `initialize`.
   */
  private capabilities: Record<string, unknown> = {};

  /**
   * The agent's last diagnostic lines.
   */
  private stderr: string[] = [];

  /**
   * The open session, or null when none is.
   */
  private sessionId: string | null = null;

  /**
   * The folder the open session runs in.
   */
  private sessionCwd: string | null = null;

  /**
   * Studio's instructions as the session last heard them, or null when it has heard none.
   */
  private instructions: string | null = null;

  /**
   * The session's configuration options, as the agent last reported them.
   */
  private configOptions: Record<string, unknown>[] = [];

  /**
   * The mode the session is pinned to, or null when the agent offers none.
   */
  private pinned: PinnedMode | null = null;

  /**
   * The mode the agent last said the session is in, or null when it has said nothing.
   */
  private currentMode: string | null = null;

  /**
   * Whether a session is being loaded, during which the agent replays its history: the transcript
   * already shows it, so the replay is not shown again.
   */
  private loading: boolean = false;

  /**
   * Translates the session's updates into Studio's events.
   */
  private readonly translator: UpdateTranslator;

  /**
   * The commands last reported to Studio, so an unchanged set is not reported again.
   */
  private reportedCommands: string | null = null;

  /**
   * The tool calls the agent has announced this turn, by id.
   */
  private readonly toolCalls: Map<string, ToolCallInfo> = new Map<string, ToolCallInfo>();

  /**
   * The tool calls this harness allowed, by id, for the audit record written when they complete.
   */
  private readonly allowed: Map<string, Allowed> = new Map<string, Allowed>();

  /**
   * The server that gives the agent Studio's tools, started with the first session.
   */
  private tools: StudioMcpServer | null = null;

  /**
   * Initializes a new instance of the {@link AcpHarness} class.
   * @param options What the harness is built from.
   */
  public constructor(options: AcpHarnessOptions) {
    this.options = options;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.translator = new UpdateTranslator((event: Record<string, unknown>): void =>
      this.options.send({ type: 'event', event }),
    );
  }

  /**
   * Handles one message from Studio.
   * @param message The message.
   */
  public receive(message: HostMessage): void {
    switch (message.type) {
      case 'initialize':
        this.options.send({
          type: 'ready',
          capabilities: {
            protocolVersion: PROTOCOL_VERSION,
            // ⛔ Must match the manifest, or Studio refuses the harness.
            sessionModel: 'live-harness',
            answers: ['discover'],
            // Declared before any agent is known; one that takes no images is told one was attached.
            images: true,
            efforts: [],
            resumable: true,
          },
        });
        break;
      case 'turn.start':
        void this.runTurn(message.turn);
        break;
      case 'answer': {
        const waiting: Awaiting | undefined = this.awaiting.get(message.callId);
        this.awaiting.delete(message.callId);
        waiting?.resolve(message.answer);
        break;
      }
      case 'turn.abort':
        this.stopTurn(null);
        break;
      case 'discover':
        this.options.send({
          type: 'models',
          discoveryId: message.discoveryId,
          models: this.models(),
          ...(this.modelOption() === undefined
            ? {
                detail:
                  'This agent chooses its own model. If it offers a choice, the models appear here ' +
                  'once it has run a conversation.',
              }
            : {}),
        });
        break;
      case 'steer':
      case 'remote-control':
        // Both declined at the handshake.
        break;
    }
  }

  /**
   * Stops the agent and the tool server; Studio has closed the pipe.
   */
  public close(): void {
    this.agent?.stop();
    this.agent = null;
    this.tools?.close();
    this.tools = null;
  }

  /**
   * Runs one turn.
   * @param turn The turn envelope.
   */
  public async runTurn(turn: TurnRequest): Promise<void> {
    const running: Running = {
      turn,
      cancelled: false,
      stopped: null,
      grantedWrites: new Set<string>(),
      asked: new Set<string>(),
      counts: { updates: 0, permissions: 0, elicitations: 0 },
    };
    this.running = running;
    try {
      const refusal: string | null = (this.options.gate ?? refuseTurn)(
        turn,
        turn.providerSettings['unsandboxedAgentAcknowledged'] === true,
      );
      if (refusal !== null) {
        throw new Error(refusal);
      }
      const resolved: ResolvedCommand | { readonly error: string } = resolveAgentCommand(
        turn.providerSettings['connectionKind'],
        turn.providerSettings['agentCommand'],
        this.options.env,
      );
      if ('error' in resolved) {
        throw new Error(resolved.error);
      }
      const agent: AgentProcess = await this.ensureAgent(resolved, turn);
      // Asked every turn, so an edit to a prompt profile or a skill applies from the next message.
      const offer: Answer = await this.ask(turn.requestId, { kind: 'tools' });
      const instructions: string = offer.kind === 'tools' ? offer.systemPrompt : '';
      const sessionId: string = await this.ensureSession(agent, turn);
      await this.pinMode(agent, sessionId);
      await this.chooseModel(agent, sessionId, turn.model);
      if (running.cancelled) {
        this.finish(running);
        return;
      }
      const promptCapabilities: Record<string, unknown> = record(
        this.capabilities['promptCapabilities'],
      );
      const response: Record<string, unknown> = record(
        await agent.connection.request('session/prompt', {
          sessionId,
          prompt: promptBlocks(
            turn,
            instructions === this.instructions ? null : instructions,
            promptCapabilities['image'] === true,
          ),
        }),
      );
      this.instructions = instructions;
      const stopReason: string = text(response, 'stopReason');
      if (stopReason === 'refusal') {
        this.emit({
          requestId: turn.requestId,
          kind: 'text',
          delta: '\n\n(The agent declined to continue.)',
        });
      } else if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') {
        this.emit({
          requestId: turn.requestId,
          kind: 'text',
          delta: '\n\n(The agent stopped because it reached its limit for one turn.)',
        });
      }
      this.finish(running);
    } catch (error: unknown) {
      this.translator.closeOpenCalls(turn.requestId);
      this.options.send({
        type: 'turn.failed',
        requestId: turn.requestId,
        error: running.stopped ?? this.explain(error),
      });
    } finally {
      if (this.running === running) {
        this.running = null;
      }
      this.toolCalls.clear();
      this.allowed.clear();
    }
  }

  /**
   * Ends a turn the agent finished: as failed, when this harness stopped it, or as completed.
   * @param running The turn.
   */
  private finish(running: Running): void {
    if (running.stopped !== null) {
      throw new Error(running.stopped);
    }
    this.complete(running.turn);
  }

  /**
   * Finishes a turn: closes rows the agent left open, reports usage and commands, and tells Studio.
   * @param turn The turn.
   */
  private complete(turn: TurnRequest): void {
    this.translator.closeOpenCalls(turn.requestId);
    const usage: ContextUsage | null = this.translator.usage;
    // Reported once: a turn whose agent says nothing of its usage reports none, rather than the last.
    this.translator.usage = null;
    const used: number = usage?.used ?? 0;
    if (usage !== null && used > 0) {
      this.emit({
        requestId: turn.requestId,
        kind: 'usage',
        inputTokens: used,
        outputTokens: 0,
        costUsd: usage.costUsd,
        ...(usage.size > 0 ? { contextWindow: usage.size } : {}),
      });
    }
    this.reportCommands(turn);
    this.options.send({
      type: 'turn.completed',
      requestId: turn.requestId,
      sessionId: this.sessionId,
    });
  }

  /**
   * Reports the agent's slash commands to Studio when they have changed.
   * @param turn The turn they are reported with.
   */
  private reportCommands(turn: TurnRequest): void {
    const commands: readonly SlashCommand[] | null = this.translator.commands;
    if (commands === null) {
      return;
    }
    const key: string = JSON.stringify(commands);
    if (key === this.reportedCommands) {
      return;
    }
    this.reportedCommands = key;
    this.emit({
      requestId: turn.requestId,
      kind: 'commands',
      agentSessionId: turn.agentSessionId,
      commands,
    });
  }

  /**
   * Stops the turn in flight: ACP's cancel for the session, and every question still open answered as
   * refused, which the protocol requires of a client that cancels.
   * @param reason Why this harness stopped it, which the turn then fails with; null when Studio did.
   */
  private stopTurn(reason: string | null): void {
    const running: Running | null = this.running;
    if (running === null || running.cancelled) {
      return;
    }
    running.cancelled = true;
    running.stopped = reason;
    if (reason !== null) {
      this.options.note(`stopped the turn: ${reason}`);
    }
    for (const [callId, waiting] of this.awaiting) {
      if (waiting.requestId === running.turn.requestId) {
        this.awaiting.delete(callId);
        waiting.resolve(refusal(waiting.kind));
      }
    }
    if (this.agent !== null && this.sessionId !== null) {
      this.agent.connection.notify('session/cancel', { sessionId: this.sessionId });
    }
  }

  /**
   * Starts the agent, unless it is already running from the same command. A different command — the
   * user changed the connection's — stops the old agent, and its session with it.
   * @param resolved The agent's command.
   * @param turn The turn that needs it.
   * @returns Returns the agent.
   */
  private async ensureAgent(resolved: ResolvedCommand, turn: TurnRequest): Promise<AgentProcess> {
    if (this.agent !== null && this.agentLine === resolved.line) {
      return this.agent;
    }
    if (this.agent !== null) {
      this.options.note(`agent command changed to \`${resolved.line}\`; restarting the agent`);
      this.retire();
    }
    // ⚠️ The agent inherits Studio's environment, as a program the user started from a terminal would:
    // it needs their PATH, their home and their sign-in. That includes any secrets the environment
    // holds, which is part of why it runs only once the user has acknowledged its full rights. The one
    // exception is the switch that makes Studio's own binary behave as Node, which is not the agent's.
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.options.env)) {
      if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') {
        env[key] = value;
      }
    }
    this.stderr = [];
    const agent: AgentProcess = this.options.spawn(
      { command: resolved.command, args: resolved.args, cwd: turn.workspaceRoot ?? homedir(), env },
      {
        onNotification: (method: string, params: unknown): void =>
          this.onNotification(method, params),
        onRequest: (method: string, params: unknown): Promise<unknown> =>
          this.onRequest(method, params),
        onClose: (error: Error | null): void => {
          if (this.agent !== agent) {
            return;
          }
          this.options.note(`agent closed${error === null ? '' : `: ${error.message}`}`);
          this.agent = null;
          this.agentLine = null;
          this.resetSession();
        },
      },
      (line: string): void => {
        this.options.note(`agent: ${line}`);
        this.stderr = [...this.stderr, line].slice(-STDERR_LINES);
      },
    );
    this.agent = agent;
    this.agentLine = resolved.line;
    this.agentName = resolved.name;
    try {
      const response: Record<string, unknown> = record(
        await agent.connection.request('initialize', {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            // Files the agent asks Studio to read and write, so those writes are held to the write
            // area. It can still write with its own tools; see the file comment.
            fs: { readTextFile: true, writeTextFile: true },
            // No terminal: the agent runs its own commands.
            terminal: false,
            elicitation: { form: {} },
          },
          clientInfo: {
            name: 'onixlabs-studio',
            title: 'ONIXLabs Studio',
            version: PROTOCOL_VERSION,
          },
        }),
      );
      if (response['protocolVersion'] !== ACP_PROTOCOL_VERSION) {
        throw new Error(
          `${resolved.name} speaks version ${String(response['protocolVersion'])} of the Agent ` +
            `Client Protocol, and this plugin speaks version ${ACP_PROTOCOL_VERSION}.`,
        );
      }
      this.capabilities = record(response['agentCapabilities']);
    } catch (error: unknown) {
      this.retire();
      throw new Error(`${resolved.name} could not start: ${this.explain(error)}`, { cause: error });
    }
    return agent;
  }

  /**
   * Opens the session a turn runs in, unless one is open in the same folder: the persisted one the
   * envelope names, loaded when the agent can, or a new one.
   * @param agent The agent.
   * @param turn The turn.
   * @returns Returns the session id.
   */
  private async ensureSession(agent: AgentProcess, turn: TurnRequest): Promise<string> {
    const cwd: string = turn.workspaceRoot ?? homedir();
    if (this.sessionId !== null && this.sessionCwd === cwd) {
      return this.sessionId;
    }
    this.resetSession();
    this.tools ??= await this.options.startTools(this.bridge());
    const mcpServers: Record<string, unknown>[] = [this.studioServer(this.tools)];
    let sessionId: string | null = null;
    let response: Record<string, unknown> = {};
    const resume: string | null = turn.resumeSessionId;
    if (resume !== null && turn.forkSession) {
      // Stable ACP cannot fork a session, and loading the original would add to it.
      this.options.note('forking a session is not part of ACP v1; starting a new session instead');
    } else if (resume !== null && this.capabilities['loadSession'] === true) {
      this.loading = true;
      try {
        response = record(
          await agent.connection.request('session/load', { sessionId: resume, cwd, mcpServers }),
        );
        sessionId = resume;
      } catch (error: unknown) {
        this.options.note(
          `could not load session ${resume}: ${messageOf(error)}; starting a new one`,
        );
      } finally {
        this.loading = false;
      }
    }
    if (sessionId === null) {
      response = record(await agent.connection.request('session/new', { cwd, mcpServers }));
      sessionId = text(response, 'sessionId');
      if (sessionId.length === 0) {
        throw new Error(`${this.agentName} did not open a session.`);
      }
    }
    this.sessionId = sessionId;
    this.sessionCwd = cwd;
    this.configOptions = records(response, 'configOptions');
    this.choosePinnedMode(record(response['modes']));
    this.emit({ requestId: turn.requestId, kind: 'session', sessionId });
    return sessionId;
  }

  /**
   * Chooses the mode a new or loaded session is pinned to: the agent's most-asking one, offered as a
   * session mode or as a `mode` configuration option.
   * @param modes The session's modes, as `session/new` or `session/load` reported them.
   * @throws Throws when every mode the agent offers acts without asking.
   */
  private choosePinnedMode(modes: Record<string, unknown>): void {
    const available: AgentMode[] = records(modes, 'availableModes').map(
      (mode: Record<string, unknown>): AgentMode => ({
        id: text(mode, 'id'),
        name: text(mode, 'name'),
      }),
    );
    if (available.length > 0) {
      const current: string = text(modes, 'currentModeId');
      const id: string | null = chooseAskingMode(available, current);
      if (id === null) {
        throw new Error(
          `${this.agentName} only offers modes that act without asking, so it doesn't run.`,
        );
      }
      this.pinned = { by: 'mode', id };
      this.currentMode = current;
      return;
    }
    const option: Record<string, unknown> | undefined = this.modeOption();
    if (option !== undefined) {
      const values: AgentMode[] = selectValues(option).map(
        (value: Record<string, unknown>): AgentMode => ({
          id: text(value, 'value'),
          name: text(value, 'name'),
        }),
      );
      const current: string = text(option, 'currentValue');
      const id: string | null = chooseAskingMode(values, current);
      if (id === null) {
        throw new Error(
          `${this.agentName} only offers modes that act without asking, so it doesn't run.`,
        );
      }
      this.pinned = { by: 'option', configId: text(option, 'id'), id };
      this.currentMode = current;
    }
  }

  /**
   * Puts the session in its pinned mode, when it is not already: at the start of every turn, so a
   * mode the agent moved to between turns does not carry into the next one.
   * @param agent The agent.
   * @param sessionId The session.
   */
  private async pinMode(agent: AgentProcess, sessionId: string): Promise<void> {
    const pinned: PinnedMode | null = this.pinned;
    if (pinned === null || this.currentMode === pinned.id) {
      return;
    }
    if (pinned.by === 'mode') {
      await agent.connection.request('session/set_mode', { sessionId, modeId: pinned.id });
    } else {
      const response: Record<string, unknown> = record(
        await agent.connection.request('session/set_config_option', {
          sessionId,
          configId: pinned.configId,
          value: pinned.id,
        }),
      );
      if (Array.isArray(response['configOptions'])) {
        this.configOptions = records(response, 'configOptions');
      }
    }
    this.currentMode = pinned.id;
  }

  /**
   * Learns the session's mode from the agent, and stops the turn when the agent left the pinned one.
   * @param mode The mode the agent says the session is now in.
   */
  private modeChanged(mode: string): void {
    this.currentMode = mode;
    if (this.pinned !== null && mode !== this.pinned.id) {
      this.stopTurn(
        `${this.agentName} switched itself to its "${mode}" mode, which Studio didn't choose, so ` +
          'Studio stopped the turn.',
      );
    }
  }

  /**
   * Describes Studio's tool server for the agent: by URL to an agent that speaks MCP over HTTP, and
   * otherwise as the stdio relay, which every ACP agent can run.
   * @param tools The server.
   * @returns Returns the MCP server description.
   */
  private studioServer(tools: StudioMcpServer): Record<string, unknown> {
    if (record(this.capabilities['mcpCapabilities'])['http'] === true) {
      return {
        type: 'http',
        name: STUDIO_SERVER,
        url: tools.url,
        headers: [{ name: 'Authorization', value: `Bearer ${tools.token}` }],
      };
    }
    return {
      name: STUDIO_SERVER,
      command: this.options.relay.command,
      args: [...this.options.relay.args],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: RELAY_URL_VARIABLE, value: tools.url },
        { name: RELAY_TOKEN_VARIABLE, value: tools.token },
      ],
    };
  }

  /**
   * Selects the turn's model, when the agent offers a choice of models and the turn names one of them.
   * @param agent The agent.
   * @param sessionId The session.
   * @param model The turn's model.
   */
  private async chooseModel(agent: AgentProcess, sessionId: string, model: string): Promise<void> {
    const option: Record<string, unknown> | undefined = this.modelOption();
    if (option === undefined || model.length === 0 || model === DEFAULT_MODEL) {
      return;
    }
    if (
      text(option, 'currentValue') === model ||
      !this.models().some((candidate: HarnessModel): boolean => candidate.id === model)
    ) {
      return;
    }
    try {
      const response: Record<string, unknown> = record(
        await agent.connection.request('session/set_config_option', {
          sessionId,
          configId: text(option, 'id'),
          value: model,
        }),
      );
      if (Array.isArray(response['configOptions'])) {
        this.configOptions = records(response, 'configOptions');
      }
    } catch (error: unknown) {
      this.options.note(`could not select model ${model}: ${messageOf(error)}`);
    }
  }

  /**
   * Finds the session's model option: a choice the agent reports under the `model` category.
   * @returns Returns the option, or undefined when the agent offers no choice of model.
   */
  private modelOption(): Record<string, unknown> | undefined {
    return this.selectOption('model');
  }

  /**
   * Finds the session's mode option: a choice the agent reports under the `mode` category.
   * @returns Returns the option, or undefined when the agent offers none.
   */
  private modeOption(): Record<string, unknown> | undefined {
    return this.selectOption('mode');
  }

  /**
   * Finds a choice the agent reports among the session's configuration options, by category.
   * @param category The category.
   * @returns Returns the option, or undefined when there is none.
   */
  private selectOption(category: string): Record<string, unknown> | undefined {
    return this.configOptions.find(
      (option: Record<string, unknown>): boolean =>
        option['category'] === category && option['type'] === 'select',
    );
  }

  /**
   * Lists the models the agent offers, from its model option, or the agent's own choice alone.
   * @returns Returns the models.
   */
  private models(): HarnessModel[] {
    const option: Record<string, unknown> | undefined = this.modelOption();
    const models: HarnessModel[] = (option === undefined ? [] : selectValues(option))
      .map((value: Record<string, unknown>): HarnessModel => ({
        id: text(value, 'value'),
        label: text(value, 'name', text(value, 'value')),
      }))
      .filter((model: HarnessModel): boolean => model.id.length > 0);
    return [{ id: DEFAULT_MODEL, label: "Agent's choice" }, ...models];
  }

  /**
   * Handles a notification from the agent.
   * @param method The method.
   * @param params The parameters.
   */
  private onNotification(method: string, params: unknown): void {
    if (method !== 'session/update' || this.loading) {
      return;
    }
    const body: Record<string, unknown> = record(params);
    if (text(body, 'sessionId') !== this.sessionId) {
      return;
    }
    const update: Record<string, unknown> = record(body['update']);
    const kind: string = text(update, 'sessionUpdate');
    if (kind === 'current_mode_update') {
      this.modeChanged(text(update, 'currentModeId'));
      return;
    }
    if (kind === 'config_option_update' && Array.isArray(update['configOptions'])) {
      this.configOptions = records(update, 'configOptions');
      const option: Record<string, unknown> | undefined = this.modeOption();
      if (this.pinned?.by === 'option' && option !== undefined) {
        this.modeChanged(text(option, 'currentValue'));
      }
      return;
    }
    const running: Running | null = this.running;
    if (running === null) {
      // Between turns only the agent's commands are kept, for the next turn to report.
      if (kind === 'available_commands_update') {
        this.translator.translate('', update);
      }
      return;
    }
    running.counts.updates += 1;
    if (running.counts.updates > this.limits.updates) {
      this.stopTurn(
        `${this.agentName} sent more updates than one turn can hold, so Studio stopped it.`,
      );
      return;
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.track(running, update);
    }
    this.translator.translate(running.turn.requestId, update);
  }

  /**
   * Remembers what a tool call says of itself, and writes the audit record once it completes: why it
   * was allowed when it was asked about, or that it was never asked about when it changed something.
   * @param running The turn.
   * @param update A `tool_call` or `tool_call_update`.
   */
  private track(running: Running, update: Record<string, unknown>): void {
    const id: string = text(update, 'toolCallId');
    if (id.length === 0) {
      return;
    }
    const info: ToolCallInfo = this.toolCalls.get(id) ?? {
      kind: 'other',
      title: '',
      rawInput: undefined,
      paths: new Set<string>(),
      diffs: [],
    };
    info.kind = text(update, 'kind', info.kind);
    info.title = text(update, 'title', info.title);
    info.rawInput = update['rawInput'] ?? info.rawInput;
    for (const path of changedPaths(update)) {
      info.paths.add(path);
    }
    const diffs: Record<string, unknown>[] = diffsOf(update);
    if (diffs.length > 0) {
      info.diffs = diffs;
    }
    this.toolCalls.set(id, info);
    if (update['status'] !== 'completed') {
      return;
    }
    const allowed: Allowed | undefined = this.allowed.get(id);
    this.allowed.delete(id);
    // Whatever an unconfined agent does to a command or a file ran outside any sandbox. Said in the
    // audit record, which is also what puts the transcript's mark on the call.
    const acting: Record<string, unknown> = ACTING_KINDS.has(info.kind) ? { sandboxed: false } : {};
    if (allowed !== undefined) {
      this.options.send({
        type: 'audit',
        requestId: running.turn.requestId,
        ...allowed,
        toolId: id,
        ...acting,
      });
    } else if (!running.asked.has(id) && ACTING_KINDS.has(info.kind)) {
      this.options.send({
        type: 'audit',
        requestId: running.turn.requestId,
        name: permissionName(info.kind, this.agentName),
        detail: clamp(this.describe(info), MAX_DETAIL_LENGTH),
        source: 'not-asked',
        toolId: id,
        sandboxed: false,
      });
    }
  }

  /**
   * Describes what a tool call does, for an audit record: its command, its files, or its title.
   * @param info The tool call.
   * @returns Returns the description.
   */
  private describe(info: ToolCallInfo): string {
    const command: string | null = commandOf(info.rawInput);
    if (info.kind === 'execute' && command !== null) {
      return command;
    }
    return info.paths.size > 0 ? [...info.paths].join(', ') : info.title;
  }

  /**
   * Answers a request from the agent.
   * @param method The method.
   * @param params The parameters.
   * @returns Returns the result.
   */
  private async onRequest(method: string, params: unknown): Promise<unknown> {
    const body: Record<string, unknown> = record(params);
    switch (method) {
      case 'session/request_permission':
        return { outcome: await this.permission(body) };
      case 'fs/read_text_file':
        return { content: await this.readFile(body) };
      case 'fs/write_text_file':
        await this.writeFile(body);
        return {};
      case 'elicitation/create':
        return this.elicitation(body);
      default:
        throw new RpcError(`${method} is not something Studio offers.`, METHOD_NOT_FOUND);
    }
  }

  /**
   * Gets the turn a request from the agent belongs to: the one in flight, for this session, not
   * stopped.
   * @param body The request's parameters.
   * @returns Returns the turn, or null when the request belongs to none.
   */
  private turnFor(body: Record<string, unknown>): Running | null {
    const running: Running | null = this.running;
    return running === null || running.cancelled || text(body, 'sessionId') !== this.sessionId
      ? null
      : running;
  }

  /**
   * Decides a permission request, asking the user where Studio's settings say to.
   * @param body The request's parameters.
   * @returns Returns the outcome for the agent.
   */
  private async permission(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const cancelled: Record<string, unknown> = { outcome: 'cancelled' };
    const running: Running | null = this.turnFor(body);
    if (running === null) {
      return cancelled;
    }
    running.counts.permissions += 1;
    if (running.counts.permissions > this.limits.permissions) {
      this.stopTurn(
        `${this.agentName} asked for permission more often than one turn allows, so Studio stopped it.`,
      );
      return cancelled;
    }
    const call: Record<string, unknown> = record(body['toolCall']);
    const id: string = text(call, 'toolCallId');
    this.track(running, { ...call, status: null });
    running.asked.add(id);
    const info: ToolCallInfo | undefined = this.toolCalls.get(id);
    const request: ToolRequest = {
      kind: info?.kind ?? 'other',
      title: clamp(info?.title ?? '', MAX_DETAIL_LENGTH),
      command: commandOf(info?.rawInput),
      url: urlOf(info?.rawInput),
      paths: [...(info?.paths ?? [])],
      agent: this.agentName,
    };
    const options: PermissionOption[] = records(body, 'options').map(
      (option: Record<string, unknown>): PermissionOption => ({
        optionId: text(option, 'optionId'),
        kind: text(option, 'kind'),
      }),
    );
    const decision: Decision = decideToolCall(running.turn, request);
    let granted: boolean;
    let source: string = auditSource(decision);
    if (decision.kind === 'decline') {
      this.options.note(`declined: ${decision.reason}`);
      granted = false;
    } else if (decision.kind === 'accept') {
      granted = true;
    } else {
      granted = await this.askFor(running, decision, info?.diffs ?? []);
      source = 'gated-or-auto';
    }
    if (running.cancelled) {
      return cancelled;
    }
    const optionId: string | null = chooseOption(options, granted);
    if (granted && optionId === null) {
      // Only "always" was offered, which would give the agent more than was granted.
      this.options.note('declined: the agent offered no way to allow this once');
      const rejection: string | null = chooseOption(options, false);
      return rejection === null ? cancelled : { outcome: 'selected', optionId: rejection };
    }
    if (optionId === null) {
      return cancelled;
    }
    if (granted && (request.kind === 'edit' || request.kind === 'move')) {
      // Only the exact text of each change allowed is remembered, never a read's or a bare path.
      for (const diff of info?.diffs ?? []) {
        running.grantedWrites.add(writeKey(text(diff, 'path'), text(diff, 'newText')));
      }
    }
    if (granted && (decision.kind !== 'accept' || decision.source !== 'read')) {
      this.allowed.set(id, {
        name: permissionName(request.kind, this.agentName),
        detail: clamp(
          request.command ?? (request.paths.join(', ') || request.title),
          MAX_DETAIL_LENGTH,
        ),
        source,
      });
    }
    return { outcome: 'selected', optionId };
  }

  /**
   * Puts a decision to the user: one card for each file a change rewrites, with its whole diff, or one
   * card for anything else. Every card must be granted.
   * @param running The turn.
   * @param decision The decision, which asks.
   * @param diffs The change's diffs.
   * @returns Returns true when the user granted every card.
   */
  private async askFor(
    running: Running,
    decision: Extract<Decision, { kind: 'ask' }>,
    diffs: readonly Record<string, unknown>[],
  ): Promise<boolean> {
    const cards: Request[] =
      decision.tool === CHANGE_FILES && diffs.length > 0
        ? diffs.map((diff: Record<string, unknown>): Request => ({
            kind: 'permission',
            name: decision.tool,
            detail: text(diff, 'path'),
            change: {
              path: text(diff, 'path'),
              edits: [{ oldText: text(diff, 'oldText'), newText: text(diff, 'newText') }],
            },
          }))
        : [
            {
              kind: 'permission',
              name: decision.tool,
              detail: clamp(decision.detail, MAX_DETAIL_LENGTH),
            },
          ];
    for (const card of cards) {
      const answer: Answer = await this.ask(running.turn.requestId, card);
      if (answer.kind !== 'permission' || !answer.granted || running.cancelled) {
        return false;
      }
    }
    return true;
  }

  /**
   * Reads a file for the agent: a regular file, no larger than the limit, read without blocking.
   * Reading one that looks like it holds secrets is audited.
   * @param body The request's parameters.
   * @returns Returns the text, or the lines asked for.
   */
  private async readFile(body: Record<string, unknown>): Promise<string> {
    const running: Running | null = this.turnFor(body);
    const path: string = text(body, 'path');
    if (running === null) {
      throw new Error('No turn is running.');
    }
    if (!isAbsolute(path)) {
      throw new Error('A file must be named by its absolute path.');
    }
    const handle: FileHandle = await open(path, 'r');
    let content: string;
    try {
      const stats: { isFile(): boolean; size: number } = await handle.stat();
      if (!stats.isFile()) {
        throw new Error('Only a regular file can be read.');
      }
      if (stats.size > this.limits.readBytes) {
        throw new Error(
          `The file is larger than ${this.limits.readBytes} bytes, so it isn't read.`,
        );
      }
      content = await handle.readFile({ encoding: 'utf8' });
    } finally {
      await handle.close();
    }
    if (looksSecret(path)) {
      this.options.send({
        type: 'audit',
        requestId: running.turn.requestId,
        name: 'Read',
        detail: path,
        source: 'not-asked',
      });
    }
    const line: unknown = body['line'];
    const limit: unknown = body['limit'];
    if (typeof line !== 'number' && typeof limit !== 'number') {
      return content;
    }
    const start: number = typeof line === 'number' && line > 0 ? line - 1 : 0;
    const lines: string[] = content.split('\n');
    return lines.slice(start, typeof limit === 'number' ? start + limit : undefined).join('\n');
  }

  /**
   * Writes a file for the agent: inside the write area only, checked again just before the write, and
   * after the user's say-so unless they already allowed this exact change this turn or their settings
   * allow it.
   * @param body The request's parameters.
   */
  private async writeFile(body: Record<string, unknown>): Promise<void> {
    const running: Running | null = this.turnFor(body);
    const path: string = text(body, 'path');
    const content: string = text(body, 'content');
    if (running === null) {
      throw new Error('No turn is running.');
    }
    if (!isAbsolute(path)) {
      throw new Error('A file must be named by its absolute path.');
    }
    const decision: Decision = decideChange(running.turn, [path], CHANGE_FILES);
    if (decision.kind === 'decline') {
      throw new Error(decision.reason);
    }
    let source: string = auditSource(decision);
    if (decision.kind === 'ask' && !running.grantedWrites.has(writeKey(path, content))) {
      const answer: Answer = await this.ask(running.turn.requestId, {
        kind: 'permission',
        name: CHANGE_FILES,
        detail: path,
        change: { path, edits: [{ oldText: await this.currentText(path), newText: content }] },
      });
      if (answer.kind !== 'permission' || !answer.granted || running.cancelled) {
        throw new Error('The user did not allow this write.');
      }
      source = 'gated-or-auto';
    }
    // Checked again at the last moment: a link swapped in while the user was deciding must not carry
    // the write outside the area.
    mkdirSync(dirname(path), { recursive: true });
    const outside: string | null = refuseWriteOutsideArea(running.turn, path);
    if (outside !== null) {
      throw new Error(outside);
    }
    await writeFile(path, content, 'utf8');
    this.options.send({
      type: 'audit',
      requestId: running.turn.requestId,
      name: CHANGE_FILES,
      detail: path,
      source,
    });
  }

  /**
   * Reads a file's current text for a card's diff, within the read limit.
   * @param path The file.
   * @returns Returns its text, or empty when it does not exist or cannot be shown.
   */
  private async currentText(path: string): Promise<string> {
    try {
      const real: string = realpathSync(path);
      const handle: FileHandle = await open(real, 'r');
      try {
        const stats: { isFile(): boolean; size: number } = await handle.stat();
        return stats.isFile() && stats.size <= this.limits.readBytes
          ? await handle.readFile({ encoding: 'utf8' })
          : '';
      } finally {
        await handle.close();
      }
    } catch {
      return '';
    }
  }

  /**
   * Puts an agent's request for input to the user.
   * @param body The request's parameters.
   * @returns Returns the answer for the agent.
   */
  private async elicitation(body: Record<string, unknown>): Promise<ElicitationResult> {
    const running: Running | null = this.turnFor(body);
    if (running === null) {
      return { action: 'cancel' };
    }
    running.counts.elicitations += 1;
    if (running.counts.elicitations > this.limits.elicitations) {
      return { action: 'decline' };
    }
    const result: ElicitationResult = await elicit(
      body,
      async (question: FieldQuestion): Promise<string | null> => {
        const answer: Answer = await this.ask(running.turn.requestId, {
          kind: 'input',
          question: question.question,
          choices: question.choices,
          ...(question.selection === 'multiple' ? { selection: 'multiple' as const } : {}),
        });
        return answer.kind === 'input' ? answer.answer : null;
      },
      this.agentName,
    );
    return running.cancelled ? { action: 'cancel' } : result;
  }

  /**
   * Builds how the tool server reaches Studio: through the turn in flight.
   * @returns Returns the bridge.
   */
  private bridge(): StudioToolBridge {
    return {
      describe: async (): Promise<readonly StudioTool[]> => {
        const running: Running | null = this.running;
        if (running === null) {
          return [];
        }
        const answer: Answer = await this.ask(running.turn.requestId, { kind: 'tools' });
        return answer.kind === 'tools' ? answer.tools : [];
      },
      invoke: async (
        name: string,
        input: unknown,
      ): Promise<{ result: string | null; error: string | null }> => {
        const running: Running | null = this.running;
        if (running === null) {
          return { result: null, error: 'No turn is running, so Studio cannot run the tool.' };
        }
        const answer: Answer = await this.ask(running.turn.requestId, {
          kind: 'tool',
          name,
          input,
        });
        return answer.kind === 'tool'
          ? { result: answer.result, error: answer.error }
          : { result: null, error: 'Studio did not run the tool.' };
      },
    };
  }

  /**
   * Asks Studio a blocking question and resolves with its answer.
   * @param requestId The run the question belongs to.
   * @param request The question.
   * @returns Returns the answer.
   */
  private ask(requestId: string, request: Request): Promise<Answer> {
    this.calls += 1;
    const callId: string = `call-${this.calls}`;
    return new Promise<Answer>((resolve: (answer: Answer) => void): void => {
      this.awaiting.set(callId, { requestId, kind: request.kind, resolve });
      this.options.send({ type: 'request', callId, requestId, request });
    });
  }

  /**
   * Sends one of Studio's transcript events.
   * @param event The event.
   */
  private emit(event: Record<string, unknown>): void {
    this.options.send({ type: 'event', event });
  }

  /**
   * Words an error for the user, saying what to do when the agent needs them to sign in, and adding
   * what the agent last said when it stopped.
   * @param error The error.
   * @returns Returns the message.
   */
  private explain(error: unknown): string {
    if (error instanceof RpcError && error.code === AUTH_REQUIRED) {
      return (
        `${this.agentName} needs you to sign in. Run it once in a terminal and sign in, then try ` +
        'again.'
      );
    }
    const message: string = messageOf(error);
    return this.stderr.length > 0 && this.agent === null
      ? `${message} It last said: ${this.stderr.join(' ')}`
      : message;
  }

  /**
   * Stops the agent and forgets its session.
   */
  private retire(): void {
    const agent: AgentProcess | null = this.agent;
    this.agent = null;
    this.agentLine = null;
    agent?.stop();
    this.resetSession();
  }

  /**
   * Forgets the open session.
   */
  private resetSession(): void {
    this.sessionId = null;
    this.sessionCwd = null;
    this.instructions = null;
    this.configOptions = [];
    this.pinned = null;
    this.currentMode = null;
    this.reportedCommands = null;
  }
}

/**
 * The answer that stands for a question nobody will answer, because the turn was stopped.
 * @param kind What was asked.
 * @returns Returns the refusal.
 */
function refusal(kind: Request['kind']): Answer {
  switch (kind) {
    case 'permission':
      return { kind: 'permission', granted: false };
    case 'input':
      return { kind: 'input', answer: null };
    case 'edit-decision':
      return { kind: 'edit-decision', decision: 'no' };
    case 'credential':
      return { kind: 'credential', apiKey: null };
    case 'tools':
      return { kind: 'tools', tools: [], systemPrompt: '' };
    case 'tool':
      return { kind: 'tool', result: null, error: 'The turn was stopped.' };
  }
}

/**
 * Lists the values of a select option, flattening grouped ones.
 * @param option The option.
 * @returns Returns the values.
 */
function selectValues(option: Record<string, unknown>): Record<string, unknown>[] {
  return records(option, 'options').flatMap(
    (entry: Record<string, unknown>): Record<string, unknown>[] =>
      Array.isArray(entry['options']) ? records(entry, 'options') : [entry],
  );
}

/**
 * Lists a tool call's diffs.
 * @param call The tool call.
 * @returns Returns the diffs that name a file.
 */
function diffsOf(call: Record<string, unknown>): Record<string, unknown>[] {
  return records(call, 'content').filter(
    (item: Record<string, unknown>): boolean =>
      item['type'] === 'diff' && text(item, 'path').length > 0,
  );
}

/**
 * Lists the files a tool call says it touches: its locations and its diffs.
 * @param call The tool call.
 * @returns Returns the paths.
 */
function changedPaths(call: Record<string, unknown>): string[] {
  return [
    ...records(call, 'locations').map((location: Record<string, unknown>): string =>
      text(location, 'path'),
    ),
    ...diffsOf(call).map((item: Record<string, unknown>): string => text(item, 'path')),
  ].filter((path: string): boolean => path.length > 0);
}

/**
 * Reads the command an `execute` call runs from its raw input: a string, or a list of words.
 * @param rawInput The call's raw input.
 * @returns Returns the command, or null when it names none.
 */
export function commandOf(rawInput: unknown): string | null {
  const command: unknown = record(rawInput)['command'];
  if (typeof command === 'string' && command.trim().length > 0) {
    return command;
  }
  if (
    Array.isArray(command) &&
    command.every((word: unknown): boolean => typeof word === 'string')
  ) {
    return command.length > 0 ? (command as string[]).join(' ') : null;
  }
  return null;
}

/**
 * Reads the URL a `fetch` call fetches from its raw input.
 * @param rawInput The call's raw input.
 * @returns Returns the URL, or null when it names none.
 */
function urlOf(rawInput: unknown): string | null {
  const url: unknown = record(rawInput)['url'];
  return typeof url === 'string' && url.length > 0 ? url : null;
}

/**
 * Determines whether a file looks like it holds secrets: by its name, or by the folder it is in.
 * @param path The file.
 * @returns Returns true when reading it should be audited.
 */
export function looksSecret(path: string): boolean {
  return SECRET_FILE.test(basename(path)) || SECRET_FOLDER.test(dirname(path));
}
