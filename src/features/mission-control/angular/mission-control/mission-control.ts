import { Service, signal, Signal, WritableSignal } from '@angular/core';
import type { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';

/**
 * One window's Mission Control view state (#1587): the width the user dragged each agent's group to
 * (keyed so an agent keeps its width while it is hidden and shown again), which run states are shown,
 * which agent the user is working in, and which is in the focus pop-up. The view, its agents' groups and
 * its contextual ribbon (mounted by the shell in a different injector branch) share it through
 * {@link MissionControl.inWindow}. The live agent list itself lives in
 * {@link import('@shared/angular/services/agent-hosts/agent-hosts').AgentHosts}.
 */
export class MissionControlState {
  /**
   * Holds the width each agent's group was dragged to, keyed by agent key (#1689). An agent with no entry
   * shares the room with the others.
   */
  private readonly widthMap: WritableSignal<ReadonlyMap<string, number>> = signal<
    ReadonlyMap<string, number>
  >(new Map<string, number>());

  /**
   * Holds the id of the host keyboard focus rests in, or null when it rests in none.
   */
  private readonly focusWithinState: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the id of the host shown in the focus pop-up, or null when it is closed.
   */
  private readonly focusedState: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether empty agent tiles (no conversation, not running) are hidden. On by default: an empty
   * column has nothing to watch, so Mission Control opens on the agents that do.
   */
  private readonly hideEmptyState: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Holds whether idle agent tiles (a settled conversation awaiting the next prompt) are hidden.
   */
  private readonly hideIdleState: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds whether working agent tiles (a run in flight) are hidden.
   */
  private readonly hideWorkingState: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the ids of the hosts the user has manually hidden, keyed by host id (the stable id shared by
   * the rail rows and the tiles). Manual hiding is OR-ed with the blanket toggles: an agent is hidden
   * when the user has hidden it, or when Hide Empty, Hide Idle or Hide Working catches it.
   */
  private readonly hiddenHostsState: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Gets whether empty agent tiles are hidden.
   */
  public readonly hideEmpty: Signal<boolean> = this.hideEmptyState.asReadonly();

  /**
   * Gets whether idle agent tiles are hidden.
   */
  public readonly hideIdle: Signal<boolean> = this.hideIdleState.asReadonly();

  /**
   * Gets whether working agent tiles are hidden.
   */
  public readonly hideWorking: Signal<boolean> = this.hideWorkingState.asReadonly();

  /**
   * Gets the set of host ids the user has manually hidden.
   */
  public readonly hiddenHosts: Signal<ReadonlySet<string>> = this.hiddenHostsState.asReadonly();

  /**
   * Gets the id of the host keyboard focus rests in, which Hide Empty spares.
   */
  public readonly focusWithin: Signal<string | null> = this.focusWithinState.asReadonly();

  /**
   * Gets the id of the host shown in the focus pop-up, or null when it is closed.
   */
  public readonly focused: Signal<string | null> = this.focusedState.asReadonly();

  /**
   * Gets the width, in pixels, an agent's group was dragged to.
   * @param key The agent's stable key.
   * @returns Returns the width, or undefined when the group shares the room with the others.
   */
  public widthOf(key: string): number | undefined {
    return this.widthMap().get(key);
  }

  /**
   * Remembers the width an agent's group was dragged to, leaving the map untouched when it is already
   * that, so the groups are not laid out again for nothing.
   * @param key The agent's stable key.
   * @param width The width in pixels.
   */
  public setWidth(key: string, width: number): void {
    const rounded: number = Math.round(width);
    if (this.widthMap().get(key) === rounded) {
      return;
    }
    this.widthMap.update((current: ReadonlyMap<string, number>): ReadonlyMap<string, number> => {
      const next: Map<string, number> = new Map<string, number>(current);
      next.set(key, rounded);
      return next;
    });
  }

  /**
   * Forgets every width the groups were dragged to, so they share the room again.
   */
  public resetWidths(): void {
    this.widthMap.set(new Map<string, number>());
  }

  /**
   * Records whether keyboard focus rests in a host's group.
   * @param id The host id.
   * @param within Whether focus rests in it.
   */
  public setFocusWithin(id: string, within: boolean): void {
    if (within) {
      this.focusWithinState.set(id);
    } else if (this.focusWithinState() === id) {
      this.focusWithinState.set(null);
    }
  }

  /**
   * Shows a host in the focus pop-up, or closes it.
   * @param id The host id, or null to close the pop-up.
   */
  public setFocused(id: string | null): void {
    this.focusedState.set(id);
  }

  /**
   * Sets whether empty agent tiles are hidden.
   * @param value Whether to hide empty tiles.
   */
  public setHideEmpty(value: boolean): void {
    this.hideEmptyState.set(value);
  }

  /**
   * Sets whether idle agent tiles are hidden.
   * @param value Whether to hide idle tiles.
   */
  public setHideIdle(value: boolean): void {
    this.hideIdleState.set(value);
  }

  /**
   * Sets whether working agent tiles are hidden.
   * @param value Whether to hide working tiles.
   */
  public setHideWorking(value: boolean): void {
    this.hideWorkingState.set(value);
  }

  /**
   * Determines whether an agent is hidden, its group taken out of the row until it is shown again: the
   * user has hidden it, or a blanket toggle catches its run state, empty, idle or working.
   *
   * The conditions are OR-ed: the per-agent hide toggle hides an agent outright, independently of the
   * blanket Hide Empty, Hide Idle and Hide Working toggles. The three run states partition every agent —
   * empty (nothing said), idle (a settled conversation), working (a run in flight) — so the toggles
   * compose: pressing all three empties the view, and pressing Hide Idle and Hide Empty together leaves
   * exactly the agents currently doing something. Hide Empty spares the agent the user is working in
   * ({@link focusWithin}): New chat empties the transcript, and hiding the group out from under the button
   * just clicked is the bug this avoids, while every other empty agent is decluttered as usual. The manual
   * hide carries no such exemption: it is the user's explicit choice.
   * @param host The agent's host.
   * @returns Returns true when it is hidden.
   */
  public hides(host: AgentHost): boolean {
    const running: boolean = host.agent.isRunning();
    const said: boolean = host.agent.items().length > 0;
    return (
      this.hiddenHostsState().has(host.id) ||
      (said && !running && this.hideIdleState()) ||
      (running && this.hideWorkingState()) ||
      (!said && !running && this.hideEmptyState() && this.focusWithinState() !== host.id)
    );
  }

  /**
   * Gets whether the user has manually hidden the given host.
   * @param id The host id.
   * @returns Returns true when the host is manually hidden.
   */
  public isHostHidden(id: string): boolean {
    return this.hiddenHostsState().has(id);
  }

  /**
   * Sets whether the given host is manually hidden, leaving the set untouched when already in the
   * desired state so unrelated tiles do not recompute.
   * @param id The host id.
   * @param value Whether to hide the host.
   */
  public setHostHidden(id: string, value: boolean): void {
    this.hiddenHostsState.update((current: ReadonlySet<string>): ReadonlySet<string> => {
      if (current.has(id) === value) {
        return current;
      }
      const next: Set<string> = new Set<string>(current);
      if (value) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  /**
   * Toggles whether the given host is manually hidden.
   * @param id The host id.
   */
  public toggleHostHidden(id: string): void {
    this.setHostHidden(id, !this.hiddenHostsState().has(id));
  }
}

/**
 * Holds each Studio window's Mission Control state (#1587). There is one Mission Control per window,
 * showing that window's agents, so each keeps its own filters, hidden agents and column widths.
 */
@Service()
export class MissionControl {
  /**
   * Holds the state of each window's Mission Control, by window id.
   */
  private readonly states: Map<string, MissionControlState> = new Map<
    string,
    MissionControlState
  >();

  /**
   * Gets a window's Mission Control state, made the first time it is asked for.
   * @param windowId The window's identifier.
   * @returns Returns the window's state.
   */
  public inWindow(windowId: string): MissionControlState {
    let state: MissionControlState | undefined = this.states.get(windowId);
    if (state === undefined) {
      state = new MissionControlState();
      this.states.set(windowId, state);
    }
    return state;
  }
}
