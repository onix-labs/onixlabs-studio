import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { altMarkdownAt } from './image-alt-plugin';

describe('altMarkdownAt', () => {
  it('altMarkdownAt_aPlainLabel_readsIt', () => {
    expect(altMarkdownAt('x ![alt *text*](a.png)', 2)).toBe('alt *text*');
  });

  it('altMarkdownAt_nestedBracketsEscapesAndCode_readsToTheClosingBracket', () => {
    expect(altMarkdownAt('![a [b] \\] `]` c](a.png)', 0)).toBe('a [b] \\] `]` c');
  });

  it('altMarkdownAt_anUnclosedLabel_readsNothing', () => {
    expect(altMarkdownAt('![a [b](a.png)', 0)).toBeUndefined();
  });
});

describe('imageAltPlugin (#1660)', () => {
  let editor: BootedCrepe | undefined;

  /**
   * Finds the document's first image.
   * @param doc The document.
   * @returns Returns the image and its position.
   */
  function firstImage(doc: ProseMirrorNode): {
    readonly node: ProseMirrorNode;
    readonly pos: number;
  } {
    let found: { node: ProseMirrorNode; pos: number } | undefined;
    doc.descendants((node: ProseMirrorNode, pos: number): boolean => {
      if (found === undefined && node.type.name === 'image') {
        found = { node, pos };
      }
      return found === undefined;
    });
    if (found === undefined) {
      throw new Error('No image');
    }
    return found;
  }

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    await editor?.dispose();
    editor = undefined;
  });

  afterAll(drainMilkdownTimers);

  it('save_emphasisInAltText_isKept', async () => {
    editor = await bootStudioCrepe('![alt *text*](a.png "Title")\n');

    expect(editor.crepe.getMarkdown()).toBe('![alt *text*](a.png "Title")\n');
    expect(firstImage(editor.view.state.doc).node.attrs['alt']).toBe('alt text');
  });

  it('render_anImageWithAltMarkdown_leavesItOffThePage', async () => {
    editor = await bootStudioCrepe('![alt *text*](a.png)\n');

    expect(editor.root.querySelector('[markdownalt]')).toBeNull();
  });

  it('save_altTextEditedSinceItOpened_writesTheEdit', async () => {
    editor = await bootStudioCrepe('![alt *text*](a.png)\n');
    const { pos } = firstImage(editor.view.state.doc);

    editor.view.dispatch(editor.view.state.tr.setNodeAttribute(pos, 'alt', 'new *alt*'));

    expect(editor.crepe.getMarkdown()).toBe('![new \\*alt\\*](a.png)\n');
  });

  it('save_altMarkdownWithABarInATableCell_escapesTheBar', async () => {
    editor = await bootStudioCrepe('| a |\n| - |\n| ![x \\| *y*](a.png) |\n');
    const { pos } = firstImage(editor.view.state.doc);
    editor.view.dispatch(editor.view.state.tr.setNodeAttribute(pos, 'markdownAlt', 'x | *y*'));

    expect(editor.crepe.getMarkdown()).toContain('![x \\| *y*](a.png)');
  });

  it('save_altMarkdownAcrossLines_writesThePlainAltText', async () => {
    editor = await bootStudioCrepe('![a\n*b*](a.png)\n');

    expect(editor.crepe.getMarkdown()).not.toContain('*b*');
  });

  it('save_plainAltText_isWrittenAsBefore', async () => {
    editor = await bootStudioCrepe('![plain](a.png)\n');

    expect(editor.crepe.getMarkdown()).toBe('![plain](a.png)\n');
  });
});
