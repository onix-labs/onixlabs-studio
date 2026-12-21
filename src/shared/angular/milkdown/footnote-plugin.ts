/**
 * Milkdown plugin for customizing footnote rendering.
 *
 * Features:
 * - Collects all footnote definitions and moves them to the end of the document
 * - Wraps footnotes in a section with an HR separator
 * - Styles footnote labels with muted color
 * - Moves footnote definitions inserted mid-document (pasted, or inserted as markdown) to that same
 *   section at the end, where reopening the saved file would put them (#1725)
 */

import { $node, $prose, $remark } from '@milkdown/kit/utils';
import type { $Node, $Prose, $Remark } from '@milkdown/utils';
import type { MilkdownPlugin } from '@milkdown/ctx';
import type {
  Node as ProseMirrorNode,
  NodeType,
  DOMOutputSpec,
  Slice,
} from '@milkdown/prose/model';
import { type EditorState, Plugin, PluginKey, type Transaction } from '@milkdown/prose/state';
import type { Step } from '@milkdown/prose/transform';
import type { NodeSchema, ParserState, SerializerState, MarkdownNode } from '@milkdown/transformer';
import type { Root, RootContent } from 'mdast';

/**
 * Number of footnote definitions required before a footnotes section is created.
 */
const NO_FOOTNOTES: number = 0;

/**
 * ProseMirror DOM-spec hole index marking where child content is rendered.
 */
const CONTENT_HOLE: number = 0;

/**
 * The name of a footnote definition's node in the document.
 */
const DEFINITION_NODE: string = 'footnote_definition';

/**
 * The name of the footnotes section's node in the document.
 */
const SECTION_NODE: string = 'footnotes_section';

/**
 * Describes a block of footnotes at the top of the document: a section, or a definition on its own.
 */
interface FootnoteBlock {
  /**
   * Gets the block's place among the document's blocks.
   */
  readonly index: number;

  /**
   * Gets where the block starts.
   */
  readonly from: number;

  /**
   * Gets where the block ends.
   */
  readonly to: number;

  /**
   * Gets the block's node.
   */
  readonly node: ProseMirrorNode;
}

/**
 * Interface for footnote definition nodes in mdast.
 */
interface FootnoteDefinition {
  type: 'footnoteDefinition';
  identifier: string;
  label?: string;
  children: RootContent[];
}

/**
 * Custom mdast node type for the footnotes section wrapper.
 */
interface FootnotesSection {
  type: 'footnotesSection';
  children: FootnoteDefinition[];
}

/**
 * Remark plugin that collects all footnote definitions and moves them
 * to the end of the document wrapped in a footnotesSection node.
 */
export const remarkFootnotesCollector: $Remark<'remarkFootnotesCollector', undefined> = $remark(
  'remarkFootnotesCollector',
  (): (() => (tree: Root) => Root) =>
    (): ((tree: Root) => Root) =>
    (tree: Root): Root => {
      const footnotes: FootnoteDefinition[] = [];
      const otherChildren: RootContent[] = [];

      // Separate footnote definitions from other content
      for (const child of tree.children) {
        if (child.type === 'footnoteDefinition') {
          footnotes.push(child as FootnoteDefinition);
        } else {
          otherChildren.push(child);
        }
      }

      // If there are no footnotes, return the tree unchanged
      if (footnotes.length === NO_FOOTNOTES) {
        return tree;
      }

      // Create the footnotes section wrapper
      const footnotesSection: FootnotesSection = {
        type: 'footnotesSection',
        children: footnotes,
      };

      // Rebuild the tree with footnotes at the end
      tree.children = [...otherChildren, footnotesSection as unknown as RootContent];

      return tree;
    },
);

/**
 * ProseMirror node schema for the footnotes section wrapper.
 * This renders an HR followed by the footnote definitions.
 */
export const footnotesSectionNode: $Node = $node('footnotes_section', (): NodeSchema => ({
  group: 'block',
  content: 'footnote_definition+',
  defining: true,
  isolating: true,
  attrs: {},
  parseDOM: [
    {
      tag: 'section.footnotes-section',
    },
  ],
  toDOM: (): DOMOutputSpec => {
    return [
      'section',
      { class: 'footnotes-section' },
      ['hr', { class: 'footnotes-separator' }],
      ['div', { class: 'footnotes-content' }, CONTENT_HOLE],
    ] as const;
  },
  parseMarkdown: {
    match: (node: MarkdownNode): boolean => node.type === 'footnotesSection',
    runner: (state: ParserState, node: MarkdownNode, type: NodeType): void => {
      const section: FootnotesSection = node as unknown as FootnotesSection;
      state.openNode(type);
      // Process each footnote definition - cast children to expected type
      state.next(section.children as unknown as Parameters<typeof state.next>[0]);
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node: ProseMirrorNode): boolean => node.type.name === 'footnotes_section',
    runner: (state: SerializerState, node: ProseMirrorNode): void => {
      // Serialize each child footnote definition directly
      // The footnote_definition nodes handle their own serialization
      node.content.forEach((child: ProseMirrorNode): void => {
        state.next(child);
      });
    },
  },
}));

/**
 * Keeps footnote definitions where reopening the saved file puts them: in one section after the rest
 * of the document. The collector above gathers them there as a file opens, but a definition inserted
 * as markdown or pasted lands where the cursor is, and a save writes it there — so reopening moved
 * it, and what the reader saw changed order (#1725). Here footnotes arriving anywhere else join the
 * section at the end as they arrive. Only a change that brings footnotes in moves them: text typed
 * after the section stays where it is typed. Dragging the section itself away from the end brings
 * footnotes in too, so it goes back: by design, as reopening the save would put it back anyway.
 */
export const footnotePlacement: $Prose = $prose(
  (): Plugin =>
    new Plugin({
      key: new PluginKey('studioFootnotePlacement'),
      appendTransaction: (
        transactions: readonly Transaction[],
        _previous: EditorState,
        state: EditorState,
      ): Transaction | null => (transactions.some(bringsFootnotes) ? gatherFootnotes(state) : null),
    }),
);

/**
 * Gets whether a transaction inserts a footnote definition, alone or in a section.
 * @param transaction The transaction.
 * @returns Returns true when one of its steps inserts footnotes.
 */
function bringsFootnotes(transaction: Transaction): boolean {
  return transaction.steps.some((step: Step): boolean => {
    const slice: Slice | undefined = (step as Step & { readonly slice?: Slice }).slice;
    let found: boolean = false;
    slice?.content.descendants((node: ProseMirrorNode): boolean => {
      found ||= node.type.name === DEFINITION_NODE;
      return !found;
    });
    return found;
  });
}

/**
 * Moves every footnote definition at the top of the document into one section after its other blocks,
 * as the collector arranges a file it opens. Definitions inside another block (a quote, a list) stay:
 * the collector leaves those where they are too.
 * @param state The editor's state.
 * @returns Returns the transaction that moves them, or null when they are where they belong.
 */
function gatherFootnotes(state: EditorState): Transaction | null {
  const section: NodeType | undefined = state.schema.nodes[SECTION_NODE];
  const blocks: FootnoteBlock[] = [];
  let lastContent: number = -1;
  state.doc.forEach((node: ProseMirrorNode, offset: number, index: number): void => {
    if (node.type.name === DEFINITION_NODE || node.type.name === SECTION_NODE) {
      blocks.push({ index, from: offset, to: offset + node.nodeSize, node });
    } else if (!isEmptyParagraph(node)) {
      lastContent = index;
    }
  });
  const only: FootnoteBlock | undefined = blocks.length === 1 ? blocks[0] : undefined;
  // Already in place: one section, with nothing but empty paragraphs after it.
  const placed: boolean = only?.node.type.name === SECTION_NODE && lastContent < only.index;
  if (section === undefined || blocks.length === 0 || placed) {
    return null;
  }
  const definitions: ProseMirrorNode[] = blocks.flatMap(
    (block: FootnoteBlock): ProseMirrorNode[] =>
      block.node.type.name === SECTION_NODE ? childrenOf(block.node) : [block.node],
  );
  const transaction: Transaction = state.tr;
  for (const block of [...blocks].reverse()) {
    transaction.delete(block.from, block.to);
  }
  transaction.insert(endOfContent(transaction.doc), section.create(null, definitions));
  return transaction;
}

/**
 * Gets whether a block is a paragraph with nothing in it, which a save leaves out.
 * @param node The block.
 * @returns Returns true for an empty paragraph.
 */
function isEmptyParagraph(node: ProseMirrorNode): boolean {
  return node.type.name === 'paragraph' && node.content.size === 0;
}

/**
 * Gets a node's children.
 * @param node The node.
 * @returns Returns its children, in order.
 */
function childrenOf(node: ProseMirrorNode): ProseMirrorNode[] {
  const children: ProseMirrorNode[] = [];
  node.forEach((child: ProseMirrorNode): void => {
    children.push(child);
  });
  return children;
}

/**
 * Finds where the document's content ends: after its last block that is not an empty paragraph, so
 * footnotes placed there come before the empty line the editor keeps at the end.
 * @param doc The document.
 * @returns Returns the position.
 */
function endOfContent(doc: ProseMirrorNode): number {
  let end: number = 0;
  doc.forEach((node: ProseMirrorNode, offset: number): void => {
    if (!isEmptyParagraph(node)) {
      end = offset + node.nodeSize;
    }
  });
  return end;
}

/**
 * All footnote plugins combined.
 */
export const footnotePlugin: MilkdownPlugin[] = [
  ...remarkFootnotesCollector,
  footnotesSectionNode,
  footnotePlacement,
];
