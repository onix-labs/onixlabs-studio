import { Injector, signal, Signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import type { AgentSurface } from '@shared/api/ai-types';
import { Agent } from '@shared/angular/services/agent/agent';
import {
  AGENT_HOST,
  AgentHost,
  AgentHosts,
  WindowAgentHosts,
} from '@shared/angular/services/agent-hosts/agent-hosts';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { Settings } from '@shared/angular/services/settings/settings';
import { TileScrollMode } from '@shared/angular/services/settings/settings-registry';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { DockLane, SplitNode, StackNode } from '@shared/angular/services/dock-layout/dock-node';
import { findLanes } from '@shared/angular/services/dock-layout/dock-tree';
import { SHELL_WINDOW } from '@shared/angular/services/tabs/tabs';
import {
  MissionControl,
  MissionControlState,
} from '@features/mission-control/angular/mission-control/mission-control';
import { MissionControlBoards } from '@features/mission-control/angular/mission-control/mission-control-boards';
import { Board, DEFAULT_BOARD_COLUMNS } from '@shared/angular/services/agent-board/agent-board';
import { MissionControlView } from './mission-control-view';

/**
 * The view internals the tests reach into. `injectorFor` and `tileInputs` are protected on the
 * component; the tests read them through this shape rather than rendering the heavy tile tree.
 */
interface ViewInternals {
  injectorFor(host: AgentHost): Injector;
  readonly tileInputs: Signal<Record<string, unknown>>;
  readonly lanes: Signal<readonly DockLane[]>;
  rememberWidths(row: SplitNode | null): void;
  rememberTabs(row: SplitNode | null): void;
}

/**
 * Creates a fake live host carrying distinct agent and conversation identities, so the per-host
 * injector's resolution can be asserted.
 * @param id The host id.
 * @returns Returns the fake host.
 */
function makeHost(id: string): AgentHost {
  const host: unknown = {
    id,
    tabId: `tab-${id}`,
    label: signal<string>(id),
    surface: 'agent' as AgentSurface,
    agent: {
      name: `${id}-agent`,
      isRunning: signal<boolean>(false),
      items: signal<readonly unknown[]>([{}]),
    },
    conversation: { name: `${id}-conversation` },
    isActive: signal<boolean>(false),
  };
  return host as AgentHost;
}

/**
 * Creates a fake live host whose repository has a board, so its group has a Board tab.
 * @param id The host id.
 * @param repository The repository the board is for, which its choices are remembered by.
 * @returns Returns the fake host.
 */
function makeBoardHost(id: string, repository: string): AgentHost {
  const board: Board = { repository, columns: DEFAULT_BOARD_COLUMNS, cards: [] };
  return { ...makeHost(id), board: signal<Board | null>(board) };
}

describe('MissionControlView', () => {
  let fixture: ComponentFixture<MissionControlView>;
  let view: ViewInternals;
  let hosts: WritableSignal<readonly AgentHost[]>;
  let state: MissionControlState;

  beforeEach(() => {
    hosts = signal<readonly AgentHost[]>([]);
    const scrollMode: WritableSignal<TileScrollMode> = signal<TileScrollMode>('into-view');
    TestBed.configureTestingModule({
      imports: [MissionControlView],
      providers: [
        {
          provide: AgentHosts,
          useValue: { inWindow: (): Partial<WindowAgentHosts> => ({ hosts }) },
        },
        {
          provide: Settings,
          useValue: {
            missionControlTileScrollMode: scrollMode,
            value: (): Signal<unknown> => signal<unknown>(undefined),
          },
        },
      ],
    });
    // Created but never change-detected: the constructor's logic runs without mounting the tile tree
    // (which would pull in the mirror AgentChat and the rail's dependencies).
    fixture = TestBed.createComponent(MissionControlView);
    fixture.componentRef.setInput('tabId', 'mc-tab');
    view = fixture.componentInstance as unknown as ViewInternals;
    state = TestBed.inject(MissionControl).inWindow(TestBed.inject(SHELL_WINDOW));
    state.setHideEmpty(false);
  });

  it('should create', () => {
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('injectorFor_isCachedPerHost_soTilesAreNotRebuiltEachChangeDetection', () => {
    const host: AgentHost = makeHost('h1');

    const first: Injector = view.injectorFor(host);
    const second: Injector = view.injectorFor(host);

    expect(second).toBe(first);
  });

  it('injectorFor_givesADistinctInjectorPerHost', () => {
    const injectorA: Injector = view.injectorFor(makeHost('h1'));
    const injectorB: Injector = view.injectorFor(makeHost('h2'));

    expect(injectorA).not.toBe(injectorB);
  });

  it('injectorFor_providesTheHostsOwnAgent_conversation_andHandle', () => {
    const host: AgentHost = makeHost('h1');

    const injector: Injector = view.injectorFor(host);

    // The tile drives the very same instances as the origin, not copies.
    expect(injector.get(Agent)).toBe(host.agent);
    expect(injector.get(AgentConversation)).toBe(host.conversation);
    expect(injector.get(AGENT_HOST)).toBe(host);
  });

  it('tileInputs_forwardWhetherMissionControlIsTheActiveTab', () => {
    // Default: not the active tab.
    expect(view.tileInputs()).toEqual({ active: false });

    fixture.componentRef.setInput('isActive', true);
    expect(view.tileInputs()).toEqual({ active: true });
  });
  describe('lanes (#1689)', () => {
    it('withNoAgent_isTheEmptyLane', () => {
      expect(view.lanes()).toEqual([{ panels: ['no-agents'] }]);
    });

    it('areOnePerAgentShown_inOrder', () => {
      hosts.set([makeHost('a'), makeHost('b')]);

      expect(view.lanes()).toEqual([{ panels: ['agent:a'] }, { panels: ['agent:b'] }]);
    });

    it('leaveOutAHiddenAgent_andAreTheEmptyLaneWhenEveryAgentIs', () => {
      hosts.set([makeHost('a'), makeHost('b')]);

      state.setHostHidden('a', true);
      expect(view.lanes()).toEqual([{ panels: ['agent:b'] }]);

      state.setHideIdle(true);
      expect(view.lanes()).toEqual([{ panels: ['no-agents'] }]);
    });

    it('carryTheWidthAnAgentsGroupWasDraggedTo', () => {
      hosts.set([makeHost('a'), makeHost('b')]);

      state.setWidth('tab-b', 520);

      expect(view.lanes()).toEqual([{ panels: ['agent:a'] }, { panels: ['agent:b'], size: 520 }]);
    });

    it('aWidthADividerGives_isRememberedForTheAgent', () => {
      hosts.set([makeHost('a'), makeHost('b')]);
      const dock: DockState = fixture.debugElement.injector.get(DockState);
      dock.setLanes([{ panels: ['agent:a'], size: 610 }, { panels: ['agent:b'] }]);

      view.rememberWidths(findLanes(dock.layout()));

      expect(state.widthOf('tab-a')).toBe(610);
      expect(state.widthOf('tab-b')).toBeUndefined();
    });
  });

  describe('the tab in front (#1684)', () => {
    let dock: DockState;
    let boards: MissionControlBoards;

    /**
     * Gets the lanes the dock holds, as stacks.
     * @returns Returns the stacks.
     */
    function stacks(): readonly StackNode[] {
      return (findLanes(dock.layout())?.children ?? []) as StackNode[];
    }

    /**
     * Lays the agents' groups out as the view would, then lets the view read them.
     */
    function layOut(): void {
      dock.setLanes(view.lanes());
      view.rememberTabs(findLanes(dock.layout()));
    }

    beforeEach(() => {
      dock = fixture.debugElement.injector.get(DockState);
      boards = TestBed.inject(MissionControlBoards);
    });

    it('isRemembered_perAgent_asTheUserPutsItInFront', () => {
      const repository: string = `spec/remember-${Date.now()}`;
      hosts.set([makeBoardHost('a', repository), makeHost('b')]);
      layOut();

      expect(view.lanes()[0].panels).toEqual(['agent:a', 'board:a']);
      expect(boards.tabOf(`agent|panel|${repository}`)).toBe('conversation');

      dock.setActive(stacks()[0].id, 'board:a');
      view.rememberTabs(findLanes(dock.layout()));
      expect(boards.tabOf(`agent|panel|${repository}`)).toBe('board');

      dock.setActive(stacks()[0].id, 'agent:a');
      view.rememberTabs(findLanes(dock.layout()));
      expect(boards.tabOf(`agent|panel|${repository}`)).toBe('conversation');
    });

    it('isPutInFront_whenTheGroupGainsItsBoardTab_andAgainWhenTheAgentIsShownAgain', () => {
      const repository: string = `spec/restore-${Date.now()}`;
      boards.setTab(`agent|panel|${repository}`, 'board');
      hosts.set([makeBoardHost('a', repository)]);
      layOut();

      expect(stacks()[0].active).toBe('board:a');

      state.setHostHidden('a', true);
      layOut();
      state.setHostHidden('a', false);
      layOut();

      expect(stacks()[0].active).toBe('board:a');
      expect(boards.tabOf(`agent|panel|${repository}`)).toBe('board');
    });

    it('isKeptApart_forTwoAgentsWorkingInOneFolder', () => {
      const repository: string = `spec/apart-${Date.now()}`;
      const editor: AgentHost = {
        ...makeBoardHost('b', repository),
        surface: 'editor',
      };
      hosts.set([makeBoardHost('a', repository), editor]);
      layOut();

      dock.setActive(stacks()[0].id, 'board:a');
      view.rememberTabs(findLanes(dock.layout()));

      expect(boards.keyOf(hosts()[0])).not.toBe(boards.keyOf(editor));
      expect(boards.tabOf(boards.keyOf(hosts()[0])!)).toBe('board');
      expect(boards.tabOf(boards.keyOf(editor)!)).toBe('conversation');
    });
  });
});
