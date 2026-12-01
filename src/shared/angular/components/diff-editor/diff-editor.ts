import {
  afterNextRender,
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  InputSignal,
  OnDestroy,
  Signal,
  signal,
  untracked,
  viewChild,
  WritableSignal,
} from '@angular/core';
import type * as MonacoApi from 'monaco-editor';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { Settings, TextEditorSettings } from '@shared/angular/services/settings/settings';
import { Theme } from '@shared/angular/services/theme/theme';
import { Log } from '@shared/angular/services/log/log';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { FindRouter } from '@shared/angular/services/find-router/find-router';
import { GoToRouter } from '@shared/angular/services/go-to/go-to-router';
import { EditorContextMenu } from '@shared/angular/services/editor-context-menu/editor-context-menu';
import { EditorContextMenuHost } from '@shared/angular/components/editor-context-menu/editor-context-menu-host';
import { HoverCards } from '@shared/angular/services/hover/hover-cards';
import { ColourPickers } from '@shared/angular/services/colour-picker/colour-pickers';
import { Autocomplete } from '@shared/angular/services/autocomplete/autocomplete';
import {
  DiffChangeReader,
  DiffReaderView,
  readerViewOf,
} from './diff-change-reader/diff-change-reader';

/**
 * Summarises a computed comparison for whatever chrome reports it.
 */
export interface DiffSummary {
  /**
   * Gets the number of changed regions.
   */
  readonly changes: number;

  /**
   * Gets the number of lines added across those regions.
   */
  readonly linesAdded: number;

  /**
   * Gets the number of lines removed across those regions.
   */
  readonly linesRemoved: number;

  /**
   * Gets the one-based region the caret is in or has last passed, or undefined while it is above the
   * first.
   */
  readonly currentChange: number | undefined;
}

/**
 * Represents the shared diff-editor pane: a single Monaco {@link MonacoApi.editor.IStandaloneDiffEditor}
 * instance comparing an original/modified content pair side by side (or inline). It is the diff sibling
 * of {@link import('@shared/angular/components/text-editor/text-editor').TextEditor} — where that wraps
 * a single editable {@link MonacoApi.editor.IStandaloneCodeEditor}, this wraps the read-only two-model
 * diff editor. It owns the editor instance and only the instance — its creation and disposal, the
 * read-only model pair it rebuilds when the compared content changes, live theme/settings application,
 * and the inline/side-by-side toggle. It has no file header, no change-status badge, and no empty
 * state: a composing feature view supplies those around it by binding the inputs.
 */
@Component({
  selector: 'app-diff-editor',
  imports: [EditorContextMenuHost, DiffChangeReader],
  templateUrl: './diff-editor.html',
  styleUrl: './diff-editor.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiffEditor implements AfterViewInit, OnDestroy {
  /**
   * Holds the Monaco service used to load the engine and resolve options and themes.
   */
  private readonly monaco: Monaco = inject(Monaco);

  /**
   * Holds the theme service supplying the resolved light/dark mode.
   */
  private readonly theme: Theme = inject(Theme);

  /**
   * Holds the settings service supplying the font and line-highlight preferences that pick the theme
   * variant.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the keybinding registry, read for Next and Previous Difference's chords (#1036).
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the find router both sides are attached to, so ⌘F in either reaches the workspace's Search
   * panel for the compared file (#1007).
   */
  private readonly findRouter: FindRouter = inject(FindRouter);

  /**
   * Holds the go-to router both sides are attached to, so ⌘⇧O / ⌃G open Go to in this pane's window
   * (#1009).
   */
  private readonly goToRouter: GoToRouter = inject(GoToRouter);

  /**
   * Holds this pane's injector, which resolves the window it is drawn in.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the service both sides are attached to for Studio's right-click menu (#1012).
   */
  private readonly contextMenu: EditorContextMenu = inject(EditorContextMenu);

  /**
   * Holds the component that draws the right-click menu in this pane's window.
   */
  private readonly contextMenuHost: Signal<EditorContextMenuHost> =
    viewChild.required<EditorContextMenuHost>(EditorContextMenuHost);

  /**
   * Holds the hover cards both sides show in place of Monaco's hover (#1020).
   */
  private readonly hoverCards: HoverCards = inject(HoverCards);

  /**
   * Holds the completion list and signature card either side shows in place of Monaco's (#1021).
   */
  private readonly autocomplete: Autocomplete = inject(Autocomplete);

  /**
   * Holds the colour pickers a click on a colour swatch opens, on a side that can be edited (#1025).
   */
  private readonly colourPickers: ColourPickers = inject(ColourPickers);

  /**
   * Gets the absolute path of the compared file, which a find from either side searches — the
   * modified side being the file as it stands — or null when it is unknown.
   */
  public readonly filePath: InputSignal<string | null> = input<string | null>(null);

  /**
   * Gets the content of the diff's original (before) side.
   */
  public readonly original: InputSignal<string> = input<string>('');

  /**
   * Gets the content of the diff's modified (after) side.
   */
  public readonly modified: InputSignal<string> = input<string>('');

  /**
   * Gets the Monaco language identifier used to highlight both sides.
   */
  public readonly language: InputSignal<string> = input<string>('plaintext');

  /**
   * Gets a value indicating whether the diff renders inline (unified) rather than side by side.
   */
  public readonly inline: InputSignal<boolean> = input<boolean>(false);

  /**
   * Gets a value indicating whether changes to leading and trailing whitespace are left out of the
   * diff.
   */
  public readonly ignoreWhitespace: InputSignal<boolean> = input<boolean>(false);

  /**
   * Holds a reference to the element Monaco mounts the diff editor into.
   */
  private readonly host: Signal<ElementRef<HTMLDivElement>> =
    viewChild.required<ElementRef<HTMLDivElement>>('host');

  /**
   * Holds the Monaco diff editor instance, or null before creation and after disposal.
   */
  private editor: MonacoApi.editor.IStandaloneDiffEditor | null = null;

  /**
   * Holds the original-side model, or null when none is set.
   */
  private originalModel: MonacoApi.editor.ITextModel | null = null;

  /**
   * Holds the modified-side model, or null when none is set.
   */
  private modifiedModel: MonacoApi.editor.ITextModel | null = null;

  /**
   * Holds a value indicating whether the editor is ready for interaction.
   */
  private ready: boolean = false;

  /**
   * Holds the computed changes, in document order — Monaco's, refreshed each time it diffs again.
   */
  private readonly lineChanges: WritableSignal<readonly MonacoApi.editor.ILineChange[]> = signal<
    readonly MonacoApi.editor.ILineChange[]
  >([]);

  /**
   * Holds which change the accessible reader is showing (zero-based), or null while it is closed
   * (#1026).
   */
  private readonly readerIndex: WritableSignal<number | null> = signal<number | null>(null);

  /**
   * Gets what the accessible change reader shows, or null while it is closed (#1026).
   */
  protected readonly readerView: Signal<DiffReaderView | null> = computed(
    (): DiffReaderView | null => {
      const index: number | null = this.readerIndex();
      if (index === null) {
        return null;
      }
      const changes: readonly MonacoApi.editor.ILineChange[] = this.lineChanges();
      const change: MonacoApi.editor.ILineChange | undefined = changes[index];
      if (change === undefined) {
        return { index: 0, total: 0, label: '', lines: [], hidden: 0 };
      }
      return readerViewOf(
        change,
        index + 1,
        changes.length,
        (line: number): string => lineOf(this.originalModel, line),
        (line: number): string => lineOf(this.modifiedModel, line),
      );
    },
  );

  /**
   * Holds the reader while it is open, focused when it opens.
   */
  private readonly reader: Signal<DiffChangeReader | undefined> = viewChild(DiffChangeReader);

  /**
   * Holds the listeners told when the computed diff or the caret moves.
   */
  private readonly summaryListeners: Set<() => void> = new Set<() => void>();

  /**
   * Holds the Monaco subscriptions feeding those listeners, disposed with the editor.
   */
  private readonly subscriptions: MonacoApi.IDisposable[] = [];

  /**
   * Holds the functions that detach both sides from the find and go-to routers, the right-click menu
   * and the hover cards, called with the editor's disposal.
   */
  private readonly findDetachers: (() => void)[] = [];

  /**
   * Holds the file the current model pair compares, so a pair rebuilt for the same file keeps the
   * view and one for another file does not.
   */
  private modelsFilePath: string | null = null;

  /**
   * Wires effects that rebuild the model pair when the compared content changes, flip the layout when
   * the inline toggle changes, and re-apply the theme when the mode or settings change.
   */
  public constructor() {
    // Rebuild the model pair whenever the compared content or language changes.
    effect((): void => {
      const original: string = this.original();
      const modified: string = this.modified();
      const language: string = this.language();
      const filePath: string | null = this.filePath();
      if (!this.ready) {
        return;
      }
      // Untracked: attaching the models notifies the diff's listeners synchronously, and what they
      // read (the reader's position among them) must not become a reason to rebuild the models.
      untracked((): void => this.setModels(original, modified, language, filePath));
    });

    // Flip between side-by-side and inline rendering.
    effect((): void => {
      const inline: boolean = this.inline();
      if (this.ready) {
        untracked((): void => this.editor?.updateOptions({ renderSideBySide: !inline }));
      }
    });

    // Follow the whitespace switch and the settings a diff shares with the editor, as they change.
    effect((): void => {
      const options: MonacoApi.editor.IDiffEditorOptions = this.monaco.getDiffLiveOptions(
        this.ignoreWhitespace(),
      );
      if (this.ready) {
        untracked((): void => this.editor?.updateOptions(options));
      }
    });

    // Track the active theme (and the font/line-highlight settings that pick the theme variant).
    effect((): void => {
      this.theme.resolvedMode();
      const resolved: TextEditorSettings = this.settings.globalTextEditor();
      if (this.ready) {
        this.monaco
          .getMonaco()
          ?.editor.setTheme(this.monaco.getThemeName(resolved.currentLineHighlight));
      }
    });
  }

  /**
   * Loads Monaco if needed and creates the diff editor once the view's element is available.
   */
  public ngAfterViewInit(): void {
    void this.initEditor();
  }

  /**
   * Disposes the editor and both models when the pane is torn down.
   */
  public ngOnDestroy(): void {
    this.log.info('DiffEditor', 'Destroying diff pane');
    for (const detach of this.findDetachers) {
      detach();
    }
    this.findDetachers.length = 0;
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.subscriptions.length = 0;
    this.summaryListeners.clear();
    this.editor?.dispose();
    this.editor = null;
    this.originalModel?.dispose();
    this.modifiedModel?.dispose();
    this.originalModel = null;
    this.modifiedModel = null;
    this.ready = false;
  }

  /**
   * Gets the underlying Monaco diff editor instance, or null before creation and after disposal.
   * @returns Returns the diff editor instance, or null.
   */
  public getDiffEditor(): MonacoApi.editor.IStandaloneDiffEditor | null {
    return this.editor;
  }

  /**
   * Gets a summary of the computed comparison: how many regions changed, how many lines that added
   * and removed, and which region the caret is in.
   *
   * Read from Monaco rather than recomputed. Monaco has already diffed these two models — with
   * whatever algorithm and whitespace rules are configured — and a second opinion here would drift
   * from what the user is looking at the moment either of those changed.
   *
   * @returns Returns the summary, empty when no diff has been computed yet.
   */
  public getDiffSummary(): DiffSummary {
    const changes: readonly MonacoApi.editor.ILineChange[] = this.editor?.getLineChanges() ?? [];
    let added: number = 0;
    let removed: number = 0;
    for (const change of changes) {
      // A zero end line is Monaco's way of saying this side of the change has no lines at all: a pure
      // insertion has no original lines, a pure deletion no modified ones.
      if (change.modifiedEndLineNumber > 0) {
        added += change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1;
      }
      if (change.originalEndLineNumber > 0) {
        removed += change.originalEndLineNumber - change.originalStartLineNumber + 1;
      }
    }
    return {
      changes: changes.length,
      linesAdded: added,
      linesRemoved: removed,
      currentChange: this.currentChangeOf(changes),
    };
  }

  /**
   * Registers a listener called whenever the computed diff or the caret moves, so an owner can
   * re-read {@link getDiffSummary}.
   *
   * Both matter and for different reasons: the diff changes when the compared content or the options
   * do, and the caret changes which region is being looked at without changing the diff at all.
   *
   * @param listener The listener to call.
   * @returns Returns a disposer that unregisters the listener.
   */
  public onDiffChanged(listener: () => void): () => void {
    this.summaryListeners.add(listener);
    return (): void => {
      this.summaryListeners.delete(listener);
    };
  }

  /**
   * Resolves which changed region the caret is in or has last passed.
   * @param changes The computed line changes, in document order.
   * @returns Returns the one-based index, or undefined while the caret is above the first change.
   */
  private currentChangeOf(changes: readonly MonacoApi.editor.ILineChange[]): number | undefined {
    const line: number | undefined = this.editor?.getModifiedEditor().getPosition()?.lineNumber;
    if (line === undefined || changes.length === 0) {
      return undefined;
    }
    // The last region that starts at or before the caret. Counting from the top rather than testing
    // containment, so a caret in the untouched space between two regions still reports the one it has
    // just read rather than reporting nothing.
    let index: number | undefined;
    for (let position: number = 0; position < changes.length; position++) {
      if (changes[position].modifiedStartLineNumber <= line) {
        index = position + 1;
      }
    }
    return index;
  }

  /**
   * Awaits the Monaco load, then creates the diff editor and seeds it with the current inputs.
   * @returns Returns a promise that resolves once the editor has been created.
   */
  private async initEditor(): Promise<void> {
    await this.monaco.ensureLoaded();
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (monaco === undefined) {
      this.log.warn('DiffEditor', 'Monaco unavailable; diff editor not created');
      return;
    }

    this.editor = monaco.editor.createDiffEditor(this.host().nativeElement, {
      ...this.monaco.getDiffEditorOptions(),
      renderSideBySide: !this.inline(),
      ignoreTrimWhitespace: this.ignoreWhitespace(),
    });

    // The diff is computed asynchronously and recomputed whenever the models or the options change;
    // the caret moves without the diff changing at all. Both alter what the chrome should be saying.
    this.subscriptions.push(
      this.editor.onDidUpdateDiff((): void => {
        this.refreshChanges();
        this.notifySummary();
      }),
      this.editor.getModifiedEditor().onDidChangeCursorPosition((): void => this.notifySummary()),
    );
    this.attachFind(this.editor);
    this.attachGoTo(this.editor);
    this.attachReader(this.editor);
    this.attachContextMenu(this.editor);
    // Studio's hover card over either side, drawn in this pane's window (#1020).
    this.findDetachers.push(
      this.hoverCards.attach(this.editor.getOriginalEditor(), this.injector),
      this.hoverCards.attach(this.editor.getModifiedEditor(), this.injector),
      // Studio's completion list and signature card, for a side that can be edited (#1021).
      this.autocomplete.attach(this.editor.getOriginalEditor(), this.injector),
      this.autocomplete.attach(this.editor.getModifiedEditor(), this.injector),
      // Studio's colour picker from a colour swatch (#1025); the read-only side opens none.
      this.colourPickers.attach(this.editor.getOriginalEditor(), this.injector),
      this.colourPickers.attach(this.editor.getModifiedEditor(), this.injector),
    );

    this.ready = true;
    this.log.info('DiffEditor', `Created diff editor for '${this.language()}'`);
    this.setModels(this.original(), this.modified(), this.language());
  }

  /**
   * Attaches both sides to the find router. A diff only exists inside a workspace, so no tab Find
   * panel answers; the router sends ⌘F to the Search panel with the compared file, which its anonymous
   * models cannot name.
   * @param editor The diff editor.
   */
  private attachFind(editor: MonacoApi.editor.IStandaloneDiffEditor): void {
    const filePath: () => string | null = (): string | null => this.filePath();
    this.findDetachers.push(
      this.findRouter.attach(editor.getOriginalEditor(), { filePath }),
      this.findRouter.attach(editor.getModifiedEditor(), { filePath }),
    );
  }

  /**
   * Attaches both sides to the go-to router, with the injector that places the quick-open box in this
   * pane's window. Either side can go to a line; symbols come from Monaco's own providers, since a
   * diff's anonymous models are no document a language server serves.
   * @param editor The diff editor.
   */
  private attachGoTo(editor: MonacoApi.editor.IStandaloneDiffEditor): void {
    this.findDetachers.push(
      this.goToRouter.attach(editor.getOriginalEditor(), { injector: this.injector }),
      this.goToRouter.attach(editor.getModifiedEditor(), { injector: this.injector }),
    );
  }

  /**
   * Attaches both sides to the right-click menu, drawn by the host in this pane's view — so in its
   * window. Both sides are read-only, so each offers Copy and Select All beside the navigation.
   * @param editor The diff editor.
   */
  private attachContextMenu(editor: MonacoApi.editor.IStandaloneDiffEditor): void {
    const host: EditorContextMenuHost = this.contextMenuHost();
    this.findDetachers.push(
      this.contextMenu.attach(editor.getOriginalEditor(), host),
      this.contextMenu.attach(editor.getModifiedEditor(), host),
    );
  }

  /**
   * Binds Next and Previous Difference (F7 / ⇧F7 by default) on both sides to Studio's accessible
   * change reader (#1026), which steps through the changes one at a time — in place of Monaco's
   * accessible diff viewer, whose chords #1024 removed. The chords come from the keybinding registry
   * (#1036), so they can be rebound, and are matched per editor, so they belong to this diff alone and
   * only while one of its sides has focus.
   * @param editor The diff editor.
   */
  private attachReader(editor: MonacoApi.editor.IStandaloneDiffEditor): void {
    for (const side of [editor.getOriginalEditor(), editor.getModifiedEditor()]) {
      side.onKeyDown((event: MonacoApi.IKeyboardEvent): void => {
        let direction: 1 | -1 | null = null;
        if (this.keybindings.matches(event.browserEvent, 'diff.nextDifference')) {
          direction = 1;
        } else if (this.keybindings.matches(event.browserEvent, 'diff.previousDifference')) {
          direction = -1;
        }
        if (direction !== null) {
          event.preventDefault();
          event.stopPropagation();
          this.stepReader(direction);
        }
      });
    }
  }

  /**
   * Opens the reader, or steps it a change forward or back, wrapping at either end, and moves both
   * sides of the diff to the change shown. Opening forward starts at the change the caret is in, or
   * the next one after it; opening backward at the one before it. With no changes, the reader opens to
   * say so.
   * @param direction One to step forward, minus one to step back.
   */
  protected stepReader(direction: 1 | -1): void {
    const changes: readonly MonacoApi.editor.ILineChange[] = this.lineChanges();
    const current: number | null = this.readerIndex();
    const opening: boolean = current === null;
    let index: number = 0;
    if (changes.length > 0) {
      index =
        current === null
          ? this.openingIndex(changes, direction)
          : (current + direction + changes.length) % changes.length;
      this.reveal(changes[index]);
    }
    this.readerIndex.set(index);
    if (opening) {
      afterNextRender((): void => this.reader()?.focus(), { injector: this.injector });
    }
  }

  /**
   * Closes the reader and hands focus back to the editor, at the change it was showing.
   */
  protected closeReader(): void {
    this.readerIndex.set(null);
    this.editor?.getModifiedEditor().focus();
  }

  /**
   * Picks the change the reader opens at, from where the caret is.
   * @param changes The computed changes, in document order; never empty.
   * @param direction One when opened forward (F7), minus one backward (⇧F7).
   * @returns Returns the zero-based index.
   */
  private openingIndex(
    changes: readonly MonacoApi.editor.ILineChange[],
    direction: 1 | -1,
  ): number {
    const line: number = this.editor?.getModifiedEditor().getPosition()?.lineNumber ?? 0;
    const atOrBefore: number = changes.reduce(
      (found: number, change: MonacoApi.editor.ILineChange, at: number): number =>
        change.modifiedStartLineNumber <= line ? at : found,
      -1,
    );
    if (direction === -1) {
      return atOrBefore <= 0 ? changes.length - 1 : atOrBefore - 1;
    }
    if (atOrBefore >= 0) {
      const change: MonacoApi.editor.ILineChange = changes[atOrBefore];
      const end: number = Math.max(change.modifiedEndLineNumber, change.modifiedStartLineNumber);
      if (line <= end) {
        return atOrBefore;
      }
    }
    return (atOrBefore + 1) % changes.length;
  }

  /**
   * Moves both sides of the diff to a change: the caret to its first line on the modified side, and
   * each side scrolled to centre it.
   * @param change The change.
   */
  private reveal(change: MonacoApi.editor.ILineChange): void {
    const editor: MonacoApi.editor.IStandaloneDiffEditor | null = this.editor;
    if (editor === null) {
      return;
    }
    const modifiedLine: number = Math.max(1, change.modifiedStartLineNumber);
    const originalLine: number = Math.max(1, change.originalStartLineNumber);
    editor.getModifiedEditor().setPosition({ lineNumber: modifiedLine, column: 1 });
    editor.getModifiedEditor().revealLineInCenter(modifiedLine);
    editor.getOriginalEditor().revealLineInCenter(originalLine);
  }

  /**
   * Reads the computed changes again after Monaco diffs, keeping an open reader on a change that still
   * exists.
   */
  private refreshChanges(): void {
    const changes: readonly MonacoApi.editor.ILineChange[] = this.editor?.getLineChanges() ?? [];
    this.lineChanges.set(changes);
    const index: number | null = this.readerIndex();
    if (index !== null && index >= changes.length) {
      this.readerIndex.set(Math.max(0, changes.length - 1));
    }
  }

  /**
   * Tells every listener the summary may have changed.
   */
  private notifySummary(): void {
    for (const listener of this.summaryListeners) {
      listener();
    }
  }

  /**
   * Replaces the diff editor's model pair, disposing the previous models, and keeps where the user was
   * (scroll position and caret) when it replaces a pair of the same file — a side changing on disk. A
   * different file starts at its top. Skips the work when the editor is not ready.
   * @param original The original-side content.
   * @param modified The modified-side content.
   * @param language The Monaco language identifier for both sides.
   * @param filePath The file compared, or null when the diff is of no file.
   */
  private setModels(
    original: string,
    modified: string,
    language: string,
    filePath: string | null = this.filePath(),
  ): void {
    const monaco: typeof MonacoApi | undefined = this.monaco.getMonaco();
    if (this.editor === null || monaco === undefined) {
      return;
    }

    const previousOriginal: MonacoApi.editor.ITextModel | null = this.originalModel;
    const previousModified: MonacoApi.editor.ITextModel | null = this.modifiedModel;

    const sameFile: boolean = previousModified !== null && filePath === this.modelsFilePath;
    const view: MonacoApi.editor.IDiffEditorViewState | null = sameFile
      ? this.editor.saveViewState()
      : null;
    this.modelsFilePath = filePath;
    this.originalModel = monaco.editor.createModel(original, language);
    this.modifiedModel = monaco.editor.createModel(modified, language);
    this.editor.setModel({ original: this.originalModel, modified: this.modifiedModel });
    if (view !== null) {
      this.editor.restoreViewState(view);
    }

    // Dispose the previous pair only after the new one is attached, so the editor never points at a
    // disposed model.
    previousOriginal?.dispose();
    previousModified?.dispose();
  }
}

/**
 * Reads one line of a model, or nothing when the model or the line is gone.
 * @param model The model.
 * @param line The one-based line number.
 * @returns Returns the line's text.
 */
function lineOf(model: MonacoApi.editor.ITextModel | null, line: number): string {
  if (model === null || model.isDisposed() || line < 1 || line > model.getLineCount()) {
    return '';
  }
  return model.getLineContent(line);
}
