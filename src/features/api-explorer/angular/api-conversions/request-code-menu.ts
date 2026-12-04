import { MenuItem } from '@shared/angular/components/menu/menu';
import { Icon } from '@shared/angular/icons/icon';
import { ApiConversions } from './api-conversions';

/**
 * A request menu's Copy as cURL, with the active environment's values written in.
 */
const COPY_CURL: string = 'api-code.copy-curl';

/**
 * A request menu's Copy as cURL, with `{{variables}}` kept as they are written.
 */
const COPY_CURL_VARIABLES: string = 'api-code.copy-curl-variables';

/**
 * A request menu's Generate Code.
 */
const GENERATE_CODE: string = 'api-code.generate';

/**
 * A collection's or folder's Import cURL, which imports into it.
 */
const IMPORT_CURL: string = 'api-code.import-curl';

/**
 * Builds a collection's or folder's Import cURL item, which adds the imported request inside it.
 * @returns Returns the item.
 */
export function folderImportItem(): MenuItem {
  return {
    id: IMPORT_CURL,
    label: $localize`:Menu command that imports a cURL command as a new request:Import cURL…`,
    icon: Icon.TERMINAL,
  };
}

/**
 * Builds a request menu's code items: Copy as cURL, either way round for variables, and Generate
 * Code. Kept apart from the tree's own menu so the tree carries one line for them.
 * @returns Returns the items, after a separator.
 */
export function requestCodeItems(): readonly MenuItem[] {
  return [
    { id: 'api-code.sep', label: '', separator: true },
    {
      id: COPY_CURL,
      label: $localize`:Request menu command that copies the request as a cURL command with the environment's values written in:Copy as cURL`,
      icon: Icon.TERMINAL,
    },
    {
      id: COPY_CURL_VARIABLES,
      label: $localize`:Request menu command that copies the request as a cURL command keeping its variables written as {{name}}:Copy as cURL with Variables`,
      icon: Icon.TERMINAL,
    },
    {
      id: GENERATE_CODE,
      label: $localize`:Request menu command that opens the Generate Code dialog:Generate Code…`,
      icon: Icon.CODE,
    },
  ];
}

/**
 * Runs a tree menu's code item — a request's Copy as cURL and Generate Code, or a folder's Import
 * cURL — when the chosen item is one.
 * @param conversions The conversions to run it with.
 * @param itemId The chosen item's identifier.
 * @param requestId The identifier of the row the menu is for: a request, or for Import cURL a
 * collection or folder.
 * @returns Returns true when the item was a code item.
 */
export function runRequestCodeItem(
  conversions: ApiConversions,
  itemId: string,
  requestId: string,
): boolean {
  switch (itemId) {
    case COPY_CURL:
      void conversions.copyAsCurl(requestId, 'substitute');
      return true;
    case COPY_CURL_VARIABLES:
      void conversions.copyAsCurl(requestId, 'keep');
      return true;
    case GENERATE_CODE:
      conversions.openCode(requestId);
      return true;
    case IMPORT_CURL:
      conversions.promptImport(requestId);
      return true;
    default:
      return false;
  }
}
