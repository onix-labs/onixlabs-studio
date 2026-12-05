import { effect, inject, Service, untracked } from '@angular/core';
import {
  AgentRequestEntry,
  AgentRequests,
} from '@shared/angular/services/agent-requests/agent-requests';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { DesktopNotifications } from './desktop-notifications';
import { Notifications } from './notifications';

/**
 * Bridges pending agent requests into toasts, behind the `notifications.agentRequestToasts`
 * setting. The toast is a pointer, not an answering surface: answering stays in the requests inbox
 * and the conversation, and the toast's Show action jumps to the asking tab.
 *
 * The bridge is reactive to the pending entries, the setting, and the active tab: an ask whose
 * conversation is on screen (its own tab, or Mission Control) stays silent, switching away while it
 * still waits raises its toast, and switching back — or answering it anywhere — retracts it.
 */
@Service()
export class AgentRequestToasts {
  /**
   * Holds the app-wide pending-requests registry the bridge observes.
   */
  private readonly requests: AgentRequests = inject(AgentRequests);

  /**
   * Holds the notification store the asks are raised to.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the settings store, read for the ask-toast toggle.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the tab registry, consulted for the active tab and driven by a toast's Show action.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the entry keys currently surfaced as toasts, so a settled or re-covered ask retracts its
   * toast and a manually dismissed toast is not raised again while its ask still waits.
   */
  private readonly raised: Set<string> = new Set<string>();

  /**
   * Holds the bridge to the operating system's notification centre.
   */
  private readonly desktop: DesktopNotifications = inject(DesktopNotifications);

  /**
   * Holds the entry keys already announced on the desktop, so each ask is announced once while it
   * waits however often the user leaves Studio.
   */
  private readonly announced: Set<string> = new Set<string>();

  /**
   * Announces each pending ask on the desktop while Studio is in the background (#927) — whatever the
   * toast setting, since an agent waiting on the user is the moment worth leaving another app for —
   * unless notifications are muted, when the ask is logged as skipped and not announced later.
   */
  private readonly announce: ReturnType<typeof effect> = effect((): void => {
    const pending: readonly AgentRequestEntry[] = this.requests.entries();
    const keys: ReadonlySet<string> = new Set<string>(
      pending.map((entry: AgentRequestEntry): string => entry.key),
    );
    for (const key of [...this.announced]) {
      if (!keys.has(key)) {
        this.announced.delete(key);
      }
    }
    if (this.desktop.focused()) {
      return;
    }
    // Muted means quiet everywhere, as for every other notification. Untracked, so unmuting does not
    // re-run the effect and announce a burst of asks the user chose not to hear about.
    const muted: boolean = untracked((): boolean => this.notifications.muted());
    for (const entry of pending) {
      if (!this.announced.has(entry.key)) {
        this.announced.add(entry.key);
        if (muted) {
          // #927: logged by kind only, as the ask's label and heading can carry the user's work.
          this.log.info('AgentRequestToasts', 'Desktop notification skipped: muted', 'agent.ask');
          continue;
        }
        const tabId: string | null = entry.tabId;
        this.desktop.show(
          `Agent asks — ${entry.label}`,
          this.heading(entry),
          tabId === null ? undefined : (): void => this.tabs.activate(tabId),
          'agent.ask',
        );
      }
    }
  });

  /**
   * Keeps the toast set in step with the pending asks that deserve one.
   */
  private readonly sync: ReturnType<typeof effect> = effect((): void => {
    const wanted: ReadonlyMap<string, AgentRequestEntry> = this.wantedEntries();
    for (const key of [...this.raised]) {
      if (!wanted.has(key)) {
        this.raised.delete(key);
        this.notifications.dismissByKey(`agent-ask:${key}`);
      }
    }
    for (const [key, entry] of wanted) {
      if (!this.raised.has(key)) {
        this.raised.add(key);
        this.raise(entry);
      }
    }
  });

  /**
   * Collects the pending asks that should be surfaced right now: the feature is enabled and the
   * ask's conversation is not already on screen.
   * @returns Returns the deserving entries, keyed by entry key.
   */
  private wantedEntries(): ReadonlyMap<string, AgentRequestEntry> {
    const wanted: Map<string, AgentRequestEntry> = new Map<string, AgentRequestEntry>();
    if (!this.settings.value('notifications.agentRequestToasts')()) {
      return wanted;
    }
    const active: Tab | undefined = this.tabs.activeTab();
    // Mission Control in front shows the asks of its own window's agents (#1587), not every window's.
    const missionControlWindow: string | undefined =
      active?.type === 'mission-control' ? this.tabs.windowOf(active.id) : undefined;
    for (const entry of this.requests.entries()) {
      if (
        missionControlWindow !== undefined &&
        (entry.tabId === null || this.tabs.windowOf(entry.tabId) === missionControlWindow)
      ) {
        continue;
      }
      if (entry.tabId === null || entry.tabId !== active?.id) {
        wanted.set(entry.key, entry);
      }
    }
    return wanted;
  }

  /**
   * Raises the toast for a pending ask.
   * @param entry The pending request entry.
   */
  private raise(entry: AgentRequestEntry): void {
    const tabId: string | null = entry.tabId;
    this.log.debug('AgentRequestToasts', `Raised agent-ask toast for '${entry.label}'`, entry.key);
    this.notifications.notify({
      severity: 'info',
      title: `Agent asks — ${entry.label}`,
      detail: this.heading(entry),
      sticky: true,
      route: 'toast-only',
      key: `agent-ask:${entry.key}`,
      actions:
        tabId === null ? [] : [{ label: 'Show', run: (): void => this.tabs.activate(tabId) }],
    });
  }

  /**
   * Renders the one-line description of what the agent is asking, mirroring the requests inbox.
   * @param entry The pending request entry.
   * @returns Returns the description.
   */
  private heading(entry: AgentRequestEntry): string {
    switch (entry.item.kind) {
      case 'permission':
        return `Allow ${entry.item.permissionName ?? 'a tool'}?`;
      case 'edit-decision':
        return `Apply an edit to ${entry.item.decisionName ?? 'a document'}?`;
      default:
        return entry.item.inputQuestion ?? 'The agent has a question.';
    }
  }
}
