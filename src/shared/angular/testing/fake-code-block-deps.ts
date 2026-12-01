import type { MonacoCodeBlockDeps } from '@shared/angular/milkdown/monaco-code-block-plugin';

/**
 * Builds Monaco services for the code-block node view under which Monaco never loads, so every fence
 * stays on its static placeholder and never builds a real editor (which jsdom could not host). A spec
 * that needs a fence to mount an editor passes its own fake Monaco instead.
 * @returns Returns the dependencies.
 */
export function fakeCodeBlockDeps(): Pick<MonacoCodeBlockDeps, 'monaco' | 'highlighter'> {
  return {
    monaco: {
      ensureLoadedIn: (): Promise<never> => Promise.reject(new Error('No Monaco under jsdom.')),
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
