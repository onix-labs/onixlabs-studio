import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardCard, DEFAULT_BOARD_COLUMNS } from '@shared/angular/services/agent-board/agent-board';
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
   * Reads the rows' issue numbers, in order.
   * @returns Returns the numbers.
   */
  function rows(): readonly string[] {
    return [...(fixture.nativeElement as HTMLElement).querySelectorAll('.board-card__number')].map(
      (number: Element): string => number.textContent ?? '',
    );
  }

  /**
   * Presses a toolbar button.
   * @param index The button's place on the toolbar.
   */
  function press(index: number): void {
    const buttons: NodeListOf<HTMLButtonElement> = (
      fixture.nativeElement as HTMLElement
    ).querySelectorAll<HTMLButtonElement>('app-panel-toolbar app-button button');
    buttons.item(index).click();
    fixture.detectChanges();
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
  });

  it('rows_byStageAlone_whenNeedsYouFirstIsOff', () => {
    press(0);

    expect(rows().slice(0, 5)).toEqual(['#1702', '#1704', '#1707', '#1695', '#1697']);
  });

  it('rows_includeFinishedWork_whenDoneIsOn', () => {
    press(1);

    expect(rows().slice(-2)).toEqual(['#1688', '#1674']);
  });

  it('cards_nameTheirStage_thereBeingNoColumnsTo', () => {
    const stages: readonly string[] = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll('.board-card__stage'),
    ].map((stage: Element): string => stage.textContent?.trim() ?? '');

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
    press(0);

    expect(rows()).toEqual(['#2', '#3', '#1']);
  });
});
