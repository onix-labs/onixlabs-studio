import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardCard, DEFAULT_BOARD_COLUMNS } from '@shared/angular/services/agent-board/agent-board';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import { MenuItem } from '@shared/angular/components/menu/menu';
import { AgentBoard, BoardCardChoice } from './agent-board';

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
      'Done 0',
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
      'Done 0',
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

  describe('the team’s settings (#1680)', () => {
    it('render_theTeamsColumns_eachHoldingTheCardsOfItsStages', () => {
      fixture.componentRef.setInput('board', {
        ...SAMPLE_BOARD,
        columns: [
          { title: 'Waiting', stages: ['open'] },
          { title: 'Doing', stages: ['in-progress', 'testing'] },
          { title: 'Shipping', stages: ['pull-request', 'review'] },
          { title: 'Done', stages: ['merged', 'closed'] },
        ],
      });
      fixture.detectChanges();

      expect(columns()).toEqual(['Waiting 3', 'Doing 3', 'Shipping 3', 'Done 2']);
    });

    it('render_theTeamsLimit_sayingHowManyOfItAreWorking', () => {
      const element: HTMLElement = fixture.nativeElement as HTMLElement;
      fixture.componentRef.setInput('board', {
        repository: 'onix-labs/studio',
        columns: DEFAULT_BOARD_COLUMNS,
        agentLimit: 4,
        cards: [1, 2, 3].map((issue: number) =>
          card(issue, {
            stage: 'in-progress',
            worker: { name: `Agent ${issue}`, parent: false, running: true },
          }),
        ),
      });
      fixture.detectChanges();

      const agents: HTMLElement = element.querySelector('.board__agents')!;
      expect(agents.textContent?.trim()).toBe('3 of 4 agents working');
      expect(agents.classList).not.toContain('board__agents--over');
    });

    it('render_moreAgentsWorkingThanTheLimit_isMarked', () => {
      fixture.componentRef.setInput('board', {
        repository: 'onix-labs/studio',
        columns: DEFAULT_BOARD_COLUMNS,
        agentLimit: 1,
        cards: [1, 2].map((issue: number) =>
          card(issue, {
            stage: 'testing',
            worker: { name: `Agent ${issue}`, parent: false, running: true },
          }),
        ),
      });
      fixture.detectChanges();

      const agents: HTMLElement = (fixture.nativeElement as HTMLElement).querySelector(
        '.board__agents',
      )!;
      expect(agents.textContent?.trim()).toBe('2 of 1 agent working');
      expect(agents.classList).toContain('board__agents--over');
    });

    it('render_aProblemWithTheSettings_warns_andKeepsTheBoard', () => {
      const element: HTMLElement = fixture.nativeElement as HTMLElement;
      expect(element.querySelector('app-alert')).toBeNull();

      fixture.componentRef.setInput('board', {
        ...SAMPLE_BOARD,
        settingsProblem: 'The stage "merged" is in no column.',
      });
      fixture.detectChanges();

      expect(element.querySelector('app-alert')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        '.studio/board.json can\'t be used: The stage "merged" is in no column. The board shows Studio\'s own columns until it is fixed.',
      );
      expect(columns()[0]).toBe('Open 3');
    });
  });

  describe('a card’s menu (#1680)', () => {
    /**
     * Right-clicks a card.
     * @param index The card's place on the board.
     */
    function rightClick(index: number): void {
      const cards: NodeListOf<HTMLElement> = (
        fixture.nativeElement as HTMLElement
      ).querySelectorAll<HTMLElement>('app-agent-board-card');
      cards[index]?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );
      fixture.detectChanges();
    }

    /**
     * Gets the open menu's items.
     * @returns Returns them.
     */
    function menuItems(): HTMLButtonElement[] {
      return [...document.querySelectorAll<HTMLButtonElement>('.app-menu-panel__item')];
    }

    afterEach(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    it('rightClick_showsWhatTheSurfaceOffersForTheCard_andPassesTheChoiceOn', () => {
      const chosen: BoardCardChoice[] = [];
      fixture.componentRef.setInput('cardMenu', (picked: BoardCard): readonly MenuItem[] => [
        { id: 'open', label: `Open #${picked.issue}` },
      ]);
      fixture.componentInstance.cardChosen.subscribe((choice: BoardCardChoice): void => {
        chosen.push(choice);
      });
      fixture.detectChanges();
      const first: BoardCard = SAMPLE_BOARD.cards.find(
        (candidate: BoardCard): boolean => candidate.stage === 'open',
      )!;

      rightClick(0);
      expect(
        menuItems().map((item: HTMLButtonElement): string => item.textContent?.trim() ?? ''),
      ).toEqual([`Open #${first.issue}`]);

      menuItems()[0]?.click();
      fixture.detectChanges();
      expect(
        chosen.map((choice: BoardCardChoice): string => `${choice.id} ${choice.card.issue}`),
      ).toEqual([`open ${first.issue}`]);
    });

    it('rightClick_onACardWithNothingToOpen_opensNoMenu', () => {
      fixture.componentRef.setInput('cardMenu', (): readonly MenuItem[] => []);
      fixture.detectChanges();

      rightClick(0);

      expect(document.querySelectorAll('.app-menu-panel')).toHaveLength(0);
      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('app-agent-board-card')
          ?.getAttribute('tabindex'),
      ).toBeNull();
    });

    it('withoutAMenu_cardsAreNotFocusable', () => {
      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('app-agent-board-card')
          ?.getAttribute('tabindex'),
      ).toBeNull();
    });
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

  describe('parts (#1756)', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('board', {
        ...SAMPLE_BOARD,
        columns: DEFAULT_BOARD_COLUMNS,
        cards: [
          card(5, { part: 'A', parts: { done: 1, total: 2 }, stage: 'in-progress' }),
          card(5, { part: 'B', parts: { done: 1, total: 2 }, stage: 'closed' }),
          card(6, { stage: 'in-progress' }),
        ],
      });
      fixture.detectChanges();
    });

    it('partsOfOneIssue_moveAcrossTheBoardApart', () => {
      expect(columns()).toEqual([
        'Open 0',
        'In Progress 2',
        'Testing 0',
        'Done 0',
        'Pull Request 0',
        'Review 0',
        'Merged 0',
        'Closed 1',
      ]);
    });

    it('anIssueTag_narrowsTheBoardToThatIssuesCards_untilTheToolbarsButtonIsPressed', () => {
      const element: HTMLElement = fixture.nativeElement as HTMLElement;

      element.querySelector<HTMLButtonElement>('.board-card__issue-tag button')?.click();
      fixture.detectChanges();

      expect(columns().filter((column: string): boolean => !column.endsWith(' 0'))).toEqual([
        'In Progress 1',
        'Closed 1',
      ]);
      const filter: HTMLButtonElement = element.querySelector<HTMLButtonElement>(
        '.board__issue-filter button',
      )!;
      expect(filter.textContent?.trim()).toBe('Only #5');

      filter.click();
      fixture.detectChanges();

      expect(element.querySelector('.board__issue-filter')).toBeNull();
      expect(columns().filter((column: string): boolean => !column.endsWith(' 0'))).toEqual([
        'In Progress 2',
        'Closed 1',
      ]);
    });
  });

  describe('the GitHub project (#1681)', () => {
    afterEach(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });

    it('render_withoutAProjectMenu_onlySaysWhereTheBoardIsKept', () => {
      const host: HTMLElement = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('.board__project')).toBeNull();
      expect(host.querySelector('app-panel-toolbar app-chip')?.textContent?.trim()).toBe(
        'Studio board',
      );
    });

    it('menu_opensWhatTheSurfaceOffers_andPassesTheChoiceOn', () => {
      const chosen: string[] = [];
      let opened: number = 0;
      fixture.componentRef.setInput('projectMenu', [
        { id: 'create', label: 'Create a GitHub project' },
      ]);
      fixture.componentInstance.projectChosen.subscribe((id: string): void => {
        chosen.push(id);
      });
      fixture.componentInstance.projectMenuOpened.subscribe((): void => {
        opened += 1;
      });
      fixture.detectChanges();
      const button: HTMLButtonElement = (fixture.nativeElement as HTMLElement).querySelector(
        '.board__project button',
      )!;

      expect(button.textContent?.trim()).toBe('Studio board');
      button.click();
      fixture.detectChanges();
      document.querySelector<HTMLButtonElement>('.app-menu-panel__item')?.click();
      fixture.detectChanges();

      expect(opened).toBe(1);
      expect(chosen).toEqual(['create']);
    });

    it('render_aLinkedProject_namesIt_andWarnsOfItsProblem', () => {
      fixture.componentRef.setInput('projectMenu', []);
      fixture.componentRef.setInput('board', {
        ...SAMPLE_BOARD,
        project: 'App board',
        projectProblem: 'The project’s Status has no “Review” column.',
      });
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('.board__project')?.textContent?.trim()).toBe('App board');
      expect(host.querySelector('app-alert')?.textContent).toContain(
        "The GitHub project isn't in step: The project’s Status has no “Review” column.",
      );
    });
  });
});
