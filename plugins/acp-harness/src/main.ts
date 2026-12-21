#!/usr/bin/env node
// The ACP agent harness: any agent that speaks the Agent Client Protocol (agentclientprotocol.com) —
// Gemini CLI, Goose and the rest — hosted in its own process, speaking Studio's agent protocol (#813).
//
// One harness for every ACP agent, rather than one per vendor: the agent is a program the user has
// installed and signed in to, named by the connection, and this harness is the ACP client that drives
// it. See `harness.ts` for how a turn runs, and `policy.ts` for how Studio's settings decide what the
// agent may do.
//
// The same entry point has a second job. An agent that speaks MCP only over stdio is given Studio's
// tools as a command — this file, run with `--studio-mcp-relay` — which relays stdio to the loopback
// tool server. Run that way it does nothing else.

import { createInterface } from 'node:readline';
import { spawnAgent } from './connection';
import { AcpHarness, RELAY_TOKEN_VARIABLE, RELAY_URL_VARIABLE } from './harness';
import type { HarnessMessage, HostMessage } from './protocol';
import { relayStdio, startStudioMcpServer } from './studio-mcp';

/**
 * The argument that runs this entry point as the stdio relay to Studio's tools.
 */
const RELAY_ARGUMENT: string = '--studio-mcp-relay';

/**
 * Runs as the harness: reads Studio's messages from stdin and writes its own to stdout.
 */
function runHarness(): void {
  const harness: AcpHarness = new AcpHarness({
    send: (message: HarnessMessage): void => {
      process.stdout.write(`${JSON.stringify(message)}\n`);
    },
    spawn: spawnAgent,
    startTools: startStudioMcpServer,
    relay: { command: process.execPath, args: [process.argv[1], RELAY_ARGUMENT] },
    env: process.env,
    note: (message: string): void => {
      process.stderr.write(`[acp-harness] ${message}\n`);
    },
  });
  const lines: ReturnType<typeof createInterface> = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  lines.on('line', (line: string): void => {
    let message: HostMessage;
    try {
      message = JSON.parse(line) as HostMessage;
    } catch {
      // Not JSON, so not a message. Studio never sends one; ignoring beats dying.
      return;
    }
    harness.receive(message);
  });
  // End of input is Studio closing the pipe, which is how a harness is asked to stop.
  lines.on('close', (): void => {
    harness.close();
    process.exit(0);
  });
}

if (process.argv.includes(RELAY_ARGUMENT)) {
  void relayStdio(
    process.env[RELAY_URL_VARIABLE] ?? '',
    process.env[RELAY_TOKEN_VARIABLE] ?? '',
    process.stdin,
    process.stdout,
  ).then((): never => process.exit(0));
} else {
  runHarness();
}
