import { BrowserWindow } from 'electron';
import { AgentBoardChannel, type AgentBoardSnapshot } from '@shared/api/agent-board-channels';
import { agentBoards } from '../../agent-board/agent-boards';
import type { AgentBoardStore } from '../../agent-board/agent-board-store';
import type { ContributionContext, MainContribution } from '../main-contribution';

/**
 * Serves the agent work boards to the windows (#1683): a window reads a repository's board, and every
 * window is told when one changes, so a card an agent moves moves wherever the board is shown — a
 * workspace's Board panel, or an agent's Board tab in any window's Mission Control.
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
   * Initialises a new instance of the {@link AgentBoardContribution} class.
   * @param boards Gets the store of boards.
   */
  public constructor(private readonly boards: () => AgentBoardStore = agentBoards) {}

  /**
   * Answers reads, and tells every window of each change.
   * @param context The contribution context.
   */
  public activate(context: ContributionContext): void {
    const store: AgentBoardStore = this.boards();
    context.handle(
      AgentBoardChannel.Read,
      (_event: unknown, key: unknown): Promise<AgentBoardSnapshot> | null =>
        typeof key === 'string' && key.length > 0 ? store.read(key) : null,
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
export const agentBoardContribution: MainContribution = new AgentBoardContribution();
