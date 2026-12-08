import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardCard, DEFAULT_BOARD_COLUMNS } from '@shared/angular/services/agent-board/agent-board';
import {
  BoardListView,
  DEFAULT_BOARD_LIST_VIEW,
} from '@shared/angular/services/agent-board/board-list-view';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { AgentBoardList } from './agent-board-list';

/**
 * Builds a card.
 * @param issue Its issue.
 * @param more The rest.
 * @returns Returns the card.
 */
function card(issue: number, more: Partial<BoardCard> = {}): BoardCard {
  return { issue, title: `Issue ${issue}`, labels: [], stage: 'open', updated: '', ...more };
}

describe('AgentBoardList', () => {
  let fixture: ComponentFixture<AgentBoardList>;

  /**
   * Gets the list's element.
   * @returns Returns the element.
   */
  function element(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  /**
   * Reads the rows' issue numbers, in order.
   * @returns Returns the numbers.
   */
  function rows(): readonly string[] {
    return [...element().querySelectorAll('.board-card__number')].map(
      (number: Element): string => number.textContent ?? '',
    );
  }

  /**
   * Finds a toolbar button by its label or accessible name.
   * @param name The label or accessible name.
   * @returns Returns the button.
   */
  function button(name: string): HTMLButtonElement {
    const found: HTMLButtonElement | undefined = [
      ...element().querySelectorAll<HTMLButtonElement>('app-button button'),
    ].find(
      (each: HTMLButtonElement): boolean =>
        each.getAttribute('aria-label') === name ||
        (each.textContent ?? '').trim().startsWith(name),
    );
    if (found === undefined) {
      throw new Error(`No button named ${name}`);
    }
    return found;
  }

  /**
   * Presses a toolbar button.
   * @param name The button's label or accessible name.
   */
  function press(name: string): void {
    button(name).click();
    fixture.detectChanges();
  }

  /**
   * Picks an option in one of the toolbar's dropdowns.
   * @param name The dropdown's accessible name.
   * @param value The option's value.
   */
  function pick(name: string, value: string): void {
    const select: HTMLSelectElement = element().querySelector<HTMLSelectElement>(
      `select[aria-label="${name}"]`,
    )!;
    select.value = value;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  /**
   * Types into the text filter.
   * @param text The text.
   */
  function type(text: string): void {
    const field: HTMLInputElement = element().querySelector<HTMLInputElement>(
      'input[aria-label="Filter by number, title or part"]',
    )!;
    field.value = text;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  /**
   * Shows the list with a view.
   * @param more What differs from the default view.
   */
  function show(more: Partial<BoardListView>): void {
    fixture.componentRef.setInput('view', { ...DEFAULT_BOARD_LIST_VIEW, ...more });
    fixture.detectChanges();
  }

  /**
   * Reads the "N of M" summary, or null while the list is not filtered.
   * @returns Returns the summary.
   */
  function count(): string | null {
    return element().querySelector('.board-list__count')?.textContent?.trim() ?? null;
  }

  beforeEach(() => {
    fixture = TestBed.createComponent(AgentBoardList);
    fixture.componentRef.setInput('board', SAMPLE_BOARD);
    fixture.detectChanges();
  });

  it('rows_putTheCardsWaitingOnTheUserFirst_thenByStage_leavingOutFinishedWork', () => {
    expect(rows()).toEqual([
      '#1697',
      '#1692',
      '#1702',
      '#1704',
      '#1707',
      '#1695',
      '#1698',
      '#1691',
      '#1689',
    ]);
    expect(count()).toBeNull();
  });

  it('rows_byStageAlone_whenNeedsYouFirstIsOff', () => {
    press('Needs you first');

    expect(rows().slice(0, 5)).toEqual(['#1702', '#1704', '#1707', '#1695', '#1697']);
  });

  it('rows_includeFinishedWork_whenDoneIsOn', () => {
    press('Done');

    expect(rows().slice(-2)).toEqual(['#1688', '#1674']);
  });

  it('rows_sortByTheKeyPicked_withNeedsYouStillFirst', () => {
    pick('Sort by', 'issue');

    expect(rows()).toEqual([
      '#1692',
      '#1697',
      '#1689',
      '#1691',
      '#1695',
      '#1698',
      '#1702',
      '#1704',
      '#1707',
    ]);
  });

  it('cards_nameTheirStage_thereBeingNoColumnsTo', () => {
    const stages: readonly string[] = [...element().querySelectorAll('.board-card__stage')].map(
      (stage: Element): string => stage.textContent?.trim() ?? '',
    );

    expect(stages.slice(0, 3)).toEqual(['In Progress', 'Pull Request', 'Open']);
  });

  it('rows_putTheCardsWaitingOnOtherIssues_afterTheReadyOnes_butNeedsYouStillFirst', () => {
    fixture.componentRef.setInput('board', {
      repository: 'onix-labs/studio',
      columns: DEFAULT_BOARD_COLUMNS,
      cards: [
        card(1, { blockedBy: [2] }),
        card(2, { stage: 'testing' }),
        card(3),
        card(4, { blockedBy: [3], needsYou: 'Approve it.' }),
      ],
    });
    fixture.detectChanges();

    expect(rows()).toEqual(['#4', '#3', '#2', '#1']);
  });

  it('rows_byStageAlone_whenNeedsYouFirstIsOff_evenForBlockedCards', () => {
    fixture.componentRef.setInput('board', {
      repository: 'onix-labs/studio',
      columns: DEFAULT_BOARD_COLUMNS,
      cards: [
        card(1, { stage: 'testing' }),
        card(2, { blockedBy: [3] }),
        card(3, { stage: 'in-progress', needsYou: 'Approve it.' }),
      ],
    });
    press('Needs you first');

    expect(rows()).toEqual(['#2', '#3', '#1']);
  });

  it('theTextFilter_narrowsTheRows_andSaysHowManyAreLeftOfHowMany', () => {
    type('#170');

    expect(rows()).toEqual(['#1702', '#1704', '#1707']);
    expect(count()).toBe('3 of 9');
  });

  it('theNeedsYouFilter_showsOnlyTheCardsWaitingOnTheUser', () => {
    press('Only waiting on you (2)');

    expect(rows()).toEqual(['#1697', '#1692']);
    expect(count()).toBe('2 of 9');
  });

  it('theWorkerFilter_offersEachWorker_andShowsTheirCards_orNobodysCards', () => {
    const offered: readonly string[] = [
      ...element().querySelectorAll<HTMLOptionElement>('select[aria-label="Worker"] option'),
    ].map((option: HTMLOptionElement): string => option.textContent?.trim() ?? '');

    expect(offered).toEqual([
      'Any worker',
      'Agent 1',
      'Agent 2',
      'Agent 3',
      'Agent 4',
      'Lead agent',
      'Reviewer',
      'No worker',
    ]);

    pick('Worker', 'worker:Agent 2');
    expect(rows()).toEqual(['#1695']);

    pick('Worker', 'none');
    expect(rows()).toEqual(['#1702', '#1704', '#1707']);

    pick('Worker', 'any');
    expect(count()).toBeNull();
  });

  it('theStageFilter_offersTheFinishedStages_onlyWhileDoneIsOn', () => {
    show({ stages: ['review', 'merged'] });

    expect(rows()).toEqual(['#1689']);

    press('Done');
    expect(rows()).toEqual(['#1689', '#1688']);

    // Hiding finished work again unticks Merged, so it does not come back ticked with it.
    press('Done');
    press('Done');
    expect(fixture.componentInstance.view().stages).toEqual(['review']);
  });

  it('nothingMatching_saysSo_andClearFiltersShowsEveryCardAgain_keepingTheSort', () => {
    show({ sort: 'issue', text: 'no such card', needsYouOnly: true });

    expect(rows()).toEqual([]);
    expect(element().querySelector('.board-list__empty')?.textContent).toContain(
      'No cards match the filters.',
    );
    expect(count()).toBe('0 of 9');
    expect(element().querySelector('[role="list"]')).toBeNull();
    expect(element().querySelector('[role="status"]')?.textContent).toContain('0 of 9');

    press('Clear filters');

    expect(rows()).toHaveLength(9);
    expect(count()).toBeNull();
    expect(fixture.componentInstance.view()).toEqual({ ...DEFAULT_BOARD_LIST_VIEW, sort: 'issue' });
  });

  it('anEmptyBoard_saysThereIsNoWork_ratherThanThatNothingMatches', () => {
    fixture.componentRef.setInput('board', { ...SAMPLE_BOARD, cards: [] });
    fixture.detectChanges();

    expect(element().querySelector('.board-list__empty')?.textContent).toContain('no open issues');
  });

  it('everyChoice_isReportedAsTheView_soTheSurfaceCanKeepIt', () => {
    const reported: BoardListView[] = [];
    fixture.componentInstance.view.subscribe((view: BoardListView): void => {
      reported.push(view);
    });

    pick('Sort by', 'updated');
    type('paste');
    press('Done');

    expect(reported.at(-1)).toEqual({
      ...DEFAULT_BOARD_LIST_VIEW,
      sort: 'updated',
      text: 'paste',
      showDone: true,
    });
  });

  it('anIssueTag_narrowsTheListToThatIssuesCards_asAFilter (#1756)', () => {
    fixture.componentRef.setInput('board', {
      ...SAMPLE_BOARD,
      cards: [
        card(5, { part: 'A', parts: { done: 0, total: 2 } }),
        card(6),
        card(5, { part: 'B', parts: { done: 0, total: 2 } }),
      ],
    });
    fixture.detectChanges();

    element().querySelector<HTMLButtonElement>('.board-card__issue-tag button')?.click();
    fixture.detectChanges();

    expect(
      [...element().querySelectorAll('.board-card__title')].map(
        (title: Element): string => title.textContent ?? '',
      ),
    ).toEqual(['A', 'B']);
    expect(count()).toBe('2 of 3');
    expect(fixture.componentInstance.view().issue).toBe(5);

    press('Only #5');

    expect(fixture.componentInstance.view().issue).toBeNull();
    expect(element().querySelectorAll('app-agent-board-card')).toHaveLength(3);
  });
});
