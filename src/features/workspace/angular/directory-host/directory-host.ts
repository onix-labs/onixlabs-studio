import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  InputSignal,
  OnInit,
  WritableSignal,
} from '@angular/core';
import { DirectoryListing } from '@shared/api/workspace-channels';
import { Workspaces } from '@shared/angular/services/workspaces/workspaces';
import { DirectoryView } from '@features/workspace/angular/directory-view/directory-view';
import { provideTabScoped } from '@shared/angular/services/tab-scopes/tab-scopes';
import { DirectoryHostState, WORKSPACE_TAB_SCOPE } from './directory-host-state';
import { WorkspaceViewScope } from './workspace-view-scope';

/**
 * Hosts one directory tab: the {@link DirectoryView} of the folder or repository it opened, kept in the
 * tab's scope so a move to another window (#1587) carries on with it. A git worktree is a folder like
 * any other, opened in a tab of its own (#1677).
 */
@Component({
  selector: 'app-directory-host',
  imports: [DirectoryView, WorkspaceViewScope],
  templateUrl: './directory-host.html',
  styleUrl: './directory-host.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [...provideTabScoped(WORKSPACE_TAB_SCOPE)],
})
export class DirectoryHost implements OnInit {
  /**
   * Gets the owning tab's id.
   */
  public readonly tabId: InputSignal<string> = input.required<string>();

  /**
   * Gets a value indicating whether the host belongs to the active tab.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds the global registry that hands off the tab's initial folder.
   */
  private readonly workspaces: Workspaces = inject(Workspaces);

  /**
   * Holds what the tab has become, kept for as long as the tab is open.
   */
  private readonly state: DirectoryHostState = inject(DirectoryHostState);

  /**
   * Holds the view's root listing, or null for a blank tab.
   */
  protected readonly listing: WritableSignal<DirectoryListing | null> = this.state.listing;

  /**
   * Adopts the tab's stashed initial folder.
   */
  public ngOnInit(): void {
    // A host made again after its tab moved to another window carries on with what the tab became.
    if (this.state.started) {
      return;
    }
    this.state.started = true;
    this.listing.set(this.workspaces.takeInitial(this.tabId()) ?? null);
  }
}
