import type { Ctx } from '@milkdown/ctx';
import { listItemBlockComponent } from '@milkdown/kit/component/list-item-block';
import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import { commonmark, wrapInBulletListCommand } from '@milkdown/kit/preset/commonmark';
import { type Node as ProseMirrorNode, Schema } from '@milkdown/kit/prose/model';
import { TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { callCommand } from '@milkdown/kit/utils';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { isStaleRestore } from './list-item-restore-guard';

/**
 * A schema of paragraphs, for documents the guard compares.
 */
const schema: Schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'text*' },
    text: {},
  },
});

/**
 * Waits for two frames to pass: the list item view puts the caret back on the next one.
 * @returns Returns a promise settled once they have.
 */
function frames(): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    requestAnimationFrame((): void => {
      requestAnimationFrame((): void => resolve());
    });
  });
}

/**
 * Turns the document's only paragraph into a bulleted list's item, as typing `- ` does, then types a
 * word into the new item before the next frame, as fast typing does.
 * @param editor The editor.
 * @param word The word typed.
 * @returns Returns where the word starts.
 */
function bulletAndTypeAtOnce(editor: Editor, word: string): number {
  const view: EditorView = editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));
  view.focus();
  view.dispatch(view.state.tr.setSelection(TextSelection.atStart(view.state.doc)));
  if (!editor.action(callCommand(wrapInBulletListCommand.key))) {
    throw new Error('The paragraph was not made a bulleted list');
  }
  const start: number = view.state.selection.head;
  view.dispatch(view.state.tr.insertText(word));
  return start;
}

describe('listItemRestoreGuard (#1774)', () => {
  let editor: BootedCrepe | null = null;

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    await editor?.dispose();
    editor = null;
  });

  afterAll(drainMilkdownTimers);

  it('typingIntoANewListItemWithinAFrame_keepsTheCaretAfterWhatWasTyped', async () => {
    editor = await bootStudioCrepe('Start\n');
    const { view }: BootedCrepe = editor;

    const start: number = bulletAndTypeAtOnce(editor.crepe.editor, 'one');
    await frames();

    expect(view.state.doc.textContent).toBe('oneStart');
    expect(view.state.selection.head).toBe(start + 'one'.length);
  });

  it('onlyASelectionMoveOverAnotherDocument_isAStaleRestore', () => {
    const drawnOver: ProseMirrorNode = schema.node('doc', null, [schema.node('paragraph')]);
    const since: ProseMirrorNode = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('one')]),
    ]);
    /**
     * Describes a transaction by the parts the guard reads.
     * @param before The document it starts from.
     * @param docChanged Whether it changes the document.
     * @param selectionSet Whether it sets the selection.
     * @returns Returns the transaction.
     */
    const transaction: (
      before: ProseMirrorNode,
      docChanged?: boolean,
      selectionSet?: boolean,
    ) => Transaction = (
      before: ProseMirrorNode,
      docChanged: boolean = false,
      selectionSet: boolean = true,
    ): Transaction => ({ before, docChanged, selectionSet }) as unknown as Transaction;

    expect(isStaleRestore(transaction(since), drawnOver)).toBe(true);
    expect(isStaleRestore(transaction(drawnOver), drawnOver)).toBe(false);
    expect(isStaleRestore(transaction(since, true), drawnOver)).toBe(false);
    expect(isStaleRestore(transaction(since, false, false), drawnOver)).toBe(false);
    expect(isStaleRestore(transaction(since), null)).toBe(false);
  });

  // A canary: once Milkdown's list item view leaves a caret moved by typing alone, the guard can go.
  it('milkdownsOwnListItemView_stillPullsTheCaretBackOverWhatWasTyped', async () => {
    const root: HTMLDivElement = document.body.appendChild(document.createElement('div'));
    const plain: Editor = await Editor.make()
      .config((ctx: Ctx): void => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, 'Start\n');
      })
      .use(commonmark)
      .use(listItemBlockComponent)
      .create();
    try {
      const view: EditorView = plain.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));

      const start: number = bulletAndTypeAtOnce(plain, 'one');
      await frames();

      expect(
        view.state.selection.head,
        'Milkdown no longer restores a stale caret: drop listItemRestoreGuard',
      ).toBe(start);
    } finally {
      await plain.destroy();
      root.remove();
    }
  });
});
