import type { Mark, Node as ProseMirrorNode, Schema } from '@milkdown/kit/prose/model';
import { TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../testing/boot-studio-crepe';
import type { BootedCrepe } from '../testing/booted-crepe';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';

/**
 * Describes a run of inline content to build a block from: its text, or `<br>` for a hard break, and
 * the names of the marks over it.
 */
type Run = readonly [text: string, marks: readonly string[]];

/**
 * Describes what a save of a document wrote, and what opening that save showed and saved again.
 */
interface SavedAndReopened {
  /**
   * Gets the saved markdown.
   */
  readonly saved: string;

  /**
   * Gets the text the document showed before the save.
   */
  readonly shown: string;

  /**
   * Gets the text the reopened save shows.
   */
  readonly reshown: string;

  /**
   * Gets the reopened save saved again.
   */
  readonly resaved: string;

  /**
   * Gets the reopened document.
   */
  readonly reopened: ProseMirrorNode;
}

/**
 * Builds a document of one block from runs of marked text, saves it, and opens the save.
 * @param block The block: a paragraph or a level-one heading.
 * @param runs The block's content.
 * @returns Returns the save and what reopening it showed.
 */
async function saveAndReopen(
  block: 'paragraph' | 'heading',
  runs: readonly Run[],
): Promise<SavedAndReopened> {
  const first: BootedCrepe = await bootStudioCrepe('');
  const schema: Schema = first.view.state.schema;
  const inline: ProseMirrorNode[] = runs.map(([text, names]: Run): ProseMirrorNode => {
    const marks: Mark[] = names.map((name: string): Mark =>
      schema.marks[name].create(name === 'link' ? { href: 'x' } : null),
    );
    return text === '<br>'
      ? schema.nodes['hardbreak'].create(null, null, marks)
      : schema.text(text, marks);
  });
  const node: ProseMirrorNode =
    block === 'heading'
      ? schema.nodes['heading'].create({ level: 1 }, inline)
      : schema.nodes['paragraph'].create(null, inline);
  first.view.dispatch(first.view.state.tr.replaceWith(0, first.view.state.doc.content.size, node));
  const shown: string = first.view.state.doc.textContent;
  const saved: string = first.crepe.getMarkdown();
  await first.dispose();

  const second: BootedCrepe = await bootStudioCrepe(saved);
  const reopened: ProseMirrorNode = second.view.state.doc;
  const resaved: string = second.crepe.getMarkdown();
  await second.dispose();
  return { saved, shown, reshown: reopened.textContent, resaved, reopened };
}

/**
 * Opens markdown and saves it straight away.
 * @param source The markdown.
 * @returns Returns the save.
 */
async function openAndSave(source: string): Promise<string> {
  const booted: BootedCrepe = await bootStudioCrepe(source);
  const saved: string = booted.crepe.getMarkdown();
  await booted.dispose();
  return saved;
}

/**
 * Lists the marks over each run of text in a document, as `text[mark,mark]`, for a spec that checks
 * which marks reopened.
 * @param doc The document.
 * @returns Returns the runs.
 */
function markedRuns(doc: ProseMirrorNode): string[] {
  const runs: string[] = [];
  doc.descendants((node: ProseMirrorNode): void => {
    if (node.isText) {
      runs.push(
        `${node.text}[${node.marks.map((mark: Mark): string => mark.type.name).join(',')}]`,
      );
    }
  });
  return runs;
}

/**
 * Types text a character at a time through the editor's input handlers, as the browser reports it.
 * @param view The editor's view.
 * @param text The text.
 */
function type(view: EditorView, text: string): void {
  for (const character of text) {
    const { from, to }: { from: number; to: number } = view.state.selection;
    const insert: () => Transaction = (): Transaction =>
      view.state.tr.insertText(character, from, to);
    const handled: boolean =
      view.someProp(
        'handleTextInput',
        (
          handle: (
            view: EditorView,
            from: number,
            to: number,
            text: string,
            deflt: () => Transaction,
          ) => boolean | void,
        ): boolean => handle(view, from, to, character, insert) === true,
      ) ?? false;
    if (!handled) {
      view.dispatch(insert());
    }
  }
}

describe('subscript and superscript', () => {
  beforeAll(stubCrepeEnvironment);

  afterAll(drainMilkdownTimers);

  // Files that saved exactly as written before the marks were written as tags around their content
  // (#1724, #1748). Each must still save exactly as written: an edit anywhere else in a file must not
  // rewrite them.
  describe('files that saved unchanged', () => {
    it.each([
      ['a<sub>b</sub>c\n'],
      ['H<sub>2</sub>O and x<sup>2</sup>\n'],
      ['# a<sup>b</sup><sub>c</sub>d\n'],
      ['# E = mc<sup>2</sup>\n'],
      ['## <sub>low</sub> heading\n'],
      ['a<sub>*b*</sub>c\n'],
      ['a<sub>**b**</sub>c\n'],
      ['a<sub>*</sub>\n'],
      ['a<sub>a*b</sub>\n'],
      ['a<sub>a_b</sub>\n'],
      ['a<sub>[x]</sub>\n'],
      ['a<sub>`x`</sub>\n'],
      ['a<sub>1. b</sub>\n'],
      ['<sub>1</sub>. b\n'],
      ['<sup>#</sup> c\n'],
      ['a<sub>b</sub><sup>c</sup>d\n'],
      ['a <sub>b</sub> <sup>c</sup> d\n'],
      ['*a<sub>b</sub>*\n'],
      ['*<sub>b</sub>*\n'],
      ['a <sub>*b*</sub> c\n'],
      ['<sub>*a***b**</sub>\n'],
      ['**x<sub>sub</sub>**&#x54;itle\n'],
      ['_a<sub>b</sub>_ c\n'],
      ['[a<sub>b</sub>](x)\n'],
      ['> quote<sup>1</sup>\n'],
      ['- item<sub>i</sub>\n- [ ] al<sub>café </sub>\n'],
      ['1. one<sup>st</sup>\n'],
      ['a<sub></sub>b\n'],
      ['a<sub>b\n'],
      ['a</sub>b\n'],
      ['a<sub class="x">b</sub>c\n'],
      ['a<sub>b </sub>\n'],
      ['a<sub>b</sub>\n'],
      ['<sub>b</sub>\n'],
      ['a<sub>b</sub>c<sub>d</sub>e\n'],
      ['Water is H<sub>2</sub>O.\n\nE = mc<sup>2</sup>.\n'],
      ['a<sub>$x$</sub>\n'],
      ['<sub>b</sub>c<sub>d</sub>\n'],
      ['a<sup><sub>x</sub></sup>\n'],
      ['a<sub><sup>x</sup></sub>\n'],
    ])('save_%j_isWrittenAsItWas', async (source: string) => {
      const saved: string = await openAndSave(source);

      expect(saved).toBe(source);
    });

    // The cells are padded, as every table is, but what is in them is written as it was.
    it('save_aTableWithSubscriptAndSuperscript_keepsWhatIsInItsCells', async () => {
      const saved: string = await openAndSave('| a<sub>b</sub> |\n| - |\n| <sup>c</sup>d |\n');

      expect(saved).toBe('| a<sub>b</sub> |\n| ------------- |\n| <sup>c</sup>d |\n');
    });
  });

  // Files whose text a save changed, and now keeps.
  describe('files that lost text', () => {
    it.each([
      ['x<sup>a<sub>b</sub></sup>\n'],
      ['a<sub>b<br>c</sub>\n'],
      ['a<sub>b\nc</sub>\n'],
      ['a<sub>   </sub>b\n'],
      ['a<sub> b</sub>c\n'],
      ['a<sub>b *c*</sub>\n'],
    ])('save_%j_isWrittenAsItWas', async (source: string) => {
      const saved: string = await openAndSave(source);

      expect(saved).toBe(source);
    });

    it('open_aSubscriptHoldingItalic_keepsBoth', async () => {
      const booted: BootedCrepe = await bootStudioCrepe('a<sub>b *c*</sub>\n');
      const runs: string[] = markedRuns(booted.view.state.doc);
      await booted.dispose();

      expect(runs).toEqual(['a[]', 'b [subscript]', 'c[emphasis,subscript]']);
    });

    it('open_aSubscriptInAHeading_isASubscript', async () => {
      const booted: BootedCrepe = await bootStudioCrepe('# a<sub>b</sub>\n');
      const runs: string[] = markedRuns(booted.view.state.doc);
      await booted.dispose();

      expect(runs).toEqual(['a[]', 'b[subscript]']);
    });
  });

  describe('marks the editor holds', () => {
    // #1748: the save held only the first run's text, `al<sub>café</sub>`, and lost the rest.
    it('save_aSubscriptPartlyItalic_keepsAllItsText (#1748)', async () => {
      const result: SavedAndReopened = await saveAndReopen('paragraph', [
        ['al', []],
        ['café', ['subscript']],
        [' ', ['subscript', 'emphasis']],
        ['bravo', ['subscript']],
      ]);

      expect(result.saved).toBe('al<sub>café bravo</sub>\n');
      expect(result.reshown).toBe(result.shown);
      expect(result.resaved).toBe(result.saved);
    });

    // #1724: the save held only the superscript, `# <sup>sup</sup>Title`.
    it('save_aSubscriptInsideASuperscriptInAHeading_keepsBoth (#1724)', async () => {
      const result: SavedAndReopened = await saveAndReopen('heading', [
        ['sup', ['superscript']],
        ['sub', ['superscript', 'subscript']],
        ['Title', []],
      ]);

      expect(result.saved).toBe('# <sup>sup<sub>sub</sub></sup>Title\n');
      expect(markedRuns(result.reopened)).toEqual([
        'sup[superscript]',
        'sub[subscript,superscript]',
        'Title[]',
      ]);
      expect(result.resaved).toBe(result.saved);
    });

    it('save_aSubscriptOfItalicAndBold_keepsBoth', async () => {
      const result: SavedAndReopened = await saveAndReopen('paragraph', [
        ['al', []],
        ['b', ['subscript', 'emphasis']],
        ['c', ['subscript', 'strong']],
      ]);

      expect(result.saved).toBe('al<sub>*b***c**</sub>\n');
      expect(result.reshown).toBe(result.shown);
      expect(result.resaved).toBe(result.saved);
    });

    // A subscript over just what another mark covers: the save must open as both again. Found by the
    // editor soak with seed 1609: `<sub>`bravo`</sub>` reopened as raw HTML, its tags shown as text.
    it.each([
      [['emphasis'], 'a *<sub>b</sub>*\n'],
      [['strong'], 'a **<sub>b</sub>**\n'],
      [['strike_through'], 'a ~~<sub>b</sub>~~\n'],
      [['link'], 'a [<sub>b</sub>](x)\n'],
      [['inlineCode'], 'a <sub>`b`</sub>\n'],
      [['strike_through', 'emphasis'], 'a *~~<sub>b</sub>~~*\n'],
      [['strike_through', 'inlineCode'], 'a ~~<sub>`b`</sub>~~\n'],
    ])(
      'save_aSubscriptOverJustWhat%jCovers_reopensAsBoth',
      async (others: readonly string[], saved: string) => {
        const result: SavedAndReopened = await saveAndReopen('paragraph', [
          ['a ', []],
          ['b', ['subscript', ...others]],
        ]);

        expect(result.saved).toBe(saved);
        expect(markedRuns(result.reopened)).toEqual([
          'a []',
          `b[${[...others, 'subscript'].sort().join(',')}]`,
        ]);
        expect(result.resaved).toBe(result.saved);
      },
    );

    // Spaces at a subscript's edges stay inside its tags, where the editor shows them; moved out, as
    // they are for bold, they were written twice.
    it('save_aSubscriptWithSpacesAtItsEdges_keepsThemInside', async () => {
      const result: SavedAndReopened = await saveAndReopen('paragraph', [
        ['a', []],
        [' b ', ['subscript']],
        ['c', []],
      ]);

      expect(result.saved).toBe('a<sub> b </sub>c\n');
      expect(result.reshown).toBe(result.shown);
    });

    // In a heading the text is escaped as the heading's own is: raw, `*` could start emphasis.
    it('save_aSubscriptInAHeading_escapesItsText', async () => {
      const result: SavedAndReopened = await saveAndReopen('heading', [
        ['a', []],
        ['x*y', ['subscript']],
      ]);

      expect(result.saved).toBe('# a<sub>x\\*y</sub>\n');
      expect(result.reshown).toBe(result.shown);
    });
  });

  describe('typing', () => {
    // #1724: the subscript's text was typed again, so it took the superscript of the text before it.
    it('type_superscriptThenSubscript_makesOneOfEach (#1724)', async () => {
      const booted: BootedCrepe = await bootStudioCrepe('Title\n');
      const view: EditorView = booted.view;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));

      type(view, '^sup^~sub~');
      const saved: string = booted.crepe.getMarkdown();
      await booted.dispose();

      expect(saved).toBe('<sup>sup</sup><sub>sub</sub>Title\n');
    });

    // In a heading, the heading's id is brought up to date after every change, which forgets the
    // marks the rule set for what is typed next, so the subscript is typed inside the superscript.
    // The save keeps both (#1724).
    it('type_superscriptThenSubscriptInAHeading_savesBoth (#1724)', async () => {
      const booted: BootedCrepe = await bootStudioCrepe('# Title\n');
      const view: EditorView = booted.view;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));

      type(view, '^sup^~sub~');
      const shown: string = view.state.doc.textContent;
      const saved: string = booted.crepe.getMarkdown();
      await booted.dispose();
      const reopened: BootedCrepe = await bootStudioCrepe(saved);
      const reshown: string = reopened.view.state.doc.textContent;
      await reopened.dispose();

      expect(saved).toBe('# <sup>sup<sub>sub</sub></sup>Title\n');
      expect(reshown).toBe(shown);
    });

    it('type_afterASubscript_writesPlainText', async () => {
      const booted: BootedCrepe = await bootStudioCrepe('a\n');
      const view: EditorView = booted.view;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));

      type(view, '~2~ b');
      const saved: string = booted.crepe.getMarkdown();
      await booted.dispose();

      expect(saved).toBe('a<sub>2</sub> b\n');
    });

    it('type_aSubscriptOverItalic_keepsTheItalic', async () => {
      const booted: BootedCrepe = await bootStudioCrepe('*ab*\n');
      const view: EditorView = booted.view;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
      type(view, '~');
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));

      type(view, '~');
      const runs: string[] = markedRuns(view.state.doc);
      await booted.dispose();

      expect(runs).toEqual(['ab[emphasis,subscript]']);
    });
  });
});
