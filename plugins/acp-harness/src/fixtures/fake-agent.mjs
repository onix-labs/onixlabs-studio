#!/usr/bin/env node
// A fake ACP agent for the harness's specs: a small stdio program that speaks the stable ACP v1 wire
// (newline-delimited JSON-RPC 2.0) and does what the first word of each prompt tells it to.
//
//   hello            thinks, replies, reports usage, commands and a plan
//   tool             reports a read tool call and its completion
//   run              asks permission to run a command, and reports whether it ran
//   always           asks permission offering only "allow always" and "reject once"
//   write <path>     asks the client to write a file
//   read <path>      asks the client to read a file
//   ask              asks the user a question through a form elicitation
//   wait             waits for `session/cancel`, then ends the turn as cancelled
//   echo             replies with what it was sent: the prompt's blocks and the session's tool servers
//   die              writes a line to stderr and exits mid-turn
//
// FAKE_AGENT_HTTP=1 makes it declare MCP over HTTP; FAKE_AGENT_AUTH=1 makes `session/new` demand a
// sign-in.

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

async function prompt(params) {
  const { sessionId, prompt: blocks } = params;
  const last = blocks[blocks.length - 1];
  // The user's own words are the last line of the last block; anything before them is context.
  const lines = (last.type === 'text' ? last.text : '').trim().split('\n');
  const [command, argument] = lines[lines.length - 1].trim().split(/\s+/);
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
    case 'always': {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 't2',
        title: 'Run ls',
        kind: 'execute',
        status: 'pending',
      });
      const options =
        command === 'run'
          ? [
              { optionId: 'yes-once', name: 'Allow', kind: 'allow_once' },
              { optionId: 'yes-always', name: 'Always allow', kind: 'allow_always' },
              { optionId: 'no', name: 'Reject', kind: 'reject_once' },
            ]
          : [
              { optionId: 'yes-always', name: 'Always allow', kind: 'allow_always' },
              { optionId: 'no', name: 'Reject', kind: 'reject_once' },
            ];
      const answer = await request('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 't2' },
        options,
      });
      const outcome = answer.result?.outcome ?? {};
      const ran = outcome.outcome === 'selected' && outcome.optionId.startsWith('yes');
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't2',
        status: ran ? 'completed' : 'failed',
      });
      say(
        sessionId,
        `outcome: ${outcome.outcome === 'selected' ? outcome.optionId : outcome.outcome}`,
      );
      return { stopReason: cancel === null ? 'end_turn' : 'cancelled' };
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
      await new Promise((resolve) => {
        cancel = resolve;
      });
      cancel = null;
      return { stopReason: 'cancelled' };
    case 'echo':
      say(sessionId, JSON.stringify({ blocks, mcpServers: sessions.get(sessionId) }));
      return { stopReason: 'end_turn' };
    case 'die':
      process.stderr.write('the fake agent fell over\n');
      process.exit(3);
      break;
    default:
      say(sessionId, `unknown: ${command}`);
      return { stopReason: 'end_turn' };
  }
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
      sessions.set(sessionId, params.mcpServers);
      return {
        sessionId,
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
    case 'session/load':
      sessions.set(params.sessionId, params.mcpServers);
      update(params.sessionId, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'old question' },
      });
      say(params.sessionId, 'old answer');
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
