import { open, FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import type {
  ApiImportNote,
  ApiImportOutcome,
  ApiImportResult,
} from '@shared/api/api-import-types';
import { importHar, isHar } from './har';
import { importInsomnia, isInsomnia5, isInsomniaExport } from './insomnia';
import { importOpenApi, isOpenApi, isSwagger } from './openapi';
import {
  importOpenCollection,
  importOpenCollectionRequest,
  isOpenCollection,
  isOpenCollectionRequest,
} from './opencollection';
import {
  importPostmanCollection,
  importPostmanEnvironment,
  isPostmanCollection,
  isPostmanEnvironment,
} from './postman';
import { ImportError, sanitize, Untrusted } from './untrusted';
import { readYamlDocument, YamlDocument } from './yaml-reader';

/**
 * Reads files from other API tools into the API Explorer: the main process's whole part in an
 * import. The renderer is handed what a file became and never the file: it is untrusted input, read
 * here within limits — of size, of nesting, of how much it holds — and converted to plain data that
 * carries nothing of the file but its values. Nothing in a file is run, fetched or followed outside
 * it.
 */

/**
 * The largest file an import reads, in mebibytes.
 */
export const MAX_IMPORT_MIB: number = 20;

/**
 * The largest file an import reads, in bytes.
 */
export const MAX_IMPORT_BYTES: number = MAX_IMPORT_MIB * 1024 * 1024;

/**
 * A file's text, parsed.
 */
export interface ParsedImport {
  /**
   * Gets the parsed value, copied into plain data.
   */
  readonly root: Untrusted;

  /**
   * Gets the keys a YAML file wrote twice in one mapping, where the later was kept. JSON's parser
   * keeps the later too, without saying, so a JSON file reports none.
   */
  readonly duplicateKeys: readonly string[];
}

/**
 * Parses YAML into plain data.
 * @param text The text.
 * @returns Returns the parsed file.
 */
function parseYaml(text: string): ParsedImport {
  const document: YamlDocument = readYamlDocument(text);
  return { root: sanitize(document.value), duplicateKeys: document.duplicateKeys };
}

/**
 * Parses a file's text as JSON or, failing that, as YAML.
 * @param text The text.
 * @returns Returns the parsed file.
 * @throws {@link ImportError} With `invalid` when it is neither, or `too-complex`.
 */
export function parseImport(text: string): ParsedImport {
  const trimmed: string = text.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { root: sanitize(JSON.parse(trimmed) as unknown), duplicateKeys: [] };
    } catch (error: unknown) {
      if (error instanceof ImportError) {
        throw error;
      }
      // Flow-style YAML starts with a brace too, and a comment is not JSON.
      try {
        return parseYaml(trimmed);
      } catch (yamlError: unknown) {
        if (yamlError instanceof ImportError && yamlError.code === 'too-complex') {
          throw yamlError;
        }
        throw new ImportError('invalid', error instanceof Error ? error.message : String(error));
      }
    }
  }
  return parseYaml(trimmed);
}

/**
 * Converts a parsed file, by what it turns out to be.
 * @param root The parsed file.
 * @param fileName The file's name, which names what a file without a name of its own becomes.
 * @returns Returns the import.
 * @throws {@link ImportError} With `not-recognised` for a file of no kind read here, or
 * `unsupported-version`.
 */
export function convertImport(root: Untrusted, fileName: string): ApiImportResult {
  if (isOpenCollection(root)) {
    return importOpenCollection(root);
  }
  if (isOpenApi(root) || isSwagger(root)) {
    return importOpenApi(root);
  }
  if (isPostmanCollection(root)) {
    return importPostmanCollection(root);
  }
  if (isPostmanEnvironment(root)) {
    return importPostmanEnvironment(root);
  }
  if (isInsomniaExport(root)) {
    return importInsomnia(root);
  }
  if (isInsomnia5(root)) {
    throw new ImportError('unsupported-version', 'Insomnia 5');
  }
  if (isHar(root)) {
    return importHar(root, fileName);
  }
  if (isOpenCollectionRequest(root)) {
    return importOpenCollectionRequest(root, fileName);
  }
  throw new ImportError('not-recognised');
}

/**
 * Converts a file's text.
 * @param text The text.
 * @param fileName The file's name.
 * @returns Returns how the import ended.
 */
export function importText(text: string, fileName: string): ApiImportOutcome {
  try {
    const parsed: ParsedImport = parseImport(text);
    const result: ApiImportResult = convertImport(parsed.root, fileName);
    const duplicates: readonly ApiImportNote[] = parsed.duplicateKeys.map(
      (key: string): ApiImportNote => ({ code: 'duplicate-key', where: '', detail: key }),
    );
    return {
      kind: 'imported',
      result:
        duplicates.length === 0 ? result : { ...result, notes: [...duplicates, ...result.notes] },
    };
  } catch (error: unknown) {
    return failure(error);
  }
}

/**
 * Turns an error into a failed outcome.
 * @param error The error.
 * @returns Returns the outcome.
 */
function failure(error: unknown): ApiImportOutcome {
  if (error instanceof ImportError) {
    return { kind: 'failed', code: error.code, detail: error.detail };
  }
  // A stack overflow, or anything else unforeseen, is the file being too much for the reader.
  if (error instanceof RangeError) {
    return { kind: 'failed', code: 'too-complex', detail: error.message };
  }
  return {
    kind: 'failed',
    code: 'invalid',
    detail: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Reads a file, no more than {@link MAX_IMPORT_BYTES} of it, and converts it.
 * @param path The file's absolute path, as the user chose it.
 * @returns Returns how the import ended.
 */
export async function importFile(path: string): Promise<ApiImportOutcome> {
  let handle: FileHandle;
  try {
    handle = await open(path, 'r');
  } catch (error: unknown) {
    return {
      kind: 'failed',
      code: 'unreadable',
      detail: error instanceof Error ? error.message : '',
    };
  }
  try {
    const size: number = (await handle.stat()).size;
    if (size > MAX_IMPORT_BYTES) {
      return { kind: 'failed', code: 'too-large', detail: String(MAX_IMPORT_MIB) };
    }
    // Room for one byte past the limit, so a file that grew after its size was taken is still
    // refused rather than read cut short.
    const buffer: Buffer = Buffer.allocUnsafe(MAX_IMPORT_BYTES + 1);
    let read: number = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
      if (bytesRead === 0) {
        break;
      }
      read += bytesRead;
      if (read >= buffer.length) {
        break;
      }
    }
    if (read > MAX_IMPORT_BYTES) {
      return { kind: 'failed', code: 'too-large', detail: String(MAX_IMPORT_MIB) };
    }
    const text: string = new TextDecoder('utf-8').decode(buffer.subarray(0, read));
    return importText(text, basename(path));
  } catch (error: unknown) {
    return failure(error);
  } finally {
    await handle.close();
  }
}
