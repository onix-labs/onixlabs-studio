import { ImportError, MAX_DEPTH, MAX_NODES } from './untrusted';

/**
 * A YAML reader for files imported into the API Explorer: OpenAPI and Swagger descriptions and
 * OpenCollection files.
 *
 * It reads what those files are written in — block and flow mappings and sequences, plain, quoted
 * and block (`|`, `>`) scalars, comments, anchors and aliases, `<<` merge keys — and resolves plain
 * scalars by YAML 1.2's core schema. It is written for hostile input rather than for completeness:
 *
 * - **No code runs.** Tags are not resolved to anything but the core types (`!!str` keeps a scalar
 *   as text; any other tag is ignored), so a file can't construct an object of its choosing.
 * - **Aliases are shared, not copied**, and only a bounded number may appear. An alias names a node
 *   that is already complete, so a node can't contain itself. The expansion a "billion laughs" file
 *   asks for happens only when the value is walked, and that walk is bounded too (see
 *   `sanitize`).
 * - **Nesting is bounded** by the same depth as JSON, so a file of ten thousand `[` can't exhaust
 *   the stack.
 * - **Mappings are built without a prototype**, so a `__proto__` key is an ordinary property, which
 *   `sanitize` then drops.
 *
 * Only the first document is read; a second is an error rather than silently ignored. Complex keys
 * (`? `) and tabs used for indentation are errors too.
 */

/**
 * The most aliases one file may use.
 */
export const MAX_ALIASES: number = 10_000;

/**
 * The most keys written twice that one file's report lists.
 */
const MAX_DUPLICATES_NOTED: number = 50;

/**
 * The value a mapping is built as while it is read: no prototype, so no key reaches one.
 */
type YamlMap = Record<string, unknown>;

/**
 * Determines whether a character ends a plain token: a space, a tab or a line end, or the end of
 * the text.
 * @param char The character, or undefined at the end.
 * @returns Returns true when it is one.
 */
function isBreakOrSpace(char: string | undefined): boolean {
  return char === undefined || char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

/**
 * Determines whether a character is one of the flow indicators.
 * @param char The character.
 * @returns Returns true when it is one.
 */
function isFlowIndicator(char: string | undefined): boolean {
  return char === ',' || char === '[' || char === ']' || char === '{' || char === '}';
}

/**
 * Writes a flow mapping's key as text: a scalar as itself, a collection (which YAML allows as a key
 * and these files never use) as its JSON.
 * @param key The key's value.
 * @returns Returns the text.
 */
function keyText(key: unknown): string {
  if (key === null || key === undefined) {
    return '';
  }
  if (typeof key === 'string' || typeof key === 'number' || typeof key === 'boolean') {
    return String(key);
  }
  return JSON.stringify(key);
}

/**
 * Resolves a plain scalar by the YAML 1.2 core schema.
 * @param text The scalar as written, trimmed.
 * @returns Returns null, a boolean, a number or the text.
 */
function resolvePlain(text: string): unknown {
  if (text === '' || text === '~' || /^(?:null|Null|NULL)$/.test(text)) {
    return null;
  }
  if (/^(?:true|True|TRUE)$/.test(text)) {
    return true;
  }
  if (/^(?:false|False|FALSE)$/.test(text)) {
    return false;
  }
  if (/^[-+]?[0-9]+$/.test(text)) {
    return Number.parseInt(text, 10);
  }
  if (/^0o[0-7]+$/.test(text)) {
    return Number.parseInt(text.slice(2), 8);
  }
  if (/^0x[0-9a-fA-F]+$/.test(text)) {
    return Number.parseInt(text.slice(2), 16);
  }
  if (/^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(text)) {
    return Number.parseFloat(text);
  }
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(text)) {
    return text.startsWith('-') ? -Infinity : Infinity;
  }
  if (/^\.(?:nan|NaN|NAN)$/.test(text)) {
    return Number.NaN;
  }
  return text;
}

/**
 * The single-character escapes of a double-quoted scalar.
 */
const ESCAPES: Readonly<Record<string, string>> = {
  '0': '\0',
  a: '\x07',
  b: '\b',
  t: '\t',
  '\t': '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
  e: '\x1b',
  ' ': ' ',
  '"': '"',
  '/': '/',
  '\\': '\\',
  N: '\u0085',
  _: ' ',
  L: ' ',
  P: ' ',
};

/**
 * The properties written before a node: its anchor and its tag.
 */
interface NodeProperties {
  /**
   * Gets the anchor's name, or undefined.
   */
  readonly anchor: string | undefined;

  /**
   * Gets the tag as written, or undefined.
   */
  readonly tag: string | undefined;
}

/**
 * Reads one YAML text. Used once per text, through {@link readYaml}.
 */
class YamlReader {
  /**
   * Holds the offset being read.
   */
  private pos: number = 0;

  /**
   * Holds how deep the collection being read sits.
   */
  private depth: number = 0;

  /**
   * Holds the aliases used so far.
   */
  private aliases: number = 0;

  /**
   * Holds the anchored nodes, by name.
   */
  private readonly anchors: Map<string, unknown> = new Map<string, unknown>();

  /**
   * Holds how many more values the document may make, counting each node read, every value an
   * alias stands for each time it is used, and every key a merge copies. Charged while reading, so a
   * small file that asks for a huge document is refused before the document is built.
   */
  private budget: number = MAX_NODES;

  /**
   * Holds how many values each collection made so far stands for, itself and everything in it, so
   * an alias to it is charged its whole size.
   */
  private readonly sizes: WeakMap<object, number> = new WeakMap<object, number>();

  /**
   * Holds the keys written more than once in one mapping, where the later one won.
   */
  public readonly duplicateKeys: string[] = [];

  /**
   * Builds the reader.
   * @param text The text, its line ends already `\n`.
   */
  public constructor(private readonly text: string) {}

  /**
   * Reads the first document.
   * @returns Returns its value.
   */
  public document(): unknown {
    this.skipToContent(true);
    if (this.atDocumentMarker('---')) {
      this.pos += 3;
    }
    const value: unknown = this.node(-1, false);
    this.skipToContent(false);
    if (this.atDocumentMarker('...')) {
      this.pos += 3;
      this.skipToContent(true);
    }
    if (this.pos < this.text.length) {
      if (this.atDocumentMarker('---')) {
        throw this.error('the file holds more than one document');
      }
      throw this.error('unexpected content');
    }
    return value;
  }

  /**
   * Builds an error naming the line being read.
   * @param message What is wrong.
   * @returns Returns the error.
   */
  private error(message: string): ImportError {
    const line: number = this.text.slice(0, this.pos).split('\n').length;
    return new ImportError('invalid', `${message} (line ${line})`);
  }

  /**
   * Gets the character at the read position, or one ahead of it.
   * @param ahead How far ahead.
   * @returns Returns the character, or undefined past the end.
   */
  private peek(ahead: number = 0): string | undefined {
    return this.text[this.pos + ahead];
  }

  /**
   * Gets the column of the read position.
   * @returns Returns the column, from zero.
   */
  private column(): number {
    return this.pos - (this.text.lastIndexOf('\n', this.pos - 1) + 1);
  }

  /**
   * Determines whether a document marker starts at the read position, at the start of a line.
   * @param marker `---` or `...`.
   * @returns Returns true when it does.
   */
  private atDocumentMarker(marker: string): boolean {
    return (
      this.column() === 0 &&
      this.text.startsWith(marker, this.pos) &&
      isBreakOrSpace(this.peek(marker.length))
    );
  }

  /**
   * Skips spaces and tabs on the current line.
   */
  private skipSpaces(): void {
    while (this.peek() === ' ' || this.peek() === '\t') {
      this.pos += 1;
    }
  }

  /**
   * Determines whether the read position is at a line end, a comment or the end of the text, once
   * spaces are skipped.
   * @returns Returns true when nothing more is on the line.
   */
  private atLineEnd(): boolean {
    const char: string | undefined = this.peek();
    return char === undefined || char === '\n' || char === '#';
  }

  /**
   * Skips spaces, comments and line ends to the next content.
   * @param directives Whether `%` directive lines may be skipped too (before a document starts).
   */
  private skipToContent(directives: boolean): void {
    for (;;) {
      this.skipSpaces();
      const char: string | undefined = this.peek();
      if (char === '#' || (directives && char === '%' && this.column() === 0)) {
        const end: number = this.text.indexOf('\n', this.pos);
        this.pos = end < 0 ? this.text.length : end;
        continue;
      }
      if (char === '\n') {
        this.pos += 1;
        continue;
      }
      return;
    }
  }

  /**
   * Enters a collection, refusing one nested too deeply.
   */
  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) {
      throw new ImportError('too-complex', `nested more than ${MAX_DEPTH} deep`);
    }
  }

  /**
   * Charges values against the document's budget, refusing the file once it is spent.
   * @param count How many values.
   */
  private charge(count: number): void {
    this.budget -= count;
    if (this.budget < 0) {
      throw new ImportError('too-complex', `more than ${MAX_NODES} values`);
    }
  }

  /**
   * Gets how many values a node stands for: a collection's recorded size, or one.
   * @param value The node.
   * @returns Returns the count.
   */
  private sizeOf(value: unknown): number {
    return value !== null && typeof value === 'object' ? (this.sizes.get(value) ?? 1) : 1;
  }

  /**
   * Records a finished collection's size: itself and everything in it.
   * @param collection The collection.
   * @param children Its items or values.
   */
  private recordSize(collection: object, children: readonly unknown[]): void {
    let size: number = 1;
    for (const child of children) {
      size += this.sizeOf(child);
    }
    this.sizes.set(collection, size);
  }

  /**
   * Sets a mapping's key, noting a key the mapping already has.
   * @param map The mapping.
   * @param key The key.
   * @param value The value.
   */
  private setKey(map: YamlMap, key: string, value: unknown): void {
    if (Object.hasOwn(map, key) && this.duplicateKeys.length < MAX_DUPLICATES_NOTED) {
      this.duplicateKeys.push(key);
    }
    map[key] = value;
  }

  /**
   * Reads the anchor and tag written before a node.
   * @returns Returns them.
   */
  private properties(): NodeProperties {
    let anchor: string | undefined;
    let tag: string | undefined;
    for (;;) {
      const char: string | undefined = this.peek();
      if (char !== '&' && char !== '!') {
        return { anchor, tag };
      }
      const start: number = this.pos;
      while (!isBreakOrSpace(this.peek()) && !isFlowIndicator(this.peek())) {
        this.pos += 1;
      }
      const token: string = this.text.slice(start, this.pos);
      if (char === '&') {
        anchor = token.slice(1);
        if (anchor === '') {
          throw this.error('an anchor without a name');
        }
      } else {
        tag = token;
      }
      this.skipSpaces();
    }
  }

  /**
   * Applies a node's properties to its value: `!!str` keeps a scalar as text, and an anchor records
   * the value for its aliases.
   * @param properties The properties.
   * @param value The value.
   * @param raw The scalar as written, when it was a plain scalar.
   * @returns Returns the value.
   */
  private apply(properties: NodeProperties, value: unknown, raw: string | undefined): unknown {
    this.charge(1);
    const typed: unknown =
      properties.tag === '!!str' && raw !== undefined
        ? raw
        : properties.tag === '!!str' && (typeof value === 'number' || typeof value === 'boolean')
          ? String(value)
          : value;
    if (properties.anchor !== undefined) {
      this.anchors.set(properties.anchor, typed);
    }
    return typed;
  }

  /**
   * Reads a node that starts at the read position: on the current line, or — when nothing follows
   * an indicator or a property on it — on the lines below.
   * @param parentIndent The column of the collection the node is in, or -1 at the top.
   * @param mappingValue Whether the node is a mapping's value, which may be a sequence at the
   * mapping's own column, and may not itself be a mapping on the key's line.
   * @returns Returns the value.
   */
  private node(parentIndent: number, mappingValue: boolean): unknown {
    const properties: NodeProperties = this.properties();
    if (this.atLineEnd()) {
      this.skipToContent(false);
      if (
        this.pos >= this.text.length ||
        this.atDocumentMarker('---') ||
        this.atDocumentMarker('...')
      ) {
        return this.apply(properties, null, undefined);
      }
      const column: number = this.column();
      if (column > parentIndent) {
        // A property on a line of its own nests a node, so it counts towards the depth limit: a
        // file of ten thousand anchors, each on its own line, would otherwise exhaust the stack.
        this.enter();
        const inner: unknown = this.node(parentIndent, false);
        this.depth -= 1;
        return this.apply(properties, inner, undefined);
      }
      if (mappingValue && column === parentIndent && this.atSequenceEntry()) {
        return this.apply(properties, this.blockSequence(column), undefined);
      }
      return this.apply(properties, null, undefined);
    }
    const char: string | undefined = this.peek();
    if (this.atSequenceEntry()) {
      if (mappingValue) {
        throw this.error('a sequence can’t start on its key’s line');
      }
      return this.apply(properties, this.blockSequence(this.column()), undefined);
    }
    if (char === '?' && isBreakOrSpace(this.peek(1))) {
      throw this.error('complex mapping keys are not supported');
    }
    if (!mappingValue && this.atMappingKey()) {
      return this.apply(properties, this.blockMapping(this.column()), undefined);
    }
    if (char === '*') {
      return this.apply(properties, this.alias(), undefined);
    }
    if (char === '[' || char === '{') {
      const value: unknown = this.flowCollection();
      this.endOfLine();
      return this.apply(properties, value, undefined);
    }
    if (char === '"' || char === "'") {
      const value: string = char === '"' ? this.doubleQuoted() : this.singleQuoted();
      this.endOfLine();
      return this.apply(properties, value, undefined);
    }
    if (char === '|' || char === '>') {
      return this.apply(properties, this.blockScalar(parentIndent), undefined);
    }
    const raw: string = this.plainBlockScalar(parentIndent);
    return this.apply(properties, properties.tag === '!!str' ? raw : resolvePlain(raw), raw);
  }

  /**
   * Requires the rest of the line to be empty or a comment.
   */
  private endOfLine(): void {
    this.skipSpaces();
    if (!this.atLineEnd()) {
      throw this.error('unexpected content after a value');
    }
  }

  /**
   * Determines whether a block sequence entry (`- `) starts at the read position.
   * @returns Returns true when one does.
   */
  private atSequenceEntry(): boolean {
    return this.peek() === '-' && isBreakOrSpace(this.peek(1));
  }

  /**
   * Determines whether the current line, from the read position, is a mapping's key and its colon.
   * @returns Returns true when it is.
   */
  private atMappingKey(): boolean {
    let index: number = this.pos;
    const first: string | undefined = this.text[index];
    if (first === '[' || first === '{') {
      return false;
    }
    if (first === '"' || first === "'") {
      // A quoted key, on one line, followed by its colon.
      index += 1;
      while (index < this.text.length && this.text[index] !== '\n') {
        const char: string = this.text[index];
        if (first === '"' && char === '\\') {
          index += 2;
          continue;
        }
        if (char === first) {
          if (first === "'" && this.text[index + 1] === "'") {
            index += 2;
            continue;
          }
          break;
        }
        index += 1;
      }
      if (this.text[index] !== first) {
        return false;
      }
      index += 1;
      while (this.text[index] === ' ' || this.text[index] === '\t') {
        index += 1;
      }
      return this.text[index] === ':' && isBreakOrSpace(this.text[index + 1]);
    }
    for (; index < this.text.length && this.text[index] !== '\n'; index += 1) {
      const char: string = this.text[index];
      if (char === '#' && (index === this.pos || isBreakOrSpace(this.text[index - 1]))) {
        return false;
      }
      if (char === ':' && isBreakOrSpace(this.text[index + 1])) {
        return true;
      }
    }
    return false;
  }

  /**
   * Reads a block sequence whose entries start at a column.
   * @param column The column of its `-`.
   * @returns Returns the items.
   */
  private blockSequence(column: number): unknown[] {
    this.enter();
    const items: unknown[] = [];
    for (;;) {
      this.pos += 1;
      this.skipSpaces();
      items.push(this.node(column, false));
      this.skipToContent(false);
      if (
        this.pos >= this.text.length ||
        this.atDocumentMarker('---') ||
        this.atDocumentMarker('...')
      ) {
        break;
      }
      const next: number = this.column();
      if (next > column) {
        throw this.error('bad indentation');
      }
      if (next < column || !this.atSequenceEntry()) {
        break;
      }
    }
    this.recordSize(items, items);
    this.depth -= 1;
    return items;
  }

  /**
   * Reads a block mapping whose keys start at a column.
   * @param column The column of its keys.
   * @returns Returns the mapping.
   */
  private blockMapping(column: number): YamlMap {
    this.enter();
    const map: YamlMap = Object.create(null) as YamlMap;
    const merges: unknown[] = [];
    for (;;) {
      if (this.peek() === '?' && isBreakOrSpace(this.peek(1))) {
        throw this.error('complex mapping keys are not supported');
      }
      const key: string = this.blockKey();
      this.skipSpaces();
      const value: unknown = this.node(column, true);
      if (key === '<<') {
        merges.push(value);
      } else {
        this.setKey(map, key, value);
      }
      this.skipToContent(false);
      if (
        this.pos >= this.text.length ||
        this.atDocumentMarker('---') ||
        this.atDocumentMarker('...')
      ) {
        break;
      }
      const next: number = this.column();
      if (next > column) {
        throw this.error('bad indentation');
      }
      if (next < column) {
        break;
      }
      if (!this.atMappingKey()) {
        if (this.atSequenceEntry()) {
          break;
        }
        throw this.error('expected a key');
      }
    }
    this.merge(map, merges);
    this.recordSize(map, Object.values(map));
    this.depth -= 1;
    return map;
  }

  /**
   * Adds what `<<` keys name to a mapping, without replacing a key the mapping has of its own.
   * @param map The mapping.
   * @param merges The values of its `<<` keys: mappings, or lists of them.
   */
  private merge(map: YamlMap, merges: readonly unknown[]): void {
    const sources: unknown[] = merges.flatMap((merge: unknown): unknown[] =>
      Array.isArray(merge) ? merge : [merge],
    );
    for (const source of sources) {
      if (source === null || typeof source !== 'object' || Array.isArray(source)) {
        throw this.error('a merge key must name a mapping');
      }
      // Every key copied is charged, so merging one large mapping many times, or a chain of merges
      // each copying the last, can't make far more than the file holds.
      const keys: readonly string[] = Object.keys(source);
      this.charge(keys.length);
      for (const key of keys) {
        if (!Object.hasOwn(map, key)) {
          map[key] = (source as YamlMap)[key];
        }
      }
    }
  }

  /**
   * Reads a block mapping's key and its colon.
   * @returns Returns the key as text.
   */
  private blockKey(): string {
    const char: string | undefined = this.peek();
    let key: string;
    if (char === '"' || char === "'") {
      key = char === '"' ? this.doubleQuoted() : this.singleQuoted();
      this.skipSpaces();
    } else {
      // A plain key is kept as written: `1.10` is a path segment or a version, not the number 1.1.
      const start: number = this.pos;
      while (
        this.pos < this.text.length &&
        this.peek() !== '\n' &&
        !(this.peek() === ':' && isBreakOrSpace(this.peek(1)))
      ) {
        this.pos += 1;
      }
      key = this.text.slice(start, this.pos).trim();
    }
    if (this.peek() !== ':') {
      throw this.error('expected a colon after a key');
    }
    this.pos += 1;
    return key;
  }

  /**
   * Reads an alias.
   * @returns Returns the node it names.
   */
  private alias(): unknown {
    this.pos += 1;
    const start: number = this.pos;
    while (!isBreakOrSpace(this.peek()) && !isFlowIndicator(this.peek())) {
      this.pos += 1;
    }
    const name: string = this.text.slice(start, this.pos);
    this.aliases += 1;
    if (this.aliases > MAX_ALIASES) {
      throw new ImportError('too-complex', `more than ${MAX_ALIASES} aliases`);
    }
    if (!this.anchors.has(name)) {
      throw this.error(`an alias to an unknown anchor, ${name}`);
    }
    const target: unknown = this.anchors.get(name);
    // Shared rather than copied, but charged its whole size: that is what it stands for once the
    // document is walked.
    this.charge(this.sizeOf(target));
    return target;
  }

  /**
   * Reads a plain scalar in block context, with the lines that continue it.
   * @param parentIndent The column of the collection it is in; a continuation is indented past it.
   * @returns Returns the scalar as written, folded and trimmed.
   */
  private plainBlockScalar(parentIndent: number): string {
    let text: string = this.plainLine();
    for (;;) {
      // Look past blank lines for one indented past the parent, which continues the scalar.
      let probe: number = this.pos;
      let breaks: number = 0;
      while (probe < this.text.length && this.text[probe] === '\n') {
        breaks += 1;
        probe += 1;
        while (this.text[probe] === ' ' || this.text[probe] === '\t') {
          probe += 1;
        }
      }
      if (breaks === 0 || probe >= this.text.length) {
        return text;
      }
      const lineStart: number = this.text.lastIndexOf('\n', probe - 1) + 1;
      const indent: number = probe - lineStart;
      const char: string | undefined = this.text[probe];
      if (indent <= parentIndent || char === '#') {
        return text;
      }
      if (
        indent === 0 &&
        (this.text.startsWith('---', probe) || this.text.startsWith('...', probe))
      ) {
        return text;
      }
      this.pos = probe;
      const line: string = this.plainLine();
      text = `${text}${breaks === 1 ? ' ' : '\n'.repeat(breaks - 1)}${line}`;
    }
  }

  /**
   * Reads the rest of a plain scalar's line, stopping at a comment or a `: `.
   * @returns Returns the text, trimmed.
   */
  private plainLine(): string {
    const start: number = this.pos;
    for (;;) {
      const char: string | undefined = this.peek();
      if (char === undefined || char === '\n') {
        break;
      }
      if (char === '#' && isBreakOrSpace(this.text[this.pos - 1])) {
        break;
      }
      if (char === ':' && isBreakOrSpace(this.peek(1))) {
        throw this.error('a plain value can’t hold “: ”');
      }
      this.pos += 1;
    }
    const text: string = this.text.slice(start, this.pos).trim();
    this.skipSpaces();
    return text;
  }

  /**
   * Reads a block scalar (`|` or `>`) and its header.
   * @param parentIndent The column of the collection it is in.
   * @returns Returns the text.
   */
  private blockScalar(parentIndent: number): string {
    const folded: boolean = this.peek() === '>';
    this.pos += 1;
    let chomping: 'clip' | 'strip' | 'keep' = 'clip';
    let explicit: number = 0;
    for (let index: number = 0; index < 2; index += 1) {
      const char: string | undefined = this.peek();
      if (char === '-' || char === '+') {
        chomping = char === '-' ? 'strip' : 'keep';
        this.pos += 1;
      } else if (char !== undefined && /[1-9]/.test(char)) {
        explicit = Number.parseInt(char, 10);
        this.pos += 1;
      }
    }
    this.skipSpaces();
    if (this.peek() === '#') {
      const end: number = this.text.indexOf('\n', this.pos);
      this.pos = end < 0 ? this.text.length : end;
    }
    if (this.peek() !== undefined && this.peek() !== '\n') {
      throw this.error('unexpected content after a block scalar’s header');
    }
    let indent: number = explicit > 0 ? Math.max(parentIndent, 0) + explicit : -1;
    let result: string = '';
    let emptyLines: number = 0;
    let didRead: boolean = false;
    let atMoreIndented: boolean = false;
    while (this.peek() === '\n') {
      const lineStart: number = this.pos + 1;
      const end: number = this.text.indexOf('\n', lineStart);
      const lineEnd: number = end < 0 ? this.text.length : end;
      const line: string = this.text.slice(lineStart, lineEnd);
      if (line.trim() === '') {
        emptyLines += 1;
        this.pos = lineEnd;
        continue;
      }
      const lead: number = line.length - line.trimStart().length;
      if (indent < 0) {
        if (lead <= parentIndent) {
          break;
        }
        indent = lead;
      }
      if (lead < indent) {
        break;
      }
      const content: string = line.slice(indent);
      if (folded) {
        if (content.startsWith(' ') || content.startsWith('\t')) {
          atMoreIndented = true;
          result += '\n'.repeat(didRead ? 1 + emptyLines : emptyLines);
        } else if (atMoreIndented) {
          atMoreIndented = false;
          result += '\n'.repeat(emptyLines + 1);
        } else if (emptyLines === 0) {
          result += didRead ? ' ' : '';
        } else {
          result += '\n'.repeat(emptyLines);
        }
      } else {
        result += '\n'.repeat(didRead ? 1 + emptyLines : emptyLines);
      }
      result += content;
      didRead = true;
      emptyLines = 0;
      this.pos = lineEnd;
    }
    if (chomping === 'keep') {
      result += '\n'.repeat(didRead ? 1 + emptyLines : emptyLines);
    } else if (chomping === 'clip' && didRead) {
      result += '\n';
    }
    // Leave the read position at the start of the line that ended the scalar.
    if (this.peek() === '\n') {
      this.pos += 1;
    }
    return result;
  }

  /**
   * Folds the line break a quoted scalar spans, from the read position at the break: one break is
   * a space, and each blank line after it a line feed.
   * @returns Returns what the break stands for.
   */
  private foldQuotedBreak(): string {
    let breaks: number = 0;
    while (this.peek() === '\n') {
      breaks += 1;
      this.pos += 1;
      this.skipSpaces();
    }
    if (this.atDocumentMarker('---') || this.atDocumentMarker('...')) {
      throw this.error('a quoted value isn’t closed');
    }
    return breaks === 1 ? ' ' : '\n'.repeat(breaks - 1);
  }

  /**
   * Takes the source text from an offset to the read position, less the spaces and tabs it ends
   * with, which a quoted scalar's line break folds away. It looks back from the end of the run
   * only, so a long line costs its own length once rather than again at every break.
   * @param start Where the run began.
   * @returns Returns the run, trimmed at its end.
   */
  private runBeforeBreak(start: number): string {
    let end: number = this.pos;
    while (end > start && (this.text[end - 1] === ' ' || this.text[end - 1] === '\t')) {
      end -= 1;
    }
    return this.text.slice(start, end);
  }

  /**
   * Reads a single-quoted scalar. The text is gathered as runs of the source between the places
   * something is changed — a doubled quote, a line break — so reading it is linear in its length.
   * @returns Returns its text.
   */
  private singleQuoted(): string {
    this.pos += 1;
    const parts: string[] = [];
    let start: number = this.pos;
    for (;;) {
      const char: string | undefined = this.peek();
      if (char === undefined) {
        throw this.error('a quoted value isn\u2019t closed');
      }
      if (char === "'") {
        parts.push(this.text.slice(start, this.pos));
        if (this.peek(1) === "'") {
          parts.push("'");
          this.pos += 2;
          start = this.pos;
          continue;
        }
        this.pos += 1;
        return parts.join('');
      }
      if (char === '\n') {
        parts.push(this.runBeforeBreak(start), this.foldQuotedBreak());
        start = this.pos;
        continue;
      }
      this.pos += 1;
    }
  }

  /**
   * Reads a double-quoted scalar, undoing its escapes. Gathered in runs, as
   * {@link singleQuoted} is, so it is linear in its length.
   * @returns Returns its text.
   */
  private doubleQuoted(): string {
    this.pos += 1;
    const parts: string[] = [];
    let start: number = this.pos;
    for (;;) {
      const char: string | undefined = this.peek();
      if (char === undefined) {
        throw this.error('a quoted value isn\u2019t closed');
      }
      if (char === '"') {
        parts.push(this.text.slice(start, this.pos));
        this.pos += 1;
        return parts.join('');
      }
      if (char === '\n') {
        parts.push(this.runBeforeBreak(start), this.foldQuotedBreak());
        start = this.pos;
        continue;
      }
      if (char !== '\\') {
        this.pos += 1;
        continue;
      }
      parts.push(this.text.slice(start, this.pos));
      parts.push(this.escape());
      start = this.pos;
    }
  }

  /**
   * Reads one escape of a double-quoted scalar, from its backslash.
   * @returns Returns what it stands for; nothing for an escaped line break, which joins the lines.
   */
  private escape(): string {
    const escape: string | undefined = this.peek(1);
    this.pos += 2;
    if (escape === '\n') {
      // An escaped line break joins the lines, and the next line's indentation goes.
      this.skipSpaces();
      return '';
    }
    if (escape === 'x' || escape === 'u' || escape === 'U') {
      const length: number = escape === 'x' ? 2 : escape === 'u' ? 4 : 8;
      const hex: string = this.text.slice(this.pos, this.pos + length);
      if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) {
        throw this.error('a bad escape');
      }
      const code: number = Number.parseInt(hex, 16);
      if (code > 0x10ffff) {
        throw this.error('a bad escape');
      }
      this.pos += length;
      return String.fromCodePoint(code);
    }
    const replaced: string | undefined = escape === undefined ? undefined : ESCAPES[escape];
    if (replaced === undefined) {
      throw this.error('a bad escape');
    }
    return replaced;
  }

  /**
   * Skips spaces, line ends and comments inside a flow collection.
   */
  private skipFlowSpace(): void {
    for (;;) {
      const char: string | undefined = this.peek();
      if (char === ' ' || char === '\t' || char === '\n') {
        this.pos += 1;
        continue;
      }
      if (char === '#' && isBreakOrSpace(this.text[this.pos - 1])) {
        const end: number = this.text.indexOf('\n', this.pos);
        this.pos = end < 0 ? this.text.length : end;
        continue;
      }
      return;
    }
  }

  /**
   * Reads a flow sequence or mapping.
   * @returns Returns its value.
   */
  private flowCollection(): unknown {
    this.enter();
    const open: string | undefined = this.peek();
    const close: string = open === '[' ? ']' : '}';
    this.pos += 1;
    const items: unknown[] = [];
    const map: YamlMap = Object.create(null) as YamlMap;
    for (;;) {
      this.skipFlowSpace();
      if (this.peek() === undefined) {
        throw this.error('a flow collection isn’t closed');
      }
      if (this.peek() === close) {
        this.pos += 1;
        break;
      }
      const first: unknown = this.flowNode();
      this.skipFlowSpace();
      let value: unknown = undefined;
      if (this.peek() === ':') {
        this.pos += 1;
        this.skipFlowSpace();
        value = this.peek() === ',' || this.peek() === close ? null : this.flowNode();
        this.skipFlowSpace();
      }
      if (open === '[') {
        if (value === undefined) {
          items.push(first);
        } else {
          const pair: YamlMap = Object.create(null) as YamlMap;
          pair[keyText(first)] = value;
          this.recordSize(pair, [value]);
          items.push(pair);
        }
      } else {
        this.setKey(map, keyText(first), value ?? null);
      }
      if (this.peek() === ',') {
        this.pos += 1;
        continue;
      }
      if (this.peek() === undefined) {
        throw this.error('a flow collection isn’t closed');
      }
      if (this.peek() !== close) {
        throw this.error('expected a comma in a flow collection');
      }
    }
    this.recordSize(open === '[' ? items : map, open === '[' ? items : Object.values(map));
    this.depth -= 1;
    return open === '[' ? items : map;
  }

  /**
   * Reads a node inside a flow collection.
   * @returns Returns its value.
   */
  private flowNode(): unknown {
    const properties: NodeProperties = this.properties();
    this.skipFlowSpace();
    const char: string | undefined = this.peek();
    if (char === '*') {
      return this.apply(properties, this.alias(), undefined);
    }
    if (char === '[' || char === '{') {
      return this.apply(properties, this.flowCollection(), undefined);
    }
    if (char === '"' || char === "'") {
      return this.apply(
        properties,
        char === '"' ? this.doubleQuoted() : this.singleQuoted(),
        undefined,
      );
    }
    const start: number = this.pos;
    for (;;) {
      const next: string | undefined = this.peek();
      if (next === undefined || isFlowIndicator(next)) {
        break;
      }
      if (next === ':' && (isBreakOrSpace(this.peek(1)) || isFlowIndicator(this.peek(1)))) {
        break;
      }
      if (next === '#' && isBreakOrSpace(this.text[this.pos - 1])) {
        break;
      }
      this.pos += 1;
    }
    // Folded line by line, each trimmed: a pattern over the whole run would go back over a long
    // run of spaces at every one of them.
    const raw: string = this.text
      .slice(start, this.pos)
      .split('\n')
      .map((line: string): string => line.trim())
      .filter((line: string): boolean => line !== '')
      .join(' ');
    return this.apply(properties, properties.tag === '!!str' ? raw : resolvePlain(raw), raw);
  }
}

/**
 * A YAML document as read: its value, and the keys a mapping in it wrote more than once.
 */
export interface YamlDocument {
  /**
   * Gets the document's value: mappings without a prototype, lists, and core-schema scalars.
   */
  readonly value: unknown;

  /**
   * Gets the keys written more than once in one mapping, where the later one was kept.
   */
  readonly duplicateKeys: readonly string[];
}

/**
 * Determines whether a text indents a line with a tab, which YAML does not allow. Line by line,
 * so a long line is looked at once.
 * @param text The text, its line ends `\n`.
 * @returns Returns true when a line that holds something starts with a tab.
 */
function indentsWithTabs(text: string): boolean {
  for (const line of text.split('\n')) {
    if (line.startsWith('\t')) {
      const content: string = line.trimStart();
      if (content !== '' && !content.startsWith('#')) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Reads the first document of a YAML text, with the keys it wrote twice.
 * @param text The text.
 * @returns Returns the document.
 * @throws {@link ImportError} With `invalid` when the text is not YAML this reader reads, or
 * `too-complex` when it nests too deeply, uses too many aliases or would make too many values.
 */
export function readYamlDocument(text: string): YamlDocument {
  const normalised: string = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (indentsWithTabs(normalised)) {
    throw new ImportError('invalid', 'tabs are used for indentation');
  }
  const reader: YamlReader = new YamlReader(normalised);
  const value: unknown = reader.document();
  return { value, duplicateKeys: reader.duplicateKeys };
}

/**
 * Reads the first document of a YAML text.
 * @param text The text.
 * @returns Returns its value: mappings without a prototype, lists, and core-schema scalars.
 * @throws {@link ImportError} As {@link readYamlDocument} does.
 */
export function readYaml(text: string): unknown {
  return readYamlDocument(text).value;
}
