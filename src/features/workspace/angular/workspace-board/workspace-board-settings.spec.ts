import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { BoardConfigRead } from '@shared/api/board-config';
import { Bridge } from '@shared/api/bridge';
import { DirectoryChangeEvent } from '@shared/api/file-channels';
import { StudioChannel } from '@shared/api/studio-channels';
import type { DirectoryListing } from '@shared/api/workspace-channels';
import { DirectoryWatch } from '@shared/angular/services/directory-watch/directory-watch';
import { Workspace } from '@shared/angular/services/workspace/workspace';
import { RELOAD_DELAY_MS, WorkspaceBoardSettings } from './workspace-board-settings';

/**
 * Stands in for the main process: answers the board settings read with what the file holds now.
 */
class FakeBridge implements Bridge {
  /**
   * Gets or sets what the file reads as.
   */
  public read: BoardConfigRead | null = { config: {} };

  /**
   * Holds the roots read, in order.
   */
  public readonly reads: string[] = [];

  /**
   * Answers a read.
   * @param channel The channel.
   * @param args The root.
   * @returns Returns what the file reads as.
   */
  public invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    if (channel === (StudioChannel.LoadBoard as string)) {
      this.reads.push(args[0] as string);
      return Promise.resolve(this.read as T);
    }
    return Promise.resolve(null as T);
  }

  /**
   * Sends nothing.
   */
  public send(): void {
    return undefined;
  }

  /**
   * Listens to nothing.
   * @returns Returns a function that does nothing.
   */
  public on(): () => void {
    return (): void => undefined;
  }
}

/**
 * Stands in for the directory watch: one listener, fired by hand.
 */
class FakeDirectoryWatch {
  /**
   * Holds the listener, or null while nothing watches.
   */
  public onChange: ((event: DirectoryChangeEvent) => void) | null = null;

  /**
   * Watches.
   * @param _root The root.
   * @param onChange The listener.
   * @returns Returns a function that stops watching.
   */
  public watch(_root: string, onChange: (event: DirectoryChangeEvent) => void): () => void {
    this.onChange = onChange;
    return (): void => {
      this.onChange = null;
    };
  }

  /**
   * Fires a change.
   * @param directories The folders changed.
   * @param overflow Whether the watcher lost track.
   */
  public emit(directories: readonly string[], overflow: boolean = false): void {
    this.onChange?.({ root: '/work/studio', directories: [...directories], overflow });
  }
}

/**
 * Lets the reads in flight settle, and the folder fall quiet long enough for a change to be read.
 * @returns Returns a promise that resolves once they have.
 */
function settle(): Promise<void> {
  return new Promise<void>(
    (resolve: () => void): void => void setTimeout(resolve, RELOAD_DELAY_MS + 20),
  );
}

describe('WorkspaceBoardSettings (#1680)', () => {
  let bridge: FakeBridge;
  let watch: FakeDirectoryWatch;
  let settings: WorkspaceBoardSettings;

  beforeEach(() => {
    bridge = new FakeBridge();
    watch = new FakeDirectoryWatch();
    (window as unknown as { bridge: Bridge }).bridge = bridge;
    TestBed.configureTestingModule({
      providers: [
        WorkspaceBoardSettings,
        {
          provide: Workspace,
          useValue: {
            root: signal<DirectoryListing | null>({
              path: '/work/studio',
              name: 'studio',
            } as DirectoryListing),
          },
        },
        { provide: DirectoryWatch, useValue: watch },
      ],
    });
    settings = TestBed.inject(WorkspaceBoardSettings);
  });

  afterEach(() => {
    delete (window as unknown as { bridge?: Bridge }).bridge;
  });

  it('settings_areStudiosDefaults_untilFollowed', () => {
    expect(settings.settings()).toEqual({ config: {} });
    expect(bridge.reads).toEqual([]);
  });

  it('follow_readsTheWorkspacesSettings', async () => {
    bridge.read = { config: { maxAgents: 3 } };

    settings.follow();
    await settle();

    expect(bridge.reads).toEqual(['/work/studio']);
    expect(settings.settings()).toEqual({ config: { maxAgents: 3 } });
  });

  it('aChangeToTheStudioFolder_readsThemAgain', async () => {
    settings.follow();
    await settle();
    bridge.read = { config: {}, problem: 'It is not valid JSON.' };

    watch.emit(['/work/studio/.studio']);
    await settle();

    expect(bridge.reads).toHaveLength(2);
    expect(settings.settings().problem).toBe('It is not valid JSON.');
  });

  it('aBurstOfChanges_readsThemOnce_afterItSettles', async () => {
    settings.follow();
    await settle();

    watch.emit(['/work/studio/.studio']);
    watch.emit(['/work/studio/.studio']);
    watch.emit([], true);
    expect(bridge.reads).toHaveLength(1);
    await settle();

    expect(bridge.reads).toHaveLength(2);
  });

  it('unfollow_dropsAReadNotYetDue', async () => {
    const unfollow: () => void = settings.follow();
    await settle();

    watch.emit(['/work/studio/.studio']);
    unfollow();
    await settle();

    expect(bridge.reads).toHaveLength(1);
  });

  it('aChangeElsewhere_orInAWorktreesOwnStudioFolder_readsNothing', async () => {
    settings.follow();
    await settle();

    watch.emit(['/work/studio/src', '/work/studio/.studio/worktrees/feat-x/.studio']);
    await settle();

    expect(bridge.reads).toHaveLength(1);
  });

  it('theWatcherLosingTrack_readsThemAgain', async () => {
    settings.follow();
    await settle();

    watch.emit([], true);
    await settle();

    expect(bridge.reads).toHaveLength(2);
  });

  it('unfollow_stopsWatching', async () => {
    const unfollow: () => void = settings.follow();
    await settle();

    unfollow();

    expect(watch.onChange).toBeNull();
  });

  it('aRootThatIsNotOpen_readsAsStudiosDefaults', async () => {
    bridge.read = { config: { maxAgents: 3 } };
    settings.follow();
    await settle();
    bridge.read = null;

    watch.emit(['/work/studio/.studio']);
    await settle();

    expect(settings.settings()).toEqual({ config: {} });
  });
});
