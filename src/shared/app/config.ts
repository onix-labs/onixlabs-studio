import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
  Injector,
} from '@angular/core';
import { AgentRequestToasts } from '@shared/angular/services/notifications/agent-request-toasts';
import { NarrowedGrantNotice } from '@shared/angular/services/notifications/narrowed-grant-notice';
import { NetworkDefaultsOffer } from '@shared/angular/services/notifications/network-defaults-offer';
import { WorkspacePermissions } from '@shared/angular/services/workspace-permissions/workspace-permissions';
import { PersonaConversionNotice } from '@shared/angular/services/persona/persona-conversion-notice';
import { PersonaLearning } from '@shared/angular/services/persona/persona-learning';
import { PersonaReviewNotice } from '@shared/angular/services/persona/persona-review-notice';
import { AgentTabAttention } from '@shared/angular/services/agent-requests/agent-tab-attention';
import { ModelUpdates } from '@shared/angular/services/ai-connections/model-updates';
import { PluginUpdates } from '@shared/angular/services/plugins/plugin-updates';
import { ConsoleForwarder } from '@shared/angular/services/console-forwarder/console-forwarder';
import { Display } from '@shared/angular/services/display/display';
import { Accessibility } from '@shared/angular/services/accessibility/accessibility';
import { FullScreen } from '@shared/angular/services/full-screen/full-screen';
import { WindowFrame } from '@shared/angular/components/window-shell/window-frame';
import { WINDOW_FRAME } from '@shared/angular/components/window-shell/window-frame-config';
import { provideUnsavedWork } from '@shared/angular/services/unsaved-work/unsaved-work';
import { Documents } from '@shared/angular/services/documents/documents';
import { Lifecycle } from '@shared/angular/services/lifecycle/lifecycle';
import { LogLevelPreference } from '@shared/angular/services/log/log-level-preference';
import { OpenWith } from '@shared/angular/services/open-with/open-with';
import { Printing } from '@shared/angular/services/printing/printing';
import { SetupWizard } from '@shared/angular/services/setup-wizard/setup-wizard';
import { StartupSettingsMirror } from '@shared/angular/services/settings/startup-settings-mirror';
import { SettingsStore } from '@shared/angular/services/settings-store/settings-store';
import { Theme } from '@shared/angular/services/theme/theme';
import { FeatureDescriptor, FeatureRegistry } from '@shared/angular/services/feature-registry';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { NotificationTypes } from '@shared/angular/services/notifications/notification-types';
import {
  featureContributions,
  registerFeatureContribution,
} from '@shared/app/feature-contributions';
import { CoreMenu } from '@shared/angular/services/app-menu/core-menu';
import { Spelling } from '@shared/angular/services/spelling/spelling';
import { APPLICATION_KEYBINDINGS } from '@shared/angular/services/app-menu/core-keybindings';
import { EDITOR_KEYBINDINGS } from '@shared/angular/services/monaco/monaco-keybindings';
import { provideKeybindingCatalogue } from '@shared/angular/services/keybindings/keybinding-catalogue';
import { provideAgentFeature } from '@features/agent/angular/agent.feature';
import { provideBinaryFeature } from '@features/binary/angular/binary.feature';
import { provideImageFeature } from '@features/image/angular/image.feature';
import { provideCodeFeature } from '@features/code/angular/code.feature';
import { provideMarkdownFeature } from '@features/markdown/angular/markdown.feature';
import { provideMissionControlFeature } from '@features/mission-control/angular/mission-control.feature';
import { provideSettingsFeature } from '@features/settings/angular/settings.feature';
import { provideTerminalFeature } from '@features/terminal/angular/terminal.feature';
import { provideWorkspaceFeature } from '@features/workspace/angular/workspace.feature';

/**
 * Defines the application-wide Angular providers.
 */
export const config: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    // What a Studio window beyond the first is rendered with (#1587).
    { provide: WINDOW_FRAME, useValue: WindowFrame },
    // Instantiate the console forwarder first, so the earliest boot logs (including the other
    // initializers') reach the main-process logger. No-op outside Electron.
    provideAppInitializer((): void => {
      inject(ConsoleForwarder);
    }),
    // Forget the panel arrangements of versions before the one dock (#1573), which nothing reads.
    provideAppInitializer((): void => {
      inject(SettingsStore).removeAll('panel-layout.');
    }),
    // Instantiate the Theme service at start-up so the persisted mode and accent are applied to the
    // document before the first view renders.
    provideAppInitializer((): void => {
      inject(Theme);
    }),
    // Instantiate the Display service at start-up so the resolved modern-UI-features policy is applied
    // to the document (corners and decorative effects) before the first view renders.
    provideAppInitializer((): void => {
      inject(Display);
    }),
    // Instantiate the Accessibility service at start-up so Reduce Motion and Scroll Bars are applied to
    // the document before the first view renders.
    provideAppInitializer((): void => {
      inject(Accessibility);
    }),
    // Follow the main window's full screen from the start, so the title strip drops the room it
    // leaves for the macOS traffic lights while there are none.
    provideAppInitializer((): void => {
      inject(FullScreen);
    }),
    // Mirror the startup settings to the main process from the start, so quitting, window restore
    // and the first paint's corners follow what the settings say.
    provideAppInitializer((): void => {
      inject(StartupSettingsMirror);
    }),
    // Apply the spell-checking settings from the start, so text boxes are checked (or not) in the
    // chosen languages, with the personal dictionary, from the first paint.
    provideAppInitializer((): void => {
      inject(Spelling);
    }),
    // Instantiate the Printing service at start-up so the persisted print-margin choice drives the
    // `@page` rule before the first document is printed or exported.
    provideAppInitializer((): void => {
      inject(Printing);
    }),
    // Decide the setup gate at start-up, before the first view renders. The welcome screen consults
    // it to stand aside, and both want the same cold start — resolving it here means the decision is
    // already made when the root's view is built, rather than being taken during it.
    provideAppInitializer((): void => {
      inject(SetupWizard);
    }),
    // Instantiate the agent-request toast bridge at start-up so pending agent asks surface as
    // toasts (when the setting is on) whichever panels happen to be mounted.
    provideAppInitializer((): void => {
      inject(AgentRequestToasts);
    }),
    // Instantiate the narrowed-grant notice at start-up: it says once that an old grant has gone, and
    // waiting for the first agent run would leave a user believing it still applies.
    provideAppInitializer((): void => {
      inject(NarrowedGrantNotice);
    }),
    // Bring the agent's allowed network locations up to the development hosts at start-up (#1161),
    // before the first run reads them: an empty list asked about every host.
    provideAppInitializer((): void => {
      inject(NetworkDefaultsOffer);
    }),
    // Follow each focused workspace's own agent permissions from the start (#1167), so a level the
    // user accepted there applies to the first run rather than once the window has read it.
    provideAppInitializer((): void => {
      inject(WorkspacePermissions);
    }),
    // Instantiate the persona's conversion notice at start-up: the first launch with personas turns
    // prompt profiles into the persona's core (#1514), and the user is told where they went.
    provideAppInitializer((): void => {
      inject(PersonaConversionNotice);
    }),
    // Start the learning timer at start-up (#1516): it learns the persona in the background, from whichever
    // window is open, and does nothing until a connection is chosen for it.
    provideAppInitializer((): void => {
      inject(PersonaLearning).start();
      inject(PersonaReviewNotice);
    }),
    // Instantiate the agent tab-attention bridge at start-up, for the same reason: a tab's dot has to
    // light while its conversation waits regardless of which panels are mounted, and no single chat
    // is alive for long enough — or knows enough — to do it for every surface.
    provideAppInitializer((): void => {
      inject(AgentTabAttention);
    }),
    // Instantiate the model-update check at start-up, so a provider's new models are offered once its
    // plugin is known, and again after the plugin updates — whether or not settings is ever opened.
    provideAppInitializer((): void => {
      inject(ModelUpdates);
    }),
    // Instantiate the plugin-update check at start-up, so waiting updates are announced once the main
    // window has the plugin list, whether or not the Plugin Manager is ever opened.
    provideAppInitializer((): void => {
      inject(PluginUpdates);
    }),
    // Instantiate the core application menu at start-up, so the menu bar carries Studio's own commands
    // from the first paint rather than the platform's default roles. Features fold their own entries
    // into it as their tabs become active.
    provideAppInitializer((): void => {
      inject(CoreMenu);
    }),
    // The menu's own commands (Open File, Settings, Close Tab), catalogued ahead of every feature so
    // Application › Keyboard lists them and the menu shows whatever chord is in effect.
    provideKeybindingCatalogue(APPLICATION_KEYBINDINGS),
    // Every editor's own shortcuts (#1036): find, go to, navigation, problems, quick fix, rename,
    // completions, the context menu and the diff editor's steps. Monaco takes its chords from these.
    provideKeybindingCatalogue(EDITOR_KEYBINDINGS),
    // Stand up the terminal feature: register its view + ribbon with the shell and eagerly register
    // its agent terminal capabilities. The one line that enumerates the terminal feature here.
    provideTerminalFeature(),
    // Stand up the agent feature: register its chat view + ribbon with the shell.
    provideAgentFeature(),
    // Stand up the code feature: register its tab view, ribbon, and the lean document-well panel.
    provideCodeFeature(),
    // Stand up the markdown feature: register its tab view, ribbon, and the lean document-well panel.
    provideMarkdownFeature(),
    // Stand up the binary feature: register its hex-editor tab view + ribbon with the shell.
    provideBinaryFeature(),
    // Stand up the image feature: register its viewer tab view + ribbon, and the image opener the
    // file opener routes images through (as a tab, or into a workspace's document well).
    provideImageFeature(),
    // Stand up the repository feature: register its source-control view + ribbon with the shell.
    // Stand up the workspace feature: register its directory (IDE) view + ribbon with the shell.
    provideWorkspaceFeature(),
    // Stand up the Mission Control feature: register its all-agents view + ribbon with the shell.
    provideMissionControlFeature(),
    // Stand up the settings feature: register its full-bleed view (chrome opts out of ribbon+status).
    provideSettingsFeature(),
    // The one-time renderer lazy-load driver (the analog of the main process's contribution registry):
    // resolve every lazily-contributed feature and register its descriptor (and any keybinding
    // catalogue entry and notification types it carries) with the shell. A feature
    // added this way touches no shell component — only its own slice and the featureContributions
    // manifest. Registration is fire-and-forget: the FeatureRegistry is signal-backed, so the shell
    // lights the feature up when its chunk resolves, even after first paint.
    provideAppInitializer((): void => {
      const registry: FeatureRegistry = inject(FeatureRegistry);
      const keybindings: Keybindings = inject(Keybindings);
      const notificationTypes: NotificationTypes = inject(NotificationTypes);
      const injector: Injector = inject(Injector);
      for (const load of featureContributions) {
        void load().then((module: { descriptor: FeatureDescriptor }): void =>
          registerFeatureContribution(
            module.descriptor,
            registry,
            keybindings,
            notificationTypes,
            injector,
          ),
        );
      }
    }),
    // Contribute the text-document store to the unsaved-work seam the lifecycle walks at close
    // time; features with their own document models (binary) contribute themselves alongside.
    provideUnsavedWork(Documents),
    // Apply the log level setting to the logging floor at start-up and whenever it changes.
    provideAppInitializer((): void => {
      inject(LogLevelPreference);
    }),
    // Instantiate the lifecycle service at start-up so it answers the main process's window-close
    // requests (confirming/saving unsaved work) for the whole session.
    provideAppInitializer((): void => {
      inject(Lifecycle);
    }),
    // Instantiate the open-with service at start-up so files the operating system asks the app to
    // open (file-type associations) are drained and routed to the right editor tabs.
    provideAppInitializer((): void => {
      inject(OpenWith);
    }),
  ],
};
