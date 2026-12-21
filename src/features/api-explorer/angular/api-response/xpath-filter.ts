/**
 * Filtering an XML response body by XPath (#1672), with the browser's own XPath engine: the body is
 * parsed as XML (never loaded as a page, so nothing in it runs or fetches anything), and the
 * expression evaluated against it.
 */

/**
 * The most nodes a filter shows.
 */
const MAX_XPATH_NODES: number = 10_000;

/**
 * Raised when the body isn't XML or the expression isn't XPath; its message is fit to show.
 */
export class XPathFilterError extends Error {
  /**
   * Initializes a new instance of the {@link XPathFilterError} class.
   * @param message What is wrong.
   */
  public constructor(message: string) {
    super(message);
    this.name = 'XPathFilterError';
  }
}

/**
 * Writes a node as the filter shows it: an element or a document as XML, anything else as its text.
 * @param node The node.
 * @returns Returns the text.
 */
function nodeText(node: Node): string {
  return node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.DOCUMENT_NODE
    ? new XMLSerializer().serializeToString(node)
    : (node.nodeValue ?? node.textContent ?? '');
}

/**
 * Evaluates an XPath expression against an XML body. A prefix the expression uses is looked up on the
 * document's root, so `//atom:entry` works where the document declares `atom`.
 * @param xml The body.
 * @param expression The expression.
 * @returns Returns the matching nodes, one per line, or the expression's value when it is a number,
 * a string or a true/false.
 * @throws {XPathFilterError} When the body isn't XML or the expression isn't XPath.
 */
export function queryXPath(xml: string, expression: string): string {
  const document: Document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagName('parsererror').length > 0) {
    throw new XPathFilterError("The body isn't XML that can be filtered.");
  }
  const root: Element | null = document.documentElement;
  const resolver: XPathNSResolver = (prefix: string | null): string | null =>
    root?.lookupNamespaceURI(prefix) ?? null;
  let result: XPathResult;
  try {
    result = document.evaluate(expression, document, resolver, XPathResult.ANY_TYPE, null);
  } catch (error: unknown) {
    throw new XPathFilterError(error instanceof Error ? error.message : String(error));
  }
  switch (result.resultType) {
    case XPathResult.NUMBER_TYPE:
      return String(result.numberValue);
    case XPathResult.STRING_TYPE:
      return result.stringValue;
    case XPathResult.BOOLEAN_TYPE:
      return String(result.booleanValue);
    default: {
      const lines: string[] = [];
      for (
        let node: Node | null = result.iterateNext();
        node !== null && lines.length < MAX_XPATH_NODES;
        node = result.iterateNext()
      ) {
        lines.push(nodeText(node));
      }
      return lines.join('\n');
    }
  }
}
