import { TestBed } from '@angular/core/testing';

import {
  MarkdownCommandHandler,
  MarkdownCommands,
  MarkdownFormatState,
  PLAIN_FORMAT_STATE,
} from './markdown-commands';

/**
 * Builds a command handler whose every method records that it was invoked.
 * @param calls The set that records invoked method names.
 * @returns Returns the recording handler.
 */
function recordingHandler(calls: Set<string>): MarkdownCommandHandler {
  return {
    cut: (): void => void calls.add('cut'),
    cutAsPlaintext: (): void => void calls.add('cutAsPlaintext'),
    copy: (): void => void calls.add('copy'),
    copyAsPlaintext: (): void => void calls.add('copyAsPlaintext'),
    paste: (): void => void calls.add('paste'),
    pasteAsPlaintext: (): void => void calls.add('pasteAsPlaintext'),
    pasteAsCode: (): void => void calls.add('pasteAsCode'),
    undo: (): void => void calls.add('undo'),
    redo: (): void => void calls.add('redo'),
    toggleBold: (): void => void calls.add('toggleBold'),
    toggleItalic: (): void => void calls.add('toggleItalic'),
    toggleStrikethrough: (): void => void calls.add('toggleStrikethrough'),
    toggleInlineCode: (): void => void calls.add('toggleInlineCode'),
    toggleBulletList: (): void => void calls.add('toggleBulletList'),
    toggleOrderedList: (): void => void calls.add('toggleOrderedList'),
    toggleTaskList: (): void => void calls.add('toggleTaskList'),
    insertTable: (): void => void calls.add('insertTable'),
    insertHorizontalRule: (): void => void calls.add('insertHorizontalRule'),
    insertMarkdown: (): void => void calls.add('insertMarkdown'),
    insertInlineMarkdown: (): void => void calls.add('insertInlineMarkdown'),
    insertText: (): void => void calls.add('insertText'),
    appendMarkdown: (): void => void calls.add('appendMarkdown'),
    setBlockType: (): void => void calls.add('setBlockType'),
    goToHeading: (): void => void calls.add('goToHeading'),
    readDocument: (): string => {
      calls.add('readDocument');
      return '# Document';
    },
    replaceDocument: (): void => void calls.add('replaceDocument'),
  };
}

describe('MarkdownCommands', () => {
  let commands: MarkdownCommands;

  beforeEach(() => {
    commands = TestBed.inject(MarkdownCommands);
  });

  it('hasActiveEditor_whenNoHandlerRegistered_returnsFalse', () => {
    expect(commands.hasActiveEditor()).toBe(false);
  });

  it('register_whenHandlerRegistered_marksEditorActive', () => {
    commands.register('doc-1', recordingHandler(new Set<string>()));
    expect(commands.hasActiveEditor()).toBe(true);
  });

  it('toggleBold_whenHandlerRegistered_forwardsToHandler', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    commands.toggleBold();
    expect(calls.has('toggleBold')).toBe(true);
  });

  it('toggleBold_whenNoHandlerRegistered_doesNothing', () => {
    expect((): void => commands.toggleBold()).not.toThrow();
  });

  it('clipboardCommands_whenHandlerRegistered_forwardToHandler', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    commands.cut();
    commands.cutAsPlaintext();
    commands.copy();
    commands.copyAsPlaintext();
    commands.paste();
    commands.pasteAsPlaintext();
    commands.pasteAsCode();
    expect(calls.has('cut')).toBe(true);
    expect(calls.has('cutAsPlaintext')).toBe(true);
    expect(calls.has('copy')).toBe(true);
    expect(calls.has('copyAsPlaintext')).toBe(true);
    expect(calls.has('paste')).toBe(true);
    expect(calls.has('pasteAsPlaintext')).toBe(true);
    expect(calls.has('pasteAsCode')).toBe(true);
  });

  it('clipboardCommands_whenNoHandlerRegistered_doNothing', () => {
    expect((): void => commands.cut()).not.toThrow();
    expect((): void => commands.cutAsPlaintext()).not.toThrow();
    expect((): void => commands.copy()).not.toThrow();
    expect((): void => commands.copyAsPlaintext()).not.toThrow();
    expect((): void => commands.paste()).not.toThrow();
    expect((): void => commands.pasteAsPlaintext()).not.toThrow();
    expect((): void => commands.pasteAsCode()).not.toThrow();
  });

  it('insertCommands_whenHandlerRegistered_forwardToHandler', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    commands.insertMarkdown('![](x)');
    commands.insertInlineMarkdown('[a](b)');
    commands.insertText('🙂');
    commands.appendMarkdown('[^1]: note');
    expect(calls.has('insertMarkdown')).toBe(true);
    expect(calls.has('insertInlineMarkdown')).toBe(true);
    expect(calls.has('insertText')).toBe(true);
    expect(calls.has('appendMarkdown')).toBe(true);
  });

  it('insertCommands_whenNoHandlerRegistered_doNothing', () => {
    expect((): void => commands.insertMarkdown('x')).not.toThrow();
    expect((): void => commands.insertInlineMarkdown('x')).not.toThrow();
    expect((): void => commands.insertText('x')).not.toThrow();
    expect((): void => commands.appendMarkdown('x')).not.toThrow();
  });

  it('historyCommands_whenHandlerRegistered_forwardToHandler', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    commands.undo();
    commands.redo();
    expect(calls.has('undo')).toBe(true);
    expect(calls.has('redo')).toBe(true);
  });

  it('toggleTaskList_whenHandlerRegistered_forwardsToHandler', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    commands.toggleTaskList();
    expect(calls.has('toggleTaskList')).toBe(true);
  });

  it('historyCommands_whenNoHandlerRegistered_doNothing', () => {
    expect((): void => commands.undo()).not.toThrow();
    expect((): void => commands.redo()).not.toThrow();
  });

  it('deactivate_whenActiveDocument_clearsActiveEditor', () => {
    const handler: MarkdownCommandHandler = recordingHandler(new Set<string>());
    commands.register('doc-1', handler);
    commands.deactivate('doc-1');
    expect(commands.hasActiveEditor()).toBe(false);
  });

  it('deactivate_whenDifferentDocument_keepsActiveEditor', () => {
    commands.register('doc-1', recordingHandler(new Set<string>()));
    commands.deactivate('doc-2');
    expect(commands.hasActiveEditor()).toBe(true);
  });

  it('readDocument_readsTheGivenDocumentRegardlessOfWhichIsActive', () => {
    commands.register('doc-1', recordingHandler(new Set<string>()));
    commands.register('doc-2', recordingHandler(new Set<string>())); // doc-2 active
    expect(commands.readDocument('doc-1')).toBe('# Document');
  });

  it('replaceDocument_whenDocumentForgotten_returnsFalse', () => {
    commands.register('doc-1', recordingHandler(new Set<string>()));
    commands.forget('doc-1');
    expect(commands.replaceDocument('doc-1', '# New')).toBe(false);
  });

  it('setHistoryState_whenCalled_updatesCanUndoAndCanRedo', () => {
    commands.setHistoryState(true, false);
    expect(commands.canUndo()).toBe(true);
    expect(commands.canRedo()).toBe(false);
  });

  it('register_whenHandlerRegistered_resetsHistoryState', () => {
    commands.setHistoryState(true, true);
    commands.register('doc-1', recordingHandler(new Set<string>()));
    expect(commands.canUndo()).toBe(false);
    expect(commands.canRedo()).toBe(false);
  });

  it('setOutline_whenCalled_updatesOutline', () => {
    commands.setOutline([{ id: 'heading-1', level: 1, text: 'Intro', index: 0 }]);
    expect(commands.outline().length).toBe(1);
    expect(commands.outline()[0].text).toBe('Intro');
  });

  it('goToHeading_whenHandlerRegistered_forwardsToHandler', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    commands.goToHeading(12);
    expect(calls.has('goToHeading')).toBe(true);
  });

  it('readActiveDocument_whenHandlerRegistered_returnsTheLiveSource', () => {
    commands.register('doc-1', recordingHandler(new Set<string>()));
    expect(commands.readActiveDocument()).toBe('# Document');
  });

  it('readActiveDocument_whenNoHandlerRegistered_returnsNull', () => {
    expect(commands.readActiveDocument()).toBeNull();
  });

  it('replaceActiveDocument_whenHandlerRegistered_forwardsAndReportsTrue', () => {
    const calls: Set<string> = new Set<string>();
    commands.register('doc-1', recordingHandler(calls));
    expect(commands.replaceActiveDocument('# New')).toBe(true);
    expect(calls.has('replaceDocument')).toBe(true);
  });

  it('replaceActiveDocument_whenNoHandlerRegistered_reportsFalse', () => {
    expect(commands.replaceActiveDocument('# New')).toBe(false);
  });

  it('register_whenHandlerRegistered_resetsOutline', () => {
    commands.setOutline([{ id: 'heading-1', level: 1, text: 'Intro', index: 0 }]);
    commands.register('doc-1', recordingHandler(new Set<string>()));
    expect(commands.outline().length).toBe(0);
  });

  it('setActiveHeading_whenCalled_updatesTheActiveHeadingIndex', () => {
    commands.setActiveHeading(3);
    expect(commands.activeHeadingIndex()).toBe(3);
  });

  it('register_whenHandlerRegistered_resetsActiveHeadingToZero', () => {
    commands.setActiveHeading(3);
    commands.register('doc-1', recordingHandler(new Set<string>()));
    expect(commands.activeHeadingIndex()).toBe(0);
  });

  it('setActiveFormat_whenCalled_updatesTheFormatAndItsBlockType', () => {
    commands.setActiveFormat({ ...PLAIN_FORMAT_STATE, blockType: 'heading-2', bold: true });
    expect(commands.activeBlockType()).toBe('heading-2');
    expect(commands.activeFormat().bold).toBe(true);
  });

  it('setActiveFormat_withAnEqualState_keepsTheSameValue', () => {
    commands.setActiveFormat({ ...PLAIN_FORMAT_STATE, orderedList: true });
    const before: MarkdownFormatState = commands.activeFormat();

    commands.setActiveFormat({ ...PLAIN_FORMAT_STATE, orderedList: true });

    expect(commands.activeFormat()).toBe(before);
  });

  it('register_whenHandlerRegistered_resetsTheFormatToAPlainParagraph', () => {
    commands.setActiveFormat({ ...PLAIN_FORMAT_STATE, blockType: 'heading-2', italic: true });
    commands.register('doc-1', recordingHandler(new Set<string>()));
    expect(commands.activeFormat()).toEqual(PLAIN_FORMAT_STATE);
  });
});
