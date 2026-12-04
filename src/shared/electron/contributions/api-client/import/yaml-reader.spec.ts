import { describe, expect, it } from 'vitest';
import { ImportError, sanitize } from './untrusted';
import { MAX_ALIASES, readYaml, readYamlDocument, YamlDocument } from './yaml-reader';

/**
 * Reads YAML and copies it into plain data, as an import does, so it can be compared with `toEqual`.
 * @param text The YAML.
 * @returns Returns the data.
 */
function read(text: string): unknown {
  return sanitize(readYaml(text));
}

/**
 * Reads YAML that should be refused and returns the error.
 * @param text The YAML.
 * @returns Returns the error.
 */
function refusal(text: string): ImportError {
  try {
    read(text);
  } catch (error: unknown) {
    if (error instanceof ImportError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected the YAML to be refused');
}

describe('readYaml', () => {
  it.each<[string, string, unknown]>([
    ['a plain string', 'hello world', 'hello world'],
    ['an integer', '42', 42],
    ['a negative float', '-1.5e3', -1500],
    ['hexadecimal', '0x1F', 31],
    ['octal', '0o17', 15],
    ['true', 'True', true],
    ['false', 'false', false],
    ['null', '~', null],
    ['an empty document', '', null],
    ['infinity', '-.inf', -Infinity],
    ['a version-like string', '3.0.3', '3.0.3'],
    ['a single-quoted string with a doubled quote', "'it''s'", "it's"],
    ['escapes', '"a\\tb\\n\\u00e9\\x41\\U0001F600\\\\"', 'a\tb\né\u0041😀\\'],
    ['a !!str tag', '!!str 123', '123'],
    ['a comment after a value', 'value # note', 'value'],
    ['a hash inside a value', 'a#b', 'a#b'],
    ['a document marker', '---\nvalue\n...\n', 'value'],
    ['a directive', '%YAML 1.2\n---\nvalue', 'value'],
    ['a byte order mark and CRLF', '\uFEFFa: 1\r\nb: 2\r\n', { a: 1, b: 2 }],
  ])('scalar_%s', (_name: string, text: string, expected: unknown) => {
    expect(read(text)).toEqual(expected);
  });

  it('blockMappingsAndSequences_nest', () => {
    const text: string = [
      'openapi: 3.1.0',
      'info:',
      '  title: Pets',
      '  version: 1.10',
      'servers:',
      '- url: https://api.example.com',
      '  description: Production',
      '- url: http://localhost',
      'paths:',
      '  /pets:',
      '    get:',
      '      tags:',
      '        - pets',
      '        - read',
      '      responses: {}',
    ].join('\n');

    expect(read(text)).toEqual({
      openapi: '3.1.0',
      info: { title: 'Pets', version: 1.1 },
      servers: [
        { url: 'https://api.example.com', description: 'Production' },
        { url: 'http://localhost' },
      ],
      paths: { '/pets': { get: { tags: ['pets', 'read'], responses: {} } } },
    });
  });

  it('keys_areKeptAsWritten', () => {
    expect(read('200: ok\n1.10: v\n"quoted key": x\n\'single\': y')).toEqual({
      '200': 'ok',
      '1.10': 'v',
      'quoted key': 'x',
      single: 'y',
    });
  });

  it('nestedSequences_andAnEmptyEntry_read', () => {
    expect(read('- - a\n  - b\n-\n  x: 1\n-\n- c')).toEqual([['a', 'b'], { x: 1 }, null, 'c']);
  });

  it('anEmptyValue_isNull', () => {
    expect(read('a:\nb: 1')).toEqual({ a: null, b: 1 });
  });

  it('flowCollections_spanLines_andHoldQuotedKeys', () => {
    expect(
      read('a: {x: 1, "y": [1, 2,\n  three], z: }\nb: [ {k: v}, plain text ]\nc: [p: q]'),
    ).toEqual({
      a: { x: 1, y: [1, 2, 'three'], z: null },
      b: [{ k: 'v' }, 'plain text'],
      c: [{ p: 'q' }],
    });
  });

  it('json_isReadAsYaml', () => {
    expect(read('{"a": [1, true, null, "s"], "b": {"c": "d"}}')).toEqual({
      a: [1, true, null, 's'],
      b: { c: 'd' },
    });
  });

  it.each<[string, string, string]>([
    ['literal, clipped', 'v: |\n  one\n  two\n\nw: 1', 'one\ntwo\n'],
    ['literal, stripped', 'v: |-\n  one\n  two\n', 'one\ntwo'],
    ['literal, kept', 'v: |+\n  one\n\n\nw: 1', 'one\n\n\n'],
    ['literal, keeping deeper indentation', 'v: |\n  one\n    two\n', 'one\n  two\n'],
    ['literal, with an indentation indicator', 'v: |2\n    one\n', '  one\n'],
    ['literal, holding a hash', 'v: |\n  # not a comment\n', '# not a comment\n'],
    ['folded', 'v: >\n  one\n  two\n\n  three\n', 'one two\nthree\n'],
    ['folded, more-indented lines kept', 'v: >\n  one\n    code\n  two\n', 'one\n  code\ntwo\n'],
    ['folded, a header comment', 'v: >- # note\n  a\n  b\n', 'a b'],
  ])('blockScalar_%s', (_name: string, text: string, expected: string) => {
    expect((read(text) as { v: string }).v).toBe(expected);
  });

  it('aBlockScalar_inASequence_endsAtTheNextEntry', () => {
    expect(read('- |\n  a\n- b')).toEqual(['a\n', 'b']);
  });

  it('plainScalars_foldOverLines', () => {
    expect(read('a: this is\n  a long\n\n  value\nb: 1')).toEqual({
      a: 'this is a long\nvalue',
      b: 1,
    });
  });

  it('quotedScalars_foldOverLines', () => {
    expect(read('a: "one\n  two\\\n  three"\nb: \'x\n\n  y\'')).toEqual({
      a: 'one twothree',
      b: 'x\ny',
    });
  });

  it('anchorsAliasesAndMergeKeys_read', () => {
    const text: string = [
      'base: &base',
      '  a: 1',
      '  b: 2',
      'other: &other {c: 3}',
      'derived:',
      '  <<: [*base, *other]',
      '  b: 20',
      'copy: *base',
      'scalar: &s hello',
      'again: *s',
    ].join('\n');

    expect(read(text)).toEqual({
      base: { a: 1, b: 2 },
      other: { c: 3 },
      derived: { a: 1, b: 20, c: 3 },
      copy: { a: 1, b: 2 },
      scalar: 'hello',
      again: 'hello',
    });
  });

  it('aProtoKey_reachesNoPrototype_andIsDropped', () => {
    const value: unknown = read('__proto__:\n  polluted: true\nconstructor: x\nok: 1');

    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(value).toEqual({ constructor: 'x', ok: 1 });
    expect(Object.hasOwn(value as object, '__proto__')).toBe(false);
  });

  it('aBillionLaughs_isRefused', () => {
    const lines: string[] = ['a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]'];
    for (let level: number = 1; level < 9; level += 1) {
      const name: string = String.fromCharCode(97 + level);
      const previous: string = String.fromCharCode(96 + level);
      lines.push(`${name}: &${name} [${new Array(9).fill(`*${previous}`).join(',')}]`);
    }

    expect(refusal(lines.join('\n')).code).toBe('too-complex');
  });

  it('tooManyAliases_areRefused', () => {
    const text: string = `a: &a 1\nb: [${new Array(MAX_ALIASES + 1).fill('*a').join(', ')}]`;

    expect(refusal(text).code).toBe('too-complex');
  });

  it('deepNesting_isRefused_withoutExhaustingTheStack', () => {
    expect(refusal(`${'['.repeat(100_000)}${']'.repeat(100_000)}`).code).toBe('too-complex');
    expect(refusal(`${'- '.repeat(5000)}x`).code).toBe('too-complex');
  });

  it.each<[string, string, string]>([
    ['an unknown alias', 'a: *nowhere', 'unknown anchor'],
    ['a second document', 'a: 1\n---\nb: 2', 'more than one document'],
    ['a complex key', '? a\n: b', 'complex mapping keys'],
    ['tab indentation', 'a:\n\tb: 1', 'tabs'],
    ['an unclosed quote', 'a: "open', 'isn\u2019t closed'],
    ['an unclosed flow sequence', 'a: [1, 2', 'isn\u2019t closed'],
    ['a bad escape', 'a: "\\q"', 'bad escape'],
    ['bad indentation', 'a:\n    b: 1\n  c: 2', 'bad indentation'],
    ['a colon in a plain value', 'a: b: c', '\u201c: \u201d'],
    ['content after a quoted value', 'a: "b" c', 'unexpected content'],
    ['a merge of a scalar', 'a: &a 1\nb:\n  <<: *a', 'merge key'],
    ['a sequence on its key\u2019s line', 'a: - b', 'sequence'],
  ])('isRefused_%s', (_name: string, text: string, message: string) => {
    const error: ImportError = refusal(text);

    expect(error.code).toBe('invalid');
    expect(error.detail).toContain(message);
  });

  it('aMergeKeyBomb_isRefusedWhileReading', () => {
    const keys: string = Array.from(
      { length: 100_000 },
      (_unused: unknown, index: number): string => `  k${index}: 1`,
    ).join('\n');
    const text: string = `base: &a\n${keys}\nlist:\n${'  - <<: *a\n'.repeat(1000)}`;
    expect(text.length).toBeGreaterThan(1_000_000);
    const started: number = performance.now();

    expect(refusal(text).code).toBe('too-complex');

    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('aChainOfMerges_isRefused_ratherThanCopiedQuadratically', () => {
    const lines: string[] = ['a0: &a0 {k0: 1}'];
    for (let link: number = 1; link < 3000; link += 1) {
      lines.push(`a${link}: &a${link} {<<: *a${link - 1}, k${link}: 1}`);
    }
    const started: number = performance.now();

    expect(refusal(lines.join('\n')).code).toBe('too-complex');

    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('anAliasToALargeNode_isChargedItsSize', () => {
    const big: string = `[${new Array(10_000).fill('1').join(',')}]`;
    const text: string = `a: &a ${big}\nb: [${new Array(300).fill('*a').join(', ')}]`;

    expect(refusal(text).code).toBe('too-complex');
  });

  it('propertiesOnLinesOfTheirOwn_countTowardsTheDepth', () => {
    expect(refusal(`${'&a\n'.repeat(10_000)}x`).code).toBe('too-complex');
  });

  it.each<[string, () => string, unknown]>([
    [
      'a double-quoted value of many short lines',
      (): string => `a: "${'x\n '.repeat(350_000)}"`,
      'x '.repeat(349_999) + 'x ',
    ],
    [
      'a single-quoted value with a long run of spaces',
      (): string => `a: '${' '.repeat(1_000_000)}x\n '`,
      `${' '.repeat(1_000_000)}x `,
    ],
    [
      'a double-quoted value with long runs of spaces before its breaks',
      (): string => `a: "${`x${' '.repeat(100_000)}\n`.repeat(10)}"`,
      `${'x '.repeat(10)}`,
    ],
    [
      'a flow scalar with a long run of spaces',
      (): string => `a: [a${' '.repeat(1_000_000)}b]`,
      [`a${' '.repeat(1_000_000)}b`],
    ],
    [
      'a long plain line',
      (): string => `a: ${'word '.repeat(250_000)}`,
      'word '.repeat(250_000).trim(),
    ],
  ])('readsLargeInputInLinearTime_%s', (_name: string, make: () => string, expected: unknown) => {
    const text: string = make();
    expect(text.length).toBeGreaterThan(1_000_000);
    const started: number = performance.now();

    const value: unknown = (read(text) as { a: unknown }).a;

    expect(performance.now() - started).toBeLessThan(10_000);
    expect(value).toEqual(expected);
  });

  it('keysWrittenTwice_areReported_andTheLaterIsKept', () => {
    const document: YamlDocument = readYamlDocument('a: 1\nb: {c: 1, c: 2}\na: 3\n');

    expect(document.duplicateKeys).toEqual(['c', 'a']);
    expect(sanitize(document.value)).toEqual({ a: 3, b: { c: 2 } });
  });

  it('anError_namesItsLine', () => {
    expect(refusal('a: 1\nb: 2\nc: *x').detail).toContain('line 3');
  });
});
