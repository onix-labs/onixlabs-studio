import type { HttpBody, HttpField, HttpMethod } from '@shared/api/api-client-types';
import type { ApiImportResult } from '@shared/api/api-import-types';
import {
  draft,
  field,
  ImportBuilder,
  methodOf,
  NO_BODY,
  rawKindOf,
  splitQuery,
} from './import-builder';
import { asArray, prop, textOf, Untrusted, valueText } from './untrusted';

/**
 * Reads an HTTP Archive (HAR): what a browser's developer tools or a proxy recorded.
 *
 * Each entry's request becomes a request that sends what was recorded: its method, its address, its
 * headers — less the HTTP/2 pseudo-headers and the ones the engine works out itself — and its body as
 * the recorded text, under the recorded content type. The responses are not imported; they are what
 * a send gets back. When the entries are to more than one host, each host has a folder.
 */

/**
 * The headers left out of a recorded request, because the engine sets them from what it sends.
 */
const COMPUTED_HEADERS: ReadonlySet<string> = new Set<string>([
  'content-length',
  'host',
  'connection',
]);

/**
 * The longest a request's name is made from its address.
 */
const MAX_NAME_LENGTH: number = 80;

/**
 * Determines whether a parsed file is a HAR.
 * @param root The file.
 * @returns Returns true when it is one.
 */
export function isHar(root: Untrusted): boolean {
  return Array.isArray(prop(prop(root, 'log'), 'entries'));
}

/**
 * Reads the host of an address.
 * @param url The address.
 * @returns Returns the host, or the empty string.
 */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * Names a recorded request after its method and path.
 * @param method The method.
 * @param url The address.
 * @returns Returns the name.
 */
function nameOf(method: string, url: string): string {
  let path: string = url;
  try {
    path = new URL(url).pathname;
  } catch {
    // Not an absolute address: named after what was recorded.
  }
  const name: string = `${method} ${path}`;
  return name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)}…` : name;
}

/**
 * Reads a HAR.
 * @param root The file.
 * @param fileName The file's name, which names the collection when the HAR names no page.
 * @returns Returns the import.
 */
export function importHar(root: Untrusted, fileName: string): ApiImportResult {
  const builder: ImportBuilder = new ImportBuilder();
  const log: Untrusted | undefined = prop(root, 'log');
  const name: string =
    textOf(asArray(prop(log, 'pages'))[0], 'title') ?? (fileName.replace(/\.har$/i, '') || 'HAR');
  const collectionId: string | undefined = builder.addCollection(name);
  if (collectionId === undefined) {
    return builder.result('har', name);
  }
  const entries: readonly Untrusted[] = asArray(prop(log, 'entries'));
  const hosts: ReadonlySet<string> = new Set<string>(
    entries.map((entry: Untrusted): string => hostOf(textOf(prop(entry, 'request'), 'url') ?? '')),
  );
  const folders: Map<string, string | undefined> = new Map<string, string | undefined>();
  for (const entry of entries) {
    const request: Untrusted | undefined = prop(entry, 'request');
    const recordedMethod: string = textOf(request, 'method') ?? 'GET';
    const recordedUrl: string = textOf(request, 'url') ?? '';
    const requestName: string = nameOf(recordedMethod.toUpperCase(), recordedUrl);
    const where: readonly string[] = [name, requestName];
    const method: HttpMethod | undefined = methodOf(recordedMethod);
    if (method === undefined) {
      builder.note('method', where, recordedMethod.toUpperCase());
      continue;
    }
    let parentId: string | undefined = collectionId;
    const host: string = hostOf(recordedUrl);
    if (hosts.size > 1 && host !== '') {
      if (!folders.has(host)) {
        folders.set(host, builder.addFolder(collectionId, host));
      }
      parentId = folders.get(host);
    }
    if (parentId === undefined) {
      continue;
    }
    const headers: HttpField[] = asArray(prop(request, 'headers')).flatMap(
      (header: Untrusted): HttpField[] => {
        const headerName: string = textOf(header, 'name') ?? '';
        return headerName === '' ||
          headerName.startsWith(':') ||
          COMPUTED_HEADERS.has(headerName.toLowerCase())
          ? []
          : [field(headerName, valueText(prop(header, 'value')))];
      },
    );
    const address: { readonly url: string; readonly params: HttpField[] } = splitQuery(recordedUrl);
    builder.addRequest(
      parentId,
      draft({
        name: requestName,
        method,
        url: address.url,
        params: address.params,
        headers,
        body: readBody(builder, prop(request, 'postData'), headers, where),
        description: textOf(entry, 'startedDateTime') ?? '',
      }),
      where,
    );
  }
  return builder.result('har', name);
}

/**
 * Reads a recorded body as the text that was sent, under the content type it was sent with.
 * @param builder The import.
 * @param postData The `postData` object.
 * @param headers The request's headers; the recorded content type is added when they lack it.
 * @param where Where the request is.
 * @returns Returns the body.
 */
function readBody(
  builder: ImportBuilder,
  postData: Untrusted | undefined,
  headers: HttpField[],
  where: readonly string[],
): HttpBody {
  if (postData === undefined) {
    return NO_BODY;
  }
  const mimeType: string = textOf(postData, 'mimeType') ?? '';
  for (const param of asArray(prop(postData, 'params'))) {
    if (textOf(param, 'fileName') !== undefined) {
      builder.note('file', where, textOf(param, 'name') ?? textOf(param, 'fileName') ?? '');
    }
  }
  if (textOf(postData, 'encoding') === 'base64') {
    builder.note('body', where, mimeType || 'base64');
    return NO_BODY;
  }
  const text: string | undefined = textOf(postData, 'text');
  if (text === undefined) {
    // Some recorders give a form's fields without its text.
    const fields: HttpField[] = asArray(prop(postData, 'params')).flatMap(
      (param: Untrusted): HttpField[] =>
        textOf(param, 'fileName') !== undefined
          ? []
          : [field(textOf(param, 'name') ?? '', valueText(prop(param, 'value')))],
    );
    return fields.length === 0
      ? NO_BODY
      : {
          kind: mimeType.startsWith('multipart/') ? 'form' : 'urlencoded',
          text: '',
          fields,
        };
  }
  if (
    mimeType !== '' &&
    !headers.some((header: HttpField): boolean => header.name.toLowerCase() === 'content-type')
  ) {
    headers.push(field('Content-Type', mimeType));
  }
  return { kind: rawKindOf(mimeType), text, fields: [] };
}
