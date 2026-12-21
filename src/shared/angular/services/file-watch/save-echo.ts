import { BinaryChunk } from '@shared/api/workspace-channels';

/**
 * Describes a file as it stands on disk: its size, when it was last modified and changed, and its
 * inode. A write by another program moves at least one of them, even within one tick of a coarse
 * modified-time clock when it replaces the file by a rename.
 */
export interface FileStamp {
  /**
   * Gets the file's size, in bytes.
   */
  readonly size: number;

  /**
   * Gets when the file was last modified, in milliseconds since the epoch.
   */
  readonly modified: number;

  /**
   * Gets when the file's metadata last changed, in milliseconds since the epoch.
   */
  readonly changed: number;

  /**
   * Gets the file's inode.
   */
  readonly inode: number;
}

/**
 * Reads the stamp of a document's file, or null when it cannot be read.
 */
export type FileStampReader = () => Promise<FileStamp | null>;

/**
 * Tells the watch echo of a document's own save from someone else's change to its file, for documents
 * whose file is not text to compare (images and binary files). It stamps the file once each save is
 * written and asks again when the watch fires: the same stamp is the save echoing, a new one is a real
 * change. A fixed time window would drop a real change made soon after a save (#1597).
 */
export class SaveEcho {
  /**
   * Holds the stamp the file was last known by since a save, or null before the first save, when any
   * change is someone else's.
   */
  private known: Promise<FileStamp | null> | null = null;

  /**
   * Initializes a new instance of the {@link SaveEcho} class.
   * @param stampOf Reads the stamp of the document's file.
   */
  public constructor(private readonly stampOf: FileStampReader) {}

  /**
   * Notes a save of the document's file, stamping the file once the write ends. A watch firing while
   * the write is under way waits for that stamp.
   * @param write The write, already started.
   * @returns Returns the write's own result.
   */
  public saving(write: Promise<boolean>): Promise<boolean> {
    const before: Promise<FileStamp | null> | null = this.known;
    const unchanged: () => Promise<FileStamp | null> = (): Promise<FileStamp | null> =>
      before ?? Promise.resolve(null);
    this.known = write.then(
      (written: boolean): Promise<FileStamp | null> => (written ? this.stampOf() : unchanged()),
      unchanged,
    );
    return write;
  }

  /**
   * Determines whether the file is as the document last wrote or saw it, so a watch notification is
   * the echo of its own save rather than a change. The file's stamp now becomes the one known, so the
   * same change is not reported twice. Before the first save, every notification is a change.
   * @returns Returns true when the file is unchanged since the document last wrote or saw it.
   */
  public async isEcho(): Promise<boolean> {
    const known: Promise<FileStamp | null> | null = this.known;
    if (known === null) {
      return false;
    }
    const current: Promise<FileStamp | null> = known.then((): Promise<FileStamp | null> =>
      this.stampOf(),
    );
    this.known = current;
    const [before, now] = await Promise.all([known, current]);
    if (this.known !== current) {
      // A save began while the file was being stamped, so the stamp may be of a half-written file:
      // ask again once that save is stamped.
      return this.isEcho();
    }
    return before !== null && now !== null && sameStamp(before, now);
  }
}

/**
 * Determines whether two stamps describe the same file, unchanged.
 * @param left The one stamp.
 * @param right The other stamp.
 * @returns Returns true when every part of the stamps matches.
 */
function sameStamp(left: FileStamp, right: FileStamp): boolean {
  return (
    left.size === right.size &&
    left.modified === right.modified &&
    left.changed === right.changed &&
    left.inode === right.inode
  );
}

/**
 * Reads a file's stamp through a byte reader, the one call that answers it.
 * @param read Reads a window of the file's bytes.
 * @returns Returns a reader of the file's stamp.
 */
export function stampFromBytes(read: () => Promise<BinaryChunk | null>): FileStampReader {
  return async (): Promise<FileStamp | null> => {
    const chunk: BinaryChunk | null = await read().catch((): null => null);
    return chunk === null
      ? null
      : { size: chunk.size, modified: chunk.modified, changed: chunk.changed, inode: chunk.inode };
  };
}
