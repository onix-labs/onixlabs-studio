/**
 * Milkdown plugin for the front matter at the top of a markdown file: the `---` fenced YAML (or `+++`
 * fenced TOML) block that static-site generators, documentation tools and notes apps read settings
 * from.
 *
 * Without it, CommonMark reads `---\ntitle: x\n---` as a divider and a heading, and the first edit
 * saves it back as `***` and `## title: x`. With it, the block is parsed by remark-frontmatter, shown
 * as a quiet block of plain text that can be edited in place, and written back exactly as it reads.
 */

import { $node, $prose, $remark } from '@milkdown/kit/utils';
import type { $Node, $Prose, $Remark } from '@milkdown/utils';
import type { MilkdownPlugin } from '@milkdown/ctx';
import type { DOMOutputSpec, Node as ProseMirrorNode, NodeType } from '@milkdown/prose/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@milkdown/prose/state';
import type { MarkdownNode, NodeSchema, ParserState, SerializerState } from '@milkdown/transformer';
import remarkFrontmatter, { type Options as FrontmatterOptions } from 'remark-frontmatter';

/**
 * The name of the front matter's node in the document.
 */
export const FRONT_MATTER_NODE: string = 'front_matter';

/**
 * The kinds of front matter recognised, named as remark names their mdast nodes: `---` fenced YAML
 * and `+++` fenced TOML.
 */
export const FRONT_MATTER_KINDS: readonly ('yaml' | 'toml')[] = ['yaml', 'toml'];

/**
 * Names the block for assistive technology.
 */
const FRONT_MATTER_LABEL: string = $localize`:Names the block of settings at the top of a markdown file:Front matter`;

/**
 * Describes the mdast node remark-frontmatter produces.
 */
interface FrontMatterNode {
  readonly type: string;
  readonly value: string;
}

/**
 * Teaches the parser and the serialiser front matter.
 */
export const remarkFrontMatter: $Remark<'remarkFrontMatter', FrontmatterOptions> = $remark<
  'remarkFrontMatter',
  FrontmatterOptions
>('remarkFrontMatter', (): typeof remarkFrontmatter => remarkFrontmatter, [...FRONT_MATTER_KINDS]);

/**
 * The front matter's node: its text, in a block that keeps every space and line break.
 */
export const frontMatterNode: $Node = $node(FRONT_MATTER_NODE, (): NodeSchema => ({
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,
  attrs: {
    kind: { default: 'yaml' },
  },
  parseDOM: [
    {
      tag: 'pre[data-front-matter]',
      preserveWhitespace: 'full',
      getAttrs: (dom: HTMLElement): { kind: string } => ({
        kind: dom.getAttribute('data-front-matter') ?? 'yaml',
      }),
    },
  ],
  toDOM: (node: ProseMirrorNode): DOMOutputSpec => [
    'pre',
    {
      class: 'front-matter',
      'data-front-matter': node.attrs['kind'] as string,
      'aria-label': FRONT_MATTER_LABEL,
      spellcheck: 'false',
    },
    ['code', 0],
  ],
  parseMarkdown: {
    match: (node: MarkdownNode): boolean =>
      (FRONT_MATTER_KINDS as readonly string[]).includes(node.type),
    runner: (state: ParserState, node: MarkdownNode, type: NodeType): void => {
      const frontMatter: FrontMatterNode = node as unknown as FrontMatterNode;
      state.openNode(type, { kind: frontMatter.type });
      if (frontMatter.value.length > 0) {
        state.addText(frontMatter.value);
      }
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node: ProseMirrorNode): boolean => node.type.name === FRONT_MATTER_NODE,
    runner: (state: SerializerState, node: ProseMirrorNode): void => {
      state.addNode(node.attrs['kind'] as string, undefined, node.textContent);
    },
  },
}));

/**
 * Keeps front matter at the top of the document, the only place it is front matter; anywhere else it
 * would save as a divider and a heading.
 * - A change that would move the document's front matter down (a block dragged or typed above it) is
 *   refused.
 * - A line that is the front matter's own fence (`---` in YAML, `+++` in TOML) cannot be typed into
 *   it: it would close the front matter early, and the rest would read back as the document.
 * - Front matter arriving anywhere but the top (pasted mid-document) becomes a code block in its
 *   language, so nothing pasted is lost.
 */
export const frontMatterPlacement: $Prose = $prose(
  (): Plugin =>
    new Plugin({
      key: new PluginKey('studioFrontMatterPlacement'),
      filterTransaction: (transaction: Transaction, state: EditorState): boolean =>
        !transaction.docChanged ||
        ((!startsWithFrontMatter(state.doc) ||
          misplacedFrontMatter(transaction.doc).length === 0 ||
          startsWithFrontMatter(transaction.doc)) &&
          !holdsAFenceLine(transaction.doc)),
      appendTransaction: (
        _transactions: readonly Transaction[],
        _previous: EditorState,
        state: EditorState,
      ): Transaction | null => {
        const misplaced: readonly number[] = misplacedFrontMatter(state.doc);
        const codeBlock: NodeType | undefined = state.schema.nodes['code_block'];
        if (misplaced.length === 0 || codeBlock === undefined) {
          return null;
        }
        const transaction: Transaction = state.tr;
        for (const position of misplaced) {
          const kind: string | undefined = state.doc.nodeAt(position)?.attrs['kind'] as
            string | undefined;
          transaction.setNodeMarkup(position, codeBlock, { language: kind ?? '' });
        }
        return transaction;
      },
    }),
);

/**
 * The fence of each kind of front matter: a line holding only it, give or take trailing spaces, ends
 * the block.
 */
const FENCE_LINES: Readonly<Record<string, RegExp>> = {
  yaml: /^---[ \t]*$/m,
  toml: /^\+\+\+[ \t]*$/m,
};

/**
 * Gets whether the document's front matter holds a line that is its own fence.
 * @param doc The document.
 * @returns Returns true when the front matter would close early on reopening.
 */
export function holdsAFenceLine(doc: ProseMirrorNode): boolean {
  const first: ProseMirrorNode | null = doc.firstChild;
  if (first?.type.name !== FRONT_MATTER_NODE) {
    return false;
  }
  return FENCE_LINES[first.attrs['kind'] as string]?.test(first.textContent) ?? false;
}

/**
 * Gets whether a document starts with front matter.
 * @param doc The document.
 * @returns Returns true when its first block is front matter.
 */
function startsWithFrontMatter(doc: ProseMirrorNode): boolean {
  return doc.firstChild?.type.name === FRONT_MATTER_NODE;
}

/**
 * Finds the front matter a document holds anywhere but as its first block.
 * @param doc The document.
 * @returns Returns the positions of the misplaced front matter.
 */
export function misplacedFrontMatter(doc: ProseMirrorNode): readonly number[] {
  const misplaced: number[] = [];
  doc.forEach((child: ProseMirrorNode, offset: number, index: number): void => {
    if (index > 0 && child.type.name === FRONT_MATTER_NODE) {
      misplaced.push(offset);
    }
  });
  return misplaced;
}

/**
 * All front matter plugins combined.
 */
export const frontMatterPlugin: MilkdownPlugin[] = [
  ...remarkFrontMatter,
  frontMatterNode,
  frontMatterPlacement,
];
