import { inject, Service, WritableSignal } from '@angular/core';
import { DEVELOPMENT_HOSTS } from '@shared/api/network-locations';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Settings } from '@shared/angular/services/settings/settings';
import { SettingsNavigation } from '@shared/angular/services/settings-navigation/settings-navigation';

/**
 * Brings the agent's allowed network locations up to the development hosts once (#1161). An empty
 * list became the defaults, because an empty list asked about every host and the agent left the
 * sandbox rather than ask. A list the user wrote is theirs, so it is kept and the defaults are offered
 * beside it in a notification rather than added behind their back.
 */
@Service()
export class NetworkDefaultsOffer {
  /**
   * Holds the settings the list is read from and written to.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the notification store the offer is raised to.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the deep link to the page the list is edited on.
   */
  private readonly navigation: SettingsNavigation = inject(SettingsNavigation);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether the list has been brought up to the defaults, across launches, so it happens once
   * and a list the user empties later stays empty.
   */
  private readonly done: WritableSignal<boolean> = inject(RememberedState).acrossLaunches<boolean>(
    'ai.networkDefaultsOffered',
    false,
  );

  /**
   * Brings the list up to the defaults, or offers them, the first time it runs.
   */
  public constructor() {
    if (this.done()) {
      return;
    }
    this.done.set(true);
    const current: readonly string[] = this.settings.aiAllowedNetworkLocations();
    if (current.length === 0) {
      this.log.info('settings.ai', 'Allowed network locations set to the development hosts');
      this.settings.setAiAllowedNetworkLocations(DEVELOPMENT_HOSTS);
      return;
    }
    const missing: readonly string[] = this.missingFrom(current);
    if (missing.length > 0) {
      this.offer(missing.length);
    }
  }

  /**
   * Gets the development hosts a list does not have.
   * @param list The list.
   * @returns Returns the hosts.
   */
  private missingFrom(list: readonly string[]): readonly string[] {
    return DEVELOPMENT_HOSTS.filter((host: string): boolean => !list.includes(host));
  }

  /**
   * Offers to add the development hosts to a list the user wrote.
   * @param count How many of them the list lacks.
   */
  private offer(count: number): void {
    this.notifications.notify({
      severity: 'info',
      title: 'Let agents reach development hosts without asking?',
      detail:
        `Your allowed network locations lack ${count} of the hosts development tools need, such ` +
        'as github.com and registry.npmjs.org, so commands like gh and npm install ask first. Your ' +
        'own list stays as it is.',
      sticky: true,
      actions: [
        { label: 'Add them', run: (): void => this.addDefaults() },
        { label: 'Review', run: (): void => this.navigation.open('ai-security') },
      ],
    });
  }

  /**
   * Adds the development hosts the list lacks, read afresh so an edit made since the offer is kept.
   */
  private addDefaults(): void {
    const current: readonly string[] = this.settings.aiAllowedNetworkLocations();
    this.log.info('settings.ai', 'Development hosts added to the allowed network locations');
    this.settings.setAiAllowedNetworkLocations([...current, ...this.missingFrom(current)]);
  }
}
