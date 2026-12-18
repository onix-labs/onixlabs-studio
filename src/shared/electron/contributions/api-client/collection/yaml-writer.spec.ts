import { describe, expect, it } from 'vitest';
import { readYaml } from '../import/yaml-reader';
import { sanitize } from '../import/untrusted';
import { writeYaml, YamlValue } from './yaml-writer';

/**
 * Writes a value and reads it back as plain data.
 * @param value The value.
 * @returns Returns what was read.
 */
function roundTrip(value: Readonly<Record<string, YamlValue>>): unknown {
  return sanitize(readYaml(writeYaml(value)));
}

/**
 * Makes a pseudo-random text from a seed, drawing on the characters that trouble a YAML writer.
 * @param seed The seed.
 * @returns Returns the text.
 */
function awkwardText(seed: number): string {
  const pieces: readonly string[] = [
    'a',
    'Z',
    ' ',
    '  ',
    '\n',
    '\n\n',
    '\t',
    ':',
    ': ',
    ' #',
    '#',
    '-',
    '- ',
    '"',
    "'",
    '\\',
    '{',
    '}',
    '[',
    ']',
    ',',
    '&',
    '*',
    '!',
    '|',
    '>',
    '%',
    '@',
    '`',
    '\r',
    '\r\n',
    '\u0000',
    '\u0085',
    '\u2028',
    '\uFEFF',
    'é',
    '日本',
    '\ud83d\ude00',
    '\ud800',
    'true',
    'null',
    'yes',
    '0',
    '1.5',
    '0x1F',
    '.inf',
    '~',
    '---',
    '...',
  ];
  let state: number = seed * 7919 + 13;
  let text: string = '';
  const length: number = state % 9;
  for (let index: number = 0; index < length; index += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    text += pieces[state % pieces.length];
  }
  return text;
}

describe('writeYaml', () => {
  it('writes keys in the order given, two spaces deep, with one line end at the end', () => {
    expect(
      writeYaml({
        name: 'Orders',
        list: [{ a: 1, b: 'two' }, 'three'],
        empty: [],
        none: {},
        nested: { yes: true },
      }),
    ).toBe(
      [
        'name: Orders',
        'list:',
        '  - a: 1',
        '    b: two',
        '  - three',
        'empty: []',
        'none: {}',
        'nested:',
        '  "yes": true',
        '',
      ].join('\n'),
    );
  });

  it('writes multi-line text as a literal block, keeping its final line ends', () => {
    expect(writeYaml({ a: 'one\ntwo', b: 'one\n', c: 'one\n\n' })).toBe(
      'a: |-\n  one\n  two\nb: |\n  one\nc: |+\n  one\n\n',
    );
    expect(roundTrip({ a: 'one\ntwo', b: 'one\n', c: 'one\n\n', d: 'x' })).toEqual({
      a: 'one\ntwo',
      b: 'one\n',
      c: 'one\n\n',
      d: 'x',
    });
  });

  it('quotes what a reader would take for something other than text', () => {
    expect(writeYaml({ a: 'true', b: '12', c: 'No', d: 'http://x', e: '', f: 'a b ' })).toBe(
      'a: "true"\nb: "12"\nc: "No"\nd: "http://x"\ne: ""\nf: "a b "\n',
    );
  });

  it('reads back every awkward text exactly, as a value, a key and a list item', () => {
    for (let seed: number = 0; seed < 3000; seed += 1) {
      const text: string = awkwardText(seed);
      const value: Readonly<Record<string, YamlValue>> = {
        text,
        [text === '' ? 'empty' : text]: [text, { text, other: text }, [text]],
        after: 'x',
      };
      expect(roundTrip(value), JSON.stringify(text)).toEqual(value);
    }
  });

  it('writes numbers, booleans and null as themselves', () => {
    const value: Readonly<Record<string, YamlValue>> = {
      n: -1.25,
      big: 1e21,
      t: true,
      f: false,
      z: null,
    };
    expect(roundTrip(value)).toEqual(value);
  });

  it('writes the same text for the same value', () => {
    const value: Readonly<Record<string, YamlValue>> = { a: [{ b: 'c\nd', e: [] }] };
    expect(writeYaml(value)).toBe(writeYaml(JSON.parse(JSON.stringify(value)) as typeof value));
  });
});
