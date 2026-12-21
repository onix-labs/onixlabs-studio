import type { Node as ProseMirrorNode, Schema } from '@milkdown/kit/prose/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../../testing/boot-studio-crepe';
import type { BootedCrepe } from '../../testing/booted-crepe';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../../testing/stub-crepe-environment';

/**
 * Opens markdown, notes the text a reader sees, saves it, opens the save and checks the reader sees
 * the same text — and that saving again changes nothing.
 * @param source The markdown, escaped so its markdown characters are text.
 * @param readerSees Reduces a text to what a reader sees of it, for a case whose save is allowed to
 * write the same thing differently; by default the text as it is.
 */
async function expectTextToSurviveASave(
  source: string,
  readerSees: (text: string) => string = (text: string): string => text,
): Promise<void> {
  const first: BootedCrepe = await bootStudioCrepe(source);
  const shown: string = readerSees(first.view.state.doc.textContent);
  const saved: string = first.crepe.getMarkdown();
  await first.dispose();

  const second: BootedCrepe = await bootStudioCrepe(saved);
  const reshown: string = readerSees(second.view.state.doc.textContent);
  const resaved: string = second.crepe.getMarkdown();
  await second.dispose();

  expect(reshown, `the text of ${JSON.stringify(source)} after a save and reopen`).toBe(shown);
  expect(resaved, `the second save of ${JSON.stringify(source)}`).toBe(saved);
}

// Faults the round-trip property and fuzzers found (#1609), each kept at its smallest. They were
// pinned as failing until #1660 mended them; the property in markdown-round-trip.property.spec.ts now
// runs over markdown's own characters too.
describe('markdown escapes kept by a save (#1660)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  // Saved as "` **a** \`a": the first backtick's escape is dropped, so the reopened paragraph is a
  // code span holding " **a** \", and the bold is gone. Found by the property with seed 1609.
  it('save_literalBacktickBeforeBold_keepsItsEscape (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\` **a** \\`a\n');
  });

  // Saved as "` `a`" and then as "` `a\`": the second save differs from the first. Found by the
  // property with seed 1609.
  it('save_literalBacktickBeforeInlineCode_isStable (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\` `a`\n');
  });

  // Saved as "+ `a`", which reopens as a bullet list; "\# `a`" likewise reopens as a heading. Found
  // by the property with seed 1609.
  it('save_leadingPlusBeforeInlineCode_staysAParagraph (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\+ `a`\n');
  });

  it('save_leadingHashBeforeInlineCode_staysAParagraph (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\# `a`\n');
  });

  // Saved as "$\~\$a": the first dollar's escape is dropped, and the reopened text is inline math.
  // Found by the property with seed 1609.
  it('save_literalDollars_keepTheirEscapes (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('\\$\\~\\$a\n');
  });

  // Saved as "|\$\$ <img …>" and then as "|$$ <img …>": the escapes the first save wrote go on the
  // second. Found by the raw-text fuzz with seed 1609 under STUDIO_FUZZ_RUNS=10. The line break
  // before the tag is saved as a space, by design: some tags opening a line start an HTML block,
  // and a line break and a space read alike.
  it('save_dollarsBeforeInlineHtml_isStable (#1660 finding 1)', async () => {
    await expectTextToSurviveASave('|$$\n<img src="a.png">', (text: string): string =>
      text.replace(/\s+/g, ' '),
    );
  });
});

// Found by longer runs of the property once #1660's faults were mended, pinned as failing until each
// was mended, and kept with their neighbours.
describe('markdown kept by a save (#1722, #1723)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  // Inline maths that starts with a line break was saved as "$ ***$", which reopens as text, not
  // maths: the second save escaped it. Maths a single dollar cannot hold is now written with two.
  // Found by the raw-text fuzz with seeds 1 and 3 under STUDIO_FUZZ_RUNS=4.
  it('save_inlineMathsStartingWithALineBreak_staysMaths (#1722)', async () => {
    await expectTextToSurviveASave('a $$\n***$$\n');
  });

  it('save_inlineMathsEndingInASpace_staysMaths (#1722)', async () => {
    await expectTextToSurviveASave('a $$x $$ b\n');
  });

  it('save_inlineMathsPaddedWithSpaces_staysMaths (#1722)', async () => {
    await expectTextToSurviveASave('a $$  x  $$ b\n');
  });

  it('save_inlineMathsBeforeADigit_staysMaths (#1722)', async () => {
    await expectTextToSurviveASave('a $$x$$1\n');
  });

  it('save_inlineMathsHoldingDollars_staysMaths (#1722)', async () => {
    await expectTextToSurviveASave('a $$$ x$$ $$$ b\n');
  });

  // A TeX comment runs to the end of its line, so the line ending after it is kept: as a space, it
  // would comment out the rest of the maths.
  it('save_inlineMathsWithACommentBeforeALineEnding_keepsTheLineEnding (#1722)', async () => {
    const source: string = 'a $$x % c\ny$$1\n';
    const booted: BootedCrepe = await bootStudioCrepe(source);
    const saved: string = booted.crepe.getMarkdown();
    await booted.dispose();

    expect(saved).toBe(source);
    await expectTextToSurviveASave(source);
  });

  // Maths that starts a line and runs on to the next, written with two dollars, would open a maths
  // block; its line endings are written as spaces instead.
  it('save_inlineMathsStartingALineAcrossLines_staysInline (#1722)', async () => {
    const booted: BootedCrepe = await bootStudioCrepe('');
    const schema: Schema = booted.view.state.schema;
    const paragraph: ProseMirrorNode = schema.nodes['paragraph'].create(null, [
      schema.nodes['math_inline'].create({ value: 'x\ny' }),
      schema.text('1'),
    ]);
    booted.view.dispatch(
      booted.view.state.tr.replaceWith(0, booted.view.state.doc.content.size, paragraph),
    );
    const saved: string = booted.crepe.getMarkdown();
    await booted.dispose();

    expect(saved).toBe('$$x y$$1\n');
    const reopened: BootedCrepe = await bootStudioCrepe(saved);
    const first: ProseMirrorNode | null = reopened.view.state.doc.firstChild;
    await reopened.dispose();
    expect(first?.type.name).toBe('paragraph');
    expect(first?.firstChild?.type.name).toBe('math_inline');
  });

  // A link whose text is only spaces was saved as "[](x.png)", an empty link, which reopens as
  // nothing at all. Its spaces now stay inside it. Found by the raw-text fuzz with seed 1609 under
  // STUDIO_FUZZ_RUNS=4.
  it('save_aLinkOfOnlySpaces_isStable (#1723)', async () => {
    await expectTextToSurviveASave('[    ](x.png)\n');
  });

  // Since Milkdown 7.23.1 the serialiser drops a link that holds nothing but spaces, URL and all, so
  // the save must be checked as written, not only as read (#1758).
  it.each([['[    ](x.png)\n'], ['a [ ](x) b\n'], ['**[  ](x)b**\n'], ['[`  `](x)\n']])(
    'save_%j_keepsTheLinkAsWritten (#1758)',
    async (source: string) => {
      const booted: BootedCrepe = await bootStudioCrepe(source);
      const saved: string = booted.crepe.getMarkdown();
      await booted.dispose();

      expect(saved).toBe(source);
    },
  );

  // mdast-util-to-markdown 2.2 (Milkdown 7.25) pairs runs its own way, and changed files that saved
  // unchanged before; Studio writes phrasing as 2.1 did (#1770). References in maths, front matter,
  // code and tables are the file's own text and stay as they are.
  it.each([
    ['only maths $a&#x6F;**b$ here\n'],
    ['$$\nx&#x6F;**y\n$$\n'],
    ['---\ntitle: a&#x6F;**b\n---\n\ntext\n'],
    ['foo***bar***baz and `a&#x6F;**b`\n'],
    ['foo***bar***baz\n'],
    ['***bar***baz\n'],
    ['foo***bar***b\n'],
    ['a***bar***\n'],
    ['**a *b***c\n'],
    ['**a***b*\n'],
    ['***a** b*c\n'],
    ['*a **b***\n'],
    ['| foo***bar***baz |\n| --------------- |\n| x               |\n'],
  ])('save_%j_isWrittenAsItWas (#1770)', async (source: string) => {
    const booted: BootedCrepe = await bootStudioCrepe(source);
    const saved: string = booted.crepe.getMarkdown();
    await booted.dispose();

    expect(saved).toBe(source);
  });

  // A text after a hard break that starts with a line ending: 2.2 writes the line ending as a
  // reference, so the break is not followed by a blank line, which would end the paragraph.
  it('save_aLineEndingAfterAHardBreak_keepsTheBreak (#1770)', async () => {
    const booted: BootedCrepe = await bootStudioCrepe('');
    const schema: Schema = booted.view.state.schema;
    const paragraph: ProseMirrorNode = schema.nodes['paragraph'].create(null, [
      schema.text('a'),
      schema.nodes['hardbreak'].create(),
      schema.text('\nb'),
    ]);
    booted.view.dispatch(
      booted.view.state.tr.replaceWith(0, booted.view.state.doc.content.size, paragraph),
    );
    const saved: string = booted.crepe.getMarkdown();
    await booted.dispose();

    expect(saved).toBe('a\\\n&#xA;b\n');
    const reopened: BootedCrepe = await bootStudioCrepe(saved);
    const doc: ProseMirrorNode = reopened.view.state.doc;
    await reopened.dispose();
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.child(1).type.name).toBe('hardbreak');
  });

  it('save_aLinkOfOneSpaceBetweenWords_isStable (#1723)', async () => {
    await expectTextToSurviveASave('a[ ](x)b\n');
  });

  it('save_aLinkOfSpacesBeforeText_isStable (#1723)', async () => {
    await expectTextToSurviveASave('[  ](x) and more\n');
  });

  // Inside bold or italic that it ends, the link's spaces are moved twice: out of the link, then out
  // of the run.
  it('save_aLinkOfOnlySpacesInBold_isStable (#1723)', async () => {
    await expectTextToSurviveASave('**[  ](x)**\n');
  });

  it('save_aLinkOfOnlySpacesEndingItalic_isStable (#1723)', async () => {
    await expectTextToSurviveASave('a *b[ ](x)* c\n');
  });

  it('save_aLinkOfOnlySpacesMidBold_isStable (#1723)', async () => {
    await expectTextToSurviveASave('**[  ](x)b**\n');
  });
});

/**
 * Saves a paragraph built from inline nodes.
 * @param build Builds the paragraph's content from the editor's schema.
 * @returns Returns the save.
 */
async function saveParagraphOf(build: (schema: Schema) => ProseMirrorNode[]): Promise<string> {
  const booted: BootedCrepe = await bootStudioCrepe('');
  const schema: Schema = booted.view.state.schema;
  const paragraph: ProseMirrorNode = schema.nodes['paragraph'].create(null, build(schema));
  booted.view.dispatch(
    booted.view.state.tr.replaceWith(0, booted.view.state.doc.content.size, paragraph),
  );
  const saved: string = booted.crepe.getMarkdown();
  await booted.dispose();
  return saved;
}

// Found by the editor soak (#1748, seed 1609): italic over nothing a file can show (a space, and an
// inline HTML node with nothing in it) was saved as its markers alone, `ae**`, which reopens as
// literal asterisks. Markdown has no form for such a run, so only what it holds is written.
describe('markdown kept by a save (#1748)', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  it.each([['emphasis'], ['strong'], ['strike_through']])(
    'save_%sOverAnEmptyHtmlNode_writesNoMarkers (#1748)',
    async (mark: string) => {
      const saved: string = await saveParagraphOf((schema: Schema): ProseMirrorNode[] => [
        schema.text('ae'),
        schema.text(' ', [schema.marks[mark].create()]),
        schema.nodes['html'].create({ value: '' }, null, [schema.marks[mark].create()]),
      ]);
      const reopened: BootedCrepe = await bootStudioCrepe(saved);
      const text: string = reopened.view.state.doc.textContent;
      await reopened.dispose();

      // The space before the run is written as it stands: the parser drops it at the end of a line.
      expect(saved).toBe('ae \n');
      expect(text).toBe('ae');
    },
  );

  it('save_boldOverAnEmptyHtmlNodeBetweenWords_writesTheWordsAlone (#1748)', async () => {
    const saved: string = await saveParagraphOf((schema: Schema): ProseMirrorNode[] => [
      schema.text('a'),
      schema.nodes['html'].create({ value: '' }, null, [schema.marks['strong'].create()]),
      schema.text('b'),
    ]);

    expect(saved).toBe('ab\n');
  });
});
