// The harness: an ACP client on one side, Studio's agent protocol on the other.
//
// Studio sends a turn; this starts the agent the connection names (once, and keeps it), opens an ACP
// session in the workspace (once, and keeps it — this is a `live-harness`), and sends the turn as a
// `session/prompt`. What the agent streams back becomes Studio's transcript events (`updates.ts`).
// What it asks for — permission, a file, the user's input — is decided under Studio's settings
// (`policy.ts`) and, where a person must decide, put to Studio's own cards. Stopping a turn is ACP's
// `session/cancel`, and every question still open is answered as refused.
//
// ⛔ Only the stable ACP v1 surface is used: no ACP v2, no draft Subagent Sessions, nothing behind the
// SDK's `unstable` entry point. Session forking and model listing are not part of it, so a fork starts
// a new session and models are learnt from a session's own options.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute } from 'node:path';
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
  auditSource,
  chooseOption,
  type Decision,
  decideFileChange,
  decideToolCall,
  permissionName,
  type PermissionOption,
  refuseWriteOutsideArea,
  withholdsBuiltInTools,
} from './policy';
import { promptBlocks } from './prompt';
import {
  type Answer,
  type HarnessMessage,
  type HarnessModel,
  type HostMessage,
  type ProposedChange,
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
   * Gets whether Studio stopped it.
   */
  cancelled: boolean;

  /**
   * Gets the files the user already allowed the agent to change this turn, so the write that carries
   * the change out is not put to them a second time.
   */
  readonly grantedPaths: Set<string>;
}

/**
 * Why a tool call the agent asked about was allowed, kept until it completes for the audit record.
 */
interface Allowed {
  /**
   * Gets the permission card's name for it.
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
 * Describes an error for a message.
 * @param error The error.
 * @returns Returns its message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
   * The tool calls the agent has announced this turn, by id: their kind and title, which a later
   * permission request may leave out.
   */
  private readonly toolCalls: Map<string, { kind: string; title: string }> = new Map<
    string,
    { kind: string; title: string }
  >();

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
        this.abortTurn();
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
    const running: Running = { turn, cancelled: false, grantedPaths: new Set<string>() };
    this.running = running;
    try {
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
      await this.chooseModel(agent, sessionId, turn.model);
      if (running.cancelled) {
        this.complete(turn);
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
      this.complete(turn);
    } catch (error: unknown) {
      this.translator.closeOpenCalls(turn.requestId);
      this.options.send({
        type: 'turn.failed',
        requestId: turn.requestId,
        error: this.explain(error),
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
   * Finishes a turn: closes rows the agent left open, reports usage and commands, and tells Studio.
   * @param turn The turn.
   */
  private complete(turn: TurnRequest): void {
    this.translator.closeOpenCalls(turn.requestId);
    const usage: ContextUsage | null = this.translator.usage;
    // Reported once: a turn whose agent says nothing of its usage reports none, rather than the last.
    this.translator.usage = null;
    if (usage !== null && usage.used > 0) {
      this.emit({
        requestId: turn.requestId,
        kind: 'usage',
        inputTokens: usage.used,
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
   */
  private abortTurn(): void {
    const running: Running | null = this.running;
    if (running === null) {
      return;
    }
    running.cancelled = true;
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
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.options.env)) {
      // The agent is the user's program, not Studio's: it must not inherit the switch that makes
      // Studio's own binary behave as Node.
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
            // Files the agent reads and writes through Studio, so a write is held to the write area.
            fs: { readTextFile: true, writeTextFile: true },
            // No terminal: an agent runs its own commands, and asks before it does.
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
    this.emit({ requestId: turn.requestId, kind: 'session', sessionId });
    return sessionId;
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
      !this.models().some((m: HarnessModel): boolean => m.id === model)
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
    return this.configOptions.find(
      (option: Record<string, unknown>): boolean =>
        option['category'] === 'model' && option['type'] === 'select',
    );
  }

  /**
   * Lists the models the agent offers, from its model option, or the agent's own choice alone.
   * @returns Returns the models.
   */
  private models(): HarnessModel[] {
    const option: Record<string, unknown> | undefined = this.modelOption();
    const values: Record<string, unknown>[] =
      option === undefined
        ? []
        : records(option, 'options').flatMap(
            (entry: Record<string, unknown>): Record<string, unknown>[] =>
              Array.isArray(entry['options']) ? records(entry, 'options') : [entry],
          );
    const models: HarnessModel[] = values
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
    const running: Running | null = this.running;
    if (running === null) {
      // Between turns only the agent's commands are kept, for the next turn to report.
      if (update['sessionUpdate'] === 'available_commands_update') {
        this.translator.translate('', update);
      }
      return;
    }
    const kind: string = text(update, 'sessionUpdate');
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.track(running, update);
    }
    this.translator.translate(running.turn.requestId, update);
  }

  /**
   * Remembers a tool call's kind and title, and writes the audit record for one this harness allowed
   * once it has completed.
   * @param running The turn.
   * @param update A `tool_call` or `tool_call_update`.
   */
  private track(running: Running, update: Record<string, unknown>): void {
    const id: string = text(update, 'toolCallId');
    const known: { kind: string; title: string } | undefined = this.toolCalls.get(id);
    this.toolCalls.set(id, {
      kind: text(update, 'kind', known?.kind ?? 'other'),
      title: text(update, 'title', known?.title ?? ''),
    });
    const allowed: Allowed | undefined = this.allowed.get(id);
    if (allowed !== undefined && update['status'] === 'completed') {
      this.allowed.delete(id);
      this.options.send({ type: 'audit', requestId: running.turn.requestId, ...allowed });
    }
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
        return { content: this.readFile(body) };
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
   * Decides a permission request, asking the user where Studio's settings say to.
   * @param body The request's parameters.
   * @returns Returns the outcome for the agent.
   */
  private async permission(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const running: Running | null = this.running;
    const cancelled: Record<string, unknown> = { outcome: 'cancelled' };
    if (running === null || running.cancelled) {
      return cancelled;
    }
    const call: Record<string, unknown> = record(body['toolCall']);
    const id: string = text(call, 'toolCallId');
    const known: { kind: string; title: string } | undefined = this.toolCalls.get(id);
    const kind: string = text(call, 'kind', known?.kind ?? 'other');
    const title: string = text(call, 'title', known?.title ?? '');
    const options: PermissionOption[] = records(body, 'options').map(
      (option: Record<string, unknown>): PermissionOption => ({
        optionId: text(option, 'optionId'),
        kind: text(option, 'kind'),
      }),
    );
    const decision: Decision = decideToolCall(running.turn, kind, title);
    let granted: boolean;
    let source: string = auditSource(decision);
    if (decision.kind === 'decline') {
      this.options.note(`declined: ${decision.reason}`);
      granted = false;
    } else if (decision.kind === 'accept') {
      granted = true;
    } else {
      const change: ProposedChange | undefined = proposedChange(call);
      const answer: Answer = await this.ask(running.turn.requestId, {
        kind: 'permission',
        name: decision.tool,
        detail: title.length > 0 ? title : kind,
        ...(change === undefined ? {} : { change }),
      });
      granted = answer.kind === 'permission' && answer.granted;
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
    if (granted) {
      for (const path of changedPaths(call)) {
        running.grantedPaths.add(path);
      }
      // A read is never gated in Studio, so it is not audited as a grant either.
      if (decision.kind !== 'accept' || decision.source !== 'read') {
        this.allowed.set(id, { name: permissionName(kind, title), detail: title, source });
      }
    }
    return { outcome: 'selected', optionId };
  }

  /**
   * Reads a file for the agent.
   * @param body The request's parameters.
   * @returns Returns the text, or the lines asked for.
   */
  private readFile(body: Record<string, unknown>): string {
    const running: Running | null = this.running;
    const path: string = text(body, 'path');
    if (running === null) {
      throw new Error('No turn is running.');
    }
    if (withholdsBuiltInTools(running.turn)) {
      throw new Error('This agent can only use the tools Studio gave it.');
    }
    if (!isAbsolute(path)) {
      throw new Error('A file must be named by its absolute path.');
    }
    const content: string = readFileSync(path, 'utf8');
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
   * Writes a file for the agent: inside the write area only, and after the user's say-so unless they
   * already gave it for this file this turn or their settings allow it.
   * @param body The request's parameters.
   */
  private async writeFile(body: Record<string, unknown>): Promise<void> {
    const running: Running | null = this.running;
    const path: string = text(body, 'path');
    const content: string = text(body, 'content');
    if (running === null || running.cancelled) {
      throw new Error('No turn is running.');
    }
    if (!isAbsolute(path)) {
      throw new Error('A file must be named by its absolute path.');
    }
    const decision: Decision = decideFileChange(running.turn);
    if (decision.kind === 'decline') {
      throw new Error(decision.reason);
    }
    const outside: string | null = refuseWriteOutsideArea(running.turn, path);
    if (outside !== null) {
      throw new Error(outside);
    }
    let source: string = auditSource(decision);
    if (decision.kind === 'ask' && !running.grantedPaths.has(path)) {
      const answer: Answer = await this.ask(running.turn.requestId, {
        kind: 'permission',
        name: 'Write',
        detail: path,
        change: { path, edits: [{ oldText: '', newText: content }] },
      });
      if (answer.kind !== 'permission' || !answer.granted || running.cancelled) {
        throw new Error('The user did not allow this write.');
      }
      source = 'gated-or-auto';
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'utf8');
    this.options.send({
      type: 'audit',
      requestId: running.turn.requestId,
      name: 'Write',
      detail: path,
      source,
    });
  }

  /**
   * Puts an agent's request for input to the user.
   * @param body The request's parameters.
   * @returns Returns the answer for the agent.
   */
  private async elicitation(body: Record<string, unknown>): Promise<ElicitationResult> {
    const running: Running | null = this.running;
    if (running === null || running.cancelled) {
      return { action: 'cancel' };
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
 * Reads the file change a permission request carries, for the prompt to show: its first diff.
 * @param call The request's tool call.
 * @returns Returns the change, or undefined when it carries none.
 */
function proposedChange(call: Record<string, unknown>): ProposedChange | undefined {
  const diff: Record<string, unknown> | undefined = records(call, 'content').find(
    (item: Record<string, unknown>): boolean => item['type'] === 'diff',
  );
  if (diff === undefined || text(diff, 'path').length === 0) {
    return undefined;
  }
  return {
    path: text(diff, 'path'),
    edits: [{ oldText: text(diff, 'oldText'), newText: text(diff, 'newText') }],
  };
}

/**
 * Lists the files a tool call says it changes: its locations and its diffs.
 * @param call The tool call.
 * @returns Returns the paths.
 */
function changedPaths(call: Record<string, unknown>): string[] {
  return [
    ...records(call, 'locations').map((location: Record<string, unknown>): string =>
      text(location, 'path'),
    ),
    ...records(call, 'content')
      .filter((item: Record<string, unknown>): boolean => item['type'] === 'diff')
      .map((item: Record<string, unknown>): string => text(item, 'path')),
  ].filter((path: string): boolean => path.length > 0);
}
