import type { SaveDialogReturnValue, WebContents } from 'electron';
import { showSaveDialog } from '../../../dialog-parent';

/**
 * Asks where to save a collection folder (#1675) in the system's save dialog. Kept apart from the
 * collection store, which the command-line runner uses too and which so needs no Electron.
 * @param sender The window that asked.
 * @param defaultPath The folder suggested.
 * @returns Returns a promise resolving the path chosen, or null when cancelled.
 */
export async function collectionFolderDialog(
  sender: WebContents,
  defaultPath: string,
): Promise<string | null> {
  const result: SaveDialogReturnValue = await showSaveDialog(sender, undefined, {
    defaultPath,
    title: 'Save Collection Folder',
    buttonLabel: 'Save',
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  return result.canceled || result.filePath === undefined || result.filePath === ''
    ? null
    : result.filePath;
}
