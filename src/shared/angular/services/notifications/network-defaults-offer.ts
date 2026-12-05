import { inject, Service, WritableSignal } from '@angular/core';
import { DEVELOPMENT_HOSTS } from '@shared/api/network-locations';
import { Log } from '@shared/angular/services/log/log';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { RememberedState } from '@shared/angular/services/remembered-state/remembered-state';
import { Settings } from '@shared/angular/services/settings/settings';
import { SettingsNavigation } from '@shared/angular/services/settings-navigation/settings-navigation';

/**
 * Brings the development hosts in once (#1161). They are a setting of their own that defaults to the
 * code host and package registries, so a user whose allowed network locations were empty simply gets
 * them. A user who wrote their own list chose what their agents reach, so for them the development
 * hosts start empty and are offered in a notification rather than added behind their back. Their own
 * list is never touched either way.
 */
@Service()
export class NetworkDefaultsOffer {
  /**
   * Holds the settings the lists are read from and written to.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the notification store the offer is raised to.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the deep link to the page the lists are edited on.
   */
  private readonly navigation: SettingsNavigation = inject(SettingsNavigation);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds whether this has run, across launches, so it happens once and a later change by the user
   * stands.
   */
  private readonly done: WritableSignal<boolean> = inject(RememberedState).acrossLaunches<boolean>(
    'ai.networkDefaultsOffered',
    false,
  );

  /**
   * Holds the development hosts back from a user with their own list, and offers them, the first time
   * it runs.
   */
  public constructor() {
    if (this.done()) {
      return;
    }
    this.done.set(true);
    if (this.settings.aiAllowedNetworkLocations().length === 0) {
      return;
    }
    this.log.info('settings.ai', 'Development hosts held back from a configured allowed list');
    this.settings.setAiDevelopmentHosts([]);
    this.offer();
  }

  /**
   * Offers the development hosts to a user who wrote their own allowed list.
   */
  private offer(): void {
    this.notifications.notify({
      severity: 'info',
      title: 'Let agents reach development hosts without asking?',
      detail:
        'Studio can let agents reach the hosts development tools need, such as github.com and ' +
        'registry.npmjs.org, without asking, so commands like gh and npm install run in the ' +
        'sandbox. Your own allowed network locations stay as they are.',
      sticky: true,
      actions: [
        { label: 'Add them', run: (): void => this.addDefaults() },
        { label: 'Review', run: (): void => this.navigation.open('ai-security') },
      ],
    });
  }

  /**
   * Turns the development hosts on.
   */
  private addDefaults(): void {
    this.log.info('settings.ai', 'Development hosts added');
    this.settings.setAiDevelopmentHosts(DEVELOPMENT_HOSTS);
  }
}
