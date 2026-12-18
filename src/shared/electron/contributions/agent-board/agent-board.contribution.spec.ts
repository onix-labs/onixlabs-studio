import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentBoardChannel, type AgentBoardSnapshot } from '@shared/api/agent-board-channels';
import type { HostingParams, HostingResponse } from '@shared/api/hosting-protocol';
import { AgentBoardStore } from '../../agent-board/agent-board-store';
import type { BoardHostOp, BoardHostRequest } from '../../agent-board/settle-board';
import type { ContributionContext, InvokeHandler } from '../main-contribution';

/**
 * What each window was sent.
 */
const sent: { readonly window: number; readonly channel: string; readonly payload: unknown }[] = [];

vi.mock('electron', () => ({
  app: { getPath: (): string => tmpdir() },
  BrowserWindow: {
    getAllWindows: (): unknown[] =>
      [1, 2].map((window: number) => ({
        isDestroyed: (): boolean => false,
        webContents: {
          send: (channel: string, payload: unknown): void =>
            void sent.push({ window, channel, payload }),
        },
      })),
  },
}));

const { AgentBoardContribution } = await import('./agent-board.contribution');

describe('AgentBoardContribution (#1683)', () => {
  it('answersReads_andTellsEveryWindowOfAChange', async () => {
    const folder: string = await mkdtemp(join(tmpdir(), 'agent-board-contribution-'));
    const store: AgentBoardStore = new AgentBoardStore(
      join(folder, 'boards.json'),
      (): number => 1,
    );
    const handlers: Map<string, InvokeHandler> = new Map<string, InvokeHandler>();
    const context: Partial<ContributionContext> = {
      handle: (channel: string, handler: InvokeHandler): void =>
        void handlers.set(channel, handler),
    };
    const contribution: InstanceType<typeof AgentBoardContribution> = new AgentBoardContribution(
      (): AgentBoardStore => store,
    );
    contribution.activate(context as ContributionContext);

    await store.update('k', 4, { worker: 'Agent 1' });
    const read: unknown = await handlers.get(AgentBoardChannel.Read)?.({} as never, 'k');
    const refused: unknown = handlers.get(AgentBoardChannel.Read)?.({} as never, 42);
    contribution.dispose();
    await store.update('k', 5, {});

    expect((read as AgentBoardSnapshot).entries.map((entry): number => entry.issue)).toEqual([4]);
    expect(refused).toBeNull();
    expect(sent.map((message): string => `${message.window} ${message.channel}`)).toEqual([
      `1 ${AgentBoardChannel.Changed}`,
      `2 ${AgentBoardChannel.Changed}`,
    ]);
    await store.flush();
    await rm(folder, { recursive: true, force: true });
  });

  it('aRead_settlesTheBoardAgainstItsHost_atMostOnceAnInterval (#1773)', async () => {
    const folder: string = await mkdtemp(join(tmpdir(), 'agent-board-contribution-'));
    const store: AgentBoardStore = new AgentBoardStore(
      join(folder, 'boards.json'),
      (): number => 1,
    );
    const handlers: Map<string, InvokeHandler> = new Map<string, InvokeHandler>();
    const context: Partial<ContributionContext> = {
      handle: (channel: string, handler: InvokeHandler): void =>
        void handlers.set(channel, handler),
    };
    let clock: number = 0;
    const contribution: InstanceType<typeof AgentBoardContribution> = new AgentBoardContribution(
      (): AgentBoardStore => store,
      (): number => clock,
    );
    const asked: string[] = [];
    // The host's recent issues say the claimed issue closed.
    const request: BoardHostRequest = <Op extends BoardHostOp>(
      op: Op,
      params: HostingParams<Op>,
    ): Promise<HostingResponse<Op>> => {
      asked.push(`${params.repository.owner}/${params.repository.name} ${op}`);
      const result: unknown[] =
        op === 'listIssues' && params.state === 'all'
          ? [{ number: 4, state: 'closed', updatedAt: '1970-01-01T00:00:00Z' }]
          : [];
      return Promise.resolve({ id: 1, ok: true, result } as unknown as HostingResponse<Op>);
    };
    contribution.activate(context as ContributionContext);
    const read: (key: unknown) => unknown = (key: unknown): unknown =>
      handlers.get(AgentBoardChannel.Read)?.({} as never, key);
    await store.update('github.com/acme/demo', 4, { stage: 'review', worker: 'Agent 1' });

    await read('github.com/acme/demo');
    expect(asked).toEqual([]);

    contribution.setHosting(request);
    await read('github.com/acme/demo');
    await vi.waitFor(async (): Promise<void> => {
      expect((await store.read('github.com/acme/demo')).entries[0]?.finished).toBe('closed');
    });
    expect(asked).toContain('acme/demo listIssues');

    const before: number = asked.length;
    clock = 60_000;
    await read('github.com/acme/demo');
    await read('not-a-repository');
    expect(asked).toHaveLength(before);

    contribution.dispose();
    await store.flush();
    await rm(folder, { recursive: true, force: true });
  });
});
