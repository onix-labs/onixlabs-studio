// Studio's own tools, served to an ACP agent as an MCP server on this machine's loopback (#854, #865).
//
// ACP hands an agent its client's tool servers when a session opens, as MCP servers the agent connects
// to itself. The Codex harness already runs one for Codex — a small MCP server over HTTP on 127.0.0.1
// that forwards every call to Studio, which runs the tool, applies the user's per-tool policy, raises
// the permission prompt and audits it — and this is that server, reproduced because a harness shares
// no code with another. ⛔ Execution never happens here.
//
// An agent that speaks MCP over HTTP is given the URL, with the token in a header. Every ACP agent
// must speak MCP over stdio, so one that does not speak HTTP is given a command instead: this
// harness's own entry point run as a relay ({@link relayStdio}), carrying each line to the same server.
//
// Written against node:http with no dependency, deliberately. The MCP SDK would pull a web framework
// and a schema library into this plugin for four JSON-RPC methods, and Studio already sends each
// tool's input as JSON Schema — which is what MCP's `tools/list` carries — so nothing needs
// converting. Plain JSON responses are a valid Streamable HTTP reply; no event stream is needed.
//
// 🔒 Loopback only, behind a random bearer token, so another process on the machine cannot drive
// Studio's tools through this port.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import type { StudioTool } from './protocol';

/**
 * The MCP protocol version answered when a client asks for one this server does not know.
 */
const DEFAULT_PROTOCOL_VERSION: string = '2025-03-26';

/**
 * The largest request body accepted, so a misbehaving client cannot exhaust memory.
 */
const MAX_BODY_BYTES: number = 8 * 1024 * 1024;

/**
 * How this server reaches Studio for the tools and for running one.
 */
export interface StudioToolBridge {
  /**
   * Asks Studio what it offers the turn in flight.
   * @returns Returns the tools.
   */
  describe(): Promise<readonly StudioTool[]>;

  /**
   * Asks Studio to run one of its tools for the turn in flight.
   * @param name The tool.
   * @param input The arguments the model supplied.
   * @returns Returns the result, or why it could not run.
   */
  invoke(name: string, input: unknown): Promise<{ result: string | null; error: string | null }>;
}

/**
 * Describes the running server: where the CLI finds it, and the token it must present.
 */
export interface StudioMcpServer {
  /**
   * Gets the URL of the MCP endpoint.
   */
  readonly url: string;

  /**
   * Gets the bearer token a client must present.
   */
  readonly token: string;

  /**
   * Stops the server.
   */
  close(): void;
}

/**
 * Describes one JSON-RPC message, as much of it as this server reads.
 */
interface RpcMessage {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

/**
 * Starts the MCP server on a free loopback port.
 * @param bridge How to reach Studio.
 * @returns Returns the running server.
 */
export async function startStudioMcpServer(bridge: StudioToolBridge): Promise<StudioMcpServer> {
  const token: string = randomBytes(32).toString('hex');
  const server: Server = createServer(
    (request: IncomingMessage, response: ServerResponse): void => {
      void handle(request, response, token, bridge);
    },
  );
  await new Promise<void>((resolve, reject): void => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', (): void => resolve());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: (): void => {
      server.close();
    },
  };
}

/**
 * Determines whether an `Authorization` header carries the server's bearer token. The comparison is
 * constant-time, so the time a refusal takes says nothing about how much of a guess was right; the
 * length is checked first because `timingSafeEqual` throws on buffers of different lengths, and the
 * length of a fixed-size random token is no secret.
 * @param header The request's `Authorization` header, if any.
 * @param token The bearer token a client must present.
 * @returns Returns true when the header presents exactly that token.
 */
export function presentsToken(header: string | undefined, token: string): boolean {
  if (header === undefined) {
    return false;
  }
  const presented: Buffer = Buffer.from(header, 'utf8');
  const expected: Buffer = Buffer.from(`Bearer ${token}`, 'utf8');
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/**
 * Answers one HTTP request.
 * @param request The request.
 * @param response The response.
 * @param token The bearer token a client must present.
 * @param bridge How to reach Studio.
 */
async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  bridge: StudioToolBridge,
): Promise<void> {
  if (!presentsToken(request.headers.authorization, token)) {
    reply(response, 401, { error: 'unauthorized' });
    return;
  }
  if (request.method === 'DELETE') {
    // Ending a session: there is no session state to release.
    reply(response, 200, {});
    return;
  }
  if (request.method !== 'POST') {
    // No server-initiated stream is offered, which the transport allows a server to decline this way.
    reply(response, 405, { error: 'method not allowed' });
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBody(request));
  } catch {
    reply(response, 400, rpcError(null, -32700, 'Parse error'));
    return;
  }
  const messages: readonly RpcMessage[] = Array.isArray(body)
    ? (body as readonly RpcMessage[])
    : [body as RpcMessage];
  const answers: unknown[] = [];
  for (const message of messages) {
    const answer: unknown = await answerMessage(message, bridge);
    if (answer !== undefined) {
      answers.push(answer);
    }
  }
  if (answers.length === 0) {
    // Only notifications: accepted, nothing to say.
    response.writeHead(202).end();
    return;
  }
  reply(response, 200, Array.isArray(body) ? answers : answers[0]);
}

/**
 * Answers one JSON-RPC message, or returns undefined for a notification.
 * @param message The message.
 * @param bridge How to reach Studio.
 * @returns Returns the response, or undefined when none is owed.
 */
async function answerMessage(message: RpcMessage, bridge: StudioToolBridge): Promise<unknown> {
  const id: unknown = message.id;
  if (id === undefined || id === null) {
    return undefined;
  }
  const params: Record<string, unknown> =
    typeof message.params === 'object' && message.params !== null
      ? (message.params as Record<string, unknown>)
      : {};
  switch (message.method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion:
          typeof params['protocolVersion'] === 'string'
            ? params['protocolVersion']
            : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'studio', version: '1.0.0' },
        instructions:
          "ONIXLabs Studio's own tools: they act on the editor, the workspace and the user's windows, and Studio asks the user before anything that changes something.",
      });
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list': {
      const tools: readonly StudioTool[] = await bridge.describe();
      return rpcResult(id, {
        tools: tools.map((tool: StudioTool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      });
    }
    case 'tools/call': {
      const name: unknown = params['name'];
      if (typeof name !== 'string') {
        return rpcError(id, -32602, 'tools/call needs a tool name.');
      }
      const outcome: { result: string | null; error: string | null } = await bridge.invoke(
        name,
        params['arguments'] ?? {},
      );
      return rpcResult(id, {
        content: [{ type: 'text', text: outcome.error ?? outcome.result ?? '' }],
        isError: outcome.error !== null,
      });
    }
    default:
      return rpcError(id, -32601, `Method not found: ${String(message.method)}`);
  }
}

/**
 * Reads a request body, refusing one that is too large.
 * @param request The request.
 * @returns Returns the body as text.
 */
function readBody(request: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject): void => {
    const chunks: Buffer[] = [];
    let size: number = 0;
    request.on('data', (chunk: Buffer): void => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', (): void => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/**
 * Writes a JSON response.
 * @param response The response.
 * @param status The HTTP status.
 * @param body The body.
 */
function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/**
 * Builds a JSON-RPC result.
 * @param id The request id.
 * @param result The result.
 * @returns Returns the response.
 */
function rpcResult(id: unknown, result: unknown): unknown {
  return { jsonrpc: '2.0', id, result };
}

/**
 * Builds a JSON-RPC error.
 * @param id The request id, or null when it could not be read.
 * @param code The error code.
 * @param message The message.
 * @returns Returns the response.
 */
function rpcError(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * Relays MCP between stdio and the loopback server: each line read is one JSON-RPC message, posted to
 * the server with the token, and each reply is written back as one line. This is what an agent that
 * speaks MCP only over stdio runs; it holds no state of its own.
 * @param url The server's URL.
 * @param token The bearer token.
 * @param input Where the agent's messages arrive.
 * @param output Where the replies go.
 * @returns Returns a promise that settles once the input has ended and every reply is written.
 */
export function relayStdio(
  url: string,
  token: string,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    // In order, so replies leave in the order their requests arrived, as a stdio server's would.
    let chain: Promise<void> = Promise.resolve();
    const lines: ReturnType<typeof createInterface> = createInterface({
      input,
      crlfDelay: Infinity,
    });
    lines.on('line', (line: string): void => {
      if (line.trim().length > 0) {
        chain = chain.then((): Promise<void> => relayOne(url, token, line, output));
      }
    });
    lines.on('close', (): void => {
      void chain.then(resolve);
    });
  });
}

/**
 * Relays one message and writes its reply, if it has one.
 * @param url The server's URL.
 * @param token The bearer token.
 * @param line The message.
 * @param output Where the reply goes.
 */
async function relayOne(
  url: string,
  token: string,
  line: string,
  output: NodeJS.WritableStream,
): Promise<void> {
  let id: unknown = null;
  try {
    id = (JSON.parse(line) as RpcMessage).id ?? null;
  } catch {
    // The server answers a parse error itself; the id is simply unknown.
  }
  try {
    const response: Response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: line,
    });
    const body: string = await response.text();
    if (response.status !== 202 && body.length > 0) {
      output.write(`${body}\n`);
    }
  } catch (error: unknown) {
    // Studio's side has gone; a request is told so rather than left waiting for ever.
    if (id !== null) {
      const failure: unknown = rpcError(
        id,
        -32603,
        `Studio's tools are not reachable: ${String(error)}`,
      );
      output.write(`${JSON.stringify(failure)}\n`);
    }
  }
}
