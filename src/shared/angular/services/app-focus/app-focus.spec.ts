import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { AppFocus } from './app-focus';

/**
 * Waits for the deferred check that follows a blur.
 * @returns Returns a promise that resolves after it.
 */
function afterBlur(): Promise<void> {
  return new Promise<void>((resolve: () => void): void => void setTimeout(resolve, 0));
}

describe('AppFocus (#1587)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('aBlurThatAnotherStudioWindowTakesUp_isNotLosingFocus', async () => {
    const focus: AppFocus = TestBed.inject(AppFocus);
    const other: { document: { hasFocus: () => boolean }; closed: boolean } & EventTarget =
      Object.assign(new EventTarget(), {
        document: { hasFocus: (): boolean => true },
        closed: false,
      });
    focus.watch(other as unknown as Window);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    let lost: number = 0;
    focus.onBlur((): void => void (lost += 1));

    window.dispatchEvent(new Event('blur'));
    await afterBlur();

    expect(lost).toBe(0);
    expect(focus.focused()).toBe(true);
  });

  it('aBlurThatLeavesNoStudioWindowWithFocus_isLosingIt', async () => {
    const focus: AppFocus = TestBed.inject(AppFocus);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    let lost: number = 0;
    focus.onBlur((): void => void (lost += 1));

    window.dispatchEvent(new Event('blur'));
    await afterBlur();

    expect(lost).toBe(1);
    expect(focus.focused()).toBe(false);
    expect(focus.hasFocus()).toBe(false);
  });
});
