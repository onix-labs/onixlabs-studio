/**
 * A WSDL with a document/literal operation over SOAP 1.1 and 1.2, an RPC one, and a schema with
 * references, an extension, a choice, optional and repeated elements, a recursive type and an
 * import from another file.
 */
export const ORDERS_WSDL: string = `<?xml version="1.0" encoding="UTF-8"?>
<wsdl:definitions name="Orders" targetNamespace="urn:orders"
    xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
    xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
    xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/"
    xmlns:http="http://schemas.xmlsoap.org/wsdl/http/"
    xmlns:xs="http://www.w3.org/2001/XMLSchema"
    xmlns:tns="urn:orders">
  <wsdl:types>
    <xs:schema targetNamespace="urn:orders" elementFormDefault="qualified">
      <xs:import namespace="urn:other" schemaLocation="other.xsd"/>
      <xs:complexType name="Base">
        <xs:sequence><xs:element name="id" type="xs:int"/></xs:sequence>
        <xs:attribute name="version" type="xs:string"/>
      </xs:complexType>
      <xs:complexType name="Node">
        <xs:sequence>
          <xs:element name="label" type="xs:string"/>
          <xs:element name="child" type="tns:Node" minOccurs="0"/>
        </xs:sequence>
      </xs:complexType>
      <xs:element name="Note" type="xs:string"/>
      <xs:element name="GetOrder">
        <xs:complexType>
          <xs:complexContent>
            <xs:extension base="tns:Base">
              <xs:sequence>
                <xs:element name="lines" type="xs:string" maxOccurs="unbounded"/>
                <xs:element name="coupon" type="xs:string" minOccurs="0"/>
                <xs:choice>
                  <xs:element name="email" type="xs:string"/>
                  <xs:element name="phone" type="xs:string"/>
                </xs:choice>
                <xs:element ref="tns:Note"/>
                <xs:element name="tree" type="tns:Node"/>
                <xs:element name="elsewhere" type="other:Thing" xmlns:other="urn:other"/>
                <xs:any/>
              </xs:sequence>
            </xs:extension>
          </xs:complexContent>
        </xs:complexType>
      </xs:element>
    </xs:schema>
  </wsdl:types>
  <wsdl:message name="GetOrderIn"><wsdl:part name="parameters" element="tns:GetOrder"/></wsdl:message>
  <wsdl:message name="PingIn"><wsdl:part name="count" type="xs:int"/><wsdl:part name="node" type="tns:Node"/></wsdl:message>
  <wsdl:portType name="OrdersPort">
    <wsdl:operation name="GetOrder"><wsdl:input message="tns:GetOrderIn"/></wsdl:operation>
    <wsdl:operation name="Ping"><wsdl:input message="tns:PingIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="Soap11" type="tns:OrdersPort">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetOrder">
      <soap:operation soapAction="urn:orders/GetOrder"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input>
    </wsdl:operation>
    <wsdl:operation name="Ping">
      <soap:operation soapAction="urn:orders/Ping" style="rpc"/>
      <wsdl:input><soap:body use="literal" namespace="urn:orders:rpc"/></wsdl:input>
    </wsdl:operation>
  </wsdl:binding>
  <wsdl:binding name="Soap12" type="tns:OrdersPort">
    <soap12:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetOrder">
      <soap12:operation soapAction="urn:orders/GetOrder12"/>
      <wsdl:input><soap12:body use="literal"/></wsdl:input>
    </wsdl:operation>
  </wsdl:binding>
  <wsdl:binding name="Http" type="tns:OrdersPort">
    <http:binding verb="GET"/>
  </wsdl:binding>
  <wsdl:service name="OrderService">
    <wsdl:port name="Soap11Port" binding="tns:Soap11"><soap:address location="http://localhost/orders"/></wsdl:port>
    <wsdl:port name="Soap12Port" binding="tns:Soap12"><soap12:address location="http://localhost/orders12"/></wsdl:port>
    <wsdl:port name="HttpPort" binding="tns:Http"><http:address location="http://localhost/http"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;
