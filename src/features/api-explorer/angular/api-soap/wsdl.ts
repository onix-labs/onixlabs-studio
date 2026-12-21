import type { ApiSoapVersion } from '@shared/api/api-client-types';
import { childrenOf, readXml, resolveQName, XmlElement, XmlError } from './xml-reader';

/**
 * The namespace of WSDL 1.1.
 */
const WSDL: string = 'http://schemas.xmlsoap.org/wsdl/';

/**
 * The namespace of WSDL 2.0, which is recognised only to say it isn't read.
 */
const WSDL_2: string = 'http://www.w3.org/ns/wsdl';

/**
 * The namespace of WSDL's SOAP 1.1 binding.
 */
const SOAP_11_BINDING: string = 'http://schemas.xmlsoap.org/wsdl/soap/';

/**
 * The namespace of WSDL's SOAP 1.2 binding.
 */
const SOAP_12_BINDING: string = 'http://schemas.xmlsoap.org/wsdl/soap12/';

/**
 * The namespace of XML Schema.
 */
const XSD: string = 'http://www.w3.org/2001/XMLSchema';

/**
 * The namespace of each SOAP version's envelope.
 */
export const ENVELOPE_NAMESPACES: Readonly<Record<ApiSoapVersion, string>> = {
  '1.1': 'http://schemas.xmlsoap.org/soap/envelope/',
  '1.2': 'http://www.w3.org/2003/05/soap-envelope',
};

/**
 * How deep a template goes into nested elements.
 */
const MAX_TEMPLATE_DEPTH: number = 12;

/**
 * The most elements one template writes, so a schema whose types each hold many of the next can't
 * make a template that grows without bound.
 */
const MAX_TEMPLATE_ELEMENTS: number = 2000;

/**
 * The most elements all of one WSDL's templates write together: a WSDL of many ports and operations
 * sharing one large type would otherwise multiply the per-template limit by each.
 */
export const MAX_WSDL_TEMPLATE_ELEMENTS: number = 20_000;

/**
 * The most operations read from one WSDL, every port's together.
 */
export const MAX_WSDL_OPERATIONS: number = 500;

/**
 * The note on a WSDL with more operations than are read.
 */
const TOO_MANY_OPERATIONS_NOTE: string = $localize`:Note on a WSDL with more operations than Studio lists; the placeholder is how many are listed:Only the first ${MAX_WSDL_OPERATIONS}:count: operations are listed.`;

/**
 * The note on a WSDL whose envelopes together are bigger than are written.
 */
const TOO_LARGE_NOTE: string = $localize`:Note on a WSDL whose envelope templates were cut because together they are too large:Some envelopes are too large to write in full, and stop where the limit was reached.`;

/**
 * The note on a WSDL that imports another WSDL file.
 */
const IMPORTED_WSDL_NOTE: string = $localize`:Note on a WSDL that imports another WSDL file:The WSDL imports another WSDL file, which is not read.`;

/**
 * The note on a WSDL whose types come partly from schema files it names.
 */
const OTHER_SCHEMA_NOTE: string = $localize`:Note on a WSDL whose types come from schema files it names but which are not fetched; the question mark is written as is:Some types come from schema files the WSDL names, which are not fetched: their values are left as ?.`;

/**
 * The value written where a template's value goes.
 */
const PLACEHOLDER: string = '?';

/**
 * One operation of a WSDL, ready to send: where, how, and an envelope to fill in.
 */
export interface WsdlOperation {
  /**
   * Gets the service's name.
   */
  readonly service: string;

  /**
   * Gets the port's name.
   */
  readonly port: string;

  /**
   * Gets the operation's name.
   */
  readonly name: string;

  /**
   * Gets the SOAP version its binding speaks.
   */
  readonly version: ApiSoapVersion;

  /**
   * Gets its action, or an empty string for none.
   */
  readonly action: string;

  /**
   * Gets the address the port is at, or an empty string when the WSDL gives none.
   */
  readonly address: string;

  /**
   * Gets an envelope for it, every value a `?` to fill in.
   */
  readonly envelope: string;
}

/**
 * What a WSDL offers: its operations, and notes on what couldn't be read.
 */
export interface WsdlDescription {
  /**
   * Gets the WSDL's name, or its first service's, or an empty string.
   */
  readonly name: string;

  /**
   * Gets the operations of every SOAP port, by service and port.
   */
  readonly operations: readonly WsdlOperation[];

  /**
   * Gets what couldn't be read — a schema in another file, say — each said once.
   */
  readonly notes: readonly string[];
}

/**
 * A name in a namespace, as `{namespace}local`.
 */
type QName = string;

/**
 * Writes a namespace and a local name as one key.
 * @param namespace The namespace.
 * @param local The local name.
 * @returns Returns the key.
 */
function qname(namespace: string, local: string): QName {
  return `{${namespace}}${local}`;
}

/**
 * Reads the qualified name in an attribute of an element.
 * @param element The element.
 * @param attribute The attribute.
 * @returns Returns the key, or undefined when the attribute is absent or its prefix undeclared.
 */
function qnameAttribute(element: XmlElement, attribute: string): QName | undefined {
  const value: string | undefined = element.attributes.get(attribute);
  if (value === undefined) {
    return undefined;
  }
  const { namespace, local } = resolveQName(element, value);
  return namespace === undefined ? undefined : qname(namespace, local);
}

/**
 * One part of a WSDL message: an element, or a value of a type.
 */
interface MessagePart {
  /**
   * Gets the part's name.
   */
  readonly name: string;

  /**
   * Gets the element it is, for a document-style part.
   */
  readonly element?: QName;

  /**
   * Gets its type, for an RPC-style part.
   */
  readonly type?: QName;
}

/**
 * A schema component — an element, a type or a group — and the schema it is declared in.
 */
interface SchemaEntry {
  /**
   * Gets the declaration.
   */
  readonly node: XmlElement;

  /**
   * Gets the schema's target namespace.
   */
  readonly namespace: string;

  /**
   * Gets whether its schema qualifies local elements.
   */
  readonly qualified: boolean;
}

/**
 * The schema components of a WSDL's types, by kind and name.
 */
interface Schemas {
  /**
   * Gets the global elements.
   */
  readonly elements: ReadonlyMap<QName, SchemaEntry>;

  /**
   * Gets the named types, complex and simple.
   */
  readonly types: ReadonlyMap<QName, SchemaEntry>;

  /**
   * Gets the named groups.
   */
  readonly groups: ReadonlyMap<QName, SchemaEntry>;
}

/**
 * Reads a WSDL 1.1 document into its SOAP operations, each with an envelope to fill in: every SOAP
 * 1.1 and 1.2 port of every service, document and RPC style. The schema in its `types` is read for
 * the envelopes; a schema it imports from another file is not fetched, and its types are left as `?`.
 * @param text The WSDL.
 * @returns Returns what it offers.
 * @throws {@link XmlError} When it isn't XML that may be read, or isn't a WSDL 1.1 document.
 */
export function readWsdl(text: string): WsdlDescription {
  const root: XmlElement = readXml(text);
  if (root.namespace === WSDL_2) {
    throw new XmlError(
      $localize`:Shown when a WSDL 2.0 file is read:This is a WSDL 2.0 description, and only WSDL 1.1 is read.`,
    );
  }
  if (root.namespace !== WSDL || root.local !== 'definitions') {
    throw new XmlError(
      $localize`:Shown when a file read as a WSDL is not one:This isn't a WSDL: it doesn't start with wsdl:definitions.`,
    );
  }
  const target: string = root.attributes.get('targetNamespace') ?? '';
  const notes: Set<string> = new Set<string>();
  const schemas: Schemas = readSchemas(root, notes);
  const messages: Map<QName, readonly MessagePart[]> = new Map<QName, readonly MessagePart[]>();
  for (const message of childrenOf(root, WSDL, 'message')) {
    messages.set(
      qname(target, message.attributes.get('name') ?? ''),
      childrenOf(message, WSDL, 'part').map((part: XmlElement): MessagePart => ({
        name: part.attributes.get('name') ?? '',
        ...optional('element', qnameAttribute(part, 'element')),
        ...optional('type', qnameAttribute(part, 'type')),
      })),
    );
  }
  // Each port type's operations by name, so finding one is a lookup, not a search per operation.
  const portTypes: Map<QName, ReadonlyMap<string, XmlElement>> = new Map<
    QName,
    ReadonlyMap<string, XmlElement>
  >(
    childrenOf(root, WSDL, 'portType').map(
      (portType: XmlElement): [QName, ReadonlyMap<string, XmlElement>] => [
        qname(target, portType.attributes.get('name') ?? ''),
        new Map<string, XmlElement>(
          [...childrenOf(portType, WSDL, 'operation')]
            .reverse()
            .map((operation: XmlElement): [string, XmlElement] => [
              operation.attributes.get('name') ?? '',
              operation,
            ]),
        ),
      ],
    ),
  );
  const shared: TemplateBudget = { left: MAX_WSDL_TEMPLATE_ELEMENTS };
  const bindings: Map<QName, XmlElement> = new Map<QName, XmlElement>(
    childrenOf(root, WSDL, 'binding').map((binding: XmlElement): [QName, XmlElement] => [
      qname(target, binding.attributes.get('name') ?? ''),
      binding,
    ]),
  );
  if (childrenOf(root, WSDL, 'import').length > 0) {
    notes.add(IMPORTED_WSDL_NOTE);
  }
  const operations: WsdlOperation[] = [];
  const services: readonly XmlElement[] = childrenOf(root, WSDL, 'service');
  for (const service of services) {
    for (const port of childrenOf(service, WSDL, 'port')) {
      const bindingName: QName | undefined = qnameAttribute(port, 'binding');
      const binding: XmlElement | undefined =
        bindingName === undefined ? undefined : bindings.get(bindingName);
      if (binding === undefined) {
        continue;
      }
      const version: ApiSoapVersion | null = soapVersionOf(binding);
      if (version === null) {
        // An HTTP or other binding: not SOAP.
        continue;
      }
      const bindingNamespace: string = version === '1.1' ? SOAP_11_BINDING : SOAP_12_BINDING;
      const address: string =
        childrenOf(port, bindingNamespace, 'address')[0]?.attributes.get('location') ?? '';
      const typeName: QName | undefined = qnameAttribute(binding, 'type');
      const portType: ReadonlyMap<string, XmlElement> | undefined =
        typeName === undefined ? undefined : portTypes.get(typeName);
      const defaultStyle: string =
        childrenOf(binding, bindingNamespace, 'binding')[0]?.attributes.get('style') ?? 'document';
      for (const operation of childrenOf(binding, WSDL, 'operation')) {
        if (operations.length >= MAX_WSDL_OPERATIONS) {
          notes.add(TOO_MANY_OPERATIONS_NOTE);
          break;
        }
        const name: string = operation.attributes.get('name') ?? '';
        const soapOperation: XmlElement | undefined = childrenOf(
          operation,
          bindingNamespace,
          'operation',
        )[0];
        const style: string = soapOperation?.attributes.get('style') ?? defaultStyle;
        const body: XmlElement | undefined = childrenOf(
          childrenOf(operation, WSDL, 'input')[0] ?? operation,
          bindingNamespace,
          'body',
        )[0];
        const abstract: XmlElement | undefined = portType?.get(name);
        const inputMessage: QName | undefined =
          abstract === undefined
            ? undefined
            : qnameAttribute(childrenOf(abstract, WSDL, 'input')[0] ?? abstract, 'message');
        const parts: readonly MessagePart[] = selectedParts(
          inputMessage === undefined ? [] : (messages.get(inputMessage) ?? []),
          body?.attributes.get('parts'),
        );
        operations.push({
          service: service.attributes.get('name') ?? '',
          port: port.attributes.get('name') ?? '',
          name,
          version,
          action: soapOperation?.attributes.get('soapAction') ?? '',
          address,
          envelope: envelopeFor(version, {
            schemas,
            notes,
            shared,
            parts,
            rpc:
              style === 'rpc'
                ? { name, namespace: body?.attributes.get('namespace') ?? target }
                : null,
          }),
        });
      }
    }
  }
  return {
    name: root.attributes.get('name') ?? services[0]?.attributes.get('name') ?? '',
    operations,
    notes: [...notes],
  };
}

/**
 * Builds an object holding one optional value, or nothing.
 * @param key The key.
 * @param value The value.
 * @returns Returns the object.
 */
function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

/**
 * Works out which SOAP version a binding speaks, by the namespace of its own `binding` element.
 * @param binding The WSDL binding.
 * @returns Returns the version, or null when it isn't a SOAP binding.
 */
function soapVersionOf(binding: XmlElement): ApiSoapVersion | null {
  if (childrenOf(binding, SOAP_11_BINDING, 'binding').length > 0) {
    return '1.1';
  }
  return childrenOf(binding, SOAP_12_BINDING, 'binding').length > 0 ? '1.2' : null;
}

/**
 * Keeps the parts of a message a SOAP body names, or all of them when it names none.
 * @param parts The message's parts.
 * @param named The body's `parts` attribute.
 * @returns Returns the parts in the body.
 */
function selectedParts(
  parts: readonly MessagePart[],
  named: string | undefined,
): readonly MessagePart[] {
  if (named === undefined) {
    return parts;
  }
  const names: readonly string[] = named.split(' ').filter((name: string): boolean => name !== '');
  return parts.filter((part: MessagePart): boolean => names.includes(part.name));
}

/**
 * Collects the schema components of a WSDL's `types`, noting a schema it imports or includes from
 * another file, which isn't fetched.
 * @param root The WSDL's document element.
 * @param notes Where to note what couldn't be read.
 * @returns Returns the components.
 */
function readSchemas(root: XmlElement, notes: Set<string>): Schemas {
  const elements: Map<QName, SchemaEntry> = new Map<QName, SchemaEntry>();
  const types: Map<QName, SchemaEntry> = new Map<QName, SchemaEntry>();
  const groups: Map<QName, SchemaEntry> = new Map<QName, SchemaEntry>();
  for (const holder of childrenOf(root, WSDL, 'types')) {
    for (const schema of childrenOf(holder, XSD, 'schema')) {
      const namespace: string = schema.attributes.get('targetNamespace') ?? '';
      const qualified: boolean = schema.attributes.get('elementFormDefault') === 'qualified';
      for (const child of schema.children) {
        if (child.namespace !== XSD) {
          continue;
        }
        const name: string = child.attributes.get('name') ?? '';
        const entry: SchemaEntry = { node: child, namespace, qualified };
        switch (child.local) {
          case 'element':
            elements.set(qname(namespace, name), entry);
            break;
          case 'complexType':
          case 'simpleType':
            types.set(qname(namespace, name), entry);
            break;
          case 'group':
            groups.set(qname(namespace, name), entry);
            break;
          case 'import':
          case 'include':
            if (child.attributes.has('schemaLocation')) {
              notes.add(OTHER_SCHEMA_NOTE);
            }
            break;
        }
      }
    }
  }
  return { elements, types, groups };
}

/**
 * Writes XML text safely in an attribute value or element.
 * @param text The text.
 * @returns Returns it escaped.
 */
function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Makes a name from a WSDL safe to write as an element's or attribute's name: anything but letters,
 * digits, `_`, `-` and `.` becomes `_`, since the file is anyone's.
 * @param name The name.
 * @returns Returns the safe name.
 */
function safeName(name: string): string {
  const cleaned: string = [...name]
    .map((character: string): string => (/[\p{L}\p{N}_.-]/u.test(character) ? character : '_'))
    .join('');
  return cleaned === '' || /^[\p{N}.-]/u.test(cleaned) ? `_${cleaned}` : cleaned;
}

/**
 * What an envelope is written from.
 */
interface EnvelopeSource {
  /**
   * Gets the schema components.
   */
  readonly schemas: Schemas;

  /**
   * Gets where to note what couldn't be read.
   */
  readonly notes: Set<string>;

  /**
   * Gets what is left of the WSDL's whole budget of elements, shared by all its envelopes.
   */
  readonly shared?: TemplateBudget;

  /**
   * Gets the body's parts.
   */
  readonly parts: readonly MessagePart[];

  /**
   * Gets the operation's wrapper, for RPC style, or null for document style.
   */
  readonly rpc: { readonly name: string; readonly namespace: string } | null;
}

/**
 * Writes an envelope for an operation, its body filled with the input's elements, every value `?`
 * and every optional or repeated element marked, as a template to fill in.
 * @param version The SOAP version.
 * @param source The schema, the parts and the style.
 * @returns Returns the envelope.
 */
export function envelopeFor(version: ApiSoapVersion, source: EnvelopeSource): string {
  const writer: TemplateWriter = new TemplateWriter(
    source.schemas,
    source.notes,
    source.shared ?? { left: MAX_WSDL_TEMPLATE_ELEMENTS },
  );
  const body: string[] = [];
  if (source.rpc === null) {
    for (const part of source.parts) {
      writer.part(part, 2, body);
    }
  } else {
    const prefix: string = writer.prefixFor(source.rpc.namespace);
    const wrapper: string = `${prefix}:${safeName(source.rpc.name)}`;
    body.push(`${'   '.repeat(2)}<${wrapper}>`);
    for (const part of source.parts) {
      writer.part(part, 3, body);
    }
    body.push(`${'   '.repeat(2)}</${wrapper}>`);
  }
  const declarations: string = writer
    .declarations()
    .map(
      ([namespace, prefix]: readonly [string, string]): string =>
        ` xmlns:${prefix}="${escapeXml(namespace)}"`,
    )
    .join('');
  return [
    `<soapenv:Envelope xmlns:soapenv="${ENVELOPE_NAMESPACES[version]}"${declarations}>`,
    '   <soapenv:Header/>',
    '   <soapenv:Body>',
    ...body,
    '   </soapenv:Body>',
    '</soapenv:Envelope>',
  ].join('\n');
}

/**
 * How many more elements may be written, shared by every envelope of one WSDL.
 */
interface TemplateBudget {
  /**
   * Holds how many are left.
   */
  left: number;
}

/**
 * Writes the elements of an envelope's body from a schema, giving each namespace a prefix declared
 * on the envelope.
 */
class TemplateWriter {
  /**
   * Holds the prefix of each namespace used, in the order they were first used.
   */
  private readonly prefixes: Map<string, string> = new Map<string, string>();

  /**
   * Holds how many more elements may be written.
   */
  private budget: number = MAX_TEMPLATE_ELEMENTS;

  /**
   * Initializes a new instance of the {@link TemplateWriter} class.
   * @param schemas The schema components.
   * @param notes Where to note what couldn't be read.
   */
  public constructor(
    private readonly schemas: Schemas,
    private readonly notes: Set<string>,
    private readonly shared: TemplateBudget,
  ) {}

  /**
   * Determines whether another element may be written, by this template's limit and the WSDL's.
   * @returns Returns true when it may.
   */
  private canWrite(): boolean {
    if (this.shared.left <= 0) {
      this.notes.add(TOO_LARGE_NOTE);
      return false;
    }
    return this.budget > 0;
  }

  /**
   * Gets the prefix of a namespace, giving it one when it has none yet.
   * @param namespace The namespace.
   * @returns Returns the prefix.
   */
  public prefixFor(namespace: string): string {
    let prefix: string | undefined = this.prefixes.get(namespace);
    if (prefix === undefined) {
      prefix = `ns${this.prefixes.size + 1}`;
      this.prefixes.set(namespace, prefix);
    }
    return prefix;
  }

  /**
   * Gets the namespaces used and their prefixes, for declaring on the envelope.
   * @returns Returns the pairs.
   */
  public declarations(): readonly (readonly [string, string])[] {
    return [...this.prefixes];
  }

  /**
   * Writes a message part: its element, or an element of its name holding a value of its type.
   * @param part The part.
   * @param depth The indent.
   * @param lines Where the lines go.
   */
  public part(part: MessagePart, depth: number, lines: string[]): void {
    if (part.element !== undefined) {
      const entry: SchemaEntry | undefined = this.schemas.elements.get(part.element);
      if (entry === undefined) {
        this.unknown(part.element);
        lines.push(
          `${indent(depth)}<${this.qualifiedName(part.element)}>${PLACEHOLDER}</${this.qualifiedName(part.element)}>`,
        );
        return;
      }
      this.element(entry.node, entry, depth, lines, new Set<XmlElement>(), true);
      return;
    }
    this.named(safeName(part.name), part.type, null, depth, lines, new Set<XmlElement>());
  }

  /**
   * Writes a name in a namespace with its prefix.
   * @param key The name, as `{namespace}local`.
   * @returns Returns `prefix:local`.
   */
  private qualifiedName(key: QName): string {
    const close: number = key.indexOf('}');
    const namespace: string = key.slice(1, close);
    const local: string = safeName(key.slice(close + 1));
    return namespace === '' ? local : `${this.prefixFor(namespace)}:${local}`;
  }

  /**
   * Notes a component that isn't in the WSDL's own schema.
   * @param key Its name.
   */
  private unknown(key: QName): void {
    if (!key.startsWith(`{${XSD}}`)) {
      this.notes.add(OTHER_SCHEMA_NOTE);
    }
  }

  /**
   * Writes an element declaration: a reference followed, its occurrence marked, and its content.
   * @param node The `xs:element`.
   * @param schema The schema it is in.
   * @param depth The indent.
   * @param lines Where the lines go.
   * @param open The declarations being written above it, so a recursive one stops.
   * @param global Whether it is a global element, which is always qualified.
   * @param marked Whether its occurrence is marked; not for a declaration a reference reached.
   */
  private element(
    node: XmlElement,
    schema: SchemaEntry,
    depth: number,
    lines: string[],
    open: ReadonlySet<XmlElement>,
    global: boolean,
    marked: boolean = true,
  ): void {
    if (!this.canWrite()) {
      return;
    }
    this.budget -= 1;
    this.shared.left -= 1;
    const reference: QName | undefined = qnameAttribute(node, 'ref');
    const min: string = node.attributes.get('minOccurs') ?? '1';
    const max: string = node.attributes.get('maxOccurs') ?? '1';
    // A referenced declaration's occurrence is the reference's, so it isn't marked again.
    if (marked && (max === 'unbounded' || Number(max) > 1)) {
      lines.push(`${indent(depth)}<!--${min === '0' ? 'Zero' : min} or more repetitions:-->`);
    } else if (marked && min === '0') {
      lines.push(`${indent(depth)}<!--Optional:-->`);
    }
    if (reference !== undefined) {
      const target: SchemaEntry | undefined = this.schemas.elements.get(reference);
      if (target === undefined) {
        this.unknown(reference);
        lines.push(
          `${indent(depth)}<${this.qualifiedName(reference)}>${PLACEHOLDER}</${this.qualifiedName(reference)}>`,
        );
        return;
      }
      // Its occurrence is the reference's, already marked. It counts again toward the limits, so a
      // reference that leads back to itself stops.
      this.element(target.node, target, depth, lines, open, true, false);
      return;
    }
    const local: string = safeName(node.attributes.get('name') ?? '');
    const form: string | undefined = node.attributes.get('form');
    const qualified: boolean =
      global || (form === undefined ? schema.qualified : form === 'qualified');
    const name: string =
      qualified && schema.namespace !== '' ? `${this.prefixFor(schema.namespace)}:${local}` : local;
    if (open.has(node) || open.size >= MAX_TEMPLATE_DEPTH) {
      lines.push(`${indent(depth)}<${name}/>`);
      return;
    }
    const inside: ReadonlySet<XmlElement> = new Set<XmlElement>([...open, node]);
    const inline: XmlElement | undefined =
      childrenOf(node, XSD, 'complexType')[0] ?? childrenOf(node, XSD, 'simpleType')[0];
    this.named(
      name,
      qnameAttribute(node, 'type'),
      inline === undefined ? null : { node: inline, schema },
      depth,
      lines,
      inside,
    );
  }

  /**
   * Writes an element of a name holding a value of a type, named or inline.
   * @param name The element's name, prefix and all.
   * @param type The named type, or undefined.
   * @param inline The inline type and its schema, or null.
   * @param depth The indent.
   * @param lines Where the lines go.
   * @param open The declarations being written above it.
   */
  private named(
    name: string,
    type: QName | undefined,
    inline: { readonly node: XmlElement; readonly schema: SchemaEntry } | null,
    depth: number,
    lines: string[],
    open: ReadonlySet<XmlElement>,
  ): void {
    const entry: SchemaEntry | undefined =
      inline === null
        ? type === undefined
          ? undefined
          : this.schemas.types.get(type)
        : { ...inline.schema, node: inline.node };
    if (type !== undefined && entry === undefined) {
      this.unknown(type);
    }
    if (entry === undefined || entry.node.local === 'simpleType') {
      lines.push(`${indent(depth)}<${name}>${PLACEHOLDER}</${name}>`);
      return;
    }
    const attributes: string[] = [];
    const content: string[] = [];
    const simple: boolean = this.complex(entry, depth + 1, content, attributes, open);
    const opening: string = `<${name}${attributes.join('')}`;
    if (simple) {
      lines.push(`${indent(depth)}${opening}>${PLACEHOLDER}</${name}>`);
    } else if (content.length === 0) {
      lines.push(`${indent(depth)}${opening}/>`);
    } else {
      lines.push(`${indent(depth)}${opening}>`, ...content, `${indent(depth)}</${name}>`);
    }
  }

  /**
   * Writes a complex type's content and attributes: its own, and a base type's it extends.
   * @param entry The `xs:complexType` and its schema.
   * @param depth The indent of its children.
   * @param lines Where its children's lines go.
   * @param attributes Where its attributes go.
   * @param open The declarations being written above it.
   * @returns Returns true when its content is simple: text, written as `?`.
   */
  private complex(
    entry: SchemaEntry,
    depth: number,
    lines: string[],
    attributes: string[],
    open: ReadonlySet<XmlElement>,
  ): boolean {
    let simple: boolean = false;
    for (const child of entry.node.children) {
      if (child.namespace !== XSD) {
        continue;
      }
      switch (child.local) {
        case 'simpleContent':
          simple = true;
          this.attributesOf(
            child.children.flatMap((holder: XmlElement): readonly XmlElement[] => holder.children),
            attributes,
          );
          break;
        case 'complexContent':
          for (const derivation of child.children) {
            if (derivation.namespace !== XSD) {
              continue;
            }
            const base: QName | undefined = qnameAttribute(derivation, 'base');
            const baseEntry: SchemaEntry | undefined =
              base === undefined ? undefined : this.schemas.types.get(base);
            if (
              derivation.local === 'extension' &&
              baseEntry !== undefined &&
              !open.has(baseEntry.node)
            ) {
              this.complex(
                baseEntry,
                depth,
                lines,
                attributes,
                new Set<XmlElement>([...open, baseEntry.node]),
              );
            }
            this.particles({ ...entry, node: derivation }, depth, lines, open);
            this.attributesOf(derivation.children, attributes);
          }
          break;
        default:
          break;
      }
    }
    this.particles(entry, depth, lines, open);
    this.attributesOf(entry.node.children, attributes);
    return simple;
  }

  /**
   * Writes the particles directly inside a type or derivation: sequences, alls, choices, groups and
   * wildcards.
   * @param entry The holder and its schema.
   * @param depth The indent.
   * @param lines Where the lines go.
   * @param open The declarations being written above it.
   */
  private particles(
    entry: SchemaEntry,
    depth: number,
    lines: string[],
    open: ReadonlySet<XmlElement>,
  ): void {
    for (const child of entry.node.children) {
      if (child.namespace !== XSD || !this.canWrite()) {
        continue;
      }
      switch (child.local) {
        case 'sequence':
        case 'all':
          this.items({ ...entry, node: child }, depth, lines, open);
          break;
        case 'choice':
          lines.push(`${indent(depth)}<!--You have a CHOICE of the next items at this level-->`);
          this.items({ ...entry, node: child }, depth, lines, open);
          break;
        case 'group':
          this.group(child, depth, lines, open);
          break;
        default:
          break;
      }
    }
  }

  /**
   * Writes the items of a sequence, all or choice.
   * @param entry The compositor and its schema.
   * @param depth The indent.
   * @param lines Where the lines go.
   * @param open The declarations being written above it.
   */
  private items(
    entry: SchemaEntry,
    depth: number,
    lines: string[],
    open: ReadonlySet<XmlElement>,
  ): void {
    for (const item of entry.node.children) {
      if (item.namespace !== XSD || !this.canWrite()) {
        continue;
      }
      switch (item.local) {
        case 'element':
          this.element(item, entry, depth, lines, open, false);
          break;
        case 'sequence':
        case 'all':
        case 'choice':
          this.particles(
            { ...entry, node: { ...entry.node, children: [item] } },
            depth,
            lines,
            open,
          );
          break;
        case 'group':
          this.group(item, depth, lines, open);
          break;
        case 'any':
          lines.push(`${indent(depth)}<!--You may enter ANY elements at this point-->`);
          break;
        default:
          break;
      }
    }
  }

  /**
   * Writes a group reference's particles.
   * @param reference The `xs:group ref`.
   * @param depth The indent.
   * @param lines Where the lines go.
   * @param open The declarations being written above it.
   */
  private group(
    reference: XmlElement,
    depth: number,
    lines: string[],
    open: ReadonlySet<XmlElement>,
  ): void {
    const name: QName | undefined = qnameAttribute(reference, 'ref');
    const group: SchemaEntry | undefined =
      name === undefined ? undefined : this.schemas.groups.get(name);
    if (group === undefined) {
      if (name !== undefined) {
        this.unknown(name);
      }
      return;
    }
    if (!open.has(group.node)) {
      this.particles(group, depth, lines, new Set<XmlElement>([...open, group.node]));
    }
  }

  /**
   * Writes the attributes declared among some declarations, each `?`.
   * @param declarations The declarations.
   * @param attributes Where they go, each with its leading space.
   */
  private attributesOf(declarations: readonly XmlElement[], attributes: string[]): void {
    for (const declaration of declarations) {
      if (declaration.namespace === XSD && declaration.local === 'attribute') {
        const name: string | undefined = declaration.attributes.get('name');
        if (name !== undefined && declaration.attributes.get('use') !== 'prohibited') {
          attributes.push(` ${safeName(name)}="${PLACEHOLDER}"`);
        }
      }
    }
  }
}

/**
 * Gets the indent of a depth.
 * @param depth The depth.
 * @returns Returns the spaces.
 */
function indent(depth: number): string {
  return '   '.repeat(depth);
}
