import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  BOARD_CONFIG_SIZE_LIMIT,
  type BoardConfigRead,
  DEFAULT_BOARD_CONFIG_READ,
  parseBoardConfig,
  STUDIO_BOARD_FILE,
  tooLarge,
} from '@shared/api/board-config';
import { STUDIO_DIR } from '@shared/api/studio';
import { logger } from '../logger';

/**
 * Reads a workspace's committed board settings, `.studio/board.json` (#1680), for the Board panel and
 * for the agents' board tools. The file comes with the repository, so it is read as untrusted input:
 * only a plain file (not a link, which could point anywhere), and never more than
 * {@link BOARD_CONFIG_SIZE_LIMIT} bytes of it. A missing file reads as Studio's defaults; any other
 * problem reads as Studio's defaults with the problem named. Never throws.
 * @param root The workspace's root folder, already known to be one the caller may read.
 * @returns Returns the settings to use, and any problem with the file.
 */
export async function readBoardConfigFile(root: string): Promise<BoardConfigRead> {
  const file: string = path.join(root, STUDIO_DIR, STUDIO_BOARD_FILE);
  try {
    const stats: Stats = await fs.lstat(file);
    if (!stats.isFile()) {
      return { config: {}, problem: 'It must be a plain file, not a link or a folder.' };
    }
    if (stats.size > BOARD_CONFIG_SIZE_LIMIT) {
      return tooLarge();
    }
    const text: string | null = await readCapped(file);
    return text === null ? tooLarge() : parseBoardConfig(text);
  } catch (error: unknown) {
    if (isMissing(error)) {
      return DEFAULT_BOARD_CONFIG_READ;
    }
    logger.warn('board-config', `Could not read ${file}`, error);
    return { config: {}, problem: 'It could not be read.' };
  }
}

/**
 * Reads a file's text, but no more than the limit: it may have grown since its size was read.
 * @param file The file.
 * @returns Returns its text, or null when it holds more than the limit.
 */
async function readCapped(file: string): Promise<string | null> {
  const handle: fs.FileHandle = await fs.open(file, 'r');
  try {
    const buffer: Buffer = Buffer.alloc(BOARD_CONFIG_SIZE_LIMIT + 1);
    const read: fs.FileReadResult<Buffer> = await handle.read(buffer, 0, buffer.length, 0);
    return read.bytesRead > BOARD_CONFIG_SIZE_LIMIT
      ? null
      : buffer.toString('utf8', 0, read.bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Determines whether a read failed because the file, or its folder, does not exist.
 * @param error The failure.
 * @returns Returns true when it did.
 */
function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
