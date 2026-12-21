import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  type AgentConnection,
  connect,
  LineTooLongError,
  METHOD_NOT_FOUND,
  quoteForCmd,
  RpcError,
} from './connection';

/**
 * A fake agent end of a connection: what it received, and a way to write to the client.
 */
interface FakeAgent {
  readonly received: Record<string, unknown>[];
  readonly connection: AgentConnection;
  readonly notifications: { method: string; params: unknown }[];
  readonly closes: (Error | null)[];
  send(message: unknown): void;
  raw(chunk: string): void;
  end(): void;
  flush(): Promise<void>;
}

/**
 * Wires a client to a fake agent over two pass-through streams.
 * @param answer How the client answers the agent's requests.
 * @returns Returns the fake agent.
 */
function fakeAgent(
  answer: (method: string) => Promise<unknown>,
  maxLineLength?: number,
): FakeAgent {
  const toClient: PassThrough = new PassThrough();
  const toAgent: PassThrough = new PassThrough();
  const received: Record<string, unknown>[] = [];
  let buffer: string = '';
  toAgent.on('data', (chunk: Buffer): void => {
    buffer += chunk.toString('utf8');
    let newline: number = buffer.indexOf('\n');
    while (newline >= 0) {
      received.push(JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  });
  const agent: FakeAgent = {
    received,
    notifications: [],
    closes: [],
    connection: connect(
      { input: toClient, output: toAgent },
      {
        onNotification: (method: string, params: unknown): void => {
          agent.notifications.push({ method, params });
        },
        onRequest: (method: string): Promise<unknown> => answer(method),
        onClose: (error: Error | null): void => {
          agent.closes.push(error);
        },
      },
      maxLineLength,
    ),
    send: (message: unknown): void => {
      toClient.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
    },
    raw: (chunk: string): void => {
      toClient.write(chunk);
    },
    end: (): void => {
      toClient.end();
    },
    flush: (): Promise<void> =>
      new Promise<void>((resolve: () => void): void => void setTimeout(resolve, 10)),
  };
  return agent;
}

describe('connect', () => {
  it('correlatesARequestWithItsResult_andItsError', async () => {
    const agent: FakeAgent = fakeAgent((): Promise<unknown> => Promise.resolve(null));
    const first: Promise<unknown> = agent.connection.request('initialize', { protocolVersion: 1 });
    const second: Promise<unknown> = agent.connection.request('session/new', {});
    await agent.flush();
    agent.send({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32000, message: 'Sign in', data: { x: 1 } },
    });
    agent.send({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } });

    expect(await first).toEqual({ protocolVersion: 1 });
    await expect(second).rejects.toMatchObject({
      code: -32000,
      message: 'Sign in',
      data: { x: 1 },
    });
    expect(agent.received[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1 },
    });
  });

  it('deliversNotifications_andIgnoresLinesThatAreNotMessages', async () => {
    const agent: FakeAgent = fakeAgent((): Promise<unknown> => Promise.resolve(null));
    agent.send('not json');
    agent.send('42');
    agent.send({ jsonrpc: '2.0', id: 99, result: {} });
    agent.send({ jsonrpc: '2.0', method: 'session/update', params: { a: 1 } });
    await agent.flush();

    expect(agent.notifications).toEqual([{ method: 'session/update', params: { a: 1 } }]);
  });

  it('answersTheAgentsRequests_keepingAnErrorsCode', async () => {
    const agent: FakeAgent = fakeAgent((method: string): Promise<unknown> =>
      method === 'ok'
        ? Promise.resolve(undefined)
        : method === 'missing'
          ? Promise.reject(new RpcError('no', METHOD_NOT_FOUND))
          : Promise.reject(new Error('broke')),
    );
    agent.send({ jsonrpc: '2.0', id: 'a', method: 'ok' });
    agent.send({ jsonrpc: '2.0', id: 'b', method: 'missing' });
    agent.send({ jsonrpc: '2.0', id: 'c', method: 'other' });
    await agent.flush();

    expect(agent.received).toEqual([
      { jsonrpc: '2.0', id: 'a', result: null },
      { jsonrpc: '2.0', id: 'b', error: { code: METHOD_NOT_FOUND, message: 'no' } },
      { jsonrpc: '2.0', id: 'c', error: { code: -32603, message: 'broke' } },
    ]);
  });

  it('sendsNotifications', async () => {
    const agent: FakeAgent = fakeAgent((): Promise<unknown> => Promise.resolve(null));
    agent.connection.notify('session/cancel', { sessionId: 's' });
    await agent.flush();

    expect(agent.received).toEqual([
      { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's' } },
    ]);
  });

  it('failsWaitingRequestsOnClose_andRefusesNewOnes', async () => {
    const agent: FakeAgent = fakeAgent((): Promise<unknown> => Promise.resolve(null));
    const waiting: Promise<unknown> = agent.connection.request('session/prompt', {});
    agent.connection.close();
    agent.connection.close();

    await expect(waiting).rejects.toThrow('closed');
    await expect(agent.connection.request('x', {})).rejects.toThrow('closed');
    expect(agent.closes).toEqual([null]);
  });

  it('joinsALineSplitAcrossChunks_andTakesALastLineWithNoNewline', async () => {
    const agent: FakeAgent = fakeAgent((): Promise<unknown> => Promise.resolve(null));
    agent.raw('{"jsonrpc":"2.0","method":"a",');
    agent.raw('"params":1}\r\n{"jsonrpc":"2.0","method":"b"}');
    agent.end();
    await agent.flush();

    expect(agent.notifications.map((n: { method: string }): string => n.method)).toEqual([
      'a',
      'b',
    ]);
    expect(agent.closes).toEqual([null]);
  });

  it('endsTheConnection_whenTheAgentSendsALineLongerThanItTakes', async () => {
    const agent: FakeAgent = fakeAgent((): Promise<unknown> => Promise.resolve(null), 32);
    // The expectation is attached before the line arrives: the request rejects the moment the line
    // passes the limit, and a rejection with nothing waiting on it fails the whole run.
    const rejected: Promise<void> = expect(
      agent.connection.request('session/prompt', {}),
    ).rejects.toBeInstanceOf(LineTooLongError);
    agent.raw('x'.repeat(40));
    await rejected;
    await agent.flush();

    expect(agent.closes[0]).toBeInstanceOf(LineTooLongError);
  });
});

describe('quoteForCmd', () => {
  it('quotesAWordSoTheWindowsShellReadsItAsOne', () => {
    expect(quoteForCmd('C:\\Program Files\\agent.cmd')).toBe('"C:\\Program Files\\agent.cmd"');
    expect(quoteForCmd('a&b|c')).toBe('"a&b|c"');
  });

  it('refusesAWordTheWindowsShellWouldExpandOrSplit', () => {
    for (const word of ['%PATH%', 'say "hi"', 'a\nb']) {
      expect((): string => quoteForCmd(word)).toThrow("can't pass");
    }
  });
});
