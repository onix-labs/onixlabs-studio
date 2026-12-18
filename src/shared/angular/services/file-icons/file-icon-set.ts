import { Icon } from '@shared/angular/icons/icon';

/**
 * Defines the state a folder's icon depends on besides its name.
 */
export interface FolderIconState {
  /**
   * Gets a value indicating whether the folder is open, its contents shown beneath it.
   */
  readonly expanded: boolean;

  /**
   * Gets a value indicating whether the folder is the workspace root, which an icon theme may draw
   * differently from the folders inside it.
   */
  readonly root: boolean;
}

/**
 * Defines one source of file and folder icons: Studio's built-in set, or (later) an icon theme.
 *
 * A set may have nothing to say about a name, and answers `undefined` so the next set down — in the
 * end Studio's own — fills in. That is the epic's rule that Studio's icons stay the default wherever a
 * theme is silent, and it means a partial or half-broken theme still draws every row.
 */
export interface FileIconSet {
  /**
   * Answers the icon for a file.
   * @param name The file's name, without its folder.
   * @returns Returns the icon, or `undefined` when this set has none for the file.
   */
  fileIcon(name: string): Icon | undefined;

  /**
   * Answers the icon for a folder.
   * @param name The folder's name, without its parent.
   * @param state Whether the folder is open, and whether it is the workspace root.
   * @returns Returns the icon, or `undefined` when this set has none for the folder.
   */
  folderIcon(name: string, state: FolderIconState): Icon | undefined;
}
