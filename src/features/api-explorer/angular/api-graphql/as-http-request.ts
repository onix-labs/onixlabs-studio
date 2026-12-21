import { ApiRequest, HttpField, requestKindOf } from '@shared/api/api-client-types';
import { addSoapHeaders, EMPTY_SOAP } from '../api-soap/soap-request';
import { EMPTY_OPERATION, graphqlBody } from './graphql-schema';

/**
 * Gets a request as the plain HTTP request it goes on the wire as (#1673), for whatever writes
 * requests out for another tool — code, cURL, Postman, OpenAPI: a GraphQL request as the JSON POST it
 * is sent as, its `{{variables}}` left as written for the other tool's own substitution; an event
 * stream as the HTTP request that opens it; a SOAP operation as the POST of its envelope, with the
 * headers its version sends the action in; and null for a WebSocket, a gRPC call or a kind from a
 * newer build, which no HTTP request can stand for.
 * @param request The request.
 * @returns Returns the HTTP request, or null when there is none.
 */
export function asHttpRequest(request: ApiRequest): ApiRequest | null {
  const kind: string = requestKindOf(request);
  if (kind === 'http' || kind === 'sse') {
    return request;
  }
  if (kind === 'soap') {
    return soapAsHttp(request);
  }
  if (kind !== 'graphql') {
    return null;
  }
  return {
    ...request,
    method: 'POST',
    body: {
      kind: 'json',
      text: graphqlBody(request.graphql ?? EMPTY_OPERATION, (text: string): string => text),
      fields: [],
    },
  };
}

/**
 * Gets a SOAP request as the POST it is sent as: its envelope as an XML body, and the content type
 * and action headers added where the request doesn't set them, its `{{variables}}` left as written.
 * @param request The SOAP request.
 * @returns Returns the HTTP request.
 */
function soapAsHttp(request: ApiRequest): ApiRequest {
  const added: Record<string, string> = Object.fromEntries(
    request.headers
      .filter((field: HttpField): boolean => field.enabled && field.name !== '')
      .map((field: HttpField): [string, string] => [field.name, field.value]),
  );
  const before: ReadonlySet<string> = new Set<string>(Object.keys(added));
  addSoapHeaders(added, request.soap ?? EMPTY_SOAP, (text: string): string => text);
  return {
    ...request,
    method: 'POST',
    headers: [
      ...request.headers,
      ...Object.entries(added)
        .filter(([name]: [string, string]): boolean => !before.has(name))
        .map(([name, value]: [string, string]): HttpField => ({
          id: `soap-${name.toLowerCase()}`,
          name,
          value,
          enabled: true,
        })),
    ],
    body: { kind: 'xml', text: request.body.text, fields: [] },
  };
}
