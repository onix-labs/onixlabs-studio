import { ChangeDetectionStrategy, Component, input, InputSignal } from '@angular/core';
import { AgentBoard } from '@shared/angular/components/agent-board/agent-board/agent-board';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';

/**
 * The workspace's Board panel (#1680): the agent work board of the repository the workspace is in. For
 * now it shows made-up work, so the board's design can be judged before anything fills it.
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
   * Gets the board shown.
   */
  protected readonly board: Board = SAMPLE_BOARD;
}
