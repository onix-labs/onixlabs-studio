/**
 * A JSONPath reader for filtering a response body (#1672): the common part of RFC 9535 — the root
 * `$`, names (`.name`, `['name']`), wildcards (`*`), indexes (`[0]`, `[-1]`), slices (`[1:5:2]`),
 * unions (`[0,2]`, `['a','b']`), recursive descent (`..name`) and filters (`[?(@.price < 10)]`, joined
 * with `&&` and `||`). It is read by hand, one character at a time, rather than with regular
 * expressions, so a path someone types can't take long to read however it is written.
 */

/**
 * Raised when a path can't be read; its message says where, in terms fit to show.
 */
export class JsonPathError extends Error {
  /**
   * Initializes a new instance of the {@link JsonPathError} class.
   * @param message What is wrong.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'JsonPathError';
  }
}

/**
 * The most values a filter returns, so a recursive descent over a large body stays quick to show.
 */
export const MAX_JSON_PATH_RESULTS: number = 10_000;

/**
 * The most values a filter looks at, so a path that would walk a large body many times over (a
 * recursive descent inside a filter, say) stops rather than freezing the window.
 */
export const MAX_JSON_PATH_STEPS: number = 2_000_000;

/**
 * Counts the values a filter looks at, and stops it past {@link MAX_JSON_PATH_STEPS}.
 */
class Budget {
  /**
   * Holds how many values have been looked at.
   */
  private spent: number = 0;

  /**
   * Counts values looked at.
   * @param count How many.
   * @throws {JsonPathError} When the filter has looked at too many.
   */
  public spend(count: number): void {
    this.spent += count;
    if (this.spent > MAX_JSON_PATH_STEPS) {
      throw new JsonPathError('The filter looks at too much of the body; make it narrower');
    }
  }
}

/**
 * The budget of the filter being run, or null between runs.
 */
let budget: Budget | null = null;

/**
 * Defines one selector inside brackets.
 */
type Selector =
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'index'; readonly index: number }
  | { readonly kind: 'wildcard' }
  | {
      readonly kind: 'slice';
      readonly start?: number;
      readonly end?: number;
      readonly step?: number;
    }
  | { readonly kind: 'filter'; readonly test: Test };

/**
 * Defines one step of a path: its selectors, and whether it looks at every descendant.
 */
interface Segment {
  /**
   * Gets whether the step applies to every descendant (`..`) rather than the children alone.
   */
  readonly descendant: boolean;

  /**
   * Gets the selectors, any of which picks a value.
   */
  readonly selectors: readonly Selector[];
}

/**
 * Defines a filter's test of a value.
 */
type Test = (value: unknown, root: unknown) => boolean;

/**
 * Defines what a filter's operand reads from the value under test.
 */
type Operand = (value: unknown, root: unknown) => readonly unknown[];

/**
 * Determines whether a character may be in a name written after a dot.
 * @param char The character.
 * @returns Returns true when it may.
 */
function isNameChar(char: string): boolean {
  return (
    (char >= 'a' && char <= 'z') ||
    (char >= 'A' && char <= 'Z') ||
    (char >= '0' && char <= '9') ||
    char === '_' ||
    char === '$' ||
    char === '-' ||
    char > '\u007f'
  );
}

/**
 * Represents a reader of one path: its text and where it has got to.
 */
class Reader {
  /**
   * Holds where the reader has got to.
   */
  public at: number = 0;

  /**
   * Initializes a new instance of the {@link Reader} class.
   * @param text The path.
   */
  public constructor(public readonly text: string) {}

  /**
   * Gets the character the reader is at, or an empty string at the end.
   * @returns Returns the character.
   */
  public peek(): string {
    return this.text[this.at] ?? '';
  }

  /**
   * Determines whether the text at the reader starts with some text.
   * @param expected The text.
   * @returns Returns true when it does.
   */
  public sees(expected: string): boolean {
    return this.text.startsWith(expected, this.at);
  }

  /**
   * Steps past some text when it comes next.
   * @param expected The text.
   * @returns Returns true when it came next.
   */
  public take(expected: string): boolean {
    if (this.sees(expected)) {
      this.at += expected.length;
      return true;
    }
    return false;
  }

  /**
   * Steps past some text that must come next.
   * @param expected The text.
   * @throws {JsonPathError} When it doesn't.
   */
  public expect(expected: string): void {
    if (!this.take(expected)) {
      throw this.error(`Expected ${expected}`);
    }
  }

  /**
   * Steps past spaces.
   */
  public skipSpaces(): void {
    while (this.peek() === ' ' || this.peek() === '\t') {
      this.at += 1;
    }
  }

  /**
   * Determines whether the reader has read all of the path.
   * @returns Returns true when it has.
   */
  public done(): boolean {
    return this.at >= this.text.length;
  }

  /**
   * Builds the error for something wrong where the reader is.
   * @param message What is wrong.
   * @returns Returns the error.
   */
  public error(message: string): JsonPathError {
    return new JsonPathError(`${message} at character ${this.at + 1}`);
  }
}

/**
 * Reads a name written after a dot.
 * @param reader The reader.
 * @returns Returns the name.
 * @throws {JsonPathError} When there is none.
 */
function readDotName(reader: Reader): string {
  const start: number = reader.at;
  while (!reader.done() && isNameChar(reader.peek())) {
    reader.at += 1;
  }
  if (reader.at === start) {
    throw reader.error('Expected a name');
  }
  return reader.text.slice(start, reader.at);
}

/**
 * Reads a quoted string, single or double, with backslash escapes.
 * @param reader The reader, at the opening quote.
 * @returns Returns the string.
 * @throws {JsonPathError} When it isn't closed.
 */
function readQuoted(reader: Reader): string {
  const quote: string = reader.peek();
  reader.at += 1;
  let text: string = '';
  while (!reader.done() && reader.peek() !== quote) {
    if (reader.peek() === '\\' && reader.at + 1 < reader.text.length) {
      reader.at += 1;
    }
    text += reader.peek();
    reader.at += 1;
  }
  reader.expect(quote);
  return text;
}

/**
 * Reads a whole number, which may be negative.
 * @param reader The reader.
 * @returns Returns the number, or undefined when none comes next.
 */
function readInteger(reader: Reader): number | undefined {
  const start: number = reader.at;
  reader.take('-');
  while (reader.peek() >= '0' && reader.peek() <= '9' && !reader.done()) {
    reader.at += 1;
  }
  const text: string = reader.text.slice(start, reader.at);
  if (text === '' || text === '-') {
    reader.at = start;
    return undefined;
  }
  return Number(text);
}

/**
 * Reads an index or a slice.
 * @param reader The reader.
 * @returns Returns the selector, or undefined when neither comes next.
 */
function readIndexOrSlice(reader: Reader): Selector | undefined {
  const start: number | undefined = readInteger(reader);
  reader.skipSpaces();
  if (!reader.sees(':')) {
    return start === undefined ? undefined : { kind: 'index', index: start };
  }
  reader.take(':');
  reader.skipSpaces();
  const end: number | undefined = readInteger(reader);
  reader.skipSpaces();
  const step: number | undefined = reader.take(':') ? readInteger(reader) : undefined;
  return {
    kind: 'slice',
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
    ...(step === undefined ? {} : { step }),
  };
}

/**
 * Reads one selector inside brackets.
 * @param reader The reader.
 * @returns Returns the selector.
 * @throws {JsonPathError} When it isn't one.
 */
function readSelector(reader: Reader): Selector {
  reader.skipSpaces();
  const char: string = reader.peek();
  if (char === "'" || char === '"') {
    return { kind: 'name', name: readQuoted(reader) };
  }
  if (reader.take('*')) {
    return { kind: 'wildcard' };
  }
  if (reader.take('?')) {
    reader.skipSpaces();
    const parenthesised: boolean = reader.take('(');
    const test: Test = readOr(reader);
    if (parenthesised) {
      reader.skipSpaces();
      reader.expect(')');
    }
    return { kind: 'filter', test };
  }
  const number: Selector | undefined = readIndexOrSlice(reader);
  if (number === undefined) {
    throw reader.error('Expected a name, an index, a slice, * or a filter');
  }
  return number;
}

/**
 * Reads selectors inside brackets, separated by commas.
 * @param reader The reader, past the opening bracket.
 * @returns Returns the selectors.
 */
function readBracket(reader: Reader): readonly Selector[] {
  const selectors: Selector[] = [readSelector(reader)];
  reader.skipSpaces();
  while (reader.take(',')) {
    selectors.push(readSelector(reader));
    reader.skipSpaces();
  }
  reader.expect(']');
  return selectors;
}

/**
 * Reads the segments of a path, or of a filter's relative path, until none comes next.
 * @param reader The reader.
 * @returns Returns the segments.
 * @throws {JsonPathError} When a segment is malformed.
 */
function readSegments(reader: Reader): readonly Segment[] {
  const segments: Segment[] = [];
  for (;;) {
    if (reader.take('..')) {
      if (reader.take('[')) {
        segments.push({ descendant: true, selectors: readBracket(reader) });
      } else if (reader.take('*')) {
        segments.push({ descendant: true, selectors: [{ kind: 'wildcard' }] });
      } else {
        segments.push({
          descendant: true,
          selectors: [{ kind: 'name', name: readDotName(reader) }],
        });
      }
    } else if (reader.take('.')) {
      segments.push({
        descendant: false,
        selectors: [
          reader.take('*') ? { kind: 'wildcard' } : { kind: 'name', name: readDotName(reader) },
        ],
      });
    } else if (reader.take('[')) {
      segments.push({ descendant: false, selectors: readBracket(reader) });
    } else {
      return segments;
    }
  }
}

/**
 * Reads a literal in a filter: a quoted string, a number, `true`, `false` or `null`.
 * @param reader The reader.
 * @returns Returns the value, or undefined when no literal comes next.
 */
function readLiteral(reader: Reader): { readonly value: unknown } | undefined {
  const char: string = reader.peek();
  if (char === "'" || char === '"') {
    return { value: readQuoted(reader) };
  }
  for (const [word, value] of [
    ['true', true],
    ['false', false],
    ['null', null],
  ] as const) {
    if (reader.take(word)) {
      return { value };
    }
  }
  const start: number = reader.at;
  if (readInteger(reader) === undefined) {
    return undefined;
  }
  if (reader.take('.')) {
    while (reader.peek() >= '0' && reader.peek() <= '9' && !reader.done()) {
      reader.at += 1;
    }
  }
  return { value: Number(reader.text.slice(start, reader.at)) };
}

/**
 * Reads a filter's operand: a path from the value under test (`@`) or the root (`$`), or a literal.
 * @param reader The reader.
 * @returns Returns what the operand reads.
 * @throws {JsonPathError} When there is none.
 */
function readOperand(reader: Reader): Operand {
  reader.skipSpaces();
  const from: string = reader.peek();
  if (from === '@' || from === '$') {
    reader.at += 1;
    const segments: readonly Segment[] = readSegments(reader);
    return (value: unknown, root: unknown): readonly unknown[] =>
      select(from === '@' ? value : root, segments, root);
  }
  const literal: { readonly value: unknown } | undefined = readLiteral(reader);
  if (literal === undefined) {
    throw reader.error('Expected @, $ or a value');
  }
  return (): readonly unknown[] => [literal.value];
}

/**
 * The comparison operators, the two-character ones first so `<=` isn't read as `<`.
 */
const OPERATORS: readonly string[] = ['==', '!=', '<=', '>=', '<', '>'];

/**
 * Compares two values as RFC 9535 does: equal by deep equality, ordered only when both are numbers
 * or both are strings.
 * @param left The left value.
 * @param operator The operator.
 * @param right The right value.
 * @returns Returns the comparison's answer.
 */
function compare(left: unknown, operator: string, right: unknown): boolean {
  const equal: boolean = JSON.stringify(left) === JSON.stringify(right);
  if (operator === '==') {
    return equal;
  }
  if (operator === '!=') {
    return !equal;
  }
  const ordered: boolean =
    (typeof left === 'number' && typeof right === 'number') ||
    (typeof left === 'string' && typeof right === 'string');
  if (!ordered) {
    return false;
  }
  const less: boolean = (left as number | string) < (right as number | string);
  switch (operator) {
    case '<':
      return less;
    case '<=':
      return less || equal;
    case '>':
      return !less && !equal;
    default:
      return !less;
  }
}

/**
 * Reads one test: a comparison, an existence test (`@.isbn`), a negation (`!`), or a test in
 * parentheses.
 * @param reader The reader.
 * @returns Returns the test.
 */
function readComparison(reader: Reader): Test {
  reader.skipSpaces();
  if (reader.take('!')) {
    const inner: Test = readComparison(reader);
    return (value: unknown, root: unknown): boolean => !inner(value, root);
  }
  if (reader.take('(')) {
    const inner: Test = readOr(reader);
    reader.skipSpaces();
    reader.expect(')');
    return inner;
  }
  const left: Operand = readOperand(reader);
  reader.skipSpaces();
  const operator: string | undefined = OPERATORS.find((candidate: string): boolean =>
    reader.take(candidate),
  );
  if (operator === undefined) {
    return (value: unknown, root: unknown): boolean => left(value, root).length > 0;
  }
  const right: Operand = readOperand(reader);
  return (value: unknown, root: unknown): boolean => {
    const a: readonly unknown[] = left(value, root);
    const b: readonly unknown[] = right(value, root);
    // A path that picks nothing compares as nothing: equal only to another nothing.
    if (a.length === 0 || b.length === 0) {
      return operator === '==' ? a.length === b.length : operator === '!=' && a.length !== b.length;
    }
    return compare(a[0], operator, b[0]);
  };
}

/**
 * Reads tests joined by `&&`.
 * @param reader The reader.
 * @returns Returns the test.
 */
function readAnd(reader: Reader): Test {
  const tests: Test[] = [readComparison(reader)];
  reader.skipSpaces();
  while (reader.take('&&')) {
    tests.push(readComparison(reader));
    reader.skipSpaces();
  }
  return (value: unknown, root: unknown): boolean =>
    tests.every((test: Test): boolean => test(value, root));
}

/**
 * Reads tests joined by `||`.
 * @param reader The reader.
 * @returns Returns the test.
 */
function readOr(reader: Reader): Test {
  const tests: Test[] = [readAnd(reader)];
  reader.skipSpaces();
  while (reader.take('||')) {
    tests.push(readAnd(reader));
    reader.skipSpaces();
  }
  return (value: unknown, root: unknown): boolean =>
    tests.some((test: Test): boolean => test(value, root));
}

/**
 * Lists a value's children: an array's items, or an object's values.
 * @param value The value.
 * @returns Returns the children.
 */
function childrenOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return typeof value === 'object' && value !== null ? Object.values(value) : [];
}

/**
 * Lists a value and every value beneath it, the value first.
 * @param value The value.
 * @param into Where they are gathered.
 */
function descendantsOf(value: unknown, into: unknown[]): void {
  into.push(value);
  for (const child of childrenOf(value)) {
    if (into.length > MAX_JSON_PATH_RESULTS * 10) {
      return;
    }
    descendantsOf(child, into);
  }
}

/**
 * Picks the values of an array a slice selects.
 * @param array The array.
 * @param slice The slice.
 * @returns Returns the values, in the slice's order.
 */
function sliceOf(
  array: readonly unknown[],
  slice: { readonly start?: number; readonly end?: number; readonly step?: number },
): readonly unknown[] {
  const step: number = slice.step ?? 1;
  if (step === 0) {
    return [];
  }
  const length: number = array.length;
  const bound: (index: number) => number = (index: number): number =>
    index < 0 ? Math.max(length + index, step > 0 ? 0 : -1) : Math.min(index, length);
  const picked: unknown[] = [];
  if (step > 0) {
    for (let at: number = bound(slice.start ?? 0); at < bound(slice.end ?? length); at += step) {
      picked.push(array[at]);
    }
  } else {
    const from: number =
      slice.start === undefined ? length - 1 : Math.min(bound(slice.start), length - 1);
    const to: number = slice.end === undefined ? -1 : bound(slice.end);
    for (let at: number = from; at > to; at += step) {
      picked.push(array[at]);
    }
  }
  return picked;
}

/**
 * Applies one selector to a value.
 * @param value The value.
 * @param selector The selector.
 * @param root The document's root, for a filter's `$`.
 * @returns Returns the values it picks.
 */
function apply(value: unknown, selector: Selector, root: unknown): readonly unknown[] {
  const isObject: boolean = typeof value === 'object' && value !== null && !Array.isArray(value);
  switch (selector.kind) {
    case 'name':
      return isObject && Object.hasOwn(value as object, selector.name)
        ? [(value as Record<string, unknown>)[selector.name]]
        : [];
    case 'index': {
      if (!Array.isArray(value)) {
        return [];
      }
      const at: number = selector.index < 0 ? value.length + selector.index : selector.index;
      return at >= 0 && at < value.length ? [value[at]] : [];
    }
    case 'wildcard':
      return childrenOf(value);
    case 'slice':
      return Array.isArray(value) ? sliceOf(value, selector) : [];
    case 'filter':
      return childrenOf(value).filter((child: unknown): boolean => selector.test(child, root));
  }
}

/**
 * Applies segments to a value.
 * @param value The value.
 * @param segments The segments.
 * @param root The document's root.
 * @returns Returns the values picked.
 */
function select(value: unknown, segments: readonly Segment[], root: unknown): readonly unknown[] {
  let nodes: readonly unknown[] = [value];
  for (const segment of segments) {
    budget?.spend(nodes.length);
    const from: unknown[] = [];
    if (segment.descendant) {
      for (const node of nodes) {
        descendantsOf(node, from);
      }
    } else {
      from.push(...nodes);
    }
    const next: unknown[] = [];
    budget?.spend(from.length);
    for (const node of from) {
      for (const selector of segment.selectors) {
        next.push(...apply(node, selector, root));
        if (next.length > MAX_JSON_PATH_RESULTS) {
          return next.slice(0, MAX_JSON_PATH_RESULTS);
        }
      }
    }
    nodes = next;
  }
  return nodes;
}

/**
 * Reads a JSONPath. One that doesn't start with `$` is read as if it did, so `store.book` works as
 * well as `$.store.book`.
 * @param path The path.
 * @returns Returns its segments.
 * @throws {JsonPathError} When it can't be read.
 */
function parse(path: string): readonly Segment[] {
  const trimmed: string = path.trim();
  const written: string = trimmed.startsWith('$')
    ? trimmed.slice(1)
    : trimmed.startsWith('.') || trimmed.startsWith('[')
      ? trimmed
      : `.${trimmed}`;
  const reader: Reader = new Reader(written);
  const segments: readonly Segment[] = readSegments(reader);
  if (!reader.done()) {
    throw reader.error('Unexpected text');
  }
  return segments;
}

/**
 * Picks the values a JSONPath selects from a document.
 * @param document The parsed JSON.
 * @param path The path.
 * @returns Returns the values, in document order, at most {@link MAX_JSON_PATH_RESULTS}.
 * @throws {JsonPathError} When the path can't be read.
 */
export function queryJsonPath(document: unknown, path: string): readonly unknown[] {
  const segments: readonly Segment[] = parse(path);
  budget = new Budget();
  try {
    return select(document, segments, document);
  } finally {
    budget = null;
  }
}
