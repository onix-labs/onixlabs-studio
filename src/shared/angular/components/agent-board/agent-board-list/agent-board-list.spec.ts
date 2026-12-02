import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { AgentBoardList } from './agent-board-list';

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
});
