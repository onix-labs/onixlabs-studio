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
   * Gets whether Mission Control is the tab in front. Every view stays mounted while hidden, so the tab
   * being alive is not enough to mean anyone is looking at it.
   */
  public readonly active: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the board, or null while there is none.
   */
  protected readonly board: Signal<Board | null> = computed(
    (): Board | null => this.host().board?.() ?? null,
  );

  /**
   * Keeps the board current while the tab shows it: while it is mounted, which a lane does only for its
   * tab in front, and Mission Control is in front.
   */
  public ngOnInit(): void {
    const detach: (() => void) | undefined = this.host().attachBoard?.(this.active);
    if (detach !== undefined) {
      this.destroyRef.onDestroy(detach);
    }
  }
}
