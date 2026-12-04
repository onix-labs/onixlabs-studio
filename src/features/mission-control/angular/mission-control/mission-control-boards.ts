import { inject, Service, untracked, WritableSignal } from '@angular/core';
import type { AgentHost } from '@shared/angular/services/agent-hosts/agent-hosts';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';

/**
 * Names the tab in front in an agent's group (#1684): its conversation, or its repository's board.
 */
export type AgentGroupTab = 'conversation' | 'board';

/**
 * Remembers, across launches, how each agent's Board tab in Mission Control was left (#1684): whether the
 * board or the conversation was in front, and how the board's list was sorted and filtered. An agent's
 * host is made afresh each launch, so it is remembered by its workspace's folder, or by its repository
 * when it has no workspace tab: one agent per workspace, so per workspace is per agent.
 */
@Service()
export class MissionControlBoards {
  /**
   * Holds the store of remembered choices.
   */
  private readonly remembered: RememberedState = inject(RememberedState);

  /**
   * Holds the open tabs, for the folder a workspace tab is open on.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Gets the key an agent's board choices are remembered under: its workspace's folder, or its
   * repository when it has no workspace tab. Read reactively.
   * @param host The agent's host.
   * @returns Returns the key, or null while the agent has neither.
   */
  public keyOf(host: AgentHost): string | null {
    const tab: Tab | undefined =
      host.tabId === null
        ? undefined
        : this.tabs.tabs().find((each: Tab): boolean => each.id === host.tabId);
    return tab?.resourceKey ?? host.board?.()?.repository ?? null;
  }

  /**
   * Gets the tab last in front in an agent's group.
   * @param key The agent's key (see {@link keyOf}).
   * @returns Returns the shared, writable value, the conversation until another is remembered.
   */
  public tabOf(key: string): WritableSignal<AgentGroupTab> {
    return untracked((): WritableSignal<AgentGroupTab> =>
      this.remembered.acrossLaunches<AgentGroupTab>(
        `missionControl.board.${key}.tab`,
        'conversation',
      ),
    );
  }

  /**
   * Gets how an agent's board list was last sorted and filtered, as it was stored: the caller reads it
   * with `readBoardListView`, since what is on disk may be from an older Studio.
   * @param key The agent's key (see {@link keyOf}).
   * @returns Returns the shared, writable value, null until one is remembered.
   */
  public viewOf(key: string): WritableSignal<unknown> {
    // Made outside any reactive read, as the remembered value is persisted by an effect of its own.
    return untracked((): WritableSignal<unknown> =>
      this.remembered.acrossLaunches<unknown>(`missionControl.board.${key}.view`, null),
    );
  }
}
