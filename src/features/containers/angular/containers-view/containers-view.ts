import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  InputSignal,
  OnDestroy,
  OnInit,
  Provider,
  Service,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { ContainerLogsPane } from '../container-logs/container-logs';
import { CdkMenuTrigger } from '@angular/cdk/menu';
import { CategoryItem, CategoryList } from '@shared/angular/components/category-list/category-list';
import { Button } from '@shared/angular/components/forms/button/button';
import { Chip, ChipTone } from '@shared/angular/components/chip/chip';
import { Menu, MenuItem } from '@shared/angular/components/menu/menu';
import { Table, TableColumn, TableRow, TableRowDef } from '@shared/angular/components/table/table';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Terminal } from '@shared/angular/components/terminal/terminal';
import { DocumentVisibility } from '@shared/angular/services/document-visibility/document-visibility';
import { Log } from '@shared/angular/services/log/log';
import {
  createViewInjectorRegistrar,
  ViewInjectorRegistrar,
} from '@shared/angular/services/view-injectors/view-injector-registration';
import { Icon } from '@shared/angular/icons/icon';
import {
  ContainerPort,
  ContainerStats,
  ContainerSummary,
  ImageSummary,
  VolumeSummary,
} from '@shared/api/container-types';
import { Checkbox } from '@shared/angular/components/forms/checkbox/checkbox';
import { Settings } from '@shared/angular/services/settings/settings';
import type { ContainerShell } from '@shared/angular/services/settings/settings-registry';
import { ContainerPullDialog } from '../container-run/container-pull-dialog';
import { ContainerRunDialog } from '../container-run/container-run-dialog';
import { PluginSummary } from '@shared/api/plugin-channels';
import { ContainerEnginePrompt } from '@shared/angular/services/plugins/container-engine-prompt';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { linkDockPanel } from '@shared/angular/services/dock-layout/link-dock-panel';
import {
  CONTAINERS_DOCK_BLUEPRINT,
  CONTAINERS_OUTPUT_PANEL_ID,
} from '../containers-dock-blueprint';
import { ContainerTerminals } from '../container-terminals/container-terminals';
import {
  ContainerGroup,
  ContainersCommandHandler,
  ContainersCommands,
} from '../containers-commands/containers-commands';
import { ContainersStatus } from '../containers-status/containers-status';
import { ContainersClient } from '../client/containers-client';
import { ReloadCoalescer } from './reload-coalescer';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';
import { ConversationContext } from '@shared/api/agent-conversation-channels';
import { AgentConversationPanel } from '@shared/angular/components/panels/agent-conversation-panel/agent-conversation-panel';
import { DockContainer } from '@shared/angular/components/dock-layout/dock-container/dock-container';
import { DockTemplatePanel } from '@shared/angular/components/dock-layout/dock-template-panel/dock-template-panel';
import {
  dockScopeProviders,
  dockViewProviders,
} from '@shared/angular/services/dock-layout/dock-providers';
import {
  provideTabScoped,
  tabScopedProviders,
  TabScopedProviders,
} from '@shared/angular/services/tab-scopes/tab-scopes';
import { DockSides } from '@shared/angular/services/dock-layout/dock-sides';
import {
  createDockTabRegistrar,
  DockTabRegistrar,
} from '@shared/angular/services/dock-layout/dock-tab-registration';
import {
  TOOL_VIEW_AGENT_PANEL_ID,
  TOOL_VIEW_LIST_PANEL_ID,
  TOOL_VIEW_MAIN_PANEL_ID,
  toolViewConversationContext,
} from '@shared/angular/services/tool-view-dock/tool-view-dock';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import {
  AgentHostRegistrar,
  createAgentHostRegistrar,
} from '@shared/angular/services/agent-hosts/agent-host-registration';
import { AGENT_CONVERSATION_KIND } from '@shared/angular/services/agent-conversations/agent-conversation-context';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { ContainersAgentCapabilities } from '../containers-agent/containers-agent-capabilities';

/**
 * What the Containers tab's status strip reports.
 */
export interface ContainersSummary {
  /**
   * Gets the engine in effect's name, or null when none is installed.
   */
  readonly engine: string | null;

  /**
   * Gets whether the engine answers: null while first loading.
   */
  readonly available: boolean | null;

  /**
   * Gets how many containers the engine holds, running or not.
   */
  readonly containers: number;

  /**
   * Gets how many images the engine holds.
   */
  readonly images: number;

  /**
   * Gets how many containers are ticked.
   */
  readonly selected: number;

  /**
   * Gets the disk the images take, as read in the status strip.
   */
  readonly imagesSize: string;
}

/**
 * The kinds of thing the side panel chooses between.
 */
export type ContainersKind = 'containers' | 'images' | 'volumes';

/**
 * An image as the Images table lists it: the image, and how many containers run it.
 */
export interface ImageEntry {
  /**
   * Gets the image.
   */
  readonly image: ImageSummary;

  /**
   * Gets how many containers run the image.
   */
  readonly usedBy: number;
}

/**
 * A volume as the Volumes table lists it: the volume, and how many containers mount it.
 */
export interface VolumeEntry {
  /**
   * Gets the volume.
   */
  readonly volume: VolumeSummary;

  /**
   * Gets how many containers mount it.
   */
  readonly usedBy: number;
}

/**
 * The Containers table's columns: a tick for bulk actions, the state dot, the name, the image it runs,
 * its published ports, its CPU and memory while it runs (#974), the engine's status text, and the
 * row's actions.
 */
const CONTAINER_COLUMNS: readonly TableColumn[] = [
  { id: 'select', header: '', width: '2.75rem' },
  { id: 'state', header: '', width: '2.25rem' },
  { id: 'name', header: 'Name' },
  { id: 'image', header: 'Image', hideBelow: 36.5 },
  { id: 'ports', header: 'Ports', width: '9rem', hideBelow: 57 },
  { id: 'cpu', header: 'CPU', width: '5rem', align: 'end', hideBelow: 41.5 },
  { id: 'memory', header: 'Memory', width: '6.5rem', align: 'end', hideBelow: 48 },
  { id: 'status', header: 'Status', width: '12rem', hideBelow: 28.5 },
  { id: 'actions', header: '', width: '3.5rem', align: 'end' },
];

/**
 * The Images table's columns.
 */
const IMAGE_COLUMNS: readonly TableColumn[] = [
  { id: 'tag', header: 'Image' },
  { id: 'size', header: 'Size', width: '8rem', align: 'end', hideBelow: 24.5 },
  { id: 'used', header: 'Containers', width: '8rem', align: 'end', hideBelow: 32.5 },
  { id: 'actions', header: '', width: '6.5rem', align: 'end' },
];

/**
 * The Volumes table's columns (#974).
 */
const VOLUME_COLUMNS: readonly TableColumn[] = [
  { id: 'name', header: 'Volume' },
  { id: 'driver', header: 'Driver', width: '8rem', hideBelow: 22 },
  { id: 'used', header: 'Containers', width: '8rem', align: 'end', hideBelow: 30 },
  { id: 'actions', header: '', width: '4rem', align: 'end' },
];

/**
 * How often the running containers' CPU and memory are read while the list shows (#974).
 */

/**
 * How long a burst of engine events is allowed to settle before the list reloads once.
 */
const EVENT_RELOAD_DELAY_MS: number = 300;

/**
 * Lists the kinds of container the ribbon filters and selects by.
 */
const ALL_GROUPS: readonly ContainerGroup[] = ['running', 'paused', 'stopped'];

/**
 * Gets the kind a container counts as: anything neither running nor paused is stopped.
 * @param state The container's state.
 * @returns Returns the kind.
 */
function groupOf(state: string): ContainerGroup {
  return state === 'running' || state === 'paused' ? state : 'stopped';
}

/**
 * Names what can be done to every ticked container at once (#974).
 */
type BulkAction = 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'remove';

/**
 * The row menu's actions.
 */
const MENU_LOGS: string = 'logs';
const MENU_SHELL: string = 'shell';
const MENU_PAUSE: string = 'pause';
const MENU_RESUME: string = 'resume';

/**
 * Holds what a Containers tab shows and how — the list, the search, the filters, the selection — for as
 * long as the tab is open, so a move to another window (#1587) keeps it.
 */
@Service({ autoProvided: false })
export class ContainersViewState {
  /**
   * Holds the settings the starting filters are read from.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the containers ticked for a bulk action (#974).
   */
  public readonly checked: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds the kind the side panel has chosen. Containers are shown to begin with.
   */
  public readonly kind: WritableSignal<ContainersKind> = signal<ContainersKind>('containers');

  /**
   * Holds the side panel's search text, which narrows whichever list is shown.
   */
  public readonly query: WritableSignal<string> = signal<string>('');

  /**
   * Holds which kinds of container are listed.
   */
  public readonly shownGroups: WritableSignal<ReadonlySet<ContainerGroup>> = signal<
    ReadonlySet<ContainerGroup>
  >(
    new Set<ContainerGroup>(this.settings.get('containers.runningOnly') ? ['running'] : ALL_GROUPS),
  );

  /**
   * Holds the image selected in the Images list, such as the one a container's image link showed.
   */
  public readonly selectedImageId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether the user closed the Output panel. Opening another session shows it again.
   */
  public readonly terminalsHidden: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the id of the selected container, or null when none is selected.
   */
  public readonly selectedId: WritableSignal<string | null> = signal<string | null>(null);
}

/**
 * A Containers tab's services, its agent and its dock, which a move to another window keeps. (#1587)
 */
export const CONTAINERS_TAB_SCOPE: TabScopedProviders = tabScopedProviders((): Provider[] => [
  ContainersViewState,
  ContainerTerminals,
  Agent,
  AgentConversation,
  { provide: AGENT_CONVERSATION_KIND, useValue: 'containers' },
  ContainersAgentCapabilities,
  ...dockScopeProviders(CONTAINERS_DOCK_BLUEPRINT),
]);

/**
 * The Containers tab: a thin dashboard over the containers backend contribution (#391). It lists
 * containers and images, starts/stops/removes a container, and stays live via the backend's event
 * push — so a `docker start` from the CLI reflects here without polling. When the engine is
 * unreachable it names the engine in effect in an empty state rather than showing an error.
 *
 * Nothing it says is written for one engine (#455): the copy names whichever engine is in effect, and
 * the empty state offers the command that starts it. Studio does not start an engine itself — it used
 * to launch Docker Desktop, the one engine it could, and that went when engines became plugins (#596).
 */
@Component({
  selector: 'app-containers-view',
  imports: [
    Button,
    ButtonRow,
    AppIcon,
    CategoryList,
    CdkMenuTrigger,
    Chip,
    Menu,
    Table,
    TableRowDef,
    Terminal,
    TooltipTrigger,
    ContainerLogsPane,
    Checkbox,
    ContainerPullDialog,
    ContainerRunDialog,
    AgentConversationPanel,
    DockContainer,
    DockTemplatePanel,
  ],
  templateUrl: './containers-view.html',
  styleUrl: './containers-view.scss',
  // The agent and its conversation live on the VIEW, not the docked panel (#969), so a run outlives
  // the panel being closed.
  providers: [...provideTabScoped(CONTAINERS_TAB_SCOPE), ...dockViewProviders()],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ContainersView implements OnInit, OnDestroy {
  /**
   * Holds what the view shows and how, kept with the tab so a move to another window (#1587)
   * keeps it.
   */
  private readonly viewState: ContainersViewState = inject(ContainersViewState);

  /**
   * What the engine is called before the main process has said which one is in effect. Only reachable
   * outside Electron and in the moment before the engine list arrives, but the copy has to read as a
   * sentence either way.
   */
  private static readonly UNKNOWN_ENGINE: string = 'container engine';

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Exposes the sides a panel may dock to to the template.
   */
  protected readonly DockSides: typeof DockSides = DockSides;

  /**
   * Gets the sides the output may dock to: either side of the list, or beneath it.
   */
  protected readonly outputSides: DockSides = DockSides.Horizontal | DockSides.Bottom;

  /**
   * Gets the identifier of the tab hosting this view.
   */
  public readonly tabId: InputSignal<string> = input.required<string>();

  /**
   * Gets whether this tab is the active one, driving command-handler registration.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds whether this view's tab is the one the user is working in.
   */
  private readonly currentTab: Signal<boolean> = inject(Tabs).isCurrent((): string => this.tabId());

  /**
   * Gets whether this is showing in the tab the user is working in — the active tab of the window in
   * front — which is when it may claim what the app has one of: the ribbon's commands, the shortcuts,
   * the active document (#1587). Showing alone ({@link isActive}) is enough for what only draws.
   */
  protected readonly isCurrent: Signal<boolean> = computed(
    (): boolean => this.isActive() && this.currentTab(),
  );

  /**
   * Holds the containers client the view reads and acts through.
   */
  private readonly client: ContainersClient = inject(ContainersClient);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether the window is on screen. The tab in front of a minimised or covered window is
   * still "active"; nothing it shows can be seen, so its reloads and stats pause (audit P4).
   */
  private readonly onScreen: Signal<boolean> = inject(DocumentVisibility).visible;

  /**
   * Gets whether the view can be seen: its tab is in front and the window is on screen.
   */
  private readonly showing: Signal<boolean> = computed(
    (): boolean => this.isActive() && this.onScreen(),
  );

  /**
   * Holds the ribbon command registry the active view registers its handler with.
   */
  private readonly commands: ContainersCommands = inject(ContainersCommands);

  /**
   * Holds the docker logs/shell terminals opened from container rows, hosted in the bottom panel.
   */
  protected readonly terminals: ContainerTerminals = inject(ContainerTerminals);

  /**
   * Holds the offer to install a container engine, raised when the tab finds none installed.
   */
  private readonly enginePrompt: ContainerEnginePrompt = inject(ContainerEnginePrompt);

  /**
   * Holds the settings, which decide what a removal does and how the view behaves.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the file-system service, whose native dialog confirms a removal.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Registers the capabilities the view's agent acts through, for the view's life (#969).
   */
  private readonly agentCapabilities: ContainersAgentCapabilities = inject(
    ContainersAgentCapabilities,
  );

  /**
   * Gets the identifier of the panel holding the view's content.
   */
  protected readonly mainPanel: string = TOOL_VIEW_MAIN_PANEL_ID;

  /**
   * Gets the identifier of the panel holding the view's list.
   */
  protected readonly listPanel: string = TOOL_VIEW_LIST_PANEL_ID;

  /**
   * Gets the identifier of the agent panel.
   */
  protected readonly agentPanel: string = TOOL_VIEW_AGENT_PANEL_ID;

  /**
   * Registers this tab's dock, so the ribbon can open and close its agent. Finalised in
   * {@link ngOnInit} once the tab id is readable.
   */
  private readonly dockTab: DockTabRegistrar = createDockTabRegistrar();

  /**
   * Gets the context the Containers view's conversations are filed under.
   */
  private readonly agentContext: ConversationContext = toolViewConversationContext('containers');

  /**
   * Gets the identifier of the output panel.
   */
  protected readonly outputPanel: string = CONTAINERS_OUTPUT_PANEL_ID;

  /**
   * Holds what opens the dock's panels wherever they are.
   */
  protected readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Gets the Containers table's columns.
   */
  protected readonly containerColumns: readonly TableColumn[] = CONTAINER_COLUMNS;

  /**
   * Gets the Images table's columns.
   */
  protected readonly imageColumns: readonly TableColumn[] = IMAGE_COLUMNS;

  /**
   * Gets the Volumes table's columns.
   */
  protected readonly volumeColumns: readonly TableColumn[] = VOLUME_COLUMNS;

  /**
   * Holds the volumes (#974).
   */
  protected readonly volumes: WritableSignal<readonly VolumeSummary[]> = signal<
    readonly VolumeSummary[]
  >([]);

  /**
   * Holds the latest CPU and memory reading of each running container, by id (#974).
   */
  protected readonly stats: WritableSignal<ReadonlyMap<string, ContainerStats>> = signal<
    ReadonlyMap<string, ContainerStats>
  >(new Map<string, ContainerStats>());

  /**
   * Holds the containers ticked for a bulk action (#974).
   */
  protected readonly checked: WritableSignal<ReadonlySet<string>> = this.viewState.checked;

  /**
   * Holds what the last action that failed said, shown until the next one.
   */
  protected readonly notice: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether the Pull dialog is open.
   */
  protected readonly pullOpen: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the image the Run dialog was opened with, or null while it is closed.
   */
  protected readonly runImage: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the kind the side panel has chosen. Containers are shown to begin with.
   */
  protected readonly kind: WritableSignal<ContainersKind> = this.viewState.kind;

  /**
   * Holds the side panel's search text, which narrows whichever list is shown.
   */
  protected readonly query: WritableSignal<string> = this.viewState.query;

  /**
   * Holds which kinds of container are listed.
   */
  protected readonly shownGroups: WritableSignal<ReadonlySet<ContainerGroup>> =
    this.viewState.shownGroups;

  /**
   * Gets whether any kind of container is hidden.
   */
  protected readonly filtered: Signal<boolean> = computed(
    (): boolean => this.shownGroups().size < ALL_GROUPS.length,
  );

  /**
   * Holds the image selected in the Images list, such as the one a container's image link showed.
   */
  protected readonly selectedImageId: WritableSignal<string | null> =
    this.viewState.selectedImageId;

  /**
   * Holds the container whose ⋮ button opened the shared row menu.
   */
  protected readonly menuTarget: WritableSignal<ContainerSummary | null> =
    signal<ContainerSummary | null>(null);

  /**
   * Holds whether the user closed the Output panel. Opening another session shows it again.
   */
  protected readonly terminalsHidden: WritableSignal<boolean> = this.viewState.terminalsHidden;

  /**
   * Holds whether the daemon is reachable: null while first loading, then true/false.
   */
  protected readonly available: WritableSignal<boolean | null> = signal<boolean | null>(null);

  /**
   * Holds the current container list.
   */
  protected readonly containers: WritableSignal<readonly ContainerSummary[]> = signal<
    readonly ContainerSummary[]
  >([]);

  /**
   * Holds the current image list.
   */
  protected readonly images: WritableSignal<readonly ImageSummary[]> = signal<
    readonly ImageSummary[]
  >([]);

  /**
   * Holds the id of the selected container, or null when none is selected.
   */
  protected readonly selectedId: WritableSignal<string | null> = this.viewState.selectedId;

  /**
   * Holds whether an action is in flight, so the controls disable until it settles.
   */
  protected readonly busy: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Gets the side panel's entries: Containers and Images, each with how many the engine holds.
   */
  protected readonly kindItems: Signal<readonly CategoryItem[]> = computed(
    (): readonly CategoryItem[] => [
      {
        id: 'containers',
        label: 'Containers',
        icon: Icon.CONTAINERS,
        count: this.containers().length,
      },
      {
        id: 'images',
        label: 'Images',
        icon: Icon.CONTAINER_IMAGES,
        count: this.images().length,
      },
      {
        id: 'volumes',
        label: 'Volumes',
        icon: Icon.CONTAINER_VOLUMES,
        count: this.volumes().length,
      },
    ],
  );

  /**
   * Gets the Volumes table's rows: the volumes the search leaves, each with how many containers mount
   * it (#974).
   */
  protected readonly volumeRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] => {
    const text: string = this.query().trim().toLowerCase();
    return this.volumes()
      .filter(
        (volume: VolumeSummary): boolean =>
          text.length === 0 || volume.name.toLowerCase().includes(text),
      )
      .map((volume: VolumeSummary): TableRow => ({
        id: volume.name,
        data: {
          volume,
          usedBy: this.containers().filter(
            (container: ContainerSummary): boolean =>
              container.volumes?.includes(volume.name) === true,
          ).length,
        } satisfies VolumeEntry,
      }));
  });

  /**
   * Gets the Containers table's rows: the containers the Show filter and the search leave.
   */
  protected readonly containerRows: Signal<readonly TableRow[]> = computed(
    (): readonly TableRow[] => {
      const text: string = this.query().trim().toLowerCase();
      return this.containers()
        .filter(
          (container: ContainerSummary): boolean =>
            this.shownGroups().has(groupOf(container.state)) &&
            (text.length === 0 ||
              this.displayName(container).toLowerCase().includes(text) ||
              container.image.toLowerCase().includes(text)),
        )
        .map((container: ContainerSummary): TableRow => ({ id: container.id, data: container }));
    },
  );

  /**
   * Gets the Images table's rows: the images the search leaves, each with how many containers run it.
   */
  protected readonly imageRows: Signal<readonly TableRow[]> = computed((): readonly TableRow[] => {
    const text: string = this.query().trim().toLowerCase();
    return this.images()
      .filter(
        (image: ImageSummary): boolean =>
          text.length === 0 || this.displayTag(image).toLowerCase().includes(text),
      )
      .map((image: ImageSummary): TableRow => ({
        id: image.id,
        data: {
          image,
          usedBy: this.containers().filter((container: ContainerSummary): boolean =>
            runsImage(container, image),
          ).length,
        } satisfies ImageEntry,
      }));
  });

  /**
   * Gets the selected container's row id, as the table takes it.
   */
  protected readonly selectedContainerIds: Signal<ReadonlySet<string>> = computed(
    (): ReadonlySet<string> => {
      const id: string | null = this.selectedId();
      return new Set<string>(id === null ? [] : [id]);
    },
  );

  /**
   * Gets the selected image's row id, as the table takes it.
   */
  protected readonly selectedImageIds: Signal<ReadonlySet<string>> = computed(
    (): ReadonlySet<string> => {
      const id: string | null = this.selectedImageId();
      return new Set<string>(id === null ? [] : [id]);
    },
  );

  /**
   * Gets the row menu's items for the container that opened it: its logs, and a shell while it runs.
   */
  protected readonly rowMenuItems: Signal<readonly MenuItem[]> = computed(
    (): readonly MenuItem[] => {
      const target: ContainerSummary | null = this.menuTarget();
      const paused: boolean = target?.state === 'paused';
      return [
        paused
          ? { id: MENU_RESUME, label: 'Resume', icon: Icon.PLAY }
          : {
              id: MENU_PAUSE,
              label: 'Pause',
              icon: Icon.PAUSE,
              disabled: target === null || !this.isRunning(target),
            },
        { id: MENU_LOGS, label: 'View Logs', icon: Icon.ARTICLE },
        // A shell needs the engine's own CLI on this machine, which Studio no longer downloads (#973).
        ...(this.client.engineCli() === null
          ? []
          : [
              {
                id: MENU_SHELL,
                label: 'Open Shell',
                icon: Icon.TERMINAL,
                disabled: target === null || !this.isRunning(target),
              },
            ]),
      ];
    },
  );

  /**
   * Gets the engine in effect's name as it reads inside a sentence ("Start Podman to…").
   */
  protected readonly engineLabel: Signal<string> = computed(
    (): string =>
      this.client.engineInEffect()?.displayName ?? `the ${ContainersView.UNKNOWN_ENGINE}`,
  );

  /**
   * Gets the engine in effect's name as it reads at the start of a sentence ("Podman isn't running").
   */
  protected readonly engineTitle: Signal<string> = computed(
    (): string =>
      this.client.engineInEffect()?.displayName ?? `The ${ContainersView.UNKNOWN_ENGINE}`,
  );

  /**
   * Gets what the tab's status strip reports (#882): the engine, whether it answers, and how many
   * containers and images it holds. Read by the strip through the injector this view publishes.
   */
  public readonly summary: Signal<ContainersSummary> = computed((): ContainersSummary => ({
    engine: this.noEngineInstalled() ? null : (this.client.engineInEffect()?.displayName ?? null),
    available: this.available(),
    containers: this.containers().length,
    images: this.images().length,
    selected: this.checked().size,
    imagesSize: this.formatSize(
      this.images().reduce((sum: number, image: ImageSummary): number => sum + image.size, 0),
    ),
  }));

  /**
   * Publishes this view's injector while it is active, so the status strip mounts the tab's status
   * (#882) inside it.
   */
  private readonly statusHost: ViewInjectorRegistrar = createViewInjectorRegistrar({
    isActive: this.isActive,
  });

  /**
   * Registers the view's agent with Mission Control and the requests inbox for the tab's whole life.
   */
  private readonly agentHost: AgentHostRegistrar = createAgentHostRegistrar({
    isActive: this.isActive,
    context: (): ConversationContext => this.agentContext,
    surface: 'containers',
  });

  /**
   * Gets whether no container engine is installed at all, as opposed to one being installed and not
   * running (#595).
   *
   * The two look identical from the outside — an empty dashboard — and need opposite things said about
   * them: one is fixed by starting something, the other by installing something. The engine list is
   * empty only in the first case, because an engine that is installed is described whether or not its
   * socket answers.
   */
  protected readonly noEngineInstalled: Signal<boolean> = computed(
    (): boolean => this.client.containerEngines().length === 0,
  );

  /**
   * Gets the plugin the empty state offers to install, or null when none is available.
   */
  protected readonly engineCandidate: Signal<PluginSummary | null> = computed(
    (): PluginSummary | null => this.enginePrompt.candidates()[0] ?? null,
  );

  /**
   * Gets the command the user runs to start the engine themselves, or null when there is none to offer.
   * Shown in place of a launch button for an engine the application cannot start.
   */
  protected readonly engineStartCommand: Signal<string | null> = computed(
    (): string | null => this.client.engineInEffect()?.startCommand ?? null,
  );

  /**
   * Gets whether a container is selected.
   */
  private readonly hasSelection: Signal<boolean> = computed(
    (): boolean =>
      this.selectedId() !== null &&
      this.containers().some(
        (container: ContainerSummary): boolean => container.id === this.selectedId(),
      ),
  );

  /**
   * Gets whether the selected container is running.
   */
  private readonly selectionRunning: Signal<boolean> = computed((): boolean => {
    const id: string | null = this.selectedId();
    return this.containers().some(
      (container: ContainerSummary): boolean =>
        container.id === id && container.state === 'running',
    );
  });

  /**
   * Holds the handler the ribbon drives the active view through.
   */
  /**
   * Gets the containers the ribbon's Start, Stop, Restart and Remove act on: the ticked ones, or else
   * the selected one.
   */
  private readonly targets: Signal<readonly ContainerSummary[]> = computed(
    (): readonly ContainerSummary[] => {
      const checked: ReadonlySet<string> = this.checked();
      const selected: ContainerSummary | undefined = this.selectedContainer();
      if (checked.size > 0) {
        return this.containers().filter((container: ContainerSummary): boolean =>
          checked.has(container.id),
        );
      }
      return selected === undefined ? [] : [selected];
    },
  );

  private readonly commandHandler: ContainersCommandHandler = {
    hasSelection: this.hasSelection,
    selectionRunning: this.selectionRunning,
    hasTargets: computed((): boolean => this.targets().length > 0),
    canStart: computed((): boolean => this.anyTargetFor('start')),
    canStop: computed((): boolean => this.anyTargetFor('stop')),
    canPause: computed((): boolean => this.anyTargetFor('pause')),
    canResume: computed((): boolean => this.anyTargetFor('unpause')),
    showingContainers: computed((): boolean => this.kind() === 'containers'),
    engineReady: computed((): boolean => this.available() === true),
    pullImage: (): void => this.pullOpen.set(true),
    runImage: (): void => this.openRun(),
    shownGroups: this.shownGroups,
    listedGroups: computed(
      (): ReadonlySet<ContainerGroup> =>
        new Set<ContainerGroup>(
          ALL_GROUPS.filter((group: ContainerGroup): boolean => this.listedIn(group).length > 0),
        ),
    ),
    selectedGroups: computed(
      (): ReadonlySet<ContainerGroup> =>
        new Set<ContainerGroup>(
          ALL_GROUPS.filter((group: ContainerGroup): boolean => {
            const listed: readonly string[] = this.listedIn(group);
            return (
              listed.length > 0 && listed.every((id: string): boolean => this.checked().has(id))
            );
          }),
        ),
    ),
    canClear: computed((): boolean => this.checked().size > 0),
    showAll: (): void => this.shownGroups.set(new Set<ContainerGroup>(ALL_GROUPS)),
    setShown: (group: ContainerGroup, on: boolean): void => this.setShown(group, on),
    setSelected: (group: ContainerGroup, on: boolean): void => this.setSelected(group, on),
    clear: (): void => this.clearChecked(),
    restart: (): void => this.actOnTargets('restart', (id: string): void => this.restart(id)),
    pause: (): void => void this.bulk('pause'),
    resume: (): void => void this.bulk('unpause'),
    start: (): void => void this.bulk('start'),
    stop: (): void => void this.bulk('stop'),
    remove: (): void => this.actOnTargets('remove', (id: string): void => void this.remove(id)),
    viewLogs: (): void => this.logsSelected(),
    shell: (): void => this.shellSelected(),
    refresh: (): void => void this.load(),
  };

  /**
   * Loads the initial snapshot, subscribes to live engine events, keeps the ribbon handler registered
   * while active, and starts the status-strip running count.
   */
  public constructor() {
    // The output is open while there are sessions to show, until the user closes it.
    linkDockPanel(
      CONTAINERS_OUTPUT_PANEL_ID,
      (): boolean => this.terminals.sessions().length > 0 && !this.terminalsHidden(),
      (open: boolean): void => this.terminalsHidden.set(!open),
    );

    // Instantiating the status contribution starts (and keeps) the running-container count in the
    // shared status strip for the session.
    inject(ContainersStatus);

    this.log.info('containers.view', 'Containers view created');
    void this.load();

    // A hidden view's per-event reload paid two IPC round-trips for a table nobody could see; the
    // event marks it stale instead, and reactivation reloads once. A burst of events — a compose
    // project starting — reloads once after it settles, not once per event (audit P6). Hidden means
    // behind another tab or in a window off screen alike (audit P4).
    const unsubscribe: () => void = this.client.onEvents((): void => {
      if (this.showing()) {
        this.reloads.request();
      } else {
        this.staleWhileHidden = true;
      }
    });
    inject(DestroyRef).onDestroy((): void => {
      unsubscribe();
      this.reloads.cancel();
    });

    // The running containers' CPU and memory are read while their list shows, and not otherwise:
    // sampling takes the engine a moment per container (#974).
    // Only Show Running is remembered from one tab to the next.
    effect((): void => {
      const shown: ReadonlySet<ContainerGroup> = this.shownGroups();
      const running: boolean = shown.size === 1 && shown.has('running');
      if (running !== untracked((): boolean => this.settings.get('containers.runningOnly'))) {
        this.settings.set('containers.runningOnly', running);
      }
    });
    let statsTimer: ReturnType<typeof setInterval> | null = null;
    const stopStats: () => void = (): void => {
      if (statsTimer !== null) {
        clearInterval(statsTimer);
        statsTimer = null;
      }
    };
    effect((): void => {
      const showing: boolean =
        this.showing() && this.available() === true && this.kind() === 'containers';
      // They keep time with the System Monitor: its Refresh Rate, and paused when it is paused.
      const rate: number = this.settings.value('systemMonitor.refreshRate')();
      untracked((): void => {
        stopStats();
        // A read still in flight from before is superseded: its figures must not land later.
        this.statsTick += 1;
        if (showing) {
          void this.readStats();
          if (rate > 0) {
            statsTimer = setInterval((): void => void this.readStats(), rate);
          }
        }
      });
    });
    inject(DestroyRef).onDestroy(stopStats);

    // What the agent changes shows at once: a pulled image or a removed volume raises no container
    // event to reload on (#969).
    effect((): void => {
      if (this.agentCapabilities.changes() > 0) {
        untracked((): void => void this.load());
      }
    });

    // The ribbon handler follows the tab: its actions belong to the tab in front, on screen or not.
    effect((): void => {
      if (this.isCurrent()) {
        this.commands.register(this.commandHandler);
      } else {
        this.commands.unregister(this.commandHandler);
      }
    });

    // Coming back into view — the tab brought to the front, or the window back on screen — catches
    // up on whatever the engine reported meanwhile, in one reload.
    effect((): void => {
      if (this.showing() && this.staleWhileHidden) {
        this.staleWhileHidden = false;
        untracked((): void => void this.load());
      }
    });
  }

  /**
   * Holds whether engine events arrived while the tab was hidden, so reactivation reloads once.
   */
  private staleWhileHidden: boolean = false;

  /**
   * Folds a burst of engine events into one reload after it settles.
   */
  private readonly reloads: ReloadCoalescer = new ReloadCoalescer(
    (): Promise<void> => this.load(),
    EVENT_RELOAD_DELAY_MS,
  );

  /**
   * Holds whether a stats read is in flight, so a slow engine never has ticks piling up behind each
   * other (audit P1).
   */
  private statsInFlight: boolean = false;

  /**
   * Counts stats reads, so a read that was superseded — the list changed, or sampling stopped and
   * started — does not land stale figures over fresh ones.
   */
  private statsTick: number = 0;

  /**
   * Publishes this view's injector to the status strip and its agent to Mission Control, now that the
   * tab id is readable.
   */
  public ngOnInit(): void {
    this.statusHost.register(this.tabId());
    this.dockTab.register(this.tabId());
    this.agentHost.register(this.tabId());
  }

  /**
   * Deregisters the ribbon handler when the tab closes.
   */
  public ngOnDestroy(): void {
    this.log.info('containers.view', 'Containers view destroyed');
    this.commands.unregister(this.commandHandler);
  }

  /**
   * Shows a kind chosen in the side panel.
   * @param kind The kind's id.
   */
  protected showKind(kind: string): void {
    this.kind.set(kind as ContainersKind);
  }

  /**
   * Shows a container's image in the Images list, selected.
   * @param container The container whose image to show.
   */
  protected showImage(container: ContainerSummary): void {
    const image: ImageSummary | undefined = this.images().find((candidate: ImageSummary): boolean =>
      runsImage(container, candidate),
    );
    this.selectedImageId.set(image?.id ?? null);
    this.query.set('');
    this.kind.set('images');
  }

  /**
   * Reads a Containers table row's container.
   * @param row The row.
   * @returns Returns the container.
   */
  protected containerOf(row: TableRow): ContainerSummary {
    return row.data as ContainerSummary;
  }

  /**
   * Reads an Images table row's entry.
   * @param row The row.
   * @returns Returns the image and how many containers run it.
   */
  protected imageOf(row: TableRow): ImageEntry {
    return row.data as ImageEntry;
  }

  /**
   * Shows the Output panel, whose sessions are kept while it is closed.
   */
  private showOutput(): void {
    this.terminalsHidden.set(false);
    this.dockReveal.open(CONTAINERS_OUTPUT_PANEL_ID);
  }

  /**
   * Runs the row menu's choice on the container that opened it.
   * @param id The chosen item's id.
   */
  protected onRowMenu(id: string): void {
    const target: ContainerSummary | null = this.menuTarget();
    if (target === null) {
      return;
    }
    if (id === MENU_LOGS) {
      this.viewLogs(target);
    } else if (id === MENU_SHELL) {
      this.openShell(target);
    } else if (id === MENU_PAUSE || id === MENU_RESUME) {
      this.togglePause(target);
    }
  }

  /**
   * Selects a container row.
   * @param id The container id.
   */
  protected select(id: string): void {
    this.log.debug('containers.view', 'Selected container', id);
    this.selectedId.set(id);
  }

  /**
   * Removes a container.
   * @param id The container id.
   */
  protected async remove(id: string): Promise<void> {
    const container: ContainerSummary | undefined = this.containers().find(
      (candidate: ContainerSummary): boolean => candidate.id === id,
    );
    const name: string = container === undefined ? id.slice(0, 12) : this.displayName(container);
    if (
      !(await this.confirmRemoval(
        `Remove ${name}?`,
        `“${name}” will be removed.`,
        this.settings.get('containers.removeAnonymousVolumes')
          ? 'Its own files and anonymous volumes go with it; named volumes stay.'
          : 'Its own files go with it; its volumes stay.',
      ))
    ) {
      return;
    }
    await this.actOn(id, (target: string): Promise<boolean> => this.removeContainer(target));
  }

  /**
   * Removes a container, with its anonymous volumes when the user wants that.
   * @param id The container's id.
   * @returns Returns a promise resolving true when it was removed.
   */
  private removeContainer(id: string): Promise<boolean> {
    return this.client.remove(id, this.settings.get('containers.removeAnonymousVolumes'));
  }

  /**
   * Asks the user before something is removed (#969): a removed container or volume cannot be got
   * back.
   * @param title The dialog's title.
   * @param message The question.
   * @param detail What goes with it.
   * @returns Returns whether the user agreed.
   */
  private confirmRemoval(title: string, message: string, detail: string): Promise<boolean> {
    if (!this.settings.get('containers.confirmRemoval')) {
      return Promise.resolve(true);
    }
    return this.fileSystem.confirmDestructive({ title, message, detail, confirmLabel: 'Remove' });
  }

  /**
   * Restarts a container (#974).
   * @param id The container id.
   */
  protected restart(id: string): void {
    void this.actOn(id, (target: string): Promise<boolean> => this.client.restart(target));
  }

  /**
   * Pauses a running container, or resumes a paused one (#974).
   * @param container The container.
   */
  protected togglePause(container: ContainerSummary): void {
    void this.actOn(container.id, (target: string): Promise<boolean> =>
      container.state === 'paused' ? this.client.unpause(target) : this.client.pause(target),
    );
  }

  /**
   * Ticks a container for a bulk action, or unticks it (#974).
   * @param id The container id.
   * @param on Whether it is ticked.
   */
  protected setChecked(id: string, on: boolean): void {
    this.checked.update((checked: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(checked);
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  /**
   * Unticks every container (#974).
   */
  protected clearChecked(): void {
    this.checked.set(new Set<string>());
  }

  /**
   * Lists a kind of container, or stops listing it and unticks those it hides, so nothing out of sight
   * stays ticked for the ribbon to act on.
   * @param group The kind of container.
   * @param on Whether to list it.
   */
  private setShown(group: ContainerGroup, on: boolean): void {
    if (!on) {
      this.setSelected(group, false);
    }
    this.shownGroups.update((shown: ReadonlySet<ContainerGroup>): ReadonlySet<ContainerGroup> => {
      const next: Set<ContainerGroup> = new Set<ContainerGroup>(shown);
      if (on) {
        next.add(group);
      } else {
        next.delete(group);
      }
      return next;
    });
  }

  /**
   * Ticks or unticks every listed container of a kind.
   * @param group The kind of container.
   * @param on Whether to tick them.
   */
  private setSelected(group: ContainerGroup, on: boolean): void {
    for (const id of this.listedIn(group)) {
      this.setChecked(id, on);
    }
  }

  /**
   * Gets the listed containers of a kind, on the Containers page only.
   * @param group The kind of container.
   * @returns Returns the containers' ids.
   */
  private listedIn(group: ContainerGroup): readonly string[] {
    if (this.kind() !== 'containers') {
      return [];
    }
    return this.containerRows()
      .map((row: TableRow): ContainerSummary => this.containerOf(row))
      .filter((container: ContainerSummary): boolean => groupOf(container.state) === group)
      .map((container: ContainerSummary): string => container.id);
  }

  /**
   * Runs one action on every ticked container, then reloads once (#974).
   * @param action What to do.
   * @returns Resolves once every container has answered.
   */
  protected async bulk(action: BulkAction): Promise<void> {
    const ids: readonly string[] = this.bulkIds(action);
    if (ids.length === 0 || this.busy()) {
      return;
    }
    if (
      action === 'remove' &&
      !(await this.confirmRemoval(
        `Remove ${ids.length} ${ids.length === 1 ? 'container' : 'containers'}?`,
        `The ${ids.length === 1 ? 'ticked container' : `${ids.length} ticked containers`} will be removed.`,
        'Their own files go with them; their volumes stay.',
      ))
    ) {
      return;
    }
    this.log.info('containers.view', `Bulk ${action}`, ids.length);
    this.busy.set(true);
    try {
      const results: readonly boolean[] = await Promise.all(
        ids.map((id: string): Promise<boolean> =>
          action === 'remove'
            ? this.removeContainer(id)
            : action === 'start' && this.stateOf(id) === 'paused'
              ? this.client.unpause(id)
              : this.client[action](id),
        ),
      );
      const failed: number = results.filter((ok: boolean): boolean => !ok).length;
      const verb: string = action === 'unpause' ? 'resume' : action;
      this.notice.set(
        failed === 0 ? null : `${failed} of ${ids.length} containers did not ${verb}.`,
      );
      if (action === 'remove') {
        this.checked.set(new Set<string>());
      }
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Gets the containers an action reaches: the ticked ones, or else the selected one, without any
   * it has nothing to do to.
   * @param action What to do.
   * @returns Returns the containers' ids.
   */
  private bulkIds(action: BulkAction): readonly string[] {
    const selected: string | null = this.selectedId();
    const candidates: readonly string[] =
      this.checked().size > 0 ? [...this.checked()] : selected === null ? [] : [selected];
    return candidates.filter((id: string): boolean => {
      const state: string | undefined = this.stateOf(id);
      switch (action) {
        case 'start':
          return state !== 'running';
        case 'stop':
          return state === 'running' || state === 'paused';
        case 'pause':
          return state === 'running';
        case 'unpause':
          return state === 'paused';
        default:
          return true;
      }
    });
  }

  /**
   * Determines whether an action has any container to reach.
   * @param action What to do.
   * @returns Returns true when it has.
   */
  private anyTargetFor(action: BulkAction): boolean {
    return this.bulkIds(action).some((id: string): boolean => this.stateOf(id) !== undefined);
  }

  /**
   * Gets a container's state.
   * @param id The container's id.
   * @returns Returns the state, or undefined when the container is not listed.
   */
  private stateOf(id: string): string | undefined {
    return this.containers().find((container: ContainerSummary): boolean => container.id === id)
      ?.state;
  }

  /**
   * Removes an image (#974). The engine refuses one a container still uses, which is said rather than
   * forced.
   * @param entry The image.
   * @returns Resolves once the engine has answered.
   */
  protected async removeImage(entry: ImageEntry): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.busy.set(true);
    try {
      const removed: boolean = await this.client.removeImage(entry.image.id);
      this.notice.set(
        removed
          ? null
          : `${this.displayTag(entry.image)} could not be removed${entry.usedBy > 0 ? ': a container uses it' : ''}.`,
      );
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Removes a volume (#974). The engine refuses one a container still mounts.
   * @param entry The volume.
   * @returns Resolves once the engine has answered.
   */
  protected async removeVolume(entry: VolumeEntry): Promise<void> {
    if (this.busy()) {
      return;
    }
    const name: string = this.displayVolume(entry.volume);
    if (
      !(await this.confirmRemoval(
        'Remove volume?',
        `“${name}” will be removed.`,
        'The data in it cannot be got back.',
      ))
    ) {
      return;
    }
    this.busy.set(true);
    try {
      const removed: boolean = await this.client.removeVolume(entry.volume.name);
      this.notice.set(
        removed
          ? null
          : `${this.displayVolume(entry.volume)} could not be removed${entry.usedBy > 0 ? ': a container mounts it' : ''}.`,
      );
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Opens the Run dialog, with an image when it was opened from one (#974).
   * @param image The image reference, or empty.
   */
  protected openRun(image: string = ''): void {
    this.runImage.set(image);
  }

  /**
   * Closes the Run dialog, showing the containers when one was run.
   * @param id The new container's id, or null.
   */
  protected onRunClosed(id: string | null): void {
    this.runImage.set(null);
    if (id !== null) {
      this.kind.set('containers');
      this.selectedId.set(id);
      void this.load();
    }
  }

  /**
   * Closes the Pull dialog, reloading the images when one was pulled.
   * @param pulled Whether an image was pulled.
   */
  protected onPullClosed(pulled: boolean): void {
    this.pullOpen.set(false);
    if (pulled) {
      void this.load();
    }
  }

  /**
   * Formats a container's published ports, as `8080→80` (#974).
   * @param container The container.
   * @returns Returns the ports, or a dash when it publishes none.
   */
  protected formatPorts(container: ContainerSummary): string {
    const published: readonly ContainerPort[] = (container.ports ?? []).filter(
      (port: ContainerPort): boolean => port.publicPort !== undefined,
    );
    const unique: Set<string> = new Set<string>(
      published.map(
        (port: ContainerPort): string =>
          `${port.publicPort}→${port.privatePort}${port.protocol === 'tcp' ? '' : `/${port.protocol}`}`,
      ),
    );
    return unique.size === 0 ? '—' : [...unique].join(', ');
  }

  /**
   * Formats a running container's CPU use (#974).
   * @param id The container id.
   * @returns Returns the percentage, or a dash when it is not running or not yet read.
   */
  protected formatCpu(id: string): string {
    const sample: ContainerStats | undefined = this.stats().get(id);
    return sample === undefined ? '—' : `${sample.cpuPercent.toFixed(1)}%`;
  }

  /**
   * Formats a running container's memory use (#974).
   * @param id The container id.
   * @returns Returns the size, or a dash when it is not running or not yet read.
   */
  protected formatMemory(id: string): string {
    const sample: ContainerStats | undefined = this.stats().get(id);
    return sample === undefined ? '—' : this.formatSize(sample.memoryBytes);
  }

  /**
   * Builds the display name of a volume: its name, shortened when the engine made it up.
   * @param volume The volume.
   * @returns Returns the display name.
   */
  protected displayVolume(volume: VolumeSummary): string {
    return volume.anonymous ? `${volume.name.slice(0, 12)}… (anonymous)` : volume.name;
  }

  /**
   * Gets a Volumes table row's entry.
   * @param row The row.
   * @returns Returns the entry.
   */
  protected volumeOf(row: TableRow): VolumeEntry {
    return row.data as VolumeEntry;
  }

  /**
   * Reads the running containers' CPU and memory.
   * @returns Resolves once they are shown.
   */
  private async readStats(): Promise<void> {
    // One read at a time: with fifty containers a tick is fifty engine requests, and an engine that
    // takes longer than the interval to answer must not be asked again before it has.
    if (this.statsInFlight) {
      return;
    }
    const running: readonly string[] = this.containers()
      .filter((container: ContainerSummary): boolean => this.isRunning(container))
      .map((container: ContainerSummary): string => container.id);
    if (running.length === 0) {
      this.stats.set(new Map<string, ContainerStats>());
      return;
    }
    this.statsInFlight = true;
    this.statsTick += 1;
    const tick: number = this.statsTick;
    try {
      const samples: readonly ContainerStats[] = await this.client.stats(running);
      if (tick !== this.statsTick) {
        return;
      }
      this.stats.set(
        new Map<string, ContainerStats>(
          samples.map((sample: ContainerStats): [string, ContainerStats] => [sample.id, sample]),
        ),
      );
    } finally {
      this.statsInFlight = false;
    }
  }

  /**
   * Shows a container's logs in the bottom panel, read through the engine's plugin and following the
   * container as it writes (#973) — no terminal and no engine CLI needed.
   * @param container The container to show.
   */
  protected viewLogs(container: ContainerSummary): void {
    this.log.info('containers.view', 'View logs', this.displayName(container), container.id);
    this.terminals.openLogs(`Logs: ${this.displayName(container)}`, container.id);
    this.showOutput();
  }

  /**
   * Opens an interactive shell in a running container (`<engine> exec`): the shell Open Shell With
   * names, or for Automatic bash when present, else sh.
   * @param container The container to open a shell in.
   */
  protected openShell(container: ContainerSummary): void {
    const cli: string | null = this.client.engineCli();
    if (cli === null) {
      // Not offered without the engine's CLI on this machine (#973); reached only from a stale menu.
      return;
    }
    this.log.info('containers.view', 'Open shell', this.displayName(container), container.id);
    this.terminals.open(
      `${this.displayName(container)} — shell`,
      `"${cli}"${this.engineHostFlag()} exec -it ${container.id} ${this.shellCommand()}`,
    );
    this.showOutput();
  }

  /**
   * Gets the engine CLI's flag for the Engine Address set, so a shell opens on the engine the view is
   * showing. Docker and Podman both take `-H`.
   * @returns Returns the flag and its leading space, or nothing for a discovered engine.
   */
  private engineHostFlag(): string {
    const address: string = this.settings.get('containers.engineAddress').trim();
    return this.settings.get('containers.engineAddressMode') === 'custom' && address !== ''
      ? ` -H "${address}"`
      : '';
  }

  /**
   * Gets the command `exec` runs, from the Open Shell With setting.
   * @returns Returns the command.
   */
  private shellCommand(): string {
    const shell: ContainerShell = this.settings.get('containers.shell');
    switch (shell) {
      case 'automatic':
        return "sh -c 'command -v bash >/dev/null && exec bash || exec sh'";
      case 'custom':
        return this.settings.get('containers.shellCustom').trim() || 'sh';
      default:
        return shell;
    }
  }

  /**
   * Reloads the container and image lists.
   */
  protected refresh(): void {
    void this.load();
  }

  /**
   * Installs the container engine the empty state offers, then reloads so the dashboard fills in
   * without the user going looking for a refresh.
   */
  protected async installEngine(): Promise<void> {
    await this.enginePrompt.installFirstCandidate();
    await this.client.refreshEngines();
    await this.load();
  }

  /**
   * Determines whether a container is running.
   * @param container The container to test.
   * @returns Returns true when the container's state is `running`.
   */
  protected isRunning(container: ContainerSummary): boolean {
    return container.state === 'running';
  }

  /**
   * Tones a container's status chip by its state: running is success, paused or restarting a warning,
   * a dead container danger, and a stopped one neutral.
   * @param container The container.
   * @returns Returns the tone.
   */
  protected statusTone(container: ContainerSummary): ChipTone {
    switch (container.state) {
      case 'running':
        return 'success';
      case 'paused':
      case 'restarting':
        return 'warning';
      case 'dead':
        return 'danger';
      default:
        return 'neutral';
    }
  }

  /**
   * Builds the display name for a container: its first name, or a short id when it has none.
   * @param container The container to name.
   * @returns Returns the display name.
   */
  protected displayName(container: ContainerSummary): string {
    return container.names[0] ?? container.id.slice(0, 12);
  }

  /**
   * Builds the display tag for an image: its first repository tag, a short id for a dangling image.
   * @param image The image to label.
   * @returns Returns the display tag.
   */
  protected displayTag(image: ImageSummary): string {
    return image.tags[0] ?? `<none> (${image.id.replace(/^sha256:/, '').slice(0, 12)})`;
  }

  /**
   * Formats a byte count as a human-readable size.
   * @param bytes The size in bytes.
   * @returns Returns the formatted size (for example `12.3 MB`).
   */
  protected formatSize(bytes: number): string {
    const units: readonly string[] = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size: number = bytes;
    let unit: number = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${unit === 0 ? size : size.toFixed(1)} ${units[unit]}`;
  }

  /**
   * Runs a ribbon action on the ticked containers, or else on the selected one.
   * @param action The bulk form of the action.
   * @param onSelected Runs it on the selected container.
   */
  private actOnTargets(
    action: 'start' | 'stop' | 'restart' | 'remove',
    onSelected: (id: string) => void,
  ): void {
    if (this.checked().size > 0) {
      void this.bulk(action);
      return;
    }
    const id: string | null = this.selectedId();
    if (id !== null) {
      onSelected(id);
    }
  }

  /**
   * Streams the selected container's logs (ribbon action).
   */
  private logsSelected(): void {
    const container: ContainerSummary | undefined = this.selectedContainer();
    if (container !== undefined) {
      this.viewLogs(container);
    }
  }

  /**
   * Opens a shell in the selected running container (ribbon action).
   */
  private shellSelected(): void {
    const container: ContainerSummary | undefined = this.selectedContainer();
    if (container !== undefined && this.isRunning(container)) {
      this.openShell(container);
    }
  }

  /**
   * Gets the currently-selected container, or undefined when none is selected.
   * @returns Returns the selected container, or undefined.
   */
  private selectedContainer(): ContainerSummary | undefined {
    const id: string | null = this.selectedId();
    return id === null
      ? undefined
      : this.containers().find((container: ContainerSummary): boolean => container.id === id);
  }

  /**
   * Runs one container action against the daemon, then reloads. Ignored while another action is in
   * flight.
   * @param id The container id.
   * @param action The daemon call to make.
   * @returns Returns a promise that resolves once the action and reload settle.
   */
  private async actOn(id: string, action: (id: string) => Promise<boolean>): Promise<void> {
    if (this.busy()) {
      return;
    }
    this.log.trace('containers.view', 'Running container action', id);
    this.busy.set(true);
    try {
      const accepted: boolean = await action(id);
      this.log.debug('containers.view', 'Container action settled', id, accepted);
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  /**
   * Reads the daemon status and, when reachable, the container and image lists, dropping a selection
   * that no longer exists.
   * @returns Returns a promise that resolves once the snapshot has loaded.
   */
  private async load(): Promise<void> {
    this.log.trace('containers.view', 'Loading daemon snapshot');
    // Awaited before anything is decided: an empty engine list means "not known yet" until the main
    // process has answered once, and only then means "no engine is installed".
    await this.client.ready();
    const available: boolean = (await this.client.status()).available;
    this.available.set(available);
    if (!available) {
      this.containers.set([]);
      this.images.set([]);
      this.volumes.set([]);
      if (this.noEngineInstalled()) {
        // Offered here rather than on construction, so the offer follows the discovery that there is
        // nothing to talk to rather than the mere existence of the tab.
        this.enginePrompt.offer();
      }
      return;
    }
    const [containers, images, volumes]: [ContainerSummary[], ImageSummary[], VolumeSummary[]] =
      await Promise.all([
        this.client.listContainers(),
        this.client.listImages(),
        this.client.listVolumes(),
      ]);
    this.log.debug('containers.view', 'Loaded snapshot', containers.length, images.length);
    this.containers.set(containers);
    this.images.set(images);
    this.volumes.set(volumes);
    // A ticked container that has gone is no longer something an action can act on.
    const present: ReadonlySet<string> = new Set<string>(
      containers.map((container: ContainerSummary): string => container.id),
    );
    this.checked.update(
      (checked: ReadonlySet<string>): ReadonlySet<string> =>
        new Set<string>([...checked].filter((id: string): boolean => present.has(id))),
    );
    const id: string | null = this.selectedId();
    if (
      id !== null &&
      !containers.some((container: ContainerSummary): boolean => container.id === id)
    ) {
      this.selectedId.set(null);
    }
  }
}

/**
 * Gets whether a container runs an image: its image reference names one of the image's tags, or the
 * image's own id.
 * @param container The container.
 * @param image The image.
 * @returns Returns true when it does.
 */
function runsImage(container: ContainerSummary, image: ImageSummary): boolean {
  const reference: string = container.image;
  return (
    image.tags.includes(reference) ||
    image.tags.includes(`${reference}:latest`) ||
    image.id === reference ||
    (reference.length > 0 &&
      image.id.replace(/^sha256:/, '').startsWith(reference.replace(/^sha256:/, '')))
  );
}
