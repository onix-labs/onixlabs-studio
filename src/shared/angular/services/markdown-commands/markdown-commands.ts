import { computed, inject, Service, signal, Signal, WritableSignal } from '@angular/core';
import { Log } from '@shared/angular/services/log/log';

/**
 * Identifies the block type at the markdown editor's current selection. Drives the ribbon's block
 * style field and the {@link MarkdownCommandHandler.setBlockType} command.
 */
export type MarkdownBlockType =
  | 'paragraph'
  | 'blockquote'
  | 'code-block'
  | 'heading-1'
  | 'heading-2'
  | 'heading-3'
  | 'heading-4'
  | 'heading-5'
  | 'heading-6'
  | 'alert-note'
  | 'alert-tip'
  | 'alert-important'
  | 'alert-caution'
  | 'alert-warning';

/**
 * Describes what applies at the markdown editor's selection — its block type, the marks on its text
 * and the lists and quotes around it — so the ribbon and the workspace well's tool strip can show
 * several formats pressed at once (#1604). Derived by `formatStateAt`.
 */
export interface MarkdownFormatState {
  /**
   * Gets the block type of the innermost block holding the whole selection: a heading (with its
   * level), a code block, an alert or a blockquote — or else a paragraph.
   */
  readonly blockType: MarkdownBlockType;

  /**
   * Gets whether the whole selection is inside a blockquote, at any depth — a heading or list in a
   * quote still counts.
   */
  readonly blockquote: boolean;

  /**
   * Gets whether the selection's text is bold.
   */
  readonly bold: boolean;

  /**
   * Gets whether the selection's text is italic.
   */
  readonly italic: boolean;

  /**
   * Gets whether the selection's text is struck through.
   */
  readonly strikethrough: boolean;

  /**
   * Gets whether the selection's text is inline code.
   */
  readonly inlineCode: boolean;

  /**
   * Gets whether the whole selection is inside a bullet list whose item is not a task.
   */
  readonly bulletList: boolean;

  /**
   * Gets whether the whole selection is inside a numbered list.
   */
  readonly orderedList: boolean;

  /**
   * Gets whether the whole selection is inside a task (checkbox) list item.
   */
  readonly taskList: boolean;
}

/**
 * Holds the block type assumed when no editor is active or the selection is plain text.
 */
const DEFAULT_BLOCK_TYPE: MarkdownBlockType = 'paragraph';

/**
 * Holds the format state assumed when no editor is active: a plain paragraph, nothing pressed.
 */
export const PLAIN_FORMAT_STATE: MarkdownFormatState = {
  blockType: DEFAULT_BLOCK_TYPE,
  blockquote: false,
  bold: false,
  italic: false,
  strikethrough: false,
  inlineCode: false,
  bulletList: false,
  orderedList: false,
  taskList: false,
};

/**
 * Compares two format states field by field, so publishing the same state again (every keystroke
 * publishes) does not wake what reads it.
 * @param left The one state.
 * @param right The other state.
 * @returns Returns true when every field matches.
 */
function sameFormat(left: MarkdownFormatState, right: MarkdownFormatState): boolean {
  return (
    left.blockType === right.blockType &&
    left.blockquote === right.blockquote &&
    left.bold === right.bold &&
    left.italic === right.italic &&
    left.strikethrough === right.strikethrough &&
    left.inlineCode === right.inlineCode &&
    left.bulletList === right.bulletList &&
    left.orderedList === right.orderedList &&
    left.taskList === right.taskList
  );
}

/**
 * Describes a heading in the document outline, including its level, text, and the editor position to
 * navigate to. Both ATX (`#`) and setext (underlined) headings are represented uniformly.
 */
export interface OutlineHeading {
  /**
   * Gets a stable identifier for the heading (derived from its document position).
   */
  readonly id: string;

  /**
   * Gets the heading level, from 1 to 6.
   */
  readonly level: number;

  /**
   * Gets the heading's text.
   */
  readonly text: string;

  /**
   * Gets the heading's zero-based ordinal among the document's headings, used to navigate to it.
   */
  readonly index: number;
}

/**
 * Defines the formatting commands the markdown ribbon can invoke on the active markdown editor.
 */
export interface MarkdownCommandHandler {
  /**
   * Cuts the current selection to the clipboard as markdown, preserving its formatting.
   */
  cut(): void;

  /**
   * Cuts the current selection to the clipboard as unformatted plain text.
   */
  cutAsPlaintext(): void;

  /**
   * Copies the current selection to the clipboard as markdown, preserving its formatting.
   */
  copy(): void;

  /**
   * Copies the current selection to the clipboard as unformatted plain text.
   */
  copyAsPlaintext(): void;

  /**
   * Pastes the clipboard contents at the selection, parsing them as markdown.
   */
  paste(): void;

  /**
   * Pastes the clipboard contents at the selection as unformatted plain text.
   */
  pasteAsPlaintext(): void;

  /**
   * Pastes the clipboard contents at the selection as a code block.
   */
  pasteAsCode(): void;

  /**
   * Undoes the last edit.
   */
  undo(): void;

  /**
   * Redoes the last undone edit.
   */
  redo(): void;

  /**
   * Toggles bold (strong) formatting on the selection.
   */
  toggleBold(): void;

  /**
   * Toggles italic (emphasis) formatting on the selection.
   */
  toggleItalic(): void;

  /**
   * Toggles strikethrough formatting on the selection.
   */
  toggleStrikethrough(): void;

  /**
   * Toggles inline code formatting on the selection.
   */
  toggleInlineCode(): void;

  /**
   * Wraps the current block(s) in a bullet (unordered) list.
   */
  toggleBulletList(): void;

  /**
   * Wraps the current block(s) in an ordered (numbered) list.
   */
  toggleOrderedList(): void;

  /**
   * Toggles a task (checkbox) list on the current block(s).
   */
  toggleTaskList(): void;

  /**
   * Inserts a table at the cursor.
   */
  insertTable(rows: number, columns: number): void;

  /**
   * Inserts a horizontal rule (thematic break) at the cursor.
   */
  insertHorizontalRule(): void;

  /**
   * Inserts parsed markdown as block-level content at the cursor, replacing any selection.
   * @param markdown The markdown to parse and insert (for example an image, code fence, or HTML block).
   */
  insertMarkdown(markdown: string): void;

  /**
   * Inserts parsed markdown as inline content at the cursor, replacing any selection. The markdown is
   * parsed and its inline content (such as a link or inline math) is spliced into the current block.
   * @param markdown The inline markdown to parse and insert.
   */
  insertInlineMarkdown(markdown: string): void;

  /**
   * Inserts raw text at the cursor, replacing any selection.
   * @param text The text to insert (for example a Unicode emoji).
   */
  insertText(text: string): void;

  /**
   * Appends parsed markdown as block-level content at the end of the document. Used for content that
   * lives apart from the cursor, such as a footnote definition.
   * @param markdown The markdown to parse and append.
   */
  appendMarkdown(markdown: string): void;

  /**
   * Sets the block type (paragraph, heading, blockquote, code block) of the current block.
   * @param blockType The block type to apply.
   */
  setBlockType(blockType: MarkdownBlockType): void;

  /**
   * Scrolls the editor to the heading with the given ordinal.
   * @param index The heading's zero-based ordinal among the document's headings.
   */
  goToHeading(index: number): void;

  /**
   * Reads the editor's current markdown source, reflecting unsaved edits.
   * @returns Returns the live markdown source.
   */
  readDocument(): string;

  /**
   * Replaces the editor's entire content by parsing the given markdown, as a single undoable edit.
   * @param markdown The new markdown source.
   */
  replaceDocument(markdown: string): void;
}

/**
 * Routes markdown ribbon commands to the active markdown editor and mirrors what applies at the cursor
 * back to the ribbon.
 *
 * The active {@link MarkdownView} registers its handler here; the ribbon controls call the matching
 * method, which forwards to the registered handler (or does nothing when no markdown editor is
 * active). The view publishes what applies at the selection through {@link setActiveFormat} so the
 * ribbon's style field and pressed buttons can follow the cursor.
 */
@Service()
export class MarkdownCommands {
  /**
   * Holds every live markdown editor's command handler, keyed by document id, so the agent — docked
   * to a specific document — can act on that document's editor even when another is active.
   */
  private readonly handlers: Map<string, MarkdownCommandHandler> = new Map<
    string,
    MarkdownCommandHandler
  >();

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the id of the active editor's document, or null when no markdown editor is active.
   */
  private activeId: string | null = null;

  /**
   * Holds the active markdown editor's command handler, or null when no markdown editor is active.
   * Drives the ribbon commands and the mirrored selection/history/outline state.
   */
  private readonly handler: WritableSignal<MarkdownCommandHandler | null> =
    signal<MarkdownCommandHandler | null>(null);

  /**
   * Holds what applies at the active editor's current selection.
   */
  private readonly activeFormatSignal: WritableSignal<MarkdownFormatState> =
    signal<MarkdownFormatState>(PLAIN_FORMAT_STATE, { equal: sameFormat });

  /**
   * Holds whether the active editor has an edit that can be undone.
   */
  private readonly canUndoSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds whether the active editor has an undone edit that can be redone.
   */
  private readonly canRedoSignal: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the active editor's document outline.
   */
  private readonly outlineSignal: WritableSignal<readonly OutlineHeading[]> = signal<
    readonly OutlineHeading[]
  >([]);

  /**
   * Holds the index, within the outline, of the heading the reader is currently at (driven by the
   * editor's scroll position). Drives the Outline panel's active marker.
   */
  private readonly activeHeadingSignal: WritableSignal<number> = signal<number>(0);

  /**
   * Gets a value indicating whether a markdown editor is currently active.
   */
  public readonly hasActiveEditor: Signal<boolean> = computed(
    (): boolean => this.handler() !== null,
  );

  /**
   * Gets what applies at the active editor's current selection: the block type, the marks, and the
   * lists and quotes around it.
   */
  public readonly activeFormat: Signal<MarkdownFormatState> = this.activeFormatSignal.asReadonly();

  /**
   * Gets the block type at the active editor's current selection.
   */
  public readonly activeBlockType: Signal<MarkdownBlockType> = computed(
    (): MarkdownBlockType => this.activeFormatSignal().blockType,
  );

  /**
   * Gets a value indicating whether the active editor has an edit that can be undone.
   */
  public readonly canUndo: Signal<boolean> = this.canUndoSignal.asReadonly();

  /**
   * Gets a value indicating whether the active editor has an undone edit that can be redone.
   */
  public readonly canRedo: Signal<boolean> = this.canRedoSignal.asReadonly();

  /**
   * Gets the active editor's document outline (its headings), or an empty list when no editor is
   * active.
   */
  public readonly outline: Signal<readonly OutlineHeading[]> = this.outlineSignal.asReadonly();

  /**
   * Gets the index, within the outline, of the heading the reader is currently at.
   */
  public readonly activeHeadingIndex: Signal<number> = this.activeHeadingSignal.asReadonly();

  /**
   * Registers a markdown editor's command handler under its document id, marking it the active editor
   * and resetting the tracked format state.
   * @param id The owning document identifier.
   * @param handler The handler to register.
   */
  public register(id: string, handler: MarkdownCommandHandler): void {
    this.log.debug('MarkdownCommands', `Registered markdown editor`, id);
    this.handlers.set(id, handler);
    this.activeId = id;
    this.handler.set(handler);
    this.activeFormatSignal.set(PLAIN_FORMAT_STATE);
    this.canUndoSignal.set(false);
    this.canRedoSignal.set(false);
    this.outlineSignal.set([]);
    this.activeHeadingSignal.set(0);
  }

  /**
   * Marks a document's editor inactive (it lost focus), while keeping its handler registered so the
   * agent can still act on it.
   * @param id The owning document identifier.
   */
  public deactivate(id: string): void {
    if (this.activeId === id) {
      this.clearActive();
    }
  }

  /**
   * Forgets a document's editor entirely (its editor was disposed), removing it as an agent target and
   * clearing the active state when it was the active editor.
   * @param id The owning document identifier.
   */
  public forget(id: string): void {
    this.log.debug('MarkdownCommands', `Forgot markdown editor`, id);
    this.handlers.delete(id);
    if (this.activeId === id) {
      this.clearActive();
    }
  }

  /**
   * Clears the active editor and its mirrored selection/history/outline state.
   */
  private clearActive(): void {
    this.activeId = null;
    this.handler.set(null);
    this.activeFormatSignal.set(PLAIN_FORMAT_STATE);
    this.canUndoSignal.set(false);
    this.canRedoSignal.set(false);
    this.outlineSignal.set([]);
  }

  /**
   * Sets what applies at the active editor's current selection, so the ribbon can reflect the cursor
   * position.
   * @param format The format state at the current selection.
   */
  public setActiveFormat(format: MarkdownFormatState): void {
    this.activeFormatSignal.set(format);
  }

  /**
   * Sets whether the active editor currently has undoable and redoable edits, so the ribbon can
   * enable or disable its Undo and Redo controls.
   * @param canUndo Whether there is an edit that can be undone.
   * @param canRedo Whether there is an undone edit that can be redone.
   */
  public setHistoryState(canUndo: boolean, canRedo: boolean): void {
    this.canUndoSignal.set(canUndo);
    this.canRedoSignal.set(canRedo);
  }

  /**
   * Sets the active editor's document outline, so the Outline panel can reflect the headings.
   * @param outline The headings in document order.
   */
  public setOutline(outline: readonly OutlineHeading[]): void {
    this.outlineSignal.set(outline);
  }

  /**
   * Sets the index of the heading the reader is currently at, so the Outline panel can move its active
   * marker.
   * @param index The active heading's zero-based ordinal among the document's headings.
   */
  public setActiveHeading(index: number): void {
    this.activeHeadingSignal.set(index);
  }

  /**
   * Navigates the active editor to the heading with the given ordinal.
   * @param index The heading's zero-based ordinal among the document's headings.
   */
  public goToHeading(index: number): void {
    this.handler()?.goToHeading(index);
  }

  /**
   * Reads the active markdown editor's current source, including unsaved edits, for the agent to act
   * on. Returns null when no markdown editor is active.
   * @returns Returns the live markdown source, or null.
   */
  public readActiveDocument(): string | null {
    return this.handler()?.readDocument() ?? null;
  }

  /**
   * Reads a specific document's live markdown source, including unsaved edits, for the agent docked to
   * that document. Returns null when no markdown editor is registered for the id.
   * @param id The owning document identifier.
   * @returns Returns the live markdown source, or null.
   */
  public readDocument(id: string): string | null {
    return this.handlers.get(id)?.readDocument() ?? null;
  }

  /**
   * Replaces a specific document's content from the given markdown, for the agent docked to that
   * document. Returns false when no markdown editor is registered for the id.
   * @param id The owning document identifier.
   * @param markdown The new markdown source.
   * @returns Returns true when a markdown editor was registered for the id and updated.
   */
  public replaceDocument(id: string, markdown: string): boolean {
    const handler: MarkdownCommandHandler | undefined = this.handlers.get(id);
    if (handler === undefined) {
      return false;
    }
    handler.replaceDocument(markdown);
    return true;
  }

  /**
   * Replaces the active markdown editor's entire content from the given markdown, for the agent to
   * edit the document. Returns false when no markdown editor is active.
   * @param markdown The new markdown source.
   * @returns Returns true when a markdown editor was available and updated.
   */
  public replaceActiveDocument(markdown: string): boolean {
    const handler: MarkdownCommandHandler | null = this.handler();
    if (handler === null) {
      return false;
    }
    handler.replaceDocument(markdown);
    return true;
  }

  /**
   * Invokes the cut command on the active editor, serialising the selection as markdown.
   */
  public cut(): void {
    this.handler()?.cut();
  }

  /**
   * Invokes the cut-as-plaintext command on the active editor.
   */
  public cutAsPlaintext(): void {
    this.handler()?.cutAsPlaintext();
  }

  /**
   * Invokes the copy command on the active editor, serialising the selection as markdown.
   */
  public copy(): void {
    this.handler()?.copy();
  }

  /**
   * Invokes the copy-as-plaintext command on the active editor.
   */
  public copyAsPlaintext(): void {
    this.handler()?.copyAsPlaintext();
  }

  /**
   * Invokes the paste command on the active editor, parsing the clipboard as markdown.
   */
  public paste(): void {
    this.handler()?.paste();
  }

  /**
   * Invokes the paste-as-plaintext command on the active editor.
   */
  public pasteAsPlaintext(): void {
    this.handler()?.pasteAsPlaintext();
  }

  /**
   * Invokes the paste-as-code command on the active editor.
   */
  public pasteAsCode(): void {
    this.handler()?.pasteAsCode();
  }

  /**
   * Invokes the undo command on the active editor.
   */
  public undo(): void {
    this.handler()?.undo();
  }

  /**
   * Invokes the redo command on the active editor.
   */
  public redo(): void {
    this.handler()?.redo();
  }

  /**
   * Invokes the toggle bold command on the active editor.
   */
  public toggleBold(): void {
    this.handler()?.toggleBold();
  }

  /**
   * Invokes the toggle italic command on the active editor.
   */
  public toggleItalic(): void {
    this.handler()?.toggleItalic();
  }

  /**
   * Invokes the toggle strikethrough command on the active editor.
   */
  public toggleStrikethrough(): void {
    this.handler()?.toggleStrikethrough();
  }

  /**
   * Invokes the toggle inline code command on the active editor.
   */
  public toggleInlineCode(): void {
    this.handler()?.toggleInlineCode();
  }

  /**
   * Invokes the bullet list command on the active editor.
   */
  public toggleBulletList(): void {
    this.handler()?.toggleBulletList();
  }

  /**
   * Invokes the ordered list command on the active editor.
   */
  public toggleOrderedList(): void {
    this.handler()?.toggleOrderedList();
  }

  /**
   * Invokes the task list command on the active editor.
   */
  public toggleTaskList(): void {
    this.handler()?.toggleTaskList();
  }

  /**
   * Invokes the insert table command on the active editor.
   */
  public insertTable(rows: number, columns: number): void {
    this.handler()?.insertTable(rows, columns);
  }

  /**
   * Invokes the insert horizontal rule command on the active editor.
   */
  public insertHorizontalRule(): void {
    this.handler()?.insertHorizontalRule();
  }

  /**
   * Inserts parsed markdown as block-level content at the active editor's cursor.
   * @param markdown The markdown to parse and insert.
   */
  public insertMarkdown(markdown: string): void {
    this.handler()?.insertMarkdown(markdown);
  }

  /**
   * Inserts parsed markdown as inline content at the active editor's cursor.
   * @param markdown The inline markdown to parse and insert.
   */
  public insertInlineMarkdown(markdown: string): void {
    this.handler()?.insertInlineMarkdown(markdown);
  }

  /**
   * Inserts raw text at the active editor's cursor.
   * @param text The text to insert.
   */
  public insertText(text: string): void {
    this.handler()?.insertText(text);
  }

  /**
   * Appends parsed markdown as block-level content at the end of the active editor's document.
   * @param markdown The markdown to parse and append.
   */
  public appendMarkdown(markdown: string): void {
    this.handler()?.appendMarkdown(markdown);
  }

  /**
   * Invokes the set block type command on the active editor.
   * @param blockType The block type to apply.
   */
  public setBlockType(blockType: MarkdownBlockType): void {
    this.handler()?.setBlockType(blockType);
  }
}
