import { signal, WritableSignal } from '@angular/core';
import { DEFAULT_STARTUP_SETTINGS } from '@shared/api/startup-settings';
import { TestBed } from '@angular/core/testing';
import type { HostEnv } from '@shared/api/host';
import type { PluginSummary } from '@shared/api/plugin-channels';
import { RELEASE_HIGHLIGHTS } from '@shared/api/release-highlights';
import type { VersionControlPluginInfo } from '@shared/api/source-control-channels';
import type { VersionControlCapability } from '@shared/api/version-control-protocol';
import { LspSettings } from '@shared/angular/services/lsp-settings/lsp-settings';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { SourceControl } from '@shared/angular/services/source-control/source-control';
import { Studio } from '@shared/angular/services/studio/studio';

import { SetupStep, SetupWizard } from './setup-wizard';

/**
 * Holds the store key the service persists the completed version under, restated here so the spec
 * asserts against the actual storage rather than through the service that wrote it.
 */
const LAST_SEEN_KEY: string = 'studio.setup.lastSeenVersion';

/**
 * Stands a host environment in on `window.host`, or removes it to stand in for running outside
 * Electron. The property is declared readonly, so it is redefined rather than assigned.
 * @param version The Studio version the host reports, or null for no host at all.
 * @param skipSetup Whether the host reports the suppression diagnostic set.
 */
function stubHostVersion(version: string | null, skipSetup: boolean = false): void {
  if (version === null) {
    Reflect.deleteProperty(window, 'host');
    return;
  }
  Object.defineProperty(window, 'host', {
    configurable: true,
    value: {
      platform: 'darwin',
      arch: 'arm64',
      homeDir: '/Users/test',
      skipSetup,
      versions: {
        studio: version,
        electron: '38.0.0',
        chromium: '140.0.0',
        node: '24.0.0',
        v8: '14.0.0',
      },
      display: {
        gpuRendering: { recommendReducedEffects: false, description: '' },
        graphicsAcceleration: 'full',
        hardwareAccelerationEnabled: true,
      },
      logFloor: 'trace',
      startupSettings: DEFAULT_STARTUP_SETTINGS,
      packaged: false,
    } satisfies HostEnv,
  });
}

/**
 * Builds the service after the host and storage have been arranged. Construction is what runs the
 * gate, so every case must arrange first and inject second.
 * @returns Returns the service.
 */
function build(): SetupWizard {
  TestBed.configureTestingModule({});
  return TestBed.inject(SetupWizard);
}

/**
 * An installed harness contributing an Anthropic page, for growing an AI provider leaf.
 */
const CLAUDE_HARNESS: PluginSummary = {
  id: 'test.claude-harness',
  name: 'Claude',
  description: 'Test harness.',
  state: 'installed',
  version: '1.0.0',
  installedVersion: '1.0.0',
  detail: null,
  origin: null,
  contributions: [
    {
      slot: 'agent-harness',
      id: 'test.claude-harness',
      displayName: 'Claude',
      priority: 100,
      providers: [
        {
          kind: 'anthropic',
          company: 'Anthropic',
          authMethods: [{ auth: 'api-key', buttonLabel: 'API Key', defaultDisplayName: 'API' }],
        },
      ],
    },
  ],
} as unknown as PluginSummary;

/**
 * Builds an installed version-control plugin declaring the given capabilities.
 * @param capabilities What the system says it supports.
 * @returns Returns the plugin summary.
 */
function versionControl(capabilities: readonly string[]): PluginSummary {
  return {
    id: 'onixlabs.git',
    name: 'Git',
    description: 'Git.',
    state: 'installed',
    version: '0.1.0',
    installedVersion: '0.1.0',
    detail: null,
    origin: null,
    contributions: [
      {
        slot: 'version-control',
        id: 'onixlabs.git',
        displayName: 'Git',
        priority: 100,
        capabilities,
      },
    ],
  } as unknown as PluginSummary;
}

/**
 * What the tree cases arrange: the plugin catalogue and the languages with an installed server,
 * both as signals so a case can install something after the wizard has opened.
 */
interface Installed {
  readonly plugins: WritableSignal<readonly PluginSummary[]>;
  readonly languages: WritableSignal<readonly string[]>;
  readonly loaded: WritableSignal<boolean>;
}

/**
 * Builds the same plugin installed before Studio recorded what an install contributes, with a newer
 * catalogue entry since, so its summary cannot vouch for its capabilities (#878).
 * @param capabilities What the catalogue's version says it supports.
 * @returns Returns the plugin summary.
 */
function unconfirmedVersionControl(capabilities: readonly string[]): PluginSummary {
  return {
    ...versionControl(capabilities),
    version: '0.3.0',
    installedVersion: '0.2.0',
    contributionsUnconfirmed: true,
  };
}

/**
 * Stands in for the version-control client, answering what the running plugins confirm.
 * @param capabilities What the running Git confirms.
 * @returns Returns the stand-in.
 */
function runningGit(capabilities: readonly VersionControlCapability[]): SourceControl {
  return {
    client: {
      listPlugins: (): Promise<readonly VersionControlPluginInfo[]> =>
        Promise.resolve([
          { id: 'onixlabs.git', installed: true, capabilities } as VersionControlPluginInfo,
        ]),
    },
  } as unknown as SourceControl;
}

/**
 * Builds the service over a stubbed catalogue, then settles its effects.
 * @param installed What is installed.
 * @param sourceControl The version-control client, or undefined for the real one (no bridge).
 * @returns Returns the service.
 */
function buildWith(installed: Installed, sourceControl?: SourceControl): SetupWizard {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: Plugins,
        useValue: { plugins: installed.plugins, busy: signal<boolean>(false) },
      },
      {
        provide: LspSettings,
        useValue: {
          installedLanguages: (): readonly string[] => installed.languages(),
          catalogueLoaded: installed.loaded,
        },
      },
      ...(sourceControl === undefined ? [] : [{ provide: SourceControl, useValue: sourceControl }]),
    ],
  });
  const wizard: SetupWizard = TestBed.inject(SetupWizard);
  TestBed.tick();
  return wizard;
}

/**
 * Arranges a catalogue with nothing installed and both catalogues loaded.
 * @returns Returns the arrangement.
 */
function nothingInstalled(): Installed {
  return {
    plugins: signal<readonly PluginSummary[]>([]),
    languages: signal<readonly string[]>([]),
    loaded: signal<boolean>(true),
  };
}

/**
 * Lets the running plugins' answer arrive, then settles the effects it feeds.
 * @returns Returns a promise that resolves once settled.
 */
async function settle(): Promise<void> {
  await new Promise<void>((resolve: () => void): void => void setTimeout(resolve));
  TestBed.tick();
}

/**
 * Reads the step identifiers in walk order.
 * @param wizard The service.
 * @returns Returns the identifiers.
 */
function ids(wizard: SetupWizard): readonly string[] {
  return wizard.steps().map((step: SetupStep): string => step.id);
}

describe('SetupWizard', () => {
  // The unit suite shares one jsdom window and its localStorage across specs, so a last-seen version
  // left behind here would leak into an unrelated spec and red it. Cleared on both sides.
  beforeEach(() => {
    localStorage.removeItem(LAST_SEEN_KEY);
    stubHostVersion('2026.1.0-beta.5');
  });

  afterEach(() => {
    localStorage.removeItem(LAST_SEEN_KEY);
    localStorage.removeItem('settings');
    Reflect.deleteProperty(window, 'host');
    TestBed.resetTestingModule();
  });

  describe('the version gate', () => {
    it('isOpen_onAFirstRun_runsTheWizard', () => {
      expect(build().isOpen()).toBe(true);
    });

    it('mode_onAFirstRun_isFirstRun', () => {
      expect(build().mode).toBe('first-run');
    });

    it('isOpen_whenTheRunningVersionWasAlreadyCompleted_doesNotRun', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.5'));

      expect(build().isOpen()).toBe(false);
    });

    it('isOpen_whenTheVersionChanged_runsAgain', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));

      expect(build().isOpen()).toBe(true);
    });

    it('mode_whenTheVersionChanged_isUpgrade', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));

      expect(build().mode).toBe('upgrade');
    });

    it('isOpen_onADowngradeWithNothingNew_recordsTheVersionQuietly', () => {
      // A downgrade brings no highlights and no newer settings, so Run Setup After Updates' default
      // (when something's new) has nothing to open the wizard for; the version is still recorded.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.2.0'));

      expect(build().isOpen()).toBe(false);
      expect(JSON.parse(localStorage.getItem(LAST_SEEN_KEY) ?? 'null')).toBe('2026.1.0-beta.5');
    });

    it('isOpen_afterAnUpdateWhenSetToNever_doesNotRun', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));
      localStorage.setItem(
        'settings',
        JSON.stringify({ 'application.runSetupAfterUpdates': 'never' }),
      );

      expect(build().isOpen()).toBe(false);
    });

    it('isOpen_outsideElectron_neverRuns', () => {
      // With no host there is no version to gate on, and a wizard that could never record a version
      // would run on every launch forever.
      stubHostVersion(null);

      expect(build().isOpen()).toBe(false);
    });

    it('isOpen_whenSuppressedByTheDiagnostic_doesNotRun', () => {
      // The way past a wizard that will not complete, and what the end-to-end suite runs behind.
      stubHostVersion('2026.1.0-beta.5', true);

      expect(build().isOpen()).toBe(false);
    });

    it('isOpen_whenSuppressionIsLifted_asksAgain', () => {
      // Suppression is for the launch only: it records nothing, so the pass is still owed.
      stubHostVersion('2026.1.0-beta.5', true);
      build();
      TestBed.resetTestingModule();
      stubHostVersion('2026.1.0-beta.5', false);

      expect(build().isOpen()).toBe(true);
      expect(localStorage.getItem(LAST_SEEN_KEY)).toBeNull();
    });

    it('lastSeenVersion_onAFirstRun_isNull', () => {
      expect(build().lastSeenVersion).toBeNull();
    });

    it('lastSeenVersion_onAnUpgrade_reportsTheVersionSetUpBefore', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));

      expect(build().lastSeenVersion).toBe('2026.1.0-beta.4');
    });
  });

  describe('completing and abandoning', () => {
    it('finish_whenCalled_closesTheWizard', () => {
      const wizard: SetupWizard = build();

      wizard.finish();

      expect(wizard.isOpen()).toBe(false);
    });

    it('finish_whenCalled_recordsTheRunningVersion', () => {
      build().finish();

      expect(localStorage.getItem(LAST_SEEN_KEY)).toBe(JSON.stringify('2026.1.0-beta.5'));
    });

    it('finish_thenRelaunching_doesNotRunAgain', () => {
      build().finish();
      TestBed.resetTestingModule();

      expect(build().isOpen()).toBe(false);
    });

    it('abandon_whenCalled_quitsTheApplication_withoutShowingTheWelcomeScreen', () => {
      const wizard: SetupWizard = build();
      const closeWindow: ReturnType<typeof vi.spyOn> = vi.spyOn(
        TestBed.inject(Studio),
        'closeWindow',
      );

      wizard.abandon();

      expect(closeWindow).toHaveBeenCalledTimes(1);
      // Still running while the application closes: the welcome screen waits for the wizard.
      expect(wizard.isOpen()).toBe(true);
    });

    it('abandon_whenCalled_recordsNothing', () => {
      build().abandon();

      expect(localStorage.getItem(LAST_SEEN_KEY)).toBeNull();
    });

    it('abandon_thenRelaunching_runsAgain', () => {
      // Closing the window part-way decides nothing, so the pass has not happened.
      build().abandon();
      TestBed.resetTestingModule();

      expect(build().isOpen()).toBe(true);
    });
  });

  describe('the step catalogue', () => {
    it('steps_onAFirstRun_carriesNoWhatsNew', () => {
      // There is no previous version to report against, so the step would have nothing to say.
      expect(
        build()
          .steps()
          .map((step: SetupStep): string => step.id),
      ).not.toContain('whats-new');
    });

    it('steps_onAnUpgradeWithNothingToReport_omitsWhatsNew', () => {
      // An upgrade across a release nobody wrote highlights for has nothing to say, and a What's New
      // step that renders an empty list is worse than no step at all. The last release that HAS
      // highlights is the one last seen, so whatever is newer than it (if anything) has none.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify(RELEASE_HIGHLIGHTS.at(-1)!.version));

      expect(
        build()
          .steps()
          .map((step: SetupStep): string => step.id),
      ).not.toContain('whats-new');
    });

    it('steps_always_leadsWithWelcome', () => {
      expect(build().steps()[0].id).toBe('welcome');
    });

    it('steps_always_giveEveryRootARailLabelATitleAndAnIcon', () => {
      // The rail shows the icon and label, the pane shows the title; a step missing any of them
      // renders blank in a place the user cannot report usefully.
      for (const step of build().steps()) {
        expect(step.label.length, `${step.id} label`).toBeGreaterThan(0);
        expect(step.title.length, `${step.id} title`).toBeGreaterThan(0);
        expect(step.summary.length, `${step.id} summary`).toBeGreaterThan(0);
        expect(step.icon?.classList.length ?? 0, `${step.id} icon`).toBeGreaterThan(0);
      }
    });

    it('steps_always_giveEveryRootItsOwnIcon', () => {
      // A rail is a column of icons read together; two the same would make one step look like
      // another at a glance.
      const glyphs: readonly string[] = build()
        .steps()
        .map((step: SetupStep): string => step.icon?.classList ?? '');

      expect(new Set(glyphs).size).toBe(glyphs.length);
    });

    it('steps_always_carryARootPerPluginSlotInCatalogueOrder', () => {
      // One step per kind of plugin, under the Plugin Manager's own names, ahead of the machine
      // check — which asks the installed plugins what they can run — and the settings after it.
      // AI providers lead; the rest keep the catalogue's order.
      const labels: readonly string[] = build()
        .steps()
        .map((step: SetupStep): string => step.label);

      expect(labels).toEqual([
        'Welcome',
        'Appearance',
        'AI Providers',
        'Language Servers',
        'Debug Adapters',
        'Decoders',
        'Container Engines',
        'Version Control',
        'Code Hosting',
        'Database Engines',
        'Package Managers',
        // #1351: once test adapters were in the curated index, they got their step too.
        'Test Frameworks',
        'Security',
        'Terminal',
        'Summary',
      ]);
    });
  });

  describe('goTo', () => {
    it('goTo_backFromTheSummary_landsOnTheStep_andLeavesTheSummaryAhead', () => {
      // The summary's way back to whatever fixes what it reports.
      const wizard: SetupWizard = build();
      while (!wizard.isLastStep()) {
        wizard.next();
      }

      wizard.goTo('terminal');

      expect(wizard.current()?.id).toBe('terminal');
      const summary: SetupStep | undefined = wizard.steps().at(-1);
      expect(summary !== undefined && wizard.isWalked(summary)).toBe(false);
    });

    it('goTo_whenTheStepIsNotPresented_staysPut', () => {
      const wizard: SetupWizard = build();

      wizard.goTo('version-control/nothing-installed');

      expect(wizard.current()?.id).toBe('welcome');
    });
  });

  describe('the tree', () => {
    it('steps_whenNothingIsInstalled_carryNoLeaves', () => {
      const wizard: SetupWizard = buildWith(nothingInstalled());

      expect(wizard.steps().every((step: SetupStep): boolean => step.parentId === undefined)).toBe(
        true,
      );
    });

    it('steps_whenALanguageServerIsInstalled_growALeafBeneathLanguageServers', () => {
      const installed: Installed = nothingInstalled();
      installed.languages.set(['csharp', 'java']);

      const wizard: SetupWizard = buildWith(installed);

      const languageServers: number = ids(wizard).indexOf('language-server');
      expect(ids(wizard).slice(languageServers, languageServers + 3)).toEqual([
        'language-server',
        'language-server/csharp',
        'language-server/java',
      ]);
      const leaf: SetupStep = wizard.steps()[languageServers + 1];
      expect(leaf.kind).toBe('language');
      expect(leaf.parentId).toBe('language-server');
      expect(leaf.language).toBe('csharp');
      expect(leaf.label).toBe('C#');
      expect(leaf.icon).toBeUndefined();
    });

    it('steps_whenAHarnessIsInstalled_growALeafPerProviderBeneathAiProviders', () => {
      const installed: Installed = nothingInstalled();
      installed.plugins.set([CLAUDE_HARNESS]);

      const wizard: SetupWizard = buildWith(installed);

      const aiProviders: number = ids(wizard).indexOf('agent-harness');
      expect(ids(wizard)[aiProviders + 1]).toBe('agent-harness/anthropic');
      const leaf: SetupStep = wizard.steps()[aiProviders + 1];
      expect(leaf.kind).toBe('ai-provider');
      expect(leaf.pageId).toBe('anthropic');
      expect(leaf.label).toBe('Anthropic');
    });

    it('steps_whenAVersionControlSystemIsInstalled_growItsIdentityBeneathIt', () => {
      // Who commits are from belongs to the system that makes them, as a provider's sign-in belongs
      // beneath AI Providers; there is no separate Version Control step to find it in. GitHub has no
      // step: it has nothing to set up yet, so the summary reports it instead.
      const installed: Installed = nothingInstalled();
      installed.plugins.set([versionControl(['stagingArea', 'identity'])]);

      const wizard: SetupWizard = buildWith(installed);

      const root: number = ids(wizard).indexOf('version-control');
      expect(ids(wizard).slice(root, root + 3)).toEqual([
        'version-control',
        'version-control/onixlabs.git',
        'hosting',
      ]);
      const identity: SetupStep = wizard.steps()[root + 1];
      expect(identity.kind).toBe('commit-identity');
      expect(identity.label).toBe('Git');
      expect(ids(wizard)).not.toContain('source-control');
    });

    it('steps_whenTheSystemHasNoIdentity_growNoIdentityStep', () => {
      // A system without committer identity (a future SVN plugin, say) is not asked for one.
      const installed: Installed = nothingInstalled();
      installed.plugins.set([versionControl(['stagingArea'])]);

      const wizard: SetupWizard = buildWith(installed);

      expect(ids(wizard)).not.toContain('version-control/onixlabs.git');
    });

    it('steps_whenAnOlderInstallCannotBeVouchedFor_askTheRunningPluginAndTrustItsAnswer', async () => {
      // The catalogue's 0.3.0 has an identity; the 0.2.0 actually running does not. The summary says
      // it cannot vouch for the installed version, so the running plugin decides (#878).
      const installed: Installed = nothingInstalled();
      installed.plugins.set([unconfirmedVersionControl(['stagingArea', 'identity'])]);

      const wizard: SetupWizard = buildWith(installed, runningGit(['stagingArea']));
      await settle();

      expect(ids(wizard)).not.toContain('version-control/onixlabs.git');
    });

    it('steps_whenTheRunningPluginConfirmsAnIdentity_growTheStep', async () => {
      const installed: Installed = nothingInstalled();
      installed.plugins.set([unconfirmedVersionControl(['identity'])]);

      const wizard: SetupWizard = buildWith(installed, runningGit(['identity']));
      await settle();

      expect(ids(wizard)).toContain('version-control/onixlabs.git');
    });

    it('steps_beforeTheRunningPluginHasAnswered_offerNoIdentityStep', () => {
      // Offering a step the plugin then refuses is the bug; waiting for its answer is the safe side.
      const installed: Installed = nothingInstalled();
      installed.plugins.set([unconfirmedVersionControl(['identity'])]);

      const wizard: SetupWizard = buildWith(installed, runningGit(['identity']));

      expect(ids(wizard)).not.toContain('version-control/onixlabs.git');
    });

    it('steps_whenNoVersionControlIsInstalled_askNoIdentity', () => {
      const wizard: SetupWizard = buildWith(nothingInstalled());

      expect(
        ids(wizard).filter((id: string): boolean => id.startsWith('version-control/')),
      ).toEqual([]);
    });

    it('steps_whenAPluginIsInstalledDuringTheRun_growItsLeafWhileTheUserStandsOnTheRoot', () => {
      // Installing from a root grows its leaves under the user's feet, and Next walks into them.
      const installed: Installed = nothingInstalled();
      const wizard: SetupWizard = buildWith(installed);
      while (wizard.current()?.id !== 'language-server') {
        wizard.next();
      }

      installed.languages.set(['rust']);

      expect(wizard.current()?.id).toBe('language-server');
      wizard.next();
      expect(wizard.current()?.id).toBe('language-server/rust');
      wizard.next();
      expect(wizard.current()?.id).toBe('debug-adapter');
    });

    it('steps_onAnUpgrade_includeLeavesThatWereAlreadyThere', () => {
      // A plugin installed long ago still has a provider to sign in to and a language to set up, and
      // the machine may have changed underneath it since; hiding it left its root with nothing beneath.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));
      const installed: Installed = nothingInstalled();
      installed.languages.set(['csharp']);
      installed.plugins.set([CLAUDE_HARNESS]);

      const wizard: SetupWizard = buildWith(installed);

      expect(ids(wizard)).toContain('language-server/csharp');
      expect(ids(wizard)).toContain('agent-harness/anthropic');
    });

    it('steps_onAnUpgrade_growALeafForAPluginInstalledDuringThePass', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));
      const installed: Installed = nothingInstalled();
      installed.languages.set(['csharp']);
      const wizard: SetupWizard = buildWith(installed);

      installed.languages.set(['csharp', 'rust']);

      expect(ids(wizard)).toContain('language-server/rust');
      expect(ids(wizard)).toContain('language-server/csharp');
    });

    it('steps_onAnUpgradeBeforeTheCatalogueHasLoaded_growLeavesOnceItAnswers', () => {
      // At a cold start neither catalogue has answered; the leaves arrive with it rather than never.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));
      const installed: Installed = nothingInstalled();
      installed.loaded.set(false);
      const wizard: SetupWizard = buildWith(installed);

      installed.languages.set(['csharp']);
      installed.loaded.set(true);

      expect(ids(wizard)).toContain('language-server/csharp');
    });
  });

  describe('the delta rules', () => {
    it('steps_onAFirstRun_presentEverythingExceptWhatsNew', () => {
      const ids: readonly string[] = build()
        .steps()
        .map((step: SetupStep): string => step.id);

      expect(ids).toContain('appearance');
      expect(ids).toContain('security');
      expect(ids).toContain('terminal');
      expect(ids).not.toContain('whats-new');
    });

    it('steps_onAnUpgradeFromBeforeASettingLanded_presentThatSettingsStep', () => {
      // The graphics level landed in beta.4, so someone arriving from beta.3 has never seen it.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.3'));

      expect(
        build()
          .steps()
          .map((step: SetupStep): string => step.id),
      ).toContain('appearance');
    });

    it('steps_onAnUpgradeWithNothingNewInThem_leaveSettingsStepsOut', () => {
      // Nothing in the security or terminal steps has changed since beta.4, so re-asking would turn
      // the pass into a toll paid on every release.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));

      const ids: readonly string[] = build()
        .steps()
        .map((step: SetupStep): string => step.id);

      expect(ids).not.toContain('security');
      expect(ids).not.toContain('terminal');
      expect(ids).not.toContain('appearance');
    });

    it('steps_onAnUpgrade_alwaysKeepTheStepsAboutTheMachine', () => {
      // The machine changes underneath Studio without any version doing so — a runtime uninstalled,
      // a credential expired — so these are looked at again regardless.
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.4'));

      const ids: readonly string[] = build()
        .steps()
        .map((step: SetupStep): string => step.id);

      expect(ids).toContain('summary');
      expect(ids).toContain('language-server');
      expect(ids).toContain('agent-harness');
    });

    it('steps_onAnUpgradeAcrossAReleaseWithHighlights_leadWithWhatsNew', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.3'));

      const ids: readonly string[] = build()
        .steps()
        .map((step: SetupStep): string => step.id);

      expect(ids[0]).toBe('welcome');
      expect(ids[1]).toBe('whats-new');
    });

    it('highlights_onAnUpgrade_reportTheReleasesCrossed', () => {
      localStorage.setItem(LAST_SEEN_KEY, JSON.stringify('2026.1.0-beta.3'));

      expect(build().highlights.length).toBeGreaterThan(0);
    });

    it('highlights_onAFirstRun_areEmpty', () => {
      expect(build().highlights).toEqual([]);
    });
  });

  describe('the walked mark', () => {
    it('isWalked_beforeAnyNavigation_marksNothing', () => {
      const wizard: SetupWizard = build();

      expect(wizard.steps().some((step: SetupStep): boolean => wizard.isWalked(step))).toBe(false);
    });

    it('isWalked_afterAdvancing_marksTheStepLeftBehind', () => {
      const wizard: SetupWizard = build();

      wizard.next();

      expect(wizard.isWalked(wizard.steps()[0])).toBe(true);
      expect(wizard.isWalked(wizard.steps()[1])).toBe(false);
    });

    it('isWalked_afterGoingBack_readsEverythingFromTheCurrentStepOnAsAhead', () => {
      // The rail says where the user is. Backing up three steps leaves those three ahead again,
      // rather than a list half ticked and half not.
      const wizard: SetupWizard = build();
      for (let i: number = 0; i < 4; i += 1) {
        wizard.next();
      }

      wizard.back();
      wizard.back();
      wizard.back();

      expect(wizard.stepIndex()).toBe(1);
      expect(wizard.isWalked(wizard.steps()[0])).toBe(true);
      expect(
        wizard
          .steps()
          .slice(1)
          .some((step: SetupStep): boolean => wizard.isWalked(step)),
      ).toBe(false);
    });
  });

  describe('stepping through', () => {
    it('stepIndex_beforeAnyNavigation_isTheFirstStep', () => {
      expect(build().stepIndex()).toBe(0);
    });

    it('current_beforeAnyNavigation_isTheFirstStep', () => {
      const wizard: SetupWizard = build();

      expect(wizard.current()).toBe(wizard.steps()[0]);
    });

    it('canGoBack_onTheFirstStep_isFalse', () => {
      expect(build().canGoBack()).toBe(false);
    });

    it('back_onTheFirstStep_staysPut', () => {
      const wizard: SetupWizard = build();

      wizard.back();

      expect(wizard.stepIndex()).toBe(0);
    });

    it('next_onTheLastStep_completesTheWizard', () => {
      const wizard: SetupWizard = build();
      while (!wizard.isLastStep()) {
        wizard.next();
      }

      wizard.next();

      expect(wizard.isOpen()).toBe(false);
      expect(localStorage.getItem(LAST_SEEN_KEY)).toBe(JSON.stringify('2026.1.0-beta.5'));
    });

    it('next_thenBack_returnsToThePreviousStep', () => {
      const wizard: SetupWizard = build();
      if (wizard.isLastStep()) {
        // With a single step there is nothing to step between; the sequence grows in later phases and
        // this case starts exercising it then.
        return;
      }

      wizard.next();
      wizard.back();

      expect(wizard.stepIndex()).toBe(0);
    });
  });
});
