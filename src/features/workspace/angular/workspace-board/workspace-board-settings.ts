import { inject, Injectable, signal, Signal, WritableSignal } from '@angular/core';
import { Bridge } from '@shared/api/bridge';
import { type BoardConfigRead, DEFAULT_BOARD_CONFIG_READ } from '@shared/api/board-config';
import { DirectoryChangeEvent } from '@shared/api/file-channels';
import { STUDIO_DIR } from '@shared/api/studio';
import { StudioChannel } from '@shared/api/studio-channels';
import { DirectoryWatch } from '@shared/angular/services/directory-watch/directory-watch';
import { Log } from '@shared/angular/services/log/log';
import { Workspace } from '@shared/angular/services/workspace/workspace';

/**
 * How long the `.studio` folder must be quiet before the settings are read again, in milliseconds.
 */
export const RELOAD_DELAY_MS: number = 250;

/**
 * A workspace's team board settings (#1680): its committed `.studio/board.json`, read through the main
 * process — which confines the read to open workspaces, caps its size and checks it against its schema
 * — and read again once the workspace's `.studio` folder has changed on disk and settled, so a pulled
 * or edited file shows at once. The main process opens the file again only when its size or
 * modification time has changed.
 *
 * Reads nothing until the board is shown: {@link follow} starts reading and watching, and the function it
 * returns stops.
 *
 * Provided per workspace, beside the {@link import('./workspace-board').WorkspaceBoard} it feeds.
 */
@Injectable()
export class WorkspaceBoardSettings {
  /**
   * Holds the workspace whose root the file is read from.
   */
  private readonly workspace: Workspace = inject(Workspace);

  /**
   * Holds the directory watch the `.studio` folder is followed through.
   */
  private readonly directoryWatch: DirectoryWatch = inject(DirectoryWatch);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the generic transport, or undefined outside Electron.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Holds what was last read.
   */
  private readonly current: WritableSignal<BoardConfigRead> =
    signal<BoardConfigRead>(DEFAULT_BOARD_CONFIG_READ);

  /**
   * Holds the generation of the latest read, so an older read finishing late is not applied.
   */
  private generation: number = 0;

  /**
   * Gets what was last read of the settings: Studio's defaults until a file is read, or when there is
   * none.
   */
  public readonly settings: Signal<BoardConfigRead> = this.current.asReadonly();

  /**
   * Reads the settings of the workspace's root now, and again whenever its `.studio` folder changes.
   * @returns Returns a function that stops following them.
   */
  public follow(): () => void {
    const root: string | null = this.workspace.root()?.path ?? null;
    if (root === null || this.bridge === undefined) {
      return (): void => undefined;
    }
    void this.read(root);
    let timer: number | undefined;
    const unwatch: () => void = this.directoryWatch.watch(
      root,
      (event: DirectoryChangeEvent): void => {
        if (
          event.overflow ||
          event.directories.some((path: string): boolean => isStudio(root, path))
        ) {
          // Why: a checkout or an install changes the folder many times in a row; read once it settles.
          window.clearTimeout(timer);
          timer = window.setTimeout((): void => void this.read(root), RELOAD_DELAY_MS);
        }
      },
    );
    return (): void => {
      window.clearTimeout(timer);
      unwatch();
    };
  }

  /**
   * Reads the settings of a workspace root.
   * @param root The workspace root.
   */
  private async read(root: string): Promise<void> {
    const generation: number = ++this.generation;
    try {
      const read: BoardConfigRead | null =
        (await this.bridge?.invoke<BoardConfigRead | null>(StudioChannel.LoadBoard, root)) ?? null;
      if (generation === this.generation) {
        this.current.set(read ?? DEFAULT_BOARD_CONFIG_READ);
      }
    } catch (error: unknown) {
      this.log.error(
        'WorkspaceBoardSettings',
        `Could not read the board settings of ${root}`,
        error,
      );
    }
  }
}

/**
 * Determines whether a changed folder is the workspace's own `.studio` folder: not that of a worktree
 * kept inside it, which is another checkout's.
 * @param root The workspace root.
 * @param directory The changed folder.
 * @returns Returns true when it is.
 */
function isStudio(root: string, directory: string): boolean {
  const normalise: (path: string) => string = (path: string): string =>
    path.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalise(directory) === `${normalise(root)}/${STUDIO_DIR}`;
}
