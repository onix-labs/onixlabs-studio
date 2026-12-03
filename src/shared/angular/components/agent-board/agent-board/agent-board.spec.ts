import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardCard, DEFAULT_BOARD_COLUMNS } from '@shared/angular/services/agent-board/agent-board';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { AgentBoard } from './agent-board';

/**
 * Builds a card.
 * @param issue Its issue.
 * @param more The rest.
 * @returns Returns the card.
 */
function card(issue: number, more: Partial<BoardCard> = {}): BoardCard {
  return { issue, title: `Issue ${issue}`, labels: [], stage: 'open', updated: '', ...more };
}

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

  it('standup_answersTheThreeQuestions_inPlaceOfTheColumns_andBack', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const now: number = Date.parse('2026-12-03T09:00:00Z');
    fixture.componentRef.setInput('clock', (): number => now);
    fixture.componentRef.setInput('board', {
      repository: 'onix-labs/studio',
      columns: DEFAULT_BOARD_COLUMNS,
      cards: [
        card(1, { stage: 'merged', movedAt: now - 60 * 60_000, note: 'Merged it.' }),
        card(2, {
          stage: 'in-progress',
          worker: { name: 'Agent 1', parent: false, running: true },
          movedAt: now - 3 * 24 * 60 * 60_000,
        }),
        card(3, { blockedBy: [2] }),
        card(4, { stage: 'testing', needsYou: 'Approve it.' }),
      ],
    });
    const standup: HTMLButtonElement = element.querySelectorAll<HTMLButtonElement>(
      'app-panel-toolbar app-button button',
    )[1];

    standup.click();
    fixture.detectChanges();

    expect(element.querySelector('.board__columns')).toBeNull();
    expect(section('Yesterday')).toEqual(['#1 Issue 1 — Merged. Merged it.']);
    expect(section('Today')).toEqual(['#2 Issue 2 — In Progress, Agent 1', '#4 Issue 4 — Testing']);
    expect(section('Blocked')).toEqual([
      '#3 Issue 3 — waiting on #2',
      '#4 Issue 4 — needs you: Approve it.',
    ]);

    standup.click();
    fixture.detectChanges();
    expect(element.querySelector('.board__standup')).toBeNull();
  });

  it('needsYou_isDisabled_whileTheStandupIsShown (#1693)', () => {
    const buttons: NodeListOf<HTMLButtonElement> = (
      fixture.nativeElement as HTMLElement
    ).querySelectorAll<HTMLButtonElement>('app-panel-toolbar app-button button');

    buttons[1]?.click();
    fixture.detectChanges();
    expect(buttons[0]?.disabled).toBe(true);

    buttons[1]?.click();
    fixture.detectChanges();
    expect(buttons[0]?.disabled).toBe(false);
  });

  /**
   * Reads the items of one of the standup's sections.
   * @param name The section's name.
   * @returns Returns each item's words.
   */
  function section(name: string): readonly string[] {
    return [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll(
        `.board__standup-section[aria-label="${name}"] .board__standup-item`,
      ),
    ].map((item: Element): string =>
      [...item.children]
        .map((part: Element): string => (part.textContent ?? '').replace(/\s+/g, ' ').trim())
        .join(' '),
    );
  }
});
