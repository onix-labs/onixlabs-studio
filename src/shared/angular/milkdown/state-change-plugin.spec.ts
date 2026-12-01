import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import type { Ctx } from '@milkdown/ctx';
import { history } from '@milkdown/kit/plugin/history';
import { undoDepth } from '@milkdown/kit/prose/history';
import type { MarkType } from '@milkdown/kit/prose/model';
import { type EditorState, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { commonmark } from '@milkdown/preset-commonmark';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { createStateChangePlugin } from './state-change-plugin';

describe('createStateChangePlugin', () => {
  let editor: Editor | undefined;
  let root: HTMLDivElement | undefined;
  let heard: EditorState[];

  /**
   * Boots an editor with the plugin over the given markdown, recording each state it reports.
   */
  async function boot(markdown: string): Promise<EditorView> {
    heard = [];
    root = document.body.appendChild(document.createElement('div'));
    editor = await Editor.make()
      .config((ctx: Ctx): void => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, markdown);
      })
      .use(commonmark)
      .use(history)
      .use(createStateChangePlugin((state: EditorState): void => void heard.push(state)))
      .create();
    const view: EditorView = editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));
    heard = [];
    return view;
  }

  afterEach(async (): Promise<void> => {
    await editor?.destroy();
    editor = undefined;
    root?.remove();
  });

  afterAll(drainMilkdownTimers);

  it('storedMarkAlone_isReported', async () => {
    const view: EditorView = await boot('plain\n');
    const strong: MarkType | undefined = view.state.schema.marks['strong'];
    if (strong === undefined) {
      throw new Error('No strong mark');
    }

    view.dispatch(view.state.tr.addStoredMark(strong.create()));

    expect(heard).toHaveLength(1);
    expect(heard[0]?.storedMarks).toHaveLength(1);
  });

  it('anEdit_isReportedWithTheStateTheViewHas_soTheHistoryIsCurrent', async () => {
    const view: EditorView = await boot('plain\n');

    view.dispatch(view.state.tr.insertText('x', 1));

    expect(heard).toHaveLength(1);
    expect(heard[0]).toBe(view.state);
    expect(undoDepth(heard[0] ?? view.state)).toBe(1);
  });

  it('aSelectionMove_isReported', async () => {
    const view: EditorView = await boot('plain\n');

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));

    expect(heard).toHaveLength(1);
  });

  it('aTransactionChangingNothingItReads_isNotReported', async () => {
    const view: EditorView = await boot('plain\n');

    view.dispatch(view.state.tr.setMeta('unrelated', true));

    expect(heard).toEqual([]);
  });
});
