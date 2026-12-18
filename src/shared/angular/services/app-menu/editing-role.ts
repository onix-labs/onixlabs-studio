/**
 * The DOM event the application menu raises on the focused element before it runs Undo or Redo as the
 * platform's editing role. An editor whose history the platform cannot reach (a Markdown fence's
 * Monaco, which Chromium sends no input event for the role) listens for it, runs its own history and
 * cancels the event; uncancelled, the menu runs the role as before (#1606).
 */
export const EDITING_ROLE_EVENT: string = 'studio-editing-role';

/**
 * The editing roles offered to the focused element first.
 */
export type OfferedEditingRole = 'undo' | 'redo';

/**
 * The detail an {@link EDITING_ROLE_EVENT} carries.
 */
export interface EditingRoleDetail {
  /**
   * Gets the role the menu is about to run.
   */
  readonly role: OfferedEditingRole;
}

/**
 * Offers an editing role to the element that has the keyboard in the given document.
 * @param document The document holding the keyboard.
 * @param role The role.
 * @returns Returns true when an element took it.
 */
export function offerEditingRole(document: Document, role: OfferedEditingRole): boolean {
  const target: Element = document.activeElement ?? document.body;
  const event: CustomEvent<EditingRoleDetail> = new CustomEvent<EditingRoleDetail>(
    EDITING_ROLE_EVENT,
    { detail: { role }, bubbles: true, cancelable: true },
  );
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
