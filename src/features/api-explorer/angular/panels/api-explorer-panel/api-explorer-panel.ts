import { Settings } from '@shared/angular/services/settings/settings';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { ExplorerToolbar } from '@shared/angular/components/explorer-toolbar/explorer-toolbar';
import { MenuItem } from '@shared/angular/components/menu/menu';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import {
  TreeMenuSelection,
  TreeRow,
  TreeView,
} from '@shared/angular/components/tree-view/tree-view';
import { Icon } from '@shared/angular/icons/icon';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { ApiEnvironment, ApiFolder, ApiRequest, requestKindOf } from '@shared/api/api-client-types';
import { ApiEnvironmentEditor } from '../../api-environment-editor/api-environment-editor';
import { ApiPrompts } from '../../api-prompts/api-prompts';
import { ApiRequestOpener } from '../../api-request-opener/api-request-opener';
import { ApiAddedFolder, ApiWorkspace } from '../../api-workspace/api-workspace';
import { ApiTreeState } from '../../api-tree-state/api-tree-state';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { ApiTls } from '../../api-tls/api-tls';
import { ApiScopeEditor } from '../../api-scope-editor/api-scope-editor';
import { ApiImports } from '../../api-imports/api-imports';
import { ApiMocks } from '../../api-mocks/api-mocks';
import { ApiConversions } from '../../api-conversions/api-conversions';
import {
  folderImportItem,
  requestCodeItems,
  runRequestCodeItem,
} from '../../api-conversions/request-code-menu';
import { DELETE_CHORD, RENAME_CHORD } from '@shared/angular/services/keybindings/row-chords';
import { ApiRunner } from '../../api-runner/api-runner';
import { runFolderItem, runFolderMenuItem } from '../../api-runner/run-menu';

/**
 * The commands offered by the toolbar's more-actions menu.
 */
const ACTION_NEW_COLLECTION: string = 'new-collection';
const ACTION_NEW_FOLDER: string = 'new-folder';
const ACTION_NEW_ENVIRONMENT: string = 'new-environment';
const ACTION_NEW_REQUEST: string = 'new-request';
const ACTION_IMPORT_FILE: string = 'import-file';

/**
 * Identifies Forget This Document's Secrets on the more-actions menu.
 */
const ACTION_FORGET_SECRETS: string = 'forget-secrets';

/**
 * The commands offered by a row's context menu.
 */
const ACTION_EXPORT_OPENAPI: string = 'export-openapi';
const ACTION_EXPORT_POSTMAN: string = 'export-postman';
const ACTION_EXPORT_HTML: string = 'export-html';
const ACTION_MOCK: string = 'mock';
const ACTION_MOCK_CORS: string = 'mock-cors';
const ACTION_RENAME: string = 'rename';
const ACTION_DUPLICATE: string = 'duplicate';
const ACTION_DELETE: string = 'delete';
const ACTION_ACTIVATE: string = 'activate';
const ACTION_EDIT_VARIABLES: string = 'edit-variables';
const ACTION_TLS: string = 'tls';
const ACTION_PROXY: string = 'proxy';
const ACTION_SCOPE: string = 'scope';

/**
 * A row awaiting a rename or a delete, remembered while its dialog is open.
 *
 * The row's kind travels with its id because the kinds are stored separately — a request, a folder
 * and an environment are different collections in {@link ApiWorkspace}, so an id alone would not say
 * which one to act on.
 */
interface RowTarget {
  /**
   * Gets what the row stands for.
   */
  readonly kind: ApiRowKind;

  /**
   * Gets the row's identifier.
   */
  readonly id: string;

  /**
   * Gets the row's current label, used to name it in the dialog.
   */
  readonly label: string;
}

/**
 * Determines whether a label matches the search query.
 * @param label The row's label.
 * @param query The lower-cased query.
 * @returns Returns true when the label contains the query.
 */
function matches(label: string, query: string): boolean {
  return label.toLowerCase().includes(query);
}

/**
 * The badge a request's row wears instead of its method, for the kinds whose method isn't the point.
 */
const KIND_BADGES: Readonly<Record<string, string>> = {
  graphql: 'GQL',
  sse: 'SSE',
  websocket: 'WS',
  grpc: 'gRPC',
  soap: 'SOAP',
};

/**
 * Picks the badge a request's row wears: its method for HTTP, else its kind's (#1673), and `?` for a
 * kind a newer build made.
 * @param request The request.
 * @returns Returns the badge.
 */
function requestBadge(request: ApiRequest): string {
  const kind: string = requestKindOf(request);
  return kind === 'http' ? request.method : (KIND_BADGES[kind] ?? '?');
}

/**
 * Groups items by the folder they are directly inside, keeping their order.
 * @typeParam T The kind of item.
 * @param items The items.
 * @param parentOf Reads an item's parent.
 * @returns Returns the items by parent identifier.
 */
function byParent<T>(
  items: readonly T[],
  parentOf: (item: T) => string | null,
): ReadonlyMap<string | null, readonly T[]> {
  const grouped: Map<string | null, T[]> = new Map<string | null, T[]>();
  for (const item of items) {
    const parent: string | null = parentOf(item);
    grouped.set(parent, [...(grouped.get(parent) ?? []), item]);
  }
  return grouped;
}

/**
 * The identifier of the synthetic row that groups the environments. Synthetic because environments
 * are not folders — they are a second kind of thing the tree shows, given one collapsible home rather
 * than a panel of their own.
 */
const ENVIRONMENTS_ROW: string = 'environments';

/**
 * What a tree row stands for, so the projected row template can render each kind and the click
 * handler can act on it. A collection is a folder with no parent, and is told apart because it alone
 * carries TLS and proxy settings.
 */
type ApiRowKind = 'group' | 'environment' | 'collection' | 'folder' | 'request';

/**
 * The payload carried by each {@link TreeRow} in the API Explorer.
 */
interface ApiRow {
  /**
   * Gets what the row stands for.
   */
  readonly kind: ApiRowKind;

  /**
   * Gets the row's display label.
   */
  readonly label: string;

  /**
   * Gets the HTTP method, for a request row.
   */
  readonly method?: string;

  /**
   * Gets whether the row is the active environment.
   */
  readonly active?: boolean;
}

/**
 * What a branch of the tree is built from: the workspace indexed by parent, the search, and which
 * branches are open.
 */
interface BranchSource {
  /**
   * Gets the folders, by the folder they are directly inside.
   */
  readonly folders: ReadonlyMap<string | null, readonly ApiFolder[]>;

  /**
   * Gets the requests, by the folder they are directly inside.
   */
  readonly requests: ReadonlyMap<string | null, readonly ApiRequest[]>;

  /**
   * Gets the lower-cased query rows are kept by, or the empty string to keep every row.
   */
  readonly query: string;

  /**
   * Gets whether every branch shows open, as it does while a search is running.
   */
  readonly allOpen: boolean;

  /**
   * Gets the identifiers of the open branches.
   */
  readonly expanded: ReadonlySet<string>;

  /**
   * Gets the folders already laid out, so a file that names a folder its own ancestor ends rather
   * than recursing for ever.
   */
  readonly seen: Set<string>;
}

/**
 * What is being dragged across the tree: a request or a folder, by identifier.
 */
interface DragSubject {
  /**
   * Gets what is being dragged.
   */
  readonly kind: 'request' | 'folder';

  /**
   * Gets its identifier.
   */
  readonly id: string;
}

/**
 * The API Explorer's tree: the environments and the saved collections of one API Explorer tab, with
 * the folders inside them as deep as they go (#1664). It is the direct analog of the workspace's File
 * Explorer — same {@link ExplorerToolbar}, same {@link TreeView}, same tool-panel role, same "click a
 * leaf to open it in the well" contract — with requests where files would be. Wearing the same strip
 * is the point: search, expand-all, collapse-all and the more-actions menu sit exactly where a user has
 * already learnt to find them in the Solution and File Explorers, and this panel's own commands (new
 * collection, folder, environment and request) hang off that menu rather than crowding the strip.
 *
 * Requests and folders are dragged onto a collection or folder to move them there; dropped on a
 * request, they go into the folder that request is in.
 *
 * Environments live in this tree rather than in a panel of their own because the user reaches for them
 * in the same breath as the request they are about to send. Activating one here is what every
 * subsequent send resolves its `{{variables}}` against; editing one, from its menu, does not activate
 * it.
 */
@Component({
  selector: 'app-api-explorer-panel',
  imports: [AppIcon, ExplorerToolbar, TreeView, Modal, ModalContent, Button, ButtonRow, TextField],
  templateUrl: './api-explorer-panel.html',
  styleUrl: './api-explorer-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ApiExplorerPanel {
  /**
   * Gets the dock panel this component is projected into.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Holds the API workspace the tree presents.
   */
  protected readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the settings, which say whether a delete asks first.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the opener that puts a request into the API well.
   */
  private readonly opener: ApiRequestOpener = inject(ApiRequestOpener);

  /**
   * Holds the naming dialogs the more-actions menu raises. They are the view's, not this panel's, so
   * the ribbon's New group raises exactly the same ones.
   */
  private readonly prompts: ApiPrompts = inject(ApiPrompts);

  /**
   * Holds which environment the Environment panel edits, so an environment's menu can choose it.
   */
  private readonly environmentEditor: ApiEnvironmentEditor = inject(ApiEnvironmentEditor);

  /**
   * Holds the TLS dialogs, so a collection's menu can raise its own.
   */
  private readonly tls: ApiTls = inject(ApiTls);

  /**
   * Holds the variable dialogs, so a collection's or folder's menu can open its variables, headers
   * and auth.
   */
  private readonly scopes: ApiScopeEditor = inject(ApiScopeEditor);

  /**
   * Holds the imports and exports the toolbar's and a collection's menus start.
   */
  private readonly imports: ApiImports = inject(ApiImports);

  /**
   * Holds the mock servers a collection's menu starts and stops (#1675).
   */
  private readonly mocks: ApiMocks = inject(ApiMocks);

  /**
   * Holds the conversions a request's Copy as cURL and Generate Code run.
   */
  private readonly conversions: ApiConversions = inject(ApiConversions);

  /**
   * Holds the collection runner a collection's or folder's Run opens (#1670).
   */
  private readonly runner: ApiRunner = inject(ApiRunner);

  /**
   * Holds the icon tokens used by the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Holds how the tree is unfolded, kept with the tab so a panel made again folds as it was left.
   */
  private readonly treeState: ApiTreeState = inject(ApiTreeState);

  /**
   * Holds the notices, which say when a move puts a request under another collection's settings.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the ids of the expanded rows.
   */
  private readonly expanded: WritableSignal<ReadonlySet<string>> = this.treeState.expanded;

  /**
   * Holds the id of the selected row.
   */
  protected readonly selectedId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds what is being dragged, or null when nothing is.
   */
  private readonly dragging: WritableSignal<DragSubject | null> = signal<DragSubject | null>(null);

  /**
   * Holds the id of the row a drag is over and could drop on, for highlighting it.
   */
  protected readonly dropTargetId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Opens the tree, the first time it is shown in a tab, with the environments and the collections
   * unfolded and the folders inside them folded — a file of forty folders opens as a list of its
   * collections, not as everything at once. From then on the folds are the user's, and survive the
   * dock making the panel again.
   *
   * A collection or folder added in this tab — from this panel's menus, the ribbon's New group, or
   * the agent — is unfolded the moment it appears, with the folders it is inside, and selected. The
   * alternative is a folder that arrives folded shut somewhere out of sight, which reads as nothing
   * having happened.
   */
  public constructor() {
    if (!this.treeState.started) {
      this.treeState.started = true;
      this.treeState.handled = this.workspace.added();
      this.expanded.set(
        new Set<string>([
          ENVIRONMENTS_ROW,
          ...this.workspace.foldersIn(null).map((folder: ApiFolder): string => folder.id),
        ]),
      );
    }
    effect((): void => {
      const added: ApiAddedFolder | null = this.workspace.added();
      untracked((): void => {
        if (added === null || added === this.treeState.handled) {
          return;
        }
        this.treeState.handled = added;
        this.reveal(added.id);
        this.selectedId.set(added.id);
      });
    });
  }

  /**
   * Gets whether there is a collection for a new request or folder to go into.
   */
  protected readonly canAddRequest: Signal<boolean> = computed((): boolean =>
    this.workspace.folders().some((folder: ApiFolder): boolean => folder.parentId === null),
  );

  /**
   * Holds the search query the tree is filtered by, bound to the toolbar's search box.
   */
  protected readonly query: WritableSignal<string> = signal<string>('');

  /**
   * Gets the texts of the new commands, marked here because a binding can't be.
   */
  protected readonly text: Readonly<
    Record<
      | 'newFolder'
      | 'editVariables'
      | 'importFile'
      | 'exportOpenApi'
      | 'exportPostman'
      | 'exportHtml'
      | 'startMock'
      | 'stopMock'
      | 'startMockCors',
      string
    >
  > = {
    newFolder: $localize`:Command that names and adds a folder inside an API collection or folder:New Folder`,
    editVariables: $localize`:Context menu command that opens an environment's variables without making it active:Edit Variables`,
    importFile: $localize`:Menu command that imports a Postman, Insomnia, OpenAPI, HAR or OpenCollection file into the API Explorer:Import from File…`,
    exportOpenApi: $localize`:Context menu command that saves an API collection as an OpenAPI description:Export as OpenAPI…`,
    exportPostman: $localize`:Context menu command that saves an API collection as a Postman collection:Export as Postman Collection…`,
    exportHtml: $localize`:Context menu command that saves an API collection's documentation as one web page:Export Docs as HTML…`,
    startMock: $localize`:Context menu command that serves an API collection's saved examples from a server on this computer:Start Mock Server`,
    stopMock: $localize`:Context menu command that stops the server serving an API collection's saved examples:Stop Mock Server`,
    startMockCors: $localize`:Context menu command that serves an API collection's saved examples so that web pages in a browser may read them too:Start Mock Server for Browsers`,
  };

  /**
   * Gets the commands offered by the toolbar's more-actions menu. A request or folder needs somewhere
   * to go, so their items are offered but disabled until a collection exists — rather than being
   * hidden, which would leave a user wondering where they are added.
   */
  protected readonly moreItems: Signal<readonly MenuItem[]> = computed((): readonly MenuItem[] => [
    { id: ACTION_NEW_COLLECTION, label: 'New Collection', icon: Icon.API_COLLECTION },
    {
      id: ACTION_NEW_FOLDER,
      label: this.text.newFolder,
      icon: Icon.FOLDER_PLUS,
      disabled: !this.canAddRequest(),
    },
    { id: ACTION_NEW_ENVIRONMENT, label: 'New Environment', icon: Icon.API_ENVIRONMENT },
    {
      id: ACTION_NEW_REQUEST,
      label: 'New Request',
      icon: Icon.API_REQUEST,
      disabled: !this.canAddRequest(),
    },
    { id: 'api-menu.more-sep', label: '', separator: true },
    { id: ACTION_IMPORT_FILE, label: this.text.importFile, icon: Icon.DOWNLOAD },
    { id: 'api-menu.secrets-sep', label: '', separator: true },
    {
      id: ACTION_FORGET_SECRETS,
      label: $localize`:Menu command that removes from this computer's keychain every secret the open API document keeps:Forget This Document's Secrets…`,
      icon: Icon.SECRET,
    },
  ]);

  /**
   * Gets the flattened rows of the tree: the environments group first, then each collection with its
   * folders and requests beneath it, as deep as they go — a folder's folders before its requests, as
   * a file explorer lists a directory.
   *
   * While a search is running the tree filters to what matches and shows every branch open, so a hit
   * three folders down is visible without unfolding anything; a folder that matches by name brings
   * everything inside it, since the match is the folder itself.
   */
  protected readonly rows: Signal<readonly TreeRow[]> = computed((): readonly TreeRow[] => {
    const query: string = this.query().trim().toLowerCase();
    const expanded: ReadonlySet<string> = this.expanded();
    const source: BranchSource = {
      folders: byParent(
        this.workspace.folders(),
        (folder: ApiFolder): string | null => folder.parentId,
      ),
      requests: byParent(
        this.workspace.requests(),
        (request: ApiRequest): string => request.parentId,
      ),
      query,
      allOpen: query !== '',
      expanded,
      seen: new Set<string>(),
    };
    const rows: TreeRow[] = [...this.environmentRows(query, expanded)];
    for (const collection of source.folders.get(null) ?? []) {
      source.seen.add(collection.id);
      rows.push(...this.branchRows(collection, 0, source));
    }
    return rows;
  });

  /**
   * Builds the environments group and, while it is open, a row per environment.
   * @param query The lower-cased search, or the empty string.
   * @param expanded The open branches.
   * @returns Returns the rows, or none while a search matches no environment.
   */
  private environmentRows(query: string, expanded: ReadonlySet<string>): readonly TreeRow[] {
    const filtering: boolean = query !== '';
    const activeId: string | null = this.workspace.activeEnvironmentId();
    const matched: readonly ApiEnvironment[] = this.workspace
      .environments()
      .filter(
        (environment: ApiEnvironment): boolean => !filtering || matches(environment.name, query),
      );
    if (filtering && matched.length === 0) {
      return [];
    }
    const open: boolean = filtering || expanded.has(ENVIRONMENTS_ROW);
    const group: TreeRow = {
      id: ENVIRONMENTS_ROW,
      depth: 0,
      expandable: true,
      expanded: open,
      data: { kind: 'group', label: 'Environments' } satisfies ApiRow,
    };
    if (!open) {
      return [group];
    }
    return [
      group,
      ...matched.map((environment: ApiEnvironment): TreeRow => ({
        id: environment.id,
        depth: 1,
        expandable: false,
        expanded: false,
        data: {
          kind: 'environment',
          label: environment.name,
          active: environment.id === activeId,
        } satisfies ApiRow,
      })),
    ];
  }

  /**
   * Builds a collection's or folder's row and, while it is open, the rows of everything inside it.
   * @param folder The collection or folder.
   * @param depth How deep its row sits.
   * @param source The workspace, the search and the open branches.
   * @returns Returns the rows, or none while a search matches nothing in the branch.
   */
  private branchRows(folder: ApiFolder, depth: number, source: BranchSource): readonly TreeRow[] {
    const named: boolean = source.query !== '' && matches(folder.name, source.query);
    // A folder found by name brings everything in it: the match is the folder itself.
    const inner: BranchSource = named ? { ...source, query: '' } : source;
    const open: boolean = source.allOpen || source.expanded.has(folder.id);
    const children: TreeRow[] = [];
    if (open) {
      for (const child of source.folders.get(folder.id) ?? []) {
        if (!source.seen.has(child.id)) {
          source.seen.add(child.id);
          children.push(...this.branchRows(child, depth + 1, inner));
        }
      }
      for (const request of source.requests.get(folder.id) ?? []) {
        if (inner.query === '' || matches(request.name, inner.query)) {
          children.push(this.requestRow(request, depth + 1));
        }
      }
    }
    if (source.query !== '' && !named && children.length === 0) {
      return [];
    }
    const row: TreeRow = {
      id: folder.id,
      depth,
      expandable: true,
      expanded: open,
      data: {
        kind: folder.parentId === null ? 'collection' : 'folder',
        label: folder.name,
      } satisfies ApiRow,
    };
    return [row, ...children];
  }

  /**
   * Builds a request's row.
   * @param request The request.
   * @param depth How deep its row sits.
   * @returns Returns the row.
   */
  private requestRow(request: ApiRequest, depth: number): TreeRow {
    return {
      id: request.id,
      depth,
      expandable: false,
      expanded: false,
      data: {
        kind: 'request',
        label: request.name,
        method: requestBadge(request),
      } satisfies ApiRow,
    };
  }

  /**
   * Holds the row being renamed, or null when the rename dialog is closed.
   */
  public readonly renameTarget: WritableSignal<RowTarget | null> = signal<RowTarget | null>(null);

  /**
   * Holds the name being typed into the rename dialog.
   */
  public readonly renameName: WritableSignal<string> = signal<string>('');

  /**
   * Holds the row awaiting a delete confirmation, or null when none is pending.
   */
  public readonly deleteTarget: WritableSignal<RowTarget | null> = signal<RowTarget | null>(null);

  /**
   * Gets whether the rename dialog has a name worth applying.
   */
  protected readonly canRename: Signal<boolean> = computed(
    (): boolean => this.renameName().trim().length > 0,
  );

  /**
   * Gets what a delete would take with it, for the confirmation's supporting line.
   *
   * A collection or folder carries everything inside it down with it, however deep, which is the one
   * case where the consequence is bigger than the row the user right-clicked — so it is stated, with
   * the count of requests, rather than left to be discovered.
   */
  protected readonly deleteConsequence: Signal<string> = computed((): string => {
    const target: RowTarget | null = this.deleteTarget();
    if (target === null) {
      return '';
    }
    if (target.kind !== 'collection' && target.kind !== 'folder') {
      return 'This cannot be undone.';
    }
    const inside: ReadonlySet<string> = this.workspace.folderAndDescendants(target.id);
    const held: number = this.workspace
      .requests()
      .filter((request: ApiRequest): boolean => inside.has(request.parentId)).length;
    return held === 0
      ? 'This cannot be undone.'
      : `Its ${held} request${held === 1 ? '' : 's'} go with it. This cannot be undone.`;
  });

  /**
   * Builds a row's context-menu items.
   *
   * Bound as a value rather than a method, because the tree calls it as its item factory when a menu
   * opens — `this` must stay this component. The synthetic "Environments" header stands for nothing
   * that can be acted on, so it returns nothing and opens no menu at all.
   */
  public readonly contextMenuFor: (treeRow: TreeRow) => readonly MenuItem[] = (
    treeRow: TreeRow,
  ): readonly MenuItem[] => {
    const data: ApiRow = treeRow.data as ApiRow;
    switch (data.kind) {
      case 'request':
        return [
          { id: ACTION_RENAME, label: 'Rename', icon: Icon.PENCIL, chord: RENAME_CHORD },
          { id: ACTION_DUPLICATE, label: 'Duplicate', icon: Icon.COPY },
          ...requestCodeItems(),
          { id: 'api-menu.sep', label: '', separator: true },
          this.deleteItem(),
        ];
      case 'collection':
        return [
          ...this.addItems(),
          runFolderItem(),
          { id: ACTION_RENAME, label: 'Rename', icon: Icon.PENCIL, chord: RENAME_CHORD },
          this.scopeItem(),
          {
            id: ACTION_TLS,
            label: $localize`:Context menu command that opens a collection's client certificates and authorities:TLS Settings…`,
            icon: Icon.LOCK,
          },
          {
            id: ACTION_PROXY,
            label: $localize`:Context menu command that opens how a collection's requests reach their servers:Proxy Settings…`,
            icon: Icon.API_PROXY,
          },
          { id: 'api-menu.export-sep', label: '', separator: true },
          { id: ACTION_EXPORT_OPENAPI, label: this.text.exportOpenApi, icon: Icon.UPLOAD_SIMPLE },
          { id: ACTION_EXPORT_POSTMAN, label: this.text.exportPostman, icon: Icon.UPLOAD_SIMPLE },
          { id: ACTION_EXPORT_HTML, label: this.text.exportHtml, icon: Icon.UPLOAD_SIMPLE },
          {
            id: ACTION_MOCK,
            label: this.mocks.serving().has(treeRow.id) ? this.text.stopMock : this.text.startMock,
            icon: Icon.LIVE_SERVER,
          },
          // Off by default (#1675): a page in a browser reads a mock's answers only when asked for.
          ...(this.mocks.serving().has(treeRow.id)
            ? []
            : [
                {
                  id: ACTION_MOCK_CORS,
                  label: this.text.startMockCors,
                  icon: Icon.LIVE_SERVER,
                },
              ]),
          { id: 'api-menu.sep', label: '', separator: true },
          this.deleteItem(),
        ];
      case 'folder':
        return [
          ...this.addItems(),
          runFolderItem(),
          { id: ACTION_RENAME, label: 'Rename', icon: Icon.PENCIL, chord: RENAME_CHORD },
          this.scopeItem(),
          { id: 'api-menu.sep', label: '', separator: true },
          this.deleteItem(),
        ];
      case 'environment':
        return [
          // Omitted rather than disabled on the active environment: activating what is already active
          // is not a command, and a permanently greyed row on the one environment the user reaches for
          // most reads as something broken.
          ...(data.active === true
            ? []
            : [{ id: ACTION_ACTIVATE, label: 'Set as Active', icon: Icon.API_ENVIRONMENT }]),
          { id: ACTION_EDIT_VARIABLES, label: this.text.editVariables, icon: Icon.PENCIL },
          { id: ACTION_RENAME, label: 'Rename', icon: Icon.PENCIL, chord: RENAME_CHORD },
          { id: ACTION_DUPLICATE, label: 'Duplicate', icon: Icon.COPY },
          { id: 'api-menu.sep', label: '', separator: true },
          this.deleteItem(),
        ];
      default:
        return [];
    }
  };

  /**
   * Builds the command that opens a collection's or folder's variables, headers and auth.
   * @returns Returns the command.
   */
  private scopeItem(): MenuItem {
    return {
      id: ACTION_SCOPE,
      label: $localize`:Context menu command that opens a collection's or folder's variables, headers and auth:Variables, Headers and Auth…`,
      icon: Icon.API_VARIABLE,
    };
  }

  /**
   * Builds the commands that add inside a collection or folder.
   * @returns Returns New Request and New Folder.
   */
  private addItems(): readonly MenuItem[] {
    return [
      { id: ACTION_NEW_REQUEST, label: 'New Request', icon: Icon.API_REQUEST },
      { id: ACTION_NEW_FOLDER, label: this.text.newFolder, icon: Icon.FOLDER_PLUS },
      folderImportItem(),
    ];
  }

  /**
   * Builds a row's Delete command. It carries the delete chord only while Confirm Before Deleting is
   * on: nothing here goes to a Trash or can be undone, and a folder takes its requests with it, so a
   * key that deleted at once would let one stray press lose them. With the confirmation off, Delete
   * is still a deliberate choice from the menu.
   * @returns Returns the command.
   */
  private deleteItem(): MenuItem {
    return {
      id: ACTION_DELETE,
      label: 'Delete',
      icon: Icon.TRASH,
      ...(this.settings.get('apiExplorer.confirmDelete') ? { chord: DELETE_CHORD } : {}),
    };
  }

  /**
   * Runs the command chosen from a row's context menu.
   * @param selection The chosen item and the row it was chosen for.
   */
  public onContextAction(selection: TreeMenuSelection): void {
    const data: ApiRow = selection.row.data as ApiRow;
    const target: RowTarget = { kind: data.kind, id: selection.row.id, label: data.label };
    if (
      runRequestCodeItem(this.conversions, selection.itemId, selection.row.id) ||
      runFolderMenuItem(this.runner, selection.itemId, selection.row.id)
    ) {
      return;
    }
    switch (selection.itemId) {
      case ACTION_NEW_REQUEST:
        this.addRequestTo(selection.row.id);
        return;
      case ACTION_NEW_FOLDER:
        this.prompts.promptFolder(selection.row.id);
        return;
      case ACTION_ACTIVATE:
        this.workspace.activateEnvironment(selection.row.id);
        return;
      case ACTION_EDIT_VARIABLES:
        this.environmentEditor.edit(selection.row.id);
        return;
      case ACTION_TLS:
        this.tls.edit(selection.row.id);
        return;
      case ACTION_PROXY:
        this.tls.editProxy(selection.row.id);
        return;
      case ACTION_SCOPE:
        this.scopes.editFolder(selection.row.id);
        return;
      case ACTION_EXPORT_OPENAPI:
        void this.imports.exportCollection(selection.row.id, 'openapi');
        return;
      case ACTION_EXPORT_POSTMAN:
        void this.imports.exportCollection(selection.row.id, 'postman');
        return;
      case ACTION_EXPORT_HTML:
        void this.imports.exportCollection(selection.row.id, 'html');
        return;
      case ACTION_MOCK:
        if (this.mocks.serving().has(selection.row.id)) {
          void this.mocks.stop(selection.row.id);
        } else {
          void this.mocks.start(selection.row.id);
        }
        return;
      case ACTION_MOCK_CORS:
        void this.mocks.start(selection.row.id, true);
        return;
      case ACTION_RENAME:
        this.renameName.set(data.label);
        this.renameTarget.set(target);
        return;
      case ACTION_DUPLICATE:
        this.duplicate(target);
        return;
      case ACTION_DELETE:
        this.deleteTarget.set(target);
        if (!this.settings.get('apiExplorer.confirmDelete')) {
          this.confirmDelete();
        }
        return;
      default:
        return;
    }
  }

  /**
   * Duplicates a request or an environment, selecting the copy so it is where the user's attention
   * already is. A duplicated request also opens, since a copy is made in order to change it.
   * @param target The row to duplicate.
   */
  private duplicate(target: RowTarget): void {
    if (target.kind === 'request') {
      const copy: ApiRequest | null = this.workspace.duplicateRequest(target.id);
      if (copy !== null) {
        this.selectedId.set(copy.id);
        this.opener.open(copy.id);
      }
      return;
    }
    const copy: ApiEnvironment | null = this.workspace.duplicateEnvironment(target.id);
    if (copy !== null) {
      this.selectedId.set(copy.id);
    }
  }

  /**
   * Closes the rename dialog without applying it.
   */
  public cancelRename(): void {
    this.renameTarget.set(null);
  }

  /**
   * Applies the rename dialog's name to its row.
   */
  public confirmRename(): void {
    const target: RowTarget | null = this.renameTarget();
    const name: string = this.renameName().trim();
    if (target === null || name.length === 0) {
      return;
    }
    this.renameTarget.set(null);
    switch (target.kind) {
      case 'request':
        this.workspace.updateRequest(target.id, { name });
        return;
      case 'collection':
      case 'folder':
        this.workspace.renameFolder(target.id, name);
        return;
      case 'environment':
        this.workspace.renameEnvironment(target.id, name);
        return;
      default:
        return;
    }
  }

  /**
   * Closes the delete confirmation without deleting anything.
   */
  public cancelDelete(): void {
    this.deleteTarget.set(null);
  }

  /**
   * Deletes the confirmed row.
   */
  public confirmDelete(): void {
    const target: RowTarget | null = this.deleteTarget();
    if (target === null) {
      return;
    }
    this.deleteTarget.set(null);
    switch (target.kind) {
      case 'request':
        this.workspace.removeRequest(target.id);
        return;
      case 'collection':
      case 'folder':
        this.workspace.removeFolder(target.id);
        return;
      case 'environment':
        this.workspace.removeEnvironment(target.id);
        return;
      default:
        return;
    }
  }

  /**
   * Opens every collection and folder and the environments group.
   */
  protected expandAll(): void {
    const ids: string[] = this.workspace.folders().map((folder: ApiFolder): string => folder.id);
    this.expanded.set(new Set<string>([ENVIRONMENTS_ROW, ...ids]));
  }

  /**
   * Folds every branch of the tree.
   */
  protected collapseAll(): void {
    this.expanded.set(new Set<string>());
  }

  /**
   * Runs the command chosen from the toolbar's more-actions menu.
   * @param id The chosen command's identifier.
   */
  protected onMoreAction(id: string): void {
    switch (id) {
      case ACTION_NEW_COLLECTION:
        this.promptCollection();
        return;
      case ACTION_NEW_FOLDER:
        this.addFolder();
        return;
      case ACTION_NEW_ENVIRONMENT:
        this.promptEnvironment();
        return;
      case ACTION_NEW_REQUEST:
        this.addRequest();
        return;
      case ACTION_IMPORT_FILE:
        void this.imports.importFile();
        return;
      case ACTION_FORGET_SECRETS:
        void this.workspace.forgetSecrets();
        return;
    }
  }

  /**
   * Handles a row click: folds a branch, activates an environment, or opens a request in the well.
   * @param row The clicked row.
   */
  protected onRowClick(row: TreeRow): void {
    const data: ApiRow = row.data as ApiRow;
    this.selectedId.set(row.id);
    if (row.expandable) {
      this.toggle(row.id);
      return;
    }
    if (data.kind === 'environment') {
      this.workspace.activateEnvironment(row.id);
      return;
    }
    if (data.kind === 'request') {
      this.opener.open(row.id);
    }
  }

  /**
   * Starts dragging a request or folder row. Collections stay put: each carries the TLS and proxy its
   * requests are sent with, which a folder inside another collection has no place for.
   * @param row The row.
   * @param event The drag event.
   */
  protected onDragStart(row: TreeRow, event: DragEvent): void {
    const data: ApiRow = row.data as ApiRow;
    if (data.kind !== 'request' && data.kind !== 'folder') {
      event.preventDefault();
      return;
    }
    this.dragging.set({ kind: data.kind, id: row.id });
    event.dataTransfer?.setData('text/plain', data.label);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  /**
   * Ends a drag, wherever it ended.
   */
  protected onDragEnd(): void {
    this.dragging.set(null);
    this.dropTargetId.set(null);
  }

  /**
   * Accepts a drag over a row that what is dragged can be dropped into, and highlights the row.
   * @param row The row.
   * @param event The drag event.
   */
  protected onDragOver(row: TreeRow, event: DragEvent): void {
    const into: string | null = this.dropFolderOf(row);
    if (into === null || !this.canDrop(into)) {
      return;
    }
    event.preventDefault();
    this.dropTargetId.set(row.id);
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
  }

  /**
   * Clears a row's highlight when a drag leaves it.
   * @param row The row.
   */
  protected onDragLeave(row: TreeRow): void {
    if (this.dropTargetId() === row.id) {
      this.dropTargetId.set(null);
    }
  }

  /**
   * Moves what was dragged into the collection or folder it was dropped on, and opens it there.
   * @param row The row it was dropped on.
   * @param event The drop event.
   */
  protected onDrop(row: TreeRow, event: DragEvent): void {
    event.preventDefault();
    const subject: DragSubject | null = this.dragging();
    const into: string | null = this.dropFolderOf(row);
    this.onDragEnd();
    if (subject === null || into === null) {
      return;
    }
    this.move(subject, into);
  }

  /**
   * Moves a request or folder into a collection or folder, and opens the branch it lands in so it can
   * be seen there.
   * @param subject What is moved.
   * @param into The identifier of the collection or folder it moves into.
   * @returns Returns true when it moved.
   */
  protected move(subject: DragSubject, into: string): boolean {
    const from: ApiFolder | undefined = this.collectionOfSubject(subject);
    const moved: boolean =
      subject.kind === 'request'
        ? this.workspace.moveRequest(subject.id, into)
        : this.workspace.moveFolder(subject.id, into);
    if (moved) {
      this.reveal(into);
      this.selectedId.set(subject.id);
      const to: ApiFolder | undefined = this.workspace.collectionOf(into);
      if (from !== undefined && to !== undefined && from.id !== to.id) {
        this.noticeCollectionChange(to, this.inheritsAuth(subject));
      }
    }
    return moved;
  }

  /**
   * Finds the collection a request or folder is in.
   * @param subject The request or folder.
   * @returns Returns the collection, or undefined when the chain is broken.
   */
  private collectionOfSubject(subject: DragSubject): ApiFolder | undefined {
    if (subject.kind === 'folder') {
      return this.workspace.collectionOf(subject.id);
    }
    const parent: string | undefined = this.workspace.request(subject.id)?.parentId;
    return parent === undefined ? undefined : this.workspace.collectionOf(parent);
  }

  /**
   * Determines whether what was moved takes its auth from above: a request that inherits it, or a
   * folder holding one, however deep.
   * @param subject The request or folder.
   * @returns Returns true when it does.
   */
  private inheritsAuth(subject: DragSubject): boolean {
    if (subject.kind === 'request') {
      return this.workspace.request(subject.id)?.auth.kind === 'inherit';
    }
    const inside: ReadonlySet<string> = this.workspace.folderAndDescendants(subject.id);
    return this.workspace
      .requests()
      .some(
        (request: ApiRequest): boolean =>
          inside.has(request.parentId) && request.auth.kind === 'inherit',
      );
  }

  /**
   * Says that what was moved is now sent with another collection's settings. A collection's proxy,
   * certificates and headers are its own, and so is its auth for a request that inherits it, so a
   * move between collections quietly changes how a request reaches its server and what credentials
   * go with it; a short notice keeps that from being a surprise on the next send.
   * @param to The collection it moved into.
   * @param inherits Whether what moved takes its auth from above.
   */
  private noticeCollectionChange(to: ApiFolder, inherits: boolean): void {
    const name: string = to.name;
    this.notifications.notify({
      severity: 'info',
      title: $localize`:Notice after moving a request or folder into another API collection; the placeholder is that collection's name:Moved into ${name}:name:`,
      detail: inherits
        ? $localize`:Detail of the notice after moving a request or folder that inherits its auth into another API collection:It is now sent with that collection's auth, headers, proxy and certificate settings.`
        : $localize`:Detail of the notice after moving a request or folder into another API collection:It is now sent with that collection's headers, proxy and certificate settings.`,
    });
  }

  /**
   * Finds the collection or folder a drop on a row goes into: the row itself for a collection or
   * folder, and the one a request is in for a request.
   * @param row The row.
   * @returns Returns the folder's identifier, or null for a row nothing is dropped on.
   */
  private dropFolderOf(row: TreeRow): string | null {
    const data: ApiRow = row.data as ApiRow;
    if (data.kind === 'collection' || data.kind === 'folder') {
      return row.id;
    }
    return data.kind === 'request' ? (this.workspace.request(row.id)?.parentId ?? null) : null;
  }

  /**
   * Determines whether what is being dragged can go into a folder: not where it already is, which
   * would move nothing, and not a folder into itself or one beneath it.
   * @param into The identifier of the collection or folder.
   * @returns Returns true when it can.
   */
  private canDrop(into: string): boolean {
    const subject: DragSubject | null = this.dragging();
    if (subject === null) {
      return false;
    }
    if (subject.kind === 'request') {
      // Dropping where it already is would move nothing.
      return this.workspace.request(subject.id)?.parentId !== into;
    }
    return (
      this.workspace.folderPath(subject.id).at(-2)?.id !== into &&
      !this.workspace.folderAndDescendants(subject.id).has(into)
    );
  }

  /**
   * Opens the dialog that names a new collection. The dialog is the view's, so this and the ribbon's
   * New group raise the same one.
   */
  protected promptCollection(): void {
    this.prompts.promptCollection();
  }

  /**
   * Opens the dialog that names a new environment and gives it a root address.
   */
  protected promptEnvironment(): void {
    this.prompts.promptEnvironment();
  }

  /**
   * Opens the dialog that names a new folder, inside the selected collection or folder — or the one
   * the selected request is in — else the first collection.
   */
  protected addFolder(): void {
    const target: string | null = this.selectedFolderId();
    if (target !== null) {
      this.prompts.promptFolder(target);
    }
  }

  /**
   * Adds a request to the selected collection or folder — or beside the selected request — else to
   * the first collection, and opens it in the well, so the new request is immediately editable rather
   * than merely listed.
   */
  protected addRequest(): void {
    const target: string | null = this.selectedFolderId();
    if (target !== null) {
      this.addRequestTo(target);
    }
  }

  /**
   * Finds where the toolbar's New commands add to: the selected collection or folder, the one the
   * selected request is in, or else the first collection.
   * @returns Returns the folder's identifier, or null when there is no collection at all.
   */
  private selectedFolderId(): string | null {
    const selected: string | null = this.selectedId();
    if (selected !== null) {
      if (this.workspace.folders().some((folder: ApiFolder): boolean => folder.id === selected)) {
        return selected;
      }
      const parent: string | undefined = this.workspace.request(selected)?.parentId;
      if (parent !== undefined) {
        return parent;
      }
    }
    return this.workspace.foldersIn(null)[0]?.id ?? null;
  }

  /**
   * Adds a request to a named collection or folder, opens the branch so the new row is visible, and
   * opens the request in the well.
   *
   * Split out from {@link addRequest} because the toolbar has to guess which folder was meant while a
   * row menu already knows: right-clicking a folder says exactly where the request goes.
   * @param folderId The identifier of the collection or folder to add to.
   */
  private addRequestTo(folderId: string): void {
    const request: ApiRequest = this.workspace.addRequest(folderId, { url: '{{base_url}}/' });
    this.reveal(folderId);
    this.selectedId.set(request.id);
    this.opener.open(request.id);
  }

  /**
   * Opens a collection or folder and every folder it is inside, so what is in it is in view.
   * @param folderId The identifier of the collection or folder.
   */
  private reveal(folderId: string): void {
    const chain: readonly string[] = this.workspace
      .folderPath(folderId)
      .map((folder: ApiFolder): string => folder.id);
    this.expanded.update(
      (ids: ReadonlySet<string>): ReadonlySet<string> =>
        new Set<string>([...ids, ...chain, folderId]),
    );
  }

  /**
   * Toggles a row's expansion.
   * @param id The row identifier.
   */
  private toggle(id: string): void {
    this.expanded.update((ids: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set<string>(ids);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }
}
