import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx } from '@milkdown/kit/core';
import type { MarkType, Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import {
  type EditorState,
  NodeSelection,
  type Selection,
  TextSelection,
  type Transaction,
} from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { MarkdownFormatState } from '@shared/angular/services/markdown-commands/markdown-commands';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { createStudioCrepe } from './create-studio-crepe';
import { blockTypeAt } from './markdown-block-type';
import { formatStateAt } from './markdown-format-state';
import type { MonacoCodeBlockDeps } from './monaco-code-block-plugin';

/**
 * Builds Monaco services that never load, so no fence builds a real editor.
 */
function fakeDeps(): Pick<MonacoCodeBlockDeps, 'monaco' | 'highlighter'> {
  return {
    monaco: {
      ensureLoaded: (): Promise<void> => Promise.resolve(),
      ensureLoadedIn: (): Promise<null> => Promise.resolve(null),
      getMonaco: (): undefined => undefined,
      getEditorOptions: (): object => ({}),
      getThemeName: (): string => 'onix-dark-outline',
    } as unknown as MonacoCodeBlockDeps['monaco'],
    highlighter: {
      colorize: (): Promise<string> => Promise.resolve(''),
      resolveLanguageId: (): string => 'plaintext',
      onRecolour: (): (() => void) => (): void => undefined,
    } as unknown as MonacoCodeBlockDeps['highlighter'],
  };
}

/**
 * Finds where a piece of text starts in a document.
 * @param doc The document.
 * @param text The text to find, within one text node.
 * @returns Returns the position of its first character.
 */
function positionOf(doc: ProseMirrorNode, text: string): number {
  let found: number = -1;
  doc.descendants((node: ProseMirrorNode, pos: number): boolean => {
    const index: number = node.isText ? (node.text ?? '').indexOf(text) : -1;
    if (found === -1 && index !== -1) {
      found = pos + index;
    }
    return found === -1;
  });
  if (found === -1) {
    throw new Error(`No "${text}" in the document`);
  }
  return found;
}

/**
 * Finds the position of the document's first node of a type.
 * @param doc The document.
 * @param name The node type's name.
 * @returns Returns the node's position.
 */
function nodePositionOf(doc: ProseMirrorNode, name: string): number {
  let found: number = -1;
  doc.descendants((node: ProseMirrorNode, pos: number): boolean => {
    if (found === -1 && node.type.name === name) {
      found = pos;
    }
    return found === -1;
  });
  return found;
}

/**
 * Places a collapsed caret one character into a piece of text.
 */
function caretIn(text: string): (state: EditorState) => Transaction {
  return (state: EditorState): Transaction =>
    state.tr.setSelection(TextSelection.create(state.doc, positionOf(state.doc, text) + 1));
}

/**
 * Selects from the start of one piece of text to the end of another.
 */
function range(first: string, last: string): (state: EditorState) => Transaction {
  return (state: EditorState): Transaction =>
    state.tr.setSelection(
      TextSelection.create(
        state.doc,
        positionOf(state.doc, first),
        positionOf(state.doc, last) + last.length,
      ),
    );
}

/**
 * Places a caret in some text, then toggles a mark there without typing — which only stores it.
 */
function storedAt(text: string, mark: string, on: boolean): (state: EditorState) => Transaction {
  return (state: EditorState): Transaction => {
    const tr: Transaction = caretIn(text)(state);
    const type: MarkType | undefined = state.schema.marks[mark];
    if (type === undefined) {
      throw new Error(`No ${mark} mark`);
    }
    return on ? tr.addStoredMark(type.create()) : tr.removeStoredMark(type);
  };
}

/**
 * Lists what a format state presses: each format that applies, and the style field's block type
 * when it is not a plain paragraph — the set the ribbon and the tool strip light.
 * @param format The format state.
 * @returns Returns the pressed names, sorted.
 */
function pressed(format: MarkdownFormatState): readonly string[] {
  const names: string[] = Object.entries(format)
    .filter(([, value]: [string, unknown]): boolean => value === true)
    .map(([name]: [string, unknown]): string => name);
  if (format.blockType !== 'paragraph') {
    names.push(`style:${format.blockType}`);
  }
  return names.sort();
}

/**
 * A row of the table: a document, where the selection goes, and what should be pressed.
 */
interface FormatCase {
  readonly name: string;
  readonly markdown: string;
  readonly select: (state: EditorState) => Transaction;
  readonly expected: readonly string[];
}

/**
 * The selection → pressed set table (#1604).
 */
const CASES: readonly FormatCase[] = [
  {
    name: 'bold in a numbered list',
    markdown: '1. plain **bold** text\n',
    select: caretIn('bold'),
    expected: ['bold', 'orderedList'],
  },
  {
    name: 'italic code in a quoted task item',
    markdown: '> - [ ] *`code`*\n',
    select: caretIn('code'),
    expected: ['blockquote', 'inlineCode', 'italic', 'style:blockquote', 'taskList'],
  },
  {
    name: 'a range whose every part is bold, only some italic',
    markdown: '**bold _both_** plain\n',
    select: range('bold', 'both'),
    expected: ['bold'],
  },
  {
    name: 'a range across bold and plain text',
    markdown: '**bold _both_** plain\n',
    select: range('bold', 'plain'),
    expected: [],
  },
  {
    name: 'bold stored at a collapsed caret in plain text',
    markdown: 'plain text\n',
    select: storedAt('plain', 'strong', true),
    expected: ['bold'],
  },
  {
    name: 'bold toggled off at a collapsed caret in bold text',
    markdown: '**bold** text\n',
    select: storedAt('bold', 'strong', false),
    expected: [],
  },
  {
    name: 'a caret at the end of bold text, where typing stays bold',
    markdown: '**bold** text\n',
    select: (state: EditorState): Transaction =>
      state.tr.setSelection(TextSelection.create(state.doc, positionOf(state.doc, 'bold') + 4)),
    expected: ['bold'],
  },
  {
    name: 'a selection inside a fence',
    markdown: '```ts\nconst a = 1;\n```\n',
    select: (state: EditorState): Transaction =>
      state.tr.setSelection(
        TextSelection.create(state.doc, nodePositionOf(state.doc, 'code_block') + 3),
      ),
    expected: ['style:code-block'],
  },
  {
    name: 'a fence selected whole',
    markdown: 'Before\n\n```ts\nconst a = 1;\n```\n',
    select: (state: EditorState): Transaction =>
      state.tr.setSelection(
        NodeSelection.create(state.doc, nodePositionOf(state.doc, 'code_block')),
      ),
    expected: ['style:code-block'],
  },
  {
    name: 'a heading in a quote',
    markdown: '> ## Title\n',
    select: caretIn('Title'),
    expected: ['blockquote', 'style:heading-2'],
  },
  {
    name: 'a bullet list in a numbered list',
    markdown: '1. one\n   - two\n',
    select: caretIn('two'),
    expected: ['bulletList', 'orderedList'],
  },
  {
    name: 'a task in a numbered list',
    markdown: '1. [ ] task\n',
    select: caretIn('task'),
    expected: ['orderedList', 'taskList'],
  },
  {
    name: 'a range across two items of one list',
    markdown: '- one\n- two\n',
    select: range('one', 'two'),
    expected: ['bulletList'],
  },
  {
    name: 'a range from a list into the paragraph after it',
    markdown: '- one\n\nafter\n',
    select: range('one', 'after'),
    expected: [],
  },
];

describe('formatStateAt', () => {
  let crepe: Crepe | undefined;
  let root: HTMLDivElement | undefined;

  /**
   * Boots the application's editor over the given markdown.
   */
  async function boot(markdown: string): Promise<EditorView> {
    root = document.createElement('div');
    document.body.appendChild(root);
    crepe = createStudioCrepe({
      root,
      defaultValue: markdown,
      resizableImages: false,
      monaco: fakeDeps().monaco,
      highlighter: fakeDeps().highlighter,
    });
    await crepe.create();
    return crepe.editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));
  }

  beforeAll((): void => {
    // jsdom lays nothing out, and a selection change asks where it landed.
    Object.defineProperty(Range.prototype, 'getClientRects', {
      value: (): DOMRectList => [] as unknown as DOMRectList,
      configurable: true,
    });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      value: (): DOMRect => new DOMRect(),
      configurable: true,
    });
  });

  afterEach(async (): Promise<void> => {
    await crepe?.destroy();
    crepe = undefined;
    root?.remove();
  });

  afterAll(drainMilkdownTimers);

  it.each(CASES)('$name', async ({ markdown, select, expected }: FormatCase) => {
    const view: EditorView = await boot(markdown);

    view.dispatch(select(view.state));

    expect(pressed(formatStateAt(view.state))).toEqual(expected);
  });

  it('blockTypeAt_aCaretInAHeading_namesItsLevel', async () => {
    const view: EditorView = await boot('### Title\n');
    view.dispatch(caretIn('Title')(view.state));

    const selection: Selection = view.state.selection;

    expect(blockTypeAt(selection)).toBe('heading-3');
  });

  it('blockTypeAt_aRangeAcrossAHeadingAndAParagraph_namesTheBlockTheyShare', async () => {
    const view: EditorView = await boot('# Title\n\nbody\n');
    view.dispatch(range('Title', 'body')(view.state));

    const selection: Selection = view.state.selection;

    expect(blockTypeAt(selection)).toBe('paragraph');
  });
});
