import { Settings } from '@shared/angular/services/settings/settings';
import {
  computed,
  effect,
  inject,
  Injector,
  Service,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { DocumentDiffSwitch } from '@shared/angular/services/diffs/document-diff-switch';
import {
  BINARY_FILE_OPENER,
  BinaryFileOpener,
} from '@shared/angular/services/file-opener/binary-file-opener';
import {
  IMAGE_FILE_OPENER,
  ImageFileOpener,
} from '@shared/angular/services/file-opener/image-file-opener';
import { isApiDocumentName } from '@shared/api/api-client-types';
import { ApiFiles } from '@shared/angular/services/api-files/api-files';
import { DatabaseFiles } from '@shared/angular/services/database-files/database-files';
import { isDatabaseDocumentName } from '@shared/api/database-document';
import { FileInfo, SaveDialogChoice } from '@shared/api/file-channels';
import { DirectoryListing, OpenSelection } from '@shared/api/workspace-channels';
import { Icon } from '@shared/angular/icons/icon';
import { Log } from '@shared/angular/services/log/log';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { DocumentPanel } from '../../components/panels/document-panel/document-panel';
import { DockPanel } from '@shared/angular/services/dock-layout/dock-panel';
import { DockPanelRegistry } from '@shared/angular/services/dock-layout/dock-panel-registry';
import { DockFocus } from '@shared/angular/services/dock-layout/dock-focus';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { DockTabContext } from '@shared/angular/services/dock-layout/dock-tab-context';
import {
  collectPanelIds,
  findPrimaryStack,
  findStackOfPanel,
  firstStackOfRole,
} from '@shared/angular/services/dock-layout/dock-tree';
import { DockNode, StackNode } from '@shared/angular/services/dock-layout/dock-node';
import { CodeDocument, Documents } from '@shared/angular/services/documents/documents';
import { RecentItems } from '@shared/angular/services/recent-items/recent-items';
import { OpenOptions, Tab, TabType } from '@shared/angular/services/tabs/tab';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { WorkspaceAgentStart, Workspaces } from '../workspaces/workspaces';

/**
 * Holds the lowercased extension of an SVG, which Open SVG Files As can send to the code editor.
 */
const SVG_EXTENSION: string = '.svg';

/**
 * Holds the lowercased file extensions (including the leading dot) routed to the markdown editor.
 */
const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set<string>(['.md', '.markdown']);

/**
 * Routes an opened filesystem selection to the right surface: a directory becomes the workspace, an
 * API document (`*.api.json`) opens in an API Explorer tab, a markdown file opens in a markdown tab,
 * any other text file opens in a code tab, an image opens in the image viewer, and a file no text
 * editor can open (binary) opens in a binary/hex tab. A cancelled dialog is a no-op. Shared by the
 * welcome screen and the directory tree so both behave identically.
 */
@Service()
export class FileOpener {
  /**
   * Holds the workspace state and the bridge to the open dialogs.
   */
  private readonly workspace: Workspace = inject(Workspace);

  /**
   * Holds the document model that backs code and markdown tabs.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the settings, which decide the editor a Markdown file opens in.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the file-system service showing the native confirm-save dialog when a dirty well document is
   * closed.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the editor contributed for files no text editor can open, or null when the binary feature
   * is absent — in which case binary files are skipped, as they were before the editor existed.
   */
  private readonly binaryOpener: BinaryFileOpener | null = inject(BINARY_FILE_OPENER, {
    optional: true,
  });

  /**
   * Holds the viewer contributed for images, or null when the image feature is absent — in which case
   * an image opens in the binary editor, as it did before the viewer existed.
   */
  private readonly imageOpener: ImageFileOpener | null = inject(IMAGE_FILE_OPENER, {
    optional: true,
  });

  /**
   * Holds the context of the tab this opener serves: a workspace tab's id when the opener is the one
   * its view provides, or an empty id for the application-wide opener, which has no well of its own.
   */
  private readonly tabContext: DockTabContext = inject(DockTabContext);

  /**
   * Holds the ids of the image panels this opener placed in its well, so each one's hold on its
   * document is released once the panel has actually left the layout — a panel that is only split
   * or moved stays in the layout, and keeps its document.
   */
  private readonly imagePanels: Set<string> = new Set<string>();

  /**
   * Holds the injector the file-to-diff switch is resolved from as a file panel is registered.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the top-level tab registry.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the dock layout the document well lives in.
   */
  private readonly dockState: DockState = inject(DockState);

  /**
   * Holds the dock focus tracker, so opening a file accents its document well.
   */
  private readonly dockFocus: DockFocus = inject(DockFocus);

  /**
   * Holds the dock panel registry that document panels are registered with.
   */
  private readonly registry: DockPanelRegistry = inject(DockPanelRegistry);

  /**
   * Holds the registry that hands a newly-opened folder to its workspace tab.
   */
  private readonly workspaces: Workspaces = inject(Workspaces);

  /**
   * Holds the registry that hands a newly-opened API document to its API Explorer tab.
   */
  private readonly apiFiles: ApiFiles = inject(ApiFiles);

  /**
   * Holds the registry that hands a newly-opened database document to its Database Explorer tab.
   */
  private readonly databaseFiles: DatabaseFiles = inject(DatabaseFiles);

  /**
   * Holds the recent-items registry, updated whenever a file or folder is opened.
   */
  private readonly recentItems: RecentItems = inject(RecentItems);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the identifier of the document being previewed in this workspace's well, or null when none
   * is. There is one at most: the next file previewed takes its tab.
   */
  private readonly previewId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Holds the identifier of the document last brought forward by a preview, whose editor does not
   * take the keyboard: the user is still in the explorer they clicked. Null once the document is
   * opened properly or kept, or another takes the front of its well.
   */
  private readonly quietId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Counts the opens asked for through {@link openPath}, so a preview whose file took longer to read
   * than a later open can tell it has been overtaken.
   */
  private openSequence: number = 0;

  /**
   * Initializes a new instance of the {@link FileOpener} class, wiring the release of each image
   * panel's document once the panel is closed, and keeping a previewed document that is edited.
   */
  public constructor() {
    // Typing in a preview is deciding to work on the file: it becomes an ordinary tab, so the next
    // preview cannot take unsaved work with it.
    // Read from the panel, not the text documents: an image in the well is edited too, and is not
    // one of those.
    effect((): void => {
      const id: string | null = this.previewId();
      if (id !== null && this.registry.get(id)?.dirty?.() === true) {
        untracked((): void => this.keepPreview(id));
      }
    });
    // A preview that has left the wells — closed, or floated or popped out into a window of its own —
    // is no longer the preview. Its identifier may come round again (an image's is its path), and the
    // file opened afresh must not come back as one.
    effect((): void => {
      const id: string | null = this.previewId();
      if (id !== null && findStackOfPanel(this.dockState.layout(), id)?.role !== 'document') {
        untracked((): void => this.keepPreview(id));
      }
    });
    // The quiet lasts only while the document it was asked for is the one in front. Come back to
    // later — by its tab, say — it takes the keyboard as any document does.
    effect((): void => {
      const id: string | null = this.quietId();
      if (id !== null && findStackOfPanel(this.dockState.layout(), id)?.active !== id) {
        untracked((): void => this.quietId.set(null));
      }
    });
    effect((): void => {
      const present: ReadonlySet<string> = new Set<string>(
        collectPanelIds(this.dockState.layout()),
      );
      for (const id of [...this.imagePanels]) {
        if (!present.has(id)) {
          this.imagePanels.delete(id);
          this.imageOpener?.releaseWellPanel(id);
        }
      }
    });
  }

  /**
   * Shows the combined open dialog (file or folder) and routes the selection.
   * @returns Returns true when something was opened, or false when cancelled or a binary was chosen.
   */
  public async openInteractive(): Promise<boolean> {
    return this.route(await this.workspace.open());
  }

  /**
   * Shows an open-folder dialog and opens the chosen folder as a workspace tab.
   * @returns Returns the opened folder's path, or null when cancelled or unreadable.
   */
  public async openFolderInteractive(): Promise<string | null> {
    const listing: DirectoryListing | null = await this.workspace.chooseFolder();
    if (listing === null) {
      return null;
    }
    this.openDirectory(listing);
    return listing.path;
  }

  /**
   * Opens a file from a workspace's directory tree into that workspace's document well, reusing the
   * panel when the file is already open. The editor is chosen by file type (Milkdown for markdown,
   * Monaco otherwise).
   *
   * Opened in the background — on an agent's account — the file is added behind the document the
   * user is reading, and a file that needs its own tab (a binary, an API document) gets one without
   * it being brought forward.
   * @param path The absolute path of the file to open; must be inside the workspace.
   * @param options How to open it; in the background, nothing is brought forward.
   * @returns Returns true when the file was opened, or false when unreadable or binary.
   */
  public async openPath(path: string, options?: OpenOptions): Promise<boolean> {
    const sequence: number = ++this.openSequence;
    const selection: OpenSelection | null = await this.workspace.readFile(path);
    if (selection === null || selection.kind === 'directory') {
      return false;
    }
    // Files are read at their own pace. A preview overtaken by a later open — the next file clicked,
    // or this one opened properly — is dropped, or it would land last and take the front from what
    // the user asked for after it.
    if (options?.preview === true && sequence !== this.openSequence) {
      this.log.debug('FileOpener', 'Dropped a preview overtaken by a later open', path);
      return false;
    }
    // A preview shows only what the well can hold. A file that needs a tab of its own — a binary, an
    // image shown in the viewer's tab, a surface's document — would take the user away from the
    // workspace for a single click, so it waits to be opened properly.
    const preview: boolean = options?.preview === true;
    if (selection.kind === 'binary') {
      return !preview && this.openBinary(selection.path, options);
    }
    // An image is document-shaped, unlike a binary: it sits in the well beside the code that
    // references it, falling back to its own tab only when this dock has no document home.
    if (selection.kind === 'image') {
      if (this.opensAsCode(selection.path)) {
        return this.openAsText(selection.path, options);
      }
      return (
        (this.settings.get('imageViewer.openIn') === 'workspace' &&
          this.openImageInWell(selection.path, options)) ||
        (!preview && this.openImage(selection.path, options))
      );
    }
    // An API document is a whole surface rather than a document in this workspace's well, so it opens
    // as its own tab — as a binary file does — instead of being edited as text beside the code.
    if (preview && this.isSurfaceDocument(selection.file)) {
      return false;
    }
    if (await this.openSurfaceDocument(selection.file, options)) {
      return true;
    }
    this.log.debug('FileOpener', 'Opening file in well', path);
    return this.openInWell(selection.file, options);
  }

  /**
   * Opens a file into the workspace's document well only when it is text the well edits — not a binary,
   * an image or a document with a surface of its own (an API or database document) — and opens nothing
   * otherwise. For a caller that wants the file's text document, such as the merge tool (#1321), and
   * has somewhere else to send any other file: {@link openPath} would open those in a tab of their own.
   * Like any file opened into a well, it is not recorded as a recent item.
   * @param path The absolute path of the file to open; must be inside the workspace.
   * @param options How to open it; in the background, nothing is brought forward.
   * @returns Returns true when the file is open in the well as text; false when it is not text, cannot
   * be read, or this dock has no document home.
   */
  public async openTextInWell(path: string, options?: OpenOptions): Promise<boolean> {
    const existing: string | undefined = this.documents.findIdByPath(path);
    if (existing !== undefined && this.activateInWell(existing, options)) {
      return true;
    }
    const selection: OpenSelection | null = await this.workspace.readFile(path);
    if (
      selection?.kind !== 'file' ||
      isDatabaseDocumentName(selection.file.name) ||
      isApiDocumentName(selection.file.name)
    ) {
      this.log.debug('FileOpener', 'Not opening as text in the well', path);
      return false;
    }
    return this.openInWell(selection.file, options);
  }

  /**
   * Re-opens a previously-opened file by absolute path as a standalone editor tab, choosing the editor
   * by file type. Unlike {@link openPath}, which opens into a workspace's document well, this opens a
   * top-level tab and so works from the welcome screen at a cold start. The main process honours only
   * paths the user has opened before (or files within an open workspace), so this cannot open arbitrary
   * files.
   * @param path The absolute path of the file to re-open.
   * @returns Returns true when the file was opened, or false when untrusted, unreadable, or binary.
   */
  public async reopenFile(path: string): Promise<boolean> {
    this.log.debug('FileOpener', 'Re-opening file', path);
    return this.route(await this.workspace.reopenFile(path));
  }

  /**
   * Re-opens a previously-opened folder by absolute path as a workspace tab. The main process honours
   * only folders the user has opened before, so this cannot open arbitrary locations; used to re-open a
   * recent folder from the welcome screen.
   * @param path The absolute directory path to re-open.
   * @param agentStart How the new tab's agent starts, for a new project (#806); ignored when the folder
   * is already open in a tab.
   * @returns Returns true when the folder was re-opened, or false when untrusted or unreadable.
   */
  public async reopenDirectory(path: string, agentStart?: WorkspaceAgentStart): Promise<boolean> {
    const listing: DirectoryListing | null = await this.workspace.reopenFolder(path);
    if (listing === null) {
      return false;
    }
    this.openDirectory(listing, agentStart);
    return true;
  }

  /**
   * Opens an arbitrary folder by path as a workspace tab, reusing the existing tab when the folder is
   * already open. Used to open a repository's root as a workspace from the source-control tab.
   * @param path The absolute directory path to open.
   * @returns Returns true when the folder was opened (or already open), or false when unreadable.
   */
  public async openDirectoryPath(path: string): Promise<boolean> {
    const listing: DirectoryListing | null = await this.workspace.readDirectoryListing(path);
    if (listing === null) {
      return false;
    }
    this.openDirectory(listing);
    return true;
  }

  /**
   * Routes an open selection to the workspace or an editor tab.
   * @param selection The selection to route, or null when the dialog was cancelled.
   * @returns Returns true when something was opened; otherwise, false.
   */
  private async route(selection: OpenSelection | null): Promise<boolean> {
    if (selection === null) {
      return false;
    }
    switch (selection.kind) {
      case 'directory':
        this.openDirectory(selection.directory);
        return true;
      case 'file': {
        if (await this.openSurfaceDocument(selection.file)) {
          return true;
        }
        const type: TabType = this.opensInMarkdownEditor(selection.file.extension)
          ? 'markdown'
          : 'code';
        this.documents.openFileInfo(selection.file, type);
        this.recordRecentFile(selection.file);
        return true;
      }
      case 'image':
        if (this.opensAsCode(selection.path)) {
          return this.openAsText(selection.path);
        }
        return this.openImage(selection.path);
      case 'binary':
        return this.openBinary(selection.path);
    }
  }

  /**
   * Determines whether an image opens as its source: an SVG, while Open SVG Files As says Code.
   * @param path The image's path.
   * @returns Returns true when it opens in the code editor.
   */
  private opensAsCode(path: string): boolean {
    return (
      path.toLowerCase().endsWith(SVG_EXTENSION) &&
      this.settings.get('imageViewer.openSvgAs') === 'code'
    );
  }

  /**
   * Opens a file in the binary/hex editor whatever its type, so a file routed elsewhere by default —
   * an image — can still be inspected byte by byte.
   * @param path The absolute path of the file to open.
   * @returns Returns true when the binary editor accepted the file; false when it is absent.
   */
  public openAsBinary(path: string): boolean {
    return this.openBinary(path);
  }

  /**
   * Opens a file as text in the code editor whatever its type, so a file routed elsewhere by default
   * — an SVG, which opens in the image viewer — can have its source edited. Inside a workspace it
   * opens in the well; elsewhere, in its own code tab.
   * @param path The absolute path of the file to open.
   * @param options How to open it; as a preview, it opens only where there is a well to preview in.
   * @returns Returns true when the file was read and opened; false when it could not be read.
   */
  public async openAsText(path: string, options?: OpenOptions): Promise<boolean> {
    const fileInfo: FileInfo | null = await this.fileSystem.read(path);
    if (fileInfo === null) {
      this.log.warn('FileOpener', 'Could not read file to open as text', path);
      return false;
    }
    if (this.isWorkspace() && this.openInWell(fileInfo, options)) {
      return true;
    }
    if (options?.preview === true) {
      return false;
    }
    this.documents.openFileInfo(fileInfo, 'code');
    this.recentItems.record(fileInfo.path, fileInfo.name, 'code');
    return true;
  }

  /**
   * Determines whether a file claims, by its name, to be a surface's document: an API document or a
   * database document, which opens in a tab of its own.
   * @param fileInfo The file.
   * @returns Returns true when it does.
   */
  private isSurfaceDocument(fileInfo: FileInfo): boolean {
    return isDatabaseDocumentName(fileInfo.name) || isApiDocumentName(fileInfo.name);
  }

  /**
   * Keeps a previewed document open as an ordinary tab: it is no longer the one the next preview
   * takes over. Does nothing for a document that is not being previewed.
   * @param id The document's identifier.
   */
  public keepPreview(id: string): void {
    if (this.quietId() === id) {
      this.quietId.set(null);
    }
    if (this.previewId() === id) {
      this.log.debug('FileOpener', 'Kept previewed document', id);
      this.previewId.set(null);
    }
  }

  /**
   * Gets whether a document is the one being previewed.
   * @param id The document's identifier.
   * @returns Returns the signal its tab reads.
   */
  private previewOf(id: string): Signal<boolean> {
    return computed((): boolean => this.previewId() === id);
  }

  /**
   * Makes a document just placed in the well the preview, in the tab of the one it replaces: the new
   * tab takes the old one's place, and the old document is closed without a question, since it holds
   * nothing unsaved. Editing a preview keeps it; one found edited all the same is left open as an
   * ordinary tab, never closed.
   * @param id The identifier of the document to preview.
   */
  private takeOverPreview(id: string): void {
    const replaced: string | null = this.previewId();
    this.previewId.set(id);
    if (replaced === null || replaced === id) {
      return;
    }
    const stack: StackNode | null = findStackOfPanel(this.dockState.layout(), replaced);
    if (stack?.role !== 'document' || this.registry.get(replaced)?.dirty?.() === true) {
      return;
    }
    const own: StackNode | null = findStackOfPanel(this.dockState.layout(), id);
    const index: number = stack.panels.indexOf(replaced);
    if (own?.id === stack.id && index >= 0) {
      this.dockState.reorderTab(stack.id, stack.panels.indexOf(id), index);
    }
    this.dockState.release(replaced);
  }

  /**
   * Opens a file that claims to be a surface's document — an API document in an API Explorer tab, a
   * database document in a Database Explorer tab. Only the name is consulted here; the document itself
   * is verified by {@link ApiFiles} or {@link DatabaseFiles}, which decline a file that is not one — so
   * a malformed or foreign file falls through to the text editor rather than being loaded as a
   * workspace.
   * @param fileInfo The file to open.
   * @param options How to open it.
   * @returns Returns a promise resolving true when the file was opened as a surface's document;
   * otherwise, false.
   */
  private async openSurfaceDocument(fileInfo: FileInfo, options?: OpenOptions): Promise<boolean> {
    if (isDatabaseDocumentName(fileInfo.name)) {
      return this.databaseFiles.open(fileInfo, options);
    }
    return isApiDocumentName(fileInfo.name) && this.apiFiles.open(fileInfo, options);
  }

  /**
   * Opens a binary file (one no text editor can open) in a binary/hex tab and records it as a recent
   * item. The document reads its bytes lazily, so opening is cheap however large the file.
   * @param path The absolute path of the binary file to open.
   * @param options How to open it.
   * @returns Returns true; the binary editor always accepts the file.
   */
  private openBinary(path: string, options?: OpenOptions): boolean {
    if (this.binaryOpener === null) {
      return false;
    }
    const tab: Tab = this.binaryOpener.open(path, options);
    this.recentItems.record(path, tab.title, 'binary');
    this.log.info('FileOpener', `Opened binary file '${tab.title}'`, path);
    return true;
  }

  /**
   * Opens an image in its own top-level image tab and records it as a recent item. Without the image
   * feature, the image opens in the binary editor instead.
   * @param path The absolute path of the image to open.
   * @param options How to open it.
   * @returns Returns true when the image was opened.
   */
  private openImage(path: string, options?: OpenOptions): boolean {
    if (this.imageOpener === null) {
      return this.openBinary(path, options);
    }
    const tab: Tab = this.imageOpener.open(path, options);
    this.recentItems.record(path, tab.title, 'image');
    this.log.info('FileOpener', `Opened image '${tab.title}'`, path);
    return true;
  }

  /**
   * Opens an image into this workspace's document well, reusing its panel when the image is already
   * open there. Like any file opened into a well, it is not recorded as a recent item.
   * @param path The absolute path of the image to open.
   * @param options How to open it.
   * @returns Returns true when the image was placed in the well; false when this opener serves no
   * workspace, the image feature is absent, or the dock has no document home.
   */
  private openImageInWell(path: string, options?: OpenOptions): boolean {
    if (this.imageOpener === null || !this.isWorkspace()) {
      return false;
    }
    const panel: DockPanel = this.imageOpener.wellPanel(path, this.tabContext.tabId());
    if (!this.placeInWell(panel, options)) {
      this.imageOpener.releaseWellPanel(panel.id);
      return false;
    }
    this.imagePanels.add(panel.id);
    this.log.debug('FileOpener', 'Opened image in well', path);
    return true;
  }

  /**
   * Determines whether this opener serves a workspace tab (and so has a document well of its own),
   * rather than being the application-wide opener used by the welcome screen.
   * @returns Returns true when the opener belongs to a workspace tab.
   */
  private isWorkspace(): boolean {
    return this.tabContext.tabId() !== '';
  }

  /**
   * Opens a chosen directory as a new workspace tab, stashing its listing for the tab's view to seed
   * its scoped workspace from. Each opened directory gets its own tab, so several can be open at once.
   * @param listing The root directory listing to display.
   * @param agentStart How a new tab's agent starts, stashed with the listing for its view, if any.
   */
  private openDirectory(listing: DirectoryListing, agentStart?: WorkspaceAgentStart): void {
    this.recentItems.record(listing.path, listing.name, 'directory');
    const existing: Tab | undefined = this.tabs.findByResource('directory', listing.path);
    if (existing !== undefined) {
      this.tabs.activate(existing.id);
      this.log.debug('FileOpener', `Reused workspace tab for '${listing.name}'`, existing.id);
      return;
    }
    const tab: Tab = this.tabs.open('directory', listing.path);
    this.tabs.rename(tab.id, listing.name);
    this.workspaces.setInitial(tab.id, listing);
    if (agentStart !== undefined) {
      this.workspaces.setAgentStart(tab.id, agentStart);
    }
    this.log.info(
      'FileOpener',
      `Opened folder '${listing.name}' as workspace`,
      tab.id,
      listing.path,
    );
  }

  /**
   * Opens a file into the workspace's document well, reusing the panel when it is already open and
   * registering a new document panel otherwise.
   * @param fileInfo The file to open.
   * @param options How to open it.
   * @returns Returns true when the document well is available and the file was opened.
   */
  private openInWell(fileInfo: FileInfo, options?: OpenOptions): boolean {
    if (!this.hasDocumentHome()) {
      return false;
    }
    // A file opened into a workspace's document well is not itself a recent item — only the workspace
    // (recorded by openDirectory) is. Recording the file here would surface it on the welcome screen.
    const existing: string | undefined = this.documents.findIdByPath(fileInfo.path);
    if (existing !== undefined && this.activateInWell(existing, options)) {
      return true;
    }
    const id: string = this.documents.createWellDocument(fileInfo);
    const document: CodeDocument | undefined = this.documents.get(id);
    return this.placeInWell(
      {
        id,
        title: fileInfo.name,
        icon: this.dockIconFor(fileInfo.extension),
        role: 'document',
        component: DocumentPanel,
        // Surface the well document's unsaved state to the dock tab (a dirty marker) and guard its close
        // so an edited-but-unsaved file prompts to save before the tab is removed.
        ...(document === undefined ? {} : { dirty: document.dirty, deleted: document.deleted }),
        confirmClose: (): Promise<boolean> => this.confirmCloseWellDocument(id),
        // The well's switch to the file's diff. Resolved here rather than injected: the switch reaches
        // back to this opener.
        switch: this.injector.get(DocumentDiffSwitch).forFile(id),
      },
      options,
    );
  }

  /**
   * Determines whether this dock has somewhere to put a document: a well, or failing that a
   * tool-occupied centre a fresh well can be split off.
   * @returns Returns true when a document can be placed.
   */
  private hasDocumentHome(): boolean {
    const layout: DockNode = this.dockState.layout();
    return firstStackOfRole(layout, 'document') !== null || findPrimaryStack(layout) !== null;
  }

  /**
   * Activates a panel that is already in the document well. In the background it is left where it
   * is: it is open already, which is all that was asked.
   * @param id The panel's identifier.
   * @param options How it is being opened.
   * @returns Returns true when the panel was found in a well (and, unless in the background,
   * activated).
   */
  private activateInWell(id: string, options?: OpenOptions): boolean {
    const stack: StackNode | null = findStackOfPanel(this.dockState.layout(), id);
    if (stack?.role !== 'document') {
      return false;
    }
    if (options?.background === true) {
      return true;
    }
    // Opened properly, a document being previewed is kept; previewed again, it stays the preview.
    if (options?.preview !== true) {
      this.keepPreview(id);
    }
    this.quietId.set(options?.preview === true ? id : null);
    this.dockState.setActive(stack.id, id);
    this.dockFocus.focus(stack.id);
    return true;
  }

  /**
   * Places a document panel in the well — re-activating it when it is already there — registering
   * it with the dock first. With no well, a fresh one is split off the tool-occupied centre (50/50,
   * well on the left).
   * In the background the panel goes in behind the well's active document, and the well is not
   * focused. A well that has to be made for it still is — there is nowhere else for it to go.
   * As a preview the panel takes the tab of the document previewed before it, if one still is.
   * @param panel The document panel to place.
   * @param options How to open it.
   * @returns Returns true when the panel was placed; false when this dock has no document home, in
   * which case the caller falls back to opening a full tab.
   */
  private placeInWell(panel: DockPanel, options?: OpenOptions): boolean {
    if (this.activateInWell(panel.id, options)) {
      return true;
    }
    const well: StackNode | null = firstStackOfRole(this.dockState.layout(), 'document');
    const primary: StackNode | null =
      well === null ? findPrimaryStack(this.dockState.layout()) : null;
    if (well === null && primary === null) {
      return false;
    }
    // Opened properly, it is no preview — whatever was last previewed under the same identifier.
    if (options?.preview !== true) {
      this.keepPreview(panel.id);
    }
    this.registry.register({
      ...panel,
      preview: this.previewOf(panel.id),
      focusOnActivate: computed((): boolean => this.quietId() !== panel.id),
      keep: (): void => this.keepPreview(panel.id),
    });
    const background: boolean = options?.background === true;
    if (!background) {
      this.quietId.set(options?.preview === true ? panel.id : null);
    }
    if (well !== null) {
      this.dockState.tabInto(well.id, panel.id, options);
      if (options?.preview === true) {
        this.takeOverPreview(panel.id);
      }
      if (!background) {
        this.dockFocus.focus(well.id);
      }
    } else {
      // primary is non-null here (guarded above): split a fresh well off the tool-occupied centre.
      this.dockState.openWellBeside(primary!.id, panel.id);
      if (options?.preview === true) {
        this.takeOverPreview(panel.id);
      }
      const created: StackNode | null = findStackOfPanel(this.dockState.layout(), panel.id);
      if (created !== null && !background) {
        this.dockFocus.focus(created.id);
      }
    }
    return true;
  }

  /**
   * Records an opened file in the recent-items registry, classified as markdown or code by extension.
   * @param fileInfo The file that was opened.
   */
  private recordRecentFile(fileInfo: FileInfo): void {
    this.recentItems.record(
      fileInfo.path,
      fileInfo.name,
      this.isMarkdown(fileInfo.extension) ? 'markdown' : 'code',
    );
  }

  /**
   * Determines whether a file opens in the markdown editor, rather than the code editor on its source.
   * @param extension The file extension, including the leading dot.
   * @returns Returns true for a markdown file while Open Markdown Files In says Visual.
   */
  private opensInMarkdownEditor(extension: string): boolean {
    return (
      this.isMarkdown(extension) && this.settings.get('markdownEditor.openFilesIn') === 'visual'
    );
  }

  /**
   * Determines whether a file extension routes to the markdown editor.
   * @param extension The file extension, including the leading dot.
   * @returns Returns true when the extension is a markdown extension.
   */
  private isMarkdown(extension: string): boolean {
    return MARKDOWN_EXTENSIONS.has(extension.toLowerCase());
  }

  /**
   * Resolves the dock tab icon for a document by file extension.
   * @param extension The file extension, including the leading dot.
   * @returns Returns the icon for the document.
   */
  /**
   * Resolves a well document's unsaved changes before its tab closes: a clean document closes
   * silently; a dirty one prompts to save / discard / cancel. Returns whether the close may proceed
   * (false — a cancelled prompt or a cancelled save-as — keeps the tab open).
   * @param id The well document's identifier.
   * @returns Returns a promise resolving true to close, or false to keep the tab open.
   */
  private async confirmCloseWellDocument(id: string): Promise<boolean> {
    const document: CodeDocument | undefined = this.documents.get(id);
    if (document?.dirty() !== true) {
      return true;
    }
    const choice: SaveDialogChoice = await this.fileSystem.confirmSave(document.fileName());
    if (choice === 'cancel') {
      this.log.debug('FileOpener', `Close cancelled for dirty '${document.fileName()}'`, id);
      return false;
    }
    if (choice === 'save') {
      return this.documents.save(id);
    }
    return true;
  }

  private dockIconFor(extension: string): Icon {
    return this.isMarkdown(extension) ? Icon.MARKDOWN : Icon.CODE;
  }
}
