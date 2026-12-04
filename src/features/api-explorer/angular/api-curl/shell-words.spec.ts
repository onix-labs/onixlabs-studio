import { describe, expect, it } from 'vitest';
import {
  detectDialect,
  MAX_COMMAND_LENGTH,
  MAX_WORDS,
  ShellWords,
  ShellWordsError,
  splitShellWords,
} from './shell-words';

describe('splitShellWords', () => {
  it.each([
    ['plain words', 'curl -s https://a.test', ['curl', '-s', 'https://a.test']],
    ['runs of blanks', 'curl \t  -s\t\thttps://a.test  ', ['curl', '-s', 'https://a.test']],
    ['single quotes', "curl 'a b' 'c\"d'", ['curl', 'a b', 'c"d']],
    ['single quotes keep backslashes', "curl 'a\\nb'", ['curl', 'a\\nb']],
    ['an empty quoted word', 'curl \'\' ""', ['curl', '', '']],
    ['double quotes', 'curl "a b" "it\'s"', ['curl', 'a b', "it's"]],
    [
      'double-quote escapes',
      'curl "a\\"b" "c\\\\d" "e\\$f" "g\\`h" "i\\nj"',
      ['curl', 'a"b', 'c\\d', 'e$f', 'g`h', 'i\\nj'],
    ],
    [
      'nothing expands',
      'curl "$HOME" $HOME `id` "$(id)"',
      ['curl', '$HOME', '$HOME', '`id`', '$(id)'],
    ],
    ['unquoted backslashes', 'curl a\\ b \\"c\\\'', ['curl', 'a b', '"c\'']],
    ['joined quotes', 'curl a\'b c\'"d e"f', ['curl', 'ab cd ef']],
    [
      "$'…' escapes",
      "curl $'a\\nb\\tc\\\\d\\'e\\x41\\101\\u00e9\\U0001F600\\cA'",
      ['curl', "a\nb\tc\\d'eAAé😀\x01"],
    ],
    ["$'…' unknown escape kept", "curl $'\\q'", ['curl', '\\q']],
    ["$'…' bytes spell UTF-8", "curl $'caf\\xc3\\xa9 \\342\\230\\203'", ['curl', 'café ☃']],
    ['a line continuation', 'curl \\\n  -s \\\n  https://a.test', ['curl', '-s', 'https://a.test']],
    ['a CRLF continuation', 'curl \\\r\n  -s', ['curl', '-s']],
    ['a continuation inside a word', 'curl ab\\\ncd', ['curl', 'abcd']],
    ['a continuation inside double quotes', 'curl "ab\\\ncd"', ['curl', 'abcd']],
    ['a newline inside quotes', 'curl \'a\nb\' "c\nd"', ['curl', 'a\nb', 'c\nd']],
    ['leading blank lines and comments', '\n# copied\n\ncurl -s', ['curl', '-s']],
    ['unicode', "curl 'ünï 😀'", ['curl', 'ünï 😀']],
  ])('splitShellWords_posix_%s', (_name: string, text: string, words: readonly string[]) => {
    expect(splitShellWords(text, 'posix').words).toEqual(words);
  });

  it.each([
    ['a pipe', "curl -s 'a|b' | jq .", ['curl', '-s', 'a|b'], '| jq .'],
    ['a list', 'curl a; echo done', ['curl', 'a'], '; echo done'],
    ['a redirect', 'curl a > out.json', ['curl', 'a'], '> out.json'],
    ['a second line', 'curl a\ncurl b', ['curl', 'a'], 'curl b'],
    ['a trailing comment', 'curl a # note', ['curl', 'a'], '# note'],
    ['an ampersand in quotes', "curl 'a&b'", ['curl', 'a&b'], ''],
  ])(
    'splitShellWords_posix_stopsAt_%s',
    (_name: string, text: string, words: readonly string[], rest: string) => {
      const split: ShellWords = splitShellWords(text, 'posix');

      expect([split.words, split.rest]).toEqual([words, rest]);
    },
  );

  it.each([
    [
      "Chrome's copy as cURL (cmd)",
      'curl ^"https://a.test/x?a=1^&b=2^" ^\n  -H ^"accept: */*^" ^\n  --data-raw ^"^{^\\^"k^\\^":1^}^"',
      ['curl', 'https://a.test/x?a=1&b=2', '-H', 'accept: */*', '--data-raw', '{"k":1}'],
    ],
    ['plain double quotes', 'curl "a b" c', ['curl', 'a b', 'c']],
    ['a caret inside quotes is literal', 'curl "a^b"', ['curl', 'a^b']],
    ['doubled quotes inside quotes', 'curl "a""b"', ['curl', 'a"b']],
    ['backslashes before a quote', 'curl "a\\\\" b', ['curl', 'a\\', 'b']],
    ['backslashes elsewhere', 'curl C:\\dir\\file', ['curl', 'C:\\dir\\file']],
    ['a CRLF continuation', 'curl ^\r\n  -s', ['curl', '-s']],
  ])('splitShellWords_cmd_%s', (_name: string, text: string, words: readonly string[]) => {
    expect(splitShellWords(text, 'cmd').words).toEqual(words);
  });

  it('splitShellWords_cmd_stopsAtAnUnescapedAmpersand', () => {
    const split: ShellWords = splitShellWords('curl a & echo b', 'cmd');

    expect([split.words, split.rest]).toEqual([['curl', 'a'], '& echo b']);
  });

  it.each([
    ["an open '", "curl 'abc"],
    ['an open "', 'curl "abc'],
    ["an open $'", "curl $'abc"],
  ])('splitShellWords_posix_throwsFor_%s', (_name: string, text: string) => {
    expect(() => splitShellWords(text, 'posix')).toThrow(ShellWordsError);
  });

  it('splitShellWords_cmd_throwsForAnOpenQuote', () => {
    expect(() => splitShellWords('curl "abc', 'cmd')).toThrow(ShellWordsError);
  });

  it('splitShellWords_whenTooLong_throws', () => {
    expect(() => splitShellWords(`curl ${'a'.repeat(MAX_COMMAND_LENGTH)}`)).toThrow(
      ShellWordsError,
    );
  });

  it('splitShellWords_whenTooManyWords_throws', () => {
    expect(() => splitShellWords(`curl${' a'.repeat(MAX_WORDS + 1)}`, 'posix')).toThrow(
      ShellWordsError,
    );
  });
});

describe('detectDialect', () => {
  it.each([
    ['curl a \\\n  -s', 'posix'],
    ['curl ^"a^" ^\n  -s', 'cmd'],
    ['curl ^"a^"', 'cmd'],
    ["curl 'a^b'", 'posix'],
  ])('detectDialect_%s', (text: string, dialect: string) => {
    expect(detectDialect(text)).toBe(dialect);
  });
});
