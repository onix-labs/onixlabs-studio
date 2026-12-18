import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  BOARD_CONFIG_SIZE_LIMIT,
  type BoardConfigRead,
  type BoardProjectConfig,
  DEFAULT_BOARD_CONFIG_READ,
  parseBoardConfig,
  STUDIO_BOARD_FILE,
  tooLarge,
} from '@shared/api/board-config';
import { STUDIO_DIR } from '@shared/api/studio';
import { logger } from '../logger';

/**
 * What is read of a file that is not a plain one inside the workspace.
 */
const NOT_A_PLAIN_FILE: BoardConfigRead = {
  config: {},
  problem: 'It must be a plain file in the workspace, not a link, a folder or a device.',
};

/**
 * How the file is opened: read only; never through a link (where the platform can refuse one); and
 * without waiting, so a FIFO planted in its place cannot hold the read for ever.
 */
const OPEN_FLAGS: number =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Reads a workspace's committed board settings, `.studio/board.json` (#1680), for the Board panel and
 * for the agents' board tools. The file comes with the repository, so it is read as untrusted input:
 * only a plain file inside the workspace — neither it nor the `.studio` folder may be a link, and its
 * real path must lie under the workspace's real path — and never more than
 * {@link BOARD_CONFIG_SIZE_LIMIT} bytes of it. What is checked is the file actually opened, so swapping
 * it for a link or a FIFO between the checks and the read gains nothing. A missing file reads as
 * Studio's defaults; any other problem reads as Studio's defaults with the problem named. Never throws.
 * @param root The workspace's root folder, already known to be one the caller may read.
 * @returns Returns the settings to use, and any problem with the file.
 */
export async function readBoardConfigFile(root: string): Promise<BoardConfigRead> {
  const folder: string = path.join(root, STUDIO_DIR);
  const file: string = path.join(folder, STUDIO_BOARD_FILE);
  try {
    if (!(await isConfined(root, folder, file))) {
      return NOT_A_PLAIN_FILE;
    }
    return await readOpened(file);
  } catch (error: unknown) {
    if (isMissing(error)) {
      return DEFAULT_BOARD_CONFIG_READ;
    }
    if (isLink(error)) {
      return NOT_A_PLAIN_FILE;
    }
    logger.warn('board-config', `Could not read ${file}`, error);
    return { config: {}, problem: 'It could not be read.' };
  }
}

/**
 * Links a workspace's board to a project on the host, or unlinks it (#1681), in its committed
 * `.studio/board.json`: the file's `project` setting is set, or removed, and the rest of it kept as it
 * was. A file that is missing is made; one that cannot be used as it stands is left alone, since writing
 * it would mean guessing what the team meant. The folder and file are checked as a read checks them,
 * and the file is written whole through a temporary file beside it, so a crash never leaves half of it.
 * @param root The workspace's root folder, already known to be one the caller may write.
 * @param project The project, or null to unlink the board.
 * @returns Returns null once written, or what kept it from being written, in a sentence.
 */
export async function writeBoardProject(
  root: string,
  project: BoardProjectConfig | null,
): Promise<string | null> {
  const folder: string = path.join(root, STUDIO_DIR);
  const file: string = path.join(folder, STUDIO_BOARD_FILE);
  try {
    const current: BoardConfigRead = await readBoardConfigFile(root);
    if (current.problem !== undefined) {
      return `.studio/board.json can't be changed until it is fixed: ${current.problem}`;
    }
    await fs.mkdir(folder, { recursive: true });
    if (!(await fs.lstat(folder)).isDirectory()) {
      return NOT_A_PLAIN_FILE.problem ?? null;
    }
    const text: string | null = await fs.readFile(file, 'utf8').catch((error: unknown) => {
      if (isMissing(error)) {
        return null;
      }
      throw error;
    });
    const settings: Record<string, unknown> =
      text === null ? { version: 1 } : (JSON.parse(text) as Record<string, unknown>);
    if (project === null) {
      delete settings['project'];
    } else {
      settings['project'] = {
        owner: project.owner,
        number: project.number,
        ...(project.statuses === undefined ? {} : { statuses: project.statuses }),
      };
    }
    // Made afresh (never through something already there, such as a planted link), then moved over.
    const temporary: string = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    await fs.rename(temporary, file);
    return null;
  } catch (error: unknown) {
    logger.warn('board-config', `Could not write ${file}`, error);
    return '.studio/board.json could not be written.';
  }
}

/**
 * Determines whether the file is where it seems: the `.studio` folder a real folder rather than a link,
 * the file not a link, and its real path under the workspace's real path.
 * @param root The workspace root.
 * @param folder The `.studio` folder.
 * @param file The board settings file.
 * @returns Returns true when it is.
 * @throws {@link Error} When a path cannot be read; a missing one throws `ENOENT`.
 */
async function isConfined(root: string, folder: string, file: string): Promise<boolean> {
  const folderStats: Stats = await fs.lstat(folder);
  if (!folderStats.isDirectory()) {
    return false;
  }
  const fileStats: Stats = await fs.lstat(file);
  if (fileStats.isSymbolicLink()) {
    return false;
  }
  const realRoot: string = await fs.realpath(root);
  const realFile: string = await fs.realpath(file);
  const relative: string = path.relative(realRoot, realFile);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Opens the file and reads it, checking what was opened — a plain file, within the limit — rather than
 * what the path named a moment before.
 * @param file The file.
 * @returns Returns what was read.
 */
async function readOpened(file: string): Promise<BoardConfigRead> {
  const handle: fs.FileHandle = await fs.open(file, OPEN_FLAGS);
  try {
    const stats: Stats = await handle.stat();
    if (!stats.isFile()) {
      return NOT_A_PLAIN_FILE;
    }
    if (stats.size > BOARD_CONFIG_SIZE_LIMIT) {
      return tooLarge();
    }
    // It may have grown since its size was read: read one byte past the limit to know.
    const buffer: Buffer = Buffer.alloc(BOARD_CONFIG_SIZE_LIMIT + 1);
    const read: fs.FileReadResult<Buffer> = await handle.read(buffer, 0, buffer.length, 0);
    return read.bytesRead > BOARD_CONFIG_SIZE_LIMIT
      ? tooLarge()
      : parseBoardConfig(buffer.toString('utf8', 0, read.bytesRead));
  } finally {
    await handle.close();
  }
}

/**
 * Reads a failure's error code.
 * @param error The failure.
 * @returns Returns the code, or undefined when it has none.
 */
function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

/**
 * Determines whether a read failed because the file, or its folder, does not exist.
 * @param error The failure.
 * @returns Returns true when it did.
 */
function isMissing(error: unknown): boolean {
  return codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR';
}

/**
 * Determines whether opening failed because the path had become a link (`O_NOFOLLOW`).
 * @param error The failure.
 * @returns Returns true when it did.
 */
function isLink(error: unknown): boolean {
  return codeOf(error) === 'ELOOP' || codeOf(error) === 'EMLINK';
}

/**
 * Describes what a cached read was of: the file's size and when it last changed, or null when it was
 * missing.
 */
type FileStamp = string | null;

/**
 * Builds a reader of board settings that reads a workspace's file again only when its size or
 * modification time has changed since the last read (#1680): a checkout or an install touches the
 * `.studio` folder's neighbours many times over, and each touch would otherwise open and parse the file.
 * @param read Reads a workspace's settings in full.
 * @returns Returns the reader.
 */
export function cachedBoardConfigReader(
  read: (root: string) => Promise<BoardConfigRead> = readBoardConfigFile,
): (root: string) => Promise<BoardConfigRead> {
  const cache: Map<string, { readonly stamp: FileStamp; readonly read: BoardConfigRead }> = new Map<
    string,
    { readonly stamp: FileStamp; readonly read: BoardConfigRead }
  >();
  return async (root: string): Promise<BoardConfigRead> => {
    const stamp: FileStamp | undefined = await stampOf(root);
    const cached: { readonly stamp: FileStamp; readonly read: BoardConfigRead } | undefined =
      cache.get(root);
    if (stamp !== undefined && cached?.stamp === stamp) {
      return cached.read;
    }
    const fresh: BoardConfigRead = await read(root);
    if (stamp === undefined) {
      cache.delete(root);
    } else {
      cache.set(root, { stamp, read: fresh });
    }
    return fresh;
  };
}

/**
 * Reads the stamp of a workspace's board settings file, without following a link.
 * @param root The workspace root.
 * @returns Returns the stamp, null when the file is missing, or undefined when it cannot be told.
 */
async function stampOf(root: string): Promise<FileStamp | undefined> {
  try {
    const stats: Stats = await fs.lstat(path.join(root, STUDIO_DIR, STUDIO_BOARD_FILE));
    return `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch (error: unknown) {
    return isMissing(error) ? null : undefined;
  }
}
