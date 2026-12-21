import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MenuItem } from '@shared/angular/components/menu/menu';
import { Settings } from '@shared/angular/services/settings/settings';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { TreeRow } from '@shared/angular/components/tree-view/tree-view';
import { Icon } from '@shared/angular/icons/icon';
import {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpOutcome,
  ResolvedHttpRequest,
} from '@shared/api/api-client-types';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { ApiEnvironmentEditor } from '../../api-environment-editor/api-environment-editor';
import { ApiHttp } from '../../api-http/api-http';
import { ApiPrompts } from '../../api-prompts/api-prompts';
import { ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiTreeState } from '../../api-tree-state/api-tree-state';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { ApiImports } from '../../api-imports/api-imports';
import { ApiRunner } from '../../api-runner/api-runner';
import { ApiExplorerPanel } from './api-explorer-panel';
import type { ApiDotenv } from '@shared/api/api-dotenv';

/**
 * A stand-in engine, so the panel's tests never reach a socket.
 */
class FakeHttp {
  /**
   * Resolves an empty response for any send.
   * @returns Returns a stubbed outcome.
   */
  public send(): Promise<HttpOutcome> {
    return Promise.resolve({
      kind: 'response',
      id: '',
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '',
      sizeBytes: 0,
      finalUrl: '',
      redirected: false,
      timings: { firstByteMs: 0, totalMs: 0 },
    } as HttpOutcome);
  }

  /**
   * Records nothing: no test cancels.
   */
  public cancel(): void {
    // Intentionally empty.
  }
  /**
   * Finds no .env file: there is none beside a test's document.
   * @returns Returns that there is none.
   */
  public dotenv(): Promise<ApiDotenv> {
    return Promise.resolve({ found: false, entries: {} });
  }

  /**
   * Never called; present so the fake satisfies the client's shape.
   * @param request The resolved request.
   * @returns Returns the request, unused.
   */
  public resolve(request: ResolvedHttpRequest): ResolvedHttpRequest {
    return request;
  }
}

describe('ApiExplorerPanel', () => {
  let component: ApiExplorerPanel;
  let fixture: ComponentFixture<ApiExplorerPanel>;
  let workspace: ApiWorkspace;
  let revealed: string[];

  /**
   * Reads the panel's protected members, which are what the template binds to.
   */
  interface PanelInternals {
    readonly rows: () => readonly TreeRow[];
    readonly query: { set: (value: string) => void };
    readonly moreItems: () => readonly MenuItem[];
    expandAll(): void;
    collapseAll(): void;
    onMoreAction(id: string): void;
    onRowClick(row: TreeRow): void;
  }

  /**
   * Gets the panel's internals for assertion.
   * @returns Returns the panel, typed to its protected surface.
   */
  function panel(): PanelInternals {
    return component as unknown as PanelInternals;
  }

  /**
   * Gets the labels of the rendered rows, in order.
   * @returns Returns each row's label.
   */
  function labels(): string[] {
    return panel()
      .rows()
      .map((row: TreeRow): string => (row.data as { label: string }).label);
  }

  beforeEach(async () => {
    globalThis.localStorage?.clear();
    revealed = [];
    await TestBed.configureTestingModule({
      imports: [ApiExplorerPanel],
      providers: [
        ApiWorkspace,
        ApiPrompts,
        ApiEnvironmentEditor,
        ApiImports,
        { provide: ApiHttp, useClass: FakeHttp },
        { provide: DockReveal, useValue: { open: (id: string): number => revealed.push(id) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ApiExplorerPanel);
    component = fixture.componentInstance;
    workspace = TestBed.inject(ApiWorkspace);
    fixture.componentRef.setInput('panel', {
      id: 'apis',
      title: 'API Explorer',
      icon: Icon.API_EXPLORER,
      role: 'tool',
      component: ApiExplorerPanel,
    } satisfies DockPanel);
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('render_wearsTheSharedExplorerToolbar', () => {
    const element: HTMLElement = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('app-explorer-toolbar')).not.toBeNull();
    // Search, expand-all, collapse-all and the more-actions menu, exactly as the Solution Explorer.
    expect(element.querySelector('app-text-field[kind="search"]')).not.toBeNull();
    expect(element.querySelectorAll('app-explorer-toolbar app-button')).toHaveLength(3);
  });

  it('moreItems_offersTheFourAddCommands_importFromFile_andForgettingSecrets', () => {
    expect(
      panel()
        .moreItems()
        .filter((item: MenuItem): boolean => item.separator !== true)
        .map((item: MenuItem): string => item.label),
    ).toEqual([
      'New Collection',
      'New Folder',
      'New Environment',
      'New Request',
      'Import from File…',
      "Forget This Document's Secrets…",
    ]);
  });

  it('onMoreAction_forgetSecrets_asksTheWorkspaceToForgetThem (#1665)', () => {
    const forget: ReturnType<typeof vi.spyOn> = vi
      .spyOn(TestBed.inject(ApiWorkspace), 'forgetSecrets')
      .mockResolvedValue(0);

    panel().onMoreAction('forget-secrets');

    expect(forget).toHaveBeenCalledOnce();
  });

  it('onMoreAction_importFile_startsAnImport', () => {
    const imports: ApiImports = TestBed.inject(ApiImports);
    const started: ReturnType<typeof vi.spyOn> = vi
      .spyOn(imports, 'importFile')
      .mockResolvedValue(null);

    panel().onMoreAction('import-file');

    expect(started).toHaveBeenCalledOnce();
  });

  it('moreItems_whenThereIsNoCollection_disablesNewRequestRatherThanHidingIt', () => {
    for (const folder of workspace.folders()) {
      workspace.removeFolder(folder.id);
    }
    fixture.detectChanges();

    const request: MenuItem | undefined = panel()
      .moreItems()
      .find((item: MenuItem): boolean => item.label === 'New Request');
    expect(request?.disabled).toBe(true);
  });

  it('onMoreAction_newCollection_raisesTheSharedDialogRatherThanAddingOneOutright', () => {
    const prompts: ApiPrompts = TestBed.inject(ApiPrompts);
    const before: number = workspace.folders().length;

    panel().onMoreAction('new-collection');
    fixture.detectChanges();

    // The dialog is the view's, so the menu and the ribbon's New group raise the same one.
    expect(prompts.collectionOpen()).toBe(true);
    expect(workspace.folders()).toHaveLength(before);
  });

  it('onMoreAction_newEnvironment_raisesTheSharedDialog', () => {
    const prompts: ApiPrompts = TestBed.inject(ApiPrompts);

    panel().onMoreAction('new-environment');
    fixture.detectChanges();

    expect(prompts.environmentOpen()).toBe(true);
  });

  it('collectionAddedElsewhere_isUnfoldedAndSelected', () => {
    const prompts: ApiPrompts = TestBed.inject(ApiPrompts);

    // Added through the ribbon's dialog rather than this panel: it must still arrive open, or it
    // reads as though nothing happened.
    prompts.promptCollection();
    prompts.collectionName.set('Orders');
    const created: ApiFolder | null = prompts.confirmCollection();
    workspace.addRequest(created!.id, { name: 'List orders' });
    fixture.detectChanges();

    expect(labels()).toContain('List orders');
  });

  it('collapseAll_thenExpandAll_foldsAndUnfoldsEveryBranch', () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    workspace.addRequest(collection.id, { name: 'List orders' });
    fixture.detectChanges();

    panel().collapseAll();
    fixture.detectChanges();
    expect(labels()).not.toContain('List orders');

    panel().expandAll();
    fixture.detectChanges();
    expect(labels()).toContain('List orders');
    expect(labels()).toContain('Environments');
  });

  it('query_filtersToMatchingRowsAndShowsThemWithoutUnfolding', () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    workspace.addRequest(collection.id, { name: 'List orders' });
    workspace.addRequest(collection.id, { name: 'Delete order' });
    panel().collapseAll();
    fixture.detectChanges();

    panel().query.set('list');
    fixture.detectChanges();

    // The match is visible even though its collection is folded, and its collection is shown with it.
    expect(labels()).toContain('List orders');
    expect(labels()).toContain('Orders');
    expect(labels()).not.toContain('Delete order');
  });

  it('query_whenACollectionMatches_bringsItsRequestsWithIt', () => {
    const collection: ApiFolder = workspace.addCollection('Orders');
    workspace.addRequest(collection.id, { name: 'Anything' });
    fixture.detectChanges();

    panel().query.set('orders');
    fixture.detectChanges();

    expect(labels()).toContain('Anything');
  });

  it('query_whenNothingMatches_dropsTheGroupsToo', () => {
    panel().query.set('zzzz-no-such-thing');
    fixture.detectChanges();

    expect(labels()).toEqual([]);
  });

  describe('row context menu', () => {
    /**
     * Gets the row standing for a given label.
     * @param label The row's label.
     * @returns Returns the tree row.
     */
    function rowFor(label: string): TreeRow {
      const row: TreeRow | undefined = panel()
        .rows()
        .find(
          (candidate: TreeRow): boolean => (candidate.data as { label: string }).label === label,
        );
      if (row === undefined) {
        throw new Error(`No row labelled ${label}`);
      }
      return row;
    }

    /**
     * Gets the ids the menu offers for a row, dropping the separators.
     * @param row The row to open a menu on.
     * @returns Returns the item ids.
     */
    function itemIds(row: TreeRow): readonly string[] {
      return component
        .contextMenuFor(row)
        .filter((item: MenuItem): boolean => item.separator !== true)
        .map((item: MenuItem): string => item.id);
    }

    it('contextMenuFor_theEnvironmentsHeader_offersNothingSoNoMenuOpens', () => {
      // The header is synthetic — it stands for nothing that can be renamed or removed — and an empty
      // panel on it would read as a bug rather than as an answer.
      panel().expandAll();
      fixture.detectChanges();

      expect(component.contextMenuFor(rowFor('Environments'))).toEqual([]);
    });

    it('contextMenuFor_aCollection_offersNewRequestNewFolderImportRunRenameScopeTlsProxyExportsAndDelete', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();

      expect(itemIds(rowFor(collection.name))).toEqual([
        'new-request',
        'new-folder',
        'api-code.import-curl',
        'api-run.run',
        'rename',
        'scope',
        'tls',
        'proxy',
        'export-openapi',
        'export-postman',
        'export-html',
        'mock',
        'mock-cors',
        'delete',
      ]);
    });

    it.each<[string, string]>([
      ['export-openapi', 'openapi'],
      ['export-postman', 'postman'],
      ['export-html', 'html'],
    ])('onContextAction_%s_exportsTheCollection', (itemId: string, format: string) => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();
      const imports: ApiImports = TestBed.inject(ApiImports);
      const exported: ReturnType<typeof vi.spyOn> = vi
        .spyOn(imports, 'exportCollection')
        .mockResolvedValue(true);

      component.onContextAction({ itemId, row: rowFor(collection.name) });

      expect(exported).toHaveBeenCalledWith(collection.id, format);
    });

    it('onContextAction_run_opensTheRunDialogForTheCollection', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();
      const runner: ApiRunner = TestBed.inject(ApiRunner);

      component.onContextAction({ itemId: 'api-run.run', row: rowFor(collection.name) });

      expect(runner.target()).toEqual({ folderId: collection.id, name: 'Orders' });
      expect(runner.stage()).toBe('setup');
    });

    it('contextMenuFor_delete_hasItsChord_onlyWhileDeletingAsksFirst', () => {
      // Nothing here goes to a Trash: a key that deleted at once could lose a collection to a slip.
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();
      const chordOfDelete: () => string | undefined = (): string | undefined =>
        component
          .contextMenuFor(rowFor(collection.name))
          .find((item: MenuItem): boolean => item.id === 'delete')?.chord;

      expect(chordOfDelete()).toBe('Delete');

      TestBed.inject(Settings).set('apiExplorer.confirmDelete', false);

      expect(chordOfDelete()).toBeUndefined();
    });

    it('contextMenuFor_aRequest_offersRenameDuplicateTheCodeCommandsAndDelete', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      workspace.addRequest(collection.id, { name: 'Get order' });
      panel().expandAll();
      fixture.detectChanges();

      expect(itemIds(rowFor('Get order'))).toEqual([
        'rename',
        'duplicate',
        'api-code.copy-curl',
        'api-code.copy-curl-variables',
        'api-code.generate',
        'delete',
      ]);
    });

    it('contextMenuFor_theActiveEnvironment_omitsSetAsActive', () => {
      // Activating what is already active is not a command, and a permanently greyed row on the one
      // environment the user reaches for most reads as something broken.
      const environment: ApiEnvironment = workspace.addEnvironment('Staging');
      workspace.activateEnvironment(environment.id);
      panel().expandAll();
      fixture.detectChanges();

      expect(itemIds(rowFor('Staging'))).not.toContain('activate');
    });

    it('contextMenuFor_anInactiveEnvironment_offersSetAsActive', () => {
      const active: ApiEnvironment = workspace.addEnvironment('Staging');
      workspace.addEnvironment('Production');
      workspace.activateEnvironment(active.id);
      panel().expandAll();
      fixture.detectChanges();

      expect(itemIds(rowFor('Production'))).toContain('activate');
    });

    it('contextMenuFor_delete_isNotColoured', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();

      const remove: MenuItem | undefined = component
        .contextMenuFor(rowFor(collection.name))
        .find((item: MenuItem): boolean => item.id === 'delete');
      // Context-menu items are never coloured; the confirmation is what guards a delete.
      expect(remove?.tone).toBeUndefined();
    });

    it('onContextAction_newRequest_addsItToTheRightClickedCollection', () => {
      // The toolbar has to guess which collection was meant; a row menu already knows.
      workspace.addCollection('First');
      const second: ApiFolder = workspace.addCollection('Second');
      fixture.detectChanges();

      component.onContextAction({ itemId: 'new-request', row: rowFor('Second') });

      expect(
        workspace
          .requests()
          .filter((request: ApiRequest): boolean => request.parentId === second.id),
      ).toHaveLength(1);
    });

    it('onContextAction_setAsActive_activatesThatEnvironment', () => {
      workspace.addEnvironment('Staging');
      const production: ApiEnvironment = workspace.addEnvironment('Production');
      panel().expandAll();
      fixture.detectChanges();

      component.onContextAction({ itemId: 'activate', row: rowFor('Production') });

      expect(workspace.activeEnvironmentId()).toBe(production.id);
    });

    it('onContextAction_rename_opensTheDialogStartedFromTheCurrentName', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();

      component.onContextAction({ itemId: 'rename', row: rowFor(collection.name) });

      expect(component.renameTarget()?.id).toBe(collection.id);
      expect(component.renameName()).toBe('Orders');
    });

    it('confirmRename_aCollection_renamesIt', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();
      component.onContextAction({ itemId: 'rename', row: rowFor(collection.name) });
      component.renameName.set('  Fulfilment  ');

      component.confirmRename();

      expect(
        workspace.folders().find((folder: ApiFolder): boolean => folder.id === collection.id)?.name,
      ).toBe('Fulfilment');
      expect(component.renameTarget()).toBeNull();
    });

    it('confirmRename_aRequest_renamesIt', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      const request: ApiRequest = workspace.addRequest(collection.id, { name: 'Get order' });
      panel().expandAll();
      fixture.detectChanges();
      component.onContextAction({ itemId: 'rename', row: rowFor('Get order') });
      component.renameName.set('Fetch order');

      component.confirmRename();

      expect(
        workspace.requests().find((candidate: ApiRequest): boolean => candidate.id === request.id)
          ?.name,
      ).toBe('Fetch order');
    });

    it('confirmRename_aBlankName_changesNothing', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();
      component.onContextAction({ itemId: 'rename', row: rowFor(collection.name) });
      component.renameName.set('   ');

      component.confirmRename();

      expect(
        workspace.folders().find((folder: ApiFolder): boolean => folder.id === collection.id)?.name,
      ).toBe('Orders');
    });

    it('onContextAction_duplicate_copiesTheRequestAndSelectsTheCopy', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      workspace.addRequest(collection.id, { name: 'Get order' });
      panel().expandAll();
      fixture.detectChanges();

      component.onContextAction({ itemId: 'duplicate', row: rowFor('Get order') });

      const names: readonly string[] = workspace
        .requests()
        .filter((request: ApiRequest): boolean => request.parentId === collection.id)
        .map((request: ApiRequest): string => request.name);
      expect(names).toContain('Get order copy');
    });

    it('onContextAction_delete_asksBeforeRemovingAnything', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();

      component.onContextAction({ itemId: 'delete', row: rowFor(collection.name) });

      expect(component.deleteTarget()?.id).toBe(collection.id);
      expect(
        workspace.folders().some((folder: ApiFolder): boolean => folder.id === collection.id),
      ).toBe(true);
    });

    it('confirmDelete_aCollection_removesItAndItsRequests', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      workspace.addRequest(collection.id, { name: 'Get order' });
      fixture.detectChanges();
      component.onContextAction({ itemId: 'delete', row: rowFor(collection.name) });

      component.confirmDelete();

      expect(
        workspace.folders().some((folder: ApiFolder): boolean => folder.id === collection.id),
      ).toBe(false);
      expect(
        workspace
          .requests()
          .some((request: ApiRequest): boolean => request.parentId === collection.id),
      ).toBe(false);
    });

    it('confirmDelete_theActiveEnvironment_leavesNoDanglingActiveId', () => {
      const environment: ApiEnvironment = workspace.addEnvironment('Staging');
      workspace.activateEnvironment(environment.id);
      panel().expandAll();
      fixture.detectChanges();
      component.onContextAction({ itemId: 'delete', row: rowFor('Staging') });

      component.confirmDelete();

      expect(workspace.activeEnvironmentId()).not.toBe(environment.id);
    });

    it('cancelDelete_removesNothing', () => {
      const collection: ApiFolder = workspace.addCollection('Orders');
      fixture.detectChanges();
      component.onContextAction({ itemId: 'delete', row: rowFor(collection.name) });

      component.cancelDelete();
      component.confirmDelete();

      expect(
        workspace.folders().some((folder: ApiFolder): boolean => folder.id === collection.id),
      ).toBe(true);
    });

    it('onContextAction_editVariables_editsTheEnvironmentWithoutActivatingIt', () => {
      const staging: ApiEnvironment = workspace.addEnvironment('Staging');
      workspace.activateEnvironment(staging.id);
      const production: ApiEnvironment = workspace.addEnvironment('Production');
      panel().expandAll();
      fixture.detectChanges();

      component.onContextAction({ itemId: 'edit-variables', row: rowFor('Production') });

      expect({
        editing: TestBed.inject(ApiEnvironmentEditor).editing()?.id,
        active: workspace.activeEnvironmentId(),
        revealed,
      }).toEqual({ editing: production.id, active: staging.id, revealed: ['environment'] });
    });
  });

  describe('nested folders (#1664)', () => {
    /**
     * Builds a collection holding a folder holding a folder, each with a request in it.
     * @returns Returns the collection and the two folders, outermost first.
     */
    function nest(): readonly [ApiFolder, ApiFolder, ApiFolder] {
      const collection: ApiFolder = workspace.addCollection('Shop');
      const orders: ApiFolder = workspace.addFolder(collection.id, 'Orders')!;
      const refunds: ApiFolder = workspace.addFolder(orders.id, 'Refunds')!;
      workspace.addRequest(collection.id, { name: 'Ping' });
      workspace.addRequest(orders.id, { name: 'List orders' });
      workspace.addRequest(refunds.id, { name: 'Refund order' });
      fixture.detectChanges();
      return [collection, orders, refunds];
    }

    /**
     * Gets the row standing for a given label.
     * @param label The row's label.
     * @returns Returns the tree row.
     */
    function rowFor(label: string): TreeRow {
      return panel()
        .rows()
        .find(
          (candidate: TreeRow): boolean => (candidate.data as { label: string }).label === label,
        )!;
    }

    /**
     * Reads the panel's drag and drop handlers and the move they make.
     */
    interface DragInternals {
      onDragStart(row: TreeRow, event: DragEvent): void;
      onDragOver(row: TreeRow, event: DragEvent): void;
      onDrop(row: TreeRow, event: DragEvent): void;
    }

    /**
     * Builds a drag event the handlers can read and cancel.
     * @returns Returns the event.
     */
    function dragEvent(): DragEvent {
      return Object.assign(new Event('drag', { cancelable: true }), {
        dataTransfer: { setData: (): void => undefined, effectAllowed: '', dropEffect: '' },
      }) as unknown as DragEvent;
    }

    it('rows_showFoldersAtEveryDepth_foldersBeforeRequests', () => {
      const [collection] = nest();

      const shown: readonly string[] = panel()
        .rows()
        .filter((row: TreeRow): boolean => row.depth > 0 || row.id === collection.id)
        .filter((row: TreeRow): boolean => (row.data as { kind: string }).kind !== 'environment')
        .map((row: TreeRow): string => `${row.depth}:${(row.data as { label: string }).label}`);
      expect(shown).toEqual([
        '0:Shop',
        '1:Orders',
        '2:Refunds',
        '3:Refund order',
        '2:List orders',
        '1:Ping',
      ]);
    });

    it('query_findsARequestTwoFoldersDown_withTheFoldersItIsIn', () => {
      nest();
      panel().collapseAll();

      panel().query.set('refund order');
      fixture.detectChanges();

      expect(labels()).toEqual(['Shop', 'Orders', 'Refunds', 'Refund order']);
    });

    it('collapsingAFolder_hidesWhatIsInside', () => {
      nest();

      panel().onRowClick(rowFor('Orders'));
      fixture.detectChanges();

      expect(labels()).not.toContain('Refunds');
      expect(labels()).toContain('Ping');
    });

    it('contextMenuFor_aFolder_offersNewRequestNewFolderImportRunRenameScopeAndDelete_butNoTlsOrProxy', () => {
      nest();

      expect(
        component
          .contextMenuFor(rowFor('Orders'))
          .filter((item: MenuItem): boolean => item.separator !== true)
          .map((item: MenuItem): string => item.id),
      ).toEqual([
        'new-request',
        'new-folder',
        'api-code.import-curl',
        'api-run.run',
        'rename',
        'scope',
        'delete',
      ]);
    });

    it('onContextAction_newFolder_opensTheDialogForThatFolder', () => {
      const [, orders] = nest();
      const prompts: ApiPrompts = TestBed.inject(ApiPrompts);

      component.onContextAction({ itemId: 'new-folder', row: rowFor('Orders') });
      prompts.folderName.set('Archive');
      const created: ApiFolder | null = prompts.confirmFolder();
      fixture.detectChanges();

      expect(created?.parentId).toBe(orders.id);
      expect(rowFor('Archive').depth).toBe(2);
    });

    it('onMoreAction_newFolder_goesInTheSelectedRequestsFolder', () => {
      const [, , refunds] = nest();
      panel().onRowClick(rowFor('Refund order'));

      panel().onMoreAction('new-folder');

      expect(TestBed.inject(ApiPrompts).folderParent()).toBe(refunds.id);
    });

    it('onContextAction_newRequest_onAFolder_addsItThere', () => {
      const [, , refunds] = nest();

      component.onContextAction({ itemId: 'new-request', row: rowFor('Refunds') });

      expect(workspace.requestsIn(refunds.id)).toHaveLength(2);
    });

    it('foldersPresentWhenTheTreeIsFirstShown_startFolded_soALargeFileOpensAsItsCollections', () => {
      nest();
      TestBed.inject(ApiTreeState).started = false;
      const fresh: ComponentFixture<ApiExplorerPanel> = TestBed.createComponent(ApiExplorerPanel);
      fresh.componentRef.setInput('panel', fixture.componentInstance.panel());
      fresh.detectChanges();

      const shown: readonly string[] = (fresh.componentInstance as unknown as PanelInternals)
        .rows()
        .map((row: TreeRow): string => (row.data as { label: string }).label);

      expect(shown).toContain('Orders');
      expect(shown).toContain('Ping');
      expect(shown).not.toContain('Refunds');
    });

    it('aFolderFoldedByTheUser_staysFolded_whenTheDockMakesThePanelAgain', () => {
      nest();
      panel().onRowClick(rowFor('Orders'));
      fixture.destroy();

      const again: ComponentFixture<ApiExplorerPanel> = TestBed.createComponent(ApiExplorerPanel);
      again.componentRef.setInput('panel', {
        id: 'apis',
        title: 'API Explorer',
        icon: Icon.API_EXPLORER,
        role: 'tool',
        component: ApiExplorerPanel,
      } satisfies DockPanel);
      again.detectChanges();

      const shown: readonly string[] = (again.componentInstance as unknown as PanelInternals)
        .rows()
        .map((row: TreeRow): string => (row.data as { label: string }).label);
      expect(shown).toContain('Orders');
      expect(shown).not.toContain('Refunds');
    });

    it('dragARequestIntoAnotherCollection_saysItNowTakesThatCollectionsSettings', () => {
      const [, orders] = nest();
      const other: ApiFolder = workspace.addCollection('Other');
      fixture.detectChanges();
      const drag: DragInternals = component as unknown as DragInternals;
      const notifications: Notifications = TestBed.inject(Notifications);

      drag.onDragStart(rowFor('Ping'), dragEvent());
      drag.onDrop(rowFor('Orders'), dragEvent());
      expect(notifications.toasts()).toHaveLength(0);

      drag.onDragStart(rowFor('List orders'), dragEvent());
      drag.onDrop(rowFor('Other'), dragEvent());

      expect(workspace.requestsIn(other.id)).toHaveLength(1);
      expect(workspace.requestsIn(orders.id)).toHaveLength(1);
      expect(notifications.toasts().map((toast: { title: string }): string => toast.title)).toEqual(
        ['Moved into Other'],
      );
      // A new request inherits its auth, so the notice says the collection's auth now goes with it.
      expect(
        notifications.toasts().map((toast: { detail?: string }): string => toast.detail ?? ''),
      ).toEqual([
        "It is now sent with that collection's auth, headers, proxy and certificate settings.",
      ]);
    });

    it('dragOverTheFolderItIsAlreadyIn_isNotOffered', () => {
      nest();
      const drag: DragInternals = component as unknown as DragInternals;
      const over: DragEvent = dragEvent();

      drag.onDragStart(rowFor('List orders'), dragEvent());
      drag.onDragOver(rowFor('Orders'), over);

      expect(over.defaultPrevented).toBe(false);
    });

    it('dragARequestOntoAFolder_movesItThere', () => {
      const [collection, , refunds] = nest();
      const drag: DragInternals = component as unknown as DragInternals;
      const over: DragEvent = dragEvent();

      drag.onDragStart(rowFor('Ping'), dragEvent());
      drag.onDragOver(rowFor('Refunds'), over);
      drag.onDrop(rowFor('Refunds'), dragEvent());

      expect(over.defaultPrevented).toBe(true);
      expect(workspace.requestsIn(collection.id)).toEqual([]);
      expect(
        workspace.requestsIn(refunds.id).map((request: ApiRequest): string => request.name),
      ).toEqual(['Refund order', 'Ping']);
    });

    it('dragARequestOntoARequest_movesItIntoThatRequestsFolder', () => {
      const [, orders] = nest();
      const drag: DragInternals = component as unknown as DragInternals;

      drag.onDragStart(rowFor('Refund order'), dragEvent());
      drag.onDrop(rowFor('List orders'), dragEvent());

      expect(workspace.requestsIn(orders.id)).toHaveLength(2);
    });

    it('dragAFolderOntoItsOwnChild_isNotAccepted', () => {
      const [, orders] = nest();
      const drag: DragInternals = component as unknown as DragInternals;
      const over: DragEvent = dragEvent();

      drag.onDragStart(rowFor('Orders'), dragEvent());
      drag.onDragOver(rowFor('Refunds'), over);
      drag.onDrop(rowFor('Refunds'), dragEvent());

      expect(over.defaultPrevented).toBe(false);
      expect(workspace.folderPath(orders.id)).toHaveLength(2);
    });

    it('dragACollection_doesNotStart', () => {
      nest();
      const drag: DragInternals = component as unknown as DragInternals;
      const start: DragEvent = dragEvent();

      drag.onDragStart(rowFor('Shop'), start);

      expect(start.defaultPrevented).toBe(true);
    });

    it('deleteConsequence_ofAFolder_countsTheRequestsInEveryFolderBeneathIt', () => {
      nest();

      component.onContextAction({ itemId: 'delete', row: rowFor('Orders') });

      expect(
        (component as unknown as { deleteConsequence: () => string }).deleteConsequence(),
      ).toBe('Its 2 requests go with it. This cannot be undone.');
    });

    it('confirmRename_aFolder_renamesIt', () => {
      const [, orders] = nest();
      component.onContextAction({ itemId: 'rename', row: rowFor('Orders') });
      component.renameName.set('Purchases');

      component.confirmRename();

      expect(workspace.folderPath(orders.id).at(-1)?.name).toBe('Purchases');
    });
  });
});
