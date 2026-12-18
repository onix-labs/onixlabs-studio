import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import type { Ctx } from '@milkdown/ctx';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { gfm } from '@milkdown/kit/preset/gfm';
import { Slice } from '@milkdown/kit/prose/model';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { NodeSelection, Plugin, type PluginView, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { $prose } from '@milkdown/kit/utils';
import type { $Prose } from '@milkdown/utils';

import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import {
  blockHandleReaches,
  createBlockReorderPlugin,
  describeFailure,
  meantBlock,
} from './block-reorder-plugin';

/**
 * The height each block is laid out at; blocks sit one advance apart.
 */
const blockHeight: number = 80;

/**
 * The distance between one block's top and the next's.
 */
const blockAdvance: number = 100;

/**
 * A pointer position over the top half of the block at the given index.
 */
function aboveMiddleOf(index: number): number {
  return index * blockAdvance + 10;
}

/**
 * The drag payload's one method the plugin calls.
 */
class FakeDataTransfer {
  public dragImages: Element[] = [];

  public setDragImage(image: Element): void {
    this.dragImages.push(image);
  }
}

/**
 * Builds a drag event. jsdom has no DragEvent, and the plugin reads only what a MouseEvent carries.
 */
function dragEvent(type: string, clientY: number, dataTransfer?: FakeDataTransfer): MouseEvent {
  return Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }), {
    dataTransfer,
  });
}

describe('blockReorderPlugin', () => {
  let root: HTMLDivElement;
  let editor: Editor;
  let view: EditorView;
  let declines: { reason: string; failure: string | undefined }[];

  /**
   * Creates a real editor with the plugin over the given markdown.
   */
  async function boot(markdown: string, tables: boolean = false): Promise<void> {
    root = document.body.appendChild(document.createElement('div'));
    declines = [];
    editor = await Editor.make()
      .config((ctx: Ctx): void => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, markdown);
      })
      .use(commonmark)
      .use(tables ? gfm : [])
      .use(
        createBlockReorderPlugin((reason: string, failure?: string): void => {
          declines.push({ reason, failure });
        }),
      )
      .create();
    view = editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));
  }

  /**
   * Lays the blocks out in a column, jsdom having no layout of its own: each element sits one advance
   * below the sibling before it, from its parent's top, and is tall enough to hold its children.
   */
  function layOut(): void {
    /**
     * Places an element, the editor's own element being the origin.
     */
    function topOf(element: Element): number {
      const parent: Element | null = element.parentElement;
      if (element === view.dom || parent === null) {
        return 0;
      }
      return topOf(parent) + Array.from(parent.children).indexOf(element) * blockAdvance;
    }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ): DOMRect {
      const height: number = Math.max(
        blockHeight,
        this.children.length * blockAdvance - (blockAdvance - blockHeight),
      );
      return new DOMRect(16, topOf(this), 400, height);
    });
  }

  /**
   * Finds the document position of the block reached by a path of child indexes.
   */
  function positionOf(...path: readonly number[]): number {
    let node: ProseMirrorNode = view.state.doc;
    let position: number = 0;
    for (const index of path) {
      // A parent's first child starts just inside its opening token, except the document's.
      position += node === view.state.doc ? 0 : 1;
      for (let i: number = 0; i < index; i += 1) {
        position += node.child(i).nodeSize;
      }
      node = node.child(index);
    }
    return position;
  }

  /**
   * Reads the text of each child of the block reached by a path of child indexes.
   */
  function childrenOf(...path: readonly number[]): readonly string[] {
    let node: ProseMirrorNode = view.state.doc;
    for (const index of path) {
      node = node.child(index);
    }
    const texts: string[] = [];
    node.forEach((child: ProseMirrorNode): void => {
      texts.push(child.textContent);
    });
    return texts;
  }

  /**
   * Starts a grip drag of a block the way Crepe's block handle does: the handle is pressed, it selects
   * the block and flags the editor.
   */
  function grip(index: number): void {
    let position: number = 0;
    for (let i: number = 0; i < index; i += 1) {
      position += view.state.doc.child(i).nodeSize;
    }
    gripAt(position);
  }

  /**
   * Starts a grip drag of the node at a document position, which need not be a top-level block. The
   * handle lives outside the editor's own element, so its drag starts outside it.
   */
  function gripAt(position: number): void {
    document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
    view.dom.dataset['dragging'] = 'true';
    Object.assign(view, { dragging: { slice: Slice.empty, move: true } });
    root.dispatchEvent(dragEvent('dragstart', 0));
  }

  /**
   * Reads the top-level blocks' text, in document order.
   */
  function blocks(): readonly string[] {
    const texts: string[] = [];
    view.state.doc.forEach((node: { textContent: string }): void => {
      texts.push(node.textContent);
    });
    return texts;
  }

  /**
   * Finds the block elements carrying a reorder class.
   */
  function marked(className: string): readonly string[] {
    return Array.from(view.dom.querySelectorAll(`.${className}`)).map(
      (element: Element): string => element.textContent,
    );
  }

  /**
   * Determines whether the editor is flagged as mid-reorder.
   */
  function reordering(): boolean {
    return root.querySelector('.cdk-reordering') !== null;
  }

  /**
   * Reads the drag preview, if one is showing.
   */
  function ghost(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>('.cdk-reorder-ghost');
  }

  beforeEach((): void => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
      callback(0);
      return 1;
    });
  });

  afterEach(async (): Promise<void> => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await editor.destroy();
    root.remove();
  });

  // Milkdown's timer watchdogs cannot be cancelled; let them fire before the environment goes.
  afterAll(drainMilkdownTimers);

  describe('the dragging mark', () => {
    it('anEditor_isMarkedAsNotDragging_fromTheStart', async () => {
      await boot('one\n');

      // Crepe's handle writes this on every key press; already there, the first press restyles
      // nothing (#1747).
      expect(view.dom.dataset['dragging']).toBe('false');
    });

    it('anEditorAlreadyMarkedDragging_keepsItsMark', async () => {
      // A plugin ahead of the reorder's marks the editor first, as a drag already under way would.
      const marksDragging: $Prose = $prose(
        (): Plugin =>
          new Plugin({
            view: (marked: EditorView): PluginView => {
              marked.dom.dataset['dragging'] = 'true';
              return {};
            },
          }),
      );
      root = document.body.appendChild(document.createElement('div'));
      declines = [];
      editor = await Editor.make()
        .config((ctx: Ctx): void => {
          ctx.set(rootCtx, root);
          ctx.set(defaultValueCtx, 'one\n');
        })
        .use(commonmark)
        .use(marksDragging)
        .use(createBlockReorderPlugin((): void => undefined))
        .create();
      view = editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));

      expect(view.dom.dataset['dragging']).toBe('true');
    });
  });

  describe('previewing', () => {
    it('dragOver_withoutAGripDrag_leavesTheBlocksAlone', async () => {
      await boot('one\n\ntwo\n');
      layOut();

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(marked('cdk-reorder-shift')).toEqual([]);
      expect(reordering()).toBe(false);
      expect(declines).toEqual([]);
    });

    it('dragOver_ofACaretSelection_doesNotStart', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      view.dom.dataset['dragging'] = 'true';

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(reordering()).toBe(false);
    });

    it('dragOver_withASingleBlock_hasNothingToReorder', async () => {
      await boot('only\n');
      layOut();
      grip(0);

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(0)));

      expect(reordering()).toBe(false);
    });

    it('dragOver_ofABlock_dimsItAndOpensAGapAtTheSlot', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      const over: MouseEvent = dragEvent('dragover', aboveMiddleOf(2));

      view.dom.dispatchEvent(over);

      expect(reordering()).toBe(true);
      expect(marked('cdk-reorder-dragged')).toEqual(['one']);
      expect(marked('cdk-reorder-shift')).toEqual(['two', 'three']);
      const two: Element | undefined = view.dom.children[1];
      // "two" moves up into the slot "one" left.
      expect((two as HTMLElement).style.transform).toBe(`translateY(-${blockAdvance}px)`);
      expect(over.defaultPrevented).toBe(true);
    });
  });

  describe('dropping', () => {
    it('drop_onALaterSlot_movesTheBlockThereAndLeavesACaretInIt', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));

      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(2)));

      expect(blocks()).toEqual(['two', 'one', 'three']);
      expect(view.state.selection).toBeInstanceOf(TextSelection);
      expect(view.state.selection.$from.parent.textContent).toBe('one');
      expect(reordering()).toBe(false);
      expect(marked('cdk-reorder-shift')).toEqual([]);
      expect(view.dragging).toBeNull();
    });

    it('drop_belowEveryBlock_movesItToTheEnd', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', 9000));

      view.dom.dispatchEvent(dragEvent('drop', 9000));

      expect(blocks()).toEqual(['two', 'three', 'one']);
    });

    it('drop_onAnEarlierSlot_movesTheBlockUp', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(2);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(0)));

      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(0)));

      expect(blocks()).toEqual(['three', 'one', 'two']);
    });

    it('drop_backInPlace_changesNothingAndClearsThePreview', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(1);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(1)));

      expect(blocks()).toEqual(['one', 'two']);
      expect(reordering()).toBe(false);
      expect(marked('cdk-reorder-dragged')).toEqual([]);
    });

    it('dragEnd_outsideTheEditor_abandonsTheMove', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      document.dispatchEvent(new Event('dragend'));

      expect(blocks()).toEqual(['one', 'two']);
      expect(reordering()).toBe(false);
      expect(marked('cdk-reorder-dragged')).toEqual([]);
    });

    it('reselection_justAfterADrop_collapsesToACaret', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(2)));

      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));

      expect(view.state.selection.empty).toBe(true);
    });

    it('selection_wellAfterADrop_isTheUsersToKeep', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(2)));
      const dropped: number = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(dropped + 5000);

      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));

      expect(view.state.selection).toBeInstanceOf(NodeSelection);
    });
  });

  describe('the drag preview', () => {
    it('dragStart_ofAGrippedBlock_floatsACloneAtThePointer', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(1);

      document.dispatchEvent(dragEvent('dragstart', aboveMiddleOf(1)));

      expect(ghost()?.textContent).toBe('two');
      expect(ghost()?.style.left).toBe('16px');
      expect(ghost()?.style.width).toBe('400px');
      expect(ghost()?.style.top).toBe('100px');
    });

    it('dragStart_withoutAGrip_showsNoPreview', async () => {
      await boot('one\n\ntwo\n');
      layOut();

      document.dispatchEvent(dragEvent('dragstart', 10));

      expect(ghost()).toBeNull();
    });

    it('dragStart_blanksTheNativeImageWithAPlaceholderThatGoesAway', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(0);
      const transfer: FakeDataTransfer = new FakeDataTransfer();

      document.dispatchEvent(dragEvent('dragstart', 10, transfer));

      const image: Element | undefined = transfer.dragImages[0];
      expect(image?.isConnected).toBe(true);
      await vi.waitFor((): void => {
        expect(image?.isConnected).toBe(false);
      });
    });

    it('drag_movesThePreviewVerticallyOnly_andIgnoresTheBrowsersZero', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(0);
      document.dispatchEvent(dragEvent('dragstart', 10));

      document.dispatchEvent(dragEvent('drag', 250));
      expect(ghost()?.style.top).toBe('240px');

      // Browsers report a final drag at (0, 0) as the pointer is released.
      document.dispatchEvent(dragEvent('drag', 0));
      expect(ghost()?.style.top).toBe('240px');
      expect(ghost()?.style.left).toBe('16px');
    });

    it('drop_removesThePreview', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      document.dispatchEvent(dragEvent('dragstart', 10));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));

      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(2)));

      expect(ghost()).toBeNull();
    });
  });

  describe('mid-flight', () => {
    it('editorDestroyed_duringADrag_removesThePreviewAndSurvivesTheDragEnd', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(0);
      document.dispatchEvent(dragEvent('dragstart', 10));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      await editor.destroy();

      expect(ghost()).toBeNull();
      const errors: ErrorEvent[] = [];
      const collect: (event: ErrorEvent) => void = (event: ErrorEvent): void => {
        errors.push(event);
      };
      window.addEventListener('error', collect);
      document.dispatchEvent(new Event('dragend'));
      window.removeEventListener('error', collect);
      expect(errors).toEqual([]);
      await boot('after\n');
    });

    it('documentShrinks_duringADrag_endsTheDragWithoutThrowing', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(1);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));

      // An agent or the file on disk changes the document while the block is held.
      const size: number = view.state.doc.child(0).nodeSize;
      expect((): void => {
        view.dispatch(view.state.tr.delete(0, size));
      }).not.toThrow();
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(0)));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(0)));

      expect(blocks()).toEqual(['two', 'three']);
      expect(reordering()).toBe(false);
      expect(marked('cdk-reorder-shift')).toEqual([]);
    });

    it('drop_afterTheDocumentChangedMidDrag_isCancelled_notLeftToProseMirror', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(2);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));
      view.dispatch(view.state.tr.insertText('edited ', 1));
      // The next dragover lets the held block go; the drop that follows must not be ProseMirror's.
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));
      const drop: MouseEvent = dragEvent('drop', aboveMiddleOf(1));
      const beyond: (event: Event) => void = vi.fn();
      view.dom.firstElementChild?.addEventListener('drop', beyond);

      view.dom.firstElementChild?.dispatchEvent(drop);

      expect(drop.defaultPrevented).toBe(true);
      expect(beyond).not.toHaveBeenCalled();
      expect(view.dragging).toBeNull();
      expect(blocks()).toEqual(['edited one', 'two', 'three']);
    });

    it('drop_takenByTheReorder_goesNoFurther', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      const beyond: (event: Event) => void = vi.fn();
      const target: Element | undefined = view.dom.children[2];
      target?.addEventListener('drop', beyond);

      target?.dispatchEvent(dragEvent('drop', aboveMiddleOf(2)));

      // A fence's live Monaco editor, under the pointer, would otherwise take the drop as text.
      expect(beyond).not.toHaveBeenCalled();
      expect(blocks()).toEqual(['two', 'one', 'three']);
    });

    it('documentEdited_beforeTheDrop_doesNotMoveABlockToAStalePosition', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(2);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      view.dispatch(view.state.tr.insertText('edited ', 1));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(1)));

      expect(blocks()).toEqual(['edited one', 'two', 'three']);
      expect(reordering()).toBe(false);
    });
  });

  describe('declining', () => {
    it('dragOver_ofABlockAlone_inItsParent_isLeftToTheDropLineAndReportedOnce', async () => {
      await boot('- only\n\nafter\n');
      layOut();
      gripAt(positionOf(0, 0));

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(reordering()).toBe(false);
      expect(declines).toEqual([
        { reason: 'the dragged list_item has no block beside it to pass', failure: undefined },
      ]);
    });

    it('dragOver_withoutASelectedBlock_reportsTheDrift', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      view.dom.dataset['dragging'] = 'true';
      root.dispatchEvent(dragEvent('dragstart', 0));

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(declines.map((decline: { reason: string }): string => decline.reason)).toEqual([
        "no block is selected; Crepe's block handle may no longer select the block it drags",
      ]);
    });

    it('dragOver_whenTheReorderThrows_cleansUpAndReportsOnceForTheDrag', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      const failure: Error = new TypeError('cannot read "secret document text"');
      const dispatch: EditorView['dispatch'] = view.dispatch.bind(view);
      vi.spyOn(view, 'dispatch')
        .mockImplementationOnce((): void => {
          throw failure;
        })
        .mockImplementation(dispatch);

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));

      expect(reordering()).toBe(false);
      expect(marked('cdk-reorder-dragged')).toEqual([]);
      expect(declines.map((decline: { reason: string }): string => decline.reason)).toEqual([
        'the reorder failed while the block was dragged',
      ]);
      expect(declines[0]?.failure).toMatch(/^TypeError\n\s+at /);
      expect(declines[0]?.failure).not.toContain('secret document text');
    });

    it('textDrag_insideTheEditor_isNotReported', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      // ProseMirror's own drag of selected text starts inside the editor, before Crepe flags it.
      view.dom.firstElementChild?.dispatchEvent(dragEvent('dragstart', aboveMiddleOf(0)));
      view.dom.dataset['dragging'] = 'true';

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(reordering()).toBe(false);
      expect(declines).toEqual([]);
    });

    it('describeFailure_ofAnError_keepsItsNameAndFramesButNotItsMessage', () => {
      const error: Error = new RangeError('position 12 in "private words"');

      const described: string = describeFailure(error);

      expect(described.split('\n')[0]).toBe('RangeError');
      expect(described).not.toContain('private words');
    });

    it('describeFailure_ofSomethingElse_namesOnlyItsType', () => {
      expect(describeFailure('the document text')).toBe('string');
    });

    it('nextDrag_afterADecline_isReportedAfresh', async () => {
      await boot('- only\n\nafter\n');
      layOut();
      gripAt(positionOf(0, 0));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      document.dispatchEvent(dragEvent('dragstart', aboveMiddleOf(1)));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(declines.length).toBe(2);
    });

    it('documentChanged_whileHeld_isReported', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(2);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      view.dispatch(view.state.tr.insertText('edited ', 1));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));

      expect(reordering()).toBe(false);
      expect(declines.map((decline: { reason: string }): string => decline.reason)).toEqual([
        'the document changed while the block was held',
      ]);
    });

    it('topLevelDrag_isNotReported', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(0);

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(1)));

      expect(declines).toEqual([]);
    });
  });

  describe('nested blocks', () => {
    it('secondListItem_reordersAmongItsSiblings_withTheGapAndTheDashedSlot', async () => {
      await boot('before\n\n- one\n- two\n- three\n');
      layOut();
      gripAt(positionOf(1, 1));
      // The lower half of the third item: the item goes last.
      const over: MouseEvent = dragEvent('dragover', 360);

      view.dom.dispatchEvent(over);

      expect(reordering()).toBe(true);
      expect(marked('cdk-reorder-dragged')).toEqual(['two']);
      expect(marked('cdk-reorder-shift')).toEqual(['one', 'three']);
      expect(over.defaultPrevented).toBe(true);
      view.dom.dispatchEvent(dragEvent('drop', 360));
      expect(childrenOf(1)).toEqual(['one', 'three', 'two']);
      expect(blocks()[0]).toBe('before');
      expect(view.state.selection.$from.parent.textContent).toBe('two');
      expect(declines).toEqual([]);
    });

    it('firstListItem_dragsTheItem_notTheWholeList', async () => {
      await boot('before\n\n- one\n- two\n- three\n');
      layOut();
      // Milkdown's handle lifts the first item to the list it starts.
      gripAt(positionOf(1));

      expect(view.state.selection.from).toBe(positionOf(1, 0));
      expect((view.state.selection as NodeSelection).node.type.name).toBe('list_item');
      expect(view.dragging?.slice.content.firstChild?.textContent).toBe('one');
      view.dom.dispatchEvent(dragEvent('dragover', 360));
      expect(marked('cdk-reorder-dragged')).toEqual(['one']);
      view.dom.dispatchEvent(dragEvent('drop', 360));
      expect(childrenOf(1)).toEqual(['two', 'three', 'one']);
    });

    it('shiftDrag_ofTheFirstItem_dragsTheWholeList', async () => {
      await boot('before\n\n- one\n- two\n\nafter\n');
      layOut();
      view.dom.dataset['dragging'] = 'true';
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, positionOf(1, 0))),
      );
      Object.assign(view, { dragging: { slice: Slice.empty, move: true } });

      root.dispatchEvent(
        new MouseEvent('dragstart', { bubbles: true, cancelable: true, shiftKey: true }),
      );

      expect(view.state.selection.from).toBe(positionOf(1));
      expect((view.state.selection as NodeSelection).node.type.name).toBe('bullet_list');
    });

    it('keyPressedMidDrag_clearingCrepesMark_stillReorders_untilTheDragEnds', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      // Crepe's block plugin clears its mark on any keydown, Shift included.
      view.dom.dataset['dragging'] = 'false';

      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      expect(reordering()).toBe(true);
      document.dispatchEvent(new Event('dragend'));

      // A later drag that is not the handle's, from outside the window, is left alone.
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      expect(reordering()).toBe(false);
    });

    it('shiftHeldOnTheKeyboard_dragsTheWholeList_untilItIsLetGo', async () => {
      await boot('before\n\n- one\n- two\n\nafter\n');
      layOut();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));

      gripAt(positionOf(1, 0));
      expect((view.state.selection as NodeSelection).node.type.name).toBe('bullet_list');
      document.dispatchEvent(new Event('dragend'));

      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }));
      gripAt(positionOf(1, 0));
      expect((view.state.selection as NodeSelection).node.type.name).toBe('list_item');
    });

    it('shiftHeldAtThePress_dragsTheWholeList_too', async () => {
      await boot('before\n\n- one\n- two\n\nafter\n');
      layOut();
      document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, shiftKey: true }));
      view.dom.dataset['dragging'] = 'true';
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, positionOf(1))),
      );
      Object.assign(view, { dragging: { slice: Slice.empty, move: true } });

      root.dispatchEvent(dragEvent('dragstart', 0));

      expect((view.state.selection as NodeSelection).node.type.name).toBe('bullet_list');
    });

    it('blockInAQuote_reordersInsideTheQuote_andTheFirstMeansItself', async () => {
      await boot('> one\n>\n> two\n\nafter\n');
      layOut();
      gripAt(positionOf(0));

      expect(view.state.selection.from).toBe(positionOf(0, 0));
      // The lower half of the second paragraph.
      view.dom.dispatchEvent(dragEvent('dragover', 160));
      expect(marked('cdk-reorder-dragged')).toEqual(['one']);
      view.dom.dispatchEvent(dragEvent('drop', 160));
      expect(childrenOf(0)).toEqual(['two', 'one']);
    });

    it('listOfOneItem_isDraggedWhole_asATopLevelBlock', async () => {
      await boot('- only\n\nafter\n');
      layOut();
      gripAt(positionOf(0));

      expect(view.state.selection.from).toBe(positionOf(0));
      view.dom.dispatchEvent(dragEvent('dragover', 160));
      view.dom.dispatchEvent(dragEvent('drop', 160));
      expect(blocks()).toEqual(['after', 'only']);
    });

    it('pointerOutsideTheParent_closesTheGap_andLeavesTheLineToCrepe', async () => {
      await boot('before\n\n- one\n- two\n- three\n');
      layOut();
      gripAt(positionOf(1, 1));
      view.dom.dispatchEvent(dragEvent('dragover', 360));
      // Above the list, over the paragraph before it.
      view.dom.dispatchEvent(dragEvent('dragover', 50));

      expect(reordering()).toBe(false);
      expect(marked('cdk-reorder-dragged')).toEqual([]);
      expect(marked('cdk-reorder-shift')).toEqual([]);
      // Back over the list, the reorder takes over again.
      view.dom.dispatchEvent(dragEvent('dragover', 360));
      expect(reordering()).toBe(true);
      expect(marked('cdk-reorder-dragged')).toEqual(['two']);
    });

    it('dropOutsideTheParent_isProseMirrorsMove_andIsReported', async () => {
      await boot('before\n\n- one\n- two\n- three\n');
      layOut();
      gripAt(positionOf(1, 1));
      view.dom.dispatchEvent(dragEvent('dragover', 50));
      const drop: MouseEvent = dragEvent('drop', 50);

      view.dom.dispatchEvent(drop);

      // jsdom's drop carries no data, so ProseMirror's own move does nothing here.
      expect(childrenOf(1)).toEqual(['one', 'two', 'three']);
      expect(reordering()).toBe(false);
      expect(declines.map((decline: { reason: string }): string => decline.reason)).toEqual([
        'the dragged block was dropped outside the block holding it',
      ]);
    });

    it('meantBlock_ofAListItem_isTheItem_withEverythingUnderIt', async () => {
      await boot('- one\n\n  more\n- two\n');
      const item: NodeSelection = NodeSelection.create(view.state.doc, positionOf(0, 0));

      expect(meantBlock(item)).toBe(item);
    });

    it('blockHandleReaches_insideAQuote_butNotInsideATable', async () => {
      await boot('> quoted\n\n| a |\n| - |\n| b |\n', true);
      const quoted: number = positionOf(0, 0) + 1;
      const cell: number = positionOf(1, 0, 0, 0) + 1;

      expect(blockHandleReaches(view.state.doc.resolve(quoted))).toBe(true);
      expect(blockHandleReaches(view.state.doc.resolve(cell))).toBe(false);
    });
  });

  describe('dragging again', () => {
    it('secondDrag_withinHalfASecondOfADrop_isReorderedToo', async () => {
      await boot('one\n\ntwo\n\nthree\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(2)));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(2)));
      expect(blocks()).toEqual(['two', 'one', 'three']);

      // At once, well inside the deselect window the first drop armed.
      grip(2);
      document.dispatchEvent(dragEvent('dragstart', aboveMiddleOf(2)));
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(0)));

      expect(reordering()).toBe(true);
      expect(marked('cdk-reorder-dragged')).toEqual(['three']);
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(0)));
      expect(blocks()).toEqual(['three', 'two', 'one']);
      expect(declines).toEqual([]);
    });

    it('reselection_afterADropWithNoPress_isStillCollapsed', async () => {
      await boot('one\n\ntwo\n');
      layOut();
      grip(0);
      view.dom.dispatchEvent(dragEvent('dragover', aboveMiddleOf(1)));
      view.dom.dispatchEvent(dragEvent('drop', aboveMiddleOf(1)));

      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));

      expect(view.state.selection.empty).toBe(true);
    });
  });
});
