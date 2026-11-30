import { BinaryChunk } from '@shared/api/workspace-channels';
import { FileStamp, SaveEcho, stampFromBytes } from './save-echo';

describe('SaveEcho (#1597)', () => {
  let stamp: FileStamp | null;
  let echo: SaveEcho;

  beforeEach(() => {
    stamp = { size: 3, modified: 1 };
    echo = new SaveEcho((): Promise<FileStamp | null> => Promise.resolve(stamp));
  });

  it('isEcho_beforeAnySave_isNever', async () => {
    expect(await echo.isEcho()).toBe(false);
  });

  it('isEcho_afterASave_tellsItsEchoFromALaterWrite_andReportsEachChangeOnce', async () => {
    await echo.saving(Promise.resolve(true));

    expect(await echo.isEcho()).toBe(true);
    stamp = { size: 3, modified: 2 };
    expect(await echo.isEcho()).toBe(false);
    expect(await echo.isEcho()).toBe(true);
    stamp = { size: 4, modified: 2 };
    expect(await echo.isEcho()).toBe(false);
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
    const chunk: BinaryChunk = { size: 9, modified: 5, offset: 0, bytes: new Uint8Array(1) };

    expect(await stampFromBytes((): Promise<BinaryChunk> => Promise.resolve(chunk))()).toEqual({
      size: 9,
      modified: 5,
    });
    expect(
      await stampFromBytes((): Promise<BinaryChunk> => Promise.reject(new Error('gone')))(),
    ).toBeNull();
  });
});
