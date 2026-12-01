import {
  computed,
  effect,
  inject,
  Service,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { Icon } from '@shared/angular/icons/icon';
import type { ProviderPage } from '@shared/api/ai-types';
import {
  PLUGIN_SLOT_LABELS,
  PLUGIN_SLOTS,
  type PluginContribution,
  type PluginSlot,
  type PluginSummary,
  type UnkeyedPluginContribution,
} from '@shared/api/plugin-channels';
import { highlightsBetween, ReleaseHighlights } from '@shared/api/release-highlights';
import type { VersionControlPluginInfo } from '@shared/api/source-control-channels';
import type { VersionControlCapability } from '@shared/api/version-control-protocol';
import { isNewerStudioVersion } from '@shared/api/studio-version';
import { AiProviders } from '@shared/angular/services/ai-providers/ai-providers';
import { Log } from '@shared/angular/services/log/log';
import { LspSettings } from '@shared/angular/services/lsp-settings/lsp-settings';
import { languageDisplayName } from '@shared/angular/services/plugins/language-names';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { SETTINGS_BY_KEY } from '@shared/angular/services/settings/settings-registry';
import { SettingDef } from '@shared/angular/services/settings/settings-schema';
import { SettingsStore } from '@shared/angular/services/settings-store/settings-store';
import { Settings } from '@shared/angular/services/settings/settings';
import { SourceControl } from '@shared/angular/services/source-control/source-control';
import { Studio } from '@shared/angular/services/studio/studio';

/**
 * Decides whether a contribution is a version-control system.
 * @param contribution The contribution.
 * @returns Returns true when it fills the version-control slot.
 */
function isVersionControl(
  contribution: PluginContribution,
): contribution is UnkeyedPluginContribution {
  return contribution.slot === 'version-control';
}

/**
 * Decides whether a plugin is an installed version-control plugin whose summary cannot say what the
 * installed version supports (#878), so the running plugin has to be asked.
 * @param plugin The plugin.
 * @returns Returns true when its capabilities need confirming.
 */
function needsConfirming(plugin: PluginSummary): boolean {
  return (
    plugin.state === 'installed' &&
    plugin.contributionsUnconfirmed === true &&
    plugin.contributions.some(isVersionControl)
  );
}

/**
 * Holds the store key under which the version the user last completed setup on is persisted. Written
 * only by {@link SetupWizard.finish} — a wizard abandoned part-way has decided nothing, and must be
 * asked again next launch.
 */
const LAST_SEEN_KEY: string = 'studio.setup.lastSeenVersion';

/**
 * Identifies why the wizard is running, which decides how much of it the user sees. A first run has
 * no last-seen version to compare against, so every step applies; an upgrade shows only what the new
 * version brought and what is currently wrong.
 */
export type SetupMode = 'first-run' | 'upgrade';

/**
 * Names what a step is made of, which is the contract between this service — which decides which
 * steps run and in what order — and the wizard's own view, which maps each kind to the component that
 * renders it. The service is deliberately ignorant of the components: it lives in shared, and they
 * live in the settings feature.
 *
 * A `catalogue` step installs plugins into one slot; a `language`, `ai-provider` or `commit-identity`
 * step configures one thing such a plugin brought, and exists only while it is installed.
 */
export type SetupStepKind =
  | 'welcome'
  | 'whats-new'
  | 'settings'
  | 'summary'
  | 'catalogue'
  | 'language'
  | 'ai-provider'
  | 'commit-identity'
  | 'terminal';

/**
 * Describes one step of the setup sequence: what it is called, the sentence that says why the user
 * is being shown it, and where it sits in the tree the rail draws.
 */
export interface SetupStep {
  /**
   * Gets the identifier, unique across the run. A root's is its name; a leaf's is its root's followed
   * by what it configures (`language-servers/csharp`), so the same leaf has the same identity however
   * many times the tree is rebuilt around it.
   */
  readonly id: string;

  /**
   * Gets what the step is made of, which is what the view renders it with.
   */
  readonly kind: SetupStepKind;

  /**
   * Gets the identifier of the root this step sits beneath, or undefined for a root.
   */
  readonly parentId?: string;

  /**
   * Gets the icon shown beside the step on the rail. Roots carry one; leaves sit beneath their
   * root's and carry none, as the settings tree draws them.
   */
  readonly icon?: Icon;

  /**
   * Gets the short name shown on the step rail, where the room is a single line. Distinct from
   * {@link title}, which heads the step itself and can afford to be a sentence.
   */
  readonly label: string;

  /**
   * Gets the step's title.
   */
  readonly title: string;

  /**
   * Gets the one-line explanation shown beneath the title.
   */
  readonly summary: string;

  /**
   * Gets the slot a catalogue step installs into.
   */
  readonly slot?: PluginSlot;

  /**
   * Gets the language a language step configures.
   */
  readonly language?: string;

  /**
   * Gets the provider page an AI provider step signs in to.
   */
  readonly pageId?: string;
}

/**
 * Maps each settings-driven step to the setting keys it presents, so the delta rules can ask whether
 * a step has anything new in it. A step absent from this map carries no settings — it is driven by
 * something else (the environment probes, the plugin catalogue) and says for itself whether it
 * applies.
 *
 * It lives beside the step catalogue rather than with the components that render it: which settings a
 * step is *about* is what decides whether the step runs at all, and that decision is this service's.
 */
export const SETUP_STEP_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  appearance: ['appearance.themeMode', 'appearance.accent', 'display.graphicsAcceleration'],
  security: ['security.imagePolicy', 'ai.permissionPosture'],
  terminal: ['terminal.defaultShell', 'ai.agentShell'],
};

/**
 * What each plugin step says about itself: the icon its root carries, and why the category matters
 * enough to be a step. The label is the Plugin Manager's, so a category installed here is found
 * there under the same name.
 */
const SLOT_STEPS: Readonly<Record<PluginSlot, { icon: Icon; title: string; summary: string }>> = {
  'language-server': {
    icon: Icon.SETUP_LANGUAGE_SERVERS,
    title: 'Language support',
    summary:
      'Studio ships no language server. Install support for the languages you work in; each one ' +
      'gets a step of its own below once it is installed.',
  },
  'debug-adapter': {
    icon: Icon.SETUP_DEBUG_ADAPTERS,
    title: 'Debuggers',
    summary:
      'One debugger per runtime, installed as you need them. Nothing to configure afterwards.',
  },
  decoder: {
    icon: Icon.SETUP_DECODERS,
    title: 'Decoders',
    summary: 'What the binary editor can disassemble and decode.',
  },
  'container-engine': {
    icon: Icon.SETUP_CONTAINER_ENGINES,
    title: 'Container engines',
    summary:
      'The engine the Containers tab talks to. Without one installed the tab has nothing to show.',
  },
  'version-control': {
    icon: Icon.SETUP_VERSION_CONTROL,
    title: 'Version control',
    summary:
      'Studio runs no version-control tool of its own. Install Git to see changes, commit, branch ' +
      'and work with remotes; without it the version-control panels have nothing to show.',
  },
  hosting: {
    icon: Icon.SETUP_HOSTING,
    title: 'Code hosting',
    summary:
      'Where your repositories live. Install GitHub to see pull requests, issues and workflow runs ' +
      'beside your changes; without it those sections stay hidden.',
  },
  'agent-harness': {
    icon: Icon.SETUP_AI_PROVIDER,
    title: 'Which AI Studio talks to',
    summary:
      'Studio runs agents through provider plugins, so the stack is yours to choose. Each provider ' +
      'a plugin offers gets a step of its own below once it is installed.',
  },
  'database-engine': {
    icon: Icon.SETUP_DATABASE_ENGINES,
    title: 'Database engines',
    summary:
      'The databases the Database Explorer can connect to, one engine each. Without one installed ' +
      'there is nothing to connect with.',
  },
  'package-manager': {
    icon: Icon.SETUP_PACKAGE_MANAGERS,
    title: 'Package managers',
    summary:
      'What the Packages panel reads and searches, one plugin for each ecosystem you work in.',
  },
  'test-adapter': {
    icon: Icon.SETUP_TEST_ADAPTERS,
    title: 'Test frameworks',
    summary:
      'What the Tests panel finds and runs, one plugin for each ecosystem whose tests you run.',
  },
  'live-server': {
    icon: Icon.SETUP_LIVE_SERVERS,
    title: 'Live servers',
    summary:
      'What serves a static site from the explorers, reloading the page in your browser on save.',
  },
  grammar: {
    icon: Icon.SETUP_GRAMMARS,
    title: $localize`:Setup wizard step title for syntax-highlighting grammar plugins:Syntax grammars`,
    summary: $localize`:Setup wizard step summary for syntax-highlighting grammar plugins:Grammars that colour code, replacing the editor's own for their languages.`,
  },
};

/**
 * Builds the catalogue step for a slot.
 * @param slot The slot.
 * @returns Returns the step.
 */
function catalogueStep(slot: PluginSlot): SetupStep {
  return {
    id: slot,
    kind: 'catalogue',
    slot,
    icon: SLOT_STEPS[slot].icon,
    label: PLUGIN_SLOT_LABELS[slot],
    title: SLOT_STEPS[slot].title,
    summary: SLOT_STEPS[slot].summary,
  };
}

/**
 * Holds the setup roots in the order they are presented — the order the user walks.
 *
 * The catalogue is complete; leaves grow beneath the plugin roots as plugins are installed. It is
 * stated in full here rather than grown a step at a time because the rail is the wizard's spine: a
 * user is owed a view of how far they have to go from the first screen.
 */
export const SETUP_STEPS: readonly SetupStep[] = [
  {
    id: 'welcome',
    kind: 'welcome',
    icon: Icon.SETUP_WELCOME,
    label: 'Welcome',
    title: 'Welcome to ONIXLabs Studio',
    summary:
      'A short pass through the things that decide whether Studio works on this machine. Nothing ' +
      'here is permanent — every choice is in Settings afterwards.',
  },
  {
    id: 'whats-new',
    kind: 'whats-new',
    icon: Icon.SETUP_WHATS_NEW,
    label: "What's New",
    title: 'What changed in this version',
    summary: 'The parts of this release worth knowing about before you carry on.',
  },
  {
    id: 'appearance',
    kind: 'settings',
    icon: Icon.SETUP_APPEARANCE,
    label: 'Appearance',
    title: 'How Studio should look',
    summary: 'Theme, accent colour, and how much of the GPU the interface uses.',
  },
  // The plugins come before everything that depends on them. The summary asks the installed plugins
  // what they can run — with Git not yet installed it reports version control as missing, and the way
  // to fix that has to be a step behind it, not ahead. AI providers lead them: the agent is what Studio is
  // for, so its sign-in is asked for first rather than after a run of optional tooling.
  catalogueStep('agent-harness'),
  ...PLUGIN_SLOTS.filter((slot: PluginSlot): boolean => slot !== 'agent-harness').map(
    catalogueStep,
  ),
  {
    id: 'security',
    kind: 'settings',
    icon: Icon.SETUP_SECURITY,
    label: 'Security',
    title: 'Security and privacy',
    summary:
      'What content may load from the network, and how much the agent may do without asking.',
  },
  {
    id: 'terminal',
    kind: 'terminal',
    icon: Icon.SETUP_TERMINAL,
    label: 'Terminal',
    title: 'Terminal and shell',
    summary:
      'The shell new terminals start with, and the one the agent takes its environment from.',
  },
  // Last, because it only reports: it decides nothing, and everything it shows — the providers, the
  // plugins, the identity, the shells — is set on the steps before it, so it reads as where they left
  // things, with a way back to each.
  {
    id: 'summary',
    kind: 'summary',
    icon: Icon.SETUP_SUMMARY,
    label: 'Summary',
    title: 'Your setup',
    summary:
      'Everything the steps before decided, and what this machine has underneath — anything missing ' +
      'is said here rather than failing quietly later.',
  },
];

/**
 * Owns whether the setup wizard is running, and how far through it the user is.
 *
 * The wizard is gated on Studio's own version: it runs on a first launch, and again whenever the
 * running version differs from the one the user last completed setup on. The comparison is exact
 * string inequality rather than an ordering — a downgrade is as much a change of environment as an
 * upgrade, and both deserve the pass.
 *
 * The steps are a tree walked in order: a plugin root installs into one slot, and beneath it a leaf
 * appears for each thing an installed plugin brought that has something to decide — a language's
 * server, a provider's sign-in. The leaves are derived from what is installed, so installing from a
 * root grows its leaves while the user is still standing on it, and Next walks into them.
 *
 * Reaching the end is the only thing that writes the last-seen version. Closing the wizard's window
 * part-way decides nothing, so the wizard returns on the next launch; there is no way to be asked
 * once and silently skipped.
 *
 * Outside Electron there is no host and therefore no version to gate on, so the wizard never opens —
 * an honest no-op rather than a wizard that could never be satisfied.
 */
@Service()
export class SetupWizard {
  /**
   * Holds the key/value store the last-seen version is persisted in.
   */
  private readonly store: SettingsStore = inject(SettingsStore);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the application window service, through which closing the wizard quits.
   */
  private readonly studio: Studio = inject(Studio);

  /**
   * Holds the plugin client, read for when the catalogue has loaded.
   */
  private readonly plugins: Plugins = inject(Plugins);

  /**
   * Holds the language-server settings, which decide the languages that grow leaves.
   */
  private readonly lspSettings: LspSettings = inject(LspSettings);

  /**
   * Holds the providers installed harnesses contribute, which decide the AI leaves.
   */
  private readonly providers: AiProviders = inject(AiProviders);

  /**
   * Holds the version-control client, asked what a running plugin supports when its summary cannot say.
   */
  private readonly sourceControl: SourceControl = inject(SourceControl);

  /**
   * Holds the running build's version, or null when the renderer runs outside Electron.
   */
  private readonly version: string | null = window.host?.versions.studio ?? null;

  /**
   * Holds the settings, read for Run Setup After Updates.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the version the user last completed setup on, or null on a first run. Read once at
   * construction: it is the input to the gate, and a value written later by this very service must
   * not re-open the wizard it just closed.
   */
  private readonly lastSeen: string | null = this.store.get<string | null>(LAST_SEEN_KEY, null);

  /**
   * Holds whether the wizard is currently running.
   */
  private readonly running: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the identifier of the step being shown. An identifier rather than an index: leaves appear
   * beneath a root while the user stands on it, and an index into a list that just grew would point
   * at a different step than the one they were reading.
   */
  private readonly currentId: WritableSignal<string> = signal<string>('welcome');

  /**
   * Gets whether the wizard is running, and therefore whether its window is presented. The welcome
   * screen reads this to stand aside: both want the same cold start, and the wizard comes first.
   */
  public readonly isOpen: Signal<boolean> = this.running.asReadonly();

  /**
   * Gets why the wizard is running.
   */
  public readonly mode: SetupMode = this.lastSeen === null ? 'first-run' : 'upgrade';

  /**
   * Gets the version the user last completed setup on, or null on a first run. Exposed for the
   * delta rules, which select an upgrade's steps by what changed since it.
   */
  public readonly lastSeenVersion: string | null = this.lastSeen;

  /**
   * Gets the highlights of every release being moved across, oldest first. Empty on a first run,
   * and empty for a release nobody wrote highlights for.
   */
  public readonly highlights: readonly ReleaseHighlights[] = highlightsBetween(
    this.lastSeen,
    this.version ?? '',
  );

  /**
   * Holds what running version-control plugins confirmed they support, by system, for the systems
   * whose summary could not say (#878). Empty until asked, and only ever asked for those.
   */
  private readonly confirmedCapabilities: WritableSignal<
    ReadonlyMap<string, readonly VersionControlCapability[]>
  > = signal<ReadonlyMap<string, readonly VersionControlCapability[]>>(new Map());

  /**
   * Gets the installed version-control systems that have a committer identity to set — the ones the
   * wizard gives a commit-identity step, and the summary links its identity row to.
   *
   * A system is judged by what its installed version contributes. A plugin installed before Studio
   * recorded that is judged by what its running process confirms instead, and until it has answered it
   * is given no step: offering one the plugin then refuses is the very bug this guards (#878).
   */
  public readonly identitySystems: Signal<readonly UnkeyedPluginContribution[]> = computed(
    (): readonly UnkeyedPluginContribution[] => {
      const confirmed: ReadonlyMap<string, readonly VersionControlCapability[]> =
        this.confirmedCapabilities();
      return this.plugins
        .plugins()
        .filter((plugin: PluginSummary): boolean => plugin.state === 'installed')
        .flatMap((plugin: PluginSummary): readonly UnkeyedPluginContribution[] =>
          plugin.contributions
            .filter(isVersionControl)
            .filter((system: UnkeyedPluginContribution): boolean =>
              (
                (plugin.contributionsUnconfirmed === true
                  ? confirmed.get(system.id)
                  : system.capabilities) ?? []
              ).includes('identity'),
            ),
        );
    },
  );

  /**
   * Gets the leaves the installed plugins currently call for, in walk order, keyed by the root they
   * sit beneath.
   */
  private readonly leaves: Signal<readonly SetupStep[]> = computed((): readonly SetupStep[] => [
    ...this.versionControlLeaves(),
    ...this.lspSettings.installedLanguages().map((language: string): SetupStep => ({
      id: `language-server/${language}`,
      kind: 'language',
      parentId: 'language-server',
      language,
      label: languageDisplayName(language),
      title: `${languageDisplayName(language)} support`,
      summary: 'Which installed server serves it, whether it runs, and the runtime it needs.',
    })),
    ...this.providers.pages().map((page: ProviderPage): SetupStep => ({
      id: `agent-harness/${page.id}`,
      kind: 'ai-provider',
      parentId: 'agent-harness',
      pageId: page.id,
      label: page.label,
      title: `Sign in to ${page.label}`,
      summary: 'A way to sign in, a credential, and a check that it answers — before you leave.',
    })),
  ]);

  /**
   * Gets the leaves beneath Version Control: a commit-identity step per installed system that has an
   * identity to set, named for the system.
   *
   * A forge sign-in is not one of them. It is where a repository is hosted, not version control, and
   * until the hosting seam gives it something to set up (#819, #820) it is reported on the summary
   * rather than given a step that only reports.
   * @returns Returns the leaves, in walk order.
   */
  private versionControlLeaves(): readonly SetupStep[] {
    return this.identitySystems().map((system: UnkeyedPluginContribution): SetupStep => ({
      id: `version-control/${system.id}`,
      kind: 'commit-identity',
      parentId: 'version-control',
      label: system.displayName,
      title: `Who your ${system.displayName} commits are from`,
      summary: 'The name and email address your commits are attributed to.',
    }));
  }

  /**
   * Gets the steps this run presents, in walk order: each root followed by its leaves.
   *
   * Declared after {@link highlights}, and it has to be: class fields initialise in declaration
   * order, and the rule that decides whether What's New runs reads the highlights. Ordered the other
   * way, an upgrade would read them before they existed.
   */
  public readonly steps: Signal<readonly SetupStep[]> = computed((): readonly SetupStep[] => {
    const leaves: readonly SetupStep[] = this.leaves();
    return SETUP_STEPS.filter((step: SetupStep): boolean => this.applies(step)).flatMap(
      (root: SetupStep): readonly SetupStep[] => [
        root,
        ...leaves.filter((leaf: SetupStep): boolean => leaf.parentId === root.id),
      ],
    );
  });

  /**
   * Gets the index of the step being shown. Never negative: a step that vanished from under the user
   * (its plugin uninstalled elsewhere) leaves them on the first step rather than on nothing.
   */
  public readonly stepIndex: Signal<number> = computed((): number =>
    Math.max(
      0,
      this.steps().findIndex((step: SetupStep): boolean => step.id === this.currentId()),
    ),
  );

  /**
   * Gets the step being shown, or undefined when the run has no steps at all.
   */
  public readonly current: Signal<SetupStep | undefined> = computed(
    (): SetupStep | undefined => this.steps()[this.stepIndex()],
  );

  /**
   * Gets whether the current step is the last one, which is what turns Next into Finish.
   */
  public readonly isLastStep: Signal<boolean> = computed(
    (): boolean => this.stepIndex() >= this.steps().length - 1,
  );

  /**
   * Gets whether there is a step to go back to.
   */
  public readonly canGoBack: Signal<boolean> = computed((): boolean => this.stepIndex() > 0);

  /**
   * Initializes the service, opening the wizard when this version has not been set up.
   */
  public constructor() {
    if (this.version === null) {
      this.log.debug('SetupWizard', 'No host version; setup does not run outside Electron');
      return;
    }
    // The way past a wizard that will not complete. Suppression is for the launch only and records
    // nothing, so the pass is still owed and is asked for again as soon as the diagnostic is unset.
    if (window.host?.skipSetup === true) {
      this.log.info('SetupWizard', 'Setup suppressed for this launch (STUDIO_SKIP_SETUP=1)');
      return;
    }
    if (this.version === this.lastSeen) {
      this.log.debug('SetupWizard', `Setup already completed for ${this.version}`);
      return;
    }
    // After an update the wizard opens only when it has something new to show, and not at all when
    // Run Setup After Updates says never. Either way the version is recorded, as finishing would.
    if (this.mode === 'upgrade' && !this.opensAfterUpdate()) {
      this.log.info('SetupWizard', `Not running setup for ${this.version}; recording it as seen`);
      this.store.set<string>(LAST_SEEN_KEY, this.version);
      return;
    }
    this.log.info(
      'SetupWizard',
      `Running setup for ${this.version} (${this.mode}, last seen ${this.lastSeen ?? 'never'})`,
    );
    this.running.set(true);
    effect((): void => {
      if (this.plugins.plugins().some(needsConfirming)) {
        untracked((): void => void this.confirmCapabilities());
      }
    });
  }

  /**
   * Asks the running version-control plugins what they support, for the systems whose summary could
   * not say. Starting a plugin to ask is the cost, which is why only those systems are asked for.
   */
  private async confirmCapabilities(): Promise<void> {
    let plugins: readonly VersionControlPluginInfo[];
    try {
      plugins = (await this.sourceControl.client?.listPlugins()) ?? [];
    } catch (error: unknown) {
      // Unanswered means unconfirmed, and an unconfirmed system is given no step — the safe side.
      this.log.warn(
        'SetupWizard',
        'Could not ask the version-control plugins what they support',
        error,
      );
      return;
    }
    this.confirmedCapabilities.set(
      new Map<string, readonly VersionControlCapability[]>(
        plugins
          .filter((plugin: VersionControlPluginInfo): boolean => plugin.installed)
          .map(
            (plugin: VersionControlPluginInfo): [string, readonly VersionControlCapability[]] => [
              plugin.id,
              plugin.capabilities,
            ],
          ),
      ),
    );
  }

  /**
   * Decides whether a root runs this time.
   *
   * A first run presents everything except What's New, which has no previous version to report
   * against. An upgrade presents only what it has something to say about: the release notes, and any
   * step holding a setting that did not exist when the user last completed setup. Everything else
   * they have already answered, and asking again on every beta would turn the pass into a toll.
   *
   * The summary and plugin steps always run. They are not about settings but about the machine,
   * and the machine changes underneath Studio without any version doing so — a runtime uninstalled, a
   * credential expired. A version bump is as good a moment as any to look again. For the same
   * reason every leaf beneath them runs too, not only those installed during this pass: an upgrade
   * that hid the providers and languages already installed left nothing beneath their roots to
   * configure, and the rail read as a flat list.
   * @param step The root to test.
   * @returns Returns true when the step should be presented.
   */
  private applies(step: SetupStep): boolean {
    if (step.kind === 'whats-new') {
      return this.mode === 'upgrade' && this.highlights.length > 0;
    }
    if (this.mode === 'first-run' || this.lastSeen === null) {
      return true;
    }
    if (step.kind === 'welcome' || step.kind === 'summary' || step.kind === 'catalogue') {
      return true;
    }
    return this.hasNewSettings(step, this.lastSeen);
  }

  /**
   * Determines whether the wizard opens after an update: when Run Setup After Updates allows it and
   * the update brings something new to it — release highlights, or a step with a setting newer than
   * the version last set up.
   * @returns Returns true when the wizard should open.
   */
  private opensAfterUpdate(): boolean {
    if (this.settings.get('application.runSetupAfterUpdates') === 'never') {
      return false;
    }
    const since: string | null = this.lastSeen;
    return (
      this.highlights.length > 0 ||
      (since !== null &&
        SETUP_STEPS.some((step: SetupStep): boolean => this.hasNewSettings(step, since)))
    );
  }

  /**
   * Determines whether a step presents a setting that did not exist at the given version.
   * @param step The step to test.
   * @param since The version the user last completed setup on.
   * @returns Returns true when at least one of the step's settings is newer than that version.
   */
  private hasNewSettings(step: SetupStep, since: string): boolean {
    return (SETUP_STEP_SETTINGS[step.id] ?? []).some((key: string): boolean => {
      const setting: SettingDef | undefined = SETTINGS_BY_KEY.get(key);
      return setting?.since !== undefined && isNewerStudioVersion(setting.since, since);
    });
  }

  /**
   * Reports whether a step has been walked: whether it comes before the step being shown.
   *
   * Positional rather than remembered. A rail that remembered every step Next had left kept them
   * ticked after the user went back, so backing up the list left it half done and half not — the
   * ticks no longer said where the user was. Now everything from the current step on reads as ahead,
   * however far the user has been before.
   * @param step The step.
   * @returns Returns true when the step comes before the current one.
   */
  public isWalked(step: SetupStep): boolean {
    const index: number = this.steps().findIndex(
      (candidate: SetupStep): boolean => candidate.id === step.id,
    );
    return index !== -1 && index < this.stepIndex();
  }

  /**
   * Advances to the next step, or completes the wizard when the last step is showing.
   */
  public next(): void {
    if (this.isLastStep()) {
      this.finish();
      return;
    }
    const following: SetupStep | undefined = this.steps()[this.stepIndex() + 1];
    if (following !== undefined) {
      this.currentId.set(following.id);
    }
  }

  /**
   * Jumps to a step — the summary's way back to whatever fixes what it reports.
   * @param id The step identifier. A step this run does not present is ignored.
   */
  public goTo(id: string): void {
    if (this.steps().some((step: SetupStep): boolean => step.id === id)) {
      this.currentId.set(id);
    }
  }

  /**
   * Returns to the previous step. Does nothing on the first step.
   */
  public back(): void {
    const previous: SetupStep | undefined = this.steps()[this.stepIndex() - 1];
    if (previous !== undefined) {
      this.currentId.set(previous.id);
    }
  }

  /**
   * Completes the wizard, recording the version as set up so it does not run again until the version
   * changes. This is the only path that writes the record.
   */
  public finish(): void {
    if (this.version !== null) {
      this.store.set<string>(LAST_SEEN_KEY, this.version);
      this.log.info('SetupWizard', `Setup completed for ${this.version}`);
    }
    this.running.set(false);
  }

  /**
   * Abandons the wizard without recording anything, which is what closing its window does: Studio
   * quits, through its ordinary close (unsaved work is still asked about). The wizard runs only at
   * start-up, before anything else is shown, so closing it closes the application rather than
   * falling through to the welcome screen; it runs again on the next launch, because nothing was
   * decided.
   *
   * ⚠️ The wizard stays marked as running while the application closes, so the welcome screen —
   * which waits for it — does not flash up on the way out.
   */
  public abandon(): void {
    this.log.info('SetupWizard', 'Setup abandoned; closing the application');
    this.studio.closeWindow();
  }
}
