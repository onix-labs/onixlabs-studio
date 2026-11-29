import { effect, inject, Service } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';
import { Studio } from '@shared/angular/services/studio/studio';
import { MAIN_WINDOW_ID, Tabs } from '@shared/angular/services/tabs/tabs';

/**
 * Governs whether the main window is on screen at all.
 *
 * The IDE window exists to show tabs. With none open there is nothing to show — the welcome screen
 * stands in for the application, in its own window — so the main window hides rather than sitting
 * empty behind it. Opening anything brings it back. At a cold start this is what keeps an empty IDE
 * window from flashing before the welcome screen: the main window starts hidden and is only shown
 * from here.
 *
 * Instantiated by the shell, which is the one place that owns the window's presence.
 */
@Service()
export class ShellPresence {
  /**
   * Holds the window controls.
   */
  private readonly studio: Studio = inject(Studio);

  /**
   * Holds the tab registry whose emptiness decides the window's presence.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Initializes a new instance of the {@link ShellPresence} class, tracking the main window's
   * presence against the open tabs.
   */
  public constructor() {
    this.log.trace('ShellPresence', 'Tracking main window presence against open tabs');
    effect((): void => {
      // The first window's own tabs, not every tab: with other Studio windows open (#1587), a first
      // window left with none hides, and its renderer carries on running theirs.
      if (this.tabs.tabsIn(MAIN_WINDOW_ID)().length > 0) {
        this.studio.showWindow();
      } else {
        this.studio.hideWindow();
      }
    });
  }
}
