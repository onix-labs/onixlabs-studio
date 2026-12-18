import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  Signal,
} from '@angular/core';
import { installedContributions } from '@shared/api/plugin-channels';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { SetupStepCommitIdentity } from '../../../setup-wizard/setup-step-commit-identity';
import { SettingsSection } from '../../settings-section/settings-section';
import { CloneFolder } from './clone-folder/clone-folder';
import { HostingProviderPage } from './hosting-provider-page/hosting-provider-page';
import { VersionControlPlugins } from './version-control-plugins/version-control-plugins';

/**
 * Names the Version Control page to draw: General (fetch, commits, history and the git program),
 * Hosting › General (how the code hosts' lists read), a hosting plugin's own page (its hosts and how
 * each is signed in) or Cloning.
 */
export type SourceControlSettingsView = 'general' | 'hosting' | 'hosting-provider' | 'cloning';

/**
 * Represents the Version Control pages of the settings view; the {@link view} input selects which.
 * General holds the registry's fetch, commit and history settings and the program each installed
 * version-control plugin runs (#817); Hosting › General, what applies to every code host; Hosting ›
 * a plugin, every host that plugin serves and how each is signed in (#821, #1320); Cloning, where and
 * how repositories are cloned. Core names neither a tool nor a host — both lists come from the plugins.
 */
@Component({
  selector: 'app-source-control-settings',
  imports: [
    CloneFolder,
    HostingProviderPage,
    SettingRow,
    SettingsSection,
    SetupStepCommitIdentity,
    VersionControlPlugins,
  ],
  templateUrl: './source-control-settings.html',
  styleUrls: ['../section.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SourceControlSettingsSection {
  /**
   * Holds the plugin client, which says whether any hosting plugin is installed.
   */
  private readonly plugins: Plugins = inject(Plugins);

  /**
   * Gets the page to draw.
   */
  public readonly view: InputSignal<SourceControlSettingsView> =
    input<SourceControlSettingsView>('general');

  /**
   * Gets the hosting plugin whose page is drawn, for the `hosting-provider` view; empty otherwise.
   */
  public readonly hostingPluginId: InputSignal<string> = input<string>('');

  /**
   * Gets whether to say on Hosting › General that no hosting plugin is installed: the catalogue has
   * been read (it is never empty once it has) and nothing in it serves a host. With none there are no
   * provider pages beside General, and this row says why.
   */
  protected readonly noHostingPlugin: Signal<boolean> = computed(
    (): boolean =>
      this.plugins.plugins().length > 0 &&
      installedContributions(this.plugins.plugins(), 'hosting').length === 0,
  );

  /**
   * Gets the title of the row saying no hosting plugin is installed.
   */
  protected readonly noHostingLabel: string = $localize`:Settings row title shown when no code-hosting plugin is installed:Code Hosting`;

  /**
   * Gets the description of the row saying no hosting plugin is installed.
   */
  protected readonly noHostingDescription: string = $localize`:Settings row description shown when no code-hosting plugin is installed:No code-hosting plugin is installed, so pull requests, issues and workflow runs are unavailable. Install GitHub from the Plugin Manager.`;
}
