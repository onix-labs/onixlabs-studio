import { NgZone } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { Ctx } from '@milkdown/ctx';
import { parserCtx, serializerCtx } from '@milkdown/kit/core';
import { undoDepth } from '@milkdown/kit/prose/history';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { AllSelection, TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { Parser, Serializer } from '@milkdown/transformer';
import { MarkdownClipboard } from '@shared/angular/components/markdown-editor/markdown-clipboard';
import { MarkdownEditor } from '@shared/angular/components/markdown-editor/markdown-editor';
import { applyBlockType } from '@shared/angular/milkdown/markdown-block-type';
import { Autocomplete } from '@shared/angular/services/autocomplete/autocomplete';
import {
  MarkdownBlockType,
  MarkdownCommandHandler,
  MarkdownCommands,
} from '@shared/angular/services/markdown-commands/markdown-commands';
import { Monaco } from '@shared/angular/services/monaco/monaco';
import { MonacoHighlighter } from '@shared/angular/services/monaco/monaco-highlighter';
import { Settings } from '@shared/angular/services/settings/settings';
import { drainMilkdownTimers } from '@shared/angular/testing/drain-milkdown-timers';
import { FakeFenceMonaco } from '@shared/angular/testing/fake-fence-monaco';
import { fakeCodeBlockDeps } from '@shared/angular/testing/fake-code-block-deps';
import { fuzzBudgetOf } from '@shared/angular/testing/fuzz-budget-of';
import { fuzzTimeoutOf } from '@shared/angular/testing/fuzz-timeout-of';
import { stubCrepeEnvironment } from '@shared/angular/testing/stub-crepe-environment';
import * as fc from 'fast-check';
import type { MockInstance } from 'vitest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMarkdownCommandHandler } from './build-command-handler';
import { OutlineScrollSpy } from './outline-scroll-spy';

/**
 * The ribbon commands that take no argument, each called through {@link MarkdownCommands} as the
 * ribbon calls it.
 */
type PlainCommand =
  | 'cut'
  | 'cutAsPlaintext'
  | 'copy'
  | 'copyAsPlaintext'
  | 'paste'
  | 'pasteAsPlaintext'
  | 'pasteAsCode'
  | 'undo'
  | 'redo'
  | 'toggleBold'
  | 'toggleItalic'
  | 'toggleStrikethrough'
  | 'toggleInlineCode'
  | 'toggleBulletList'
  | 'toggleOrderedList'
  | 'toggleTaskList'
  | 'insertHorizontalRule';

/**
 * The commands that take markdown or text, each called through {@link MarkdownCommands}.
 */
type TextCommand =
  | 'insertMarkdown'
  | 'insertInlineMarkdown'
  | 'insertText'
  | 'appendMarkdown'
  | 'replaceActiveDocument';

/**
 * One step a fuzz run takes against the editor, plain data so a failing run can be stored and
 * replayed as a regression case.
 */
type FuzzStep =
  | { readonly kind: 'command'; readonly name: PlainCommand }
  | { readonly kind: 'text'; readonly name: TextCommand; readonly text: string }
  | { readonly kind: 'table'; readonly rows: number; readonly columns: number }
  | { readonly kind: 'blockType'; readonly blockType: MarkdownBlockType }
  | { readonly kind: 'heading'; readonly index: number }
  | { readonly kind: 'type'; readonly text: string }
  | { readonly kind: 'key'; readonly key: 'Enter' | 'Backspace' | 'Delete' }
  | { readonly kind: 'select'; readonly anchor: number; readonly head: number }
  | { readonly kind: 'selectAll' }
  | { readonly kind: 'enterFence'; readonly which: number }
  | { readonly kind: 'typeInFence'; readonly text: string }
  | { readonly kind: 'rebuild' }
  | { readonly kind: 'readOnly' };

/**
 * Holds the commands that take no argument.
 */
const PLAIN_COMMANDS: readonly PlainCommand[] = [
  'cut',
  'cutAsPlaintext',
  'copy',
  'copyAsPlaintext',
  'paste',
  'pasteAsPlaintext',
  'pasteAsCode',
  'undo',
  'redo',
  'toggleBold',
  'toggleItalic',
  'toggleStrikethrough',
  'toggleInlineCode',
  'toggleBulletList',
  'toggleOrderedList',
  'toggleTaskList',
  'insertHorizontalRule',
];

/**
 * Holds the commands that take markdown or text.
 */
const TEXT_COMMANDS: readonly TextCommand[] = [
  'insertMarkdown',
  'insertInlineMarkdown',
  'insertText',
  'appendMarkdown',
  'replaceActiveDocument',
];

/**
 * Holds every block type the ribbon's style field offers.
 */
const BLOCK_TYPES: readonly MarkdownBlockType[] = [
  'paragraph',
  'blockquote',
  'code-block',
  'heading-1',
  'heading-2',
  'heading-3',
  'heading-4',
  'heading-5',
  'heading-6',
  'alert-note',
  'alert-tip',
  'alert-important',
  'alert-caution',
  'alert-warning',
];

/**
 * Holds the markdown the insert, append and replace commands are handed: every kind of block, and
 * the inline constructs.
 */
const MARKDOWN_SAMPLES: readonly string[] = [
  'plain words',
  '**bold** and *italic*',
  '# Heading',
  '- item\n- item two',
  '1. first\n2. second',
  '- [ ] task',
  '> quote',
  '> [!NOTE]\n> alert',
  '```ts\nconst a = 1;\n```',
  '$$\nx^2\n$$',
  '| a | b |\n| - | - |\n| 1 | 2 |',
  '[link](https://example.com)',
  '![image](picture.png)',
  '<div>html</div>',
  'text[^1]\n\n[^1]: a note',
  '😀 emoji',
  '---',
  '',
];

/**
 * Holds what the fuzz types, character by character: the input rules' triggers and ordinary text.
 */
const TYPED_SAMPLES: readonly string[] = [
  'x',
  'word ',
  ' ',
  '# ',
  '## ',
  '> ',
  '- ',
  '* ',
  '1. ',
  '[ ] ',
  '```',
  '```ts ',
  '$$ ',
  '---',
  '**b**',
  '*i*',
  '~~s~~',
  '`c`',
  '~sub~',
  '^sup^',
  '$x$ ',
  '"quoted"',
  '...',
];

/**
 * Holds how many document positions a selection step's anchor and head range across: each is a
 * fraction of the document, in thousandths, so a stored step means the same place in any document.
 */
const POSITION_SCALE: number = 1000;

/**
 * Holds how long a fence editor takes to go once it loses focus, plus a margin.
 */
const FENCE_TEARDOWN_WAIT_MS: number = 200;

/**
 * Holds how long an editor may take to boot or rebuild before the wait gives up: well past vitest's
 * one-second default, which a loaded CI runner can exceed.
 */
const BOOT_TIMEOUT_MS: number = 10_000;

/**
 * Holds how long the test may take: two minutes for the CI-sized run, scaled by `STUDIO_FUZZ_RUNS`
 * for a soak.
 */
const FUZZ_TIMEOUT_MS: number = fuzzTimeoutOf(120_000);

/**
 * Builds a step.
 * @returns Returns the arbitrary.
 */
function stepArbitrary(): fc.Arbitrary<FuzzStep> {
  return fc.oneof(
    {
      weight: 6,
      arbitrary: fc
        .constantFrom(...PLAIN_COMMANDS)
        .map((name: PlainCommand): FuzzStep => ({ kind: 'command', name })),
    },
    {
      weight: 3,
      arbitrary: fc
        .tuple(fc.constantFrom(...TEXT_COMMANDS), fc.constantFrom(...MARKDOWN_SAMPLES))
        .map(([name, text]: [TextCommand, string]): FuzzStep => ({ kind: 'text', name, text })),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 4 }))
        .map(([rows, columns]: [number, number]): FuzzStep => ({ kind: 'table', rows, columns })),
    },
    {
      weight: 2,
      arbitrary: fc
        .constantFrom(...BLOCK_TYPES)
        .map((blockType: MarkdownBlockType): FuzzStep => ({ kind: 'blockType', blockType })),
    },
    {
      weight: 1,
      arbitrary: fc.nat({ max: 5 }).map((index: number): FuzzStep => ({ kind: 'heading', index })),
    },
    {
      weight: 6,
      arbitrary: fc
        .constantFrom(...TYPED_SAMPLES)
        .map((text: string): FuzzStep => ({ kind: 'type', text })),
    },
    {
      weight: 4,
      arbitrary: fc
        .constantFrom<'Enter' | 'Backspace' | 'Delete'>('Enter', 'Backspace', 'Delete')
        .map((key: 'Enter' | 'Backspace' | 'Delete'): FuzzStep => ({ kind: 'key', key })),
    },
    {
      weight: 4,
      arbitrary: fc
        .tuple(fc.nat({ max: POSITION_SCALE }), fc.nat({ max: POSITION_SCALE }))
        .map(([anchor, head]: [number, number]): FuzzStep => ({ kind: 'select', anchor, head })),
    },
    { weight: 1, arbitrary: fc.constant<FuzzStep>({ kind: 'selectAll' }) },
    {
      weight: 2,
      arbitrary: fc
        .nat({ max: 3 })
        .map((which: number): FuzzStep => ({ kind: 'enterFence', which })),
    },
    {
      weight: 2,
      arbitrary: fc
        .constantFrom('a', 'const b = 2;', '\n', '$$')
        .map((text: string): FuzzStep => ({ kind: 'typeInFence', text })),
    },
    { weight: 1, arbitrary: fc.constant<FuzzStep>({ kind: 'rebuild' }) },
    { weight: 1, arbitrary: fc.constant<FuzzStep>({ kind: 'readOnly' }) },
  );
}

/**
 * Holds the document each fuzz run starts from: a little of everything, two fences among it.
 */
const STARTING_DOCUMENT: string = [
  '# Title',
  '',
  'Some **bold** and *italic* text with `code` and a [link](https://example.com).',
  '',
  '- one',
  '- two',
  '  - nested',
  '',
  '```ts',
  'const x = 1;',
  '```',
  '',
  '> a quote',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '$$',
  'E = mc^2',
  '$$',
  '',
].join('\n');

/**
 * An in-memory clipboard, standing in for the system one jsdom lacks.
 */
class FakeClipboard {
  public text: string = 'pasted **text**';

  public readText(): Promise<string> {
    return Promise.resolve(this.text);
  }

  public writeText(text: string): Promise<void> {
    this.text = text;
    return Promise.resolve();
  }
}

/**
 * Waits for the work a step set off — a paste reading the clipboard, a fence loading Monaco — to run.
 * @returns Resolves once the queue has drained.
 */
async function settle(): Promise<void> {
  for (let turn: number = 0; turn < 3; turn++) {
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 0);
    });
  }
}

/**
 * Trims the blank lines a document's end gains and loses as the editor adds and removes its trailing
 * paragraph, which is plumbing, not content.
 * @param markdown The markdown.
 * @returns Returns the markdown without trailing whitespace.
 */
function withoutTrailingBlank(markdown: string): string {
  return markdown.replace(/\s+$/, '');
}

/**
 * Collapses runs of whitespace and trims the ends. Spaces at the edge of a block or a table cell mean
 * nothing in markdown — the parser drops them — so text that differs only there is the same text.
 * @param text The text.
 * @returns Returns the text with its whitespace collapsed.
 */
function collapsedWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Reads a document's text, a space between blocks and nothing for an inline atom (a raw HTML tag),
 * with its whitespace collapsed.
 * @param doc The document.
 * @returns Returns the text.
 */
function textOf(doc: ProseMirrorNode): string {
  return collapsedWhitespace(doc.textBetween(0, doc.content.size, ' ', ''));
}

/**
 * Drives one booted editor through fuzz steps, checking the invariants after each.
 */
class FuzzSession {
  /**
   * Holds the document the editor's undo history starts at: the starting document, or the document
   * as it stood when a rebuild cleared the history.
   */
  private undoBaseline: string = '';

  /**
   * Holds how many times the editor has reported ready.
   */
  private readies: number = 0;

  public constructor(
    private readonly fixture: ComponentFixture<MarkdownEditor>,
    private readonly commands: MarkdownCommands,
    private readonly monaco: FakeFenceMonaco,
    private readonly settings: Settings,
    private readonly consoleErrors: MockInstance,
    private readonly consoleWarnings: MockInstance,
  ) {
    fixture.componentInstance.ready.subscribe((): void => {
      this.readies++;
    });
  }

  /**
   * Gets the pane.
   */
  private get pane(): MarkdownEditor {
    return this.fixture.componentInstance;
  }

  /**
   * Gets the live view.
   */
  private get view(): EditorView {
    const view: EditorView | null = this.pane.getEditorView();
    if (view === null) {
      throw new Error('The editor has no view');
    }
    return view;
  }

  /**
   * Boots the editor over the starting document and registers its command handler, as the markdown
   * view does.
   */
  public async start(): Promise<void> {
    this.fixture.componentRef.setInput('content', STARTING_DOCUMENT);
    this.fixture.detectChanges();
    await vi.waitFor(
      (): void => {
        expect(this.readies).toBeGreaterThan(0);
      },
      { timeout: BOOT_TIMEOUT_MS },
    );
    const handler: MarkdownCommandHandler = buildMarkdownCommandHandler({
      clipboard: new MarkdownClipboard((): MarkdownEditor => this.pane),
      outline: new OutlineScrollSpy(
        (): MarkdownEditor => this.pane,
        this.commands,
        TestBed.inject(NgZone),
        (): boolean => true,
      ),
      paneOf: (): MarkdownEditor => this.pane,
      setBlockType: (blockType: MarkdownBlockType): void => applyBlockType(this.pane, blockType),
    });
    this.commands.register('fuzz', handler);
    this.undoBaseline = this.pane.getMarkdown();
  }

  /**
   * Takes one step and checks the invariants after it.
   * @param step The step.
   * @param index The step's place in the run, for the failure message.
   */
  public async take(step: FuzzStep, index: number): Promise<void> {
    await this.apply(step);
    await settle();
    this.checkInvariants(`after step ${index} ${JSON.stringify(step)}`);
  }

  /**
   * Ends the run: every fence editor goes once focus leaves the fences, undo walks the history back
   * to where it started, and tearing the editor down leaves no fence editor or model behind.
   */
  public async finish(): Promise<void> {
    if (this.pane.readOnly()) {
      this.fixture.componentRef.setInput('readOnly', false);
      this.fixture.detectChanges();
    }
    this.view.focus();
    await new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, FENCE_TEARDOWN_WAIT_MS);
    });
    expect(
      this.monaco.liveEditors,
      'fence editors still live once focus left them',
    ).toBeLessThanOrEqual(1);

    for (let guard: number = 0; undoDepth(this.view.state) > 0 && guard < 1000; guard++) {
      this.commands.undo();
    }
    await settle();
    expect(
      withoutTrailingBlank(this.pane.getMarkdown()),
      'undoing every step returns the document to where its history starts',
    ).toBe(withoutTrailingBlank(this.undoBaseline));
    this.checkInvariants('after undoing every step');
  }

  /**
   * Applies a step.
   * @param step The step.
   */
  private async apply(step: FuzzStep): Promise<void> {
    switch (step.kind) {
      case 'command':
        this.commands[step.name]();
        return;
      case 'text':
        if (step.name === 'replaceActiveDocument') {
          this.commands.replaceActiveDocument(step.text);
        } else {
          this.commands[step.name](step.text);
        }
        return;
      case 'table':
        this.commands.insertTable(step.rows, step.columns);
        return;
      case 'blockType':
        this.commands.setBlockType(step.blockType);
        return;
      case 'heading':
        this.commands.goToHeading(step.index);
        return;
      case 'type':
        this.type(step.text);
        return;
      case 'key':
        this.press(step.key);
        return;
      case 'select':
        this.select(step.anchor, step.head);
        return;
      case 'selectAll':
        this.view.focus();
        this.view.dispatch(this.view.state.tr.setSelection(new AllSelection(this.view.state.doc)));
        return;
      case 'enterFence':
        this.enterFence(step.which);
        return;
      case 'typeInFence':
        this.monaco.typeIntoFocusedEditor(step.text);
        return;
      case 'rebuild':
        await this.rebuild();
        return;
      case 'readOnly':
        this.fixture.componentRef.setInput('readOnly', !this.pane.readOnly());
        this.fixture.detectChanges();
        return;
    }
  }

  /**
   * Types text a character at a time, as the browser reports input: into a focused fence's editor if
   * one has focus, or else through the editor's input rules — and not at all into a read-only editor.
   * @param text The text.
   */
  private type(text: string): void {
    if (this.monaco.typeIntoFocusedEditor(text)) {
      return;
    }
    for (const character of text) {
      const view: EditorView = this.view;
      if (!view.editable) {
        return;
      }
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

  /**
   * Presses a key on the editor, unless a fence's editor has the keyboard.
   * @param key The key.
   */
  private press(key: string): void {
    if (this.monaco.typeIntoFocusedEditor('')) {
      return;
    }
    this.view.dom.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  }

  /**
   * Selects between two places, each a fraction of the document, as a drag of the mouse would.
   * @param anchor Where the selection starts, in thousandths of the document.
   * @param head Where it ends, in thousandths of the document.
   */
  private select(anchor: number, head: number): void {
    const view: EditorView = this.view;
    const size: number = view.state.doc.content.size;
    const at: (fraction: number) => number = (fraction: number): number =>
      Math.round((fraction / POSITION_SCALE) * size);
    view.focus();
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.between(view.state.doc.resolve(at(anchor)), view.state.doc.resolve(at(head))),
      ),
    );
  }

  /**
   * Presses into one of the document's fences, which mounts its editor.
   * @param which Which fence, counted round the fences there are.
   */
  private enterFence(which: number): void {
    const bodies: NodeListOf<HTMLElement> = this.view.dom.querySelectorAll<HTMLElement>(
      '.milkdown-monaco-code-block__body',
    );
    if (bodies.length === 0) {
      return;
    }
    bodies[which % bodies.length].dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
  }

  /**
   * Changes a setting that rebuilds the editor, and waits for the new one.
   */
  private async rebuild(): Promise<void> {
    const before: number = this.readies;
    this.settings.set(
      'markdownEditor.convertEmoji',
      !this.settings.get('markdownEditor.convertEmoji'),
    );
    TestBed.tick();
    await vi.waitFor(
      (): void => {
        expect(this.readies).toBeGreaterThan(before);
      },
      { timeout: BOOT_TIMEOUT_MS },
    );
    // A rebuilt editor starts a fresh history.
    this.undoBaseline = this.pane.getMarkdown();
  }

  /**
   * Checks what must hold after every step.
   * @param where Which step, for the failure message.
   */
  private checkInvariants(where: string): void {
    const view: EditorView = this.view;
    const doc: ProseMirrorNode = view.state.doc;
    expect((): void => doc.check(), `the document is valid ${where}`).not.toThrow();
    const { from, to }: { from: number; to: number } = view.state.selection;
    expect(
      from >= 0 && from <= to && to <= doc.content.size,
      `the selection is in range ${where}`,
    ).toBe(true);

    const crepe: ReturnType<MarkdownEditor['getCrepe']> = this.pane.getCrepe();
    crepe?.editor.action((ctx: Ctx): void => {
      const serializer: Serializer = ctx.get(serializerCtx);
      const parser: Parser = ctx.get(parserCtx);
      const saved: string = serializer(doc);
      const reopened: ProseMirrorNode = parser(saved);
      expect(textOf(reopened), `the text survives a save and reopen ${where}`).toBe(textOf(doc));
      const resaved: string = serializer(reopened);
      expect(serializer(parser(resaved)), `a reopened save saves stably ${where}`).toBe(resaved);
    });

    expect(this.monaco.liveEditors, `fence editors live ${where}`).toBeLessThanOrEqual(2);
    expect(messagesOf(this.consoleErrors), `console.error ${where}`).toEqual([]);
    expect(messagesOf(this.consoleWarnings), `console.warn ${where}`).toEqual([]);
  }
}

/**
 * Reads what a console spy was called with, one line per call, for a failure message that says what
 * was logged.
 * @param spy The spy.
 * @returns Returns the calls.
 */
function messagesOf(spy: MockInstance): readonly string[] {
  return spy.mock.calls.map((call: unknown[]): string =>
    call
      .map((part: unknown): string => (part instanceof Error ? part.message : String(part)))
      .join(' '),
  );
}

describe('markdown commands, fuzzed (#1609)', () => {
  let monaco: FakeFenceMonaco;
  let fenceEditorsMounted: number = 0;
  let consoleErrors: MockInstance;
  let consoleWarnings: MockInstance;

  /**
   * Runs one sequence of steps against a freshly booted editor, from start to teardown.
   * @param steps The steps.
   */
  async function run(steps: readonly FuzzStep[]): Promise<void> {
    monaco = new FakeFenceMonaco();
    consoleErrors.mockClear();
    consoleWarnings.mockClear();
    const settings: Settings = TestBed.inject(Settings);
    const convertEmoji: boolean = settings.get('markdownEditor.convertEmoji');
    const fixture: ComponentFixture<MarkdownEditor> = TestBed.createComponent(MarkdownEditor);
    const session: FuzzSession = new FuzzSession(
      fixture,
      TestBed.inject(MarkdownCommands),
      monaco,
      settings,
      consoleErrors,
      consoleWarnings,
    );
    try {
      await session.start();
      for (const [index, step] of steps.entries()) {
        await session.take(step, index);
      }
      await session.finish();
    } finally {
      TestBed.inject(MarkdownCommands).forget('fuzz');
      fixture.destroy();
      settings.set('markdownEditor.convertEmoji', convertEmoji);
      await settle();
      fenceEditorsMounted += monaco.createdEditors;
    }
    expect(monaco.liveEditors, 'fence editors left after the editor went').toBe(0);
    expect(monaco.liveModels, 'fence models left after the editor went').toBe(0);
  }

  beforeAll(() => {
    stubCrepeEnvironment();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: new FakeClipboard(),
    });
    // jsdom has no execCommand; a browser refusing the command returns false.
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: (): boolean => false,
    });
  });

  beforeEach(async () => {
    consoleErrors = vi.spyOn(console, 'error');
    consoleWarnings = vi.spyOn(console, 'warn');
    await TestBed.configureTestingModule({
      imports: [MarkdownEditor],
      providers: [
        // Each run brings its own fake, reached through the one provider the module was built with.
        {
          provide: Monaco,
          useValue: {
            ensureLoadedIn: (target: Document): ReturnType<Monaco['ensureLoadedIn']> =>
              monaco.service.ensureLoadedIn(target),
            getEditorOptions: (): object => ({}),
            getThemeName: (): string => 'onix-dark-outline',
          },
        },
        { provide: MonacoHighlighter, useValue: fakeCodeBlockDeps().highlighter },
        {
          provide: Autocomplete,
          useValue: {
            attach: (): (() => void) => (): void => undefined,
            showing: (): boolean => false,
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    Reflect.deleteProperty(navigator, 'clipboard');
    Reflect.deleteProperty(document, 'execCommand');
    await drainMilkdownTimers();
  });

  // Faults the fuzz found, each stored as its shrunk run. They were pinned as failing until #1660
  // mended them, and the generator now offers what they need: one-row tables, raw text across lines.
  describe('regressions', () => {
    // The table modal offers one row (the header alone), and inserting it left a table with no
    // body row, which the schema forbade: the document no longer validated. Seed 1609.
    it('insertTable_ofOneRow_keepsTheDocumentValid (#1660 finding 2)', async () => {
      await run([{ kind: 'table', rows: 1, columns: 1 }]);
    });

    // Raw text (the Insert Text command, which the emoji picker uses) went in as it came, line
    // breaks and all: across lines in a heading, the save split the heading, and the bold around it
    // reopened as literal asterisks. Each line after the first is now a paragraph. Seed 1609.
    it('insertText_acrossLinesInABoldHeading_survivesASave (#1660 finding 3)', async () => {
      await run([
        { kind: 'command', name: 'toggleBold' },
        { kind: 'text', name: 'insertText', text: '| a | b |\n| - | - |\n| 1 | 2 |' },
      ]);
    });

    // Bold or struck-through text that ends in punctuation, or in a subscript's closing tag, saved
    // with its closing delimiter straight before a letter ("~~...~~Title", "**x<sub>sub</sub>**Title").
    // Markdown cannot close a run there, so the reopened text showed the delimiters as literal
    // characters; the letter is now written as a character reference. Seeds 3 and 1 under
    // STUDIO_FUZZ_RUNS=4.
    it('strikethrough_endingInPunctuationBeforeALetter_survivesASave (#1660 finding 4)', async () => {
      await run([
        { kind: 'command', name: 'toggleStrikethrough' },
        { kind: 'type', text: '...' },
      ]);
    });

    it('bold_endingInSubscriptBeforeALetter_survivesASave (#1660 finding 4)', async () => {
      await run([
        { kind: 'command', name: 'toggleBold' },
        { kind: 'type', text: 'x' },
        { kind: 'type', text: '~sub~' },
      ]);
    });

    // Turning a tip alert into a note alert wrapped a note inside the tip, whose "[!NOTE]" marker
    // reopened as text; it now changes the alert's type. Seed 2 under STUDIO_FUZZ_RUNS=4.
    it('blockType_alertToAnotherAlert_survivesASave (#1660 finding 5)', async () => {
      await run([
        { kind: 'blockType', blockType: 'alert-tip' },
        { kind: 'blockType', blockType: 'alert-note' },
      ]);
    });

    // Superscript then subscript typed at the start of a heading: the save lost the subscript's text.
    // Typed in a heading, the subscript sits inside the superscript, and a superscript was written
    // as raw HTML holding only its first run's text. It is now written as tags around everything it
    // holds. Seed 1 under STUDIO_FUZZ_RUNS=4 (#1724).
    it('superscriptThenSubscript_inAHeading_survivesASave (#1724)', async () => {
      await run([
        { kind: 'type', text: '^sup^' },
        { kind: 'type', text: '~sub~' },
      ]);
    });

    // A subscript typed over text that is partly italic keeps the italic, and the save keeps all of
    // its text: a subscript of more than one run was saved as its first run alone (#1748).
    it('subscript_partlyItalic_survivesASave (#1748)', async () => {
      await run([
        { kind: 'type', text: '~a' },
        { kind: 'command', name: 'toggleItalic' },
        { kind: 'type', text: 'b~' },
      ]);
    });

    // A footnote inserted at the start of the heading: its definition stayed where it was inserted,
    // and reopening the save moved it to the end. It now moves there as it arrives. Seed 1609 under
    // STUDIO_FUZZ_RUNS=4.
    it('insertMarkdown_aFootnoteInAHeading_survivesASave (#1725)', async () => {
      await run([{ kind: 'text', name: 'insertMarkdown', text: 'text[^1]\n\n[^1]: a note' }]);
    });
  });

  it(
    'anySequenceOfCommands_keepsTheEditorValid_andUndoesBackToTheStart',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(stepArbitrary(), { minLength: 1, maxLength: 25 }),
          async (steps: FuzzStep[]): Promise<void> => {
            await run(steps);
          },
        ),
        fuzzBudgetOf(1609, 20),
      );

      // A fuzz whose fences never mounted an editor never tested the one-editor rule.
      expect(fenceEditorsMounted, 'fence editors the fuzz mounted').toBeGreaterThan(0);
    },
    FUZZ_TIMEOUT_MS,
  );
});
