import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx } from '@milkdown/kit/core';
import { GapCursor } from '@milkdown/kit/prose/gapcursor';
import type { Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { CursorBlinkingStyle } from '@shared/angular/services/settings/settings';
import { drainMilkdownTimers } from '../testing/drain-milkdown-timers';
import { stubCrepeEnvironment } from '../testing/stub-crepe-environment';
import { caretBelongsElsewhere, NO_NATIVE_CARET_CLASS } from './caret-plugin';
import { createStudioCrepe, DEFAULT_CREPE_BEHAVIOUR } from './create-studio-crepe';
import type { MonacoCodeBlockDeps } from './monaco-code-block-plugin';

/**
 * Builds fake Monaco services so the editor boots without a real Monaco.
 * @returns Returns the fake dependencies.
 */
function fakeDeps(): Pick<MonacoCodeBlockDeps, 'monaco' | 'highlighter'> {
  return {
    monaco: {
      ensureLoaded: (): Promise<void> => Promise.resolve(),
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
 * Boots the studio editor with a blinking style and hands its view to the assertions.
 * @param markdown The initial markdown.
 * @param blinking The blinking style.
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
 * Finds the position just inside the first node of a type.
 * @param view The editor view.
 * @param type The node type's name.
 * @returns Returns the position at the start of the node's content.
 */
function insideFirst(view: EditorView, type: string): number {
  let found: number = -1;
  view.state.doc.descendants((node: ProseMirrorNode, pos: number): boolean => {
    if (found < 0 && node.type.name === type) {
      found = pos + 1;
    }
    return found < 0;
  });
  expect(found).toBeGreaterThan(0);
  return found;
}

/**
 * Determines whether the document hides the browser's caret.
 * @param view The editor view.
 * @returns Returns true when the browser's caret is hidden.
 */
function hidesNativeCaret(view: EditorView): boolean {
  return view.dom.classList.contains(NO_NATIVE_CARET_CLASS);
}

const DOCUMENT: string = 'Some **bold** prose.\n\n```js\nconst x = 1;\n```\n\n---\n';

describe('caret plugin (#1607)', () => {
  beforeAll(stubCrepeEnvironment);

  // Milkdown's timer watchdogs cannot be cancelled; let them fire before the environment goes.
  afterAll(drainMilkdownTimers);

  it.each<CursorBlinkingStyle>(['blink', 'smooth', 'phase', 'expand', 'solid'])(
    'blinkingStyle_%s_neverUsesCrepesVirtualCursor',
    async (blinking: CursorBlinkingStyle) => {
      await withView(DOCUMENT, blinking, (view: EditorView): void => {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));

        expect(view.dom.classList.contains('virtual-cursor-enabled')).toBe(false);
        expect(view.dom.parentElement?.querySelector('.prosemirror-virtual-cursor')).toBeNull();
      });
    },
  );

  it('blink_keepsTheBrowsersCaret_inProse', async () => {
    await withView(DOCUMENT, 'blink', (view: EditorView): void => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));

      expect(hidesNativeCaret(view)).toBe(false);
      expect(view.dom.parentElement?.querySelector('.markdown-caret')).toBeNull();
    });
  });

  it('blink_hidesTheBrowsersCaret_whileAFenceOwnsTheSelection', async () => {
    await withView(DOCUMENT, 'blink', (view: EditorView): void => {
      const inFence: number = insideFirst(view, 'code_block');

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inFence)));

      expect(hidesNativeCaret(view)).toBe(true);
    });
  });

  it('blink_hidesTheBrowsersCaret_forAGapCursor', async () => {
    await withView('---\n\n---\n', 'blink', (view: EditorView): void => {
      view.dispatch(view.state.tr.setSelection(new GapCursor(view.state.doc.resolve(0))));

      expect(hidesNativeCaret(view)).toBe(true);
    });
  });

  it('aDrawnStyle_alwaysHidesTheBrowsersCaret_andDrawsOneOfItsOwn', async () => {
    await withView(DOCUMENT, 'smooth', (view: EditorView): void => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));

      expect(hidesNativeCaret(view)).toBe(true);
      expect(view.dom.parentElement?.querySelectorAll('.markdown-caret--smooth')).toHaveLength(1);
    });
  });

  it('caretBelongsElsewhere_isFalse_forATextCaretInProse', async () => {
    await withView(DOCUMENT, 'blink', (view: EditorView): void => {
      expect(caretBelongsElsewhere(TextSelection.create(view.state.doc, 3))).toBe(false);
    });
  });

  it('caretBelongsElsewhere_isTrue_insideAFence', async () => {
    await withView(DOCUMENT, 'blink', (view: EditorView): void => {
      const inFence: number = insideFirst(view, 'code_block');

      expect(caretBelongsElsewhere(TextSelection.create(view.state.doc, inFence))).toBe(true);
    });
  });

  it('caretBelongsElsewhere_isTrue_forAGapCursorAndASelectedNode', async () => {
    await withView('---\n\n---\n', 'blink', (view: EditorView): void => {
      expect(caretBelongsElsewhere(new GapCursor(view.state.doc.resolve(0)))).toBe(true);
      expect(caretBelongsElsewhere(NodeSelection.create(view.state.doc, 0))).toBe(true);
    });
  });
});
