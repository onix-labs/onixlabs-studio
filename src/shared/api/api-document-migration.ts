import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  ApiDocument,
  ApiFolder,
  ApiRequest,
} from './api-client-types';
import { sanitizeCollectionTls } from './api-tls';

/**
 * Holds the most redirects a request may ask to follow.
 */
const MOST_REDIRECTS: number = 100;

/**
 * Reads a collection or folder, keeping a collection's TLS only in the shape this build writes. A
 * collection file can come from anyone, so what it says of certificate files is cleaned rather than
 * trusted.
 * @param folder The folder as read.
 * @returns Returns the folder.
 */
function migrateFolder(folder: ApiFolder): ApiFolder {
  const { tls, ...rest } = folder;
  const cleaned: ApiFolder['tls'] =
    folder.parentId === null ? sanitizeCollectionTls(tls) : undefined;
  return cleaned === undefined ? rest : { ...rest, tls: cleaned };
}

/**
 * Reads a request, dropping a certificate check or redirect limit that is not one.
 * @param request The request as read.
 * @returns Returns the request.
 */
function migrateRequest(request: ApiRequest): ApiRequest {
  const { verifyTls, maxRedirects, ...rest } = request;
  const limit: boolean =
    typeof maxRedirects === 'number' &&
    Number.isInteger(maxRedirects) &&
    maxRedirects >= 0 &&
    maxRedirects <= MOST_REDIRECTS;
  return {
    ...rest,
    ...(typeof verifyTls === 'boolean' ? { verifyTls } : {}),
    ...(limit ? { maxRedirects } : {}),
  };
}

/**
 * Brings a document this build can read up to the version it writes.
 *
 * Version 1 is read unchanged: version 2 only added fields, all optional — a collection's TLS, and a
 * request's certificate check and redirect limit. A document newer than this build is not passed here;
 * the caller leaves it to the text editor, which is what an older build does with a version 2 file.
 * @param document A document of this build's version or older, its shape already checked.
 * @returns Returns the document at {@link API_DOCUMENT_VERSION}.
 */
export function migrateApiDocument(document: ApiDocument): ApiDocument {
  return {
    kind: API_DOCUMENT_KIND,
    version: API_DOCUMENT_VERSION,
    folders: document.folders.map(migrateFolder),
    requests: document.requests.map(migrateRequest),
    environments: document.environments,
    activeEnvironmentId: document.activeEnvironmentId,
  };
}
