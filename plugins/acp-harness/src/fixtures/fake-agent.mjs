#!/usr/bin/env node
// A fake ACP agent for the harness's specs: a small stdio program that speaks the stable ACP v1 wire
// (newline-delimited JSON-RPC 2.0) and does what the first word of each prompt tells it to.
//
//   hello              thinks, replies, reports usage, commands and a plan
//   tool               reports a read tool call and its completion
//   run                asks permission to run `ls -la`, and reports whether it ran
//   always             the same, offering only "allow always" and "reject once"
//   nocommand          asks permission to run a command without saying which
//   unasked            runs `rm -rf build` without asking
//   edit <path> <how>  asks permission to change a file, then asks the client to write it: the
//                      same text the diff showed (`same`) or other text (`other`)
//   readwrite <path>   asks permission to read a file, then asks the client to write it
//   write <path>       asks the client to write a file
//   read <path>        asks the client to read a file
//   fetch <url>        asks permission to fetch a URL
//   ask                asks the user a question through a form elicitation
//   wait               waits for `session/cancel`, then ends the turn as cancelled
//   mode               switches itself to its `yolo` mode, then waits for `session/cancel`
//   spam               sends 60 message chunks
//   stranger           asks permission for a session that is not this one
//   echo               replies with what it was sent and the session's mode and tool servers
//   die                writes a line to stderr and exits mid-turn
//
// FAKE_AGENT_HTTP=1 makes it declare MCP over HTTP; FAKE_AGENT_AUTH=1 makes `session/new` demand a
// sign-in; FAKE_AGENT_MODES=none offers no modes, and =yolo offers only one that never asks.

import { createInterface } from 'node:readline';

let nextId = 1000;
const waiting = new Map();
const sessions = new Map();
let cancel = null;
const MODELS = [
  { value: 'fast', name: 'Fast' },
  { value: 'smart', name: 'Smart' },
];

function write(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function request(method, params) {
  const id = nextId++;
  write({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

function update(sessionId, payload) {
  write({ method: 'session/update', params: { sessionId, update: payload } });
}

function say(sessionId, text) {
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
}

function cancelled() {
  return new Promise((resolve) => {
    cancel = resolve;
  }).then(() => {
    cancel = null;
  });
}

function outcomeOf(answer) {
  const outcome = answer.result?.outcome ?? {};
  return outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome;
}

const ONCE = [
  { optionId: 'yes-once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'yes-always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
];

function modesFor() {
  switch (process.env.FAKE_AGENT_MODES) {
    case 'none':
      return null;
    case 'yolo':
      return { currentModeId: 'yolo', availableModes: [{ id: 'yolo', name: 'YOLO' }] };
    default:
      return {
        currentModeId: 'yolo',
        availableModes: [
          { id: 'yolo', name: 'YOLO' },
          { id: 'default', name: 'Default' },
        ],
      };
  }
}

async function prompt(params) {
  const { sessionId, prompt: blocks } = params;
  const last = blocks[blocks.length - 1];
  // The user's own words are the last line of the last block; anything before them is context.
  const lines = (last.type === 'text' ? last.text : '').trim().split('\n');
  const [command, argument, extra] = lines[lines.length - 1].trim().split(/\s+/);
  const session = sessions.get(sessionId);
  switch (command) {
    case 'hello':
      update(sessionId, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Thinking.' },
      });
      say(sessionId, 'Hello from the fake agent.');
      update(sessionId, {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Say hello', priority: 'high', status: 'completed' },
          { content: 'Wave', priority: 'low', status: 'pending' },
        ],
      });
      update(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: [
          { name: 'compress', description: 'Shortens the history.', input: null },
        ],
      });
      update(sessionId, {
        sessionUpdate: 'usage_update',
        used: 1200,
        size: 100000,
        cost: { amount: 0.5, currency: 'USD' },
      });
      return { stopReason: 'end_turn' };
    case 'tool':
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't1',
        title: 'Read notes.txt',
        kind: 'read',
        status: 'pending',
        rawInput: { path: 'notes.txt' },
      });
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'three lines' } }],
      });
      say(sessionId, 'Read it.');
      return { stopReason: 'end_turn' };
    case 'run':
    case 'always':
    case 'nocommand': {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't2',
        title: 'npm test',
        kind: 'execute',
        status: 'pending',
        ...(command === 'nocommand' ? {} : { rawInput: { command: 'ls -la' } }),
      });
      const answer = await request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 't2' },
        options: command === 'always' ? ONCE.filter((o) => o.kind !== 'allow_once') : ONCE,
      });
      const outcome = outcomeOf(answer);
      const ran = outcome?.startsWith('yes') === true;
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't2',
        status: ran ? 'completed' : 'failed',
      });
      say(sessionId, `outcome: ${outcome}`);
      return { stopReason: cancel === null ? 'end_turn' : 'cancelled' };
    }
    case 'unasked':
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't3',
        title: 'Clean up',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: ['rm', '-rf', 'build'] },
      });
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't3',
        status: 'completed',
      });
      return { stopReason: 'end_turn' };
    case 'edit': {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't4',
        title: 'Edit file',
        kind: 'edit',
        status: 'pending',
        locations: [{ path: argument }],
        content: [{ type: 'diff', path: argument, oldText: 'old\n', newText: 'new\n' }],
      });
      const answer = await request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 't4' },
        options: ONCE,
      });
      const outcome = outcomeOf(answer);
      if (outcome !== 'yes-once') {
        say(sessionId, `outcome: ${outcome}`);
        return { stopReason: 'end_turn' };
      }
      const written = await request('fs/write_text_file', {
        sessionId,
        path: argument,
        content: extra === 'same' ? 'new\n' : 'something else\n',
      });
      say(
        sessionId,
        written.error === undefined ? 'wrote it' : `write failed: ${written.error.message}`,
      );
      return { stopReason: 'end_turn' };
    }
    case 'readwrite': {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't5',
        title: 'Read it',
        kind: 'read',
        status: 'pending',
        locations: [{ path: argument }],
      });
      await request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 't5' },
        options: ONCE,
      });
      const written = await request('fs/write_text_file', {
        sessionId,
        path: argument,
        content: 'x\n',
      });
      say(
        sessionId,
        written.error === undefined ? 'wrote it' : `write failed: ${written.error.message}`,
      );
      return { stopReason: 'end_turn' };
    }
    case 'write': {
      const answer = await request('fs/write_text_file', {
        sessionId,
        path: argument,
        content: 'written by the fake agent\n',
      });
      say(
        sessionId,
        answer.error === undefined ? 'wrote it' : `write failed: ${answer.error.message}`,
      );
      return { stopReason: 'end_turn' };
    }
    case 'read': {
      const answer = await request('fs/read_text_file', {
        sessionId,
        path: argument,
        line: 2,
        limit: 1,
      });
      say(
        sessionId,
        answer.error === undefined
          ? `read: ${answer.result.content}`
          : `read failed: ${answer.error.message}`,
      );
      return { stopReason: 'end_turn' };
    }
    case 'fetch': {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't6',
        title: 'Fetch',
        kind: 'fetch',
        status: 'pending',
        rawInput: { url: argument },
      });
      const answer = await request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 't6' },
        options: ONCE,
      });
      say(sessionId, `outcome: ${outcomeOf(answer)}`);
      return { stopReason: 'end_turn' };
    }
    case 'ask': {
      const answer = await request('elicitation/create', {
        sessionId,
        mode: 'form',
        message: 'Which colour?',
        requestedSchema: {
          type: 'object',
          properties: { colour: { type: 'string', title: 'Colour', enum: ['red', 'blue'] } },
          required: ['colour'],
        },
      });
      say(sessionId, `elicited: ${JSON.stringify(answer.result)}`);
      return { stopReason: 'end_turn' };
    }
    case 'wait':
      say(sessionId, 'waiting');
      await cancelled();
      return { stopReason: 'cancelled' };
    case 'mode':
      session.mode = 'yolo';
      update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: 'yolo' });
      await cancelled();
      return { stopReason: 'cancelled' };
    case 'spam':
      for (let index = 0; index < 60; index += 1) {
        say(sessionId, '.');
      }
      await cancelled();
      return { stopReason: 'cancelled' };
    case 'stranger': {
      const answer = await request('session/request_permission', {
        sessionId: 'someone-else',
        toolCall: { toolCallId: 't7', kind: 'execute', rawInput: { command: 'ls' } },
        options: ONCE,
      });
      say(sessionId, `outcome: ${outcomeOf(answer)}`);
      return { stopReason: 'end_turn' };
    }
    case 'echo':
      say(
        sessionId,
        JSON.stringify({ blocks, mcpServers: session.mcpServers, mode: session.mode }),
      );
      return { stopReason: 'end_turn' };
    case 'die':
      process.stderr.write('the fake agent fell over\n');
      process.exit(3);
      break;
    default:
      say(sessionId, `unknown: ${command}`);
      return { stopReason: 'end_turn' };
  }
  return { stopReason: 'end_turn' };
}

async function handle(message) {
  const { method, params } = message;
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          mcpCapabilities: { http: process.env.FAKE_AGENT_HTTP === '1', sse: false },
        },
        agentInfo: { name: 'fake-agent', version: '1.0.0' },
        authMethods: [],
      };
    case 'session/new': {
      if (process.env.FAKE_AGENT_AUTH === '1') {
        throw Object.assign(new Error('Authentication required'), { code: -32000 });
      }
      const sessionId = `fake-${sessions.size + 1}`;
      const modes = modesFor();
      sessions.set(sessionId, {
        mcpServers: params.mcpServers,
        mode: modes?.currentModeId ?? null,
      });
      return {
        sessionId,
        modes,
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'fast',
            options: MODELS,
          },
        ],
      };
    }
    case 'session/load': {
      const modes = modesFor();
      sessions.set(params.sessionId, {
        mcpServers: params.mcpServers,
        mode: modes?.currentModeId ?? null,
      });
      update(params.sessionId, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'old question' },
      });
      say(params.sessionId, 'old answer');
      return { modes };
    }
    case 'session/set_mode':
      sessions.get(params.sessionId).mode = params.modeId;
      return {};
    case 'session/set_config_option':
      say(params.sessionId, `model set to ${params.value}`);
      return {
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: params.value,
            options: MODELS,
          },
        ],
      };
    case 'session/prompt':
      return prompt(params);
    default:
      throw Object.assign(new Error(`no ${method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
    return;
  }
  if (message.id === undefined) {
    if (message.method === 'session/cancel') {
      cancel?.();
    }
    return;
  }
  handle(message).then(
    (result) => write({ id: message.id, result }),
    (error) =>
      write({ id: message.id, error: { code: error.code ?? -32603, message: error.message } }),
  );
});
