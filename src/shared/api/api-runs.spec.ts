import { describe, expect, it } from 'vitest';
import { MAX_TAG_CHARS, MAX_TAGS, sanitizeTags } from './api-runs';

describe('api-runs', () => {
  it('sanitizeTags_ofSomethingNotAList_isUndefined', () => {
    expect(sanitizeTags('smoke')).toBeUndefined();
  });

  it('sanitizeTags_trims_dropsBlanksTextlessAndRepeats_ignoringCase', () => {
    expect(sanitizeTags([' smoke ', '', 7, 'Smoke', 'orders'])).toEqual(['smoke', 'orders']);
  });

  it('sanitizeTags_replacesACommaWithASpace', () => {
    expect(sanitizeTags(['a,b'])).toEqual(['a b']);
  });

  it('sanitizeTags_cutsEachTag_andKeepsNoMoreThanTheLimit', () => {
    const many: string[] = Array.from({ length: MAX_TAGS + 5 }, (_: unknown, i: number) => `t${i}`);

    expect(sanitizeTags(many)).toHaveLength(MAX_TAGS);
    expect(sanitizeTags(['x'.repeat(MAX_TAG_CHARS + 10)])?.[0]).toHaveLength(MAX_TAG_CHARS);
  });
});
