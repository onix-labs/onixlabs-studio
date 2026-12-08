import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  InputSignal,
  model,
  ModelSignal,
  Signal,
} from '@angular/core';
import { Button } from '@shared/angular/components/forms/button/button';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import {
  MultiSelect,
  MultiSelectItem,
} from '@shared/angular/components/forms/multi-select/multi-select';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { PanelToolbar } from '@shared/angular/components/panel-toolbar/panel-toolbar';
import { Icon } from '@shared/angular/icons/icon';
import {
  Board,
  BOARD_STAGE_TITLES,
  BoardCard,
  boardCardKey,
  BoardStage,
} from '@shared/angular/services/agent-board/agent-board';
import {
  arrangeBoardList,
  BOARD_SORT_TITLES,
  boardListScope,
  boardListStages,
  BoardListView,
  BoardSort,
  clearBoardListFilters,
  DEFAULT_BOARD_LIST_VIEW,
  isBoardListFiltered,
  pickedBoardStages,
  showBoardListDone,
} from '@shared/angular/services/agent-board/board-list-view';
import { AgentBoardCard } from '../agent-board-card/agent-board-card';

/**
 * The worker filter's value for anyone's cards.
 */
const ANY_WORKER: string = 'any';

/**
 * The worker filter's value for the cards nobody is working.
 */
const NO_WORKER: string = 'none';

/**
 * The prefix of the worker filter's value for one worker's cards, before the worker's name; it keeps a
 * worker named like one of the other values from being mistaken for it.
 */
const WORKER_PREFIX: string = 'worker:';

/**
 * The sorts offered, in the order they are listed.
 */
const SORT_OPTIONS: readonly DropdownOption[] = (Object.keys(BOARD_SORT_TITLES) as BoardSort[]).map(
  (sort: BoardSort): DropdownOption => ({ value: sort, label: BOARD_SORT_TITLES[sort] }),
);

/**
 * The agent work board condensed to one column (#1684), for the Board tab beside an agent in Mission
 * Control: the full board's cards, each naming its stage, there being no columns to. Its toolbar sorts
 * the cards (by stage, number, last update or worker), keeps the ones waiting on the user at the top,
 * and filters them (by stage, Needs You, worker, and text in the number or title); the finished ones can
 * be left out. How it is sorted and filtered is its {@link view}, which the surface showing it can keep.
 * A part card's issue tag (#1756) narrows the list to that issue's cards, as one more filter.
 */
@Component({
  selector: 'app-agent-board-list',
  imports: [AgentBoardCard, Button, Dropdown, MultiSelect, PanelToolbar, TextField],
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
   * Gets the sorts offered, exposed for the template.
   */
  protected readonly sortOptions: readonly DropdownOption[] = SORT_OPTIONS;

  /**
   * Gets the key each card is told apart by, exposed for the template.
   */
  protected readonly cardKey: (card: BoardCard) => string = boardCardKey;

  /**
   * Gets the tooltip of the button showing which issue the list is narrowed to.
   */
  protected readonly issueFilterTooltip: string = $localize`:Tooltip of the agent work board's button that stops showing only one issue's cards:Show every issue's cards again`;

  /**
   * Gets the board.
   */
  public readonly board: InputSignal<Board> = input.required<Board>();

  /**
   * Gets or sets how the list is sorted and filtered.
   */
  public readonly view: ModelSignal<BoardListView> = model<BoardListView>(DEFAULT_BOARD_LIST_VIEW);

  /**
   * Gets the rows, in order: the cards the view shows, sorted as it asks.
   */
  protected readonly rows: Signal<readonly BoardCard[]> = computed((): readonly BoardCard[] =>
    arrangeBoardList(this.board().cards, this.view()),
  );

  /**
   * Gets how many cards the list could show before it is filtered: the M of "N of M".
   */
  protected readonly total: Signal<number> = computed(
    (): number => boardListScope(this.board().cards, this.view()).length,
  );

  /**
   * Gets whether the view filters the list.
   */
  protected readonly filtered: Signal<boolean> = computed((): boolean =>
    isBoardListFiltered(this.view()),
  );

  /**
   * Gets the label of the button showing which issue the list is narrowed to, or empty while it is not.
   */
  protected readonly issueFilterLabel: Signal<string> = computed((): string => {
    const issue: number | null = this.view().issue;
    return issue === null
      ? ''
      : $localize`:Toolbar button on the agent work board while it shows only one issue's cards; pressing it shows every card again:Only #${issue}:issue:`;
  });

  /**
   * Gets how many cards wait on the user.
   */
  protected readonly needsYouCount: Signal<number> = computed(
    (): number =>
      this.board().cards.filter((card: BoardCard): boolean => card.needsYou !== undefined).length,
  );

  /**
   * Gets the stages the stage filter offers: the finished ones only while finished work is shown.
   */
  protected readonly stageOptions: Signal<readonly MultiSelectItem[]> = computed(
    (): readonly MultiSelectItem[] =>
      boardListStages(this.view()).map((stage: BoardStage): MultiSelectItem => ({
        value: stage,
        label: BOARD_STAGE_TITLES[stage],
      })),
  );

  /**
   * Gets the stages ticked in the stage filter.
   */
  protected readonly pickedStages: Signal<readonly string[]> = computed((): readonly string[] =>
    pickedBoardStages(this.view()),
  );

  /**
   * Gets the workers the worker filter offers: anyone, each worker with a card the list could show (and
   * the one picked, should its cards have gone), then nobody.
   */
  protected readonly workerOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => {
      const picked: string | null = this.view().worker;
      const names: ReadonlySet<string> = new Set<string>([
        ...boardListScope(this.board().cards, this.view()).flatMap(
          (card: BoardCard): readonly string[] =>
            card.worker === undefined ? [] : [card.worker.name],
        ),
        ...(picked === null || picked === '' ? [] : [picked]),
      ]);
      return [
        { value: ANY_WORKER, label: 'Any worker' },
        ...[...names]
          .sort((left: string, right: string): number => left.localeCompare(right))
          .map((name: string): DropdownOption => ({ value: WORKER_PREFIX + name, label: name })),
        { value: NO_WORKER, label: 'No worker' },
      ];
    },
  );

  /**
   * Gets the worker filter's value, as the dropdown names it.
   */
  protected readonly workerValue: Signal<string> = computed((): string => {
    const worker: string | null = this.view().worker;
    if (worker === null) {
      return ANY_WORKER;
    }
    return worker === '' ? NO_WORKER : WORKER_PREFIX + worker;
  });

  /**
   * Sorts the cards by another key.
   * @param sort The sort, as the dropdown names it.
   */
  protected setSort(sort: string): void {
    this.change({ sort: sort as BoardSort });
  }

  /**
   * Keeps the cards waiting on the user at the top and the blocked ones at the bottom, or sorts every
   * card alike.
   */
  protected toggleNeedsYouFirst(): void {
    this.change({ needsYouFirst: !this.view().needsYouFirst });
  }

  /**
   * Shows the done, merged and closed cards, or leaves them out.
   */
  protected toggleDone(): void {
    this.view.set(showBoardListDone(this.view(), !this.view().showDone));
  }

  /**
   * Shows only the stages ticked.
   * @param stages The stages, as the stage filter names them.
   */
  protected setStages(stages: readonly string[]): void {
    this.change({ stages: stages as readonly BoardStage[] });
  }

  /**
   * Shows only the cards waiting on the user, or every card again.
   */
  protected toggleNeedsYouOnly(): void {
    this.change({ needsYouOnly: !this.view().needsYouOnly });
  }

  /**
   * Shows only one worker's cards, the cards nobody is working, or anyone's.
   * @param value The worker, as the dropdown names it.
   */
  protected setWorker(value: string): void {
    if (value === ANY_WORKER) {
      this.change({ worker: null });
    } else if (value === NO_WORKER) {
      this.change({ worker: '' });
    } else {
      this.change({ worker: value.slice(WORKER_PREFIX.length) });
    }
  }

  /**
   * Shows only the cards whose number or title holds some text.
   * @param text The text.
   */
  protected setText(text: string): void {
    this.change({ text });
  }

  /**
   * Shows only one issue's cards — its own and its parts' (#1756) — or every issue's again when the list
   * already shows only that one's.
   * @param issue The issue.
   */
  protected showIssue(issue: number): void {
    this.change({ issue: this.view().issue === issue ? null : issue });
  }

  /**
   * Shows every issue's cards again.
   */
  protected clearIssue(): void {
    this.change({ issue: null });
  }

  /**
   * Shows every card again, keeping the sort.
   */
  protected clearFilters(): void {
    this.view.set(clearBoardListFilters(this.view()));
  }

  /**
   * Changes part of the view.
   * @param change The choices that change.
   */
  private change(change: Partial<BoardListView>): void {
    this.view.set({ ...this.view(), ...change });
  }
}
