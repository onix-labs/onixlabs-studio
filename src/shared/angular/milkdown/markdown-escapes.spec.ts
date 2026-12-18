import type { Ctx } from '@milkdown/ctx';
import { parserCtx, serializerCtx } from '@milkdown/kit/core';
import type { Mark, Node as ProseMirrorNode, Schema } from '@milkdown/kit/prose/model';
import type { Parser, Serializer } from '@milkdown/transformer';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';

describe('markdownEscapesPlugin (#1660)', () => {
  let editor: BootedCrepe | undefined;

  /**
   * Boots the editor over markdown.
   * @param markdown The markdown.
   * @returns Returns the editor.
   */
  async function boot(markdown: string): Promise<BootedCrepe> {
    editor = await bootStudioCrepe(markdown);
    return editor;
  }

  /**
   * Saves a paragraph built from text runs, each with the marks named, through the editor's
   * serialiser, and reads the save back with its parser.
   * @param runs The runs: their text and the names of their marks.
   * @returns Returns the save and the text the reopened save shows.
   */
  function saveRuns(runs: readonly (readonly [string, readonly string[]])[]): {
    readonly saved: string;
    readonly reopened: string;
  } {
    return editor!.crepe.editor.action((ctx: Ctx) => {
      const schema: Schema = editor!.view.state.schema;
      const paragraph: ProseMirrorNode = schema.nodes['paragraph'].create(
        null,
        runs.map(([text, marks]: readonly [string, readonly string[]]): ProseMirrorNode =>
          schema.text(
            text,
            marks.map((name: string): Mark => schema.marks[name].create()),
          ),
        ),
      );
      const doc: ProseMirrorNode = schema.topNodeType.create(null, paragraph);
      const serialize: Serializer = ctx.get(serializerCtx);
      const saved: string = serialize(doc);
      const parse: Parser = ctx.get(parserCtx);
      const reopened: ProseMirrorNode = parse(saved);
      return { saved, reopened: reopened.textContent };
    });
  }

  beforeAll(stubCrepeEnvironment);

  afterEach(async () => {
    await editor?.dispose();
    editor = undefined;
  });

  afterAll(drainMilkdownTimers);

  it.each([
    ['\\` **a** \\`a\n'],
    ['\\+ `a`\n'],
    ['\\# [link](x)\n'],
    ['\\$\\~\\$a\n'],
    ['1\\. *a*\n'],
  ])('save_%j_keepsTheEscapesItNeeds', async (source: string) => {
    const booted: BootedCrepe = await boot(source);

    expect(booted.crepe.getMarkdown()).toBe(source);
  });

  it('save_textEndingInSpacesAtTheEndOfALine_dropsTheSpaces', async () => {
    const booted: BootedCrepe = await boot('[a ](x)\n');

    expect(booted.crepe.getMarkdown()).toBe('[a](x)\n');
  });

  it('save_boldEndingInPunctuationBeforeALetter_encodesTheLetter', async () => {
    await boot('');

    const { saved, reopened } = saveRuns([
      ['x.', ['strong']],
      ['y', []],
    ]);

    expect(saved).toBe('**x.**&#x79;\n');
    expect(reopened).toBe('x.y');
  });

  it('save_strikethroughEndingInPunctuationBeforeALetter_encodesTheLetter', async () => {
    await boot('');

    const { saved, reopened } = saveRuns([
      ['...', ['strike_through']],
      ['Title', []],
    ]);

    expect(saved).toBe('~~...~~&#x54;itle\n');
    expect(reopened).toBe('...Title');
  });

  it('save_boldEndingInPunctuationBeforeAnEmoji_encodesNothing', async () => {
    await boot('');

    const { saved } = saveRuns([
      ['Done!', ['strong']],
      ['😀', []],
    ]);

    expect(saved).toBe('**Done!**😀\n');
  });

  it('save_boldEndingInPunctuationBeforeALetterOfTwoUnits_encodesTheLetterWhole', async () => {
    await boot('');

    const { saved, reopened } = saveRuns([
      ['x.', ['strong']],
      ['𝐀b', []],
    ]);

    expect(saved).toBe('**x.**&#x1D400;b\n');
    expect(reopened).toBe('x.𝐀b');
  });

  it('save_underscoreBoldAndItalic_keepTheirMarkers', async () => {
    const booted: BootedCrepe = await boot('__a__ and _b_ and ~~c~~\n');

    expect(booted.crepe.getMarkdown()).toBe('__a__ and _b_ and ~~c~~\n');
  });
});
