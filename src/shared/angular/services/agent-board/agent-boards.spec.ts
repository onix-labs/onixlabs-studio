import { TestBed } from '@angular/core/testing';
import type { Bridge } from '@shared/api/bridge';
import { AgentBoardChannel, type AgentBoardSnapshot } from '@shared/api/agent-board-channels';
import { AgentBoards } from './agent-boards';

describe('AgentBoards (#1683)', () => {
  let saved: unknown;
  let changed: ((snapshot: unknown) => void) | undefined;
  let reads: string[];

  beforeEach(() => {
    saved = (window as unknown as { bridge?: unknown }).bridge;
    changed = undefined;
    reads = [];
    const bridge: Bridge = {
      invoke: <T>(channel: string, key: unknown): Promise<T> => {
        reads.push(`${channel} ${String(key)}`);
        const snapshot: AgentBoardSnapshot = {
          key: String(key),
          entries: [{ issue: 1, stage: 'testing', worker: 'Agent 1', updatedAt: 1 }],
        };
        return Promise.resolve(snapshot as T);
      },
      send: (): void => undefined,
      on: (channel: string, listener: (...args: unknown[]) => void): (() => void) => {
        if ((channel as AgentBoardChannel) === AgentBoardChannel.Changed) {
          changed = listener;
        }
        return (): void => undefined;
      },
    };
    (window as unknown as { bridge: Bridge }).bridge = bridge;
    TestBed.configureTestingModule({});
  });

  afterEach(() => {
    (window as unknown as { bridge: unknown }).bridge = saved;
  });

  it('entries_readABoardOnce_thenFollowItsChanges', async () => {
    const boards: AgentBoards = TestBed.inject(AgentBoards);

    expect(boards.entries('k')).toEqual([]);
    boards.entries('k');
    await Promise.resolve();
    await Promise.resolve();
    expect(boards.entries('k').map((entry): string => entry.stage)).toEqual(['testing']);
    expect(reads).toEqual([`${AgentBoardChannel.Read} k`]);

    changed?.({ key: 'k', entries: [] });
    expect(boards.entries('k')).toEqual([]);
  });

  it('changes_toAnotherBoard_leaveThisOneAlone', async () => {
    const boards: AgentBoards = TestBed.inject(AgentBoards);
    boards.entries('k');
    await Promise.resolve();
    await Promise.resolve();

    changed?.({ key: 'other', entries: [] });
    changed?.('not a board');

    expect(boards.entries('k')).toHaveLength(1);
  });

  it('aBoardWithNothingSaid_isTheSameEmptyListEveryTime', () => {
    const boards: AgentBoards = TestBed.inject(AgentBoards);

    expect(boards.entries('none')).toBe(boards.entries('none'));
  });

  it('aReadAnsweredAfterANewerChange_doesNotOverwriteIt', async () => {
    const boards: AgentBoards = TestBed.inject(AgentBoards);
    boards.entries('k');
    changed?.({ key: 'k', entries: [] });

    await Promise.resolve();
    await Promise.resolve();

    expect(boards.entries('k')).toEqual([]);
  });
});
