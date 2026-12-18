/**
 * Milkdown plugin that renders fenced code blocks with Monaco.
 *
 * By default Crepe edits code fences in an embedded CodeMirror instance. This plugin replaces that
 * with Monaco so a fence is highlighted by, and edited in, the very same engine as the code-editor
 * tabs and the agent bubbles (via {@link MonacoHighlighter}). Because a Monaco editor is far heavier
 * than a CodeMirror one, a document is not allowed to hold one per fence: every idle fence is a cheap
 * static block of `colorize` HTML, and a fence only becomes a live, editable Monaco editor while it
 * has focus — mounted on entry, torn back down to the highlighted placeholder on blur. So a document
 * with fifteen fences shows fifteen highlighted blocks but, at most, one live editor.
 *
 * The node-view contract (selection escape at the edges, backspace-to-paragraph on an empty block,
 * external-change reconciliation, mod-enter to exit) mirrors Crepe's own CodeMirror node view so the
 * fence behaves the way the rest of the editor already taught the user to expect.
 *
 * Crepe's CodeMirror feature stays enabled (its Latex feature hard-depends on it), so this plugin
 * does not remove Crepe's own `code_block` node view — it overrides it. Milkdown builds the editor's
 * node views with `Object.fromEntries(nodeViewCtx)`, where the last registration for a node id wins,
 * and this plugin is registered after the features load, so its Monaco view replaces the CodeMirror
 * one while every other CodeMirror-dependent feature keeps working.
 *
 * A fence takes its Monaco from the window it is in. Monaco settles focus against the document it was
 * loaded into and cannot be told about another, so an editor built in a modal with the main window's
 * instance is forever unfocused there — caret hidden, selection painted inactive, Home/End/undo dead.
 * The {@link Monaco} service loads an instance per window, and every fence asks for the one that
 * belongs to its own document.
 */

import { $prose, $view } from '@milkdown/kit/utils';
import { codeBlockSchema } from '@milkdown/kit/preset/commonmark';
import type { MilkdownPlugin } from '@milkdown/ctx';
import { redo, undo } from '@milkdown/kit/prose/history';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import type { Command, EditorState, Selection, Transaction } from '@milkdown/kit/prose/state';
import type { Node as ProseMirrorNode, ResolvedPos } from '@milkdown/kit/prose/model';
import type { EditorView, NodeView, NodeViewConstructor } from '@milkdown/kit/prose/view';
import type * as MonacoApi from 'monaco-editor';
import type { Monaco } from '@shared/angular/services/monaco/monaco';
import type { MonacoHighlighter } from '@shared/angular/services/monaco/monaco-highlighter';
import { FIND_PASSTHROUGH_CONTEXT_KEY } from '@shared/angular/services/monaco/monaco-find-commands';
import { arrowDirection } from './arrow-direction';
import { MATH_BLOCK_LANGUAGE } from './markdown-conventions';
import {
  EDITING_ROLE_EVENT,
  type EditingRoleDetail,
} from '@shared/angular/services/app-menu/editing-role';

/**
 * The services a {@link MonacoCodeBlockView} needs: the Monaco loader/theme service and the shared
 * colorizer. They are threaded in from the Angular component that builds the editor, since a Milkdown
 * node view runs outside Angular's dependency injection.
 */
export interface MonacoCodeBlockDeps {
  /**
   * Gets the Monaco loader and theme service.
   */
  readonly monaco: Monaco;

  /**
   * Gets the shared colorizer, used for the idle placeholder and to resolve fence info-strings to
   * Monaco language identifiers.
   */
  readonly highlighter: MonacoHighlighter;

  /**
   * Gets whether fences number their lines. Absent means they stay compact.
   */
  readonly lineNumbers?: boolean;

  /**
   * Gets whether a math fence shows its equation until it is entered. Absent means its source.
   */
  readonly mathPreview?: boolean;

  /**
   * Gets Studio's completion list and signature card for each fence's editor (#1021), or undefined for
   * a fence with neither.
   */
  readonly assist?: FenceAssist;
}

/**
 * Studio's completion list and signature card, as a fence's editor uses them (#1021).
 */
export interface FenceAssist {
  /**
   * Attaches a fence's editor, so its list and card are drawn in the markdown editor's window.
   * @param editor The fence's editor.
   * @returns Returns a function that detaches it.
   */
  attach(editor: MonacoApi.editor.ICodeEditor): () => void;

  /**
   * Determines whether a fence's list or card shows, whose ↑ and ↓ come before the fence's own (which
   * would otherwise step out of the fence on its first or last line).
   * @param editor The fence's editor.
   * @returns Returns true when either shows.
   */
  showing(editor: MonacoApi.editor.ICodeEditor): boolean;
}

/**
 * Where the window's caret is: its node and the offset within it.
 */
interface WindowCaret {
  /**
   * Gets the node the caret is in, or null for none.
   */
  readonly node: Node | null;

  /**
   * Gets the caret's offset within the node.
   */
  readonly offset: number;
}

/**
 * The delay, in milliseconds, between a fence's editor losing focus and its teardown back to the
 * static placeholder, so a transient blur (for example clicking the language field and back) does not
 * thrash the editor.
 */
const TEARDOWN_DELAY_MS: number = 150;

/**
 * The minimum height, in pixels, of a mounted fence editor, so an empty or one-line fence still
 * presents a comfortable target.
 */
const MIN_EDITOR_HEIGHT_PX: number = 32;

/**
 * The line-height (as a multiple of the font size) shared by the placeholder and the mounted editor,
 * so a fence keeps the same line spacing whether it is being viewed or edited.
 */
const FENCE_LINE_HEIGHT: number = 1.5;

/**
 * Computes the single contiguous change between two strings as a code-space `{ from, to, text }`, or
 * null when they are identical. Used to reconcile an external document change into the mounted editor
 * with a minimal edit (preserving the cursor), matching Crepe's own reconciliation.
 * @param oldValue The current value.
 * @param newValue The desired value.
 * @returns Returns the change, or null when there is none.
 */
function computeChange(
  oldValue: string,
  newValue: string,
): { from: number; to: number; text: string } | null {
  if (oldValue === newValue) {
    return null;
  }
  let start: number = 0;
  let oldEnd: number = oldValue.length;
  let newEnd: number = newValue.length;
  while (start < oldEnd && oldValue.charCodeAt(start) === newValue.charCodeAt(start)) {
    ++start;
  }
  while (
    oldEnd > start &&
    newEnd > start &&
    oldValue.charCodeAt(oldEnd - 1) === newValue.charCodeAt(newEnd - 1)
  ) {
    oldEnd--;
    newEnd--;
  }
  return { from: start, to: oldEnd, text: newValue.slice(start, newEnd) };
}

/**
 * Escapes the HTML-significant characters in text, for the placeholder shown before Monaco has
 * colorized the fence.
 * @param text The raw text.
 * @returns Returns the escaped text.
 */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The selection state a ProseMirror node view gives its selected node, which the stylesheet outlines.
 */
const SELECTED_NODE_CLASS: string = 'ProseMirror-selectednode';

/**
 * Splits `colorize`'s HTML into its lines, which it ends with a break.
 * @param html The colorized HTML.
 * @returns Returns each line's HTML.
 */
function colorizedLines(html: string): readonly string[] {
  const lines: string[] = html.split(/<br\s*\/?>/);
  if (lines[lines.length - 1].trim().length === 0) {
    lines.pop();
  }
  return lines;
}

/**
 * Wraps each line in the element the stylesheet numbers, so a line that wraps keeps one number.
 * @param lines Each line's HTML.
 * @returns Returns the numbered lines' HTML.
 */
function numberLines(lines: readonly string[]): string {
  return lines
    .map((line: string): string => `<span class="milkdown-monaco-code-block__line">${line}</span>`)
    .join('');
}

/**
 * The Monaco-backed node view for one `code_block`. Idle, it is a lightweight, static block of
 * `colorize`d HTML — no editor is created; focused, it mounts a live Monaco editor whose edits are
 * forwarded to the ProseMirror document and whose edges hand navigation back to the surrounding
 * document, torn back down to the static block on blur. The editor uses the same syntactic colours as
 * the placeholder, so the two states match, and long documents stay cheap.
 */
class MonacoCodeBlockView implements NodeView {
  /**
   * Gets the node view's outer element, handed to ProseMirror.
   */
  public readonly dom: HTMLElement;

  /**
   * Holds the body element that swaps between the placeholder and the mounted editor.
   */
  private readonly body: HTMLElement;

  /**
   * Holds the language field, letting the author read and change the fence's language.
   */
  private readonly languageInput: HTMLInputElement;

  /**
   * Holds the current node, kept in step with the document.
   */
  private node: ProseMirrorNode;

  /**
   * Holds the Monaco instance of the window this fence is in, from its first mount on; null until a
   * mount has resolved it. Every editor, model and range of this fence comes from this instance.
   */
  private monaco: typeof MonacoApi | null = null;

  /**
   * Holds the live editor while the fence is focused, or null while it shows the placeholder.
   */
  private editor: MonacoApi.editor.IStandaloneCodeEditor | null = null;

  /**
   * Holds the disposables tied to the live editor, released on teardown.
   */
  private editorDisposers: MonacoApi.IDisposable[] = [];

  /**
   * Holds the mount in flight, so two near-simultaneous triggers (a click and a selection, say) share
   * one editor while Monaco loads, and the later one still sees it through.
   */
  private mountInFlight: Promise<void> | null = null;

  /**
   * Holds whether an edit is being applied to the editor from the document, so the editor's own
   * change handler does not echo it straight back and loop.
   */
  private applyingRemoteEdit: boolean = false;

  /**
   * Holds the pending teardown timer id, or null when none is scheduled.
   */
  private teardownTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Identifies the most recent placeholder colorize request, so a slower earlier one cannot overwrite
   * a later render.
   */
  private placeholderRequest: number = 0;

  /**
   * Stops the highlighter telling this fence its placeholder's colours have gone stale.
   */
  private readonly stopRecolour: () => void;

  /**
   * Constructs the node view.
   * @param node The code-block node.
   * @param view The editor view.
   * @param getPos Resolves the node's current document position.
   * @param deps The Monaco services.
   */
  public constructor(
    node: ProseMirrorNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly deps: MonacoCodeBlockDeps,
  ) {
    this.node = node;

    // Elements are created in the view's own document, so a fence hosted in another window (a modal)
    // builds its DOM there rather than relying on cross-document adoption.
    const ownerDocument: Document = view.dom.ownerDocument;
    this.dom = ownerDocument.createElement('div');
    this.dom.className = 'milkdown-monaco-code-block';

    const header: HTMLElement = ownerDocument.createElement('div');
    header.className = 'milkdown-monaco-code-block__header';
    this.languageInput = ownerDocument.createElement('input');
    this.languageInput.className = 'milkdown-monaco-code-block__language';
    this.languageInput.setAttribute('spellcheck', 'false');
    this.languageInput.placeholder = 'plain text';
    this.languageInput.value = this.languageAttr();
    this.languageInput.readOnly = !view.editable;
    // The document can turn read-only while the fence is on screen, which tells no node view; the
    // field checks as it is entered, so it never takes typing it could not keep.
    this.languageInput.addEventListener('focus', (): void => {
      this.languageInput.readOnly = !this.view.editable;
    });
    this.languageInput.addEventListener('change', (): void =>
      this.setLanguage(this.languageInput.value),
    );
    // Committing the language on Enter keeps focus off the editor mount, so a fence stays in its
    // placeholder state until the code area itself is entered.
    this.languageInput.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.setLanguage(this.languageInput.value);
        this.languageInput.blur();
      }
    });
    header.appendChild(this.languageInput);

    this.body = ownerDocument.createElement('div');
    this.body.className = 'milkdown-monaco-code-block__body';
    // Entering the code area promotes the lightweight static placeholder to a live editor. Guard on
    // the document being editable so a read-only surface stays a static, highlighted block.
    this.body.addEventListener('mousedown', (event: MouseEvent): void => {
      if (this.editor === null && this.view.editable) {
        event.preventDefault();
        void this.mountEditor(true, this.windowCaret());
      }
    });
    this.dom.appendChild(header);
    this.dom.appendChild(this.body);

    this.renderPlaceholder();
    // A new light/dark mode or syntax colour theme (#1003) leaves the placeholder's colours stale; a
    // mounted editor follows the theme by itself.
    this.stopRecolour = deps.highlighter.onRecolour((): void => {
      if (this.editor === null) {
        this.recolourPlaceholder();
      }
    });
  }

  /**
   * Reconciles an updated node into the view: it must be the same node type; a mounted editor takes a
   * minimal edit, an idle one re-renders its placeholder. Rejecting a different type lets ProseMirror
   * rebuild the view.
   * @param node The updated node.
   * @returns Returns whether the update was absorbed.
   */
  public update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) {
      return false;
    }
    if (this.applyingRemoteEdit) {
      return true;
    }
    const languageChanged: boolean = node.attrs['language'] !== this.node.attrs['language'];
    const unchanged: boolean = !languageChanged && node.content.eq(this.node.content);
    this.node = node;
    this.languageInput.readOnly = !this.view.editable;

    // Resolved against the fence's own document: in a modal (another window) the global document's
    // active element is the main window's, so the guard would never hold and the field would be
    // overwritten mid-typing.
    if (this.dom.ownerDocument.activeElement !== this.languageInput) {
      this.languageInput.value = this.languageAttr();
    }

    if (this.editor === null) {
      // ProseMirror updates every node view near a change (a decoration moving, say), not only the
      // changed ones; an idle fence whose code and language are as drawn keeps its colours rather
      // than dropping to plain text and colourising again.
      if (!unchanged) {
        this.renderPlaceholder();
      }
      return true;
    }

    const model: MonacoApi.editor.ITextModel | null = this.editor.getModel();
    if (model === null) {
      return true;
    }
    if (languageChanged) {
      this.monaco?.editor.setModelLanguage(model, this.resolvedLanguageId());
    }
    this.showNodeText(model);
    return true;
  }

  /**
   * Places the selection inside the fence, mounting the editor first if needed. Called by ProseMirror
   * when navigation carries the selection into the node.
   * @param anchor The anchor offset within the node's content.
   * @param head The head offset within the node's content.
   */
  public setSelection(anchor: number, head: number): void {
    void this.mountEditor(false).then((): void => {
      const editor: MonacoApi.editor.IStandaloneCodeEditor | null = this.editor;
      const monaco: typeof MonacoApi | null = this.monaco;
      const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
      if (editor === null || monaco === null || model === null) {
        this.stepOutOfUnmountedFence();
        return;
      }
      // The document already holds this selection; the caret's own report of it, on focus, would
      // otherwise send the fence's previous caret back. The caret is placed before the editor takes
      // the keyboard, so the keyboard lands where the caret is.
      this.applyingRemoteEdit = true;
      try {
        editor.setSelection(
          monaco.Range.fromPositions(model.getPositionAt(anchor), model.getPositionAt(head)),
        );
        editor.focus();
      } finally {
        this.applyingRemoteEdit = false;
      }
    });
  }

  /**
   * Marks the fence as chosen whole (from its block handle, or by a click on its edge). No editor is
   * mounted: the handle is pressed to drag the block as often as to choose it, and an editor spun up
   * mid-drag would take the keyboard from the document, which holds the node selection that Delete,
   * Cut and a drop act on.
   */
  public selectNode(): void {
    this.dom.classList.add(SELECTED_NODE_CLASS);
    // Chosen whole while its editor had the keyboard, the keyboard goes to the document, which holds
    // the node selection, and the editor is torn down as for any blur. Deferred past ProseMirror's own
    // view update, which is calling this.
    if (this.editor !== null && this.dom.contains(this.dom.ownerDocument.activeElement)) {
      queueMicrotask((): void => {
        const selection: Selection = this.view.state.selection;
        if (
          !this.view.isDestroyed &&
          selection instanceof NodeSelection &&
          selection.from === this.getPos() &&
          this.dom.contains(this.dom.ownerDocument.activeElement)
        ) {
          this.view.focus();
        }
      });
    }
  }

  /**
   * Clears the mark {@link selectNode} set, once the fence is no longer chosen whole.
   */
  public deselectNode(): void {
    this.dom.classList.remove(SELECTED_NODE_CLASS);
  }

  /**
   * Keeps ProseMirror from handling events inside the fence; the mounted editor owns them, and the
   * placeholder's own mousedown listener handles promotion to an editor.
   * @returns Returns true.
   */
  public stopEvent(): boolean {
    return true;
  }

  /**
   * Keeps ProseMirror from reading the fence's DOM, which Monaco mutates freely.
   * @returns Returns true.
   */
  public ignoreMutation(): boolean {
    return true;
  }

  /**
   * Tears the view down, releasing the editor and any timers.
   */
  public destroy(): void {
    this.stopRecolour();
    this.cancelTeardown();
    this.disposeEditor();
  }

  /**
   * Renders the idle placeholder: a lightweight, static block of the fence's code, escaped
   * immediately and then, once Monaco is ready, replaced with its (syntactic) colorized HTML. No
   * editor is created until the fence is entered.
   */
  private renderPlaceholder(): void {
    const request: number = ++this.placeholderRequest;
    const code: string = this.node.textContent;
    if (this.showsEquation(code)) {
      this.renderEquation(code, request);
      return;
    }
    const numbered: boolean = this.deps.lineNumbers === true;
    const escaped: string = escapeHtml(code);
    this.body.innerHTML = `<pre class="milkdown-monaco-code-block__placeholder${numbered ? ' milkdown-monaco-code-block__placeholder--numbered' : ''}"><code>${numbered ? numberLines(escaped.split('\n')) : escaped}</code></pre>`;
    const placeholder: HTMLElement | null = this.body.querySelector(
      '.milkdown-monaco-code-block__placeholder',
    );
    if (placeholder !== null) {
      this.applyCodeFont(placeholder);
      // The editor's number gutter is as many digits wide as the last line's number, three at least;
      // the stylesheet sizes the placeholder's to match, so a numbered fence wraps alike in both.
      placeholder.style.setProperty(
        '--fence-number-digits',
        String(Math.max(3, String(code.split('\n').length).length)),
      );
    }
    this.colourPlaceholder(code, request);
  }

  /**
   * Colours the placeholder afresh after a change of theme or mode, keeping the stale colours showing
   * until the new ones arrive rather than dropping back to plain text first, so a page of fences does
   * not flash. A fence showing its equation has no colours to refresh.
   */
  private recolourPlaceholder(): void {
    const code: string = this.node.textContent;
    if (this.showsEquation(code)) {
      return;
    }
    this.colourPlaceholder(code, ++this.placeholderRequest);
  }

  /**
   * Colorizes the code and puts the result into the placeholder, unless a later render or recolour has
   * superseded the request, an editor has since mounted, or the colorizer had nothing to give.
   * @param code The fence's code.
   * @param request The request identity guarding against stale results.
   */
  private colourPlaceholder(code: string, request: number): void {
    const numbered: boolean = this.deps.lineNumbers === true;
    void this.deps.highlighter
      .colorize(code, this.languageAttr())
      .then((html: string): void => {
        if (request !== this.placeholderRequest || this.editor !== null || html.length === 0) {
          return;
        }
        const codeElement: HTMLElement | null = this.body.querySelector(
          '.milkdown-monaco-code-block__placeholder code',
        );
        if (codeElement !== null) {
          // Monaco draws each space as a no-break space, which would keep the placeholder from
          // wrapping a long line where the editor wraps it (after a space); plain spaces wrap alike.
          const wrappable: string = html.replace(/\u00a0/g, ' ');
          codeElement.innerHTML = numbered ? numberLines(colorizedLines(wrappable)) : wrappable;
        }
      })
      .catch((): void => undefined);
  }

  /**
   * Determines whether the idle fence shows its equation rather than its source.
   * @param code The fence's code.
   * @returns Returns true for a math fence with something in it, while previews are on.
   */
  private showsEquation(code: string): boolean {
    return (
      this.deps.mathPreview === true &&
      // Only a `$$` block, held as a fence whose language is exactly `LaTeX`; a ```latex fence is a
      // listing of LaTeX source, shown as such.
      this.languageAttr() === MATH_BLOCK_LANGUAGE &&
      code.trim().length > 0
    );
  }

  /**
   * Renders the idle fence as its equation. Entering the fence brings its source back.
   * @param code The fence's LaTeX.
   * @param request The render's request number.
   */
  private renderEquation(code: string, request: number): void {
    this.body.innerHTML = '';
    void import('katex')
      .then(({ default: katex }): void => {
        if (request !== this.placeholderRequest || this.editor !== null) {
          return;
        }
        this.body.innerHTML = `<div class="milkdown-monaco-code-block__equation">${katex.renderToString(code, { displayMode: true, throwOnError: false })}</div>`;
      })
      .catch((): void => undefined);
  }

  /**
   * Mounts the live editor over the fence, if not already mounted and Monaco can load. Replaces the
   * static placeholder, wires the change/height/blur/keyboard handlers, and optionally focuses.
   * @param focus Whether to focus the editor once mounted.
   * @param caret Where the window's caret was when the fence was pressed, when it was pressed: should
   * the caret have moved elsewhere while the editor mounted (the user clicked on, or a script placed
   * it), the editor does not take the keyboard from there.
   * @returns Returns a promise that resolves once the mount attempt completes.
   */
  private async mountEditor(focus: boolean, caret?: WindowCaret): Promise<void> {
    this.cancelTeardown();
    if (this.editor === null && this.view.editable) {
      this.mountInFlight ??= this.mountOnce();
      await this.mountInFlight;
    }
    if (focus && (caret === undefined || !this.caretMovedAway(caret))) {
      this.editor?.focus();
    }
  }

  /**
   * Reads where the window's caret is.
   * @returns Returns the caret's node and offset.
   */
  private windowCaret(): WindowCaret {
    const selection: globalThis.Selection | null = this.dom.ownerDocument.getSelection();
    return { node: selection?.focusNode ?? null, offset: selection?.focusOffset ?? 0 };
  }

  /**
   * Determines whether the window's caret has moved, since it was read, to somewhere outside the fence.
   * @param before Where the caret was.
   * @returns Returns true when it has.
   */
  private caretMovedAway(before: WindowCaret): boolean {
    const now: WindowCaret = this.windowCaret();
    return (
      now.node !== null &&
      (now.node !== before.node || now.offset !== before.offset) &&
      !this.dom.contains(now.node)
    );
  }

  /**
   * Runs one mount, clearing the record of it once it settles so a failed one can be retried.
   * @returns Returns a promise that resolves once the mount attempt completes.
   */
  private async mountOnce(): Promise<void> {
    try {
      await this.mount();
    } finally {
      this.mountInFlight = null;
    }
  }

  /**
   * Moves a selection that the fence holds out to the text after it, when the fence has no editor to
   * take it (Monaco could not load, or the document is read-only). Left inside the opaque block, the
   * selection would show no caret anywhere (#1607).
   */
  private stepOutOfUnmountedFence(): void {
    const pos: number | undefined = this.getPos();
    const { from, to }: Selection = this.view.state.selection;
    if (
      pos === undefined ||
      this.view.isDestroyed ||
      from <= pos ||
      to >= pos + this.node.nodeSize
    ) {
      return;
    }
    const after: Selection = TextSelection.near(
      this.view.state.doc.resolve(pos + this.node.nodeSize),
      1,
    );
    this.view.dispatch(this.view.state.tr.setSelection(after));
  }

  /**
   * Mounts the live editor over the fence, if Monaco can load. Replaces the static placeholder and
   * wires the change/height/blur/keyboard handlers.
   * @returns Returns a promise that resolves once the mount attempt completes.
   */
  private async mount(): Promise<void> {
    let monaco: typeof MonacoApi | null;
    try {
      // The instance for this fence's own window: the main window's, or one loaded into the child
      // window a modal presents the editor in.
      monaco = await this.deps.monaco.ensureLoadedIn(this.dom.ownerDocument);
    } catch {
      monaco = null;
    }
    // The node view may have been torn down, or another mount may have won, while Monaco loaded.
    if (monaco === null || this.editor !== null || !this.dom.isConnected) {
      return;
    }
    this.monaco = monaco;

    this.body.innerHTML = '';
    const host: HTMLElement = this.dom.ownerDocument.createElement('div');
    host.className = 'milkdown-monaco-code-block__editor';
    this.body.appendChild(host);

    const options: MonacoApi.editor.IStandaloneEditorConstructionOptions =
      this.deps.monaco.getEditorOptions(this.resolvedLanguageId());

    let model: MonacoApi.editor.ITextModel | undefined;
    let editor: MonacoApi.editor.IStandaloneCodeEditor;
    try {
      model = monaco.editor.createModel(this.node.textContent, this.resolvedLanguageId());
      editor = this.createEditor(monaco, host, model, options);
    } catch {
      // The placeholder was already cleared for the mount; a create failure (which a fence hosted in
      // another window can hit) must put it back rather than leave the fence permanently blank, and
      // must not strand the model, which nothing else holds and every retry would add to.
      model?.dispose();
      this.renderPlaceholder();
      return;
    }
    this.editor = editor;
    // Monaco makes a lone carriage return a line break, so its text can differ from the node's, and
    // every offset forwarded after would land in the wrong place. The node takes the editor's text
    // first, kept out of the undo history (it is no edit of the user's).
    this.adoptModelText(model);
    // ⌘F / ⌘⌥F inside a fence must not run Studio's editor find (which would search the fence alone);
    // passed through, the chord reaches the markdown document and does what it does in the prose
    // around the fence: the document's own Find panel (#1007).
    editor.createContextKey<boolean>(FIND_PASSTHROUGH_CONTEXT_KEY, true);
    // Studio's completion list and signature card, drawn in the markdown editor's window (#1021).
    const detachAssist: (() => void) | undefined = this.deps.assist?.attach(editor);

    // Undo and Redo from the Edit menu (⌘Z and ⌘⇧Z on macOS, where the menu bar takes the chord before
    // the page sees it, and either chosen with the mouse anywhere) are offered to the element with the
    // keyboard before the menu runs them as the platform's role, which never reaches an editor drawn in
    // an EditContext: Chromium raises no input event for it. Taken here, they run the document's
    // history, as the keys do. Should a platform raise the role's input event after all, it is aimed
    // at the document's editable root; caught on the way down, it does the same.
    const root: HTMLElement = this.view.dom;
    const onEditingRole: (event: Event) => void = (event: Event): void =>
      this.onEditingRole(event as CustomEvent<EditingRoleDetail>);
    const onHistoryInput: (event: InputEvent) => void = (event: InputEvent): void =>
      this.onHistoryInput(event);
    this.dom.addEventListener(EDITING_ROLE_EVENT, onEditingRole);
    root.addEventListener('beforeinput', onHistoryInput, true);

    this.editorDisposers = [
      { dispose: (): void => this.dom.removeEventListener(EDITING_ROLE_EVENT, onEditingRole) },
      { dispose: (): void => root.removeEventListener('beforeinput', onHistoryInput, true) },
      { dispose: (): void => detachAssist?.() },
      model,
      editor,
      editor.onDidChangeModelContent((event: MonacoApi.editor.IModelContentChangedEvent): void =>
        this.forwardEdit(event),
      ),
      editor.onDidContentSizeChange((): void => this.syncHeight()),
      editor.onDidBlurEditorWidget((): void => this.scheduleTeardown()),
      editor.onDidFocusEditorText((): void => this.followCaret()),
      editor.onDidChangeCursorSelection((): void => this.followCaret()),
      editor.onKeyDown((event: MonacoApi.IKeyboardEvent): void => this.onKeyDown(event)),
    ];

    this.syncHeight();
  }

  /**
   * Makes the node's text the model's, when Monaco has normalised it on loading.
   * @param model The new editor's model.
   */
  private adoptModelText(model: MonacoApi.editor.ITextModel): void {
    const text: string = model.getValue();
    const pos: number | undefined = this.getPos();
    if (text === this.node.textContent || pos === undefined || !this.view.editable) {
      return;
    }
    const from: number = pos + 1;
    const to: number = from + this.node.content.size;
    const tr: Transaction =
      text.length > 0
        ? this.view.state.tr.replaceWith(from, to, this.view.state.schema.text(text))
        : this.view.state.tr.delete(from, to);
    this.view.dispatch(tr.setMeta('addToHistory', false));
  }

  /**
   * Creates the fence's Monaco editor over the host element.
   * @param monaco The loaded Monaco API.
   * @param host The element the editor mounts into.
   * @param model The text model backing the editor.
   * @param options The base editor options from the code-editor settings.
   * @returns Returns the created editor.
   */
  private createEditor(
    monaco: typeof MonacoApi,
    host: HTMLElement,
    model: MonacoApi.editor.ITextModel,
    options: MonacoApi.editor.IStandaloneEditorConstructionOptions,
  ): MonacoApi.editor.IStandaloneCodeEditor {
    return monaco.editor.create(host, {
      // The font (family and size) comes from the code-editor settings, exactly as the placeholder is
      // styled, so entering a fence does not resize its text.
      ...options,
      model,
      // Colour with the syntactic (Monarch) tokenizer only — the same colours `colorize` gives the
      // static placeholder and the agent bubbles — not the semantic tokens the code-editor tabs add,
      // so the fence looks identical entered and idle, and stays cheap on long documents.
      'semanticHighlighting.enabled': false,
      // A value in (0, 8) is a multiplier of the font size; match the placeholder's line height.
      lineHeight: FENCE_LINE_HEIGHT,
      // A fence is a compact, chromeless surface, not a full page: no line numbers, gutter, minimap,
      // folding or ruler, and it grows to fit its content rather than scrolling internally. The
      // decorations lane is widened a little to give the code some breathing room from the left edge.
      lineNumbers: this.deps.lineNumbers === true ? 'on' : 'off',
      glyphMargin: false,
      folding: false,
      lineDecorationsWidth: 12,
      lineNumbersMinChars: this.deps.lineNumbers === true ? 3 : 0,
      minimap: { enabled: false },
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      scrollBeyondLastLine: false,
      scrollBeyondLastColumn: 0,
      renderLineHighlight: 'none',
      // Wrapped as the idle placeholder wraps its lines (see `_milkdown.scss`), so entering a fence
      // with long lines does not change its height: a wrapped row starts at the left edge, and no
      // width is kept back for the vertical scrollbar a fence never shows.
      // Rows break only after a space or tab, as the placeholder's do; a run with none (a URL, minified
      // JSON) breaks at the edge, as the placeholder's `overflow-wrap: anywhere` breaks it.
      wordWrap: 'on',
      wrappingIndent: 'none',
      wordWrapBreakBeforeCharacters: '',
      wordWrapBreakAfterCharacters: ' \t',
      padding: { top: 8, bottom: 8 },
      scrollbar: { alwaysConsumeMouseWheel: false, vertical: 'hidden', verticalScrollbarSize: 0 },
      // Pasted text goes straight in, as typing does. Monaco's paste-as handlers run after the paste
      // event, so a save straight after a paste wrote the file without it (#1749), and a second paste
      // before the first had landed cancelled it, losing its text and logging `Canceled` (#1748).
      pasteAs: { enabled: false },
      readOnly: !this.view.editable,
      // Keep the suggest/hover widgets from being clipped by the fence's overflow.
      fixedOverflowWidgets: true,
      automaticLayout: true,
    });
  }

  /**
   * Forwards an editor content change to the ProseMirror document as a minimal transaction, and keeps
   * the document selection in step while the fence has the keyboard. Ignores echoes of document-driven
   * edits. Every other change is the user's, wherever the keyboard is when it lands: a completion
   * accepted from its list, or a paste or edit Monaco finishes a moment later, is as much an edit as a
   * keystroke, and dropping it left the fence showing text the document (and so the file) never had.
   * @param event The Monaco content-change event.
   */
  private forwardEdit(event: MonacoApi.editor.IModelContentChangedEvent): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null = this.editor;
    const pos: number | undefined = this.getPos();
    if (this.applyingRemoteEdit || editor === null || pos === undefined) {
      return;
    }
    const model: MonacoApi.editor.ITextModel | null = editor.getModel();
    if (model === null) {
      return;
    }
    if (!this.view.editable) {
      // The document turned read-only while the fence was live: the edit is not kept, and the fence
      // stops taking more.
      this.syncReadOnly();
      this.showNodeText(model);
      return;
    }
    const offset: number = pos + 1;
    const tr: Transaction = this.view.state.tr;
    // Each change's offsets are into the text as it was before the event, so they are applied from
    // the highest down, leaving the lower ones still valid. Monaco does order them so, but does not
    // promise to.
    const changes: MonacoApi.editor.IModelContentChange[] = [...event.changes].sort(
      (a: MonacoApi.editor.IModelContentChange, b: MonacoApi.editor.IModelContentChange): number =>
        b.rangeOffset - a.rangeOffset,
    );
    for (const change of changes) {
      const from: number = offset + change.rangeOffset;
      const to: number = from + change.rangeLength;
      if (change.text.length > 0) {
        tr.replaceWith(from, to, this.view.state.schema.text(change.text));
      } else {
        tr.delete(from, to);
      }
    }
    // Focus is judged by containment of the fence's own document's active element, which covers the
    // editor and the language field alike and holds in whichever window the fence is in. Away from
    // the fence, the document's selection is left where the keyboard is.
    const selection: MonacoApi.Selection | null = editor.getSelection();
    if (selection !== null && this.dom.contains(this.dom.ownerDocument.activeElement)) {
      const selFrom: number = offset + model.getOffsetAt(selection.getStartPosition());
      const selTo: number = offset + model.getOffsetAt(selection.getEndPosition());
      tr.setSelection(TextSelection.create(tr.doc, selFrom, selTo));
    }
    this.view.dispatch(tr);
  }

  /**
   * Puts the node's text back into the editor's model, as a document-driven edit.
   * @param model The editor's model.
   */
  private showNodeText(model: MonacoApi.editor.ITextModel): void {
    const monaco: typeof MonacoApi | null = this.monaco;
    const change: { from: number; to: number; text: string } | null = computeChange(
      model.getValue(),
      this.node.textContent,
    );
    if (monaco === null || change === null) {
      return;
    }
    this.applyingRemoteEdit = true;
    try {
      model.applyEdits([
        {
          range: monaco.Range.fromPositions(
            model.getPositionAt(change.from),
            model.getPositionAt(change.to),
          ),
          text: change.text,
        },
      ]);
    } finally {
      this.applyingRemoteEdit = false;
    }
  }

  /**
   * Makes the live editor read-only while the document is, and editable again once it is not. The
   * document tells no node view when it changes, so this runs whenever the fence is about to take
   * input.
   */
  private syncReadOnly(): void {
    this.editor?.updateOptions({ readOnly: !this.view.editable });
    this.languageInput.readOnly = !this.view.editable;
  }

  /**
   * Moves the document's selection to the fence's caret while the fence has focus, so what reads the
   * document's selection — the ribbon's pressed buttons and format field — knows the caret is in a
   * code block (#1604). Clicking into a fence focuses its editor without ProseMirror seeing a click.
   * ProseMirror leaves the DOM selection alone while the fence's editor has focus, so the move does
   * not pull the caret back out.
   *
   * A fence chosen whole (from its block handle) keeps its node selection. Choosing it mounts no
   * editor, but one already live can report its caret before {@link selectNode} hands the keyboard
   * back to the document; following it then would shrink the selection to a caret, so Delete would
   * take one character rather than the fence.
   */
  private followCaret(): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null = this.editor;
    const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
    const selection: MonacoApi.Selection | null = editor?.getSelection() ?? null;
    const pos: number | undefined = this.getPos();
    if (
      this.applyingRemoteEdit ||
      model === null ||
      selection === null ||
      pos === undefined ||
      !this.dom.contains(this.dom.ownerDocument.activeElement)
    ) {
      return;
    }
    const current: Selection = this.view.state.selection;
    if (current instanceof NodeSelection && current.from === pos) {
      return;
    }
    const offset: number = pos + 1;
    const end: number = offset + this.node.content.size;
    const from: number = Math.min(offset + model.getOffsetAt(selection.getStartPosition()), end);
    const to: number = Math.min(offset + model.getOffsetAt(selection.getEndPosition()), end);
    if (current.from === from && current.to === to) {
      return;
    }
    this.view.dispatch(
      this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, from, to)),
    );
  }

  /**
   * Handles the editor's edge keys: navigating out of the fence at its boundaries, exiting on
   * mod-enter, and collapsing an emptied single-line fence back to a paragraph.
   * @param event The Monaco keyboard event.
   */
  private onKeyDown(event: MonacoApi.IKeyboardEvent): void {
    const monaco: typeof MonacoApi | null = this.monaco;
    // A key pressed to compose text (an accent, a CJK syllable) belongs to the input method: an arrow
    // or Backspace then moves within, or edits, the text being composed, never the fence.
    if (
      monaco === null ||
      event.browserEvent.isComposing ||
      event.keyCode === monaco.KeyCode.KEY_IN_COMPOSITION
    ) {
      return;
    }
    this.syncReadOnly();
    // One history for the document, fence included: undo in the fence undoes the document's last
    // step, whichever side of the boundary it was on, and an undo outside the fence undoes typing in
    // it. The fence's own editor keeps no history worth the name, as it is rebuilt on every entry.
    if (event.equals(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ)) {
      event.preventDefault();
      event.stopPropagation();
      this.runHistory(undo);
      return;
    }
    if (
      event.equals(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ) ||
      event.equals(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY)
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.runHistory(redo);
      return;
    }
    // A modified arrow asks the editor for something of its own (a selection, a moved line, a word or
    // a scroll), never to step out of the fence; Crepe's own fence editor binds the bare arrows only.
    const modified: boolean = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
    // ↑ and ↓ move the completion list's focus (or step the signature card's overloads) while either
    // shows, rather than stepping out of the fence.
    const assisted: boolean =
      this.editor !== null && this.deps.assist?.showing(this.editor) === true;
    switch (event.keyCode) {
      case monaco.KeyCode.UpArrow:
        if (!modified && !assisted) {
          this.maybeEscape('line', -1, event);
        }
        break;
      case monaco.KeyCode.LeftArrow:
        if (!modified) {
          this.maybeEscape('char', -1, event);
        }
        break;
      case monaco.KeyCode.DownArrow:
        if (!modified && !assisted) {
          this.maybeEscape('line', 1, event);
        }
        break;
      case monaco.KeyCode.RightArrow:
        if (!modified) {
          this.maybeEscape('char', 1, event);
        }
        break;
      case monaco.KeyCode.Enter:
        if (event.ctrlKey || event.metaKey) {
          this.exitToDocument(event);
        }
        break;
      case monaco.KeyCode.Backspace:
        this.maybeCollapse(event);
        break;
      default:
        break;
    }
  }

  /**
   * Moves the selection out of the fence when the caret is at the corresponding edge, so arrow keys
   * step into the surrounding document rather than stopping at the fence.
   * @param unit Whether the boundary is the fence's edge line or its edge character.
   * @param direction -1 to leave before the fence, 1 to leave after it.
   * @param event The originating key event, consumed when navigation is taken over.
   */
  private maybeEscape(
    unit: 'line' | 'char',
    direction: -1 | 1,
    event: MonacoApi.IKeyboardEvent,
  ): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null = this.editor;
    const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
    const selection: MonacoApi.Selection | null = editor?.getSelection() ?? null;
    const pos: number | undefined = this.getPos();
    if (editor === null || model === null || selection === null || pos === undefined) {
      return;
    }
    if (!selection.isEmpty()) {
      return;
    }
    const position: MonacoApi.Position = selection.getStartPosition();
    const lastLine: number = model.getLineCount();
    // A line is the row on screen, not the model's line: a long line wraps across several rows, and ↑
    // on its second row goes up a row within it. The rows are compared by how far down the editor
    // each is drawn, which Monaco computes from its layout of the wrapped lines.
    const atStart: boolean =
      unit === 'line'
        ? position.lineNumber === 1 &&
          editor.getTopForPosition(1, position.column) === editor.getTopForPosition(1, 1)
        : model.getOffsetAt(position) === 0;
    const atEnd: boolean =
      unit === 'line'
        ? position.lineNumber === lastLine &&
          editor.getTopForPosition(lastLine, position.column) ===
            editor.getTopForPosition(lastLine, model.getLineMaxColumn(lastLine))
        : model.getOffsetAt(position) === model.getValueLength();
    if (direction < 0 ? !atStart : !atEnd) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const target: number = pos + (direction < 0 ? 0 : this.node.nodeSize);
    const nextSelection: Selection = TextSelection.near(
      this.view.state.doc.resolve(target),
      direction,
    );
    this.view.dispatch(this.view.state.tr.setSelection(nextSelection).scrollIntoView());
    this.view.focus();
  }

  /**
   * Takes Undo or Redo from the Edit menu while the fence has the keyboard, running the document's
   * history and telling the menu not to run the platform's role.
   * @param event The menu's offer.
   */
  private onEditingRole(event: CustomEvent<EditingRoleDetail>): void {
    if (!this.dom.contains(this.dom.ownerDocument.activeElement)) {
      return;
    }
    event.preventDefault();
    this.runHistory(event.detail.role === 'undo' ? undo : redo);
  }

  /**
   * Runs the document's undo or redo for an Undo or Redo editing role while the fence has the
   * keyboard, in place of anything else that would take it.
   * @param event The input event the role raised.
   */
  private onHistoryInput(event: InputEvent): void {
    const command: Command | null =
      event.inputType === 'historyUndo' ? undo : event.inputType === 'historyRedo' ? redo : null;
    if (command === null || !this.dom.contains(this.dom.ownerDocument.activeElement)) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.runHistory(command);
  }

  /**
   * Runs the document's undo or redo from inside the fence. The document's change reaches the editor
   * through {@link update}, and its selection through {@link setSelection}; when the step undone or
   * redone was outside the fence, the keyboard goes back to the document, where the caret now is.
   * @param command The history command: `undo` or `redo`.
   */
  private runHistory(command: Command): void {
    if (!this.view.editable) {
      return;
    }
    command(this.view.state, this.view.dispatch);
    const pos: number | undefined = this.getPos();
    const { from, to }: Selection = this.view.state.selection;
    const inside: boolean =
      this.dom.isConnected && pos !== undefined && from > pos && to < pos + this.node.nodeSize;
    if (!inside) {
      this.view.focus();
    }
  }

  /**
   * Exits the fence on mod-enter, placing the selection just after it.
   * @param event The originating key event.
   */
  private exitToDocument(event: MonacoApi.IKeyboardEvent): void {
    const pos: number | undefined = this.getPos();
    if (pos === undefined) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const target: number = pos + this.node.nodeSize;
    const selection: Selection = TextSelection.near(this.view.state.doc.resolve(target), 1);
    this.view.dispatch(this.view.state.tr.setSelection(selection).scrollIntoView());
    this.view.focus();
  }

  /**
   * Collapses the fence to a paragraph when backspace is pressed at the very start of an empty,
   * single-line block, matching how the surrounding editor deletes an empty block.
   * @param event The originating key event.
   */
  private maybeCollapse(event: MonacoApi.IKeyboardEvent): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null = this.editor;
    const model: MonacoApi.editor.ITextModel | null = editor?.getModel() ?? null;
    const selection: MonacoApi.Selection | null = editor?.getSelection() ?? null;
    const pos: number | undefined = this.getPos();
    if (editor === null || model === null || selection === null || pos === undefined) {
      return;
    }
    if (!selection.isEmpty() || model.getOffsetAt(selection.getStartPosition()) > 0) {
      return;
    }
    if (model.getLineCount() >= 2) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const state: EditorState = this.view.state;
    const paragraph: ProseMirrorNode = state.schema.nodes['paragraph'].createChecked(
      {},
      this.node.content,
    );
    const tr: Transaction = state.tr.replaceWith(pos, pos + this.node.nodeSize, paragraph);
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos)));
    this.view.dispatch(tr);
    this.view.focus();
  }

  /**
   * Sizes the fence to its content, so the editor grows and shrinks with the code instead of
   * scrolling within a fixed box.
   */
  private syncHeight(): void {
    const editor: MonacoApi.editor.IStandaloneCodeEditor | null = this.editor;
    if (editor === null) {
      return;
    }
    const height: number = Math.max(MIN_EDITOR_HEIGHT_PX, editor.getContentHeight());
    const host: HTMLElement = editor.getContainerDomNode();
    host.style.height = `${height}px`;
    editor.layout({ width: host.clientWidth, height });
  }

  /**
   * Schedules a teardown of the editor shortly after it loses focus, reverting to the static
   * placeholder, unless focus has since returned to the fence (for example to the language field).
   */
  private scheduleTeardown(): void {
    this.cancelTeardown();
    this.teardownTimer = setTimeout((): void => {
      this.teardownTimer = null;
      // Containment of the fence's own document's active element covers both the editor and the
      // language field, in whichever window the fence is in.
      if (this.dom.contains(this.dom.ownerDocument.activeElement)) {
        return;
      }
      this.disposeEditor();
      this.renderPlaceholder();
    }, TEARDOWN_DELAY_MS);
  }

  /**
   * Cancels a pending teardown, if any.
   */
  private cancelTeardown(): void {
    if (this.teardownTimer !== null) {
      clearTimeout(this.teardownTimer);
      this.teardownTimer = null;
    }
  }

  /**
   * Disposes the live editor and its listeners and model, leaving the body empty for a placeholder.
   */
  private disposeEditor(): void {
    for (const disposer of this.editorDisposers) {
      disposer.dispose();
    }
    this.editorDisposers = [];
    this.editor = null;
  }

  /**
   * Records a new fence language on the node, from which the placeholder, editor language and field
   * are reconciled through {@link update}.
   * @param language The language info-string.
   */
  private setLanguage(language: string): void {
    const pos: number | undefined = this.getPos();
    if (!this.view.editable) {
      this.languageInput.value = this.languageAttr();
      return;
    }
    if (pos === undefined || language === this.languageAttr()) {
      return;
    }
    this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, 'language', language));
  }

  /**
   * Styles an element with the code-editor's configured font — the same family, size and line height
   * the mounted Monaco editor uses — so the placeholder and the editor render the code identically.
   * @param element The element to style (the placeholder).
   */
  private applyCodeFont(element: HTMLElement): void {
    const options: MonacoApi.editor.IStandaloneEditorConstructionOptions =
      this.deps.monaco.getEditorOptions(this.resolvedLanguageId());
    if (typeof options.fontFamily === 'string') {
      element.style.fontFamily = options.fontFamily;
    }
    if (typeof options.fontSize === 'number') {
      element.style.fontSize = `${options.fontSize}px`;
    }
    element.style.lineHeight = String(FENCE_LINE_HEIGHT);
    // A tab as wide as the editor draws it, so a line with tabs wraps where the editor wraps it.
    if (typeof options.tabSize === 'number') {
      element.style.tabSize = String(options.tabSize);
    }
  }

  /**
   * Gets the fence's declared language info-string, or an empty string.
   * @returns Returns the language attribute.
   */
  private languageAttr(): string {
    const language: unknown = this.node.attrs['language'];
    return typeof language === 'string' ? language : '';
  }

  /**
   * Resolves the fence's info-string to a Monaco language identifier.
   * @returns Returns the Monaco language identifier.
   */
  private resolvedLanguageId(): string {
    return this.deps.highlighter.resolveLanguageId(this.languageAttr());
  }
}

/**
 * Carries an arrow key from the text beside a fence into it. The idle fence is an opaque block the
 * browser's own caret cannot enter, so without this Up from the line below a fence went nowhere (or
 * past it); with it, the selection lands at the fence's near end and the fence mounts its editor there.
 * @param view The editor view.
 * @param event The key event.
 * @returns Returns true when the key was handled.
 */
export function enterFenceByArrow(view: EditorView, event: KeyboardEvent): boolean {
  const selection: Selection = view.state.selection;
  const direction: -1 | 1 | undefined = arrowDirection(view, event.key);
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.isComposing ||
    direction === undefined ||
    !(selection instanceof TextSelection) ||
    !selection.empty ||
    selection.$head.parent.type.spec.code === true
  ) {
    return false;
  }
  const edge: 'up' | 'down' | 'left' | 'right' =
    event.key === 'ArrowUp'
      ? 'up'
      : event.key === 'ArrowDown'
        ? 'down'
        : event.key === 'ArrowLeft'
          ? 'left'
          : 'right';
  if (!view.endOfTextblock(edge)) {
    return false;
  }
  const beside: number = direction < 0 ? selection.$head.before() : selection.$head.after();
  const $beside: ResolvedPos = view.state.doc.resolve(beside);
  const fence: ProseMirrorNode | null = direction < 0 ? $beside.nodeBefore : $beside.nodeAfter;
  if (fence?.type.spec.code !== true) {
    return false;
  }
  // Just inside the fence: the end of its code going back, the start going forward.
  const inside: number = direction < 0 ? beside - 1 : beside + 1;
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, inside)).scrollIntoView(),
  );
  return true;
}

/**
 * Builds the Milkdown plugins that register the Monaco `code_block` node view and carry the arrow keys
 * into a fence. Must be used after the Crepe features load so the view overrides (rather than races)
 * their CodeMirror node view via Milkdown's last-registration-wins node-view merge.
 * @param deps The Monaco services the node view needs.
 * @returns Returns the Milkdown plugins.
 */
export function createMonacoCodeBlockPlugin(deps: MonacoCodeBlockDeps): MilkdownPlugin[] {
  return [
    $view(
      codeBlockSchema.node,
      (): NodeViewConstructor =>
        (node: ProseMirrorNode, view: EditorView, getPos: () => number | undefined): NodeView =>
          new MonacoCodeBlockView(node, view, getPos, deps),
    ),
    $prose(
      (): Plugin =>
        new Plugin({
          key: new PluginKey('markdown-fence-entry'),
          props: { handleKeyDown: enterFenceByArrow },
        }),
    ),
  ];
}
