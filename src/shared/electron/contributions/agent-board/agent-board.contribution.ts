import { BrowserWindow } from 'electron';
import { AgentBoardChannel, type AgentBoardSnapshot } from '@shared/api/agent-board-channels';
import { agentBoards } from '../../agent-board/agent-boards';
import type { AgentBoardStore } from '../../agent-board/agent-board-store';
import {
  type BoardHostRequest,
  repositoryOfBoardKey,
  settleBoard,
} from '../../agent-board/settle-board';
import type { ContributionContext, MainContribution } from '../main-contribution';

/**
 * How long, in milliseconds, after a board was settled against its host before a window reading it
 * settles it again (#1773): the board is read on every window that shows it, and the host need not be
 * asked each time.
 */
const SETTLE_INTERVAL_MS: number = 5 * 60_000;

/**
 * Serves the agent work boards to the windows (#1683): a window reads a repository's board, and every
 * window is told when one changes, so a card an agent moves moves wherever the board is shown — a
 * workspace's Board panel, or an agent's Board tab in any window's Mission Control.
 *
 * A board read is also when the work on it its host says has finished is settled (#1773), so a card
 * whose issue closed, or whose pull request merged, leaves the work in hand without any agent reading
 * the board — including cards stored before Studio settled them.
 */
export class AgentBoardContribution implements MainContribution {
  /**
   * Gets the contribution's identifier.
   */
  public readonly id: string = 'agent-board';

  /**
   * Holds the function that stops listening to the store, once activated.
   */
  private stop: (() => void) | null = null;

  /**
   * Holds how reads reach a repository's host, or null until Studio's hosting is ready.
   */
  private hosting: BoardHostRequest | null = null;

  /**
   * Holds when each board was last settled, by key.
   */
  private readonly settled: Map<string, number> = new Map<string, number>();

  /**
   * Initialises a new instance of the {@link AgentBoardContribution} class.
   * @param boards Gets the store of boards.
   * @param now Reads the time, in milliseconds since the epoch.
   */
  public constructor(
    private readonly boards: () => AgentBoardStore = agentBoards,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Gives the boards a way to read their repositories' hosts, on the user's behalf.
   * @param request Sends a read to the plugin serving a repository's host, or null for none.
   */
  public setHosting(request: BoardHostRequest | null): void {
    this.hosting = request;
  }

  /**
   * Answers reads, and tells every window of each change.
   * @param context The contribution context.
   */
  public activate(context: ContributionContext): void {
    const store: AgentBoardStore = this.boards();
    context.handle(
      AgentBoardChannel.Read,
      (_event: unknown, key: unknown): Promise<AgentBoardSnapshot> | null => {
        if (typeof key !== 'string' || key.length === 0) {
          return null;
        }
        this.settle(store, key);
        return store.read(key);
      },
    );
    this.stop = store.onChange((snapshot: AgentBoardSnapshot): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(AgentBoardChannel.Changed, snapshot);
        }
      }
    });
  }

  /**
   * Settles a board against its host in the background, at most once every
   * {@link SETTLE_INTERVAL_MS}; what it finishes reaches the windows as any change does.
   * @param store The store of boards.
   * @param key The board's key.
   */
  private settle(store: AgentBoardStore, key: string): void {
    const request: BoardHostRequest | null = this.hosting;
    const repository: ReturnType<typeof repositoryOfBoardKey> = repositoryOfBoardKey(key);
    const last: number | undefined = this.settled.get(key);
    const now: number = this.now();
    if (
      request === null ||
      repository === null ||
      (last !== undefined && now - last < SETTLE_INTERVAL_MS)
    ) {
      return;
    }
    this.settled.set(key, now);
    void settleBoard(request, repository, store, key);
  }

  /**
   * Stops telling the windows.
   */
  public dispose(): void {
    this.stop?.();
    this.stop = null;
  }
}

/**
 * The singleton agent board contribution appended to the `mainContributions` manifest.
 */
export const agentBoardContribution: AgentBoardContribution = new AgentBoardContribution();
