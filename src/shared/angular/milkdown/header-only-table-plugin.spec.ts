import type { Ctx } from '@milkdown/ctx';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { insertTableCommand } from '@milkdown/kit/preset/gfm';
import { callCommand } from '@milkdown/kit/utils';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';

describe('headerOnlyTablePlugin (#1660)', () => {
  let editor: BootedCrepe | undefined;

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    await editor?.dispose();
    editor = undefined;
  });

  afterAll(drainMilkdownTimers);

  it('open_aHeaderOnlyTable_holdsTheHeaderRowAlone_andSavesAsWritten', async () => {
    editor = await bootStudioCrepe('| a | b |\n| - | - |\n');

    const table: ProseMirrorNode | null = editor.view.state.doc.firstChild;

    expect(table?.type.name).toBe('table');
    expect(table?.childCount).toBe(1);
    expect(editor.crepe.getMarkdown()).toBe('| a | b |\n| - | - |\n');
  });

  it('insertTable_ofOneRow_leavesAValidDocument_thatSavesAsAHeaderOnlyTable', async () => {
    editor = await bootStudioCrepe('');

    editor.crepe.editor.action((ctx: Ctx): void => {
      callCommand(insertTableCommand.key, { row: 1, col: 2 })(ctx);
    });

    expect((): void => editor!.view.state.doc.check()).not.toThrow();
    expect(editor.crepe.getMarkdown().trim().split('\n')).toEqual(['|    |    |', '| :- | :- |']);
  });
});
