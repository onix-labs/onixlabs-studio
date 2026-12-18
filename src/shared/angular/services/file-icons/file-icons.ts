import { inject, InjectionToken, Service, Signal, signal } from '@angular/core';

import { Icon } from '@shared/angular/icons/icon';
import { BuiltInFileIcons } from './built-in-file-icons';
import { FileIconSet, FolderIconState } from './file-icon-set';

/**
 * Supplies the icon theme's set, when one is chosen, as a signal so that choosing another redraws
 * every icon on screen. Nothing chooses one yet (icon themes are epic #1550's later items), so the
 * default is a signal that never holds a set and Studio's own icons answer everything.
 */
export const FILE_ICON_THEME: InjectionToken<Signal<FileIconSet | undefined>> = new InjectionToken<
  Signal<FileIconSet | undefined>
>('FILE_ICON_THEME', {
  providedIn: 'root',
  factory: (): Signal<FileIconSet | undefined> => signal<FileIconSet | undefined>(undefined),
});

/**
 * Answers the icon for a file or a folder, for every place that draws one: the File and Solution
 * Explorers, Find in Files, Problems, Tests and the Welcome screen's recent folders.
 *
 * The icon theme answers first, when there is one, and Studio's built-in set fills in wherever it
 * has nothing to say. Each answer reads the theme's signal, so a template or `computed` that asks is
 * redrawn when the theme changes.
 *
 * Things that are not files or folders on disk — a solution, a project, a solution folder — keep
 * Studio's own icons and do not ask.
 */
@Service()
export class FileIcons {
  /**
   * Holds the icon theme's set, when one is chosen.
   */
  private readonly theme: Signal<FileIconSet | undefined> = inject(FILE_ICON_THEME);

  /**
   * Holds Studio's own icons, which always have an answer.
   */
  private readonly builtIn: BuiltInFileIcons = new BuiltInFileIcons();

  /**
   * Answers the icon for a file.
   * @param path The file's path, or just its name.
   * @returns Returns the icon.
   */
  public fileIcon(path: string): Icon {
    const name: string = baseName(path);
    return this.theme()?.fileIcon(name) ?? this.builtIn.fileIcon(name);
  }

  /**
   * Answers the icon for a folder.
   * @param path The folder's path, or just its name.
   * @param state Whether the folder is open, and whether it is the workspace root.
   * @returns Returns the icon.
   */
  public folderIcon(path: string, state: FolderIconState): Icon {
    const name: string = baseName(path);
    return this.theme()?.folderIcon(name, state) ?? this.builtIn.folderIcon(name, state);
  }
}

/**
 * Reads the name at the end of a path, on either platform's separator, ignoring a trailing one (a
 * folder's path is sometimes written with it).
 * @param path The path.
 * @returns Returns the name.
 */
function baseName(path: string): string {
  let end: number = path.length;
  while (end > 1 && (path[end - 1] === '/' || path[end - 1] === '\\')) {
    end--;
  }
  const trimmed: string = path.slice(0, end);
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1);
}
