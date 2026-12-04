import { CdkContextMenuTrigger } from '@angular/cdk/menu';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Alert } from '@shared/angular/components/alert/alert';
import { Button } from '@shared/angular/components/forms/button/button';
import { Chip } from '@shared/angular/components/chip/chip';
import { Menu, MenuChoice, MenuItem } from '@shared/angular/components/menu/menu';
import { MenuSubject } from '@shared/angular/components/menu/menu-subject';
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
 * Describes a command chosen from a card's menu (#1680).
 */
export interface BoardCardChoice {
  /**
   * Gets the chosen command's identifier.
   */
  readonly id: string;

  /**
   * Gets the card it was chosen on.
   */
  readonly card: BoardCard;
}

/**
 * The full agent work board (#1680): a column for each of a team's columns, holding the cards of the
 * stages it groups, beneath a toolbar saying where the board is kept, how many agents are at work, and
 * how many cards wait on the user — which narrows the board to them. Its Standup button (#1693) shows,
 * in place of the columns, what moved since yesterday, what is being worked today, and what is blocked.
 */
@Component({
  selector: 'app-agent-board',
  imports: [
    AgentBoardCard,
    Alert,
    Button,
    CdkContextMenuTrigger,
    Chip,
    Menu,
    MenuSubject,
    PanelToolbar,
  ],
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
   * Gets what a card's menu offers (#1680), or null for cards with no menu. The surface showing the board
   * knows what can be opened from it — an issue, a pull request, a worktree, a conversation — and acts
   * on the choice, which comes back through {@link cardChosen}.
   */
  public readonly cardMenu: InputSignal<((card: BoardCard) => readonly MenuItem[]) | null> = input<
    ((card: BoardCard) => readonly MenuItem[]) | null
  >(null);

  /**
   * Emits a command chosen from a card's menu, with the card.
   */
  public readonly cardChosen: OutputEmitterRef<BoardCardChoice> = output<BoardCardChoice>();

  /**
   * Builds a card's menu for the menu, from the card it opened on. Bound as a value, so `this` stays
   * this component when the menu calls it.
   */
  protected readonly menuItemsFor: (data: unknown) => readonly MenuItem[] = (
    data: unknown,
  ): readonly MenuItem[] => {
    const build: ((card: BoardCard) => readonly MenuItem[]) | null = this.cardMenu();
    return build === null || data === undefined || data === null ? [] : build(data as BoardCard);
  };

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
   * Gets whether more agents are working than the team allows.
   */
  protected readonly overLimit: Signal<boolean> = computed((): boolean => {
    const limit: number | undefined = this.board().agentLimit;
    return limit !== undefined && this.working() > limit;
  });

  /**
   * Gets the issues of the cards that have a menu — one is offered, and it has something on it —
   * worked out once each time the board or what the menus offer changes, rather than on every check.
   */
  protected readonly withMenu: Signal<ReadonlySet<number>> = computed((): ReadonlySet<number> =>
    this.cardMenu() === null
      ? new Set<number>()
      : new Set<number>(
          this.board()
            .cards.filter((card: BoardCard): boolean => this.menuItemsFor(card).length > 0)
            .map((card: BoardCard): number => card.issue),
        ),
  );

  /**
   * Passes on a command chosen from a card's menu, with the card.
   * @param choice The command, and the card the menu opened on.
   */
  protected onCardChoice(choice: MenuChoice): void {
    if (choice.data !== undefined && choice.data !== null) {
      this.cardChosen.emit({ id: choice.id, card: choice.data as BoardCard });
    }
  }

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
