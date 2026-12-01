import type { Crepe } from '@milkdown/crepe';
import type { EditorView } from '@milkdown/kit/prose/view';

/**
 * A markdown editor booted for a spec: the element it is mounted in, the Crepe instance to serialise
 * and command, its view, and a disposer that tears both down.
 */
export interface BootedCrepe {
  /**
   * Gets the element the editor is mounted in, for DOM assertions.
   */
  readonly root: HTMLDivElement;

  /**
   * Gets the Crepe instance.
   */
  readonly crepe: Crepe;

  /**
   * Gets the editor's ProseMirror view.
   */
  readonly view: EditorView;

  /**
   * Destroys the editor and removes its root from the document.
   */
  readonly dispose: () => Promise<void>;
}
