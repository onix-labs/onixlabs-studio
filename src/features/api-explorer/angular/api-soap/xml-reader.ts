/**
 * A small, strict XML reader for WSDL and XML Schema files (#1673), which come from anyone: a server's
 * address or a file someone sent. It is written to be safe with hostile input rather than complete:
 *
 * - a `<!DOCTYPE>` is refused outright, so there are no entities to expand (no "billion laughs") and
 *   no external entity or DTD to fetch;
 * - only XML's five named entities and character references are read;
 * - the text, the nesting and the number of elements are all limited;
 * - it scans character by character with `indexOf`, and uses no regular expression that could
 *   backtrack.
 *
 * Nothing is ever fetched: a schema's `import` or `include` is reported, not followed.
 */

/**
 * The longest text read, in UTF-16 code units: about 8 MB of ASCII.
 */
export const MAX_XML_LENGTH: number = 8 * 1024 * 1024;

/**
 * The deepest elements nest.
 */
export const MAX_XML_DEPTH: number = 128;

/**
 * The most elements read.
 */
export const MAX_XML_ELEMENTS: number = 250_000;

/**
 * The most attributes one element may carry.
 */
const MAX_ATTRIBUTES: number = 512;

/**
 * Says why a text couldn't be read as XML, in words fit to show the user.
 */
export class XmlError extends Error {
  /**
   * Initializes a new instance of the {@link XmlError} class.
   * @param message Why.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'XmlError';
  }
}

/**
 * The namespaces in scope at an element: those it declares, then its parent's. Each element shares
 * its parent's scope unless it declares one of its own, and a scope holds only its own declarations,
 * so a document that declares a namespace on every element costs no more than its attributes do.
 */
export class NamespaceScope {
  /**
   * Initializes a new instance of the {@link NamespaceScope} class.
   * @param own The namespaces declared here, by prefix.
   * @param parent The scope around it, or null at the top.
   */
  public constructor(
    private readonly own: ReadonlyMap<string, string>,
    private readonly parent: NamespaceScope | null,
  ) {}

  /**
   * Finds the namespace a prefix stands for here.
   * @param prefix The prefix, or an empty string for the default namespace.
   * @returns Returns the namespace, or undefined when the prefix isn't declared.
   */
  public get(prefix: string): string | undefined {
    // As deep as the elements nest at most (MAX_XML_DEPTH).
    return this.own.get(prefix) ?? this.parent?.get(prefix);
  }
}

/**
 * The scope every document starts in: only `xml:` is bound.
 */
const ROOT_SCOPE: NamespaceScope = new NamespaceScope(
  new Map<string, string>([['xml', 'http://www.w3.org/XML/1998/namespace']]),
  null,
);

/**
 * One element as read: its names, its attributes, the namespaces in scope, its children and its text.
 */
export interface XmlElement {
  /**
   * Gets the name as written, prefix and all.
   */
  readonly name: string;

  /**
   * Gets the local name, without its prefix.
   */
  readonly local: string;

  /**
   * Gets the namespace the name is in, or an empty string for none.
   */
  readonly namespace: string;

  /**
   * Gets the attributes as written, by name, prefix and all; namespace declarations included.
   */
  readonly attributes: ReadonlyMap<string, string>;

  /**
   * Gets the namespaces in scope, by prefix; the default namespace under the empty prefix.
   */
  readonly namespaces: NamespaceScope;

  /**
   * Gets the child elements, in order.
   */
  readonly children: readonly XmlElement[];

  /**
   * Gets the element's own text, its children's left out, entities read.
   */
  readonly text: string;
}

/**
 * One piece of an XML text, as the scanner finds it.
 */
export type XmlToken =
  | {
      readonly kind: 'open';
      readonly name: string;
      readonly attributes: readonly (readonly [string, string])[];
      readonly empty: boolean;
      readonly raw: string;
    }
  | { readonly kind: 'close'; readonly name: string; readonly raw: string }
  | { readonly kind: 'text'; readonly text: string; readonly raw: string }
  | { readonly kind: 'other'; readonly raw: string };

/**
 * Determines whether a character is XML white space.
 * @param character The character.
 * @returns Returns true when it is.
 */
function isSpace(character: string): boolean {
  return character === ' ' || character === '\t' || character === '\n' || character === '\r';
}

/**
 * Reads XML's named entities and character references in a text.
 * @param text The text as written.
 * @returns Returns the text it stands for.
 * @throws {@link XmlError} When it names an entity XML doesn't define.
 */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) {
    return text;
  }
  let decoded: string = '';
  let at: number = 0;
  while (at < text.length) {
    const amp: number = text.indexOf('&', at);
    if (amp < 0) {
      decoded += text.slice(at);
      break;
    }
    decoded += text.slice(at, amp);
    const semi: number = text.indexOf(';', amp);
    if (semi < 0 || semi - amp > 12) {
      throw new XmlError('An & in the text starts no entity');
    }
    const name: string = text.slice(amp + 1, semi);
    decoded += entity(name);
    at = semi + 1;
  }
  return decoded;
}

/**
 * Reads one entity.
 * @param name What is between the `&` and the `;`.
 * @returns Returns the character it stands for.
 * @throws {@link XmlError} When it isn't one XML defines.
 */
function entity(name: string): string {
  switch (name) {
    case 'lt':
      return '<';
    case 'gt':
      return '>';
    case 'amp':
      return '&';
    case 'quot':
      return '"';
    case 'apos':
      return "'";
  }
  if (name.startsWith('#')) {
    const hex: boolean = name[1] === 'x' || name[1] === 'X';
    const digits: string = name.slice(hex ? 2 : 1);
    const code: number = digits === '' ? Number.NaN : Number.parseInt(digits, hex ? 16 : 10);
    const valid: boolean = hex ? /^[0-9A-Fa-f]+$/.test(digits) : /^[0-9]+$/.test(digits);
    if (valid && code > 0 && code <= 0x10ffff) {
      return String.fromCodePoint(code);
    }
  }
  throw new XmlError(`The entity &${name}; isn't one XML defines, and no others are read`);
}

/**
 * Reads an open tag's name and attributes.
 * @param inner What is between `<` and `>` (or `/>`).
 * @returns Returns the name and the attributes, their values' entities read.
 * @throws {@link XmlError} When it isn't a tag.
 */
function readTag(inner: string): {
  readonly name: string;
  readonly attributes: readonly (readonly [string, string])[];
} {
  let at: number = 0;
  while (at < inner.length && !isSpace(inner[at])) {
    at += 1;
  }
  const name: string = inner.slice(0, at);
  if (name === '') {
    throw new XmlError('A tag has no name');
  }
  const attributes: [string, string][] = [];
  for (;;) {
    while (at < inner.length && isSpace(inner[at])) {
      at += 1;
    }
    if (at >= inner.length) {
      break;
    }
    const equals: number = inner.indexOf('=', at);
    if (equals < 0) {
      throw new XmlError(`The tag <${name}> has an attribute without a value`);
    }
    const attribute: string = inner.slice(at, equals).trim();
    let open: number = equals + 1;
    while (open < inner.length && isSpace(inner[open])) {
      open += 1;
    }
    const quote: string = inner[open];
    if (quote !== '"' && quote !== "'") {
      throw new XmlError(`The attribute ${attribute} of <${name}> isn't quoted`);
    }
    const close: number = inner.indexOf(quote, open + 1);
    if (close < 0 || attribute === '') {
      throw new XmlError(`The tag <${name}> isn't closed properly`);
    }
    if (attributes.some(([known]: readonly [string, string]): boolean => known === attribute)) {
      throw new XmlError(`The tag <${name}> gives ${attribute} twice`);
    }
    attributes.push([attribute, decodeEntities(inner.slice(open + 1, close))]);
    if (attributes.length > MAX_ATTRIBUTES) {
      throw new XmlError(`The tag <${name}> has too many attributes`);
    }
    at = close + 1;
  }
  return { name, attributes };
}

/**
 * Cuts an XML text into its tags, text and the rest (comments, processing instructions, CDATA). A
 * `<!DOCTYPE>` is refused.
 * @param text The text.
 * @returns Returns a generator of the pieces, in order, so a reader can stop early.
 * @throws {@link XmlError} When the text is too long, has a DOCTYPE, or a piece isn't closed.
 */
export function* scanXml(text: string): Generator<XmlToken, void, undefined> {
  if (text.length > MAX_XML_LENGTH) {
    throw new XmlError('The XML is too big to read');
  }
  let at: number = text.startsWith('﻿') ? 1 : 0;
  const through: (end: string, from: number, what: string) => number = (
    end: string,
    from: number,
    what: string,
  ): number => {
    const found: number = text.indexOf(end, from);
    if (found < 0) {
      throw new XmlError(`${what} isn't closed`);
    }
    return found + end.length;
  };
  while (at < text.length) {
    const lt: number = text.indexOf('<', at);
    if (lt !== at) {
      const end: number = lt < 0 ? text.length : lt;
      const raw: string = text.slice(at, end);
      yield { kind: 'text', text: decodeEntities(raw), raw };
      at = end;
      continue;
    }
    if (text.startsWith('<!--', at)) {
      const end: number = through('-->', at + 4, 'A comment');
      yield { kind: 'other', raw: text.slice(at, end) };
      at = end;
    } else if (text.startsWith('<![CDATA[', at)) {
      const end: number = through(']]>', at + 9, 'A CDATA section');
      const raw: string = text.slice(at, end);
      yield { kind: 'text', text: raw.slice(9, -3), raw };
      at = end;
    } else if (text.startsWith('<!', at)) {
      // A DOCTYPE (or anything else of the DTD's) could declare entities: none are read.
      throw new XmlError(
        "XML with a DOCTYPE isn't read: its entities could reach other files or grow without bound.",
      );
    } else if (text.startsWith('<?', at)) {
      const end: number = through('?>', at + 2, 'A processing instruction');
      yield { kind: 'other', raw: text.slice(at, end) };
      at = end;
    } else if (text.startsWith('</', at)) {
      const end: number = through('>', at + 2, 'A closing tag');
      const raw: string = text.slice(at, end);
      yield { kind: 'close', name: raw.slice(2, -1).trim(), raw };
      at = end;
    } else {
      const end: number = tagEnd(text, at);
      const raw: string = text.slice(at, end);
      const empty: boolean = raw.endsWith('/>');
      const tag: ReturnType<typeof readTag> = readTag(raw.slice(1, empty ? -2 : -1));
      yield { kind: 'open', ...tag, empty, raw };
      at = end;
    }
  }
}

/**
 * Cuts an XML text into all its pieces at once.
 * @param text The text.
 * @returns Returns the pieces, in order.
 * @throws {@link XmlError} As {@link scanXml} does.
 */
export function xmlTokens(text: string): readonly XmlToken[] {
  return [...scanXml(text)];
}

/**
 * Finds where an open tag ends: its `>`, skipping any inside a quoted attribute value.
 * @param text The text.
 * @param from Where the tag's `<` is.
 * @returns Returns the index just past its `>`.
 * @throws {@link XmlError} When it isn't closed.
 */
function tagEnd(text: string, from: number): number {
  let quote: string | null = null;
  for (let at: number = from + 1; at < text.length; at += 1) {
    const character: string = text[at];
    if (quote !== null) {
      if (character === quote) {
        quote = null;
      }
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return at + 1;
    } else if (character === '<') {
      break;
    }
  }
  throw new XmlError("A tag isn't closed");
}

/**
 * An element being read, whose children and text are still coming.
 */
interface OpenElement {
  /**
   * Gets the element's names, attributes and namespaces.
   */
  readonly head: Omit<XmlElement, 'children' | 'text'>;

  /**
   * Holds its children so far.
   */
  readonly children: XmlElement[];

  /**
   * Holds its text so far.
   */
  text: string;
}

/**
 * Splits a qualified name into its prefix and local name.
 * @param name The name.
 * @returns Returns the prefix (empty for none) and the local name.
 */
export function splitName(name: string): { readonly prefix: string; readonly local: string } {
  const colon: number = name.indexOf(':');
  return colon < 0
    ? { prefix: '', local: name }
    : { prefix: name.slice(0, colon), local: name.slice(colon + 1) };
}

/**
 * Reads an XML text into its document element, every element's namespace worked out.
 * @param text The text.
 * @returns Returns the document element.
 * @throws {@link XmlError} When it isn't well-formed XML within the limits, or has a DOCTYPE.
 */
export function readXml(text: string): XmlElement {
  const stack: OpenElement[] = [];
  let root: XmlElement | null = null;
  let count: number = 0;
  const finish: (open: OpenElement) => void = (open: OpenElement): void => {
    const element: XmlElement = { ...open.head, children: open.children, text: open.text };
    const parent: OpenElement | undefined = stack.at(-1);
    if (parent === undefined) {
      root = element;
    } else {
      parent.children.push(element);
    }
  };
  for (const token of scanXml(text)) {
    switch (token.kind) {
      case 'open': {
        if (root !== null) {
          throw new XmlError('The XML has more than one document element');
        }
        count += 1;
        if (count > MAX_XML_ELEMENTS) {
          throw new XmlError('The XML has too many elements to read');
        }
        if (stack.length >= MAX_XML_DEPTH) {
          throw new XmlError('The XML nests too deeply to read');
        }
        const open: OpenElement = {
          head: headOf(token, stack.at(-1)?.head.namespaces),
          children: [],
          text: '',
        };
        if (token.empty) {
          finish(open);
        } else {
          stack.push(open);
        }
        break;
      }
      case 'close': {
        const open: OpenElement | undefined = stack.pop();
        if (open === undefined) {
          throw new XmlError(`</${token.name}> closes nothing`);
        }
        if (open.head.name !== token.name) {
          throw new XmlError(`</${token.name}> closes <${open.head.name}>`);
        }
        finish(open);
        break;
      }
      case 'text': {
        const open: OpenElement | undefined = stack.at(-1);
        if (open !== undefined) {
          open.text += token.text;
        } else if (token.text.trim() !== '') {
          throw new XmlError('There is text outside the document element');
        }
        break;
      }
      case 'other':
        break;
    }
  }
  if (stack.length > 0) {
    throw new XmlError(`<${stack[stack.length - 1].head.name}> isn't closed`);
  }
  if (root === null) {
    throw new XmlError('There is no XML here');
  }
  return root;
}

/**
 * Works out an element's names and the namespaces in scope from its open tag.
 * @param token The open tag.
 * @param inherited The namespaces in scope at its parent.
 * @returns Returns the element's head.
 * @throws {@link XmlError} When its name uses a prefix that isn't declared.
 */
function headOf(
  token: Extract<XmlToken, { kind: 'open' }>,
  inherited: NamespaceScope | undefined,
): Omit<XmlElement, 'children' | 'text'> {
  let namespaces: NamespaceScope = inherited ?? ROOT_SCOPE;
  const declared: [string, string][] = token.attributes
    .filter(
      ([name]: readonly [string, string]): boolean => name === 'xmlns' || name.startsWith('xmlns:'),
    )
    .map(([name, value]: readonly [string, string]): [string, string] => [
      name === 'xmlns' ? '' : name.slice(6),
      value,
    ]);
  if (declared.length > 0) {
    namespaces = new NamespaceScope(new Map<string, string>(declared), namespaces);
  }
  const { prefix, local } = splitName(token.name);
  const namespace: string | undefined = namespaces.get(prefix);
  if (prefix !== '' && namespace === undefined) {
    throw new XmlError(`The prefix ${prefix}: of <${token.name}> isn't declared`);
  }
  return {
    name: token.name,
    local,
    namespace: namespace ?? '',
    attributes: new Map<string, string>(token.attributes),
    namespaces,
  };
}

/**
 * Reads a qualified name written in an attribute's value — `tns:Order`, say — against the namespaces
 * in scope where it is written.
 * @param element The element the value is on.
 * @param value The value.
 * @returns Returns the name's namespace and local name; the namespace is empty when an unprefixed
 * name has no default namespace, and undefined when the prefix isn't declared.
 */
export function resolveQName(
  element: XmlElement,
  value: string,
): { readonly namespace: string | undefined; readonly local: string } {
  const { prefix, local } = splitName(value.trim());
  return { namespace: element.namespaces.get(prefix) ?? (prefix === '' ? '' : undefined), local };
}

/**
 * Lists an element's children in a namespace, optionally of one local name.
 * @param element The element.
 * @param namespace The namespace.
 * @param local The local name, or undefined for any.
 * @returns Returns the children.
 */
export function childrenOf(
  element: XmlElement,
  namespace: string,
  local?: string,
): readonly XmlElement[] {
  return element.children.filter(
    (child: XmlElement): boolean =>
      child.namespace === namespace && (local === undefined || child.local === local),
  );
}

/**
 * The indent each level of re-indented XML gets.
 */
const INDENT: string = '  ';

/**
 * Lays XML out one element to a line, indented by its depth, for reading a response. Text, comments
 * and CDATA are kept as written; white space between tags is replaced. Returns null for text that
 * isn't XML this reader reads, which is then shown as it came.
 * @param text The XML.
 * @returns Returns the XML laid out, or null.
 */
export function indentXml(text: string): string | null {
  // Read with the reader's own limits, stopping at the first piece past them: laying out text nested
  // thousands deep would write each line's indent again and again.
  const tokens: XmlToken[] = [];
  let open: number = 0;
  let nesting: number = 0;
  try {
    for (const token of scanXml(text)) {
      if (token.kind === 'open') {
        open += 1;
        nesting += token.empty ? 0 : 1;
        if (open > MAX_XML_ELEMENTS || nesting > MAX_XML_DEPTH) {
          return null;
        }
      } else if (token.kind === 'close') {
        nesting -= 1;
      }
      tokens.push(token);
    }
  } catch {
    return null;
  }
  const lines: string[] = [];
  let depth: number = 0;
  for (let index: number = 0; index < tokens.length; index += 1) {
    const token: XmlToken = tokens[index];
    if (token.kind === 'text') {
      if (token.raw.trim() !== '') {
        lines.push(INDENT.repeat(depth) + token.raw.trim());
      }
      continue;
    }
    if (token.kind === 'close') {
      depth = Math.max(0, depth - 1);
      lines.push(INDENT.repeat(depth) + token.raw);
      continue;
    }
    if (token.kind === 'open' && !token.empty) {
      // An element holding only text stays on one line.
      const next: XmlToken | undefined = tokens[index + 1];
      const after: XmlToken | undefined = tokens[index + 2];
      if (next?.kind === 'text' && after?.kind === 'close') {
        lines.push(INDENT.repeat(depth) + token.raw + next.raw + after.raw);
        index += 2;
        continue;
      }
      if (next?.kind === 'close') {
        lines.push(INDENT.repeat(depth) + token.raw + next.raw);
        index += 1;
        continue;
      }
      lines.push(INDENT.repeat(depth) + token.raw);
      depth += 1;
      continue;
    }
    lines.push(INDENT.repeat(depth) + token.raw);
  }
  return lines.join('\n');
}
