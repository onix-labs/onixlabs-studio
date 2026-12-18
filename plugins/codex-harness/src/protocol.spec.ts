import { describe, expect, it } from 'vitest';
import { speaksAtLeast, UNSANDBOXED_CARD_PROTOCOL } from './protocol';

describe('speaksAtLeast', () => {
  it('comparesByMajorMinorAndPatch_notAsText', () => {
    expect(speaksAtLeast('1.18.0', UNSANDBOXED_CARD_PROTOCOL)).toBe(true);
    expect(speaksAtLeast('1.22.0', UNSANDBOXED_CARD_PROTOCOL)).toBe(true);
    expect(speaksAtLeast('2.0.0', UNSANDBOXED_CARD_PROTOCOL)).toBe(true);
    expect(speaksAtLeast('1.17.9', UNSANDBOXED_CARD_PROTOCOL)).toBe(false);
    expect(speaksAtLeast('1.9.0', UNSANDBOXED_CARD_PROTOCOL)).toBe(false);
  });

  it('readsAnUnreadableVersion_asTooOld', () => {
    expect(speaksAtLeast('', UNSANDBOXED_CARD_PROTOCOL)).toBe(false);
    expect(speaksAtLeast('1.18', UNSANDBOXED_CARD_PROTOCOL)).toBe(false);
  });
});
