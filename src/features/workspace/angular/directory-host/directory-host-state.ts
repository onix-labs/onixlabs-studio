import { Provider, Service, signal, WritableSignal } from '@angular/core';
import { DirectoryListing } from '@shared/api/workspace-channels';
import { TabScopedProviders } from '@shared/angular/services/tab-scopes/tab-scopes';

/**
 * Holds what a directory tab has become, for as long as the tab is open: a
 * {@link import('./directory-host').DirectoryHost} is made again when its tab moves to another window
 * (#1587), and the new one carries on from here rather than opening the folder afresh.
 */
@Service({ autoProvided: false })
export class DirectoryHostState {
  /**
   * Holds whether a host has taken the tab's initial folder, so a host made after a move does not
   * take it again.
   */
  public started: boolean = false;

  /**
   * Holds the view's root listing, or null for a blank tab.
   */
  public readonly listing: WritableSignal<DirectoryListing | null> =
    signal<DirectoryListing | null>(null);
}

/**
 * The directory tab's scoped part: what the tab has become, kept in the tab's scope so a move to
 * another window carries on with it (#1587).
 */
export const WORKSPACE_TAB_SCOPE: TabScopedProviders = {
  tokens: [DirectoryHostState],
  providers: (): Provider[] => [DirectoryHostState],
};
