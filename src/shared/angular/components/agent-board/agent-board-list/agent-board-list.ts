import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import { Icon } from '@shared/angular/icons/icon';
import {
  Board,
  BOARD_STAGE_TITLES,
  BoardCard,
  BoardStage,
} from '@shared/angular/services/agent-board/agent-board';
import { AgentBoardCard } from '../agent-board-card/agent-board-card';

/**
 * The order of the stages, the work furthest along last.
 */
const STAGE_ORDER: readonly BoardStage[] = Object.keys(BOARD_STAGE_TITLES) as BoardStage[];

/**
 * The agent work board condensed to one column (#1684), for the Board tab beside an agent in Mission
 * Control: the full board's cards, each naming its stage, there being no columns to. The cards waiting on
 * the user come first unless the user sorts by stage alone, the cards waiting on other issues (#1693)
 * come after the ones ready to work, and the finished ones can be left out.
 */
@Component({
  selector: 'app-agent-board-list',
  imports: [AgentBoardCard, Button, PanelToolbar],
  templateUrl: './agent-board-list.html',
  styleUrl: './agent-board-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentBoardList {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the board.
   */
  public readonly board: InputSignal<Board> = input.required<Board>();

  /**
   * Holds whether the cards waiting on the user come first.
   */
  protected readonly needsYouFirst: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Holds whether merged and closed cards are shown.
   */
  protected readonly showDone: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the rows, in order: the cards waiting on the user first while {@link needsYouFirst} is on, then
   * the ones ready to work before the ones waiting on other issues, and each by stage, the work furthest
   * along last.
   */
  protected readonly rows: Signal<readonly BoardCard[]> = computed((): readonly BoardCard[] =>
    this.board()
      .cards.filter(
        (card: BoardCard): boolean =>
          this.showDone() || (card.stage !== 'merged' && card.stage !== 'closed'),
      )
      .sort((left: BoardCard, right: BoardCard): number => {
        if (this.needsYouFirst()) {
          const waiting: number =
            Number(right.needsYou !== undefined) - Number(left.needsYou !== undefined);
          if (waiting !== 0) {
            return waiting;
          }
        }
        const blocked: number =
          Number(left.blockedBy !== undefined) - Number(right.blockedBy !== undefined);
        if (blocked !== 0) {
          return blocked;
        }
        return STAGE_ORDER.indexOf(left.stage) - STAGE_ORDER.indexOf(right.stage);
      }),
  );

  /**
   * Gets how many cards wait on the user.
   */
  protected readonly needsYouCount: Signal<number> = computed(
    (): number =>
      this.board().cards.filter((card: BoardCard): boolean => card.needsYou !== undefined).length,
  );

  /**
   * Puts the cards waiting on the user first, or sorts by stage alone.
   */
  protected toggleNeedsYouFirst(): void {
    this.needsYouFirst.update((first: boolean): boolean => !first);
  }

  /**
   * Shows the merged and closed cards, or leaves them out.
   */
  protected toggleDone(): void {
    this.showDone.update((shown: boolean): boolean => !shown);
  }
}
