import { ChangeDetectionStrategy, Component, input, InputSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { DirectoryListing } from '@shared/api/workspace-channels';
import { Workspaces } from '@shared/angular/services/workspaces/workspaces';
import { WorkspaceViewScope } from './workspace-view-scope';
import { DirectoryHost } from './directory-host';

/**
 * Stands in for the real directory view, recording what it is given.
 */
@Component({
  selector: 'app-directory-view',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubDirectoryView {
  public readonly tabId: InputSignal<string> = input<string>('');
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);
  public readonly listing: InputSignal<DirectoryListing | null> = input<DirectoryListing | null>(
    null,
  );
}

/**
 * Builds a folder's root listing.
 * @param path The folder.
 * @returns Returns the listing.
 */
function listingOf(path: string): DirectoryListing {
  return { path, name: path.split('/').pop() ?? path, entries: [] };
}

describe('DirectoryHost', () => {
  /**
   * Renders a host for a tab.
   * @param tabId The tab.
   * @returns Returns the view it shows.
   */
  function render(tabId: string): StubDirectoryView {
    const fixture: ComponentFixture<DirectoryHost> = TestBed.createComponent(DirectoryHost);
    fixture.componentRef.setInput('tabId', tabId);
    fixture.detectChanges();
    return fixture.debugElement.query(By.directive(StubDirectoryView))
      .componentInstance as StubDirectoryView;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [DirectoryHost] });
    TestBed.overrideComponent(DirectoryHost, {
      set: { imports: [StubDirectoryView, WorkspaceViewScope] },
    });
  });

  it('showsTheFolderItsTabOpened', () => {
    TestBed.inject(Workspaces).setInitial('tab-1', listingOf('/work/repo'));

    const view: StubDirectoryView = render('tab-1');

    expect(view.listing()?.path).toBe('/work/repo');
    expect(view.tabId()).toBe('tab-1');
  });

  it('showsABlankViewForATabWithNoFolder', () => {
    expect(render('tab-2').listing()).toBeNull();
  });
});
