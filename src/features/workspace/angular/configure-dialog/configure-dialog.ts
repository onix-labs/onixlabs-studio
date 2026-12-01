import { Settings } from '@shared/angular/services/settings/settings';
import { RUN_IN_TERMINAL_ADAPTERS } from '@features/workspace/angular/debug/debug-session';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { StudioConfig } from '@shared/angular/services/studio/studio-config';
import { Log } from '@shared/angular/services/log/log';
import { ConfigureDialog } from '@shared/angular/services/configure-dialog/configure-dialog';
import { WorkspaceCapabilities } from '@shared/angular/services/workspace/workspace-capabilities';
import {
  OPEN_PRINTED_ADDRESS,
  RunBeforeRun,
  RunConfiguration,
  RunDebugConsole,
} from '@shared/api/studio';
import { SYSTEM_BROWSER, webAddress, type BrowserInfo } from '@shared/api/browsers';
import { Browsers } from '@shared/angular/services/browsers/browsers';
import { localAddressIn } from '@shared/angular/services/browsers/printed-address';
import { Icon } from '@shared/angular/icons/icon';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Dropdown, DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Toggle } from '@shared/angular/components/forms/toggle/toggle';
import { Alert, AlertTone } from '@shared/angular/components/alert/alert';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { Textarea } from '@shared/angular/components/forms/textarea/textarea';
import { TreeRow, TreeView } from '@shared/angular/components/tree-view/tree-view';
import {
  AutoConfigureOutcome,
  RunConfigurationAgent,
} from '@features/workspace/angular/run-configuration-agent/run-configuration-agent';
import { runConfigurationKindLabel } from './run-configuration-kinds';

/**
 * A group of run configurations sharing a provider kind, shown as a collapsible parent row in the
 * dialog's tree.
 */
interface ConfigurationGroup {
  /**
   * Gets the provider kind the group's configurations belong to.
   */
  readonly kind: string;

  /**
   * Gets the group's configurations.
   */
  readonly configurations: readonly RunConfiguration[];
}

/**
 * The payload a Configure-dialog tree row carries, read by the projected row template. A row is
 * either a provider-kind group or one configuration beneath it.
 */
export interface ConfigurationRow {
  /**
   * Gets the label the row shows.
   */
  readonly label: string;

  /**
   * Gets a value indicating whether the row is a provider-kind group rather than a configuration.
   */
  readonly isGroup: boolean;

  /**
   * Gets the configuration the row stands for, or null for a group row.
   */
  readonly configuration: RunConfiguration | null;
}

/**
 * The kinds of project whose run command can skip or force its build.
 */
const BUILD_STEP_KINDS: ReadonlySet<string> = new Set<string>(['dotnet', 'cpp', 'rust']);

/**
 * Prefixes distinguishing the two row kinds in the tree's flat id space, which has to be unique
 * across both: a group keyed by its provider kind, a configuration by its own id.
 */
const GROUP_PREFIX: string = 'group:';
const CONFIGURATION_PREFIX: string = 'config:';

/**
 * Says what a configuration opens in a browser as it runs, for the Open Browser choice: nothing, the
 * first address its program prints, or an address of its own.
 */
type OpenBrowserMode = '' | 'printed' | 'address';

/**
 * The run-configuration Configure dialog: a master-detail editor over the active workspace's `.studio`
 * run configurations. The tree on the left groups them by provider kind and carries its own New,
 * Duplicate and Delete controls; the form on the right edits the selected configuration's name, build
 * configuration and target (shown only when the provider declares them), program, arguments, working
 * directory, environment variables, and whether it runs or debugs. Edits are made against a draft copy
 * taken when the dialog opens, so Cancel discards them and Save writes the whole set back to
 * `workspace.json` through {@link StudioConfig}.
 *
 * Auto-configure — where the workspace's own agent is asked to author configurations — opens as its own
 * modal raised from this one, so it parents to this window rather than reaching past it to the main
 * window. Its content is still to be designed; the agent seam it will drive
 * ({@link import('@features/workspace/angular/run-configuration-agent/run-configuration-agent').RunConfigurationAgent})
 * is untouched and unwired in the meantime.
 */
@Component({
  selector: 'app-configure-dialog',
  imports: [
    Alert,
    AppIcon,
    Textarea,
    Button,
    ButtonRow,
    Modal,
    ModalContent,
    Dropdown,
    SettingRow,
    TextField,
    Toggle,
    TreeView,
  ],
  templateUrl: './configure-dialog.html',
  styleUrl: './configure-dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfigureDialogPanel {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the dialog's open-state service.
   */
  protected readonly dialog: ConfigureDialog = inject(ConfigureDialog);

  /**
   * Holds the active workspace's `.studio` configuration, the source and sink of the run configurations.
   */
  private readonly studio: StudioConfig = inject(StudioConfig);

  /**
   * Holds the settings, for what a new configuration starts with.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the active workspace's capabilities and kind, gating the build-configuration and target
   * selectors and binding a new configuration to the active ecosystem.
   */
  private readonly workspaceCapabilities: WorkspaceCapabilities = inject(WorkspaceCapabilities);

  /**
   * Holds the working copy of the run configurations, edited while the dialog is open and written back
   * on Save.
   */
  private readonly draft: WritableSignal<readonly RunConfiguration[]> = signal<
    readonly RunConfiguration[]
  >([]);

  /**
   * Holds the id of the selected configuration, or null when none is selected.
   */
  private readonly selectedId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds whether the Auto-configure modal is open. It is raised from inside this dialog's own content
   * so it parents to this window and dims it, rather than reaching past it to the main window.
   */
  protected readonly autoConfigureOpen: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the agent that Auto-Configure starts.
   */
  private readonly autoConfigureAgent: RunConfigurationAgent = inject(RunConfigurationAgent);

  /**
   * Gets whether Auto-Configure's agent is at work.
   */
  protected readonly autoConfiguring: Signal<boolean> = this.autoConfigureAgent.running;

  /**
   * Holds what Auto-Configure has to report instead of closing, or null when it has nothing.
   */
  protected readonly autoConfigureProblem: WritableSignal<{
    readonly tone: AlertTone;
    readonly message: string;
  } | null> = signal<{ readonly tone: AlertTone; readonly message: string } | null>(null);

  /**
   * Holds the provider kinds whose groups are collapsed. Collapsed rather than expanded is tracked so
   * a group the agent adds while the dialog is open arrives open, showing what landed.
   */
  private readonly collapsedKinds: WritableSignal<ReadonlySet<string>> = signal<
    ReadonlySet<string>
  >(new Set<string>());

  /**
   * Gets whether the dialog is open.
   */
  protected readonly isOpen: Signal<boolean> = this.dialog.isOpen;

  /**
   * Gets the working configurations grouped by provider kind, for the list.
   */
  protected readonly groups: Signal<readonly ConfigurationGroup[]> = computed(
    (): readonly ConfigurationGroup[] => {
      const byKind: Map<string, RunConfiguration[]> = new Map<string, RunConfiguration[]>();
      for (const configuration of this.draft()) {
        const existing: RunConfiguration[] = byKind.get(configuration.providerKind) ?? [];
        existing.push(configuration);
        byKind.set(configuration.providerKind, existing);
      }
      return [...byKind.entries()].map(
        ([kind, configurations]: [string, RunConfiguration[]]): ConfigurationGroup => ({
          kind,
          configurations,
        }),
      );
    },
  );

  /**
   * Gets the tree's flattened rows: each provider-kind group followed by its configurations, with a
   * collapsed group contributing its own row and none beneath it.
   */
  protected readonly rows: Signal<readonly TreeRow[]> = computed((): readonly TreeRow[] => {
    const collapsed: ReadonlySet<string> = this.collapsedKinds();
    const rows: TreeRow[] = [];
    for (const group of this.groups()) {
      const expanded: boolean = !collapsed.has(group.kind);
      rows.push({
        id: `${GROUP_PREFIX}${group.kind}`,
        depth: 0,
        expandable: true,
        expanded,
        data: {
          label: runConfigurationKindLabel(group.kind),
          isGroup: true,
          configuration: null,
        } satisfies ConfigurationRow,
      });
      if (!expanded) {
        continue;
      }
      for (const configuration of group.configurations) {
        rows.push({
          id: `${CONFIGURATION_PREFIX}${configuration.id}`,
          depth: 1,
          expandable: false,
          expanded: false,
          data: {
            label: configuration.name,
            isGroup: false,
            configuration,
          } satisfies ConfigurationRow,
        });
      }
    }
    return rows;
  });

  /**
   * Gets the tree's selected row id, which is the selected configuration's row rather than its bare
   * id — the tree's id space spans groups and configurations alike.
   */
  protected readonly selectedRowId: Signal<string | null> = computed((): string | null => {
    const id: string | null = this.selectedId();
    return id === null ? null : `${CONFIGURATION_PREFIX}${id}`;
  });

  /**
   * Gets the selected configuration, or null when none is selected.
   */
  protected readonly selected: Signal<RunConfiguration | null> = computed(
    (): RunConfiguration | null =>
      this.draft().find(
        (configuration: RunConfiguration): boolean => configuration.id === this.selectedId(),
      ) ?? null,
  );

  /**
   * Gets the build-configuration options offered by the detail form, or an empty list when the provider
   * has none.
   */
  protected readonly buildConfigOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] =>
      this.workspaceCapabilities
        .capabilities()
        ?.buildConfigurations.map((configuration): DropdownOption => ({
          value: configuration.id,
          label: configuration.name,
        })) ?? [],
  );

  /**
   * Gets the target options offered by the detail form, or an empty list when the provider has none.
   */
  protected readonly targetOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] =>
      this.workspaceCapabilities.capabilities()?.target?.options.map((option): DropdownOption => ({
        value: option.id,
        label: option.name,
      })) ?? [],
  );

  /**
   * Gets the label for the target selector (the provider's target-axis label), defaulting to `Target`.
   */
  protected readonly targetLabel: Signal<string> = computed(
    (): string => this.workspaceCapabilities.capabilities()?.target?.label ?? 'Target',
  );

  /**
   * Gets whether the build-configuration selector is shown.
   */
  protected readonly hasBuildConfigs: Signal<boolean> = computed(
    (): boolean => this.buildConfigOptions().length > 0,
  );

  /**
   * Gets whether the target selector is shown.
   */
  protected readonly hasTarget: Signal<boolean> = computed(
    (): boolean => this.workspaceCapabilities.capabilities()?.target != null,
  );

  /**
   * Gets the selected configuration's arguments as a single space-joined string, for the arguments
   * field.
   */
  protected readonly argsText: Signal<string> = computed(
    (): string => this.selected()?.args?.join(' ') ?? '',
  );

  /**
   * Gets the selected configuration's environment as `KEY=value` lines, for the environment field.
   */
  protected readonly envText: Signal<string> = computed((): string =>
    Object.entries(this.selected()?.env ?? {})
      .map(([key, value]: [string, string]): string => `${key}=${value}`)
      .join('\n'),
  );

  /**
   * Gets whether the selected configuration runs under the debugger.
   */
  protected readonly isDebug: Signal<boolean> = computed(
    (): boolean => this.selected()?.mode === 'debug',
  );

  /**
   * Gets whether the selected configuration is the workspace's default — the one Mission Control's Run
   * button single-presses.
   */
  protected readonly isDefault: Signal<boolean> = computed(
    (): boolean => this.selected()?.default === true,
  );

  /**
   * Gets whether the selected configuration's run has a build step to choose for: it runs through its
   * toolchain, rather than launching a named program, and that toolchain can skip or force the build.
   */
  protected readonly hasBuildStep: Signal<boolean> = computed((): boolean => {
    const configuration: RunConfiguration | null = this.selected();
    return (
      configuration !== null &&
      configuration.mode === 'run' &&
      configuration.program === undefined &&
      BUILD_STEP_KINDS.has(configuration.providerKind)
    );
  });

  /**
   * Gets whether the workspace's debugger offers both places for a debuggee's console.
   */
  protected readonly hasDebugConsoleChoice: Signal<boolean> = computed(
    (): boolean =>
      this.isDebug() &&
      RUN_IN_TERMINAL_ADAPTERS.has(this.workspaceCapabilities.capabilities()?.debug?.adapter ?? ''),
  );

  /**
   * Gets whether the selected configuration is a CMake project's.
   */
  protected readonly isCmake: Signal<boolean> = computed(
    (): boolean => this.selected()?.providerKind === 'cpp',
  );

  /**
   * Lists the Before Run choices.
   */
  protected readonly beforeRunOptions: readonly DropdownOption[] = [
    { value: 'last-build', label: 'Use Last Build (Builds if None)' },
    { value: 'build', label: 'Build' },
    { value: 'rebuild', label: 'Rebuild' },
  ];

  /**
   * Lists the Debug Console choices.
   */
  protected readonly debugConsoleOptions: readonly DropdownOption[] = [
    { value: 'integrated-terminal', label: 'Integrated Terminal' },
    { value: 'debug-console', label: 'Debug Console' },
  ];

  /**
   * Holds the browsers found on the machine, which a configuration can open its address in.
   */
  private readonly browsers: Browsers = inject(Browsers);

  /**
   * Holds the configurations whose Open Browser is set to an address not yet typed: the choice is
   * shown while the field is still empty.
   */
  private readonly addressModes: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Gets the Open Browser choice's label.
   */
  protected readonly openBrowserLabel: string = $localize`:Run configuration field, what opens in a browser as the configuration runs:Open Browser`;

  /**
   * Gets the address field's label.
   */
  protected readonly openBrowserAddressLabel: string = $localize`:Run configuration field, the web address opened in a browser once the program is up:Address`;

  /**
   * Gets the browser choice's label.
   */
  protected readonly browserLabel: string = $localize`:Run configuration field, the browser the configuration's address opens in:Browser`;

  /**
   * Lists the Open Browser choices.
   */
  protected readonly openBrowserOptions: readonly DropdownOption[] = [
    { value: '', label: $localize`:Open Browser choice, open nothing:Off` },
    {
      value: OPEN_PRINTED_ADDRESS,
      label: $localize`:Open Browser choice, the first address on this computer that the program prints, as dev servers do once they are listening:First Address the Program Prints`,
    },
    {
      value: 'address',
      label: $localize`:Open Browser choice, an address typed below:This Address`,
    },
  ];

  /**
   * Gets the selected configuration's Open Browser choice.
   */
  protected readonly openBrowserMode: Signal<OpenBrowserMode> = computed((): OpenBrowserMode => {
    const configuration: RunConfiguration | null = this.selected();
    if (configuration === null) {
      return '';
    }
    if (configuration.openBrowser === OPEN_PRINTED_ADDRESS) {
      return 'printed';
    }
    return configuration.openBrowser !== undefined || this.addressModes().has(configuration.id)
      ? 'address'
      : '';
  });

  /**
   * Gets the warning shown under an Open Browser address that is not on this computer.
   */
  protected readonly openBrowserElsewhereWarning: string = $localize`:Warning under a run configuration's Open Browser address that is not on this computer:This address is not on this computer. It opens as soon as the run starts, and is treated like any other link from content.`;

  /**
   * Gets whether the selected configuration's Open Browser address is a web address that is not on
   * this computer: anyone who commits the workspace file chooses what opens, so the dialog says so.
   */
  protected readonly openBrowserIsElsewhere: Signal<boolean> = computed((): boolean => {
    const typed: string | undefined = this.selected()?.openBrowser;
    if (typed === undefined || typed === OPEN_PRINTED_ADDRESS) {
      return false;
    }
    const address: string | undefined = typedWebAddress(typed);
    return address !== undefined && localAddressIn(address) === undefined;
  });

  /**
   * Gets the browsers the configuration's address can open in: Settings' choice, the system's default,
   * and each browser found.
   */
  protected readonly browserOptions: Signal<readonly DropdownOption[]> = computed(
    (): readonly DropdownOption[] => [
      {
        value: '',
        label: $localize`:Run configuration browser choice, the one Settings › Browser names:As in Settings`,
      },
      {
        value: SYSTEM_BROWSER,
        label: $localize`:Run configuration browser choice, the operating system's default browser:System Default`,
      },
      ...this.browsers.detected().map(browserOption),
    ],
  );

  /**
   * Gets whether the selected configuration presents its terminal in its own window.
   */
  protected readonly isWindowPresentation: Signal<boolean> = computed(
    (): boolean => this.selected()?.presentation === 'window',
  );

  /**
   * Seeds the draft from the persisted configurations whenever the dialog opens, so edits start from
   * the current state and Cancel simply discards the draft.
   */
  public constructor() {
    // Seeds the draft when the dialog opens, and re-seeds it whenever the persisted set changes while
    // it is open — which is how the agent's writes appear in the list as it authors them (it writes
    // straight to `.studio` through its own tools). The selection is kept when it still exists, so a
    // configuration the user is reading does not jump under them as new ones land.
    effect((): void => {
      if (!this.dialog.isOpen()) {
        untracked((): void => this.onAutoConfigureClose());
        return;
      }
      const configurations: RunConfiguration[] = this.studio
        .runConfigurations()
        .map((configuration: RunConfiguration): RunConfiguration => ({ ...configuration }));
      this.draft.set(configurations);
      const selected: string | null = untracked((): string | null => this.selectedId());
      const stillPresent: boolean = configurations.some(
        (configuration: RunConfiguration): boolean => configuration.id === selected,
      );
      if (!stillPresent) {
        this.selectedId.set(configurations[0]?.id ?? null);
      }
    });
  }

  /**
   * Opens the Auto-configure modal, where the agent will be asked to author configurations.
   */
  protected onAutoConfigure(): void {
    this.log.info('workspace.run', 'Auto-configure modal opened');
    this.autoConfigureProblem.set(null);
    this.autoConfigureOpen.set(true);
  }

  /**
   * Starts Auto-Configure's agent. Its configurations land in the list as it writes them, so the
   * modal closes once it is done, unless there is something to say.
   */
  protected async onStartAutoConfigure(): Promise<void> {
    this.autoConfigureProblem.set(null);
    const outcome: AutoConfigureOutcome = await this.autoConfigureAgent.configure();
    if (!this.autoConfigureOpen()) {
      return;
    }
    if (outcome.status === 'failed') {
      this.autoConfigureProblem.set({ tone: 'danger', message: outcome.message });
    } else if (outcome.status === 'completed' && this.studio.runConfigurations().length === 0) {
      this.autoConfigureProblem.set({
        tone: 'info',
        message: 'The agent found nothing to run in this workspace.',
      });
    } else {
      this.autoConfigureOpen.set(false);
    }
  }

  /**
   * Closes the Auto-Configure modal, stopping its agent if it is still at work.
   */
  protected onAutoConfigureClose(): void {
    this.autoConfigureAgent.cancel();
    this.autoConfigureOpen.set(false);
  }

  /**
   * Narrows a tree row's payload for the projected row template, which receives the row untyped.
   * @param row The tree row.
   * @returns Returns the row's Configure-dialog payload.
   */
  protected asRow(row: TreeRow): ConfigurationRow {
    return row.data as ConfigurationRow;
  }

  /**
   * Handles a click on a tree row: a group row toggles, a configuration row is selected for editing.
   * @param row The clicked row.
   */
  protected onRowClick(row: TreeRow): void {
    const data: ConfigurationRow = row.data as ConfigurationRow;
    if (!data.isGroup) {
      this.selectedId.set(data.configuration?.id ?? null);
      return;
    }
    const kind: string = row.id.slice(GROUP_PREFIX.length);
    this.collapsedKinds.update((kinds: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(kinds);
      if (!next.delete(kind)) {
        next.add(kind);
      }
      return next;
    });
  }

  /**
   * Adds a new configuration bound to the active provider kind and selects it.
   */
  protected onNew(): void {
    const configuration: RunConfiguration = {
      id: crypto.randomUUID(),
      name: 'New Configuration',
      providerKind: this.workspaceCapabilities.kind() ?? 'dotnet',
      mode: 'run',
      ...(this.settings.get('workspaces.newConfigurationsShowOutputIn') === 'window'
        ? { presentation: 'window' as const }
        : {}),
    };
    this.log.debug(
      'workspace.run',
      'New run configuration added to draft',
      configuration.providerKind,
    );
    this.draft.update((list: readonly RunConfiguration[]): readonly RunConfiguration[] => [
      ...list,
      configuration,
    ]);
    this.selectedId.set(configuration.id);
  }

  /**
   * Duplicates the selected configuration and selects the copy.
   */
  protected onDuplicate(): void {
    const source: RunConfiguration | null = this.selected();
    if (source === null) {
      return;
    }
    const copy: RunConfiguration = {
      ...source,
      id: crypto.randomUUID(),
      name: `${source.name} copy`,
    };
    this.draft.update((list: readonly RunConfiguration[]): readonly RunConfiguration[] => [
      ...list,
      copy,
    ]);
    this.selectedId.set(copy.id);
  }

  /**
   * Deletes the selected configuration and selects the first remaining one.
   */
  protected onDelete(): void {
    const id: string | null = this.selectedId();
    if (id === null) {
      return;
    }
    this.log.debug('workspace.run', 'Run configuration deleted from draft', id);
    this.draft.update((list: readonly RunConfiguration[]): readonly RunConfiguration[] =>
      list.filter((configuration: RunConfiguration): boolean => configuration.id !== id),
    );
    this.selectedId.set(this.draft()[0]?.id ?? null);
  }

  /**
   * Updates the selected configuration's name.
   * @param name The new name.
   */
  protected onName(name: string): void {
    this.patch({ name });
  }

  /**
   * Updates the selected configuration's build configuration.
   * @param buildConfiguration The build-configuration id.
   */
  protected onBuildConfiguration(buildConfiguration: string): void {
    this.patch({
      buildConfiguration: buildConfiguration.length > 0 ? buildConfiguration : undefined,
    });
  }

  /**
   * Updates the selected configuration's target.
   * @param target The target-option id.
   */
  protected onTarget(target: string): void {
    this.patch({ target: target.length > 0 ? target : undefined });
  }

  /**
   * Updates the selected configuration's program.
   * @param program The program.
   */
  protected onProgram(program: string): void {
    this.patch({ program: program.length > 0 ? program : undefined });
  }

  /**
   * Updates the selected configuration's arguments from a space-separated string.
   * @param text The arguments text.
   */
  protected onArgs(text: string): void {
    const args: string[] = text
      .split(/\s+/)
      .filter((argument: string): boolean => argument.length > 0);
    this.patch({ args: args.length > 0 ? args : undefined });
  }

  /**
   * Updates the selected configuration's working directory.
   * @param cwd The working directory.
   */
  protected onCwd(cwd: string): void {
    this.patch({ cwd: cwd.length > 0 ? cwd : undefined });
  }

  /**
   * Updates the selected configuration's environment from `KEY=value` lines.
   * @param text The environment text.
   */
  protected onEnv(text: string): void {
    const env: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const separator: number = line.indexOf('=');
      if (separator <= 0) {
        continue;
      }
      const key: string = line.slice(0, separator).trim();
      if (key.length > 0) {
        env[key] = line.slice(separator + 1).trim();
      }
    }
    this.patch({ env: Object.keys(env).length > 0 ? env : undefined });
  }

  /**
   * Updates whether the selected configuration runs or debugs.
   * @param debug Whether the configuration debugs.
   */
  protected onModeChange(debug: boolean): void {
    this.patch({ mode: debug ? 'debug' : 'run' });
  }

  /**
   * Sets or clears the selected configuration as the workspace's default. A workspace has at most one
   * default, so turning this on clears the flag on every other configuration; the flag is dropped
   * rather than written false, keeping the persisted file minimal.
   * @param isDefault Whether the selected configuration should be the default.
   */
  protected onDefaultChange(isDefault: boolean): void {
    const id: string | null = this.selectedId();
    if (id === null) {
      return;
    }
    this.draft.update((list: readonly RunConfiguration[]): readonly RunConfiguration[] =>
      list.map((configuration: RunConfiguration): RunConfiguration => {
        if (configuration.id === id) {
          return { ...configuration, default: isDefault ? true : undefined };
        }
        // Only one default per workspace: setting this one the default clears any other's flag.
        return isDefault && configuration.default === true
          ? { ...configuration, default: undefined }
          : configuration;
      }),
    );
  }

  /**
   * Applies the Before Run choice.
   * @param beforeRun The choice.
   */
  protected onBeforeRun(beforeRun: string): void {
    this.patch({ beforeRun: beforeRun === 'build' ? undefined : (beforeRun as RunBeforeRun) });
  }

  /**
   * Applies the Stop at Entry tick.
   * @param stopAtEntry Whether the debugger stops on the first line.
   */
  protected onStopAtEntry(stopAtEntry: boolean): void {
    this.patch({ stopAtEntry: stopAtEntry ? true : undefined });
  }

  /**
   * Applies the Debug Console choice.
   * @param debugConsole The choice.
   */
  protected onDebugConsole(debugConsole: string): void {
    this.patch({ debugConsole: debugConsole as RunDebugConsole });
  }

  /**
   * Applies the CMake Build Folder field.
   * @param folder The folder.
   */
  protected onCmakeBuildFolder(folder: string): void {
    this.patch({ cmakeBuildFolder: folder.length > 0 ? folder : undefined });
  }

  /**
   * Applies the presentation toggle: on presents the run's terminal in its own OS window; off
   * returns to the default (the field is dropped, so the persisted file stays minimal).
   * @param window Whether the run's terminal presents in its own window.
   */
  protected onPresentationChange(window: boolean): void {
    this.patch({ presentation: window ? 'window' : undefined });
  }

  /**
   * Applies the Open Browser choice. An address keeps the one typed, if any, until it is typed.
   * @param mode The choice.
   */
  protected onOpenBrowserMode(mode: string): void {
    const configuration: RunConfiguration | null = this.selected();
    if (configuration === null) {
      return;
    }
    this.addressModes.update((ids: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(ids);
      if (mode === 'address') {
        next.add(configuration.id);
      } else {
        next.delete(configuration.id);
      }
      return next;
    });
    if (mode === OPEN_PRINTED_ADDRESS) {
      this.patch({ openBrowser: OPEN_PRINTED_ADDRESS });
    } else if (mode === 'address') {
      this.patch({
        openBrowser:
          configuration.openBrowser === OPEN_PRINTED_ADDRESS
            ? undefined
            : configuration.openBrowser,
      });
    } else {
      this.patch({ openBrowser: undefined, browser: undefined });
    }
  }

  /**
   * Applies the typed address. It is kept as typed while the dialog is open and made a web address
   * when the configurations are saved.
   * @param address The address.
   */
  protected onOpenBrowserAddress(address: string): void {
    const trimmed: string = address.trim();
    this.patch({ openBrowser: trimmed.length > 0 ? trimmed : undefined });
  }

  /**
   * Applies the browser choice.
   * @param browser The browser's identifier, or the empty string for Settings' choice.
   */
  protected onBrowser(browser: string): void {
    this.patch({ browser: browser.length > 0 ? browser : undefined });
  }

  /**
   * Persists the draft configurations and closes the dialog.
   */
  protected onSave(): void {
    this.log.info('workspace.run', 'Run configurations saved', this.draft().length);
    void this.studio.saveRunConfigurations(this.draft().map(withWebAddress));
    this.dialog.close();
  }

  /**
   * Discards the draft and closes the dialog.
   */
  protected onCancel(): void {
    this.dialog.close();
  }

  /**
   * Applies a patch to the selected configuration in the draft.
   * @param patch The fields to change.
   */
  private patch(patch: Partial<RunConfiguration>): void {
    const id: string | null = this.selectedId();
    if (id === null) {
      return;
    }
    this.draft.update((list: readonly RunConfiguration[]): readonly RunConfiguration[] =>
      list.map((configuration: RunConfiguration): RunConfiguration =>
        configuration.id === id ? { ...configuration, ...patch } : configuration,
      ),
    );
  }
}

/**
 * Offers a browser found on the machine as a choice.
 * @param browser The browser.
 * @returns Returns the choice.
 */
function browserOption(browser: BrowserInfo): DropdownOption {
  return { value: browser.id, label: browser.name };
}

/**
 * Reads a typed address as a web address: `localhost:5173` is `http://localhost:5173/`.
 * @param typed The address as typed.
 * @returns Returns the web address, or undefined when it is still not one.
 */
export function typedWebAddress(typed: string): string | undefined {
  return (
    webAddress(typed) ??
    (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? undefined : webAddress(`http://${typed}`))
  );
}

/**
 * Makes a configuration's typed Open Browser address a web address: `localhost:5173` is read as
 * `http://localhost:5173/`, and an address that is still not one is dropped rather than saved.
 * @param configuration The configuration as edited.
 * @returns Returns the configuration as saved.
 */
export function withWebAddress(configuration: RunConfiguration): RunConfiguration {
  const typed: string | undefined = configuration.openBrowser;
  if (typed === undefined || typed === OPEN_PRINTED_ADDRESS) {
    return configuration;
  }
  const address: string | undefined = typedWebAddress(typed);
  return address === undefined
    ? { ...configuration, openBrowser: undefined, browser: undefined }
    : { ...configuration, openBrowser: address };
}
