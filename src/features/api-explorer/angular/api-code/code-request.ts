import { contentTypeForFile } from '@shared/api/api-client-bytes';
import { ApiRequest, HttpAuth, HttpField } from '@shared/api/api-client-types';

/**
 * The request a code generator writes code for: a saved request resolved as a send resolves it —
 * disabled rows dropped, the query applied, the auth scheme folded in, the content type set — but
 * kept structured where a language has a better way to say it than the bytes on the wire, such as a
 * multipart form or basic auth.
 */

/**
 * Defines one name and value: a header, or a form field.
 */
export interface CodePair {
  /**
   * Gets the name.
   */
  readonly name: string;

  /**
   * Gets the value.
   */
  readonly value: string;
}

/**
 * Defines the body a generator writes: none, text sent exactly as it is (JSON, XML, plain text and
 * URL-encoded forms all arrive here as text, with their content type among the headers), or the fields
 * of a multipart form, whose boundary the language's own library chooses.
 */
export type CodeBody =
  | { readonly kind: 'none' }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'multipart'; readonly fields: readonly CodePair[] };

/**
 * Defines a request as code generators take it.
 */
export interface CodeRequest {
  /**
   * Gets the HTTP method.
   */
  readonly method: string;

  /**
   * Gets the address, query included.
   */
  readonly url: string;

  /**
   * Gets the headers, in order; a name may repeat.
   */
  readonly headers: readonly CodePair[];

  /**
   * Gets the body.
   */
  readonly body: CodeBody;

  /**
   * Gets the basic auth credentials, for a language that has its own way to send them, or undefined
   * for none.
   */
  readonly basicAuth?: { readonly username: string; readonly password: string };

  /**
   * Gets whether the server's certificate is checked, or undefined for the language's default.
   */
  readonly verifyTls?: boolean;

  /**
   * Gets whether redirects are followed, or undefined for the language's default.
   */
  readonly followRedirects?: boolean;

  /**
   * Gets the most redirects followed, or undefined for the language's default.
   */
  readonly maxRedirects?: number;

  /**
   * Gets the timeout in seconds (zero for none), or undefined for the language's default.
   */
  readonly timeoutSeconds?: number;

  /**
   * Gets whether HTTP/2 may be used, or undefined for the language's default.
   */
  readonly allowHttp2?: boolean;
}

/**
 * Defines how a saved request's `{{variables}}` are written into code.
 */
export interface CodeOptions {
  /**
   * Gets the values `{{variables}}` are replaced with, or null to keep every `{{variable}}` as it is
   * written.
   */
  readonly variables: ReadonlyMap<string, string> | null;

  /**
   * Gets the variables that are never replaced, even when their values are known, so a secret is
   * written into code as `{{name}}` rather than as itself. None by default.
   */
  readonly placeholders?: ReadonlySet<string>;
}

/**
 * A `{{variable}}` reference, as the workspace substitutes them.
 */
const VARIABLE: RegExp = /\{\{\s*([\w.-]+)\s*\}\}/g;

/**
 * What stands in generated code for the `Authorization` header of each scheme Studio signs as the
 * request goes: the signature covers the moment and the bytes of one send, so none can be written.
 */
const SIGNED_PLACEHOLDERS: Readonly<Record<'digest' | 'aws-sigv4' | 'oauth1', string>> = {
  digest: '{{digest_authorization}}',
  'aws-sigv4': '{{aws_sigv4_authorization}}',
  oauth1: '{{oauth1_authorization}}',
};

/**
 * The content type of each text body kind, when the request sets none.
 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  json: 'application/json',
  xml: 'application/xml',
  text: 'text/plain',
  urlencoded: 'application/x-www-form-urlencoded',
};

/**
 * Resolves a saved request into what code generators take.
 * @param request The saved request.
 * @param options How its variables are written.
 * @returns Returns the request for code.
 */
export function toCodeRequest(request: ApiRequest, options: CodeOptions): CodeRequest {
  const resolver: CodeResolver = new CodeResolver(options);
  return resolver.resolve(request);
}

/**
 * Encodes text for a query or a URL-encoded form, leaving `{{variable}}` references as they are so
 * code written with its variables kept still shows them.
 * @param text The text.
 * @returns Returns the encoded text.
 */
export function encodeKeepingVariables(text: string): string {
  let encoded: string = '';
  let from: number = 0;
  for (const match of text.matchAll(VARIABLE)) {
    encoded += encodeURIComponent(text.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return encoded + encodeURIComponent(text.slice(from));
}

/**
 * Encodes text as base64 by its UTF-8 bytes, so a name outside Latin-1 still makes a header.
 * @param text The text.
 * @returns Returns the base64.
 */
export function base64Utf8(text: string): string {
  let binary: string = '';
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Gets a request's headers with its basic auth folded in, for a language with no way of its own to
 * send it.
 * @param request The request.
 * @returns Returns the headers.
 */
export function headersWithAuth(request: CodeRequest): readonly CodePair[] {
  if (request.basicAuth === undefined) {
    return request.headers;
  }
  const { username, password } = request.basicAuth;
  return [
    ...request.headers,
    { name: 'Authorization', value: `Basic ${base64Utf8(`${username}:${password}`)}` },
  ];
}

/**
 * Represents the resolution of one saved request for code, under one set of options.
 */
class CodeResolver {
  /**
   * Holds how variables are written.
   */
  private readonly options: CodeOptions;

  /**
   * Initializes a new instance of the {@link CodeResolver} class.
   * @param options How variables are written.
   */
  public constructor(options: CodeOptions) {
    this.options = options;
  }

  /**
   * Resolves a saved request.
   * @param request The saved request.
   * @returns Returns the request for code.
   */
  public resolve(request: ApiRequest): CodeRequest {
    const headers: CodePair[] = this.pairs(request.headers);
    const query: CodePair[] = this.pairs(request.params);
    const basicAuth: CodeRequest['basicAuth'] = this.applyAuth(request.auth, headers, query);
    const body: CodeBody = this.body(request, headers);
    return {
      method: request.method,
      url: this.url(this.substitute(request.url).trim(), query),
      headers,
      body,
      ...(basicAuth === undefined ? {} : { basicAuth }),
      ...(request.verifyTls === undefined ? {} : { verifyTls: request.verifyTls }),
      ...(request.followRedirects === undefined
        ? {}
        : { followRedirects: request.followRedirects }),
      ...(request.maxRedirects === undefined ? {} : { maxRedirects: request.maxRedirects }),
      ...(request.timeoutSeconds === undefined ? {} : { timeoutSeconds: request.timeoutSeconds }),
      ...(request.allowHttp2 === undefined ? {} : { allowHttp2: request.allowHttp2 }),
    };
  }

  /**
   * Substitutes known variables, leaving unknown ones and placeholders as they are written.
   * @param text The text.
   * @returns Returns the text with variables substituted.
   */
  private substitute(text: string): string {
    const variables: ReadonlyMap<string, string> | null = this.options.variables;
    if (variables === null) {
      return text;
    }
    return text.replace(VARIABLE, (whole: string, name: string): string =>
      this.options.placeholders?.has(name) === true ? whole : (variables.get(name) ?? whole),
    );
  }

  /**
   * Keeps the rows a send carries, substituted.
   * @param fields The rows.
   * @returns Returns the pairs.
   */
  private pairs(fields: readonly HttpField[]): CodePair[] {
    return fields
      .filter((row: HttpField): boolean => row.enabled && row.name.trim() !== '')
      .map((row: HttpField): CodePair => ({
        name: this.substitute(row.name),
        value: this.substitute(row.value),
      }));
  }

  /**
   * Folds an auth scheme into the headers or query, except basic auth, which is returned so a
   * language with its own way of sending it can use that.
   * @param auth The scheme.
   * @param headers The headers being built.
   * @param query The query being built.
   * @returns Returns the basic auth credentials, or undefined.
   */
  private applyAuth(
    auth: HttpAuth,
    headers: CodePair[],
    query: CodePair[],
  ): CodeRequest['basicAuth'] {
    switch (auth.kind) {
      case 'bearer':
        headers.push({ name: 'Authorization', value: `Bearer ${this.substitute(auth.token)}` });
        return undefined;
      case 'basic':
        return {
          username: this.substitute(auth.username),
          password: this.substitute(auth.password),
        };
      case 'api-key': {
        const pair: CodePair = {
          name: this.substitute(auth.key),
          value: this.substitute(auth.value),
        };
        if (pair.name !== '') {
          (auth.in === 'header' ? headers : query).push(pair);
        }
        return undefined;
      }
      // A token Studio keeps, and signatures Studio makes as each request goes, can't be written
      // into code: a placeholder stands where they go, for whoever runs the code to fill in.
      case 'oauth2':
        headers.push({ name: 'Authorization', value: 'Bearer {{oauth2_access_token}}' });
        return undefined;
      case 'digest':
      case 'aws-sigv4':
      case 'oauth1':
        headers.push({ name: 'Authorization', value: SIGNED_PLACEHOLDERS[auth.kind] });
        return undefined;
      // The caller hands over the auth a request inherits, so `inherit` here has nothing above it.
      case 'none':
      case 'inherit':
        return undefined;
    }
  }

  /**
   * Builds the body, setting the content type when the request sets none, as a send does. A
   * multipart form's content type carries a boundary the language chooses, so any set by hand is
   * dropped.
   * @param request The saved request.
   * @param headers The headers being built.
   * @returns Returns the body.
   */
  private body(request: ApiRequest, headers: CodePair[]): CodeBody {
    const kind: string = request.body.kind;
    if (kind === 'none') {
      return { kind: 'none' };
    }
    const typed: number = headers.findIndex(
      (pair: CodePair): boolean => pair.name.toLowerCase() === 'content-type',
    );
    if (kind === 'form') {
      if (typed >= 0) {
        headers.splice(typed, 1);
      }
      return { kind: 'multipart', fields: this.pairs(request.body.fields) };
    }
    if (kind === 'binary') {
      // A file's bytes aren't the renderer's to read: the code names the type and leaves the body to
      // whoever runs it.
      if (typed < 0) {
        headers.push({ name: 'Content-Type', value: contentTypeForFile(request.body.file ?? '') });
      }
      return { kind: 'none' };
    }
    if (typed < 0) {
      headers.push({ name: 'Content-Type', value: CONTENT_TYPES[kind] });
    }
    if (kind === 'urlencoded') {
      return {
        kind: 'text',
        text: this.pairs(request.body.fields)
          .map(
            (pair: CodePair): string =>
              `${encodeKeepingVariables(pair.name)}=${encodeKeepingVariables(pair.value)}`,
          )
          .join('&'),
      };
    }
    return { kind: 'text', text: this.substitute(request.body.text) };
  }

  /**
   * Applies query pairs to an address, keeping any query already written into it.
   * @param url The address.
   * @param query The pairs.
   * @returns Returns the address with its query.
   */
  private url(url: string, query: readonly CodePair[]): string {
    if (query.length === 0) {
      return url;
    }
    const encoded: string = query
      .map(
        (pair: CodePair): string =>
          `${encodeKeepingVariables(pair.name)}=${encodeKeepingVariables(pair.value)}`,
      )
      .join('&');
    return `${url}${url.includes('?') ? '&' : '?'}${encoded}`;
  }
}
