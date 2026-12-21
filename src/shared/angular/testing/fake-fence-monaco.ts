import type * as MonacoApi from 'monaco-editor';
import type { Monaco } from '@shared/angular/services/monaco/monaco';

/**
 * A place in a fake model: an offset, and the line it falls on.
 */
interface FakePosition {
  readonly offset: number;
  readonly lineNumber: number;
}

/**
 * A range in a fake model, as offsets.
 */
interface FakeRange {
  readonly from: number;
  readonly to: number;
}

/**
 * A listener registration a fake editor hands back.
 */
interface FakeDisposable {
  readonly dispose: () => void;
}

/**
 * The listeners a fake editor holds, by the event they hear.
 */
interface FakeListeners {
  change?: (event?: unknown) => void;
  focus?: (event?: unknown) => void;
  blur?: (event?: unknown) => void;
  caret?: (event?: unknown) => void;
}

/**
 * A fake of the slice of Monaco a markdown fence uses, counting what it creates and what is disposed
 * of, so a spec can hold the editor to "at most one live fence editor" and "nothing left behind".
 * Each editor renders a textarea, so focus — and the blur that tears a fence's editor down — is real.
 * Text typed into a fence goes through {@link typeIntoFocusedEditor}, as Monaco would report it.
 */
export class FakeFenceMonaco {
  /**
   * Gets how many editors are live now.
   */
  public liveEditors: number = 0;

  /**
   * Gets the most editors that were ever live at once.
   */
  public peakLiveEditors: number = 0;

  /**
   * Gets how many models are live now.
   */
  public liveModels: number = 0;

  /**
   * Gets how many editors were ever created.
   */
  public createdEditors: number = 0;

  /**
   * Holds each live editor's text area and its typing entry point.
   */
  private readonly typists: Map<HTMLTextAreaElement, (text: string) => void> = new Map<
    HTMLTextAreaElement,
    (text: string) => void
  >();

  /**
   * Gets the fake Monaco API the fences are handed.
   */
  public readonly api: typeof MonacoApi = this.buildApi();

  /**
   * Gets a stand-in for Studio's Monaco service, which loads {@link api} into any window.
   */
  public readonly service: Monaco = {
    ensureLoadedIn: (): Promise<typeof MonacoApi> => Promise.resolve(this.api),
    getEditorOptions: (): object => ({}),
    getThemeName: (): string => 'onix-dark-outline',
  } as unknown as Monaco;

  /**
   * Types into the fence editor that has focus, at its caret, as Monaco reports typing.
   * @param text The text to type.
   * @returns Returns true when an editor had focus and took the text.
   */
  public typeIntoFocusedEditor(text: string): boolean {
    for (const [surface, type] of this.typists) {
      if (surface.ownerDocument.activeElement === surface) {
        type(text);
        return true;
      }
    }
    return false;
  }

  /**
   * Builds the fake API.
   * @returns Returns the API.
   */
  private buildApi(): typeof MonacoApi {
    const api: object = {
      KeyCode: { UpArrow: 1, DownArrow: 2, LeftArrow: 3, RightArrow: 4, Enter: 5, Backspace: 6 },
      Range: {
        fromPositions: (from: FakePosition, to: FakePosition): FakeRange => ({
          from: from.offset,
          to: to.offset,
        }),
      },
      editor: {
        createModel: (value: string): object => this.createModel(value),
        create: (host: HTMLElement, options: { model: FakeModel }): object =>
          this.createEditor(host, options.model),
        setModelLanguage: (): void => undefined,
      },
    };
    return api as typeof MonacoApi;
  }

  /**
   * Creates a model over the text.
   * @param initial The text.
   * @returns Returns the model.
   */
  private createModel(initial: string): FakeModel {
    this.liveModels++;
    let value: string = initial;
    let disposed: boolean = false;
    const positionAt: (offset: number) => FakePosition = (offset: number): FakePosition => ({
      offset,
      lineNumber: value.slice(0, offset).split('\n').length,
    });
    return {
      getValue: (): string => value,
      setText: (next: string): void => {
        value = next;
      },
      getValueLength: (): number => value.length,
      getLineCount: (): number => value.split('\n').length,
      getPositionAt: positionAt,
      getOffsetAt: (position: FakePosition): number => position.offset,
      applyEdits: (edits: readonly { range: FakeRange; text: string }[]): void => {
        for (const edit of edits) {
          value = value.slice(0, edit.range.from) + edit.text + value.slice(edit.range.to);
        }
      },
      dispose: (): void => {
        if (!disposed) {
          disposed = true;
          this.liveModels--;
        }
      },
    };
  }

  /**
   * Creates an editor in the host, over the model.
   * @param host The element the editor mounts in.
   * @param model The model.
   * @returns Returns the editor.
   */
  private createEditor(host: HTMLElement, model: FakeModel): object {
    this.createdEditors++;
    this.liveEditors++;
    this.peakLiveEditors = Math.max(this.peakLiveEditors, this.liveEditors);
    const listeners: FakeListeners = {};
    const surface: HTMLTextAreaElement = host.appendChild(
      host.ownerDocument.createElement('textarea'),
    );
    surface.addEventListener('blur', (): void => listeners.blur?.());
    let selection: FakeRange = { from: 0, to: 0 };
    let disposed: boolean = false;
    const register: (
      key: keyof FakeListeners,
      listener: (event: unknown) => void,
    ) => FakeDisposable = (
      key: keyof FakeListeners,
      listener: (event: unknown) => void,
    ): FakeDisposable => {
      listeners[key] = listener;
      return { dispose: (): void => void delete listeners[key] };
    };
    this.typists.set(surface, (text: string): void => {
      const before: string = model.getValue();
      model.setText(before.slice(0, selection.from) + text + before.slice(selection.to));
      const changed: FakeRange = selection;
      selection = { from: changed.from + text.length, to: changed.from + text.length };
      listeners.change?.({
        changes: [{ rangeOffset: changed.from, rangeLength: changed.to - changed.from, text }],
      });
    });
    return {
      getModel: (): FakeModel => model,
      getSelection: (): object => ({
        isEmpty: (): boolean => selection.from === selection.to,
        getStartPosition: (): FakePosition => model.getPositionAt(selection.from),
        getEndPosition: (): FakePosition => model.getPositionAt(selection.to),
      }),
      setSelection: (range: FakeRange): void => {
        selection = range;
        listeners.caret?.();
      },
      focus: (): void => {
        surface.focus();
        listeners.focus?.();
      },
      getContentHeight: (): number => 10,
      getContainerDomNode: (): HTMLElement => host,
      layout: (): void => undefined,
      updateOptions: (): void => undefined,
      createContextKey: (): void => undefined,
      onDidChangeModelContent: (listener: (event: unknown) => void): FakeDisposable =>
        register('change', listener),
      onDidContentSizeChange: (): FakeDisposable => ({ dispose: (): void => undefined }),
      onDidBlurEditorWidget: (listener: () => void): FakeDisposable => register('blur', listener),
      onDidFocusEditorText: (listener: () => void): FakeDisposable => register('focus', listener),
      onDidChangeCursorSelection: (listener: () => void): FakeDisposable =>
        register('caret', listener),
      onKeyDown: (): FakeDisposable => ({ dispose: (): void => undefined }),
      dispose: (): void => {
        if (!disposed) {
          disposed = true;
          this.liveEditors--;
          this.typists.delete(surface);
          surface.remove();
        }
      },
    };
  }
}

/**
 * A fake text model: a string, and the offset arithmetic a fence asks of it.
 */
interface FakeModel {
  readonly getValue: () => string;
  readonly setText: (value: string) => void;
  readonly getValueLength: () => number;
  readonly getLineCount: () => number;
  readonly getPositionAt: (offset: number) => FakePosition;
  readonly getOffsetAt: (position: FakePosition) => number;
  readonly applyEdits: (edits: readonly { range: FakeRange; text: string }[]) => void;
  readonly dispose: () => void;
}
