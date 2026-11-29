import { Service, Signal, signal, WritableSignal } from '@angular/core';

/**
 * Knows whether Studio has the user's focus: whether any of its windows does (#1587). The first
 * window's own focus says nothing about the others, whose pages run in its renderer — the user can be
 * typing in Window 2 while the first window's document has no focus at all. Moving between Studio's
 * own windows is not losing focus: a blur that another of its windows takes up at once is not one.
 */
@Service()
export class AppFocus {
  /**
   * Holds the windows watched: the first, and each Studio window while it is open.
   */
  private readonly views: Set<Window> = new Set<Window>();

  /**
   * Holds whether one of Studio's windows has focus.
   */
  private readonly focusedSignal: WritableSignal<boolean> = signal<boolean>(document.hasFocus());

  /**
   * Gets whether one of Studio's windows has focus — false while the user is in another application.
   */
  public readonly focused: Signal<boolean> = this.focusedSignal.asReadonly();

  /**
   * Holds what is told when Studio loses focus.
   */
  private readonly blurListeners: Set<() => void> = new Set<() => void>();

  /**
   * Initializes a new instance of the {@link AppFocus} class, watching the first window.
   */
  public constructor() {
    this.watch(window);
  }

  /**
   * Watches another of Studio's windows.
   * @param view The window.
   * @returns Returns a function that stops watching it.
   */
  public watch(view: Window): () => void {
    const focus: () => void = (): void => this.update(false);
    // After the blur: focus moving to another of Studio's windows arrives there just after.
    const blur: () => void = (): void => void setTimeout((): void => this.update(true), 0);
    view.addEventListener('focus', focus);
    view.addEventListener('blur', blur);
    this.views.add(view);
    return (): void => {
      view.removeEventListener('focus', focus);
      view.removeEventListener('blur', blur);
      this.views.delete(view);
      this.update(false);
    };
  }

  /**
   * Gets whether one of Studio's windows has focus now.
   * @returns Returns true when one does.
   */
  public hasFocus(): boolean {
    for (const view of this.views) {
      if (!view.closed && view.document.hasFocus()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Tells a listener each time Studio loses focus to another application.
   * @param listener The listener.
   * @returns Returns a function that stops telling it.
   */
  public onBlur(listener: () => void): () => void {
    this.blurListeners.add(listener);
    return (): void => {
      this.blurListeners.delete(listener);
    };
  }

  /**
   * Reads whether Studio has focus, telling the listeners when a window's blur has left none of its
   * windows with it.
   * @param blurred Whether a window has just lost focus.
   */
  private update(blurred: boolean): void {
    const now: boolean = this.hasFocus();
    this.focusedSignal.set(now);
    if (blurred && !now) {
      for (const listener of [...this.blurListeners]) {
        listener();
      }
    }
  }
}
