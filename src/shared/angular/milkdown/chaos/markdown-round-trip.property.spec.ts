import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx, parserCtx, remarkCtx, serializerCtx } from '@milkdown/kit/core';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { Parser, Serializer } from '@milkdown/transformer';
import * as fc from 'fast-check';
import type {
  AlignType,
  BlockContent,
  Code,
  Heading,
  List,
  ListItem,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
  Table,
  TableCell,
  TableRow,
} from 'mdast';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootStudioCrepe } from '../../testing/boot-studio-crepe';
import type { BootedCrepe } from '../../testing/booted-crepe';
import { drainMilkdownTimers } from '../../testing/drain-milkdown-timers';
import { fuzzBudgetOf } from '../../testing/fuzz-budget-of';
import { fuzzTimeoutOf } from '../../testing/fuzz-timeout-of';
import { stubCrepeEnvironment } from '../../testing/stub-crepe-environment';

/**
 * Holds the characters every generated text may use: letters, digits, spaces and the punctuation of
 * ordinary prose, none of which markdown reads as syntax where it stands.
 */
const PROSE_CHARACTERS: readonly string[] = [...'abcxyzABC019 ,?\'"'];

/**
 * Holds the prose characters and every character markdown gives a meaning to, so the serialiser has
 * to escape what it writes and the parser has to read the escapes back. `:` is left out: `:a:` is an
 * emoji shortcode the editor converts by design.
 */
const MARKDOWN_CHARACTERS: readonly string[] = [...PROSE_CHARACTERS, ...'*_~^`#[]()<>!&|\\-+.=$'];

/**
 * Holds how long the test may take: two minutes for the CI-sized run, scaled by `STUDIO_FUZZ_RUNS`
 * for a soak.
 */
const PROPERTY_TIMEOUT_MS: number = fuzzTimeoutOf(120_000);

/**
 * Holds the addresses a generated link points at.
 */
const LINK_ADDRESSES: readonly string[] = [
  'https://example.com',
  'https://example.com/a_b*c?d=1&e=2',
  './relative/path.md',
  '#anchor',
];

/**
 * Holds the languages a generated fence carries: none, ordinary code, and the math language the
 * editor renders as an equation.
 */
const FENCE_LANGUAGES: readonly (string | null)[] = [null, 'ts', 'python', 'latex'];

/**
 * Holds the markdown fragments the raw-text fuzz strings together: block and inline syntax, broken
 * halves of it, and plain words.
 */
const MARKDOWN_TOKENS: readonly string[] = [
  '# ',
  '## ',
  '\n',
  '\n\n',
  '> ',
  '- ',
  '* ',
  '1. ',
  '- [ ] ',
  '- [x] ',
  '```',
  '```ts\n',
  '$$\n',
  '$',
  '**',
  '*',
  '_',
  '__',
  '~~',
  '~',
  '^',
  '`',
  '[',
  ']',
  '(',
  ')',
  '![',
  '](x.png)',
  '<div>',
  '</div>',
  '<br>',
  '<img src="a.png">',
  '&amp;',
  '&#x26;',
  '|',
  '| a | b |\n| - | - |\n',
  '---',
  '***',
  '\\',
  '  ',
  '    ',
  '[^1]',
  '[^1]: note',
  '> [!NOTE]\n',
  'word',
  'two words',
  '😀',
  'é',
];

/**
 * Builds text that has something to show: drawn from the alphabet, and neither starting
 * nor ending with a space, which markdown would not keep at the edge of a paragraph or a mark.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function wordsArbitrary(alphabet: readonly string[]): fc.Arbitrary<string> {
  return fc
    .string({ unit: fc.constantFrom(...alphabet), minLength: 1, maxLength: 12 })
    .map((text: string): string => text.trim())
    .filter((text: string): boolean => text.length > 0);
}

/**
 * Builds inline content: text, the marks around it, inline code and links, nested at most twice.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function inlineArbitrary(alphabet: readonly string[]): fc.Arbitrary<PhrasingContent[]> {
  const text: fc.Arbitrary<PhrasingContent> = wordsArbitrary(alphabet).map(
    (value: string): PhrasingContent => ({ type: 'text', value }),
  );
  const code: fc.Arbitrary<PhrasingContent> = wordsArbitrary(alphabet)
    .filter((value: string): boolean => !value.includes('`'))
    .map((value: string): PhrasingContent => ({ type: 'inlineCode', value }));
  const marked: fc.Arbitrary<PhrasingContent> = fc
    .tuple(
      fc.constantFrom('strong', 'emphasis', 'delete'),
      fc.array(text, { minLength: 1, maxLength: 2 }),
    )
    .map(([type, children]: [string, PhrasingContent[]]): PhrasingContent => {
      const leaves: PhrasingContent[] = children.flatMap((child: PhrasingContent) =>
        child.type === 'text' ? [{ type: 'text' as const, value: child.value }] : [],
      );
      if (type === 'strong') {
        return { type: 'strong', children: leaves };
      }
      return type === 'emphasis'
        ? { type: 'emphasis', children: leaves }
        : { type: 'delete', children: leaves };
    });
  const link: fc.Arbitrary<PhrasingContent> = fc
    .tuple(fc.constantFrom(...LINK_ADDRESSES), wordsArbitrary(alphabet))
    .map(([url, value]: [string, string]): PhrasingContent => ({
      type: 'link',
      url,
      children: [{ type: 'text', value }],
    }));
  return fc
    .array(fc.oneof({ weight: 4, arbitrary: text }, code, marked, link), {
      minLength: 1,
      maxLength: 4,
    })
    .map(separateSiblings);
}

/**
 * Puts a space between neighbouring inline nodes, as an author would: two marks or two texts written
 * flush against each other are a different document in markdown (`**a****b**` is not two bolds).
 * @param children The inline nodes.
 * @returns Returns the nodes with a space between each pair.
 */
function separateSiblings(children: PhrasingContent[]): PhrasingContent[] {
  return children.flatMap((child: PhrasingContent, index: number): PhrasingContent[] =>
    index === 0 ? [child] : [{ type: 'text', value: ' ' }, child],
  );
}

/**
 * Builds a paragraph.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function paragraphArbitrary(alphabet: readonly string[]): fc.Arbitrary<Paragraph> {
  return inlineArbitrary(alphabet).map((children: PhrasingContent[]): Paragraph => ({
    type: 'paragraph',
    children,
  }));
}

/**
 * Builds a heading of any level.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function headingArbitrary(alphabet: readonly string[]): fc.Arbitrary<Heading> {
  return fc
    .tuple(fc.constantFrom<Heading['depth']>(1, 2, 3, 4, 5, 6), inlineArbitrary(alphabet))
    .map(([depth, children]: [Heading['depth'], PhrasingContent[]]): Heading => ({
      type: 'heading',
      depth,
      children,
    }));
}

/**
 * Builds a fenced code block whose lines hold no fence of their own.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function codeArbitrary(alphabet: readonly string[]): fc.Arbitrary<Code> {
  return fc
    .tuple(
      fc.constantFrom(...FENCE_LANGUAGES),
      fc.array(wordsArbitrary(alphabet), { minLength: 1, maxLength: 3 }),
    )
    .map(([lang, lines]: [string | null, string[]]): Code => ({
      type: 'code',
      lang,
      value: lines.join('\n').replace(/`{3,}|\$\$/g, 'x'),
    }));
}

/**
 * Builds a table with a header row, a few body rows and every column alignment.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function tableArbitrary(alphabet: readonly string[]): fc.Arbitrary<Table> {
  return fc.integer({ min: 1, max: 3 }).chain((columns: number): fc.Arbitrary<Table> =>
    fc
      .tuple(
        fc.array(fc.constantFrom<AlignType>(null, 'left', 'center', 'right'), {
          minLength: columns,
          maxLength: columns,
        }),
        fc.array(fc.array(wordsArbitrary(alphabet), { minLength: columns, maxLength: columns }), {
          minLength: 2,
          maxLength: 3,
        }),
      )
      .map(([align, rows]: [AlignType[], string[][]]): Table => ({
        type: 'table',
        align,
        children: rows.map((cells: string[]): TableRow => ({
          type: 'tableRow',
          children: cells.map((value: string): TableCell => ({
            type: 'tableCell',
            children: [{ type: 'text', value }],
          })),
        })),
      })),
  );
}

/**
 * Names the recursive block arbitraries, so each can refer to the others.
 */
interface BlockArbitraries {
  /**
   * Gets any block.
   */
  readonly block: BlockContent;

  /**
   * Gets a blockquote of blocks.
   */
  readonly quote: BlockContent;

  /**
   * Gets a list, its items holding a paragraph and perhaps a nested list.
   */
  readonly list: BlockContent;
}

/**
 * Builds a list item: a paragraph, and perhaps a nested list.
 * @param paragraph The item's paragraph.
 * @param nested The nested list, or null.
 * @param checked The item's task state, or null for a plain item.
 * @returns Returns the item.
 */
function listItemOf(
  paragraph: Paragraph,
  nested: BlockContent | null,
  checked: boolean | null,
): ListItem {
  return {
    type: 'listItem',
    spread: false,
    checked,
    children: nested === null ? [paragraph] : [paragraph, nested],
  };
}

/**
 * Builds a document: headings, paragraphs, fences, breaks and tables, with quotes and lists nesting
 * blocks inside them twice over at most.
 * @param alphabet The characters text is drawn from.
 * @returns Returns the arbitrary.
 */
function rootArbitrary(alphabet: readonly string[]): fc.Arbitrary<Root> {
  const { block } = fc.letrec<BlockArbitraries>((tie: fc.LetrecTypedTie<BlockArbitraries>) => ({
    block: fc.oneof(
      { maxDepth: 2, depthIdentifier: 'blocks' },
      { weight: 4, arbitrary: paragraphArbitrary(alphabet) },
      headingArbitrary(alphabet),
      codeArbitrary(alphabet),
      fc.constant<BlockContent>({ type: 'thematicBreak' }),
      tie('quote'),
      tie('list'),
    ),
    quote: fc
      .array(tie('block'), { minLength: 1, maxLength: 2, depthIdentifier: 'blocks' })
      .map((children: BlockContent[]): BlockContent => ({ type: 'blockquote', children })),
    list: fc
      .tuple(
        fc.boolean(),
        fc.constantFrom<boolean | null>(null, null, false, true),
        fc.array(
          fc.tuple(
            paragraphArbitrary(alphabet),
            fc.option(tie('list'), { maxDepth: 2, depthIdentifier: 'blocks' }),
          ),
          { minLength: 1, maxLength: 3 },
        ),
      )
      .map(
        ([ordered, checked, items]: [
          boolean,
          boolean | null,
          [Paragraph, BlockContent | null][],
        ]): BlockContent => {
          const list: List = {
            type: 'list',
            ordered,
            spread: false,
            children: items.map(([paragraph, nested]: [Paragraph, BlockContent | null]): ListItem =>
              listItemOf(paragraph, nested, ordered ? null : checked),
            ),
          };
          return list;
        },
      ),
  }));
  return fc
    .array(fc.oneof({ weight: 6, arbitrary: block }, tableArbitrary(alphabet)), {
      minLength: 1,
      maxLength: 6,
    })
    .map((children: RootContent[]): Root => ({ type: 'root', children }));
}

/**
 * Reads the text a generated tree holds, in document order — what a reader sees, with no markup.
 * @param node The tree or a node of it.
 * @returns Returns the text.
 */
function plainTextOf(node: Root | RootContent): string {
  if ('value' in node && typeof node.value === 'string' && node.type !== 'html') {
    return node.value;
  }
  if ('children' in node) {
    return (node.children as RootContent[]).map(plainTextOf).join('');
  }
  return '';
}

describe('markdown round trip, property-based (#1609)', () => {
  let editor: BootedCrepe;

  /**
   * Loads markdown into the booted editor as one change, the way a file reloads, and returns the
   * document the editor then holds — after its plugins have had their say.
   * @param markdown The markdown.
   * @returns Returns the editor's document.
   */
  function load(markdown: string): ProseMirrorNode {
    return editor.crepe.editor.action((ctx: Ctx): ProseMirrorNode => {
      const parser: Parser = ctx.get(parserCtx);
      const view: EditorView = ctx.get(editorViewCtx);
      const parsed: ProseMirrorNode = parser(markdown);
      parsed.check();
      view.dispatch(
        view.state.tr
          .replaceWith(0, view.state.doc.content.size, parsed.content)
          .setMeta('addToHistory', false),
      );
      return view.state.doc;
    });
  }

  /**
   * Serialises a document with the editor's serialiser — what a save writes.
   * @param doc The document.
   * @returns Returns the markdown.
   */
  function save(doc: ProseMirrorNode): string {
    return editor.crepe.editor.action((ctx: Ctx): string => {
      const serializer: Serializer = ctx.get(serializerCtx);
      return serializer(doc);
    });
  }

  /**
   * Writes a generated tree as markdown with the editor's own remark configuration, the way the
   * editor would write it.
   * @param tree The tree.
   * @returns Returns the markdown.
   */
  function stringify(tree: Root): string {
    return editor.crepe.editor.action((ctx: Ctx): string => ctx.get(remarkCtx).stringify(tree));
  }

  beforeAll(async () => {
    stubCrepeEnvironment();
    editor = await bootStudioCrepe('');
  });

  afterAll(async () => {
    await editor.dispose();
    await drainMilkdownTimers();
  });

  /**
   * Writes a generated tree, opens it, saves it and opens and saves it again, checking the documents
   * are valid and the second save changes nothing.
   * @param tree The generated tree.
   * @returns Returns the tree's text, the text the first open shows, and the text the reopen shows.
   */
  function roundTripOf(tree: Root): readonly [string, string, string] {
    const loaded: ProseMirrorNode = load(stringify(tree));
    loaded.check();
    const saved: string = save(loaded);
    const reloaded: ProseMirrorNode = load(saved);
    reloaded.check();

    expect(save(reloaded), 'the second save').toBe(saved);
    return [plainTextOf(tree), loaded.textContent, reloaded.textContent];
  }

  it(
    'proseDocument_survivesLoadAndSave_withItsTextAndAStableSerialisation',
    async (): Promise<void> => {
      await fc.assert(
        fc.property(rootArbitrary(PROSE_CHARACTERS), (tree: Root): void => {
          const [written, opened, reopened]: readonly [string, string, string] = roundTripOf(tree);

          expect(opened, 'the text the first open shows').toBe(written);
          expect(reopened, 'the text after a save and reopen').toBe(written);
        }),
        fuzzBudgetOf(1609, 150),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  // The same documents with markdown's own characters in their text. Skipped until the save keeps the
  // escapes those characters need: today it drops some, so a second save differs from the first and
  // the text changes on reopening. The minimal cases are pinned in markdown-escape-regressions.spec.ts.
  it(
    'markdownCharacterDocument_loadsValid_andSavesStably (#1660 finding 1: escapes dropped on save)',
    async (): Promise<void> => {
      await fc.assert(
        fc.property(rootArbitrary(MARKDOWN_CHARACTERS), (tree: Root): void => {
          roundTripOf(tree);
        }),
        fuzzBudgetOf(1609, 150),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );

  it(
    'anyMarkdownText_loadsWithoutThrowing_andSavesStably',
    async (): Promise<void> => {
      await fc.assert(
        fc.property(
          fc.array(fc.constantFrom(...MARKDOWN_TOKENS), { maxLength: 40 }),
          (tokens: string[]): void => {
            const written: string = tokens.join('');

            const loaded: ProseMirrorNode = load(written);
            loaded.check();
            const saved: string = save(loaded);
            const reloaded: ProseMirrorNode = load(saved);
            reloaded.check();

            expect(save(reloaded), 'the second save').toBe(saved);
          },
        ),
        fuzzBudgetOf(1609, 300),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});
