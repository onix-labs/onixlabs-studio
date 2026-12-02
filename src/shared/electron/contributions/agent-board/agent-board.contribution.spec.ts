import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AgentBoardChannel, type AgentBoardSnapshot } from '@shared/api/agent-board-channels';
import { AgentBoardStore } from '../../agent-board/agent-board-store';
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
});
