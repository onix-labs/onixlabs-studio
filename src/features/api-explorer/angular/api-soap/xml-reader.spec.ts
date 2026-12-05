import { describe, expect, it } from 'vitest';
import {
  childrenOf,
  decodeEntities,
  indentXml,
  MAX_XML_DEPTH,
  MAX_XML_ELEMENTS,
  MAX_XML_LENGTH,
  readXml,
  resolveQName,
  XmlElement,
  XmlError,
} from './xml-reader';

describe('xml-reader', () => {
  it('readXml_readsElementsAttributesTextAndNamespaces', () => {
    const root: XmlElement = readXml(
      '<?xml version="1.0"?>\n<!-- hi --><a:root xmlns:a="urn:a" xmlns="urn:d" id=\'1\'><child name="x &amp; y">one<![CDATA[<two>]]>&#x21;&#33;</child><a:other/></a:root>',
    );
    expect(root.local).toBe('root');
    expect(root.namespace).toBe('urn:a');
    expect(root.attributes.get('id')).toBe('1');
    expect(root.children.map((child: XmlElement): string => child.namespace)).toEqual([
      'urn:d',
      'urn:a',
    ]);
    expect(root.children[0].attributes.get('name')).toBe('x & y');
    expect(root.children[0].text).toBe('one<two>!!');
    expect(childrenOf(root, 'urn:a', 'other')).toHaveLength(1);
    expect(resolveQName(root.children[0], 'a:Thing')).toEqual({
      namespace: 'urn:a',
      local: 'Thing',
    });
    expect(resolveQName(root.children[0], 'Thing')).toEqual({ namespace: 'urn:d', local: 'Thing' });
    expect(resolveQName(root, 'nope:Thing').namespace).toBeUndefined();
  });

  it('readXml_refusesADoctype_soNoEntityIsEverExpandedOrFetched', () => {
    const laughs: string =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><lolz>&lol2;</lolz>';
    expect(() => readXml(laughs)).toThrow(XmlError);
    expect(() =>
      readXml('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><foo>&xxe;</foo>'),
    ).toThrow(/DOCTYPE/);
  });

  it('readXml_readsOnlyXmlsOwnEntities', () => {
    expect(() => readXml('<a>&nbsp;</a>')).toThrow(/isn't one XML defines/);
    expect(() => readXml('<a>&#0;</a>')).toThrow(XmlError);
    expect(() => readXml('<a>& </a>')).toThrow(XmlError);
    expect(decodeEntities('&lt;&gt;&quot;&apos;&amp;')).toBe('<>"\'&');
  });

  it('readXml_refusesWhatIsntWellFormed', () => {
    for (const text of [
      '<a><b></a>',
      '<a>',
      '</a>',
      '<a></a><b></b>',
      'text<a/>',
      '<a x="1" x="2"/>',
      '<a x=1/>',
      '<p:a/>',
      '<a',
      '<!-- open',
      '',
    ]) {
      expect(() => readXml(text), text).toThrow(XmlError);
    }
  });

  it('readXml_refusesNestingTooDeep_andTextTooLong', () => {
    const deep: string = '<a>'.repeat(MAX_XML_DEPTH + 1) + '</a>'.repeat(MAX_XML_DEPTH + 1);
    expect(() => readXml(deep)).toThrow(/too deeply/);
    expect(() => readXml(`<a>${' '.repeat(MAX_XML_LENGTH)}</a>`)).toThrow(/too big/);
  });

  it('readXml_staysFast_onAdversarialInput', () => {
    const started: number = performance.now();
    for (const text of [
      `<a ${'x="1" '.repeat(400)}`,
      `<a>${'&amp;'.repeat(100_000)}</a>`,
      `<a b="${'"'.repeat(1)}${"'".repeat(50_000)}`,
      '<'.repeat(100_000),
      `<a>${'<b>'.repeat(100)}`,
    ]) {
      try {
        readXml(text);
      } catch {
        // Refused, as it should be; only the time matters here.
      }
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('indentXml_laysOutOneElementToALine_andKeepsTextAndComments', () => {
    expect(
      indentXml(
        '<?xml version="1.0"?><e:Envelope xmlns:e="urn:e"><e:Body><r a="1">hi &amp; bye</r><!--c--><empty></empty><x/></e:Body></e:Envelope>',
      ),
    ).toBe(
      [
        '<?xml version="1.0"?>',
        '<e:Envelope xmlns:e="urn:e">',
        '  <e:Body>',
        '    <r a="1">hi &amp; bye</r>',
        '    <!--c-->',
        '    <empty></empty>',
        '    <x/>',
        '  </e:Body>',
        '</e:Envelope>',
      ].join('\n'),
    );
    expect(indentXml('<!DOCTYPE x><x/>')).toBeNull();
    expect(indentXml('not <xml')).toBeNull();
  });
  it('readXml_staysFast_whenEveryElementDeclaresNamespaces', () => {
    const declarations: string = Array.from(
      { length: 40 },
      (_unused: unknown, index: number): string => `xmlns:p${index}="urn:${index}"`,
    ).join(' ');
    const child: string = `<p3:c ${declarations}/>`;
    const text: string = `<root>${child.repeat(Math.floor(4_000_000 / child.length))}</root>`;
    const started: number = performance.now();
    const root: XmlElement = readXml(text);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(root.children[0].namespace).toBe('urn:3');
    expect(resolveQName(root.children[0], 'p39:x').namespace).toBe('urn:39');
  });

  it('readXml_inheritsANamespaceFromFarAbove', () => {
    const text: string = `<a xmlns:t="urn:t">${'<b>'.repeat(100)}<t:leaf/>${'</b>'.repeat(100)}</a>`;
    let element: XmlElement = readXml(text);
    while (element.children.length > 0) {
      element = element.children[0];
    }
    expect(element.namespace).toBe('urn:t');
  });

  it('indentXml_showsAsItCame_pastTheReadersLimits', () => {
    const deep: string = '<a>'.repeat(MAX_XML_DEPTH + 5) + '</a>'.repeat(MAX_XML_DEPTH + 5);
    expect(indentXml(deep)).toBeNull();
    const started: number = performance.now();
    expect(indentXml('<a>'.repeat(2_000_000))).toBeNull();
    expect(indentXml(`<r>${'<x/>'.repeat(MAX_XML_ELEMENTS + 1)}</r>`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
