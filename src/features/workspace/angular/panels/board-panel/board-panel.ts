import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { AgentBoard } from '@shared/angular/components/agent-board/agent-board/agent-board';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { WorkspaceBoard } from '../../workspace-board/workspace-board';

/**
 * The workspace's Board panel (#1680): the agent work board of the repository the workspace is in — its
 * open issues, and what the agents working them have reported — or why there is none.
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
   * Keeps the board current for as long as the panel shows it.
   */
  public constructor() {
    const workspaceBoard: WorkspaceBoard = inject(WorkspaceBoard);
    this.board = workspaceBoard.board;
    inject(DestroyRef).onDestroy(workspaceBoard.attach());
  }
}
