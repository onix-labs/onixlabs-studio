import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  signal,
  Signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import {
  ProjectAction,
  ProjectEntry,
  ProjectModel,
  ProjectOperationResult,
} from '@shared/api/project-system';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { FileOpener } from '@shared/angular/services/file-opener/file-opener';
import {
  SearchCoverage,
  SolutionModel,
  SolutionRow,
} from '@features/workspace/angular/project/solution-model';
import {
  ExplorerScmState,
  isChangedState,
  scmRowFields,
  WorkspaceGit,
} from '@features/workspace/angular/workspace-git/workspace-git';
import {
  ExplorerVcsMenu,
  ExplorerVcsTarget,
} from '@features/workspace/angular/workspace-git/explorer-vcs-menu';
import { Log } from '@shared/angular/services/log/log';
import { EntryRename } from '@shared/angular/services/rename/entry-rename';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { FileOperationResult } from '@shared/api/workspace-channels';
import { RowEditSelection } from '@shared/angular/components/row-edit-field/row-edit-field';
import { ExplorerFilterKind } from '@shared/angular/services/explorer-filter/explorer-filter';
import { WorkspaceProblems } from '@features/workspace/angular/workspace-problems/workspace-problems';
import { DiagnosticSeverity } from '@shared/angular/services/diagnostics/diagnostics';
import { Icon } from '@shared/angular/icons/icon';
import {
  ExplorerFilterState,
  ExplorerToolbar,
} from '@shared/angular/components/explorer-toolbar/explorer-toolbar';
import { HighlightedText } from '@shared/angular/components/highlighted-text/highlighted-text';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { PanelStatus } from '@shared/angular/components/panel-status/panel-status';
import { MenuItem } from '@shared/angular/components/menu/menu';
import { Settings } from '@shared/angular/services/settings/settings';
import type { WhenBuildRunning } from '@shared/angular/services/settings/settings-registry';
import { WorkspaceDocumentCommands } from '@features/workspace/angular/workspace-document-commands/workspace-document-commands';
import { Modal } from '@shared/angular/components/modal/modal';
import { ModalContent } from '@shared/angular/components/modal/modal-content';
import { Notifications } from '@shared/angular/services/notifications/notifications';
import { Shell } from '@shared/angular/services/shell/shell';
import { LiveServerSession } from '@features/workspace/angular/live-server/live-server-session';
import { OPEN_WITH_LIVE_SERVER } from '@features/workspace/angular/live-server/live-server-labels';
import { OPEN_IN_FILE_SYSTEM_LABEL } from '@shared/angular/services/shell/shell-labels';
import { BuildRunner } from '@shared/angular/services/tasks/build-runner';
import {
  EXCLUDED_ROW_FIELDS,
  ExplorerExclusions,
} from '@shared/angular/services/explorer-filter/explorer-exclusions';
import {
  TreeSelectGesture,
  TreeSelection,
} from '@shared/angular/components/tree-view/tree-selection';
import {
  TreeEdit,
  TreeMenuSelection,
  TreeRow,
  TreeView,
} from '@shared/angular/components/tree-view/tree-view';
import {
  DELETE_CHORD,
  OPEN_CHORD,
  RENAME_CHORD,
} from '@shared/angular/services/keybindings/row-chords';

/**
 * Identifies the context-menu and toolbar actions the panel offers.
 */
const ACTION_OPEN: string = 'open';
const ACTION_OPEN_AS_CODE: string = 'open-as-code';
const ACTION_LIVE_SERVER: string = 'open-with-live-server';
const ACTION_EDIT_PROJECT: string = 'edit-project';
const ACTION_COPY_PATH: string = 'copy-path';
const ACTION_COPY_RELATIVE: string = 'copy-relative-path';
const ACTION_REVEAL: string = 'reveal';
const ACTION_OPTIONS: string = 'options';
const ACTION_FOLLOW: string = 'follow-active';
const ACTION_GIT_STATUS: string = 'git-status';
const ACTION_COLLAPSE_EMPTY_FOLDERS: string = 'collapse-empty-folders';
const ACTION_NEST_FILES: string = 'nest-files';
const ACTION_RELOAD: string = 'reload';
const ACTION_OPEN_ROOT: string = 'open-root';
const ACTION_RENAME_FOLDER: string = 'rename-folder';
const ACTION_RETRY: string = 'retry-load';

/**
 * Identifies the Rename action on a file or a folder on disk.
 */
const ACTION_RENAME: string = 'rename';

/**
 * Identifies the Delete action on a file or a folder on disk, or on several.
 */
const ACTION_DELETE: string = 'delete';

/**
 * Identifies the New File and New Folder actions on a project, a folder on disk, or a file.
 */
const ACTION_NEW_FILE: string = 'new-file';
const ACTION_NEW_FOLDER: string = 'new-folder';

/**
 * Identifies the placeholder row a create shows while its entry is being named. It cannot collide with
 * a real row's key, which never contains a NUL.
 */
const PLACEHOLDER_KEY: string = '\u0000new-entry';

/**
 * Identifies the Exclude and Include actions on what a row stands for on disk (#1252), and the Show
 * Hidden Files switch.
 */
const ACTION_EXCLUDE: string = 'exclude';
const ACTION_INCLUDE: string = 'include';
const ACTION_SHOW_HIDDEN: string = 'show-hidden';

/**
 * Prefixes the context-menu id of a capability action run against a single project, so the handler can
 * tell a project verb from the panel's own commands and recover which verb it was.
 */
const PROJECT_ACTION_PREFIX: string = 'project-action:';

/**
 * The capability actions a project row offers, in the order they are shown, each with the label it is
 * shown under.
 *
 * The order is the ribbon's: the compile-time verbs first, then the ones that do something with what
 * was compiled. A project offers whichever of these its project system declares *and* its toolchain
 * can express against one project — the rest are omitted, never disabled, so the menu never promises a
 * narrowing it cannot perform.
 */
const PROJECT_ACTIONS: readonly {
  readonly action: ProjectAction;
  readonly label: string;
  readonly icon: Icon;
}[] = [
  { action: 'build', label: 'Build', icon: Icon.BUILD },
  { action: 'rebuild', label: 'Rebuild', icon: Icon.REBUILD },
  { action: 'clean', label: 'Clean', icon: Icon.CLEAN },
  { action: 'test', label: 'Test', icon: Icon.TEST },
  { action: 'publish', label: 'Publish', icon: Icon.PUBLISH },
  { action: 'restore', label: 'Restore', icon: Icon.RESTORE },
];

/**
 * A capability action awaiting the user's confirmation to stop a busy Build terminal and take it over.
 */
interface PendingProjectAction {
  /**
   * Gets the action the user chose.
   */
  readonly action: ProjectAction;

  /**
   * Gets the label the action was chosen under, used to name it in the prompt.
   */
  readonly label: string;

  /**
   * Gets the project the action runs against.
   */
  readonly project: ProjectEntry;
}

/**
 * A file or folder being created: a placeholder row, named in place, beneath the row that holds it.
 */
interface PendingCreate {
  /**
   * Gets whether a file or a folder is being created.
   */
  readonly kind: 'new-file' | 'new-folder';

  /**
   * Gets the absolute path of the directory it is created in.
   */
  readonly directory: string;

  /**
   * Gets the row the placeholder shows beneath: the project, the folder, or the root row.
   */
  readonly parent: SolutionRow;
}

/**
 * Renders the logical solution model (solution folders, projects, and each project's files) as the body
 * of the Solution Explorer dock panel, through the shared {@link TreeView} — distinct from the File
 * Explorer's filesystem tree. The model and its expansion/loading state come from the tab-scoped
 * {@link SolutionModel}; a project's files load on first expansion. Clicking an expandable row toggles
 * it; clicking a file opens it.
 */
@Component({
  selector: 'app-solution-panel',
  imports: [
    AppIcon,
    TreeView,
    ExplorerToolbar,
    HighlightedText,
    Modal,
    ModalContent,
    Button,
    ButtonRow,
    PanelStatus,
  ],
  templateUrl: './solution-panel.html',
  styleUrl: './solution-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SolutionPanel {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the dock panel descriptor this body renders. Supplied by the dock outlet; unused here because
   * the dock chrome renders the title.
   */
  public readonly panel: InputSignal<DockPanel> = input.required<DockPanel>();

  /**
   * Holds the tab-scoped solution model the panel renders.
   */
  private readonly solution: SolutionModel = inject(SolutionModel);

  /**
   * Holds the opener used to open a file into an editor tab.
   */
  private readonly fileOpener: FileOpener = inject(FileOpener);

  /**
   * Holds the workspace git status the rows are decorated from.
   */
  private readonly git: WorkspaceGit = inject(WorkspaceGit);

  /**
   * Holds where the workspace's problems are, for the error squiggles and the filter (#1182 follow-up).
   */
  private readonly problems: WorkspaceProblems = inject(WorkspaceProblems);

  /**
   * Holds the settings that decide how a file opens and how a delete goes.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the seam that saves documents before a build.
   */
  private readonly documentCommands: WorkspaceDocumentCommands = inject(WorkspaceDocumentCommands);

  /**
   * Gets whether a delete is permanent: Move to Trash is off.
   */
  protected readonly deletesPermanently: Signal<boolean> = computed(
    (): boolean => !this.settings.value('workspaces.moveToTrash')(),
  );

  /**
   * Holds the version-control commands a row offers, shared with the File Explorer (#1041).
   */
  private readonly vcsMenu: ExplorerVcsMenu = inject(ExplorerVcsMenu);

  /**
   * Holds the structured logger for solution explorer actions.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the shell service used to reveal a path in the operating system's file manager.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds this tab's live server, which serves a page the user opens with it (#1062).
   */
  private readonly liveServer: LiveServerSession = inject(LiveServerSession);

  /**
   * Holds this workspace's build runner, which the row's capability actions dispatch into.
   *
   * Injected directly rather than through the {@link import('@shared/angular/services/tasks/builds').Builds}
   * seam: that seam routes to whichever workspace is *active*, whereas this panel belongs to one
   * directory view and must act on its own workspace — the same one whose projects it is showing.
   */
  private readonly buildRunner: BuildRunner = inject(BuildRunner);

  /**
   * Holds the workspace, whose files and folders the Solution Explorer renames and deletes on disk.
   */
  private readonly workspace: Workspace = inject(Workspace);

  /**
   * Holds the files and folders the workspace excludes, and whether hidden things show (#1252).
   */
  private readonly exclusions: ExplorerExclusions = inject(ExplorerExclusions);

  /**
   * Holds the rename a file or folder on disk commits through, which brings what refers to it along.
   */
  private readonly entryRename: EntryRename = inject(EntryRename);

  /**
   * Holds the rows awaiting the delete confirmation, or null when it is closed.
   */
  public readonly deleteTargets: WritableSignal<readonly SolutionRow[] | null> = signal<
    readonly SolutionRow[] | null
  >(null);

  /**
   * Gets the files nested beneath the rows awaiting deletion that are not among them, which the
   * confirmation asks about: deleted with them, or left as files of their own.
   */
  protected readonly deleteNested: Signal<readonly string[]> = computed((): readonly string[] => {
    const targets: readonly SolutionRow[] = this.deleteTargets() ?? [];
    const named: ReadonlySet<string> = new Set<string>(
      targets.flatMap((row: SolutionRow): string[] => (row.path === null ? [] : [row.path])),
    );
    return [
      ...new Set<string>(targets.flatMap((row: SolutionRow): readonly string[] => row.nestedPaths)),
    ].filter((path: string): boolean => !named.has(path));
  });

  /**
   * Gets the delete confirmation's heading: the entry by name, or how many there are — and how many
   * files are nested beneath them.
   */
  protected readonly deleteTitle: Signal<string> = computed((): string => {
    const targets: readonly SolutionRow[] = this.deleteTargets() ?? [];
    const nested: number = this.deleteNested().length;
    const named: string = targets.length === 1 ? targets[0].label : `${targets.length} items`;
    const all: string =
      nested === 0 ? named : `${named} and ${nested} Nested File${nested === 1 ? '' : 's'}`;
    return this.deletesPermanently() ? `Delete ${all} Permanently?` : `Delete ${all}?`;
  });

  /**
   * Gets the label of the confirmation's button that deletes what was chosen and keeps the files
   * nested beneath it.
   */
  protected readonly deleteOnlyLabel: Signal<string> = computed((): string => {
    const targets: readonly SolutionRow[] = this.deleteTargets() ?? [];
    return targets.length === 1 ? `Only ${targets[0].label}` : 'Only the Selected';
  });

  /**
   * Gets the names of the files nested beneath the rows awaiting deletion, for the confirmation.
   */
  protected readonly deleteNestedNames: Signal<string> = computed((): string =>
    listNames(this.deleteNested().map(fileName)),
  );

  /**
   * Asks to delete rows: with the confirmation, unless Confirm Before Deleting is off and they are only
   * going to the Trash. A permanent delete always asks, and so does one of a file with others nested
   * beneath it: whether they go too is a question only the user can answer.
   * @param targets The rows.
   */
  private requestDelete(targets: readonly SolutionRow[]): void {
    this.deleteTargets.set(targets);
    if (
      !this.deletesPermanently() &&
      !this.settings.get('workspaces.confirmBeforeDeleting') &&
      this.deleteNested().length === 0
    ) {
      void this.confirmDelete();
    }
  }

  /**
   * Holds the row being renamed in place — a solution folder, a file or a folder on disk — or null
   * when none is.
   */
  public readonly renameTarget: WritableSignal<SolutionRow | null> = signal<SolutionRow | null>(
    null,
  );

  /**
   * Holds the file or folder being created and named in place, or null when none is.
   */
  public readonly creating: WritableSignal<PendingCreate | null> = signal<PendingCreate | null>(
    null,
  );

  /**
   * Abandons a create whose holding row has left the tree — deleted, filtered out, or gone with a
   * reload — since its placeholder, and the field in it, went with the row. Left standing it would
   * keep Rename from opening, and bring the placeholder back if the row returned.
   */
  private readonly abandonOrphanedCreate: unknown = effect((): void => {
    const create: PendingCreate | null = this.creating();
    if (
      create !== null &&
      !this.shownRows().some((row: SolutionRow): boolean => row.key === create.parent.key)
    ) {
      untracked((): void => this.creating.set(null));
    }
  });

  /**
   * Gets the key of the row being named in place — a create's placeholder, or the row being renamed —
   * or null when none is.
   */
  protected readonly editingKey: Signal<string | null> = computed((): string | null =>
    this.creating() !== null ? PLACEHOLDER_KEY : (this.renameTarget()?.key ?? null),
  );

  /**
   * Gets the name the field starts from: empty for a create, the row's name for a rename.
   */
  protected readonly editValue: Signal<string> = computed((): string =>
    this.creating() !== null ? '' : (this.renameTarget()?.label ?? ''),
  );

  /**
   * Holds the notification sink a refused rename is reported through.
   */
  private readonly notifications: Notifications = inject(Notifications);

  /**
   * Holds the project action awaiting the user's stop-and-restart confirmation, or null when none is.
   * Set when a verb is chosen while the Build terminal is busy; the modal it opens either dispatches
   * with restart granted or discards the request. A busy build is never stopped silently.
   */
  protected readonly pendingAction: WritableSignal<PendingProjectAction | null> =
    signal<PendingProjectAction | null>(null);

  /**
   * Gets the toolbar's overflow items: the actions that belong to the panel as a whole rather than to
   * any one row, which is what the row context menu is for.
   *
   * The panel's two standing switches are gathered under an Options submenu, leaving the top level to
   * the commands — things that happen once when chosen. Each switch carries a checkbox showing its
   * current state, so the menu answers "is this on?" without the user having to look at the tree and
   * infer it. Computed rather than fixed for exactly that reason: the boxes must read the model each
   * time the menu opens.
   */
  public readonly moreItems: Signal<readonly MenuItem[]> = computed((): readonly MenuItem[] => [
    {
      id: ACTION_OPTIONS,
      label: 'Options',
      icon: Icon.OPTIONS,
      children: [
        {
          id: ACTION_FOLLOW,
          label: 'Follow Focused Document',
          checked: this.solution.followsActiveDocument(),
        },
        {
          id: ACTION_GIT_STATUS,
          label: 'Show Git Status',
          checked: this.solution.showsGitStatus(),
        },
        {
          id: ACTION_COLLAPSE_EMPTY_FOLDERS,
          label: 'Collapse Empty Folders',
          checked: this.solution.collapsesEmptyFolders(),
        },
        {
          id: ACTION_NEST_FILES,
          label: 'Nest Related Files',
          checked: this.solution.nestsFiles(),
        },
        {
          id: ACTION_SHOW_HIDDEN,
          label: 'Show Hidden Files',
          checked: this.exclusions.showsHidden(),
        },
      ],
    },
    { id: ACTION_OPEN_ROOT, label: OPEN_IN_FILE_SYSTEM_LABEL, icon: Icon.DIRECTORY },
    { id: ACTION_RELOAD, label: 'Reload Solution', icon: Icon.REFRESH },
  ]);

  /**
   * Builds a row's context-menu items.
   *
   * Bound as a value rather than a method, because the tree calls it as its item factory when a menu
   * opens — `this` must stay this component. Items that do not apply to the row are omitted rather
   * than disabled: unlike a fixed toolbar menu, a context menu is summoned onto a specific row, so
   * there is no expectation of a stable shape to preserve.
   */
  public readonly contextMenuFor: (treeRow: TreeRow) => readonly MenuItem[] = (
    treeRow: TreeRow,
  ): readonly MenuItem[] => {
    const targets: readonly SolutionRow[] = this.targetsOf(treeRow);
    if (targets.length > 1) {
      return this.selectionItems(targets);
    }
    const row: SolutionRow = this.rowOf(treeRow);
    const path: string | null = this.pathFor(row);
    const items: MenuItem[] = [];

    // First on a project whose contents could not be loaded: it is what the row is waiting on.
    if (row.kind === 'project' && row.error !== null) {
      items.push({
        id: ACTION_RETRY,
        label: $localize`:Solution Explorer context menu, on a project whose contents could not be loaded:Try Loading Again`,
        icon: Icon.REFRESH,
      });
    }
    if (row.kind === 'file') {
      items.push({ id: ACTION_OPEN, label: 'Open', icon: Icon.FILE, chord: OPEN_CHORD });
      if (path?.toLowerCase().endsWith('.svg') === true) {
        items.push({ id: ACTION_OPEN_AS_CODE, label: 'Open as Code', icon: Icon.CODE });
      }
      if (path !== null && this.liveServer.opens(path)) {
        items.push({
          id: ACTION_LIVE_SERVER,
          label: OPEN_WITH_LIVE_SERVER,
          icon: Icon.LIVE_SERVER,
        });
      }
    }
    // Wherever the row stands for a directory to create in: inside a project or a folder, alongside a
    // file — as the File Explorer offers them.
    const creates: boolean = this.createTargetOf(row) !== null;
    if (creates) {
      items.push(
        { id: ACTION_NEW_FILE, label: 'New File', icon: Icon.FILE },
        { id: ACTION_NEW_FOLDER, label: 'New Folder', icon: Icon.DIRECTORY },
      );
    }
    if (row.kind === 'project') {
      items.push({ id: ACTION_EDIT_PROJECT, label: 'Edit Project File', icon: Icon.PROJECT });
      items.push(...this.projectActionItems(row));
    }
    // A solution folder stands for no directory, so it gets none of the path commands — but the
    // solution file names it, and providers that can rewrite that name say so through their
    // capabilities. One that cannot leaves the row menu-less, exactly as before.
    if (row.kind === 'folder' && this.model()?.capabilities.renamesSolutionFolders === true) {
      items.push({
        id: ACTION_RENAME_FOLDER,
        label: 'Rename',
        icon: Icon.PENCIL,
        chord: RENAME_CHORD,
      });
    }
    if (path !== null) {
      if (creates) {
        items.push({ id: 'solution-menu.sep-paths', label: '', separator: true });
      }
      items.push(
        { id: ACTION_COPY_PATH, label: 'Copy Path', icon: Icon.COPY },
        { id: ACTION_COPY_RELATIVE, label: 'Copy Relative Path', icon: Icon.COPY },
        { id: ACTION_REVEAL, label: OPEN_IN_FILE_SYSTEM_LABEL, icon: Icon.DIRECTORY },
      );
      // Under one separator, pushed only when there is something for it to divide.
      const vcs: readonly MenuItem[] = this.vcsMenu.itemsFor([this.vcsTarget(row, path)]);
      if (vcs.length > 0) {
        items.push({ id: 'solution-menu.sep-vcs', label: '', separator: true }, ...vcs);
      }
      items.push(...this.exclusionItems([row]));
      // A file, or a folder on disk, is renamed and deleted as the File Explorer does it. A project
      // and a solution folder are what the solution declares, and keep their own commands.
      if (onDisk(row)) {
        items.push(
          { id: 'solution-menu.sep-edit', label: '', separator: true },
          { id: ACTION_RENAME, label: 'Rename', icon: Icon.PENCIL, chord: RENAME_CHORD },
          { id: ACTION_DELETE, label: 'Delete', icon: Icon.TRASH, chord: DELETE_CHORD },
        );
      }
    }
    return items;
  };

  /**
   * Turns a solution folder's row into a field seeded with its current name, so the common edit
   * (adjusting a word) does not begin with retyping the whole thing.
   * @param row The solution-folder row to rename.
   */
  private beginRename(row: SolutionRow): void {
    this.log.info('workspace.solution', 'Rename', row.kind, row.key);
    this.creating.set(null);
    this.renameTarget.set(row);
  }

  /**
   * Gets what the rename field selects to begin with: a file's name without its extension, so the
   * common edit keeps the extension; a folder's whole name.
   */
  protected readonly renameSelection: Signal<RowEditSelection> = computed((): RowEditSelection =>
    this.creating() === null && this.renameTarget()?.kind === 'file' ? 'stem' : 'all',
  );

  /**
   * Ends the rename without acting on it — abandoned, or committed with no new name to apply.
   */
  public cancelRename(): void {
    this.renameTarget.set(null);
    this.creating.set(null);
  }

  /**
   * Begins a create from a row: opens the row that will hold the new entry when it is closed, so the
   * entry has somewhere to appear, then shows a placeholder beneath it to be named. From a file, the
   * entry goes alongside it, beneath whichever project or folder holds the file.
   * @param kind Whether a file or a folder is being created.
   * @param row The row the create was chosen on.
   */
  private beginCreate(kind: 'new-file' | 'new-folder', row: SolutionRow): void {
    const target: Omit<PendingCreate, 'kind'> | null = this.createTargetOf(row);
    if (target === null) {
      return;
    }
    this.log.info(
      'workspace.solution',
      kind === 'new-file' ? 'New file' : 'New folder',
      target.directory,
    );
    this.solution.expand(target.parent);
    this.renameTarget.set(null);
    this.creating.set({ kind, ...target });
  }

  /**
   * Works out where a create chosen on a row goes, and which row holds the new entry.
   *
   * From a file, the entry goes alongside it — but only when the row holding the file stands for the
   * directory the file is in. A linked file shows beneath a folder that is only logical, or in a
   * directory other than the one its row sits in: a new entry made beside it would land somewhere the
   * tree does not show, so none is offered there.
   * @param row The row.
   * @returns Returns the directory and the holding row, or null when the row offers no create.
   */
  private createTargetOf(row: SolutionRow): Omit<PendingCreate, 'kind'> | null {
    const directory: string | null = this.solution.creationDirectory(row);
    if (directory === null) {
      return null;
    }
    if (row.kind !== 'file') {
      return { directory, parent: row };
    }
    const parent: SolutionRow | null = this.holderOf(row);
    return parent !== null && this.solution.creationDirectory(parent) === directory
      ? { directory, parent }
      : null;
  }

  /**
   * Finds the row that holds a file's row: the nearest project, folder or root row above it. A file
   * nested beneath another by File Nesting is held by whatever holds that one.
   * @param row The file's row.
   * @returns Returns the row, or null when the file's row is not showing.
   */
  private holderOf(row: SolutionRow): SolutionRow | null {
    const rows: readonly SolutionRow[] = this.shownRows();
    const index: number = rows.findIndex(
      (candidate: SolutionRow): boolean => candidate.key === row.key,
    );
    for (let above: number = index - 1; above >= 0; above--) {
      if (rows[above].depth < row.depth && rows[above].kind !== 'file') {
        return rows[above];
      }
    }
    return null;
  }

  /**
   * Creates the file or folder being named, then ends the edit. A failure is reported as a
   * notification, as a refused rename is. A new file opens, since it is what the user is about to type
   * into; a new folder shows in the tree though its project lists nothing in it yet.
   * @param create The create being named.
   * @param name The trimmed name it was given.
   * @returns Returns a promise that resolves once the create has been attempted.
   */
  private async commitCreate(create: PendingCreate, name: string): Promise<void> {
    const result: FileOperationResult =
      create.kind === 'new-folder'
        ? await this.workspace.createFolder(create.directory, name)
        : await this.workspace.createFile(create.directory, name);
    if (!result.success) {
      const title: string =
        create.kind === 'new-folder' ? 'Could not create folder' : 'Could not create file';
      this.log.warn('workspace.solution', title, result.error);
      this.notifications.notify({ severity: 'error', title, detail: result.error });
      return;
    }
    if (result.path === undefined) {
      return;
    }
    if (create.kind === 'new-folder') {
      this.solution.noteCreatedFolder(result.path);
      return;
    }
    void this.fileOpener.openPath(result.path);
  }

  /**
   * Renames the solution folder being edited to the name its row was given, then ends the edit.
   *
   * The row returns to showing the folder whether or not the write took: a refusal is reported as a
   * notification, and holding the field open over a name the main process has already rejected would
   * leave the user retyping into a box that does not say which part it objected to. A name with a path
   * separator is refused here, before the write: a solution folder is one segment of a declared path,
   * and a slash would silently nest it instead.
   * @param commit The edited row and the trimmed name it was given.
   * @returns Returns a promise that resolves once the rename has been attempted.
   */
  public async commitRename(commit: TreeEdit): Promise<void> {
    const create: PendingCreate | null = this.creating();
    if (create !== null) {
      if (commit.row.id === PLACEHOLDER_KEY) {
        this.creating.set(null);
        await this.commitCreate(create, commit.value);
      }
      return;
    }
    const row: SolutionRow | null = this.renameTarget();
    if (commit.row.id !== row?.key) {
      return;
    }
    this.renameTarget.set(null);
    if (/[/\\]/.test(commit.value)) {
      this.reportRenameFailure(
        row.kind === 'file'
          ? 'A file name cannot contain a slash.'
          : 'A folder name cannot contain a slash.',
      );
      return;
    }
    if (commit.value === row.label) {
      return;
    }
    if (onDisk(row)) {
      const path: string | null = this.pathFor(row);
      if (path === null) {
        return;
      }
      // On disk, as the File Explorer renames it — open documents follow — and the solution's own
      // watch re-reads the project, keeping what is expanded. A file with others nested beneath it
      // takes them along, and the type they share.
      const renamed: FileOperationResult =
        row.nestedPaths.length > 0
          ? await this.entryRename.renameGroup(path, commit.value, row.nestedPaths)
          : await this.entryRename.rename(path, commit.value);
      if (!renamed.success) {
        this.reportRenameFailure(renamed.error);
      } else if (row.kind === 'item-folder') {
        // A created folder that is still empty shows only because the model was told of it.
        this.solution.renameCreatedFolder(path, renamed.path);
      }
      return;
    }
    const result: ProjectOperationResult = await this.solution.renameSolutionFolder(
      row,
      commit.value,
    );
    if (!result.success) {
      this.reportRenameFailure(result.error);
    }
  }

  /**
   * Closes the delete confirmation without deleting anything.
   */
  public cancelDelete(): void {
    this.deleteTargets.set(null);
  }

  /**
   * Deletes the rows the confirmation was opened for, to the Trash where the platform allows it, as
   * the File Explorer does — reporting what could not be deleted, and what was deleted for good for
   * want of a Trash.
   * @param withNested Whether the files nested beneath them go too; left out, they stay as files of
   * their own.
   * @returns Returns a promise that resolves once every deletion has been attempted.
   */
  public async confirmDelete(withNested: boolean = false): Promise<void> {
    const targets: readonly SolutionRow[] | null = this.deleteTargets();
    if (targets === null || targets.length === 0) {
      return;
    }
    const entries: readonly DeleteEntry[] = [
      ...targets.flatMap((row: SolutionRow): DeleteEntry[] => {
        const path: string | null = this.pathFor(row);
        return path === null ? [] : [{ path, name: row.label }];
      }),
      ...(withNested
        ? this.deleteNested().map((path: string): DeleteEntry => ({ path, name: fileName(path) }))
        : []),
    ];
    this.deleteTargets.set(null);
    const failed: { entry: DeleteEntry; error: string | undefined }[] = [];
    const permanent: DeleteEntry[] = [];
    for (const entry of entries) {
      this.log.info('workspace.solution', 'Delete requested', entry.path);
      const result: FileOperationResult = await this.workspace.delete(
        entry.path,
        this.deletesPermanently(),
      );
      if (!result.success) {
        failed.push({ entry, error: result.error });
        // A created folder already gone from disk fails to delete; stop showing it, all the same.
        void this.solution.pruneCreatedFolders(new Set<string>([entry.path]));
        continue;
      }
      this.solution.forgetCreatedFolder(entry.path);
      if (result.trashed === false && !this.deletesPermanently()) {
        permanent.push(entry);
      }
    }
    if (failed.length > 0) {
      this.notifications.notify({
        severity: 'error',
        title:
          failed.length === 1 && entries.length === 1
            ? 'Could not delete'
            : `Could not delete ${failed.length} of ${entries.length} items`,
        detail:
          failed.length === 1
            ? failed[0].error
            : failed.map(({ entry }: { entry: DeleteEntry }): string => entry.name).join(', '),
      });
    }
    if (permanent.length > 0) {
      this.notifications.notify({
        severity: 'warning',
        title:
          permanent.length === 1
            ? `Deleted “${permanent[0].name}” permanently`
            : `Deleted ${permanent.length} items permanently`,
        detail: 'This location has no Trash, so it could not be recovered from there.',
      });
    }
  }

  /**
   * Reports a rename that did not take, since the row it was typed into has already closed.
   * @param detail Why it did not take, when that is known.
   */
  private reportRenameFailure(detail: string | undefined): void {
    this.log.warn('workspace.solution', 'Could not rename folder', detail);
    this.notifications.notify({
      severity: 'error',
      title: 'Could not rename folder',
      detail,
    });
  }

  /**
   * Builds the capability-action items for a project row: the verbs its project system declares,
   * narrowed to those its toolchain can actually aim at one project, under a separator that keeps them
   * apart from the row's file commands.
   *
   * Two independent gates, and both must pass. `ProjectCapabilities.actions` says what the ecosystem
   * *has* — a Node package with no `test` script has no Test. {@link BuildRunner.supportsProjectAction}
   * says what it can *narrow* — Go has Build, but models one project per root, so a per-project Build
   * would be the workspace build wearing a project's name. Failing either gate omits the verb, which
   * is the whole point: the menu never offers a project build it would have to widen.
   * @param row The project row.
   * @returns Returns the action items, or an empty list when the row offers none.
   */
  private projectActionItems(row: SolutionRow): readonly MenuItem[] {
    const declared: readonly ProjectAction[] = this.model()?.capabilities.actions ?? [];
    if (this.projectFor(row) === null) {
      return [];
    }
    const verbs: readonly MenuItem[] = PROJECT_ACTIONS.filter(
      (candidate: { action: ProjectAction }): boolean =>
        declared.includes(candidate.action) &&
        this.buildRunner.supportsProjectAction(candidate.action),
    ).map((candidate: { action: ProjectAction; label: string; icon: Icon }): MenuItem => ({
      id: `${PROJECT_ACTION_PREFIX}${candidate.action}`,
      label: candidate.label,
      icon: candidate.icon,
    }));
    if (verbs.length === 0) {
      return [];
    }
    // A separator is a rule in its own right, not a flag on the item below it — so it is only pushed
    // once there is something for it to divide.
    return [{ id: 'project-action.sep', label: '', separator: true }, ...verbs];
  }

  /**
   * Resolves the project a row stands for, by matching the row's path against the model's projects.
   *
   * Matched rather than synthesised from the row, because the families that address a project by name
   * (Cargo's `-p`) need the project system's own name for it — a crate's package name, which need not
   * be its directory's — and the row carries only what it displays.
   * @param row The row to resolve.
   * @returns Returns the project, or null when the row stands for none.
   */
  private projectFor(row: SolutionRow): ProjectEntry | null {
    if (row.kind !== 'project' || row.path === null) {
      return null;
    }
    return (
      this.model()?.projects.find((entry: ProjectEntry): boolean => entry.path === row.path) ?? null
    );
  }

  /**
   * Resolves the path a row's commands act on.
   *
   * The workspace root row carries no path of its own — it is synthesised to head the tree rather
   * than read from the project model — but it plainly stands for the root directory, and offering
   * nothing on the one row every solution has reads as a broken menu. Solution folders are the
   * opposite case and genuinely resolve to nothing: they are groupings inside the `.sln` with no
   * directory behind them, so a path command would have to invent one.
   * @param row The row to resolve.
   * @returns Returns the path the row's commands act on, or null when it stands for nothing on disk.
   */
  private pathFor(row: SolutionRow): string | null {
    if (row.path !== null) {
      return row.path;
    }
    return row.kind === 'solution' ? (this.model()?.root ?? null) : null;
  }

  /**
   * Gets the current solution model, or null when there is none (the empty state).
   */
  public readonly model: Signal<ProjectModel | null> = this.solution.model;

  /**
   * Gets how much of the solution a search covers while projects are still loading, or null when it
   * covers everything (#1602).
   */
  protected readonly searchCoverage: Signal<SearchCoverage | null> = this.solution.searchCoverage;

  /**
   * Gets the active search query, bound to the toolbar's search box.
   */
  protected readonly query: Signal<string> = this.solution.query;

  /**
   * Gets the key of the selected row, or null when nothing is selected.
   */
  protected readonly selectedKey: Signal<string | null> = this.solution.selectedKey;

  /**
   * Holds which rows are selected (#1048). The solution model's selected key is the row last acted
   * on; this holds the rest of a multi-row selection around it.
   */
  protected readonly selection: TreeSelection = new TreeSelection();

  /**
   * Keeps the selection in step when the selected row is moved from outside — following the focused
   * document, a click on empty space — by making that row the selection.
   */
  private readonly followSelectedKey: unknown = effect((): void => {
    const key: string | null = this.solution.selectedKey();
    untracked((): void => {
      if (key !== this.selection.focused()) {
        this.selection.replace(key);
      }
    });
  });

  /**
   * Gets the solution's visible rows mapped to tree rows for the shared {@link TreeView}.
   */
  protected readonly rows: Signal<readonly TreeRow[]> = computed((): readonly TreeRow[] =>
    this.withPlaceholder(this.shownRows()).map((row: SolutionRow): TreeRow => ({
      id: row.key,
      depth: row.depth,
      expandable: row.expandable,
      expanded: row.expanded,
      // A file with others nested beneath it opens as well as expands.
      ...(row.nestedPaths.length > 0 ? { opens: true } : {}),
      // Greyed out until what it stands for has arrived. Presentation only: an unready project is
      // still expandable, and expanding one is how its contents get requested ahead of the sweep.
      disabled: row.pending,
      // How version control sees what the row stands for, in colour (#860) — when the Solution
      // Explorer shows source-control state at all.
      ...(this.solution.showsGitStatus() ? scmRowFields(this.scmStateFor(row)) : {}),
      // An excluded entry shows only while hidden things do, greyed so it can be included again.
      ...(this.isExcludedRow(row) ? EXCLUDED_ROW_FIELDS : {}),
      // A project whose contents could not be loaded says why (#1602).
      ...(row.error !== null ? { hint: row.error } : {}),
      // An error in what the row stands for, or anywhere beneath it, squiggles its name.
      ...(this.settings.value('workspaces.showErrorSquiggles')() && this.hasProblems(row, 'error')
        ? { squiggle: true }
        : {}),
      data: row,
    })),
  );

  /**
   * Gets where the selection is, for the status strip: the folder holding what the selected row stands
   * for, from the solution's folder down (`studio/src/App`) — or the solution's folder alone when
   * nothing is selected, or the row stands for no file of its own (a solution folder).
   */
  protected readonly statusLocation: Signal<string> = computed((): string => {
    const root: string = this.model()?.root ?? '';
    const rootName: string =
      root
        .split(/[\\/]/)
        .filter((part: string): boolean => part !== '')
        .pop() ?? '';
    const key: string | null = this.solution.selectedKey();
    const row: SolutionRow | undefined =
      key === null
        ? undefined
        : this.solution.rows().find((candidate: SolutionRow): boolean => candidate.key === key);
    if (row?.path === null || row?.path === undefined) {
      return rootName;
    }
    const relative: string = this.relativePath(row.path);
    const cut: number = Math.max(relative.lastIndexOf('/'), relative.lastIndexOf('\\'));
    return cut < 0 ? rootName : `${rootName}/${relative.slice(0, cut).replaceAll('\\', '/')}`;
  });

  /**
   * Gets what is selected, for the status strip: the row's label and icon, how many rows when several
   * are, or null when nothing is.
   */
  protected readonly statusSelection: Signal<{
    readonly text: string;
    readonly icon: Icon;
  } | null> = computed((): { readonly text: string; readonly icon: Icon } | null => {
    const count: number = this.selection.ids().length;
    if (count > 1) {
      return { text: `${count} selections`, icon: Icon.LIST_ALL };
    }
    const key: string | null = this.solution.selectedKey();
    const row: SolutionRow | undefined =
      key === null
        ? undefined
        : this.solution.rows().find((candidate: SolutionRow): boolean => candidate.key === key);
    return row === undefined ? null : { text: row.label, icon: this.iconFor(row) };
  });

  /**
   * Gets the kinds the tree is narrowed to that can narrow it here (#1182 follow-up): those ticked,
   * less Show Differences outside a repository, where nothing is changed.
   */
  private readonly filterKinds: Signal<ReadonlySet<ExplorerFilterKind>> = computed(
    (): ReadonlySet<ExplorerFilterKind> => {
      const selected: ReadonlySet<ExplorerFilterKind> = this.solution.filter.selected();
      if (!selected.has('changes') || this.git.isRepository()) {
        return selected;
      }
      const usable: Set<ExplorerFilterKind> = new Set<ExplorerFilterKind>(selected);
      usable.delete('changes');
      return usable;
    },
  );

  /**
   * Gets the tool strip's filter: what is ticked, Show Differences not offered at all outside a
   * repository, and inert in one with nothing changed.
   */
  protected readonly filterState: Signal<ExplorerFilterState> = computed(
    (): ExplorerFilterState => ({
      selected: this.solution.filter.selected(),
      unavailable:
        this.git.isRepository() && !this.git.hasChanges() ? { changes: 'no changes' } : {},
      ...(this.git.isRepository() ? {} : { hidden: ['changes'] }),
    }),
  );

  /**
   * Ticks or unticks a kind in the filter, from the tool strip's funnel.
   * @param kind The kind.
   */
  protected toggleFilter(kind: ExplorerFilterKind): void {
    this.solution.filter.toggle(kind);
  }

  /**
   * Unticks Show Differences once nothing is changed — after a commit, say — so the tree goes back to
   * showing everything else rather than standing empty (#1053). Waits for the repository's status to
   * be read, so a repository that has only just opened is not taken for a clean one.
   */
  private readonly leaveWhenClean: unknown = effect((): void => {
    if (
      this.solution.filter.selected().has('changes') &&
      this.git.isRepository() &&
      this.git.statusRead() &&
      !this.git.hasChanges()
    ) {
      untracked((): void => this.solution.filter.clear('changes'));
    }
  });

  /**
   * Gets the solution's rows the tree shows: all of them, or — narrowed — the files matching any kind
   * ticked and the projects and folders on the way to them. The root row stays, since it heads the
   * tree. Hidden things — dotfiles and excluded entries — show only while Show Hidden Files is on, and
   * ignored ones only while Ignored Files shows them greyed (#1252); a row left out takes everything
   * beneath it along.
   */
  private readonly shownRows: Signal<readonly SolutionRow[]> = computed(
    (): readonly SolutionRow[] => {
      const kinds: ReadonlySet<ExplorerFilterKind> = this.filterKinds();
      const showsHidden: boolean = this.exclusions.showsHidden();
      const hidesIgnored: boolean = this.settings.value('workspaces.ignoredFiles')() === 'hidden';
      const shown: SolutionRow[] = [];
      let leftOutDepth: number = Number.POSITIVE_INFINITY;
      for (const row of this.solution.rows()) {
        if (row.depth > leftOutDepth) {
          continue;
        }
        leftOutDepth = Number.POSITIVE_INFINITY;
        if (row.kind === 'solution') {
          shown.push(row);
          continue;
        }
        const hidden: boolean =
          !showsHidden &&
          (this.isExcludedRow(row) || (row.path !== null && this.exclusions.isHidden(row.path)));
        if (hidden || (hidesIgnored && this.scmStateFor(row) === 'ignored')) {
          leftOutDepth = row.depth;
          continue;
        }
        if (kinds.size === 0 || this.matches(row, kinds)) {
          shown.push(row);
        }
      }
      return shown;
    },
  );

  /**
   * Gets the path a row is excluded by (#1252): a file's or folder's own, or a project's directory —
   * the project file is what it opens, but the directory is what it stands for. A solution folder and
   * the root stand for no one path, and cannot be excluded.
   * @param row The row.
   * @returns Returns the path, or null when the row cannot be excluded.
   */
  private exclusionPathOf(row: SolutionRow): string | null {
    if (row.path === null) {
      return null;
    }
    if (onDisk(row)) {
      return row.path;
    }
    return row.kind === 'project' ? row.path.replace(/[\\/][^\\/]*$/, '') : null;
  }

  /**
   * Determines whether what a row stands for is excluded.
   * @param row The row.
   * @returns Returns true when it is.
   */
  private isExcludedRow(row: SolutionRow): boolean {
    const path: string | null = this.exclusionPathOf(row);
    return path !== null && this.exclusions.isExcluded(path);
  }

  /**
   * Builds Exclude, or Include when every row's entry is listed already, under a separator (#1252).
   * Rows that cannot be excluded, or sit inside an excluded folder, offer neither.
   * @param rows The row, or the selected rows.
   * @returns Returns the items.
   */
  private exclusionItems(rows: readonly SolutionRow[]): readonly MenuItem[] {
    const paths: readonly (string | null)[] = rows.map((row: SolutionRow): string | null =>
      this.exclusionPathOf(row),
    );
    if (
      paths.length === 0 ||
      paths.some(
        (path: string | null): boolean => path === null || !this.exclusions.canExclude(path),
      )
    ) {
      return [];
    }
    const resolved: readonly string[] = paths as readonly string[];
    if (resolved.every((path: string): boolean => this.exclusions.isListed(path))) {
      return [
        { id: 'solution-menu.sep-exclude', label: '', separator: true },
        { id: ACTION_INCLUDE, label: 'Include', icon: Icon.EXPLORER_INCLUDE },
      ];
    }
    if (resolved.some((path: string): boolean => this.exclusions.isExcluded(path))) {
      return [];
    }
    return [
      { id: 'solution-menu.sep-exclude', label: '', separator: true },
      { id: ACTION_EXCLUDE, label: 'Exclude', icon: Icon.EXPLORER_EXCLUDE },
    ];
  }

  /**
   * Runs Exclude or Include on rows, when that is the command chosen.
   * @param itemId The chosen item.
   * @param rows The rows it was chosen for.
   * @returns Returns true when the command was one of the two.
   */
  private runExclusion(itemId: string, rows: readonly SolutionRow[]): boolean {
    if (itemId !== ACTION_EXCLUDE && itemId !== ACTION_INCLUDE) {
      return false;
    }
    const paths: string[] = rows
      .map((row: SolutionRow): string | null => this.exclusionPathOf(row))
      .filter((path: string | null): path is string => path !== null);
    void (itemId === ACTION_EXCLUDE
      ? this.exclusions.exclude(paths)
      : this.exclusions.include(paths));
    return true;
  }

  /**
   * Holds the rows the filter opened to lead to what it shows, so clearing it closes exactly those,
   * and a row the user closes is not opened again behind their back.
   */
  private readonly openedForFilter: Set<string> = new Set<string>();

  /**
   * Opens the projects and folders that lead to what the filter shows while it narrows the tree —
   * level by level, as each one's contents arrive — and closes them again when it is cleared.
   */
  private readonly followFilter: unknown = effect((): void => {
    const kinds: ReadonlySet<ExplorerFilterKind> = this.filterKinds();
    const rows: readonly SolutionRow[] = this.solution.rows();
    untracked((): void => {
      if (kinds.size === 0) {
        for (const row of rows) {
          if (this.openedForFilter.has(row.key) && row.expanded) {
            this.solution.toggle(row);
          }
        }
        this.openedForFilter.clear();
        return;
      }
      for (const row of rows) {
        if (
          row.expandable &&
          !row.expanded &&
          !row.loading &&
          !this.openedForFilter.has(row.key) &&
          this.matches(row, kinds)
        ) {
          this.openedForFilter.add(row.key);
          this.solution.toggle(row);
        }
      }
    });
  });

  /**
   * Determines whether a row matches any kind the tree is narrowed to: what it stands for changed, or
   * has problems of a ticked severity — or leads to something that does.
   * @param row The row.
   * @param kinds The kinds.
   * @returns Returns true when it does.
   */
  private matches(row: SolutionRow, kinds: ReadonlySet<ExplorerFilterKind>): boolean {
    for (const kind of kinds) {
      if (
        kind === 'changes' ? isChangedState(this.scmStateFor(row)) : this.hasProblems(row, kind)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Determines whether what a row stands for has problems of a severity, or leads to something that
   * does: any of its paths — a file, a project's file or directory, a solution folder's projects, the
   * solution's own folder.
   * @param row The row.
   * @param severity The severity.
   * @returns Returns true when it does.
   */
  private hasProblems(row: SolutionRow, severity: DiagnosticSeverity): boolean {
    return [...row.scmPaths, ...row.nestedPaths].some((path: string): boolean =>
      this.problems.has(path, severity),
    );
  }

  /**
   * Resolves how version control sees what a row stands for. A solution folder has no directory of
   * its own, so it reads as `contains` — as a folder in the File Explorer does — when any project
   * beneath it holds a change; every other row takes the first state among its paths, so a project's
   * edited project file wins over the `contains` its directory would report.
   * @param row The row to resolve.
   * @returns Returns the state, or null when unchanged or standing for nothing on disk.
   */
  private scmStateFor(row: SolutionRow): ExplorerScmState | null {
    const states: ExplorerScmState[] = row.scmPaths
      .map((path: string): ExplorerScmState | null => this.git.stateFor(path))
      .filter((state: ExplorerScmState | null): state is ExplorerScmState => state !== null);
    if (row.kind === 'folder') {
      return states.some((state: ExplorerScmState): boolean => state !== 'ignored')
        ? 'contains'
        : null;
    }
    // A file with others nested beneath it takes its own state, and failing that reads as a folder
    // does: `contains`, when any file nested beneath it is changed.
    if (
      states.length === 0 &&
      row.nestedPaths.some((path: string): boolean => isChangedState(this.git.stateFor(path)))
    ) {
      return 'contains';
    }
    return states[0] ?? null;
  }

  /**
   * Adds a create's placeholder row: first beneath the row that holds the new entry. First rather than
   * in name order, because a row that re-sorted as its name was typed would move under the cursor.
   * @param rows The rows the tree shows.
   * @returns Returns the rows with the placeholder in place, or unchanged when nothing is being
   * created or the row that holds it is not showing.
   */
  private withPlaceholder(rows: readonly SolutionRow[]): readonly SolutionRow[] {
    const create: PendingCreate | null = this.creating();
    if (create === null) {
      return rows;
    }
    const parent: number = rows.findIndex(
      (row: SolutionRow): boolean => row.key === create.parent.key,
    );
    if (parent < 0) {
      return rows;
    }
    const placeholder: SolutionRow = {
      key: PLACEHOLDER_KEY,
      depth: rows[parent].depth + 1,
      label: '',
      kind: create.kind === 'new-folder' ? 'item-folder' : 'file',
      expandable: false,
      expanded: false,
      loading: false,
      pending: false,
      path: null,
      scmPaths: [],
      nestedPaths: [],
      error: null,
    };
    return [...rows.slice(0, parent + 1), placeholder, ...rows.slice(parent + 1)];
  }

  /**
   * Unwraps a tree row's solution-row payload.
   * @param row The tree row.
   * @returns Returns the solution row.
   */
  protected rowOf(row: TreeRow): SolutionRow {
    return row.data as SolutionRow;
  }

  /**
   * Updates the search query from the toolbar's search box.
   * @param value The new search query.
   */
  protected onSearch(value: string): void {
    this.solution.setQuery(value);
  }

  /**
   * Expands every node in the tree.
   */
  protected expandAll(): void {
    this.log.info('workspace.solution', 'Expand all requested');
    this.solution.expandAll();
  }

  /**
   * Collapses every node in the tree, keeping the solution root expanded.
   */
  protected collapseAll(): void {
    this.log.info('workspace.solution', 'Collapse all requested');
    this.solution.collapseAll();
  }

  /**
   * Runs a toolbar overflow action.
   * @param id The chosen action.
   */
  public onMoreAction(id: string): void {
    this.log.info('workspace.solution', 'Toolbar action', id);
    switch (id) {
      case ACTION_FOLLOW:
        this.solution.toggleFollowActiveDocument();
        return;
      case ACTION_GIT_STATUS:
        this.solution.toggleGitStatus();
        return;
      case ACTION_COLLAPSE_EMPTY_FOLDERS:
        this.solution.toggleCollapseEmptyFolders();
        return;
      case ACTION_NEST_FILES:
        this.solution.toggleNestFiles();
        return;
      case ACTION_SHOW_HIDDEN:
        this.exclusions.toggleShowHidden();
        return;
      case ACTION_OPEN_ROOT: {
        const root: string | undefined = this.model()?.root;
        if (root !== undefined) {
          void this.shell.openPath(root);
        }
        return;
      }
      case ACTION_RELOAD:
        this.solution.refreshFromDisk();
        return;
      default:
        return;
    }
  }

  /**
   * Runs a row's context-menu action.
   * @param selection The chosen item and the row it was chosen for.
   */
  public onContextAction(selection: TreeMenuSelection): void {
    const targets: readonly SolutionRow[] = this.targetsOf(selection.row);
    if (targets.length > 1) {
      this.runOnSelection(selection.itemId, targets);
      return;
    }
    const row: SolutionRow = this.rowOf(selection.row);
    if (selection.itemId.startsWith(PROJECT_ACTION_PREFIX)) {
      this.requestProjectAction(selection.itemId.slice(PROJECT_ACTION_PREFIX.length), row);
      return;
    }
    if (selection.itemId === ACTION_RENAME_FOLDER || selection.itemId === ACTION_RENAME) {
      this.beginRename(row);
      return;
    }
    if (selection.itemId === ACTION_DELETE) {
      this.requestDelete([row]);
      return;
    }
    if (selection.itemId === ACTION_RETRY) {
      this.solution.retry(row);
      return;
    }
    if (selection.itemId === ACTION_NEW_FILE || selection.itemId === ACTION_NEW_FOLDER) {
      this.beginCreate(selection.itemId === ACTION_NEW_FILE ? 'new-file' : 'new-folder', row);
      return;
    }
    if (this.runExclusion(selection.itemId, [row])) {
      return;
    }
    const path: string | null = this.pathFor(row);
    if (path === null) {
      return;
    }
    this.log.info('workspace.solution', 'Context action', selection.itemId, path);
    if (this.vcsMenu.run(selection.itemId, [this.vcsTarget(row, path)])) {
      return;
    }

    switch (selection.itemId) {
      case ACTION_OPEN:
      case ACTION_EDIT_PROJECT:
        this.solution.select(row.key);
        void this.fileOpener.openPath(path);
        return;
      case ACTION_OPEN_AS_CODE:
        this.solution.select(row.key);
        void this.fileOpener.openAsText(path);
        return;
      case ACTION_LIVE_SERVER:
        void this.liveServer.open(path);
        return;
      case ACTION_COPY_PATH:
        void navigator.clipboard.writeText(path).catch((): void => undefined);
        return;
      case ACTION_COPY_RELATIVE:
        void navigator.clipboard.writeText(this.relativePath(path)).catch((): void => undefined);
        return;
      case ACTION_REVEAL:
        void this.shell.revealPath(path);
        return;
      default:
        return;
    }
  }

  /**
   * Gets the rows a command chosen on a row acts on: the selection, when the row is part of it,
   * otherwise the row alone.
   * @param treeRow The row the command was chosen on.
   * @returns Returns the rows, in the order the tree shows them.
   */
  private targetsOf(treeRow: TreeRow): readonly SolutionRow[] {
    const byKey: ReadonlyMap<string, SolutionRow> = new Map<string, SolutionRow>(
      this.solution.rows().map((row: SolutionRow): [string, SolutionRow] => [row.key, row]),
    );
    const targets: readonly SolutionRow[] = this.selection
      .targetsFor(treeRow.id, this.visibleOrder())
      .map((key: string): SolutionRow | undefined => byKey.get(key))
      .filter((row: SolutionRow | undefined): row is SolutionRow => row !== undefined);
    return targets.length === 0 ? [this.rowOf(treeRow)] : targets;
  }

  /**
   * Gets every visible row's key, in order — the order a selection is kept and acted on in.
   * @returns Returns the keys.
   */
  private visibleOrder(): readonly string[] {
    return this.rows().map((row: TreeRow): string => row.id);
  }

  /**
   * Builds the menu for several selected rows (#1048): only what acts on every one of them — Open when
   * they are all files, the path copies (one path per line) and the version-control commands they all
   * take. A row standing for nothing on disk (a solution folder) leaves a selection holding it with no
   * menu, as it has none of its own; project actions, Rename and Edit Project File need one row.
   * @param targets The selected rows.
   * @returns Returns the items.
   */
  private selectionItems(targets: readonly SolutionRow[]): readonly MenuItem[] {
    const paths: readonly (string | null)[] = targets.map((row: SolutionRow): string | null =>
      this.pathFor(row),
    );
    if (paths.some((path: string | null): boolean => path === null)) {
      return [];
    }
    const items: MenuItem[] = [];
    if (targets.every((row: SolutionRow): boolean => row.kind === 'file')) {
      // No Enter hint: Enter opens the row it is pressed on, where this opens them all.
      items.push({ id: ACTION_OPEN, label: 'Open', icon: Icon.FILE });
    }
    items.push(
      { id: ACTION_COPY_PATH, label: 'Copy Paths', icon: Icon.COPY },
      { id: ACTION_COPY_RELATIVE, label: 'Copy Relative Paths', icon: Icon.COPY },
    );
    const vcs: readonly MenuItem[] = this.vcsMenu.itemsFor(this.vcsTargets(targets));
    if (vcs.length > 0) {
      items.push({ id: 'solution-menu.sep-vcs', label: '', separator: true }, ...vcs);
    }
    items.push(...this.exclusionItems(targets));
    if (targets.every((row: SolutionRow): boolean => onDisk(row))) {
      items.push(
        { id: 'solution-menu.sep-edit', label: '', separator: true },
        { id: ACTION_DELETE, label: 'Delete', icon: Icon.TRASH, chord: DELETE_CHORD },
      );
    }
    return items;
  }

  /**
   * Runs a command chosen for several selected rows (#1048).
   * @param itemId The chosen item.
   * @param targets The selected rows.
   */
  private runOnSelection(itemId: string, targets: readonly SolutionRow[]): void {
    const paths: readonly string[] = targets
      .map((row: SolutionRow): string | null => this.pathFor(row))
      .filter((path: string | null): path is string => path !== null);
    if (paths.length !== targets.length) {
      return;
    }
    if (this.vcsMenu.run(itemId, this.vcsTargets(targets)) || this.runExclusion(itemId, targets)) {
      return;
    }
    switch (itemId) {
      case ACTION_DELETE:
        this.requestDelete(targets);
        return;
      case ACTION_OPEN:
        for (const path of paths) {
          void this.fileOpener.openPath(path);
        }
        return;
      case ACTION_COPY_PATH:
        void navigator.clipboard.writeText(paths.join('\n')).catch((): void => undefined);
        return;
      case ACTION_COPY_RELATIVE:
        void navigator.clipboard
          .writeText(paths.map((path: string): string => this.relativePath(path)).join('\n'))
          .catch((): void => undefined);
        return;
      default:
        return;
    }
  }

  /**
   * Describes rows with paths to the version-control commands.
   * @param rows The rows; each must stand for a path.
   * @returns Returns the targets.
   */
  private vcsTargets(rows: readonly SolutionRow[]): readonly ExplorerVcsTarget[] {
    return rows.flatMap((row: SolutionRow): readonly ExplorerVcsTarget[] => {
      const path: string | null = this.pathFor(row);
      return path === null ? [] : [this.vcsTarget(row, path)];
    });
  }

  /**
   * Describes a row to the version-control commands. A folder row, and the root row (which stands for
   * the root directory), act as folders. A project row — and a solution row backed by its `.sln` —
   * acts on the file it is read from, so it is named by that file rather than by its label: Revert
   * on project "A" reverts `A.csproj`, and the confirmation should say so.
   * @param row The row.
   * @param path The row's path.
   * @returns Returns the target.
   */
  private vcsTarget(row: SolutionRow, path: string): ExplorerVcsTarget {
    if (row.kind === 'item-folder' || row.path === null) {
      return { path, name: row.label, kind: 'directory' };
    }
    const name: string = row.kind === 'file' ? row.label : (path.split(/[/\\]/).pop() ?? row.label);
    return { path, name, kind: 'file' };
  }

  /**
   * Runs a capability action against the row's project, or — when the Build terminal is busy — asks
   * whether to stop the running build and start this one instead.
   *
   * The verb arrives as the tail of a menu id, so it is checked against the offered actions rather
   * than trusted: an id that names no offered verb, or a row that resolves to no project, does
   * nothing.
   * @param verb The action's name, taken from the chosen menu id.
   * @param row The row the action was chosen for.
   */
  private requestProjectAction(verb: string, row: SolutionRow): void {
    const candidate: { action: ProjectAction; label: string; icon: Icon } | undefined =
      PROJECT_ACTIONS.find((entry: { action: ProjectAction }): boolean => entry.action === verb);
    const project: ProjectEntry | null = this.projectFor(row);
    if (candidate === undefined || project === null) {
      return;
    }
    this.solution.select(row.key);
    const pending: PendingProjectAction = {
      action: candidate.action,
      label: candidate.label,
      project,
    };
    if (this.buildRunner.buildBusy()) {
      const choice: WhenBuildRunning = this.settings.get('workspaces.whenBuildRunning');
      if (choice === 'ask') {
        this.pendingAction.set(pending);
      } else {
        this.documentCommands.afterSaving((): void =>
          this.dispatchProjectAction(pending, choice === 'restart', choice === 'queue'),
        );
      }
      return;
    }
    this.documentCommands.afterSaving((): void => this.dispatchProjectAction(pending, false));
  }

  /**
   * Confirms the stop-and-restart prompt: the running build is stopped and the pending action starts
   * against its project in its place.
   */
  public confirmProjectActionRestart(): void {
    const pending: PendingProjectAction | null = this.pendingAction();
    this.pendingAction.set(null);
    if (pending !== null) {
      this.documentCommands.afterSaving((): void => this.dispatchProjectAction(pending, true));
    }
  }

  /**
   * Dismisses the stop-and-restart prompt, leaving the running build untouched.
   */
  public cancelProjectActionRestart(): void {
    this.pendingAction.set(null);
  }

  /**
   * Sends a capability action to this workspace's build runner, aimed at one project.
   * @param pending The action and the project it runs against.
   * @param restart Whether a busy build may be stopped and replaced.
   * @param queue Whether a busy build is to run this one when it ends.
   */
  private dispatchProjectAction(
    pending: PendingProjectAction,
    restart: boolean,
    queue: boolean = false,
  ): void {
    this.log.info(
      'workspace.solution',
      `Project action '${pending.action}'`,
      pending.project.path,
      { restart },
    );
    this.buildRunner.runAction(pending.action, {
      project: pending.project,
      restart,
      ...(queue ? { queue } : {}),
    });
  }

  /**
   * Expresses a path relative to the solution root, falling back to the absolute path when it lies
   * outside (a linked file, which project systems do allow).
   * @param path The absolute path.
   * @returns Returns the relative path, or the absolute path when it is not beneath the root.
   */
  private relativePath(path: string): string {
    const root: string | undefined = this.model()?.root;
    if (root === undefined || !path.startsWith(root)) {
      return path;
    }
    return path.slice(root.length).replace(/^[/\\]+/, '');
  }

  /**
   * Resolves a row's icon by its kind and expansion.
   * @param row The row to resolve an icon for.
   * @returns Returns the row's icon.
   */
  public iconFor(row: SolutionRow): Icon {
    switch (row.kind) {
      case 'solution':
        return Icon.SOLUTION_EXPLORER;
      case 'project':
        return Icon.PROJECT;
      case 'folder':
      case 'item-folder':
        // Always a real folder, open or closed. A folder waiting on its projects used to read as a
        // DASHED folder, which said the wrong thing — it is not a different kind of folder, it is the
        // same folder that has not arrived — and it made the tree change shape twice per project as
        // each one loaded in turn. Not-ready is carried by the row's disabled state instead.
        return row.expanded ? Icon.FOLDER_OPEN : Icon.DIRECTORY;
      default:
        return this.fileIconFor(row.label);
    }
  }

  /**
   * Clears the selection, after a click on the tree's empty space.
   */
  public clearSelection(): void {
    this.solution.clearSelection();
  }

  /**
   * Handles a plain click on a row: toggles an expandable row. Selecting is {@link onRowSelect}'s, and a
   * file is only selected — double click or Enter opens it (#1047). A still-loading project is inert
   * until its contents arrive.
   * @param treeRow The tree row that was clicked.
   */
  public onRowClick(treeRow: TreeRow): void {
    const row: SolutionRow = this.rowOf(treeRow);
    if (row.loading) {
      return;
    }
    const previews: boolean = this.settings.get('workspaces.showFilePreview');
    const opensOnClick: boolean =
      !previews && this.settings.get('workspaces.openFilesWith') === 'single';
    // A file with others nested beneath it toggles as a folder does — unless a click previews or
    // opens files, when it does that, and its chevron is what toggles it (see onRowToggle).
    if (row.expandable && !(row.kind === 'file' && (previews || opensOnClick))) {
      this.log.debug('workspace.solution', `Toggle ${row.kind} row`, row.key);
      this.solution.toggle(row);
    } else if (previews && row.kind === 'file' && row.path !== null) {
      this.log.debug('workspace.solution', 'Preview file', row.path);
      void this.fileOpener.openPath(row.path, { preview: true });
    } else if (opensOnClick) {
      this.onRowOpen(treeRow);
    }
  }

  /**
   * Toggles a file with others nested beneath it, from its chevron.
   * @param treeRow The tree row whose chevron was clicked.
   */
  public onRowToggle(treeRow: TreeRow): void {
    const row: SolutionRow = this.rowOf(treeRow);
    this.log.debug('workspace.solution', 'Toggle nested files', row.key);
    this.solution.toggle(row);
  }

  /**
   * Applies a selection gesture — a click, ⌘- or Shift-click, an arrow key — and makes the row it
   * landed on the selected row (#1048).
   * @param gesture The gesture.
   */
  public onRowSelect(gesture: TreeSelectGesture): void {
    this.selection.apply(gesture.row.id, gesture.mode, this.visibleOrder());
    this.syncSelectedKey();
  }

  /**
   * Selects every visible row, for ⌘A in the tree (#1048).
   */
  public onSelectAll(): void {
    this.selection.selectAll(this.visibleOrder());
    this.syncSelectedKey();
  }

  /**
   * Makes the row last acted on the solution model's selected row, or clears it.
   */
  private syncSelectedKey(): void {
    const focused: string | null = this.selection.focused();
    if (focused === null) {
      this.solution.clearSelection();
    } else {
      this.solution.select(focused);
    }
  }

  /**
   * Opens a file row — on a double click, or Enter (#1047) — including a file with others nested
   * beneath it. Other rows that expand open nothing: their clicks already toggled them, and a
   * project's file has its own Edit Project File.
   * @param treeRow The row to open.
   */
  public onRowOpen(treeRow: TreeRow): void {
    const row: SolutionRow = this.rowOf(treeRow);
    if (row.loading || row.kind !== 'file' || row.path === null) {
      return;
    }
    this.log.info('workspace.solution', 'Open file from solution', row.path);
    void this.fileOpener.openPath(row.path);
  }

  /**
   * Resolves a file's icon from its extension.
   * @param name The file name.
   * @returns Returns the file's icon.
   */
  private fileIconFor(name: string): Icon {
    const dot: number = name.lastIndexOf('.');
    switch (dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()) {
      case 'ts':
        return Icon.FILE_TYPESCRIPT;
      case 'js':
      case 'mjs':
      case 'cjs':
        return Icon.FILE_JAVASCRIPT;
      case 'json':
        return Icon.FILE_JSON;
      case 'md':
        return Icon.FILE_MARKDOWN;
      case 'xml':
      case 'csproj':
      case 'props':
      case 'targets':
        return Icon.FILE_JSON;
      default:
        return Icon.FILE;
    }
  }
}

/**
 * One entry a delete removes: its path, and the name it is reported by.
 */
interface DeleteEntry {
  /**
   * Gets the entry's absolute path.
   */
  readonly path: string;

  /**
   * Gets its name.
   */
  readonly name: string;
}

/**
 * Reads the name at the end of a path.
 * @param path The path.
 * @returns Returns the name.
 */
function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/**
 * Lists names as a sentence does: `a`, `a and b`, `a, b and c`.
 * @param names The names.
 * @returns Returns the list.
 */
function listNames(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Determines whether a row stands for something on disk the Solution Explorer renames and deletes
 * itself: a file, or a folder inside a project. A project and a solution folder are what the solution
 * declares, and keep their own commands.
 * @param row The row.
 * @returns Returns true when it does.
 */
function onDisk(row: SolutionRow): boolean {
  return row.kind === 'file' || row.kind === 'item-folder';
}
