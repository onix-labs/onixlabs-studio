import { signal, WritableSignal } from '@angular/core';
import { EntryRename } from '@shared/angular/services/rename/entry-rename';
import { ExplorerFilter } from '@shared/angular/services/explorer-filter/explorer-filter';
import { ExplorerExclusions } from '@shared/angular/services/explorer-filter/explorer-exclusions';
import { Diagnostic, Diagnostics } from '@shared/angular/services/diagnostics/diagnostics';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DiffOpener } from '@shared/angular/services/diffs/diff-opener';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { FileOpener } from '@shared/angular/services/file-opener/file-opener';
import { Settings } from '@shared/angular/services/settings/settings';
import { Icon } from '@shared/angular/icons/icon';
import { FileIconSet } from '@shared/angular/services/file-icons/file-icon-set';
import { FILE_ICON_THEME } from '@shared/angular/services/file-icons/file-icons';
import {
  THEME_ICON,
  UniformFileIconSet,
} from '@shared/angular/services/file-icons/file-icons.testing';
import { MenuItem } from '@shared/angular/components/menu/menu';
import {
  Notifications,
  NotificationRequest,
} from '@shared/angular/services/notifications/notifications';
import { Shell } from '@shared/angular/services/shell/shell';
import { TreeRow } from '@shared/angular/components/tree-view/tree-view';
import {
  Workspace,
  WorkspaceTreeNode,
  WorkspaceTreeRow,
} from '@shared/angular/services/workspace/workspace';
import { DirectoryListing, FileOperationResult } from '@shared/api/workspace-channels';

import {
  ExplorerScmState,
  WorkspaceGit,
} from '@features/workspace/angular/workspace-git/workspace-git';
import { OPEN_IN_FILE_SYSTEM_LABEL } from '@shared/angular/services/shell/shell-labels';
import { LiveServerSession } from '@features/workspace/angular/live-server/live-server-session';
import { TreePanel } from './tree-panel';
import { OpenOptions } from '@shared/angular/services/tabs/tab';

/**
 * Stands in for this tab's live server: offered on HTML pages, recording what it was asked to open.
 */
class FakeLiveServer {
  public readonly opened: string[] = [];

  public opens(path: string): boolean {
    return path.endsWith('.html');
  }

  public open(path: string): Promise<void> {
    this.opened.push(path);
    return Promise.resolve();
  }
}

/**
 * Builds a filter that remembers nothing between specs: its storage is cleared first.
 * @param key The storage key's stem.
 * @returns Returns the filter.
 */
function freshFilter(key: string): ExplorerFilter {
  localStorage.removeItem(`${key}.filters`);
  localStorage.removeItem(`${key}.changesOnly`);
  return new ExplorerFilter(`${key}.filters`, `${key}.changesOnly`);
}
/**
 * Builds a workspace tree node of the given kind.
 * @param name The entry's base name.
 * @param path The entry's absolute path.
 * @param type Whether it is a file or a directory.
 * @returns Returns the node.
 */
function node(name: string, path: string, type: 'file' | 'directory'): WorkspaceTreeNode {
  return { name, path, type, expanded: false, loading: false, children: null };
}

/**
 * Wraps a node as the tree row a context menu would be opened on.
 * @param data The node the row stands for.
 * @returns Returns the tree row.
 */
function treeRow(data: WorkspaceTreeNode): TreeRow {
  return { id: data.path, depth: 0, expandable: data.type === 'directory', expanded: false, data };
}

/**
 * A fake workspace recording the mutations the panel asks for and returning a scripted result.
 */
class FakeWorkspace {
  public readonly root: WritableSignal<DirectoryListing | null> = signal<DirectoryListing | null>({
    path: '/ws',
    name: 'ws',
    entries: [],
  });
  public readonly rows: WritableSignal<readonly WorkspaceTreeRow[]> = signal<
    readonly WorkspaceTreeRow[]
  >([]);
  public readonly query: WritableSignal<string> = signal<string>('');
  public readonly selectedPath: WritableSignal<string | null> = signal<string | null>(null);
  public readonly created: { directory: string; name: string; type: string }[] = [];
  public readonly renamed: { path: string; name: string }[] = [];
  public readonly groupRenames: { path: string; name: string; nested: readonly string[] }[] = [];
  public readonly deleted: string[] = [];
  public readonly toggled: string[] = [];
  public result: FileOperationResult = { success: true, path: '/ws/added.ts', trashed: true };

  public hasWorkspace(): boolean {
    return true;
  }

  public select(path: string): void {
    this.selectedPath.set(path);
  }

  public clearSelection(): void {
    this.selectedPath.set(null);
  }

  public readonly followsActiveDocument: WritableSignal<boolean> = signal<boolean>(true);
  public readonly showsGitStatus: WritableSignal<boolean> = signal<boolean>(true);
  public readonly collapsesEmptyFolders: WritableSignal<boolean> = signal<boolean>(false);
  public readonly nestsFiles: WritableSignal<boolean> = signal<boolean>(false);
  public readonly nestToggles: string[] = [];
  public refreshes: number = 0;

  public toggleFollowActiveDocument(): void {
    this.followsActiveDocument.update((value: boolean): boolean => !value);
  }

  public toggleGitStatus(): void {
    this.showsGitStatus.update((value: boolean): boolean => !value);
  }

  public toggleCollapseEmptyFolders(): void {
    this.collapsesEmptyFolders.update((value: boolean): boolean => !value);
  }

  public toggleNestFiles(): void {
    this.nestsFiles.update((value: boolean): boolean => !value);
  }

  public toggleNested(path: string): void {
    this.nestToggles.push(path);
  }

  public expandSkip: (path: string) => boolean = (): boolean => false;

  public setExpandSkip(skip: (path: string) => boolean): void {
    this.expandSkip = skip;
  }

  public readonly filter: ExplorerFilter = freshFilter('test.files');

  public setChangesOnly(on: boolean): void {
    if (this.filter.selected().has('changes') !== on) {
      this.filter.toggle('changes');
    }
  }

  public refreshFromDisk(): Promise<void> {
    this.refreshes += 1;
    return Promise.resolve();
  }

  public setQuery(value: string): void {
    this.query.set(value);
  }

  public toggleDirectory(path: string): Promise<void> {
    this.toggled.push(path);
    this.rows.update((rows: readonly WorkspaceTreeRow[]): readonly WorkspaceTreeRow[] =>
      rows.map((row: WorkspaceTreeRow): WorkspaceTreeRow =>
        row.node.path === path ? { ...row, expanded: true } : row,
      ),
    );
    return Promise.resolve();
  }

  public createFile(directory: string, name: string): Promise<FileOperationResult> {
    this.created.push({ directory, name, type: 'file' });
    return Promise.resolve(this.result);
  }

  public createFolder(directory: string, name: string): Promise<FileOperationResult> {
    this.created.push({ directory, name, type: 'directory' });
    return Promise.resolve(this.result);
  }

  public rename(path: string, name: string): Promise<FileOperationResult> {
    this.renamed.push({ path, name });
    return Promise.resolve(this.result);
  }

  public delete(path: string): Promise<FileOperationResult> {
    this.deleted.push(path);
    return Promise.resolve(this.result);
  }
}

/**
 * A fake shell recording revealed paths.
 */
class FakeShell {
  public readonly revealed: string[] = [];

  public readonly opened: string[] = [];

  public revealPath(path: string): Promise<void> {
    this.revealed.push(path);
    return Promise.resolve();
  }

  public openPath(path: string): Promise<void> {
    this.opened.push(path);
    return Promise.resolve();
  }
}

/**
 * A fake opener recording opened paths.
 */
class FakeFileOpener {
  public readonly opened: string[] = [];
  public readonly previewed: string[] = [];

  public openPath(path: string, options?: OpenOptions): Promise<boolean> {
    (options?.preview === true ? this.previewed : this.opened).push(path);
    return Promise.resolve(true);
  }
}

/**
 * A fake notification service recording what the panel reported.
 */
class FakeNotifications {
  public readonly sent: NotificationRequest[] = [];

  public notify(request: NotificationRequest): void {
    this.sent.push(request);
  }
}

describe('TreePanel', () => {
  let component: TreePanel;
  let fixture: ComponentFixture<TreePanel>;
  let theme: WritableSignal<FileIconSet | undefined>;

  const panel: DockPanel = {
    id: 'files',
    title: 'File Explorer',
    icon: Icon.FILE_EXPLORER,
    role: 'tool',
    component: TreePanel,
  };

  beforeEach(async () => {
    theme = signal<FileIconSet | undefined>(undefined);
    await TestBed.configureTestingModule({
      imports: [TreePanel],
      providers: [ExplorerExclusions, { provide: FILE_ICON_THEME, useValue: theme }],
    }).compileComponents();

    fixture = TestBed.createComponent(TreePanel);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('panel', panel);
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('render_whenNoWorkspaceOpen_showsEmptyState', () => {
    fixture.detectChanges();
    const text: string = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Open Folder');
  });

  it('iconFor_whenTypeScriptFile_returnsTypeScriptIcon', () => {
    expect(component.iconFor(node('main.ts', '/ws/main.ts', 'file'))).toBe(Icon.FILE_TYPESCRIPT);
  });

  it('iconFor_whenExpandedDirectory_returnsOpenFolder', () => {
    expect(component.iconFor({ ...node('src', '/ws/src', 'directory'), expanded: true })).toBe(
      Icon.FOLDER_OPEN,
    );
  });

  it('iconFor_whenAThemeIsChosen_drawsAFileFromIt', () => {
    theme.set(new UniformFileIconSet());

    expect(component.iconFor(node('main.ts', '/ws/main.ts', 'file'))).toBe(THEME_ICON);
  });

  it('iconFor_whenAThemeIsChosen_drawsAFolderFromIt', () => {
    theme.set(new UniformFileIconSet());

    expect(component.iconFor(node('src', '/ws/src', 'directory'))).toBe(THEME_ICON);
  });
});

describe('TreePanel row context menu', () => {
  let component: TreePanel;
  let fixture: ComponentFixture<TreePanel>;
  let workspace: FakeWorkspace;
  let shell: FakeShell;
  let opener: FakeFileOpener;
  let notifications: FakeNotifications;
  let liveServer: FakeLiveServer;
  let rowTheme: WritableSignal<FileIconSet | undefined>;

  const panel: DockPanel = {
    id: 'files',
    title: 'File Explorer',
    icon: Icon.FILE_EXPLORER,
    role: 'tool',
    component: TreePanel,
  };

  beforeEach(async () => {
    localStorage.removeItem('workspace.files.showHidden');
    workspace = new FakeWorkspace();
    shell = new FakeShell();
    opener = new FakeFileOpener();
    notifications = new FakeNotifications();
    liveServer = new FakeLiveServer();
    rowTheme = signal<FileIconSet | undefined>(undefined);

    await TestBed.configureTestingModule({
      imports: [TreePanel],
      providers: [
        { provide: FILE_ICON_THEME, useValue: rowTheme },
        { provide: Workspace, useValue: workspace },
        { provide: LiveServerSession, useValue: liveServer },
        {
          provide: EntryRename,
          useValue: {
            rename: (path: string, name: string): Promise<FileOperationResult> =>
              workspace.rename(path, name),
            renameGroup: (
              path: string,
              name: string,
              nested: readonly string[],
            ): Promise<FileOperationResult> => {
              workspace.groupRenames.push({ path, name, nested });
              return Promise.resolve(workspace.result);
            },
          },
        },
        { provide: Shell, useValue: shell },
        { provide: FileOpener, useValue: opener },
        { provide: Notifications, useValue: notifications },
        ExplorerExclusions,
      ],
    }).compileComponents();

    // Off, so a click's own behaviour is what these cases see; the preview has cases of its own.
    TestBed.inject(Settings).set('workspaces.showFilePreview', false);
    fixture = TestBed.createComponent(TreePanel);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('panel', panel);
    await fixture.whenStable();
  });

  /**
   * Gets the ids of the items the menu offers for a row, dropping the separators.
   * @param data The node the row stands for.
   * @returns Returns the item ids.
   */
  function itemIds(data: WorkspaceTreeNode): readonly string[] {
    return component
      .contextMenuFor(treeRow(data))
      .filter((item: MenuItem): boolean => item.separator !== true)
      .map((item: MenuItem): string => item.id);
  }

  describe('a file with others nested beneath it', () => {
    afterEach((): void => {
      localStorage.removeItem('settings');
    });

    /**
     * Shows a file with two others nested beneath it, as the workspace would.
     */
    async function showParent(): Promise<void> {
      workspace.rows.set([
        {
          node: node('Enumeration.cs', '/ws/Enumeration.cs', 'file'),
          depth: 0,
          expanded: false,
          nested: [
            node('Enumeration.Comparable.cs', '/ws/Enumeration.Comparable.cs', 'file'),
            node('Enumeration.From.cs', '/ws/Enumeration.From.cs', 'file'),
          ],
        },
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
    }

    /**
     * Gets the parent's rendered row.
     * @returns Returns the row element.
     */
    function parentRow(): HTMLElement {
      const row: HTMLElement | null = (fixture.nativeElement as HTMLElement).querySelector(
        '.tree-row',
      );
      if (row === null) {
        throw new Error('The parent row was not rendered.');
      }
      return row;
    }

    it('expands_andAClickTogglesIt_whileADoubleClickOpensIt', async () => {
      await showParent();

      expect(parentRow().querySelector('.tree-chevron')).not.toBeNull();
      parentRow().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      parentRow().dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      parentRow().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

      expect(workspace.nestToggles).toEqual(['/ws/Enumeration.cs']);
      expect(opener.opened).toEqual(['/ws/Enumeration.cs']);
    });

    it('withSingleClickOpening_opensOnAClick_andTogglesFromItsChevron', async () => {
      TestBed.inject(Settings).set('workspaces.openFilesWith', 'single');
      await showParent();

      parentRow().querySelector<HTMLElement>('.tree-name')?.click();
      parentRow().querySelector<HTMLElement>('.tree-chevron')?.click();

      expect(opener.opened).toEqual(['/ws/Enumeration.cs']);
      expect(workspace.nestToggles).toEqual(['/ws/Enumeration.cs']);
    });

    it('rename_takesTheNestedFilesAlong', async () => {
      await showParent();
      component.onContextAction({
        itemId: 'rename',
        row: treeRow(node('Enumeration.cs', '/ws/Enumeration.cs', 'file')),
      });

      await component.onEditCommit({
        row: treeRow(node('Enumeration.cs', '/ws/Enumeration.cs', 'file')),
        value: 'Ordinal.cs',
      });

      expect(workspace.groupRenames).toEqual([
        {
          path: '/ws/Enumeration.cs',
          name: 'Ordinal.cs',
          nested: ['/ws/Enumeration.Comparable.cs', '/ws/Enumeration.From.cs'],
        },
      ]);
      expect(workspace.renamed).toEqual([]);
    });

    it('delete_asksWhetherTheNestedFilesGoToo_andDeletesThemWhenTheyDo', async () => {
      TestBed.inject(Settings).set('workspaces.confirmBeforeDeleting', false);
      await showParent();
      const parent: WorkspaceTreeNode = node('Enumeration.cs', '/ws/Enumeration.cs', 'file');

      component.onContextAction({ itemId: 'delete', row: treeRow(parent) });
      expect(workspace.deleted).toEqual([]);
      expect(component.deleteTargets()).toEqual([parent]);

      await component.confirmDelete(true);

      expect(workspace.deleted).toEqual([
        '/ws/Enumeration.cs',
        '/ws/Enumeration.Comparable.cs',
        '/ws/Enumeration.From.cs',
      ]);
    });

    it('delete_only_keepsTheNestedFiles', async () => {
      await showParent();

      component.onContextAction({
        itemId: 'delete',
        row: treeRow(node('Enumeration.cs', '/ws/Enumeration.cs', 'file')),
      });
      await component.confirmDelete(false);

      expect(workspace.deleted).toEqual(['/ws/Enumeration.cs']);
    });

    it('readsAsContainingAChange_whenOnlyANestedFileChanged', async () => {
      vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockImplementation(
        (path: string): ExplorerScmState | null =>
          path === '/ws/Enumeration.Comparable.cs' ? 'modified' : null,
      );
      await showParent();

      expect(parentRow().className).toContain('tree-row--tone-info');
    });
  });

  describe('status strip', () => {
    /**
     * Gets the strip's items' text.
     * @returns Returns the texts.
     */
    function status(): string[] {
      fixture.detectChanges();
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          'app-panel-status .panel-status__item',
        ),
      ).map((item: HTMLElement): string => (item.textContent ?? '').trim());
    }

    it('saysWhereTheSelectionIs_andWhatItIs', () => {
      const main: WorkspaceTreeNode = node('main.ts', '/ws/src/app/main.ts', 'file');
      workspace.rows.set([{ node: main, depth: 2, expanded: false }]);

      expect(status()).toEqual(['ws']);

      component.onRowSelect({ row: treeRow(main), mode: 'replace' });
      expect(status()).toEqual(['ws/src/app', 'main.ts']);
    });

    it('countsSeveralSelectedRows', () => {
      const a: WorkspaceTreeNode = node('a.ts', '/ws/a.ts', 'file');
      const b: WorkspaceTreeNode = node('b.ts', '/ws/b.ts', 'file');
      workspace.rows.set([
        { node: a, depth: 0, expanded: false },
        { node: b, depth: 0, expanded: false },
      ]);
      component.onRowSelect({ row: treeRow(a), mode: 'replace' });
      component.onRowSelect({ row: treeRow(b), mode: 'toggle' });

      expect(status()).toEqual(['ws', '2 selections']);
    });

    /**
     * Gets the class list of the icon beside the selected item.
     * @returns Returns the classes, or undefined when nothing is selected.
     */
    function selectionIcon(): string | undefined {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
        'app-panel-status .panel-status__item--push i',
      )?.className;
    }

    it('theSelectedFile_wearsItsFileIcon_andRedrawsWhenTheThemeChanges', () => {
      const main: WorkspaceTreeNode = node('main.ts', '/ws/main.ts', 'file');
      workspace.rows.set([{ node: main, depth: 0, expanded: false }]);
      component.onRowSelect({ row: treeRow(main), mode: 'replace' });
      const before: string | undefined = selectionIcon();

      rowTheme.set(new UniformFileIconSet());

      expect([before, selectionIcon()]).toEqual([
        Icon.FILE_TYPESCRIPT.classList,
        THEME_ICON.classList,
      ]);
    });

    it('theSelectedFolder_wearsAClosedFolder_andRedrawsWhenTheThemeChanges', () => {
      const src: WorkspaceTreeNode = node('src', '/ws/src', 'directory');
      workspace.rows.set([{ node: src, depth: 0, expanded: true }]);
      component.onRowSelect({ row: treeRow(src), mode: 'replace' });
      const before: string | undefined = selectionIcon();

      rowTheme.set(new UniformFileIconSet());

      expect([before, selectionIcon()]).toEqual([Icon.DIRECTORY.classList, THEME_ICON.classList]);
    });
  });

  describe('Show Changed Files Only (#1053)', () => {
    const app: WorkspaceTreeNode = node('app', '/ws/src/app', 'directory');
    const changed: WorkspaceTreeNode = node('main.ts', '/ws/src/app/main.ts', 'file');
    const same: WorkspaceTreeNode = node('same.ts', '/ws/src/app/same.ts', 'file');
    const src: WorkspaceTreeNode = node('src', '/ws/src', 'directory');
    const docs: WorkspaceTreeNode = node('docs', '/ws/docs', 'directory');
    let git: WorkspaceGit;

    beforeEach(() => {
      git = TestBed.inject(WorkspaceGit);
      vi.spyOn(git, 'isRepository').mockReturnValue(true);
      vi.spyOn(git, 'statusRead').mockReturnValue(true);
      vi.spyOn(git, 'hasChanges').mockReturnValue(true);
      vi.spyOn(git, 'stateFor').mockImplementation((path: string): ExplorerScmState | null =>
        path === '/ws/src/app/main.ts'
          ? 'modified'
          : path === '/ws/src' || path === '/ws/src/app'
            ? 'contains'
            : null,
      );
      workspace.rows.set([
        { node: docs, depth: 0, expanded: false },
        { node: src, depth: 0, expanded: false },
      ]);
    });

    /**
     * Gets the rendered rows' ids.
     * @returns Returns the ids.
     */
    function shown(): string[] {
      fixture.detectChanges();
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.tree-row'),
      ).map((row: HTMLElement): string => row.dataset['treeId'] ?? '');
    }

    it('opensTheFoldersLeadingToChanges_andHidesTheRest', async () => {
      workspace.setChangesOnly(true);
      fixture.detectChanges();
      await fixture.whenStable();
      // The fake opens src; its entries arrive, and the effect opens app in turn.
      expect(workspace.toggled).toEqual(['/ws/src']);
      workspace.rows.set([
        { node: docs, depth: 0, expanded: false },
        { node: src, depth: 0, expanded: true },
        { node: app, depth: 1, expanded: false },
      ]);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(workspace.toggled).toEqual(['/ws/src', '/ws/src/app']);
      workspace.rows.set([
        { node: docs, depth: 0, expanded: false },
        { node: src, depth: 0, expanded: true },
        { node: app, depth: 1, expanded: true },
        { node: changed, depth: 2, expanded: false },
        { node: same, depth: 2, expanded: false },
      ]);

      expect(shown()).toEqual(['/ws/src', '/ws/src/app', '/ws/src/app/main.ts']);

      // Off again: the folders it opened close, and everything shows.
      workspace.setChangesOnly(false);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(workspace.toggled).toEqual(['/ws/src', '/ws/src/app', '/ws/src', '/ws/src/app']);
    });

    it('whenNothingIsChanged_theFilterTurnsItselfOff_andTheTreeShowsEverything', () => {
      // After a commit, say: rather than an empty tree, the whole tree again.
      vi.spyOn(git, 'hasChanges').mockReturnValue(false);
      workspace.setChangesOnly(true);
      fixture.detectChanges();
      TestBed.tick();

      expect(workspace.filter.selected().has('changes')).toBe(false);
      expect(shown()).toEqual(['/ws/docs', '/ws/src']);
    });

    it('beforeTheStatusIsRead_theFilterStaysOn', () => {
      // A repository just opened has no status yet; it is not taken for a clean one.
      vi.spyOn(git, 'statusRead').mockReturnValue(false);
      vi.spyOn(git, 'hasChanges').mockReturnValue(false);
      workspace.setChangesOnly(true);
      fixture.detectChanges();
      TestBed.tick();

      expect(workspace.filter.selected().has('changes')).toBe(true);
    });

    /**
     * Reads the tool strip's funnel and the rows of its menu.
     * @returns Returns whether the funnel is pressed, and each row's label, tick and inertness.
     */
    function funnel(): {
      pressed: string | null | undefined;
      rows: { label: string; checked: boolean | undefined; disabled: boolean }[];
    } {
      fixture.detectChanges();
      const button: HTMLButtonElement | null = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLButtonElement>('app-explorer-toolbar button[aria-label="Filter"]');
      const toolbar: { filterItems: () => readonly MenuItem[] } = fixture.debugElement.query(
        (element: { name: string }): boolean => element.name === 'app-explorer-toolbar',
      ).componentInstance as { filterItems: () => readonly MenuItem[] };
      return {
        pressed: button?.getAttribute('aria-pressed'),
        rows: toolbar.filterItems().map((item: MenuItem) => ({
          label: item.label,
          checked: item.checked,
          disabled: item.disabled === true,
        })),
      };
    }

    it('theFilter_isAFunnel_whoseMenuTicksWhatTheTreeShows_pressedWhileAnythingIsTicked', () => {
      // The spied repository check is not reactive: the strip reads it again only once a real signal
      // it depends on changes.
      workspace.filter.toggle('error');
      workspace.filter.toggle('error');
      expect(funnel()).toEqual({
        pressed: 'false',
        rows: [
          { label: 'Show Differences', checked: false, disabled: false },
          { label: 'Show Errors', checked: false, disabled: false },
          { label: 'Show Warnings', checked: false, disabled: false },
          { label: 'Show Info', checked: false, disabled: false },
          { label: 'Show Hints', checked: false, disabled: false },
        ],
      });

      workspace.filter.toggle('error');

      expect(funnel().pressed).toBe('true');
      expect(funnel().rows[1]?.checked).toBe(true);
      const options: readonly MenuItem[] =
        (component as unknown as { moreItems: () => readonly MenuItem[] })
          .moreItems()
          .find((item: MenuItem): boolean => item.id === 'options')?.children ?? [];
      expect(options.map((item: MenuItem): string => item.id)).not.toContain('changes-only');
    });

    it('showDifferences_isInertWithNothingChanged_andNotOfferedOutsideARepository', () => {
      vi.spyOn(git, 'hasChanges').mockReturnValue(false);
      vi.spyOn(git, 'statusRead').mockReturnValue(false);
      workspace.filter.toggle('warning');
      expect(funnel().rows[0]).toEqual({
        label: 'Show Differences (no changes)',
        checked: false,
        disabled: true,
      });

      // Outside a repository it is not offered at all.
      vi.spyOn(git, 'isRepository').mockReturnValue(false);
      workspace.filter.toggle('warning');
      expect(funnel().rows.map((row: { label: string }): string => row.label)).toEqual([
        'Show Errors',
        'Show Warnings',
        'Show Info',
        'Show Hints',
      ]);
    });

    it('errors_squiggleTheFileAndEveryFolderAboveIt_andShowErrorsNarrowsTheTreeToThem', async () => {
      TestBed.inject(Diagnostics).register({
        id: 'test',
        connect: (onChange: (diagnostics: readonly Diagnostic[]) => void): (() => void) => {
          onChange([
            {
              file: 'main.ts',
              message: 'broken',
              severity: 'error',
              line: 1,
              column: 1,
              source: 'ts',
              documentId: null,
              path: '/ws/src/app/main.ts',
              scope: 'workspace',
            },
          ]);
          return (): void => undefined;
        },
      });
      vi.spyOn(git, 'stateFor').mockReturnValue(null);
      workspace.rows.set([
        { node: docs, depth: 0, expanded: false },
        { node: src, depth: 0, expanded: true },
        { node: app, depth: 1, expanded: true },
        { node: changed, depth: 2, expanded: false },
        { node: same, depth: 2, expanded: false },
      ]);
      const squiggled: () => string[] = (): string[] => {
        fixture.detectChanges();
        return Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
            '.tree-row.tree-row--squiggle',
          ),
        ).map((row: HTMLElement): string => row.dataset['treeId'] ?? '');
      };

      expect(squiggled()).toEqual(['/ws/src', '/ws/src/app', '/ws/src/app/main.ts']);

      workspace.filter.toggle('error');
      await fixture.whenStable();

      expect(shown()).toEqual(['/ws/src', '/ws/src/app', '/ws/src/app/main.ts']);
    });

    it('aFilterThatMatchesNothing_saysSo', () => {
      workspace.filter.toggle('hint');
      fixture.detectChanges();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector('.tree-empty')?.textContent,
      ).toContain('No files match the filter.');
    });
  });

  describe('with several rows selected (#1048)', () => {
    const a: WorkspaceTreeNode = node('a.ts', '/ws/a.ts', 'file');
    const b: WorkspaceTreeNode = node('b.ts', '/ws/b.ts', 'file');
    const src: WorkspaceTreeNode = node('src', '/ws/src', 'directory');

    beforeEach(() => {
      workspace.rows.set([
        { node: a, depth: 0, expanded: false },
        { node: b, depth: 0, expanded: false },
        { node: src, depth: 0, expanded: false },
      ]);
      component.onRowSelect({ row: treeRow(a), mode: 'replace' });
      component.onRowSelect({ row: treeRow(b), mode: 'toggle' });
    });

    it('contextMenuFor_aSelectedRow_offersWhatActsOnThemAll', () => {
      expect(itemIds(a)).toEqual(['open', 'copy-path', 'copy-relative-path', 'exclude', 'delete']);
      // A row outside the selection gets its own menu.
      expect(itemIds(src)).toContain('rename');
    });

    it('contextMenuFor_aSelectionHoldingAFolder_offersNoOpen', () => {
      component.onRowSelect({ row: treeRow(src), mode: 'toggle' });

      expect(itemIds(src)).toEqual(['copy-path', 'copy-relative-path', 'exclude', 'delete']);
    });

    it('copyPaths_copiesOnePathPerLine', () => {
      const write: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: write },
        configurable: true,
      });

      component.onContextAction({ itemId: 'copy-path', row: treeRow(b) });

      expect(write).toHaveBeenCalledWith('/ws/a.ts\n/ws/b.ts');
    });

    it('delete_confirmsOnce_andDeletesThemAll', async () => {
      component.onContextAction({ itemId: 'delete', row: treeRow(a) });
      expect(component.deleteTargets()?.map((target) => target.path)).toEqual([
        '/ws/a.ts',
        '/ws/b.ts',
      ]);

      await component.confirmDelete();

      expect(workspace.deleted).toEqual(['/ws/a.ts', '/ws/b.ts']);
    });

    it('open_opensEveryFile', () => {
      component.onContextAction({ itemId: 'open', row: treeRow(a) });

      expect(opener.opened).toEqual(['/ws/a.ts', '/ws/b.ts']);
    });
  });

  it('contextMenuFor_aFile_offersOpenTheCopiesRevealAndTheWrites', () => {
    expect(itemIds(node('main.ts', '/ws/main.ts', 'file'))).toEqual([
      'open',
      'new-file',
      'new-folder',
      'copy-path',
      'copy-relative-path',
      'reveal',
      'exclude',
      'rename',
      'delete',
    ]);
  });

  it('contextMenuFor_aFile_namesTheChordsOfOpenRenameAndDelete', () => {
    // The chords the tree runs a row's commands by, and shows beside them. Outside Electron the
    // platform is `browser`, where Delete is the Delete key.
    const chords: Record<string, string | undefined> = Object.fromEntries(
      component
        .contextMenuFor(treeRow(node('main.ts', '/ws/main.ts', 'file')))
        .filter((item: MenuItem): boolean => item.chord !== undefined)
        .map((item: MenuItem): [string, string | undefined] => [item.id, item.chord]),
    );

    expect(chords).toEqual({ open: 'Enter', rename: 'F2', delete: 'Delete' });
  });

  it('contextMenuFor_anHtmlPage_offersOpenWithLiveServer_andRunsIt (#1062)', () => {
    const page: WorkspaceTreeNode = node('index.html', '/ws/index.html', 'file');

    expect(itemIds(page).slice(0, 2)).toEqual(['open', 'open-with-live-server']);
    component.onContextAction({ itemId: 'open-with-live-server', row: treeRow(page) });

    expect(liveServer.opened).toEqual(['/ws/index.html']);
  });

  it('contextMenuFor_aDirectory_offersTheNewCommandsInPlaceOfOpen', () => {
    // Clicking a directory row toggles it, so an Open item would either duplicate the row click or
    // mean something the tree does not do.
    const ids: readonly string[] = itemIds(node('src', '/ws/src', 'directory'));
    expect(ids).not.toContain('open');
    expect(ids).toContain('new-file');
    expect(ids).toContain('new-folder');
  });

  it('contextMenuFor_everyRow_separatesTheCopiesFromTheWrites', () => {
    // A separator is a rule in its own right, never a flag on a labelled row, so it carries no label.
    const separators: readonly MenuItem[] = component
      .contextMenuFor(treeRow(node('main.ts', '/ws/main.ts', 'file')))
      .filter((item: MenuItem): boolean => item.separator === true);

    expect(separators).toHaveLength(3);
    expect(separators.every((item: MenuItem): boolean => item.label === '')).toBe(true);
  });

  describe('excluded, hidden and ignored entries (#1252)', () => {
    const src: WorkspaceTreeNode = node('src', '/ws/src', 'directory');
    const main: WorkspaceTreeNode = node('main.ts', '/ws/src/main.ts', 'file');
    const dotfile: WorkspaceTreeNode = node('.env', '/ws/.env', 'file');
    const readme: WorkspaceTreeNode = node('README.md', '/ws/README.md', 'file');

    beforeEach(() => {
      workspace.rows.set([
        { node: src, depth: 0, expanded: true },
        { node: main, depth: 1, expanded: false },
        { node: dotfile, depth: 0, expanded: false },
        { node: readme, depth: 0, expanded: false },
      ]);
    });

    /**
     * Gets the paths of the rows the tree shows.
     * @returns Returns the paths.
     */
    function shown(): readonly string[] {
      return (component as unknown as { rows: () => readonly TreeRow[] })
        .rows()
        .map((row: TreeRow): string => row.id);
    }

    /**
     * Chooses an item from the toolbar's "…" menu.
     * @param itemId The item.
     */
    function choose(itemId: string): void {
      (component as unknown as { onMoreAction: (id: string) => void }).onMoreAction(itemId);
    }

    it('exclude_greysTheEntryWhileHiddenThingsShow_andOffersIncludeInstead', async () => {
      component.onContextAction({ itemId: 'exclude', row: treeRow(src) });
      await fixture.whenStable();

      const row: TreeRow | undefined = (component as unknown as { rows: () => readonly TreeRow[] })
        .rows()
        .find((candidate: TreeRow): boolean => candidate.id === '/ws/src');
      expect(row?.tone).toBe('muted');
      expect(row?.hint).toBe('Excluded from the explorers, Expand All and Find');
      expect(itemIds(src)).toContain('include');
      expect(itemIds(src)).not.toContain('exclude');
      // Inside an excluded folder there is nothing to include on its own.
      expect(itemIds(main)).not.toContain('include');
      expect(itemIds(main)).not.toContain('exclude');
    });

    it('include_bringsTheEntryBack', async () => {
      component.onContextAction({ itemId: 'exclude', row: treeRow(src) });
      component.onContextAction({ itemId: 'include', row: treeRow(src) });
      await fixture.whenStable();

      expect(itemIds(src)).toContain('exclude');
      expect(
        (component as unknown as { rows: () => readonly TreeRow[] }).rows()[0].tone,
      ).toBeUndefined();
    });

    it('showHiddenFilesOff_leavesOutDotfilesAndExcludedEntriesAndWhatIsInThem', async () => {
      component.onContextAction({ itemId: 'exclude', row: treeRow(src) });
      await fixture.whenStable();
      expect(shown()).toEqual(['/ws/src', '/ws/src/main.ts', '/ws/.env', '/ws/README.md']);

      choose('show-hidden');

      expect(shown()).toEqual(['/ws/README.md']);
    });

    it('expandAll_skipsExcludedFolders_andHiddenOnesWhileHidden', async () => {
      component.onContextAction({ itemId: 'exclude', row: treeRow(src) });
      await fixture.whenStable();

      expect(workspace.expandSkip('/ws/src')).toBe(true);
      expect(workspace.expandSkip('/ws/.github')).toBe(false);
      choose('show-hidden');
      expect(workspace.expandSkip('/ws/.github')).toBe(true);
      expect(workspace.expandSkip('/ws/docs')).toBe(false);
    });

    it('ignoredFilesHide_leavesOutWhatVersionControlIgnores', () => {
      vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockImplementation(
        (path: string): ExplorerScmState | null => (path === '/ws/.env' ? 'ignored' : null),
      );
      expect(shown()).toContain('/ws/.env');

      TestBed.inject(Settings).set('workspaces.ignoredFiles', 'hidden');

      expect(shown()).toEqual(['/ws/src', '/ws/src/main.ts', '/ws/README.md']);
      TestBed.inject(Settings).set('workspaces.ignoredFiles', 'greyed');
    });
  });

  it('contextMenuFor_delete_isNotColoured', () => {
    const remove: MenuItem | undefined = component
      .contextMenuFor(treeRow(node('main.ts', '/ws/main.ts', 'file')))
      .find((item: MenuItem): boolean => item.id === 'delete');

    // Context-menu items are never coloured; the confirmation is what guards a delete.
    expect(remove?.tone).toBeUndefined();
  });

  it('onContextAction_open_selectsTheRowAndOpensIt', () => {
    component.onContextAction({ itemId: 'open', row: treeRow(node('a.ts', '/ws/a.ts', 'file')) });

    expect(workspace.selectedPath()).toBe('/ws/a.ts');
    expect(opener.opened).toEqual(['/ws/a.ts']);
  });

  it('onContextAction_reveal_revealsThatPath', () => {
    component.onContextAction({ itemId: 'reveal', row: treeRow(node('a.ts', '/ws/a.ts', 'file')) });

    expect(shell.revealed).toEqual(['/ws/a.ts']);
  });

  /**
   * Gets the tree's rows as the tree view receives them, placeholder included.
   * @returns Returns the rows' ids at their depths.
   */
  function renderedRows(): readonly string[] {
    return (component as unknown as { rows: () => readonly TreeRow[] })
      .rows()
      .map(
        (row: TreeRow): string => `${row.depth}:${row.id.startsWith('\u0000') ? '<new>' : row.id}`,
      );
  }

  /**
   * Commits the row being edited with a name, as the tree reports it.
   * @param value The trimmed name.
   * @returns Returns a promise that resolves once the operation has been attempted.
   */
  function commit(value: string): Promise<void> {
    const rowId: string = component.editing()!.rowId;
    return component.onEditCommit({
      row: { ...treeRow(node('', rowId, 'file')), id: rowId },
      value,
    });
  }

  it('rows_colourEachPathByHowVersionControlSeesIt', async () => {
    // #860: colour instead of an A/M letter — untracked red, the folders above it info.
    vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockImplementation(
      (path: string): ExplorerScmState | null =>
        path === '/ws/src/new.ts' ? 'untracked' : path === '/ws/src' ? 'contains' : null,
    );
    workspace.rows.set([
      { node: node('src', '/ws/src', 'directory'), depth: 0, expanded: true },
      { node: node('new.ts', '/ws/src/new.ts', 'file'), depth: 1, expanded: false },
      { node: node('README.md', '/ws/README.md', 'file'), depth: 0, expanded: false },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    const rows: Element[] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.tree-row'),
    );
    expect(rows[0].classList.contains('tree-row--tone-info')).toBe(true);
    expect(rows[1].classList.contains('tree-row--tone-danger')).toBe(true);
    expect(rows[1].getAttribute('title')).toBe('Untracked — not under version control');
    expect(rows[2].className).not.toContain('tree-row--tone-');
    expect((fixture.nativeElement as HTMLElement).textContent).not.toMatch(/\b[AM]\b/);
  });

  it('click_onTheTreesEmptySpace_clearsTheSelection', async () => {
    workspace.rows.set([
      { node: node('README.md', '/ws/README.md', 'file'), depth: 0, expanded: false },
    ]);
    workspace.select('/ws/README.md');
    fixture.detectChanges();
    await fixture.whenStable();

    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.tree-list')?.click();

    expect(workspace.selectedPath()).toBeNull();
  });

  describe('the toolbar … menu', () => {
    /**
     * Gets the menu's items, as the toolbar receives them.
     * @returns Returns the items.
     */
    function moreItems(): readonly MenuItem[] {
      return (component as unknown as { moreItems: () => readonly MenuItem[] }).moreItems();
    }

    /**
     * Chooses an item from the menu.
     * @param itemId The item.
     */
    function choose(itemId: string): void {
      (component as unknown as { onMoreAction: (id: string) => void }).onMoreAction(itemId);
    }

    it('offersTheTreeAndRootCommands_underTheOptions', () => {
      expect(moreItems().map((item: MenuItem): string => item.id)).toEqual([
        'options',
        'tree-more.sep-create',
        'new-file',
        'new-folder',
        'tree-more.sep-root',
        'open-root',
        'copy-workspace-path',
        'refresh',
      ]);
      expect(moreItems()[0].children?.map((item: MenuItem): string => item.id)).toEqual([
        'follow-active',
        'git-status',
        'collapse-empty-folders',
        'nest-files',
        'show-hidden',
      ]);
    });

    it('newFile_opensAPlaceholderFirstAtTheWorkspaceRoot', async () => {
      // The root has no row of its own, so this is the only way to create directly inside it.
      workspace.rows.set([
        { node: node('src', '/ws/src', 'directory'), depth: 0, expanded: false },
        { node: node('README.md', '/ws/README.md', 'file'), depth: 0, expanded: false },
      ]);

      choose('new-file');
      await fixture.whenStable();

      expect(component.editing()).toMatchObject({ kind: 'new-file', target: '/ws' });
      expect(renderedRows()).toEqual(['0:<new>', '0:/ws/src', '0:/ws/README.md']);
    });

    it('newFolder_createsAtTheWorkspaceRoot', async () => {
      choose('new-folder');
      await fixture.whenStable();

      expect(component.editing()).toMatchObject({ kind: 'new-folder', target: '/ws' });
    });

    it('theOptions_toggleFollowingAndGitStatus_andShowWhichAreOn', () => {
      choose('follow-active');
      choose('git-status');
      choose('collapse-empty-folders');
      choose('nest-files');

      expect(workspace.followsActiveDocument()).toBe(false);
      expect(workspace.showsGitStatus()).toBe(false);
      expect(workspace.collapsesEmptyFolders()).toBe(true);
      expect(workspace.nestsFiles()).toBe(true);
      expect(
        moreItems()[0].children?.map((item: MenuItem): boolean | undefined => item.checked),
      ).toEqual([false, false, true, true, true]);
    });

    it('showGitStatus_off_dropsTheRowColours', async () => {
      vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockReturnValue('modified');
      workspace.rows.set([{ node: node('a.ts', '/ws/a.ts', 'file'), depth: 0, expanded: false }]);
      choose('git-status');
      fixture.detectChanges();
      await fixture.whenStable();

      const row: Element | null = (fixture.nativeElement as HTMLElement).querySelector('.tree-row');
      expect(row?.className).not.toContain('tree-row--tone-');
    });

    it('refresh_reReadsTheTreeAndTheGitStatus', () => {
      const status: ReturnType<typeof vi.spyOn> = vi
        .spyOn(TestBed.inject(WorkspaceGit), 'refresh')
        .mockResolvedValue();

      choose('refresh');

      expect(workspace.refreshes).toBe(1);
      expect(status).toHaveBeenCalled();
    });

    it('openInFileSystem_opensTheRootsOwnContents_ratherThanRevealingIt', () => {
      // Revealing would show the root selected inside whatever folder happens to contain it.
      const open: MenuItem | undefined = moreItems().find(
        (item: MenuItem): boolean => item.id === 'open-root',
      );
      expect(open?.label).toBe(OPEN_IN_FILE_SYSTEM_LABEL);

      choose('open-root');

      expect(shell.opened).toEqual(['/ws']);
      expect(shell.revealed).toEqual([]);
    });

    it('copyWorkspacePath_copiesTheRoot', () => {
      const write: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: write },
        configurable: true,
      });

      choose('copy-workspace-path');

      expect(write).toHaveBeenCalledWith('/ws');
    });
  });

  it('onRowClick_aFile_selectsItWithoutOpening_andOnRowOpenOpensIt', () => {
    // #1047: clicking around the tree to look opens nothing; a double click or Enter does.
    const file: WorkspaceTreeNode = node('main.ts', '/ws/main.ts', 'file');

    // A plain click arrives as a select gesture and a click; neither opens.
    component.onRowSelect({ row: treeRow(file), mode: 'replace' });
    component.onRowClick(treeRow(file));
    expect(workspace.selectedPath()).toBe('/ws/main.ts');
    expect(opener.opened).toEqual([]);

    component.onRowOpen(treeRow(file));
    expect(opener.opened).toEqual(['/ws/main.ts']);
  });

  it('onRowOpen_aDirectory_opensNothing', () => {
    component.onRowOpen(treeRow(node('src', '/ws/src', 'directory')));

    expect(opener.opened).toEqual([]);
    expect(workspace.toggled).toEqual([]);
  });

  it('rows_anExpandedFolder_isNotBold', async () => {
    // Opening a folder is navigation, not emphasis: the weight is kept for a conflicted file.
    workspace.rows.set([{ node: node('src', '/ws/src', 'directory'), depth: 0, expanded: true }]);
    fixture.detectChanges();
    await fixture.whenStable();

    const name: Element | null = (fixture.nativeElement as HTMLElement).querySelector('.tree-name');
    expect(name?.classList.contains('bold')).toBe(false);
  });

  it('contextMenuFor_offersAddToVersionControl_onlyOnAnUntrackedPath', () => {
    // #860: nothing is added unasked — the command is the only way a new path becomes tracked.
    const git: WorkspaceGit = TestBed.inject(WorkspaceGit);
    vi.spyOn(git, 'canAddToVersionControl').mockImplementation(
      (path: string): boolean => path === '/ws/new.ts',
    );
    const add: ReturnType<typeof vi.spyOn> = vi
      .spyOn(git, 'addToVersionControl')
      .mockResolvedValue({ success: true });

    expect(itemIds(node('new.ts', '/ws/new.ts', 'file'))).toContain('add-to-version-control');
    expect(itemIds(node('old.ts', '/ws/old.ts', 'file'))).not.toContain('add-to-version-control');

    component.onContextAction({
      itemId: 'add-to-version-control',
      row: treeRow(node('new.ts', '/ws/new.ts', 'file')),
    });
    expect(add).toHaveBeenCalledWith(['/ws/new.ts']);
  });

  it('contextMenuFor_offersShowDiff_onlyOnAModifiedFile_andOpensItsDiff', () => {
    const git: WorkspaceGit = TestBed.inject(WorkspaceGit);
    vi.spyOn(git, 'canShowDiff').mockImplementation(
      (path: string): boolean => path === '/ws/changed.ts' || path === '/ws/src',
    );
    const open: ReturnType<typeof vi.spyOn> = vi
      .spyOn(TestBed.inject(DiffOpener), 'openPath')
      .mockResolvedValue(null);

    expect(itemIds(node('changed.ts', '/ws/changed.ts', 'file'))).toContain('show-diff');
    expect(itemIds(node('same.ts', '/ws/same.ts', 'file'))).not.toContain('show-diff');
    // A folder has no diff of its own, whatever is changed beneath it.
    expect(itemIds(node('src', '/ws/src', 'directory'))).not.toContain('show-diff');

    component.onContextAction({
      itemId: 'show-diff',
      row: treeRow(node('changed.ts', '/ws/changed.ts', 'file')),
    });
    expect(open).toHaveBeenCalledWith('/ws/changed.ts');
  });

  it('onContextAction_showDiff_whenThereIsNoDiff_saysWhy', async () => {
    vi.spyOn(TestBed.inject(DiffOpener), 'openPath').mockResolvedValue(
      '"changed.ts" has no changes against HEAD, so there is no diff to show.',
    );
    const notify: ReturnType<typeof vi.spyOn> = vi.spyOn(TestBed.inject(Notifications), 'notify');

    component.onContextAction({
      itemId: 'show-diff',
      row: treeRow(node('changed.ts', '/ws/changed.ts', 'file')),
    });
    await fixture.whenStable();

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'warning', title: 'No diff for “changed.ts”' }),
    );
  });

  it('onContextAction_newFile_onADirectory_opensAPlaceholderFirstAmongItsChildren', async () => {
    workspace.rows.set([
      { node: node('src', '/ws/src', 'directory'), depth: 0, expanded: true },
      { node: node('b.ts', '/ws/src/b.ts', 'file'), depth: 1, expanded: false },
      { node: node('README.md', '/ws/README.md', 'file'), depth: 0, expanded: false },
    ]);
    component.onContextAction({
      itemId: 'new-file',
      row: treeRow(node('src', '/ws/src', 'directory')),
    });
    await fixture.whenStable();

    expect(component.editing()?.kind).toBe('new-file');
    expect(component.editing()?.target).toBe('/ws/src');
    expect(component.editing()?.initial).toBe('');
    expect(renderedRows()).toEqual(['0:/ws/src', '1:<new>', '1:/ws/src/b.ts', '0:/ws/README.md']);
  });

  it('onContextAction_newFolder_inAClosedDirectory_opensItFirst', async () => {
    workspace.rows.set([{ node: node('src', '/ws/src', 'directory'), depth: 0, expanded: false }]);
    component.onContextAction({
      itemId: 'new-folder',
      row: treeRow(node('src', '/ws/src', 'directory')),
    });
    await fixture.whenStable();

    // A placeholder inside a closed folder would have nowhere to show.
    expect(workspace.toggled).toEqual(['/ws/src']);
    expect(component.editing()?.kind).toBe('new-folder');
  });

  it('onContextAction_newFile_onAFile_opensThePlaceholderAlongsideIt', async () => {
    // The workspace root is not itself a row, so creating only ever inside directories would leave no
    // way to add a top-level file at all.
    workspace.rows.set([
      { node: node('README.md', '/ws/README.md', 'file'), depth: 0, expanded: false },
    ]);
    component.onContextAction({
      itemId: 'new-file',
      row: treeRow(node('README.md', '/ws/README.md', 'file')),
    });
    await fixture.whenStable();

    expect(component.editing()?.target).toBe('/ws');
    expect(renderedRows()).toEqual(['0:<new>', '0:/ws/README.md']);
  });

  it('onContextAction_rename_editsTheEntrysOwnRow_withAFilesStemSelected', () => {
    component.onContextAction({
      itemId: 'rename',
      row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
    });

    expect(component.editing()).toEqual({
      kind: 'rename',
      target: '/ws/main.ts',
      rowId: '/ws/main.ts',
      initial: 'main.ts',
      selection: 'stem',
    });
  });

  it('onContextAction_renameAFolder_selectsTheWholeName', () => {
    // A dot in a folder's name does not start an extension.
    component.onContextAction({
      itemId: 'rename',
      row: treeRow(node('v1.2', '/ws/v1.2', 'directory')),
    });

    expect(component.editing()?.selection).toBe('all');
  });

  it('onEditCommit_aNewFile_createsItSelectsItAndOpensIt', async () => {
    workspace.result = { success: true, path: '/ws/src/added.ts' };
    workspace.rows.set([{ node: node('src', '/ws/src', 'directory'), depth: 0, expanded: true }]);
    component.onContextAction({
      itemId: 'new-file',
      row: treeRow(node('src', '/ws/src', 'directory')),
    });
    await fixture.whenStable();

    await commit('added.ts');

    expect(workspace.created).toEqual([{ directory: '/ws/src', name: 'added.ts', type: 'file' }]);
    expect(workspace.selectedPath()).toBe('/ws/src/added.ts');
    // A new file is what the user is about to type into.
    expect(opener.opened).toEqual(['/ws/src/added.ts']);
    expect(component.editing()).toBeNull();
    expect(renderedRows()).toEqual(['0:/ws/src']);
  });

  it('onEditCommit_aNewFolder_createsItAndOpensNothing', async () => {
    workspace.result = { success: true, path: '/ws/tools' };
    component.onContextAction({
      itemId: 'new-folder',
      row: treeRow(node('README.md', '/ws/README.md', 'file')),
    });
    await fixture.whenStable();

    await commit('tools');

    expect(workspace.created).toEqual([{ directory: '/ws', name: 'tools', type: 'directory' }]);
    expect(opener.opened).toEqual([]);
  });

  it('onEditCommit_aRename_renamesTheEntryAndSelectsItUnderItsNewName', async () => {
    workspace.result = { success: true, path: '/ws/entry.ts' };
    component.onContextAction({
      itemId: 'rename',
      row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
    });

    await commit('entry.ts');

    expect(workspace.renamed).toEqual([{ path: '/ws/main.ts', name: 'entry.ts' }]);
    // The entry that was selected no longer exists under its old name.
    expect(workspace.selectedPath()).toBe('/ws/entry.ts');
  });

  it('onEditCommit_forARowThatIsNotTheOneBeingEdited_doesNothing', async () => {
    component.onContextAction({
      itemId: 'rename',
      row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
    });

    await component.onEditCommit({
      row: treeRow(node('other.ts', '/ws/other.ts', 'file')),
      value: 'x',
    });

    expect(workspace.renamed).toEqual([]);
    expect(component.editing()).not.toBeNull();
  });

  it('onEditCancel_endsTheEditAndRemovesThePlaceholder', async () => {
    component.onContextAction({
      itemId: 'new-file',
      row: treeRow(node('README.md', '/ws/README.md', 'file')),
    });
    await fixture.whenStable();

    component.onEditCancel();

    expect(component.editing()).toBeNull();
    expect(renderedRows()).toEqual([]);
    expect(workspace.created).toEqual([]);
  });

  it('onEditCommit_whenTheWriteFails_reportsTheMainProcessMessage', async () => {
    workspace.result = { success: false, error: 'Invalid name' };
    component.onContextAction({
      itemId: 'rename',
      row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
    });

    await commit('bad/name');

    expect(notifications.sent).toHaveLength(1);
    expect(notifications.sent[0].severity).toBe('error');
    expect(notifications.sent[0].title).toBe('Could not rename');
    expect(notifications.sent[0].detail).toBe('Invalid name');
    expect(component.editing()).toBeNull();
  });

  it('onContextAction_delete_asksBeforeDeletingAnything', () => {
    component.onContextAction({
      itemId: 'delete',
      row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
    });

    expect(component.deleteTargets()?.map((target) => target.path)).toEqual(['/ws/main.ts']);
    expect(workspace.deleted).toEqual([]);
  });

  describe('delete and open settings (#1244)', () => {
    afterEach(() => {
      localStorage.removeItem('settings');
    });

    it('confirmBeforeDeletingOff_goesToTheTrashWithoutAsking', async () => {
      TestBed.inject(Settings).set('workspaces.confirmBeforeDeleting', false);

      component.onContextAction({
        itemId: 'delete',
        row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
      });
      await fixture.whenStable();

      expect(workspace.deleted).toEqual(['/ws/main.ts']);
      expect(component.deleteTargets()).toBeNull();
    });

    it('moveToTrashOff_alwaysAsks_evenWithConfirmationOff', () => {
      const settings: Settings = TestBed.inject(Settings);
      settings.set('workspaces.confirmBeforeDeleting', false);
      settings.set('workspaces.moveToTrash', false);

      component.onContextAction({
        itemId: 'delete',
        row: treeRow(node('main.ts', '/ws/main.ts', 'file')),
      });

      expect(workspace.deleted).toEqual([]);
      expect(component.deleteTargets()?.length).toBe(1);
    });

    it('moveToTrashOff_saysNothingAfterwards_asItAskedForThatItself', async () => {
      TestBed.inject(Settings).set('workspaces.moveToTrash', false);
      workspace.result = { success: true, trashed: false };
      component.deleteTargets.set([node('main.ts', '/ws/main.ts', 'file')]);

      await component.confirmDelete();

      expect(workspace.deleted).toEqual(['/ws/main.ts']);
      expect(notifications.sent).toEqual([]);
    });

    it('showFilePreview_previewsAFileOnItsClick_andADoubleClickOpensIt', () => {
      TestBed.inject(Settings).set('workspaces.showFilePreview', true);
      // Open Files With is not consulted while the preview is on.
      TestBed.inject(Settings).set('workspaces.openFilesWith', 'single');

      component.onRowClick(treeRow(node('main.ts', '/ws/main.ts', 'file')));
      expect(opener.previewed).toEqual(['/ws/main.ts']);
      expect(opener.opened).toEqual([]);

      component.onRowOpen(treeRow(node('main.ts', '/ws/main.ts', 'file')));
      expect(opener.opened).toEqual(['/ws/main.ts']);
    });

    it('showFilePreview_leavesAFolderToggling', () => {
      TestBed.inject(Settings).set('workspaces.showFilePreview', true);

      component.onRowClick(treeRow(node('src', '/ws/src', 'directory')));

      expect(opener.previewed).toEqual([]);
    });

    it('openFilesWithSingleClick_opensAFileOnItsClick', () => {
      component.onRowClick(treeRow(node('main.ts', '/ws/main.ts', 'file')));
      expect(opener.opened).toEqual([]);

      TestBed.inject(Settings).set('workspaces.openFilesWith', 'single');
      component.onRowClick(treeRow(node('main.ts', '/ws/main.ts', 'file')));
      expect(opener.opened).toEqual(['/ws/main.ts']);
    });
  });

  it('confirmDelete_deletesTheEntry_andSaysNothingWhenItReachedTheTrash', async () => {
    workspace.result = { success: true, path: '/ws/main.ts', trashed: true };
    component.deleteTargets.set([node('main.ts', '/ws/main.ts', 'file')]);

    await component.confirmDelete();

    expect(workspace.deleted).toEqual(['/ws/main.ts']);
    // The confirmation already promised the Trash, and that is what happened.
    expect(notifications.sent).toEqual([]);
  });

  it('confirmDelete_whenThereWasNoTrash_saysSoRatherThanLettingThePromiseStand', async () => {
    // The confirmation said the entry could be put back. On a volume with no Trash it cannot, and
    // that is the one case where what happened is worse than what was agreed to.
    workspace.result = { success: true, path: '/mnt/share/main.ts', trashed: false };
    component.deleteTargets.set([node('main.ts', '/mnt/share/main.ts', 'file')]);

    await component.confirmDelete();

    expect(notifications.sent).toHaveLength(1);
    expect(notifications.sent[0].severity).toBe('warning');
    expect(notifications.sent[0].title).toContain('permanently');
  });

  it('confirmDelete_whenItFails_reportsTheMainProcessMessage', async () => {
    workspace.result = { success: false, error: 'Cannot delete the workspace root' };
    component.deleteTargets.set([node('ws', '/ws', 'directory')]);

    await component.confirmDelete();

    expect(notifications.sent).toHaveLength(1);
    expect(notifications.sent[0].severity).toBe('error');
    expect(notifications.sent[0].detail).toBe('Cannot delete the workspace root');
  });

  it('cancelDelete_deletesNothing', async () => {
    component.deleteTargets.set([node('main.ts', '/ws/main.ts', 'file')]);
    component.cancelDelete();

    await component.confirmDelete();

    expect(workspace.deleted).toEqual([]);
  });
});
