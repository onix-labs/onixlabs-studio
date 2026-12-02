import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { AgentBoard } from './agent-board';

describe('AgentBoard', () => {
  let fixture: ComponentFixture<AgentBoard>;

  /**
   * Reads each column's name and how many cards it shows.
   * @returns Returns the columns.
   */
  function columns(): readonly string[] {
    return [...(fixture.nativeElement as HTMLElement).querySelectorAll('.board__column')].map(
      (column: Element): string =>
        `${column.querySelector('.board__column-title')?.textContent} ${column.querySelectorAll('app-agent-board-card').length}`,
    );
  }

  beforeEach(() => {
    fixture = TestBed.createComponent(AgentBoard);
    fixture.componentRef.setInput('board', SAMPLE_BOARD);
    fixture.detectChanges();
  });

  it('render_putsEachCardInTheColumnOfItsStage', () => {
    expect(columns()).toEqual([
      'Open 3',
      'In Progress 2',
      'Testing 1',
      'Pull Request 2',
      'Review 1',
      'Merged 1',
      'Closed 1',
    ]);
  });

  it('needsYou_narrowsTheBoardToTheCardsWaitingOnTheUser_andBack', () => {
    const button: HTMLButtonElement = (fixture.nativeElement as HTMLElement).querySelector(
      'app-panel-toolbar app-button button',
    )!;

    button.click();
    fixture.detectChanges();
    expect(columns()).toEqual([
      'Open 0',
      'In Progress 1',
      'Testing 0',
      'Pull Request 1',
      'Review 0',
      'Merged 0',
      'Closed 0',
    ]);

    button.click();
    fixture.detectChanges();
    expect(columns()[0]).toBe('Open 3');
  });
});
