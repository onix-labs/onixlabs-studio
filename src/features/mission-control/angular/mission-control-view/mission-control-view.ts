import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  input,
  InputSignal,
  OnInit,
  Signal,
  Type,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  createViewInjectorRegistrar,
  ViewInjectorRegistrar,
} from '@shared/angular/services/view-injectors/view-injector-registration';
import { Agent } from '@shared/angular/services/agent/agent';
import {
  AGENT_HOST,
  AgentHost,
  AgentHosts,
  WindowAgentHosts,
} from '@shared/angular/services/agent-hosts/agent-hosts';
import { SHELL_WINDOW } from '@shared/angular/services/tabs/tabs';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import { MissionControlPanel } from './mission-control-panel/mission-control-panel';
import { MissionControlAgentTile } from './mission-control-agent-tile/mission-control-agent-tile';
import { MissionControlAgentHeader } from './mission-control-agent-header/mission-control-agent-header';
import { DockContainer } from '@shared/angular/components/dock-layout/dock-container/dock-container';
import { DockTemplatePanel } from '@shared/angular/components/dock-layout/dock-template-panel/dock-template-panel';
import { dockProviders } from '@shared/angular/services/dock-layout/dock-providers';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { DockLane, isStackNode, SplitNode } from '@shared/angular/services/dock-layout/dock-node';
import { findLanes } from '@shared/angular/services/dock-layout/dock-tree';
import {
  createDockTabRegistrar,
  DockTabRegistrar,
} from '@shared/angular/services/dock-layout/dock-tab-registration';
import { Icon } from '@shared/angular/icons/icon';
import { DockSides } from '@shared/angular/services/dock-layout/dock-sides';
import {
  MissionControl,
  MissionControlState,
} from '@features/mission-control/angular/mission-control/mission-control';
import {
  MISSION_CONTROL_AGENTS_PANEL_ID,
  MISSION_CONTROL_DOCK_BLUEPRINT,
  MISSION_CONTROL_EMPTY_PANEL_ID,
  missionControlAgentPanelId,
  missionControlBoardPanelId,
} from '../mission-control-dock-blueprint';
import { MissionControlBoardTab } from './mission-control-board-tab/mission-control-board-tab';
import { Board } from '@shared/angular/services/agent-board/agent-board';
import { MissionControlTiles } from './mission-control-tiles';
import {
  AgentGroupTab,
  MissionControlBoards,
} from '@features/mission-control/angular/mission-control/mission-control-boards';

/**
 * The narrowest an agent's group may be, in rem (#1689): the groups share the room while it gives each at
 * least this, and the row scrolls once it does not.
 */
const LANE_MINIMUM_REM: number = 25;

/**
 * The Mission Control feature view: a single place to manage every live agent. A left
 * {@link MissionControlPanel} lists every live agent — clicking a row scrolls its group into view and
 * each row answers that agent's pending requests inline — and mirrors the permission settings. Beside it,
 * each **live agent host** ({@link AgentHosts}) shown has a group of its own in a row of lanes (#1689),
 * which share the room down to their minimum width and then scroll; a divider sets a group's width, which
 * it keeps. A group's body is a {@link MissionControlAgentTile} and its title bar a
 * {@link MissionControlAgentHeader}, both mirroring the host's live {@link Agent}/{@link AgentConversation}:
 * the view builds a per-host injector that provides those instances (and the host handle), so they drive
 * the very same session as the origin rather than a copy. A view-scoped {@link MissionControlTiles}
 * registry lets the list scroll a group into view.
 */
@Component({
  selector: 'app-mission-control-view',
  imports: [
    MissionControlBoardTab,
    DockContainer,
    DockTemplatePanel,
    MissionControlPanel,
    NgComponentOutlet,
  ],
  templateUrl: './mission-control-view.html',
  styleUrl: './mission-control-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [MissionControlTiles, ...dockProviders(MISSION_CONTROL_DOCK_BLUEPRINT)],
})
export class MissionControlView implements OnInit {
  /**
   * Holds the live hosts of the window this view is in, which the agents' groups mirror (#1587).
   */
  private readonly agentHosts: WindowAgentHosts = inject(AgentHosts).inWindow(inject(SHELL_WINDOW));

  /**
   * Holds the window's Mission Control state: which agents are hidden, and the widths their groups were
   * dragged to.
   */
  private readonly missionControl: MissionControlState = inject(MissionControl).inWindow(
    inject(SHELL_WINDOW),
  );

  /**
   * Holds the view's dock, whose lanes follow the agents shown.
   */
  private readonly dockState: DockState = inject(DockState);

  /**
   * Holds the view-scoped registry that scrolls an agent's group into view, and the room it makes to.
   */
  private readonly tiles: MissionControlTiles = inject(MissionControlTiles);

  /**
   * Holds what is remembered of each agent's board: here, which tab was in front in its group.
   */
  private readonly boards: MissionControlBoards = inject(MissionControlBoards);

  /**
   * Holds the ids of the hosts whose group has been given the tab remembered for it since it last came
   * into the row, after which the tab in front is what is remembered. Until then, the group's first tab
   * being in front says only that the group is new.
   */
  private readonly restoredTabs: Set<string> = new Set<string>();

  /**
   * Holds the settings, for the scroll mode a reveal follows.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the view's injector, the parent of each agent's per-host injector.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Caches one injector per live host, so a group is not torn down and rebuilt every change detection.
   * Weakly keyed so an unregistered host's injector is collected with it.
   */
  private readonly injectors: WeakMap<AgentHost, Injector> = new WeakMap<AgentHost, Injector>();

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Exposes the sides a panel may dock to to the template.
   */
  protected readonly DockSides: typeof DockSides = DockSides;

  /**
   * Gets the identifier of the panel listing the agents.
   */
  protected readonly agentsPanel: string = MISSION_CONTROL_AGENTS_PANEL_ID;

  /**
   * Gets the identifier of the lane shown when no agent is.
   */
  protected readonly emptyPanel: string = MISSION_CONTROL_EMPTY_PANEL_ID;

  /**
   * Gets the narrowest an agent's group may be, in rem.
   */
  protected readonly laneMinimum: number = LANE_MINIMUM_REM;

  /**
   * Registers this tab's dock. Finalised in {@link ngOnInit} once the tab id is readable.
   */
  private readonly dockTab: DockTabRegistrar = createDockTabRegistrar();

  /**
   * Gets the body component the outlet mounts per host, exposed for the template.
   */
  protected readonly Tile: Type<MissionControlAgentTile> = MissionControlAgentTile;

  /**
   * Gets the header component the outlet mounts per host, exposed for the template.
   */
  protected readonly Header: Type<MissionControlAgentHeader> = MissionControlAgentHeader;

  /**
   * Gets the identifier of the Mission Control tab.
   */
  public readonly tabId: InputSignal<string> = input.required<string>();

  /**
   * Gets a value indicating whether the Mission Control tab is the active tab.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the window's live agent hosts.
   */
  protected readonly hosts: Signal<readonly AgentHost[]> = this.agentHosts.hosts;

  /**
   * Gets the live agent hosts shown, one group each: every one the user has not hidden, and that no
   * blanket toggle catches.
   */
  protected readonly shownHosts: Signal<readonly AgentHost[]> = computed((): readonly AgentHost[] =>
    this.hosts().filter((host: AgentHost): boolean => !this.missionControl.hides(host)),
  );

  /**
   * Gets the lanes the dock shows: one per agent shown, at the width its group was dragged to, or the
   * empty lane when there is none.
   */
  private readonly lanes: Signal<readonly DockLane[]> = computed((): readonly DockLane[] => {
    const shown: readonly AgentHost[] = this.shownHosts();
    if (shown.length === 0) {
      return [{ panels: [MISSION_CONTROL_EMPTY_PANEL_ID] }];
    }
    return shown.map((host: AgentHost): DockLane => {
      const width: number | undefined = this.missionControl.widthOf(keyOf(host));
      return {
        panels: [
          missionControlAgentPanelId(host.id),
          ...(this.boardOf(host) === null ? [] : [missionControlBoardPanelId(host.id)]),
        ],
        ...(width === undefined ? {} : { size: width }),
      };
    });
  });

  /**
   * Gets the inputs passed to every tile: whether Mission Control is the active tab, so mirrors follow
   * the tail while on screen.
   */
  protected readonly tileInputs: Signal<Record<string, unknown>> = computed(
    (): Record<string, unknown> => ({ active: this.isActive() }),
  );

  /**
   * Publishes this view's injector while it is active, so the status strip mounts Mission Control's
   * status (#882) inside it.
   */
  private readonly statusHost: ViewInjectorRegistrar = createViewInjectorRegistrar({
    isActive: this.isActive,
  });

  /**
   * Initializes a new instance of the {@link MissionControlView} class, keeping the dock's lanes in step
   * with the agents shown, remembering the width a divider gives an agent's group, so it keeps it while
   * it is hidden and shown again, and remembering which tab is in front in it (#1684), so it opens on it
   * again, after a restart too.
   */
  public constructor() {
    effect((): void => {
      const lanes: readonly DockLane[] = this.lanes();
      untracked((): void => this.dockState.setLanes(lanes));
    });
    effect((): void => {
      const row: SplitNode | null = findLanes(this.dockState.layout());
      untracked((): void => this.rememberWidths(row));
    });
    effect((): void => {
      const row: SplitNode | null = findLanes(this.dockState.layout());
      untracked((): void => this.rememberTabs(row));
    });
    // Room made past the last group to align one to the left suits only the row it was made for.
    effect((): void => {
      this.lanes();
      this.settings.missionControlTileScrollMode();
      untracked((): void => this.tiles.clearRoom());
    });
    inject(DestroyRef).onDestroy((): void => this.tiles.clearRoom());
  }

  /**
   * Publishes this view's injector to the status strip, now that the tab id is readable.
   */
  public ngOnInit(): void {
    this.dockTab.register(this.tabId());
    this.statusHost.register(this.tabId());
  }

  /**
   * Gets the identifier of the panel holding a host's conversation.
   * @param host The host.
   * @returns Returns the panel identifier.
   */
  protected panelIdOf(host: AgentHost): string {
    return missionControlAgentPanelId(host.id);
  }

  /**
   * Gets the identifier of the panel holding the board of a host's repository.
   * @param host The host.
   * @returns Returns the panel identifier.
   */
  protected boardIdOf(host: AgentHost): string {
    return missionControlBoardPanelId(host.id);
  }

  /**
   * Gets the board an agent's Board tab shows: its repository's, whenever the repository is on a host
   * (#1684).
   * @param host The host.
   * @returns Returns the board, or null when the agent has no Board tab.
   */
  protected boardOf(host: AgentHost): Board | null {
    return host.board?.() ?? null;
  }

  /**
   * Gets the injector for a host's group, providing the host's live agent session and conversation (so
   * the reused agent UI drives the same instances) and the host handle for its header. Cached per host.
   * @param host The host to build (or reuse) an injector for.
   * @returns Returns the host's injector.
   */
  protected injectorFor(host: AgentHost): Injector {
    let injector: Injector | undefined = this.injectors.get(host);
    if (injector === undefined) {
      injector = Injector.create({
        parent: this.injector,
        providers: [
          { provide: Agent, useValue: host.agent },
          { provide: AgentConversation, useValue: host.conversation },
          { provide: AGENT_HOST, useValue: host },
        ],
      });
      this.injectors.set(host, injector);
      this.log.debug('mission-control', 'Built group injector for host', {
        host: host.id,
        tab: host.tabId,
      });
    }
    return injector;
  }

  /**
   * Remembers the width each agent's group in the row keeps.
   * @param row The dock's row of lanes, or null when it has none.
   */
  private rememberWidths(row: SplitNode | null): void {
    const byPanel: ReadonlyMap<string, AgentHost> = new Map<string, AgentHost>(
      this.shownHosts().map((host: AgentHost): [string, AgentHost] => [
        missionControlAgentPanelId(host.id),
        host,
      ]),
    );
    for (const lane of row?.children ?? []) {
      const host: AgentHost | undefined = isStackNode(lane)
        ? byPanel.get(lane.panels[0] ?? '')
        : undefined;
      if (host !== undefined && lane.size !== undefined) {
        this.missionControl.setWidth(keyOf(host), lane.size);
      }
    }
  }

  /**
   * Puts the tab remembered for each agent in front of its group as the group gains its Board tab, and
   * from then on remembers the tab the user puts in front.
   * @param row The dock's row of lanes, or null when it has none.
   */
  private rememberTabs(row: SplitNode | null): void {
    const byBoard: ReadonlyMap<string, AgentHost> = new Map<string, AgentHost>(
      this.shownHosts().map((host: AgentHost): [string, AgentHost] => [
        missionControlBoardPanelId(host.id),
        host,
      ]),
    );
    const seated: Set<string> = new Set<string>();
    for (const lane of row?.children ?? []) {
      const boardId: string | undefined = isStackNode(lane)
        ? lane.panels.find((id: string): boolean => byBoard.has(id))
        : undefined;
      const host: AgentHost | undefined = boardId === undefined ? undefined : byBoard.get(boardId);
      const key: string | null = host === undefined ? null : this.boards.keyOf(host);
      if (!isStackNode(lane) || boardId === undefined || host === undefined || key === null) {
        continue;
      }
      seated.add(host.id);
      const remembered: WritableSignal<AgentGroupTab> = this.boards.tabOf(key);
      if (this.restoredTabs.has(host.id)) {
        remembered.set(lane.active === boardId ? 'board' : 'conversation');
      } else {
        this.restoredTabs.add(host.id);
        if (remembered() === 'board' && lane.active !== boardId) {
          this.dockState.setActive(lane.id, boardId);
        }
      }
    }
    // A group that leaves the row comes back new, on its first tab, so it is given its tab again.
    for (const id of [...this.restoredTabs]) {
      if (!seated.has(id)) {
        this.restoredTabs.delete(id);
      }
    }
  }
}

/**
 * Gets the key an agent's width is remembered under: its origin tab id, or the host's own id for one with
 * no tab, so the width outlives the host while its tab does.
 * @param host The host.
 * @returns Returns the key.
 */
function keyOf(host: AgentHost): string {
  return host.tabId ?? host.id;
}
