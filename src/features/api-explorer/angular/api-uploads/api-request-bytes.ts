import {
  contentTypeForFile,
  type HttpFilePart,
  multipartBoundary,
  type ResolvedUpload,
  type ResolvedUploadPart,
} from '@shared/api/api-client-bytes';
import type { HttpBody, HttpField, HttpResponse } from '@shared/api/api-client-types';

/**
 * How a request's body of files is resolved for a send (#1672). The renderer never reads a file: it
 * names the files, and the main process reads them — only those the user chose in its dialog — and
 * builds the body. A form of text fields alone is still written here as text, as it always was.
 */

/**
 * Gets a form's file parts that are sent: ticked, named, and with a file chosen.
 * @param body The body.
 * @returns Returns the parts.
 */
export function liveFileParts(body: HttpBody): readonly HttpFilePart[] {
  const files: readonly HttpFilePart[] = body.files ?? [];
  return files.filter(
    (part: HttpFilePart): boolean =>
      part.enabled && part.name.trim() !== '' && typeof part.path === 'string' && part.path !== '',
  );
}

/**
 * Determines whether a body is built by the main process from files: a file body, or a form with a
 * file part.
 * @param body The body.
 * @returns Returns true when it is.
 */
export function isUploadBody(body: HttpBody): boolean {
  return body.kind === 'binary' || (body.kind === 'form' && liveFileParts(body).length > 0);
}

/**
 * Builds the upload a body of files is sent as, setting its Content-Type when the user has not set
 * one: the file's type by its extension for a file body, or `multipart/form-data` with the send's
 * boundary for a form.
 * @param body The body.
 * @param into The headers being built, mutated in place, and the identifier the boundary is made from.
 * @param sub Substitutes the references in a field's name or value.
 * @returns Returns the upload, or undefined when the body is text (or a file body with no file).
 */
export function uploadOf(
  body: HttpBody,
  into: { readonly headers: Record<string, string>; readonly boundary: string },
  sub: (text: string) => string,
): ResolvedUpload | undefined {
  const setType: (value: string) => void = (value: string): void => {
    if (
      !Object.keys(into.headers).some(
        (name: string): boolean => name.toLowerCase() === 'content-type',
      )
    ) {
      into.headers['Content-Type'] = value;
    }
  };
  if (body.kind === 'binary') {
    if (typeof body.file !== 'string' || body.file === '') {
      return undefined;
    }
    setType(contentTypeForFile(body.file));
    return { kind: 'file', path: body.file };
  }
  if (!isUploadBody(body)) {
    return undefined;
  }
  const boundary: string = multipartBoundary(into.boundary);
  setType(`multipart/form-data; boundary=${boundary}`);
  const parts: ResolvedUploadPart[] = [
    ...body.fields
      .filter((field: HttpField): boolean => field.enabled && field.name.trim() !== '')
      .map((field: HttpField): ResolvedUploadPart => ({
        name: sub(field.name),
        value: sub(field.value),
      })),
    ...liveFileParts(body).map((part: HttpFilePart): ResolvedUploadPart => ({
      name: sub(part.name),
      path: part.path,
    })),
  ];
  return { kind: 'multipart', boundary, parts };
}

/**
 * The parts of a response kept for the session only: its bytes, its header lines and cookies, and its
 * timeline. What a server set and what went out stay out of what is kept across launches, as the
 * headers sent do.
 */
const SESSION_PARTS: ReadonlySet<string> = new Set<string>([
  'bodyBase64',
  'headerLines',
  'cookies',
  'timeline',
]);

/**
 * Copies a response without the parts kept for the session only.
 * @param response The response.
 * @returns Returns the copy.
 */
export function withoutSessionParts(response: HttpResponse): HttpResponse {
  return Object.fromEntries(
    Object.entries(response).filter(([key]: [string, unknown]): boolean => !SESSION_PARTS.has(key)),
  ) as unknown as HttpResponse;
}
