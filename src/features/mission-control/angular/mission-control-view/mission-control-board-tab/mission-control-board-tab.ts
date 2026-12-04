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
  signal,
  WritableSignal,
} from '@angular/core';
import { AgentBoardList } from '@shared/angular/components/agent-board/agent-board-list/agent-board-list';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import {
  BoardListView,
  DEFAULT_BOARD_LIST_VIEW,
} from '@shared/angular/services/agent-board/board-list-view';
import { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { MissionControlBoards } from '@features/mission-control/angular/mission-control/mission-control-boards';

/**
 * An agent's Board tab in Mission Control (#1684): its repository's board as one list, kept current for
 * as long as the tab shows it, and sorted and filtered as it was last left for that agent's workspace.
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
   * Holds what is remembered of each agent's board.
   */
  private readonly boards: MissionControlBoards = inject(MissionControlBoards);

  /**
   * Holds the view while the agent has nothing to remember it by, so the list still sorts and filters.
   */
  private readonly unkept: WritableSignal<BoardListView> =
    signal<BoardListView>(DEFAULT_BOARD_LIST_VIEW);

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
   * Gets the key the agent's board choices are remembered under, or null while it has nothing to be
   * remembered by.
   */
  private readonly key: Signal<string | null> = computed((): string | null =>
    this.boards.keyOf(this.host()),
  );

  /**
   * Gets how the list is sorted and filtered.
   */
  protected readonly view: Signal<BoardListView> = computed((): BoardListView => {
    const key: string | null = this.key();
    return key === null ? this.unkept() : this.boards.viewOf(key);
  });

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

  /**
   * Keeps how the list is now sorted and filtered.
   * @param view The view.
   */
  protected setView(view: BoardListView): void {
    const key: string | null = this.key();
    if (key === null) {
      this.unkept.set(view);
    } else {
      this.boards.setView(key, view);
    }
  }
}
