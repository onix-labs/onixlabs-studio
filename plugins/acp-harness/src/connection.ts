// A JSON-RPC 2.0 connection to an ACP agent, spoken over the agent's stdio as newline-delimited JSON —
// the Agent Client Protocol's own transport.
//
// Both ends of ACP make requests: this harness asks the agent to open a session and run a prompt, and
// the agent asks this harness for permission, for a file, or for the user's input. Everything here is
// transport — framing, correlation, the three message shapes — so the rest of the harness can speak in
// methods and parameters. Adapted from the Codex harness's app-server connection, which speaks the
// same framing; a harness shares no code with another, so it is reproduced rather than imported.

import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/**
 * What the connection tells its owner.
 */
export interface ConnectionHandlers {
  /**
   * Receives a notification from the agent.
   * @param method The method.
   * @param params The parameters.
   */
  onNotification(method: string, params: unknown): void;

  /**
   * Answers a request from the agent. Throwing answers it with an error; a {@link RpcError} keeps its
   * code, so "method not found" reaches the agent as one.
   * @param method The method.
   * @param params The parameters.
   * @returns Returns the result.
   */
  onRequest(method: string, params: unknown): Promise<unknown>;

  /**
   * Learns that the connection ended, with the error that ended it when one did.
   * @param error The error, or null when the agent simply closed.
   */
  onClose(error: Error | null): void;
}

/**
 * A live connection to an agent.
 */
export interface AgentConnection {
  /**
   * Sends a request and resolves with its result, or rejects with the agent's error.
   * @param method The method.
   * @param params The parameters.
   * @returns Returns the result.
   */
  request(method: string, params: unknown): Promise<unknown>;

  /**
   * Sends a notification, which the agent does not answer.
   * @param method The method.
   * @param params The parameters.
   */
  notify(method: string, params: unknown): void;

  /**
   * Ends the connection, failing every request still waiting.
   */
  close(): void;
}

/**
 * A JSON-RPC error, as the agent sent it or as this harness answers with one.
 */
export class RpcError extends Error {
  /**
   * Gets the error code.
   */
  public readonly code: number;

  /**
   * Gets the error data, if any.
   */
  public readonly data: unknown;

  /**
   * Initializes a new instance of the {@link RpcError} class.
   * @param message The message.
   * @param code The code.
   * @param data The data.
   */
  public constructor(message: string, code: number, data: unknown = undefined) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

/**
 * The JSON-RPC code for a method the receiver does not offer.
 */
export const METHOD_NOT_FOUND: number = -32601;

/**
 * The ACP code an agent answers with when the user must sign in first.
 */
export const AUTH_REQUIRED: number = -32000;

/**
 * The two streams a connection is spoken over.
 */
export interface ConnectionStreams {
  /**
   * Gets the stream the agent's output arrives on.
   */
  readonly input: Readable;

  /**
   * Gets the stream the agent reads from.
   */
  readonly output: Writable;
}

/**
 * A waiting request's settlement.
 */
interface Pending {
  /**
   * Settles the request with its result.
   */
  readonly resolve: (value: unknown) => void;

  /**
   * Settles the request with its failure.
   */
  readonly reject: (error: Error) => void;
}

/**
 * Opens a connection over two streams.
 * @param streams The streams.
 * @param handlers What the connection tells its owner.
 * @returns Returns the connection.
 */
export function connect(streams: ConnectionStreams, handlers: ConnectionHandlers): AgentConnection {
  let next: number = 0;
  let closed: boolean = false;
  const pending: Map<number, Pending> = new Map<number, Pending>();

  const write: (message: Record<string, unknown>) => void = (
    message: Record<string, unknown>,
  ): void => {
    if (!closed) {
      streams.output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    }
  };

  const finish: (error: Error | null) => void = (error: Error | null): void => {
    if (closed) {
      return;
    }
    closed = true;
    for (const waiting of pending.values()) {
      waiting.reject(error ?? new Error('The agent closed the connection.'));
    }
    pending.clear();
    handlers.onClose(error);
  };

  const answer: (id: unknown, method: string, params: unknown) => void = (
    id: unknown,
    method: string,
    params: unknown,
  ): void => {
    void handlers.onRequest(method, params).then(
      (result: unknown): void => write({ id, result: result ?? null }),
      (error: unknown): void =>
        write({
          id,
          error: {
            code: error instanceof RpcError ? error.code : -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        }),
    );
  };

  const settle: (id: number, message: Record<string, unknown>) => void = (
    id: number,
    message: Record<string, unknown>,
  ): void => {
    const waiting: Pending | undefined = pending.get(id);
    if (waiting === undefined) {
      return;
    }
    pending.delete(id);
    const failure: unknown = message['error'];
    if (typeof failure === 'object' && failure !== null) {
      const fields: Record<string, unknown> = failure as Record<string, unknown>;
      waiting.reject(
        new RpcError(
          typeof fields['message'] === 'string' ? fields['message'] : 'The request failed.',
          typeof fields['code'] === 'number' ? fields['code'] : 0,
          fields['data'],
        ),
      );
    } else {
      waiting.resolve(message['result']);
    }
  };

  const receive: (line: string) => void = (line: string): void => {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null) {
        return;
      }
      message = parsed as Record<string, unknown>;
    } catch {
      // Not JSON, so not a message. ACP reserves stdout for the protocol, but an agent that logs a
      // stray line there should not take the session down with it.
      return;
    }
    const id: unknown = message['id'];
    const method: unknown = message['method'];
    if (typeof method === 'string') {
      if (id === undefined || id === null) {
        handlers.onNotification(method, message['params']);
      } else {
        answer(id, method, message['params']);
      }
      return;
    }
    if (typeof id === 'number') {
      settle(id, message);
    }
  };

  const lines: ReturnType<typeof createInterface> = createInterface({
    input: streams.input,
    crlfDelay: Infinity,
  });
  lines.on('line', receive);
  lines.on('close', (): void => finish(null));
  streams.input.on('error', (error: Error): void => finish(error));
  // A write to an agent that has exited fails asynchronously; it is the exit that matters, and that
  // arrives as the input closing.
  streams.output.on('error', (): void => undefined);

  return {
    request: (method: string, params: unknown): Promise<unknown> => {
      if (closed) {
        return Promise.reject(new Error('The agent closed the connection.'));
      }
      next += 1;
      const id: number = next;
      return new Promise<unknown>(
        (resolve: (value: unknown) => void, reject: (error: Error) => void): void => {
          pending.set(id, { resolve, reject });
          write({ id, method, params });
        },
      );
    },
    notify: (method: string, params: unknown): void => write({ method, params }),
    close: (): void => {
      lines.close();
      finish(null);
    },
  };
}

/**
 * A running agent process and the connection to it.
 */
export interface AgentProcess {
  /**
   * Gets the connection.
   */
  readonly connection: AgentConnection;

  /**
   * Stops the agent.
   */
  stop(): void;
}

/**
 * How to start an agent: the program, its arguments, where it runs and with what environment.
 */
export interface AgentLaunch {
  /**
   * Gets the program's absolute path.
   */
  readonly command: string;

  /**
   * Gets the arguments.
   */
  readonly args: readonly string[];

  /**
   * Gets the working directory.
   */
  readonly cwd: string;

  /**
   * Gets the environment.
   */
  readonly env: Readonly<Record<string, string>>;
}

/**
 * Starts an agent and connects to it over its stdio.
 * @param launch How to start it.
 * @param handlers What the connection tells its owner.
 * @param onStderr Receives the agent's diagnostic output, line by line.
 * @returns Returns the process.
 */
export function spawnAgent(
  launch: AgentLaunch,
  handlers: ConnectionHandlers,
  onStderr: (line: string) => void,
): AgentProcess {
  const child: ChildProcess = spawn(launch.command, [...launch.args], {
    cwd: launch.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...launch.env },
    // A `.cmd` shim is how npm installs a command on Windows, and it runs only through the shell.
    shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(launch.command),
    windowsHide: true,
  });
  if (child.stderr !== null) {
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', onStderr);
  }
  const connection: AgentConnection = connect(
    { input: child.stdout!, output: child.stdin! },
    handlers,
  );
  child.on('error', (error: Error): void => {
    onStderr(`could not start: ${error.message}`);
    connection.close();
  });
  child.on('exit', (): void => connection.close());
  return {
    connection,
    stop: (): void => {
      connection.close();
      child.stdin?.end();
      child.kill();
    },
  };
}
