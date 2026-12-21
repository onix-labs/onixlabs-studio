import { ChangeDetectionStrategy, Component, computed, inject, Signal } from '@angular/core';
import type { PluginSummary } from '@shared/api/plugin-channels';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';
import { Icon } from '@shared/angular/icons/icon';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { Shell } from '@shared/angular/services/shell/shell';

/**
 * The About dialog's Plugins section (#1614): the plugins installed on this machine, each with the
 * licence its catalogue entry states (#1612). A plugin is not part of Studio: it is installed
 * separately, under its own terms, and the section says so first.
 */
@Component({
  selector: 'app-about-plugins',
  imports: [AppIcon, TooltipTrigger],
  templateUrl: './about-plugins.html',
  styleUrl: './about-plugins.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutPlugins {
  /**
   * Holds the plugin service, which lists what is installed.
   */
  private readonly plugins: Plugins = inject(Plugins);

  /**
   * Holds the shell client, which opens a plugin's links.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the tooltip of a plugin's link to its source.
   */
  protected readonly sourceLabel: string = $localize`:The About dialog's link to a plugin's source code:Source`;

  /**
   * Gets the tooltip of a plugin's link to its home page.
   */
  protected readonly homepageLabel: string = $localize`:The About dialog's link to a plugin's home page:Home page`;

  /**
   * Gets the plugins installed, by name.
   */
  protected readonly installed: Signal<readonly PluginSummary[]> = computed(
    (): readonly PluginSummary[] =>
      this.plugins
        .plugins()
        .filter((plugin: PluginSummary): boolean => plugin.state === 'installed')
        .sort((left: PluginSummary, right: PluginSummary): number =>
          left.name.localeCompare(right.name),
        ),
  );

  /**
   * Opens one of a plugin's links in the browser.
   * @param url The link.
   */
  protected open(url: string): void {
    void this.shell.openExternal(url, 'content');
  }
}
