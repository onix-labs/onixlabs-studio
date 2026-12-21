import { TestBed } from '@angular/core/testing';

import { Bridge } from '@shared/api/bridge';
import { FileChannel, FileInfo, FileTooLarge } from '@shared/api/file-channels';
import { FileSystem } from '../file-system/file-system';
import { FileWatch } from './file-watch';

/**
 * The file the stubbed file-system re-reads when a watched path changes.
 */
const REREAD: FileInfo = {
  path: '/ws/main.ts',
  name: 'main.ts',
  extension: '.ts',
  content: 'reloaded',
};

describe('FileWatch', () => {
  let fileWatch: FileWatch;
  let watched: string[];
  let unwatched: string[];
  let fireChange: (path: string) => void;
  let fireRemoval: (path: string) => void;

  /**
   * Flushes pending microtasks so the asynchronous re-read settles.
   * @returns Returns a promise that resolves after the current task queue drains.
   */
  function flush(): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 0);
    });
  }

  beforeEach(() => {
    watched = [];
    unwatched = [];
    const bridge: Bridge = {
      invoke: <T>(channel: string, ...args: unknown[]): Promise<T> => {
        if (channel === (FileChannel.Watch as string)) {
          watched.push(args[0] as string);
        } else if (channel === (FileChannel.Unwatch as string)) {
          unwatched.push(args[0] as string);
        }
        return Promise.resolve(undefined as T);
      },
      send: (): void => undefined,
      on: (channel: string, listener: (...args: unknown[]) => void): (() => void) => {
        if (channel === (FileChannel.Changed as string)) {
          fireChange = (path: string): void => listener(path);
        }
        if (channel === (FileChannel.Removed as string)) {
          fireRemoval = (path: string): void => listener(path);
        }
        return (): void => undefined;
      },
    };
    (globalThis as unknown as { bridge: Bridge }).bridge = bridge;

    TestBed.configureTestingModule({
      providers: [
        {
          provide: FileSystem,
          useValue: {
            read: (): Promise<FileInfo> => Promise.resolve(REREAD),
            readWithinLimit: (): Promise<FileInfo> => Promise.resolve(REREAD),
          } as unknown as FileSystem,
        },
      ],
    });
    fileWatch = TestBed.inject(FileWatch);
  });

  afterEach(() => {
    delete (globalThis as unknown as { bridge?: unknown }).bridge;
  });

  it('watch_whenFirstSubscriberForPath_bridgesToTheMainWatcher', () => {
    fileWatch.watch('/ws/main.ts', (): void => undefined);

    expect(watched).toEqual(['/ws/main.ts']);
  });

  it('watch_whenSecondSubscriberForSamePath_doesNotBridgeAgain', () => {
    fileWatch.watch('/ws/main.ts', (): void => undefined);
    fileWatch.watch('/ws/main.ts', (): void => undefined);

    expect(watched).toEqual(['/ws/main.ts']);
  });

  it('watch_whenFileChanges_notifiesSubscriberWithTheRereadFile', async () => {
    let received: FileInfo | undefined;
    fileWatch.watch('/ws/main.ts', (info: FileInfo): void => {
      received = info;
    });

    fireChange('/ws/main.ts');
    await flush();

    expect(received).toEqual(REREAD);
  });

  it('dispose_whenLastSubscriberRemoved_stopsWatchingThePath', () => {
    const dispose: () => void = fileWatch.watch('/ws/main.ts', (): void => undefined);

    dispose();

    expect(unwatched).toEqual(['/ws/main.ts']);
  });

  it('dispose_whenOtherSubscribersRemain_keepsWatchingThePath', () => {
    const dispose: () => void = fileWatch.watch('/ws/main.ts', (): void => undefined);
    fileWatch.watch('/ws/main.ts', (): void => undefined);

    dispose();

    expect(unwatched).toEqual([]);
  });

  it('watchPath_whenFileChanges_notifiesWithoutReadingTheFile', async () => {
    let notified: boolean = false;
    let contentRead: boolean = false;
    TestBed.inject(FileSystem).readWithinLimit = (): Promise<FileInfo> => {
      contentRead = true;
      return Promise.resolve(REREAD);
    };
    fileWatch.watchPath('/ws/app.bin', (): void => {
      notified = true;
    });

    fireChange('/ws/app.bin');
    await flush();

    expect(notified).toBe(true);
    expect(contentRead).toBe(false);
  });

  it('watchPath_whenContentSubscriberSharesThePath_keepsWatchingUntilBothDispose', () => {
    const disposePath: () => void = fileWatch.watchPath('/ws/main.ts', (): void => undefined);
    const disposeContent: () => void = fileWatch.watch('/ws/main.ts', (): void => undefined);

    disposePath();
    expect(unwatched).toEqual([]);

    disposeContent();
    expect(unwatched).toEqual(['/ws/main.ts']);
  });

  it('watchPresence_tellsOfAChangeAndOfTheFileGoing_withoutReadingIt', async () => {
    let told: number = 0;
    fileWatch.watchPresence('/ws/.editorconfig', (): void => void (told += 1));

    fireChange('/ws/.editorconfig');
    fireRemoval('/ws/.editorconfig');
    await flush();

    expect(told).toBe(2);
  });

  it('watch_withARemovalCallback_tellsOfTheFileGoing_untilDisposed (#1598)', () => {
    let gone: number = 0;
    const dispose: () => void = fileWatch.watch(
      '/ws/main.ts',
      (): void => undefined,
      (): void => void (gone += 1),
    );

    fireRemoval('/ws/main.ts');
    dispose();
    fireRemoval('/ws/main.ts');

    expect(gone).toBe(1);
    expect(unwatched).toEqual(['/ws/main.ts']);
  });

  it('watchPath_withARemovalCallback_tellsOfTheFileGoing (#1598)', () => {
    let changed: number = 0;
    let gone: number = 0;
    fileWatch.watchPath(
      '/ws/app.bin',
      (): void => void (changed += 1),
      (): void => void (gone += 1),
    );

    fireRemoval('/ws/app.bin');

    expect(gone).toBe(1);
    expect(changed).toBe(0);
  });

  it('watch_ofAFileGrownPastTheLargeFileLimit_saysSo_withoutHandingOverItsText (#1598)', async () => {
    TestBed.inject(FileSystem).readWithinLimit = (): Promise<FileTooLarge> =>
      Promise.resolve({
        path: '/ws/huge.log',
        tooLarge: true,
        stamp: { size: 60_000_000, modified: 1 },
      });
    let received: number = 0;
    let tooLarge: number = 0;
    fileWatch.watch(
      '/ws/huge.log',
      (): void => void (received += 1),
      undefined,
      (): void => void (tooLarge += 1),
    );

    fireChange('/ws/huge.log');
    await flush();

    expect(received).toBe(0);
    expect(tooLarge).toBe(1);
  });

  it('watchPresence_stopsWatchingWhenDisposed', () => {
    fileWatch.watchPresence('/ws/.editorconfig', (): void => undefined)();

    expect(unwatched).toEqual(['/ws/.editorconfig']);
  });
});
