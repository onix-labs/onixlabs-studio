import { describe, expect, it } from 'vitest';
import { addSoapHeaders, emptyEnvelope } from './soap-request';
import {
  MAX_WSDL_OPERATIONS,
  MAX_WSDL_TEMPLATE_ELEMENTS,
  readWsdl,
  WsdlDescription,
  WsdlOperation,
} from './wsdl';
import { ORDERS_WSDL } from './wsdl.testing';
import { readXml, XmlError } from './xml-reader';

describe('readWsdl', () => {
  const described: WsdlDescription = readWsdl(ORDERS_WSDL);

  /**
   * Finds an operation by its name and version.
   * @param name The operation's name.
   * @param version The SOAP version.
   * @returns Returns the operation.
   */
  function operation(name: string, version: string): WsdlOperation {
    const found: WsdlOperation | undefined = described.operations.find(
      (candidate: WsdlOperation): boolean =>
        candidate.name === name && candidate.version === version,
    );
    if (found === undefined) {
      throw new Error(`No ${name} for ${version}`);
    }
    return found;
  }

  it('readsEverySoapOperation_ofEveryPort_leavingOtherBindingsOut', () => {
    expect(described.name).toBe('Orders');
    expect(
      described.operations.map(
        (item: WsdlOperation): string => `${item.port}/${item.name}/${item.version}`,
      ),
    ).toEqual(['Soap11Port/GetOrder/1.1', 'Soap11Port/Ping/1.1', 'Soap12Port/GetOrder/1.2']);
    expect(operation('GetOrder', '1.1')).toMatchObject({
      service: 'OrderService',
      action: 'urn:orders/GetOrder',
      address: 'http://localhost/orders',
    });
    expect(operation('GetOrder', '1.2')).toMatchObject({
      action: 'urn:orders/GetOrder12',
      address: 'http://localhost/orders12',
    });
  });

  it('writesADocumentEnvelope_fromTheSchema', () => {
    expect(operation('GetOrder', '1.1').envelope).toBe(
      [
        '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ns1="urn:orders">',
        '   <soapenv:Header/>',
        '   <soapenv:Body>',
        '      <ns1:GetOrder version="?">',
        '         <ns1:id>?</ns1:id>',
        '         <!--1 or more repetitions:-->',
        '         <ns1:lines>?</ns1:lines>',
        '         <!--Optional:-->',
        '         <ns1:coupon>?</ns1:coupon>',
        '         <!--You have a CHOICE of the next items at this level-->',
        '         <ns1:email>?</ns1:email>',
        '         <ns1:phone>?</ns1:phone>',
        '         <ns1:Note>?</ns1:Note>',
        '         <ns1:tree>',
        '            <ns1:label>?</ns1:label>',
        '            <!--Optional:-->',
        '            <ns1:child>',
        '               <ns1:label>?</ns1:label>',
        '               <!--Optional:-->',
        '               <ns1:child/>',
        '            </ns1:child>',
        '         </ns1:tree>',
        '         <ns1:elsewhere>?</ns1:elsewhere>',
        '         <!--You may enter ANY elements at this point-->',
        '      </ns1:GetOrder>',
        '   </soapenv:Body>',
        '</soapenv:Envelope>',
      ].join('\n'),
    );
    expect(operation('GetOrder', '1.2').envelope).toContain(
      'xmlns:soapenv="http://www.w3.org/2003/05/soap-envelope"',
    );
    expect(described.notes).toEqual([
      'Some types come from schema files the WSDL names, which are not fetched: their values are left as ?.',
    ]);
  });

  it('writesAnRpcEnvelope_wrappedInTheOperation', () => {
    expect(operation('Ping', '1.1').envelope).toBe(
      [
        '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ns1="urn:orders:rpc" xmlns:ns2="urn:orders">',
        '   <soapenv:Header/>',
        '   <soapenv:Body>',
        '      <ns1:Ping>',
        '         <count>?</count>',
        '         <node>',
        '            <ns2:label>?</ns2:label>',
        '            <!--Optional:-->',
        '            <ns2:child>',
        '               <ns2:label>?</ns2:label>',
        '               <!--Optional:-->',
        '               <ns2:child/>',
        '            </ns2:child>',
        '         </node>',
        '      </ns1:Ping>',
        '   </soapenv:Body>',
        '</soapenv:Envelope>',
      ].join('\n'),
    );
  });

  it('refusesWhatIsntAWsdl11', () => {
    expect(() => readWsdl('<definitions xmlns="urn:x"/>')).toThrow(XmlError);
    expect(() => readWsdl('<description xmlns="http://www.w3.org/ns/wsdl"/>')).toThrow(/WSDL 2\.0/);
    expect(() =>
      readWsdl('<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><d>&x;</d>'),
    ).toThrow(/DOCTYPE/);
  });

  it('boundsATemplate_whoseTypesEachHoldManyOfTheNext', () => {
    const levels: string = Array.from(
      { length: 12 },
      (_unused: unknown, level: number): string =>
        `<xs:complexType name="L${level}"><xs:sequence>${Array.from(
          { length: 10 },
          (_none: unknown, item: number): string =>
            `<xs:element name="e${item}" type="${level === 11 ? 'xs:string' : `tns:L${level + 1}`}"/>`,
        ).join('')}</xs:sequence></xs:complexType>`,
    ).join('');
    const wide: string = ORDERS_WSDL.replace(
      '<xs:element name="Note" type="xs:string"/>',
      `${levels}<xs:element name="Note" type="tns:L0"/>`,
    );
    const started: number = performance.now();
    const envelope: string = readWsdl(wide).operations[0].envelope;
    expect(performance.now() - started).toBeLessThan(2000);
    expect(envelope.split('\n').length).toBeLessThan(5000);
  });

  it('boundsEveryTemplateOfAWsdlTogether_andTheOperationsItLists', () => {
    // One fat type, many operations on it, and many ports each binding them all.
    const fat: string = `<xs:element name="Fat"><xs:complexType><xs:sequence>${Array.from(
      { length: 1500 },
      (_unused: unknown, index: number): string =>
        `<xs:element name="f${index}" type="xs:string"/>`,
    ).join('')}</xs:sequence></xs:complexType></xs:element>`;
    const operations: string = Array.from(
      { length: 200 },
      (_unused: unknown, index: number): string =>
        `<wsdl:operation name="Op${index}"><wsdl:input message="tns:FatIn"/></wsdl:operation>`,
    ).join('');
    const bound: string = Array.from(
      { length: 200 },
      (_unused: unknown, index: number): string =>
        `<wsdl:operation name="Op${index}"><soap:operation soapAction="a${index}"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>`,
    ).join('');
    const ports: string = Array.from(
      { length: 50 },
      (_unused: unknown, index: number): string =>
        `<wsdl:port name="P${index}" binding="tns:B"><soap:address location="http://h/${index}"/></wsdl:port>`,
    ).join('');
    const text: string = `<wsdl:definitions targetNamespace="urn:f" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:tns="urn:f">
      <wsdl:types><xs:schema targetNamespace="urn:f">${fat}</xs:schema></wsdl:types>
      <wsdl:message name="FatIn"><wsdl:part name="p" element="tns:Fat"/></wsdl:message>
      <wsdl:portType name="T">${operations}</wsdl:portType>
      <wsdl:binding name="B" type="tns:T"><soap:binding style="document"/>${bound}</wsdl:binding>
      <wsdl:service name="S">${ports}</wsdl:service>
    </wsdl:definitions>`;
    const started: number = performance.now();
    const described: WsdlDescription = readWsdl(text);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(described.operations).toHaveLength(MAX_WSDL_OPERATIONS);
    const lines: number = described.operations.reduce(
      (total: number, operation: WsdlOperation): number =>
        total + operation.envelope.split('\n').length,
      0,
    );
    expect(lines).toBeLessThan(MAX_WSDL_TEMPLATE_ELEMENTS * 3 + MAX_WSDL_OPERATIONS * 8);
    expect([...described.notes].sort()).toEqual([
      'Only the first 500 operations are listed.',
      'Some envelopes are too large to write in full, and stop where the limit was reached.',
    ]);
  });

  it('stops_atAnElementThatRefersToItself', () => {
    const looped: string = ORDERS_WSDL.replace(
      '<xs:element name="Note" type="xs:string"/>',
      '<xs:element name="Note" ref="tns:Note"/>',
    );
    expect(readWsdl(looped).operations[0].envelope).toContain('GetOrder');
  });

  it('writesNamesFromTheFile_safely', () => {
    const hostile: string = ORDERS_WSDL.replace(
      '<xs:element name="coupon"',
      '<xs:element name="a&gt;&lt;script&gt;"',
    ).replace('namespace="urn:orders:rpc"', 'namespace="urn:&quot;&gt;{{process.env.KEY}}"');
    const operations: readonly WsdlOperation[] = readWsdl(hostile).operations;
    expect(operations[0].envelope).toContain('<ns1:a__script_>?</ns1:a__script_>');
    expect(operations[1].envelope).toContain('xmlns:ns1="urn:&quot;&gt;{{process.env.KEY}}"');
    for (const operation of operations) {
      expect(() => readXml(operation.envelope)).not.toThrow();
    }
  });
});

describe('soap-request', () => {
  it('addSoapHeaders_putsTheActionWhereEachVersionWantsIt', () => {
    const eleven: Record<string, string> = {};
    addSoapHeaders(eleven, { version: '1.1', action: '{{base}}/Get' }, (text: string): string =>
      text.replace('{{base}}', 'urn:x'),
    );
    expect(eleven).toEqual({
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: '"urn:x/Get"',
    });

    const twelve: Record<string, string> = {};
    addSoapHeaders(
      twelve,
      { version: '1.2', action: 'urn:"x"\r\nEvil: 1' },
      (text: string) => text,
    );
    expect(twelve).toEqual({
      'Content-Type': 'application/soap+xml; charset=utf-8; action="urn:xEvil: 1"',
    });

    const none: Record<string, string> = {};
    addSoapHeaders(none, { version: '1.2', action: '' }, (text: string) => text);
    expect(none).toEqual({ 'Content-Type': 'application/soap+xml; charset=utf-8' });
  });

  it('addSoapHeaders_leavesHeadersTheRequestSets', () => {
    const headers: Record<string, string> = { 'content-type': 'text/xml', soapaction: 'mine' };
    addSoapHeaders(headers, { version: '1.1', action: 'theirs' }, (text: string) => text);
    expect(headers).toEqual({ 'content-type': 'text/xml', soapaction: 'mine' });
  });

  it('emptyEnvelope_isAnEnvelopeOfItsVersion', () => {
    expect(readXml(emptyEnvelope('1.2')).namespace).toBe('http://www.w3.org/2003/05/soap-envelope');
    expect(readXml(emptyEnvelope('1.1')).namespace).toBe(
      'http://schemas.xmlsoap.org/soap/envelope/',
    );
  });
});
