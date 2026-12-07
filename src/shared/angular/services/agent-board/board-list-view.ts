import { BOARD_STAGE_TITLES, BoardCard, BoardStage } from './agent-board';

/**
 * Names what the board's one-column list is sorted by (#1684): the stage (the work furthest along last),
 * the issue's number, when the card last moved (the latest first), or who is working it.
 */
export type BoardSort = 'stage' | 'issue' | 'updated' | 'worker';

/**
 * Describes how the board's one-column list is sorted and filtered: the choices a user makes on its
 * toolbar, kept per workspace so the list opens as it was left.
 */
export interface BoardListView {
  /**
   * Gets what the cards are sorted by.
   */
  readonly sort: BoardSort;

  /**
   * Gets whether the cards waiting on the user come first and the ones waiting on other issues last,
   * whatever they are sorted by.
   */
  readonly needsYouFirst: boolean;

  /**
   * Gets whether finished work — parts done, and work merged or closed — is shown at all.
   */
  readonly showDone: boolean;

  /**
   * Gets the stages shown; none picked shows every stage.
   */
  readonly stages: readonly BoardStage[];

  /**
   * Gets whether only the cards waiting on the user are shown.
   */
  readonly needsYouOnly: boolean;

  /**
   * Gets the worker whose cards are shown: null for anyone's, the empty string for the cards nobody is
   * working (a worker's name is never empty).
   */
  readonly worker: string | null;

  /**
   * Gets the text a card's number, title or part must contain, or the empty string for none.
   */
  readonly text: string;

  /**
   * Gets the issue whose cards alone are shown — its own and its parts' (#1756) — or null for every
   * issue's. Set by a part card's issue tag.
   */
  readonly issue: number | null;
}

/**
 * How the list is shown until the user changes it: by stage, the cards waiting on the user first, the
 * finished work left out, and nothing filtered.
 */
export const DEFAULT_BOARD_LIST_VIEW: BoardListView = {
  sort: 'stage',
  needsYouFirst: true,
  showDone: false,
  stages: [],
  needsYouOnly: false,
  worker: null,
  text: '',
  issue: null,
};

/**
 * The name each sort is offered by.
 */
export const BOARD_SORT_TITLES: Readonly<Record<BoardSort, string>> = {
  stage: 'Stage',
  issue: 'Number',
  updated: 'Last update',
  worker: 'Worker',
};

/**
 * Every stage, in order, the work furthest along last.
 */
const STAGE_ORDER: readonly BoardStage[] = Object.keys(BOARD_STAGE_TITLES) as BoardStage[];

/**
 * The stages of finished work, which the list leaves out until it is asked to show them: a part done
 * (#1756), and work merged or closed.
 */
const DONE_STAGES: ReadonlySet<BoardStage> = new Set<BoardStage>(['done', 'merged', 'closed']);

/**
 * Orders two cards by a single key, returning zero where the key cannot tell them apart.
 */
type CardComparer = (left: BoardCard, right: BoardCard) => number;

/**
 * Orders two cards by stage, the work furthest along last.
 * @param left The first card.
 * @param right The second card.
 * @returns Returns a negative number when the first comes first.
 */
function byStage(left: BoardCard, right: BoardCard): number {
  return STAGE_ORDER.indexOf(left.stage) - STAGE_ORDER.indexOf(right.stage);
}

/**
 * How each sort orders two cards. A sort whose key ties falls back to the stage, and then to the order
 * the board gave, so the list never reshuffles cards it cannot tell apart.
 */
const COMPARERS: Readonly<Record<BoardSort, CardComparer>> = {
  stage: byStage,
  issue: (left: BoardCard, right: BoardCard): number => left.issue - right.issue,
  updated: (left: BoardCard, right: BoardCard): number => {
    // The latest first; a card whose move time is unknown cannot claim to be recent, so it goes last.
    if (left.movedAt === undefined || right.movedAt === undefined) {
      return (
        Number(left.movedAt === undefined) - Number(right.movedAt === undefined) ||
        byStage(left, right)
      );
    }
    return right.movedAt - left.movedAt || byStage(left, right);
  },
  worker: (left: BoardCard, right: BoardCard): number => {
    // The cards nobody is working go last, so the list reads as who is doing what.
    if (left.worker === undefined || right.worker === undefined) {
      return (
        Number(left.worker === undefined) - Number(right.worker === undefined) ||
        byStage(left, right)
      );
    }
    return left.worker.name.localeCompare(right.worker.name) || byStage(left, right);
  },
};

/**
 * Gets the stages the list can show as a view stands: every stage while finished work is shown, and
 * otherwise every stage but done, merged and closed.
 * @param view The view.
 * @returns Returns the stages, in order.
 */
export function boardListStages(view: BoardListView): readonly BoardStage[] {
  return view.showDone
    ? STAGE_ORDER
    : STAGE_ORDER.filter((stage: BoardStage): boolean => !DONE_STAGES.has(stage));
}

/**
 * Gets the stages a view narrows the list to: those it picked that the list can show. A merged stage
 * picked while finished work is hidden narrows nothing, rather than hiding every card.
 * @param view The view.
 * @returns Returns the stages, or none when the view shows every stage it can.
 */
export function pickedBoardStages(view: BoardListView): readonly BoardStage[] {
  return boardListStages(view).filter((stage: BoardStage): boolean => view.stages.includes(stage));
}

/**
 * Gets the cards a view can show before it filters: every card, or every card but the finished ones.
 * @param cards The board's cards.
 * @param view The view.
 * @returns Returns the cards, in the board's order.
 */
export function boardListScope(
  cards: readonly BoardCard[],
  view: BoardListView,
): readonly BoardCard[] {
  return cards.filter((card: BoardCard): boolean => view.showDone || !DONE_STAGES.has(card.stage));
}

/**
 * Shows or hides finished work. Hiding it also unticks Merged and Closed in the stage filter, so they do
 * not come back ticked, unasked, when it is shown again.
 * @param view The view.
 * @param shown Whether finished work is shown.
 * @returns Returns the view.
 */
export function showBoardListDone(view: BoardListView, shown: boolean): BoardListView {
  return {
    ...view,
    showDone: shown,
    stages: shown
      ? view.stages
      : view.stages.filter((stage: BoardStage): boolean => !DONE_STAGES.has(stage)),
  };
}

/**
 * Determines whether a view filters the list: by stage, Needs You, worker, text or issue.
 * @param view The view.
 * @returns Returns true when it does.
 */
export function isBoardListFiltered(view: BoardListView): boolean {
  return (
    pickedBoardStages(view).length > 0 ||
    view.needsYouOnly ||
    view.worker !== null ||
    view.text.trim() !== '' ||
    view.issue !== null
  );
}

/**
 * Clears a view's filters, keeping how it sorts and whether it shows finished work.
 * @param view The view.
 * @returns Returns the view without filters.
 */
export function clearBoardListFilters(view: BoardListView): BoardListView {
  return { ...view, stages: [], needsYouOnly: false, worker: null, text: '', issue: null };
}

/**
 * Determines whether a card is one of an issue's: its own, or one of its parts (#1756). Shared by the
 * list and the full board, whose part cards' issue tags filter both alike.
 * @param card The card.
 * @param issue The issue, or null for any.
 * @returns Returns true when it is, or when no issue is given.
 */
export function isCardOfIssue(card: BoardCard, issue: number | null): boolean {
  return issue === null || card.issue === issue;
}

/**
 * Determines whether a card passes a view's filters.
 * @param card The card.
 * @param view The view.
 * @param stages The stages the view narrows the list to, or none.
 * @param query The text the card's number, title or part must contain, trimmed and in lower case.
 * @returns Returns true when it does.
 */
function passes(
  card: BoardCard,
  view: BoardListView,
  stages: readonly BoardStage[],
  query: string,
): boolean {
  return (
    (stages.length === 0 || stages.includes(card.stage)) &&
    (!view.needsYouOnly || card.needsYou !== undefined) &&
    (view.worker === null || (card.worker?.name ?? '') === view.worker) &&
    isCardOfIssue(card, view.issue) &&
    (query === '' ||
      `#${card.issue}`.includes(query) ||
      card.title.toLocaleLowerCase().includes(query) ||
      (card.part?.toLocaleLowerCase().includes(query) ?? false))
  );
}

/**
 * Arranges a board's cards as a view shows them: the finished work left out unless asked for, filtered,
 * then sorted. While {@link BoardListView.needsYouFirst} is on, the cards waiting on the user come first
 * and the ones waiting on other issues last, each group sorted as the view asks.
 * @param cards The board's cards.
 * @param view The view.
 * @returns Returns the cards, in order.
 */
export function arrangeBoardList(
  cards: readonly BoardCard[],
  view: BoardListView,
): readonly BoardCard[] {
  const stages: readonly BoardStage[] = pickedBoardStages(view);
  const query: string = view.text.trim().toLocaleLowerCase();
  const compare: CardComparer = COMPARERS[view.sort];
  return boardListScope(cards, view)
    .filter((card: BoardCard): boolean => passes(card, view, stages, query))
    .sort((left: BoardCard, right: BoardCard): number => {
      if (view.needsYouFirst) {
        const waiting: number =
          Number(right.needsYou !== undefined) - Number(left.needsYou !== undefined);
        if (waiting !== 0) {
          return waiting;
        }
        const blocked: number =
          Number(left.blockedBy !== undefined) - Number(right.blockedBy !== undefined);
        if (blocked !== 0) {
          return blocked;
        }
      }
      return compare(left, right);
    });
}

/**
 * Reads a view that was remembered, keeping each choice that is still well formed and taking the default
 * for any other, so a value from an older Studio, or one damaged on disk, never breaks the list.
 * @param raw The remembered value.
 * @returns Returns the view.
 */
export function readBoardListView(raw: unknown): BoardListView {
  if (typeof raw !== 'object' || raw === null) {
    return DEFAULT_BOARD_LIST_VIEW;
  }
  const value: Partial<Record<keyof BoardListView, unknown>> = raw;
  const fallback: BoardListView = DEFAULT_BOARD_LIST_VIEW;
  return {
    sort:
      typeof value.sort === 'string' && Object.hasOwn(COMPARERS, value.sort)
        ? (value.sort as BoardSort)
        : fallback.sort,
    needsYouFirst:
      typeof value.needsYouFirst === 'boolean' ? value.needsYouFirst : fallback.needsYouFirst,
    showDone: typeof value.showDone === 'boolean' ? value.showDone : fallback.showDone,
    stages: Array.isArray(value.stages)
      ? STAGE_ORDER.filter((stage: BoardStage): boolean =>
          (value.stages as readonly unknown[]).includes(stage),
        )
      : fallback.stages,
    needsYouOnly:
      typeof value.needsYouOnly === 'boolean' ? value.needsYouOnly : fallback.needsYouOnly,
    worker:
      typeof value.worker === 'string' || value.worker === null ? value.worker : fallback.worker,
    text: typeof value.text === 'string' ? value.text : fallback.text,
    issue:
      typeof value.issue === 'number' && Number.isInteger(value.issue) && value.issue > 0
        ? value.issue
        : fallback.issue,
  };
}
