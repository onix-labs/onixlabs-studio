import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import {
  contentTypeForFile,
  fileNameOf,
  MAX_UPLOAD_BYTES,
  multipartName,
  type ResolvedUpload,
  type ResolvedUploadPart,
  uploadPaths,
} from '@shared/api/api-client-bytes';
import type { SecretFile } from './api-client-passphrases';

/**
 * Reading the files a request sends (#1672). The renderer names a file only by its path, and a path
 * from the renderer — or from a collection file someone sent, or from the agent — is never enough: a
 * file is read only if the user chose it in main's own dialog, now or on an earlier launch. That keeps
 * a request from carrying `~/.ssh/id_rsa` off to a server because a file said so.
 */

/**
 * The most chosen files remembered; the oldest are forgotten first beyond it.
 */
const MAX_GRANTS: number = 1000;

/**
 * How a file to send is opened: read-only, and without waiting on a FIFO that has no writer.
 */
const UPLOAD_OPEN_FLAGS: number = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

/**
 * Raised when a request names a file the user didn't choose, so it isn't read.
 */
export class UploadNotChosenError extends Error {
  /**
   * Initializes a new instance of the {@link UploadNotChosenError} class.
   * @param path The file.
   */
  public constructor(public readonly path: string) {
    super(
      `Not sent: Studio only sends a file you chose with Choose File. Choose ${fileNameOf(path)} again to send it.`,
    );
    this.name = 'UploadNotChosenError';
  }
}

/**
 * Represents the files the user chose to send, remembered across launches in a file in the profile so
 * a saved request goes on working after a restart. Only paths are kept: never what is in the files.
 */
export class ApiUploadGrants {
  /**
   * Holds the chosen paths once read, oldest first, or null until they are.
   */
  private paths: string[] | null = null;

  /**
   * Initializes a new instance of the {@link ApiUploadGrants} class.
   * @param file The file the paths are kept in.
   */
  public constructor(private readonly file: SecretFile) {}

  /**
   * Determines whether the user chose a file.
   * @param path The file's absolute path.
   * @returns Returns a promise resolving true when they did.
   */
  public async has(path: string): Promise<boolean> {
    return (await this.load()).includes(path);
  }

  /**
   * Records that the user chose a file.
   * @param path The file's absolute path.
   * @returns Returns a promise resolving once recorded.
   */
  public async grant(path: string): Promise<void> {
    const paths: string[] = (await this.load()).filter((kept: string): boolean => kept !== path);
    paths.push(path);
    this.paths = paths.slice(Math.max(0, paths.length - MAX_GRANTS));
    await this.file.write(Buffer.from(JSON.stringify(this.paths), 'utf8'));
  }

  /**
   * Reads the chosen paths, once. A file that can't be read is taken for none: the user chooses the
   * file again, which is all that is lost.
   * @returns Returns a promise resolving the paths.
   */
  private async load(): Promise<string[]> {
    if (this.paths !== null) {
      return this.paths;
    }
    let paths: string[] = [];
    const data: Buffer | null = await this.file.read();
    if (data !== null) {
      try {
        const parsed: unknown = JSON.parse(data.toString('utf8'));
        paths = Array.isArray(parsed)
          ? parsed.filter((item: unknown): item is string => typeof item === 'string')
          : [];
      } catch {
        // Unreadable: none, as above.
      }
    }
    this.paths = paths;
    return paths;
  }
}

/**
 * Reads a file to send: an ordinary file only — not a folder, a device or a FIFO — and only up to a
 * number of bytes, past which the send is refused rather than the file cut.
 * @param path The file's absolute path.
 * @param budget The most bytes it may have.
 * @returns Returns a promise resolving the file's bytes.
 * @throws {Error} When it isn't an ordinary file, or is over the budget.
 */
export async function readUploadFile(path: string, budget: number): Promise<Buffer> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, UPLOAD_OPEN_FLAGS);
    const stats: { isFile(): boolean; size: number } = await handle.stat();
    if (!stats.isFile()) {
      throw new Error(`${fileNameOf(path)} isn't a file that can be sent`);
    }
    if (stats.size > budget) {
      throw new Error(
        `Not sent: the files add up to more than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB, the most a request sends`,
      );
    }
    const buffer: Buffer = Buffer.alloc(stats.size);
    const { bytesRead } = await handle.read(buffer, 0, stats.size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle?.close();
  }
}

/**
 * Reads a file, as {@link readUploadFile} does.
 */
export type UploadReader = (path: string, budget: number) => Promise<Buffer>;

/**
 * Builds the body of an upload: one file's bytes, or a multipart form of its text fields and files, as
 * the HTML standard writes one. Every file must be one the user chose, and together they must fit in
 * {@link MAX_UPLOAD_BYTES}.
 * @param upload The upload, already checked to be one.
 * @param grants The files the user chose.
 * @param read Reads a file; from disk by default.
 * @returns Returns a promise resolving the body.
 * @throws {UploadNotChosenError} When a file wasn't chosen by the user.
 */
export async function uploadBody(
  upload: ResolvedUpload,
  grants: Pick<ApiUploadGrants, 'has'>,
  read: UploadReader = readUploadFile,
): Promise<Buffer> {
  for (const path of uploadPaths(upload)) {
    if (!(await grants.has(path))) {
      throw new UploadNotChosenError(path);
    }
  }
  if (upload.kind === 'file') {
    return read(upload.path, MAX_UPLOAD_BYTES);
  }
  let budget: number = MAX_UPLOAD_BYTES;
  const chunks: Buffer[] = [];
  for (const part of upload.parts) {
    chunks.push(Buffer.from(partHead(upload.boundary, part), 'utf8'));
    const content: Buffer =
      'path' in part ? await read(part.path, budget) : Buffer.from(part.value, 'utf8');
    budget -= content.byteLength;
    chunks.push(content, Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${upload.boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

/**
 * Writes a multipart part's boundary line and headers: its field name and, for a file, its file name
 * and type.
 * @param boundary The boundary.
 * @param part The part.
 * @returns Returns the text that goes before the part's content.
 */
function partHead(boundary: string, part: ResolvedUploadPart): string {
  const disposition: string = `Content-Disposition: form-data; name="${multipartName(part.name)}"`;
  const file: string =
    'path' in part
      ? `; filename="${multipartName(fileNameOf(part.path))}"\r\nContent-Type: ${contentTypeForFile(part.path)}`
      : '';
  return `--${boundary}\r\n${disposition}${file}\r\n\r\n`;
}
