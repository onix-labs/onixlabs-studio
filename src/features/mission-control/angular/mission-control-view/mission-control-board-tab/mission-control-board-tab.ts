import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  InputSignal,
  OnInit,
  Signal,
} from '@angular/core';
import { AgentBoardList } from '@shared/angular/components/agent-board/agent-board-list/agent-board-list';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';

/**
 * An agent's Board tab in Mission Control (#1684): its repository's board as one list, kept current for
 * as long as the tab shows it.
 */
@Component({
  selector: 'app-mission-control-board-tab',
  imports: [AgentBoardList],
  templateUrl: './mission-control-board-tab.html',
  styleUrl: './mission-control-board-tab.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MissionControlBoardTab implements OnInit {
  /**
   * Holds the hook that runs when the tab goes.
   */
  private readonly destroyRef: DestroyRef = inject(DestroyRef);

  /**
   * Gets the agent whose repository's board the tab shows.
   */
  public readonly host: InputSignal<AgentHost> = input.required<AgentHost>();

  /**
   * Gets the board, or null while there is none.
   */
  protected readonly board: Signal<Board | null> = computed(
    (): Board | null => this.host().board?.() ?? null,
  );

  /**
   * Keeps the board current while the tab shows it.
   */
  public ngOnInit(): void {
    const detach: (() => void) | undefined = this.host().attachBoard?.();
    if (detach !== undefined) {
      this.destroyRef.onDestroy(detach);
    }
  }
}
