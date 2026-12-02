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
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Button } from '@shared/angular/components/forms/button/button';
import { Chip, ChipTone } from '@shared/angular/components/chip/chip';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import { PulseDot } from '@shared/angular/components/pulse-dot/pulse-dot';
import { Icon } from '@shared/angular/icons/icon';
import {
  Board,
  BOARD_STAGE_TITLES,
  BOARD_STAGE_TONES,
  BoardCard,
  BoardChecks,
  BoardStage,
} from '@shared/angular/services/agent-board/agent-board';

/**
 * The tone each state of a pull request's checks is shown in.
 */
const CHECK_TONES: Readonly<Record<BoardChecks, ChipTone>> = {
  pending: 'warning',
  passing: 'success',
  failing: 'danger',
};

/**
 * The order of the stages, the work furthest along last.
 */
const STAGE_ORDER: readonly BoardStage[] = Object.keys(BOARD_STAGE_TITLES) as BoardStage[];

/**
 * The agent work board condensed to one list (#1684), for the Board tab beside an agent in Mission
 * Control: a row per card, its stage a field on the row rather than a column. The cards waiting on the
 * user come first unless the user sorts by stage alone, and the finished ones can be left out.
 */
@Component({
  selector: 'app-agent-board-list',
  imports: [AppIcon, Button, Chip, PanelToolbar, PulseDot],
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
   * Gets the name each stage is shown by, exposed for the template.
   */
  protected readonly stageTitles: Readonly<Record<BoardStage, string>> = BOARD_STAGE_TITLES;

  /**
   * Gets the tone each stage is shown in, exposed for the template.
   */
  protected readonly stageTones: Readonly<Record<BoardStage, ChipTone>> = BOARD_STAGE_TONES;

  /**
   * Gets the tone each state of a pull request's checks is shown in, exposed for the template.
   */
  protected readonly checkTones: Readonly<Record<BoardChecks, ChipTone>> = CHECK_TONES;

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
   * Gets the rows, in order: by stage, the work furthest along last, with the cards waiting on the user
   * first while {@link needsYouFirst} is on.
   */
  protected readonly rows: Signal<readonly BoardCard[]> = computed((): readonly BoardCard[] =>
    this.board()
      .cards.filter(
        (card: BoardCard): boolean =>
          this.showDone() || (card.stage !== 'merged' && card.stage !== 'closed'),
      )
      .toSorted((left: BoardCard, right: BoardCard): number => {
        if (this.needsYouFirst()) {
          const waiting: number =
            Number(right.needsYou !== undefined) - Number(left.needsYou !== undefined);
          if (waiting !== 0) {
            return waiting;
          }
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
