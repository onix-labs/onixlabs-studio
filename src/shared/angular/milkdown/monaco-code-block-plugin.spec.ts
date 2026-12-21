import { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/ctx';
import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from '@milkdown/kit/core';
import { history } from '@milkdown/kit/plugin/history';
import { commonmark } from '@milkdown/kit/preset/commonmark';
import { closeHistory, undoDepth } from '@milkdown/kit/prose/history';
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import {
  createMonacoCodeBlockPlugin,
  enterFenceByArrow,
  MonacoCodeBlockDeps,
} from './monaco-code-block-plugin';

/**
 * Builds fake Monaco services for the node view: Monaco never "loads", so the view stays on its
 * placeholder path and never constructs a real editor (which jsdom could not host anyway).
 * @returns Returns the fake dependencies.
 */
function fakeDeps(): MonacoCodeBlockDeps {
  return {
    monaco: {
      ensureLoadedIn: (): Promise<never> => Promise.reject(new Error('No Monaco in jsdom.')),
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
 * A disposable listener registration.
 */
class Registration {
  public disposed: boolean = false;

  public constructor(private readonly clear: () => void) {}

  public dispose(): void {
    this.disposed = true;
    this.clear();
  }
}

/**
 * A place in a model.
 */
class FakePosition {
  public constructor(
    public readonly offset: number,
    public readonly lineNumber: number,
    public readonly column: number = 1,
  ) {}
}

/**
 * A text model holding a plain string.
 */
class FakeModel {
  public disposed: boolean = false;

  public constructor(
    public value: string,
    public language: string,
  ) {}

  public getValue(): string {
    return this.value;
  }

  public getValueLength(): number {
    return this.value.length;
  }

  public getLineCount(): number {
    return this.value.split('\n').length;
  }

  public getPositionAt(offset: number): FakePosition {
    const lines: string[] = this.value.slice(0, offset).split('\n');
    return new FakePosition(offset, lines.length, lines[lines.length - 1].length + 1);
  }

  public getOffsetAt(position: FakePosition): number {
    return position.offset;
  }

  public getLineMaxColumn(lineNumber: number): number {
    return (this.value.split('\n')[lineNumber - 1] ?? '').length + 1;
  }

  public applyEdits(edits: readonly FakeEdit[]): void {
    for (const edit of edits) {
      this.value =
        this.value.slice(0, edit.range.from) + edit.text + this.value.slice(edit.range.to);
    }
  }

  public dispose(): void {
    this.disposed = true;
  }
}

/**
 * The range of an edit.
 */
interface FakeRange {
  readonly from: number;
  readonly to: number;
}

/**
 * An edit a fence applies to its model.
 */
interface FakeEdit {
  readonly range: FakeRange;
  readonly text: string;
}

/**
 * A caret or selection, whose positions are offsets.
 */
class FakeSelection {
  public model: FakeModel = new FakeModel('', '');

  public constructor(
    public readonly start: number,
    public readonly end: number,
  ) {}

  public isEmpty(): boolean {
    return this.start === this.end;
  }

  public getStartPosition(): FakePosition {
    return this.model.getPositionAt(this.start);
  }

  public getEndPosition(): FakePosition {
    return this.model.getPositionAt(this.end);
  }
}

/**
 * The key a fence's editor reports, as far as a fence reads it.
 */
interface FakeKey {
  readonly keyCode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly browserEvent: { readonly isComposing: boolean };
  readonly equals: (keybinding: number) => boolean;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
}

/**
 * The modifiers a chord is built from, as Monaco numbers them.
 */
const keyMods: Readonly<Record<string, number>> = {
  CtrlCmd: 2048,
  Shift: 1024,
  Alt: 512,
  WinCtrl: 256,
};

/**
 * The modifiers held for a key press.
 */
interface FakeModifiers {
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
}

/**
 * The key codes the fence switches on.
 */
const keyCodes: Readonly<Record<string, number>> = {
  UpArrow: 1,
  DownArrow: 2,
  LeftArrow: 3,
  RightArrow: 4,
  Enter: 5,
  Backspace: 6,
  Escape: 7,
  KeyZ: 8,
  KeyY: 9,
  KEY_IN_COMPOSITION: 10,
};

/**
 * A standalone editor that renders a textarea, so focus is real and everything else is scripted.
 */
class FakeEditor {
  public selection: FakeSelection = new FakeSelection(0, 0);
  public disposed: boolean = false;
  public laidOutHeight: number = 0;
  public contentHeight: number = 10;
  public contextKeys: string[] = [];
  public changeListener: ((event: FakeChange) => void) | null = null;
  public blurListener: (() => void) | null = null;
  public sizeListener: (() => void) | null = null;
  public keyListener: ((event: FakeKey) => void) | null = null;
  public focusListener: (() => void) | null = null;
  public caretListener: (() => void) | null = null;
  public readOnly: boolean = false;
  /**
   * How many rows each line wraps across, by line number; a line not named takes one row.
   */
  public rows: Record<number, number> = {};
  /**
   * How many characters fit in a wrapped row.
   */
  public rowWidth: number = 10;
  public readonly surface: HTMLTextAreaElement;

  public constructor(
    private readonly host: HTMLElement,
    public readonly model: FakeModel,
  ) {
    this.surface = host.appendChild(host.ownerDocument.createElement('textarea'));
  }

  public getModel(): FakeModel {
    return this.model;
  }

  public getSelection(): FakeSelection {
    this.selection.model = this.model;
    return this.selection;
  }

  public setSelection(range: FakeRange): void {
    this.selection = new FakeSelection(range.from, range.to);
    this.caretListener?.();
  }

  public focus(): void {
    this.surface.focus();
    this.focusListener?.();
  }

  public getContentHeight(): number {
    return this.contentHeight;
  }

  /**
   * Gets how far down a position is drawn: 20 pixels a row, a line taking as many rows as
   * {@link rows} names.
   */
  public getTopForPosition(lineNumber: number, column: number): number {
    let row: number = 0;
    for (let line: number = 1; line < lineNumber; line++) {
      row += this.rows[line] ?? 1;
    }
    const rowsOfLine: number = this.rows[lineNumber] ?? 1;
    return (row + Math.min(rowsOfLine - 1, Math.floor((column - 1) / this.rowWidth))) * 20;
  }

  public updateOptions(options: { readOnly?: boolean }): void {
    if (options.readOnly !== undefined) {
      this.readOnly = options.readOnly;
    }
  }

  public getContainerDomNode(): HTMLElement {
    return this.host;
  }

  public layout(size: { width: number; height: number }): void {
    this.laidOutHeight = size.height;
  }

  public createContextKey(key: string): void {
    this.contextKeys.push(key);
  }

  public onDidChangeModelContent(listener: (event: FakeChange) => void): Registration {
    this.changeListener = listener;
    return new Registration((): void => {
      this.changeListener = null;
    });
  }

  public onDidContentSizeChange(listener: () => void): Registration {
    this.sizeListener = listener;
    return new Registration((): void => {
      this.sizeListener = null;
    });
  }

  public onDidBlurEditorWidget(listener: () => void): Registration {
    this.blurListener = listener;
    return new Registration((): void => {
      this.blurListener = null;
    });
  }

  public onDidFocusEditorText(listener: () => void): Registration {
    this.focusListener = listener;
    return new Registration((): void => {
      this.focusListener = null;
    });
  }

  public onDidChangeCursorSelection(listener: () => void): Registration {
    this.caretListener = listener;
    return new Registration((): void => {
      this.caretListener = null;
    });
  }

  public onKeyDown(listener: (event: FakeKey) => void): Registration {
    this.keyListener = listener;
    return new Registration((): void => {
      this.keyListener = null;
    });
  }

  public dispose(): void {
    this.disposed = true;
  }

  /**
   * Types over a range, as Monaco reports it.
   */
  public type(offset: number, length: number, text: string): void {
    this.typeAll([{ rangeOffset: offset, rangeLength: length, text }]);
  }

  /**
   * Makes several changes in one event, each against the text as it was before any of them; they
   * are applied from the highest offset down, and reported in the order given.
   */
  public typeAll(changes: FakeChange['changes']): void {
    const applied: FakeChange['changes'] = [...changes].sort(
      (a: FakeChange['changes'][number], b: FakeChange['changes'][number]): number =>
        b.rangeOffset - a.rangeOffset,
    );
    for (const change of applied) {
      this.model.applyEdits([
        {
          range: { from: change.rangeOffset, to: change.rangeOffset + change.rangeLength },
          text: change.text,
        },
      ]);
    }
    this.changeListener?.({ changes });
  }

  /**
   * Presses a key, resolving whether the fence consumed it.
   */
  public press(key: string, modifiers: FakeModifiers = {}): boolean {
    let consumed: boolean = false;
    const keyCode: number = keyCodes[key] ?? 0;
    const chord: number =
      keyCode |
      (modifiers.ctrlKey === true || modifiers.metaKey === true ? keyMods['CtrlCmd'] : 0) |
      (modifiers.shiftKey === true ? keyMods['Shift'] : 0) |
      (modifiers.altKey === true ? keyMods['Alt'] : 0);
    this.keyListener?.({
      keyCode,
      ctrlKey: modifiers.ctrlKey === true,
      metaKey: modifiers.metaKey === true,
      shiftKey: modifiers.shiftKey === true,
      altKey: modifiers.altKey === true,
      browserEvent: { isComposing: modifiers.isComposing === true },
      equals: (keybinding: number): boolean => keybinding === chord,
      preventDefault: (): void => {
        consumed = true;
      },
      stopPropagation: (): void => undefined,
    });
    return consumed;
  }
}

/**
 * A content change, as far as a fence reads it.
 */
interface FakeChange {
  readonly changes: readonly {
    readonly rangeOffset: number;
    readonly rangeLength: number;
    readonly text: string;
  }[];
}

/**
 * The slice of the Monaco API a fence uses.
 */
class FakeMonacoApi {
  public readonly KeyCode: Readonly<Record<string, number>> = keyCodes;
  public readonly KeyMod: Readonly<Record<string, number>> = keyMods;
  public readonly models: FakeModel[] = [];
  public readonly editors: FakeEditor[] = [];
  public readonly options: Record<string, unknown>[] = [];
  public createFails: boolean = false;
  /**
   * How the model normalises the text it is made with; Monaco's makes a lone carriage return a line
   * break.
   */
  public normalise: (value: string) => string = (value: string): string => value;
  public readonly Range: {
    fromPositions: (from: FakePosition, to: FakePosition) => FakeRange;
  } = {
    fromPositions: (from: FakePosition, to: FakePosition): FakeRange => ({
      from: from.offset,
      to: to.offset,
    }),
  };

  public readonly editor: {
    createModel: (value: string, language: string) => FakeModel;
    create: (host: HTMLElement, options: { model: FakeModel }) => FakeEditor;
    setModelLanguage: (model: FakeModel, language: string) => void;
  } = {
    createModel: (value: string, language: string): FakeModel => {
      const model: FakeModel = new FakeModel(this.normalise(value), language);
      this.models.push(model);
      return model;
    },
    create: (host: HTMLElement, options: { model: FakeModel }): FakeEditor => {
      if (this.createFails) {
        throw new Error('Monaco cannot host an editor here');
      }
      this.options.push(options);
      const editor: FakeEditor = new FakeEditor(host, options.model);
      editor.readOnly = (options as { readOnly?: boolean }).readOnly === true;
      this.editors.push(editor);
      return editor;
    },
    setModelLanguage: (model: FakeModel, language: string): void => {
      model.language = language;
    },
  };
}

/**
 * Builds the dependencies around a fake Monaco.
 */
function liveDeps(
  api: FakeMonacoApi,
  overrides: Partial<MonacoCodeBlockDeps> = {},
  colorize: (code: string) => Promise<string> = (): Promise<string> => Promise.resolve(''),
  load: () => Promise<FakeMonacoApi> = (): Promise<FakeMonacoApi> => Promise.resolve(api),
): MonacoCodeBlockDeps {
  return {
    monaco: {
      ensureLoadedIn: load,
      getEditorOptions: (): object => ({ fontFamily: 'Fixture Mono', fontSize: 13 }),
    } as unknown as MonacoCodeBlockDeps['monaco'],
    highlighter: {
      colorize,
      resolveLanguageId: (language: string): string => (language === '' ? 'plaintext' : language),
      onRecolour: (): (() => void) => (): void => undefined,
    } as unknown as MonacoCodeBlockDeps['highlighter'],
    ...overrides,
  };
}

describe('MonacoCodeBlock node view', () => {
  let root: HTMLDivElement;
  let editor: Editor | null;
  let view: EditorView;
  let api: FakeMonacoApi;

  /**
   * Creates a real editor with the plugin over the given markdown.
   */
  async function boot(
    markdown: string,
    deps: MonacoCodeBlockDeps = liveDeps(api),
    editable: boolean = true,
  ): Promise<void> {
    root = document.body.appendChild(document.createElement('div'));
    editor = await Editor.make()
      .config((ctx: Ctx): void => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, markdown);
      })
      .use(commonmark)
      .use(history)
      .use(createMonacoCodeBlockPlugin(deps))
      .create();
    view = editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));
    if (!editable) {
      view.setProps({ editable: (): boolean => false });
    }
  }

  /**
   * Gets a part of the (first) fence.
   */
  function part(selector: string): HTMLElement {
    const found: HTMLElement | null = root.querySelector<HTMLElement>(selector);
    if (found === null) {
      throw new Error(`No ${selector} in the fence`);
    }
    return found;
  }

  /**
   * Presses the fence's code area, which is how a mouse user enters it.
   */
  async function enterFence(): Promise<FakeEditor> {
    part('.milkdown-monaco-code-block__body').dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
    );
    await vi.waitFor((): void => {
      expect(api.editors.length).toBeGreaterThan(0);
    });
    const live: FakeEditor | undefined = api.editors[api.editors.length - 1];
    if (live === undefined) {
      throw new Error('The fence did not mount an editor');
    }
    return live;
  }

  /**
   * Finds the position of the first fence.
   */
  function fencePosition(): number {
    let position: number = -1;
    view.state.doc.forEach((node: { type: { name: string } }, offset: number): void => {
      if (position === -1 && node.type.name === 'code_block') {
        position = offset;
      }
    });
    return position;
  }

  /**
   * Lets a teardown delay run out.
   */
  function afterTeardownDelay(): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 200);
    });
  }

  /**
   * Types in the language field and commits it the given way.
   */
  function setLanguageField(language: string): HTMLInputElement {
    const field: HTMLElement = part('.milkdown-monaco-code-block__language');
    if (!(field instanceof HTMLInputElement)) {
      throw new Error('The language field is not an input');
    }
    field.value = language;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field;
  }

  beforeAll((): void => {
    // jsdom's Range has no geometry, which ProseMirror asks for when it scrolls a selection in.
    Object.assign(Range.prototype, {
      getClientRects: (): DOMRectList => [] as unknown as DOMRectList,
      getBoundingClientRect: (): DOMRect => new DOMRect(0, 0, 0, 0),
    });
    Object.assign(Text.prototype, {
      getClientRects: (): DOMRectList => [] as unknown as DOMRectList,
    });
  });

  beforeEach((): void => {
    api = new FakeMonacoApi();
    editor = null;
  });

  afterEach(async (): Promise<void> => {
    await editor?.destroy();
    root.remove();
  });

  afterAll(drainMilkdownTimers);

  describe('the idle fence', () => {
    it('placeholder_escapesTheCode_untilItIsColourised', async () => {
      await boot('```html\n<b>&</b>\n```\n');

      expect(part('.milkdown-monaco-code-block__placeholder code').innerHTML).toBe(
        '&lt;b&gt;&amp;&lt;/b&gt;',
      );
      expect(part('.milkdown-monaco-code-block__placeholder').style.fontFamily).toContain(
        'Fixture Mono',
      );
      expect(part('.milkdown-monaco-code-block__placeholder').style.fontSize).toBe('13px');
    });

    it('placeholder_takesTheColourisedHtmlWhenItArrives', async () => {
      await boot(
        '```ts\nconst a;\n```\n',
        liveDeps(api, {}, (): Promise<string> => Promise.resolve('<span class="k">const</span>')),
      );

      await vi.waitFor((): void => {
        expect(part('.milkdown-monaco-code-block__placeholder code .k').textContent).toBe('const');
      });
    });

    it('placeholder_isColourisedAgain_whenTheHighlighterSaysItsColoursAreStale', async () => {
      // A new syntax colour theme or light/dark mode leaves colorized HTML naming the old colours (#1003).
      const listeners: Set<() => void> = new Set<() => void>();
      let colours: string = 'old';
      const deps: MonacoCodeBlockDeps = liveDeps(api, {}, (): Promise<string> =>
        Promise.resolve(`<span class="${colours}">const</span>`),
      );
      await boot('```ts\nconst\n```\n', {
        ...deps,
        highlighter: {
          ...deps.highlighter,
          onRecolour: (listener: () => void): (() => void) => {
            listeners.add(listener);
            return (): void => {
              listeners.delete(listener);
            };
          },
        } as unknown as MonacoCodeBlockDeps['highlighter'],
      });
      await vi.waitFor((): void => {
        expect(
          root.querySelector('.milkdown-monaco-code-block__placeholder code .old'),
        ).not.toBeNull();
      });

      colours = 'new';
      listeners.forEach((listener: () => void): void => listener());

      await vi.waitFor((): void => {
        expect(
          root.querySelector('.milkdown-monaco-code-block__placeholder code .new'),
        ).not.toBeNull();
      });
      await editor?.destroy();
      editor = null;
      expect(listeners.size).toBe(0);
    });

    it('placeholder_keepsItsOldColoursUntilTheNewOnesArrive_ratherThanFlashingPlain', async () => {
      // Recolouring a page of fences must not drop each back to plain text first (#1003).
      const listeners: Set<() => void> = new Set<() => void>();
      const pending: ((html: string) => void)[] = [];
      let first: boolean = true;
      const deps: MonacoCodeBlockDeps = liveDeps(api, {}, (): Promise<string> => {
        if (first) {
          first = false;
          return Promise.resolve('<span class="old">const</span>');
        }
        return new Promise<string>((resolve: (html: string) => void): void => {
          pending.push(resolve);
        });
      });
      await boot('```ts\nconst\n```\n', {
        ...deps,
        highlighter: {
          ...deps.highlighter,
          onRecolour: (listener: () => void): (() => void) => {
            listeners.add(listener);
            return (): void => {
              listeners.delete(listener);
            };
          },
        } as unknown as MonacoCodeBlockDeps['highlighter'],
      });
      await vi.waitFor((): void => {
        expect(
          root.querySelector('.milkdown-monaco-code-block__placeholder code .old'),
        ).not.toBeNull();
      });

      listeners.forEach((listener: () => void): void => listener());
      await Promise.resolve();

      expect(
        root.querySelector('.milkdown-monaco-code-block__placeholder code .old'),
      ).not.toBeNull();
      pending[0]?.('<span class="new">const</span>');
      await vi.waitFor((): void => {
        expect(
          root.querySelector('.milkdown-monaco-code-block__placeholder code .new'),
        ).not.toBeNull();
      });
    });

    it('placeholder_ignoresAStaleRecolour_onceTheCodeHasChanged', async () => {
      const listeners: Set<() => void> = new Set<() => void>();
      const pending: ((html: string) => void)[] = [];
      const deps: MonacoCodeBlockDeps = liveDeps(
        api,
        {},
        (): Promise<string> =>
          new Promise<string>((resolve: (html: string) => void): void => {
            pending.push(resolve);
          }),
      );
      await boot('```ts\nold\n```\n', {
        ...deps,
        highlighter: {
          ...deps.highlighter,
          onRecolour: (listener: () => void): (() => void) => {
            listeners.add(listener);
            return (): void => {
              listeners.delete(listener);
            };
          },
        } as unknown as MonacoCodeBlockDeps['highlighter'],
      });
      listeners.forEach((listener: () => void): void => listener());
      view.dispatch(view.state.tr.insertText('new ', fencePosition() + 1));

      // The recolour (the second request) answers after the edit's render (the third) was asked for.
      pending[1]?.('<i>stale</i>');
      await Promise.resolve();
      await Promise.resolve();

      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe('new old');
    });

    it('placeholder_keepsThePlainCode_whenColourisingFails', async () => {
      await boot(
        '```ts\nconst a;\n```\n',
        liveDeps(api, {}, (): Promise<string> => Promise.reject(new Error('no grammar'))),
      );
      await Promise.resolve();

      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe('const a;');
    });

    it('placeholder_ignoresASlowColouringOfOlderCode', async () => {
      const finishes: ((html: string) => void)[] = [];
      await boot(
        '```ts\nold\n```\n',
        liveDeps(
          api,
          {},
          (): Promise<string> =>
            new Promise<string>((resolve: (html: string) => void): void => {
              finishes.push(resolve);
            }),
        ),
      );
      view.dispatch(view.state.tr.insertText('new ', fencePosition() + 1));

      finishes[0]?.('<i>stale</i>');
      await Promise.resolve();
      await Promise.resolve();

      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe('new old');
    });

    it('placeholder_numbersEachLine_whenFencesNumberLines', async () => {
      await boot('```ts\none\ntwo\n```\n', liveDeps(api, { lineNumbers: true }));

      expect(root.querySelectorAll('.milkdown-monaco-code-block__line')).toHaveLength(2);
    });

    it('placeholder_takesTheEditorsTabWidth_andGutterDigits (#1606)', async () => {
      await boot(
        `\`\`\`ts\n${Array.from({ length: 1200 }, (): string => 'x').join('\n')}\n\`\`\`\n`,
        liveDeps(api, {
          lineNumbers: true,
          monaco: {
            ensureLoadedIn: (): Promise<FakeMonacoApi> => Promise.resolve(api),
            getEditorOptions: (): object => ({
              fontFamily: 'Fixture Mono',
              fontSize: 13,
              tabSize: 2,
            }),
          } as unknown as MonacoCodeBlockDeps['monaco'],
        }),
      );

      const placeholder: HTMLElement = part('.milkdown-monaco-code-block__placeholder');
      expect(placeholder.style.tabSize).toBe('2');
      expect(placeholder.style.getPropertyValue('--fence-number-digits')).toBe('4');
    });

    it('placeholder_numbersColourisedLines_withoutATrailingEmptyOne', async () => {
      await boot(
        '```ts\none\ntwo\n```\n',
        liveDeps(api, { lineNumbers: true }, (): Promise<string> =>
          Promise.resolve('<i>one</i><br/><i>two</i><br/>'),
        ),
      );

      await vi.waitFor((): void => {
        expect(root.querySelectorAll('.milkdown-monaco-code-block__line i')).toHaveLength(2);
      });
      expect(root.querySelectorAll('.milkdown-monaco-code-block__line')).toHaveLength(2);
    });

    it('mathFence_showsItsEquation_whenPreviewsAreOn', async () => {
      // A `$$` block is held as a fence whose language is exactly `LaTeX`.
      await boot('```LaTeX\nx^2\n```\n', liveDeps(api, { mathPreview: true }));

      await vi.waitFor((): void => {
        expect(root.querySelector('.milkdown-monaco-code-block__equation .katex')).not.toBeNull();
      });
    });

    it('mathFence_emptyOrWithPreviewsOff_showsItsSource', async () => {
      await boot('```LaTeX\nx^2\n```\n');

      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe('x^2');
    });

    it('latexListing_showsItsSource_evenWithPreviewsOn (#1606)', async () => {
      // A fence the file wrote as ```latex is a listing of LaTeX, not a math block.
      await boot('```latex\n\\begin{document}\n```\n', liveDeps(api, { mathPreview: true }));
      await Promise.resolve();

      expect(root.querySelector('.milkdown-monaco-code-block__equation')).toBeNull();
      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe(
        '\\begin{document}',
      );
    });

    it('placeholder_wrapsWhereTheEditorWraps_withPlainSpacesForMonacosNoBreakSpaces (#1606)', async () => {
      await boot(
        '```ts\na b\n```\n',
        liveDeps(api, {}, (): Promise<string> => Promise.resolve('<span>a\u00a0b</span><br/>')),
      );

      await vi.waitFor((): void => {
        expect(part('.milkdown-monaco-code-block__placeholder code').innerHTML).toBe(
          '<span>a b</span><br>',
        );
      });
    });

    it('placeholder_isNotDrawnAgain_whenTheFenceIsUpdatedUnchanged (#1606)', async () => {
      let colourings: number = 0;
      await boot(
        'before\n\n```ts\ncode\n```\n',
        liveDeps(api, {}, (): Promise<string> => {
          colourings += 1;
          return Promise.resolve('');
        }),
      );
      const drawn: HTMLElement = part('.milkdown-monaco-code-block__placeholder');

      view.dispatch(view.state.tr.insertText('!', 2));

      expect(part('.milkdown-monaco-code-block__placeholder')).toBe(drawn);
      expect(colourings).toBe(1);
    });
  });

  describe('entering a fence', () => {
    it('pressingTheCode_mountsALiveEditorOverThePlaceholderAndFocusesIt', async () => {
      await boot('```ts\nconst a = 1;\n```\n');

      const live: FakeEditor = await enterFence();

      expect(root.querySelector('.milkdown-monaco-code-block__placeholder')).toBeNull();
      expect(live.model.value).toBe('const a = 1;');
      expect(live.model.language).toBe('ts');
      expect(document.activeElement).toBe(live.surface);
      expect(live.contextKeys).toHaveLength(1);
    });

    it('readOnlyDocument_staysAStaticBlock', async () => {
      await boot('```ts\nconst a = 1;\n```\n', liveDeps(api), false);

      part('.milkdown-monaco-code-block__body').dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();

      expect(api.editors).toEqual([]);
      expect(root.querySelector('.milkdown-monaco-code-block__placeholder')).not.toBeNull();
    });

    it('twoTriggers_whileMonacoLoads_mountOneEditor', async () => {
      await boot('```ts\ncode\n```\n');
      const body: HTMLElement = part('.milkdown-monaco-code-block__body');

      body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await vi.waitFor((): void => {
        expect(api.editors).toHaveLength(1);
      });

      expect(api.models).toHaveLength(1);
    });

    it('monacoFailingToLoad_leavesThePlaceholderAndCanBeRetried', async () => {
      let failing: boolean = true;
      await boot(
        '```ts\ncode\n```\n',
        liveDeps(api, {}, undefined, (): Promise<FakeMonacoApi> =>
          failing ? Promise.reject(new Error('offline')) : Promise.resolve(api),
        ),
      );
      const body: HTMLElement = part('.milkdown-monaco-code-block__body');
      body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await afterTeardownDelay();
      expect(root.querySelector('.milkdown-monaco-code-block__placeholder')).not.toBeNull();

      failing = false;
      await enterFence();

      expect(root.querySelector('.milkdown-monaco-code-block__placeholder')).toBeNull();
    });

    it('editorCreationFailing_restoresThePlaceholderAndLeavesNoModelBehind', async () => {
      api.createFails = true;
      await boot('```ts\ncode\n```\n');

      part('.milkdown-monaco-code-block__body').dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
      );
      await vi.waitFor((): void => {
        expect(api.models).toHaveLength(1);
      });
      await Promise.resolve();

      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe('code');
      expect(api.models[0]?.disposed).toBe(true);
    });

    /**
     * Presses the fence's code with Monaco still loading, then runs what happens before it loads.
     * @param meanwhile What happens while Monaco loads.
     * @returns Returns the editor that mounted.
     */
    async function pressWhileMonacoLoads(meanwhile: () => void): Promise<FakeEditor | undefined> {
      let finishLoad: (loaded: FakeMonacoApi) => void = (): void => undefined;
      await boot(
        'Before\n\n```ts\ncode\n```\n',
        liveDeps(
          api,
          {},
          undefined,
          (): Promise<FakeMonacoApi> =>
            new Promise<FakeMonacoApi>((resolve: (loaded: FakeMonacoApi) => void): void => {
              finishLoad = resolve;
            }),
        ),
      );
      part('.milkdown-monaco-code-block__body').dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
      );
      meanwhile();
      finishLoad(api);
      await vi.waitFor((): void => {
        expect(api.editors).toHaveLength(1);
      });
      await Promise.resolve();
      return api.editors[0];
    }

    it('pressingTheCode_thenAKeyElsewhereWhileMonacoLoads_leavesTheKeyboardThere (#1749)', async () => {
      const live: FakeEditor | undefined = await pressWhileMonacoLoads((): void => {
        view.dom.focus();
        view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });

      expect(document.activeElement).not.toBe(live?.surface);
    });

    it('pressingTheCode_thenAPointerElsewhereWhileMonacoLoads_leavesTheKeyboardThere (#1749)', async () => {
      const live: FakeEditor | undefined = await pressWhileMonacoLoads((): void => {
        part('p').dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });

      expect(document.activeElement).not.toBe(live?.surface);
    });

    it('pressingTheCode_thenTheDocumentChangingWhileMonacoLoads_stillTakesTheKeyboard (#1749)', async () => {
      // A change to the document can rewrite the text the window's caret is in; it is no sign that
      // the user has gone elsewhere.
      const live: FakeEditor | undefined = await pressWhileMonacoLoads((): void => {
        view.dispatch(view.state.tr.insertText('!', 2));
      });

      expect(document.activeElement).toBe(live?.surface);
    });

    it('editorDestroyed_whileMonacoLoads_buildsNothing', async () => {
      let finishLoad: (loaded: FakeMonacoApi) => void = (): void => undefined;
      await boot(
        '```ts\ncode\n```\n',
        liveDeps(
          api,
          {},
          undefined,
          (): Promise<FakeMonacoApi> =>
            new Promise<FakeMonacoApi>((resolve: (loaded: FakeMonacoApi) => void): void => {
              finishLoad = resolve;
            }),
        ),
      );
      part('.milkdown-monaco-code-block__body').dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
      );

      await editor?.destroy();
      editor = null;
      finishLoad(api);
      await afterTeardownDelay();

      expect(api.editors).toEqual([]);
      expect(api.models).toEqual([]);
    });

    it('selectionCarriedIn_placesTheCaretInTheEditor', async () => {
      await boot('```ts\nabcdef\n```\n');
      const inside: number = fencePosition() + 3;

      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, inside, inside + 2)),
      );
      view.focus();
      await vi.waitFor((): void => {
        expect(api.editors).toHaveLength(1);
      });
      await Promise.resolve();

      expect(api.editors[0]?.selection.start).toBe(2);
      expect(api.editors[0]?.selection.end).toBe(4);
      expect(view.state.selection.from).toBe(inside);
      expect(view.state.selection.to).toBe(inside + 2);
    });

    it('selectionCarriedIn_whileAMountIsInFlight_isPlacedOnceItLands (#1607)', async () => {
      let finishLoad: (loaded: FakeMonacoApi) => void = (): void => undefined;
      await boot(
        '```ts\nabcdef\n```\n',
        liveDeps(
          api,
          {},
          undefined,
          (): Promise<FakeMonacoApi> =>
            new Promise<FakeMonacoApi>((resolve: (loaded: FakeMonacoApi) => void): void => {
              finishLoad = resolve;
            }),
        ),
      );
      part('.milkdown-monaco-code-block__body').dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
      );
      const inside: number = fencePosition() + 3;

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inside)));
      view.focus();
      finishLoad(api);
      await vi.waitFor((): void => {
        expect(api.editors[0]?.selection.start).toBe(2);
      });

      expect(api.editors).toHaveLength(1);
      expect(document.activeElement).toBe(api.editors[0]?.surface);
    });

    it('selectionCarriedIn_whenMonacoCannotLoad_stepsOutAfterTheFence (#1607)', async () => {
      await boot(
        '```ts\nabcdef\n```\n\nafter\n',
        liveDeps(api, {}, undefined, (): Promise<FakeMonacoApi> =>
          Promise.reject(new Error('offline')),
        ),
      );
      const inside: number = fencePosition() + 3;

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inside)));
      view.focus();

      await vi.waitFor((): void => {
        expect(view.state.selection.$head.parent.textContent).toBe('after');
      });
      expect(view.state.selection.empty).toBe(true);
    });

    it('arrowBack_fromTheStartOfTheTextAfterAFence_entersTheFenceAtItsEnd (#1607)', async () => {
      await boot('```ts\nabcdef\n```\n\nafter\n');
      const after: number = fencePosition() + view.state.doc.child(0).nodeSize + 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, after)));

      const handled: boolean = enterFenceByArrow(
        view,
        new KeyboardEvent('keydown', { key: 'ArrowLeft' }),
      );

      expect(handled).toBe(true);
      expect(view.state.selection.$head.parent.type.name).toBe('code_block');
      expect(view.state.selection.head).toBe(after - 2);
    });

    it('arrowForward_fromTheEndOfTheTextBeforeAFence_entersTheFenceAtItsStart (#1607)', async () => {
      await boot('before\n\n```ts\nabcdef\n```\n');
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 7)));

      const handled: boolean = enterFenceByArrow(
        view,
        new KeyboardEvent('keydown', { key: 'ArrowRight' }),
      );

      expect(handled).toBe(true);
      expect(view.state.selection.head).toBe(fencePosition() + 1);
    });

    it('anArrow_awayFromATextblocksEdge_orBesideNoFence_isLeftAlone (#1607)', async () => {
      await boot('before\n\n```ts\nabcdef\n```\n\nafter\n');
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));

      const midText: boolean = enterFenceByArrow(
        view,
        new KeyboardEvent('keydown', { key: 'ArrowRight' }),
      );
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
      const noFenceBefore: boolean = enterFenceByArrow(
        view,
        new KeyboardEvent('keydown', { key: 'ArrowLeft' }),
      );

      expect(midText).toBe(false);
      expect(noFenceBefore).toBe(false);
      expect(view.state.selection.head).toBe(1);
    });

    it('pressingTheCode_movesTheDocumentSelectionIntoTheFence', async () => {
      await boot('Before\n\n```ts\nabcdef\n```\n');
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));

      await enterFence();

      expect(view.state.selection.$from.parent.type.name).toBe('code_block');
      expect(view.state.selection.from).toBe(fencePosition() + 1);
    });

    it('movingTheCaretInTheFence_movesTheDocumentSelectionWithIt', async () => {
      await boot('```ts\nabcdef\n```\n');
      const live: FakeEditor = await enterFence();

      live.setSelection({ from: 1, to: 3 });

      expect(view.state.selection.from).toBe(fencePosition() + 2);
      expect(view.state.selection.to).toBe(fencePosition() + 4);
    });

    it('fenceChosenWhole_mountsNoEditor_andShowsAsChosen (#1606)', async () => {
      // Its block handle chooses it, and is pressed to drag it: an editor mounting then would take
      // the keyboard mid-drag.
      await boot('Before\n\n```ts\nabcdef\n```\n');

      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, fencePosition())),
      );
      await afterTeardownDelay();

      expect(api.editors).toEqual([]);
      expect(view.state.selection).toBeInstanceOf(NodeSelection);
      expect(part('.milkdown-monaco-code-block').classList).toContain('ProseMirror-selectednode');

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));

      expect(part('.milkdown-monaco-code-block').classList).not.toContain(
        'ProseMirror-selectednode',
      );
    });

    it('fenceChosenWhole_whileItsEditorIsMounted_keepsItsNodeSelection', async () => {
      await boot('Before\n\n```ts\nabcdef\n```\n');
      const live: FakeEditor = await enterFence();

      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, fencePosition())),
      );
      live.setSelection({ from: 2, to: 2 });

      expect(view.state.selection).toBeInstanceOf(NodeSelection);
    });

    it('fenceChosenWhole_whileItsEditorHasTheKeyboard_givesTheKeyboardToTheDocument (#1606)', async () => {
      await boot('Before\n\n```ts\nabcdef\n```\n');
      const live: FakeEditor = await enterFence();
      expect(document.activeElement).toBe(live.surface);

      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, fencePosition())),
      );
      await Promise.resolve();

      expect(document.activeElement).toBe(view.dom);
      expect(view.state.selection).toBeInstanceOf(NodeSelection);
    });

    it('aLoneCarriageReturn_theEditorMakesALineBreak_isTakenIntoTheNodeOutsideTheHistory (#1606)', async () => {
      await boot('```ts\nabc\n```\n');
      view.dispatch(view.state.tr.insertText('\r', fencePosition() + 2));
      api.normalise = (value: string): string => value.replace(/\r(?!\n)/g, '\n');

      const live: FakeEditor = await enterFence();

      expect(live.model.value).toBe('a\nbc');
      expect(view.state.doc.child(0).textContent).toBe('a\nbc');
      expect(undoDepth(view.state)).toBe(1);
    });

    it('caretMoves_whileTheFenceIsUnfocused_leaveTheDocumentSelectionAlone', async () => {
      await boot('Before\n\n```ts\nabcdef\n```\n');
      const live: FakeEditor = await enterFence();
      live.surface.blur();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));

      live.setSelection({ from: 1, to: 1 });

      expect(view.state.selection.from).toBe(2);
    });
  });

  describe('editing in a fence', () => {
    it('typing_reachesTheDocument', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      live.selection = new FakeSelection(2, 2);
      live.type(1, 0, 'Z');

      expect(view.state.doc.child(0).textContent).toBe('aZbc');
    });

    it('deleting_reachesTheDocument', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      live.type(0, 2, '');

      expect(view.state.doc.child(0).textContent).toBe('c');
    });

    it('anEditWhileUnfocused_stillReachesTheDocument_leavingItsSelectionAlone (#1606)', async () => {
      // A completion accepted from its list, or a paste Monaco finishes a moment later, lands while
      // the keyboard is elsewhere; dropped, the fence showed text the file never got.
      await boot('Before\n\n```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.surface.blur();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));

      live.type(0, 0, 'Z');

      expect(view.state.doc.child(1).textContent).toBe('Zabc');
      expect(view.state.selection.from).toBe(2);
    });

    it('severalChangesInOneEvent_reachTheDocument_inWhateverOrderTheyCome (#1606)', async () => {
      await boot('```ts\nabcdef\n```\n');
      const live: FakeEditor = await enterFence();

      live.typeAll([
        { rangeOffset: 1, rangeLength: 0, text: 'X' },
        { rangeOffset: 4, rangeLength: 1, text: 'Y' },
      ]);

      expect(live.model.value).toBe('aXbcdYf');
      expect(view.state.doc.child(0).textContent).toBe('aXbcdYf');
    });

    it('anEditAfterTheDocumentTurnsReadOnly_isNotKept_andTheEditorStopsTakingMore (#1606)', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      expect(live.readOnly).toBe(false);

      view.setProps({ editable: (): boolean => false });
      live.type(0, 0, 'Z');

      expect(view.state.doc.child(0).textContent).toBe('abc');
      expect(live.model.value).toBe('abc');
      expect(live.readOnly).toBe(true);
    });

    it('aKey_afterTheDocumentTurnsReadOnly_findsTheEditorReadOnly (#1606)', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      view.setProps({ editable: (): boolean => false });
      live.press('Escape');

      expect(live.readOnly).toBe(true);
      expect(part('.milkdown-monaco-code-block__language')).toHaveProperty('readOnly', true);
    });

    it('theEditor_isMadeWithPasteAsOff_andReadOnlyAsTheDocumentIs (#1606, #1749)', async () => {
      await boot('```ts\nabc\n```\n');

      await enterFence();

      expect(api.options[0]).toEqual(
        expect.objectContaining({ readOnly: false, pasteAs: { enabled: false } }),
      );
    });

    it('externalChange_reachesTheEditorAsAMinimalEdit_withoutEchoing', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      const edits: FakeEdit[][] = [];
      const apply: FakeModel['applyEdits'] = live.model.applyEdits.bind(live.model);
      live.model.applyEdits = (next: readonly FakeEdit[]): void => {
        edits.push([...next]);
        apply(next);
      };

      view.dispatch(view.state.tr.insertText('Z', fencePosition() + 2));

      expect(live.model.value).toBe('aZbc');
      expect(edits).toEqual([[{ range: { from: 1, to: 1 }, text: 'Z' }]]);
    });

    it('identicalUpdate_touchesNothing', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      let edits: number = 0;
      live.model.applyEdits = (): void => {
        edits += 1;
      };

      view.dispatch(view.state.tr.setNodeAttribute(fencePosition(), 'language', 'ts'));

      expect(edits).toBe(0);
    });

    it('languageChange_inTheField_recordsItAndRetunesTheEditor', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      setLanguageField('python');

      expect(view.state.doc.child(0).attrs['language']).toBe('python');
      expect(live.model.language).toBe('python');
    });

    it('languageEnter_commitsAndLeavesTheField', async () => {
      await boot('```ts\nabc\n```\n');
      const field: HTMLElement = part('.milkdown-monaco-code-block__language');
      if (!(field instanceof HTMLInputElement)) {
        throw new Error('The language field is not an input');
      }
      field.focus();
      field.value = 'rust';

      const enter: KeyboardEvent = new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      field.dispatchEvent(enter);

      expect(view.state.doc.child(0).attrs['language']).toBe('rust');
      expect(enter.defaultPrevented).toBe(true);
      expect(document.activeElement).not.toBe(field);
    });

    it('languageField_followsTheDocument_unlessBeingTypedIn', async () => {
      await boot('```ts\nabc\n```\n');
      const field: HTMLElement = part('.milkdown-monaco-code-block__language');
      if (!(field instanceof HTMLInputElement)) {
        throw new Error('The language field is not an input');
      }

      view.dispatch(view.state.tr.setNodeAttribute(fencePosition(), 'language', 'go'));
      expect(field.value).toBe('go');

      field.focus();
      field.value = 'ru';
      view.dispatch(view.state.tr.setNodeAttribute(fencePosition(), 'language', 'c'));
      expect(field.value).toBe('ru');
    });

    it('languageField_inAReadOnlyDocument_doesNotChangeIt', async () => {
      await boot('```ts\nabc\n```\n', liveDeps(api), false);

      const field: HTMLInputElement = setLanguageField('python');

      expect(view.state.doc.child(0).attrs['language']).toBe('ts');
      expect(field.value).toBe('ts');
    });

    it('resizing_growsTheFenceToItsContent_withAComfortableMinimum', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      expect(live.laidOutHeight).toBe(32);

      live.contentHeight = 300;
      live.sizeListener?.();

      expect(live.laidOutHeight).toBe(300);
      expect(live.getContainerDomNode().style.height).toBe('300px');
    });
  });

  describe('leaving a fence', () => {
    it('blur_tearsTheEditorBackDownToThePlaceholder_withTheEditedCode', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(1, 1);
      live.type(0, 0, 'Z');
      live.surface.blur();

      live.blurListener?.();
      await afterTeardownDelay();

      expect(live.disposed).toBe(true);
      expect(live.model.disposed).toBe(true);
      expect(live.changeListener).toBeNull();
      expect(part('.milkdown-monaco-code-block__placeholder code').textContent).toBe('Zabc');
    });

    it('blur_toTheLanguageField_keepsTheEditor', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      part('.milkdown-monaco-code-block__language').focus();

      live.blurListener?.();
      await afterTeardownDelay();

      expect(live.disposed).toBe(false);
    });

    it('reentering_beforeTheTeardown_keepsTheEditor', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.surface.blur();
      live.blurListener?.();

      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, fencePosition() + 2)),
      );
      view.focus();
      await afterTeardownDelay();

      expect(live.disposed).toBe(false);
    });

    it('editorDestroyed_withATeardownPending_disposesOnceAndStaysQuiet', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.surface.blur();
      live.blurListener?.();

      await editor?.destroy();
      editor = null;
      await afterTeardownDelay();

      expect(live.disposed).toBe(true);
      expect(live.model.disposed).toBe(true);
    });

    it('arrowUp_atTheFirstLine_stepsOutBeforeTheFence', async () => {
      await boot('before\n\n```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      const consumed: boolean = live.press('UpArrow');

      expect(consumed).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe('before');
    });

    it('arrowDown_atTheLastLine_stepsOutAfterTheFence', async () => {
      await boot('```ts\nabc\n```\n\nafter\n');
      const live: FakeEditor = await enterFence();

      const consumed: boolean = live.press('DownArrow');

      expect(consumed).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe('after');
    });

    it('arrowDown_onAnEarlierLine_staysInTheFence', async () => {
      await boot('```ts\none\ntwo\n```\n\nafter\n');
      const live: FakeEditor = await enterFence();

      expect(live.press('DownArrow')).toBe(false);
    });

    it('arrowLeft_atTheVeryStart_stepsOut_butNotFromInsideTheCode', async () => {
      await boot('before\n\n```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(1, 1);
      expect(live.press('LeftArrow')).toBe(false);

      live.selection = new FakeSelection(0, 0);

      expect(live.press('LeftArrow')).toBe(true);
    });

    it('arrowRight_atTheVeryEnd_stepsOut', async () => {
      await boot('```ts\nabc\n```\n\nafter\n');
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(3, 3);

      expect(live.press('RightArrow')).toBe(true);
    });

    it('arrows_withARangeSelected_stayInTheFence', async () => {
      await boot('before\n\n```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(0, 2);

      expect(live.press('UpArrow')).toBe(false);
    });

    it('arrows_whileTheCompletionListShows_belongToTheList', async () => {
      await boot(
        'before\n\n```ts\nabc\n```\n',
        liveDeps(api, {
          assist: {
            attach: (): (() => void) => (): void => undefined,
            showing: (): boolean => true,
          },
        }),
      );
      const live: FakeEditor = await enterFence();

      expect(live.press('UpArrow')).toBe(false);
      expect(live.press('DownArrow')).toBe(false);
    });

    it('modEnter_exitsAfterTheFence_plainEnterDoesNot', async () => {
      await boot('```ts\nabc\n```\n\nafter\n');
      const live: FakeEditor = await enterFence();

      expect(live.press('Enter')).toBe(false);
      expect(live.press('Enter', { metaKey: true })).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe('after');
    });

    it('backspace_atTheStartOfASingleLine_collapsesTheFenceToAParagraph', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      expect(live.press('Backspace')).toBe(true);

      expect(view.state.doc.child(0).type.name).toBe('paragraph');
      expect(view.state.doc.child(0).textContent).toBe('abc');
    });

    it('backspace_withSeveralLinesOrInsideTheLine_isTheEditors', async () => {
      await boot('```ts\none\ntwo\n```\n');
      const live: FakeEditor = await enterFence();
      expect(live.press('Backspace')).toBe(false);

      live.selection = new FakeSelection(2, 2);

      expect(live.press('Backspace')).toBe(false);
      expect(view.state.doc.child(0).type.name).toBe('code_block');
    });

    it('modifiedArrows_atTheEdges_belongToTheEditor (#1606)', async () => {
      await boot('before\n\n```ts\nabc\n```\n\nafter\n');
      const live: FakeEditor = await enterFence();

      for (const modifiers of [
        { shiftKey: true },
        { altKey: true },
        { ctrlKey: true },
        { metaKey: true },
      ]) {
        live.selection = new FakeSelection(0, 0);
        expect(live.press('UpArrow', modifiers)).toBe(false);
        expect(live.press('LeftArrow', modifiers)).toBe(false);
        live.selection = new FakeSelection(3, 3);
        expect(live.press('DownArrow', modifiers)).toBe(false);
        expect(live.press('RightArrow', modifiers)).toBe(false);
      }
      expect(view.state.selection.$from.parent.type.name).toBe('code_block');
    });

    it('arrowUp_onALaterRowOfAWrappedFirstLine_staysInTheFence (#1606)', async () => {
      await boot('before\n\n```ts\nabcdefghijklmnopqrstuvwxy\nz\n```\n');
      const live: FakeEditor = await enterFence();
      live.rows = { 1: 3 };
      live.selection = new FakeSelection(15, 15);

      expect(live.press('UpArrow')).toBe(false);

      live.selection = new FakeSelection(5, 5);
      expect(live.press('UpArrow')).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe('before');
    });

    it('arrowDown_onAnEarlierRowOfAWrappedLastLine_staysInTheFence (#1606)', async () => {
      await boot('```ts\na\nbcdefghijklmnopqrstuvwxyz\n```\n\nafter\n');
      const live: FakeEditor = await enterFence();
      live.rows = { 2: 3 };
      live.selection = new FakeSelection(4, 4);

      expect(live.press('DownArrow')).toBe(false);

      live.selection = new FakeSelection(26, 26);
      expect(live.press('DownArrow')).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe('after');
    });

    it('keys_whileComposing_belongToTheInputMethod (#1606)', async () => {
      await boot('before\n\n```ts\n\n```\n');
      const live: FakeEditor = await enterFence();

      expect(live.press('UpArrow', { isComposing: true })).toBe(false);
      expect(live.press('Backspace', { isComposing: true })).toBe(false);
      expect(live.press('KEY_IN_COMPOSITION')).toBe(false);
      expect(view.state.doc.child(1).type.name).toBe('code_block');
    });

    it('undo_inTheFence_undoesTheDocumentsLastStep_onEitherSide (#1606)', async () => {
      await boot('before\n\n```ts\nabc\n```\n');
      view.dispatch(view.state.tr.insertText('!', 7));
      view.dispatch(closeHistory(view.state.tr));
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(3, 3);
      live.type(3, 0, 'Z');
      expect(view.state.doc.child(1).textContent).toBe('abcZ');

      expect(live.press('KeyZ', { ctrlKey: true })).toBe(true);
      expect(view.state.doc.child(1).textContent).toBe('abc');
      expect(live.model.value).toBe('abc');

      expect(live.press('KeyZ', { ctrlKey: true })).toBe(true);
      expect(view.state.doc.child(0).textContent).toBe('before');

      expect(live.press('KeyZ', { ctrlKey: true, shiftKey: true })).toBe(true);
      expect(view.state.doc.child(0).textContent).toBe('before!');
      expect(live.press('KeyY', { ctrlKey: true })).toBe(true);
      expect(view.state.doc.child(1).textContent).toBe('abcZ');
      expect(live.model.value).toBe('abcZ');
    });

    it('undoFromTheMenu_inTheFence_undoesTheDocument (#1606)', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(3, 3);
      live.type(3, 0, 'Z');

      const undoing: InputEvent = new InputEvent('beforeinput', {
        inputType: 'historyUndo',
        bubbles: true,
        cancelable: true,
      });
      // The role's event is aimed at the document's editable root, as Chromium raises it.
      view.dom.dispatchEvent(undoing);

      expect(undoing.defaultPrevented).toBe(true);
      expect(view.state.doc.child(0).textContent).toBe('abc');
      expect(live.model.value).toBe('abc');
    });

    it('redoFromTheMenu_inTheFence_redoesTheDocument (#1606)', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();
      live.selection = new FakeSelection(3, 3);
      live.type(3, 0, 'Z');
      live.press('KeyZ', { ctrlKey: true });

      const redoing: InputEvent = new InputEvent('beforeinput', {
        inputType: 'historyRedo',
        bubbles: true,
        cancelable: true,
      });
      live.surface.dispatchEvent(redoing);

      expect(redoing.defaultPrevented).toBe(true);
      expect(view.state.doc.child(0).textContent).toBe('abcZ');
      expect(live.model.value).toBe('abcZ');
    });

    it('undoFromTheMenu_withTheKeyboardOutsideTheFence_isTheDocumentsOwn (#1606)', async () => {
      await boot('Before\n\n```ts\nabc\n```\n');
      await enterFence();
      view.focus();

      const undoing: InputEvent = new InputEvent('beforeinput', {
        inputType: 'historyUndo',
        bubbles: true,
        cancelable: true,
      });
      view.dom.dispatchEvent(undoing);

      expect(document.activeElement).toBe(view.dom);
      expect(view.state.doc.child(1).textContent).toBe('abc');
    });

    it('theEditor_breaksRowsOnlyAfterSpacesAndTabs_asThePlaceholderDoes (#1606)', async () => {
      await boot('```ts\nabc\n```\n');

      await enterFence();

      expect(api.options[0]).toEqual(
        expect.objectContaining({
          wordWrapBreakBeforeCharacters: '',
          wordWrapBreakAfterCharacters: ' \t',
          wrappingIndent: 'none',
        }),
      );
    });

    it('otherKeys_passThrough', async () => {
      await boot('```ts\nabc\n```\n');
      const live: FakeEditor = await enterFence();

      expect(live.press('Escape')).toBe(false);
    });

    it('assist_isAttachedToTheEditorAndDetachedWithIt', async () => {
      let attached: number = 0;
      await boot(
        '```ts\nabc\n```\n',
        liveDeps(api, {
          assist: {
            attach: (): (() => void) => {
              attached += 1;
              return (): void => {
                attached -= 1;
              };
            },
            showing: (): boolean => false,
          },
        }),
      );
      const live: FakeEditor = await enterFence();
      expect(attached).toBe(1);
      live.surface.blur();

      live.blurListener?.();
      await afterTeardownDelay();

      expect(attached).toBe(0);
    });
  });
});

describe('MonacoCodeBlock plugin', () => {
  beforeAll(() => {
    // jsdom lacks the observers Crepe's features reach for; stub them so a boot failure is our bug,
    // not a missing browser API.
    class StubObserver {
      public observe(): void {
        /* jsdom has no layout to observe */
      }

      public unobserve(): void {
        /* jsdom has no layout to observe */
      }

      public disconnect(): void {
        /* jsdom has no layout to observe */
      }
    }
    const globalRef: { ResizeObserver?: unknown; IntersectionObserver?: unknown } = globalThis;
    globalRef.ResizeObserver ??= StubObserver;
    globalRef.IntersectionObserver ??= StubObserver;
  });

  // Milkdown's timer watchdogs cannot be cancelled; let them fire before the environment goes.
  afterAll(drainMilkdownTimers);

  it('boots and overrides the CodeMirror code-block view with the Monaco one', async () => {
    const root: HTMLDivElement = document.createElement('div');
    document.body.appendChild(root);
    // CodeMirror stays enabled (as in the app — Latex depends on it); the plugin must override its
    // code_block node view rather than replace the feature.
    const crepe: Crepe = new Crepe({
      root,
      defaultValue: '```ts\nconst a = 1;\n```\n',
    });
    crepe.editor.use(createMonacoCodeBlockPlugin(fakeDeps()));

    await crepe.create();

    // The Monaco placeholder is rendered, and CodeMirror's own code-block view never mounts for the
    // fence, confirming the last-registration-wins override.
    expect(root.querySelector('.milkdown-monaco-code-block')).not.toBeNull();
    expect(root.querySelector('.milkdown-code-block')).toBeNull();

    await crepe.destroy();
    root.remove();
  });
});
