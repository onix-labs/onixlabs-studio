// A saved request turned into what goes on the wire, with no workspace behind it: what the
// command-line runner (#1670) sends. The same steps the API Explorer's workspace takes for a send —
// inherited headers, the auth folded in, the query applied, the body built — over values the caller
// hands in, so nothing here reads Settings or the keychain.

import type {
  ApiFolder,
  ApiProxy,
  ApiRequest,
  ApiSelfSignedPolicy,
  HttpAuth,
  HttpBody,
  HttpField,
  ResolvedHttpRequest,
  ResolvedTls,
} from '@shared/api/api-client-types';
import type { ResolvedSigning } from '@shared/api/api-auth-types';
import { EMPTY_OPERATION, graphqlBody } from '../api-graphql/graphql-schema';
import { addSoapHeaders, EMPTY_SOAP } from '../api-soap/soap-request';
import { effectiveHeaders, signingOf } from '../api-workspace/api-request-scopes';

/**
 * Defines what a send carries besides the request: the engine's settings.
 */
export interface WireSettings {
  /**
   * Gets how long a request may take, in seconds, when it says nothing (zero for no limit).
   */
  readonly timeoutSeconds: number;

  /**
   * Gets whether redirects are followed when a request says nothing.
   */
  readonly followRedirects: boolean;

  /**
   * Gets the most redirects followed when a request says nothing.
   */
  readonly maxRedirects: number;

  /**
   * Gets the most bytes of a response body read.
   */
  readonly maxBodyBytes: number;

  /**
   * Gets whose certificates are accepted without being verified.
   */
  readonly acceptSelfSigned: ApiSelfSignedPolicy;

  /**
   * Gets whether HTTP/2 is used when a request says nothing.
   */
  readonly allowHttp2: boolean;

  /**
   * Gets whether every server's certificate is verified whatever a request says, or undefined to
   * leave it to the request.
   */
  readonly verifyTls?: boolean;

  /**
   * Gets the client certificates and extra authorities.
   */
  readonly tls: ResolvedTls;

  /**
   * Gets how requests reach their servers.
   */
  readonly proxy: ApiProxy;
}

/**
 * Defines how one request is turned into what goes: its texts substituted, its auth, and the rest.
 */
export interface WireContext {
  /**
   * Gets the folders from its collection down to the folder it is in, collection first.
   */
  readonly path: readonly ApiFolder[];

  /**
   * Substitutes the references in one text.
   */
  readonly sub: (text: string) => string;

  /**
   * Gets the auth it is sent with — its own or what it inherits — its secret fields filled.
   */
  readonly auth: HttpAuth;

  /**
   * Gets whose OAuth 2.0 token it uses.
   */
  readonly owner: string;

  /**
   * Gets the boundary a multipart body is written with.
   */
  readonly boundary: string;

  /**
   * Gets the engine's settings.
   */
  readonly settings: WireSettings;
}

/**
 * Keeps only the rows a send carries: enabled, and with a name.
 * @param fields The rows.
 * @returns Returns the live rows.
 */
export function liveFields(fields: readonly HttpField[]): readonly HttpField[] {
  return fields.filter((field: HttpField): boolean => field.enabled && field.name.trim() !== '');
}

/**
 * Turns a saved request into the finished form the transport sends.
 * @param request The request.
 * @param context How its texts are substituted, its auth, and the engine's settings.
 * @returns Returns the resolved request.
 */
export function wireRequest(request: ApiRequest, context: WireContext): ResolvedHttpRequest {
  const { sub, settings } = context;
  const headers: Record<string, string> = {};
  for (const field of effectiveHeaders(request, context.path)) {
    headers[sub(field.name)] = sub(field.value);
  }
  const query: [string, string][] = liveFields(request.params).map(
    (field: HttpField): [string, string] => [sub(field.name), sub(field.value)],
  );
  foldAuth(context.auth, { headers, query }, sub);
  const signing: ResolvedSigning | undefined = signingOf(context.auth, sub, context.owner);
  const graphql: boolean = request.kind === 'graphql';
  // A SOAP operation is a POST of its envelope, its action in the headers its version uses (#1673).
  const soap: boolean = request.kind === 'soap';
  if (soap) {
    addSoapHeaders(headers, request.soap ?? EMPTY_SOAP, sub);
  }
  const body: string | null = graphql
    ? withType(headers, 'application/json', graphqlBody(request.graphql ?? EMPTY_OPERATION, sub))
    : soap
      ? sub(request.body.text)
      : wireBody(request.body, { headers, boundary: context.boundary }, sub);
  const verifyTls: boolean | undefined = settings.verifyTls ?? request.verifyTls;
  return {
    id: request.id,
    method: graphql || soap ? 'POST' : request.method,
    url: withQuery(sub(request.url).trim(), query),
    headers,
    body,
    ...(signing === undefined ? {} : { signing }),
    timeoutMs: (request.timeoutSeconds ?? settings.timeoutSeconds) * 1000,
    followRedirects: request.followRedirects ?? settings.followRedirects,
    maxRedirects: request.maxRedirects ?? settings.maxRedirects,
    maxBodyBytes: settings.maxBodyBytes,
    acceptSelfSigned: settings.acceptSelfSigned,
    ...(verifyTls === undefined ? {} : { verifyTls }),
    allowHttp2: request.allowHttp2 ?? settings.allowHttp2,
    tls: settings.tls,
    proxy: settings.proxy,
  };
}

/**
 * Folds an auth that goes in the headers or the query into them: bearer, basic and API key. The
 * others go as the request's signing, which the transport applies.
 * @param auth The auth.
 * @param into The headers and query pairs being built, changed in place.
 * @param sub Substitutes the references in one of its values.
 */
export function foldAuth(
  auth: HttpAuth,
  into: { readonly headers: Record<string, string>; readonly query: [string, string][] },
  sub: (text: string) => string,
): void {
  switch (auth.kind) {
    case 'bearer':
      into.headers['Authorization'] = `Bearer ${sub(auth.token)}`;
      return;
    case 'basic':
      into.headers['Authorization'] =
        `Basic ${base64(`${sub(auth.username)}:${sub(auth.password)}`)}`;
      return;
    case 'api-key': {
      const key: string = sub(auth.key);
      if (key === '') {
        return;
      }
      if (auth.in === 'header') {
        into.headers[key] = sub(auth.value);
      } else {
        into.query.push([key, sub(auth.value)]);
      }
      return;
    }
    default:
      return;
  }
}

/**
 * Writes text as base64 of its UTF-8 bytes, so a name or password outside Latin-1 is sent rather
 * than refused.
 * @param text The text.
 * @returns Returns the base64.
 */
function base64(text: string): string {
  let binary: string = '';
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Applies query pairs to an address, keeping any query string written into it.
 * @param url The address, substituted.
 * @param query The pairs.
 * @returns Returns the address to send.
 */
export function withQuery(url: string, query: readonly (readonly [string, string])[]): string {
  if (query.length === 0) {
    return url;
  }
  const encoded: string = query
    .map(
      ([name, value]: readonly [string, string]): string =>
        `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
    )
    .join('&');
  return url.includes('?') ? `${url}&${encoded}` : `${url}?${encoded}`;
}

/**
 * Sets a content type when none was set by hand, which always wins.
 * @param headers The headers, changed in place.
 * @param type The content type.
 * @param body The body.
 * @returns Returns the body.
 */
function withType(headers: Record<string, string>, type: string, body: string): string {
  if (
    !Object.keys(headers).some((name: string): boolean => name.toLowerCase() === 'content-type')
  ) {
    headers['Content-Type'] = type;
  }
  return body;
}

/**
 * Builds the text a body goes as, and its content type.
 * @param body The body.
 * @param into The headers, changed in place, and the boundary a multipart body uses.
 * @param sub Substitutes the references in a piece of the body.
 * @returns Returns the body's text, or null for none.
 */
export function wireBody(
  body: HttpBody,
  into: { readonly headers: Record<string, string>; readonly boundary: string },
  sub: (text: string) => string,
): string | null {
  const headers: Record<string, string> = into.headers;
  switch (body.kind) {
    case 'none':
      return null;
    case 'json':
      return withType(headers, 'application/json', sub(body.text));
    case 'xml':
      return withType(headers, 'application/xml', sub(body.text));
    case 'text':
      return withType(headers, 'text/plain', sub(body.text));
    case 'urlencoded':
      return withType(
        headers,
        'application/x-www-form-urlencoded',
        liveFields(body.fields)
          .map(
            (field: HttpField): string =>
              `${encodeURIComponent(sub(field.name))}=${encodeURIComponent(sub(field.value))}`,
          )
          .join('&'),
      );
    case 'form': {
      const boundary: string = `----StudioFormBoundary${into.boundary.replace(/-/g, '')}`;
      const parts: string = liveFields(body.fields)
        .map(
          (field: HttpField): string =>
            `--${boundary}\r\nContent-Disposition: form-data; name="${sub(field.name)}"\r\n\r\n${sub(field.value)}\r\n`,
        )
        .join('');
      return withType(
        headers,
        `multipart/form-data; boundary=${boundary}`,
        `${parts}--${boundary}--\r\n`,
      );
    }
    default:
      // A body kind from a newer Studio isn't sent as something it isn't.
      return null;
  }
}
