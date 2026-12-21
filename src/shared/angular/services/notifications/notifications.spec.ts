import { TestBed } from '@angular/core/testing';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';

import { DesktopNotifications } from './desktop-notifications';
import { NotificationTypes } from './notification-types';
import { Notification, Notifications } from './notifications';

describe('Notifications', () => {
  let service: Notifications;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(Notifications);
  });

  afterEach(() => {
    // Settings persist through localStorage; one test's choice must not reach the next.
    localStorage.clear();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('notify_whenErrorSeverity_defaultsToSticky', () => {
    service.notify({ severity: 'error', title: 'Push failed' });

    expect(service.toasts()[0].sticky).toBe(true);
  });

  it('notify_whenInfoSeverity_defaultsToTransient', () => {
    service.notify({ severity: 'info', title: 'Fetched all remotes' });

    expect(service.toasts()[0].sticky).toBe(false);
  });

  it('notify_whenStickyOverridden_respectsTheOverride', () => {
    service.notify({ severity: 'error', title: 'Push failed', sticky: false });

    expect(service.toasts()[0].sticky).toBe(false);
  });

  it('notify_whenActionsOmitted_defaultsToEmpty', () => {
    service.notify({ severity: 'success', title: 'Committed' });

    expect(service.toasts()[0].actions).toEqual([]);
  });

  it('notify_whenKeyMatchesLiveToast_replacesItInPlace', () => {
    service.notify({ severity: 'info', title: 'First', key: 'other' });
    service.notify({ severity: 'error', title: 'Push failed', key: 'push' });

    service.notify({ severity: 'success', title: 'Pushed main', key: 'push' });

    const titles: readonly string[] = service
      .toasts()
      .map((toast: Notification): string => toast.title);
    expect(titles).toEqual(['First', 'Pushed main']);
  });

  it('notify_whenStackIsFull_evictsTheOldestTransientToast', () => {
    service.notify({ severity: 'error', title: 'Sticky' });
    service.notify({ severity: 'info', title: 'Transient A' });
    service.notify({ severity: 'info', title: 'Transient B' });
    service.notify({ severity: 'info', title: 'Transient C' });
    service.notify({ severity: 'info', title: 'Transient D' });

    service.notify({ severity: 'info', title: 'Overflow' });

    const titles: readonly string[] = service
      .toasts()
      .map((toast: Notification): string => toast.title);
    expect(titles).toEqual(['Sticky', 'Transient B', 'Transient C', 'Transient D', 'Overflow']);
  });

  it('notify_whenStackIsFullOfStickyToasts_evictsTheOldest', () => {
    for (let index: number = 0; index < 5; index++) {
      service.notify({ severity: 'error', title: `Sticky ${index}` });
    }

    service.notify({ severity: 'error', title: 'Overflow' });

    const titles: readonly string[] = service
      .toasts()
      .map((toast: Notification): string => toast.title);
    expect(titles).toEqual(['Sticky 1', 'Sticky 2', 'Sticky 3', 'Sticky 4', 'Overflow']);
  });

  it('dismiss_whenCalled_removesOnlyThatToast', () => {
    service.notify({ severity: 'info', title: 'Keep' });
    service.notify({ severity: 'info', title: 'Drop' });
    const dropped: Notification = service.toasts()[1];

    service.dismiss(dropped.id);

    const titles: readonly string[] = service
      .toasts()
      .map((toast: Notification): string => toast.title);
    expect(titles).toEqual(['Keep']);
  });

  it('dismissAll_whenCalled_clearsTheStack', () => {
    service.notify({ severity: 'info', title: 'A' });
    service.notify({ severity: 'error', title: 'B' });

    service.dismissAll();

    expect(service.toasts().length).toBe(0);
  });

  it('notify_whenCalled_prependsToTheHistory', () => {
    service.notify({ severity: 'info', title: 'First' });
    service.notify({ severity: 'success', title: 'Second' });

    const titles: readonly string[] = service
      .history()
      .map((entry: Notification): string => entry.title);
    expect(titles).toEqual(['Second', 'First']);
  });

  it('notify_whenCalled_stampsTheTimestamp', () => {
    const before: number = Date.now();

    service.notify({ severity: 'info', title: 'Stamped' });

    expect(service.history()[0].timestamp).toBeGreaterThanOrEqual(before);
  });

  it('notify_whenCoalescing_keepsBothHistoryEntries', () => {
    service.notify({ severity: 'error', title: 'Push failed', key: 'push' });

    service.notify({ severity: 'success', title: 'Pushed main', key: 'push' });

    expect(service.toasts().length).toBe(1);
    expect(service.history().length).toBe(2);
  });

  it('history_whenOverCapacity_dropsTheOldestEntries', () => {
    for (let index: number = 0; index < 105; index++) {
      service.notify({ severity: 'info', title: `Entry ${index}` });
    }

    expect(service.history().length).toBe(100);
    expect(service.history()[0].title).toBe('Entry 104');
  });

  it('unseenCount_countsNotificationsRaisedSinceLastSeen', () => {
    service.notify({ severity: 'info', title: 'A' });
    service.notify({ severity: 'info', title: 'B' });

    expect(service.unseenCount()).toBe(2);
  });

  it('markAllSeen_whenCalled_zeroesTheUnseenCount', () => {
    service.notify({ severity: 'info', title: 'A' });

    service.markAllSeen();

    expect(service.unseenCount()).toBe(0);
  });

  it('markAllSeen_thenANewNotification_countsOnlyTheNewOne', () => {
    service.notify({ severity: 'info', title: 'Old' });
    service.markAllSeen();

    service.notify({ severity: 'info', title: 'New' });

    expect(service.unseenCount()).toBe(1);
  });

  it('dismiss_whenCalled_keepsTheHistoryEntry', () => {
    service.notify({ severity: 'error', title: 'Kept in history' });
    const toast: Notification = service.toasts()[0];

    service.dismiss(toast.id);

    expect(service.toasts().length).toBe(0);
    expect(service.history().length).toBe(1);
  });

  it('removeFromHistory_whenCalled_removesTheEntryAndItsLiveToast', () => {
    service.notify({ severity: 'error', title: 'Clear me' });
    const entry: Notification = service.history()[0];

    service.removeFromHistory(entry.id);

    expect(service.history().length).toBe(0);
    expect(service.toasts().length).toBe(0);
  });

  it('notify_whenRoutedHistoryOnly_recordsWithoutAToast', () => {
    service.notify({ severity: 'success', title: 'Quiet', route: 'history-only' });

    expect(service.toasts().length).toBe(0);
    expect(service.history().length).toBe(1);
    expect(service.unseenCount()).toBe(1);
  });

  it('notify_whenRoutedToastOnly_toastsWithoutARecord', () => {
    service.notify({ severity: 'info', title: 'Ephemeral', route: 'toast-only' });

    expect(service.toasts().length).toBe(1);
    expect(service.history().length).toBe(0);
  });

  it('dismissByKey_whenAKeyedToastIsLive_removesIt', () => {
    service.notify({ severity: 'info', title: 'Ask', key: 'agent-ask:1', route: 'toast-only' });

    service.dismissByKey('agent-ask:1');

    expect(service.toasts().length).toBe(0);
  });

  it('dismissByKey_whenNoToastCarriesTheKey_leavesTheStackAlone', () => {
    service.notify({ severity: 'info', title: 'Other' });

    service.dismissByKey('agent-ask:missing');

    expect(service.toasts().length).toBe(1);
  });

  it('clearAll_whenCalled_emptiesTheHistoryAndTheStack', () => {
    service.notify({ severity: 'info', title: 'A' });
    service.notify({ severity: 'error', title: 'B' });

    service.clearAll();

    expect(service.history().length).toBe(0);
    expect(service.toasts().length).toBe(0);
    expect(service.unseenCount()).toBe(0);
  });

  it('muted_keepsNotificationsFromPoppingUp_butRecordsThem', () => {
    service.setMuted(true);
    service.notify({ severity: 'info', title: 'Quiet' });
    service.notify({ severity: 'error', title: 'Broken' });

    expect(service.toasts()).toEqual([]);
    expect(service.history().map((entry) => entry.title)).toEqual(['Broken', 'Quiet']);
  });

  it('muted_withErrorsAllowed_letsOnlyErrorsPopUp', () => {
    TestBed.inject(Settings).set('notifications.whenMuted', 'errors');
    service.setMuted(true);
    service.notify({ severity: 'warning', title: 'Quiet' });
    service.notify({ severity: 'error', title: 'Broken' });

    expect(service.toasts().map((toast) => toast.title)).toEqual(['Broken']);
  });

  it('muting_withdrawsTheToastsShowing_butKeepsTheirRecord', () => {
    service.notify({ severity: 'info', title: 'Showing' });

    service.setMuted(true);

    expect(service.toasts()).toEqual([]);
    expect(service.history().map((entry) => entry.title)).toEqual(['Showing']);
  });

  it('unmuting_letsNotificationsPopUpAgain', () => {
    service.setMuted(true);
    service.setMuted(false);
    service.notify({ severity: 'info', title: 'Back' });

    expect(service.toasts().map((toast) => toast.title)).toEqual(['Back']);
  });

  it('startsUnmuted', () => {
    expect(service.muted()).toBe(false);
  });

  it('notify_whenErrorsDoNotStay_letsAnErrorTimeOut', () => {
    TestBed.inject(Settings).set('notifications.errorsStay', false);
    service.notify({ severity: 'error', title: 'Push failed' });

    expect(service.toasts()[0].sticky).toBe(false);
  });

  it('notify_beyondTheMaximumToastsShown_keepsOnlyThatMany', () => {
    TestBed.inject(Settings).set('notifications.maxToasts', 1);
    service.notify({ severity: 'info', title: 'First' });
    service.notify({ severity: 'info', title: 'Second' });

    expect(service.toasts().map((toast: Notification): string => toast.title)).toEqual(['Second']);
  });

  it('notify_whenATypeIsHistoryOnly_recordsItWithoutAToast', () => {
    TestBed.inject(NotificationTypes).set('build.finished', 'history');
    service.notify({ severity: 'success', title: 'Build succeeded', type: 'build.finished' });
    service.notify({ severity: 'error', title: 'Build failed', type: 'build.failed' });

    expect(service.toasts().map((toast: Notification): string => toast.title)).toEqual([
      'Build failed',
    ]);
    expect(service.history()).toHaveLength(2);
  });

  it('notify_whenATypeIsOff_recordsNothingAndReleasesItsWaiter', () => {
    TestBed.inject(NotificationTypes).set('agent.failed', 'off');
    const onDismiss: () => void = vi.fn();

    service.notify({ severity: 'error', title: 'Agent failed', type: 'agent.failed', onDismiss });

    expect(service.toasts()).toEqual([]);
    expect(service.history()).toEqual([]);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('notify_whenUntyped_alwaysShows', () => {
    TestBed.inject(NotificationTypes).set('build.failed', 'off');

    service.notify({ severity: 'error', title: 'Could not push' });

    expect(service.toasts()).toHaveLength(1);
  });

  it('muted_whenRememberedAcrossLaunches_startsMutedNextLaunch', () => {
    TestBed.inject(Settings).set('notifications.rememberMute', true);
    service.setMuted(true);
    TestBed.tick();
    TestBed.resetTestingModule();

    expect(TestBed.inject(Notifications).muted()).toBe(true);
  });
});

describe('Notifications on the desktop', () => {
  let service: Notifications;
  let shown: string[];
  let sources: (string | undefined)[];

  beforeEach(() => {
    shown = [];
    sources = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DesktopNotifications,
          useValue: {
            show: (title: string, _body?: string, _reveal?: () => void, source?: string): void => {
              shown.push(title);
              sources.push(source);
            },
          },
        },
      ],
    });
    service = TestBed.inject(Notifications);
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('sendsErrorsAndWhatIsFlagged_butNotEveryPassingMessage', () => {
    // #927: an agent finishing is worth leaving another app for; "Fetched all remotes" is not.
    service.notify({ severity: 'error', title: 'Build failed' });
    service.notify({ severity: 'success', title: 'Agent finished — Fix it', desktop: true });
    service.notify({ severity: 'info', title: 'Fetched all remotes' });

    expect(shown).toEqual(['Build failed', 'Agent finished — Fix it']);
  });

  it('leavesErrorsOut_whenSystemNotificationsForErrorsIsOff', () => {
    TestBed.inject(Settings).set('notifications.desktopErrors', false);
    service.notify({ severity: 'error', title: 'Build failed' });

    expect(shown).toEqual([]);
  });

  it('leavesAHistoryOnlyTypeOut', () => {
    TestBed.inject(NotificationTypes).set('agent.failed', 'history');
    service.notify({
      severity: 'error',
      title: 'Agent failed — Fix it',
      desktop: true,
      type: 'agent.failed',
    });

    expect(shown).toEqual([]);
  });

  it('staysQuietWhileMuted_unlessErrorsAreLetThrough', () => {
    service.setMuted(true);
    service.notify({ severity: 'success', title: 'Agent finished — Fix it', desktop: true });
    service.notify({ severity: 'error', title: 'Build failed' });
    expect(shown).toEqual([]);

    TestBed.inject(Settings).set('notifications.whenMuted', 'errors');
    service.notify({ severity: 'error', title: 'Build failed' });
    expect(shown).toEqual(['Build failed']);
  });

  it('passesTheKind_soTheMainProcessCanLogItInPlaceOfTheText', () => {
    service.notify({
      severity: 'error',
      title: 'Agent failed',
      desktop: true,
      type: 'agent.failed',
    });
    service.notify({ severity: 'error', title: 'Build failed' });

    expect(sources).toEqual(['agent.failed', 'error']);
  });

  it('logsADesktopNotificationSkippedWhileMuted_byKindNotText', () => {
    // #927: a desktop notification that never appears must be traceable in the log.
    const info: ReturnType<typeof vi.spyOn> = vi
      .spyOn(TestBed.inject(Log), 'info')
      .mockImplementation((): void => undefined);
    service.setMuted(true);
    service.notify({
      severity: 'success',
      title: 'Secret plan finished',
      desktop: true,
      type: 'agent.finished',
    });

    // The exact arguments pin that the skip names the kind and leaves the title out.
    expect(info).toHaveBeenCalledWith(
      'Notifications',
      'Desktop notification skipped: muted',
      'agent.finished',
    );
  });

  describe('onDismiss (#1154)', () => {
    it('runsOnce_whenTheToastIsDismissed_byIdOrByKey', () => {
      const gone: string[] = [];
      service.notify({ severity: 'info', title: 'A', onDismiss: (): number => gone.push('A') });
      service.notify({
        severity: 'info',
        title: 'B',
        key: 'b',
        onDismiss: (): number => gone.push('B'),
      });

      service.dismiss(service.toasts()[0]?.id ?? 0);
      service.dismissByKey('b');
      service.dismissAll();

      expect(gone).toEqual(['A', 'B']);
    });

    it('runs_whenTheToastIsCoalescedOverEvictedOrWithdrawnByMuting', () => {
      const gone: string[] = [];
      service.notify({
        severity: 'info',
        title: 'Old',
        key: 'k',
        onDismiss: (): number => gone.push('coalesced'),
      });
      service.notify({ severity: 'info', title: 'New', key: 'k' });
      service.notify({
        severity: 'info',
        title: 'Quiet',
        onDismiss: (): number => gone.push('muted'),
      });
      service.setMuted(true);

      expect(gone).toEqual(['coalesced', 'muted']);
    });

    it('runsAtOnce_whenTheToastNeverPopsUp', () => {
      const gone: string[] = [];
      service.setMuted(true);

      service.notify({
        severity: 'info',
        title: 'Muted',
        onDismiss: (): number => gone.push('muted'),
      });
      service.notify({
        severity: 'info',
        title: 'Tray',
        route: 'history-only',
        onDismiss: (): number => gone.push('tray'),
      });

      expect(gone).toEqual(['muted', 'tray']);
    });
  });
});
