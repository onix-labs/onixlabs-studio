import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Chip, ChipTone } from '@shared/angular/components/chip/chip';
import { PulseDot } from '@shared/angular/components/pulse-dot/pulse-dot';
import { Icon } from '@shared/angular/icons/icon';
import {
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
  none: 'neutral',
};

/**
 * The words each state of a pull request's checks is read out as.
 */
const CHECK_LABELS: Readonly<Record<BoardChecks, string>> = {
  pending: 'checks running',
  passing: 'checks passed',
  failing: 'checks failed',
  none: 'no checks',
};

/**
 * One card on an agent work board's columns (#1680). Collapsed, every card is the same height: the issue,
 * and a line saying what is going on — what it waits on the user for, else the issues it waits on, else
 * who is working it and what they last said — with its pull request. A chevron expands it to the rest:
 * the whole title, its labels, the whole note, its branch and its pull request's checks. A card waiting
 * on the user is yellow; one waiting on other issues (#1693) looks inactive.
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
    '[class.board-card--blocked]': 'card().blockedBy !== undefined',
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
   * Gets whether the card names its stage, for a card in a single column rather than in its stage's
   * (#1684).
   */
  public readonly showStage: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the name each stage is shown by, exposed for the template.
   */
  protected readonly stageTitles: Readonly<Record<BoardStage, string>> = BOARD_STAGE_TITLES;

  /**
   * Gets the tone each stage is shown in, exposed for the template.
   */
  protected readonly stageTones: Readonly<Record<BoardStage, ChipTone>> = BOARD_STAGE_TONES;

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

  /**
   * Gets the issues the card waits on, as they are read: `#4, #7`; empty when it waits on none.
   */
  protected readonly blockers: Signal<string> = computed((): string =>
    (this.card().blockedBy ?? []).map((issue: number): string => `#${issue}`).join(', '),
  );

  /**
   * Holds whether the card shows everything rather than its summary.
   */
  protected readonly expanded: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets what a collapsed card nobody is working says instead: that nobody has started it, or where it
   * ended up.
   */
  protected readonly idle: Signal<string> = computed((): string => {
    switch (this.card().stage) {
      case 'merged':
        return 'Merged';
      case 'closed':
        return 'Done';
      case 'open':
        return 'Not started';
      default:
        return 'Nobody on it';
    }
  });

  /**
   * Shows everything, or the summary again.
   */
  protected toggle(): void {
    this.expanded.update((expanded: boolean): boolean => !expanded);
  }
}
