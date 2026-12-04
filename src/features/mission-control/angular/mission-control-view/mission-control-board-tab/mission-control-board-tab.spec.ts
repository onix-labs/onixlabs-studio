import { Signal, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { SAMPLE_BOARD } from '@shared/angular/services/agent-board/sample-board';
import {
  BoardListView,
  DEFAULT_BOARD_LIST_VIEW,
} from '@shared/angular/services/agent-board/board-list-view';
import { AgentBoardList } from '@shared/angular/components/agent-board/agent-board-list/agent-board-list';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { MissionControlBoards } from '@features/mission-control/angular/mission-control/mission-control-boards';
import { MissionControlBoardTab } from './mission-control-board-tab';

/**
 * Shows an agent's Board tab.
 * @param repository The repository the agent's board is for.
 * @returns Returns the tab.
 */
function showTab(repository: string): ComponentFixture<MissionControlBoardTab> {
  const fixture: ComponentFixture<MissionControlBoardTab> =
    TestBed.createComponent(MissionControlBoardTab);
  fixture.componentRef.setInput('host', {
    tabId: null,
    surface: 'agent',
    board: signal<Board | null>({ ...SAMPLE_BOARD, repository }),
  });
  fixture.detectChanges();
  return fixture;
}

/**
 * Gets the list a Board tab shows.
 * @param fixture The tab.
 * @returns Returns the list.
 */
function listOf(fixture: ComponentFixture<MissionControlBoardTab>): AgentBoardList {
  return fixture.debugElement.query(
    (node: { componentInstance: unknown }): boolean =>
      node.componentInstance instanceof AgentBoardList,
  ).componentInstance as AgentBoardList;
}

describe('MissionControlBoardTab (#1684)', () => {
  it('keepsTheBoardCurrent_whileItIsShown', () => {
    const calls: string[] = [];
    const host: unknown = {
      board: signal<Board | null>(SAMPLE_BOARD),
      attachBoard: (shown: Signal<boolean>): (() => void) => {
        calls.push(`attach ${shown()}`);
        return (): void => void calls.push('detach');
      },
    };
    const fixture: ComponentFixture<MissionControlBoardTab> =
      TestBed.createComponent(MissionControlBoardTab);
    fixture.componentRef.setInput('host', host);
    fixture.componentRef.setInput('active', true);
    fixture.detectChanges();

    // Shown while Mission Control is in front (#1679).
    expect(calls).toEqual(['attach true']);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('app-agent-board-list'),
    ).not.toBeNull();

    fixture.destroy();
    expect(calls).toEqual(['attach true', 'detach']);
  });

  it('keepsHowTheListIsSortedAndFiltered_perAgent_forTheNextTimeItIsShown', () => {
    const repository: string = `spec/view-${Date.now()}`;
    const chosen: BoardListView = {
      ...DEFAULT_BOARD_LIST_VIEW,
      sort: 'worker',
      needsYouOnly: true,
      text: 'paste',
    };
    const first: ComponentFixture<MissionControlBoardTab> = showTab(repository);
    listOf(first).view.set(chosen);
    first.detectChanges();
    first.destroy();

    const key: string = `agent|panel|${repository}`;
    expect(TestBed.inject(MissionControlBoards).viewOf(key)).toEqual(chosen);
    // The text filter is kept for the session only: what is stored across launches leaves it out.
    const stored: Readonly<Record<string, { readonly view?: BoardListView }>> = TestBed.inject(
      RememberedState,
    ).acrossLaunches<Readonly<Record<string, { readonly view?: BoardListView }>>>(
      'missionControl.boards',
      {},
    )();
    expect(stored[key]?.view).toEqual({ ...chosen, text: '' });
    expect(listOf(showTab(repository)).view()).toEqual(chosen);
    expect(listOf(showTab(`${repository}-other`)).view()).toEqual(DEFAULT_BOARD_LIST_VIEW);
  });
});
