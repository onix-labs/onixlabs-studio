import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAgent } from './connection';
import { AcpHarness } from './harness';
import type { Answer, HarnessMessage, Request, TurnRequest } from './protocol';
import type { StudioMcpServer } from './studio-mcp';

/**
 * The fake ACP agent the harness is run against: a small stdio program in the fixtures.
 */
const FAKE_AGENT: string = join(process.cwd(), 'plugins/acp-harness/src/fixtures/fake-agent.mjs');

/**
 * How the fake Studio answers the harness's questions.
 */
type Answerer = (request: Request) => Answer | null;

/**
 * A harness wired to a fake Studio, and what it has said.
 */
interface Rig {
  readonly harness: AcpHarness;
  readonly sent: HarnessMessage[];
  readonly workspace: string;
  /**
   * Runs a turn and waits for it to finish.
   * @param prompt The prompt.
   * @param overrides Fields of the turn to change.
   * @returns Returns the message that finished it.
   */
  turn(prompt: string, overrides?: Partial<TurnRequest>): Promise<HarnessMessage>;
  /**
   * Gets the transcript text the agent sent.
   */
  text(): string;
  /**
   * Gets the events of a kind.
   */
  events(kind: string): Record<string, unknown>[];
  /**
   * Gets the requests of a kind.
   */
  requests(kind: string): Request[];
  /**
   * Waits until a message matches.
   */
  until(match: (message: HarnessMessage) => boolean): Promise<HarnessMessage>;
}

/**
 * The rigs to close after each spec.
 */
const rigs: Rig[] = [];

/**
 * Quotes a word for the agent command line.
 * @param word The word.
 * @returns Returns it quoted.
 */
function quoted(word: string): string {
  return `"${word}"`;
}

/**
 * Builds a turn, as Studio sends one.
 * @param workspace The workspace root.
 * @param prompt The prompt.
 * @param overrides Fields to change.
 * @returns Returns the turn.
 */
function turnFor(workspace: string, prompt: string, overrides: Partial<TurnRequest>): TurnRequest {
  return {
    requestId: `run-${Math.random().toString(36).slice(2)}`,
    prompt,
    workspaceRoot: workspace,
    model: 'default',
    agentSessionId: 'agent-1',
    effort: null,
    mode: 'agent',
    surface: 'workspace',
    allowedWritePaths: [],
    deniedWritePaths: [],
    allowedNetworkLocations: [],
    deniedNetworkLocations: [],
    tokenCap: 0,
    resumeSessionId: null,
    forkSession: false,
    resumeSessionAt: null,
    permissionPosture: 'prompt',
    toolPolicies: {},
    images: [],
    contextPaths: [],
    remoteControl: 'off',
    agentShell: null,
    owningTabId: null,
    providerSettings: {
      connectionKind: 'acp-agent',
      agentCommand: `${quoted(process.execPath)} ${quoted(FAKE_AGENT)}`,
    },
    ...overrides,
  };
}

/**
 * Builds a harness wired to a fake Studio that answers with `answer`.
 * @param answer How Studio answers; null leaves a question unanswered.
 * @param env Extra environment for the agent.
 * @returns Returns the rig.
 */
function rig(answer: Answerer = (): Answer | null => null, env: Record<string, string> = {}): Rig {
  const sent: HarnessMessage[] = [];
  const watchers: {
    match: (message: HarnessMessage) => boolean;
    resolve: (m: HarnessMessage) => void;
  }[] = [];
  const workspace: string = mkdtempSync(join(tmpdir(), 'acp-harness-'));
  const tools: StudioMcpServer = {
    url: 'http://127.0.0.1:9/mcp',
    token: 'secret',
    close: (): void => undefined,
  };
  // eslint-disable-next-line prefer-const
  let harness: AcpHarness;
  const send: (message: HarnessMessage) => void = (message: HarnessMessage): void => {
    sent.push(message);
    for (const watcher of [...watchers]) {
      if (watcher.match(message)) {
        watchers.splice(watchers.indexOf(watcher), 1);
        watcher.resolve(message);
      }
    }
    if (message.type === 'request') {
      const reply: Answer | null =
        message.request.kind === 'tools'
          ? { kind: 'tools', tools: [], systemPrompt: 'Be brief.' }
          : answer(message.request);
      if (reply !== null) {
        queueMicrotask((): void =>
          harness.receive({ type: 'answer', callId: message.callId, answer: reply }),
        );
      }
    }
  };
  harness = new AcpHarness({
    send,
    spawn: spawnAgent,
    startTools: (): Promise<StudioMcpServer> => Promise.resolve(tools),
    relay: { command: '/studio/node', args: ['/studio/main.js', '--studio-mcp-relay'] },
    env: { ...process.env, ...env },
    note: (): void => undefined,
  });
  const until: (match: (message: HarnessMessage) => boolean) => Promise<HarnessMessage> = (
    match: (message: HarnessMessage) => boolean,
  ): Promise<HarnessMessage> => {
    const found: HarnessMessage | undefined = sent.find(match);
    return found !== undefined
      ? Promise.resolve(found)
      : new Promise<HarnessMessage>((resolve: (m: HarnessMessage) => void): void => {
          watchers.push({ match, resolve });
        });
  };
  const created: Rig = {
    harness,
    sent,
    workspace,
    turn: (prompt: string, overrides: Partial<TurnRequest> = {}): Promise<HarnessMessage> => {
      const turn: TurnRequest = turnFor(workspace, prompt, overrides);
      const done: Promise<HarnessMessage> = until(
        (message: HarnessMessage): boolean =>
          (message.type === 'turn.completed' || message.type === 'turn.failed') &&
          message.requestId === turn.requestId,
      );
      harness.receive({ type: 'turn.start', turn });
      return done;
    },
    text: (): string =>
      sent
        .filter(
          (message: HarnessMessage): boolean =>
            message.type === 'event' && message.event['kind'] === 'text',
        )
        .map((message: HarnessMessage): string =>
          message.type === 'event' ? String(message.event['delta']) : '',
        )
        .join(''),
    events: (kind: string): Record<string, unknown>[] =>
      sent.flatMap((message: HarnessMessage): Record<string, unknown>[] =>
        message.type === 'event' && message.event['kind'] === kind ? [message.event] : [],
      ),
    requests: (kind: string): Request[] =>
      sent.flatMap((message: HarnessMessage): Request[] =>
        message.type === 'request' && message.request.kind === kind ? [message.request] : [],
      ),
    until,
  };
  rigs.push(created);
  return created;
}

/**
 * Answers every permission with the same decision.
 * @param granted Whether to grant.
 * @returns Returns the answerer.
 */
function permitting(granted: boolean): Answerer {
  return (request: Request): Answer | null =>
    request.kind === 'permission' ? { kind: 'permission', granted } : null;
}

afterEach((): void => {
  for (const each of rigs.splice(0)) {
    each.harness.close();
    rmSync(each.workspace, { recursive: true, force: true });
  }
});

describe('the ACP harness, against a fake ACP agent', () => {
  it('declaresALiveHarnessAtTheHandshake', () => {
    const { harness, sent } = rig();
    harness.receive({ type: 'initialize', protocolVersion: '1.22.0' });
    expect(sent[0]).toMatchObject({
      type: 'ready',
      capabilities: {
        protocolVersion: '1.16.0',
        sessionModel: 'live-harness',
        answers: ['discover'],
      },
    });
  });

  it('runsATurn_streamingReplyThinkingPlanUsageAndCommands', async () => {
    const studio: Rig = rig();
    const done: HarnessMessage = await studio.turn('hello');

    expect(done).toMatchObject({ type: 'turn.completed', sessionId: 'fake-1' });
    expect(studio.text()).toBe('Hello from the fake agent.');
    expect(studio.events('thinking')).toEqual([expect.objectContaining({ delta: 'Thinking.' })]);
    expect(studio.events('session')).toEqual([expect.objectContaining({ sessionId: 'fake-1' })]);
    expect(studio.events('tool-start')).toEqual([
      expect.objectContaining({
        name: 'TodoWrite',
        detail: '1 of 2 steps done',
        input: '[x] Say hello\n[ ] Wave',
      }),
    ]);
    expect(studio.events('usage')).toEqual([
      expect.objectContaining({
        inputTokens: 1200,
        outputTokens: 0,
        costUsd: 0.5,
        contextWindow: 100000,
      }),
    ]);
    expect(studio.events('commands')).toEqual([
      expect.objectContaining({
        agentSessionId: 'agent-1',
        commands: [{ name: 'compress', description: 'Shortens the history.', argumentHint: '' }],
      }),
    ]);
  });

  it('reportsUsageAndCommandsOnce_notAgainOnATurnThatChangesNeither', async () => {
    const studio: Rig = rig();
    await studio.turn('hello');
    await studio.turn('tool');

    expect(studio.events('usage')).toHaveLength(1);
    expect(studio.events('commands')).toHaveLength(1);
  });

  it('keepsOneSessionAcrossTurns_andSendsStudiosInstructionsOnlyWhenTheyAreNew', async () => {
    const studio: Rig = rig();
    await studio.turn('echo');
    const first: { blocks: { text: string }[] } = JSON.parse(studio.text()) as {
      blocks: { text: string }[];
    };
    await studio.turn('echo');

    expect(first.blocks[0].text).toContain('Be brief.');
    expect(first.blocks).toHaveLength(2);
    expect(studio.events('session')).toHaveLength(1);
    const second: string = studio.text().slice(JSON.stringify(first).length);
    expect((JSON.parse(second) as { blocks: unknown[] }).blocks).toHaveLength(1);
  });

  it('givesTheAgentStudiosToolsThroughTheStdioRelay_whenItDoesNotSpeakHttp', async () => {
    const studio: Rig = rig();
    await studio.turn('echo');
    const servers: unknown = (JSON.parse(studio.text()) as { mcpServers: unknown }).mcpServers;

    expect(servers).toEqual([
      {
        name: 'studio',
        command: '/studio/node',
        args: ['/studio/main.js', '--studio-mcp-relay'],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'STUDIO_MCP_URL', value: 'http://127.0.0.1:9/mcp' },
          { name: 'STUDIO_MCP_TOKEN', value: 'secret' },
        ],
      },
    ]);
  });

  it('givesTheAgentStudiosToolsByUrl_whenItSpeaksHttp', async () => {
    const studio: Rig = rig(undefined, { FAKE_AGENT_HTTP: '1' });
    await studio.turn('echo');
    const servers: unknown = (JSON.parse(studio.text()) as { mcpServers: unknown }).mcpServers;

    expect(servers).toEqual([
      {
        type: 'http',
        name: 'studio',
        url: 'http://127.0.0.1:9/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer secret' }],
      },
    ]);
  });

  it('showsAToolCallAndItsCompletion', async () => {
    const studio: Rig = rig();
    await studio.turn('tool');

    expect(studio.events('tool-start')).toEqual([
      expect.objectContaining({ toolId: 't1', name: 'Read', detail: 'Read notes.txt' }),
    ]);
    expect(studio.events('tool-end')).toEqual([
      expect.objectContaining({ toolId: 't1', ok: true, detail: 'three lines' }),
    ]);
  });

  it('putsAPermissionRequestToStudio_andAllowsItOnceWhenGranted', async () => {
    const studio: Rig = rig(permitting(true));
    await studio.turn('run');

    expect(studio.requests('permission')).toEqual([
      expect.objectContaining({ kind: 'permission', name: 'Bash', detail: 'Run ls' }),
    ]);
    expect(studio.text()).toBe('outcome: yes-once');
    expect(studio.sent).toContainEqual(
      expect.objectContaining({
        type: 'audit',
        name: 'Bash',
        detail: 'Run ls',
        source: 'gated-or-auto',
      }),
    );
  });

  it('putsAPermissionRequestToStudio_andRejectsItWhenDenied', async () => {
    const studio: Rig = rig(permitting(false));
    await studio.turn('run');

    expect(studio.requests('permission')).toHaveLength(1);
    expect(studio.text()).toBe('outcome: no');
    expect(studio.sent.some((message: HarnessMessage): boolean => message.type === 'audit')).toBe(
      false,
    );
  });

  it('rejectsWithoutAsking_whenTheToolIsSetToDeny', async () => {
    const studio: Rig = rig(permitting(true));
    await studio.turn('run', { toolPolicies: { Bash: 'deny' } });

    expect(studio.requests('permission')).toHaveLength(0);
    expect(studio.text()).toBe('outcome: no');
  });

  it('allowsWithoutAsking_underAllowAll', async () => {
    const studio: Rig = rig(permitting(false));
    await studio.turn('run', { permissionPosture: 'auto-all' });

    expect(studio.requests('permission')).toHaveLength(0);
    expect(studio.text()).toBe('outcome: yes-once');
  });

  it('neverChoosesAllowAlways_evenWhenStudioGrants', async () => {
    const studio: Rig = rig(permitting(true));
    await studio.turn('always');

    expect(studio.text()).toBe('outcome: no');
  });

  it('refusesEveryActionInAChatTurn', async () => {
    const studio: Rig = rig(permitting(true));
    await studio.turn('run', { mode: 'chat' });

    expect(studio.requests('permission')).toHaveLength(0);
    expect(studio.text()).toBe('outcome: no');
  });

  it('cancelsATurn_endingItAsCompleted', async () => {
    const studio: Rig = rig();
    const turn: TurnRequest = turnFor(studio.workspace, 'wait', {});
    const done: Promise<HarnessMessage> = studio.until(
      (message: HarnessMessage): boolean =>
        message.type === 'turn.completed' || message.type === 'turn.failed',
    );
    studio.harness.receive({ type: 'turn.start', turn });
    await studio.until(
      (message: HarnessMessage): boolean =>
        message.type === 'event' && message.event['delta'] === 'waiting',
    );
    studio.harness.receive({ type: 'turn.abort', requestId: turn.requestId });

    expect(await done).toMatchObject({ type: 'turn.completed', requestId: turn.requestId });
  });

  it('answersAnOpenPermissionAsCancelled_whenTheTurnIsCancelled', async () => {
    const studio: Rig = rig();
    const turn: TurnRequest = turnFor(studio.workspace, 'run', {});
    const done: Promise<HarnessMessage> = studio.until(
      (message: HarnessMessage): boolean =>
        message.type === 'turn.completed' || message.type === 'turn.failed',
    );
    studio.harness.receive({ type: 'turn.start', turn });
    await studio.until(
      (message: HarnessMessage): boolean =>
        message.type === 'request' && message.request.kind === 'permission',
    );
    studio.harness.receive({ type: 'turn.abort', requestId: turn.requestId });
    await done;

    expect(studio.text()).toBe('outcome: cancelled');
    expect(studio.events('tool-end')).toEqual([
      expect.objectContaining({ toolId: 't2', ok: false }),
    ]);
  });

  it('writesAFileInsideTheWorkspace_onceTheUserAllowsIt', async () => {
    const studio: Rig = rig(permitting(true));
    const target: string = join(studio.workspace, 'out', 'note.txt');
    await studio.turn(`write ${target}`);

    expect(studio.requests('permission')).toEqual([
      expect.objectContaining({
        name: 'Write',
        detail: target,
        change: expect.objectContaining({ path: target }) as unknown,
      }),
    ]);
    expect(readFileSync(target, 'utf8')).toBe('written by the fake agent\n');
    expect(studio.text()).toBe('wrote it');
  });

  it('refusesAWriteOutsideTheWorkspace_withoutAsking', async () => {
    const studio: Rig = rig(permitting(true));
    const outside: string = mkdtempSync(join(tmpdir(), 'acp-outside-'));
    const target: string = join(outside, 'note.txt');
    try {
      await studio.turn(`write ${target}`, { permissionPosture: 'auto-all' });

      expect(studio.requests('permission')).toHaveLength(0);
      expect(existsSync(target)).toBe(false);
      expect(studio.text()).toContain('write failed: Blocked');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refusesAWriteTheUserDenies', async () => {
    const studio: Rig = rig(permitting(false));
    const target: string = join(studio.workspace, 'note.txt');
    await studio.turn(`write ${target}`);

    expect(existsSync(target)).toBe(false);
    expect(studio.text()).toContain('write failed');
  });

  it('readsTheLinesTheAgentAsksFor', async () => {
    const studio: Rig = rig();
    const target: string = join(studio.workspace, 'lines.txt');
    writeFileSync(target, 'one\ntwo\nthree\n');
    await studio.turn(`read ${target}`);

    expect(studio.text()).toBe('read: two');
  });

  it('putsAFormElicitationToTheUserAsAQuestion', async () => {
    const studio: Rig = rig((request: Request): Answer | null =>
      request.kind === 'input' ? { kind: 'input', answer: 'blue' } : null,
    );
    await studio.turn('ask');

    expect(studio.requests('input')).toEqual([
      expect.objectContaining({ question: 'Which colour?\n\nColour', choices: ['red', 'blue'] }),
    ]);
    expect(studio.text()).toBe('elicited: {"action":"accept","content":{"colour":"blue"}}');
  });

  it('selectsTheTurnsModel_andReportsTheAgentsModelsToDiscovery', async () => {
    const studio: Rig = rig();
    await studio.turn('hello', { model: 'smart' });
    studio.harness.receive({ type: 'discover', discoveryId: 'd1' });

    expect(studio.text()).toContain('model set to smart');
    expect(studio.sent).toContainEqual({
      type: 'models',
      discoveryId: 'd1',
      models: [
        { id: 'default', label: "Agent's choice" },
        { id: 'fast', label: 'Fast' },
        { id: 'smart', label: 'Smart' },
      ],
    });
  });

  it('loadsTheSessionStudioResumes_withoutReplayingItsHistory', async () => {
    const studio: Rig = rig();
    const done: HarnessMessage = await studio.turn('hello', { resumeSessionId: 'fake-9' });

    expect(done).toMatchObject({ type: 'turn.completed', sessionId: 'fake-9' });
    expect(studio.text()).toBe('Hello from the fake agent.');
  });

  it('startsANewSession_whenStudioAsksForAFork', async () => {
    const studio: Rig = rig();
    const done: HarnessMessage = await studio.turn('hello', {
      resumeSessionId: 'fake-9',
      forkSession: true,
    });

    expect(done).toMatchObject({ type: 'turn.completed', sessionId: 'fake-1' });
  });

  it('saysToSignIn_whenTheAgentNeedsIt', async () => {
    const studio: Rig = rig(undefined, { FAKE_AGENT_AUTH: '1' });
    const done: HarnessMessage = await studio.turn('hello');

    expect(done).toMatchObject({ type: 'turn.failed' });
    expect(done.type === 'turn.failed' ? done.error : '').toContain('needs you to sign in');
  });

  it('failsTheTurn_sayingWhatTheAgentLastSaid_whenItStops', async () => {
    const studio: Rig = rig();
    const done: HarnessMessage = await studio.turn('die');

    expect(done).toMatchObject({ type: 'turn.failed' });
    expect(done.type === 'turn.failed' ? done.error : '').toContain('the fake agent fell over');
  });

  it('failsTheTurn_whenTheAgentIsNotInstalled', async () => {
    const studio: Rig = rig(undefined, { PATH: studioEmptyPath() });
    const done: HarnessMessage = await studio.turn('hello', {
      providerSettings: { connectionKind: 'goose' },
    });

    expect(done).toMatchObject({ type: 'turn.failed' });
    expect(done.type === 'turn.failed' ? done.error : '').toContain('Goose was not found');
  });
});

/**
 * A PATH with nothing on it.
 * @returns Returns an empty folder's path.
 */
function studioEmptyPath(): string {
  return mkdtempSync(join(tmpdir(), 'acp-empty-path-'));
}
