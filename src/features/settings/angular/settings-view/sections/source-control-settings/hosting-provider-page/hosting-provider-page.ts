import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { ForgeHostAccount } from '@shared/api/forge-types';
import { installedContributions, PluginContribution } from '@shared/api/plugin-channels';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { DropdownOption } from '@shared/angular/components/forms/dropdown/dropdown';
import { SettingRow } from '@shared/angular/components/forms/setting-row/setting-row';
import { Forge } from '@shared/angular/services/forge/forge';
import { Plugins } from '@shared/angular/services/plugins/plugins';
import { AddHostModal } from '../add-host-modal/add-host-modal';
import { ManageAccountModal } from '../manage-account-modal/manage-account-modal';

/**
 * Represents one hosting plugin's page in Settings › Version Control › Hosting (#1320), such as
 * Hosting › GitHub: a row per host the plugin serves, with its status and one Manage button, and Add
 * Host at the bottom when the plugin accepts hosts the user adds. Hosts the user added carry Remove.
 *
 * The page is named by the plugin, never by core: a new hosting plugin brings its own page with no
 * change here. How a host is signed in is set in the Manage Account dialog rather than on the row, so
 * the page stays a flat list of rows like every other.
 */
@Component({
  selector: 'app-hosting-provider-page',
  imports: [AddHostModal, Button, ButtonRow, ManageAccountModal, SettingRow],
  templateUrl: './hosting-provider-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HostingProviderPage {
  /**
   * Holds the forge client the hosts are read through.
   */
  private readonly forge: Forge = inject(Forge);

  /**
   * Holds the plugin client, watched for hosting plugins arriving or leaving.
   */
  private readonly plugins: Plugins = inject(Plugins);

  /**
   * Gets the id of the hosting plugin whose hosts the page lists.
   */
  public readonly pluginId: InputSignal<string> = input.required<string>();

  /**
   * Gets the installed hosting plugins' ids, joined: what changes when one is installed or removed.
   */
  private readonly installed: Signal<string> = computed((): string =>
    installedContributions(this.plugins.plugins(), 'hosting')
      .map((contribution: PluginContribution): string => contribution.id)
      .join('\u0000'),
  );

  /**
   * Holds every host the plugin serves, as the main process last described them.
   */
  protected readonly hosts: WritableSignal<readonly ForgeHostAccount[]> = signal<
    readonly ForgeHostAccount[]
  >([]);

  /**
   * Holds whether the hosts have been read, so the page does not claim anything before then.
   */
  protected readonly loaded: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the host being removed, or null, so nothing is pressed twice.
   */
  protected readonly removing: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the host open in Manage Account, or null.
   */
  protected readonly managing: WritableSignal<ForgeHostAccount | null> =
    signal<ForgeHostAccount | null>(null);

  /**
   * Gets whether the plugin accepts hosts the user adds, which every host it serves reports.
   */
  protected readonly acceptsHosts: Signal<boolean> = computed((): boolean =>
    this.hosts().some((account: ForgeHostAccount): boolean => account.customHosts === true),
  );

  /**
   * Holds the plugins Add Host offers while it is open (this page's plugin, so a host added here is
   * listed here), or none while it is closed. Set once as the dialog opens rather than worked out from
   * the hosts: a re-read of the hosts while the dialog is open would otherwise hand it a new list and
   * empty what was typed.
   */
  protected readonly addHostPlugins: WritableSignal<readonly DropdownOption[]> = signal<
    readonly DropdownOption[]
  >([]);

  /**
   * Gets the Manage button's label.
   */
  protected readonly manageLabel: string = $localize`:Button opening Manage Account for one code host:Manage`;

  /**
   * Gets the Remove button's label.
   */
  protected readonly removeLabel: string = $localize`:Button removing a code host the user added:Remove`;

  /**
   * Gets the Add Host row's title.
   */
  protected readonly addRowLabel: string = $localize`:Settings row title for adding self-hosted code servers:Self-Hosted Servers`;

  /**
   * Gets the Add Host row's description.
   */
  protected readonly addRowDescription: string = $localize`:Settings row description for adding self-hosted code servers:Add a server your organisation runs, such as an enterprise server, to sign in to and work with like any other host.`;

  /**
   * Gets the Add Host button's label.
   */
  protected readonly addHostLabel: string = $localize`:Button opening the Add Host dialog:Add Host`;

  /**
   * Reads the hosts when the page opens, when it changes to another plugin, and whenever a hosting
   * plugin is installed or removed while it is open: the settings tab stays mounted, so opening it is
   * not the only moment to read.
   */
  public constructor() {
    effect((): void => {
      this.pluginId();
      this.installed();
      untracked((): void => void this.refresh());
    });
  }

  /**
   * Gets a Remove button's accessible label, naming the host it removes.
   * @param account The host.
   * @returns Returns the label.
   */
  protected removeAriaLabel(account: ForgeHostAccount): string {
    return $localize`:Accessible label of the button removing one added code host:Remove ${account.host}:host:`;
  }

  /**
   * Gets a Manage button's accessible label, naming the host it manages.
   * @param account The host.
   * @returns Returns the label.
   */
  protected manageAriaLabel(account: ForgeHostAccount): string {
    return $localize`:Accessible label of the button managing one code host's account:Manage ${account.host}:host:`;
  }

  /**
   * Opens Manage Account for a host.
   * @param account The host.
   */
  protected manage(account: ForgeHostAccount): void {
    this.managing.set(account);
  }

  /**
   * Shows a change Manage Account made on the host's row, as the dialog shows it.
   * @param account The host as the main process now describes it.
   */
  protected onChanged(account: ForgeHostAccount): void {
    this.hosts.update((hosts: readonly ForgeHostAccount[]): readonly ForgeHostAccount[] =>
      hosts.map((candidate: ForgeHostAccount): ForgeHostAccount =>
        candidate.host === account.host ? account : candidate,
      ),
    );
  }

  /**
   * Opens Add Host for this page's plugin.
   */
  protected openAddHost(): void {
    const first: ForgeHostAccount | undefined = this.hosts()[0];
    if (first !== undefined) {
      this.addHostPlugins.set([{ value: first.pluginId, label: first.provider }]);
    }
  }

  /**
   * Closes Add Host.
   */
  protected closeAddHost(): void {
    this.addHostPlugins.set([]);
  }

  /**
   * Carries straight on from a host just added into signing in to it, which a new host always needs,
   * and lists it: the row is shown at once and the list read again behind the dialog, so signing in
   * does not wait on every host being asked how it is signed in.
   * @param account The host added.
   */
  protected onAdded(account: ForgeHostAccount): void {
    this.closeAddHost();
    this.managing.set(account);
    this.hosts.update((hosts: readonly ForgeHostAccount[]): readonly ForgeHostAccount[] =>
      hosts.some((candidate: ForgeHostAccount): boolean => candidate.host === account.host)
        ? hosts
        : [...hosts, account],
    );
    void this.refresh();
  }

  /**
   * Removes a host the user added.
   * @param account The host.
   */
  protected async remove(account: ForgeHostAccount): Promise<void> {
    this.removing.set(account.host);
    try {
      await this.forge.removeHost(account.pluginId, account.host);
    } finally {
      this.removing.set(null);
    }
    await this.refresh();
  }

  /**
   * Reads the plugin's hosts again, verifying every credential against its host.
   */
  protected async refresh(): Promise<void> {
    const pluginId: string = this.pluginId();
    try {
      const accounts: readonly ForgeHostAccount[] = await this.forge.hosts();
      this.hosts.set(
        accounts.filter((account: ForgeHostAccount): boolean => account.pluginId === pluginId),
      );
    } finally {
      this.loaded.set(true);
    }
  }
}
