import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx } from '@milkdown/kit/core';
import type { Mark } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { CursorBlinkingStyle } from '@shared/angular/services/settings/settings';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { createStudioCrepe, DEFAULT_CREPE_BEHAVIOUR } from './create-studio-crepe';
import type { MonacoCodeBlockDeps } from './monaco-code-block-plugin';

/**
 * Builds fake Monaco services so the editor boots without a real Monaco.
 * @returns Returns the fake dependencies.
 */
function fakeDeps(): Pick<MonacoCodeBlockDeps, 'monaco' | 'highlighter'> {
  return {
    monaco: {
      ensureLoadedIn: (): Promise<never> => Promise.reject(new Error('No Monaco in jsdom.')),
      getEditorOptions: (): object => ({}),
    } as unknown as MonacoCodeBlockDeps['monaco'],
    highlighter: {
      colorize: (): Promise<string> => Promise.resolve(''),
      resolveLanguageId: (): string => 'plaintext',
      onRecolour: (): (() => void) => (): void => undefined,
    } as unknown as MonacoCodeBlockDeps['highlighter'],
  };
}

/**
 * Boots the studio editor and hands its view to the assertions.
 * @param markdown The initial markdown.
 * @param blinking The caret's blinking style.
 * @param assertions The assertions to run with the editor view.
 */
async function withView(
  markdown: string,
  blinking: CursorBlinkingStyle,
  assertions: (view: EditorView) => void,
): Promise<void> {
  const root: HTMLDivElement = document.createElement('div');
  document.body.appendChild(root);
  const deps: Pick<MonacoCodeBlockDeps, 'monaco' | 'highlighter'> = fakeDeps();
  const crepe: Crepe = createStudioCrepe({
    root,
    defaultValue: markdown,
    resizableImages: false,
    monaco: deps.monaco,
    highlighter: deps.highlighter,
    behaviour: { ...DEFAULT_CREPE_BEHAVIOUR, cursorBlinking: blinking },
  });
  await crepe.create();
  try {
    crepe.editor.action((ctx: Ctx): void => {
      assertions(ctx.get(editorViewCtx));
    });
  } finally {
    await crepe.destroy();
    root.remove();
  }
}

/**
 * Presses a key the way the editor hears it, through every plugin's key handler in turn.
 * @param view The editor view.
 * @param key The key.
 * @param modifiers The modifiers held.
 * @returns Returns true when a plugin handled the key.
 */
function press(view: EditorView, key: string, modifiers: KeyboardEventInit = {}): boolean {
  const event: KeyboardEvent = new KeyboardEvent('keydown', { key, ...modifiers });
  return (
    view.someProp(
      'handleKeyDown',
      (handle: (view: EditorView, event: KeyboardEvent) => boolean | void): boolean =>
        handle(view, event) === true,
    ) === true
  );
}

/**
 * Places an empty selection.
 * @param view The editor view.
 * @param at The position.
 * @param stored The stored marks to set with it, if any.
 */
function caretAt(view: EditorView, at: number, stored?: readonly Mark[]): void {
  const tr: Transaction = view.state.tr.setSelection(TextSelection.create(view.state.doc, at));
  view.dispatch(stored === undefined ? tr : tr.setStoredMarks(stored));
}

/**
 * Names the marks the next typed text takes.
 * @param view The editor view.
 * @returns Returns the mark names.
 */
function typingMarks(view: EditorView): readonly string[] {
  return (view.state.storedMarks ?? view.state.selection.$head.marks()).map(
    (mark: Mark): string => mark.type.name,
  );
}

// "Plain " runs 1-7, "bold" 7-11 and " and" 11-15.
const BOLD: string = 'Plain **bold** and\n';
const BOLD_END: number = 11;

describe('arrow keys at the edge of a mark (#1607)', () => {
  beforeAll(stubCrepeEnvironment);

  // Milkdown's timer watchdogs cannot be cancelled; let them fire before the environment goes.
  afterAll(drainMilkdownTimers);

  it.each<CursorBlinkingStyle>(['blink', 'smooth', 'phase', 'expand', 'solid'])(
    'withBlinkingStyle_%s_theFirstRightAtABoldEdge_staysAndLeavesTheBoldBehind',
    async (blinking: CursorBlinkingStyle) => {
      await withView(BOLD, blinking, (view: EditorView): void => {
        caretAt(view, BOLD_END);
        expect(typingMarks(view)).toEqual(['strong']);

        const handled: boolean = press(view, 'ArrowRight');

        expect(handled).toBe(true);
        expect(view.state.selection.head).toBe(BOLD_END);
        expect(typingMarks(view)).toEqual([]);
      });
    },
  );

  it('theSecondRight_movesOn', async () => {
    await withView(BOLD, 'blink', (view: EditorView): void => {
      caretAt(view, BOLD_END, []);

      expect(press(view, 'ArrowRight')).toBe(false);
    });
  });

  it('leftAtTheEdge_outsideTheBold_goesBackIntoIt', async () => {
    await withView(BOLD, 'blink', (view: EditorView): void => {
      caretAt(view, BOLD_END, []);

      expect(press(view, 'ArrowLeft')).toBe(true);

      expect(view.state.selection.head).toBe(BOLD_END);
      expect(typingMarks(view)).toEqual(['strong']);
    });
  });

  it('arrivingAtTheEdge_fromInside_keepsTheBold', async () => {
    await withView(BOLD, 'blink', (view: EditorView): void => {
      caretAt(view, BOLD_END - 1);

      expect(press(view, 'ArrowRight')).toBe(true);

      expect(view.state.selection.head).toBe(BOLD_END);
      expect(typingMarks(view)).toEqual(['strong']);
    });
  });

  it('inlineCode_whichDoesNotExtendByItself_canBeReEnteredFromItsEdge', async () => {
    // "a " runs 1-3, "code" 3-7.
    await withView('a `code` b\n', 'blink', (view: EditorView): void => {
      caretAt(view, 7);
      expect(typingMarks(view)).toEqual([]);

      expect(press(view, 'ArrowLeft')).toBe(true);

      expect(view.state.selection.head).toBe(7);
      expect(typingMarks(view)).toEqual(['inlineCode']);
    });
  });

  it('aModifiedArrow_isLeftToTheEditor', async () => {
    await withView(BOLD, 'blink', (view: EditorView): void => {
      caretAt(view, BOLD_END);

      press(view, 'ArrowRight', { shiftKey: true });

      expect(typingMarks(view)).toEqual(['strong']);
    });
  });

  it('inRightToLeftText_leftIsForward', async () => {
    const style: HTMLStyleElement = document.head.appendChild(document.createElement('style'));
    style.textContent = '.ProseMirror, .ProseMirror * { direction: rtl; }';
    try {
      await withView(BOLD, 'blink', (view: EditorView): void => {
        caretAt(view, BOLD_END);

        expect(press(view, 'ArrowLeft')).toBe(true);

        expect(view.state.selection.head).toBe(BOLD_END);
        expect(typingMarks(view)).toEqual([]);
      });
    } finally {
      style.remove();
    }
  });
});
