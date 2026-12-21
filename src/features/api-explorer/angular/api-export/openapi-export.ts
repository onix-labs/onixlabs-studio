import type { HttpOAuth2Auth } from '@shared/api/api-auth-types';
import type { HttpFilePart } from '@shared/api/api-client-bytes';
import type { ApiRequest, HttpAuth, HttpBody, HttpField } from '@shared/api/api-client-types';
import { isOnlyVariables } from '../api-variables/only-variables';
import {
  asHttpTree,
  CollectionTree,
  named,
  requestAuth,
  requestsWithin,
  variableValue,
} from './collection-tree';

/**
 * Writes a collection as an OpenAPI 3.1 description: each request an operation, under the path its
 * address names, tagged with the folder it is in.
 *
 * An address that starts with a `{{variable}}` has that variable as its server: written out when
 * the active environment holds an address for it, and otherwise as a server variable. A
 * `{{variable}}` in the path is a path parameter. The rows become query and header parameters, the
 * body a request body with the body as its example, and the auth a security scheme — never its
 * token, password or key, which an exported description has no place for.
 *
 * Two requests with the same method and path are one operation in OpenAPI; the first is written and
 * the others are reported, so nothing goes missing unsaid.
 */

/**
 * The OpenAPI version written.
 */
export const OPENAPI_VERSION: string = '3.1.0';

/**
 * The headers OpenAPI says are not parameters, being described by other means.
 */
const NOT_PARAMETERS: ReadonlySet<string> = new Set<string>([
  'accept',
  'content-type',
  'authorization',
]);

/**
 * The header names whose values are credentials, in lower case.
 */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set<string>([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'api-key',
  'x-auth-token',
]);

/**
 * Parameter names that look like they carry a credential: `api_key`, `access_token`, `password`.
 */
const CREDENTIAL_NAME: RegExp =
  /api[_-]?key|token|secret|passw|session|signature|^sig$|^auth(?:orization)?$|^auth[_-]|credential|cookie/i;

/**
 * Determines whether a parameter's name marks its value as a credential: a header that carries
 * one, a name that looks like one, or the name the request's API key is sent under.
 * @param name The parameter's name.
 * @param auth The request's auth.
 * @returns Returns true when its value is not to be written.
 */
function isCredential(name: string, auth: HttpAuth): boolean {
  const lower: string = name.trim().toLowerCase();
  return (
    CREDENTIAL_HEADERS.has(lower) ||
    CREDENTIAL_NAME.test(lower) ||
    (auth.kind === 'api-key' && auth.key.trim().toLowerCase() === lower)
  );
}

/**
 * Writes a parameter's example: its value, unless the value is a credential written out — a
 * recorded session cookie, say — which an exported description is no place for. A credential
 * written as a `{{variable}}` is kept, since it names the variable and holds nothing.
 * @param row The parameter's row.
 * @param auth The request's auth.
 * @returns Returns the `example` to spread into the parameter, or nothing.
 */
function exampleOf(row: HttpField, auth: HttpAuth): Readonly<Record<string, Json>> {
  if (isCredential(row.name, auth) && !isOnlyVariables(row.value)) {
    return {};
  }
  return { example: row.value };
}

/**
 * A JSON value as the description is built from.
 */
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

/**
 * A collection written as OpenAPI.
 */
export interface OpenApiExport {
  /**
   * Gets the description.
   */
  readonly document: Readonly<Record<string, Json>>;

  /**
   * Gets the names of the requests left out because another had the same method and path.
   */
  readonly skipped: readonly string[];
}

/**
 * A request's address split into the server it goes to and the path on it.
 */
interface Address {
  /**
   * Gets the server's address, as OpenAPI writes it.
   */
  readonly server: string;

  /**
   * Gets the server's variables, by name.
   */
  readonly variables: Readonly<Record<string, string>>;

  /**
   * Gets the path, starting with a slash, its `{{variables}}` written `{name}`.
   */
  readonly path: string;

  /**
   * Gets the path's parameters' names, in order.
   */
  readonly pathParameters: readonly string[];

  /**
   * Gets the query written into the address itself, as rows.
   */
  readonly query: readonly HttpField[];
}

/**
 * Splits a request's address into its server, path and query.
 * @param tree The collection, for the environment's values.
 * @param url The address, as written.
 * @returns Returns the parts.
 */
function addressOf(tree: CollectionTree, url: string): Address {
  const hash: number = url.indexOf('#');
  const withoutHash: string = hash < 0 ? url : url.slice(0, hash);
  const at: number = withoutHash.indexOf('?');
  const base: string = at < 0 ? withoutHash : withoutHash.slice(0, at);
  const query: HttpField[] =
    at < 0
      ? []
      : withoutHash
          .slice(at + 1)
          .split('&')
          .filter((pair: string): boolean => pair !== '')
          .map((pair: string): HttpField => {
            const equals: number = pair.indexOf('=');
            const decode: (text: string) => string = (text: string): string => {
              try {
                return decodeURIComponent(text.replace(/\+/g, ' '));
              } catch {
                return text;
              }
            };
            return {
              id: '',
              name: decode(equals < 0 ? pair : pair.slice(0, equals)),
              value: equals < 0 ? '' : decode(pair.slice(equals + 1)),
              enabled: true,
            };
          });
  let server: string = '/';
  let variables: Record<string, string> = {};
  let rest: string = base;
  const leading: RegExpExecArray | null = /^\{\{\s*([\w.-]+)\s*\}\}/.exec(base);
  const absolute: RegExpExecArray | null = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)/i.exec(base);
  if (leading !== null) {
    const value: string | undefined = variableValue(tree, leading[1]);
    rest = base.slice(leading[0].length);
    if (value !== undefined && /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      server = value.replace(/\/+$/, '');
    } else {
      // The environment's value is written only when it is an address, as above; anything else in
      // it may be a secret, so the variable's default is left empty.
      server = `{${leading[1]}}`;
      variables = { [leading[1]]: '' };
    }
  } else if (absolute !== null) {
    server = absolute[1];
    rest = base.slice(absolute[1].length);
  }
  const pathParameters: string[] = [];
  const path: string = `/${rest.replace(/^\/+/, '')}`.replace(
    /\{\{\s*([\w.-]+)\s*\}\}/g,
    (_whole: string, name: string): string => {
      if (!pathParameters.includes(name)) {
        pathParameters.push(name);
      }
      return `{${name}}`;
    },
  );
  return { server, variables, path, pathParameters, query };
}

/**
 * Names a security scheme for an auth.
 * @param auth The auth.
 * @returns Returns the scheme's name and description, or null for none.
 */
function schemeOf(auth: HttpAuth): { readonly name: string; readonly scheme: Json } | null {
  switch (auth.kind) {
    case 'bearer':
      return { name: 'bearerAuth', scheme: { type: 'http', scheme: 'bearer' } };
    case 'basic':
      return { name: 'basicAuth', scheme: { type: 'http', scheme: 'basic' } };
    case 'api-key': {
      const key: string = auth.key.trim() === '' ? 'key' : auth.key.trim();
      return {
        name: `apiKey_${key.replace(/[^\w.-]/g, '_')}`,
        scheme: { type: 'apiKey', in: auth.in, name: key },
      };
    }
    case 'oauth2':
      return { name: 'oauth2', scheme: { type: 'oauth2', flows: oauth2Flows(auth) } };
    case 'digest':
      return { name: 'digestAuth', scheme: { type: 'http', scheme: 'digest' } };
    // OpenAPI has no scheme for a signature: an Authorization header, described, is the nearest.
    case 'aws-sigv4':
      return {
        name: 'awsSigV4',
        scheme: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: 'AWS Signature Version 4',
        },
      };
    case 'oauth1':
      return {
        name: 'oauth1',
        scheme: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: 'OAuth 1.0a',
        },
      };
    // The caller hands over the auth a request inherits, so `inherit` has nothing above it.
    case 'none':
    case 'inherit':
      return null;
  }
}

/**
 * Writes an OAuth 2.0 auth's flow as OpenAPI's `flows`: its endpoints and scopes, never its client.
 * @param auth The auth.
 * @returns Returns the flows.
 */
function oauth2Flows(auth: HttpOAuth2Auth): Json {
  const scopes: Record<string, Json> = Object.fromEntries(
    auth.scope
      .split(/\s+/)
      .filter((scope: string): boolean => scope !== '')
      .map((scope: string): [string, Json] => [scope, '']),
  );
  switch (auth.grant) {
    case 'authorization-code':
      return {
        authorizationCode: {
          authorizationUrl: auth.authUrl,
          tokenUrl: auth.tokenUrl,
          scopes,
        },
      };
    case 'client-credentials':
      return { clientCredentials: { tokenUrl: auth.tokenUrl, scopes } };
    case 'password':
      return { password: { tokenUrl: auth.tokenUrl, scopes } };
  }
}

/**
 * Reads a body's text as JSON, or keeps it as text when it is not.
 * @param text The text.
 * @returns Returns the value.
 */
function jsonOrText(text: string): Json {
  try {
    return JSON.parse(text) as Json;
  } catch {
    return text;
  }
}

/**
 * Writes a request's body as a request body.
 * @param body The body.
 * @param contentType The content type a header of the request sets, or undefined.
 * @returns Returns the request body, or undefined for none.
 */
function requestBodyOf(body: HttpBody, contentType: string | undefined): Json | undefined {
  switch (body.kind) {
    case 'none':
      return undefined;
    case 'json':
    case 'xml':
    case 'text': {
      const type: string =
        contentType ??
        (body.kind === 'json'
          ? 'application/json'
          : body.kind === 'xml'
            ? 'application/xml'
            : 'text/plain');
      return {
        content: { [type]: { example: body.kind === 'json' ? jsonOrText(body.text) : body.text } },
      };
    }
    case 'urlencoded':
    case 'form': {
      // Built with `fromEntries`, which defines each key, so a field named `__proto__` is a field.
      const properties: Record<string, Json> = Object.fromEntries([
        ...named(body.fields).map((field: HttpField): [string, Json] => [
          field.name,
          { type: 'string', example: field.value },
        ]),
        // A file part is a binary string, as OpenAPI describes an upload.
        ...(body.kind === 'form' ? (body.files ?? []) : [])
          .filter((part: HttpFilePart): boolean => part.enabled && part.name !== '')
          .map((part: HttpFilePart): [string, Json] => [
            part.name,
            { type: 'string', format: 'binary' },
          ]),
      ]);
      return {
        content: {
          [body.kind === 'form' ? 'multipart/form-data' : 'application/x-www-form-urlencoded']: {
            schema: { type: 'object', properties },
          },
        },
      };
    }
    case 'binary':
      return {
        content: {
          [contentType ?? 'application/octet-stream']: {
            schema: { type: 'string', format: 'binary' },
          },
        },
      };
  }
}

/**
 * Makes an operation identifier from a request's name, unique among those made so far.
 * @param name The name.
 * @param taken The identifiers made so far, added to.
 * @returns Returns the identifier.
 */
function operationIdOf(name: string, taken: Set<string>): string {
  const words: readonly string[] = name
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((word: string): boolean => word !== '');
  const base: string =
    words
      .map((word: string, index: number): string =>
        index === 0 ? word.toLowerCase() : `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`,
      )
      .join('') || 'operation';
  let id: string = base;
  for (let suffix: number = 2; taken.has(id); suffix += 1) {
    id = `${base}${suffix}`;
  }
  taken.add(id);
  return id;
}

/**
 * Writes one request as an operation.
 * @param request The request.
 * @param address Its address's parts.
 * @param tag The tag it is filed under, or undefined.
 * @param operationId Its operation identifier.
 * @param security The name of its security scheme, or null.
 * @returns Returns the operation.
 */
function operationOf(
  request: ApiRequest,
  address: Address,
  tag: string | undefined,
  operationId: string,
  security: string | null,
): Record<string, Json> {
  const parameters: Json[] = [
    ...address.pathParameters.map((name: string): Json => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    })),
    ...[...address.query, ...named(request.params)].map((row: HttpField): Json => ({
      name: row.name,
      in: 'query',
      required: row.enabled,
      schema: { type: 'string' },
      ...exampleOf(row, request.auth),
    })),
    ...named(request.headers)
      .filter((row: HttpField): boolean => !NOT_PARAMETERS.has(row.name.trim().toLowerCase()))
      .map((row: HttpField): Json => ({
        name: row.name,
        in: 'header',
        required: row.enabled,
        schema: { type: 'string' },
        ...exampleOf(row, request.auth),
      })),
  ];
  const contentType: string | undefined = named(request.headers).find(
    (row: HttpField): boolean => row.enabled && row.name.trim().toLowerCase() === 'content-type',
  )?.value;
  const requestBody: Json | undefined = requestBodyOf(request.body, contentType);
  return {
    ...(tag === undefined ? {} : { tags: [tag] }),
    summary: request.name,
    ...(request.description.trim() === '' ? {} : { description: request.description }),
    operationId,
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(requestBody === undefined ? {} : { requestBody }),
    ...(security === null ? { security: [] } : { security: [{ [security]: [] }] }),
  };
}

/**
 * Writes a collection as an OpenAPI 3.1 description.
 * @param tree The collection, and the environment its server variables are read from.
 * @returns Returns the description and what had to be left out of it.
 */
export function toOpenApi(collection: CollectionTree): OpenApiExport {
  // WebSockets can't be described; they are reported with the requests left out.
  const { tree, left } = asHttpTree(collection);
  const paths: Record<string, Record<string, Json>> = {};
  const servers: string[] = [];
  const serverVariables: Record<string, Readonly<Record<string, string>>> = {};
  const schemes: Record<string, Json> = {};
  const tags: string[] = [];
  const skipped: string[] = [...left];
  const taken: Set<string> = new Set<string>();
  for (const { request, folders } of requestsWithin(tree)) {
    const address: Address = addressOf(tree, request.url);
    const method: string = request.method.toLowerCase();
    const item: Record<string, Json> = paths[address.path] ?? {};
    if (item[method] !== undefined) {
      skipped.push(request.name);
      continue;
    }
    if (!servers.includes(address.server)) {
      servers.push(address.server);
      serverVariables[address.server] = address.variables;
    }
    const tag: string | undefined = folders.length === 0 ? undefined : folders.join(' / ');
    if (tag !== undefined && !tags.includes(tag)) {
      tags.push(tag);
    }
    const scheme: { readonly name: string; readonly scheme: Json } | null = schemeOf(
      requestAuth(tree, request),
    );
    if (scheme !== null) {
      schemes[scheme.name] = scheme.scheme;
    }
    const operation: Record<string, Json> = operationOf(
      request,
      address,
      tag,
      operationIdOf(request.name, taken),
      scheme?.name ?? null,
    );
    // A request to another server than the first says which.
    item[method] =
      address.server === servers[0]
        ? operation
        : { ...operation, servers: [serverOf(address.server, address.variables)] };
    paths[address.path] = item;
  }
  return {
    document: {
      openapi: OPENAPI_VERSION,
      info: { title: tree.collection.name, version: '1.0.0' },
      ...(servers.length === 0
        ? {}
        : {
            servers: servers.map((server: string): Json =>
              serverOf(server, serverVariables[server] ?? {}),
            ),
          }),
      ...(tags.length === 0 ? {} : { tags: tags.map((name: string): Json => ({ name })) }),
      paths,
      ...(Object.keys(schemes).length === 0 ? {} : { components: { securitySchemes: schemes } }),
    },
    skipped,
  };
}

/**
 * Writes a server.
 * @param url Its address.
 * @param variables Its variables' defaults.
 * @returns Returns the server object.
 */
function serverOf(url: string, variables: Readonly<Record<string, string>>): Json {
  const names: readonly string[] = Object.keys(variables);
  if (names.length === 0) {
    return { url };
  }
  return {
    url,
    variables: Object.fromEntries(
      names.map((name: string): [string, Json] => [name, { default: variables[name] }]),
    ),
  };
}
