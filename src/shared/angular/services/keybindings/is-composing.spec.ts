import { describe, expect, it } from 'vitest';
import { isComposing } from './is-composing';

describe('isComposing', () => {
  it('reads a press during a composition as the input method’s', () => {
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))).toBe(
      true,
    );
  });

  it('reads the press that opens a composition as the input method’s', () => {
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Process', keyCode: 229 }))).toBe(true);
  });

  it('reads a plain press as the user’s', () => {
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
  });

  it('follows a Japanese kana–kanji conversion through to its commit', () => {
    // Typed かんじ, Space converts it to 漢字 and Enter commits the conversion: both presses are the
    // input method's. Chromium flags them as composing; WebKit sends the committing Enter after the
    // composition has ended, so only its key code says whose it is.
    const convert: KeyboardEvent = new KeyboardEvent('keydown', {
      key: ' ',
      keyCode: 229,
      isComposing: true,
    });
    const commit: KeyboardEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 229,
      isComposing: true,
    });
    const commitAfterEnd: KeyboardEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 229,
    });
    expect([convert, commit, commitAfterEnd].map(isComposing)).toEqual([true, true, true]);
  });

  it('reads the Enter after a committed conversion as the user’s', () => {
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 }))).toBe(false);
  });
});
