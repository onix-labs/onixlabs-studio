import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  InputSignal,
  NgZone,
  OnDestroy,
  OnInit,
  Provider,
  Signal,
  signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { StudioWindows } from '@shared/angular/services/studio-windows/studio-windows';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import { Agent } from '@shared/angular/services/agent/agent';
import { AgentConversation } from '@shared/angular/services/agent-conversation/agent-conversation';
import {
  AgentHostRegistrar,
  createAgentHostRegistrar,
} from '@shared/angular/services/agent-hosts/agent-host-registration';
import { AGENT_CONVERSATION_KIND } from '@shared/angular/services/agent-conversations/agent-conversation-context';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { EditorState, Selection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { redoDepth, undoDepth } from '@milkdown/kit/prose/history';
import { applyBlockType } from '@shared/angular/milkdown/markdown-block-type';
import { formatStateAt } from '@shared/angular/milkdown/markdown-format-state';
import { MarkdownEditor } from '@shared/angular/components/markdown-editor/markdown-editor';
import { AgentConversationPanel } from '@shared/angular/components/panels/agent-conversation-panel/agent-conversation-panel';
import { DockContainer } from '@shared/angular/components/dock-layout/dock-container/dock-container';
import { DockTemplatePanel } from '@shared/angular/components/dock-layout/dock-template-panel/dock-template-panel';
import { dockProviders } from '@shared/angular/services/dock-layout/dock-providers';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import {
  createDockTabRegistrar,
  DockTabRegistrar,
} from '@shared/angular/services/dock-layout/dock-tab-registration';
import { Icon } from '@shared/angular/icons/icon';
import { DockSides } from '@shared/angular/services/dock-layout/dock-sides';
import type { ConversationContext } from '@shared/api/agent-conversation-channels';
import { FindMode, FindPanel } from '@shared/angular/components/find-panel/find-panel';
import { MarkdownFindAdapter } from '@features/markdown/angular/find/markdown-find-adapter';
import { MarkdownDocument } from '@features/markdown/angular/markdown-document/markdown-document';
import {
  MarkdownBlockType,
  MarkdownCommandHandler,
  MarkdownCommands,
} from '@shared/angular/services/markdown-commands/markdown-commands';
import { MarkdownStatus } from '@features/markdown/angular/markdown-status/markdown-status';
import {
  createViewInjectorRegistrar,
  ViewInjectorRegistrar,
} from '@shared/angular/services/view-injectors/view-injector-registration';
import { CodeDocument, Documents } from '@shared/angular/services/documents/documents';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { MarkdownPanels } from '@features/markdown/angular/markdown-panels/markdown-panels';
import {
  MARKDOWN_DOCK_BLUEPRINT,
  MARKDOWN_DOCUMENT_PANEL_ID,
} from '@features/markdown/angular/markdown-dock-blueprint';
import { Review } from '@features/markdown/angular/markdown-review/markdown-review';
import { Reader } from '@features/markdown/angular/markdown-reader/markdown-reader';
import { MarkdownOutlinePanel } from './panels/markdown-outline-panel/markdown-outline-panel';
import { MarkdownReviewPanel } from './panels/markdown-review-panel/markdown-review-panel';
import { MarkdownReaderPanel } from './panels/markdown-reader-panel/markdown-reader-panel';
import { MarkdownClipboard } from '@shared/angular/components/markdown-editor/markdown-clipboard';
import { ReadAlongHighlighter } from './read-along-highlighter';
import { ReviewReveal } from './review-reveal';
import { OutlineScrollSpy } from './outline-scroll-spy';
import { buildMarkdownCommandHandler } from './build-command-handler';
import {
  provideTabScoped,
  TabScopedProviders,
} from '@shared/angular/services/tab-scopes/tab-scopes';

/**
 * A markdown tab's docked agent conversation, which a move to another window keeps. (#1587)
 */
export const MARKDOWN_TAB_SCOPE: TabScopedProviders = {
  tokens: [Agent, AgentConversation, AGENT_CONVERSATION_KIND],
  providers: (): Provider[] => [
    Agent,
    AgentConversation,
    { provide: AGENT_CONVERSATION_KIND, useValue: 'code' },
  ],
};

/**
 * Represents the markdown editor view: the shared {@link MarkdownEditor} pane bound to the owning
 * document, in the main group of a dock, with Outline, Review, Reader, Agent and Find panels
 * around it. It owns the markdown-tab
 * concerns the bare pane does not — the backing document and save target, the ribbon command handler,
 * the outline scroll-spy, the review and read sessions, and the docked tool panels — driving the pane
 * through its imperative API.
 */
@Component({
  selector: 'app-markdown-view',
  imports: [
    AgentConversationPanel,
    DockContainer,
    DockTemplatePanel,
    FindPanel,
    MarkdownDocument,
    MarkdownOutlinePanel,
    MarkdownReaderPanel,
    MarkdownReviewPanel,
  ],
  // The tab's agent and conversation live on the VIEW, not the docked agent panel: the dock draws the
  // panel only while it shows, and the conversation (and an in-flight run) must outlive it — and register
  // with Mission Control whether or not the panel was opened.
  providers: [
    ...provideTabScoped(MARKDOWN_TAB_SCOPE),
    ...dockProviders(MARKDOWN_DOCK_BLUEPRINT),
    // One per markdown tab: the status strip reads this view's own content through its injector.
    MarkdownStatus,
  ],
  templateUrl: './markdown-view.html',
  styleUrl: './markdown-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarkdownView implements OnInit, OnDestroy {
  /**
   * Gets the icon set, exposed for the template.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Exposes the sides a panel may dock to to the template.
   */
  protected readonly DockSides: typeof DockSides = DockSides;

  /**
   * Gets the identifier of the document's panel.
   */
  protected readonly documentPanel: string = MARKDOWN_DOCUMENT_PANEL_ID;

  /**
   * Holds what opens the dock's panels wherever they are.
   */
  protected readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Registers this tab's dock, so the ribbon can open and close its panels. Finalised in
   * {@link ngOnInit} once the tab id is readable.
   */
  private readonly dockTab: DockTabRegistrar = createDockTabRegistrar();

  /**
   * Holds the settings service supplying the markdown editor preferences.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the markdown command registry the ribbon routes formatting commands through.
   */
  private readonly commands: MarkdownCommands = inject(MarkdownCommands);

  /**
   * Holds the documents service backing the save accelerators, saving whichever document is active.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the markdown status service this view publishes its live word count to while active.
   */
  private readonly markdownStatus: MarkdownStatus = inject(MarkdownStatus);

  /**
   * Holds the application keybinding router this view registers its accelerators with while active.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the tool panels of the focused document, which this view becomes while it is active.
   */
  private readonly panels: MarkdownPanels = inject(MarkdownPanels);

  /**
   * Holds the review service the editor registers its source, edit, and reveal seam with while active.
   */
  private readonly review: Review = inject(Review);

  /**
   * Holds the reader service the editor publishes its read model and highlight seam to while active.
   */
  private readonly reader: Reader = inject(Reader);

  /**
   * Holds the Angular zone, used to publish to the command registry from outside change detection.
   */
  private readonly zone: NgZone = inject(NgZone);

  /**
   * Holds the structured logging client for the markdown view's lifecycle and command wiring.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the document-bound markdown editor this view drives, or undefined before the view
   * initialises.
   */
  private readonly documentCore: Signal<MarkdownDocument | undefined> =
    viewChild<MarkdownDocument>(MarkdownDocument);

  /**
   * Gets the shared markdown-editor pane through the document core, so this view can drive it through
   * its imperative API.
   * @returns Returns the pane, or undefined before the view initialises.
   */
  private pane(): MarkdownEditor | undefined {
    return this.documentCore()?.getPane();
  }

  /**
   * Holds the clipboard and insertion command runner, driving the pane through a live accessor so it
   * stays correct across the editor recreations that follow an external content load.
   */
  private readonly clipboard: MarkdownClipboard = new MarkdownClipboard(
    (): MarkdownEditor | undefined => this.pane(),
  );

  /**
   * Holds the review reveal collaborator: the review session seam and the flagged-issue reveal,
   * driving the pane and scroll container through live accessors.
   */
  private readonly reviewReveal: ReviewReveal = new ReviewReveal(
    (): MarkdownEditor | undefined => this.pane(),
    (): HTMLElement | null => this.scrollContainer,
    this.review,
  );

  /**
   * Holds the read-along collaborator: the read session and spoken-word highlighting, driving the pane
   * and scroll container through live accessors.
   */
  private readonly readAlong: ReadAlongHighlighter = new ReadAlongHighlighter(
    (): MarkdownEditor | undefined => this.pane(),
    (): HTMLElement | null => this.scrollContainer,
    this.zone,
    this.reader,
  );

  /**
   * Holds the outline scroll-spy: heading extraction, active-heading tracking, and scroll-to-heading.
   * It owns the scroll listener over the shared container the view captures in {@link onReady}.
   */
  private readonly outline: OutlineScrollSpy = new OutlineScrollSpy(
    (): MarkdownEditor | undefined => this.pane(),
    this.commands,
    this.zone,
    (): boolean => this.isCurrent(),
    (): number => this.settings.get('markdownEditor.outlineDepth'),
  );

  /**
   * Finalises the agent-host registration once the required tab-id input is readable.
   */
  public ngOnInit(): void {
    this.dockTab.register(this.tabId());
    this.agentHost.register(this.tabId());
    this.statusHost.register(this.tabId());
    this.log.info('markdown.view', 'Markdown view initialised', { tabId: this.tabId() });
  }

  /**
   * Holds the find adapter the shared find panel drives, bound to this view's ProseMirror editor.
   */
  protected readonly findAdapter: MarkdownFindAdapter = new MarkdownFindAdapter(
    (): EditorView | null => this.pane()?.getEditorView() ?? null,
  );

  /**
   * Holds the text searched for, for as long as Find is open.
   */
  protected readonly findText: WritableSignal<string> = signal<string>('');

  /**
   * Holds the replacement text, for as long as Find is open.
   */
  protected readonly replaceText: WritableSignal<string> = signal<string>('');

  /**
   * Holds whether Find is replacing too, for as long as it is open.
   */
  protected readonly findMode: WritableSignal<FindMode> = signal<FindMode>('find');

  /**
   * Gets the agent's conversation context: the markdown file's path when it is saved, else undefined so
   * the conversation falls back to its workspace or global context.
   */
  private readonly fileContext: Signal<ConversationContext | undefined> = computed(
    (): ConversationContext | undefined => {
      const path: string | null = this.documents.get(this.tabId())?.filePath() ?? null;
      return path === null ? undefined : { kind: 'file', key: path };
    },
  );

  /**
   * Gets the identifier of the tab this view represents, which is also the id of its backing document
   * (used to register the document and target saves at it). The document well uses the lean document
   * panel instead, so this view only ever backs a standalone markdown tab.
   */
  public readonly tabId: InputSignal<string> = input.required<string>();

  /**
   * Gets a value indicating whether the view belongs to the active tab. Inactive views stay mounted
   * so their editor state is preserved, but they do not own the ribbon command handler.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds the Studio windows, whose moves re-create this view in another window (#1587).
   */
  private readonly studioWindows: StudioWindows = inject(StudioWindows);

  /**
   * Gets whether this tab is moving to another window, when its document lives on for the view that
   * replaces this one there.
   */
  protected readonly moving: Signal<boolean> = computed((): boolean =>
    this.studioWindows.moving().has(this.tabId()),
  );

  /**
   * Holds whether this view's tab is the one the user is working in.
   */
  private readonly currentTab: Signal<boolean> = inject(Tabs).isCurrent((): string => this.tabId());

  /**
   * Gets whether this is showing in the tab the user is working in — the active tab of the window in
   * front — which is when it may claim what the app has one of: the ribbon's commands, the shortcuts,
   * the active document (#1587). Showing alone ({@link isActive}) is enough for what only draws.
   */
  protected readonly isCurrent: Signal<boolean> = computed(
    (): boolean => this.isActive() && this.currentTab(),
  );

  /**
   * Publishes this view's injector so the shell's status strip can mount the markdown status
   * component inside it. Finalised in {@link ngOnInit} once the tab id is readable.
   */
  private readonly statusHost: ViewInjectorRegistrar = createViewInjectorRegistrar({
    isActive: this.isActive,
  });

  /**
   * Registers this tab's live agent with Mission Control and the requests inbox for the tab's whole
   * life, service-only — the docked agent panel mounts lazily on first show, so registration cannot
   * be left to its chat. Finalised in {@link ngOnInit} once the tab id is readable.
   */
  private readonly agentHost: AgentHostRegistrar = createAgentHostRegistrar({
    isActive: this.isActive,
    context: (): ConversationContext | undefined => this.fileContext(),
    language: (): string => 'markdown',
    surface: 'editor',
  });

  /**
   * Holds the editor's scroll container, captured once here and shared with the outline scroll-spy and
   * the review and read collaborators (the outline owns the scroll listener over it).
   */
  private scrollContainer: HTMLElement | null = null;

  /**
   * Holds a value indicating whether the pane's editor instance has been created.
   */
  private readonly paneReady: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the command handler registered with the {@link MarkdownCommands} registry while active.
   */
  private commandHandler: MarkdownCommandHandler | null = null;

  /**
   * Holds the text last read out of a document node for the status strip, or null before any was.
   */
  private statusText: { readonly doc: ProseMirrorNode; readonly text: string } | null = null;

  /**
   * Initialises the view, wiring the effect that registers or releases the ribbon command handler and
   * review/read sessions as the view's active state changes.
   */
  public constructor() {
    // A closed Find forgets its search, however it was closed.
    let finding: boolean = false;
    effect((): void => {
      const wasFinding: boolean = finding;
      finding = this.dockReveal.isOpen('find');
      if (wasFinding && !finding) {
        untracked((): void => {
          this.findText.set('');
          this.replaceText.set('');
          this.findMode.set('find');
          this.findAdapter.clear();
        });
      }
    });

    effect((): void => {
      const active: boolean = this.isCurrent();
      if (!this.paneReady()) {
        return;
      }

      if (active) {
        this.registerCommandHandler();
        this.reviewReveal.register();
        this.readAlong.register();
        this.refreshActiveFormat();
        this.panels.setActiveDocument(this.tabId());
      } else {
        if (this.commandHandler !== null) {
          this.commands.deactivate(this.tabId());
          this.keybindings.deactivate(this.tabId());
          this.commandHandler = null;
        }
        this.reviewReveal.unregister();
        this.readAlong.unregister();
      }
    });

    // The outline lists headings down to the Outline Depth setting.
    effect((): void => {
      this.settings.value('markdownEditor.outlineDepth')();
      if (this.paneReady()) {
        untracked((): void => this.outline.refresh());
      }
    });

    // Keep this view's document current for its status strip, re-deriving the counts as the document
    // is edited or saved under a new path (the content and path signals are tracked here). Activation
    // is not consulted: the strip mounts this view's status component only while the view is active,
    // and destroys it on tab switch, so an inactive view's stats are never on screen to go stale.
    effect((): void => {
      const id: string = this.tabId();
      const document: CodeDocument | undefined = this.documents.get(id);
      const content: string = document?.content() ?? '';
      const path: string | null = document?.filePath() ?? null;
      if (this.paneReady()) {
        untracked((): void => this.publishStatus(path, content));
      } else {
        this.markdownStatus.clear();
      }
    });
  }

  /**
   * Releases the ribbon command handler and review/read sessions, and detaches the scroll-spy. The document core releases the backing document and the pane
   * destroys the Crepe editor themselves.
   */
  public ngOnDestroy(): void {
    this.log.debug('markdown.view', 'Markdown view destroyed', { tabId: this.tabId() });
    this.outline.detach();
    this.scrollContainer = null;
    if (this.commandHandler !== null) {
      this.commands.forget(this.tabId());
      this.keybindings.forget(this.tabId());
      this.commandHandler = null;
    }
    this.reviewReveal.unregister();
    this.readAlong.unregister();
  }

  /**
   * Wires the editor-dependent feature state once the pane's editor exists (and again after it is
   * recreated for external content): attaches the outline scroll-spy and, on a recreate while active,
   * refreshes the outline and read model for the new document.
   */
  protected onReady(): void {
    const scroller: HTMLElement | null = this.pane()?.getScrollContainer() ?? null;
    if (scroller !== null && scroller !== this.scrollContainer) {
      this.scrollContainer = scroller;
      this.outline.attach(scroller);
    }

    const wasReady: boolean = this.paneReady();
    this.paneReady.set(true);
    // First creation is handled by the activation effect (triggered by paneReady). A reload or rebuild
    // leaves paneReady already true, so refresh the derived state for the new document here.
    if (wasReady && this.isCurrent()) {
      this.refreshActiveFormat();
      this.review.notifySourceChanged();
      this.readAlong.publishModel();
    }
  }

  /**
   * Refreshes the history state, outline, review source, and read model when the user edits the
   * content while this view is active. The document core has already recorded the edit.
   */
  protected onContentChange(): void {
    if (this.isCurrent()) {
      this.publishHistoryState();
      this.outline.refresh();
      this.review.notifySourceChanged();
      this.readAlong.publishModel();
    }
  }

  /**
   * Reflects a change to the editor's selection, stored marks or document in the ribbon's pressed
   * formats and history state, while active. The state is the one the view has just taken, so the
   * history read from it is current, not a step behind.
   * @param state The editor's new state.
   */
  protected onStateChange(state: EditorState): void {
    // The status strip's counts follow the selection ("12 of 340 words") and the edit it came from.
    const document: CodeDocument | undefined = this.documents.get(this.tabId());
    this.publishStatus(document?.filePath() ?? null, document?.content() ?? '', state.selection);
    if (!this.isCurrent()) {
      return;
    }
    this.commands.setActiveFormat(formatStateAt(state));
    this.publishHistoryState(state);
  }

  /**
   * Publishes the document to this view's status strip: its path, its text as the editor shows it —
   * so the counts skip markdown syntax — and the selected text. Falls back to the markdown source
   * before the editor has a document to read.
   * @param path The document's path, or null while it is unsaved.
   * @param content The document's markdown source.
   * @param selection The editor's selection, when a selection change prompted this; otherwise read
   * from the editor.
   */
  private publishStatus(path: string | null, content: string, selection?: Selection): void {
    const current: Selection | undefined =
      selection ?? this.pane()?.getEditorView()?.state.selection;
    if (current === undefined) {
      this.markdownStatus.publish({ path, text: content, selectedText: null });
      return;
    }
    const doc: ProseMirrorNode = current.$from.doc;
    // A document node is immutable, so its text only needs reading once: without this, every caret
    // move walked the whole document.
    if (this.statusText?.doc !== doc) {
      this.statusText = { doc, text: doc.textBetween(0, doc.content.size, '\n', ' ') };
    }
    this.markdownStatus.publish({
      path,
      text: this.statusText.text,
      selectedText: current.empty ? null : doc.textBetween(current.from, current.to, '\n', ' '),
    });
  }

  /**
   * Registers the ribbon command handler for this editor, mapping each command to a pane action.
   */
  private registerCommandHandler(): void {
    this.commandHandler = buildMarkdownCommandHandler({
      clipboard: this.clipboard,
      outline: this.outline,
      paneOf: (): MarkdownEditor | undefined => this.pane(),
      setBlockType: (blockType: MarkdownBlockType): void => {
        const pane: MarkdownEditor | undefined = this.pane();
        if (pane !== undefined) {
          this.log.debug('markdown.view', 'Applying block type', { blockType });
          applyBlockType(pane, blockType);
        }
      },
    });

    this.commands.register(this.tabId(), this.commandHandler);
    this.registerKeybindings();
    this.log.trace('markdown.view', 'Ribbon command handler registered', { tabId: this.tabId() });
  }

  /**
   * Registers the markdown editor's keyboard accelerators for the active tab. Save is not bound here:
   * the {@link MarkdownEditor} pane answers `markdown.save` itself (it raises `saveRequested`, which
   * the document core handles), so binding it again would save twice. Bold, Italic and Link are the
   * menu's shortcuts, and the pane's own formatting keys are left to compose.
   */
  private registerKeybindings(): void {
    this.keybindings.register(this.tabId(), [
      { id: 'markdown.saveAs', command: (): void => void this.documents.saveActiveAs() },
      { id: 'markdown.find', command: (): void => this.panels.toggle('find') },
    ]);
  }

  /**
   * Closes the find panel when the shared panel asks to be dismissed.
   */
  protected onFindClosed(): void {
    this.dockReveal.close('find');
  }

  /**
   * Reads the current state and publishes what applies at its selection to the command registry, so
   * the ribbon reflects the cursor even when no state change has fired (for example on activation).
   */
  private refreshActiveFormat(): void {
    const view: EditorView | null = this.pane()?.getEditorView() ?? null;
    if (view === null || !this.isCurrent()) {
      return;
    }
    const state: EditorState = view.state;
    this.zone.run((): void => {
      this.commands.setActiveFormat(formatStateAt(state));
    });
    this.publishHistoryState(state);
    // Refresh the outline from the rendered DOM (deferred), so activating a tab whose content has not
    // changed still populates the Outline panel.
    this.outline.refresh();
  }

  /**
   * Publishes whether the editor currently has undoable and redoable edits to the command registry, so
   * the ribbon can enable or disable its Undo and Redo controls.
   * @param state The state to read, when a state change brought it; otherwise read from the view.
   */
  private publishHistoryState(state?: EditorState): void {
    const current: EditorState | undefined = state ?? this.pane()?.getEditorView()?.state;
    if (current === undefined) {
      return;
    }
    let canUndo: boolean = false;
    let canRedo: boolean = false;
    try {
      // These read the history plugin's state, which is not yet available while the initial content
      // load transaction is applying; reading it then throws into the transaction and corrupts the
      // editor, so guard it and skip until the plugin is ready.
      canUndo = undoDepth(current) > 0;
      canRedo = redoDepth(current) > 0;
    } catch {
      return;
    }
    this.zone.run((): void => {
      this.commands.setHistoryState(canUndo, canRedo);
    });
  }
}
