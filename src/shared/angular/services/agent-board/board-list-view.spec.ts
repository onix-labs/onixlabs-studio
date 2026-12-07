import { BoardCard } from './agent-board';
import {
  arrangeBoardList,
  boardListScope,
  boardListStages,
  BoardListView,
  clearBoardListFilters,
  DEFAULT_BOARD_LIST_VIEW,
  isBoardListFiltered,
  pickedBoardStages,
  readBoardListView,
  showBoardListDone,
} from './board-list-view';

/**
 * Builds a card.
 * @param issue Its issue.
 * @param more The rest.
 * @returns Returns the card.
 */
function card(issue: number, more: Partial<BoardCard> = {}): BoardCard {
  return { issue, title: `Issue ${issue}`, labels: [], stage: 'open', updated: '', ...more };
}

/**
 * Builds a view from the default.
 * @param more What differs from the default.
 * @returns Returns the view.
 */
function view(more: Partial<BoardListView> = {}): BoardListView {
  return { ...DEFAULT_BOARD_LIST_VIEW, ...more };
}

/**
 * Arranges cards and reads their numbers, in order.
 * @param cards The cards.
 * @param shown The view.
 * @returns Returns the numbers.
 */
function numbers(cards: readonly BoardCard[], shown: BoardListView): readonly number[] {
  return arrangeBoardList(cards, shown).map((each: BoardCard): number => each.issue);
}

/**
 * Builds a worker.
 * @param name Its name.
 * @returns Returns the worker.
 */
function worker(name: string): BoardCard['worker'] {
  return { name, parent: false, running: true };
}

describe('board list view (#1684)', () => {
  describe('sorting', () => {
    const cards: readonly BoardCard[] = [
      card(30, { stage: 'testing', movedAt: 100, worker: worker('Bea') }),
      card(10, { stage: 'review', movedAt: 300, worker: worker('Al') }),
      card(20, { stage: 'open' }),
      card(40, { stage: 'in-progress', movedAt: 200, worker: worker('Bea') }),
    ];

    it('byStage_putsTheWorkFurthestAlongLast_andKeepsTheBoardsOrderOnATie', () => {
      expect(numbers(cards, view())).toEqual([20, 40, 30, 10]);
      expect(numbers([card(2), card(1)], view())).toEqual([2, 1]);
    });

    it('byNumber_isAscending', () => {
      expect(numbers(cards, view({ sort: 'issue' }))).toEqual([10, 20, 30, 40]);
    });

    it('byLastUpdate_isTheLatestFirst_andAnUnknownTimeLast', () => {
      expect(numbers(cards, view({ sort: 'updated' }))).toEqual([10, 40, 30, 20]);
    });

    it('byLastUpdate_fallsBackToStage_onATie', () => {
      const tied: readonly BoardCard[] = [
        card(1, { stage: 'review', movedAt: 5 }),
        card(2, { stage: 'open', movedAt: 5 }),
        card(3, { stage: 'testing' }),
        card(4, { stage: 'open' }),
      ];

      expect(numbers(tied, view({ sort: 'updated' }))).toEqual([2, 1, 4, 3]);
    });

    it('byWorker_isByName_thenStage_andNobodyLast', () => {
      expect(numbers(cards, view({ sort: 'worker' }))).toEqual([10, 40, 30, 20]);
    });

    it('needsYouFirst_floatsTheCardsWaitingOnTheUser_andSinksTheBlocked_underAnySort', () => {
      const mixed: readonly BoardCard[] = [
        card(1, { blockedBy: [2] }),
        card(2, { stage: 'testing' }),
        card(3, { needsYou: 'Approve it.', stage: 'review' }),
        card(4),
      ];

      expect(numbers(mixed, view())).toEqual([3, 4, 2, 1]);
      expect(numbers(mixed, view({ sort: 'issue' }))).toEqual([3, 2, 4, 1]);
      expect(numbers(mixed, view({ sort: 'issue', needsYouFirst: false }))).toEqual([1, 2, 3, 4]);
    });
  });

  describe('filtering', () => {
    const cards: readonly BoardCard[] = [
      card(1700, { title: 'Terminal paste drops text', worker: worker('Agent 1') }),
      card(1701, { stage: 'testing', needsYou: 'Retry?', worker: worker('Agent 2') }),
      card(1702, { stage: 'review', title: 'Paste in the editor' }),
      card(1703, { stage: 'merged' }),
      card(1704, { stage: 'closed', worker: worker('Agent 1') }),
    ];

    it('leavesOutFinishedWork_untilItIsShown', () => {
      expect(numbers(cards, view())).toEqual([1701, 1700, 1702]);
      expect(numbers(cards, view({ showDone: true, needsYouFirst: false }))).toEqual([
        1700, 1701, 1702, 1703, 1704,
      ]);
      expect(boardListScope(cards, view())).toHaveLength(3);
    });

    it('byStage_showsThePickedStagesOnly', () => {
      expect(numbers(cards, view({ stages: ['open', 'review'] }))).toEqual([1700, 1702]);
    });

    it('byStage_ignoresAFinishedStage_whileFinishedWorkIsHidden', () => {
      const shown: BoardListView = view({ stages: ['merged'] });

      expect(pickedBoardStages(shown)).toEqual([]);
      expect(isBoardListFiltered(shown)).toBe(false);
      expect(numbers(cards, shown)).toEqual([1701, 1700, 1702]);
      expect(numbers(cards, { ...shown, showDone: true })).toEqual([1703]);
    });

    it('hidingFinishedWork_unticksItsStages', () => {
      const shown: BoardListView = view({ showDone: true, stages: ['open', 'merged', 'closed'] });

      expect(showBoardListDone(shown, false)).toEqual(view({ stages: ['open'] }));
      expect(showBoardListDone(view({ stages: ['open'] }), true).stages).toEqual(['open']);
    });

    it('offersTheFinishedStages_onlyWhileFinishedWorkIsShown', () => {
      expect(boardListStages(view())).not.toContain('merged');
      expect(boardListStages(view({ showDone: true }))).toContain('closed');
    });

    it('needsYouOnly_showsTheCardsWaitingOnTheUser', () => {
      expect(numbers(cards, view({ needsYouOnly: true }))).toEqual([1701]);
    });

    it('byWorker_showsTheirCards_orTheCardsNobodyIsWorking', () => {
      expect(numbers(cards, view({ worker: 'Agent 1', showDone: true }))).toEqual([1700, 1704]);
      expect(numbers(cards, view({ worker: '' }))).toEqual([1702]);
    });

    it('byText_matchesTheNumber_withOrWithoutTheHash_orTheTitle_inAnyCase', () => {
      expect(numbers(cards, view({ text: '#1702' }))).toEqual([1702]);
      expect(numbers(cards, view({ text: ' 170 ' }))).toEqual([1701, 1700, 1702]);
      expect(numbers(cards, view({ text: 'PASTE' }))).toEqual([1700, 1702]);
      expect(numbers(cards, view({ text: 'nothing like it' }))).toEqual([]);
    });

    it('combinesItsFilters_eachNarrowingTheOthers', () => {
      const shown: BoardListView = view({
        stages: ['open', 'testing'],
        worker: 'Agent 2',
        text: '1701',
      });

      expect(numbers(cards, shown)).toEqual([1701]);
      expect(numbers(cards, { ...shown, needsYouOnly: true })).toEqual([1701]);
      expect(numbers(cards, { ...shown, stages: ['open'] })).toEqual([]);
    });

    it('isFiltered_byAnyFilter_butNotBySortOrFinishedWork', () => {
      expect(isBoardListFiltered(view())).toBe(false);
      expect(isBoardListFiltered(view({ sort: 'worker', showDone: true }))).toBe(false);
      expect(isBoardListFiltered(view({ stages: ['open'] }))).toBe(true);
      expect(isBoardListFiltered(view({ needsYouOnly: true }))).toBe(true);
      expect(isBoardListFiltered(view({ worker: '' }))).toBe(true);
      expect(isBoardListFiltered(view({ text: '  ' }))).toBe(false);
      expect(isBoardListFiltered(view({ text: 'x' }))).toBe(true);
    });

    it('clearingTheFilters_keepsTheSortAndFinishedWork', () => {
      const cleared: BoardListView = clearBoardListFilters(
        view({
          sort: 'updated',
          showDone: true,
          needsYouFirst: false,
          stages: ['open'],
          needsYouOnly: true,
          worker: 'Agent 1',
          text: 'paste',
        }),
      );

      expect(cleared).toEqual(view({ sort: 'updated', showDone: true, needsYouFirst: false }));
    });
  });

  describe('parts (#1756)', () => {
    const parts: readonly BoardCard[] = [
      card(5, { part: 'Spike 1', parts: { done: 0, total: 2 } }),
      card(6),
      card(5, { part: 'Spike 2', parts: { done: 0, total: 2 } }),
      card(5),
    ];

    it('byIssue_showsOnlyThatIssuesCards_itsOwnAndItsParts', () => {
      expect(
        arrangeBoardList(parts, view({ issue: 5 })).map(
          (each: BoardCard): string => each.part ?? `#${each.issue}`,
        ),
      ).toEqual(['Spike 1', 'Spike 2', '#5']);
    });

    it('byText_matchesAPartsName', () => {
      expect(
        arrangeBoardList(parts, view({ text: 'spike 2' })).map(
          (each: BoardCard): string | undefined => each.part,
        ),
      ).toEqual(['Spike 2']);
    });

    it('anIssue_filters_andIsCleared_andIsRemembered', () => {
      expect(isBoardListFiltered(view({ issue: 5 }))).toBe(true);
      expect(clearBoardListFilters(view({ issue: 5 })).issue).toBeNull();
      expect(readBoardListView(view({ issue: 5 })).issue).toBe(5);
      expect(readBoardListView({ issue: -2 }).issue).toBeNull();
    });
  });

  describe('reading a remembered view', () => {
    it('keepsAWellFormedView', () => {
      const remembered: BoardListView = view({
        sort: 'worker',
        stages: ['testing', 'open'],
        worker: '',
        text: 'x',
      });

      expect(readBoardListView(remembered)).toEqual({ ...remembered, stages: ['open', 'testing'] });
    });

    it('takesTheDefault_forAnythingMissingOrMalformed', () => {
      expect(readBoardListView(null)).toEqual(DEFAULT_BOARD_LIST_VIEW);
      expect(readBoardListView('stage')).toEqual(DEFAULT_BOARD_LIST_VIEW);
      expect(
        readBoardListView({
          sort: 'toString',
          needsYouFirst: 'yes',
          stages: ['open', 'nowhere', 3],
          worker: 7,
        }),
      ).toEqual(view({ stages: ['open'] }));
    });
  });
});
