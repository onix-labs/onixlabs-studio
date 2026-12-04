import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import {
  AgentBoard,
  BoardCardChoice,
} from '@shared/angular/components/agent-board/agent-board/agent-board';
import { MenuItem } from '@shared/angular/components/menu/menu';
import { Icon } from '@shared/angular/icons/icon';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentHost, AgentHosts } from '@shared/angular/services/agent-hosts/agent-hosts';
import { Board, BoardCard } from '@shared/angular/services/agent-board/agent-board';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { Log } from '@shared/angular/services/log/log';
import {
  REPOSITORY_WORKTREES,
  RepositoryWorktree,
  RepositoryWorktrees,
} from '@shared/angular/services/repository-worktrees/repository-worktrees';
import { STUDIO_DIR } from '@shared/api/studio';
import { Shell } from '@shared/angular/services/shell/shell';
import { SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { WorkspaceBoard } from '../../workspace-board/workspace-board';

/**
 * Identifies the Open Issue command on a card's menu.
 */
const ACTION_OPEN_ISSUE: string = 'board.openIssue';

/**
 * Identifies the Open Pull Request command on a card's menu.
 */
const ACTION_OPEN_PULL_REQUEST: string = 'board.openPullRequest';

/**
 * Identifies the Open Worktree command on a card's menu.
 */
const ACTION_OPEN_WORKTREE: string = 'board.openWorktree';

/**
 * Identifies the Open Conversation command on a card's menu.
 */
const ACTION_OPEN_CONVERSATION: string = 'board.openConversation';

/**
 * The identifier of the workspace's own Agent panel.
 */
const AGENT_PANEL: string = 'agent';

/**
 * The workspace's Board panel (#1680): the agent work board of the repository the workspace is in — its
 * open issues, and what the agents working them have reported — or why there is none. Each card's menu
 * opens what the card is about: its issue and its pull request on the host, its worktree as a workspace
 * of its own, and the conversation its worker reported from, while that conversation is open in this
 * window. Only what exists is offered: a sub-agent has no conversation of its own to show yet (#1678),
 * so a card offers only the conversation the board tools were actually called in.
 */
@Component({
  selector: 'app-board-panel',
  imports: [AgentBoard],
  templateUrl: './board-panel.html',
  styleUrl: './board-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BoardPanel {
  /**
   * Gets the dock panel descriptor this body renders. Supplied by the dock outlet, which sets it on
   * every projected panel component; unused here because the dock chrome renders the title.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Gets the board shown, or null while the workspace is in no repository on a host.
   */
  protected readonly board: Signal<Board | null>;

  /**
   * Holds the shell seam issues and pull requests are opened in the browser through.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds the repository's worktrees, or null where the view provides none.
   */
  private readonly worktrees: RepositoryWorktrees | null = inject(REPOSITORY_WORKTREES, {
    optional: true,
  });

  /**
   * Holds the workspace's own agent, or null where the view has none.
   */
  private readonly agent: Agent | null = inject(Agent, { optional: true });

  /**
   * Holds every live agent conversation, to find the one a card's worker reported from.
   */
  private readonly hosts: AgentHosts = inject(AgentHosts);

  /**
   * Holds the identifier of the Studio window the panel is shown in.
   */
  private readonly windowId: string = inject(SHELL_WINDOW);

  /**
   * Holds the tabs, to bring another tab's conversation to the front.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the dock's reveal seam, to show the workspace's own Agent panel.
   */
  private readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Builds a card's menu. Bound as a value, since the board calls it.
   */
  protected readonly cardMenu: (card: BoardCard) => readonly MenuItem[] = (
    card: BoardCard,
  ): readonly MenuItem[] => [
    ...(card.url === undefined
      ? []
      : [{ id: ACTION_OPEN_ISSUE, label: 'Open Issue', icon: Icon.OPEN_EXTERNAL }]),
    ...(card.pullRequest?.url === undefined
      ? []
      : [
          { id: ACTION_OPEN_PULL_REQUEST, label: 'Open Pull Request', icon: Icon.GIT_PULL_REQUEST },
        ]),
    ...(this.worktreeOf(card) === undefined
      ? []
      : [{ id: ACTION_OPEN_WORKTREE, label: 'Open Worktree', icon: Icon.WORKTREE }]),
    ...(this.conversationOf(card) === undefined
      ? []
      : [{ id: ACTION_OPEN_CONVERSATION, label: 'Open Conversation', icon: Icon.AGENT }]),
  ];

  /**
   * Keeps the board current for as long as the panel shows it.
   */
  public constructor() {
    const workspaceBoard: WorkspaceBoard = inject(WorkspaceBoard);
    this.board = workspaceBoard.board;
    inject(DestroyRef).onDestroy(workspaceBoard.attach());
  }

  /**
   * Acts on a command chosen from a card's menu.
   * @param choice The command, and its card.
   */
  protected onCardChosen(choice: BoardCardChoice): void {
    const card: BoardCard = choice.card;
    switch (choice.id) {
      case ACTION_OPEN_ISSUE:
        this.openExternal(card.url, `issue #${card.issue}`);
        break;
      case ACTION_OPEN_PULL_REQUEST:
        this.openExternal(card.pullRequest?.url, `pull request #${card.pullRequest?.number}`);
        break;
      case ACTION_OPEN_WORKTREE:
        this.openWorktree(card);
        break;
      case ACTION_OPEN_CONVERSATION:
        this.openConversation(card);
        break;
    }
  }

  /**
   * Opens one of the host's pages in the user's browser. The address comes from the host, so it is
   * opened as content, which Studio checks before opening.
   * @param url The address, or undefined when there is none.
   * @param what What it is, for the log.
   */
  private openExternal(url: string | undefined, what: string): void {
    if (url === undefined) {
      return;
    }
    this.log.info('BoardPanel', `Opening ${what} in the browser`);
    void this.shell.openExternal(url);
  }

  /**
   * Opens a card's worktree as a workspace of its own.
   * @param card The card.
   */
  private openWorktree(card: BoardCard): void {
    const worktree: RepositoryWorktree | undefined = this.worktreeOf(card);
    if (worktree !== undefined) {
      this.worktrees?.open(worktree.id);
    }
  }

  /**
   * Shows the conversation a card's worker reported from: the workspace's own Agent panel, or the tab
   * whose agent it is.
   * @param card The card.
   */
  private openConversation(card: BoardCard): void {
    const conversation: 'own' | AgentHost | undefined = this.conversationOf(card);
    if (conversation === 'own') {
      this.dockReveal.open(AGENT_PANEL);
    } else if (conversation !== undefined && conversation.tabId !== null) {
      this.tabs.activate(conversation.tabId);
    }
  }

  /**
   * Finds a card's worktree: the repository's worktree on the card's branch, other than the one this
   * workspace shows, and still there.
   * @param card The card.
   * @returns Returns the worktree, or undefined when the card has none to open.
   */
  private worktreeOf(card: BoardCard): RepositoryWorktree | undefined {
    if (card.branch === undefined) {
      return undefined;
    }
    const worktrees: readonly RepositoryWorktree[] = this.worktrees?.worktrees() ?? [];
    const main: RepositoryWorktree | undefined = worktrees.find(
      (worktree: RepositoryWorktree): boolean => worktree.main,
    );
    if (main === undefined) {
      return undefined;
    }
    // Only one of Studio's own: a branch name an agent reported must not open a folder elsewhere.
    const studioWorktrees: string = `${normalised(main.path)}/${STUDIO_DIR}/worktrees/`;
    return worktrees.find(
      (worktree: RepositoryWorktree): boolean =>
        worktree.branch === card.branch &&
        !worktree.current &&
        !worktree.missing &&
        normalised(worktree.path).startsWith(studioWorktrees) &&
        !normalised(worktree.path).slice(studioWorktrees.length).includes('..'),
    );
  }

  /**
   * Finds the open conversation a card's worker last reported from: this workspace's own agent, or
   * another tab's in this window. A conversation since closed, or started afresh, is no longer it.
   * @param card The card.
   * @returns Returns `own` for this workspace's agent, the other tab's host, or undefined when the
   * conversation is not open here.
   */
  private conversationOf(card: BoardCard): 'own' | AgentHost | undefined {
    const session: string | undefined = card.conversation;
    if (session === undefined) {
      return undefined;
    }
    if (this.agent?.agentSession() === session) {
      return 'own';
    }
    return this.hosts
      .hosts()
      .find(
        (host: AgentHost): boolean =>
          host.windowId === this.windowId &&
          host.tabId !== null &&
          host.agent.agentSession() === session,
      );
  }
}

/**
 * Writes a path with forward slashes and no trailing one, so paths compare the same on every platform.
 * @param path The path.
 * @returns Returns it, normalised.
 */
function normalised(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}
