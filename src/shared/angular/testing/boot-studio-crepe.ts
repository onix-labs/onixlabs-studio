import type { Crepe } from '@milkdown/crepe';
import type { Ctx } from '@milkdown/ctx';
import { editorViewCtx } from '@milkdown/kit/core';
import type { EditorView } from '@milkdown/kit/prose/view';
import {
  createStudioCrepe,
  type StudioCrepeOptions,
} from '@shared/angular/milkdown/create-studio-crepe';
import type { BootedCrepe } from './booted-crepe';
import { fakeCodeBlockDeps } from './fake-code-block-deps';

/**
 * Boots the application's markdown editor — through the same factory the markdown-editor component
 * uses — over the given markdown, with Monaco that never loads unless the options supply one. Pair
 * with `stubCrepeEnvironment` in `beforeAll` and `drainMilkdownTimers` in `afterAll`.
 * @param markdown The initial markdown source.
 * @param options Options laid over the defaults: no resizable images, and Monaco that never loads.
 * @returns Returns the booted editor.
 */
export async function bootStudioCrepe(
  markdown: string,
  options: Partial<Omit<StudioCrepeOptions, 'root' | 'defaultValue'>> = {},
): Promise<BootedCrepe> {
  const root: HTMLDivElement = document.createElement('div');
  document.body.appendChild(root);
  const crepe: Crepe = createStudioCrepe({
    resizableImages: false,
    ...fakeCodeBlockDeps(),
    ...options,
    root,
    defaultValue: markdown,
  });
  await crepe.create();
  const view: EditorView = crepe.editor.action((ctx: Ctx): EditorView => ctx.get(editorViewCtx));
  return {
    root,
    crepe,
    view,
    dispose: async (): Promise<void> => {
      await crepe.destroy();
      root.remove();
    },
  };
}
