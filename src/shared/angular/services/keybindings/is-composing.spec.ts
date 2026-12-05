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

  it('reads a Hangul letter typed mid-syllable as the input method’s', () => {
    // Korean builds each syllable from its letters (ㅎ, ㅏ and ㄴ become 한) inside a composition.
    expect(
      isComposing(new KeyboardEvent('keydown', { key: 'ㅎ', keyCode: 229, isComposing: true })),
    ).toBe(true);
  });

  it('reads the Enter that commits a Hangul syllable as the input method’s', () => {
    // Chromium sends the Enter that commits the last syllable while the composition is still open.
    expect(
      isComposing(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })),
    ).toBe(true);
  });

  it('reads the Enter that follows a committed Hangul syllable as the user’s', () => {
    // Korean has no candidate to pick, so Enter acts as well as commits: once the syllable is in,
    // Chromium sends a plain Enter, which must still send the message or submit the field.
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 }))).toBe(false);
  });
});
