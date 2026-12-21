import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Agent } from '@shared/angular/services/agent/agent';
import { AGENT_HOST, AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import {
  MissionControl,
  MissionControlState,
} from '@features/mission-control/angular/mission-control/mission-control';
import { MissionControlTiles } from '../mission-control-tiles';
import { MissionControlAgentTile } from './mission-control-agent-tile';

/**
 * The tile's derived state read by the tests.
 */
interface TileState {
  readonly focusOpen: () => boolean;
}

/**
 * What a test works with.
 */
interface SetUp {
  readonly fixture: ComponentFixture<MissionControlAgentTile>;
  readonly state: MissionControlState;
  readonly registered: string[];
}

/**
 * Builds a tile for a host, created but not change-detected, so the mirror body (and its heavy child
 * tree) is never mounted: only the tile's own wiring is exercised.
 * @returns Returns the tile, the Mission Control state it reports to, and the ids it registered.
 */
function setUp(): SetUp {
  const agent: unknown = {
    isRunning: signal<boolean>(false),
    items: signal<readonly unknown[]>([]),
  };
  const host: unknown = {
    id: 'host-1',
    tabId: null,
    label: signal<string>('Alpha'),
    surface: 'agent',
    agent,
    conversation: {},
  };
  const conversation: Partial<AgentConversation> = {
    currentId: signal<string | null>(null),
    tailRequest: signal<number>(0),
  };
  const state: MissionControlState = new MissionControlState();
  const registered: string[] = [];
  const tiles: Partial<MissionControlTiles> = {
    register: (id: string): (() => void) => {
      registered.push(id);
      return (): void => undefined;
    },
  };
  TestBed.configureTestingModule({
    imports: [MissionControlAgentTile],
    providers: [
      { provide: AGENT_HOST, useValue: host as AgentHost },
      { provide: Agent, useValue: agent },
      { provide: AgentConversation, useValue: conversation },
      { provide: MissionControl, useValue: { inWindow: (): MissionControlState => state } },
      { provide: Tabs, useValue: { get: (): undefined => undefined } },
      { provide: MissionControlTiles, useValue: tiles },
    ],
  });
  return { fixture: TestBed.createComponent(MissionControlAgentTile), state, registered };
}

describe('MissionControlAgentTile', () => {
  it('registers_soTheAgentsListCanRevealIt', () => {
    const { registered } = setUp();

    expect(registered).toEqual(['host-1']);
  });

  it('focus_whileItRestsInTheTile_isReported_untilItLeaves', () => {
    const { fixture, state } = setUp();
    const element: HTMLElement = fixture.nativeElement as HTMLElement;

    element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(state.focusWithin()).toBe('host-1');

    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    expect(state.focusWithin()).toBeNull();
  });

  it('focus_movingBetweenItsOwnChildren_isNotLeaving', () => {
    const { fixture, state } = setUp();
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    const child: HTMLElement = document.createElement('button');
    element.appendChild(child);

    element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: child }));

    expect(state.focusWithin()).toBe('host-1');
  });

  it('focus_movingToItsHeaderInTheGroupsTitleBar_isNotLeaving', () => {
    const { fixture, state } = setUp();
    const group: HTMLElement = document.createElement('app-dock-tab-group');
    const header: HTMLElement = document.createElement('button');
    group.append(header, fixture.nativeElement as HTMLElement);
    document.body.appendChild(group);
    fixture.detectChanges();
    TestBed.tick();

    (fixture.nativeElement as HTMLElement).dispatchEvent(
      new FocusEvent('focusin', { bubbles: true }),
    );
    (fixture.nativeElement as HTMLElement).dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: header }),
    );

    expect(state.focusWithin()).toBe('host-1');
    group.remove();
  });

  it('destroyed_withFocusInIt_reportsFocusGone', () => {
    const { fixture, state } = setUp();
    (fixture.nativeElement as HTMLElement).dispatchEvent(
      new FocusEvent('focusin', { bubbles: true }),
    );

    fixture.destroy();

    expect(state.focusWithin()).toBeNull();
  });

  it('focusPopUp_followsWhichAgentIsInIt', () => {
    const { fixture, state } = setUp();
    const tile: TileState = fixture.componentInstance as unknown as TileState;
    expect(tile.focusOpen()).toBe(false);

    state.setFocused('host-1');
    expect(tile.focusOpen()).toBe(true);

    state.setFocused('host-2');
    expect(tile.focusOpen()).toBe(false);
  });
});
