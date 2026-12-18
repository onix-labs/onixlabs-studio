import type { Ctx } from '@milkdown/ctx';
import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import { undoCommand } from '@milkdown/kit/plugin/history';
import { commonmark, liftFirstListItemCommand } from '@milkdown/kit/preset/commonmark';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { type Plugin, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { callCommand } from '@milkdown/kit/utils';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';

/**
 * A paragraph long enough that the list's own positions for its second and third items fall inside
 * its text, then a bulleted list.
 */
const DOCUMENT: string = 'Intro paragraph\n\n- one\n- two\n- three\n';

/**
 * Marks the list's first item as numbered, as an undo can bring back: a bulleted list whose first item
 * is numbered, which the list-order plugin turns into a numbered list.
 * @param view The editor's view.
 */
function numberFirstItem(view: EditorView): void {
  const list: ProseMirrorNode = view.state.doc.child(1);
  const item: ProseMirrorNode = list.child(0);
  const position: number = view.state.doc.child(0).nodeSize + 1;
  view.dispatch(
    view.state.tr.setNodeMarkup(position, undefined, { ...item.attrs, listType: 'ordered' }),
  );
}

/**
 * A numbered list whose items are labelled in order.
 */
const NUMBERED: string = '1. one\n2. two\n';

/**
 * Marks the first item of the document's numbered list as bulleted, keeping its label: the label is
 * right, but the item is not marked as numbered.
 * @param view The editor's view.
 */
function unnumberFirstItem(view: EditorView): void {
  const item: ProseMirrorNode = view.state.doc.child(0).child(0);
  view.dispatch(view.state.tr.setNodeMarkup(1, undefined, { ...item.attrs, listType: 'bullet' }));
}

/**
 * Marks some of the first list's items as numbered, labelled from a number, as one change.
 * @param view The editor's view.
 * @param indexes The items' places in the list, from zero.
 * @param from The number the first of them shows.
 */
function numberItems(view: EditorView, indexes: readonly number[], from: number): void {
  const transaction: Transaction = view.state.tr;
  view.state.doc.forEach((block: ProseMirrorNode, offset: number): void => {
    if (block.type.name !== 'bullet_list' || transaction.docChanged) {
      return;
    }
    block.forEach((item: ProseMirrorNode, inner: number, index: number): void => {
      const at: number = indexes.indexOf(index);
      if (at >= 0) {
        transaction.setNodeMarkup(offset + 1 + inner, undefined, {
          ...item.attrs,
          listType: 'ordered',
          label: `${from + at}.`,
        });
      }
    });
  });
  view.dispatch(transaction);
}

/**
 * Finds the position just inside the paragraph holding a piece of text.
 * @param view The editor's view.
 * @param text The text, found once in the document.
 * @returns Returns the position at the start of the text's paragraph.
 */
function positionOf(view: EditorView, text: string): number {
  let found: number = -1;
  view.state.doc.descendants((node: ProseMirrorNode, position: number): boolean => {
    if (node.type.name === 'paragraph' && node.textContent === text) {
      found = position + 1;
    }
    return found < 0;
  });
  return found;
}

/**
 * Puts the caret at the start of the paragraph holding a piece of text.
 * @param view The editor's view.
 * @param text The paragraph's whole text, found once in the document.
 */
function placeCaret(view: EditorView, text: string): void {
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, positionOf(view, text))),
  );
}

/**
 * Presses Backspace in the editor, through its key handlers.
 * @param view The editor's view.
 * @returns Returns true when a handler took the key.
 */
function pressBackspace(view: EditorView): boolean {
  const event: KeyboardEvent = new KeyboardEvent('keydown', { key: 'Backspace', keyCode: 8 });
  return (
    view.someProp(
      'handleKeyDown',
      (handle: (view: EditorView, event: KeyboardEvent) => boolean | void): boolean =>
        handle(view, event) === true,
    ) ?? false
  );
}

/**
 * A top-level list as the editor shows it: its kind, and the label each item shows.
 */
interface ListShown {
  /**
   * Gets the list's node type.
   */
  readonly type: string;

  /**
   * Gets the label each item shows: a number, or a bullet.
   */
  readonly labels: readonly string[];
}

/**
 * Reads the document's top-level lists as the editor shows them. A bullet item shows a bullet
 * whatever its label holds, so its label is read as one.
 * @param view The editor's view.
 * @returns Returns the lists, in order.
 */
function listsShown(view: EditorView): ListShown[] {
  const lists: ListShown[] = [];
  view.state.doc.forEach((block: ProseMirrorNode): void => {
    if (!block.type.name.endsWith('_list')) {
      return;
    }
    const labels: string[] = [];
    block.forEach((item: ProseMirrorNode): void => {
      labels.push(item.attrs['listType'] === 'ordered' ? String(item.attrs['label']) : '•');
    });
    lists.push({ type: block.type.name, labels });
  });
  return lists;
}

/**
 * Names the keys of the editor's ProseMirror plugins.
 * @param view The editor's view.
 * @returns Returns the keys.
 */
function pluginKeys(view: EditorView): string[] {
  return view.state.plugins.map(
    (plugin: Plugin): string => (plugin as unknown as { readonly key: string }).key,
  );
}

describe('listOrderPlugin (#1749)', () => {
  let editor: BootedCrepe | null = null;

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    await editor?.dispose();
    editor = null;
  });

  afterAll(drainMilkdownTimers);

  it('aBulletedListBeginningWithANumberedItem_becomesANumberedList_labelledInOrder', async () => {
    editor = await bootStudioCrepe(DOCUMENT);
    const { view }: BootedCrepe = editor;

    numberFirstItem(view);

    const list: ProseMirrorNode = view.state.doc.child(1);
    expect(list.type.name).toBe('ordered_list');
    const labels: unknown[] = [];
    list.forEach((item: ProseMirrorNode): void => void labels.push(item.attrs['label']));
    expect(labels).toEqual(['1.', '2.', '3.']);
    expect(view.state.doc.child(0).textContent).toBe('Intro paragraph');
  });

  it('undoingTheChange_leavesTheParagraphAndTheListWhole', async () => {
    editor = await bootStudioCrepe(DOCUMENT);
    const { view }: BootedCrepe = editor;
    numberFirstItem(view);

    expect(editor.crepe.editor.action(callCommand(undoCommand.key))).toBe(true);

    expect(view.state.doc.child(0).textContent).toBe('Intro paragraph');
    expect(view.state.doc.child(1).textContent).toBe('onetwothree');
  });

  it('backspaceAtTheStartOfANumberedListAfterABulletedOne_leavesTwoListsThatSaveAsShown', async () => {
    editor = await bootStudioCrepe('- one\n- two\n\n1. three\n2. four\n');
    const { view }: BootedCrepe = editor;
    // Backspace at the start of a list's first item joins it onto the list before: a bulleted list
    // then held numbered items, shown as numbers and saved as bullets (#1775).
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, positionOf(view, 'three'))),
    );

    expect(editor.crepe.editor.action(callCommand(liftFirstListItemCommand.key))).toBe(true);

    expect(listsShown(view)).toEqual([
      { type: 'bullet_list', labels: ['•', '•'] },
      { type: 'ordered_list', labels: ['1.', '2.'] },
    ]);
    expect(editor.crepe.getMarkdown()).toBe('- one\n- two\n\n1. three\n2. four\n');
    // The split went into the history with the join, so one undo takes both back.
    expect(editor.crepe.editor.action(callCommand(undoCommand.key))).toBe(true);
    expect(editor.crepe.getMarkdown()).toBe('- one\n- two\n\n1. three\n2. four\n');
  });

  it('backspaceAtTheStartOfANumberedListAfterABulletedOne_liftsTheItemIntoAParagraph', async () => {
    editor = await bootStudioCrepe('- one\n- two\n\n1. three\n2. four\n');
    const { view }: BootedCrepe = editor;
    placeCaret(view, 'three');

    expect(pressBackspace(view)).toBe(true);

    expect(editor.crepe.getMarkdown()).toBe('- one\n- two\n\nthree\n\n1. four\n');
    expect(view.state.selection.$from.parent.textContent).toBe('three');
    expect(editor.crepe.editor.action(callCommand(undoCommand.key))).toBe(true);
    expect(editor.crepe.getMarkdown()).toBe('- one\n- two\n\n1. three\n2. four\n');
  });

  it('backspaceInANestedNumberedListAfterABulletedOne_makesAParagraphInTheOuterItem', async () => {
    const nested: string = '- outer\n  - inner one\n  1. inner two\n  2. inner three\n- after\n';
    editor = await bootStudioCrepe(nested);
    const { view }: BootedCrepe = editor;
    const original: string = editor.crepe.getMarkdown();
    placeCaret(view, 'inner two');

    expect(pressBackspace(view)).toBe(true);

    // The outer list stays one list of two items; only the inner lists change.
    const outer: ProseMirrorNode = view.state.doc.child(0);
    expect(outer.type.name).toBe('bullet_list');
    expect(outer.childCount).toBe(2);
    const blocks: string[] = [];
    outer.child(0).forEach((block: ProseMirrorNode): void => {
      blocks.push(`${block.type.name}:${block.textContent}`);
    });
    expect(blocks).toEqual([
      'paragraph:outer',
      'bullet_list:inner one',
      'paragraph:inner two',
      'ordered_list:inner three',
    ]);
    expect(outer.child(1).textContent).toBe('after');
    expect(view.state.selection.$from.parent.textContent).toBe('inner two');
    expect(editor.crepe.editor.action(callCommand(undoCommand.key))).toBe(true);
    expect(editor.crepe.getMarkdown()).toBe(original);
  });

  it('backspaceAtTheStartOfABulletedListAfterANumberedOne_liftsTheItemRatherThanNumberIt', async () => {
    editor = await bootStudioCrepe('1. one\n2. two\n\n- three\n- four\n');
    const { view }: BootedCrepe = editor;
    placeCaret(view, 'three');

    expect(pressBackspace(view)).toBe(true);

    expect(editor.crepe.getMarkdown()).toBe('1. one\n2. two\n\nthree\n\n- four\n');
  });

  it('backspaceAtTheStartOfAListAfterOneOfTheSameKind_isLeftToMilkdown', async () => {
    editor = await bootStudioCrepe('- one\n- two\n\n* three\n');
    const { view }: BootedCrepe = editor;
    placeCaret(view, 'three');

    pressBackspace(view);

    expect(listsShown(view)).toEqual([{ type: 'bullet_list', labels: ['•', '•', '•'] }]);
  });

  it('aNumberedItemDroppedIntoABulletedList_isSplitOutBeforeTheNextSave_andUndoneInOneStep', async () => {
    editor = await bootStudioCrepe('1. moved\n\n- one\n- two\n');
    const { view }: BootedCrepe = editor;
    const original: string = editor.crepe.getMarkdown();
    // A drop moves the item in one change, marked as a drop, as ProseMirror's own drop does.
    const numbered: ProseMirrorNode = view.state.doc.child(0);
    const transaction: Transaction = view.state.tr.delete(0, numbered.nodeSize);
    const between: number = 1 + transaction.doc.child(0).child(0).nodeSize;
    transaction.insert(between, numbered.child(0)).setMeta('uiEvent', 'drop');
    view.dispatch(transaction);

    expect(editor.crepe.getMarkdown()).toBe('- one\n\n1. moved\n\n- two\n');
    expect(editor.crepe.editor.action(callCommand(undoCommand.key))).toBe(true);
    expect(editor.crepe.getMarkdown()).toBe(original);
  });

  it('aNumberedItemPastedIntoABulletedList_isSplitOutBeforeTheNextSave_andUndoneInOneStep', async () => {
    editor = await bootStudioCrepe('- one\n- two\n');
    const { view }: BootedCrepe = editor;
    const { schema } = view.state;
    const pasted: ProseMirrorNode = schema.nodes['list_item'].create(
      { listType: 'ordered', label: '5.' },
      schema.nodes['paragraph'].create(null, schema.text('pasted')),
    );
    const between: number = 1 + view.state.doc.child(0).child(0).nodeSize;
    view.dispatch(
      view.state.tr.insert(between, pasted).setMeta('paste', true).setMeta('uiEvent', 'paste'),
    );

    expect(editor.crepe.getMarkdown()).toBe('- one\n\n5. pasted\n\n- two\n');
    expect(editor.crepe.editor.action(callCommand(undoCommand.key))).toBe(true);
    expect(editor.crepe.getMarkdown()).toBe('- one\n- two\n');
  });

  it('numberedItemsInsideABulletedList_splitIntoANumberedListKeepingTheirNumbers', async () => {
    editor = await bootStudioCrepe('Intro paragraph\n\n- one\n- two\n- three\n- four\n');
    const { view }: BootedCrepe = editor;

    numberItems(view, [1, 2], 3);

    expect(listsShown(view)).toEqual([
      { type: 'bullet_list', labels: ['•'] },
      { type: 'ordered_list', labels: ['3.', '4.'] },
      { type: 'bullet_list', labels: ['•'] },
    ]);
    const saved: string = editor.crepe.getMarkdown();
    expect(saved).toBe('Intro paragraph\n\n- one\n\n3. two\n4. three\n\n- four\n');
    expect(view.state.doc.child(0).textContent).toBe('Intro paragraph');
  });

  it('aSplitList_readsBackFromItsMarkdownAsTheSameLists', async () => {
    editor = await bootStudioCrepe('- one\n- two\n- three\n');
    numberItems(editor.view, [1], 2);
    const shown: readonly ListShown[] = listsShown(editor.view);
    const saved: string = editor.crepe.getMarkdown();
    await editor.dispose();

    editor = await bootStudioCrepe(saved);

    expect(listsShown(editor.view)).toEqual(shown);
    expect(editor.crepe.getMarkdown()).toBe(saved);
  });

  it('aNumberedItemInsideANestedBulletedList_splitsThatListAndLeavesTheRestWhereItWas', async () => {
    editor = await bootStudioCrepe('- outer\n  - inner one\n  - inner two\n- after\n\nTail\n');
    const { view }: BootedCrepe = editor;
    const item: number = positionOf(view, 'inner two') - 2;
    const node: ProseMirrorNode | null = view.state.doc.nodeAt(item);
    view.dispatch(
      view.state.tr.setNodeMarkup(item, undefined, {
        ...node?.attrs,
        listType: 'ordered',
        label: '2.',
      }),
    );

    const saved: string = editor.crepe.getMarkdown();
    expect(saved).toBe('- outer\n  - inner one\n  2. inner two\n- after\n\nTail\n');
    expect(view.state.doc.lastChild?.textContent).toBe('Tail');
    const shown: string = view.state.doc.toString();
    await editor.dispose();

    editor = await bootStudioCrepe(saved);

    expect(editor.view.state.doc.toString()).toBe(shown);
  });

  it('theEditor_usesStudiosListOrderPlugin_notMilkdowns', async () => {
    editor = await bootStudioCrepe(DOCUMENT);

    const keys: string[] = pluginKeys(editor.view);

    expect(keys.some((key: string): boolean => key.startsWith('STUDIO_KEEP_LIST_ORDER'))).toBe(
      true,
    );
    expect(keys.some((key: string): boolean => key.startsWith('MILKDOWN_KEEP_LIST_ORDER'))).toBe(
      false,
    );
  });

  it('anItemOfANumberedListLabelledRight_isMarkedAsNumbered', async () => {
    editor = await bootStudioCrepe(NUMBERED);
    const { view }: BootedCrepe = editor;

    unnumberFirstItem(view);

    expect(view.state.doc.child(0).child(0).attrs['listType']).toBe('ordered');
  });

  // A canary. Milkdown 7.25 finds the items where they are, which was the crash (#1749), but its plugin
  // still lets an item's label decide whether the item is marked as numbered. Once it marks them, and
  // takes in what other plugins append as this one does, ours can go.
  it('milkdownsOwnPlugin_stillLeavesAnItemLabelledRightUnnumbered', async () => {
    const root: HTMLDivElement = document.body.appendChild(document.createElement('div'));
    const plain: Editor = await Editor.make()
      .config((ctx: Ctx): void => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, NUMBERED);
      })
      .use(commonmark)
      .create();
    try {
      const view: EditorView = plain.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));

      unnumberFirstItem(view);

      expect(
        view.state.doc.child(0).child(0).attrs['listType'],
        'Milkdown fixed syncListOrderPlugin: consider dropping listOrderPlugin and using theirs again',
      ).toBe('bullet');
    } finally {
      await plain.destroy();
      root.remove();
    }
  });
});
