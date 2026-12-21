import { Service } from '@angular/core';
import type { ModalBackdrop } from './modal-backdrop';

/**
 * One window that can be dimmed behind a modal, and the backdrop that dims it.
 */
export interface WindowBackdrop {
  /**
   * Gets the window.
   */
  readonly view: Window;

  /**
   * Gets the backdrop over it.
   */
  readonly backdrop: ModalBackdrop;
}

/**
 * Knows every window's {@link ModalBackdrop}, so a modal can dim a window other than the one it was
 * raised from.
 *
 * A modal is raised from wherever its content is declared, but the main process decides which window
 * it sits over (#1583): the welcome screen when the main window that raised it is hidden behind it, or
 * the Studio window the user is in (#1587). Each backdrop registers the window it serves here as it is
 * created, and the modal finds the window it was placed over by the name that window was opened with.
 */
@Service()
export class ModalBackdrops {
  /**
   * Holds each window's backdrop.
   */
  private readonly backdrops: Map<Window, ModalBackdrop> = new Map<Window, ModalBackdrop>();

  /**
   * Registers the backdrop serving a window.
   * @param view The window.
   * @param backdrop The backdrop that dims it.
   * @returns Returns the disposer that unregisters it again. A window whose backdrop has since been
   * replaced keeps its replacement.
   */
  public register(view: Window, backdrop: ModalBackdrop): () => void {
    this.backdrops.set(view, backdrop);
    return (): void => {
      if (this.backdrops.get(view) === backdrop) {
        this.backdrops.delete(view);
      }
    };
  }

  /**
   * Finds an open window, and its backdrop, by the name it was opened with.
   * @param name The window's name.
   * @returns Returns the window and its backdrop, or null when no open window has that name.
   */
  public named(name: string): WindowBackdrop | null {
    // The first window has no name; nothing is found by naming nothing.
    if (name === '') {
      return null;
    }
    for (const [view, backdrop] of this.backdrops) {
      if (!view.closed && view.name === name) {
        return { view, backdrop };
      }
    }
    return null;
  }
}
