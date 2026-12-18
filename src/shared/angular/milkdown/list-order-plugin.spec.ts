import type { Ctx } from '@milkdown/ctx';
import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import { undoCommand } from '@milkdown/kit/plugin/history';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { Plugin } from '@milkdown/kit/prose/state';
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
