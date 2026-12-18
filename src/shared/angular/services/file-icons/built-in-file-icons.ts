import { Icon } from '@shared/angular/icons/icon';
import { FileIconSet, FolderIconState } from './file-icon-set';
import { TableFileIconSet } from './file-icon-table';

/**
 * Specifies Studio's own file icons by extension: the one table every panel draws from.
 *
 * The project-file entries (`csproj`, `props`, `targets`, `xml`) came from the Solution Explorer's
 * former table, which drew them as structured data on purpose; the stylesheet and HTML entries came
 * from the File Explorer's. Each panel now shows both.
 */
const BUILT_IN_EXTENSIONS: ReadonlyMap<string, Icon> = new Map<string, Icon>([
  ['ts', Icon.FILE_TYPESCRIPT],
  ['js', Icon.FILE_JAVASCRIPT],
  ['mjs', Icon.FILE_JAVASCRIPT],
  ['cjs', Icon.FILE_JAVASCRIPT],
  ['json', Icon.FILE_JSON],
  ['xml', Icon.FILE_JSON],
  ['csproj', Icon.FILE_JSON],
  ['props', Icon.FILE_JSON],
  ['targets', Icon.FILE_JSON],
  ['md', Icon.FILE_MARKDOWN],
  ['scss', Icon.FILE_STYLESHEET],
  ['sass', Icon.FILE_STYLESHEET],
  ['less', Icon.FILE_STYLESHEET],
  ['css', Icon.FILE_STYLESHEET],
  ['html', Icon.FILE_HTML],
]);

/**
 * Represents Studio's built-in file and folder icons, the set beneath any theme: it always has an
 * answer, so every row is drawn whatever a theme leaves out.
 *
 * Files match by extension, by the same rules a theme's table does; a file nothing matches is a
 * plain file, or a hidden one when its name starts with a dot. Folders are a closed or open folder,
 * and the workspace root is drawn as any other folder.
 */
export class BuiltInFileIcons implements FileIconSet {
  /**
   * Holds the extension table, matched by the shared table rules.
   */
  private readonly table: TableFileIconSet = new TableFileIconSet({
    fileExtensions: BUILT_IN_EXTENSIONS,
  });

  /**
   * Answers the icon for a file: by extension, else a hidden or a plain file.
   * @param name The file's name, without its folder.
   * @returns Returns the icon.
   */
  public fileIcon(name: string): Icon {
    return this.table.fileIcon(name) ?? (name.startsWith('.') ? Icon.FILE_HIDDEN : Icon.FILE);
  }

  /**
   * Answers the icon for a folder: an open or a closed folder, whatever its name.
   * @param name The folder's name; the built-in set draws every folder alike.
   * @param state Whether the folder is open.
   * @returns Returns the icon.
   */
  public folderIcon(name: string, state: FolderIconState): Icon {
    return state.expanded ? Icon.FOLDER_OPEN : Icon.DIRECTORY;
  }
}
