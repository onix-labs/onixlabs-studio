import type { Ctx } from '@milkdown/ctx';
import { dropIndicatorConfig } from '@milkdown/kit/plugin/cursor';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { NodeSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { DEFAULT_CREPE_BEHAVIOUR } from './create-studio-crepe';

/**
 * A stand-in for a drag's data, holding only what Crepe's block handle writes to it.
 */
class FakeDataTransfer {
  public effectAllowed: string = 'none';

  public readonly data: Map<string, string> = new Map<string, string>();

  public clearData(): void {
    this.data.clear();
  }

  public setData(format: string, value: string): void {
    this.data.set(format, value);
  }

  public setDragImage(): void {
    /* jsdom draws no drag image */
  }
}

/**
 * Builds a drag event carrying a stand-in for its data, which jsdom's events lack.
 * @param type The event's type.
 * @returns Returns the event.
 */
function dragEvent(type: string): Event {
  const event: Event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: new FakeDataTransfer() });
  return event;
}

// Canaries for what Studio leans on inside Crepe and its plugins without an API to hold it to (#1609).
// Each fails loudly, naming the thing that moved, when a Dependabot bump changes it — rather than the
// feature built on it quietly breaking in the running app.
describe('Crepe vendor contract', () => {
  let editor: BootedCrepe | null = null;

  /**
   * Boots the editor for one canary, disposed of after it.
   * @param markdown The document.
   * @returns Returns the editor.
   */
  async function boot(
    markdown: string,
    options: Parameters<typeof bootStudioCrepe>[1] = {},
  ): Promise<BootedCrepe> {
    editor = await bootStudioCrepe(markdown, options);
    return editor;
  }

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'elementFromPoint');
    await editor?.dispose();
    editor = null;
  });

  afterAll(drainMilkdownTimers);

  it('cursorFeature_namesItsDropIndicator_crepeDropCursor_whichTheReorderStylesheetHides', async () => {
    const { crepe }: BootedCrepe = await boot('text\n');

    const className: string | undefined = crepe.editor.action(
      (ctx: Ctx): string | undefined => ctx.get(dropIndicatorConfig.key).class,
    );

    expect(className, '_milkdown.scss hides .crepe-drop-cursor while a block is reordered').toBe(
      'crepe-drop-cursor',
    );
  });

  it('virtualCursor_staysOff_soStudiosCaretPluginIsTheOnlyCaret', async () => {
    const { view }: BootedCrepe = await boot('text\n', {
      behaviour: { ...DEFAULT_CREPE_BEHAVIOUR, cursorBlinking: 'blink' },
    });

    expect(
      view.dom.classList.contains('virtual-cursor-enabled'),
      'Studio turns Crepe’s virtual cursor off (#1658); a bump that turns it back on draws two carets',
    ).toBe(false);
    expect(view.dom.querySelector('.prosemirror-virtual-cursor')).toBeNull();
  });

  it('codeBlockNodeView_isStudiosMonacoView_notCrepesCodeMirrorView', async () => {
    const { root }: BootedCrepe = await boot('```ts\nconst x = 1;\n```\n');

    expect(
      root.querySelector('.milkdown-monaco-code-block'),
      'Studio registers its code_block node view after Crepe’s, and the later one must win',
    ).not.toBeNull();
    expect(root.querySelector('.milkdown-code-block')).toBeNull();
  });

  it('latexFeature_parsesABlockOfMath_asACodeBlockInTheLatexLanguage', async () => {
    const { view }: BootedCrepe = await boot('$$\nE = mc^2\n$$\n');

    const block: ProseMirrorNode | null = view.state.doc.firstChild;

    expect(block?.type.name, 'the fence node view renders math from a code_block').toBe(
      'code_block',
    );
    expect(
      String(block?.attrs['language']).toLowerCase(),
      'the fence node view compares the language case-blind against "latex"',
    ).toBe('latex');
    expect(block?.textContent).toBe('E = mc^2');
  });

  describe('block handle drag', () => {
    /**
     * Shows the block handle over a block and presses it, as a pointer resting on the block and then
     * pressing the grip would.
     * @param view The editor's view.
     * @param root The element the editor is mounted in.
     * @param inside The position of the innermost node under the pointer; the document's first block
     * when not given.
     * @returns Returns the handle.
     */
    async function pressHandleOnFirstBlock(
      view: EditorView,
      root: HTMLElement,
      inside: number = 0,
    ): Promise<HTMLElement> {
      // The handle mounts on the next frame.
      const handle: HTMLElement = await vi.waitFor(
        (): HTMLElement => {
          const found: HTMLElement | null =
            root.querySelector<HTMLElement>('.milkdown-block-handle');
          if (found?.draggable !== true) {
            throw new Error('The block handle has not mounted');
          }
          return found;
        },
        { timeout: 10_000 },
      );
      // jsdom does no layout: the pointer is "over" the first block because these say so.
      const firstBlock: Node | null = view.nodeDOM(0);
      // jsdom has no elementFromPoint at all; given for the drag, taken away after it.
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: (): Node | null => firstBlock,
      });
      vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: inside, inside });
      // The block plugin (7.23.1 on) finds no block for a pointer above or below the editor's rect,
      // and jsdom's rects are all zero: only a pointer at 0 is inside it.
      view.dom.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 0 }));
      handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      return handle;
    }

    it('dragStart_marksTheEditorDragging_andHandsProseMirrorAMoveOfTheSelectedBlock', async () => {
      const { view, root }: BootedCrepe = await boot('first\n\nsecond\n\nthird\n');
      const handle: HTMLElement = await pressHandleOnFirstBlock(view, root);

      handle.dispatchEvent(dragEvent('dragstart'));

      expect(
        view.dom.dataset['dragging'],
        'the reorder plugin starts only once the block handle marks the editor dataset.dragging',
      ).toBe('true');
      expect(
        view.state.selection instanceof NodeSelection,
        'the reorder plugin moves the block the handle selected',
      ).toBe(true);
      expect(view.state.selection.from).toBe(0);
      expect(view.dragging?.move, 'the reorder plugin reads view.dragging as the drag’s mark').toBe(
        true,
      );
    });

    it('handlePress_overAQuotedBlock_selectsThatBlock_notTheWholeQuote', async () => {
      const { view, root }: BootedCrepe = await boot('> one\n>\n> two\n');
      // The quote opens at 0, its first paragraph at 1, and its second after "one" and two tokens.
      const second: number = 1 + (view.state.doc.child(0).firstChild?.nodeSize ?? 0);

      await pressHandleOnFirstBlock(view, root, second);

      expect(
        view.state.selection.from,
        'Studio’s handle filter must replace Crepe’s, which refuses every block inside a quote',
      ).toBe(second);
      expect((view.state.selection as NodeSelection).node.type.name).toBe('paragraph');
    });

    it('handleDrag_ofAListsFirstItem_carriesTheItem_notTheList', async () => {
      const { view, root }: BootedCrepe = await boot('- one\n- two\n- three\n');
      // The pointer rests on the first item, which Milkdown lifts to the list it starts.
      const handle: HTMLElement = await pressHandleOnFirstBlock(view, root, 1);

      handle.dispatchEvent(dragEvent('dragstart'));

      expect(view.state.selection.from).toBe(1);
      expect((view.state.selection as NodeSelection).node.type.name).toBe('list_item');
      expect(view.dragging?.slice.content.firstChild?.type.name).toBe('list_item');
    });

    it('dragOver_withTheHandleDragging_startsStudiosReorder', async () => {
      const { view, root }: BootedCrepe = await boot('first\n\nsecond\n\nthird\n');
      const handle: HTMLElement = await pressHandleOnFirstBlock(view, root);
      handle.dispatchEvent(dragEvent('dragstart'));

      view.dom.dispatchEvent(dragEvent('dragover'));

      expect(root.querySelector('.milkdown')?.classList.contains('cdk-reordering')).toBe(true);
    });

    it('dragEnd_clearsTheDraggingMark_andEndsTheReorder', async () => {
      const { view, root }: BootedCrepe = await boot('first\n\nsecond\n\nthird\n');
      const handle: HTMLElement = await pressHandleOnFirstBlock(view, root);
      handle.dispatchEvent(dragEvent('dragstart'));
      view.dom.dispatchEvent(dragEvent('dragover'));

      handle.dispatchEvent(dragEvent('dragend'));

      expect(view.dom.dataset['dragging']).toBe('false');
      expect(root.querySelector('.milkdown')?.classList.contains('cdk-reordering')).toBe(false);
    });

    it('keyPress_leavesTheEditorMarkedNotDragging_asItWasFromTheStart', async () => {
      const { view }: BootedCrepe = await boot('first\n');
      expect(view.dom.dataset['dragging']).toBe('false');

      view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));

      expect(
        view.dom.dataset['dragging'],
        'the block handle writes "false" on every key press; Studio sets it up front so the first ' +
          'press changes nothing. Removing the attribute instead would restyle the whole document ' +
          'on a key press again (#1747)',
      ).toBe('false');
    });
  });
});
