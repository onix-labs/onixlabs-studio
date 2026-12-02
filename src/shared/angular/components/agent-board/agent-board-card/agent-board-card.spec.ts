import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardCard } from '@shared/angular/services/agent-board/agent-board';
import { AgentBoardCard } from './agent-board-card';

/**
 * Draws a card.
 * @param card The card.
 * @returns Returns the drawn card's element.
 */
function draw(card: BoardCard): HTMLElement {
  const fixture: ComponentFixture<AgentBoardCard> = TestBed.createComponent(AgentBoardCard);
  fixture.componentRef.setInput('card', card);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('AgentBoardCard', () => {
  it('render_showsTheIssueAndItsLabels_withoutWhatItDoesNotHave', () => {
    const element: HTMLElement = draw({
      issue: 12,
      title: 'Fix it',
      labels: [{ name: 'bug', tone: 'danger' }],
      stage: 'open',
      updated: '2h',
    });

    expect(element.querySelector('.board-card__number')?.textContent).toBe('#12');
    expect(element.querySelector('.board-card__title')?.textContent).toBe('Fix it');
    expect(element.querySelector('app-chip')?.textContent?.trim()).toBe('bug');
    expect(element.querySelector('.board-card__needs-you')).toBeNull();
    expect(element.querySelector('.board-card__worker')).toBeNull();
    expect(element.querySelector('.board-card__where')).toBeNull();
  });

  it('render_whenTheWorkWaitsOnTheUser_saysWhatFor_andMarksTheCard', () => {
    const element: HTMLElement = draw({
      issue: 12,
      title: 'Fix it',
      labels: [],
      stage: 'in-progress',
      needsYou: 'Asks to run a command.',
      worker: { name: 'Agent 1', parent: false, running: false },
      branch: 'fix/it',
      pullRequest: { number: 40, checks: 'failing' },
      updated: '1m',
    });

    expect(element.classList.contains('board-card--needs-you')).toBe(true);
    expect(element.querySelector('.board-card__needs-you')?.textContent).toContain(
      'Asks to run a command.',
    );
    expect(element.querySelector('.board-card__worker-name')?.textContent).toBe('Agent 1');
    expect(element.querySelector('.board-card__pull-request')?.getAttribute('title')).toBe(
      'Pull request #40, checks failed',
    );
  });
});
