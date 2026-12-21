/**
 * Matches the wrapping Electron puts around an error thrown in the main process as it reaches the
 * renderer (`Error invoking remote method 'forge:set-token': Error: …`), which says nothing a user
 * can act on.
 */
const REMOTE_WRAPPING: RegExp = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;

/**
 * Gets what to tell the user about a call to the main process that failed outright, such as storing a
 * token where the system's secure storage is unavailable (as on a Linux desktop without a keyring).
 * @param error What was thrown.
 * @returns Returns the reason, in the main process's own words where it gave any.
 */
export function failureReason(error: unknown): string {
  const message: string = (error instanceof Error ? error.message : String(error))
    .replace(REMOTE_WRAPPING, '')
    .trim();
  return message.length > 0
    ? $localize`:Says a code-hosting change failed, then why in the system's words:That didn't work: ${message}:reason:`
    : $localize`:Says a code-hosting change failed with no reason given:That didn't work, and no reason was given.`;
}
