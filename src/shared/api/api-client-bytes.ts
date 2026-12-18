/**
 * The API Explorer's byte path (#1672): file parts and file bodies going out, and bodies that are not
 * text coming back. Nothing here reads a file — only the main process does, and only one the user chose
 * in its own dialog — so this module holds the shapes both halves share, the checks main makes of
 * what the renderer sends, and the rules for telling text from bytes.
 */

import { isApiDocumentName } from './api-client-types';
import { isAbsoluteFilePath } from './api-tls';

/**
 * The most bytes the files of one request may add up to. A request is for probing an API, not for
 * moving large files, and every byte is held in memory while it is sent.
 */
export const MAX_UPLOAD_BYTES: number = 64 * 1024 * 1024;

/**
 * The most parts a multipart upload may have, bounding what the renderer can hand over.
 */
export const MAX_UPLOAD_PARTS: number = 200;

/**
 * The longest path, field name or text value of an upload accepted from the renderer, in characters.
 */
const MAX_UPLOAD_TEXT: number = 8 * 1024 * 1024;

/**
 * The longest path or name accepted.
 */
const MAX_UPLOAD_NAME: number = 1024;

/**
 * A file part of a multipart form: the field it fills, and the file the user chose for it.
 */
export interface HttpFilePart {
  /**
   * Gets the stable identifier of the part, so the editor can track it across edits.
   */
  readonly id: string;

  /**
   * Gets the name of the form field.
   */
  readonly name: string;

  /**
   * Gets the absolute path of the file, or an empty string until one is chosen.
   */
  readonly path: string;

  /**
   * Gets whether the part is sent.
   */
  readonly enabled: boolean;
}

/**
 * One part of a multipart upload as it crosses to the main process: a text field, already substituted,
 * or a file named by its path, which main reads.
 */
export type ResolvedUploadPart =
  | {
      /**
       * Gets the field's name.
       */
      readonly name: string;

      /**
       * Gets the field's text.
       */
      readonly value: string;
    }
  | {
      /**
       * Gets the field's name.
       */
      readonly name: string;

      /**
       * Gets the absolute path of the file to send.
       */
      readonly path: string;
    };

/**
 * A body the main process builds from files: one file sent as it is, or a multipart form with file
 * parts. The renderer sends only paths; main reads each file, and only one the user chose in its
 * dialog.
 */
export type ResolvedUpload =
  | {
      /**
       * Discriminates a body that is one file's bytes.
       */
      readonly kind: 'file';

      /**
       * Gets the document the files were chosen for, from {@link uploadScopeOf}.
       */
      readonly scope: string;

      /**
       * Gets the absolute path of the file.
       */
      readonly path: string;
    }
  | {
      /**
       * Discriminates a multipart form.
       */
      readonly kind: 'multipart';

      /**
       * Gets the document the files were chosen for, from {@link uploadScopeOf}.
       */
      readonly scope: string;

      /**
       * Gets the boundary the parts are separated by, as the request's Content-Type names it.
       */
      readonly boundary: string;

      /**
       * Gets the parts, in order.
       */
      readonly parts: readonly ResolvedUploadPart[];
    };

/**
 * A file the user chose to send, as the picker reports it.
 */
export interface ApiUploadFile {
  /**
   * Gets the absolute path of the file.
   */
  readonly path: string;

  /**
   * Gets the file's name.
   */
  readonly name: string;

  /**
   * Gets the file's size in bytes.
   */
  readonly size: number;
}

/**
 * One header line as it went over the wire: its name and value. Repeated headers are a line each,
 * as a server sent them, rather than joined.
 */
export type ApiHeaderLine = readonly [name: string, value: string];

/**
 * One hop of a send as the timeline shows it: the request as it went, after every substitution and
 * redirect, and the answer it got.
 */
export interface ApiTimelineHop {
  /**
   * Gets the method sent.
   */
  readonly method: string;

  /**
   * Gets the address sent to.
   */
  readonly url: string;

  /**
   * Gets the headers sent, a credential's value masked.
   */
  readonly requestHeaders: readonly ApiHeaderLine[];

  /**
   * Gets how many bytes of body were sent.
   */
  readonly requestBytes: number;

  /**
   * Gets the status of the answer.
   */
  readonly status: number;

  /**
   * Gets the status text of the answer.
   */
  readonly statusText: string;

  /**
   * Gets the protocol the answer came by.
   */
  readonly protocol: string;

  /**
   * Gets the headers of the answer, a line each.
   */
  readonly responseHeaders: readonly ApiHeaderLine[];

  /**
   * Gets when the answer's head arrived, in milliseconds since the send began.
   */
  readonly elapsedMs: number;
}

/**
 * A response kept on a request as an example of what it returns: what a server said once, kept with
 * the request so it can be read without sending again. Saved in the `*.api.json` file, so a cookie the
 * server set is never kept with it.
 */
export interface ApiExample {
  /**
   * Gets the stable identifier of the example.
   */
  readonly id: string;

  /**
   * Gets the example's name.
   */
  readonly name: string;

  /**
   * Gets when it was kept, in epoch milliseconds.
   */
  readonly savedAt: number;

  /**
   * Gets the response's status code.
   */
  readonly status: number;

  /**
   * Gets the response's status text.
   */
  readonly statusText: string;

  /**
   * Gets the response's headers, without `Set-Cookie`.
   */
  readonly headers: Readonly<Record<string, string>>;

  /**
   * Gets the response's body as text, or an empty string for a body of bytes.
   */
  readonly body: string;

  /**
   * Gets a body of bytes as base64, or undefined for a text body.
   */
  readonly bodyBase64?: string;
}

/**
 * How a response body is shown: as text, as an image, as a PDF, as a page in a sandbox, or as bytes.
 */
export type ApiBodyPreview = 'text' | 'image' | 'pdf' | 'html' | 'binary';

/**
 * The media types, besides `text/*`, whose bodies are text.
 */
const TEXT_TYPES: ReadonlySet<string> = new Set<string>([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/ecmascript',
  'application/x-www-form-urlencoded',
  'application/graphql',
  'application/x-ndjson',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/sql',
  'image/svg+xml',
]);

/**
 * Reads a Content-Type's media type: its type and subtype, lower-cased, without parameters.
 * @param contentType The header's value, or undefined.
 * @returns Returns the media type, or an empty string for none.
 */
export function mediaTypeOf(contentType: string | undefined): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Says whether a Content-Type names text, bytes, or neither clearly.
 * @param contentType The header's value, or undefined.
 * @returns Returns true for text, false for bytes, and undefined when the type doesn't say.
 */
export function isTextType(contentType: string | undefined): boolean | undefined {
  const type: string = mediaTypeOf(contentType);
  if (type === '' || type === 'application/octet-stream') {
    return undefined;
  }
  return (
    type.startsWith('text/') ||
    TEXT_TYPES.has(type) ||
    type.endsWith('+json') ||
    type.endsWith('+xml')
  );
}

/**
 * How many bytes at the start of a body are looked at to tell text from bytes.
 */
const SNIFF_BYTES: number = 8192;

/**
 * Determines whether bytes read as text: valid UTF-8 with no NUL, at least as far as they are looked
 * at. A character cut at the end of what is looked at is not held against them.
 * @param bytes The bytes.
 * @returns Returns true when they look like text.
 */
export function looksLikeText(bytes: Uint8Array): boolean {
  const sample: Uint8Array = bytes.subarray(0, SNIFF_BYTES);
  if (sample.includes(0)) {
    return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, {
      stream: sample.byteLength < bytes.byteLength,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Determines whether a response body is kept as bytes rather than decoded as text: by its Content-Type
 * when that says, else by looking at it.
 * @param contentType The response's Content-Type, or undefined.
 * @param bytes The body.
 * @returns Returns true when it is kept as bytes.
 */
export function isBinaryBody(contentType: string | undefined, bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) {
    return false;
  }
  const text: boolean | undefined = isTextType(contentType);
  return text === undefined ? !looksLikeText(bytes) : !text;
}

/**
 * Picks how a response body is shown.
 * @param contentType The response's Content-Type, or undefined.
 * @param binary Whether the body was kept as bytes.
 * @returns Returns the preview.
 */
export function previewOf(contentType: string | undefined, binary: boolean): ApiBodyPreview {
  const type: string = mediaTypeOf(contentType);
  if (type.startsWith('image/')) {
    return 'image';
  }
  if (type === 'application/pdf') {
    return 'pdf';
  }
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    return 'html';
  }
  return binary ? 'binary' : 'text';
}

/**
 * The media types offered for a file by its extension, for a file body's Content-Type.
 */
const FILE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  json: 'application/json',
  xml: 'application/xml',
  txt: 'text/plain',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  zip: 'application/zip',
  gz: 'application/gzip',
};

/**
 * Picks the Content-Type a file is sent with, by its extension.
 * @param path The file's path or name.
 * @returns Returns the media type; `application/octet-stream` for an extension not known here.
 */
export function contentTypeForFile(path: string): string {
  const name: string = fileNameOf(path);
  const dot: number = name.lastIndexOf('.');
  const extension: string = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  return FILE_TYPES[extension] ?? 'application/octet-stream';
}

/**
 * Gets a path's last segment, on either platform's separator.
 * @param path The path.
 * @returns Returns the file's name.
 */
export function fileNameOf(path: string): string {
  const cut: number = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return path.slice(cut + 1);
}

/**
 * Writes a multipart part's name or file name as the HTML standard has it in a Content-Disposition:
 * a quote and a line break percent-encoded, so a name can't end the header or start another.
 * @param value The name.
 * @returns Returns the escaped name.
 */
export function multipartName(value: string): string {
  return value.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/**
 * Writes the multipart boundary a request's form is sent with, from the identifier the send made.
 * The same for a form of text alone and one with files, so either way it is the boundary the
 * Content-Type names.
 * @param id The identifier, a UUID.
 * @returns Returns the boundary.
 */
export function multipartBoundary(id: string): string {
  return `----StudioFormBoundary${id.replace(/-/g, '')}`;
}

/**
 * Determines whether a value is a bounded string.
 * @param value The value.
 * @param limit The most characters.
 * @returns Returns true when it is one.
 */
function isText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit;
}

/**
 * Determines whether a value names a file the renderer may ask main to send: an absolute path of a
 * sensible length. Whether main may read it is a second question, which only main answers.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isUploadPath(value: unknown): value is string {
  return isText(value, MAX_UPLOAD_NAME) && isAbsoluteFilePath(value);
}

/**
 * The longest document scope accepted.
 */
const MAX_SCOPE_LENGTH: number = 1100;

/**
 * Names the document a file is chosen for, so a file chosen for one document isn't sent by another:
 * a saved document by its path, an unsaved one by its own id.
 * @param documentPath The document's `.api.json` path, or null while it is unsaved.
 * @param documentId The document's own id.
 * @returns Returns the scope.
 */
export function uploadScopeOf(documentPath: string | null, documentId: string): string {
  return documentPath ?? `untitled:${documentId}`;
}

/**
 * Determines whether a value is a document scope: an absolute `.api.json` path, or `untitled:` and an
 * id.
 * @param value The value.
 * @returns Returns true when it is one.
 */
export function isUploadScope(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_SCOPE_LENGTH) {
    return false;
  }
  return value.startsWith('untitled:')
    ? value.length > 'untitled:'.length
    : isAbsoluteFilePath(value) && isApiDocumentName(value);
}

/**
 * Reads an upload part from what the renderer sent.
 * @param value The part as sent.
 * @returns Returns the part, or undefined when it is not one.
 */
function sanitizePart(value: unknown): ResolvedUploadPart | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const part: Record<string, unknown> = value as Record<string, unknown>;
  const name: unknown = part['name'];
  if (!isText(name, MAX_UPLOAD_NAME)) {
    return undefined;
  }
  if ('path' in part) {
    return isUploadPath(part['path']) ? { name, path: part['path'] } : undefined;
  }
  return isText(part['value'], MAX_UPLOAD_TEXT) ? { name, value: part['value'] } : undefined;
}

/**
 * Reads an upload from what the renderer sent, keeping only what is one: an absolute path, or a
 * boundary of the characters RFC 2046 allows and the parts.
 * @param value The upload as sent.
 * @returns Returns the upload, or undefined when it is not one.
 */
export function sanitizeUpload(value: unknown): ResolvedUpload | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const upload: Record<string, unknown> = value as Record<string, unknown>;
  const scope: unknown = upload['scope'];
  if (!isUploadScope(scope)) {
    return undefined;
  }
  if (upload['kind'] === 'file') {
    return isUploadPath(upload['path']) ? { kind: 'file', scope, path: upload['path'] } : undefined;
  }
  const boundary: unknown = upload['boundary'];
  const parts: unknown = upload['parts'];
  if (
    upload['kind'] !== 'multipart' ||
    typeof boundary !== 'string' ||
    !/^[0-9A-Za-z'()+_,./:=?-]{1,70}$/.test(boundary) ||
    !Array.isArray(parts) ||
    parts.length > MAX_UPLOAD_PARTS
  ) {
    return undefined;
  }
  const read: (ResolvedUploadPart | undefined)[] = parts.map(sanitizePart);
  return read.every((part: ResolvedUploadPart | undefined): boolean => part !== undefined)
    ? { kind: 'multipart', scope, boundary, parts: read as ResolvedUploadPart[] }
    : undefined;
}

/**
 * Lists the files an upload reads.
 * @param upload The upload.
 * @returns Returns their paths, in order, each once.
 */
export function uploadPaths(upload: ResolvedUpload): readonly string[] {
  if (upload.kind === 'file') {
    return [upload.path];
  }
  const paths: string[] = [];
  for (const part of upload.parts) {
    if ('path' in part && !paths.includes(part.path)) {
      paths.push(part.path);
    }
  }
  return paths;
}

/**
 * Reads a request's file parts from what a file holds, dropping anything that isn't one. A file can
 * come from anyone, so a path is only ever text here: whether it is sent is main's to decide.
 * @param value The parts as read.
 * @returns Returns the parts, or undefined for none.
 */
export function sanitizeFileParts(value: unknown): readonly HttpFilePart[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts: HttpFilePart[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const part: Record<string, unknown> = item as Record<string, unknown>;
    if (
      typeof part['id'] === 'string' &&
      typeof part['name'] === 'string' &&
      typeof part['path'] === 'string'
    ) {
      parts.push({
        id: part['id'],
        name: part['name'],
        path: part['path'],
        enabled: part['enabled'] !== false,
      });
    }
  }
  return parts.length === 0 ? undefined : parts;
}

/**
 * Reads a request's examples from what a file holds, dropping anything that isn't one, and any
 * `Set-Cookie` one carries: a cookie is never kept in the file.
 * @param value The examples as read.
 * @returns Returns the examples, or undefined for none.
 */
export function sanitizeExamples(value: unknown): readonly ApiExample[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const examples: ApiExample[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const example: Record<string, unknown> = item as Record<string, unknown>;
    const headers: unknown = example['headers'];
    if (
      typeof example['id'] !== 'string' ||
      typeof example['name'] !== 'string' ||
      typeof example['status'] !== 'number' ||
      typeof example['body'] !== 'string' ||
      typeof headers !== 'object' ||
      headers === null
    ) {
      continue;
    }
    const base64: unknown = example['bodyBase64'];
    examples.push({
      id: example['id'],
      name: example['name'],
      savedAt: typeof example['savedAt'] === 'number' ? example['savedAt'] : 0,
      status: example['status'],
      statusText: typeof example['statusText'] === 'string' ? example['statusText'] : '',
      headers: withoutCookies(headers as Record<string, unknown>),
      body: example['body'],
      ...(typeof base64 === 'string' ? { bodyBase64: base64 } : {}),
    });
  }
  return examples.length === 0 ? undefined : examples;
}

/**
 * Keeps the text headers of a set, less any `Set-Cookie`.
 * @param headers The headers.
 * @returns Returns the headers kept.
 */
export function withoutCookies(
  headers: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      (entry: [string, unknown]): entry is [string, string] =>
        typeof entry[1] === 'string' && entry[0].toLowerCase() !== 'set-cookie',
    ),
  );
}
