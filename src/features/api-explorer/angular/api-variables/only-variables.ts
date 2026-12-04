/**
 * A value made only of `{{variable}}` references and spacing, which says nothing secret itself.
 * The leading spacing is matched once, outside the repetition, so no two `\s*` can share the same
 * run of spaces and the pattern stays linear on any input.
 */
const ONLY_VARIABLES: RegExp = /^\s*(?:\{\{\s*[\w.-]+\s*\}\}\s*)*$/;

/**
 * Determines whether a value is only `{{variable}}` references (or empty), and so names where a
 * secret is kept rather than holding one.
 * @param value The value.
 * @returns Returns true when it is.
 */
export function isOnlyVariables(value: string): boolean {
  return ONLY_VARIABLES.test(value);
}
