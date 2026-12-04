import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Board, DEFAULT_BOARD_COLUMNS } from '@shared/angular/services/agent-board/agent-board';
import { DEFAULT_BOARD_LIST_VIEW } from '@shared/angular/services/agent-board/board-list-view';
import type { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { MAX_REMEMBERED_BOARDS, MissionControlBoards } from './mission-control-boards';

/**
 * Builds a fake host.
 * @param surface The tool surface its runs act on.
 * @param tabId Its tab, or null for none.
 * @param repository The repository its board is for.
 * @returns Returns the host.
 */
function host(surface: string, tabId: string | null, repository: string): AgentHost {
  const board: Board = { repository, columns: DEFAULT_BOARD_COLUMNS, cards: [] };
  return { surface, tabId, board: signal<Board | null>(board) } as unknown as AgentHost;
}

describe('MissionControlBoards (#1684)', () => {
  let boards: MissionControlBoards;
  let stored: WritableSignal<Readonly<Record<string, unknown>>>;

  beforeEach(() => {
    stored = TestBed.inject(RememberedState).acrossLaunches<Readonly<Record<string, unknown>>>(
      'missionControl.boards',
      {},
    );
    stored.set({});
    boards = TestBed.inject(MissionControlBoards);
  });

  it('keyOf_tellsApartAgentsInOneFolder_byTheirSurfaceAndTab', () => {
    const tab: Tab = TestBed.inject(Tabs).open('directory', '/work/studio');

    const workspace: string | null = boards.keyOf(host('agent', tab.id, 'onix/studio'));
    const editor: string | null = boards.keyOf(host('editor', tab.id, 'onix/studio'));
    const panel: string | null = boards.keyOf(host('agent', null, 'onix/studio'));

    expect(workspace).toBe('agent|directory|/work/studio');
    expect(new Set<string | null>([workspace, editor, panel]).size).toBe(3);
  });

  it('keepsNothing_forChoicesThatAreTheDefaults', () => {
    boards.setTab('a', 'board');
    boards.setView('a', { ...DEFAULT_BOARD_LIST_VIEW, sort: 'issue' });
    expect(Object.keys(stored())).toEqual(['a']);

    boards.setTab('a', 'conversation');
    boards.setView('a', { ...DEFAULT_BOARD_LIST_VIEW, text: 'only this session' });

    expect(stored()).toEqual({});
    expect(boards.viewOf('a').text).toBe('only this session');
  });

  it('keepsOnlyTheMostRecentlyChanged_pastItsCap', () => {
    for (let index: number = 0; index <= MAX_REMEMBERED_BOARDS; index += 1) {
      boards.setTab(`agent ${index}`, 'board');
    }

    expect(Object.keys(stored())).toHaveLength(MAX_REMEMBERED_BOARDS);
    expect(boards.tabOf(`agent ${MAX_REMEMBERED_BOARDS}`)).toBe('board');
  });

  it('readsNothing_fromAStoredValueThatIsNotARecord', () => {
    stored.set(['not', 'a', 'record'] as unknown as Readonly<Record<string, unknown>>);

    expect(boards.tabOf('a')).toBe('conversation');
    expect(boards.viewOf('a')).toEqual(DEFAULT_BOARD_LIST_VIEW);
  });
});
