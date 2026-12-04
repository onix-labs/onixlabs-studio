import type {
  PropertyGridEdit,
  PropertyGridRow,
} from '@shared/angular/components/property-grid/property-grid';
import { HttpField } from '@shared/api/api-client-types';

/**
 * Applies a property grid's edit to one row of a list, dropping a row the user has blanked out
 * entirely, as every name/value grid in the API Explorer does.
 * @param fields The rows.
 * @param edit The edit the grid reported.
 * @returns Returns the rows.
 */
export function editField(
  fields: readonly HttpField[],
  edit: PropertyGridEdit,
): readonly HttpField[] {
  return fields
    .map((field: HttpField): HttpField =>
      field.id === edit.id
        ? {
            ...field,
            ...(edit.name !== undefined ? { name: edit.name } : {}),
            ...(edit.value !== undefined ? { value: edit.value } : {}),
            ...(edit.enabled !== undefined ? { enabled: edit.enabled } : {}),
          }
        : field,
    )
    .filter((field: HttpField): boolean => field.name !== '' || field.value !== '');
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
