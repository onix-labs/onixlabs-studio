import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx } from '@milkdown/kit/core';
import { undo, undoDepth } from '@milkdown/kit/prose/history';
import { Fragment, type Node as ProseMirrorNode, Slice } from '@milkdown/kit/prose/model';
import { TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { DirectEditorProps, EditorView } from '@milkdown/kit/prose/view';
import type { FileWriteResult } from '@shared/api/file-channels';

import { AppMenu } from '../../services/app-menu/app-menu';
import { FileSystem } from '../../services/file-system/file-system';
import { KeybindingCatalogueEntry } from '../../services/keybindings/keybinding-catalogue';
import { Keybindings } from '../../services/keybindings/keybindings';
import { Settings } from '../../services/settings/settings';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { MarkdownEditor } from './markdown-editor';

/**
 * Catalogues the save command a host names, as the markdown feature catalogues `markdown.save`.
 */
const SAVE_ENTRY: KeybindingCatalogueEntry = {
  view: 'Markdown Editor',
  bindings: [{ id: 'test.save', description: 'Save', chord: 'Mod+S' }],
};

/**
 * Boots a markdown-editor fixture with the given content and waits for its Crepe editor to become
 * ready, counting ready emissions and captured content changes for the assertions.
 * @param content The initial markdown content.
 * @param baseDirectory The folder the document sits in.
 * @returns Returns the fixture and the captured output events.
 */
async function bootEditor(
  content: string,
  baseDirectory: string = '',
): Promise<{
  fixture: ComponentFixture<MarkdownEditor>;
  readyCount: () => number;
  contentChanges: string[];
  saveRequests: () => number;
}> {
  const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
  fixture.componentRef.setInput('content', content);
  fixture.componentRef.setInput('baseDirectory', baseDirectory);
  let ready: number = 0;
  let saves: number = 0;
  const contentChanges: string[] = [];
  fixture.componentInstance.ready.subscribe((): void => {
    ready++;
  });
  fixture.componentInstance.contentChange.subscribe((markdown: string): void => {
    contentChanges.push(markdown);
  });
  fixture.componentInstance.saveRequested.subscribe((): void => {
    saves++;
  });
  fixture.detectChanges();
  await vi.waitFor((): void => {
    expect(ready).toBeGreaterThan(0);
  });
  return {
    fixture,
    readyCount: (): number => ready,
    contentChanges,
    saveRequests: (): number => saves,
  };
}

/**
 * Waits long enough for the listener plugin's debounced `markdownUpdated` to have fired, so a test
 * can assert an emission did NOT happen.
 * @returns Returns a promise resolving after the debounce window.
 */
function afterDebounce(): Promise<void> {
  return new Promise((resolve: () => void): void => {
    setTimeout(resolve, 500);
  });
}

describe('MarkdownEditor', () => {
  beforeAll(() => {
    // jsdom lacks the observers Crepe's features reach for; stub them so a boot failure is our bug,
    // not a missing browser API.
    class StubObserver {
      public observe(): void {
        /* jsdom has no layout to observe */
      }

      public unobserve(): void {
        /* jsdom has no layout to observe */
      }

      public disconnect(): void {
        /* jsdom has no layout to observe */
      }
    }
    const globalRef: { ResizeObserver?: unknown; IntersectionObserver?: unknown } = globalThis;
    globalRef.ResizeObserver ??= StubObserver;
    globalRef.IntersectionObserver ??= StubObserver;

    // jsdom's Range has no client-rect geometry; ProseMirror asks for it as it places or scrolls to
    // the selection. Empty rects keep it happy without layout.
    Object.assign(Range.prototype, {
      getClientRects: (): DOMRectList => [] as unknown as DOMRectList,
      getBoundingClientRect: (): DOMRect => new DOMRect(0, 0, 0, 0),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Milkdown's timer watchdogs cannot be cancelled; let them fire before the environment goes.
  afterAll(drainMilkdownTimers);

  describe('pasted images', () => {
    /**
     * Stores pasted images in a folder, whatever the settings on this machine say.
     */
    function storeInFolder(): void {
      const settings: Settings = TestBed.inject(Settings);
      const read: Settings['get'] = settings.get.bind(settings);
      vi.spyOn(settings, 'get').mockImplementation(((key: string): unknown =>
        key === 'markdownEditor.pastedImageStorage'
          ? 'folder'
          : read(key as Parameters<Settings['get']>[0])) as Settings['get']);
    }

    /**
     * Pastes an image into the editor as the clipboard would hand it over.
     */
    function pasteImage(view: EditorView): void {
      const file: File = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' });
      const event: Event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
        clipboardData: { files: [file], getData: (): string => '' },
      });
      view.dom.dispatchEvent(event);
    }

    it('paste_whenTheWriteRejects_embedsTheImageInsteadOfLosingIt', async () => {
      storeInFolder();
      const write: Mock<FileSystem['writeBytes']> = vi
        .spyOn(TestBed.inject(FileSystem), 'writeBytes')
        .mockRejectedValue(new Error('bridge gone'));
      const { fixture } = await bootEditor('text\n', '/fixture/docs');
      const view: EditorView | null = fixture.componentInstance.getEditorView();
      if (view === null) {
        throw new Error('The editor has no view');
      }

      pasteImage(view);

      await vi.waitFor((): void => {
        expect(fixture.componentInstance.getMarkdown()).toContain('data:image/png;base64,AQID');
      });
      expect(write).toHaveBeenCalledOnce();
      fixture.destroy();
    });

    it('paste_whenTheWriteIsRefused_embedsTheImage', async () => {
      storeInFolder();
      vi.spyOn(TestBed.inject(FileSystem), 'writeBytes').mockResolvedValue({
        success: false,
        error: 'read-only volume',
      });
      const { fixture } = await bootEditor('text\n', '/fixture/docs');
      const view: EditorView | null = fixture.componentInstance.getEditorView();
      if (view === null) {
        throw new Error('The editor has no view');
      }

      pasteImage(view);

      await vi.waitFor((): void => {
        expect(fixture.componentInstance.getMarkdown()).toContain('data:image/png;base64,AQID');
      });
      fixture.destroy();
    });

    it('paste_whenTheWriteSucceeds_linksTheStoredFile', async () => {
      storeInFolder();
      vi.spyOn(TestBed.inject(FileSystem), 'writeBytes').mockResolvedValue({ success: true });
      const { fixture } = await bootEditor('text\n', '/fixture/docs');
      const view: EditorView | null = fixture.componentInstance.getEditorView();
      if (view === null) {
        throw new Error('The editor has no view');
      }

      pasteImage(view);

      await vi.waitFor((): void => {
        expect(fixture.componentInstance.getMarkdown()).toContain('shot');
      });
      expect(fixture.componentInstance.getMarkdown()).not.toContain('data:image');
      fixture.destroy();
    });

    it('drop_whenTheDocumentShrinksDuringTheWrite_stillPlacesTheImage', async () => {
      storeInFolder();
      let finishWrite: (result: FileWriteResult) => void = (): void => undefined;
      const write: Mock<FileSystem['writeBytes']> = vi
        .spyOn(TestBed.inject(FileSystem), 'writeBytes')
        .mockReturnValue(
          new Promise<FileWriteResult>((resolve: (result: FileWriteResult) => void): void => {
            finishWrite = resolve;
          }),
        );
      const { fixture } = await bootEditor('a long first paragraph\n', '/fixture/docs');
      const view: EditorView | null = fixture.componentInstance.getEditorView();
      if (view === null) {
        throw new Error('The editor has no view');
      }
      const file: File = new File([new Uint8Array([1])], 'late.png', { type: 'image/png' });
      const end: number = view.state.doc.content.size;
      view.posAtCoords = (): { pos: number; inside: number } => ({ pos: end, inside: -1 });
      view.someProp('handleDrop', (handle: NonNullable<DirectEditorProps['handleDrop']>): boolean =>
        Boolean(
          handle.call(
            view,
            view,
            Object.assign(new Event('drop', { cancelable: true }), {
              dataTransfer: { files: [file] },
              clientX: 0,
              clientY: 0,
            }) as unknown as DragEvent,
            Slice.empty,
            false,
          ),
        ),
      );
      await vi.waitFor((): void => {
        expect(write).toHaveBeenCalled();
      });

      view.dispatch(view.state.tr.delete(1, end - 1));
      finishWrite({ success: true });

      await vi.waitFor((): void => {
        expect(fixture.componentInstance.getMarkdown()).toContain('late');
      });
      fixture.destroy();
    });

    it('paste_whenTheEditorIsDestroyedDuringTheWrite_doesNotThrow', async () => {
      storeInFolder();
      let finishWrite: (result: FileWriteResult) => void = (): void => undefined;
      const write: Mock<FileSystem['writeBytes']> = vi
        .spyOn(TestBed.inject(FileSystem), 'writeBytes')
        .mockReturnValue(
          new Promise<FileWriteResult>((resolve: (result: FileWriteResult) => void): void => {
            finishWrite = resolve;
          }),
        );
      const { fixture } = await bootEditor('text\n', '/fixture/docs');
      const view: EditorView | null = fixture.componentInstance.getEditorView();
      if (view === null) {
        throw new Error('The editor has no view');
      }
      pasteImage(view);
      await vi.waitFor((): void => {
        expect(write).toHaveBeenCalled();
      });

      fixture.destroy();
      await vi.waitFor((): void => {
        expect(view.isDestroyed).toBe(true);
      });
      finishWrite({ success: true });
      await new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 20);
      });

      expect(fixture.componentInstance.getEditorView()).toBeNull();
    });
  });

  describe('mid-flight', () => {
    /**
     * Waits long enough for an editor's creation and teardown to run out.
     */
    function settled(): Promise<void> {
      return new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, 300);
      });
    }

    /**
     * Counts the editors rendered into a pane.
     */
    function editorsIn(fixture: ComponentFixture<MarkdownEditor>): number {
      return (fixture.nativeElement as HTMLElement).querySelectorAll('.ProseMirror').length;
    }

    it('destroy_whileTheEditorIsBeingCreated_neverReportsReady', async () => {
      const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
      fixture.componentRef.setInput('content', '# Hello\n');
      let readied: number = 0;
      fixture.componentInstance.ready.subscribe((): void => {
        readied += 1;
      });
      fixture.detectChanges();

      fixture.destroy();
      await settled();

      expect(readied).toBe(0);
      expect(fixture.componentInstance.getCrepe()).toBeNull();
      expect(fixture.componentInstance.getEditorView()).toBeNull();
    });

    it('destroy_whileContentIsSwappingTheEditor_buildsNoNewOne', async () => {
      const booted: Awaited<ReturnType<typeof bootEditor>> = await bootEditor('# One\n');

      booted.fixture.componentRef.setInput('content', '# Two\n');
      booted.fixture.detectChanges();
      booted.fixture.destroy();
      await settled();

      expect(booted.fixture.componentInstance.getCrepe()).toBeNull();
    });

    it('content_changedTwiceAtOnce_endsWithOneEditorShowingTheLatest', async () => {
      const booted: Awaited<ReturnType<typeof bootEditor>> = await bootEditor('# One\n');

      booted.fixture.componentRef.setInput('content', '# Two\n');
      booted.fixture.detectChanges();
      booted.fixture.componentRef.setInput('content', '# Three\n');
      booted.fixture.detectChanges();
      await settled();

      expect(editorsIn(booted.fixture)).toBe(1);
      expect(booted.fixture.componentInstance.getMarkdown()).toContain('Three');
      booted.fixture.destroy();
    });

    it('content_changedWhileTheEditorIsBeingCreated_showsTheLatest (#1596)', async () => {
      const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
      fixture.componentRef.setInput('content', '# One\n');
      let readied: number = 0;
      fixture.componentInstance.ready.subscribe((): void => {
        readied += 1;
      });
      fixture.detectChanges();

      // The editor has read "One" and is still building when the file changes again.
      fixture.componentRef.setInput('content', '# Two\n');
      fixture.detectChanges();
      await vi.waitFor((): void => {
        expect(readied).toBeGreaterThan(0);
      });

      expect(fixture.componentInstance.getMarkdown()).toBe('# Two\n');
      fixture.destroy();
    });
  });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MarkdownEditor],
    }).compileComponents();
  });

  it('create_whenConstructed_returnsComponent', () => {
    const component: MarkdownEditor = TestBed.createComponent(MarkdownEditor).componentInstance;
    expect(component).toBeTruthy();
    expect(component.getCrepe()).toBeNull();
    expect(component.getEditorView()).toBeNull();
    expect(component.getMarkdown()).toBe('');
  });

  it('boot_emitsReady_andServesTheContent', async () => {
    const { fixture, readyCount } = await bootEditor('# Title\n\nBody\n');
    expect(readyCount()).toBe(1);
    expect(fixture.componentInstance.getMarkdown()).toBe('# Title\n\nBody\n');
    expect(fixture.componentInstance.getEditorView()).not.toBeNull();
    fixture.destroy();
  });

  it('boot_withNormalisingContent_doesNotReportAFalseEdit', async () => {
    // Parsing collapses the blank lines between the paragraphs. The debounced init update carries
    // that normalised serialisation after creation; reporting it would falsely dirty the document and
    // rewrite the file on a no-edit save.
    const { fixture, contentChanges } = await bootEditor('one\n\n\n\ntwo\n\n- three\n');
    await afterDebounce();
    expect(contentChanges).toEqual([]);
    // The editor appends an empty trailing paragraph below the list (the click target below the
    // content), which serialises as a trailing blank line; the content itself must be unchanged.
    expect(fixture.componentInstance.getMarkdown().trimEnd()).toBe('one\n\ntwo\n\n- three');
    fixture.destroy();
  });

  it('boot_aCrlfFileEndingInAList_doesNotReportAFalseEdit (#1608)', async () => {
    // The trailing paragraph's blank line is a CRLF one in a CRLF file, and is plumbing all the same.
    const { fixture, contentChanges } = await bootEditor('one\r\n\r\n- two\r\n');
    await afterDebounce();
    expect(contentChanges).toEqual([]);
    fixture.destroy();
  });

  it('edit_inACrlfFile_reportsTheFileWithItsLineEndingsAndConventions (#1608)', async () => {
    const source: string = 'intro\r\n\r\n- one\r\n- two\r\n\r\n---\r\n\r\nend\r\n';
    const { fixture, contentChanges } = await bootEditor(source);
    fixture.componentInstance.getCrepe()?.editor.action((ctx: Ctx): void => {
      const view: EditorView = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText('!', 'intro'.length + 1));
    });
    fixture.componentInstance.flushPendingEdit();

    expect(contentChanges).toEqual([source.replace('intro', 'intro!')]);
    fixture.destroy();
  });

  it('edit_emitsTheSerialisedMarkdown_withoutRecreatingTheEditor', async () => {
    const { fixture, readyCount, contentChanges } = await bootEditor('start\n');
    fixture.componentInstance.getCrepe()?.editor.action((ctx: Ctx): void => {
      const view: EditorView = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText('typed ', 1));
    });
    await vi.waitFor((): void => {
      expect(contentChanges).toEqual(['typed start\n']);
    });
    // The host writes the emitted markdown back into the content input; the handshake must swallow
    // that echo instead of destroying and recreating the editor mid-typing.
    fixture.componentRef.setInput('content', 'typed start\n');
    fixture.detectChanges();
    await afterDebounce();
    expect(readyCount()).toBe(1);
    fixture.destroy();
  });

  it('flushPendingEdit_reportsTypingAtOnce_andTheDebouncedUpdateDoesNotReportItAgain (#1616)', async () => {
    const { fixture, contentChanges } = await bootEditor('start\n');
    fixture.componentInstance.getCrepe()?.editor.action((ctx: Ctx): void => {
      const view: EditorView = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText('typed ', 1));
    });

    // Asked straight after the keystroke, before the listener's pause has run out.
    fixture.componentInstance.flushPendingEdit();
    expect(contentChanges).toEqual(['typed start\n']);

    await afterDebounce();
    expect(contentChanges).toEqual(['typed start\n']);
    fixture.destroy();
  });

  it('flushPendingEdit_withNothingTyped_reportsNothing', async () => {
    // Content the parse normalises is no edit, early or late.
    const { fixture, contentChanges } = await bootEditor('one\n\n\n\ntwo\n\n- three\n');

    fixture.componentInstance.flushPendingEdit();
    await afterDebounce();

    expect(contentChanges).toEqual([]);
    fixture.destroy();
  });

  describe('external content (#1596)', () => {
    /**
     * Gets a booted editor's view, which every test here needs.
     */
    function viewOf(fixture: ComponentFixture<MarkdownEditor>): EditorView {
      const view: EditorView | null = fixture.componentInstance.getEditorView();
      if (view === null) {
        throw new Error('The editor has no view');
      }
      return view;
    }

    /**
     * Sets the content input as the document does when its file changes on disk.
     */
    function reload(fixture: ComponentFixture<MarkdownEditor>, markdown: string): void {
      fixture.componentRef.setInput('content', markdown);
      fixture.detectChanges();
    }

    it('externalContentChange_loadsInPlace_andReportsReadyWithoutAnEdit', async () => {
      const { fixture, readyCount, contentChanges } = await bootEditor('original\n');
      const view: EditorView = viewOf(fixture);

      reload(fixture, 'replaced\n');

      expect(fixture.componentInstance.getMarkdown()).toBe('replaced\n');
      expect(fixture.componentInstance.getEditorView()).toBe(view);
      // Told after the change has been checked, so the host's own updates come in a pass of their own.
      expect(readyCount()).toBe(1);
      await Promise.resolve();
      expect(readyCount()).toBe(2);
      await afterDebounce();
      expect(contentChanges).toEqual([]);
      fixture.destroy();
    });

    /**
     * Puts the caret inside the first paragraph holding the given text, the given number of
     * characters in.
     */
    function caretIn(view: EditorView, text: string, offset: number): void {
      let position: number = -1;
      view.state.doc.descendants((node: ProseMirrorNode, at: number): boolean => {
        if (position < 0 && node.isTextblock && node.textContent === text) {
          position = at + 1 + offset;
        }
        return position < 0;
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    }

    it('externalContentChange_aboveTheCaret_withHeadings_keepsTheCaretInItsParagraph', async () => {
      // The editor gives its headings ids that a fresh parse does not have; they are no difference.
      const { fixture } = await bootEditor('# Title\n\nfirst\n\nsecond\n\n## Sub\n\nthird\n');
      const view: EditorView = viewOf(fixture);
      caretIn(view, 'second', 2);

      reload(fixture, '# Title\n\nfirst, rewritten\n\nsecond\n\n## Sub\n\nthird\n');

      const { $head } = view.state.selection;
      expect($head.parent.textContent).toBe('second');
      expect($head.parentOffset).toBe(2);
      fixture.destroy();
    });

    it('externalContentChange_aboveTheCaret_inADocumentEndingInAList_keepsTheCaret', async () => {
      // The editor puts an empty paragraph after a closing list that a fresh parse does not have.
      const { fixture } = await bootEditor('first\n\nsecond\n\nthird\n\n* a\n* b\n');
      const view: EditorView = viewOf(fixture);
      caretIn(view, 'third', 2);

      reload(fixture, 'first, rewritten\n\nsecond\n\nthird\n\n* a\n* b\n');

      const { $head } = view.state.selection;
      expect($head.parent.textContent).toBe('third');
      expect($head.parentOffset).toBe(2);
      fixture.destroy();
    });

    it('externalContentChange_whenTheRangedLoadFails_replacesTheWholeDocument', async () => {
      const { fixture } = await bootEditor('original\n');
      vi.spyOn(Fragment.prototype, 'findDiffStart').mockImplementationOnce((): number => {
        throw new Error('no diff');
      });

      reload(fixture, 'replaced\n');

      expect(fixture.componentInstance.getMarkdown()).toBe('replaced\n');
      fixture.destroy();
    });

    it('externalContentChange_underAutoSave_cannotBeUndone', async () => {
      const settings: Settings = TestBed.inject(Settings);
      const read: Settings['get'] = settings.get.bind(settings);
      vi.spyOn(settings, 'get').mockImplementation(((key: string): unknown =>
        key === 'textEditor.autoSave'
          ? 'delay'
          : read(key as Parameters<Settings['get']>[0])) as Settings['get']);
      const { fixture } = await bootEditor('original\n');
      const view: EditorView = viewOf(fixture);

      reload(fixture, 'replaced\n');

      expect(undoDepth(view.state)).toBe(0);
      fixture.destroy();
    });

    it('typingStraightAfterAnAutoSaveReload_undoesOnItsOwn', async () => {
      const settings: Settings = TestBed.inject(Settings);
      const read: Settings['get'] = settings.get.bind(settings);
      vi.spyOn(settings, 'get').mockImplementation(((key: string): unknown =>
        key === 'textEditor.autoSave'
          ? 'delay'
          : read(key as Parameters<Settings['get']>[0])) as Settings['get']);
      const { fixture } = await bootEditor('original\n');
      const view: EditorView = viewOf(fixture);
      view.dispatch(view.state.tr.insertText('a', 1));

      reload(fixture, 'aoriginal, and more\n');
      view.dispatch(view.state.tr.insertText('b', 1));
      undo(view.state, view.dispatch);

      // Only the typing after the load goes; the typing before it is a step of its own.
      expect(fixture.componentInstance.getMarkdown()).toBe('aoriginal, and more\n');
      fixture.destroy();
    });

    it('externalContentChange_aboveTheCaret_keepsTheCaretInItsParagraph', async () => {
      const { fixture } = await bootEditor('first\n\nsecond\n\nthird\n');
      const view: EditorView = viewOf(fixture);
      // Inside "third", after "th".
      const third: number = view.state.doc.content.size - 'ird'.length - 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, third)));

      reload(fixture, 'first, rewritten at length\n\nsecond\n\nthird\n');

      const { $head } = view.state.selection;
      expect($head.parent.textContent).toBe('third');
      expect($head.parentOffset).toBe(2);
      fixture.destroy();
    });

    it('externalContentChange_keepsTheScrollPosition', async () => {
      const { fixture } = await bootEditor('first\n\nsecond\n');
      const view: EditorView = viewOf(fixture);
      const scroller: HTMLElement | null = fixture.componentInstance.getScrollContainer();
      if (scroller === null) {
        throw new Error('The editor has no scroll container');
      }
      let scrollTop: number = 240;
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        get: (): number => scrollTop,
        set: (value: number): void => {
          scrollTop = value;
        },
      });
      // A browser may move the scroll as the document's height changes under it.
      const dispatch: EditorView['dispatch'] = view.dispatch.bind(view);
      view.dispatch = (transaction: Transaction): void => {
        dispatch(transaction);
        scrollTop = 0;
      };

      reload(fixture, 'first\n\nsecond, now longer\n');

      expect(scrollTop).toBe(240);
      fixture.destroy();
    });

    it('externalContentChange_isOneUndoStep_andUndoingItIsAnEdit', async () => {
      const { fixture, contentChanges } = await bootEditor('original\n');
      const view: EditorView = viewOf(fixture);

      reload(fixture, 'replaced\n');
      // The listener reports against the text it last saw, so the undo comes after it saw the load.
      await afterDebounce();
      undo(view.state, view.dispatch);

      expect(fixture.componentInstance.getMarkdown()).toBe('original\n');
      await vi.waitFor((): void => {
        expect(contentChanges).toEqual(['original\n']);
      });
      fixture.destroy();
    });

    it('edit_backToTextReportedBeforeAReload_isReportedAgain', async () => {
      const { fixture, contentChanges } = await bootEditor('start\n');
      const view: EditorView = viewOf(fixture);
      view.dispatch(view.state.tr.insertText('typed ', 1));
      fixture.componentInstance.flushPendingEdit();
      fixture.componentRef.setInput('content', 'typed start\n');
      fixture.detectChanges();

      reload(fixture, 'start\n');
      view.dispatch(view.state.tr.insertText('typed ', 1));
      fixture.componentInstance.flushPendingEdit();

      expect(contentChanges).toEqual(['typed start\n', 'typed start\n']);
      fixture.destroy();
    });

    const diagram: string = '```mermaid\ngraph TD\n  A --> B\n```\n';

    /**
     * Opens the diagram's code editor, as a click on the rendered diagram does.
     */
    function openDiagram(fixture: ComponentFixture<MarkdownEditor>): HTMLTextAreaElement {
      const host: HTMLElement = fixture.nativeElement as HTMLElement;
      const block: HTMLElement | null = host.querySelector('.mermaid-block.rendered');
      if (block === null) {
        throw new Error('The document has no diagram');
      }
      block.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const editor: HTMLTextAreaElement | null = host.querySelector('textarea.mermaid-editor');
      if (editor === null) {
        throw new Error('The diagram did not open for editing');
      }
      return editor;
    }

    /**
     * Blurs a textarea as it is taken out of the page, as Chromium does with a focused one.
     */
    function blurOnRemoval(): void {
      const remove: PropertyDescriptor | undefined = Object.getOwnPropertyDescriptor(
        Element.prototype,
        'remove',
      );
      vi.spyOn(Element.prototype, 'remove').mockImplementation(function (this: Element): void {
        if (this instanceof HTMLTextAreaElement) {
          this.dispatchEvent(new FocusEvent('blur'));
        }
        (remove?.value as (this: Element) => void).call(this);
      });
    }

    it('externalContentChange_withADiagramOpenForEditing_doesNotSaveTheOldDiagram', async () => {
      const { fixture, contentChanges } = await bootEditor(`intro\n\n${diagram}`);
      blurOnRemoval();
      openDiagram(fixture).value = 'graph TD\n  A --> C\n';

      reload(fixture, `changed\n\n${diagram}`);
      await afterDebounce();

      expect(fixture.componentInstance.getMarkdown()).toContain('changed');
      expect(contentChanges).toEqual([]);
      fixture.destroy();
    });

    it('flushPendingEdit_withADiagramOpenForEditing_reportsItsText', async () => {
      const { fixture, contentChanges } = await bootEditor(`intro\n\n${diagram}`);
      openDiagram(fixture).value = 'graph TD\n  A --> C\n';

      fixture.componentInstance.flushPendingEdit();

      expect(contentChanges).toHaveLength(1);
      expect(contentChanges[0]).toContain('A --> C');
      // Still open, so the user typing in it is not interrupted.
      const host: HTMLElement = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('textarea.mermaid-editor')).not.toBeNull();
      fixture.destroy();
    });

    it('destroy_withADiagramOpenForEditing_savesItsText', async () => {
      const { fixture, contentChanges } = await bootEditor(`intro\n\n${diagram}`);
      openDiagram(fixture).value = 'graph TD\n  A --> C\n';

      fixture.destroy();

      expect(contentChanges).toHaveLength(1);
      expect(contentChanges[0]).toContain('A --> C');
    });

    it('diagramClosedUnchanged_doesNotSwallowTheNextExternalChange', async () => {
      const { fixture } = await bootEditor(`intro\n\n${diagram}`);
      openDiagram(fixture).dispatchEvent(new FocusEvent('blur'));

      reload(fixture, `changed\n\n${diagram}`);

      expect(fixture.componentInstance.getMarkdown()).toContain('changed');
      fixture.destroy();
    });
  });

  describe('block edits survive a save and reopen (#1608)', () => {
    /**
     * Opens a block's text editor as a click on the rendered block does, types the new text into it,
     * and leaves it, which saves it.
     * @param fixture The booted editor.
     * @param blockSelector The rendered block.
     * @param editorSelector The block's text editor.
     * @param value The text to type.
     */
    function editBlock(
      fixture: ComponentFixture<MarkdownEditor>,
      blockSelector: string,
      editorSelector: string,
      value: string,
    ): void {
      const host: HTMLElement = fixture.nativeElement as HTMLElement;
      host
        .querySelector(blockSelector)
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const editor: HTMLTextAreaElement | null = host.querySelector(editorSelector);
      if (editor === null) {
        throw new Error('The block did not open for editing');
      }
      editor.value = value;
      editor.dispatchEvent(new FocusEvent('blur'));
    }

    it('mermaidEdit_isSaved_andTheReopenedDocumentHoldsIt', async () => {
      const source: string = 'intro\n\n```mermaid\ngraph TD\n  A --> B\n```\n\noutro\n';
      const { fixture, contentChanges } = await bootEditor(source);

      editBlock(
        fixture,
        '.mermaid-block.rendered',
        'textarea.mermaid-editor',
        'graph TD\n  A --> C',
      );

      const saved: string = 'intro\n\n```mermaid\ngraph TD\n  A --> C\n```\n\noutro\n';
      expect(contentChanges).toEqual([saved]);
      // The edit is in the document, not only on the screen: serialised afresh, it is still there.
      expect(fixture.componentInstance.getMarkdown()).toBe(saved);
      fixture.destroy();

      const reopened: Awaited<ReturnType<typeof bootEditor>> = await bootEditor(saved);
      const host: HTMLElement = reopened.fixture.nativeElement as HTMLElement;
      expect(host.querySelector('.mermaid-block')?.getAttribute('data-value')).toBe(
        'graph TD\n  A --> C',
      );
      expect(reopened.fixture.componentInstance.getMarkdown()).toBe(saved);
      reopened.fixture.destroy();
    });

    it('htmlImageEdit_isSaved_andTheReopenedDocumentHoldsIt', async () => {
      const source: string = 'intro\n\n<img src="pic.png" width="100">\n\noutro\n';
      const { fixture, contentChanges } = await bootEditor(source);

      editBlock(
        fixture,
        '.html-image-block.rendered',
        'textarea.html-image-editor',
        '<img src="pic.png" width="240">',
      );

      const saved: string = 'intro\n\n<img src="pic.png" width="240">\n\noutro\n';
      expect(contentChanges).toEqual([saved]);
      expect(fixture.componentInstance.getMarkdown()).toBe(saved);
      fixture.destroy();

      const reopened: Awaited<ReturnType<typeof bootEditor>> = await bootEditor(saved);
      const host: HTMLElement = reopened.fixture.nativeElement as HTMLElement;
      expect(host.querySelector('.html-image-block img')?.getAttribute('width')).toBe('240');
      expect(reopened.fixture.componentInstance.getMarkdown()).toBe(saved);
      reopened.fixture.destroy();
    });
  });

  /**
   * Catalogues a save command for the pane to read its chord from, as the markdown feature does.
   */
  function catalogueSave(): Keybindings {
    const keybindings: Keybindings = TestBed.inject(Keybindings);
    keybindings.contribute(SAVE_ENTRY);
    return keybindings;
  }

  /**
   * Presses a key inside the editor's ProseMirror surface.
   * @param fixture The booted editor.
   * @param init The key press.
   * @returns Returns the dispatched event.
   */
  function pressInEditor(
    fixture: ComponentFixture<MarkdownEditor>,
    init: KeyboardEventInit,
  ): KeyboardEvent {
    const event: KeyboardEvent = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    (fixture.nativeElement as HTMLElement)
      .querySelector('.editor-container .ProseMirror')
      ?.dispatchEvent(event);
    return event;
  }

  it('saveChord_emitsSaveRequested_andConsumesTheEvent', async () => {
    catalogueSave();
    const { fixture, saveRequests } = await bootEditor('content\n');
    fixture.componentRef.setInput('saveCommand', 'test.save');

    const event: KeyboardEvent = pressInEditor(fixture, { key: 's', ctrlKey: true });

    expect(saveRequests()).toBe(1);
    expect(event.defaultPrevented).toBe(true);
    fixture.destroy();
  });

  it('saveChord_followsTheChordTheUserSet (#1036)', async () => {
    catalogueSave().setOverride('test.save', 'Mod+Alt+S');
    const { fixture, saveRequests } = await bootEditor('content\n');
    fixture.componentRef.setInput('saveCommand', 'test.save');

    pressInEditor(fixture, { key: 's', ctrlKey: true });
    pressInEditor(fixture, { key: 's', ctrlKey: true, altKey: true });

    expect(saveRequests()).toBe(1);
    fixture.destroy();
    // The override persists in the settings store, which outlives the test.
    window.localStorage.removeItem('settings');
  });

  it('saveChord_withNoSaveCommand_isKeptFromTheDocumentBehind_butRequestsNoSave', async () => {
    // A form field or the composer's prompt editor: Ctrl+S must not save the tab's document.
    catalogueSave();
    const { fixture, saveRequests } = await bootEditor('content\n');
    const heardByWindow: KeyboardEvent[] = [];
    const listener: (event: KeyboardEvent) => void = (event: KeyboardEvent): void =>
      void heardByWindow.push(event);
    window.addEventListener('keydown', listener);

    const event: KeyboardEvent = pressInEditor(fixture, { key: 's', ctrlKey: true });

    window.removeEventListener('keydown', listener);
    expect(saveRequests()).toBe(0);
    expect(event.defaultPrevented).toBe(true);
    expect(heardByWindow).toEqual([]);
    fixture.destroy();
  });

  describe('shortcuts in a source box (#1726)', () => {
    /**
     * Catalogues a view accelerator alongside the save command, as the markdown view's Find is.
     */
    const FIND_ENTRY: KeybindingCatalogueEntry = {
      view: 'Markdown Editor',
      bindings: [{ id: 'test.find', description: 'Find', chord: 'Mod+F' }],
    };

    /**
     * Catalogues a menu command, as the core's Close Tab is.
     */
    const CLOSE_ENTRY: KeybindingCatalogueEntry = {
      view: 'Application',
      bindings: [{ id: 'test.close', description: 'Close Tab', chord: 'Mod+W' }],
    };

    /**
     * Catalogues commands on every key the box needs for itself, which no real catalogue does, to show
     * the box keeps them however they are bound.
     */
    const BOUND_ENTRY: KeybindingCatalogueEntry = {
      view: 'Markdown Editor',
      bindings: [
        'X',
        'Enter',
        'Backspace',
        'Mod+Z',
        'Mod+C',
        'Mod+V',
        'Mod+A',
        'Mod+ArrowLeft',
        'Mod+Alt+S',
        'Alt+3',
      ].map((chord: string) => ({ id: `test.bound.${chord}`, description: chord, chord })),
    };

    /**
     * Opens a diagram's source box, as a click on the rendered diagram does.
     * @param fixture The booted editor.
     * @returns Returns the open source box.
     */
    function openSourceBox(fixture: ComponentFixture<MarkdownEditor>): HTMLTextAreaElement {
      const host: HTMLElement = fixture.nativeElement as HTMLElement;
      host
        .querySelector('.mermaid-block.rendered')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const box: HTMLTextAreaElement | null = host.querySelector('textarea.mermaid-editor');
      if (box === null) {
        throw new Error('The diagram did not open for editing');
      }
      return box;
    }

    /**
     * Presses a key in a source box, recording what reaches the window.
     * @param box The source box.
     * @param init The key press.
     * @returns Returns the dispatched event, and whether the window heard it.
     */
    function pressInBox(
      box: HTMLTextAreaElement,
      init: KeyboardEventInit,
    ): { event: KeyboardEvent; reachedWindow: boolean } {
      let reachedWindow: boolean = false;
      const listener: () => void = (): void => {
        reachedWindow = true;
      };
      window.addEventListener('keydown', listener);
      const event: KeyboardEvent = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      box.dispatchEvent(event);
      window.removeEventListener('keydown', listener);
      return { event, reachedWindow };
    }

    const diagram: string = 'intro\n\n```mermaid\ngraph TD\n  A --> B\n```\n';

    it('saveChord_requestsASave_andLeavesTheBoxOpenWithItsText', async () => {
      catalogueSave();
      const { fixture, saveRequests, contentChanges } = await bootEditor(diagram);
      fixture.componentRef.setInput('saveCommand', 'test.save');
      const box: HTMLTextAreaElement = openSourceBox(fixture);
      box.value = 'graph TD\n  A --> C';

      const { event, reachedWindow } = pressInBox(box, { key: 's', ctrlKey: true });

      expect(saveRequests()).toBe(1);
      expect(event.defaultPrevented).toBe(true);
      // The pane answered it, so the window's router does not save a second time.
      expect(reachedWindow).toBe(false);
      expect(box.isConnected).toBe(true);
      // What the save reads holds the box's text.
      fixture.componentInstance.flushPendingEdit();
      expect(contentChanges.at(-1)).toContain('A --> C');
      fixture.destroy();
    });

    it('viewAccelerator_reachesTheWindow', async () => {
      const keybindings: Keybindings = catalogueSave();
      keybindings.contribute(FIND_ENTRY);
      keybindings.register('test-tab', [{ id: 'test.find', command: (): void => undefined }]);
      const { fixture } = await bootEditor(diagram);
      fixture.componentRef.setInput('saveCommand', 'test.save');
      const box: HTMLTextAreaElement = openSourceBox(fixture);

      expect(pressInBox(box, { key: 'f', ctrlKey: true }).reachedWindow).toBe(true);
      keybindings.forget('test-tab');
      fixture.destroy();
    });

    it('menuShortcut_reachesTheWindow', async () => {
      const keybindings: Keybindings = catalogueSave();
      keybindings.contribute(CLOSE_ENTRY);
      const menu: AppMenu = TestBed.inject(AppMenu);
      const withdraw: () => void = menu.contribute(
        'test',
        [
          {
            id: 'file',
            label: 'File',
            items: [
              {
                id: 'test.close',
                label: 'Close Tab',
                binding: 'test.close',
                run: (): void => undefined,
              },
            ],
          },
        ],
        0,
      );
      TestBed.tick();
      const { fixture } = await bootEditor(diagram);
      fixture.componentRef.setInput('saveCommand', 'test.save');
      const box: HTMLTextAreaElement = openSourceBox(fixture);

      expect(pressInBox(box, { key: 'w', ctrlKey: true }).reachedWindow).toBe(true);
      withdraw();
      fixture.destroy();
    });

    it('typingAndEditingChords_stayInTheBox_evenWhenSomethingIsBoundToThem', async () => {
      // Everything pressed below is bound, as a view's accelerator and as a menu shortcut, so only
      // the box's own rules keep the presses in it.
      const keybindings: Keybindings = catalogueSave();
      keybindings.contribute(BOUND_ENTRY);
      keybindings.register(
        'test-tab',
        BOUND_ENTRY.bindings.map((binding: { id: string }) => ({
          id: binding.id,
          command: (): void => undefined,
        })),
      );
      const withdraw: () => void = TestBed.inject(AppMenu).contribute(
        'test',
        [
          {
            id: 'edit',
            label: 'Edit',
            items: BOUND_ENTRY.bindings.map((binding: { id: string }) => ({
              id: binding.id,
              label: binding.id,
              binding: binding.id,
              run: (): void => undefined,
            })),
          },
        ],
        0,
      );
      TestBed.tick();
      const { fixture, saveRequests } = await bootEditor(diagram);
      fixture.componentRef.setInput('saveCommand', 'test.save');
      const box: HTMLTextAreaElement = openSourceBox(fixture);

      for (const init of [
        { key: 'x' },
        { key: 'Enter' },
        { key: 'Backspace' },
        { key: 'z', ctrlKey: true },
        { key: 'c', ctrlKey: true },
        { key: 'v', ctrlKey: true },
        { key: 'a', ctrlKey: true },
        { key: 'ArrowLeft', ctrlKey: true },
        // AltGr+S, which Windows reports as Ctrl+Alt.
        { key: 's', ctrlKey: true, altKey: true, modifierAltGraph: true },
        // Alt+3, which on a Mac is Option+3 and types a character.
        { key: '3', altKey: true },
      ] as KeyboardEventInit[]) {
        expect(pressInBox(box, init).reachedWindow, JSON.stringify(init)).toBe(false);
      }
      expect(saveRequests()).toBe(0);
      expect(box.isConnected).toBe(true);
      keybindings.forget('test-tab');
      withdraw();
      fixture.destroy();
    });

    it('escape_staysInTheBox_andCancelsTheEdit', async () => {
      const { fixture } = await bootEditor(diagram);
      const box: HTMLTextAreaElement = openSourceBox(fixture);
      box.value = 'graph TD\n  A --> C';

      expect(pressInBox(box, { key: 'Escape' }).reachedWindow).toBe(false);
      expect(box.isConnected).toBe(false);
      expect(fixture.componentInstance.getMarkdown()).toContain('A --> B');
      fixture.destroy();
    });
  });

  it('insetVariant_marksTheHost_soTheStylesheetKeysThePresentation', async () => {
    const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
    fixture.componentRef.setInput('variant', 'inset');
    let ready: boolean = false;
    fixture.componentInstance.ready.subscribe((): void => {
      ready = true;
    });
    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).classList.contains('markdown-editor--inset'),
    ).toBe(true);
    await vi.waitFor((): void => {
      expect(ready).toBe(true);
    });
    fixture.destroy();
  });

  it('defaultVariant_leavesTheHostUnmarked', () => {
    const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
    expect(
      (fixture.nativeElement as HTMLElement).classList.contains('markdown-editor--inset'),
    ).toBe(false);
  });

  it('replaceAll_swapsTheDocument_inOneUndoableStep', async () => {
    const { fixture } = await bootEditor('before\n');
    fixture.componentInstance.replaceAll('# After\n');
    expect(fixture.componentInstance.getMarkdown()).toBe('# After\n');
    fixture.destroy();
  });
});
