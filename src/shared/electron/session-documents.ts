import * as path from 'node:path';

/**
 * The most documents remembered; the oldest are forgotten first.
 */
const MAX_DOCUMENTS: number = 5000;

/**
 * Holds the files read or written through the file manager this session, by resolved path, in the
 * order they were last touched.
 */
const documents: Set<string> = new Set<string>();

/**
 * Records that a file was read or written this session through the main process's own file handling,
 * so a later request about it from the renderer can be checked against what the main process itself
 * did. The renderer is untrusted: its say-so that a file is a document it has open is not enough.
 * @param filePath The file's path.
 */
export function recordSessionDocument(filePath: string): void {
  const resolved: string = path.resolve(filePath);
  documents.delete(resolved);
  documents.add(resolved);
  if (documents.size > MAX_DOCUMENTS) {
    const oldest: string | undefined = documents.values().next().value;
    if (oldest !== undefined) {
      documents.delete(oldest);
    }
  }
}

/**
 * Determines whether a file was read or written this session through the main process.
 * @param filePath The file's path.
 * @returns Returns true when it was.
 */
export function isSessionDocument(filePath: string): boolean {
  return documents.has(path.resolve(filePath));
}

/**
 * Forgets every recorded file. For tests, which share one process.
 */
export function forgetSessionDocuments(): void {
  documents.clear();
}
