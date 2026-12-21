/**
 * Lets a table be its header row alone (#1660).
 *
 * GFM reads a header row and its delimiter row with nothing under them as a whole table, and the
 * table dialog offers one row — the header alone. Milkdown's table, though, must have a body row
 * after the header, so inserting a one-row table left a document the schema rejected (`Invalid
 * content for node table`), and a header-only table in a file opened with an empty, invisible body
 * row slipped in to satisfy it. Here the body rows are optional, so both are the table they look like
 * and save as the GFM they came from.
 */

import type { Ctx, MilkdownPlugin } from '@milkdown/ctx';
import { tableSchema } from '@milkdown/kit/preset/gfm';
import type { NodeSchema } from '@milkdown/transformer';

/**
 * Holds what a table holds: its header row, then any number of body rows.
 */
const TABLE_CONTENT: string = 'table_header_row table_row*';

/**
 * The table schema with its body rows optional. Use it after Crepe's features, so it replaces the
 * table schema they register.
 */
export const headerOnlyTablePlugin: MilkdownPlugin[] = tableSchema.extendSchema(
  (previous: (ctx: Ctx) => NodeSchema): ((ctx: Ctx) => NodeSchema) =>
    (ctx: Ctx): NodeSchema => ({ ...previous(ctx), content: TABLE_CONTENT }),
);
