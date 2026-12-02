import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Chip, ChipTone } from '@shared/angular/components/chip/chip';
import { PulseDot } from '@shared/angular/components/pulse-dot/pulse-dot';
import { Icon } from '@shared/angular/icons/icon';
import { BoardCard, BoardChecks } from '@shared/angular/services/agent-board/agent-board';

/**
 * The tone each state of a pull request's checks is shown in.
 */
const CHECK_TONES: Readonly<Record<BoardChecks, ChipTone>> = {
  pending: 'warning',
  passing: 'success',
  failing: 'danger',
};

/**
 * The words each state of a pull request's checks is read out as.
 */
const CHECK_LABELS: Readonly<Record<BoardChecks, string>> = {
  pending: 'checks running',
  passing: 'checks passed',
  failing: 'checks failed',
};

/**
 * One card on an agent work board's columns (#1680): the issue, what it waits on the user for, who is
 * working it and what they last said, and where the work is — its branch and pull request.
 */
@Component({
  selector: 'app-agent-board-card',
  imports: [AppIcon, Chip, PulseDot],
  templateUrl: './agent-board-card.html',
  styleUrl: './agent-board-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'article',
    '[attr.aria-label]': "'#' + card().issue + ' ' + card().title",
    '[class.board-card--needs-you]': 'card().needsYou !== undefined',
  },
})
export class AgentBoardCard {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the card.
   */
  public readonly card: InputSignal<BoardCard> = input.required<BoardCard>();

  /**
   * Gets the tone the pull request's checks are shown in.
   */
  protected readonly checksTone: Signal<ChipTone> = computed((): ChipTone => {
    const checks: BoardChecks | undefined = this.card().pullRequest?.checks;
    return checks === undefined ? 'neutral' : CHECK_TONES[checks];
  });

  /**
   * Gets the words the pull request's checks are read out as.
   */
  protected readonly checksLabel: Signal<string> = computed((): string => {
    const checks: BoardChecks | undefined = this.card().pullRequest?.checks;
    return checks === undefined ? '' : CHECK_LABELS[checks];
  });
}
