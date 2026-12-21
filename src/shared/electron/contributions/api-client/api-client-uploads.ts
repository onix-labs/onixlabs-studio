import { constants } from 'node:fs';
import { open, realpath, stat, type FileHandle } from 'node:fs/promises';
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
 * file is read only if the user chose it in main's own dialog, for that document, now or on an earlier
 * launch. That keeps a request from carrying `~/.ssh/id_rsa` off to a server because a file said so.
 *
 * What the user chose is pinned when they choose it: the file's real path and its identity (device and
 * inode). A file that is later swapped — for a link to a key, say, by a `git pull` — is a different
 * file, and is refused until the user chooses it again.
 */

/**
 * The most chosen files remembered; the oldest are forgotten first beyond it.
 */
const MAX_GRANTS: number = 1000;

/**
 * How a file to send is opened: read-only, never through a link (where the platform can say so), and
 * without waiting on a FIFO that has no writer.
 */
const UPLOAD_OPEN_FLAGS: number =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Raised when a request names a file the user didn't choose for its document, so it isn't read.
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
 * Raised when a file the user chose is no longer the file they chose: replaced, moved or made a link.
 */
export class UploadChangedError extends Error {
  /**
   * Initializes a new instance of the {@link UploadChangedError} class.
   * @param path The file.
   */
  public constructor(public readonly path: string) {
    super(
      `Not sent: ${fileNameOf(path)} has changed since you chose it. Choose it again to send it.`,
    );
    this.name = 'UploadChangedError';
  }
}

/**
 * Defines a file the user chose to send, pinned as it was when they chose it.
 */
export interface UploadGrant {
  /**
   * Gets the document it was chosen for: its `.api.json` path, or `untitled:` and its id.
   */
  readonly scope: string;

  /**
   * Gets the path a request names it by: the one the dialog gave.
   */
  readonly path: string;

  /**
   * Gets its real path, every link resolved, which is what is opened.
   */
  readonly real: string;

  /**
   * Gets the device it is on, written out whole: a 64-bit number doesn't fit a JavaScript number.
   */
  readonly dev: string;

  /**
   * Gets its inode, written out whole, as {@link dev} is.
   */
  readonly ino: string;
}

/**
 * Pins a file as it is now: its real path, device and inode.
 * @param path The file the dialog gave.
 * @returns Returns a promise resolving the real path and identity.
 */
export async function identify(path: string): Promise<Pick<UploadGrant, 'real' | 'dev' | 'ino'>> {
  const real: string = await realpath(path);
  const stats: { dev: bigint; ino: bigint } = await stat(real, { bigint: true });
  return { real, dev: stats.dev.toString(), ino: stats.ino.toString() };
}

/**
 * Reads a grant kept in the profile, dropping anything that isn't one.
 * @param value The grant as read.
 * @returns Returns the grant, or undefined.
 */
function sanitizeGrant(value: unknown): UploadGrant | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const grant: Record<string, unknown> = value as Record<string, unknown>;
  return typeof grant['scope'] === 'string' &&
    typeof grant['path'] === 'string' &&
    typeof grant['real'] === 'string' &&
    typeof grant['dev'] === 'string' &&
    typeof grant['ino'] === 'string'
    ? {
        scope: grant['scope'],
        path: grant['path'],
        real: grant['real'],
        dev: grant['dev'],
        ino: grant['ino'],
      }
    : undefined;
}

/**
 * Represents the files the user chose to send, by the document they chose them for, remembered across
 * launches in a file in the profile so a saved request goes on working after a restart. Only where the
 * files are and what they were is kept: never what is in them.
 */
export class ApiUploadGrants {
  /**
   * Holds the grants once read, oldest first, or null until they are.
   */
  private grants: UploadGrant[] | null = null;

  /**
   * Initializes a new instance of the {@link ApiUploadGrants} class.
   * @param file The file the grants are kept in.
   */
  public constructor(private readonly file: SecretFile) {}

  /**
   * Finds what the user chose a file as, for a document.
   * @param scope The document.
   * @param path The file, as the request names it.
   * @returns Returns a promise resolving the grant, or undefined when they didn't choose it for it.
   */
  public async find(scope: string, path: string): Promise<UploadGrant | undefined> {
    return (await this.load()).find(
      (grant: UploadGrant): boolean => grant.scope === scope && grant.path === path,
    );
  }

  /**
   * Records that the user chose a file for a document, as it is now.
   * @param grant The file, pinned, and the document.
   * @returns Returns a promise resolving once recorded.
   */
  public async grant(grant: UploadGrant): Promise<void> {
    const grants: UploadGrant[] = (await this.load()).filter(
      (kept: UploadGrant): boolean => kept.scope !== grant.scope || kept.path !== grant.path,
    );
    grants.push(grant);
    this.grants = grants.slice(Math.max(0, grants.length - MAX_GRANTS));
    await this.file.write(Buffer.from(JSON.stringify(this.grants), 'utf8'));
  }

  /**
   * Reads the grants, once. A file that can't be read is taken for none: the user chooses the file
   * again, which is all that is lost. Grants from a build that kept bare paths are dropped the same way.
   * @returns Returns a promise resolving the grants.
   */
  private async load(): Promise<UploadGrant[]> {
    if (this.grants !== null) {
      return this.grants;
    }
    let grants: UploadGrant[] = [];
    const data: Buffer | null = await this.file.read();
    if (data !== null) {
      try {
        const parsed: unknown = JSON.parse(data.toString('utf8'));
        grants = Array.isArray(parsed)
          ? parsed
              .map(sanitizeGrant)
              .filter((grant: UploadGrant | undefined): grant is UploadGrant => grant !== undefined)
          : [];
      } catch {
        // Unreadable: none, as above.
      }
    }
    this.grants = grants;
    return grants;
  }
}

/**
 * Reads a file the user chose: its real path, never through a link, and only while it is still the
 * file they chose (the same device and inode); an ordinary file only, and only up to a number of
 * bytes, past which the send is refused rather than the file cut.
 * @param grant The file as the user chose it.
 * @param budget The most bytes it may have.
 * @returns Returns a promise resolving the file's bytes.
 * @throws {UploadChangedError} When it is no longer the file chosen.
 * @throws {Error} When it isn't an ordinary file, or is over the budget.
 */
export async function readUploadFile(grant: UploadGrant, budget: number): Promise<Buffer> {
  let handle: FileHandle | undefined;
  try {
    try {
      handle = await open(grant.real, UPLOAD_OPEN_FLAGS);
    } catch {
      // Gone, or now a link: either way not what was chosen.
      throw new UploadChangedError(grant.path);
    }
    const stats: { isFile(): boolean; size: bigint; dev: bigint; ino: bigint } = await handle.stat({
      bigint: true,
    });
    if (stats.dev.toString() !== grant.dev || stats.ino.toString() !== grant.ino) {
      throw new UploadChangedError(grant.path);
    }
    if (!stats.isFile()) {
      throw new Error(`${fileNameOf(grant.path)} isn't a file that can be sent`);
    }
    if (stats.size > BigInt(budget)) {
      throw new Error(
        `Not sent: the files add up to more than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB, the most a request sends`,
      );
    }
    const size: number = Number(stats.size);
    const buffer: Buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle?.close();
  }
}

/**
 * Reads a file the user chose, as {@link readUploadFile} does.
 */
export type UploadReader = (grant: UploadGrant, budget: number) => Promise<Buffer>;

/**
 * Builds the body of an upload: one file's bytes, or a multipart form of its text fields and files, as
 * the HTML standard writes one. Every file must be one the user chose for the upload's document, and
 * together they must fit in {@link MAX_UPLOAD_BYTES}.
 * @param upload The upload, already checked to be one.
 * @param grants The files the user chose.
 * @param read Reads a file; from disk by default.
 * @returns Returns a promise resolving the body.
 * @throws {UploadNotChosenError} When a file wasn't chosen by the user for the document.
 */
export async function uploadBody(
  upload: ResolvedUpload,
  grants: Pick<ApiUploadGrants, 'find'>,
  read: UploadReader = readUploadFile,
): Promise<Buffer> {
  const chosen: Map<string, UploadGrant> = new Map<string, UploadGrant>();
  for (const path of uploadPaths(upload)) {
    const grant: UploadGrant | undefined = await grants.find(upload.scope, path);
    if (grant === undefined) {
      throw new UploadNotChosenError(path);
    }
    chosen.set(path, grant);
  }
  const grantOf: (path: string) => UploadGrant = (path: string): UploadGrant =>
    // Every path the upload reads was found above, or it threw.
    chosen.get(path)!;
  if (upload.kind === 'file') {
    return read(grantOf(upload.path), MAX_UPLOAD_BYTES);
  }
  let budget: number = MAX_UPLOAD_BYTES;
  const chunks: Buffer[] = [];
  for (const part of upload.parts) {
    chunks.push(Buffer.from(partHead(upload.boundary, part), 'utf8'));
    const content: Buffer =
      'path' in part ? await read(grantOf(part.path), budget) : Buffer.from(part.value, 'utf8');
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
