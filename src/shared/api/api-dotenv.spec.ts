import { describe, expect, it } from 'vitest';
import { MAX_DOTENV_ENTRIES, parseDotenv } from './api-dotenv';

describe('parseDotenv', () => {
  it('parseDotenv_readsNamesAndValues_inEveryShapeAShellAccepts', () => {
    const text: string = [
      '# a comment',
      'PLAIN=value',
      'export EXPORTED=yes',
      'SPACED = around ',
      'DOUBLE="two\\nlines"',
      "SINGLE='as \\n written'",
      'COMMENTED=kept # dropped',
      'HASH_IN_QUOTES="a # b"',
      'EMPTY=',
      '',
      'not a line',
      '1BAD=no',
      'PLAIN=last wins',
    ].join('\r\n');

    expect(Object.fromEntries(parseDotenv(text))).toEqual({
      PLAIN: 'last wins',
      EXPORTED: 'yes',
      SPACED: 'around',
      DOUBLE: 'two\nlines',
      SINGLE: 'as \\n written',
      COMMENTED: 'kept',
      HASH_IN_QUOTES: 'a # b',
      EMPTY: '',
    });
  });

  it('parseDotenv_keepsNoMoreThanTheLimit', () => {
    const text: string = Array.from(
      { length: MAX_DOTENV_ENTRIES + 5 },
      (_unused: unknown, index: number): string => `K${index}=v`,
    ).join('\n');

    expect(parseDotenv(text).size).toBe(MAX_DOTENV_ENTRIES);
  });
});
