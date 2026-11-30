/**
 * Tests whether an error is the SecurityError a destroyed child window raises when its members are
 * touched. Matched by name rather than by `instanceof DOMException`, because the exception may come
 * from the child's realm, whose `DOMException` is not this window's.
 * @param error The error to test.
 * @returns Returns true when the error is a SecurityError.
 */
export function isSecurityError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'SecurityError'
  );
}
