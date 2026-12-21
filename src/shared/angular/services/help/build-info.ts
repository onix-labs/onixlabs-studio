/**
 * Describes when the running renderer was built and from which commit, as
 * `scripts/generate-build-info.mjs` records them in `build-info.json` (#1614).
 */
export interface BuildInfo {
  /**
   * Gets the full hash of the commit built, or null when the build could not say.
   */
  readonly commit: string | null;

  /**
   * Gets when the build ran, as an ISO 8601 timestamp, or null for a development build, which has no
   * build-info file.
   */
  readonly date: string | null;
}

/**
 * The build info of a development build, which records none.
 */
export const DEVELOPMENT_BUILD: BuildInfo = { commit: null, date: null };

/**
 * Reads a build-info file's content, keeping only what is well formed.
 * @param value The parsed file, or undefined when the build has none.
 * @returns Returns the build info, with null for whatever the file does not say.
 */
export function parseBuildInfo(value: unknown): BuildInfo {
  if (typeof value !== 'object' || value === null) {
    return DEVELOPMENT_BUILD;
  }
  const commit: unknown = Reflect.get(value, 'commit');
  const date: unknown = Reflect.get(value, 'date');
  return {
    commit: typeof commit === 'string' && /^[0-9a-f]{7,40}$/.test(commit) ? commit : null,
    date: typeof date === 'string' && !Number.isNaN(Date.parse(date)) ? date : null,
  };
}
