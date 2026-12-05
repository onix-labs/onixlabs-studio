import {
  type ApiBodyPreview,
  type ApiExample,
  type ApiHeaderLine,
  mediaTypeOf,
  previewOf,
  withoutCookies,
} from '@shared/api/api-client-bytes';
import type { HttpResponse } from '@shared/api/api-client-types';
import { languageForContentType } from '../panels/api-request-panel/api-body-language';
import { indentJson } from '../panels/api-request-panel/indent-json';
import { indentXml } from '../api-soap/xml-reader';
import { JsonPathError, queryJsonPath } from './json-path';
import { queryXPath, XPathFilterError } from './xpath-filter';

/**
 * How a response body is turned into what its view shows (#1672): pretty or raw, filtered by JSONPath
 * or XPath, an image as a data address, a page in a locked-down frame, bytes as a hex dump. Plain
 * functions, so the view stays thin and each can be checked on its own.
 */

/**
 * The most bytes of a binary body the hex view shows.
 */
export const HEX_VIEW_BYTES: number = 64 * 1024;

/**
 * How much of a body's base64 the hex view decodes: what {@link HEX_VIEW_BYTES} takes, no more.
 */
const HEX_VIEW_CHARACTERS: number = Math.ceil(HEX_VIEW_BYTES / 3) * 4;

/**
 * The longest body an example keeps, in characters: an example is saved in the `*.api.json` file,
 * which is no place for a large download. A longer text body is cut there, and bytes are left out.
 */
export const MAX_EXAMPLE_CHARACTERS: number = 1024 * 1024;

/**
 * The longest XML body XPath filters, in characters: the browser's XPath can't be stopped once it
 * starts, so a body it could spend long on isn't given to it.
 */
const MAX_XPATH_CHARACTERS: number = 4 * 1024 * 1024;

/**
 * How many bytes a hex view line shows.
 */
const HEX_LINE_BYTES: number = 16;

/**
 * Pretty-prints a JSON body so a one-line payload is readable, and a SOAP answer's XML one element to a
 * line (#1673); anything else, or a body that doesn't parse, is shown exactly as it arrived.
 * @param response The response.
 * @param soap Whether it answers a SOAP request, whose XML is laid out.
 * @returns Returns the text to show.
 */
export function prettyBody(response: HttpResponse, soap: boolean = false): string {
  const type: string = response.headers['content-type'] ?? '';
  if (soap && type.includes('xml')) {
    return indentXml(response.body) ?? response.body;
  }
  if (!type.includes('json')) {
    return response.body;
  }
  try {
    JSON.parse(response.body);
  } catch {
    return response.body;
  }
  return indentJson(response.body);
}

/**
 * Resolves the language a response body is shown as, from the content type the server declared.
 * @param response The response.
 * @returns Returns the Monaco language identifier.
 */
export function responseLanguage(response: HttpResponse): string {
  return languageForContentType(response.headers['content-type']);
}

/**
 * Picks how a response body is shown.
 * @param response The response.
 * @returns Returns the preview.
 */
export function responsePreview(response: HttpResponse): ApiBodyPreview {
  return previewOf(response.headers['content-type'], response.bodyBase64 !== undefined);
}

/**
 * Says which filter a body takes: JSONPath for JSON, XPath for XML, or none.
 * @param response The response.
 * @returns Returns the filter's kind, or null.
 */
export function filterKind(response: HttpResponse): 'json' | 'xml' | null {
  if (response.bodyBase64 !== undefined) {
    return null;
  }
  const language: string = responseLanguage(response);
  return language === 'json' ? 'json' : language === 'xml' ? 'xml' : null;
}

/**
 * What filtering a body came to: the text to show, or why it couldn't be filtered.
 */
export type FilterResult =
  | { readonly ok: true; readonly text: string; readonly language: string }
  | { readonly ok: false; readonly message: string };

/**
 * Filters a body by a JSONPath (for JSON) or an XPath (for XML).
 * @param response The response.
 * @param expression The path.
 * @returns Returns the matches — a JSON array for JSONPath, one node per line for XPath — or why there
 * are none.
 */
export function filterBody(response: HttpResponse, expression: string): FilterResult {
  const kind: 'json' | 'xml' | null = filterKind(response);
  try {
    if (kind === 'json') {
      let document: unknown;
      try {
        document = JSON.parse(response.body);
      } catch {
        return {
          ok: false,
          message: $localize`:Shown when a JSON response can't be filtered because it isn't valid JSON:The body isn't valid JSON.`,
        };
      }
      return {
        ok: true,
        text: JSON.stringify(queryJsonPath(document, expression), null, 2),
        language: 'json',
      };
    }
    if (kind === 'xml') {
      if (response.body.length > MAX_XPATH_CHARACTERS) {
        return {
          ok: false,
          message: $localize`:Shown when an XML response is too large to filter with XPath:The body is too large to filter with XPath.`,
        };
      }
      return { ok: true, text: queryXPath(response.body, expression), language: 'xml' };
    }
  } catch (error: unknown) {
    if (error instanceof JsonPathError || error instanceof XPathFilterError) {
      return { ok: false, message: error.message };
    }
    throw error;
  }
  return { ok: true, text: response.body, language: responseLanguage(response) };
}

/**
 * Decodes base64 into bytes.
 * @param base64 The base64.
 * @returns Returns the bytes.
 */
export function bytesOf(base64: string): Uint8Array {
  const binary: string = atob(base64);
  const bytes: Uint8Array = new Uint8Array(binary.length);
  for (let index: number = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Encodes text as base64, by its UTF-8 bytes.
 * @param text The text.
 * @returns Returns the base64.
 */
export function base64OfText(text: string): string {
  let binary: string = '';
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Writes the start of a base64 body as a hex dump, decoding only what the dump shows.
 * @param base64 The body.
 * @returns Returns the dump.
 */
export function hexDumpOf(base64: string): string {
  return hexDump(bytesOf(base64.slice(0, HEX_VIEW_CHARACTERS)));
}

/**
 * Writes bytes as a hex dump: an offset, sixteen bytes in hex, and the bytes that are printable ASCII,
 * a line for each sixteen. Only the first {@link HEX_VIEW_BYTES} are shown.
 * @param bytes The bytes.
 * @returns Returns the dump.
 */
export function hexDump(bytes: Uint8Array): string {
  const shown: Uint8Array = bytes.subarray(0, HEX_VIEW_BYTES);
  const lines: string[] = [];
  for (let offset: number = 0; offset < shown.length; offset += HEX_LINE_BYTES) {
    const line: Uint8Array = shown.subarray(offset, offset + HEX_LINE_BYTES);
    const hex: string = [...line]
      .map((byte: number): string => byte.toString(16).padStart(2, '0'))
      .join(' ')
      .padEnd(HEX_LINE_BYTES * 3 - 1, ' ');
    const text: string = [...line]
      .map((byte: number): string =>
        byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.',
      )
      .join('');
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hex}  |${text}|`);
  }
  return lines.join('\n');
}

/**
 * Builds the data address an image response is shown from. Only an `image/` type is ever put in it:
 * an image element runs nothing, whatever the bytes are.
 * @param response The response.
 * @returns Returns the address, or null when the response isn't an image.
 */
export function imageDataUrl(response: HttpResponse): string | null {
  const type: string = mediaTypeOf(response.headers['content-type']);
  if (!type.startsWith('image/') || !/^image\/[\w.+-]+$/.test(type)) {
    return null;
  }
  return `data:${type};base64,${response.bodyBase64 ?? base64OfText(response.body)}`;
}

/**
 * The policy written into a page shown in the preview: nothing loads but its own inline styles and
 * the images written into it, so the page can't reach the network. The frame's sandbox stops its
 * scripts, forms, pop-ups and navigation besides.
 */
export const PREVIEW_POLICY: string =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/**
 * Builds the document a page is previewed as: the page with {@link PREVIEW_POLICY} first, so it
 * applies before anything in the page is read.
 * @param html The page.
 * @returns Returns the document.
 */
export function sandboxedDocument(html: string): string {
  const policy: string = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}">`;
  // After a doctype, which must come first for the page to be laid out as it means to be.
  const doctype: boolean = html.trimStart().slice(0, 9).toLowerCase() === '<!doctype';
  const end: number = doctype ? html.indexOf('>') + 1 : 0;
  return `${html.slice(0, end)}${policy}${html.slice(end)}`;
}

/**
 * Lists a response's headers a line each: as they came where the response kept them, else from the
 * map, which joins a repeated header.
 * @param response The response.
 * @returns Returns the lines.
 */
export function headerRows(response: HttpResponse): readonly ApiHeaderLine[] {
  return response.headerLines ?? Object.entries(response.headers);
}

/**
 * The file extensions a saved response is suggested with, by media type.
 */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'application/json': 'json',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'text/html': 'html',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'application/zip': 'zip',
};

/**
 * Suggests a file name to save a response as: the request's name, with the extension its type has.
 * @param response The response.
 * @param requestName The request's name.
 * @returns Returns the name.
 */
export function suggestedName(response: HttpResponse, requestName: string): string {
  const type: string = mediaTypeOf(response.headers['content-type']);
  const extension: string =
    EXTENSIONS[type] ?? (type.endsWith('+json') ? 'json' : type.endsWith('+xml') ? 'xml' : 'bin');
  const base: string = requestName.trim() === '' ? 'response' : requestName.trim();
  return `${base}.${extension}`;
}

/**
 * Keeps a response as an example on its request: its status, headers (less any cookie, which never
 * goes in the file) and body.
 * @param response The response.
 * @param id The example's identifier.
 * @param now The time, in epoch milliseconds.
 * @returns Returns the example.
 */
export function exampleOf(response: HttpResponse, id: string, now: number): ApiExample {
  return {
    id,
    name: `${response.status} ${response.statusText}`.trim(),
    savedAt: now,
    status: response.status,
    statusText: response.statusText,
    headers: withoutCookies(response.headers),
    body: response.body.slice(0, MAX_EXAMPLE_CHARACTERS),
    ...(response.bodyBase64 === undefined || response.bodyBase64.length > MAX_EXAMPLE_CHARACTERS
      ? {}
      : { bodyBase64: response.bodyBase64 }),
  };
}

/**
 * Shows an example as a response, so the response view can show it.
 * @param example The example.
 * @returns Returns the response.
 */
export function responseOfExample(example: ApiExample): HttpResponse {
  const size: number =
    example.bodyBase64 === undefined
      ? new TextEncoder().encode(example.body).byteLength
      : Math.floor((example.bodyBase64.length * 3) / 4);
  return {
    kind: 'response',
    id: example.id,
    status: example.status,
    statusText: example.statusText,
    headers: example.headers,
    body: example.body,
    ...(example.bodyBase64 === undefined ? {} : { bodyBase64: example.bodyBase64 }),
    sizeBytes: size,
    finalUrl: '',
    redirected: false,
    timings: { firstByteMs: 0, totalMs: 0 },
  };
}
