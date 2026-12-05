import { MenuItem } from '@shared/angular/components/menu/menu';
import { Icon } from '@shared/angular/icons/icon';
import { ApiRunner } from './api-runner';

/**
 * A collection's or folder's Run, which opens the run dialog for it.
 */
const RUN_FOLDER: string = 'api-run.run';

/**
 * Builds a collection's or folder's Run item. Kept apart from the tree's own menu so the tree
 * carries one line for it.
 * @returns Returns the item.
 */
export function runFolderItem(): MenuItem {
  return {
    id: RUN_FOLDER,
    label: $localize`:Menu command that opens the dialog that runs every request in an API collection or folder:Run…`,
    icon: Icon.PLAY,
  };
}

/**
 * Runs a tree menu's run item when the chosen item is one.
 * @param runner The runner to open.
 * @param itemId The chosen item's identifier.
 * @param folderId The identifier of the collection or folder the menu is for.
 * @returns Returns true when the item was the run item.
 */
export function runFolderMenuItem(runner: ApiRunner, itemId: string, folderId: string): boolean {
  if (itemId !== RUN_FOLDER) {
    return false;
  }
  runner.open(folderId);
  return true;
}
