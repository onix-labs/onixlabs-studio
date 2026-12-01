import { inject, Service } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import { FileChannel, FileInfo, FileTooLarge, isFileTooLarge } from '@shared/api/file-channels';
import { Log } from '@shared/angular/services/log/log';
import { FileSystem } from '../file-system/file-system';

/**
 * Tracks the subscribers watching one file path.
 */
interface PathWatchers {
  /**
   * Gets the callbacks invoked when the file changes, each receiving the freshly-read file.
   */
  readonly callbacks: Set<(info: FileInfo) => void>;

  /**
   * Gets the callbacks invoked when the file changes that want only the notification, not the file's
   * text. Used by consumers of non-text files (the binary editor), whose bytes must not be read as
   * text and who re-fetch what they need themselves.
   */
  readonly pathCallbacks: Set<() => void>;

  /**
   * Gets the callbacks invoked when the file is gone from disk.
   */
  readonly removalCallbacks: Set<() => void>;

  /**
   * Gets the callbacks invoked when the file changed and is now past Large File Size Limit, so it was
   * not read.
   */
  readonly tooLargeCallbacks: Set<(answer: FileTooLarge) => void>;
}

/**
 * A general, root file-watch service: the single place open documents register to be notified when
 * their file changes on disk. It reference-counts watches per path (so the same file watched from
 * several places opens one OS watcher), bridges to the main-process watcher, re-reads the file once
 * per change, and fans the result out to subscribers. Knows nothing about documents — anything that
 * holds an open file can use it.
 */
@Service()
export class FileWatch {
  /**
   * Holds the file-system bridge used to re-read changed files.
   */
  private readonly fileSystem: FileSystem = inject(FileSystem);

  /**
   * Holds the generic transport, or undefined when running outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds the subscribers for each watched path.
   */
  private readonly watchers: Map<string, PathWatchers> = new Map<string, PathWatchers>();

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Initializes a new instance of the {@link FileWatch} class, subscribing to change notifications.
   */
  public constructor() {
    this.bridge?.on(FileChannel.Changed, (...args: unknown[]): void => {
      void this.onChanged(args[0] as string);
    });
    this.bridge?.on(FileChannel.Removed, (...args: unknown[]): void => {
      for (const callback of this.watchers.get(args[0] as string)?.removalCallbacks ?? []) {
        callback();
      }
    });
  }

  /**
   * Watches a file, invoking the callback with the re-read file whenever it changes on disk.
   * @param path The absolute path to watch.
   * @param onChange Receives the freshly-read file on each change.
   * @param onRemove Invoked when the file is gone from disk (deleted, or moved away), if given. A file
   * that comes back is a change again.
   * @param onTooLarge Invoked, if given, when the file changed but is now past Large File Size Limit,
   * so it was not read again: the subscriber's copy may no longer match it. Receives the file's size
   * and modified time, so a subscriber can tell its own write.
   * @returns Returns a function that stops this subscription.
   */
  public watch(
    path: string,
    onChange: (info: FileInfo) => void,
    onRemove?: () => void,
    onTooLarge?: (answer: FileTooLarge) => void,
  ): () => void {
    const entry: PathWatchers = this.ensureWatched(path);
    entry.callbacks.add(onChange);
    if (onTooLarge !== undefined) {
      entry.tooLargeCallbacks.add(onTooLarge);
    }
    return this.withRemoval(entry, onRemove, (): void => {
      entry.callbacks.delete(onChange);
      if (onTooLarge !== undefined) {
        entry.tooLargeCallbacks.delete(onTooLarge);
      }
      this.releaseIfUnused(path);
    });
  }

  /**
   * Watches a file, invoking the callback whenever it changes on disk without reading its contents.
   * For consumers of non-text files (the binary editor), whose bytes must not be read as text and who
   * re-fetch what they need themselves.
   * @param path The absolute path to watch.
   * @param onChange Invoked on each change.
   * @param onRemove Invoked when the file is gone from disk (deleted, or moved away), if given.
   * @returns Returns a function that stops this subscription.
   */
  public watchPath(path: string, onChange: () => void, onRemove?: () => void): () => void {
    const entry: PathWatchers = this.ensureWatched(path);
    entry.pathCallbacks.add(onChange);
    return this.withRemoval(entry, onRemove, (): void => {
      entry.pathCallbacks.delete(onChange);
      this.releaseIfUnused(path);
    });
  }

  /**
   * Watches a path that may not exist, invoking the callback when it appears, changes or goes: for a
   * file whose absence means something too.
   * @param path The absolute path to watch.
   * @param onChange Invoked on each change.
   * @returns Returns a function that stops this subscription.
   */
  public watchPresence(path: string, onChange: () => void): () => void {
    const entry: PathWatchers = this.ensureWatched(path);
    entry.pathCallbacks.add(onChange);
    entry.removalCallbacks.add(onChange);
    return (): void => {
      entry.pathCallbacks.delete(onChange);
      entry.removalCallbacks.delete(onChange);
      this.releaseIfUnused(path);
    };
  }

  /**
   * Adds a subscription's removal callback, when it has one, and extends its stop function to take
   * the callback away again.
   * @param entry The path's subscriber entry.
   * @param onRemove The removal callback, or undefined for none.
   * @param stop Stops the rest of the subscription.
   * @returns Returns the function that stops the whole subscription.
   */
  private withRemoval(
    entry: PathWatchers,
    onRemove: (() => void) | undefined,
    stop: () => void,
  ): () => void {
    if (onRemove === undefined) {
      return stop;
    }
    entry.removalCallbacks.add(onRemove);
    return (): void => {
      entry.removalCallbacks.delete(onRemove);
      stop();
    };
  }

  /**
   * Gets the subscriber entry for a path, starting the OS watch when it is the path's first.
   * @param path The absolute path to watch.
   * @returns Returns the path's subscriber entry.
   */
  private ensureWatched(path: string): PathWatchers {
    let entry: PathWatchers | undefined = this.watchers.get(path);
    if (entry === undefined) {
      entry = {
        callbacks: new Set<(info: FileInfo) => void>(),
        pathCallbacks: new Set<() => void>(),
        removalCallbacks: new Set<() => void>(),
        tooLargeCallbacks: new Set<(answer: FileTooLarge) => void>(),
      };
      this.watchers.set(path, entry);
      void this.bridge?.invoke(FileChannel.Watch, path);
      this.log.debug('FileWatch', 'Started watching file', path);
    }
    return entry;
  }

  /**
   * Stops the OS watch for a path once it has no subscribers of either kind left.
   * @param path The watched path.
   */
  private releaseIfUnused(path: string): void {
    const entry: PathWatchers | undefined = this.watchers.get(path);
    if (entry === undefined || entry.callbacks.size > 0 || entry.pathCallbacks.size > 0) {
      return;
    }
    this.watchers.delete(path);
    void this.bridge?.invoke(FileChannel.Unwatch, path);
    this.log.debug('FileWatch', 'Stopped watching file', path);
  }

  /**
   * Notifies a changed path's subscribers, re-reading the file once when any subscriber wants its
   * contents.
   * @param path The path that changed.
   */
  private async onChanged(path: string): Promise<void> {
    const entry: PathWatchers | undefined = this.watchers.get(path);
    if (entry === undefined) {
      return;
    }
    this.log.trace('FileWatch', 'File changed on disk', path);
    for (const callback of entry.pathCallbacks) {
      callback();
    }
    if (entry.callbacks.size === 0) {
      return;
    }
    // A file that has grown past Large File Size Limit is not read whole on every change: those
    // holding it are told, so a copy that no longer matches it is not saved over it unawares.
    const info: FileInfo | FileTooLarge | null = await this.fileSystem.readWithinLimit(path);
    if (isFileTooLarge(info)) {
      this.log.debug('FileWatch', 'File changed past the large-file limit', path);
      for (const callback of entry.tooLargeCallbacks) {
        callback(info);
      }
      return;
    }
    if (info === null) {
      return;
    }
    for (const callback of entry.callbacks) {
      callback(info);
    }
  }
}
