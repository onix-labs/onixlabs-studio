import { AiConnection, AiProposedChange } from '@shared/api/ai-types';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import type { MockInstance } from 'vitest';

import type {
  AgentContextRef,
  AiEffort,
  AiRemoteControlMode,
  AiEvent,
  AiImageRef,
  AiPermissionPosture,
  AiProviderId,
  AiProviderInfo,
  AiSignInStatus,
} from '@shared/api/ai-types';
import { AgentEngine } from '../agent-engine/agent-engine';
import { AiRuntime, AiRunOptions } from '../ai-runtime/ai-runtime';
import { Persona, PersonaEntry } from '../persona/persona';
import { Notification, Notifications } from '@shared/angular/services/notifications/notifications';
import { Settings } from '@shared/angular/services/settings/settings';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { WorkspacePermissions } from '@shared/angular/services/workspace-permissions/workspace-permissions';
import { ADOPTION_DEADLINE_MS, Agent, AgentItem, STREAM_FLUSH_MS } from './agent';
import { ProposedChanges } from './proposed-changes';
import {
  ProposedDiff,
  proposedDiff,
} from '@shared/angular/components/agent-cards/agent-edit-diff/proposed-diff';

/**
 * The providers the stub runtime reports.
 */
const PROVIDERS: readonly AiProviderInfo[] = [
  {
    id: 'claude',
    label: 'Claude (Agent SDK)',
    available: true,
    detail: 'ok',
    models: [
      { id: 'claude-opus-4-8', label: 'Opus 4.8', contextWindow: 1_000_000 },
      { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', contextWindow: 1_000_000 },
    ],
    defaultModelId: 'claude-opus-4-8',
  },
];

/**
 * Holds the providers the stubbed runtime lists, which a test may replace before reloading them.
 */
let providers: readonly AiProviderInfo[] = PROVIDERS;

describe('Agent', () => {
  let agent: Agent;
  let runCalls: {
    providerId: AiProviderId;
    agentSessionId: string | undefined;
    prompt: string;
    workspaceRoot: string | null;
    model: string;
    permissionPosture: AiPermissionPosture;
    toolPolicies: Readonly<Record<string, string>>;
    tokenCap: number;
    resumeSessionId: string | null;
    resumeSessionAt: string | null;
    forkSession: boolean;
    images: readonly AiImageRef[];
    contextPaths: readonly AgentContextRef[];
    runTimeoutMs: number;
    effort: AiEffort | undefined;
    maxSteps: number | undefined;
    maxLiveSessions: number | undefined;
    remoteControl: AiRemoteControlMode | undefined;
    language: string | undefined;
    systemPromptExtra: string | undefined;
  }[];
  let abortCalls: string[];
  let closeSessionCalls: string[];
  let remoteControlCalls: { agentSessionId: string; mode: AiRemoteControlMode }[];
  let stopAgentCalls: string[];
  let stopTaskCalls: { agentSessionId: string; taskId: string }[];
  let steerCalls: { requestId: string; text: string }[];
  let steerResult: boolean;
  let permissionReplies: { permissionId: string; granted: boolean; remember?: string }[];
  let inputReplies: { inputId: string; answer: string | null }[];
  let editDecisions: { decisionId: string; choice: string }[];
  let fireEvent: (event: AiEvent) => void;

  /**
   * Gets the last transcript item.
   * @returns Returns the last item, or undefined when the transcript is empty.
   */
  function lastItem(): AgentItem | undefined {
    const items: readonly AgentItem[] = agent.items();
    return items[items.length - 1];
  }

  /**
   * Waits past the stream-flush window, so buffered text deltas have folded into the transcript.
   * Only needed when a test asserts directly after pure text deltas; any non-delta event (a tool
   * start, a status change) flushes synchronously.
   *
   * Derived from {@link STREAM_FLUSH_MS} rather than written as a number: this used to wait a flat
   * 25ms, which silently became *shorter* than the flush window the moment the window was widened, and
   * four tests failed for a reason that had nothing to do with what they were testing.
   *
   * @returns Returns a promise that resolves once buffered text has landed.
   */
  function settleStream(): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, STREAM_FLUSH_MS + 10);
    });
  }

  beforeEach(() => {
    localStorage.clear();
    runCalls = [];
    abortCalls = [];
    closeSessionCalls = [];
    remoteControlCalls = [];
    stopAgentCalls = [];
    stopTaskCalls = [];
    steerCalls = [];
    steerResult = false;
    permissionReplies = [];
    inputReplies = [];
    editDecisions = [];
    const runtimeStub: Pick<
      AiRuntime,
      | 'onEvent'
      | 'run'
      | 'abort'
      | 'steer'
      | 'closeSession'
      | 'setSessionRemoteControl'
      | 'stopAgent'
      | 'stopTask'
      | 'listProviders'
      | 'respondPermission'
      | 'respondInput'
      | 'respondEditDecision'
      | 'checkSignIn'
      | 'signOut'
    > = {
      // A failed run consults the authoritative sign-in status before offering to sign in. These tests
      // exercise error handling, not the login prompt, so the user is reported as signed in.
      checkSignIn: (): Promise<AiSignInStatus> =>
        Promise.resolve({ supported: true, signedIn: true }),
      signOut: (): Promise<void> => Promise.resolve(),
      closeSession: (agentSessionId: string): void => void closeSessionCalls.push(agentSessionId),
      setSessionRemoteControl: (agentSessionId: string, mode: AiRemoteControlMode): void =>
        void remoteControlCalls.push({ agentSessionId, mode }),
      stopAgent: (agentSessionId: string): void => void stopAgentCalls.push(agentSessionId),
      stopTask: (agentSessionId: string, taskId: string): void =>
        void stopTaskCalls.push({ agentSessionId, taskId }),
      onEvent: (listener: (event: AiEvent) => void): (() => void) => {
        fireEvent = listener;
        return (): void => undefined;
      },
      run: (providerId: AiProviderId, prompt: string, options: AiRunOptions = {}): string => {
        runCalls.push({
          providerId,
          agentSessionId: options.agentSessionId,
          prompt,
          workspaceRoot: options.workspaceRoot ?? null,
          model: options.model ?? '',
          permissionPosture: options.permissionPosture ?? 'prompt',
          toolPolicies: options.toolPolicies ?? {},
          tokenCap: options.tokenCap ?? 0,
          resumeSessionId: options.resumeSessionId ?? null,
          resumeSessionAt: options.resumeSessionAt ?? null,
          forkSession: options.forkSession ?? false,
          images: options.images ?? [],
          contextPaths: options.contextPaths ?? [],
          runTimeoutMs: options.runTimeoutMs ?? 0,
          effort: options.effort,
          maxSteps: options.maxSteps,
          maxLiveSessions: options.maxLiveSessions,
          remoteControl: options.remoteControl,
          language: options.language,
          systemPromptExtra: options.systemPromptExtra,
        });
        return 'run-1';
      },
      abort: (requestId: string): void => {
        abortCalls.push(requestId);
      },
      steer: (requestId: string, text: string): Promise<boolean> => {
        steerCalls.push({ requestId, text });
        return Promise.resolve(steerResult);
      },
      listProviders: (): Promise<readonly AiProviderInfo[]> => Promise.resolve(providers),
      respondPermission: (permissionId: string, granted: boolean, remember?: string): void => {
        permissionReplies.push(
          remember === undefined ? { permissionId, granted } : { permissionId, granted, remember },
        );
      },
      respondInput: (inputId: string, answer: string | null): void => {
        inputReplies.push({ inputId, answer });
      },
      respondEditDecision: (decisionId: string, choice: string): void => {
        editDecisions.push({ decisionId, choice });
      },
    };
    TestBed.configureTestingModule({
      providers: [
        Agent,
        { provide: AiRuntime, useValue: runtimeStub },
        {
          provide: ProposedChanges,
          useValue: {
            diffOf: (change: AiProposedChange): Promise<ProposedDiff> =>
              Promise.resolve(proposedDiff(change.path, 'a\n', 'b\n')),
          },
        },
      ],
    });
    // ⚠️ Nothing is seeded any more (#653), so a fresh profile has no active connection until the
    // engine's async provider load picks one. These tests run synchronously against a stubbed
    // `listProviders`, so the selection is made explicit rather than raced for.
    TestBed.inject(Settings).setActiveConnection('claude');
    agent = TestBed.inject(Agent);
    providers = PROVIDERS;
  });

  it('signIn_isNotOfferedForAProviderThatCannotSignIn', () => {
    // ⛔ A 401 from a key-based connection, or a plugin with no sign-in, used to open Claude's window.
    agent.send('go');
    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Not logged in · Please run /login',
    });

    expect(agent.needsLogin()).toBe(false);
  });

  it('signIn_isOfferedWhenThePluginCanSignTheUserIn', async () => {
    providers = PROVIDERS.map((info: AiProviderInfo): AiProviderInfo => ({
      ...info,
      supportsSignIn: true,
    }));
    await TestBed.inject(AgentEngine).loadProviders();
    agent.send('go');
    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Not logged in · Please run /login',
    });

    expect(agent.supportsSignIn()).toBe(true);
    expect(agent.needsLogin()).toBe(true);
  });

  it('send_carriesTheAgentSessionId', () => {
    agent.send('hello');

    expect(runCalls[0].agentSessionId).toBeTruthy();
  });

  it('send_carriesTheBoundLanguageAndTheStandingInstructionsThatMatchIt', () => {
    // #300, #1514. The core is resolved here — the renderer owns the persona and the host knows the
    // owning document's language — and travel as a string the transcript never shows. The message
    // itself goes as typed (#948 dropped the layer that was added beneath it).
    const persona: Persona = TestBed.inject(Persona);
    const entry: PersonaEntry = persona.create({ name: 'C#' });
    persona.update(entry.id, {
      scope: { surfaces: [], languages: ['csharp'] },
      text: 'Explicit types.',
    });
    agent.bindLanguage((): string => 'csharp');

    agent.send('hello');

    expect(runCalls[0].language).toBe('csharp');
    expect(runCalls[0].systemPromptExtra).toBe('### C#\nExplicit types.');
    expect(runCalls[0].prompt).toBe('hello');
    expect(lastItem()?.kind === 'user' && lastItem()?.text).toBe('hello');
  });

  it('sendWhenReady_waitsForTheProvidersToLoad_thenSends', async () => {
    // #806. A message sent as a conversation opens can beat the first provider load; sent then, main
    // knows no runnable provider and refuses it.
    const engine: AgentEngine = TestBed.inject(AgentEngine);
    let release: () => void = (): void => undefined;
    Object.defineProperty(engine, 'whenLoaded', {
      value: new Promise<void>((resolve: () => void): void => {
        release = resolve;
      }),
    });

    const sent: Promise<void> = agent.sendWhenReady('hello', 'tab-1', 'project');
    await Promise.resolve();
    expect(runCalls).toEqual([]);

    release();
    await sent;

    expect(runCalls).toHaveLength(1);
    expect(runCalls[0].prompt).toBe('hello');
  });

  it('send_carriesTheConversationsBrief_afterTheStandingPrompts_untilANewChat', () => {
    // #806. A new project's conversation is briefed on the project and its starter skill.
    const persona: Persona = TestBed.inject(Persona);
    persona.update(persona.create({ name: 'Everywhere' }).id, { text: 'Be brief.' });
    agent.setBrief('A new project.');

    agent.send('hello');
    expect(runCalls[0].systemPromptExtra).toBe('### Everywhere\nBe brief.\n\nA new project.');

    agent.clear();
    agent.send('again');
    expect(runCalls[1].systemPromptExtra).toBe('### Everywhere\nBe brief.');
  });

  it('send_whenNoLanguageIsBound_carriesNoneAndOnlyUnscopedCoreEntriesApply', () => {
    const persona: Persona = TestBed.inject(Persona);
    persona.update(persona.create({ name: 'Everywhere' }).id, { text: 'Be brief.' });
    persona.update(persona.create({ name: 'C#' }).id, {
      scope: { surfaces: [], languages: ['csharp'] },
      text: 'Explicit types.',
    });

    agent.send('hello');

    expect(runCalls[0].language).toBeUndefined();
    expect(runCalls[0].systemPromptExtra).toBe('### Everywhere\nBe brief.');
  });

  it('commandsEvent_forThisConversation_populatesTheDiscoveredCommands', () => {
    agent.send('hello');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    expect(agent.discoveredCommands()).toEqual([]);

    // A commands event for another conversation is ignored (session-level correlation).
    fireEvent({
      requestId: 'run-1',
      kind: 'commands',
      agentSessionId: 'someone-else',
      commands: [{ name: 'other', description: 'x', argumentHint: '' }],
    });
    expect(agent.discoveredCommands()).toEqual([]);

    // This conversation's commands populate — even though the run is no longer active (session-level).
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    fireEvent({
      requestId: 'stale-request',
      kind: 'commands',
      agentSessionId: sessionId ?? null,
      commands: [{ name: 'review', description: 'Review the diff', argumentHint: '' }],
    });

    expect(agent.discoveredCommands().map((command): string => command.name)).toEqual(['review']);
  });

  it('remoteMessage_forThisConversation_echoesTheUserMessageAndAdoptsTheTurn', () => {
    agent.send('local');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    // The local turn finishes, so the conversation is idle (activeRequestId cleared).
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // A peer types on another device while idle: the message is echoed and the turn adopted.
    fireEvent({
      requestId: 'remote-turn',
      kind: 'remote-message',
      agentSessionId: sessionId ?? null,
      text: 'from another device',
    });
    expect(
      agent
        .items()
        .some((i: AgentItem): boolean => i.kind === 'user' && i.text === 'from another device'),
    ).toBe(true);

    // A following event under the adopted request id renders (proving adoption past the per-turn filter).
    fireEvent({
      requestId: 'remote-turn',
      kind: 'tool-start',
      toolId: 't1',
      name: 'Read',
      detail: 'readme',
    });
    expect(
      agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 't1'),
    ).toBe(true);
  });

  it('backgroundTask_whenIdle_adoptsTheTurn_soTheAgentsOwnReportRenders', () => {
    agent.send('run something slow in the background');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    // The launching turn ends. The conversation is idle, which is exactly when the harness resumes on
    // its own — and exactly when the per-turn filter used to discard everything it then said.
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    expect(agent.isRunning()).toBe(false);

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
      summary: 'Tests passed',
      outputFile: '/tmp/task-1.out',
    });

    // The turn is adopted, so the report the harness is about to write renders here.
    expect(agent.isRunning()).toBe(true);
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'rt1',
      name: 'Read',
      detail: 'log',
    });
    expect(
      agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'rt1'),
    ).toBe(true);

    // ...and the terminal status the provider now emits for an unawaited turn clears the spinner.
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    expect(agent.isRunning()).toBe(false);
  });

  /**
   * Fires a task-started for this conversation.
   * @param sessionId The conversation's agent session id.
   * @param taskId The task's identifier.
   * @param extra Additional task-started fields.
   */
  function startTask(
    sessionId: string | undefined,
    taskId: string,
    extra: Record<string, unknown> = {},
  ): void {
    fireEvent({
      requestId: 'run-1',
      kind: 'task-started',
      agentSessionId: sessionId ?? null,
      taskId,
      description: `doing ${taskId}`,
      ...extra,
    } as unknown as AiEvent);
  }

  it('taskEvents_areSessionScoped_soTheySurviveTheLaunchingTurnEnding', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    // The launching turn ends: activeRequestId is null, so the per-turn filter would drop everything.
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    startTask(sessionId, 'task-1', { toolId: 'tool-9', agentType: 'security-reviewer' });
    expect(agent.tasks().length).toBe(1);
    expect(agent.tasks()[0].agentType).toBe('security-reviewer');

    // Another conversation's task is ignored.
    startTask('someone-else', 'task-x');
    expect(agent.tasks().length).toBe(1);

    fireEvent({
      requestId: 'stale',
      kind: 'task-progress',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      description: 'reading src/auth',
      lastToolName: 'Grep',
      tokens: 4200,
      toolUses: 7,
      durationMs: 15_000,
    } as unknown as AiEvent);

    expect(agent.tasks()[0].description).toBe('reading src/auth');
    expect(agent.tasks()[0].lastToolName).toBe('Grep');
    expect(agent.tasks()[0].tokens).toBe(4200);
  });

  it('taskUpdated_mergesThePatch_ratherThanReplacingTheEntry', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    startTask(sessionId, 'task-1');
    fireEvent({
      requestId: 'run-1',
      kind: 'task-progress',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      description: 'reading src/auth',
      tokens: 4200,
      toolUses: 7,
      durationMs: 15_000,
    } as unknown as AiEvent);

    // A patch carrying only `is_backgrounded` must not blank the description or the usage counters.
    fireEvent({
      requestId: 'run-1',
      kind: 'task-updated',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      backgrounded: true,
    } as unknown as AiEvent);

    expect(agent.tasks()[0].backgrounded).toBe(true);
    expect(agent.tasks()[0].description).toBe('reading src/auth');
    expect(agent.tasks()[0].tokens).toBe(4200);
  });

  it('timesEveryEntry_andAToolCallWhenItEnds_andHearsFromTheAgent', () => {
    // #1419: entry times, tool durations and the last activity behind the run clock's stall hint.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T14:32:07Z'));
    try {
      agent.send('go');
      const sent: number = Date.now();
      vi.advanceTimersByTime(4000);
      fireEvent({
        requestId: 'run-1',
        kind: 'tool-start',
        toolId: 'a',
        name: 'Bash',
        detail: 'ls',
      });
      const started: number = Date.now();
      vi.advanceTimersByTime(12_400);
      fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 'a', ok: true, detail: '' });

      const user: AgentItem | undefined = agent
        .items()
        .find((item: AgentItem): boolean => item.kind === 'user');
      const tool: AgentItem | undefined = agent
        .items()
        .find((item: AgentItem): boolean => item.toolId === 'a');
      expect(user?.createdAt).toBe(sent);
      expect(tool?.createdAt).toBe(started);
      expect(tool?.endedAt).toBe(started + 12_400);
      expect(agent.lastActivityAt()).toBe(started + 12_400);
    } finally {
      vi.useRealTimers();
    }
  });

  it('timesABackgroundedToolCall_onlyWhenItsTaskSettles', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'tool-9',
      name: 'Bash',
      detail: 'x',
    });
    startTask(sessionId, 'task-1', { toolId: 'tool-9' });
    fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 'tool-9', ok: true, detail: '' });
    const card: () => AgentItem | undefined = (): AgentItem | undefined =>
      agent.items().find((item: AgentItem): boolean => item.toolId === 'tool-9');

    expect(card()?.endedAt).toBeUndefined();
    expect(agent.tasks()[0].startedAt).toEqual(expect.any(Number));

    fireEvent({
      requestId: 'stale',
      kind: 'task-updated',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
    } as unknown as AiEvent);

    expect(card()?.endedAt).toEqual(expect.any(Number));
  });

  it('restore_keepsEachEntrysTime_andLeavesAnUntimedOneUntimed', () => {
    agent.restore([
      { id: 'item-1', kind: 'user', text: 'hi', createdAt: 1_700_000_000_000 },
      { id: 'item-2', kind: 'assistant', text: 'hello' },
    ]);

    expect(agent.items().map((item: AgentItem): number | undefined => item.createdAt)).toEqual([
      1_700_000_000_000,
      undefined,
    ]);
  });

  it('marksACommandThatRanOutsideTheSandbox_andCountsIt', () => {
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 'a', name: 'Bash', detail: 'ls' });
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 'b', name: 'Bash', detail: 'pwd' });

    fireEvent({
      requestId: 'run-1',
      kind: 'tool-unsandboxed',
      toolId: 'b',
      reason: 'Ran outside the sandbox: you allowed it.',
    });

    expect(
      agent.items().find((item: AgentItem): boolean => item.toolId === 'b')?.toolUnsandboxed,
    ).toBe('Ran outside the sandbox: you allowed it.');
    expect(
      agent.items().find((item: AgentItem): boolean => item.toolId === 'a')?.toolUnsandboxed,
    ).toBeUndefined();
    expect(agent.unsandboxedRuns()).toBe(1);
  });

  it('leavesTheTranscriptAlone_whenNoCallHasTheMarkedId', () => {
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 'a', name: 'Bash', detail: 'ls' });
    const before: readonly AgentItem[] = agent.items();

    fireEvent({ requestId: 'run-1', kind: 'tool-unsandboxed', toolId: 'gone', reason: 'x' });

    expect(agent.items()).toBe(before);
    expect(agent.unsandboxedRuns()).toBe(0);
  });

  it('backgroundedToolCard_staysLive_untilTheTaskActuallySettles', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'tool-9',
      name: 'Bash',
      detail: 'sleep 30',
    });
    startTask(sessionId, 'task-1', { toolId: 'tool-9' });

    // A backgrounded tool returns "running in the background" immediately. Taking that at face value
    // would mark the card done while the work carries on.
    fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 'tool-9', ok: true, detail: '' });
    const card: () => AgentItem | undefined = (): AgentItem | undefined =>
      agent.items().find((i: AgentItem): boolean => i.toolId === 'tool-9');
    expect(card()?.toolState).toBe('backgrounded');

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      toolId: 'tool-9',
      status: 'completed',
      summary: 'done',
      outputFile: '/tmp/o',
    });

    expect(card()?.toolState).toBe('ok');
    expect(agent.tasks().length).toBe(0);
  });

  it('ambientTask_staysInTheRegistry_butRaisesNoNoteAndIsNotCounted', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    startTask(sessionId, 'task-1', { skipTranscript: true });

    // In the registry for a tasks surface, but deliberately not advertised.
    expect(agent.tasks().length).toBe(1);
    expect(agent.visibleTaskCount()).toBe(0);

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
      summary: 'housekeeping',
      outputFile: '/tmp/o',
      skipTranscript: true,
    });

    expect(agent.tasks().length).toBe(0);
    expect(
      agent
        .items()
        .some(
          (i: AgentItem): boolean =>
            i.kind === 'notice' && i.text.includes('Background task finished'),
        ),
    ).toBe(false);
  });

  it('taskUpdated_withATerminalStatus_settlesTheTask_evenWithNoBackgroundTaskEvent', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'tool-9',
      name: 'Task',
      detail: 'review',
    });
    startTask(sessionId, 'task-1', { toolId: 'tool-9' });
    fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 'tool-9', ok: true, detail: '' });

    // A task that ends in the foreground never sends `task_notification`, so the terminal patch is the
    // only signal that it is over. Without this the card would stay backgrounded forever.
    fireEvent({
      requestId: 'run-1',
      kind: 'task-updated',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'failed',
      error: 'boom',
    } as unknown as AiEvent);

    expect(agent.tasks().length).toBe(0);
    expect(agent.items().find((i: AgentItem): boolean => i.toolId === 'tool-9')?.toolState).toBe(
      'error',
    );
  });

  it('backgroundTask_theNoteIsSealed_soTheAgentsReportStartsItsOwnMessage', async () => {
    agent.send('run something slow in the background');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
      summary: 'Tests passed',
      outputFile: '/tmp/task-1.out',
    });

    // The adopted turn leads with plain text — no thinking block to break the run. The note and the
    // report share the `assistant` kind, so an unsealed note would absorb the report into its own
    // bubble and render "…Tests passedThe suite passed." as one sentence.
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'The suite passed.' });
    await settleStream();

    const assistants: readonly AgentItem[] = agent
      .items()
      .filter((i: AgentItem): boolean => i.kind === 'assistant');
    // ⛔ The note is a `notice`, not assistant text (#691) — Studio's bookkeeping is not something the
    // model said. It must still be sealed, so the report the agent streams next starts its own item.
    const note: AgentItem | undefined = agent
      .items()
      .find(
        (i: AgentItem): boolean =>
          i.kind === 'notice' && i.text.includes('Background task finished'),
      );
    expect(note).toBeDefined();
    expect(note?.text.includes('The suite passed.')).toBe(false);
    expect(
      assistants.some(
        (i: AgentItem): boolean =>
          i.text === 'The suite passed.' && !i.text.includes('Background task'),
      ),
    ).toBe(true);
  });

  it('backgroundTask_isNeverAssistantContent_howeverLongTheHarnessesExplanationIs', () => {
    // 🔥 #691. The harness reports its own housekeeping through this channel — a background shell
    // orphaned by a previous process exit arrives as a settled task whose summary is a paragraph of
    // internals ("Monitor timeout", "agent teardown", "the previous Claude Code process"). Written as
    // assistant text it read as the model addressing the user about things the user cannot act on and
    // the model never said. The kind is the fix: a notice is Studio talking about itself.
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    const orphan: string =
      'No completion record was found for this background shell command from the previous session. ' +
      'It may have been stopped (via the UI, Monitor timeout, or agent teardown — these leave no ' +
      'transcript marker), or it may have been running when the previous Claude Code process exited.';

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-orphan',
      status: 'stopped',
      summary: orphan,
      outputFile: '/tmp/task-orphan.out',
    });

    // The explanation rides the notice's detail (#695) — behind the chip's expander, never as the
    // chip's own title and never as text the model appears to have said.
    const carrying: readonly AgentItem[] = agent
      .items()
      .filter((i: AgentItem): boolean =>
        (i.detail ?? '').includes('No completion record was found'),
      );
    expect(carrying.length).toBe(1);
    expect(carrying[0].kind).toBe('notice');
    expect(carrying[0].text).toBe('Background task was stopped');
    // The whole point: nothing in the transcript claims the agent said it.
    expect(
      agent
        .items()
        .some((i: AgentItem): boolean => i.kind === 'assistant' && i.text.includes(orphan)),
    ).toBe(false);
  });

  it('backgroundTask_withReportingOff_notesItButLeavesTheConversationIdle', () => {
    const settings: Settings = TestBed.inject(Settings);
    settings.set('ai.reportBackgroundTasks', false);
    agent.send('run something slow in the background');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
      summary: 'Tests passed',
      outputFile: '/tmp/task-1.out',
    });

    // Auto-resuming spends tokens the user did not ask for, so with the setting off the conversation
    // stays idle and the note is the whole story.
    expect(agent.isRunning()).toBe(false);
    expect(
      agent
        .items()
        .some(
          (i: AgentItem): boolean =>
            i.kind === 'notice' && i.text.includes('Background task finished'),
        ),
    ).toBe(true);
    // Anything the harness says anyway is still filtered out, as before.
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'nope',
      name: 'Read',
      detail: 'x',
    });
    expect(
      agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'nope'),
    ).toBe(false);
  });

  it('backgroundTask_whileAnotherTurnIsInFlight_doesNotClobberIt', () => {
    agent.send('first');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    // The user has moved on and asked for something else; that turn is live under 'run-1'.
    agent.send('second');

    // The stale task settles under the request id of the turn that launched it, which is NOT the turn
    // now in flight.
    fireEvent({
      requestId: 'stale-run',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
      summary: 'Tests passed',
      outputFile: '/tmp/task-1.out',
    });

    // The settle is genuinely out-of-band here: adopting would strand the in-flight turn's spinner.
    expect(agent.isRunning()).toBe(true);
    // Adoption did not switch the active turn — an event under the settle's id is still filtered out...
    fireEvent({
      requestId: 'stale-run',
      kind: 'tool-start',
      toolId: 'nope',
      name: 'Read',
      detail: 'x',
    });
    expect(
      agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'nope'),
    ).toBe(false);
    // ...while the live turn keeps rendering.
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'live',
      name: 'Read',
      detail: 'x',
    });
    expect(
      agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'live'),
    ).toBe(true);
  });

  it('remoteMessage_forAnotherConversation_isIgnored', () => {
    agent.send('local');
    fireEvent({
      requestId: 'x',
      kind: 'remote-message',
      agentSessionId: 'someone-else',
      text: 'not mine',
    });
    expect(agent.items().some((i: AgentItem): boolean => i.text === 'not mine')).toBe(false);
  });

  it('send_carriesTheSelectedEffort_andOmitsItByDefault', () => {
    agent.send('hello');
    expect(runCalls[0].effort).toBeUndefined();
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.setEffort('high');
    agent.send('again');
    expect(runCalls[1].effort).toBe('high');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.setEffort(null);
    agent.send('once more');
    expect(runCalls[2].effort).toBeUndefined();
  });

  it('send_usesTheDefaultReasoningEffort_atTheNearestLevelTheProviderOffers', async () => {
    providers = [{ ...PROVIDERS[0], supportedEfforts: ['low', 'high'] }];
    await TestBed.inject(AgentEngine).loadProviders();
    TestBed.inject(Settings).set('ai.defaultReasoningEffort', 'high');

    agent.send('hello');
    expect(runCalls[0].effort).toBe('high');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // Medium is missing: low and high are equally near, and the cheaper wins.
    TestBed.inject(Settings).set('ai.defaultReasoningEffort', 'medium');
    agent.send('again');
    expect(runCalls[1].effort).toBe('low');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // A level chosen with /effort wins over the default.
    agent.setEffort('high');
    agent.send('once more');
    expect(runCalls[2].effort).toBe('high');
  });

  it('send_carriesTheStepAndLiveSessionLimits', () => {
    TestBed.inject(Settings).set('ai.maxStepsPerTurn', 0);
    TestBed.inject(Settings).set('ai.maxLiveSessions', 32);

    agent.send('hello');

    expect(runCalls[0].maxSteps).toBe(0);
    expect(runCalls[0].maxLiveSessions).toBe(32);
  });

  it('send_carriesTheRemoteControlPosture_andOmitsOffByDefault', () => {
    agent.send('hello');
    expect(runCalls[0].remoteControl).toBeUndefined();
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // The agent chooses only whether it is exposed; the mode a run carries is the settings posture.
    agent.setRemoteControlEnabled(true);
    agent.send('again');
    expect(runCalls[1].remoteControl).toBe('control');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.setRemoteControlEnabled(false);
    agent.send('once more');
    expect(runCalls[2].remoteControl).toBeUndefined();
  });

  it('setRemoteControlEnabled_whenPostureIsReadOnly_carriesMirror', () => {
    TestBed.inject(Settings).setAiRemoteControlPosture('mirror');

    agent.setRemoteControlEnabled(true);
    agent.send('hello');

    expect(runCalls[0].remoteControl).toBe('mirror');
  });

  it('setRemoteControlEnabled_whenToggled_reAimsTheLiveSessionInPlaceWithoutEndingIt', () => {
    agent.send('hello');
    const first: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // The toggle pushes the mode onto the held-open session — no close, no re-mint — so the session
    // appears on claude.ai immediately and the next turn continues the same session.
    agent.setRemoteControlEnabled(true);
    agent.send('again');

    expect(remoteControlCalls).toEqual([{ agentSessionId: first, mode: 'control' }]);
    expect(closeSessionCalls).not.toContain(first);
    expect(runCalls[1].agentSessionId).toBe(first);

    agent.setRemoteControlEnabled(false);
    expect(remoteControlCalls[1]).toEqual({ agentSessionId: first, mode: 'off' });
  });

  it('stop_abortsTheRun_andPanicStopsTheSession', () => {
    agent.send('hello');

    agent.stop();

    // The per-run abort covers the Studio turn; the session-level panic reaches everything the abort
    // cannot — the background tasks, and an adopted turn with no run behind it.
    expect(abortCalls).toEqual(['run-1']);
    expect(stopAgentCalls).toEqual([runCalls[0].agentSessionId]);
  });

  it('stop_whenIdle_stillPanicStopsTheSession_withoutAbortingAnything', () => {
    // No run in flight — but a background task could still be hanging on the held-open session.
    agent.stop();

    expect(abortCalls).toEqual([]);
    expect(stopAgentCalls).toHaveLength(1);
  });

  it('stop_whenNoTerminalStatusArrives_landsTheStopLocally', () => {
    vi.useFakeTimers();
    try {
      agent.send('hello');
      agent.stop();
      expect(agent.isRunning()).toBe(true);

      // Nothing answers — not the abort, not the panic stop. The renderer's deadline lands the stop
      // itself: the UI must never stay "Working" after the user said stop.
      vi.advanceTimersByTime(8_100);

      expect(agent.isRunning()).toBe(false);
      const last: AgentItem | undefined = lastItem();
      // A notice, not assistant text (#691): the model did not say "Stopped." — Studio did.
      expect(last?.kind).toBe('notice');
      expect((last as { text?: string }).text).toBe('Stopped');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop_deadline_isANoOp_whenTheStatusArrivedFirst', () => {
    vi.useFakeTimers();
    try {
      agent.send('hello');
      agent.stop();
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });
      expect(agent.isRunning()).toBe(false);
      const itemsAfterStatus: number = agent.items().length;

      vi.advanceTimersByTime(8_100);

      // The deadline found the turn already landed and did nothing — no second "Stopped." notice.
      expect(agent.items().length).toBe(itemsAfterStatus);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stopTask_whenTheProviderSettlesIt_leavesNothingBehind', () => {
    vi.useFakeTimers();
    try {
      agent.send('go');
      const sessionId: string | undefined = runCalls[0].agentSessionId;
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
      startTask(sessionId, 'task-1', { toolId: 'tool-1' });

      agent.stopTask('task-1');
      expect(stopTaskCalls).toEqual([{ agentSessionId: sessionId, taskId: 'task-1' }]);
      fireEvent({
        requestId: 'run-1',
        kind: 'background-task',
        agentSessionId: sessionId ?? null,
        taskId: 'task-1',
        status: 'stopped',
        summary: 'sleep 90',
        outputFile: '/tmp/task-1.out',
      });
      const itemsAfterSettle: number = agent.items().length;

      vi.advanceTimersByTime(8_100);

      // The deadline found the task already settled and said nothing more.
      expect(agent.tasks()).toEqual([]);
      expect(agent.items().length).toBe(itemsAfterSettle);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stopTask_whenTheProviderNeverAnswers_untracksTheTaskAndSaysSo', () => {
    // #709: seven presses of Stop over six seconds, each forwarded, none answered — and the row stayed
    // in the tasks menu forever. A Stop that changes nothing on screen is a broken button.
    vi.useFakeTimers();
    try {
      agent.send('go');
      const sessionId: string | undefined = runCalls[0].agentSessionId;
      fireEvent({
        requestId: 'run-1',
        kind: 'tool-start',
        toolId: 'tool-1',
        name: 'Bash',
        detail: 'sleep 90',
      });
      startTask(sessionId, 'task-1', { toolId: 'tool-1' });
      fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 'tool-1', ok: true, detail: '' });
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

      agent.stopTask('task-1');
      agent.stopTask('task-1');
      expect(agent.tasks().length).toBe(1);

      vi.advanceTimersByTime(8_100);

      expect(agent.tasks()).toEqual([]);
      const notice: AgentItem | undefined = agent
        .items()
        .find(
          (i: AgentItem): boolean => i.kind === 'notice' && i.text === 'Background task untracked',
        );
      expect(notice).toBeDefined();
      expect((notice as { detail?: string }).detail).toContain('no longer tracking');
      // The second press restarted nothing: one untrack, one notice.
      expect(
        agent
          .items()
          .filter(
            (i: AgentItem): boolean =>
              i.kind === 'notice' && i.text === 'Background task untracked',
          ).length,
      ).toBe(1);
      expect(
        agent.items().find((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'tool-1'),
      ).toMatchObject({ toolState: 'error' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('backgroundTask_whenStopped_doesNotAdoptATurnThatIsNotComing', () => {
    // The CLI acknowledges a stop and goes quiet — no report-back. Adopting one anyway held the
    // conversation "Working…" forever after every Stop.
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    startTask(sessionId, 'task-1');

    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'stopped',
      summary: 'sleep 300',
      outputFile: '/tmp/task-1.out',
    });

    expect(agent.tasks()).toEqual([]);
    expect(agent.isRunning()).toBe(false);
    expect(
      agent
        .items()
        .some((i: AgentItem): boolean => i.kind === 'notice' && i.text.includes('was stopped')),
    ).toBe(true);
  });

  it('backgroundTask_whenTheReportBackNeverStarts_releasesTheAdoptedTurn', () => {
    vi.useFakeTimers();
    try {
      agent.send('go');
      const sessionId: string | undefined = runCalls[0].agentSessionId;
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
      fireEvent({
        requestId: 'run-1',
        kind: 'background-task',
        agentSessionId: sessionId ?? null,
        taskId: 'task-1',
        status: 'completed',
        summary: 'done',
        outputFile: '/tmp/task-1.out',
      });
      expect(agent.isRunning()).toBe(true);

      vi.advanceTimersByTime(ADOPTION_DEADLINE_MS + 100);

      // Nothing arrived under the adopted id: the conversation is idle again, not "Working" for good.
      expect(agent.isRunning()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('turnStarted_makesTheAdoptedTurnAFactThatNoDeadlineReleases', () => {
    // 🔑 #1070: a model can think for longer than the deadline before saying anything. Once the agent
    // says it began, the turn is real and ends on its status, however long the silence.
    vi.useFakeTimers();
    try {
      agent.send('go');
      const sessionId: string | undefined = runCalls[0].agentSessionId;
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
      fireEvent({
        requestId: 'run-1',
        kind: 'background-task',
        agentSessionId: sessionId ?? null,
        taskId: 'task-1',
        status: 'completed',
        summary: 'done',
        outputFile: '/tmp/task-1.out',
      });
      fireEvent({
        requestId: 'run-1',
        kind: 'turn-started',
        agentSessionId: sessionId ?? null,
        reason: 'report-back',
      });

      vi.advanceTimersByTime(ADOPTION_DEADLINE_MS * 2);

      expect(agent.isRunning()).toBe(true);
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
      expect(agent.isRunning()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('turnStarted_adoptsATurnTheConversationHadNotAdopted', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    expect(agent.isRunning()).toBe(false);

    fireEvent({
      requestId: 'run-1',
      kind: 'turn-started',
      agentSessionId: sessionId ?? null,
      reason: 'report-back',
    });

    expect(agent.isRunning()).toBe(true);
  });

  it('turnStarted_isIgnoredForAnotherConversation', () => {
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    fireEvent({
      requestId: 'run-1',
      kind: 'turn-started',
      agentSessionId: 'someone-else',
      reason: 'report-back',
    });

    expect(agent.isRunning()).toBe(false);
  });

  it('backgroundTask_whenTheReportBackBegins_theAdoptionOutlivesItsDeadline', () => {
    vi.useFakeTimers();
    try {
      agent.send('go');
      const sessionId: string | undefined = runCalls[0].agentSessionId;
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
      fireEvent({
        requestId: 'run-1',
        kind: 'background-task',
        agentSessionId: sessionId ?? null,
        taskId: 'task-1',
        status: 'completed',
        summary: 'done',
        outputFile: '/tmp/task-1.out',
      });
      fireEvent({
        requestId: 'run-1',
        kind: 'text',
        delta: 'The task finished with',
        messageUuid: 'm1',
      });

      vi.advanceTimersByTime(ADOPTION_DEADLINE_MS + 100);

      // A report that has begun ends the way every turn does — on its status, however long it takes.
      expect(agent.isRunning()).toBe(true);
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
      expect(agent.isRunning()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Settles a background task while the conversation is idle and lets the adoption deadline pass, the
   * way a report-back turn that thinks for longer than the deadline used to be released (2026-10-21:
   * a whole research synthesis and the question after it were silently dropped this way).
   * @returns Returns the run id the session's events arrive under.
   */
  function releaseAnAdoptedReportBack(): string {
    agent.send('research this in the background');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    fireEvent({
      requestId: 'run-1',
      kind: 'background-task',
      agentSessionId: sessionId ?? null,
      taskId: 'task-1',
      status: 'completed',
      summary: 'Research done',
      outputFile: '/tmp/task-1.out',
    });
    vi.advanceTimersByTime(ADOPTION_DEADLINE_MS + 100);
    expect(agent.isRunning()).toBe(false);
    return 'run-1';
  }

  it('backgroundTask_whenTheReportBackLandsAfterItsRelease_reattachesTheTurnAndShowsIt', () => {
    vi.useFakeTimers();
    try {
      const requestId: string = releaseAnAdoptedReportBack();

      // The model finally finishes thinking and its first message lands.
      fireEvent({ requestId, kind: 'tool-start', toolId: 'w1', name: 'Write', detail: 'memory' });

      expect(agent.isRunning()).toBe(true);
      expect(
        agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'w1'),
      ).toBe(true);
      fireEvent({ requestId, kind: 'status', state: 'completed', detail: '' });
      expect(agent.isRunning()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('backgroundTask_whenAReleasedTurnAsksAQuestion_theQuestionIsShown', () => {
    vi.useFakeTimers();
    try {
      const requestId: string = releaseAnAdoptedReportBack();

      fireEvent({
        requestId,
        kind: 'input-request',
        inputId: 'q1',
        question: 'Which next?',
        choices: [],
      });

      // A question nobody sees blocks the agent forever: it must render, and the turn is live again.
      expect(lastItem()).toMatchObject({
        kind: 'input-request',
        inputId: 'q1',
        inputState: 'pending',
      });
      expect(agent.isRunning()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sessionEvent_afterStop_doesNotReattachTheStoppedTurn', () => {
    vi.useFakeTimers();
    try {
      const requestId: string = releaseAnAdoptedReportBack();

      agent.stop();
      fireEvent({ requestId, kind: 'text', delta: 'one last word', messageUuid: 'm9' });

      expect(agent.isRunning()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sessionEvent_fromAnotherRun_whileIdle_isStillDropped', () => {
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    fireEvent({ requestId: 'run-99', kind: 'tool-start', toolId: 'x', name: 'Read', detail: 'f' });

    expect(agent.isRunning()).toBe(false);
    expect(
      agent.items().some((i: AgentItem): boolean => i.kind === 'tool' && i.toolId === 'x'),
    ).toBe(false);
  });

  it('phase_followsTheConversation_emptyWorkingWaitingIdle', () => {
    // The one signal every control is enabled from (agent-controls.ts). Each transition here is a
    // column of the table.
    expect(agent.phase()).toBe('empty');
    expect(agent.controls().newChat).toBe(false);

    agent.send('hi');
    expect(agent.phase()).toBe('working');
    expect(agent.controls().stop).toBe(true);
    expect(agent.controls().engine).toBe(false);

    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Write',
      detail: 'x',
      hasWorkspace: true,
    });
    expect(agent.phase()).toBe('waiting');
    expect(agent.controls().stop).toBe(true);
    expect(agent.controls().attach).toBe(false);

    const prompt: AgentItem | undefined = agent
      .items()
      .find((i: AgentItem): boolean => i.kind === 'permission' && i.permissionId === 'p1');
    agent.respondPermission(prompt!, false);
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    expect(agent.phase()).toBe('idle');
    expect(agent.controls().newChat).toBe(true);
    expect(agent.controls().compact).toBe(true);
    expect(agent.controls().stop).toBe(false);
  });

  it('stopTask_forATaskThisConversationIsNotRunning_asksNothing', () => {
    agent.send('go');
    agent.stopTask('ghost');
    expect(stopTaskCalls).toEqual([]);
  });

  it('sessionEnded_untracksEveryTaskTheSessionWasRunning', () => {
    // A task cannot outlive its session. When the session is reaped, evicted or stopped, whatever is
    // still listed will never settle through the lifecycle — so it leaves the menu with a warning
    // rather than sitting there as running forever.
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    startTask(sessionId, 'task-1');
    startTask(sessionId, 'task-2', { skipTranscript: true });
    expect(agent.tasks().length).toBe(2);

    // Another conversation's session ending is not this one's business.
    fireEvent({
      requestId: 'run-1',
      kind: 'session-ended',
      agentSessionId: 'someone-else',
      reason: 'idle',
    });
    expect(agent.tasks().length).toBe(2);

    fireEvent({
      requestId: 'run-1',
      kind: 'session-ended',
      agentSessionId: sessionId ?? '',
      reason: 'idle',
    });

    expect(agent.tasks()).toEqual([]);
    const notice: AgentItem | undefined = agent
      .items()
      .find(
        (i: AgentItem): boolean => i.kind === 'notice' && i.text === 'Background tasks untracked',
      );
    expect(notice).toBeDefined();
    // The ambient task left silently: only the visible one is named.
    expect((notice as { detail?: string }).detail).toContain('doing task-1');
    expect((notice as { detail?: string }).detail).not.toContain('doing task-2');
    expect((notice as { detail?: string }).detail).toContain('idle');
  });

  it('sessionEnded_withNoTasks_saysNothing', () => {
    agent.send('go');
    const sessionId: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    const before: number = agent.items().length;

    fireEvent({
      requestId: 'run-1',
      kind: 'session-ended',
      agentSessionId: sessionId ?? '',
      reason: 'idle',
    });

    expect(agent.items().length).toBe(before);
  });

  it('setRemoteControlEnabled_whileBusy_stillReAimsTheLiveSession', () => {
    agent.send('hello');
    const first: string | undefined = runCalls[0].agentSessionId;

    // Mid-run is precisely when remote control is wanted; the push lands on the live session rather
    // than being skipped until a reopen that a held-open session never performs.
    agent.setRemoteControlEnabled(true);

    expect(agent.isRunning()).toBe(true);
    expect(remoteControlCalls).toEqual([{ agentSessionId: first, mode: 'control' }]);
  });

  it('clear_closesTheLiveSessionAndMintsAFreshOne', () => {
    agent.send('hello');
    const first: string | undefined = runCalls[0].agentSessionId;

    agent.clear();
    agent.send('fresh');

    expect(closeSessionCalls).toContain(first);
    expect(runCalls[1].agentSessionId).not.toBe(first);
  });

  it('send_whenCalled_pushesAUserItemAndStartsARun', () => {
    agent.send('hello');

    expect(runCalls).toHaveLength(1);
    expect(runCalls[0].providerId).toBe('claude');
    expect(runCalls[0].prompt).toBe('hello');
    expect(runCalls[0].workspaceRoot).toBeNull();
    expect(lastItem()?.kind).toBe('user');
    expect(lastItem()?.text).toBe('hello');
    expect(agent.isRunning()).toBe(true);
  });

  it('send_whenModelSelectedOnTheEngine_forwardsIt', async () => {
    const engine: AgentEngine = TestBed.inject(AgentEngine);
    await engine.loadProviders();
    engine.setModel('claude-sonnet-4-6');

    agent.send('hi');

    expect(runCalls[0].model).toBe('claude-sonnet-4-6');
  });

  it('send_whenPostureAndCapConfigured_forwardsThemFromSettings', () => {
    const settings: Settings = TestBed.inject(Settings);
    settings.setAiPermissionPosture('custom');
    settings.setAiTokenCap(8000);

    agent.send('hi');

    // Custom with File Edits at its default, Allowed, is what Allow Edits was.
    expect(runCalls[0].permissionPosture).toBe('auto-edits');
    expect(runCalls[0].tokenCap).toBe(8000);
    // The default wall-clock budget (10 minutes) rides every run in milliseconds.
    expect(runCalls[0].runTimeoutMs).toBe(600_000);
  });

  it('send_underCustom_sendsEachLevelAsTheToolsPolicy', () => {
    const settings: Settings = TestBed.inject(Settings);
    settings.setAiPermissionLevel('shell', 'allow');
    settings.setAiPermissionLevel('webSearch', 'deny');
    settings.setAiPermissionPosture('custom');

    agent.send('hi');

    expect(runCalls[0].toolPolicies).toEqual({ Bash: 'allow', WebSearch: 'deny' });
  });

  /**
   * Puts the agent in a workspace whose file Allows the shell and Denies web search (#1167), with the
   * values accepted here given.
   * @param applying The widening values accepted here.
   * @returns Returns the spy standing in for the workspace's layer.
   */
  function inWorkspace(applying: readonly string[]): MockInstance<WorkspacePermissions['layer']> {
    TestBed.inject(Settings).setAiPermissionPosture('custom');
    vi.spyOn(agent, 'runWorkspaceRoot').mockReturnValue('/work/studio');
    return vi.spyOn(TestBed.inject(WorkspacePermissions), 'layer').mockReturnValue({
      settings: { levels: { shell: 'allow', webSearch: 'deny' } },
      applying,
    });
  }

  it('send_inAWorkspace_itsNarrowingLevelsApply_andItsWideningOnesWaitUntilAccepted', () => {
    const layer: MockInstance<WorkspacePermissions['layer']> = inWorkspace([]);

    agent.send('hi');

    expect(layer).toHaveBeenCalledWith('/work/studio');
    expect(runCalls[0].toolPolicies).toEqual({ WebSearch: 'deny' });
  });

  it('send_inAWorkspace_aWideningLevelAcceptedHere_applies', () => {
    inWorkspace(['level:shell:allow']);

    agent.send('hi');

    expect(runCalls[0].toolPolicies).toEqual({ Bash: 'allow', WebSearch: 'deny' });
  });

  it('send_underPromptAll_sendsTheDeniedLevelsButNotTheAllowedOnes', () => {
    const settings: Settings = TestBed.inject(Settings);
    settings.setAiPermissionLevel('shell', 'allow');
    settings.setAiPermissionLevel('webSearch', 'deny');
    settings.setAiPermissionPosture('prompt');

    agent.send('hi');

    expect(runCalls[0].toolPolicies).toEqual({ WebSearch: 'deny' });
  });

  it('send_whenTheRunTimeLimitIsChanged_forwardsItInMilliseconds', () => {
    TestBed.inject(Settings).set('ai.runTimeoutMinutes', 2);

    agent.send('hi');

    expect(runCalls[0].runTimeoutMs).toBe(120_000);
  });

  it('send_whenBlank_isIgnored', () => {
    agent.send('   ');

    expect(runCalls).toHaveLength(0);
  });

  it('hasMessages_isFalseUntilTheTranscriptHasAnItem', () => {
    expect(agent.hasMessages()).toBe(false);

    agent.send('hi');

    expect(agent.hasMessages()).toBe(true);
  });

  it('hasMessages_whenTheSendIsBlankAndIgnored_staysFalse', () => {
    agent.send('   ');

    expect(agent.hasMessages()).toBe(false);
  });

  it('onText_whenStreamed_appendsToAnAssistantItem', async () => {
    agent.send('hi');

    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'Hel' });
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'lo' });
    await settleStream();

    expect(lastItem()?.kind).toBe('assistant');
    expect(lastItem()?.text).toBe('Hello');
  });

  it('onEvent_whenRequestIdMismatches_isIgnored', () => {
    agent.send('hi');

    fireEvent({ requestId: 'other', kind: 'text', delta: 'nope' });

    expect(lastItem()?.kind).toBe('user');
  });

  it('onTool_whenStartedThenEnded_tracksTheToolState', () => {
    agent.send('hi');

    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 't1', name: 'Write', detail: 'x' });
    expect(lastItem()?.toolState).toBe('running');

    fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 't1', ok: true, detail: 'done' });
    expect(lastItem()?.toolState).toBe('ok');
  });

  it('onTool_whenAnEarlierCallEnds_marksThatCallAndNotTheLatest', () => {
    agent.send('hi');
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 't1', name: 'Read', detail: 'a' });
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 't2', name: 'Read', detail: 'b' });

    fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 't1', ok: false, detail: 'failed' });

    const states: readonly (string | undefined)[] = agent
      .items()
      .filter((item: AgentItem): boolean => item.kind === 'tool')
      .map((item: AgentItem): string | undefined => item.toolState);
    expect(states).toEqual(['error', 'running']);
  });

  it('onTool_whenAnUnknownCallEnds_leavesTheTranscriptAlone', () => {
    agent.send('hi');
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 't1', name: 'Read', detail: 'a' });
    const before: readonly AgentItem[] = agent.items();

    fireEvent({ requestId: 'run-1', kind: 'tool-end', toolId: 'nope', ok: true, detail: '' });

    expect(agent.items()).toBe(before);
  });

  it('onTool_whenPayloadsAreCarried_storesTheRawInputAndOutput', () => {
    agent.send('hi');

    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 't1',
      name: 'Bash',
      detail: 'ls',
      input: '{\n  "command": "ls"\n}',
    });
    expect(lastItem()?.toolInput).toBe('{\n  "command": "ls"\n}');

    fireEvent({
      requestId: 'run-1',
      kind: 'tool-end',
      toolId: 't1',
      ok: false,
      detail: 'failed',
      output: 'ls: no such directory',
    });
    expect(lastItem()?.toolState).toBe('error');
    expect(lastItem()?.toolOutput).toBe('ls: no such directory');
  });

  it('permission_whenRaisedThenAnswered_resolvesTheItemAndReplies', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Write',
      detail: 'x',
      hasWorkspace: true,
    });
    expect(agent.awaitingDecision()).toBe(true);

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondPermission(item, true);
    }

    expect(permissionReplies).toEqual([{ permissionId: 'p1', granted: true }]);
    expect(agent.awaitingDecision()).toBe(false);
    expect(lastItem()?.permissionState).toBe('allowed');
    expect(lastItem()?.permissionHasWorkspace).toBe(true);
  });

  it('permission_withAProposedChange_putsItsDiffOnThePrompt', async () => {
    // #891: worked out when the request arrives, so the card shows what was asked.
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Edit',
      detail: '/ws/a.ts',
      hasWorkspace: true,
      change: { path: '/ws/a.ts', edits: [{ oldText: 'a', newText: 'b' }] },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(lastItem()?.permissionDiff?.path).toBe('/ws/a.ts');
    expect(lastItem()?.permissionDiff?.additions).toBe(1);
  });

  it('workspaceProposal_putsACardInTheConversation_whichSettlesOnce', () => {
    // #876: the agent tab's agent offers a workspace; the user acts on the card when they choose.
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'workspace-proposal',
      proposalId: 'w1',
      name: 'todo-app',
      summary: 'A list that remembers.',
      handoff: '# Plan',
    });

    const item: AgentItem | undefined = lastItem();
    expect(item).toMatchObject({
      kind: 'workspace-proposal',
      proposalName: 'todo-app',
      proposalSummary: 'A list that remembers.',
      proposalHandoff: '# Plan',
      proposalState: 'pending',
    });

    agent.settleProposal(item!, 'created', '/Users/me/todo-app');
    agent.settleProposal(lastItem()!, 'dismissed');

    expect(lastItem()).toMatchObject({
      proposalState: 'created',
      proposalPath: '/Users/me/todo-app',
    });
  });

  it('permission_whenGrantedWithARememberScope_forwardsAndRecordsIt', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Bash',
      detail: 'ls',
      hasWorkspace: true,
    });

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondPermission(item, true, 'workspace');
    }

    expect(permissionReplies).toEqual([
      { permissionId: 'p1', granted: true, remember: 'workspace' },
    ]);
    expect(lastItem()?.permissionRemember).toBe('workspace');
  });

  it('permission_networkHostAllowedAlways_isAddedToTheTrustedHosts_once_andNeverNarrowsAnything', () => {
    // #1161: an always-allowed host goes on the list that only widens. On the user's own allowed list
    // an empty list would become non-empty, turning Codex's network off and narrowing the API tools.
    const settings: Settings = TestBed.inject(Settings);
    settings.setAiAllowedNetworkLocations([]);
    settings.setAiDevelopmentHosts(['github.com']);
    agent.send('hi');
    for (const permissionId of ['p1', 'p2']) {
      fireEvent({
        requestId: 'run-1',
        kind: 'permission',
        permissionId,
        name: 'Network',
        detail: 'example.org',
        hasWorkspace: true,
        remembers: 'host',
      });
      const item: AgentItem | undefined = lastItem();
      if (item !== undefined) {
        agent.respondPermission(item, true, 'always');
      }
    }

    expect(settings.aiDevelopmentHosts()).toEqual(['github.com', 'example.org']);
    expect(settings.aiAllowedNetworkLocations()).toEqual([]);
  });

  it('permission_networkHostAllowedForTheWorkspace_leavesBothListsAlone', () => {
    const settings: Settings = TestBed.inject(Settings);
    settings.setAiAllowedNetworkLocations(['github.com']);
    settings.setAiDevelopmentHosts([]);
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Network',
      detail: 'example.org',
      hasWorkspace: true,
      remembers: 'host',
    });
    const item: AgentItem | undefined = lastItem();
    if (item !== undefined) {
      agent.respondPermission(item, true, 'workspace');
    }

    expect(settings.aiAllowedNetworkLocations()).toEqual(['github.com']);
    expect(settings.aiDevelopmentHosts()).toEqual([]);
  });

  it('permission_whenDeniedWithARememberScope_dropsTheScope', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Bash',
      detail: 'ls',
      hasWorkspace: false,
    });

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondPermission(item, false, 'always');
    }

    expect(permissionReplies).toEqual([{ permissionId: 'p1', granted: false }]);
    expect(lastItem()?.permissionState).toBe('denied');
    expect(lastItem()?.permissionRemember).toBeUndefined();
  });

  it('permissionDismissed_whenAnsweredElsewhere_withdrawsThePendingPromptWithoutReplying', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Bash',
      detail: 'ls',
      hasWorkspace: false,
    });
    expect(agent.awaitingDecision()).toBe(true);

    // A remote peer answered the same prompt from another device; the main process withdraws it.
    fireEvent({ requestId: 'run-1', kind: 'permission-dismissed', permissionId: 'p1' });

    expect(agent.awaitingDecision()).toBe(false);
    expect(lastItem()?.permissionState).toBe('dismissed');
    // No local reply was sent — the run was already settled elsewhere.
    expect(permissionReplies).toEqual([]);
  });

  it('permissionDismissed_forAnUnknownOrSettledPrompt_isANoOp', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Bash',
      detail: 'ls',
      hasWorkspace: false,
    });
    const item: AgentItem | undefined = lastItem();
    if (item !== undefined) {
      agent.respondPermission(item, true);
    }
    // Dismissing an already-answered prompt must not change its settled state.
    fireEvent({ requestId: 'run-1', kind: 'permission-dismissed', permissionId: 'p1' });
    expect(lastItem()?.permissionState).toBe('allowed');
  });

  it('inputRequest_whenRaised_pushesAPendingQuestionAndAwaitsTheUser', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'input-request',
      inputId: 'q1',
      question: 'Which approach?',
      choices: [{ label: 'A', description: 'the safe one (recommended)' }, { label: 'B' }],
    });

    expect(agent.awaitingDecision()).toBe(true);
    expect(agent.pendingInput()?.inputQuestion).toBe('Which approach?');
    expect(agent.pendingInput()?.inputChoices).toEqual([
      { label: 'A', description: 'the safe one (recommended)' },
      { label: 'B' },
    ]);
    expect(lastItem()?.inputState).toBe('pending');
  });

  it('respondInput_whenAnswered_repliesAndSettlesTheItem', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'input-request',
      inputId: 'q1',
      question: 'Name?',
      choices: [],
    });

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondInput(item, 'orders-db');
    }

    expect(inputReplies).toEqual([{ inputId: 'q1', answer: 'orders-db' }]);
    expect(agent.awaitingDecision()).toBe(false);
    expect(agent.pendingInput()).toBeUndefined();
    expect(lastItem()?.inputState).toBe('answered');
    expect(lastItem()?.inputAnswer).toBe('orders-db');
  });

  it('respondInput_whenDeclined_repliesNullAndDismissesTheItem', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'input-request',
      inputId: 'q1',
      question: 'Name?',
      choices: [],
    });

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondInput(item, null);
    }

    expect(inputReplies).toEqual([{ inputId: 'q1', answer: null }]);
    expect(lastItem()?.inputState).toBe('dismissed');
  });

  it('inputDismissed_whenAnsweredElsewhere_withdrawsThePendingQuestionWithoutReplying', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'input-request',
      inputId: 'q1',
      question: 'Name?',
      choices: [],
    });
    expect(agent.awaitingDecision()).toBe(true);

    // A remote peer answered the question from another device; the main process withdraws it locally.
    fireEvent({ requestId: 'run-1', kind: 'input-dismissed', inputId: 'q1' });

    expect(agent.awaitingDecision()).toBe(false);
    expect(agent.pendingInput()).toBeUndefined();
    expect(lastItem()?.inputState).toBe('dismissed');
    // No local reply was sent — the run was already settled elsewhere.
    expect(inputReplies).toEqual([]);
  });

  it('respondInput_whenAlreadySettled_isIgnored', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'input-request',
      inputId: 'q1',
      question: 'Name?',
      choices: [],
    });
    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondInput(item, 'first');
      agent.respondInput({ ...item, inputState: 'answered' }, 'second');
    }

    expect(inputReplies).toHaveLength(1);
  });

  it('status_whenRunEndsWithAPendingQuestion_dismissesIt', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'input-request',
      inputId: 'q1',
      question: 'Name?',
      choices: [],
    });

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

    expect(agent.pendingInput()).toBeUndefined();
    const question: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.kind === 'input-request');
    expect(question?.inputState).toBe('dismissed');
  });

  it('restore_whenAQuestionWasPersistedPending_normalisesItToDismissed', () => {
    agent.restore([
      { id: 'item-1', kind: 'user', text: 'hi' },
      {
        id: 'item-2',
        kind: 'input-request',
        text: '',
        inputId: 'q1',
        inputQuestion: 'Name?',
        inputChoices: [],
        inputState: 'pending',
      },
    ]);

    expect(agent.pendingInput()).toBeUndefined();
    const question: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.kind === 'input-request');
    expect(question?.inputState).toBe('dismissed');
  });

  it('restore_whenChoicesWerePersistedAsStrings_liftsThemToLabelledChoices', () => {
    agent.restore([
      {
        id: 'item-1',
        kind: 'input-request',
        text: '',
        inputId: 'q1',
        inputQuestion: 'Which approach?',
        inputChoices: ['A', 'B'] as unknown as AgentItem['inputChoices'],
        inputState: 'answered',
        inputAnswer: 'A',
      },
    ]);

    const question: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.kind === 'input-request');
    expect(question?.inputChoices).toEqual([{ label: 'A' }, { label: 'B' }]);
  });

  it('subagent_whenTextIsAttributed_doesNotMergeIntoTheTopLevelStream', async () => {
    agent.send('hi');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'top-level' });
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'task-1',
      name: 'Task',
      detail: 'Explore the repo',
      agentType: 'Explore',
    });
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'nested', parentToolId: 'task-1' });
    await settleStream();

    const items: readonly AgentItem[] = agent.items();
    const top: AgentItem | undefined = items.find(
      (item: AgentItem): boolean => item.kind === 'assistant' && item.parentToolId === undefined,
    );
    const nested: AgentItem | undefined = items.find(
      (item: AgentItem): boolean => item.parentToolId === 'task-1' && item.kind === 'assistant',
    );
    const task: AgentItem | undefined = items.find(
      (item: AgentItem): boolean => item.toolId === 'task-1',
    );
    expect(top?.text).toBe('top-level');
    expect(nested?.text).toBe('nested');
    expect(task?.agentType).toBe('Explore');
  });

  it('subagent_whenToolsRun_attributesThemToTheirLane', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'task-1',
      name: 'Task',
      detail: 'Explore',
      agentType: 'Explore',
    });
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 't2',
      name: 'Grep',
      detail: 'pattern',
      parentToolId: 'task-1',
    });
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-end',
      toolId: 't2',
      ok: true,
      detail: 'done',
      parentToolId: 'task-1',
    });

    const nestedTool: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.toolId === 't2');
    expect(nestedTool?.parentToolId).toBe('task-1');
    expect(nestedTool?.toolState).toBe('ok');
  });

  it('subagentUsage_whenReported_snapshotsOnTheLaneNotTheContextMeter', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-start',
      toolId: 'task-1',
      name: 'Task',
      detail: 'Explore',
      agentType: 'Explore',
    });

    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      parentToolId: 'task-1',
      inputTokens: 4000,
      outputTokens: 100,
      costUsd: null,
    });
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      parentToolId: 'task-1',
      inputTokens: 5000,
      outputTokens: 200,
      costUsd: null,
    });

    // The lane reflects the sub-agent's latest occupancy snapshot (5000 + 200), not the sum of every
    // round-trip's re-sent context — accumulating would re-count the cached context each round-trip.
    const task: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.toolId === 'task-1');
    expect(task?.agentTokens).toBe(5200);
    expect(agent.contextTokens()).toBe(0);

    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 12_000,
      outputTokens: 500,
      costUsd: 0.05,
    });
    expect(agent.contextTokens()).toBe(12_500);
  });

  it('contextWindow_whenATurnReportsOne_outranksTheListedWindow_forThatModelOnly', async () => {
    await TestBed.inject(AgentEngine).loadProviders();
    expect(agent.contextWindow()).toBe(1_000_000);
    agent.send('hi');

    // A sub-agent's window is its own and never becomes the conversation's.
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      parentToolId: 'task-1',
      inputTokens: 100,
      outputTokens: 10,
      costUsd: null,
      contextWindow: 200_000,
    });
    expect(agent.contextWindow()).toBe(1_000_000);

    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 12_000,
      outputTokens: 500,
      costUsd: null,
      contextWindow: 400_000,
    });
    expect(agent.contextWindow()).toBe(400_000);

    // Another model falls back to its listed window, and the reported one returns with its model.
    agent.setModel('claude-sonnet-4-6');
    expect(agent.contextWindow()).toBe(1_000_000);
    agent.setModel('claude-opus-4-8');
    expect(agent.contextWindow()).toBe(400_000);
  });

  it('editDecision_whenRaisedThenApplied_repliesAndSettlesTheItem', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'edit-decision',
      decisionId: 'd1',
      name: 'the active document',
      detail: '+2 lines, +40 characters',
      hasDiff: true,
    });
    expect(agent.awaitingDecision()).toBe(true);

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondEditDecision(item, 'yes-auto');
    }

    expect(editDecisions).toEqual([{ decisionId: 'd1', choice: 'yes-auto' }]);
    expect(agent.awaitingDecision()).toBe(false);
    expect(lastItem()?.decisionState).toBe('applied');
    expect(lastItem()?.decisionAuto).toBe(true);
  });

  it('editDecision_whenRejected_settlesRejected', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'edit-decision',
      decisionId: 'd1',
      name: 'the markdown document',
      detail: '',
      hasDiff: false,
    });

    const item: AgentItem | undefined = lastItem();
    expect(item).toBeDefined();
    if (item !== undefined) {
      agent.respondEditDecision(item, 'no');
    }

    expect(editDecisions).toEqual([{ decisionId: 'd1', choice: 'no' }]);
    expect(lastItem()?.decisionState).toBe('rejected');
    expect(lastItem()?.decisionHasDiff).toBe(false);
  });

  it('status_whenRunEndsWithAPendingEditDecision_dismissesIt', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'edit-decision',
      decisionId: 'd1',
      name: 'the active document',
      detail: '',
      hasDiff: true,
    });

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

    const decision: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.kind === 'edit-decision');
    expect(decision?.decisionState).toBe('dismissed');
    expect(agent.awaitingDecision()).toBe(false);
  });

  it('status_whenAborted_endsTheRun', () => {
    agent.send('hi');

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

    expect(agent.isRunning()).toBe(false);
  });

  it('status_whenErrorWithDetail_foldsAStructuredErrorItem', () => {
    agent.send('hi');

    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Ollama is not running.',
    });

    expect(agent.isRunning()).toBe(false);
    expect(lastItem()?.kind).toBe('error');
    expect(lastItem()?.text).toBe('Ollama is not running.');
    expect(lastItem()?.errorPrompt).toBe('hi');
    // A one-line reason carries everything; there are no extra diagnostics.
    expect(lastItem()?.errorDetail).toBeUndefined();
  });

  it('status_whenErrorWithoutDetail_fallsBackToAGenericMessage', () => {
    agent.send('hi');

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: '' });

    expect(lastItem()?.kind).toBe('error');
    expect(lastItem()?.text).toBe('The agent run ended with an error.');
  });

  it('status_whenErrorIsMultiLine_splitsTheCauseFromTheDiagnostics', () => {
    agent.send('hi');

    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Request failed with status 529\n{"type":"overloaded_error"}',
    });

    expect(lastItem()?.text).toBe('Request failed with status 529');
    expect(lastItem()?.errorDetail).toBe(
      'Request failed with status 529\n{"type":"overloaded_error"}',
    );
  });

  it('status_whenErrorFollowsAFailedTool_capturesTheToolContext', () => {
    agent.send('hi');
    fireEvent({ requestId: 'run-1', kind: 'tool-start', toolId: 't1', name: 'Bash', detail: 'ls' });
    fireEvent({
      requestId: 'run-1',
      kind: 'tool-end',
      toolId: 't1',
      ok: false,
      detail: 'failed',
      output: 'command not found',
    });

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'The run failed.' });

    expect(lastItem()?.errorToolContext).toBe('Bash: command not found');
  });

  it('status_whenABackgroundRunCompletes_raisesASuccessToastThatShowsTheTab', () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    const notifications: Notifications = TestBed.inject(Notifications);
    const owning: Tab = tabs.open('terminal');
    tabs.open('settings');

    agent.send('hello', owning.id);
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    const toast: Notification = notifications.toasts()[0];
    expect(toast.severity).toBe('success');
    expect(toast.title).toBe(`Agent finished — ${owning.title}`);
    expect(toast.actions.map((action): string => action.label)).toEqual(['Show']);

    toast.actions[0].run();
    expect(tabs.activeTab()?.id).toBe(owning.id);
  });

  it('status_whenAWatchedRunCompletes_recordsItWithoutAToast', () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    const notifications: Notifications = TestBed.inject(Notifications);
    const owning: Tab = tabs.open('terminal');

    agent.send('hello', owning.id);
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    expect(notifications.toasts().length).toBe(0);
    expect(notifications.history().length).toBe(1);
  });

  it('status_whenABackgroundRunFails_raisesAStickyErrorWithTheOneLineCause', () => {
    const tabs: Tabs = TestBed.inject(Tabs);
    const notifications: Notifications = TestBed.inject(Notifications);
    const owning: Tab = tabs.open('terminal');
    tabs.open('settings');

    agent.send('hello', owning.id);
    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Request failed\n{"type":"overloaded_error"}',
    });

    const toast: Notification = notifications.toasts()[0];
    expect(toast.severity).toBe('error');
    expect(toast.sticky).toBe(true);
    expect(toast.title).toBe(`Agent failed — ${owning.title}`);
    expect(toast.detail).toBe('Request failed');
  });

  it('status_whenAborted_raisesNoNotification', () => {
    const notifications: Notifications = TestBed.inject(Notifications);

    agent.send('hello');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

    expect(notifications.toasts().length).toBe(0);
    expect(notifications.history().length).toBe(0);
  });

  it('send_consumesTheAttachedContext_soItRidesTheMessageRatherThanEveryLaterOne', () => {
    agent.attachContext({ path: '/repo/a.ts', kind: 'file' });
    agent.attachContext({ path: 'a.ts — selection #1 (2 lines)', kind: 'selection', content: 'x' });

    agent.send('first');

    expect(runCalls[0].contextPaths).toHaveLength(2);
    // The composer is clean again, so the next message does not silently resend the same context.
    expect(agent.contextPaths()).toEqual([]);

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    agent.send('second');
    expect(runCalls[1].contextPaths).toEqual([]);
  });

  it('retry_afterTheTurnConsumedItsContext_stillResendsThatContext', () => {
    // The turn took the attachments when it started, so a retry has to carry what the item kept —
    // otherwise the re-run is stripped of the very files the failed turn was given.
    agent.attachContext({ path: '/repo/a.ts', kind: 'file' });
    agent.send('do the thing');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'boom' });

    agent.retry(lastItem()!);

    expect(runCalls[1].contextPaths).toEqual([{ path: '/repo/a.ts', kind: 'file' }]);
  });

  it('retry_whenClicked_reRunsTheFailedTurnWithoutDuplicatingTheUserMessage', () => {
    agent.send('do the thing');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'boom' });
    const errorItem: AgentItem = lastItem()!;
    const itemsBefore: number = agent.items().length;

    agent.retry(errorItem);

    expect(runCalls).toHaveLength(2);
    expect(runCalls[1].prompt).toBe('do the thing');
    expect(agent.isRunning()).toBe(true);
    expect(agent.items()).toHaveLength(itemsBefore);
    const retried: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.id === errorItem.id);
    expect(retried?.errorRetried).toBe(true);

    // A spent retry does not fire again, even once the re-run has ended.
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    agent.retry(retried!);
    expect(runCalls).toHaveLength(2);
  });

  it('status_whenCompletedWithNoOutput_notesIt', () => {
    agent.send('hi');

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // Reporting that the model said nothing is Studio talking, so it cannot be assistant text (#691).
    expect(lastItem()?.kind).toBe('notice');
    expect(lastItem()?.text).toBe('The model returned no output');
  });

  it('status_whenCompletedAfterAReply_doesNotNoteEmptyOutput', () => {
    agent.send('hi');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'Hello' });

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    expect(lastItem()?.kind).toBe('assistant');
    expect(lastItem()?.text).toBe('Hello');
  });

  it('send_whileRunningAndSteerAccepted_injectsIntoTheRunWithoutQueueing', async () => {
    steerResult = true;
    agent.send('first');

    agent.send('also do this');
    await Promise.resolve();
    await Promise.resolve();

    expect(steerCalls).toEqual([{ requestId: 'run-1', text: 'also do this' }]);
    expect(agent.queued()).toHaveLength(0);
    expect(runCalls).toHaveLength(1);
    expect(lastItem()?.kind).toBe('user');
    expect(lastItem()?.text).toBe('also do this');
  });

  it('send_whileRunningAndSteerRefused_queuesAndDispatchesOnCompletion', async () => {
    agent.send('first');

    agent.send('follow-up');
    await Promise.resolve();
    await Promise.resolve();

    expect(agent.queued()).toHaveLength(1);
    expect(agent.queued()[0].text).toBe('follow-up');
    // The queued message is not yet in the transcript.
    expect(lastItem()?.text).toBe('first');

    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'done first' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    expect(agent.queued()).toHaveLength(0);
    expect(runCalls).toHaveLength(2);
    expect(runCalls[1].prompt).toBe('follow-up');
    expect(agent.isRunning()).toBe(true);
    expect(lastItem()?.kind).toBe('user');
    expect(lastItem()?.text).toBe('follow-up');
  });

  it('queue_whenTheRunFailsOrAborts_isHeldRatherThanDispatched', async () => {
    agent.send('first');
    agent.send('follow-up');
    await Promise.resolve();
    await Promise.resolve();

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

    expect(agent.queued()).toHaveLength(1);
    expect(runCalls).toHaveLength(1);
  });

  it('queue_whenEntriesAreRemovedOrTaken_editsBeforeDispatch', async () => {
    agent.send('first');
    agent.send('one');
    agent.send('two');
    await Promise.resolve();
    await Promise.resolve();
    expect(agent.queued()).toHaveLength(2);

    const taken: string | null = agent.takeQueued(agent.queued()[0].id);
    expect(taken).toBe('one');
    agent.removeQueued(agent.queued()[0].id);

    expect(agent.queued()).toHaveLength(0);
  });

  it('restore_whenAQueueWasPersisted_rehydratesItForTheNextCompletedRun', () => {
    agent.restore([{ id: 'item-1', kind: 'user', text: 'hi' }], null, ['queued follow-up']);

    expect(agent.queued()).toHaveLength(1);
    expect(agent.queued()[0].text).toBe('queued follow-up');

    // The queue drains after the next completed run.
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'ok' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    expect(agent.queued()).toHaveLength(0);
    expect(runCalls).toHaveLength(2);
    expect(runCalls[1].prompt).toBe('queued follow-up');
  });

  it('send_whenImagesAttached_carriesThemOnTheItemAndTheRun', () => {
    const image: AiImageRef = { mediaType: 'image/png', data: 'aWJt', name: 'shot.png' };

    agent.send('what is wrong in this screenshot?', undefined, undefined, [image]);

    expect(lastItem()?.kind).toBe('user');
    expect(lastItem()?.images).toEqual([image]);
    expect(runCalls[0].images).toEqual([image]);
  });

  it('send_whileRunningWithImages_queuesWithoutAttemptingToSteer', async () => {
    steerResult = true;
    const image: AiImageRef = { mediaType: 'image/png', data: 'aWJt' };
    agent.send('first');

    agent.send('look at this', undefined, undefined, [image]);
    await Promise.resolve();
    await Promise.resolve();

    // The steer channel is text-only: an image-carrying message queues directly.
    expect(steerCalls).toEqual([]);
    expect(agent.queued()).toHaveLength(1);

    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'ok' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    expect(runCalls[1].images).toEqual([image]);
    expect(lastItem()?.images).toEqual([image]);
  });

  it('onText_whenChunksCarryAMessageUuid_recordsTheBranchAnchor', async () => {
    agent.send('hi');

    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'Hel', messageUuid: 'uuid-1' });
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'lo', messageUuid: 'uuid-1' });
    await settleStream();

    expect(lastItem()?.text).toBe('Hello');
    expect(lastItem()?.providerMessageId).toBe('uuid-1');
  });

  it('rewind_whenEditingAPriorMessage_truncatesAndForksTheSessionAtTheKeptAnchor', () => {
    agent.send('first');
    fireEvent({ requestId: 'run-1', kind: 'session', sessionId: 'sess-1' });
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'reply one', messageUuid: 'uuid-1' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    agent.send('second');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'reply two', messageUuid: 'uuid-2' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    const secondUser: AgentItem = agent
      .items()
      .filter((item: AgentItem): boolean => item.kind === 'user')[1];

    agent.rewind(secondUser, 'second, but better');

    // The transcript keeps only the items before the rewind point, plus the edited message.
    expect(agent.items().map((item: AgentItem): string => item.text)).toEqual([
      'first',
      'reply one',
      'second, but better',
    ]);
    // The original line is published as a branch point for the hosting conversation to preserve.
    expect(agent.branch().epoch).toBe(1);
    expect(agent.branch().origin).toHaveLength(4);
    expect(agent.branch().originSessionId).toBe('sess-1');
    // The re-run forks the session resumed up to the last kept assistant message.
    expect(runCalls).toHaveLength(3);
    expect(runCalls[2].prompt).toBe('second, but better');
    expect(runCalls[2].resumeSessionId).toBe('sess-1');
    expect(runCalls[2].resumeSessionAt).toBe('uuid-1');
    expect(runCalls[2].forkSession).toBe(true);
    // The fork anchor is consumed: a later ordinary send does not fork again.
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'better reply' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    agent.send('carry on');
    expect(runCalls[3].forkSession).toBe(false);
    expect(runCalls[3].resumeSessionAt).toBeNull();
  });

  it('rewind_whenNoAnchorRemains_startsAFreshSession', () => {
    agent.send('first');
    fireEvent({ requestId: 'run-1', kind: 'session', sessionId: 'sess-1' });
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'reply', messageUuid: 'uuid-1' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    const firstUser: AgentItem = agent
      .items()
      .find((item: AgentItem): boolean => item.kind === 'user')!;

    agent.rewind(firstUser, 'a different opening');

    // Nothing kept before the rewind point: the branch must not resume a session that still
    // contains the discarded turns.
    expect(runCalls[1].resumeSessionId).toBeNull();
    expect(runCalls[1].forkSession).toBe(false);
    expect(agent.items().map((item: AgentItem): string => item.text)).toEqual([
      'a different opening',
    ]);
  });

  it('stop_whenRunning_abortsTheRun', () => {
    agent.send('hi');

    agent.stop();

    expect(abortCalls).toEqual(['run-1']);
  });

  it('clear_whenCalled_emptiesTheTranscript', () => {
    agent.send('hi');

    agent.clear();

    expect(agent.items()).toHaveLength(0);
  });

  it('send_onAFreshConversation_resumesNoSession', () => {
    agent.send('hi');

    expect(runCalls[0].resumeSessionId).toBeNull();
  });

  it('session_whenReceived_isSentAsResumeOnTheNextTurn', () => {
    agent.send('first');
    fireEvent({ requestId: 'run-1', kind: 'session', sessionId: 'sess-abc' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.send('second');

    expect(runCalls).toHaveLength(2);
    expect(runCalls[1].resumeSessionId).toBe('sess-abc');
  });

  it('clear_whenCalled_forgetsTheSession', () => {
    agent.send('first');
    fireEvent({ requestId: 'run-1', kind: 'session', sessionId: 'sess-abc' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.clear();
    agent.send('fresh');

    expect(runCalls[1].resumeSessionId).toBeNull();
  });

  it('restore_whenGivenASession_resumesItOnTheNextTurn', () => {
    agent.restore([{ id: 'item-1', kind: 'user', text: 'earlier' }], 'sess-restored');

    agent.send('again');

    expect(runCalls[0].resumeSessionId).toBe('sess-restored');
  });

  it('restore_whenCalled_replacesTheTranscriptAndReseedsItemIds', () => {
    const items: AgentItem[] = [
      { id: 'item-3', kind: 'user', text: 'earlier' },
      { id: 'item-4', kind: 'assistant', text: 'reply' },
    ];

    agent.restore(items);

    expect(agent.items()).toHaveLength(2);
    expect(agent.items()[0].text).toBe('earlier');

    // A subsequent send appends past the restored maximum id (item-4 → item-5), not colliding.
    agent.send('again');

    expect(lastItem()?.kind).toBe('user');
    expect(lastItem()?.id).toBe('item-5');
  });

  it('billedPerToken_onlyForAnApiKeyConnection (#882)', () => {
    // A subscription is a flat fee, so a cost its provider reports is not money spent.
    const settings: Settings = TestBed.inject(Settings);
    settings.set('ai.connections', [
      { id: 'claude', auth: 'local-login' } as unknown as AiConnection,
    ]);
    expect(agent.billedPerToken()).toBe(false);

    settings.set('ai.connections', [{ id: 'claude', auth: 'api-key' } as unknown as AiConnection]);
    expect(agent.billedPerToken()).toBe(true);
  });

  it('usage_whenReported_setsContextTokensToInputPlusOutputAndAccumulatesCost', () => {
    agent.send('hi');

    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 1200,
      outputTokens: 300,
      costUsd: 0.02,
    });

    expect(agent.contextTokens()).toBe(1500);
    expect(agent.costUsd()).toBeCloseTo(0.02, 5);
  });

  it('usage_whenReportedAcrossTurns_replacesContextButAccumulatesCost', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 1000,
      outputTokens: 200,
      costUsd: 0.01,
    });
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 4000,
      outputTokens: 500,
      costUsd: 0.03,
    });

    // The latest turn's input already re-sends the whole context, so context is replaced, not summed.
    expect(agent.contextTokens()).toBe(4500);
    // Cost is real spend and accumulates.
    expect(agent.costUsd()).toBeCloseTo(0.04, 5);
  });

  it('usage_whenCostIsNull_leavesCostUnchanged', () => {
    agent.send('hi');

    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 800,
      outputTokens: 100,
      costUsd: null,
    });

    expect(agent.contextTokens()).toBe(900);
    expect(agent.costUsd()).toBe(0);
  });

  it('clear_whenCalled_resetsTheContextAndCostReadout', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 1000,
      outputTokens: 200,
      costUsd: 0.05,
    });

    agent.clear();

    expect(agent.contextTokens()).toBe(0);
    expect(agent.costUsd()).toBe(0);
  });

  it('compact_whenSuccessful_dropsTheContextReadoutToZero', () => {
    agent.send('hi');
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 5000,
      outputTokens: 500,
      costUsd: 0.05,
    });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.compact();
    // A compaction run's own usage must not spike the meter; it is ignored while compacting.
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 5500,
      outputTokens: 400,
      costUsd: 0.02,
    });
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'Summary of the chat.' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    expect(agent.contextTokens()).toBe(0);
    // The summary replaced the transcript, so the meter refills from the next real turn.
    expect(agent.items()).toHaveLength(1);
  });

  /**
   * Runs a turn that leaves the conversation using the given share of the 1,000,000-token window.
   * @param text The message.
   * @param tokens The tokens the turn reports in use.
   */
  function turnUsing(text: string, tokens: number): void {
    agent.send(text);
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: tokens,
      outputTokens: 0,
      costUsd: null,
    });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
  }

  it('autoCompact_whenOff_neitherOffersNorCompacts', async () => {
    await TestBed.inject(AgentEngine).loadProviders();
    expect(agent.contextWindow()).toBe(1_000_000);
    turnUsing('hi', 950_000);

    expect(agent.contextAtThreshold()).toBe(false);
    expect(agent.compactOffered()).toBe(false);
    expect(runCalls).toHaveLength(1);
  });

  it('autoCompact_whenAsk_offersOnceTheThresholdIsReached_untilDismissed', async () => {
    await TestBed.inject(AgentEngine).loadProviders();
    expect(agent.contextWindow()).toBe(1_000_000);
    TestBed.inject(Settings).set('ai.autoCompactThreshold', 75);

    turnUsing('hi', 700_000);
    expect(agent.compactOffered()).toBe(false);

    turnUsing('more', 800_000);
    expect(agent.compactOffered()).toBe(true);
    // Asking compacts nothing on its own.
    expect(runCalls).toHaveLength(2);

    agent.dismissCompactOffer();
    expect(agent.compactOffered()).toBe(false);
  });

  it('autoCompact_whenAutomatic_compactsAfterTheTurnThatReachedTheThreshold', async () => {
    await TestBed.inject(AgentEngine).loadProviders();
    expect(agent.contextWindow()).toBe(1_000_000);
    TestBed.inject(Settings).set('ai.autoCompactThreshold', 90);
    TestBed.inject(Settings).set('ai.autoCompactMode', 'automatic');

    turnUsing('hi', 950_000);

    // The second run is the summarisation, not a user turn.
    expect(runCalls).toHaveLength(2);
    expect(runCalls[1].prompt).toContain('Summarise');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'The gist.' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    expect(agent.contextTokens()).toBe(0);
  });

  it('autoCompact_whenTheWindowIsUnknown_neverTriggers', async () => {
    providers = [{ ...PROVIDERS[0], models: [{ id: 'claude-opus-4-8', label: 'Opus 4.8' }] }];
    await TestBed.inject(AgentEngine).loadProviders();
    TestBed.inject(Settings).set('ai.autoCompactThreshold', 75);

    turnUsing('hi', 950_000);

    expect(agent.contextWindow()).toBe(0);
    expect(agent.contextAtThreshold()).toBe(false);
  });

  it('compact_startsAFreshSessionSeededWithTheSummary_soTheNextTurnDoesNotRefillToFull', () => {
    agent.send('hi');
    const firstSession: string | undefined = runCalls[0].agentSessionId;
    fireEvent({ requestId: 'run-1', kind: 'session', sessionId: 'sess-full' });
    fireEvent({
      requestId: 'run-1',
      kind: 'usage',
      inputTokens: 500_000,
      outputTokens: 5000,
      costUsd: 0.5,
    });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.compact();
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'The gist of it.' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    // The old held-open session is closed and the resume id cleared, so the next turn opens fresh
    // rather than resuming the full-context session.
    expect(closeSessionCalls).toContain(firstSession);

    agent.send('carry on');
    const next: (typeof runCalls)[number] = runCalls[runCalls.length - 1];
    expect(next.resumeSessionId).toBeNull();
    // The fresh turn carries the summary as its opening context, so the model keeps the memory.
    expect(next.prompt).toContain('The gist of it.');
    expect(next.prompt).toContain('carry on');
  });

  it('compact_seedsOnlyTheImmediateNextTurn_notEveryLaterTurn', () => {
    agent.send('hi');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.compact();
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'The gist.' });
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });

    agent.send('first after compaction');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
    agent.send('second after compaction');

    const last: (typeof runCalls)[number] = runCalls[runCalls.length - 1];
    expect(last.prompt).toBe('second after compaction');
    expect(last.prompt).not.toContain('The gist.');
  });

  /**
   * Ends the turn in flight the way a provider does.
   */
  function completeTurn(): void {
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'completed', detail: '' });
  }

  /**
   * Lists the transcript's text, which is what the user reads.
   * @returns Returns each item's text.
   */
  function transcript(): string[] {
    return agent.items().map((item: AgentItem): string => item.text);
  }

  it('stop_ofACompactionNobodyAnswers_leavesTheNextTurnInTheTranscript', () => {
    vi.useFakeTimers();
    try {
      agent.send('hi');
      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'hello' });
      completeTurn();
      agent.compact();
      agent.stop();
      vi.advanceTimersByTime(8_100);
      expect(lastItem()?.text).toBe('Compaction stopped');

      agent.send('next');
      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'the answer' });
      completeTurn();

      expect(transcript()).toEqual(['hi', 'hello', 'Compaction stopped', 'next', 'the answer']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clear_duringACompaction_abortsItAndTheNextTurnRunsNormally', () => {
    agent.send('hi');
    completeTurn();
    agent.compact();
    abortCalls = [];

    agent.clear();
    expect(abortCalls).toEqual(['run-1']);

    agent.send('fresh');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'answer' });
    completeTurn();

    expect(transcript()).toEqual(['fresh', 'answer']);
  });

  it('restore_duringACompaction_abortsItAndTheNextTurnRunsNormally', () => {
    agent.send('hi');
    completeTurn();
    agent.compact();
    abortCalls = [];

    agent.restore([{ id: 'item-1', kind: 'user', text: 'old' }]);
    expect(abortCalls).toEqual(['run-1']);

    agent.send('more');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'answer' });
    completeTurn();

    expect(transcript()).toEqual(['old', 'more', 'answer']);
  });

  it('send_whenSteeringRejects_queuesTheMessageRatherThanLosingIt', async () => {
    vi.spyOn(TestBed.inject(AiRuntime), 'steer').mockRejectedValue(new Error('bridge gone'));
    agent.send('first');

    agent.send('second');
    await settleStream();
    expect(agent.queued().map((entry: { text: string }): string => entry.text)).toEqual(['second']);

    completeTurn();

    expect(runCalls.map((call: { prompt: string }): string => call.prompt)).toEqual([
      'first',
      'second',
    ]);
  });

  it('send_whenTheConversationIsClearedWhileSteering_doesNotLandInTheNewOne', async () => {
    let answer: (accepted: boolean) => void = (): void => undefined;
    vi.spyOn(TestBed.inject(AiRuntime), 'steer').mockReturnValue(
      new Promise<boolean>((resolve: (accepted: boolean) => void): void => {
        answer = resolve;
      }),
    );
    agent.send('first');
    agent.send('for the old conversation');

    agent.clear();
    answer(false);
    await settleStream();

    expect(agent.items()).toEqual([]);
    expect(runCalls).toHaveLength(1);
  });

  it('clear_whileATaskRuns_stopsListingATaskNothingCanSettle', () => {
    agent.send('go');
    startTask(runCalls[0].agentSessionId, 'task-1');
    completeTurn();
    expect(agent.tasks()).toHaveLength(1);

    agent.clear();

    expect(agent.tasks()).toEqual([]);
    expect(agent.items()).toEqual([]);
  });

  it('rewind_whileATaskRuns_saysTheTaskIsNoLongerTracked', () => {
    agent.send('go');
    const first: AgentItem | undefined = agent.items()[0];
    startTask(runCalls[0].agentSessionId, 'task-1');
    completeTurn();

    if (first !== undefined) {
      agent.rewind(first, 'go again');
    }

    expect(agent.tasks()).toEqual([]);
    expect(transcript()).toEqual(['Background tasks untracked', 'go again']);
  });

  const CONNECTION: AiConnection = {
    id: 'claude',
    kind: 'claude',
    label: 'Claude',
    auth: 'sign-in',
    models: [],
    defaultModelId: 'claude-opus-4-8',
  };

  /**
   * Makes the provider one Studio can sign the user in to.
   * @returns Returns a promise that resolves once the providers have reloaded.
   */
  async function offerSignIn(): Promise<void> {
    providers = PROVIDERS.map((info: AiProviderInfo): AiProviderInfo => ({
      ...info,
      supportsSignIn: true,
    }));
    await TestBed.inject(AgentEngine).loadProviders();
  }

  it('clear_forgetsTheTurnThatWasWaitingOnSignIn', async () => {
    await offerSignIn();
    agent.send('secret plan');
    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Not logged in · Please run /login',
    });

    agent.clear();
    agent.onLoginSucceeded();

    expect(runCalls).toHaveLength(1);
  });

  it('restore_forgetsTheTurnThatWasWaitingOnSignIn', async () => {
    await offerSignIn();
    agent.send('secret plan');
    fireEvent({
      requestId: 'run-1',
      kind: 'status',
      state: 'error',
      detail: 'Not logged in · Please run /login',
    });

    agent.restore([{ id: 'item-1', kind: 'user', text: 'old' }]);
    agent.onLoginSucceeded();

    expect(runCalls).toHaveLength(1);
  });

  it('error_whoseSignInCheckAnswersAfterAClear_promptsNothing', async () => {
    await offerSignIn();
    vi.spyOn(TestBed.inject(AgentEngine), 'connection').mockReturnValue(CONNECTION);
    let answer: (status: AiSignInStatus) => void = (): void => undefined;
    vi.spyOn(TestBed.inject(AiRuntime), 'checkSignIn').mockReturnValue(
      new Promise<AiSignInStatus>((resolve: (status: AiSignInStatus) => void): void => {
        answer = resolve;
      }),
    );
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'mystery failure' });

    agent.clear();
    answer({ supported: true, signedIn: false });
    await settleStream();

    expect(agent.needsLogin()).toBe(false);
  });

  it('logout_whenSigningOutFails_saysSoAndKeepsTheSession', async () => {
    vi.spyOn(TestBed.inject(AgentEngine), 'connection').mockReturnValue(CONNECTION);
    vi.spyOn(TestBed.inject(AiRuntime), 'signOut').mockRejectedValue(new Error('keychain locked'));
    closeSessionCalls = [];

    await agent.logout();

    const toast: Notification = TestBed.inject(Notifications).toasts()[0];
    expect(toast.severity).toBe('error');
    expect(toast.title).toContain('Could not sign out');
    expect(toast.detail).toBe('keychain locked');
    expect(closeSessionCalls).toEqual([]);
  });

  /**
   * Raises a permission prompt in the turn in flight.
   */
  function raisePermission(): void {
    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Write',
      detail: 'x',
      hasWorkspace: true,
    });
  }

  it('status_whenRunEndsWithAPendingPermission_expiresItAndTheNextTurnIsNotWaiting', () => {
    agent.send('hi');
    raisePermission();
    const prompt: AgentItem | undefined = lastItem();

    fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });
    expect(agent.awaitingDecision()).toBe(false);
    expect(prompt === undefined ? undefined : itemById(prompt.id)?.permissionState).toBe('expired');

    agent.send('next');

    expect(agent.phase()).toBe('working');
  });

  it('respondPermission_onAnExpiredPrompt_repliesToNothing', () => {
    agent.send('hi');
    raisePermission();
    fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'boom' });
    const expired: AgentItem | undefined = agent
      .items()
      .find((item: AgentItem): boolean => item.kind === 'permission');

    if (expired !== undefined) {
      agent.respondPermission(expired, true);
    }

    expect(permissionReplies).toEqual([]);
  });

  it('restore_whenAPermissionWasPersistedPending_expiresIt', () => {
    agent.restore([
      {
        id: 'item-1',
        kind: 'permission',
        text: '',
        permissionId: 'p1',
        permissionState: 'pending',
      },
    ]);

    expect(agent.awaitingDecision()).toBe(false);
    expect(lastItem()?.permissionState).toBe('expired');
  });

  /**
   * Finds a transcript item as it stands now.
   * @param id The item's identifier.
   * @returns Returns the item, or undefined when it has gone.
   */
  function itemById(id: string): AgentItem | undefined {
    return agent.items().find((item: AgentItem): boolean => item.id === id);
  }

  it('permission_whoseDiffCannotBeWorkedOut_stillAsks', async () => {
    vi.spyOn(TestBed.inject(ProposedChanges), 'diffOf').mockRejectedValue(new Error('too big'));
    agent.send('hi');

    fireEvent({
      requestId: 'run-1',
      kind: 'permission',
      permissionId: 'p1',
      name: 'Edit',
      detail: '/ws/a.ts',
      hasWorkspace: true,
      change: { path: '/ws/a.ts', content: 'x' },
    });
    await settleStream();

    expect(lastItem()?.permissionState).toBe('pending');
    expect(lastItem()?.permissionDiff).toBeUndefined();
  });

  it('backgroundTask_whenTheAdoptedTurnIsReleased_sendsWhatWasQueuedMeanwhile', async () => {
    vi.useFakeTimers();
    try {
      agent.send('go');
      const sessionId: string | undefined = runCalls[0].agentSessionId;
      completeTurn();
      fireEvent({
        requestId: 'run-1',
        kind: 'background-task',
        agentSessionId: sessionId ?? null,
        taskId: 'task-1',
        status: 'completed',
        summary: 'done',
        outputFile: '/tmp/task-1.out',
      });
      agent.send('while it was adopted');
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(ADOPTION_DEADLINE_MS + 100);

      expect(runCalls[runCalls.length - 1].prompt).toBe('while it was adopted');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('compaction outcomes', () => {
    beforeEach(() => {
      agent.send('hi');
      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'hello' });
      completeTurn();
    });

    it('compact_whenItFails_keepsTheTranscriptAndSaysWhy', () => {
      agent.compact();
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'overloaded' });

      expect(transcript()).toEqual(['hi', 'hello', 'Compaction failed']);
      expect(lastItem()?.detail).toBe('overloaded');
      expect(agent.isRunning()).toBe(false);
    });

    it('compact_whenItFailsWithNoReason_saysSo', () => {
      agent.compact();
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: '  ' });

      expect(lastItem()?.detail).toBe('unknown error');
    });

    it('compact_whenStopped_keepsTheTranscript', () => {
      agent.compact();
      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'half a sum' });
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

      expect(transcript()).toEqual(['hi', 'hello', 'Compaction stopped']);
    });

    it('compact_whenTheSummaryIsBlank_keepsTheTranscript', () => {
      agent.compact();
      fireEvent({ requestId: 'run-1', kind: 'text', delta: '   ' });
      completeTurn();

      expect(transcript()).toEqual(['hi', 'hello', 'Compaction produced no summary']);
    });

    it('compact_whileAlreadyBusy_startsNothing', () => {
      agent.send('more');
      const runs: number = runCalls.length;

      agent.compact();

      expect(runCalls).toHaveLength(runs);
    });

    it('compact_sendsAMessageTypedDuringIt_straightToAQueue_neverASteer', async () => {
      agent.compact();

      agent.send('after the summary');
      await settleStream();
      expect(steerCalls).toEqual([]);

      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'the gist' });
      completeTurn();

      expect(runCalls[runCalls.length - 1].prompt).toContain('after the summary');
      expect(runCalls[runCalls.length - 1].prompt).toContain('the gist');
    });

    describe('when a peer types during it', () => {
      let sessionId: string | null;

      beforeEach(() => {
        sessionId = runCalls[0].agentSessionId ?? null;
        agent.compact();
        fireEvent({ requestId: 'run-1', kind: 'text', delta: 'half a sum' });
        fireEvent({
          requestId: 'remote-turn',
          kind: 'remote-message',
          agentSessionId: sessionId,
          text: 'from another device',
        });
      });

      it('compact_whenAPeerTypes_givesWayAndShowsThePeersTurn', () => {
        fireEvent({ requestId: 'remote-turn', kind: 'text', delta: 'the answer' });
        fireEvent({ requestId: 'remote-turn', kind: 'status', state: 'completed', detail: '' });

        expect(abortCalls).toEqual(['run-1']);
        expect(transcript()).toEqual([
          'hi',
          'hello',
          'Compaction stopped',
          'from another device',
          'the answer',
        ]);
        expect(agent.isRunning()).toBe(false);
      });

      it('compact_whenAPeerTypes_ignoresTheLateEndOfTheAbortedSummary', () => {
        fireEvent({ requestId: 'run-1', kind: 'status', state: 'aborted', detail: '' });

        expect(agent.isRunning()).toBe(true);
      });

      it('compact_afterAPeerInterruptedIt_canRunAgain', () => {
        fireEvent({ requestId: 'remote-turn', kind: 'status', state: 'completed', detail: '' });

        agent.compact();
        fireEvent({ requestId: 'run-1', kind: 'text', delta: 'the gist' });
        completeTurn();

        expect(transcript()).toEqual(['**Conversation summary**\n\nthe gist']);
      });
    });

    it('compact_whenAnotherSessionsPeerTypes_carriesOn', () => {
      agent.compact();
      fireEvent({
        requestId: 'remote-turn',
        kind: 'remote-message',
        agentSessionId: 'some-other-session',
        text: 'not for this conversation',
      });
      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'the gist' });
      completeTurn();

      expect(abortCalls).toEqual([]);
      expect(transcript()).toEqual(['**Conversation summary**\n\nthe gist']);
    });

    it('compact_summarisesOnlyWhatWasSaid', () => {
      fireEvent({ requestId: 'stale', kind: 'text', delta: 'ignored' });
      agent.note('A note from Studio');

      agent.compact();

      const prompt: string = runCalls[runCalls.length - 1].prompt;
      expect(prompt).toContain('User: hi');
      expect(prompt).toContain('Assistant: hello');
      expect(prompt).not.toContain('A note from Studio');
    });
  });

  it('compact_ofAnEmptyTranscript_startsNothing', () => {
    agent.compact();

    expect(runCalls).toEqual([]);
  });

  describe('sign-in', () => {
    beforeEach(async () => {
      await offerSignIn();
      vi.spyOn(TestBed.inject(AgentEngine), 'connection').mockReturnValue(CONNECTION);
    });

    it('error_thatLooksLikeAnyOtherFailure_asksTheProviderBeforePrompting', async () => {
      vi.spyOn(TestBed.inject(AiRuntime), 'checkSignIn').mockResolvedValue({
        supported: true,
        signedIn: false,
      });
      agent.send('go');

      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'mystery failure' });
      await settleStream();

      expect(agent.needsLogin()).toBe(true);
    });

    it('error_whenTheProviderSaysSignedIn_doesNotPrompt', async () => {
      agent.send('go');

      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'mystery failure' });
      await settleStream();

      expect(agent.needsLogin()).toBe(false);
    });

    it('error_whenTheStatusCheckFails_errsTowardsOfferingSignIn', async () => {
      vi.spyOn(TestBed.inject(AiRuntime), 'checkSignIn').mockRejectedValue(new Error('no ipc'));
      agent.send('go');

      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'mystery failure' });
      await settleStream();

      expect(agent.needsLogin()).toBe(true);
    });

    it('completed_withASignInMessage_dropsTheReplyAndPrompts', () => {
      agent.send('go');
      fireEvent({
        requestId: 'run-1',
        kind: 'text',
        delta: 'Not logged in · Please run /login',
      });
      completeTurn();

      expect(transcript()).toEqual(['go']);
      expect(agent.needsLogin()).toBe(true);
    });

    it('onLoginSucceeded_reRunsTheTurnOnAFreshSession_withoutRepeatingTheMessage', () => {
      agent.attachContext({ kind: 'file', path: '/ws/a.ts' });
      agent.send('go');
      const firstSession: string | undefined = runCalls[0].agentSessionId;
      fireEvent({
        requestId: 'run-1',
        kind: 'status',
        state: 'error',
        detail: 'Not logged in · Please run /login',
      });
      const before: number = agent.items().length;

      agent.onLoginSucceeded();

      expect(agent.needsLogin()).toBe(false);
      expect(closeSessionCalls).toContain(firstSession);
      expect(runCalls).toHaveLength(2);
      expect(runCalls[1].prompt).toBe('go');
      expect(runCalls[1].agentSessionId).not.toBe(firstSession);
      expect(runCalls[1].contextPaths).toEqual([{ kind: 'file', path: '/ws/a.ts' }]);
      expect(agent.items()).toHaveLength(before);
    });

    it('promptLogin_theUsersOwnSignIn_reRunsNothing', () => {
      agent.send('go');
      completeTurn();
      agent.promptLogin();
      expect(agent.needsLogin()).toBe(true);

      agent.onLoginSucceeded();

      expect(runCalls).toHaveLength(1);
    });

    it('dismissLoginPrompt_closesThePrompt', () => {
      agent.promptLogin();

      agent.dismissLoginPrompt();

      expect(agent.needsLogin()).toBe(false);
    });

    it('logout_closesTheSessionAndSaysSo', async () => {
      const signOut: MockInstance<AiRuntime['signOut']> = vi.spyOn(
        TestBed.inject(AiRuntime),
        'signOut',
      );
      agent.send('go');
      const session: string | undefined = runCalls[0].agentSessionId;
      completeTurn();

      await agent.logout();

      expect(signOut).toHaveBeenCalledTimes(1);
      expect(closeSessionCalls).toContain(session);
      expect(
        TestBed.inject(Notifications)
          .toasts()
          .map((toast: Notification): string => toast.title),
      ).toContain('Signed out of Claude');
      expect(agent.signInName()).toBe('Claude');
    });

    it('signInRequest_carriesTheCliTheTurnsRunWith', () => {
      expect(agent.signInRequest()?.connection).toBe(CONNECTION);
    });
  });

  it('signInRequest_withNoConnection_isNull_andTheNameFallsBack', () => {
    expect(agent.signInRequest()).toBeNull();
    expect(agent.signInName()).toBe('this provider');
  });

  it('logout_withNoConnection_stillStartsAFreshSession', async () => {
    agent.send('go');
    const session: string | undefined = runCalls[0].agentSessionId;

    await agent.logout();

    expect(closeSessionCalls).toContain(session);
  });

  it('completed_withASignInMessage_isAnOrdinaryReply_whereStudioCannotSignIn', () => {
    agent.send('go');
    fireEvent({ requestId: 'run-1', kind: 'text', delta: 'Not logged in · Please run /login' });
    completeTurn();

    expect(transcript()).toEqual(['go', 'Not logged in · Please run /login']);
    expect(agent.needsLogin()).toBe(false);
  });

  describe('the provider a conversation runs through', () => {
    beforeEach(async () => {
      providers = [
        ...PROVIDERS,
        {
          id: 'other',
          label: 'Other',
          available: true,
          detail: 'ok',
          models: [
            { id: 'other-small', label: 'Small' },
            { id: 'other-large', label: 'Large' },
          ],
          defaultModelId: 'other-large',
        },
      ];
      await TestBed.inject(AgentEngine).loadProviders();
    });

    it('setProvider_runsThroughItsDefaultModel', () => {
      agent.setProvider('other');
      agent.send('go');

      expect(runCalls[0].providerId).toBe('other');
      expect(runCalls[0].model).toBe('other-large');
      expect(agent.providerLabel()).toBe('Other');
    });

    it('setProvider_backToTheGlobalOne_followsItAgain', () => {
      agent.setProvider('other');

      agent.setProvider('claude');
      agent.send('go');

      expect(runCalls[0].providerId).toBe('claude');
      expect(runCalls[0].model).toBe(TestBed.inject(AgentEngine).model());
    });

    it('error_namesTheProviderTheRunWentThrough', () => {
      agent.setProvider('other');
      agent.send('go');

      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'boom' });

      expect(lastItem()?.errorProvider).toBe('Other · other-large');
    });
  });

  describe('context', () => {
    it('attachContext_ignoresAPathAlreadyAttached', () => {
      agent.attachContext({ kind: 'file', path: '/ws/a.ts' });
      agent.attachContext({ kind: 'file', path: '/ws/a.ts' });

      expect(agent.contextPaths()).toHaveLength(1);
    });

    it('removeContext_andClearContext_detach', () => {
      agent.attachContext({ kind: 'file', path: '/ws/a.ts' });
      agent.attachContext({ kind: 'folder', path: '/ws/b' });

      agent.removeContext('/ws/a.ts');
      expect(agent.contextPaths().map((ref: AgentContextRef): string => ref.path)).toEqual([
        '/ws/b',
      ]);

      agent.clearContext();
      expect(agent.contextPaths()).toEqual([]);
    });

    it('pendingContextTokens_countsOnlyInlinedSelections', () => {
      agent.attachContext({ kind: 'file', path: '/ws/a.ts' });
      agent.attachContext({ kind: 'selection', path: '/ws/b.ts', content: 'x'.repeat(9) });

      expect(agent.pendingContextTokens()).toBe(3);
    });
  });

  describe('messages sent around a run', () => {
    it('send_whenTheRunEndsWhileSteering_sendsTheMessageAtOnce', async () => {
      let answer: (accepted: boolean) => void = (): void => undefined;
      vi.spyOn(TestBed.inject(AiRuntime), 'steer').mockReturnValue(
        new Promise<boolean>((resolve: (accepted: boolean) => void): void => {
          answer = resolve;
        }),
      );
      agent.send('first');
      agent.send('second');

      completeTurn();
      answer(false);
      await settleStream();

      expect(runCalls.map((call: { prompt: string }): string => call.prompt)).toEqual([
        'first',
        'second',
      ]);
      expect(agent.queued()).toEqual([]);
    });

    it('takeQueued_forAnEntryThatHasGone_isNull', () => {
      expect(agent.takeQueued('queued-99')).toBeNull();
    });

    it('rewind_isRefused_forAnythingButAKnownUserMessageWhileIdle', () => {
      agent.send('hi');
      const user: AgentItem | undefined = agent.items()[0];
      completeTurn();
      const before: readonly AgentItem[] = agent.items();

      if (user !== undefined) {
        agent.rewind({ ...user, kind: 'assistant' }, 'x');
        agent.rewind(user, '   ');
        agent.rewind({ ...user, id: 'item-404' }, 'x');
        agent.send('busy now');
        agent.rewind(user, 'x');
      }

      expect(runCalls).toHaveLength(2);
      expect(agent.items().slice(0, before.length)).toEqual(before);
    });

    it('retry_isRefused_whileARunIsInFlight', () => {
      agent.send('hi');
      fireEvent({ requestId: 'run-1', kind: 'status', state: 'error', detail: 'boom' });
      const failed: AgentItem | undefined = lastItem();
      agent.send('another');

      if (failed !== undefined) {
        agent.retry(failed);
      }

      expect(runCalls).toHaveLength(2);
    });
  });

  describe('prompts answered late or twice', () => {
    it('respondEditDecision_onASettledDecision_repliesOnce', () => {
      agent.send('hi');
      fireEvent({
        requestId: 'run-1',
        kind: 'edit-decision',
        decisionId: 'd1',
        name: 'Edit',
        detail: 'a.ts',
        hasDiff: false,
      });
      const decision: AgentItem | undefined = lastItem();

      if (decision !== undefined) {
        agent.respondEditDecision(decision, 'yes-auto');
        agent.respondEditDecision(lastItem() ?? decision, 'no');
      }

      expect(editDecisions).toEqual([{ decisionId: 'd1', choice: 'yes-auto' }]);
      expect(lastItem()?.decisionAuto).toBe(true);
    });

    it('respondPermission_twice_repliesOnce', () => {
      agent.send('hi');
      raisePermission();
      const prompt: AgentItem | undefined = lastItem();

      if (prompt !== undefined) {
        agent.respondPermission(prompt, true);
        agent.respondPermission(lastItem() ?? prompt, false);
      }

      expect(permissionReplies).toEqual([{ permissionId: 'p1', granted: true }]);
    });

    it('inputDismissed_forAQuestionNobodyAsked_changesNothing', () => {
      agent.send('hi');
      const before: readonly AgentItem[] = agent.items();

      fireEvent({ requestId: 'run-1', kind: 'input-dismissed', inputId: 'nope' });

      expect(agent.items()).toBe(before);
    });

    it('restore_whenADecisionWasPersistedPending_dismissesIt', () => {
      agent.restore([
        {
          id: 'item-1',
          kind: 'edit-decision',
          text: '',
          decisionId: 'd1',
          decisionState: 'pending',
        },
      ]);

      expect(agent.awaitingDecision()).toBe(false);
      expect(lastItem()?.decisionState).toBe('dismissed');
    });
  });

  describe('turns the agent begins itself', () => {
    it('turnStarted_whileAnotherTurnRuns_leavesThatTurnAlone', () => {
      agent.send('go');

      fireEvent({
        requestId: 'run-9',
        kind: 'turn-started',
        agentSessionId: runCalls[0].agentSessionId ?? null,
        reason: 'report-back',
      });
      fireEvent({ requestId: 'run-1', kind: 'text', delta: 'still mine' });
      completeTurn();

      expect(transcript()).toEqual(['go', 'still mine']);
    });

    it('turnStarted_withReportingOff_staysIdle', () => {
      TestBed.inject(Settings).set('ai.reportBackgroundTasks', false);
      agent.send('go');
      completeTurn();

      fireEvent({
        requestId: 'run-1',
        kind: 'turn-started',
        agentSessionId: runCalls[0].agentSessionId ?? null,
        reason: 'report-back',
      });

      expect(agent.isRunning()).toBe(false);
    });

    it('adoptionDeadline_forATurnThatHasSinceEnded_leavesTheNextOneAlone', () => {
      vi.useFakeTimers();
      try {
        agent.send('go');
        const sessionId: string | null = runCalls[0].agentSessionId ?? null;
        completeTurn();
        fireEvent({
          requestId: 'run-1',
          kind: 'background-task',
          agentSessionId: sessionId,
          taskId: 'task-1',
          status: 'completed',
          summary: 'done',
          outputFile: '/tmp/task-1.out',
        });
        agent.clear();

        vi.advanceTimersByTime(ADOPTION_DEADLINE_MS + 100);

        expect(agent.isRunning()).toBe(false);
        expect(runCalls).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('background tasks', () => {
    it('taskProgress_forATaskNeverSeenToStart_opensNothing', () => {
      agent.send('go');

      fireEvent({
        requestId: 'run-1',
        kind: 'task-progress',
        agentSessionId: runCalls[0].agentSessionId ?? null,
        taskId: 'ghost',
        description: 'x',
        tokens: 1,
        toolUses: 1,
        durationMs: 1,
      });

      expect(agent.tasks()).toEqual([]);
    });

    it('stopTask_pressedTwice_holdsOneDeadline', () => {
      vi.useFakeTimers();
      try {
        agent.send('go');
        startTask(runCalls[0].agentSessionId, 'task-1', { description: 'Long job' });

        agent.stopTask('task-1');
        agent.stopTask('task-1');
        vi.advanceTimersByTime(60_000);

        expect(stopTaskCalls).toHaveLength(2);
        expect(agent.tasks()).toEqual([]);
        const notes: readonly AgentItem[] = agent
          .items()
          .filter((item: AgentItem): boolean => item.kind === 'notice');
        expect(notes).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('sessionEnded_whileAStopWasPending_settlesTheStopToo', () => {
      vi.useFakeTimers();
      try {
        agent.send('go');
        const sessionId: string = runCalls[0].agentSessionId ?? '';
        startTask(sessionId, 'task-1');
        agent.stopTask('task-1');

        fireEvent({
          requestId: 'run-1',
          kind: 'session-ended',
          agentSessionId: sessionId,
          reason: 'closed',
        });
        const notes: number = agent.items().length;
        vi.advanceTimersByTime(60_000);

        expect(agent.items()).toHaveLength(notes);
      } finally {
        vi.useRealTimers();
      }
    });

    it('sessionEnded_forAnAmbientTask_leavesQuietly', () => {
      agent.send('go');
      const sessionId: string = runCalls[0].agentSessionId ?? '';
      startTask(sessionId, 'task-1', { skipTranscript: true });
      const before: number = agent.items().length;

      fireEvent({
        requestId: 'run-1',
        kind: 'session-ended',
        agentSessionId: sessionId,
        reason: 'closed',
      });

      expect(agent.tasks()).toEqual([]);
      expect(agent.items()).toHaveLength(before);
    });

    it('backgroundTask_offScreen_offersToShowItsTab', () => {
      const tabs: Tabs = TestBed.inject(Tabs);
      const owning: Tab = tabs.open('terminal');
      tabs.open('settings');
      agent.send('go', owning.id);
      fireEvent({
        requestId: 'run-1',
        kind: 'background-task',
        agentSessionId: runCalls[0].agentSessionId ?? null,
        taskId: 'task-1',
        status: 'failed',
        summary: 'it broke',
        outputFile: '/tmp/task-1.out',
      });

      const toast: Notification = TestBed.inject(Notifications).toasts()[0];
      expect(toast.severity).toBe('warning');
      expect(toast.title).toContain('Background task failed');
      toast.actions[0].run();

      expect(tabs.activeTab()?.id).toBe(owning.id);
    });
  });

  it('remoteControl_setToWhatItAlreadyIs_doesNotTouchTheSession', () => {
    agent.setRemoteControlEnabled(false);

    expect(remoteControlCalls).toEqual([]);
  });

  it('destroy_closesTheLiveSession_andStandsDownAPendingStop', () => {
    vi.useFakeTimers();
    try {
      agent.send('go');
      const session: string | undefined = runCalls[0].agentSessionId;
      startTask(session, 'task-1');
      agent.stopTask('task-1');
      const before: number = agent.items().length;

      TestBed.resetTestingModule();
      vi.advanceTimersByTime(60_000);

      expect(closeSessionCalls).toContain(session);
      expect(agent.items()).toHaveLength(before);
    } finally {
      vi.useRealTimers();
    }
  });
});
