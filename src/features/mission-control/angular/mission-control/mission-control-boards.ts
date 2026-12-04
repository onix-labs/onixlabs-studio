import { inject, Service, untracked, WritableSignal } from '@angular/core';
import type { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import {
  BoardListView,
  DEFAULT_BOARD_LIST_VIEW,
  readBoardListView,
} from '@shared/angular/services/agent-board/board-list-view';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';

/**
 * Names the tab in front in an agent's group (#1684): its conversation, or its repository's board.
 */
export type AgentGroupTab = 'conversation' | 'board';

/**
 * The most agents whose board choices are kept; past it, the ones least recently changed are forgotten,
 * so folders opened once long ago do not pile up for ever.
 */
export const MAX_REMEMBERED_BOARDS: number = 50;

/**
 * What is kept of one agent's board: only what differs from the defaults, with when it last changed.
 */
interface RememberedBoard {
  /**
   * Gets the tab in front, when it is the board.
   */
  readonly tab?: AgentGroupTab;

  /**
   * Gets how the list is sorted and filtered, when that is not the default. Never the text filter.
   */
  readonly view?: BoardListView;

  /**
   * Gets when this last changed, in milliseconds since the epoch.
   */
  readonly at: number;
}

/**
 * Remembers, across launches, how each agent's Board tab in Mission Control was left (#1684): whether the
 * board or the conversation was in front, and how the board's list was sorted and filtered. The text
 * filter is kept for the session only, since a list opening silently filtered by text is surprising.
 *
 * An agent's host is made afresh each launch, so it is remembered by where it works: its surface, its
 * tab's kind and the folder the tab is open on (or its repository when the tab is on none). Everything
 * is kept in one stored value holding only what differs from the defaults, for the
 * {@link MAX_REMEMBERED_BOARDS} agents most recently changed.
 */
@Service()
export class MissionControlBoards {
  /**
   * Holds the store of remembered choices.
   */
  private readonly remembered: RememberedState = inject(RememberedState);

  /**
   * Holds the open tabs, for the kind and folder of the tab an agent is in.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds what is kept of each agent's board, by key.
   */
  private readonly boards: WritableSignal<Readonly<Record<string, RememberedBoard>>> = untracked(
    (): WritableSignal<Readonly<Record<string, RememberedBoard>>> =>
      this.remembered.acrossLaunches<Readonly<Record<string, RememberedBoard>>>(
        'missionControl.boards',
        {},
      ),
  );

  /**
   * Gets the key an agent's board choices are remembered under. Read reactively.
   * @param host The agent's host.
   * @returns Returns the key, or null while the agent has neither a folder nor a repository.
   */
  public keyOf(host: AgentHost): string | null {
    const tab: Tab | undefined =
      host.tabId === null
        ? undefined
        : this.tabs.tabs().find((each: Tab): boolean => each.id === host.tabId);
    const place: string | undefined = tab?.resourceKey ?? host.board?.()?.repository;
    return place === undefined ? null : `${host.surface}|${tab?.type ?? 'panel'}|${place}`;
  }

  /**
   * Gets the tab last in front in an agent's group. Read reactively.
   * @param key The agent's key (see {@link keyOf}).
   * @returns Returns the tab, the conversation until another is remembered.
   */
  public tabOf(key: string): AgentGroupTab {
    return this.entryOf(key)?.tab ?? 'conversation';
  }

  /**
   * Remembers the tab in front in an agent's group.
   * @param key The agent's key (see {@link keyOf}).
   * @param tab The tab.
   */
  public setTab(key: string, tab: AgentGroupTab): void {
    if (this.tabOf(key) !== tab) {
      this.keep(key, { tab: tab === 'conversation' ? undefined : tab });
    }
  }

  /**
   * Gets how an agent's board list is sorted and filtered. Read reactively.
   * @param key The agent's key (see {@link keyOf}).
   * @returns Returns the view, with the text filter typed this session.
   */
  public viewOf(key: string): BoardListView {
    const view: BoardListView = readBoardListView(this.entryOf(key)?.view ?? null);
    return { ...view, text: this.textOf(key)() };
  }

  /**
   * Remembers how an agent's board list is sorted and filtered: the text filter for this session, the
   * rest across launches unless it is the default.
   * @param key The agent's key (see {@link keyOf}).
   * @param view The view.
   */
  public setView(key: string, view: BoardListView): void {
    this.textOf(key).set(view.text);
    const kept: BoardListView = { ...view, text: '' };
    const current: BoardListView = readBoardListView(this.entryOf(key)?.view ?? null);
    if (JSON.stringify(kept) !== JSON.stringify(current)) {
      const same: boolean = JSON.stringify(kept) === JSON.stringify(DEFAULT_BOARD_LIST_VIEW);
      this.keep(key, { view: same ? undefined : kept });
    }
  }

  /**
   * Gets what is kept of an agent's board, if anything.
   * @param key The agent's key.
   * @returns Returns the entry, or undefined when nothing differs from the defaults.
   */
  private entryOf(key: string): RememberedBoard | undefined {
    const boards: Readonly<Record<string, RememberedBoard>> = this.stored();
    return Object.hasOwn(boards, key) ? boards[key] : undefined;
  }

  /**
   * Gets what is kept of every agent's board, or nothing when what is on disk is not a record of them.
   * @returns Returns the entries, by key.
   */
  private stored(): Readonly<Record<string, RememberedBoard>> {
    const boards: unknown = this.boards();
    return typeof boards === 'object' && boards !== null && !Array.isArray(boards)
      ? (boards as Readonly<Record<string, RememberedBoard>>)
      : {};
  }

  /**
   * Gets the text filter typed for an agent's board this session.
   * @param key The agent's key.
   * @returns Returns the shared, writable value.
   */
  private textOf(key: string): WritableSignal<string> {
    return untracked((): WritableSignal<string> =>
      this.remembered.forSession<string>(`missionControl.board.${key}.text`, ''),
    );
  }

  /**
   * Changes what is kept of an agent's board, dropping the entry once nothing in it differs from the
   * defaults, and the least recently changed entries past {@link MAX_REMEMBERED_BOARDS}.
   * @param key The agent's key.
   * @param change What changes; an undefined field goes back to its default.
   */
  private keep(key: string, change: Omit<RememberedBoard, 'at'>): void {
    const merged: RememberedBoard = { ...this.entryOf(key), ...change, at: Date.now() };
    // The entry changed now goes first, so it is kept over another changed in the same millisecond.
    const next: Record<string, RememberedBoard> = {};
    if (merged.tab !== undefined || merged.view !== undefined) {
      next[key] = {
        ...(merged.tab === undefined ? {} : { tab: merged.tab }),
        ...(merged.view === undefined ? {} : { view: merged.view }),
        at: merged.at,
      };
    }
    for (const [each, entry] of Object.entries(this.stored())) {
      if (each !== key) {
        next[each] = entry;
      }
    }
    const kept: readonly string[] = Object.keys(next)
      .sort((left: string, right: string): number => (next[right].at || 0) - (next[left].at || 0))
      .slice(0, MAX_REMEMBERED_BOARDS);
    this.boards.set(
      Object.fromEntries(kept.map((each: string): [string, RememberedBoard] => [each, next[each]])),
    );
  }
}
