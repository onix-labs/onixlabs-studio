import { NgComponentOutlet } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  InputSignal,
  OnInit,
  Signal,
  Type,
  viewChild,
} from '@angular/core';
import { Settings } from '@shared/angular/services/settings/settings';
import { Log } from '@shared/angular/services/log/log';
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
import { DockContainer } from '@shared/angular/components/dock-layout/dock-container/dock-container';
import { DockTemplatePanel } from '@shared/angular/components/dock-layout/dock-template-panel/dock-template-panel';
import { dockProviders } from '@shared/angular/services/dock-layout/dock-providers';
import {
  createDockTabRegistrar,
  DockTabRegistrar,
} from '@shared/angular/services/dock-layout/dock-tab-registration';
import { Icon } from '@shared/angular/icons/icon';
import { DockSides } from '@shared/angular/services/dock-layout/dock-sides';
import {
  MISSION_CONTROL_AGENTS_PANEL_ID,
  MISSION_CONTROL_COLUMNS_PANEL_ID,
  MISSION_CONTROL_DOCK_BLUEPRINT,
} from '../mission-control-dock-blueprint';
import { MissionControlTiles } from './mission-control-tiles';

/**
 * The Mission Control feature view: a single place to manage every live agent. A left
 * {@link MissionControlPanel} lists every live agent as a rail — clicking a row scrolls its column into
 * view and each row answers that agent's pending requests inline — and mirrors the permission settings;
 * the main area is a horizontally-scrolling row of {@link MissionControlAgentTile}s, one per **live
 * agent host** ({@link AgentHosts}) — an agent tab, or a docked agent panel that has been opened. Each
 * tile mirrors its host's live {@link Agent}/{@link AgentConversation}: the view builds a per-host
 * injector that provides those instances (and the host handle), so the tile drives the very same session
 * as the origin rather than a copy. A view-scoped {@link MissionControlTiles} registry lets the rail
 * scroll a tile into view.
 */
@Component({
  selector: 'app-mission-control-view',
  imports: [DockContainer, DockTemplatePanel, MissionControlPanel, NgComponentOutlet],
  templateUrl: './mission-control-view.html',
  styleUrl: './mission-control-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [MissionControlTiles, ...dockProviders(MISSION_CONTROL_DOCK_BLUEPRINT)],
})
export class MissionControlView implements OnInit {
  /**
   * Holds the live hosts of the window this view is in, which the agent columns mirror (#1587).
   */
  private readonly agentHosts: WindowAgentHosts = inject(AgentHosts).inWindow(inject(SHELL_WINDOW));

  /**
   * Holds the view-scoped tile registry the rail scrolls columns through, and whose trailing spacer this
   * view keeps sized.
   */
  private readonly tiles: MissionControlTiles = inject(MissionControlTiles);

  /**
   * Holds the settings service, so the trailing spacer follows the scroll-mode setting.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the view's injector, the parent of each tile's per-host injector.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Gets the scrolling row element (present only while there are agents to show).
   */
  private readonly rowRef: Signal<ElementRef<HTMLElement> | undefined> =
    viewChild<ElementRef<HTMLElement>>('row');

  /**
   * Gets the row's trailing spacer element.
   */
  private readonly spacerRef: Signal<ElementRef<HTMLElement> | undefined> =
    viewChild<ElementRef<HTMLElement>>('spacer');

  /**
   * Holds the row currently registered with the tile registry, so the row is wired (and observed) once
   * per rendered instance.
   */
  private observedRow: HTMLElement | null = null;

  /**
   * Holds the tile registry's row cleanup, called when the row is torn down.
   */
  private rowCleanup: (() => void) | null = null;

  /**
   * Holds the observer that re-sizes the trailing spacer when the row's size changes.
   */
  private resizeObserver: ResizeObserver | null = null;

  /**
   * Caches one injector per live host, so a tile is not torn down and rebuilt every change detection.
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
   * Gets the identifier of the panel holding the agents' columns.
   */
  protected readonly columnsPanel: string = MISSION_CONTROL_COLUMNS_PANEL_ID;

  /**
   * Gets the identifier of the panel listing the agents.
   */
  protected readonly agentsPanel: string = MISSION_CONTROL_AGENTS_PANEL_ID;

  /**
   * Registers this tab's dock. Finalised in {@link ngOnInit} once the tab id is readable.
   */
  private readonly dockTab: DockTabRegistrar = createDockTabRegistrar();

  /**
   * Gets the tile component the outlet mounts per host, exposed for the template.
   */
  protected readonly Tile: Type<MissionControlAgentTile> = MissionControlAgentTile;

  /**
   * Gets the identifier of the Mission Control tab.
   */
  public readonly tabId: InputSignal<string> = input.required<string>();

  /**
   * Gets a value indicating whether the Mission Control tab is the active tab.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets the window's live agent hosts, one column each.
   */
  protected readonly hosts: Signal<readonly AgentHost[]> = this.agentHosts.hosts;

  /**
   * Gets the inputs passed to every tile: whether Mission Control is the active tab, so mirrors follow
   * the tail while on screen.
   */
  protected readonly tileInputs: Signal<Record<string, unknown>> = computed(
    (): Record<string, unknown> => ({ active: this.isActive() }),
  );

  /**
   * Initializes a new instance of the {@link MissionControlView} class, wiring the scrolling row to the
   * tile registry once it renders and keeping its trailing spacer sized as the agent set, the scroll
   * mode, or the row's size changes (so left-alignment can reach the last columns).
   */
  /**
   * Publishes this view's injector while it is active, so the status strip mounts Mission Control's
   * status (#882) inside it.
   */
  private readonly statusHost: ViewInjectorRegistrar = createViewInjectorRegistrar({
    isActive: this.isActive,
  });

  public constructor() {
    afterRenderEffect((): void => {
      const row: HTMLElement | undefined = this.rowRef()?.nativeElement;
      const spacer: HTMLElement | undefined = this.spacerRef()?.nativeElement;
      // Re-run when the agent set or scroll mode changes, so the spacer is re-measured against the new
      // layout after the DOM has settled.
      this.hosts();
      this.settings.missionControlTileScrollMode();
      if (row === undefined || spacer === undefined) {
        return;
      }
      if (row !== this.observedRow) {
        this.teardownRow();
        this.rowCleanup = this.tiles.setRow(row, spacer);
        this.resizeObserver =
          typeof ResizeObserver === 'undefined'
            ? null
            : new ResizeObserver((): void => this.tiles.refreshSpacer());
        this.resizeObserver?.observe(row);
        this.observedRow = row;
      }
      this.tiles.refreshSpacer();
    });

    inject(DestroyRef).onDestroy((): void => this.teardownRow());
  }

  /**
   * Publishes this view's injector to the status strip, now that the tab id is readable.
   */
  public ngOnInit(): void {
    this.dockTab.register(this.tabId());
    this.statusHost.register(this.tabId());
  }

  /**
   * Disconnects the row observer and clears its registration.
   */
  private teardownRow(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.rowCleanup?.();
    this.rowCleanup = null;
    this.observedRow = null;
  }

  /**
   * Gets the injector for a host's tile, providing the host's live agent session and conversation (so
   * the reused agent UI drives the same instances) and the host handle for the tile's chrome. Cached
   * per host.
   * @param host The host to build (or reuse) an injector for.
   * @returns Returns the host's tile injector.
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
      this.log.debug('mission-control', 'Built tile injector for host', {
        host: host.id,
        tab: host.tabId,
      });
    }
    return injector;
  }
}
