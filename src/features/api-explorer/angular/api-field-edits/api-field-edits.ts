import type {
  PropertyGridEdit,
  PropertyGridRow,
} from '@shared/angular/components/property-grid/property-grid';
import { HttpField } from '@shared/api/api-client-types';

/**
 * Applies a property grid's edit to one row of a list, dropping a row the user has blanked out
 * entirely, as every name/value grid in the API Explorer does. A secret row is never dropped that
 * way: its value is in the keychain, not the row, so an empty row is not a blank one.
 * @param fields The rows.
 * @param edit The edit the grid reported.
 * @returns Returns the rows.
 */
export function editField(
  fields: readonly HttpField[],
  edit: PropertyGridEdit,
): readonly HttpField[] {
  return fields
    .map((field: HttpField): HttpField => (field.id === edit.id ? applyEdit(field, edit) : field))
    .filter(
      (field: HttpField): boolean =>
        field.name !== '' || field.value !== '' || field.secret === true,
    );
}

/**
 * Applies an edit to one row. A row made plain loses its flag rather than keeping a `false`, so the
 * file says nothing of secrets about a row that isn't one.
 * @param field The row.
 * @param edit The edit.
 * @returns Returns the row.
 */
function applyEdit(field: HttpField, edit: PropertyGridEdit): HttpField {
  const edited: HttpField = {
    ...field,
    ...(edit.name !== undefined ? { name: edit.name } : {}),
    ...(edit.value !== undefined ? { value: edit.value } : {}),
    ...(edit.enabled !== undefined ? { enabled: edit.enabled } : {}),
  };
  if (edit.secret === undefined) {
    return edited;
  }
  const plain: HttpField = { ...edited };
  delete (plain as { secret?: boolean }).secret;
  return edit.secret ? { ...plain, secret: true } : plain;
}

/**
 * Adds the row the user has started typing into a grid's blank row, under the identity the grid
 * handed over — which is what keeps the caret in the cell being typed into.
 * @param fields The rows.
 * @param row The new row.
 * @returns Returns the rows.
 */
export function addField(fields: readonly HttpField[], row: PropertyGridRow): readonly HttpField[] {
  return [
    ...fields,
    { id: row.id, name: row.name, value: row.value, enabled: row.enabled !== false },
  ];
}

/**
 * Removes a row.
 * @param fields The rows.
 * @param id The row's identifier.
 * @returns Returns the rows.
 */
export function removeField(fields: readonly HttpField[], id: string): readonly HttpField[] {
  return fields.filter((field: HttpField): boolean => field.id !== id);
}
