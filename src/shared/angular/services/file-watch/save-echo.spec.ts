import { BinaryChunk } from '@shared/api/workspace-channels';
import { FileStamp, SaveEcho, stampFromBytes } from './save-echo';

/**
 * The stamp of the fake file before anything changes it.
 */
const STAMP: FileStamp = { size: 3, modified: 1, changed: 1, inode: 7 };

describe('SaveEcho (#1597)', () => {
  let stamp: FileStamp | null;
  let reading: Promise<FileStamp | null> | null;
  let echo: SaveEcho;

  beforeEach(() => {
    stamp = STAMP;
    reading = null;
    echo = new SaveEcho((): Promise<FileStamp | null> => reading ?? Promise.resolve(stamp));
  });

  it('isEcho_beforeAnySave_isNever', async () => {
    expect(await echo.isEcho()).toBe(false);
  });

  it('isEcho_afterASave_tellsItsEchoFromALaterWrite_andReportsEachChangeOnce', async () => {
    await echo.saving(Promise.resolve(true));

    expect(await echo.isEcho()).toBe(true);
    stamp = { ...STAMP, modified: 2 };
    expect(await echo.isEcho()).toBe(false);
    expect(await echo.isEcho()).toBe(true);
    stamp = { ...STAMP, size: 4, modified: 2 };
    expect(await echo.isEcho()).toBe(false);
  });

  it('isEcho_whenAnotherProgramReplacesTheFileWithinOneModifiedTimeTick_isNot', async () => {
    await echo.saving(Promise.resolve(true));

    stamp = { ...STAMP, changed: 2, inode: 8 };

    expect(await echo.isEcho()).toBe(false);
  });

  it('isEcho_whenASaveBeginsWhileTheFileIsStamped_asksAgainOnceTheSaveIsStamped', async () => {
    await echo.saving(Promise.resolve(true));
    let finishReading!: (half: FileStamp) => void;
    reading = new Promise<FileStamp | null>((resolve: (half: FileStamp) => void): void => {
      finishReading = resolve;
    });
    const asked: Promise<boolean> = echo.isEcho();
    await Promise.resolve();

    let finishWriting!: (written: boolean) => void;
    const saved: Promise<boolean> = echo.saving(
      new Promise<boolean>((resolve: (written: boolean) => void): void => {
        finishWriting = resolve;
      }),
    );
    // The stamp read mid-save sees a half-written file.
    reading = null;
    finishReading({ ...STAMP, size: 1, modified: 2 });
    stamp = { ...STAMP, size: 5, modified: 3 };
    finishWriting(true);

    expect(await saved).toBe(true);
    expect(await asked).toBe(true);
  });

  it('isEcho_afterAFailedSave_isNever', async () => {
    await echo.saving(Promise.resolve(false));

    expect(await echo.isEcho()).toBe(false);
  });

  it('isEcho_whenTheFileCannotBeRead_isNever', async () => {
    await echo.saving(Promise.resolve(true));
    stamp = null;

    expect(await echo.isEcho()).toBe(false);
  });

  it('stampFromBytes_readsTheSizeAndModifiedTime_orNullWhenTheReadFails', async () => {
    const chunk: BinaryChunk = {
      size: 9,
      modified: 5,
      changed: 6,
      inode: 7,
      offset: 0,
      bytes: new Uint8Array(1),
    };

    expect(await stampFromBytes((): Promise<BinaryChunk> => Promise.resolve(chunk))()).toEqual({
      size: 9,
      modified: 5,
      changed: 6,
      inode: 7,
    });
    expect(
      await stampFromBytes((): Promise<BinaryChunk> => Promise.reject(new Error('gone')))(),
    ).toBeNull();
  });
});
