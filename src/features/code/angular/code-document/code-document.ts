import { RetainedModelSlot } from '@shared/angular/services/documents/retained-model';
import { Alert } from '@shared/angular/components/alert/alert';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  InputSignal,
  OnDestroy,
  OnInit,
  output,
  OutputEmitterRef,
  Signal,
  signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { DockTabContext } from '@shared/angular/services/dock-layout/dock-tab-context';
import { Tabs } from '@shared/angular/services/tabs/tabs';
import type * as MonacoApi from 'monaco-editor';
import { Log } from '@shared/angular/services/log/log';
import { MergeToolOpener } from '@shared/angular/services/merge-tool/merge-tool-opener';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { Printing } from '@shared/angular/services/printing/printing';
import { CodePrintToken, renderCodePrint } from './code-print';
import { resolveDefaultEol } from '@shared/angular/services/documents/document-defaults';
import { Settings, TextEditorSettings } from '@shared/angular/services/settings/settings';
import { changedLineRanges } from '@features/code/angular/change-margin/changed-line-ranges';
import {
  TextEditor,
  TextEditorCursor,
  TextEditorEol,
} from '@shared/angular/components/text-editor/text-editor';
import {
  CodeDocument,
  CodeViewToggles,
  Documents,
} from '@shared/angular/services/documents/documents';
import {
  Breakpoint,
  BreakpointMove,
  Breakpoints,
} from '@shared/angular/services/debug/breakpoints';
import { DebugLocation, Debugger } from '@shared/angular/services/debug/debugger';
import { TextField } from '@shared/angular/components/forms/text-field/text-field';
import { Toggle } from '@shared/angular/components/forms/toggle/toggle';
import { Button } from '@shared/angular/components/forms/button/button';
import { ButtonRow } from '@shared/angular/components/forms/button-row/button-row';
import { BreakpointGutter } from '@features/code/angular/breakpoints/breakpoint-gutter';
import { BreakpointGutterController } from '@features/code/angular/breakpoints/breakpoint-gutter-controller';
import {
  ConflictLens,
  ConflictLensLabels,
} from '@shared/angular/components/conflict-lens/conflict-lens';
import {
  CONFLICT_CONTEXT,
  ConflictContext,
} from '@shared/angular/services/repository/conflict-context';
import {
  ConflictSides,
  keepSideLabel,
} from '@shared/angular/services/repository/conflict-resolution';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';

/**
 * Display name given to a new, unsaved code document (matching the markdown editor).
 */
const NEW_DOCUMENT_NAME: string = 'New Document';

/**
 * Editor options applied to the code editor: the glyph margin is enabled so the breakpoint gutter has a
 * lane to draw in (the shared text-editor leaves it off by default; only the code editor uses it). The
 * glyph-margin lane's width is fixed to the line height by Monaco and cannot be trimmed, so the left
 * gutter is tightened by the two lanes that can be: the line-number lane, whose default reserves room
 * for five digits (right-aligned, leaving a wide gap between the breakpoint dot and one- or two-digit
 * numbers) is floored at three digits (Monaco still grows it for larger files).
 *
 * The line-decorations lane (right of the line numbers) is shared by two things Monaco stacks as
 * overlapping, lane-filling elements: the change-margin bar (a `linesDecorationsClassName` decoration)
 * and the fold chevron (a `firstLineDecorationClassName`). Left at its narrow default they overlapped —
 * the chevron sat on top of the bar. The lane is widened to hold both side by side, and CSS pins the
 * bar to the left edge (against the line numbers) and the chevron to the right edge (against the code);
 * see `_change-margin.scss` and `_folding.scss`.
 */
const CODE_EDITOR_OPTIONS: MonacoApi.editor.IEditorOptions = {
  glyphMargin: true,
  lineNumbersMinChars: 3,
  // Room for the change-margin bar (a 16px gap, a 4px bar, a 16px gap = 36px) plus the fold control box
  // to its right; see `_change-margin.scss` and `_folding.scss`.
  lineDecorationsWidth: 50,
};

/**
 * Represents the document-bound code editor: the shared {@link TextEditor} pane wired to its backing
 * document in the {@link Documents} service. This is the inner composition shared by the two code
 * leaves — the full code tab view and the lean document-well panel — owning exactly the concerns both
 * need: resolving the backing document, seeding the editor's content and language from it, recording
 * edits back to it, and tracking the active document over its lifecycle. It owns none of the
 * surrounding chrome (ribbon, docked panels, change-margin gutter, language-server sync, status), which
 * each leaf adds around it by reading the exposed document and driving the pane through its imperative
 * API.
 */
@Component({
  selector: 'app-code-document',
  imports: [Alert, Button, ButtonRow, TextEditor, TextField, Toggle],
  templateUrl: './code-document.html',
  styleUrl: './code-document.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CodeDocumentEditor implements OnInit, OnDestroy {
  /**
   * Holds the documents service owning the backing document's content, file association and dirty
   * state.
   */
  private readonly documents: Documents = inject(Documents);

  /**
   * Holds the settings, read for the line ending a new document starts with.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the structured logger for the code document editor's lifecycle and breakpoint actions.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the breakpoint store the gutter draws from and clicks are recorded to. Breakpoints are keyed
   * by the document's absolute file path, so an unsaved document (no path) draws no gutter.
   */
  private readonly breakpoints: Breakpoints = inject(Breakpoints);

  /**
   * Holds the registry that attaches a breakpoint-gutter controller to this editor's Monaco instance.
   */
  private readonly breakpointGutter: BreakpointGutter = inject(BreakpointGutter);

  /**
   * Holds the app-level debugger seam, read for the current-execution-line marker so the editor
   * highlights the line the active workspace's debuggee is paused on.
   */
  private readonly debugger: Debugger = inject(Debugger);

  /**
   * Holds the repository's view of a merge or rebase stopped on conflicts, which names the sides and
   * marks the file resolved (#1321), or null outside a view that holds a repository.
   */
  private readonly conflictContext: ConflictContext | null = inject(CONFLICT_CONTEXT, {
    optional: true,
  });

  /**
   * Holds the merge tool opener, behind each conflict's Compare (#1321). Offered only beside a
   * repository's conflict context: a standalone code tab has no well to open a merge tool in.
   */
  private readonly mergeToolOpener: MergeToolOpener | null =
    this.conflictContext === null ? null : inject(MergeToolOpener);

  /**
   * Holds the keyboard catalogue, read for Next Conflict and Previous Conflict's chords.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the lens drawing the file's merge conflicts once the editor is ready, or null before then.
   */
  private readonly conflictLens: WritableSignal<ConflictLens | null> = signal<ConflictLens | null>(
    null,
  );

  /**
   * Holds how many merge conflicts the file holds.
   */
  private readonly conflictCountSignal: WritableSignal<number> = signal<number>(0);

  /**
   * Gets how many merge conflicts the file holds, so the owning leaf can offer Next Conflict and
   * Previous Conflict while there are any.
   */
  public readonly conflictCount: Signal<number> = this.conflictCountSignal.asReadonly();

  /**
   * Holds the shared Monaco loader, whose tokenizer colours the print mirror.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the print service, which asks this document to fill its print mirror before each print.
   */
  private readonly printing: Printing = inject(Printing);

  /**
   * Holds the print-only mirror of the whole document, filled just before a print and emptied after.
   */
  private readonly printMirror: Signal<ElementRef<HTMLPreElement> | undefined> =
    viewChild<ElementRef<HTMLPreElement>>('printMirror');

  /**
   * Holds the decorations collection drawing the current-execution-line marker, or null before the
   * editor is ready.
   */
  private readonly stoppedDecorations: WritableSignal<MonacoApi.editor.IEditorDecorationsCollection | null> =
    signal<MonacoApi.editor.IEditorDecorationsCollection | null>(null);

  /**
   * Holds the breakpoint-gutter controller once the pane's editor is ready, or null before then (and
   * when Monaco is unavailable). A signal so the render effect re-runs once the gutter is attached.
   */
  private readonly breakpointController: WritableSignal<BreakpointGutterController | null> =
    signal<BreakpointGutterController | null>(null);

  /**
   * Holds the shared text-editor pane this component drives, or undefined before the view initialises.
   */
  private readonly editor: Signal<TextEditor | undefined> = viewChild<TextEditor>(TextEditor);

  /**
   * Gets the editor options bound to the pane: the glyph margin for the breakpoint gutter, and any
   * view toggle this tab set for itself from the ribbon or tool strip. The pane merges these last, so
   * a toggle the tab set wins over the setting; an unset one leaves the setting in force.
   */
  protected readonly editorOptions: Signal<MonacoApi.editor.IEditorOptions> = computed(
    (): MonacoApi.editor.IEditorOptions => {
      const view: CodeViewToggles = this.backingDocument()?.view() ?? {};
      return {
        ...CODE_EDITOR_OPTIONS,
        ...(view.wordWrap === undefined ? {} : { wordWrap: view.wordWrap ? 'on' : 'off' }),
        ...(view.minimap === undefined ? {} : { minimap: { enabled: view.minimap } }),
        ...(view.lineNumbers === undefined ? {} : { lineNumbers: view.lineNumbers ? 'on' : 'off' }),
      };
    },
  );

  /**
   * Gets the line ending the editor starts a new, never-saved document with (Default End of Line), or
   * null for a file that exists, which keeps its own.
   */
  protected readonly newDocumentEol: Signal<TextEditorEol | null> = computed(
    (): TextEditorEol | null =>
      this.backingDocument()?.filePath() === null
        ? resolveDefaultEol(this.settings.value('textEditor.defaultEol')(), window.host?.platform)
        : null,
  );

  /**
   * Gets whether the document's file is gone from disk, which the pane says above the editor.
   */
  protected readonly deleted: Signal<boolean> = computed(
    (): boolean => this.backingDocument()?.deleted() === true,
  );

  /**
   * Gets whether the document's file changed on disk past Large File Size Limit, so the pane cannot
   * follow it, which the pane says above the editor.
   */
  protected readonly outgrown: Signal<boolean> = computed(
    (): boolean => this.backingDocument()?.outgrown() === true,
  );

  /**
   * Holds the backing document, or null before initialisation.
   */
  private readonly backingDocument: WritableSignal<CodeDocument | null> =
    signal<CodeDocument | null>(null);

  /**
   * Holds the 1-based line whose breakpoint is being edited in the condition/logpoint overlay, or null
   * when the overlay is closed.
   */
  protected readonly editingLine: WritableSignal<number | null> = signal<number | null>(null);

  /**
   * Holds the draft condition expression shown in the breakpoint editor overlay.
   */
  protected readonly editCondition: WritableSignal<string> = signal<string>('');

  /**
   * Holds the draft log message shown in the breakpoint editor overlay.
   */
  protected readonly editLogMessage: WritableSignal<string> = signal<string>('');

  /**
   * Holds the draft enabled flag shown in the breakpoint editor overlay.
   */
  protected readonly editEnabled: WritableSignal<boolean> = signal<boolean>(true);

  /**
   * Gets the identifier of the backing document, used to resolve the document and target edits at it.
   * For a standalone code tab this is the tab id; in a workspace's document well it is the well
   * document id.
   */
  public readonly documentId: InputSignal<string> = input.required<string>();

  /**
   * Gets whether the backing document is released when this component is destroyed. True for standalone
   * code tabs, whose destruction means the tab was closed. False inside the document well, where the
   * workspace owns the document's lifecycle and a destroy is a re-parent, not a close.
   */
  public readonly removeOnDestroy: InputSignal<boolean> = input<boolean>(true);

  /**
   * Gets a value indicating whether the owning leaf belongs to the active tab or well slot. Inactive
   * editors stay mounted so their state is preserved.
   */
  public readonly isActive: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds whether the tab hosting this is the one the user is working in; with no dock around it,
   * there is no tab to ask, and it behaves as it always has.
   */
  private readonly currentTab: Signal<boolean> = ((): Signal<boolean> => {
    const context: DockTabContext | null = inject(DockTabContext, { optional: true });
    const current: Signal<boolean> = inject(Tabs).isCurrent((): string | undefined =>
      context?.tabId(),
    );
    return computed((): boolean => context === null || current());
  })();

  /**
   * Gets whether this is showing in the tab the user is working in — the active tab of the window in
   * front — which is when it may claim what the app has one of: the ribbon's commands, the shortcuts,
   * the active document (#1587). Showing alone ({@link isActive}) is enough for what only draws.
   */
  protected readonly isCurrent: Signal<boolean> = computed(
    (): boolean => this.isActive() && this.currentTab(),
  );

  /**
   * Emits once the pane's Monaco editor instance has been created, so the owning leaf can wire its
   * editor-dependent state.
   */
  public readonly ready: OutputEmitterRef<void> = output<void>();

  /**
   * Emits the editor's text whenever the user edits the content, after it has been recorded to the
   * backing document.
   */
  public readonly contentChange: OutputEmitterRef<string> = output<string>();

  /**
   * Emits the editor's caret position whenever it moves, so the owning leaf can reflect it.
   */
  public readonly cursorChange: OutputEmitterRef<TextEditorCursor> = output<TextEditorCursor>();

  /**
   * Emits the model's end-of-line sequence whenever it changes, so the owning leaf can reflect it.
   */
  public readonly eolChange: OutputEmitterRef<TextEditorEol> = output<TextEditorEol>();

  /**
   * Emits the label of the indentation in force whenever it changes.
   */
  public readonly indentationChange: OutputEmitterRef<string> = output<string>();

  /**
   * Emits whether the editor holds a selection whenever that changes, so the owning leaf can report
   * it against the tab it registered.
   */
  public readonly selectionChange: OutputEmitterRef<boolean> = output<boolean>();

  /**
   * Holds the document id captured at initialisation, so teardown releases exactly the document that
   * was resolved without re-reading the required {@link documentId} input during destruction.
   */
  private registeredDocumentId: string | null = null;

  /**
   * Holds the function that stops readying the document for saves, or null before initialisation.
   */
  private removeSavePreparer: (() => void) | null = null;

  /**
   * Initialises the component, wiring the effect that focuses the documents service on this document
   * while the owning leaf is active.
   */
  public constructor() {
    effect((): void => {
      if (this.isCurrent()) {
        this.documents.setActiveDocument(this.documentId());
      }
    });
    inject(DestroyRef).onDestroy(
      this.printing.registerPreparer((): (() => void) | void => this.preparePrint()),
    );
    // Redraw the breakpoint gutter whenever the controller attaches, the document's path changes, or the
    // store changes. An unsaved document (no path) draws nothing.
    effect((): void => {
      const controller: BreakpointGutterController | null = this.breakpointController();
      const document: CodeDocument | null = this.backingDocument();
      if (controller === null || document === null) {
        return;
      }
      const path: string | null = document.filePath();
      controller.render(path === null ? [] : this.breakpoints.forPath(path));
    });
    // Once the document matches its file again (saved, or reloaded), a running session is given the
    // breakpoints where their text now is.
    effect((): void => {
      const document: CodeDocument | null = this.backingDocument();
      const path: string | null = document?.filePath() ?? null;
      if (path !== null && document?.dirty() === false) {
        untracked((): void => this.breakpoints.settle(path));
      }
    });
    // Redraw the conflict rows when what they say changes: the sides' names, which way round the
    // markers were written, or whether the file is still conflicted (the Mark Resolved offer).
    effect((): void => {
      const lens: ConflictLens | null = this.conflictLens();
      if (lens === null) {
        return;
      }
      this.conflictLabels();
      this.isRepositoryConflicted();
      untracked((): void => lens.refresh());
    });
    // Mark the current-execution line when the active workspace's debuggee is paused in this document.
    effect((): void => {
      const location: DebugLocation | null = this.debugger.stoppedLocation();
      const path: string | null = this.backingDocument()?.filePath() ?? null;
      // A signal, because a step into a new file stops before that file's editor is ready.
      const collection: MonacoApi.editor.IEditorDecorationsCollection | null =
        this.stoppedDecorations();
      if (collection === null) {
        return;
      }
      if (location !== null && path !== null && location.path === path) {
        collection.set([
          {
            range: {
              startLineNumber: location.line,
              startColumn: 1,
              endLineNumber: location.line,
              endColumn: 1,
            },
            options: {
              isWholeLine: true,
              className: 'debug-current-line',
              glyphMarginClassName: 'debug-current-line-glyph',
            },
          },
        ]);
      } else {
        collection.clear();
      }
    });
  }

  /**
   * Resolves the backing document for the owning leaf, seeding a new code document with its display
   * name. An existing document (a file opened into the well) keeps its own name and content.
   */
  public ngOnInit(): void {
    this.registeredDocumentId = this.documentId();
    this.log.debug('code.document', 'Resolving backing document', this.documentId());
    this.backingDocument.set(this.documents.ensure(this.documentId(), NEW_DOCUMENT_NAME));
    this.removeSavePreparer = this.documents.registerSavePreparer(
      this.documentId(),
      (settings: TextEditorSettings, savedContent: string): Promise<void> =>
        this.prepareSave(settings, savedContent),
    );
  }

  /**
   * Clears the active-document focus and releases the backing document when this component owns its
   * lifecycle (a standalone tab). The pane disposes the Monaco editor itself. No-ops when the component
   * was never initialised (it has no resolved document to release).
   */
  public ngOnDestroy(): void {
    const id: string | null = this.registeredDocumentId;
    if (id === null) {
      return;
    }
    this.removeSavePreparer?.();
    this.removeSavePreparer = null;
    if (this.documents.activeDocumentId() === id) {
      this.documents.setActiveDocument(null);
    }
    if (this.removeOnDestroy()) {
      this.documents.remove(id);
    }
    const controller: BreakpointGutterController | null = this.breakpointController();
    if (controller !== null) {
      this.breakpointGutter.detach(controller);
      this.breakpointController.set(null);
    }
    this.conflictLens()?.dispose();
    this.conflictLens.set(null);
  }

  /**
   * Moves the caret to the next or previous merge conflict in the file, wrapping round (#1321).
   * @param direction Which way to go.
   * @returns Returns true when there was a conflict to move to.
   */
  public goToConflict(direction: 'next' | 'previous'): boolean {
    return this.conflictLens()?.goTo(direction) ?? false;
  }

  /**
   * Gets the labels of the conflict rows' commands: the sides by name where the repository knows them,
   * "Keep Yours" and "Keep Theirs" outside one.
   * @returns Returns the labels.
   */
  private conflictLabels(): ConflictLensLabels {
    const sides: ConflictSides = this.conflictContext?.conflictSides() ?? {
      yours: null,
      theirs: null,
    };
    return {
      yours: keepSideLabel('yours', sides),
      theirs: keepSideLabel('theirs', sides),
      swapped: this.conflictContext?.conflictMarkersSwapped() ?? false,
    };
  }

  /**
   * Gets whether the repository holds this file conflicted, so once its last conflict is settled it
   * can be marked resolved from the editor.
   * @returns Returns true when the file is conflicted in its repository.
   */
  private isRepositoryConflicted(): boolean {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    return path !== null && (this.conflictContext?.isConflicted(path) ?? false);
  }

  /**
   * Marks this file resolved in its repository, logging a refusal rather than dropping it.
   */
  private markFileResolved(): void {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    const context: ConflictContext | null = this.conflictContext;
    if (path === null || context === null) {
      return;
    }
    this.log.info('code.document', 'Mark resolved from the editor', path);
    void context.markResolved([path]).then((result: { success: boolean; error?: string }): void => {
      if (!result.success) {
        this.log.warn('code.document', 'Mark resolved was refused', path, result.error);
      }
    });
  }

  /**
   * Opens one of the file's conflicts side by side in the merge tool. A file never saved has no path to
   * open it by, so nothing happens.
   * @param index The conflict's position in the file, counting from 0.
   */
  private compareConflict(index: number): void {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    if (path === null || this.mergeToolOpener === null) {
      return;
    }
    this.log.info('code.document', 'Compare a conflict in the merge tool', path, index);
    void this.mergeToolOpener.open(path, index);
  }

  /**
   * Draws the file's merge conflicts and binds Next Conflict and Previous Conflict to their catalogued
   * chords. The chords are matched while the editor has focus rather than registered as a scope: an
   * editor in a workspace's document well cannot register under the workspace tab's scope without
   * displacing the workspace's own accelerators. They act only while the file has conflicts, so the
   * keys keep any other meaning everywhere else.
   * @param editor The ready editor.
   */
  private attachConflictLens(editor: MonacoApi.editor.IStandaloneCodeEditor): void {
    this.conflictLens.set(
      new ConflictLens(editor, {
        labels: (): ConflictLensLabels =>
          untracked((): ConflictLensLabels => this.conflictLabels()),
        canMarkResolved: (): boolean => untracked((): boolean => this.isRepositoryConflicted()),
        markResolved: (): void => this.markFileResolved(),
        countChanged: (count: number): void => this.conflictCountSignal.set(count),
        ...(this.mergeToolOpener === null
          ? {}
          : { compare: (index: number): void => this.compareConflict(index) }),
      }),
    );
    editor.onKeyDown((event: MonacoApi.IKeyboardEvent): void => {
      let direction: 'next' | 'previous' | null = null;
      if (this.keybindings.matches(event.browserEvent, 'code.nextConflict')) {
        direction = 'next';
      } else if (this.keybindings.matches(event.browserEvent, 'code.previousConflict')) {
        direction = 'previous';
      }
      if (direction !== null && this.goToConflict(direction)) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
  }

  /**
   * Does in the editor what the settings ask of a save. Sequenced, not fired together: organising
   * imports rewrites the very lines the formatter would otherwise lay out.
   * @param settings The code settings for the document's language.
   * @param savedContent The text last saved, which Changed Lines Only compares with.
   * @returns Returns a promise that resolves once the document is ready.
   */
  private async prepareSave(settings: TextEditorSettings, savedContent: string): Promise<void> {
    const pane: TextEditor | undefined = this.editor();
    if (pane === undefined) {
      return;
    }
    if (settings.organiseImportsOnSave) {
      await pane.organizeImportsForSave();
    }
    if (settings.formatOnSave === 'whole') {
      await pane.runActionForSave('editor.action.formatDocument');
    } else if (settings.formatOnSave === 'changed') {
      await pane.formatLinesForSave(changedLineRanges(savedContent, pane.getValue()));
    }
  }

  /**
   * Fills the print mirror with the whole document when this is the document being printed: coloured
   * by its syntax and numbered as the Printing settings choose. Monaco virtualises its rows, so the
   * editor itself would print only what is on screen.
   * @returns Returns the step that empties the mirror after the print, or nothing when this document
   * is not the one printed.
   */
  private preparePrint(): (() => void) | void {
    const target: HTMLPreElement | undefined = this.printMirror()?.nativeElement;
    const document: CodeDocument | null = this.backingDocument();
    if (!this.isCurrent() || target === undefined || document === null) {
      return;
    }
    const content: string = document.content();
    renderCodePrint(target, content, {
      tokens: this.settings.get('printing.syntaxColours')
        ? this.tokenize(content, document.language())
        : null,
      lineNumbers: this.settings.get('printing.lineNumbers'),
    });
    return (): void => target.replaceChildren();
  }

  /**
   * Tokenizes the document for the print palette with Monaco's grammar for its language.
   * @param content The document's text.
   * @param language The document's Monaco language id.
   * @returns Returns each line's tokens, or null when Monaco is not loaded or cannot tokenize.
   */
  private tokenize(content: string, language: string): CodePrintToken[][] | null {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined) {
      return null;
    }
    try {
      return monaco.editor.tokenize(content, language);
    } catch (error: unknown) {
      this.log.warn('code.document', 'Could not colour the printed document', error);
      return null;
    }
  }

  /**
   * Gets the backing document, so the owning leaf can drive its editor-instance features (change
   * margin, language-server sync, editor registration, status) from the document's signals.
   * @returns Returns the document, or null before initialisation.
   */
  public document(): CodeDocument | null {
    return this.backingDocument();
  }

  /**
   * Gets the shared text-editor pane, so the owning leaf can drive it through its imperative API.
   * @returns Returns the pane, or undefined before the view initialises.
   */
  public getPane(): TextEditor | undefined {
    return this.editor();
  }

  /**
   * Gets the backing document, exposed for the template's content and language bindings.
   * @returns Returns the document, or null before initialisation.
   */
  protected doc(): CodeDocument | null {
    return this.backingDocument();
  }

  /**
   * Gets where the backing document keeps its editor model while it is open, so the editor made again
   * after a move (#1587) carries on with the same undo history.
   * @returns Returns the slot, or null before initialisation.
   */
  protected modelSlot(): RetainedModelSlot | null {
    const id: string | null = this.registeredDocumentId;
    return id === null ? null : this.documents.modelSlot(id);
  }

  /**
   * Attaches the breakpoint gutter to the now-ready Monaco editor and re-emits the pane's ready event to
   * the owning leaf.
   */
  protected onReady(): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null =
      this.editor()?.getEditor() ?? null;
    if (editor !== null) {
      this.breakpointController.set(
        this.breakpointGutter.attach(
          editor,
          (line: number): void => this.toggleBreakpoint(line),
          (line: number): void => this.openBreakpointEditor(line),
        ),
      );
      this.stoppedDecorations.set(editor.createDecorationsCollection([]));
      this.attachConflictLens(editor);
    }
    this.ready.emit();
  }

  /**
   * Toggles the breakpoint at a line, when the document has a file path. Closes the editor overlay so a
   * removal does not leave it open on a gone breakpoint.
   * @param line The 1-based line.
   */
  protected toggleBreakpoint(line: number): void {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    if (path === null) {
      return;
    }
    this.log.info('code.document', 'Toggle breakpoint', path, line);
    this.breakpoints.toggle(path, line);
    if (this.editingLine() === line) {
      this.closeBreakpointEdit();
    }
  }

  /**
   * Opens the condition/logpoint overlay for a line, seeding it with the breakpoint's current values and
   * creating a plain breakpoint first when the line has none. No-ops for an unsaved document.
   * @param line The 1-based line.
   */
  protected openBreakpointEditor(line: number): void {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    if (path === null) {
      return;
    }
    this.log.debug('code.document', 'Open breakpoint editor', path, line);
    let existing: Breakpoint | undefined = this.breakpoints
      .forPath(path)
      .find((breakpoint: Breakpoint): boolean => breakpoint.line === line);
    if (existing === undefined) {
      this.breakpoints.add(path, line);
      existing = this.breakpoints
        .forPath(path)
        .find((breakpoint: Breakpoint): boolean => breakpoint.line === line);
    }
    this.editCondition.set(existing?.condition ?? '');
    this.editLogMessage.set(existing?.logMessage ?? '');
    this.editEnabled.set(existing?.enabled ?? true);
    this.editingLine.set(line);
  }

  /**
   * Applies the overlay's draft condition, log message and enabled flag to the edited breakpoint, then
   * closes the overlay.
   */
  protected saveBreakpointEdit(): void {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    const line: number | null = this.editingLine();
    if (path !== null && line !== null) {
      this.log.info('code.document', 'Save breakpoint edit', path, line);
      this.breakpoints.update(path, line, {
        condition: this.editCondition(),
        logMessage: this.editLogMessage(),
        enabled: this.editEnabled(),
      });
    }
    this.closeBreakpointEdit();
  }

  /**
   * Removes the edited breakpoint and closes the overlay.
   */
  protected removeBreakpointEdit(): void {
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    const line: number | null = this.editingLine();
    if (path !== null && line !== null) {
      this.log.info('code.document', 'Remove breakpoint', path, line);
      this.breakpoints.remove(path, line);
    }
    this.closeBreakpointEdit();
  }

  /**
   * Closes the breakpoint editor overlay without changing anything.
   */
  protected closeBreakpointEdit(): void {
    this.editingLine.set(null);
  }

  /**
   * Records the user's edit to the backing document and re-emits it to the owning leaf.
   * @param text The editor's new text.
   */
  protected onContentChange(text: string): void {
    this.documents.setContent(this.documentId(), text);
    this.followBreakpoints();
    this.contentChange.emit(text);
  }

  /**
   * Keeps the breakpoints on their text after the pane's text was replaced from outside. A replacement
   * of only what differed carried the glyphs with their lines, so the breakpoints follow them; a
   * wholesale one put the view back by position, so the glyphs are drawn back where the breakpoints
   * are.
   * @param wholesale Whether the replacement was wholesale.
   */
  protected onContentReplace(wholesale: boolean): void {
    const controller: BreakpointGutterController | null = this.breakpointController();
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    if (controller === null || path === null) {
      return;
    }
    if (wholesale) {
      controller.render(this.breakpoints.forPath(path));
      return;
    }
    this.followBreakpoints();
  }

  /**
   * Moves the file's breakpoints to the lines their glyphs were carried to by an edit, so the store,
   * the debugger and a click on the glyph all agree with what the gutter shows.
   */
  private followBreakpoints(): void {
    const controller: BreakpointGutterController | null = this.breakpointController();
    const path: string | null = this.backingDocument()?.filePath() ?? null;
    if (controller === null || path === null) {
      return;
    }
    const moves: readonly BreakpointMove[] = controller.moves();
    if (moves.length > 0) {
      this.log.debug('code.document', 'Breakpoints follow their text', path, moves.length);
      this.breakpoints.move(path, moves, this.backingDocument()?.dirty() === true);
      // Drawn again at once rather than when the redraw effect next runs, so an edit straight after
      // reads its moves against where the breakpoints now are.
      controller.render(this.breakpoints.forPath(path));
    }
  }

  /**
   * Re-emits the pane's caret position to the owning leaf.
   * @param cursor The caret position.
   */
  protected onCursorChange(cursor: TextEditorCursor): void {
    this.cursorChange.emit(cursor);
  }

  /**
   * Re-emits the pane's end-of-line sequence to the owning leaf.
   * @param eol The end-of-line sequence.
   */
  protected onEolChange(eol: TextEditorEol): void {
    this.eolChange.emit(eol);
  }

  /**
   * Re-emits whether the pane holds a selection to the owning leaf.
   * @param selected Whether the editor holds a non-empty selection.
   */
  protected onSelectionChange(selected: boolean): void {
    this.selectionChange.emit(selected);
  }
}
