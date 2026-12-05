import { TestBed } from '@angular/core/testing';
import { DEVELOPMENT_HOSTS } from '@shared/api/network-locations';
import type { Notification } from '@shared/angular/services/notifications/notifications';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { Settings } from '@shared/angular/services/settings/settings';
import { SettingsNavigation } from '@shared/angular/services/settings-navigation/settings-navigation';
import { NetworkDefaultsOffer } from './network-defaults-offer';

describe('NetworkDefaultsOffer (#1161)', () => {
  let opened: string[];

  afterEach(() => {
    localStorage.clear();
  });

  /**
   * Starts the offer over the allowed list a user upgrades with.
   * @param hosts The list as the user left it.
   */
  function start(hosts: readonly string[]): void {
    opened = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: SettingsNavigation,
          useValue: { open: (section: string): number => opened.push(section) },
        },
      ],
    });
    TestBed.inject(Settings).setAiAllowedNetworkLocations(hosts);
    TestBed.inject(NetworkDefaultsOffer);
  }

  /**
   * Gets the settings.
   * @returns Returns them.
   */
  function settings(): Settings {
    return TestBed.inject(Settings);
  }

  it('anEmptyList_getsTheDevelopmentHosts_withoutAsking', () => {
    start([]);

    expect(settings().aiAllowedNetworkLocations()).toEqual([]);
    expect(settings().aiDevelopmentHosts()).toEqual(DEVELOPMENT_HOSTS);
    expect(TestBed.inject(Notifications).toasts()).toEqual([]);
  });

  it('upgrade_aListNamingADevelopmentHost_staysTheUsersOwn_andStaysRestrictive', () => {
    // A user who had typed github.com: it stays on their own list, which is what narrows Codex and
    // the API tools, and nothing is widened without asking.
    start(['github.com']);

    expect(settings().aiAllowedNetworkLocations()).toEqual(['github.com']);
    expect(settings().aiDevelopmentHosts()).toEqual([]);
    expect(TestBed.inject(Notifications).toasts()).toHaveLength(1);
  });

  it('aListTheUserWrote_isOfferedTheDevelopmentHosts', () => {
    start(['api.example.com']);
    const toasts: readonly Notification[] = TestBed.inject(Notifications).toasts();

    toasts[0].actions[0].run();

    expect(settings().aiAllowedNetworkLocations()).toEqual(['api.example.com']);
    expect(settings().aiDevelopmentHosts()).toEqual(DEVELOPMENT_HOSTS);
  });

  it('theReviewAction_opensTheSecuritySettings', () => {
    start(['api.example.com']);

    TestBed.inject(Notifications).toasts()[0].actions[1].run();

    expect(opened).toEqual(['ai-security']);
  });

  it('runsOnce_soALaterChangeStands', () => {
    start([]);
    // The remembered flag is written by an effect; let it run before the next "launch".
    TestBed.tick();
    TestBed.resetTestingModule();

    start(['api.example.com']);

    expect(settings().aiDevelopmentHosts()).toEqual(DEVELOPMENT_HOSTS);
    expect(TestBed.inject(Notifications).toasts()).toEqual([]);
  });
});
