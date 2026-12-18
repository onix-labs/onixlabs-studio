import { signal, WritableSignal } from '@angular/core';
import type { MockInstance } from 'vitest';
import { EntryRename } from '@shared/angular/services/rename/entry-rename';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { ExplorerFilter } from '@shared/angular/services/explorer-filter/explorer-filter';
import { ExplorerExclusions } from '@shared/angular/services/explorer-filter/explorer-exclusions';
import { Settings } from '@shared/angular/services/settings/settings';
import { Diagnostic, Diagnostics } from '@shared/angular/services/diagnostics/diagnostics';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  ProjectAction,
  ProjectEntry,
  ProjectModel,
  ProjectOperationResult,
} from '@shared/api/project-system';
import { BuildRunner } from '@shared/angular/services/tasks/build-runner';
import { ProjectActionOptions } from '@shared/angular/services/tasks/builds';
import { DiffOpener } from '@shared/angular/services/diffs/diff-opener';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { FileOpener } from '@shared/angular/services/file-opener/file-opener';
import {
  SearchCoverage,
  SolutionModel,
  SolutionRow,
} from '@features/workspace/angular/project/solution-model';
import { Icon } from '@shared/angular/icons/icon';
import { FileIconSet } from '@shared/angular/services/file-icons/file-icon-set';
import { FILE_ICON_THEME } from '@shared/angular/services/file-icons/file-icons';
import {
  THEME_ICON,
  UniformFileIconSet,
} from '@shared/angular/services/file-icons/file-icons.testing';
import { MenuItem } from '@shared/angular/components/menu/menu';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { Shell } from '@shared/angular/services/shell/shell';
import { TreeRow } from '@shared/angular/components/tree-view/tree-view';
import {
  ExplorerScmState,
  WorkspaceGit,
} from '@features/workspace/angular/workspace-git/workspace-git';
import { ExplorerVcsMenu } from '@features/workspace/angular/workspace-git/explorer-vcs-menu';
import { SolutionPanel } from './solution-panel';

import { LiveServerSession } from '@features/workspace/angular/live-server/live-server-session';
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
 * A fake solution model whose rows and model presence the test sets, recording toggles, search queries,
 * and expand/collapse calls the panel forwards from its toolbar.
 */
class FakeSolutionModel {
  public readonly model: WritableSignal<ProjectModel | null> = signal<ProjectModel | null>(null);
  public readonly rows: WritableSignal<readonly SolutionRow[]> = signal<readonly SolutionRow[]>([]);
  public readonly query: WritableSignal<string> = signal<string>('');
  public readonly selectedKey: WritableSignal<string | null> = signal<string | null>(null);
  public readonly followsActiveDocument: WritableSignal<boolean> = signal<boolean>(true);
  public readonly showsGitStatus: WritableSignal<boolean> = signal<boolean>(true);
  public readonly collapsesEmptyFolders: WritableSignal<boolean> = signal<boolean>(false);
  public readonly nestsFiles: WritableSignal<boolean> = signal<boolean>(true);
  public readonly searchCoverage: WritableSignal<SearchCoverage | null> =
    signal<SearchCoverage | null>(null);
  public readonly retried: SolutionRow[] = [];
  public readonly toggled: SolutionRow[] = [];
  public readonly queries: string[] = [];
  public expandAllCount: number = 0;
  public collapseAllCount: number = 0;
  public refreshCount: number = 0;
  public readonly renames: { key: string; name: string }[] = [];
  public renameResult: ProjectOperationResult = { success: true };

  public toggle(row: SolutionRow): void {
    this.toggled.push(row);
  }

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

  public readonly filter: ExplorerFilter = freshFilter('test.solution');

  public setChangesOnly(on: boolean): void {
    if (this.filter.selected().has('changes') !== on) {
      this.filter.toggle('changes');
    }
  }

  public refreshFromDisk(): void {
    this.refreshCount++;
  }

  public select(key: string): void {
    this.selectedKey.set(key);
  }

  public setQuery(value: string): void {
    this.queries.push(value);
    this.query.set(value);
  }

  public expandAll(): void {
    this.expandAllCount++;
  }

  public collapseAll(): void {
    this.collapseAllCount++;
  }

  public retry(row: SolutionRow): void {
    this.retried.push(row);
  }

  public readonly createdFolders: string[] = [];
  public readonly forgottenFolders: string[] = [];

  /**
   * As the real model answers for the rows these tests use: a project's and a file's directory, and a
   * folder's own.
   */
  public creationDirectory(row: SolutionRow): string | null {
    if (row.kind === 'item-folder') {
      return row.path;
    }
    return (row.kind === 'project' || row.kind === 'file') && row.path !== null
      ? row.path.slice(0, row.path.lastIndexOf('/'))
      : null;
  }

  public readonly expanded: SolutionRow[] = [];
  public readonly pruned: string[] = [];

  public expand(row: SolutionRow): void {
    this.expanded.push(row);
  }

  public pruneCreatedFolders(changed: ReadonlySet<string> | null): Promise<void> {
    this.pruned.push(...(changed ?? []));
    return Promise.resolve();
  }

  public noteCreatedFolder(path: string): void {
    this.createdFolders.push(path);
  }

  public forgetCreatedFolder(path: string): void {
    this.forgottenFolders.push(path);
  }

  public renameCreatedFolder(path: string, renamed: string | undefined): void {
    this.forgottenFolders.push(path);
    if (renamed !== undefined) {
      this.createdFolders.push(renamed);
    }
  }

  public renameSolutionFolder(row: SolutionRow, name: string): Promise<ProjectOperationResult> {
    this.renames.push({ key: row.key, name });
    return Promise.resolve(this.renameResult);
  }
}

/**
 * A fake notification sink that records what was reported.
 */
class FakeNotifications {
  public readonly notified: { title: string; detail?: string }[] = [];

  public notify(notification: { title: string; detail?: string }): void {
    this.notified.push(notification);
  }
}

/**
 * A fake shell that records revealed paths.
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
 * A fake build runner recording the capability actions the panel dispatches, with controllable
 * per-project support and a controllable busy Build terminal.
 */
class FakeBuildRunner {
  public readonly buildBusy: WritableSignal<boolean> = signal<boolean>(false);
  public readonly supported: Set<ProjectAction> = new Set<ProjectAction>();
  public readonly actions: { action: ProjectAction; options?: ProjectActionOptions }[] = [];

  public supportsProjectAction(action: ProjectAction): boolean {
    return this.supported.has(action);
  }

  public runAction(action: ProjectAction, options?: ProjectActionOptions): void {
    this.actions.push({ action, options });
  }
}

/**
 * A fake opener that records opened paths.
 */
class FakeOpener {
  public readonly opened: string[] = [];
  public readonly previewed: string[] = [];

  public openPath(path: string, options?: OpenOptions): Promise<void> {
    (options?.preview === true ? this.previewed : this.opened).push(path);
    return Promise.resolve();
  }
}

/**
 * Builds a row with sensible defaults.
 * @param overrides The fields to override.
 * @returns Returns the row.
 */
function makeRow(overrides: Partial<SolutionRow>): SolutionRow {
  return {
    key: overrides.key ?? overrides.label ?? 'row',
    depth: 0,
    label: 'row',
    kind: 'project',
    expandable: false,
    expanded: false,
    loading: false,
    pending: false,
    path: null,
    scmPaths: overrides.path !== undefined && overrides.path !== null ? [overrides.path] : [],
    nestedPaths: [],
    error: null,
    ...overrides,
  };
}

describe('SolutionPanel', () => {
  let component: SolutionPanel;
  let fixture: ComponentFixture<SolutionPanel>;
  let solution: FakeSolutionModel;
  let opener: FakeOpener;
  let shell: FakeShell;
  let builds: FakeBuildRunner;
  let notifications: FakeNotifications;
  let copied: string[];
  let liveServer: FakeLiveServer;
  let theme: WritableSignal<FileIconSet | undefined>;

  const panel: DockPanel = {
    id: 'solution',
    title: 'Solution Explorer',
    icon: Icon.SOLUTION_EXPLORER,
    role: 'tool',
    component: SolutionPanel,
  };

  const model: ProjectModel = {
    kind: 'dotnet',
    root: '/root',
    solution: null,
    projects: [],
    tree: [],
    capabilities: {
      actions: [],
      buildConfigurations: [],
      target: null,
      debug: null,
      renamesSolutionFolders: false,
    },
  };

  /**
   * The same model, from a provider that declares its solution folders renameable.
   * @returns Returns the model.
   */
  function renameableModel(): ProjectModel {
    return {
      ...model,
      capabilities: { ...model.capabilities, renamesSolutionFolders: true },
    };
  }

  beforeEach(async () => {
    solution = new FakeSolutionModel();
    opener = new FakeOpener();
    shell = new FakeShell();
    builds = new FakeBuildRunner();
    notifications = new FakeNotifications();
    copied = [];
    liveServer = new FakeLiveServer();
    theme = signal<FileIconSet | undefined>(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string): Promise<void> => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    });
    await TestBed.configureTestingModule({
      imports: [SolutionPanel],
      providers: [
        { provide: SolutionModel, useValue: solution },
        { provide: FILE_ICON_THEME, useValue: theme },
        { provide: FileOpener, useValue: opener },
        { provide: Shell, useValue: shell },
        { provide: LiveServerSession, useValue: liveServer },
        { provide: BuildRunner, useValue: builds },
        { provide: Notifications, useValue: notifications },
        {
          provide: EntryRename,
          useValue: { rename: (): void => undefined, renameGroup: (): void => undefined },
        },
        ExplorerExclusions,
      ],
    }).compileComponents();

    localStorage.removeItem('workspace.files.showHidden');
    // The solution's folder is the open workspace, so its entries can be excluded (#1252).
    (
      TestBed.inject(Workspace) as unknown as {
        rootListing: WritableSignal<{ path: string; name: string; entries: [] } | null>;
      }
    ).rootListing.set({ path: '/root', name: 'root', entries: [] });
    // Off, so a click's own behaviour is what these cases see; the preview has cases of its own.
    TestBed.inject(Settings).set('workspaces.showFilePreview', false);
    fixture = TestBed.createComponent(SolutionPanel);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('panel', panel);
  });

  /**
   * Gets the rendered row buttons.
   * @returns Returns the row buttons.
   */
  function rowButtons(): HTMLButtonElement[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.tree-row'),
    );
  }

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('render_whenNoModel_showsEmptyState', () => {
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent ?? '').toContain(
      'No solution or projects detected',
    );
  });

  it('render_whenModelPresent_showsARowPerVisibleNode', () => {
    solution.model.set(model);
    solution.rows.set([
      makeRow({ key: 'f', label: 'Group', kind: 'folder', expandable: true, expanded: true }),
      makeRow({ key: 'p', label: 'A', kind: 'project', expandable: true }),
      makeRow({ key: 'file', label: 'g.cs', kind: 'file', path: '/root/A/g.cs' }),
    ]);
    fixture.detectChanges();

    const text: string = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(rowButtons()).toHaveLength(3);
    expect(text).toContain('Group');
    expect(text).toContain('A');
    expect(text).toContain('g.cs');
  });

  it('onRowClick_anExpandableRow_togglesIt', () => {
    const folder: SolutionRow = makeRow({ label: 'Group', kind: 'folder', expandable: true });
    solution.model.set(model);
    solution.rows.set([folder]);
    fixture.detectChanges();

    rowButtons()[0].click();

    expect(solution.toggled).toEqual([folder]);
    expect(opener.opened).toEqual([]);
  });

  it('search_whileProjectsAreStillLoading_saysTheResultsAreNotComplete (#1602)', () => {
    solution.model.set(model);
    fixture.detectChanges();
    const note: () => HTMLElement | null = (): HTMLElement | null =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="solution-search-partial"]',
      );
    expect(note()).toBeNull();

    solution.searchCoverage.set({ pending: 3, total: 18 });
    fixture.detectChanges();

    expect(note()?.textContent).toContain('3 projects are still loading');
  });

  it('aProjectThatFailedToLoad_saysWhy_andOffersToTryAgain (#1602)', () => {
    const failed: SolutionRow = makeRow({
      key: 'p',
      label: 'A',
      kind: 'project',
      expandable: true,
      path: '/root/A/A.csproj',
      error: 'Could not load',
    });
    solution.model.set(model);
    solution.rows.set([failed]);
    fixture.detectChanges();

    const shown: readonly TreeRow[] = (
      component as unknown as { rows: () => readonly TreeRow[] }
    ).rows();
    expect(shown[0]?.hint).toBe('Could not load');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('.solution-panel__failed'),
    ).not.toBeNull();
    expect(component.contextMenuFor(treeRow(failed))[0]?.id).toBe('retry-load');
    expect(
      component
        .contextMenuFor(treeRow({ ...failed, error: null }))
        .some((item: MenuItem): boolean => item.id === 'retry-load'),
    ).toBe(false);

    component.onContextAction({ itemId: 'retry-load', row: treeRow(failed) });

    expect(solution.retried).toEqual([failed]);
  });

  it('showFilePreview_previewsAFileOnItsClick_andADoubleClickOpensIt', () => {
    TestBed.inject(Settings).set('workspaces.showFilePreview', true);
    const file: SolutionRow = makeRow({ key: 'g', kind: 'file', path: '/root/A/g.cs' });
    const row: TreeRow = { id: 'g', depth: 0, expandable: false, expanded: false, data: file };

    component.onRowClick(row);
    expect(opener.previewed).toEqual(['/root/A/g.cs']);
    expect(opener.opened).toEqual([]);

    component.onRowOpen(row);
    expect(opener.opened).toEqual(['/root/A/g.cs']);
  });

  it('showFilePreview_aFileWithOthersNestedBeneathIt_previewsOnItsClick_andItsChevronTogglesIt', () => {
    TestBed.inject(Settings).set('workspaces.showFilePreview', true);
    const parent: SolutionRow = makeRow({
      key: 'e',
      kind: 'file',
      expandable: true,
      path: '/root/Enumeration.cs',
      nestedPaths: ['/root/Enumeration.Comparable.cs'],
    });
    const row: TreeRow = { id: 'e', depth: 0, expandable: true, expanded: false, data: parent };

    component.onRowClick(row);
    expect(opener.previewed).toEqual(['/root/Enumeration.cs']);
    expect(solution.toggled).toEqual([]);

    component.onRowToggle(row);
    expect(solution.toggled).toEqual([parent]);
  });

  it('showFilePreview_leavesAProjectToggling', () => {
    TestBed.inject(Settings).set('workspaces.showFilePreview', true);
    const project: SolutionRow = makeRow({
      key: 'a',
      kind: 'project',
      expandable: true,
      path: '/root/A/A.csproj',
    });

    component.onRowClick({ id: 'a', depth: 0, expandable: true, expanded: false, data: project });

    expect(solution.toggled).toEqual([project]);
    expect(opener.previewed).toEqual([]);
  });

  it('onRowClick_aFileRow_selectsItWithoutOpeningIt_andDoubleClickOpensIt', () => {
    // #1047: a click only selects; a double click (or Enter) opens.
    const file: SolutionRow = makeRow({
      key: 'g',
      label: 'g.cs',
      kind: 'file',
      expandable: false,
      path: '/root/A/g.cs',
    });
    solution.model.set(model);
    solution.rows.set([file]);
    fixture.detectChanges();

    rowButtons()[0].click();
    expect(opener.opened).toEqual([]);
    expect(solution.selectedKey()).toBe('g');

    rowButtons()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(opener.opened).toEqual(['/root/A/g.cs']);
    expect(solution.toggled).toEqual([]);
  });

  it('onRowOpen_anExpandableRow_opensNothing', () => {
    const project: SolutionRow = makeRow({ label: 'A', kind: 'project', expandable: true });
    component.onRowOpen({
      id: project.key,
      depth: 0,
      expandable: true,
      expanded: false,
      data: project,
    });

    expect(opener.opened).toEqual([]);
  });

  describe('a file with others nested beneath it', () => {
    afterEach((): void => {
      localStorage.removeItem('settings');
    });

    /**
     * Shows a file with two others nested beneath it, as the model would.
     * @param overrides The fields to override.
     * @returns Returns the row.
     */
    function showParent(overrides: Partial<SolutionRow> = {}): SolutionRow {
      const parent: SolutionRow = makeRow({
        key: 'file:/root/Enumeration.cs',
        label: 'Enumeration.cs',
        kind: 'file',
        expandable: true,
        path: '/root/Enumeration.cs',
        nestedPaths: ['/root/Enumeration.Comparable.cs', '/root/Enumeration.From.cs'],
        ...overrides,
      });
      solution.model.set(model);
      solution.rows.set([parent]);
      fixture.detectChanges();
      return parent;
    }

    it('click_togglesIt_andADoubleClickOpensItOnceToggled', () => {
      const parent: SolutionRow = showParent();

      rowButtons()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      rowButtons()[0].dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      rowButtons()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

      expect(solution.toggled).toEqual([parent]);
      expect(opener.opened).toEqual(['/root/Enumeration.cs']);
    });

    it('click_withSingleClickOpening_opensIt_andItsChevronTogglesIt', () => {
      TestBed.inject(Settings).set('workspaces.openFilesWith', 'single');
      const parent: SolutionRow = showParent();

      rowButtons()[0].querySelector<HTMLElement>('.tree-name')?.click();
      rowButtons()[0].querySelector<HTMLElement>('.tree-chevron')?.click();

      expect(opener.opened).toEqual(['/root/Enumeration.cs']);
      expect(solution.toggled).toEqual([parent]);
    });

    it('rename_takesTheNestedFilesAlong', async () => {
      const renameGroup: ReturnType<typeof vi.spyOn> = vi
        .spyOn(TestBed.inject(EntryRename), 'renameGroup')
        .mockResolvedValue({ success: true, path: '/root/Ordinal.cs' });
      const parent: SolutionRow = showParent();

      component.onContextAction({ itemId: 'rename', row: treeRow(parent) });
      await component.commitRename({ row: treeRow(parent), value: 'Ordinal.cs' });

      expect(renameGroup).toHaveBeenCalledWith('/root/Enumeration.cs', 'Ordinal.cs', [
        '/root/Enumeration.Comparable.cs',
        '/root/Enumeration.From.cs',
      ]);
    });

    it('delete_asksWhetherTheNestedFilesGoToo_evenWithoutConfirmation', () => {
      const remove: MockInstance<Workspace['delete']> = vi
        .spyOn(TestBed.inject(Workspace), 'delete')
        .mockResolvedValue({ success: true, trashed: true });
      TestBed.inject(Settings).set('workspaces.confirmBeforeDeleting', false);
      const parent: SolutionRow = showParent();

      component.onContextAction({ itemId: 'delete', row: treeRow(parent) });

      expect(remove).not.toHaveBeenCalled();
      const wording: {
        deleteTitle: () => string;
        deleteNestedNames: () => string;
        deleteOnlyLabel: () => string;
      } = component as unknown as {
        deleteTitle: () => string;
        deleteNestedNames: () => string;
        deleteOnlyLabel: () => string;
      };
      expect(component.deleteTargets()).toEqual([parent]);
      expect(wording.deleteTitle()).toBe('Delete Enumeration.cs and 2 Nested Files?');
      expect(wording.deleteNestedNames()).toBe('Enumeration.Comparable.cs and Enumeration.From.cs');
      expect(wording.deleteOnlyLabel()).toBe('Only Enumeration.cs');
    });

    it('delete_all_takesTheNestedFilesToo', async () => {
      const remove: MockInstance<Workspace['delete']> = vi
        .spyOn(TestBed.inject(Workspace), 'delete')
        .mockResolvedValue({ success: true, trashed: true });
      const parent: SolutionRow = showParent();

      component.onContextAction({ itemId: 'delete', row: treeRow(parent) });
      await component.confirmDelete(true);

      expect(remove.mock.calls.map((call: unknown[]): unknown => call[0])).toEqual([
        '/root/Enumeration.cs',
        '/root/Enumeration.Comparable.cs',
        '/root/Enumeration.From.cs',
      ]);
    });

    it('delete_only_keepsTheNestedFiles', async () => {
      const remove: MockInstance<Workspace['delete']> = vi
        .spyOn(TestBed.inject(Workspace), 'delete')
        .mockResolvedValue({ success: true, trashed: true });
      const parent: SolutionRow = showParent();

      component.onContextAction({ itemId: 'delete', row: treeRow(parent) });
      await component.confirmDelete(false);

      expect(remove.mock.calls.map((call: unknown[]): unknown => call[0])).toEqual([
        '/root/Enumeration.cs',
      ]);
    });

    it('colour_readsAsContainingAChange_whenOnlyANestedFileChanged', () => {
      const git: WorkspaceGit = TestBed.inject(WorkspaceGit);
      vi.spyOn(git, 'stateFor').mockImplementation((path: string): ExplorerScmState | null =>
        path === '/root/Enumeration.Comparable.cs' ? 'modified' : null,
      );
      showParent();

      expect(rowButtons()[0].className).toContain('tree-row--tone-info');
    });

    it('colour_keepsItsOwnState_whenItChangedItself', () => {
      const git: WorkspaceGit = TestBed.inject(WorkspaceGit);
      vi.spyOn(git, 'stateFor').mockImplementation((path: string): ExplorerScmState | null =>
        path === '/root/Enumeration.cs' ? 'added' : path.endsWith('From.cs') ? 'modified' : null,
      );
      showParent();

      expect(rowButtons()[0].className).toContain('tree-row--tone-success');
    });
  });

  /**
   * Wraps a solution row as the tree row the context menu is opened with.
   * @param row The solution row.
   * @returns Returns the tree row.
   */
  function treeRow(row: SolutionRow): TreeRow {
    return {
      id: row.key,
      depth: row.depth,
      expandable: row.expandable,
      expanded: row.expanded,
      data: row,
    };
  }

  /**
   * Gets the ids of the context-menu items offered for a row.
   * @param row The row to open the menu on.
   * @returns Returns the item ids.
   */
  function menuIds(row: SolutionRow): string[] {
    return component.contextMenuFor(treeRow(row)).map((item: MenuItem): string => item.id);
  }

  describe('context menu', () => {
    it('anHtmlFile_offersOpenWithLiveServer_andRunsIt (#1062)', () => {
      const page: SolutionRow = makeRow({
        key: 'page',
        kind: 'file',
        path: '/root/web/index.html',
      });
      const code: SolutionRow = makeRow({ key: 'code', kind: 'file', path: '/root/A/a.cs' });

      expect(menuIds(page)).toContain('open-with-live-server');
      expect(menuIds(code)).not.toContain('open-with-live-server');
      component.onContextAction({ itemId: 'open-with-live-server', row: treeRow(page) });

      expect(liveServer.opened).toEqual(['/root/web/index.html']);
    });

    it('showChangedFilesOnly_keepsTheRootAndTheChanges_andOpensWhatLeadsToThem', async () => {
      // #1053: project A holds the change and is opened for it; project B is hidden.
      const git: WorkspaceGit = TestBed.inject(WorkspaceGit);
      vi.spyOn(git, 'isRepository').mockReturnValue(true);
      vi.spyOn(git, 'stateFor').mockImplementation((path: string): ExplorerScmState | null =>
        path === '/root/A' ? 'contains' : path === '/root/A/g.cs' ? 'modified' : null,
      );
      const root: SolutionRow = makeRow({ key: 'root', kind: 'solution', path: null });
      const a: SolutionRow = makeRow({
        key: 'a',
        kind: 'project',
        expandable: true,
        path: '/root/A/A.csproj',
        scmPaths: ['/root/A'],
      });
      const b: SolutionRow = makeRow({
        key: 'b',
        kind: 'project',
        expandable: true,
        path: '/root/B/B.csproj',
        scmPaths: ['/root/B'],
      });
      solution.model.set(model);
      solution.rows.set([root, a, b]);
      solution.setChangesOnly(true);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(solution.toggled).toEqual([a]);
      expect(
        rowButtons().map((button: HTMLButtonElement): string => button.textContent.trim()),
      ).toHaveLength(2);
    });

    it('rename_aFileOrAFolderOnDisk_renamesItThroughTheWorkspace_theFilesStemSelected', async () => {
      const rename: ReturnType<typeof vi.spyOn> = vi
        .spyOn(TestBed.inject(EntryRename), 'rename')
        .mockResolvedValue({ success: true, path: '/root/A/Renamed.cs' });
      const file: SolutionRow = makeRow({
        key: 'g',
        label: 'g.cs',
        kind: 'file',
        path: '/root/A/g.cs',
      });
      const folder: SolutionRow = makeRow({
        key: 'sub',
        label: 'Sub',
        kind: 'item-folder',
        path: '/root/A/Sub',
      });
      const internals: { renameSelection: () => string } = component as unknown as {
        renameSelection: () => string;
      };

      component.onContextAction({ itemId: 'rename', row: treeRow(file) });
      expect(component.renameTarget()).toBe(file);
      expect(internals.renameSelection()).toBe('stem');
      await component.commitRename({ row: treeRow(file), value: 'Renamed.cs' });

      component.onContextAction({ itemId: 'rename', row: treeRow(folder) });
      expect(internals.renameSelection()).toBe('all');
      await component.commitRename({ row: treeRow(folder), value: 'Sub' });

      // The folder kept its name: nothing to do.
      expect(rename).toHaveBeenCalledTimes(1);
      expect(rename).toHaveBeenCalledWith('/root/A/g.cs', 'Renamed.cs');
    });

    it('aFilesMenu_namesTheChordsOfOpenRenameAndDelete', () => {
      // The chords the tree runs a row's commands by, and shows beside them. Outside Electron the
      // platform is `browser`, where Delete is the Delete key.
      const chords: Record<string, string | undefined> = Object.fromEntries(
        component
          .contextMenuFor(treeRow(makeRow({ kind: 'file', path: '/root/A/g.cs' })))
          .filter((item: MenuItem): boolean => item.chord !== undefined)
          .map((item: MenuItem): [string, string | undefined] => [item.id, item.chord]),
      );

      expect(chords).toEqual({ open: 'Enter', rename: 'F2', delete: 'Delete' });
    });

    it('aSolutionFoldersMenu_namesTheChordOfRename', () => {
      solution.model.set(renameableModel());

      expect(
        component.contextMenuFor(treeRow(makeRow({ kind: 'folder', path: null })))[0],
      ).toMatchObject({ id: 'rename-folder', chord: 'F2' });
    });

    describe('New File and New Folder', () => {
      const project: SolutionRow = makeRow({
        key: 'a',
        label: 'A',
        kind: 'project',
        expandable: true,
        expanded: true,
        path: '/root/A/A.csproj',
      });
      const folder: SolutionRow = makeRow({
        key: 'sub',
        label: 'Sub',
        kind: 'item-folder',
        depth: 1,
        expandable: true,
        path: '/root/A/Sub',
      });
      const file: SolutionRow = makeRow({
        key: 'g',
        label: 'g.cs',
        kind: 'file',
        depth: 1,
        path: '/root/A/g.cs',
      });
      const placeholder: string = '\u0000new-entry';

      /**
       * Gets the keys of the rows the tree is given, in order.
       * @returns Returns the keys.
       */
      function shownKeys(): string[] {
        return (component as unknown as { rows: () => readonly TreeRow[] })
          .rows()
          .map((row: TreeRow): string => row.id);
      }

      beforeEach(() => {
        solution.model.set(model);
        solution.rows.set([project, folder, file]);
        fixture.detectChanges();
      });

      it('areOffered_onAProject_aFolderOnDisk_andAFile', () => {
        for (const row of [project, folder, file]) {
          expect(menuIds(row)).toEqual(expect.arrayContaining(['new-file', 'new-folder']));
        }
      });

      it('areNotOffered_onARowThatStandsForNoDirectory_orOnASelection', () => {
        const solutionFolder: SolutionRow = makeRow({ key: '/Core', kind: 'folder' });
        const logical: SolutionRow = makeRow({ key: 'linked', kind: 'item-folder', path: null });

        expect(menuIds(solutionFolder)).not.toContain('new-file');
        expect(menuIds(logical)).not.toContain('new-file');

        component.onRowSelect({ row: treeRow(folder), mode: 'replace' });
        component.onRowSelect({ row: treeRow(file), mode: 'toggle' });
        expect(menuIds(file)).not.toContain('new-file');
      });

      it('newFile_onAProject_showsAPlaceholderFirstBeneathIt_toBeNamed', () => {
        component.onContextAction({ itemId: 'new-file', row: treeRow(project) });

        expect(shownKeys()).toEqual(['a', placeholder, 'sub', 'g']);
        expect((component as unknown as { editingKey: () => string | null }).editingKey()).toBe(
          placeholder,
        );
      });

      it('newFolder_onAClosedFolder_opensItFirst', () => {
        component.onContextAction({ itemId: 'new-folder', row: treeRow(folder) });

        expect(solution.expanded).toEqual([folder]);
        expect(shownKeys()).toEqual(['a', 'sub', placeholder, 'g']);
      });

      it('newFile_onAFile_goesAlongsideIt_beneathWhatHoldsTheFile', async () => {
        const create: MockInstance<Workspace['createFile']> = vi
          .spyOn(TestBed.inject(Workspace), 'createFile')
          .mockResolvedValue({ success: true, path: '/root/A/h.cs' });
        component.onContextAction({ itemId: 'new-file', row: treeRow(file) });

        expect(shownKeys()).toEqual(['a', placeholder, 'sub', 'g']);
        await component.commitRename({
          row: { ...treeRow(file), id: placeholder },
          value: 'h.cs',
        });

        expect(create).toHaveBeenCalledWith('/root/A', 'h.cs');
        expect(opener.opened).toEqual(['/root/A/h.cs']);
        expect(component.creating()).toBeNull();
        expect(shownKeys()).toEqual(['a', 'sub', 'g']);
      });

      it('newFolder_named_createsIt_andShowsItThoughItsProjectListsNothingInIt', async () => {
        const create: MockInstance<Workspace['createFolder']> = vi
          .spyOn(TestBed.inject(Workspace), 'createFolder')
          .mockResolvedValue({ success: true, path: '/root/A/Sub/Models' });
        component.onContextAction({ itemId: 'new-folder', row: treeRow(folder) });

        await component.commitRename({
          row: { ...treeRow(folder), id: placeholder },
          value: 'Models',
        });

        expect(create).toHaveBeenCalledWith('/root/A/Sub', 'Models');
        expect(solution.createdFolders).toEqual(['/root/A/Sub/Models']);
        expect(opener.opened).toEqual([]);
      });

      it('aCreateThatFails_isReported', async () => {
        vi.spyOn(TestBed.inject(Workspace), 'createFile').mockResolvedValue({
          success: false,
          error: 'A file named “g.cs” already exists.',
        });
        component.onContextAction({ itemId: 'new-file', row: treeRow(project) });

        await component.commitRename({
          row: { ...treeRow(project), id: placeholder },
          value: 'g.cs',
        });

        expect(notifications.notified).toEqual([
          expect.objectContaining({
            title: 'Could not create file',
            detail: 'A file named “g.cs” already exists.',
          }),
        ]);
        expect(opener.opened).toEqual([]);
      });

      it('areNotOffered_onAFile_whoseHolderStandsForAnotherDirectory', () => {
        // A linked file: it shows beneath the project, but lies somewhere else.
        const linked: SolutionRow = makeRow({
          key: 'linked',
          label: 'Shared.cs',
          kind: 'file',
          depth: 1,
          path: '/root/Shared/Shared.cs',
        });
        solution.rows.set([project, linked]);
        fixture.detectChanges();

        expect(menuIds(linked)).not.toContain('new-file');
        expect(menuIds(linked)).not.toContain('new-folder');
      });

      it('aCreate_whoseHolderLeavesTheTree_isAbandoned', async () => {
        component.onContextAction({ itemId: 'new-file', row: treeRow(folder) });
        expect(component.creating()).not.toBeNull();

        solution.rows.set([project, file]);
        fixture.detectChanges();
        await fixture.whenStable();

        expect(component.creating()).toBeNull();
      });

      it('rename_begunWhileACreateIsOpen_takesItsPlace', () => {
        component.onContextAction({ itemId: 'new-file', row: treeRow(project) });

        component.onContextAction({ itemId: 'rename', row: treeRow(file) });

        expect(component.creating()).toBeNull();
        expect((component as unknown as { editingKey: () => string | null }).editingKey()).toBe(
          'g',
        );
      });

      it('aDeleteThatFails_checksWhetherACreatedFolderIsStillThere', async () => {
        vi.spyOn(TestBed.inject(Workspace), 'delete').mockResolvedValue({
          success: false,
          error: 'No such file or directory.',
        });
        component.onContextAction({ itemId: 'delete', row: treeRow(folder) });

        await component.confirmDelete();

        expect(solution.pruned).toEqual(['/root/A/Sub']);
        expect(solution.forgottenFolders).toEqual([]);
      });

      it('cancelling_removesThePlaceholder_andCreatesNothing', () => {
        const create: MockInstance<Workspace['createFile']> = vi.spyOn(
          TestBed.inject(Workspace),
          'createFile',
        );
        component.onContextAction({ itemId: 'new-file', row: treeRow(project) });

        component.cancelRename();

        expect(shownKeys()).toEqual(['a', 'sub', 'g']);
        expect(create).not.toHaveBeenCalled();
      });

      it('deletingAFolder_stopsShowingItAsCreated', async () => {
        vi.spyOn(TestBed.inject(Workspace), 'delete').mockResolvedValue({
          success: true,
          trashed: true,
        });
        component.onContextAction({ itemId: 'delete', row: treeRow(folder) });

        await component.confirmDelete();

        expect(solution.forgottenFolders).toEqual(['/root/A/Sub']);
      });
    });

    it('delete_asksFirst_thenDeletesEverySelectedFileThroughTheWorkspace', async () => {
      const remove: MockInstance<Workspace['delete']> = vi
        .spyOn(TestBed.inject(Workspace), 'delete')
        .mockResolvedValue({ success: true, trashed: true });
      const g: SolutionRow = makeRow({
        key: 'g',
        label: 'g.cs',
        kind: 'file',
        path: '/root/A/g.cs',
      });
      const h: SolutionRow = makeRow({
        key: 'h',
        label: 'h.cs',
        kind: 'file',
        path: '/root/A/h.cs',
      });
      solution.rows.set([g, h]);
      fixture.detectChanges();
      component.onRowSelect({ row: treeRow(g), mode: 'replace' });
      component.onRowSelect({ row: treeRow(h), mode: 'toggle' });

      component.onContextAction({ itemId: 'delete', row: treeRow(g) });
      expect(component.deleteTargets()).toEqual([g, h]);
      expect(remove).not.toHaveBeenCalled();
      await component.confirmDelete();

      expect(remove.mock.calls).toEqual([
        ['/root/A/g.cs', false],
        ['/root/A/h.cs', false],
      ]);
      expect(component.deleteTargets()).toBeNull();
    });

    it('aProjectOrASolutionFolder_isNeitherRenamedNorDeletedHere', () => {
      solution.model.set(model);

      expect(menuIds(makeRow({ kind: 'project', path: '/root/A/A.csproj' }))).not.toContain(
        'delete',
      );
      expect(menuIds(makeRow({ kind: 'project', path: '/root/A/A.csproj' }))).not.toContain(
        'rename',
      );
      expect(menuIds(makeRow({ kind: 'folder', path: null }))).not.toContain('delete');
    });

    it('anError_squigglesItsFile_andEveryRowLeadingToIt_toTheRoot (#1182 follow-up)', () => {
      TestBed.inject(Diagnostics).register({
        id: 'test',
        connect: (onChange: (diagnostics: readonly Diagnostic[]) => void): (() => void) => {
          onChange([
            {
              file: 'g.cs',
              message: 'CS0029',
              severity: 'error',
              line: 1,
              column: 1,
              source: 'csharp',
              documentId: null,
              path: '/root/A/g.cs',
              scope: 'workspace',
            },
          ]);
          return (): void => undefined;
        },
      });
      const rows: readonly SolutionRow[] = [
        makeRow({ key: 'root', kind: 'solution', path: null, scmPaths: ['/root'] }),
        makeRow({ key: 'folder', kind: 'folder', path: null, scmPaths: ['/root/A'] }),
        makeRow({ key: 'a', kind: 'project', path: '/root/A/A.csproj', scmPaths: ['/root/A'] }),
        makeRow({ key: 'g', kind: 'file', path: '/root/A/g.cs' }),
        makeRow({ key: 'b', kind: 'project', path: '/root/B/B.csproj', scmPaths: ['/root/B'] }),
      ];
      solution.model.set(model);
      solution.rows.set(rows);

      const squiggled: string[] = (
        component as unknown as { rows: () => readonly { id: string; squiggle?: boolean }[] }
      )
        .rows()
        .filter((tree: { squiggle?: boolean }): boolean => tree.squiggle === true)
        .map((tree: { id: string }): string => tree.id);

      expect(squiggled).toEqual(['root', 'folder', 'a', 'g']);
    });

    it('statusStrip_saysWhereTheSelectionIs_andWhatItIs', () => {
      const g: SolutionRow = makeRow({
        key: 'g',
        label: 'g.cs',
        kind: 'file',
        path: '/root/A/g.cs',
      });
      const h: SolutionRow = makeRow({
        key: 'h',
        label: 'h.cs',
        kind: 'file',
        path: '/root/A/h.cs',
      });
      solution.model.set(model);
      solution.rows.set([g, h]);
      const status: () => string[] = (): string[] => {
        fixture.detectChanges();
        return Array.from(
          (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
            'app-panel-status .panel-status__item',
          ),
        ).map((item: HTMLElement): string => (item.textContent ?? '').trim());
      };

      expect(status()).toEqual(['root']);
      component.onRowSelect({ row: treeRow(g), mode: 'replace' });
      expect(status()).toEqual(['root/A', 'g.cs']);
      component.onRowSelect({ row: treeRow(h), mode: 'toggle' });
      expect(status()).toEqual(['root/A', '2 selections']);
    });

    it('statusStrip_theSelectedFile_wearsItsFileIcon_andRedrawsWhenTheThemeChanges', () => {
      const g: SolutionRow = makeRow({ key: 'g', label: 'g.ts', kind: 'file', path: '/root/g.ts' });
      solution.model.set(model);
      solution.rows.set([g]);
      component.onRowSelect({ row: treeRow(g), mode: 'replace' });
      const icon: () => string | undefined = (): string | undefined => {
        fixture.detectChanges();
        return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
          'app-panel-status .panel-status__item--push i',
        )?.className;
      };
      const before: string | undefined = icon();

      theme.set(new UniformFileIconSet());

      expect([before, icon()]).toEqual([Icon.FILE_TYPESCRIPT.classList, THEME_ICON.classList]);
    });

    it('contextMenuFor_aSelectionOfFiles_offersWhatActsOnThemAll', () => {
      // #1048: two files selected; a solution folder (no path) in the selection leaves no menu.
      const g: SolutionRow = makeRow({ key: 'g', kind: 'file', path: '/root/A/g.cs' });
      const h: SolutionRow = makeRow({ key: 'h', kind: 'file', path: '/root/A/h.cs' });
      const group: SolutionRow = makeRow({ key: 'f', kind: 'folder', path: null });
      solution.model.set(model);
      solution.rows.set([g, h, group]);
      component.onRowSelect({ row: treeRow(g), mode: 'replace' });
      component.onRowSelect({ row: treeRow(h), mode: 'toggle' });

      expect(menuIds(g)).toEqual([
        'open',
        'copy-path',
        'copy-relative-path',
        'solution-menu.sep-exclude',
        'exclude',
        'solution-menu.sep-edit',
        'delete',
      ]);
      component.onContextAction({ itemId: 'copy-path', row: treeRow(h) });
      expect(copied).toEqual(['/root/A/g.cs\n/root/A/h.cs']);

      component.onRowSelect({ row: treeRow(group), mode: 'toggle' });
      expect(menuIds(g)).toEqual([]);
    });

    it('contextMenuFor_aFile_offersOpenAndThePathActions', () => {
      const ids: string[] = menuIds(makeRow({ kind: 'file', path: '/root/A/g.cs' }));
      expect(ids).toEqual([
        'open',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
        'solution-menu.sep-edit',
        'rename',
        'delete',
      ]);
    });

    it('contextMenuFor_aModifiedFile_offersShowDiff_andChoosingItOpensTheDiff', () => {
      vi.spyOn(TestBed.inject(WorkspaceGit), 'canShowDiff').mockImplementation(
        (path: string): boolean => path === '/root/A/g.cs',
      );
      const open: ReturnType<typeof vi.spyOn> = vi
        .spyOn(TestBed.inject(DiffOpener), 'openPath')
        .mockResolvedValue(null);
      const changed: SolutionRow = makeRow({ kind: 'file', path: '/root/A/g.cs' });

      expect(menuIds(changed)).toEqual([
        'open',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-vcs',
        'show-diff',
        'solution-menu.sep-exclude',
        'exclude',
        'solution-menu.sep-edit',
        'rename',
        'delete',
      ]);
      expect(menuIds(makeRow({ kind: 'file', path: '/root/A/h.cs' }))).not.toContain('show-diff');

      component.onContextAction({ itemId: 'show-diff', row: treeRow(changed) });
      expect(open).toHaveBeenCalledWith('/root/A/g.cs');
    });

    it('contextMenuFor_aProject_actsOnItsProjectFile_namedByThatFile', () => {
      // #1042: Revert on project "A" reverts A.csproj, and the confirmation must say so.
      const itemsFor: ReturnType<typeof vi.spyOn> = vi
        .spyOn(TestBed.inject(ExplorerVcsMenu), 'itemsFor')
        .mockReturnValue([]);

      menuIds(makeRow({ kind: 'project', label: 'A', path: '/root/A/A.csproj' }));
      menuIds(makeRow({ kind: 'item-folder', label: 'src', path: '/root/A/src' }));

      expect(itemsFor).toHaveBeenNthCalledWith(1, [
        { path: '/root/A/A.csproj', name: 'A.csproj', kind: 'file' },
      ]);
      expect(itemsFor).toHaveBeenNthCalledWith(2, [
        { path: '/root/A/src', name: 'src', kind: 'directory' },
      ]);
    });

    it('contextMenuFor_aProject_offersEditProjectFileRatherThanOpen', () => {
      const ids: string[] = menuIds(makeRow({ kind: 'project', path: '/root/A/A.csproj' }));
      expect(ids).toEqual([
        'new-file',
        'new-folder',
        'edit-project',
        'solution-menu.sep-paths',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
      ]);
    });

    it('contextMenuFor_theWorkspaceRoot_offersThePathActionsAgainstTheSolutionRoot', () => {
      // The root row is synthesised to head the tree and carries no path of its own, but it stands
      // for the root directory — and it is the one row every solution has.
      solution.model.set(model);
      expect(menuIds(makeRow({ kind: 'solution', path: null }))).toEqual([
        'copy-path',
        'copy-relative-path',
        'reveal',
      ]);
    });

    it('onContextAction_theWorkspaceRoot_revealsTheSolutionRoot', () => {
      solution.model.set(model);
      const row: SolutionRow = makeRow({ kind: 'solution', path: null });
      component.onContextAction({ itemId: 'reveal', row: treeRow(row) });

      expect(shell.revealed).toEqual(['/root']);
    });

    it('contextMenuFor_aSolutionFolder_offersNothingWhenItCannotBeRenamed', () => {
      // A solution folder is a grouping inside the solution file with no directory behind it, so a
      // path command would have to invent one. With no rename either, the tree suppresses the menu
      // rather than open it empty.
      solution.model.set(model);
      expect(menuIds(makeRow({ kind: 'folder', path: null }))).toEqual([]);
    });

    it('contextMenuFor_aSolutionFolder_offersRenameWhenTheProviderCanWriteIt', () => {
      solution.model.set(renameableModel());
      expect(menuIds(makeRow({ kind: 'folder', path: null }))).toEqual(['rename-folder']);
    });

    it('contextMenuFor_aSolutionFolder_stillOffersNoPathCommands', () => {
      // Rename is the only verb a folder with no directory can honestly carry.
      solution.model.set(renameableModel());
      const ids: string[] = menuIds(makeRow({ kind: 'folder', path: null }));

      expect(ids).not.toContain('copy-path');
      expect(ids).not.toContain('reveal');
    });

    it('contextMenuFor_aFolderInsideAProject_offersNoRename', () => {
      // The capability is about the solution file's groupings, not a project's real directories.
      solution.model.set(renameableModel());
      expect(menuIds(makeRow({ kind: 'item-folder', path: '/root/A/Sub' }))).not.toContain(
        'rename-folder',
      );
    });

    it('contextMenuFor_aFolderInsideAProject_offersThePathActionsAndNotOpen', () => {
      // A project's folder is a real directory, so the path commands are truthful on it. Open is not:
      // there is no document to open, and clicking the row expands it.
      solution.model.set(model);
      expect(menuIds(makeRow({ kind: 'item-folder', path: '/root/A/Sub' }))).toEqual([
        'new-file',
        'new-folder',
        'solution-menu.sep-paths',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
        'solution-menu.sep-edit',
        'rename',
        'delete',
      ]);
    });

    describe('excluded, hidden and ignored entries (#1252)', () => {
      const root: SolutionRow = makeRow({ key: 'root', kind: 'solution', path: null });
      const a: SolutionRow = makeRow({
        key: 'a',
        kind: 'project',
        depth: 1,
        expandable: true,
        expanded: true,
        path: '/root/A/A.csproj',
        scmPaths: ['/root/A/A.csproj', '/root/A'],
      });
      const g: SolutionRow = makeRow({ key: 'g', kind: 'file', depth: 2, path: '/root/A/g.cs' });
      const env: SolutionRow = makeRow({
        key: 'env',
        kind: 'file',
        depth: 2,
        path: '/root/A/.env',
      });
      const b: SolutionRow = makeRow({
        key: 'b',
        kind: 'project',
        depth: 1,
        path: '/root/B/B.csproj',
      });

      beforeEach(() => {
        solution.model.set(model);
        solution.rows.set([root, a, g, env, b]);
      });

      /**
       * Gets the keys of the rows the tree shows.
       * @returns Returns the keys.
       */
      function shown(): readonly string[] {
        return (component as unknown as { rows: () => readonly TreeRow[] })
          .rows()
          .map((row: TreeRow): string => row.id);
      }

      it('excludeAProject_excludesItsDirectory_andGreysItWhileHiddenThingsShow', async () => {
        component.onContextAction({ itemId: 'exclude', row: treeRow(a) });
        await fixture.whenStable();

        expect(TestBed.inject(ExplorerExclusions).paths()).toEqual(['A']);
        const rows: readonly TreeRow[] = (
          component as unknown as { rows: () => readonly TreeRow[] }
        ).rows();
        expect(rows.find((row: TreeRow): boolean => row.id === 'a')?.tone).toBe('muted');
        expect(rows.find((row: TreeRow): boolean => row.id === 'g')?.tone).toBe('muted');
        expect(menuIds(a)).toContain('include');
        expect(menuIds(g)).not.toContain('exclude');
      });

      it('showHiddenFilesOff_leavesOutExcludedProjectsWithTheirContents_andDotfiles', async () => {
        expect(shown()).toEqual(['root', 'a', 'g', 'env', 'b']);
        component.onContextAction({ itemId: 'exclude', row: treeRow(a) });
        await fixture.whenStable();

        component.onMoreAction('show-hidden');
        expect(shown()).toEqual(['root', 'b']);

        component.onContextAction({ itemId: 'include', row: treeRow(a) });
        await fixture.whenStable();
        expect(shown()).toEqual(['root', 'a', 'g', 'b']);
      });

      it('ignoredFilesHide_leavesOutWhatVersionControlIgnores', () => {
        vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockImplementation(
          (path: string): ExplorerScmState | null => (path === '/root/A/g.cs' ? 'ignored' : null),
        );
        TestBed.inject(Settings).set('workspaces.ignoredFiles', 'hidden');

        expect(shown()).toEqual(['root', 'a', 'env', 'b']);
        TestBed.inject(Settings).set('workspaces.ignoredFiles', 'greyed');
      });

      it('theRootAndASolutionFolder_cannotBeExcluded', () => {
        expect(menuIds(root)).not.toContain('exclude');
        expect(menuIds(makeRow({ kind: 'folder', path: null }))).not.toContain('exclude');
      });
    });

    it('contextMenuFor_aLogicalFolderInsideAProject_offersNothing', () => {
      // A folder that MSBuild Link metadata conjured stands for no directory, so it is as menu-less
      // as a solution folder — the whole point of carrying the path rather than inferring one.
      solution.model.set(model);
      expect(menuIds(makeRow({ kind: 'item-folder', path: null }))).toEqual([]);
    });

    it('onContextAction_aFolderInsideAProject_revealsItsOwnDirectory', () => {
      solution.model.set(model);
      const row: SolutionRow = makeRow({ kind: 'item-folder', path: '/root/A/Sub' });
      component.onContextAction({ itemId: 'reveal', row: treeRow(row) });

      expect(shell.revealed).toEqual(['/root/A/Sub']);
    });

    /**
     * Commits the folder being renamed with a name, as the tree reports it.
     * @param row The row the edit was made on.
     * @param value The trimmed name.
     * @returns Returns a promise that resolves once the rename has been attempted.
     */
    function commit(row: SolutionRow, value: string): Promise<void> {
      return component.commitRename({ row: treeRow(row), value });
    }

    it('onContextAction_rename_editsTheFoldersOwnRow', () => {
      solution.model.set(renameableModel());
      const row: SolutionRow = makeRow({ key: '/Core', kind: 'folder', label: 'Core', path: null });
      component.onContextAction({ itemId: 'rename-folder', row: treeRow(row) });

      // The row's field is seeded with the label, not blank: the common edit adjusts a word.
      expect(component.renameTarget()?.key).toBe('/Core');
      expect(component.renameTarget()?.label).toBe('Core');
    });

    it('commitRename_renamesTheFolderAndEndsTheEdit', async () => {
      solution.model.set(renameableModel());
      const row: SolutionRow = makeRow({ key: '/Core', kind: 'folder', label: 'Core', path: null });
      component.onContextAction({ itemId: 'rename-folder', row: treeRow(row) });
      await commit(row, 'Kernel');

      expect(solution.renames).toEqual([{ key: '/Core', name: 'Kernel' }]);
      expect(component.renameTarget()).toBeNull();
    });

    it('commitRename_forARowThatIsNotTheOneBeingEdited_doesNothing', async () => {
      solution.model.set(renameableModel());
      const row: SolutionRow = makeRow({ key: '/Core', kind: 'folder', label: 'Core', path: null });
      const other: SolutionRow = makeRow({
        key: '/Tests',
        kind: 'folder',
        label: 'Tests',
        path: null,
      });
      component.onContextAction({ itemId: 'rename-folder', row: treeRow(row) });
      await commit(other, 'Kernel');

      expect(solution.renames).toEqual([]);
      expect(component.renameTarget()?.key).toBe('/Core');
    });

    it('commitRename_aNameWithASlash_isRefusedBeforeTheWrite', async () => {
      // A slash would nest the folder under a new one rather than rename it.
      solution.model.set(renameableModel());
      const row: SolutionRow = makeRow({ key: '/Core', kind: 'folder', label: 'Core', path: null });
      component.onContextAction({ itemId: 'rename-folder', row: treeRow(row) });
      await commit(row, 'Core/Kernel');

      expect(solution.renames).toEqual([]);
      expect(notifications.notified).toEqual([
        {
          severity: 'error',
          title: 'Could not rename folder',
          detail: 'A folder name cannot contain a slash.',
        },
      ]);
    });

    it('commitRename_aRefusedRename_reportsTheReason', async () => {
      // A refusal is the main process's answer, not something the field can pre-empt: the edit ends
      // and says why, rather than holding the user over a box that does not name the objection.
      solution.model.set(renameableModel());
      solution.renameResult = { success: false, error: "A folder named 'Tests' is already here." };
      const row: SolutionRow = makeRow({ key: '/Core', kind: 'folder', label: 'Core', path: null });
      component.onContextAction({ itemId: 'rename-folder', row: treeRow(row) });
      await commit(row, 'Tests');

      expect(notifications.notified).toEqual([
        {
          severity: 'error',
          title: 'Could not rename folder',
          detail: "A folder named 'Tests' is already here.",
        },
      ]);
      expect(component.renameTarget()).toBeNull();
    });

    it('cancelRename_endsTheEditWithoutRenaming', () => {
      solution.model.set(renameableModel());
      const row: SolutionRow = makeRow({ key: '/Core', kind: 'folder', label: 'Core', path: null });
      component.onContextAction({ itemId: 'rename-folder', row: treeRow(row) });
      component.cancelRename();

      expect(component.renameTarget()).toBeNull();
      expect(solution.renames).toEqual([]);
    });

    it('onContextAction_open_opensThePathAndSelectsTheRow', () => {
      const row: SolutionRow = makeRow({ key: 'k', kind: 'file', path: '/root/A/g.cs' });
      component.onContextAction({ itemId: 'open', row: treeRow(row) });

      expect(opener.opened).toEqual(['/root/A/g.cs']);
      expect(solution.selectedKey()).toBe('k');
    });

    /**
     * The project the capability-action tests act on, and a model that holds it.
     */
    const project: ProjectEntry = { name: 'A', path: '/root/A/A.csproj' };

    /**
     * Builds a model declaring the given actions and holding the fixture project.
     * @param actions The actions the project system declares.
     * @returns Returns the model.
     */
    function modelDeclaring(...actions: readonly ProjectAction[]): ProjectModel {
      return {
        ...model,
        projects: [project],
        capabilities: { ...model.capabilities, actions },
      };
    }

    it('contextMenuFor_aProject_offersOnlyTheVerbsDeclaredAndNarrowable', () => {
      // Two independent gates: the project system declares build/test/publish, but the toolchain can
      // only aim build and test at one project — so publish is omitted rather than shown and widened.
      solution.model.set(modelDeclaring('build', 'test', 'publish'));
      builds.supported.add('build');
      builds.supported.add('test');

      expect(menuIds(makeRow({ kind: 'project', path: project.path }))).toEqual([
        'new-file',
        'new-folder',
        'edit-project',
        'project-action.sep',
        'project-action:build',
        'project-action:test',
        'solution-menu.sep-paths',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
      ]);
    });

    it('contextMenuFor_aProject_offersNoVerbsWhenTheToolchainCannotNarrowAny', () => {
      // Go declares Build, but models one project per root — a per-project Build would be the
      // workspace build wearing a project's name, so the menu offers none at all.
      solution.model.set(modelDeclaring('build'));

      expect(menuIds(makeRow({ kind: 'project', path: project.path }))).toEqual([
        'new-file',
        'new-folder',
        'edit-project',
        'solution-menu.sep-paths',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
      ]);
    });

    it('contextMenuFor_aFile_offersNoVerbsHoweverCapableTheToolchainIs', () => {
      solution.model.set(modelDeclaring('build'));
      builds.supported.add('build');

      expect(menuIds(makeRow({ kind: 'file', path: '/root/A/g.cs' }))).toEqual([
        'open',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
        'solution-menu.sep-edit',
        'rename',
        'delete',
      ]);
    });

    it('contextMenuFor_aProjectMissingFromTheModel_offersNoVerbs', () => {
      // The verbs address the model's own project entry, so a row that resolves to none has nothing
      // to aim at — a stale row after a reload, rather than a project the menu can act on.
      solution.model.set(modelDeclaring('build'));
      builds.supported.add('build');

      expect(menuIds(makeRow({ kind: 'project', path: '/root/Gone/Gone.csproj' }))).toEqual([
        'new-file',
        'new-folder',
        'edit-project',
        'solution-menu.sep-paths',
        'copy-path',
        'copy-relative-path',
        'reveal',
        'solution-menu.sep-exclude',
        'exclude',
      ]);
    });

    it('contextMenuFor_aProject_rulesOffTheVerbsFromTheFileCommands', () => {
      solution.model.set(modelDeclaring('build', 'clean'));
      builds.supported.add('build');
      builds.supported.add('clean');
      const items: readonly MenuItem[] = component.contextMenuFor(
        treeRow(makeRow({ kind: 'project', path: project.path })),
      );
      const separators: readonly MenuItem[] = items.filter(
        (item: MenuItem): boolean => item.separator === true,
      );

      // One rule, standing on its own between Edit Project File and the verbs — a separator replaces
      // the item it is on rather than decorating it, so a flagged Build would be a rule and no Build.
      // The second rule heads the path commands, and the third Exclude, at the end.
      expect(separators).toHaveLength(3);
      expect(items[3]).toBe(separators[0]);
      expect(items[4].id).toBe('project-action:build');
    });

    it('contextMenuFor_aProjectWithNoOfferableVerbs_addsNoStrandedSeparator', () => {
      solution.model.set(modelDeclaring('build'));

      expect(
        component
          .contextMenuFor(treeRow(makeRow({ kind: 'project', path: project.path })))
          .filter((item: MenuItem): boolean => item.separator === true)
          .map((item: MenuItem): string => item.id),
      ).toEqual(['solution-menu.sep-paths', 'solution-menu.sep-exclude']);
    });

    it('onContextAction_aVerb_runsItAgainstThatProjectAloneAndSelectsTheRow', () => {
      solution.model.set(modelDeclaring('build'));
      builds.supported.add('build');
      const row: SolutionRow = makeRow({ key: 'k', kind: 'project', path: project.path });
      component.onContextAction({ itemId: 'project-action:build', row: treeRow(row) });

      expect(builds.actions).toEqual([{ action: 'build', options: { project, restart: false } }]);
      expect(solution.selectedKey()).toBe('k');
    });

    it('onContextAction_aVerb_asksBeforeTakingOverABusyBuildTerminal', () => {
      solution.model.set(modelDeclaring('build'));
      builds.supported.add('build');
      builds.buildBusy.set(true);
      const row: SolutionRow = makeRow({ kind: 'project', path: project.path });
      component.onContextAction({ itemId: 'project-action:build', row: treeRow(row) });

      // Nothing dispatched: a running build is never stopped without the user saying so.
      expect(builds.actions).toEqual([]);

      component.confirmProjectActionRestart();
      expect(builds.actions).toEqual([{ action: 'build', options: { project, restart: true } }]);
    });

    it('cancelProjectActionRestart_leavesTheRunningBuildAlone', () => {
      solution.model.set(modelDeclaring('build'));
      builds.supported.add('build');
      builds.buildBusy.set(true);
      const row: SolutionRow = makeRow({ kind: 'project', path: project.path });
      component.onContextAction({ itemId: 'project-action:build', row: treeRow(row) });
      component.cancelProjectActionRestart();

      expect(builds.actions).toEqual([]);

      // The prompt is spent: confirming afterwards must not resurrect the discarded request.
      component.confirmProjectActionRestart();
      expect(builds.actions).toEqual([]);
    });

    it('onContextAction_averbThatIsNotOffered_doesNothing', () => {
      solution.model.set(modelDeclaring('build'));
      builds.supported.add('build');
      const row: SolutionRow = makeRow({ kind: 'project', path: project.path });
      component.onContextAction({ itemId: 'project-action:nonsense', row: treeRow(row) });

      expect(builds.actions).toEqual([]);
    });

    it('onContextAction_editProject_opensTheProjectFileItself', () => {
      const row: SolutionRow = makeRow({ kind: 'project', path: '/root/A/A.csproj' });
      component.onContextAction({ itemId: 'edit-project', row: treeRow(row) });

      expect(opener.opened).toEqual(['/root/A/A.csproj']);
    });

    it('onContextAction_copyPath_copiesTheAbsolutePath', () => {
      const row: SolutionRow = makeRow({ kind: 'file', path: '/root/A/g.cs' });
      component.onContextAction({ itemId: 'copy-path', row: treeRow(row) });

      expect(copied).toEqual(['/root/A/g.cs']);
    });

    it('onContextAction_copyRelativePath_copiesItRelativeToTheSolutionRoot', () => {
      solution.model.set(model);
      const row: SolutionRow = makeRow({ kind: 'file', path: '/root/A/g.cs' });
      component.onContextAction({ itemId: 'copy-relative-path', row: treeRow(row) });

      expect(copied).toEqual(['A/g.cs']);
    });

    it('onContextAction_copyRelativePath_whenOutsideTheRoot_fallsBackToTheAbsolutePath', () => {
      // Project systems allow linked files from outside the tree; there is no relative form to give.
      solution.model.set(model);
      const row: SolutionRow = makeRow({ kind: 'file', path: '/elsewhere/shared.cs' });
      component.onContextAction({ itemId: 'copy-relative-path', row: treeRow(row) });

      expect(copied).toEqual(['/elsewhere/shared.cs']);
    });

    it('onContextAction_reveal_revealsThePathInTheFileManager', () => {
      const row: SolutionRow = makeRow({ kind: 'file', path: '/root/A/g.cs' });
      component.onContextAction({ itemId: 'reveal', row: treeRow(row) });

      expect(shell.revealed).toEqual(['/root/A/g.cs']);
    });

    it('onContextAction_aRowWithNoPath_doesNothing', () => {
      component.onContextAction({ itemId: 'reveal', row: treeRow(makeRow({ path: null })) });

      expect(shell.revealed).toEqual([]);
      expect(copied).toEqual([]);
    });
  });

  describe('toolbar overflow', () => {
    /**
     * Reads the rows of the Options submenu.
     * @returns Returns the submenu's rows, or an empty list when there is no Options row.
     */
    function optionsChildren(): readonly MenuItem[] {
      return (
        component.moreItems().find((item: MenuItem): boolean => item.id === 'options')?.children ??
        []
      );
    }

    /**
     * Reads the checked state of each row in the Options submenu, keyed by its action id.
     * @returns Returns the checked state per action.
     */
    function checkedById(): Record<string, boolean | undefined> {
      return Object.fromEntries(
        optionsChildren().map((item: MenuItem): [string, boolean | undefined] => [
          item.id,
          item.checked,
        ]),
      );
    }

    it('onMoreAction_followFocusedDocument_togglesFollowing', () => {
      expect(solution.followsActiveDocument()).toBe(true);
      component.onMoreAction('follow-active');
      expect(solution.followsActiveDocument()).toBe(false);
    });

    it('onMoreAction_showGitStatus_togglesTheBadges', () => {
      component.onMoreAction('git-status');
      expect(solution.showsGitStatus()).toBe(false);
    });

    it('onMoreAction_openInFileManager_opensTheSolutionRootItself', () => {
      // Opening, not revealing: revealing the root would show it selected inside whatever directory
      // happens to contain the workspace, rather than showing the root's own contents.
      solution.model.set(model);
      component.onMoreAction('open-root');

      expect(shell.opened).toEqual(['/root']);
      expect(shell.revealed).toEqual([]);
    });

    it('onMoreAction_openInFileManager_withNoModel_doesNothing', () => {
      component.onMoreAction('open-root');
      expect(shell.opened).toEqual([]);
    });

    it('onMoreAction_reloadSolution_rebuildsFromDisk', () => {
      component.onMoreAction('reload');
      expect(solution.refreshCount).toBe(1);
    });

    it('moreItems_gathersTheStandingSwitchesUnderOptions', () => {
      // The top level holds only commands — things that happen once when chosen. The two switches,
      // which describe how the panel behaves from now on, live one level down.
      expect(component.moreItems().map((item: MenuItem): string => item.id)).toEqual([
        'options',
        'open-root',
        'reload',
      ]);
      expect(optionsChildren().map((item: MenuItem): string => item.id)).toEqual([
        'follow-active',
        'git-status',
        'collapse-empty-folders',
        'nest-files',
        'show-hidden',
      ]);
    });

    it('moreItems_theSwitches_carryTheirLiveCheckedState', () => {
      // Recomputed from the model rather than fixed, so a box read on opening the menu is current.
      expect(checkedById()).toEqual({
        'follow-active': true,
        'git-status': true,
        'collapse-empty-folders': false,
        'nest-files': true,
        'show-hidden': true,
      });

      solution.followsActiveDocument.set(false);

      expect(checkedById()).toEqual({
        'follow-active': false,
        'git-status': true,
        'collapse-empty-folders': false,
        'nest-files': true,
        'show-hidden': true,
      });
    });

    it('moreItems_areAllPlainRows', () => {
      // `active` renders as the accent marking the chosen row of a pick-one list. These are ordinary
      // commands and independent switches, so none of them claims to be a selection — the switches
      // say so with a checkbox instead.
      const rows: readonly MenuItem[] = [...component.moreItems(), ...optionsChildren()];
      expect(rows.every((item: MenuItem): boolean => item.active === undefined)).toBe(true);
    });

    it('moreItems_theCommands_areNotCheckboxes', () => {
      // `checked` is what makes a row a switch, so a command must leave it undefined: an unchecked
      // box beside "Reload Solution" would claim it has an off state.
      const commands: readonly MenuItem[] = component
        .moreItems()
        .filter((item: MenuItem): boolean => item.children === undefined);
      expect(commands.every((item: MenuItem): boolean => item.checked === undefined)).toBe(true);
    });

    it('rows_colourAChangedPath_inItsSourceControlTone', () => {
      // #860: colour, not a letter — a modified file reads in the warning tone.
      vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockReturnValue('modified');
      solution.model.set(model);
      solution.rows.set([makeRow({ kind: 'file', path: '/root/A/g.cs' })]);
      solution.showsGitStatus.set(true);
      fixture.detectChanges();

      const row: Element | null = (fixture.nativeElement as HTMLElement).querySelector('.tree-row');
      expect(row?.classList.contains('tree-row--tone-warning')).toBe(true);
      expect(row?.getAttribute('title')).toBe('Modified');
    });

    it('rows_whenGitStatusHidden_areNotColoured', () => {
      vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockReturnValue('modified');
      solution.model.set(model);
      solution.rows.set([makeRow({ kind: 'file', path: '/root/A/g.cs' })]);
      solution.showsGitStatus.set(false);
      fixture.detectChanges();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector('[class*="tree-row--tone-"]'),
      ).toBeNull();
    });

    /**
     * Renders a single row with version control reporting the given states by path.
     * @param row The row to render.
     * @param states The state of each changed path; any other path is unchanged.
     * @returns Returns the rendered row element.
     */
    function renderWithStates(
      row: SolutionRow,
      states: Readonly<Record<string, ExplorerScmState>>,
    ): Element | null {
      vi.spyOn(TestBed.inject(WorkspaceGit), 'stateFor').mockImplementation(
        (path: string): ExplorerScmState | null => states[path] ?? null,
      );
      solution.model.set(model);
      solution.rows.set([row]);
      solution.showsGitStatus.set(true);
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector('.tree-row');
    }

    it('rows_aProjectWithChangesInItsDirectory_readsAsContainingChanges', () => {
      // The project row opens its project file but stands for the whole project.
      const row: Element | null = renderWithStates(
        makeRow({
          kind: 'project',
          path: '/root/A/A.csproj',
          scmPaths: ['/root/A/A.csproj', '/root/A'],
        }),
        { '/root/A': 'contains' },
      );

      expect(row?.classList.contains('tree-row--tone-info')).toBe(true);
    });

    it('rows_aProjectWhoseProjectFileChanged_readsAsModified', () => {
      const row: Element | null = renderWithStates(
        makeRow({
          kind: 'project',
          path: '/root/A/A.csproj',
          scmPaths: ['/root/A/A.csproj', '/root/A'],
        }),
        { '/root/A/A.csproj': 'modified', '/root/A': 'contains' },
      );

      expect(row?.classList.contains('tree-row--tone-warning')).toBe(true);
    });

    it('rows_theSolutionRoot_readsTheWorkspaceRoot', () => {
      const row: Element | null = renderWithStates(
        makeRow({ kind: 'solution', path: null, scmPaths: ['/root'] }),
        { '/root': 'contains' },
      );

      expect(row?.classList.contains('tree-row--tone-info')).toBe(true);
    });

    it('rows_aSolutionFolder_containsChangesWhenAProjectBeneathItHasAny', () => {
      const row: Element | null = renderWithStates(
        makeRow({ kind: 'folder', path: null, scmPaths: ['/root/A', '/root/B'] }),
        { '/root/B': 'untracked' },
      );

      // A summary, as a folder in the File Explorer is — not the project's own state.
      expect(row?.classList.contains('tree-row--tone-info')).toBe(true);
    });

    it('rows_aSolutionFolder_withOnlyIgnoredProjects_isNotColoured', () => {
      const row: Element | null = renderWithStates(
        makeRow({ kind: 'folder', path: null, scmPaths: ['/root/A'] }),
        { '/root/A': 'ignored' },
      );

      expect(row?.className).not.toContain('tree-row--tone-');
    });
  });

  it('iconFor_whileAFolderIsStillWaiting_isStillAPlainFolder', () => {
    // A folder waiting on its projects used to read as a DASHED folder, which said the wrong thing —
    // it is the same folder, it just has not arrived — and made the tree change shape twice per
    // project as each one loaded in turn. Not-ready is carried by the row's disabled state now.
    expect(component.iconFor(makeRow({ kind: 'folder', loading: true, pending: true }))).toBe(
      Icon.DIRECTORY,
    );
    expect(
      component.iconFor(makeRow({ kind: 'folder', expanded: true, loading: true, pending: true })),
    ).toBe(Icon.FOLDER_OPEN);
  });

  it('iconFor_resolvesByKindAndExpansion', () => {
    expect(component.iconFor(makeRow({ kind: 'solution' }))).toBe(Icon.SOLUTION_EXPLORER);
    expect(component.iconFor(makeRow({ kind: 'project' }))).toBe(Icon.PROJECT);
    expect(component.iconFor(makeRow({ kind: 'folder', expanded: true }))).toBe(Icon.FOLDER_OPEN);
    expect(component.iconFor(makeRow({ kind: 'folder', expanded: false }))).toBe(Icon.DIRECTORY);
    expect(component.iconFor(makeRow({ kind: 'file', label: 'a.ts' }))).toBe(Icon.FILE_TYPESCRIPT);
    expect(component.iconFor(makeRow({ kind: 'file', label: 'a.cs' }))).toBe(Icon.FILE);
  });

  it('iconFor_whenAFolderIsOnDisk_resolvesByExpansion', () => {
    expect(component.iconFor(makeRow({ kind: 'item-folder', expanded: true }))).toBe(
      Icon.FOLDER_OPEN,
    );
    expect(component.iconFor(makeRow({ kind: 'item-folder', expanded: false }))).toBe(
      Icon.DIRECTORY,
    );
  });

  it('iconFor_whenAProjectFile_keepsItsProjectFileIcon', () => {
    expect(component.iconFor(makeRow({ kind: 'file', label: 'App.csproj' }))).toBe(Icon.FILE_JSON);
    expect(component.iconFor(makeRow({ kind: 'file', label: 'Build.props' }))).toBe(Icon.FILE_JSON);
  });

  it('iconFor_whenAFileTheFileExplorerKnows_drawsItTheSame', () => {
    expect(component.iconFor(makeRow({ kind: 'file', label: 'site.css' }))).toBe(
      Icon.FILE_STYLESHEET,
    );
    expect(component.iconFor(makeRow({ kind: 'file', label: '.editorconfig' }))).toBe(
      Icon.FILE_HIDDEN,
    );
  });

  it('iconFor_whenAThemeIsChosen_drawsFilesAndFoldersOnDiskFromIt', () => {
    theme.set(new UniformFileIconSet());

    expect([
      component.iconFor(makeRow({ kind: 'file', label: 'a.ts' })),
      component.iconFor(makeRow({ kind: 'item-folder' })),
    ]).toEqual([THEME_ICON, THEME_ICON]);
  });

  it('iconFor_whenAThemeIsChosen_keepsStudiosIconsForWhatIsNotOnDisk', () => {
    theme.set(new UniformFileIconSet());

    expect([
      component.iconFor(makeRow({ kind: 'solution' })),
      component.iconFor(makeRow({ kind: 'project' })),
      component.iconFor(makeRow({ kind: 'folder' })),
    ]).toEqual([Icon.SOLUTION_EXPLORER, Icon.PROJECT, Icon.DIRECTORY]);
  });
});
