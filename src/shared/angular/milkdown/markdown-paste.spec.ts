import { TextSelection } from '@milkdown/kit/prose/state';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { insertPlainText, keepBasicFormatting } from './markdown-paste';

describe('keepBasicFormatting', () => {
  it('keepBasicFormatting_keepsEmphasisAndLinksAndDropsTheRest', () => {
    const html: string =
      '<div style="color:red"><span class="x"><strong>Bold</strong></span> ' +
      '<a href="https://x.test" class="y">link</a></div>';

    expect(keepBasicFormatting(html)).toBe(
      '<strong>Bold</strong> <a href="https://x.test">link</a>',
    );
  });
});

describe('insertPlainText (#1660)', () => {
  let editor: BootedCrepe | undefined;

  /**
   * Boots the editor over markdown with the caret at a position.
   * @param markdown The markdown.
   * @param at The caret's position.
   * @returns Returns the editor.
   */
  async function bootWithCaret(markdown: string, at: number): Promise<BootedCrepe> {
    editor = await bootStudioCrepe(markdown);
    const booted: BootedCrepe = editor;
    booted.view.dispatch(
      booted.view.state.tr.setSelection(TextSelection.create(booted.view.state.doc, at)),
    );
    return booted;
  }

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    await editor?.dispose();
    editor = undefined;
  });

  afterAll(drainMilkdownTimers);

  it('insertPlainText_oneLine_goesInAsText', async () => {
    const booted: BootedCrepe = await bootWithCaret('# Title\n', 1);

    insertPlainText(booted.view, 'New ');

    expect(booted.crepe.getMarkdown()).toBe('# New Title\n');
  });

  it('insertPlainText_acrossLinesInAHeading_startsAParagraphForEachLineAfterTheFirst', async () => {
    const booted: BootedCrepe = await bootWithCaret('# Title\n', 1);

    insertPlainText(booted.view, 'one\r\ntwo\nthree ');

    expect(booted.crepe.getMarkdown()).toBe('# one\n\ntwo\n\nthree Title\n');
    expect((): void => booted.view.state.doc.check()).not.toThrow();
  });

  it('insertPlainText_blankLinesInAHeading_makeNoEmptyParagraph', async () => {
    const booted: BootedCrepe = await bootWithCaret('# Title\n', 1);

    insertPlainText(booted.view, 'one\r\n\r\ntwo\n\n');

    expect(booted.crepe.getMarkdown()).toBe('# one\n\ntwo\n\nTitle\n');
  });

  it('insertPlainText_blankLinesInAParagraph_saveAsParagraphs_withNoBreakTags', async () => {
    const booted: BootedCrepe = await bootWithCaret('Hello\n', 6);

    insertPlainText(booted.view, 'one\r\n\r\ntwo');

    const saved: string = booted.crepe.getMarkdown();
    expect(saved).not.toContain('<br');
    expect(saved).toBe('Helloone\n\ntwo\n');
  });

  it('insertPlainText_wrappedLinesInAQuote_stayOneSoftWrappedParagraph', async () => {
    const booted: BootedCrepe = await bootWithCaret('> quote\n', 3);

    insertPlainText(booted.view, 'a\nb');

    expect(booted.crepe.getMarkdown()).toBe('> qa\n> buote\n');
  });

  it('insertPlainText_wrappedLinesInAListItem_stayOneParagraph', async () => {
    const booted: BootedCrepe = await bootWithCaret('- item\n', 3);

    insertPlainText(booted.view, 'a\nb');

    expect(booted.view.state.doc.firstChild?.firstChild?.childCount).toBe(1);
  });

  it('insertPlainText_acrossLinesInACodeBlock_goesInWhole', async () => {
    const booted: BootedCrepe = await bootWithCaret('```\nx\n```\n', 1);

    insertPlainText(booted.view, 'a\nb\n');

    expect(booted.view.state.doc.firstChild?.textContent).toBe('a\nb\nx');
  });
});
