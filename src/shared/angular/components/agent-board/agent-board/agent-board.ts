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
import { Chip } from '@shared/angular/components/chip/chip';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import { Icon } from '@shared/angular/icons/icon';
import {
  Board,
  BOARD_STAGE_TITLES,
  BoardCard,
  BoardColumn,
  BoardStage,
} from '@shared/angular/services/agent-board/agent-board';
import { BoardStandup, buildStandup } from '@shared/angular/services/agent-board/standup';
import { AgentBoardCard } from '../agent-board-card/agent-board-card';

/**
 * A column as it is drawn: its name and the cards it shows.
 */
interface DrawnColumn {
  /**
   * Gets the column's name.
   */
  readonly title: string;

  /**
   * Gets the cards it shows, in order.
   */
  readonly cards: readonly BoardCard[];
}

/**
 * The full agent work board (#1680): a column for each of a team's columns, holding the cards of the
 * stages it groups, beneath a toolbar saying where the board is kept, how many agents are at work, and
 * how many cards wait on the user — which narrows the board to them. Its Standup button (#1693) shows,
 * in place of the columns, what moved since yesterday, what is being worked today, and what is blocked.
 */
@Component({
  selector: 'app-agent-board',
  imports: [AgentBoardCard, Button, Chip, PanelToolbar],
  templateUrl: './agent-board.html',
  styleUrl: './agent-board.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentBoard {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the board.
   */
  public readonly board: InputSignal<Board> = input.required<Board>();

  /**
   * Gets the clock the standup's "yesterday" is counted back from; a test fixes it.
   */
  public readonly clock: InputSignal<() => number> = input<() => number>(Date.now);

  /**
   * Gets the name each stage is shown by, exposed for the template.
   */
  protected readonly stageTitles: Readonly<Record<BoardStage, string>> = BOARD_STAGE_TITLES;

  /**
   * Holds whether the board shows its standup summary in place of its columns.
   */
  protected readonly standupShown: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the standup summary, read as the board now stands.
   */
  protected readonly standup: Signal<BoardStandup> = computed((): BoardStandup =>
    buildStandup(this.board(), this.clock()()),
  );

  /**
   * Holds whether the board shows only the cards waiting on the user.
   */
  protected readonly needsYouOnly: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets how many cards wait on the user.
   */
  protected readonly needsYouCount: Signal<number> = computed(
    (): number =>
      this.board().cards.filter((card: BoardCard): boolean => card.needsYou !== undefined).length,
  );

  /**
   * Gets how many agents are working a card now.
   */
  protected readonly working: Signal<number> = computed(
    (): number =>
      this.board().cards.filter((card: BoardCard): boolean => card.worker?.running === true).length,
  );

  /**
   * Gets the columns as they are drawn.
   */
  protected readonly columns: Signal<readonly DrawnColumn[]> = computed(
    (): readonly DrawnColumn[] =>
      this.board().columns.map((column: BoardColumn): DrawnColumn => ({
        title: column.title,
        cards: this.board().cards.filter(
          (card: BoardCard): boolean =>
            column.stages.includes(card.stage) &&
            (!this.needsYouOnly() || card.needsYou !== undefined),
        ),
      })),
  );

  /**
   * Reads the issues a card waits on.
   * @param card The card.
   * @returns Returns them as they are read: `#4, #7`.
   */
  protected blockersOf(card: BoardCard): string {
    return (card.blockedBy ?? []).map((issue: number): string => `#${issue}`).join(', ');
  }

  /**
   * Shows the standup summary, or the columns again.
   */
  protected toggleStandup(): void {
    this.standupShown.update((shown: boolean): boolean => !shown);
  }

  /**
   * Shows only the cards waiting on the user, or every card again.
   */
  protected toggleNeedsYou(): void {
    this.needsYouOnly.update((only: boolean): boolean => !only);
  }
}
