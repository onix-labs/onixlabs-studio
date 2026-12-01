/**
 * Describes the repository's `LICENSE`, as the renderer imports it whole with the build's text loader
 * (`with { loader: 'text' }`), so the About dialog shows what the file says at build time (#1614).
 */
declare module '*/LICENSE' {
  /**
   * Gets the file's text.
   */
  const text: string;
  export default text;
}
