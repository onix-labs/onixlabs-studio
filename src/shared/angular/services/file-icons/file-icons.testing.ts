import { Icon } from '@shared/angular/icons/icon';
import { FileIconSet } from './file-icon-set';

/**
 * Specifies the icon {@link UniformFileIconSet} answers with: one no built-in file or folder wears, so
 * a spec that finds it on screen knows the caller drew from the theme.
 */
export const THEME_ICON: Icon = Icon.SPARKLE;

/**
 * Represents a stand-in icon theme for specs, answering every file and folder with
 * {@link THEME_ICON}.
 */
export class UniformFileIconSet implements FileIconSet {
  /**
   * Answers the theme's icon for any file.
   * @returns Returns {@link THEME_ICON}.
   */
  public fileIcon(): Icon {
    return THEME_ICON;
  }

  /**
   * Answers the theme's icon for any folder.
   * @returns Returns {@link THEME_ICON}.
   */
  public folderIcon(): Icon {
    return THEME_ICON;
  }
}
