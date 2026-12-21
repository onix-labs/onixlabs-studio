import type { ApiSoap, ApiSoapVersion } from '@shared/api/api-client-types';
import { ENVELOPE_NAMESPACES } from './wsdl';

/**
 * The SOAP part a request starts with when it is made a SOAP request: version 1.1, no action.
 */
export const EMPTY_SOAP: ApiSoap = { version: '1.1', action: '' };

/**
 * Writes an empty envelope of a SOAP version, for a request made a SOAP request with no body yet.
 * @param version The version.
 * @returns Returns the envelope.
 */
export function emptyEnvelope(version: ApiSoapVersion): string {
  return [
    `<soapenv:Envelope xmlns:soapenv="${ENVELOPE_NAMESPACES[version]}">`,
    '   <soapenv:Header/>',
    '   <soapenv:Body>',
    '   </soapenv:Body>',
    '</soapenv:Envelope>',
  ].join('\n');
}

/**
 * Writes the headers a SOAP version sends its action in, unless the request already sets them: for
 * 1.1, `Content-Type: text/xml` and a quoted `SOAPAction`; for 1.2, `Content-Type:
 * application/soap+xml` with the action as its `action` parameter.
 * @param headers The headers being built, changed in place.
 * @param soap The request's version and action.
 * @param sub Substitutes the action's `{{variables}}`.
 */
export function addSoapHeaders(
  headers: Record<string, string>,
  soap: ApiSoap,
  sub: (text: string) => string,
): void {
  const has: (name: string) => boolean = (name: string): boolean =>
    Object.keys(headers).some((key: string): boolean => key.toLowerCase() === name);
  // A quote would end the quoted action early, and a line break would start another header.
  const action: string = sub(soap.action).replace(/["\r\n]/g, '');
  if (soap.version === '1.2') {
    if (!has('content-type')) {
      headers['Content-Type'] =
        `application/soap+xml; charset=utf-8${action === '' ? '' : `; action="${action}"`}`;
    }
    return;
  }
  if (!has('content-type')) {
    headers['Content-Type'] = 'text/xml; charset=utf-8';
  }
  if (!has('soapaction')) {
    headers['SOAPAction'] = `"${action}"`;
  }
}
