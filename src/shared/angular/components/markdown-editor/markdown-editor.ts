import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  InputSignal,
  NgZone,
  OnChanges,
  OnDestroy,
  output,
  OutputEmitterRef,
  signal,
  Signal,
  SimpleChanges,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import type { Crepe } from '@milkdown/crepe';
import type * as MonacoApi from 'monaco-editor';
import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx, parserCtx, serializerCtx } from '@milkdown/kit/core';
import { trailingConfig, type TrailingConfigOptions } from '@milkdown/kit/plugin/trailing';
import { headingIdGenerator } from '@milkdown/kit/preset/commonmark';
import { type Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { closeHistory } from '@milkdown/kit/prose/history';
import { Transform } from '@milkdown/kit/prose/transform';
import {
  AllSelection,
  type EditorState,
  type Selection,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { ListenerManager } from '@milkdown/plugin-listener';
import type { Parser } from '@milkdown/transformer';
import { createStudioCrepe } from '@shared/angular/milkdown/create-studio-crepe';
import { installImageResolver } from '@shared/angular/milkdown/media-source';
import {
  renderMermaidDiagram,
  setMermaidAppearance,
} from '@shared/angular/milkdown/mermaid-plugin';
import {
  pastedImageFileName,
  pastedImagePath,
  styleImagePath,
} from '@shared/angular/milkdown/markdown-image-path';
import { fileToDataUrl } from '@shared/angular/milkdown/media-source';
import { sanitizeHtmlBlock } from '@shared/angular/milkdown/html-block-sanitizer';
import { FileSystem } from '@shared/angular/services/file-system/file-system';
import { AppMenu } from '@shared/angular/services/app-menu/app-menu';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { Log } from '@shared/angular/services/log/log';
import { Shell } from '@shared/angular/services/shell/shell';
import { Milkdown } from '@shared/angular/services/milkdown/milkdown';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { MonacoHighlighter } from '@shared/angular/services/monaco/monaco-highlighter';
import { Autocomplete } from '@shared/angular/services/autocomplete/autocomplete';
import {
  ImageAlignment,
  ImageSizing,
  MarginSize,
  Settings,
} from '@shared/angular/services/settings/settings';
import type { MarkdownPastedImageStorage } from '@shared/angular/services/settings/settings-registry';
import type { FileWriteResult } from '@shared/api/file-channels';
import { selectAllTargetsDocument } from './select-all-scope';
import { ActivationFocus } from '@shared/angular/services/activation-focus/activation-focus';

/**
 * Minimum number of rows for the HTML image editor textarea.
 */
const HTML_IMAGE_EDITOR_MIN_ROWS: number = 3;

/**
 * Minimum number of rows for the mermaid editor textarea.
 */
const MERMAID_EDITOR_MIN_ROWS: number = 5;

/**
 * Number of extra rows added beyond a textarea's content line count.
 */
const TEXTAREA_EXTRA_ROWS: number = 1;

/**
 * Initial value for the mermaid diagram ID counter.
 */
const INITIAL_MERMAID_ID: number = 0;

/**
 * Delay in milliseconds for deferring an action to the next event-loop tick.
 */
const NEXT_TICK_DELAY: number = 0;

/**
 * Names the platform's save chord (⌘S, Ctrl+S), which a pane with no {@link MarkdownEditor.saveCommand}
 * keeps to itself rather than let it save the document behind it. Not a shortcut of its own: nothing
 * runs on it.
 */
const UNHOSTED_SAVE_CHORD: string = 'Mod+S';

/**
 * Matches a function key's name (`F1` to `F24`), which can be a shortcut on its own without a modifier.
 */
const FUNCTION_KEY: RegExp = /^F(?:[1-9]|1\d|2[0-4])$/;

/**
 * Names the chords a source box keeps for itself however they are bound: undo and redo, the clipboard,
 * select all, and moving or deleting by word or to the ends of the text.
 */
const BOX_EDITING_CHORDS: ReadonlySet<string> = new Set<string>(
  [
    'Z',
    'Shift+Z',
    'Y',
    'X',
    'C',
    'V',
    'Shift+V',
    'A',
    'Backspace',
    'Delete',
    ...['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].flatMap(
      (key: string): string[] => [key, `Shift+${key}`],
    ),
  ].map((chord: string): string => `Mod+${chord}`),
);

/**
 * Represents the shared markdown-editor pane: a single Milkdown Crepe (ProseMirror) WYSIWYG editor
 * instance bound to a markdown content string, with the application's custom plugins, theming, image
 * pipeline, and atom-block (HTML image / mermaid) editors. It owns the editor instance and only the
 * instance — its creation and disposal, live style application, content synchronisation, and
 * change/selection/save reporting. It has no tool panels, no ribbon, no document model, and no
 * outline/review/reader logic: a composing feature view drives those by binding the inputs, listening
 * to the outputs, and reaching the instance through {@link getCrepe} / {@link getEditorView} /
 * {@link getScrollContainer}.
 */
@Component({
  selector: 'app-markdown-editor',
  templateUrl: './markdown-editor.html',
  styleUrl: './markdown-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.markdown-editor--inset]': "variant() === 'inset'",
  },
})
export class MarkdownEditor implements AfterViewInit, OnChanges, OnDestroy {
  /**
   * Holds the service resolving markdown editor styles from settings.
   */
  private readonly milkdown: Milkdown = inject(Milkdown);

  /**
   * Holds the settings service supplying the markdown editor preferences, watched to re-apply styles.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the file system, which pasted images are saved through.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the shell, which opens a document's links.
   */
  private readonly shell: Shell = inject(Shell);

  /**
   * Holds the Monaco loader/theme service, threaded into the Monaco code-block node view.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the shared colorizer, threaded into the Monaco code-block node view.
   */
  private readonly highlighter: MonacoHighlighter = inject(MonacoHighlighter);

  /**
   * Holds the completion list and signature card a fence's editor shows (#1021).
   */
  private readonly autocomplete: Autocomplete = inject(Autocomplete);

  /**
   * Holds this editor's injector, which draws a fence's completion list and signature card in this
   * editor's window.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the Angular zone, used to create the editor outside change detection.
   */
  private readonly zone: NgZone = inject(NgZone);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the keybinding registry, which decides whether a key press is the save chord.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the application menu, asked whether a key pressed in a diagram's or image's source box is
   * one of its shortcuts, which the box then lets through to the window.
   */
  private readonly menu: AppMenu = inject(AppMenu);

  /**
   * Holds a reference to the editor container element Crepe mounts into.
   */
  private readonly editorContainer: Signal<ElementRef<HTMLDivElement>> =
    viewChild.required<ElementRef<HTMLDivElement>>('editorContainer');

  /**
   * Holds a reference to the editor wrapper element, used to capture clicks in the empty area below
   * the content so they focus the editor.
   */
  private readonly editorWrapper: Signal<ElementRef<HTMLDivElement>> =
    viewChild.required<ElementRef<HTMLDivElement>>('editorWrapper');

  /**
   * Gets the markdown content the editor is initialised with. Setting it externally replaces the
   * editor content in place, as one undoable step that keeps the caret where the text allows, without
   * raising {@link contentChange}.
   */
  public readonly content: InputSignal<string> = input<string>('');

  /**
   * Gets the editor's presentation variant. The default `page` is the roomy document surface the
   * markdown tab and document well use; `inset` is the compact framed presentation for an editor
   * embedded in other chrome (the agent composer's markdown modal): collapsed wrapper padding, a
   * tight page gutter, and a separating fill in dark mode. The variant is a class on the host, and
   * the global `_milkdown.scss` keys the presentation off it — consumers must not reach into the
   * editor's DOM to restyle it.
   */
  public readonly variant: InputSignal<'page' | 'inset'> = input<'page' | 'inset'>('page');

  /**
   * Gets a value indicating whether the editor is read-only.
   */
  public readonly readOnly: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets a value indicating whether the pane belongs to the active tab. The active pane is focused.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds whether the pane takes the keyboard as it becomes active.
   */
  private readonly activationFocus: ActivationFocus = inject(ActivationFocus);

  /**
   * Gets the absolute directory a relative image source resolves against (the backing document's
   * directory), or the empty string when the document has no path yet.
   */
  public readonly baseDirectory: InputSignal<string> = input<string>('');

  /**
   * Gets the catalogued command whose chord saves the document from inside the editor (#1036), or
   * undefined for a host that saves nothing from here (a form field, the agent composer), whose save
   * chord is left to the window.
   */
  public readonly saveCommand: InputSignal<string | undefined> = input<string | undefined>(
    undefined,
  );

  /**
   * Emits once the Crepe editor instance has been created and its listeners are wired. Re-emits each
   * time the editor is rebuilt or loads new external content, so the host derives its state again.
   */
  public readonly ready: OutputEmitterRef<void> = output<void>();

  /**
   * Emits the serialised markdown whenever the user edits the content (not when {@link content} is
   * set externally).
   */
  public readonly contentChange: OutputEmitterRef<string> = output<string>();

  /**
   * Emits the editor's state whenever a transaction changes its selection, its stored marks or its
   * document — after the view has taken it — so the host can reflect what applies at the cursor and
   * the history state.
   */
  public readonly stateChange: OutputEmitterRef<EditorState> = output<EditorState>();

  /**
   * Emits when the {@link saveCommand}'s chord (⌘S, Ctrl+S, unless the user has changed it) is pressed,
   * so the host can save the document.
   */
  public readonly saveRequested: OutputEmitterRef<void> = output<void>();

  /**
   * Gets the document margin size, bound to a max-width class on the wrapper.
   */
  protected readonly marginClass: Signal<MarginSize> = this.milkdown.marginSize;

  /**
   * Gets the image sizing behaviour, bound to a class that constrains rendered images.
   */
  protected readonly imageSizing: Signal<ImageSizing> = this.milkdown.imageSizing;

  /**
   * Gets the image alignment, bound to a class that horizontally aligns rendered images.
   */
  protected readonly imageAlignment: Signal<ImageAlignment> = this.milkdown.imageAlignment;

  /**
   * Gets whether the Slash Menu is on, bound to a class that takes the add button off a block handle.
   */
  protected readonly slashMenu: Signal<boolean> = this.settings.value('markdownEditor.slashMenu');

  /**
   * Holds the build signature the mounted editor honours, or null before the first build.
   */
  private builtSignature: string | null = null;

  /**
   * Holds the markdown a rebuilt editor starts from when it has been edited, or null to start from
   * {@link content}.
   */
  private rebuildContent: string | null = null;

  /**
   * Holds the Crepe editor instance, or null before creation and after destruction.
   */
  private crepe: Crepe | null = null;

  /**
   * Holds the editor view, exposed so the host can derive the outline, map scroll coordinates, and
   * read selection state. Null before creation.
   */
  private editorView: EditorView | null = null;

  /**
   * Holds the editor's scroll container, exposed so the host can attach its scroll-spy and reveal
   * ranges. Null before the view initialises.
   */
  private scrollContainer: HTMLElement | null = null;

  /**
   * Holds the disposer that stops the local-image source resolver, or null when no editor is mounted.
   */
  private disposeImageResolver: (() => void) | null = null;

  /**
   * Holds a value indicating whether the editor is still being created. Milkdown fires a
   * `markdownUpdated` while parsing non-empty initial content (which may normalise it), so updates
   * are ignored until `crepe.create()` resolves — but only until then: a blank document fires no
   * init update, and a first-event guard would swallow the user's first real edit instead.
   */
  private isCreatingEditor: boolean = true;

  /**
   * Holds the serialised markdown captured immediately after the editor is created, or null once the
   * content has first diverged from it. The listener plugin debounces `markdownUpdated`, so the update
   * fired while parsing non-empty initial content lands after `crepe.create()` resolves, past the
   * {@link isCreatingEditor} guard. When parsing normalised the source (say, re-styling list markers),
   * that update carries content that differs from the file without the user having edited anything;
   * reporting it would falsely dirty the document and rewrite the file on a no-edit save. Updates are
   * dropped while the serialised markdown still equals this baseline; the first divergence is a real
   * edit and stops the check.
   */
  private postCreateMarkdown: string | null = null;

  /**
   * Holds the markdown last reported as an edit, so the same text is never reported twice (once when
   * {@link flushPendingEdit} hands it over early, and again when the debounced update lands), and so
   * the host handing it back through {@link content} is known for the echo it is.
   */
  private lastReported: string | null = null;

  /**
   * Reports the editor's text as an edit now, rather than when the listener's debounce next fires.
   * The listener reports an edit 200 ms after the last keystroke, and until it does the document still
   * reads as unedited; whoever is about to act on that — a change on disk deciding whether the open
   * copy can simply be replaced — asks for the edit first, so typing still in flight counts. Text typed
   * into an open diagram or HTML block counts too, and its editor stays open.
   */
  public flushPendingEdit(): void {
    if (this.crepe === null || !this.isEditorReady() || this.isCreatingEditor) {
      return;
    }
    this.report(this.markdownWithOpenBlockEdits() ?? this.crepe.getMarkdown());
  }

  /**
   * Reports the editor's markdown as an edit, unless it is not one: the initial load, the parse
   * normalising the initial content, or text already reported.
   * @param markdown The editor's serialised markdown.
   */
  private report(markdown: string): void {
    // Updates fired while the editor is still being created are the initial content load; doing work
    // there breaks the init, so they are skipped. The host derives the initial outline and read model
    // on the deferred ready emit instead.
    if (this.isCreatingEditor) {
      return;
    }
    // The debounced init update arrives here, after creation: it is the parse normalising the initial
    // content, not an edit, so updates matching the post-create serialisation are dropped until the
    // content first diverges.
    if (this.postCreateMarkdown !== null) {
      if (markdown === this.postCreateMarkdown) {
        return;
      }
      // A document ending in a non-paragraph block (a list, table or fence) is given an empty trailing
      // paragraph by the editor right after creation, so the click target below the content exists.
      // That paragraph serialises as nothing but a trailing blank line — a difference in trailing
      // newlines only is that plumbing, not an edit, and reporting it would falsely dirty every such
      // document the moment it is opened. The baseline follows it so the next comparison sees the
      // settled form.
      if (
        this.withoutTrailingBlank(markdown) === this.withoutTrailingBlank(this.postCreateMarkdown)
      ) {
        this.postCreateMarkdown = markdown;
        return;
      }
      this.postCreateMarkdown = null;
    }
    // Reported once: a second report of the same text would change nothing below.
    if (markdown === this.lastReported) {
      return;
    }
    this.lastReported = markdown;
    this.zone.run((): void => this.contentChange.emit(markdown));
  }

  /**
   * Holds a value indicating whether the editor is ready for interaction.
   */
  private readonly isEditorReady: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the bound HTML image click handler, retained for event-listener cleanup.
   */
  private readonly boundHtmlImageClickHandler: (event: Event) => void =
    this.handleHtmlImageClick.bind(this);

  /**
   * Holds the bound mermaid diagram click handler, retained for event-listener cleanup.
   */
  private readonly boundMermaidClickHandler: (event: Event) => void =
    this.handleMermaidClick.bind(this);

  /**
   * Holds the bound backdrop mousedown handler, retained for event-listener cleanup.
   */
  private readonly boundBackdropMousedownHandler: (event: Event) => void =
    this.handleBackdropMousedown.bind(this);

  /**
   * Holds the bound keydown handler backing the editor's save shortcut, retained for cleanup.
   */
  private readonly boundKeydownHandler: (event: KeyboardEvent) => void =
    this.handleKeydown.bind(this);

  /**
   * Holds the bound capture-phase handler for the progressive Select All chord, retained for cleanup.
   * Capture phase so it runs before ProseMirror's own Mod-a binding.
   */
  private readonly boundSelectAllHandler: (event: KeyboardEvent) => void =
    this.handleSelectAll.bind(this);

  /**
   * Holds the currently-editing HTML image block element, or null.
   */
  private currentHtmlImageBlock: HTMLElement | null = null;

  /**
   * Holds the active HTML image editor textarea, or null.
   */
  private htmlImageEditor: HTMLTextAreaElement | null = null;

  /**
   * Holds the currently-editing mermaid diagram block element, or null.
   */
  private currentMermaidBlock: HTMLElement | null = null;

  /**
   * Holds whether a block editor is being closed, while its textarea's blur must not save it.
   */
  private closingBlockEditor: boolean = false;

  /**
   * Holds the active mermaid editor textarea, or null.
   */
  private mermaidEditor: HTMLTextAreaElement | null = null;

  /**
   * Holds a counter used to generate unique mermaid diagram IDs while editing.
   */
  private mermaidIdCounter: number = INITIAL_MERMAID_ID;

  /**
   * Initialises the pane, wiring effects that re-apply editor styles on settings changes and focus the
   * editor when the pane becomes active.
   */
  public constructor() {
    effect((): void => {
      this.settings.markdownEditor();
      this.milkdown.getCssCustomProperties();
      this.settings.get('markdownEditor.checkSpelling');
      if (this.isEditorReady()) {
        this.applyEditorStyles();
      }
    });

    // Some settings shape the editor as it is built, so honouring a change means building it again.
    effect((): void => {
      const signature: string = this.milkdown.buildSignature();
      if (this.isEditorReady() && signature !== this.builtSignature) {
        untracked((): void => void this.rebuildEditor());
      }
    });

    effect((): void => {
      const active: boolean = this.isActive();
      // A document only being looked at leaves the keyboard where the user is working.
      const mayFocus: boolean = this.activationFocus.allowed();
      if (this.isEditorReady() && this.crepe !== null && active && mayFocus) {
        this.focusEditor();
      }
    });
  }

  /**
   * Holds whether the pane has been torn down, which an editor still building has to find out.
   */
  private paneDestroyed: boolean = false;

  /**
   * Creates the editor once the view's elements are available, and captures the scroll container.
   */
  public ngAfterViewInit(): void {
    void this.createEditor();
    this.scrollContainer =
      this.editorContainer().nativeElement.closest<HTMLElement>('.editor-scroll');
  }

  /**
   * Handles input property changes, loading external content updates into the editor in place and
   * toggling the read-only state.
   * @param changes The set of changed input properties.
   */
  public ngOnChanges(changes: SimpleChanges): void {
    if (this.crepe === null || !this.isEditorReady()) {
      return;
    }

    const contentChange: SimpleChanges[string] | undefined = changes['content'];
    if (contentChange !== undefined && !contentChange.firstChange) {
      // The host handing back the editor's own last edit is no change. Compared rather than flagged:
      // a flag left set by an edit the host never echoed would swallow the next real change.
      const autoSave: boolean = this.settings.get('textEditor.autoSave') !== 'off';
      if (this.content() !== this.lastReported && this.loadContent(this.content(), !autoSave)) {
        // After this check, so the host re-deriving its state does not change what it just showed.
        queueMicrotask((): void => {
          if (!this.paneDestroyed) {
            this.ready.emit();
          }
        });
      }
    }

    const readOnlyChange: SimpleChanges[string] | undefined = changes['readOnly'];
    if (readOnlyChange !== undefined && !readOnlyChange.firstChange) {
      this.crepe.setReadonly(this.readOnly());
    }
  }

  /**
   * Destroys the editor when the pane is torn down.
   */
  public ngOnDestroy(): void {
    this.log.info('MarkdownEditor', 'Destroying editor pane');
    this.paneDestroyed = true;
    void this.destroyEditor();
    this.scrollContainer = null;
  }

  /**
   * Gets the underlying Crepe editor instance, or null before creation and after disposal. The host
   * uses it to run editor commands and clipboard/format actions.
   * @returns Returns the Crepe instance, or null.
   */
  public getCrepe(): Crepe | null {
    return this.crepe;
  }

  /**
   * Gets the underlying ProseMirror editor view, or null before creation and after disposal. The host
   * uses it to derive the outline, map scroll coordinates, and read selection/history state.
   * @returns Returns the editor view, or null.
   */
  public getEditorView(): EditorView | null {
    return this.editorView;
  }

  /**
   * Gets the editor's scroll container, or null before the view initialises. The host uses it to drive
   * the outline scroll-spy and to reveal review/read ranges.
   * @returns Returns the scroll container, or null.
   */
  public getScrollContainer(): HTMLElement | null {
    return this.scrollContainer;
  }

  /**
   * Gets the editor's serialised markdown.
   * @returns Returns the markdown, or the empty string before creation.
   */
  public getMarkdown(): string {
    return this.crepe?.getMarkdown() ?? '';
  }

  /**
   * Focuses the editor's ProseMirror view, if present.
   */
  public focusEditor(): void {
    const prosemirror: HTMLElement | null | undefined =
      this.editorContainer()?.nativeElement.querySelector<HTMLElement>('.ProseMirror');
    prosemirror?.focus();
  }

  /**
   * Moves the selection to the end of the document and focuses the editor.
   */
  public focusAtEnd(): void {
    const crepe: Crepe | null = this.crepe;
    if (crepe === null) {
      return;
    }
    crepe.editor.action((ctx: Ctx): void => {
      const view: EditorView = ctx.get(editorViewCtx);
      const selection: Selection = TextSelection.atEnd(view.state.doc);
      view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
      view.focus();
    });
  }

  /**
   * Focuses the editor, then runs a Crepe editor action. Exposed so the host's command/format glue
   * runs each action against the focused editor.
   * @param action The action to run.
   */
  public run(action: (ctx: Ctx) => unknown): void {
    const crepe: Crepe | null = this.crepe;
    if (crepe === null) {
      return;
    }
    this.focusEditor();
    crepe.editor.action(action);
  }

  /**
   * Replaces the editor's entire content by parsing the given markdown and swapping the document in a
   * single, undoable transaction. Backs the agent's replace-document capability and the review apply.
   * @param markdown The new markdown source.
   */
  public replaceAll(markdown: string): void {
    if (this.crepe === null) {
      return;
    }
    this.run((ctx: Ctx): void => {
      const parser: Parser = ctx.get(parserCtx);
      const doc: ProseMirrorNode = parser(markdown);
      const view: EditorView = ctx.get(editorViewCtx);
      view.dispatch(
        view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).scrollIntoView(),
      );
      view.focus();
    });
  }

  /**
   * Loads markdown into the open editor in place, rather than building the editor again: only the
   * blocks that differ are replaced, so the caret, the scroll position and the undo history stay where
   * the text allows. The loaded text becomes the baseline, so it is not reported back as an edit.
   * @param markdown The markdown to show.
   * @param undoable Whether the load is a step of its own the user can undo. The catch-up as the
   * editor is created is not: undoing it would bring back text the file no longer holds. Nor is a
   * reload under Auto Save: an undo meant for the user's own typing would quietly put back the text
   * an agent replaced, and save it.
   * @returns Returns true when the editor's content changed.
   */
  private loadContent(markdown: string, undoable: boolean): boolean {
    const crepe: Crepe | null = this.crepe;
    if (crepe === null || crepe.getMarkdown() === markdown) {
      return false;
    }
    // An open block editor holds a node the load may remove.
    this.closeHtmlImageEditor();
    this.closeMermaidEditor();
    const scrollTop: number | undefined = this.scrollContainer?.scrollTop;
    crepe.editor.action((ctx: Ctx): void => {
      const view: EditorView = ctx.get(editorViewCtx);
      const parser: Parser = ctx.get(parserCtx);
      const next: ProseMirrorNode = parser(markdown);
      const load: Transaction = this.documentReplacement(ctx, view.state, next);
      if (!undoable) {
        // Closed even so: typing straight after must not join the step typed before the load, which
        // would undo across text that step never held.
        view.dispatch(closeHistory(load).setMeta('addToHistory', false));
        return;
      }
      // Closed on both sides, so typing just before or after is never undone along with the load.
      view.dispatch(closeHistory(load));
      view.dispatch(closeHistory(view.state.tr));
    });
    if (this.scrollContainer !== null && scrollTop !== undefined) {
      this.scrollContainer.scrollTop = scrollTop;
    }
    this.postCreateMarkdown = crepe.getMarkdown();
    // Text reported before the load may be typed again after it, and is then a new edit.
    this.lastReported = null;
    return true;
  }

  /**
   * Builds the transaction that turns the editor's document into another, replacing only the range
   * between the first and last difference so the selection maps through everything around it.
   * @param ctx The editor's context, holding the plugins' settings.
   * @param state The editor's state.
   * @param parsed The document to turn it into, as parsed.
   * @returns Returns the transaction.
   */
  private documentReplacement(ctx: Ctx, state: EditorState, parsed: ProseMirrorNode): Transaction {
    const current: ProseMirrorNode = state.doc;
    try {
      const next: ProseMirrorNode = this.settledDocument(ctx, state, parsed);
      const start: number | null = current.content.findDiffStart(next.content);
      const end: { a: number; b: number } | null = current.content.findDiffEnd(next.content);
      if (start === null || end === null) {
        return state.tr;
      }
      // A repeated run (one "a" of "aa" removed) lets the end found from the back pass the start;
      // both ends move up by the overlap so the ranges stay well formed.
      const overlap: number = Math.max(0, start - Math.min(end.a, end.b));
      const transaction: Transaction = state.tr.replace(
        start,
        end.a + overlap,
        next.slice(start, end.b + overlap),
      );
      if (transaction.doc.eq(next)) {
        return transaction;
      }
    } catch (error: unknown) {
      this.log.warn('MarkdownEditor', 'Could not load the change where it differs', error);
    }
    // The slice fits back the way it came out in practice; should it ever not, the whole document is
    // replaced instead, which loses the caret but never shows the wrong text.
    return state.tr.replaceWith(0, current.content.size, parsed.content);
  }

  /**
   * Gives a freshly parsed document what the editor's plugins give its own straight after a change —
   * heading ids, and an empty paragraph after a closing list, table, fence or quote — so comparing
   * the two finds only the text that really differs, not every heading and the end of the document.
   * @param ctx The editor's context, holding the plugins' settings.
   * @param state The editor's state.
   * @param parsed The document as parsed.
   * @returns Returns the document as the editor would hold it.
   */
  private settledDocument(ctx: Ctx, state: EditorState, parsed: ProseMirrorNode): ProseMirrorNode {
    const transform: Transform = new Transform(parsed);
    const headingId: (node: ProseMirrorNode) => string = ctx.get(headingIdGenerator.key);
    // Numbered as the heading-id plugin numbers them: the second "Usage" is "usage-#2".
    const seen: Map<string, number> = new Map<string, number>();
    parsed.descendants((node: ProseMirrorNode, position: number): void => {
      if (node.type.name !== 'heading' || node.textContent.trim().length === 0) {
        return;
      }
      const base: string = headingId(node);
      const count: number = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      const id: string = count === 1 ? base : `${base}-#${count}`;
      if (node.attrs['id'] !== id) {
        transform.setNodeMarkup(position, undefined, { ...node.attrs, id });
      }
    });
    const trailing: TrailingConfigOptions = ctx.get(trailingConfig.key);
    if (trailing.shouldAppend(transform.doc.lastChild, state)) {
      transform.insert(transform.doc.content.size, trailing.getNode(state));
    }
    return transform.doc;
  }

  /**
   * Creates the Crepe editor, registers the application's plugins, and wires its listeners. Runs
   * outside the Angular zone so the editor's own DOM churn does not trigger change detection.
   * @returns Returns a promise that resolves once the editor has been created.
   */
  private async createEditor(): Promise<void> {
    // The editor this replaces took a moment to go, and the pane may have gone in that moment.
    if (this.paneDestroyed) {
      return;
    }
    const container: HTMLDivElement = this.editorContainer().nativeElement;
    const imageSizing: ImageSizing = this.milkdown.imageSizing();
    this.builtSignature = untracked(this.milkdown.buildSignature);
    setMermaidAppearance(untracked(this.milkdown.mermaidAppearance));
    const builtFrom: string = this.content();
    const initial: string = this.rebuildContent ?? builtFrom;
    this.rebuildContent = null;

    await this.zone.runOutsideAngular(async (): Promise<void> => {
      const crepe: Crepe = createStudioCrepe({
        root: container,
        defaultValue: initial,
        resizableImages: imageSizing === 'sizable',
        behaviour: untracked(this.milkdown.behaviour),
        openLink: (href: string): void => void this.shell.openExternal(href),
        storeImage: (file: File): Promise<string> => this.storeImage(file),
        imageFailed: (file: File, cause: unknown): void =>
          this.log.warn('MarkdownEditor', `Could not place pasted image ${file.name}`, cause),
        // An editor still building when the pane goes reports its first state after the pane has
        // gone; nobody is listening by then (#1609).
        stateChanged: (state: EditorState): void => {
          if (!this.paneDestroyed) {
            this.zone.run((): void => this.stateChange.emit(state));
          }
        },
        reorderDeclined: (reason: string, failure?: string): void =>
          this.log.debug(
            'MarkdownEditor',
            `Block drag left to the drop line: ${reason}`,
            ...(failure === undefined ? [] : [failure]),
          ),
        monaco: this.monaco,
        highlighter: this.highlighter,
        assist: {
          attach: (editor: MonacoApi.editor.ICodeEditor): (() => void) =>
            this.autocomplete.attach(editor, this.injector),
          showing: (editor: MonacoApi.editor.ICodeEditor): boolean =>
            this.autocomplete.showing(editor),
        },
      });

      crepe.on((api: ListenerManager): void => {
        api.markdownUpdated((_ctx: Ctx, markdown: string): void => {
          this.report(markdown);
        });
      });

      this.crepe = crepe;
      await crepe.create();
      // Torn down while it built: teardown has been and gone, so nothing past here would be undone.
      if (this.paneDestroyed) {
        return;
      }
      this.isCreatingEditor = false;
      this.postCreateMarkdown = crepe.getMarkdown();

      // Capture the editor view so the host can derive the outline from the document model and map
      // screen coordinates to document positions for its scroll-spy.
      crepe.editor.action((ctx: Ctx): void => {
        this.editorView = ctx.get(editorViewCtx);
      });

      // Content that changed while the editor built is not applied by ngOnChanges, which waits for a
      // ready editor; left alone, the editor would show the older text and the next keystroke would
      // write it back over the newer.
      if (this.content() !== builtFrom) {
        this.loadContent(this.content(), false);
      }

      if (this.readOnly()) {
        crepe.setReadonly(true);
      }

      this.applyEditorStyles();

      // Rewrite local image sources to the media scheme so they load through the main process; remote,
      // data and blob sources are left untouched.
      this.disposeImageResolver = installImageResolver(container, (): string =>
        this.baseDirectory(),
      );

      container.addEventListener('click', this.boundHtmlImageClickHandler);
      container.addEventListener('click', this.boundMermaidClickHandler);
      container.addEventListener('keydown', this.boundKeydownHandler);
      container.addEventListener('keydown', this.boundSelectAllHandler, { capture: true });
      this.editorWrapper().nativeElement.addEventListener(
        'mousedown',
        this.boundBackdropMousedownHandler,
      );

      this.zone.run((): void => {
        this.isEditorReady.set(true);
        this.log.info('MarkdownEditor', 'Created Crepe editor');
        this.ready.emit();
      });
    });
  }

  /**
   * Builds the editor again for a settings change, in place: the document and the scroll position
   * stay, the undo history does not.
   * @returns Returns a promise that resolves once the new editor is ready.
   */
  private async rebuildEditor(): Promise<void> {
    // Saved before the text the new editor starts from is taken, so a block edit is part of it.
    this.saveOpenBlockEditors();
    // Unedited, the file's own text is parsed again, so that a conversion turned off really is off.
    this.rebuildContent = this.postCreateMarkdown === null ? this.getMarkdown() : null;
    const scrollTop: number = this.scrollContainer?.scrollTop ?? 0;
    await this.destroyEditor();
    await this.createEditor();
    if (this.scrollContainer !== null) {
      this.scrollContainer.scrollTop = scrollTop;
    }
  }

  /**
   * Stores a pasted or dropped image as Pasted Image Storage says. A document with no folder yet, or a
   * file that can't be written, embeds it rather than losing it.
   * @param file The image.
   * @returns Returns a promise resolving to the image's source.
   */
  private async storeImage(file: File): Promise<string> {
    const storage: MarkdownPastedImageStorage = this.settings.get(
      'markdownEditor.pastedImageStorage',
    );
    const directory: string = this.baseDirectory();
    if (storage === 'embed' || directory.length === 0) {
      return fileToDataUrl(file);
    }
    const path: string = pastedImagePath(
      directory,
      storage,
      this.settings.get('markdownEditor.pastedImageFolder'),
      pastedImageFileName(file, Date.now()),
    );
    let failure: unknown;
    try {
      const written: FileWriteResult = await this.fileSystem.writeBytes(
        path,
        new Uint8Array(await file.arrayBuffer()),
      );
      if (written.success) {
        return styleImagePath(
          path,
          directory,
          this.settings.get('markdownEditor.insertedImagePaths'),
        );
      }
      failure = written.error;
    } catch (error: unknown) {
      // A bridge that fails outright is as much "can't be written" as a refused write.
      failure = error;
    }
    this.log.warn('MarkdownEditor', 'Could not save pasted image, embedding it', failure);
    return fileToDataUrl(file);
  }

  /**
   * Destroys the Crepe editor, removing listeners and the image resolver.
   * @returns Returns a promise that resolves once the editor has been destroyed.
   */
  private async destroyEditor(): Promise<void> {
    this.disposeImageResolver?.();
    this.disposeImageResolver = null;

    const container: HTMLDivElement | undefined = this.editorContainer()?.nativeElement;
    if (container !== undefined) {
      container.removeEventListener('click', this.boundHtmlImageClickHandler);
      container.removeEventListener('click', this.boundMermaidClickHandler);
      container.removeEventListener('keydown', this.boundKeydownHandler);
      container.removeEventListener('keydown', this.boundSelectAllHandler, { capture: true });
    }

    const wrapper: HTMLDivElement | undefined = this.editorWrapper()?.nativeElement;
    wrapper?.removeEventListener('mousedown', this.boundBackdropMousedownHandler);

    // Closing a block editor drops its text, so text the user typed into one is saved first.
    this.saveOpenBlockEditors();
    this.closeHtmlImageEditor();
    this.closeMermaidEditor();

    if (this.crepe !== null) {
      // Before the wait, so nothing reaches an editor on its way out; content that changes meanwhile is
      // caught up by the next editor once it is built.
      this.isEditorReady.set(false);
      await this.crepe.destroy();
      this.crepe = null;
    }

    this.editorView = null;
    this.isCreatingEditor = true;
    this.postCreateMarkdown = null;
    this.lastReported = null;
  }

  /**
   * Applies the resolved markdown CSS custom properties to the `.milkdown` element so the editor
   * honours the configured fonts and base size.
   */
  private applyEditorStyles(): void {
    const milkdownElement: HTMLElement | null | undefined =
      this.editorContainer()?.nativeElement.querySelector<HTMLElement>('.milkdown');
    if (milkdownElement === null || milkdownElement === undefined) {
      return;
    }
    const properties: Record<string, string> = this.milkdown.getCssCustomProperties();
    for (const [name, value] of Object.entries(properties)) {
      milkdownElement.style.setProperty(name, value);
    }
    this.editorView?.dom.setAttribute(
      'spellcheck',
      String(this.settings.get('markdownEditor.checkSpelling')),
    );
  }

  /**
   * Handles keydown events within the editor, requesting a save on the {@link saveCommand}'s chord,
   * as the keybinding registry resolves it, and suppressing the browser's own save action.
   * @param event The keydown event.
   */
  private handleKeydown(event: KeyboardEvent): void {
    const command: string | undefined = this.saveCommand();
    if (command === undefined) {
      // A host that saves nothing from here (a form field, the composer's prompt editor) still keeps
      // ⌘S / Ctrl+S to itself, as the pane always did, so it never saves the document behind it.
      if (this.keybindings.chordFromEvent(event) === UNHOSTED_SAVE_CHORD) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (!this.keybindings.matches(event, command)) {
      return;
    }
    event.preventDefault();
    // Stop the handled chord here so it does not also reach the application keybinding router on
    // window (which would save a second time). The editor owns its save chord; the host saves via
    // saveRequested.
    event.stopPropagation();
    this.log.debug('MarkdownEditor', 'Save shortcut pressed');
    this.zone.run((): void => this.saveRequested.emit());
  }

  /**
   * Handles the Select All chords. Cmd/Ctrl+A selects the scope chosen in settings — the current
   * block or the whole document — and the Shift chord (Cmd/Ctrl+Shift+A) selects the other one. Runs
   * in the capture phase and stops the event so it pre-empts ProseMirror's own Mod-a binding (which
   * always selects the whole document).
   * @param event The keydown event.
   */
  private handleSelectAll(event: KeyboardEvent): void {
    const isSelectAllChord: boolean =
      (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a';
    const view: EditorView | null = this.editorView;
    if (!isSelectAllChord || view === null) {
      return;
    }
    if (!view.hasFocus()) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    // The setting picks what the plain chord selects; the Shift chord selects the other scope.
    const wholeDocument: boolean = selectAllTargetsDocument(
      this.settings.markdownEditor().selectAllScope,
      event.shiftKey,
    );
    const selection: Selection = view.state.selection;
    const next: Selection = wholeDocument
      ? new AllSelection(view.state.doc)
      : TextSelection.create(view.state.doc, selection.$from.start(), selection.$from.end());
    view.dispatch(view.state.tr.setSelection(next));
  }

  /**
   * Focuses the editor at the end of the document when the empty backdrop below the content is
   * clicked. Clicks within or above the content are left to ProseMirror.
   * @param event The mousedown event.
   */
  private handleBackdropMousedown(event: Event): void {
    const mouseEvent: MouseEvent = event as MouseEvent;
    const container: HTMLDivElement | undefined = this.editorContainer()?.nativeElement;
    const wrapper: HTMLDivElement | undefined = this.editorWrapper()?.nativeElement;
    if (container === undefined || this.crepe === null) {
      return;
    }

    const target: HTMLElement = mouseEvent.target as HTMLElement;
    const isBackdrop: boolean =
      target === wrapper || target === container || target.classList.contains('milkdown');
    if (!isBackdrop) {
      return;
    }

    const prosemirror: HTMLElement | null = container.querySelector<HTMLElement>('.ProseMirror');
    if (prosemirror === null || mouseEvent.clientY <= prosemirror.getBoundingClientRect().bottom) {
      return;
    }

    mouseEvent.preventDefault();
    this.focusAtEnd();
  }

  /**
   * Handles clicks on rendered HTML image blocks, switching the block into a raw-HTML editor.
   * @param event The click event.
   */
  private handleHtmlImageClick(event: Event): void {
    const target: HTMLElement = event.target as HTMLElement;
    const block: HTMLElement | null = target.closest<HTMLElement>('.html-image-block.rendered');
    if (block === null || this.currentHtmlImageBlock === block) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.closeHtmlImageEditor();

    const rawHtml: string = block.getAttribute('data-value') ?? '';
    this.currentHtmlImageBlock = block;

    const content: HTMLElement | null = block.querySelector<HTMLElement>('.html-image-content');
    if (content !== null) {
      content.style.display = 'none';
    }

    const textarea: HTMLTextAreaElement = this.createBlockEditor(
      'html-image-editor',
      rawHtml,
      HTML_IMAGE_EDITOR_MIN_ROWS,
      block,
      (): void => this.saveHtmlImageEdit(),
      (): void => this.closeHtmlImageEditor(),
    );
    this.htmlImageEditor = textarea;
  }

  /**
   * Saves the edited HTML image markup, re-rendering the block and syncing the document.
   */
  private saveHtmlImageEdit(): void {
    const block: HTMLElement | null = this.currentHtmlImageBlock;
    const editor: HTMLTextAreaElement | null = this.htmlImageEditor;
    if (block === null || editor === null) {
      this.closeHtmlImageEditor();
      return;
    }

    const value: string = editor.value;
    this.closeHtmlImageEditor();
    if (this.commitBlockValue(block, value)) {
      return;
    }
    block.setAttribute('data-value', value);
    const content: HTMLElement | null = block.querySelector<HTMLElement>('.html-image-content');
    if (content !== null) {
      // Cleaned exactly as on open: the document keeps what was typed, the window renders only what
      // is safe to render.
      content.innerHTML = sanitizeHtmlBlock(value);
    }
    this.emitCurrentMarkdown();
  }

  /**
   * Closes the HTML image editor, restoring the rendered block.
   */
  private closeHtmlImageEditor(): void {
    this.closeBlockEditor(this.currentHtmlImageBlock, this.htmlImageEditor, '.html-image-content');
    this.htmlImageEditor = null;
    this.currentHtmlImageBlock = null;
  }

  /**
   * Handles clicks on rendered mermaid diagram blocks, switching the block into a raw-code editor.
   * @param event The click event.
   */
  private handleMermaidClick(event: Event): void {
    const target: HTMLElement = event.target as HTMLElement;
    const block: HTMLElement | null = target.closest<HTMLElement>('.mermaid-block.rendered');
    if (block === null || this.currentMermaidBlock === block) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.closeMermaidEditor();

    const rawCode: string = block.getAttribute('data-value') ?? '';
    this.currentMermaidBlock = block;

    const content: HTMLElement | null = block.querySelector<HTMLElement>('.mermaid-content');
    if (content !== null) {
      content.style.display = 'none';
    }

    const textarea: HTMLTextAreaElement = this.createBlockEditor(
      'mermaid-editor',
      rawCode,
      MERMAID_EDITOR_MIN_ROWS,
      block,
      (): void => this.saveMermaidEdit(),
      (): void => this.closeMermaidEditor(),
    );
    this.mermaidEditor = textarea;
  }

  /**
   * Saves the edited mermaid code, re-rendering the diagram and syncing the document.
   */
  private saveMermaidEdit(): void {
    const block: HTMLElement | null = this.currentMermaidBlock;
    const editor: HTMLTextAreaElement | null = this.mermaidEditor;
    if (block === null || editor === null) {
      this.closeMermaidEditor();
      return;
    }

    const value: string = editor.value;
    this.closeMermaidEditor();
    if (this.commitBlockValue(block, value)) {
      return;
    }
    block.setAttribute('data-value', value);
    const content: HTMLElement | null = block.querySelector<HTMLElement>('.mermaid-content');
    if (content !== null) {
      const diagramId: string = `mermaid-edit-${++this.mermaidIdCounter}`;
      content.innerHTML = '<div class="mermaid-loading">Rendering...</div>';
      void renderMermaidDiagram(value, diagramId).then((svg: string): void => {
        content.innerHTML = svg;
      });
    }
    this.emitCurrentMarkdown();
  }

  /**
   * Writes a block editor's text into its node in the document, so the edit is in the document at once
   * rather than when the editor next reads its own markup back; the node then draws itself afresh.
   * @param block The block's element.
   * @param value The block's new text.
   * @returns Returns true when the block's node was found, and so holds the text.
   */
  private commitBlockValue(block: HTMLElement, value: string): boolean {
    const view: EditorView | null = this.editorView;
    const position: number | null = view === null ? null : this.blockPosition(view, block);
    if (view === null || position === null) {
      return false;
    }
    const node: ProseMirrorNode | null = view.state.doc.nodeAt(position);
    if (node !== null && node.attrs['value'] !== value) {
      view.dispatch(view.state.tr.setNodeMarkup(position, undefined, { ...node.attrs, value }));
    }
    this.emitCurrentMarkdown();
    return true;
  }

  /**
   * Finds where a block's node sits in the document.
   * @param view The editor view.
   * @param block The block's element.
   * @returns Returns the node's position, or null when no node draws that element.
   */
  private blockPosition(view: EditorView, block: HTMLElement): number | null {
    let found: number | null = null;
    view.state.doc.descendants((node: ProseMirrorNode, position: number): boolean => {
      if (found === null && node.isAtom && view.nodeDOM(position) === block) {
        found = position;
      }
      return found === null;
    });
    return found;
  }

  /**
   * Serialises the document as it would be with the text in the open block editors, without writing
   * it in: writing it in draws the block afresh, which would close its editor under the user.
   * @returns Returns the markdown, or null when no open block editor holds new text.
   */
  private markdownWithOpenBlockEdits(): string | null {
    const crepe: Crepe | null = this.crepe;
    const view: EditorView | null = this.editorView;
    if (crepe === null || view === null) {
      return null;
    }
    const transaction: Transaction = view.state.tr;
    const open: [HTMLElement | null, HTMLTextAreaElement | null][] = [
      [this.currentMermaidBlock, this.mermaidEditor],
      [this.currentHtmlImageBlock, this.htmlImageEditor],
    ];
    for (const [block, editor] of open) {
      if (block === null || editor === null || !this.blockEditorChanged(block, editor)) {
        continue;
      }
      const position: number | null = this.blockPosition(view, block);
      const node: ProseMirrorNode | null =
        position === null ? null : transaction.doc.nodeAt(position);
      if (position !== null && node !== null) {
        transaction.setNodeMarkup(position, undefined, { ...node.attrs, value: editor.value });
      }
    }
    if (!transaction.docChanged) {
      return null;
    }
    return crepe.editor.action((ctx: Ctx): string => ctx.get(serializerCtx)(transaction.doc));
  }

  /**
   * Saves the text in any open block editor, so an editor about to go does not take it with it.
   */
  private saveOpenBlockEditors(): void {
    if (this.blockEditorChanged(this.currentMermaidBlock, this.mermaidEditor)) {
      this.saveMermaidEdit();
    }
    if (this.blockEditorChanged(this.currentHtmlImageBlock, this.htmlImageEditor)) {
      this.saveHtmlImageEdit();
    }
  }

  /**
   * Gets whether an open block editor holds text its block does not have yet.
   * @param block The block being edited, or null.
   * @param editor The block's editor, or null.
   * @returns Returns true when the editor's text differs from the block's.
   */
  private blockEditorChanged(
    block: HTMLElement | null,
    editor: HTMLTextAreaElement | null,
  ): boolean {
    return block !== null && editor !== null && editor.value !== block.getAttribute('data-value');
  }

  /**
   * Gets whether a key pressed in a block's source box is one of Studio's shortcuts, which the box
   * lets through rather than keeping: the editor's save chord, which {@link handleKeydown} answers
   * (saving the box's text with the document, as {@link flushPendingEdit} reads it), and any chord the
   * window's key listener runs — the active view's accelerators and the menu's shortcuts.
   *
   * What the box needs is always its own, whatever is bound to it: typing (Option and AltGr type
   * characters too), moving the caret, Escape cancelling the edit, and the editing chords.
   * @param event The keydown event raised in the box.
   * @returns Returns true when the press should reach the editor and the window.
   */
  private isStudioShortcut(event: KeyboardEvent): boolean {
    const command: boolean = event.ctrlKey || event.metaKey;
    // AltGr arrives as Ctrl+Alt on Windows, and Option without ⌘ types a character on a Mac.
    const typesACharacter: boolean =
      event.getModifierState('AltGraph') || (!command && event.key.length === 1);
    const bare: boolean = !command && !event.altKey && !FUNCTION_KEY.test(event.key);
    if (typesACharacter || bare) {
      return false;
    }
    const chord: string | null = this.keybindings.chordFromEvent(event);
    if (chord === null || BOX_EDITING_CHORDS.has(chord)) {
      return false;
    }
    const save: string | undefined = this.saveCommand();
    const isSave: boolean =
      save === undefined ? chord === UNHOSTED_SAVE_CHORD : this.keybindings.matches(event, save);
    return isSave || this.keybindings.isBound(event) || this.menu.runsChord(event);
  }

  /**
   * Closes the mermaid editor, restoring the rendered diagram.
   */
  private closeMermaidEditor(): void {
    this.closeBlockEditor(this.currentMermaidBlock, this.mermaidEditor, '.mermaid-content');
    this.mermaidEditor = null;
    this.currentMermaidBlock = null;
  }

  /**
   * Creates a textarea editor inside an atom block, breaking it out of ProseMirror's contenteditable
   * control and wiring blur-to-save and Escape-to-cancel.
   * @param className The CSS class applied to the textarea.
   * @param value The initial value.
   * @param minRows The minimum number of visible rows.
   * @param block The block element the editor is mounted into.
   * @param onSave Invoked when the editor loses focus.
   * @param onCancel Invoked when Escape is pressed.
   * @returns Returns the created textarea.
   */
  private createBlockEditor(
    className: string,
    value: string,
    minRows: number,
    block: HTMLElement,
    onSave: () => void,
    onCancel: () => void,
  ): HTMLTextAreaElement {
    const textarea: HTMLTextAreaElement = document.createElement('textarea');
    textarea.className = className;
    textarea.value = value;
    textarea.rows = Math.max(minRows, value.split('\n').length + TEXTAREA_EXTRA_ROWS);

    block.setAttribute('contenteditable', 'false');
    block.appendChild(textarea);
    block.classList.remove('rendered');
    block.classList.add('editing');

    // The box keeps its keys from ProseMirror, which would otherwise act on them as well — except
    // Studio's own shortcuts, so Save and the rest still work while it is open (#1726). A shortcut let
    // through passes ProseMirror's keymap on its way out, as it does with the caret in the document:
    // one the user rebinds onto a chord ProseMirror handles (Mod+B) is answered there first.
    textarea.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (!this.isStudioShortcut(event)) {
        event.stopPropagation();
      }
    });
    const stopPropagation: (event: Event) => void = (event: Event): void => event.stopPropagation();
    for (const type of [
      'keypress',
      'keyup',
      'input',
      'paste',
      'cut',
      'copy',
      'mousedown',
      'mouseup',
      'click',
    ]) {
      textarea.addEventListener(type, stopPropagation);
    }

    // Not while it is being closed: removing a focused textarea blurs it, and a cancel, or a reload
    // taking the block away, would otherwise save the text it meant to drop.
    textarea.addEventListener('blur', (): void => {
      if (!this.closingBlockEditor) {
        onSave();
      }
    });
    textarea.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    });

    setTimeout((): void => {
      textarea.focus();
      textarea.select();
    }, NEXT_TICK_DELAY);

    return textarea;
  }

  /**
   * Removes a block editor textarea and restores the rendered content of its block.
   * @param block The block element being edited, or null.
   * @param editor The editor textarea, or null.
   * @param contentSelector The selector for the block's rendered-content element.
   */
  private closeBlockEditor(
    block: HTMLElement | null,
    editor: HTMLTextAreaElement | null,
    contentSelector: string,
  ): void {
    if (block === null || editor === null) {
      return;
    }
    this.closingBlockEditor = true;
    try {
      editor.remove();
    } finally {
      this.closingBlockEditor = false;
    }
    const content: HTMLElement | null = block.querySelector<HTMLElement>(contentSelector);
    if (content !== null) {
      content.style.display = '';
    }
    block.removeAttribute('contenteditable');
    block.classList.remove('editing');
    block.classList.add('rendered');
  }

  /**
   * Normalises a serialisation's trailing blank lines to a single line ending, so two serialisations
   * can be compared for edits that markdown can actually represent. A CRLF file's are CRLF.
   * @param markdown The serialised markdown.
   * @returns Returns the markdown with trailing line endings collapsed.
   */
  private withoutTrailingBlank(markdown: string): string {
    return markdown.replace(/(?:\r?\n)+$/, '\n');
  }

  /**
   * Serialises the current document and reports it as an edit, if it is one.
   */
  private emitCurrentMarkdown(): void {
    if (this.crepe === null) {
      return;
    }
    this.report(this.crepe.getMarkdown());
  }
}
