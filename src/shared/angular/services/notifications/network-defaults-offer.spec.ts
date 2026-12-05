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
   * Starts the offer over an allowed list.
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
   * Reads the allowed list as it stands.
   * @returns Returns the list.
   */
  function list(): readonly string[] {
    return TestBed.inject(Settings).aiAllowedNetworkLocations();
  }

  it('anEmptyList_becomesTheDevelopmentHosts_withoutAsking', () => {
    start([]);

    expect(list()).toEqual(DEVELOPMENT_HOSTS);
    expect(TestBed.inject(Notifications).toasts()).toEqual([]);
  });

  it('aListTheUserWrote_isKept_andTheDefaultsAreOffered', () => {
    start(['api.example.com']);

    const toasts: readonly Notification[] = TestBed.inject(Notifications).toasts();
    expect(list()).toEqual(['api.example.com']);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].detail).toContain(`lack ${DEVELOPMENT_HOSTS.length} of the hosts`);

    toasts[0].actions[0].run();

    expect(list()).toEqual(['api.example.com', ...DEVELOPMENT_HOSTS]);
  });

  it('theReviewAction_opensTheSecuritySettings', () => {
    start(['api.example.com']);

    TestBed.inject(Notifications).toasts()[0].actions[1].run();

    expect(opened).toEqual(['ai-security']);
  });

  it('aListWithEveryDefault_isLeftAlone', () => {
    start([...DEVELOPMENT_HOSTS, 'api.example.com']);

    expect(TestBed.inject(Notifications).toasts()).toEqual([]);
  });

  it('runsOnce_soAListEmptiedLaterStaysEmpty', () => {
    start(['api.example.com']);
    // The remembered flag is written by an effect; let it run before the next "launch".
    TestBed.tick();
    TestBed.resetTestingModule();

    start([]);

    expect(list()).toEqual([]);
  });
});
