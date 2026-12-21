import { describe, expect, it } from 'vitest';
import { JsonPathError, MAX_JSON_PATH_RESULTS, queryJsonPath } from './json-path';

/**
 * The store from Goessner's JSONPath article, which every implementation is checked against.
 */
const STORE: unknown = {
  store: {
    book: [
      { category: 'reference', author: 'Nigel Rees', title: 'Sayings', price: 8.95 },
      { category: 'fiction', author: 'Evelyn Waugh', title: 'Sword', price: 12.99 },
      {
        category: 'fiction',
        author: 'Herman Melville',
        title: 'Moby Dick',
        isbn: '0-553-21311-3',
        price: 8.99,
      },
      {
        category: 'fiction',
        author: 'J. R. R. Tolkien',
        title: 'The Lord of the Rings',
        isbn: '0-395-19395-8',
        price: 22.99,
      },
    ],
    bicycle: { color: 'red', price: 19.95 },
  },
  'odd key': { 'a.b': 1 },
};

describe('queryJsonPath', () => {
  it('queryJsonPath_ofTheRoot_isTheDocument', () => {
    expect(queryJsonPath(STORE, '$')).toEqual([STORE]);
  });

  it('queryJsonPath_readsNamesByDotAndBracket', () => {
    expect(queryJsonPath(STORE, '$.store.bicycle.color')).toEqual(['red']);
    expect(queryJsonPath(STORE, "$['store']['bicycle']['color']")).toEqual(['red']);
    expect(queryJsonPath(STORE, '$["odd key"]["a.b"]')).toEqual([1]);
  });

  it('queryJsonPath_withoutTheDollar_readsFromTheRoot', () => {
    expect(queryJsonPath(STORE, 'store.bicycle.color')).toEqual(['red']);
    expect(queryJsonPath(STORE, '.store.bicycle.color')).toEqual(['red']);
  });

  it('queryJsonPath_readsWildcardsAndIndexes', () => {
    expect(queryJsonPath(STORE, '$.store.book[*].author')).toEqual([
      'Nigel Rees',
      'Evelyn Waugh',
      'Herman Melville',
      'J. R. R. Tolkien',
    ]);
    expect(queryJsonPath(STORE, '$.store.book[0].title')).toEqual(['Sayings']);
    expect(queryJsonPath(STORE, '$.store.book[-1].title')).toEqual(['The Lord of the Rings']);
    expect(queryJsonPath(STORE, '$.store.book[9]')).toEqual([]);
    expect(queryJsonPath(STORE, '$.store.*.color')).toEqual(['red']);
  });

  it('queryJsonPath_readsUnionsAndSlices', () => {
    const titles: (path: string) => readonly unknown[] = (path: string): readonly unknown[] =>
      queryJsonPath(STORE, `${path}.title`);

    expect(titles('$.store.book[0,2]')).toEqual(['Sayings', 'Moby Dick']);
    expect(titles('$.store.book[1:3]')).toEqual(['Sword', 'Moby Dick']);
    expect(titles('$.store.book[:2]')).toEqual(['Sayings', 'Sword']);
    expect(titles('$.store.book[-2:]')).toEqual(['Moby Dick', 'The Lord of the Rings']);
    expect(titles('$.store.book[::2]')).toEqual(['Sayings', 'Moby Dick']);
    expect(titles('$.store.book[::-1]')).toEqual([
      'The Lord of the Rings',
      'Moby Dick',
      'Sword',
      'Sayings',
    ]);
    expect(titles('$.store.book[0:4:0]')).toEqual([]);
    expect(queryJsonPath(STORE, "$.store.bicycle['color','price']")).toEqual(['red', 19.95]);
  });

  it('queryJsonPath_readsRecursiveDescent', () => {
    expect(queryJsonPath(STORE, '$..author')).toHaveLength(4);
    expect(queryJsonPath(STORE, '$..price')).toEqual([8.95, 12.99, 8.99, 22.99, 19.95]);
    expect(queryJsonPath(STORE, '$..book[2].title')).toEqual(['Moby Dick']);
    expect(queryJsonPath({ a: { b: 1 } }, '$..*')).toEqual([{ b: 1 }, 1]);
  });

  it('queryJsonPath_readsFilters', () => {
    const titles: (filter: string) => readonly unknown[] = (filter: string): readonly unknown[] =>
      queryJsonPath(STORE, `$.store.book[${filter}].title`);

    expect(titles('?(@.price < 10)')).toEqual(['Sayings', 'Moby Dick']);
    expect(titles('?@.isbn')).toEqual(['Moby Dick', 'The Lord of the Rings']);
    expect(titles('?(!@.isbn)')).toEqual(['Sayings', 'Sword']);
    expect(titles("?(@.category == 'fiction' && @.price > 20)")).toEqual(['The Lord of the Rings']);
    expect(titles('?(@.price <= 8.95 || @.price >= 22.99)')).toEqual([
      'Sayings',
      'The Lord of the Rings',
    ]);
    expect(titles('?(@.author != "Evelyn Waugh" && (@.price < 9))')).toEqual([
      'Sayings',
      'Moby Dick',
    ]);
    expect(titles('?(@.price > $.store.bicycle.price)')).toEqual(['The Lord of the Rings']);
    expect(titles('?(@.missing == null)')).toEqual([]);
  });

  it('queryJsonPath_comparesOnlyLikeWithLike', () => {
    expect(queryJsonPath([1, '2', true, null], '$[?(@ < 3)]')).toEqual([1]);
    expect(queryJsonPath([1, '2', true, null], '$[?(@ == true)]')).toEqual([true]);
    expect(queryJsonPath([1, '2', true, null], '$[?(@ == null)]')).toEqual([null]);
    expect(queryJsonPath(['a', 'b'], "$[?(@ >= 'b')]")).toEqual(['b']);
  });

  it('queryJsonPath_ofAPathItCannotRead_saysWhere', () => {
    expect(() => queryJsonPath(STORE, '$.store[')).toThrow(JsonPathError);
    expect(() => queryJsonPath(STORE, '$.store.')).toThrow('Expected a name at character');
    expect(() => queryJsonPath(STORE, "$['unclosed")).toThrow('Expected');
    expect(() => queryJsonPath(STORE, '$.a b')).toThrow('Unexpected text');
    expect(() => queryJsonPath(STORE, '$[?(@.a ==)]')).toThrow('Expected @, $ or a value');
  });

  it('queryJsonPath_ofAPrimitive_picksNothingBeneathIt', () => {
    expect(queryJsonPath(5, '$.a')).toEqual([]);
    expect(queryJsonPath('text', '$[0]')).toEqual([]);
    expect(queryJsonPath(null, '$.*')).toEqual([]);
  });

  it('queryJsonPath_doesNotReadInheritedNames', () => {
    expect(queryJsonPath({}, '$.constructor')).toEqual([]);
    expect(queryJsonPath({}, '$.__proto__')).toEqual([]);
  });

  it('queryJsonPath_capsWhatItReturns', () => {
    const many: number[] = Array.from({ length: MAX_JSON_PATH_RESULTS + 50 }, (_, index) => index);

    expect(queryJsonPath(many, '$[*]')).toHaveLength(MAX_JSON_PATH_RESULTS);
  });

  it('queryJsonPath_thatWouldWalkTheBodyOverAndOver_staysBoundedAndQuick', () => {
    // A chain 300 deep: each recursive descent multiplies what the next one walks.
    let deep: Record<string, unknown> = {};
    for (let depth: number = 0; depth < 300; depth += 1) {
      deep = { a: deep };
    }
    const started: number = performance.now();
    let found: readonly unknown[] = [];
    try {
      found = queryJsonPath(deep, '$..*..*..*..*..*');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(JsonPathError);
    }

    expect(found.length).toBeLessThanOrEqual(MAX_JSON_PATH_RESULTS);
    expect(performance.now() - started).toBeLessThan(2000);
    // And the next filter starts with its whole budget.
    expect(queryJsonPath(deep, '$.a.a')).toHaveLength(1);
  });

  it('queryJsonPath_ofALongAdversarialPath_isQuick', () => {
    const path: string = `$${'['.repeat(5000)}`;
    const filter: string = `$[?(${'@.a == 1 && '.repeat(2000)}@.a == 1)]`;
    const started: number = performance.now();

    expect(() => queryJsonPath(STORE, path)).toThrow(JsonPathError);
    queryJsonPath([{ a: 1 }], filter);

    expect(performance.now() - started).toBeLessThan(1000);
  });
});
