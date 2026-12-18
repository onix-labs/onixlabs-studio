import { Icon } from '@shared/angular/icons/icon';
import { FileIconSet, FolderIconState } from './file-icon-set';

/**
 * Specifies the longest name whose extensions are matched. A longer name still matches by its whole
 * name and falls back to the default, but is not split: a theme is untrusted input and a name is
 * unbounded, so the work one lookup does stays bounded. The figure is VS Code's, so a theme written
 * for it matches the same names here.
 */
const MAX_MATCHED_NAME_LENGTH: number = 255;

/**
 * Defines a table of file and folder icons, keyed as a VS Code icon theme keys its associations so a
 * theme can later be read straight into one. Every entry is optional: a table answers only what it
 * has, and the set beneath it fills in the rest.
 *
 * Names are matched without regard to case: {@link TableFileIconSet} lower-cases a table's keys as it
 * takes the table, so a key may be written in any case.
 */
export interface FileIconTable {
  /**
   * Gets the icon for a file no other entry matches.
   */
  readonly file?: Icon;

  /**
   * Gets the icons for files by their whole name, such as `package.json`.
   */
  readonly fileNames?: ReadonlyMap<string, Icon>;

  /**
   * Gets the icons for files by extension, without its leading dot. An extension may have several
   * parts, such as `spec.ts`, and the longest one a name ends with wins.
   */
  readonly fileExtensions?: ReadonlyMap<string, Icon>;

  /**
   * Gets the icon for a closed folder no other entry matches.
   */
  readonly folder?: Icon;

  /**
   * Gets the icon for an open folder no other entry matches.
   */
  readonly folderExpanded?: Icon;

  /**
   * Gets the icons for folders by name, open or closed.
   */
  readonly folderNames?: ReadonlyMap<string, Icon>;

  /**
   * Gets the icons for open folders by name, ahead of {@link FileIconTable.folderNames}.
   */
  readonly folderNamesExpanded?: ReadonlyMap<string, Icon>;

  /**
   * Gets the icon for the workspace root when closed; without one it is drawn as a folder.
   */
  readonly rootFolder?: Icon;

  /**
   * Gets the icon for the workspace root when open; without one it is drawn as a folder.
   */
  readonly rootFolderExpanded?: Icon;

  /**
   * Gets the icons for the workspace root by its name, open or closed.
   */
  readonly rootFolderNames?: ReadonlyMap<string, Icon>;

  /**
   * Gets the icons for the workspace root by its name when open, ahead of
   * {@link FileIconTable.rootFolderNames}.
   */
  readonly rootFolderNamesExpanded?: ReadonlyMap<string, Icon>;
}

/**
 * Represents a set of icons answered from a {@link FileIconTable}, by the rules a VS Code icon theme is
 * matched by.
 *
 * A file matches by its whole name, then by its extensions from the longest to the shortest (so
 * `a.spec.ts` tries `spec.ts` before `ts`, and a dotfile such as `.eslintrc.json` tries
 * `eslintrc.json` before `json`), then the table's default file. A folder matches by name, then the
 * default folder; an open folder prefers its open entries and falls back to its closed ones; the
 * workspace root prefers its own entries and falls back to an ordinary folder's defaults.
 */
export class TableFileIconSet implements FileIconSet {
  /**
   * Holds the table the set answers from, its name and extension keys lower-cased.
   */
  private readonly table: FileIconTable;

  /**
   * Initializes a new instance of the {@link TableFileIconSet} class.
   * @param table The table to answer from; its keys may be in any case.
   */
  public constructor(table: FileIconTable) {
    this.table = {
      ...table,
      fileNames: lowerCaseKeys(table.fileNames),
      fileExtensions: lowerCaseKeys(table.fileExtensions),
      folderNames: lowerCaseKeys(table.folderNames),
      folderNamesExpanded: lowerCaseKeys(table.folderNamesExpanded),
      rootFolderNames: lowerCaseKeys(table.rootFolderNames),
      rootFolderNamesExpanded: lowerCaseKeys(table.rootFolderNamesExpanded),
    };
  }

  /**
   * Answers the icon for a file, by its name, its extensions, then the table's default file.
   * @param name The file's name, without its folder.
   * @returns Returns the icon, or `undefined` when the table has none for the file.
   */
  public fileIcon(name: string): Icon | undefined {
    const key: string = name.toLowerCase();
    return this.table.fileNames?.get(key) ?? this.extensionIcon(key) ?? this.table.file;
  }

  /**
   * Answers the icon for a folder, by its name then the table's defaults, with the open and root
   * entries ahead of the plain ones where they apply.
   * @param name The folder's name, without its parent.
   * @param state Whether the folder is open, and whether it is the workspace root.
   * @returns Returns the icon, or `undefined` when the table has none for the folder.
   */
  public folderIcon(name: string, state: FolderIconState): Icon | undefined {
    const key: string = name.toLowerCase();
    const plain: Icon | undefined = state.expanded
      ? (this.table.folderExpanded ?? this.table.folder)
      : this.table.folder;
    if (!state.root) {
      return this.namedFolderIcon(key, state.expanded, 'folder') ?? plain;
    }
    const root: Icon | undefined = state.expanded
      ? (this.table.rootFolderExpanded ?? this.table.rootFolder)
      : this.table.rootFolder;
    return this.namedFolderIcon(key, state.expanded, 'root') ?? root ?? plain;
  }

  /**
   * Finds the icon of a file's longest extension the table has an entry for.
   * @param key The file's name, in lower case.
   * @returns Returns the icon, or `undefined` when no extension has one.
   */
  private extensionIcon(key: string): Icon | undefined {
    const extensions: ReadonlyMap<string, Icon> | undefined = this.table.fileExtensions;
    if (extensions === undefined || key.length > MAX_MATCHED_NAME_LENGTH) {
      return undefined;
    }
    // Why: each dot starts a longer extension than the next, so the first match is the longest.
    for (let dot: number = key.indexOf('.'); dot !== -1; dot = key.indexOf('.', dot + 1)) {
      const icon: Icon | undefined = extensions.get(key.slice(dot + 1));
      if (icon !== undefined) {
        return icon;
      }
    }
    return undefined;
  }

  /**
   * Finds a folder's icon by its name, the open entries ahead of the closed ones when it is open.
   * @param key The folder's name, in lower case.
   * @param expanded Whether the folder is open.
   * @param kind Whether to look in the workspace root's entries or an ordinary folder's.
   * @returns Returns the icon, or `undefined` when the name has none.
   */
  private namedFolderIcon(
    key: string,
    expanded: boolean,
    kind: 'folder' | 'root',
  ): Icon | undefined {
    const names: ReadonlyMap<string, Icon> | undefined =
      kind === 'root' ? this.table.rootFolderNames : this.table.folderNames;
    const namesExpanded: ReadonlyMap<string, Icon> | undefined =
      kind === 'root' ? this.table.rootFolderNamesExpanded : this.table.folderNamesExpanded;
    return (expanded ? namesExpanded?.get(key) : undefined) ?? names?.get(key);
  }
}

/**
 * Copies a table's entries with their keys lower-cased, since names are matched without regard to
 * case. Where two keys differ only in case, the later entry wins, as a later key in a theme's JSON
 * would.
 * @param entries The entries, or `undefined` when the table has none.
 * @returns Returns the lower-cased entries, or `undefined` when there were none.
 */
function lowerCaseKeys(
  entries: ReadonlyMap<string, Icon> | undefined,
): ReadonlyMap<string, Icon> | undefined {
  if (entries === undefined) {
    return undefined;
  }
  const lowered: Map<string, Icon> = new Map<string, Icon>();
  entries.forEach((icon: Icon, key: string): void => {
    lowered.set(key.toLowerCase(), icon);
  });
  return lowered;
}
