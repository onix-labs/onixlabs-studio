import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAgent } from './connection';
import { AcpHarness, type AcpHarnessOptions } from './harness';
import { CHANGE_FILES, RUN_UNSANDBOXED } from './policy';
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
   * Gets the audit records.
   */
  audits(): HarnessMessage[];
  /**
   * Waits until a message matches.
   */
  until(match: (message: HarnessMessage) => boolean): Promise<HarnessMessage>;
}

/**
 * How a rig is built beyond its answers.
 */
interface RigOptions {
  /**
   * Gets extra environment for the agent.
   */
  readonly env?: Record<string, string>;

  /**
   * Gets harness options to change: the gate, the limits.
   */
  readonly harness?: Partial<Pick<AcpHarnessOptions, 'gate' | 'limits'>>;
}

/**
 * A gate that lets every turn through, so the permission flow the real gate keeps unreachable today
 * can be exercised.
 * @returns Returns null.
 */
function open(): string | null {
  return null;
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
 * Builds a turn, as Studio sends one: Allow All, from an acknowledged connection.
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
    permissionPosture: 'auto-all',
    toolPolicies: {},
    images: [],
    contextPaths: [],
    remoteControl: 'off',
    agentShell: null,
    owningTabId: null,
    providerSettings: {
      connectionKind: 'acp-agent',
      agentCommand: `${quoted(process.execPath)} ${quoted(FAKE_AGENT)}`,
      unsandboxedAgentAcknowledged: true,
    },
    ...overrides,
  };
}

/**
 * Builds a harness wired to a fake Studio that answers with `answer`.
 * @param answer How Studio answers; null leaves a question unanswered.
 * @param options Extra environment and harness options.
 * @returns Returns the rig.
 */
function rig(answer: Answerer = (): Answer | null => null, options: RigOptions = {}): Rig {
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
    env: { ...process.env, ...options.env },
    note: (): void => undefined,
    ...options.harness,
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
    audits: (): HarnessMessage[] =>
      sent.filter((message: HarnessMessage): boolean => message.type === 'audit'),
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

/**
 * Reads a failed turn's error.
 * @param done The message that finished the turn.
 * @returns Returns the error, or empty when it did not fail.
 */
function failure(done: HarnessMessage): string {
  return done.type === 'turn.failed' ? done.error : '';
}

afterEach((): void => {
  for (const each of rigs.splice(0)) {
    each.harness.close();
    rmSync(each.workspace, { recursive: true, force: true });
  }
});

describe('the ACP harness, against a fake ACP agent', () => {
  it('declaresTheCurrentProtocolAndALiveHarness', () => {
    const { harness, sent } = rig();
    harness.receive({ type: 'initialize', protocolVersion: '1.22.0' });
    expect(sent[0]).toMatchObject({
      type: 'ready',
      capabilities: {
        protocolVersion: '1.22.0',
        sessionModel: 'live-harness',
        answers: ['discover'],
      },
    });
  });

  describe('the gate', () => {
    it('refusesATurn_untilTheConnectionAcknowledgesTheAgentsFullRights', async () => {
      const studio: Rig = rig();
      const done: HarnessMessage = await studio.turn('hello', {
        providerSettings: {
          connectionKind: 'acp-agent',
          agentCommand: `${quoted(process.execPath)} ${quoted(FAKE_AGENT)}`,
        },
      });

      expect(failure(done)).toContain('Runs With Your Full Rights');
      expect(studio.requests('tools')).toHaveLength(0);
    });

    it('refusesEveryPostureButAllowAll', async () => {
      const studio: Rig = rig();
      for (const posture of ['prompt', 'auto-edits'] as const) {
        expect(failure(await studio.turn('hello', { permissionPosture: posture }))).toContain(
          'Allow All',
        );
      }
    });

    it('refusesChatTerminalToolViewAndUntrustedTurns_outright', async () => {
      const studio: Rig = rig();
      expect(failure(await studio.turn('hello', { mode: 'chat' }))).toContain('chat mode');
      expect(failure(await studio.turn('hello', { surface: 'terminal' }))).toContain('terminal');
      expect(failure(await studio.turn('hello', { builtInTools: 'none' }))).toContain(
        "this view's tools",
      );
      expect(failure(await studio.turn('hello', { projectSettings: false }))).toContain(
        "isn't trusted",
      );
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

  describe('the agent mode', () => {
    it('pinsTheSessionToTheAgentsMostAskingMode', async () => {
      const studio: Rig = rig();
      await studio.turn('echo');

      expect((JSON.parse(studio.text()) as { mode: string }).mode).toBe('default');
    });

    it('stopsTheTurn_whenTheAgentSwitchesItselfToAnotherMode', async () => {
      const studio: Rig = rig();
      const done: HarnessMessage = await studio.turn('mode');

      expect(failure(done)).toContain('switched itself to its "yolo" mode');
    });

    it('putsTheSessionBackInItsModeOnTheNextTurn', async () => {
      const studio: Rig = rig();
      await studio.turn('mode');
      await studio.turn('echo');

      expect(studio.text()).toContain('"mode":"default"');
    });

    it('refusesAnAgentWhoseEveryModeActsWithoutAsking', async () => {
      const studio: Rig = rig(undefined, { env: { FAKE_AGENT_MODES: 'yolo' } });

      expect(failure(await studio.turn('hello'))).toContain('only offers modes that act without');
    });

    it('runsAnAgentThatOffersNoModes', async () => {
      const studio: Rig = rig(undefined, { env: { FAKE_AGENT_MODES: 'none' } });

      expect(await studio.turn('hello')).toMatchObject({ type: 'turn.completed' });
    });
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
    const studio: Rig = rig(undefined, { env: { FAKE_AGENT_HTTP: '1' } });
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

  describe('commands', () => {
    it('allowsOnceUnderAllowAll_auditingAndMarkingItAsUnsandboxed', async () => {
      const studio: Rig = rig(permitting(false));
      await studio.turn('run');

      expect(studio.requests('permission')).toHaveLength(0);
      expect(studio.text()).toBe('outcome: yes-once');
      expect(studio.audits()).toEqual([
        expect.objectContaining({
          name: RUN_UNSANDBOXED,
          detail: 'ls -la',
          source: 'posture',
          sandboxed: false,
          toolId: 't2',
        }),
      ]);
    });

    it('asksUnderRunOutsideTheSandbox_withTheCommandNotTheAgentsTitle', async () => {
      const studio: Rig = rig(permitting(true), { harness: { gate: open } });
      await studio.turn('run', { permissionPosture: 'prompt' });

      expect(studio.requests('permission')).toEqual([
        { kind: 'permission', name: RUN_UNSANDBOXED, detail: 'ls -la' },
      ]);
      expect(studio.text()).toBe('outcome: yes-once');
    });

    it('rejectsWhenTheUserDenies_evenWithTheSandboxedShellAllowed', async () => {
      const studio: Rig = rig(permitting(false), { harness: { gate: open } });
      await studio.turn('run', { permissionPosture: 'prompt', toolPolicies: { Bash: 'allow' } });

      expect(studio.requests('permission')).toHaveLength(1);
      expect(studio.text()).toBe('outcome: no');
      expect(studio.audits()).toHaveLength(0);
    });

    it('rejectsWithoutAsking_whenEitherShellPermissionIsDenied', async () => {
      const studio: Rig = rig(permitting(true));
      await studio.turn('run', { toolPolicies: { Bash: 'deny' } });

      expect(studio.requests('permission')).toHaveLength(0);
      expect(studio.text()).toBe('outcome: no');
    });

    it('rejectsACommandTheAgentDoesNotName', async () => {
      const studio: Rig = rig(permitting(true));
      await studio.turn('nocommand');

      expect(studio.text()).toBe('outcome: no');
    });

    it('neverChoosesAllowAlways', async () => {
      const studio: Rig = rig(permitting(true));
      await studio.turn('always');

      expect(studio.text()).toBe('outcome: no');
    });

    it('auditsACommandTheAgentRanWithoutAsking_andMarksIt', async () => {
      const studio: Rig = rig();
      await studio.turn('unasked');

      expect(studio.audits()).toEqual([
        expect.objectContaining({
          name: RUN_UNSANDBOXED,
          detail: 'rm -rf build',
          source: 'not-asked',
          sandboxed: false,
          toolId: 't3',
        }),
      ]);
    });

    it('cancelsAPermissionForAnotherSession', async () => {
      const studio: Rig = rig(permitting(true));
      await studio.turn('stranger');

      expect(studio.text()).toBe('outcome: cancelled');
    });
  });

  describe('cancelling', () => {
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

    it('answersAnOpenPermissionAsCancelled', async () => {
      const studio: Rig = rig(undefined, { harness: { gate: open } });
      const turn: TurnRequest = turnFor(studio.workspace, 'run', { permissionPosture: 'prompt' });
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

    it('stopsAnAgentThatFloodsATurn', async () => {
      const studio: Rig = rig(undefined, { harness: { limits: { updates: 20 } } });

      expect(failure(await studio.turn('spam'))).toContain('more updates than one turn');
    });
  });

  describe('files', () => {
    it('asksOnceForEachChange_showingItsDiff_andWritesThatExactChangeWithoutAskingAgain', async () => {
      const studio: Rig = rig(permitting(true), { harness: { gate: open } });
      const target: string = join(studio.workspace, 'note.txt');
      writeFileSync(target, 'old\n');
      await studio.turn(`edit ${target} same`, { permissionPosture: 'prompt' });

      expect(studio.requests('permission')).toEqual([
        {
          kind: 'permission',
          name: CHANGE_FILES,
          detail: target,
          change: { path: target, edits: [{ oldText: 'old\n', newText: 'new\n' }] },
        },
      ]);
      expect(readFileSync(target, 'utf8')).toBe('new\n');
      expect(studio.text()).toBe('wrote it');
    });

    it('asksAgain_forAWriteOfTextTheUserWasNotShown', async () => {
      const studio: Rig = rig(permitting(true), { harness: { gate: open } });
      const target: string = join(studio.workspace, 'note.txt');
      writeFileSync(target, 'old\n');
      await studio.turn(`edit ${target} other`, { permissionPosture: 'prompt' });

      expect(studio.requests('permission')).toHaveLength(2);
      expect(studio.requests('permission')[1]).toMatchObject({
        name: CHANGE_FILES,
        change: { path: target, edits: [{ oldText: 'old\n', newText: 'something else\n' }] },
      });
    });

    it('neverLetsAReadPermissionCoverAWrite', async () => {
      const studio: Rig = rig(permitting(false), { harness: { gate: open } });
      const target: string = join(studio.workspace, 'note.txt');
      await studio.turn(`readwrite ${target}`, { permissionPosture: 'prompt' });

      expect(studio.requests('permission')).toEqual([
        expect.objectContaining({ name: CHANGE_FILES, detail: target }),
      ]);
      expect(existsSync(target)).toBe(false);
    });

    it('refusesAChangeOutsideTheWorkspace_withoutAsking', async () => {
      const studio: Rig = rig(permitting(true));
      const outside: string = mkdtempSync(join(tmpdir(), 'acp-outside-'));
      const target: string = join(outside, 'note.txt');
      try {
        await studio.turn(`edit ${target} same`);
        await studio.turn(`write ${target}`);

        expect(studio.requests('permission')).toHaveLength(0);
        expect(existsSync(target)).toBe(false);
        expect(studio.text()).toContain('outcome: no');
        expect(studio.text()).toContain('write failed: Blocked');
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });

    it('writesInsideTheWorkspace_underAllowAll', async () => {
      const studio: Rig = rig();
      const target: string = join(studio.workspace, 'out', 'note.txt');
      await studio.turn(`write ${target}`);

      expect(readFileSync(target, 'utf8')).toBe('written by the fake agent\n');
      expect(studio.audits()).toEqual([
        expect.objectContaining({ name: CHANGE_FILES, detail: target, source: 'posture' }),
      ]);
    });

    it('refusesAWriteTheUserDenies', async () => {
      const studio: Rig = rig(permitting(false), { harness: { gate: open } });
      const target: string = join(studio.workspace, 'note.txt');
      await studio.turn(`write ${target}`, { permissionPosture: 'prompt' });

      expect(existsSync(target)).toBe(false);
      expect(studio.text()).toContain('write failed');
    });

    it('readsTheLinesTheAgentAsksFor', async () => {
      const studio: Rig = rig();
      const target: string = join(studio.workspace, 'lines.txt');
      writeFileSync(target, 'one\ntwo\nthree\n');
      await studio.turn(`read ${target}`);

      expect(studio.text()).toBe('read: two');
      expect(studio.audits()).toHaveLength(0);
    });

    it('auditsAReadOfAFileThatLooksSecret', async () => {
      const studio: Rig = rig();
      const target: string = join(studio.workspace, '.env');
      writeFileSync(target, 'A=1\nB=2\n');
      await studio.turn(`read ${target}`);

      expect(studio.audits()).toEqual([
        expect.objectContaining({ name: 'Read', detail: target, source: 'not-asked' }),
      ]);
    });

    it('refusesToReadAFolderOrAFileOverTheLimit', async () => {
      const studio: Rig = rig(undefined, { harness: { limits: { readBytes: 4 } } });
      const folder: string = join(studio.workspace, 'folder');
      mkdirSync(folder);
      const big: string = join(studio.workspace, 'big.txt');
      writeFileSync(big, 'more than four bytes');
      await studio.turn(`read ${folder}`);
      await studio.turn(`read ${big}`);

      expect(studio.text()).toContain('read failed: Only a regular file');
      expect(studio.text()).toContain('read failed: The file is larger than 4 bytes');
    });
  });

  describe('fetches', () => {
    it('refusesACloudMetadataAddress_evenUnderAllowAll', async () => {
      const studio: Rig = rig();
      await studio.turn('fetch http://169.254.169.254/latest/meta-data');

      expect(studio.text()).toBe('outcome: no');
    });

    it('allowsAnOrdinaryHost_underAllowAll', async () => {
      const studio: Rig = rig();
      await studio.turn('fetch https://example.com/');

      expect(studio.text()).toBe('outcome: yes-once');
    });
  });

  it('putsAFormElicitationToTheUser_asTheAgentsQuestion', async () => {
    const studio: Rig = rig((request: Request): Answer | null =>
      request.kind === 'input' ? { kind: 'input', answer: 'blue' } : null,
    );
    await studio.turn('ask');

    expect(studio.requests('input')).toEqual([
      expect.objectContaining({
        question: expect.stringMatching(/^node(\.exe)? asks: Which colour\?\n\nColour$/) as unknown,
        choices: ['red', 'blue'],
      }),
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
    const studio: Rig = rig(undefined, { env: { FAKE_AGENT_AUTH: '1' } });

    expect(failure(await studio.turn('hello'))).toContain('needs you to sign in');
  });

  it('failsTheTurn_sayingWhatTheAgentLastSaid_whenItStops', async () => {
    const studio: Rig = rig();

    expect(failure(await studio.turn('die'))).toContain('the fake agent fell over');
  });

  it('failsTheTurn_whenTheAgentIsNotInstalled', async () => {
    const empty: string = mkdtempSync(join(tmpdir(), 'acp-empty-path-'));
    const studio: Rig = rig(undefined, { env: { PATH: empty } });
    const done: HarnessMessage = await studio.turn('hello', {
      providerSettings: { connectionKind: 'goose', unsandboxedAgentAcknowledged: true },
    });
    rmSync(empty, { recursive: true, force: true });

    expect(failure(done)).toContain('Goose was not found');
  });
});
