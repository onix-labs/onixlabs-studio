import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardCard } from '@shared/angular/services/agent-board/agent-board';
import { AgentBoardCard } from './agent-board-card';

/**
 * A card with everything on it, waiting on the user.
 */
const WAITING: BoardCard = {
  issue: 12,
  title: 'Fix it',
  labels: [{ name: 'bug', tone: 'danger' }],
  stage: 'in-progress',
  needsYou: 'Asks to run a command.',
  worker: { name: 'Agent 1', parent: false, running: false },
  branch: 'fix/it',
  pullRequest: { number: 40, checks: 'failing' },
  note: 'Waiting for permission.',
  updated: '1m',
};

describe('AgentBoardCard', () => {
  let fixture: ComponentFixture<AgentBoardCard>;

  /**
   * Draws a card.
   * @param card The card.
   * @returns Returns the drawn card's element.
   */
  function draw(card: BoardCard): HTMLElement {
    fixture = TestBed.createComponent(AgentBoardCard);
    fixture.componentRef.setInput('card', card);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /**
   * Presses the card's chevron.
   * @param element The card's element.
   */
  function toggle(element: HTMLElement): void {
    element.querySelector<HTMLButtonElement>('.board-card__toggle')?.click();
    fixture.detectChanges();
  }

  it('collapsed_showsTheIssueAndWhatItWaitsOnTheUserFor_andNoDetails', () => {
    const element: HTMLElement = draw(WAITING);

    expect(element.querySelector('.board-card__number')?.textContent).toBe('#12');
    expect(element.querySelector('.board-card__title')?.textContent).toBe('Fix it');
    expect(element.querySelector('.board-card__summary')?.textContent).toContain(
      'Asks to run a command.',
    );
    expect(element.querySelector('.board-card__details')).toBeNull();
    expect(element.classList.contains('board-card--needs-you')).toBe(true);
  });

  it('collapsed_withNothingWaiting_saysWhoIsWorkingIt_andWhatTheyLastSaid', () => {
    const element: HTMLElement = draw({ ...WAITING, needsYou: undefined });

    expect(element.querySelector('.board-card__summary')?.textContent).toContain('Agent 1');
    expect(element.querySelector('.board-card__summary')?.textContent).toContain(
      'Waiting for permission.',
    );
    expect(element.classList.contains('board-card--needs-you')).toBe(false);
  });

  it('collapsed_withNobodyOnIt_saysWhereItStands', () => {
    const element: HTMLElement = draw({
      issue: 3,
      title: 'New',
      labels: [],
      stage: 'open',
      updated: '2h',
    });

    expect(element.querySelector('.board-card__summary')?.textContent).toContain('Not started');
  });

  it('expanded_showsTheRest_andCollapsesAgain', () => {
    const element: HTMLElement = draw(WAITING);

    toggle(element);
    expect(element.querySelector('.board-card__toggle')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(element.querySelector('.board-card__summary')).toBeNull();
    expect(element.querySelector('.board-card__labels')?.textContent).toContain('bug');
    expect(element.querySelector('.board-card__branch')?.textContent).toContain('fix/it');
    expect(
      element.querySelector('.board-card__details .board-card__pull-request')?.textContent,
    ).toContain('checks failed');

    toggle(element);
    expect(element.querySelector('.board-card__details')).toBeNull();
  });

  it('stage_isNamedOnlyWhenAsked', () => {
    const element: HTMLElement = draw(WAITING);
    expect(element.querySelector('.board-card__stage')).toBeNull();

    fixture.componentRef.setInput('showStage', true);
    fixture.detectChanges();

    expect(element.querySelector('.board-card__stage')?.textContent?.trim()).toBe('In Progress');
  });

  it('blocked_saysWhatItWaitsOn_collapsedAndExpanded_andLooksInactive', () => {
    const element: HTMLElement = draw({ ...WAITING, needsYou: undefined, blockedBy: [4, 7] });

    expect(element.classList.contains('board-card--blocked')).toBe(true);
    expect(element.querySelector('.board-card__summary')?.textContent).toContain(
      'Blocked: waiting on #4, #7',
    );

    toggle(element);
    expect(element.querySelector('.board-card__blocked')?.textContent).toContain(
      'Blocked: waiting on #4, #7',
    );
  });

  it('blocked_andWaitingOnTheUser_saysWhatTheUserIsNeededFor_first', () => {
    const element: HTMLElement = draw({ ...WAITING, blockedBy: [4] });

    expect(element.querySelector('.board-card__summary')?.textContent).toContain(
      'Asks to run a command.',
    );
    expect(element.querySelector('.board-card__summary')?.textContent).not.toContain('Blocked');
  });

  describe('a part card (#1756)', () => {
    const PART: BoardCard = {
      ...WAITING,
      needsYou: undefined,
      part: 'Spike 14: cache warming',
      parts: { done: 5, total: 31 },
    };

    it('leadsWithThePartsName_andShowsTheIssueAsATagCountingItsPartsDone', () => {
      const element: HTMLElement = draw(PART);

      expect(element.querySelector('.board-card__title')?.textContent).toBe(
        'Spike 14: cache warming',
      );
      expect(element.querySelector('.board-card__number')).toBeNull();
      expect(element.querySelector('.board-card__issue-tag')?.textContent?.trim()).toBe(
        '#12 · 5/31',
      );
      expect(element.getAttribute('aria-label')).toBe('Spike 14: cache warming, part of #12');
    });

    it('itsTag_asksForTheBoardToShowOnlyItsIssue', () => {
      const element: HTMLElement = draw(PART);
      const chosen: number[] = [];
      fixture.componentInstance.issueChosen.subscribe((issue: number): void => {
        chosen.push(issue);
      });

      element.querySelector<HTMLButtonElement>('.board-card__issue-tag button')?.click();

      expect(chosen).toEqual([12]);
    });

    it('expanded_namesTheIssueItIsPartOf', () => {
      const element: HTMLElement = draw(PART);

      toggle(element);

      expect(element.querySelector('.board-card__full-title')?.textContent?.trim()).toBe(
        '#12 Fix it',
      );
    });

    it('theIssuesOwnCard_hasNoTag', () => {
      expect(draw(WAITING).querySelector('.board-card__issue-tag')).toBeNull();
    });
  });
});
