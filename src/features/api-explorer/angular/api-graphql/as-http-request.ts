import { ApiRequest, requestKindOf } from '@shared/api/api-client-types';
import { EMPTY_OPERATION, graphqlBody } from './graphql-schema';

/**
 * Gets a request as the plain HTTP request it goes on the wire as (#1673), for whatever writes
 * requests out for another tool — code, cURL, Postman, OpenAPI: a GraphQL request as the JSON POST it
 * is sent as, its `{{variables}}` left as written for the other tool's own substitution; an event
 * stream as the HTTP request that opens it; and null for a WebSocket or a kind from a newer build,
 * which no HTTP request can stand for.
 * @param request The request.
 * @returns Returns the HTTP request, or null when there is none.
 */
export function asHttpRequest(request: ApiRequest): ApiRequest | null {
  const kind: string = requestKindOf(request);
  if (kind === 'http' || kind === 'sse') {
    return request;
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
