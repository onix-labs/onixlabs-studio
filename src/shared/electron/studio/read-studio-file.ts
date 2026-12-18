import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, Stats } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { STUDIO_DIR } from '@shared/api/studio';

/**
 * The largest `.studio` file read, bounding what a repository can make the main process read.
 */
export const MAX_STUDIO_FILE_BYTES: number = 1024 * 1024;

/**
 * Describes one read of a `.studio` file.
 *
 * - `read`: the file was read; `text` holds it.
 * - `missing`: there is no such file.
 * - `refused`: the file, or its `.studio` folder, is a link or not a plain file, or the file is larger
 *   than {@link MAX_STUDIO_FILE_BYTES}. Treated as no file: a repository chose to make it so.
 * - `failed`: it could not be read just now (a write in progress, an I/O error), which is not the same
 *   as the repository having changed it.
 */
export type StudioFileRead =
  | { readonly kind: 'read'; readonly text: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed' };

/**
 * Reads a file in a workspace's `.studio` folder the way every reader of committed `.studio` files
 * should (#1167): only a plain file of at most {@link MAX_STUDIO_FILE_BYTES} in a plain `.studio` folder.
 * Neither is followed if it is a link, so a committed `.studio/workspace.json -> /dev/zero`, or a
 * `.studio` pointing elsewhere, reads as refused rather than being read. Both are checked with `lstat`
 * before opening (Windows has no `O_NOFOLLOW`), and the file again on the open descriptor, so it cannot
 * be swapped between the check and the read.
 * @param root The workspace root.
 * @param file The file's name in `.studio`.
 * @returns Returns what the read found.
 */
export function readStudioFile(root: string, file: string): StudioFileRead {
  if (!isAbsolute(root)) {
    return { kind: 'refused' };
  }
  return readBoundedFile(join(root, STUDIO_DIR, file));
}

/**
 * Reads a file in a `.studio` folder by its full path, with the same checks as {@link readStudioFile}.
 * @param path The file's absolute path; its folder is the `.studio` folder checked.
 * @returns Returns what the read found.
 */
export function readBoundedFile(path: string): StudioFileRead {
  const folder: Stats | undefined = lstatOrUndefined(dirname(path));
  if (folder === undefined) {
    return { kind: 'missing' };
  }
  if (!folder.isDirectory()) {
    return { kind: 'refused' };
  }
  const before: Stats | undefined = lstatOrUndefined(path);
  if (before === undefined) {
    return { kind: 'missing' };
  }
  if (!before.isFile() || before.size > MAX_STUDIO_FILE_BYTES) {
    return { kind: 'refused' };
  }
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stats: Stats = fstatSync(descriptor);
    if (
      !stats.isFile() ||
      stats.size > MAX_STUDIO_FILE_BYTES ||
      stats.ino !== before.ino ||
      stats.dev !== before.dev
    ) {
      return { kind: 'refused' };
    }
    const buffer: Buffer = Buffer.alloc(stats.size);
    const read: number = readSync(descriptor, buffer, 0, stats.size, 0);
    return { kind: 'read', text: buffer.toString('utf8', 0, read) };
  } catch (error: unknown) {
    const code: unknown =
      typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    // Why: ELOOP is what `O_NOFOLLOW` answers for a link put there after the check.
    return code === 'ENOENT'
      ? { kind: 'missing' }
      : code === 'ELOOP'
        ? { kind: 'refused' }
        : { kind: 'failed' };
  } finally {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
  }
}

/**
 * Reads a path's own status, not following a link.
 * @param path The path.
 * @returns Returns its status, or undefined when there is nothing there (or it cannot be read).
 */
function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}
