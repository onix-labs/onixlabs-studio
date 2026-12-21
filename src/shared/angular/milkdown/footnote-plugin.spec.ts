import type { Ctx } from '@milkdown/ctx';
import { parserCtx } from '@milkdown/kit/core';
import { Slice, type Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { Parser } from '@milkdown/transformer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';

/**
 * Parses markdown and inserts it at a position, as the Insert Markdown command does at the cursor.
 * @param booted The editor.
 * @param position Where to insert it.
 * @param markdown The markdown.
 */
function insertMarkdownAt(booted: BootedCrepe, position: number, markdown: string): void {
  const parsed: ProseMirrorNode = booted.crepe.editor.action((ctx: Ctx): ProseMirrorNode => {
    const parser: Parser = ctx.get(parserCtx);
    return parser(markdown);
  });
  const { state } = booted.view;
  booted.view.dispatch(
    state.tr
      .setSelection(TextSelection.create(state.doc, position))
      .replaceSelection(new Slice(parsed.content, 0, 0)),
  );
}

/**
 * Names a document's blocks, in order.
 * @param doc The document.
 * @returns Returns each block's node name.
 */
function blocksOf(doc: ProseMirrorNode): string[] {
  const names: string[] = [];
  doc.forEach((node: ProseMirrorNode): void => {
    names.push(node.type.name);
  });
  return names;
}

/**
 * Gives the text of the blocks after a document's footnotes section.
 * @param doc The document.
 * @returns Returns their text, or undefined when there is no section.
 */
function textAfterTheFootnotes(doc: ProseMirrorNode): string | undefined {
  let after: string | undefined;
  doc.forEach((node: ProseMirrorNode): void => {
    if (node.type.name === 'footnotes_section') {
      after = '';
    } else if (after !== undefined) {
      after += node.textContent;
    }
  });
  return after;
}

/**
 * Saves the editor's document, reopens the save, and gives back the text the reopened editor shows.
 * @param booted The editor.
 * @returns Returns the reopened document's text.
 */
async function reopenedText(booted: BootedCrepe): Promise<string> {
  const reopened: BootedCrepe = await bootStudioCrepe(booted.crepe.getMarkdown());
  const text: string = reopened.view.state.doc.textContent;
  await reopened.dispose();
  return text;
}

describe('footnote placement (#1725)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  it('insertMarkdown_aFootnoteMidDocument_movesItsDefinitionToTheEnd', async () => {
    const booted: BootedCrepe = await bootStudioCrepe('# Title\n\nBody text.\n');
    try {
      insertMarkdownAt(booted, 1, 'text[^1]\n\n[^1]: a note');

      const blocks: string[] = blocksOf(booted.view.state.doc);
      expect(blocks.filter((name: string): boolean => name === 'footnotes_section')).toHaveLength(
        1,
      );
      expect(textAfterTheFootnotes(booted.view.state.doc)).toBe('');
      expect(await reopenedText(booted)).toBe(booted.view.state.doc.textContent);
    } finally {
      await booted.dispose();
    }
  });

  it('insertMarkdown_aSecondFootnote_joinsTheSectionAtTheEnd', async () => {
    const booted: BootedCrepe = await bootStudioCrepe('A claim.[^1]\n\nMore.\n\n[^1]: First.\n');
    try {
      insertMarkdownAt(booted, 1, 'B[^2]\n\n[^2]: Second.');

      const sections: ProseMirrorNode[] = [];
      booted.view.state.doc.forEach((node: ProseMirrorNode): void => {
        if (node.type.name === 'footnotes_section') {
          sections.push(node);
        }
      });
      expect(sections).toHaveLength(1);
      expect(sections[0].childCount).toBe(2);
      expect(textAfterTheFootnotes(booted.view.state.doc)).toBe('');
      expect(await reopenedText(booted)).toBe(booted.view.state.doc.textContent);
    } finally {
      await booted.dispose();
    }
  });

  it('typing_afterTheFootnotes_leavesThemWhereTheyAre', async () => {
    const booted: BootedCrepe = await bootStudioCrepe('A claim.[^1]\n\n[^1]: The evidence.\n');
    try {
      const { state } = booted.view;
      booted.view.dispatch(
        state.tr.insert(
          state.doc.content.size,
          state.schema.nodes['paragraph'].create(null, state.schema.text('Typed after.')),
        ),
      );

      expect(textAfterTheFootnotes(booted.view.state.doc)).toBe('Typed after.');
    } finally {
      await booted.dispose();
    }
  });

  it('insertMarkdown_aFootnoteInAQuote_staysInTheQuote', async () => {
    const booted: BootedCrepe = await bootStudioCrepe('Body text.\n');
    try {
      insertMarkdownAt(booted, 1, '> a[^1]\n>\n> [^1]: quoted');

      expect(blocksOf(booted.view.state.doc)).not.toContain('footnotes_section');
      expect(await reopenedText(booted)).toBe(booted.view.state.doc.textContent);
    } finally {
      await booted.dispose();
    }
  });
});
