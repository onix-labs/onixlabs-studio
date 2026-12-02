import { signal, WritableSignal } from '@angular/core';
import { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { MissionControl, MissionControlState } from './mission-control';

/**
 * A host whose run state the tests drive.
 */
interface HostKnobs {
  readonly host: AgentHost;
  readonly running: WritableSignal<boolean>;
  readonly items: WritableSignal<readonly unknown[]>;
}

/**
 * Builds a host whose agent's run state and transcript the returned knobs drive.
 * @param id The host id.
 * @returns Returns the host and its knobs.
 */
function hostOf(id: string): HostKnobs {
  const running: WritableSignal<boolean> = signal<boolean>(false);
  const items: WritableSignal<readonly unknown[]> = signal<readonly unknown[]>([]);
  const host: unknown = { id, agent: { isRunning: running, items } };
  return { host: host as AgentHost, running, items };
}

describe('MissionControlState', () => {
  let state: MissionControlState;
  let alpha: HostKnobs;

  beforeEach(() => {
    state = new MissionControlState();
    state.setHideEmpty(false);
    alpha = hostOf('alpha');
  });

  describe('hides', () => {
    it('whenEmpty_followsHideEmpty', () => {
      expect(state.hides(alpha.host)).toBe(false);

      state.setHideEmpty(true);

      expect(state.hides(alpha.host)).toBe(true);
    });

    it('whenIdle_followsHideIdle', () => {
      alpha.items.set([{}]);
      expect(state.hides(alpha.host)).toBe(false);

      state.setHideIdle(true);

      expect(state.hides(alpha.host)).toBe(true);
    });

    it('whenWorking_followsHideWorking_andNeitherOfTheOthers', () => {
      // The three run-state toggles partition the agents, so each catches only its own state.
      alpha.running.set(true);
      alpha.items.set([{}]);
      state.setHideEmpty(true);
      state.setHideIdle(true);
      expect(state.hides(alpha.host)).toBe(false);

      state.setHideWorking(true);

      expect(state.hides(alpha.host)).toBe(true);
    });

    it('whenIdleOrEmpty_isUntouchedByHideWorking', () => {
      state.setHideWorking(true);
      expect(state.hides(alpha.host)).toBe(false);

      alpha.items.set([{}]);

      expect(state.hides(alpha.host)).toBe(false);
    });

    it('whenHiddenByHand_hidesEvenWhileWorking', () => {
      alpha.running.set(true);

      state.setHostHidden('alpha', true);

      expect(state.hides(alpha.host)).toBe(true);
    });

    it('whenEmptyAndFocusRestsInIt_isSparedByHideEmpty_untilFocusLeaves', () => {
      // New chat empties the transcript while focus is still in the group, so Hide Empty must not make
      // it vanish out from under the button just clicked.
      state.setHideEmpty(true);
      state.setFocusWithin('alpha', true);
      expect(state.hides(alpha.host)).toBe(false);

      state.setFocusWithin('alpha', false);

      expect(state.hides(alpha.host)).toBe(true);
    });

    it('whenHiddenByHand_isNotSparedByFocus', () => {
      state.setFocusWithin('alpha', true);

      state.setHostHidden('alpha', true);

      expect(state.hides(alpha.host)).toBe(true);
    });
  });

  describe('focus within', () => {
    it('leavingAnotherHost_keepsTheOneItRestsIn', () => {
      state.setFocusWithin('alpha', true);

      state.setFocusWithin('beta', false);

      expect(state.focusWithin()).toBe('alpha');
    });
  });

  describe('widths', () => {
    it('anAgentNeverDragged_hasNone', () => {
      expect(state.widthOf('tab-1')).toBeUndefined();
    });

    it('aWidthSet_isRemembered_rounded', () => {
      state.setWidth('tab-1', 512.4);

      expect(state.widthOf('tab-1')).toBe(512);
    });

    it('resetWidths_forgetsThemAll', () => {
      state.setWidth('tab-1', 512);
      state.setWidth('tab-2', 600);

      state.resetWidths();

      expect(state.widthOf('tab-1')).toBeUndefined();
      expect(state.widthOf('tab-2')).toBeUndefined();
    });
  });

  it('focused_followsWhatIsShownInThePopUp', () => {
    state.setFocused('alpha');
    expect(state.focused()).toBe('alpha');

    state.setFocused(null);

    expect(state.focused()).toBeNull();
  });
});

describe('MissionControl', () => {
  it('inWindow_givesEachWindowItsOwnState', () => {
    const missionControl: MissionControl = new MissionControl();

    expect(missionControl.inWindow('a')).toBe(missionControl.inWindow('a'));
    expect(missionControl.inWindow('a')).not.toBe(missionControl.inWindow('b'));
  });
});
