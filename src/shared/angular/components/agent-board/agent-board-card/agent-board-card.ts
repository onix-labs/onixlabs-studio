import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  signal,
  Signal,
  WritableSignal,
} from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Chip, ChipTone } from '@shared/angular/components/chip/chip';
import { Button } from '@shared/angular/components/forms/button/button';
import { PulseDot } from '@shared/angular/components/pulse-dot/pulse-dot';
import { Icon } from '@shared/angular/icons/icon';
import {
  BOARD_STAGE_TITLES,
  BOARD_STAGE_TONES,
  BoardCard,
  BoardChecks,
  BoardParts,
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
 *
 * A part card (#1756) leads with the part's name, its issue a small tag beside it that counts the
 * issue's parts done (`#1683 · 5/31`); choosing the tag asks for the board to show only that issue's
 * cards.
 */
@Component({
  selector: 'app-agent-board-card',
  imports: [AppIcon, Button, Chip, PulseDot],
  templateUrl: './agent-board-card.html',
  styleUrl: './agent-board-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'article',
    '[attr.aria-label]': 'accessibleName()',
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
   * Emits the issue whose cards alone the board should show, when a part card's issue tag is chosen.
   */
  public readonly issueChosen: OutputEmitterRef<number> = output<number>();

  /**
   * Gets the name the card is read out by: its issue and title, or a part's name and its issue.
   */
  protected readonly accessibleName: Signal<string> = computed((): string => {
    const card: BoardCard = this.card();
    return card.part === undefined
      ? `#${card.issue} ${card.title}`
      : $localize`:A part card's name for a screen reader; the part's name, then the issue it is part of:${card.part}:part:, part of #${card.issue}:issue:`;
  });

  /**
   * Gets the words on a part card's issue tag: the issue, and how many of its parts are done, such as
   * `#1683 · 5/31`; empty on the issue's own card.
   */
  protected readonly issueTag: Signal<string> = computed((): string => {
    const card: BoardCard = this.card();
    const parts: BoardParts | undefined = card.parts;
    return parts === undefined ? '' : `#${card.issue} · ${parts.done}/${parts.total}`;
  });

  /**
   * Gets the tooltip of a part card's issue tag, saying what choosing it does.
   */
  protected readonly issueTagTooltip: Signal<string> = computed((): string => {
    const card: BoardCard = this.card();
    const parts: BoardParts = card.parts ?? { done: 0, total: 0 };
    return $localize`:Tooltip of a part card's issue tag, which shows only that issue's cards; then how many of its parts are done:Show only the parts of #${card.issue}:issue: (${parts.done}:done: of ${parts.total}:total: done)`;
  });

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
      case 'done':
        return 'Done';
      case 'open':
        return 'Not started';
      default:
        return 'Nobody on it';
    }
  });

  /**
   * Asks for the board to show only the cards of this card's issue.
   */
  protected chooseIssue(): void {
    this.issueChosen.emit(this.card().issue);
  }

  /**
   * Shows everything, or the summary again.
   */
  protected toggle(): void {
    this.expanded.update((expanded: boolean): boolean => !expanded);
  }
}
