/**
 * Keeps the markdown in an image's alt text through a save (#1660).
 *
 * remark reads an image's alt text as plain text: `![alt *text*](a.png)` gives the alt `alt text`,
 * and the editor's image holds only that, so a save wrote `![alt text](a.png)` and the emphasis was
 * gone. Here the alt text's markdown, as the file wrote it, is read from the file as it opens and
 * kept beside the plain alt text, and a save writes it back — as long as the alt text is still what
 * that markdown reads as. An alt text edited since is written from the edit, escaped as usual.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { remarkCtx, remarkStringifyOptionsCtx } from '@milkdown/kit/core';
import { imageSchema } from '@milkdown/kit/preset/commonmark';
import type { DOMOutputSpec, Node as ProseMirrorNode, NodeType } from '@milkdown/kit/prose/model';
import { $remark } from '@milkdown/kit/utils';
import type {
  MarkdownNode,
  NodeSchema,
  ParserState,
  RemarkParser,
  SerializerState,
} from '@milkdown/transformer';
import type { $Remark } from '@milkdown/utils';
import type { Image, Nodes, Parents, Root } from 'mdast';
import { defaultHandlers, type Handle, type Info, type State } from 'mdast-util-to-markdown';
import type { Options as StringifyOptions } from 'remark-stringify';
import { visit } from 'unist-util-visit';
import type { VFile } from 'vfile';

/**
 * Holds the name of the attribute, and of the mdast field, that carries an alt text's markdown.
 */
const MARKDOWN_ALT: string = 'markdownAlt';

/**
 * Holds the length of `![`, which opens an image.
 */
const IMAGE_OPENING_LENGTH: number = 2;

/**
 * Holds a destination to read an alt text's markdown against: any will do.
 */
const PROBE_DESTINATION: string = '(x)';

/**
 * Describes an image in mdast with the alt text's markdown it may carry.
 */
interface MarkedImage extends Image {
  /**
   * Gets the alt text's markdown, as the file wrote it, where it differs from the plain alt text.
   */
  markdownAlt?: string;
}

/**
 * Reads the markdown between an image's `![` and its closing `]`: brackets nest, a backslash escapes
 * the character after it, and a code span hides any bracket inside it.
 * @param source The file's text.
 * @param start Where the image starts, at its `!`.
 * @returns Returns the alt text's markdown, or undefined where the label does not close.
 */
export function altMarkdownAt(source: string, start: number): string | undefined {
  const from: number = start + IMAGE_OPENING_LENGTH;
  let depth: number = 1;
  let index: number = from;
  while (index < source.length) {
    const character: string = source.charAt(index);
    if (character === '\\') {
      index += 2;
      continue;
    }
    if (character === '`') {
      const run: string = /^`+/.exec(source.slice(index))?.[0] ?? '`';
      const close: number = source.indexOf(run, index + run.length);
      index = close === -1 ? index + run.length : close + run.length;
      continue;
    }
    if (character === '[') {
      depth++;
    } else if (character === ']') {
      depth--;
      if (depth === 0) {
        return source.slice(from, index);
      }
    }
    index++;
  }
  return undefined;
}

/**
 * Reads the plain alt text a piece of alt-text markdown gives, with the editor's own parser.
 * @param remark The editor's remark processor.
 * @param markdown The alt text's markdown.
 * @returns Returns the plain alt text, or undefined where the markdown is not an image's alt text.
 */
function plainAltOf(remark: RemarkParser, markdown: string): string | undefined {
  const tree: Root = remark.parse(`![${markdown}]${PROBE_DESTINATION}`);
  let alt: string | undefined;
  visit(tree, 'image', (image: Image): void => {
    alt ??= image.alt ?? '';
  });
  return alt;
}

/**
 * Remark plugin that notes, on each image whose alt text the file wrote with markdown in it, that
 * markdown.
 */
const remarkImageAlt: $Remark<'remarkImageAlt', undefined> = $remark(
  'remarkImageAlt',
  (): (() => (tree: Root, file: VFile) => Root) =>
    (): ((tree: Root, file: VFile) => Root) =>
    (tree: Root, file: VFile): Root => {
      const source: string = String(file.value ?? '');
      visit(tree, 'image', (image: MarkedImage): void => {
        const start: number | undefined = image.position?.start.offset;
        if (start === undefined || source.slice(start, start + IMAGE_OPENING_LENGTH) !== '![') {
          return;
        }
        const markdown: string | undefined = altMarkdownAt(source, start);
        if (markdown !== undefined && markdown !== (image.alt ?? '')) {
          image.markdownAlt = markdown;
        }
      });
      return tree;
    },
);

/**
 * Renders an image as the base schema does, without the alt text's markdown: that is the file's, not
 * the page's, and stays off the image element.
 * @param toDOM The base schema's renderer.
 * @param node The image.
 * @returns Returns the rendering.
 */
function withoutMarkdownAlt(
  toDOM: ((node: ProseMirrorNode) => DOMOutputSpec) | undefined,
  node: ProseMirrorNode,
): DOMOutputSpec {
  const spec: DOMOutputSpec = toDOM === undefined ? ['img', { ...node.attrs }] : toDOM(node);
  if (!Array.isArray(spec)) {
    return spec;
  }
  const [tag, attributes, ...rest] = spec as readonly unknown[];
  if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) {
    return spec;
  }
  const kept: Record<string, unknown> = { ...(attributes as Record<string, unknown>) };
  delete kept[MARKDOWN_ALT];
  return [tag, kept, ...rest] as unknown as DOMOutputSpec;
}

/**
 * The image schema with an attribute for the alt text's markdown, read from the file and written
 * back while the alt text is unchanged. Use it after Crepe's features, so it replaces theirs.
 */
const imageAltSchema: MilkdownPlugin[] = imageSchema.extendSchema(
  (previous: (ctx: Ctx) => NodeSchema): ((ctx: Ctx) => NodeSchema) =>
    (ctx: Ctx): NodeSchema => {
      const base: NodeSchema = previous(ctx);
      return {
        ...base,
        attrs: { ...base.attrs, [MARKDOWN_ALT]: { default: '', validate: 'string' } },
        toDOM: (node: ProseMirrorNode): DOMOutputSpec => withoutMarkdownAlt(base.toDOM, node),
        parseMarkdown: {
          match: base.parseMarkdown.match,
          runner: (state: ParserState, node: MarkdownNode, type: NodeType): void => {
            state.addNode(type, {
              src: node['url'] as string,
              alt: (node['alt'] as string | null) ?? '',
              title: (node['title'] as string | null) ?? '',
              [MARKDOWN_ALT]: (node[MARKDOWN_ALT] as string | undefined) ?? '',
            });
          },
        },
        toMarkdown: {
          match: base.toMarkdown.match,
          runner: (state: SerializerState, node: ProseMirrorNode): void => {
            const markdown: string = node.attrs[MARKDOWN_ALT] as string;
            const alt: string = node.attrs['alt'] as string;
            const kept: boolean =
              markdown.length > 0 && plainAltOf(ctx.get(remarkCtx), markdown) === alt;
            state.addNode('image', undefined, undefined, {
              title: node.attrs['title'] as string,
              url: node.attrs['src'] as string,
              alt,
              ...(kept ? { [MARKDOWN_ALT]: markdown } : {}),
            });
          },
        },
      };
    },
);

/**
 * Writes an image with its alt text's markdown as it is, where the image carries it, and otherwise
 * as the serialiser always has.
 */
const imageHandler: Handle = Object.assign(
  (node: MarkedImage, parent: Parents | undefined, state: State, info: Info): string => {
    // Alt-text markdown across lines would end a heading or a table row; the plain text is written.
    if (node.markdownAlt === undefined || /[\r\n]/.test(node.markdownAlt)) {
      return defaultHandlers.image(node, parent, state, info);
    }
    // In a table cell an unescaped bar would end the cell.
    const markdown: string = (state.stack as readonly string[]).includes('tableCell')
      ? node.markdownAlt.replace(/(?<!\\)\|/g, '\\|')
      : node.markdownAlt;
    // Written with no alt text, the image is `![](…)`; the markdown goes between the brackets.
    const written: string = defaultHandlers.image({ ...node, alt: '' }, parent, state, info);
    return `![${markdown}${written.slice(IMAGE_OPENING_LENGTH)}`;
  },
  { peek: (): string => '!' },
);

/**
 * Hands the serialiser the image handler that writes alt-text markdown.
 * @param ctx The editor's context.
 * @returns Returns the plugin's cleanup.
 */
const imageAltStringify: MilkdownPlugin = (ctx: Ctx): (() => void) => {
  ctx.update(remarkStringifyOptionsCtx, (previous: StringifyOptions): StringifyOptions => ({
    ...previous,
    handlers: { ...previous.handlers, image: imageHandler as (node: Nodes) => string },
  }));
  return (): void => undefined;
};

/**
 * Every part of keeping an image's alt-text markdown.
 */
export const imageAltPlugin: MilkdownPlugin[] = [
  ...remarkImageAlt,
  ...imageAltSchema,
  imageAltStringify,
];
