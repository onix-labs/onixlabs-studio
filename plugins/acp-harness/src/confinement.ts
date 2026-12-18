// Where a turn may write: the containment arithmetic behind the agent's file writes.
//
// ⚠️ Reproduced from the Claude harness's `confinement.ts` (itself reproduced from Studio's
// `write-confinement.ts`), because a harness shares no code with another. **The boundary itself is
// Studio's, and it arrives in the turn envelope**; what lives here is only the arithmetic that applies
// it. Paths are `..`-normalised and taken to where they really are, symbolic links followed, so a link
// planted inside a root that points outside it names a place outside it (audit S8).
//
// ⛔ This guards the writes an agent asks this harness to make (`fs/write_text_file`). Writes an agent
// makes itself, with its own tools, never pass through here; those reach the user as permission
// requests, decided in `policy.ts`.

import { existsSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * How many dangling links {@link realPathOf} follows before calling them a cycle, matching the limit
 * the kernels it runs on apply themselves.
 */
const MAX_LINK_HOPS: number = 40;

/**
 * Resolves a path to where it really is: symbolic links followed, for as much of the path as exists.
 * A write's target usually does not exist yet, so the longest existing prefix is resolved and the rest
 * appended. A link whose target does not exist yet is followed too: `existsSync` calls it absent, but
 * a write through it creates the target, wherever that is.
 * @param resolved An absolute, `..`-normalised path.
 * @returns Returns the real path, or the path as given when nothing of it exists or it runs into a
 * cycle of links, which no write can pass through.
 */
export function realPathOf(resolved: string): string {
  let existing: string = resolved;
  const trailing: string[] = [];
  let hops: number = 0;
  while (!existsSync(existing)) {
    const link: string | null = danglingLinkTarget(existing);
    if (link !== null) {
      hops += 1;
      if (hops > MAX_LINK_HOPS) {
        return resolved;
      }
      existing = resolve(dirname(existing), link);
      continue;
    }
    const parent: string = dirname(existing);
    if (parent === existing) {
      return resolved;
    }
    trailing.unshift(existing.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
    existing = parent;
  }
  try {
    return join(realpathSync.native(existing), ...trailing);
  } catch {
    return resolved;
  }
}

/**
 * Reads where a link points, for a path `existsSync` has already called absent.
 * @param absent The path to read.
 * @returns Returns the link's target as written, or null when the path is not a link.
 */
function danglingLinkTarget(absent: string): string | null {
  try {
    return readlinkSync(absent);
  } catch {
    return null;
  }
}

/**
 * Determines whether a resolved target equals or sits beneath a resolved root.
 * @param resolvedTarget The already-resolved absolute target.
 * @param resolvedRoot The already-resolved absolute root.
 * @returns Returns true when the target is within the root.
 */
function isWithin(resolvedTarget: string, resolvedRoot: string): boolean {
  if (resolvedTarget === resolvedRoot) {
    return true;
  }
  const rel: string = relative(resolvedRoot, resolvedTarget);
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Determines whether a write is allowed given the run's confinement roots.
 *
 * The target resolves against the first root — the run's working directory, matching the SDK's `cwd` —
 * so a relative path anchors to the workspace rather than to wherever this process happens to be.
 * @param target The write target from the tool input.
 * @param roots The absolute confinement roots; the first is the working directory.
 * @returns Returns true when the write is within the roots.
 */
export function isWriteWithinRoots(target: string, roots: readonly string[]): boolean {
  if (roots.length === 0) {
    return true;
  }
  const resolvedTarget: string = realPathOf(
    isAbsolute(target) ? resolve(target) : resolve(roots[0], target),
  );
  return roots.some((root: string): boolean => isWithin(resolvedTarget, realPathOf(resolve(root))));
}

/**
 * Determines whether a write is blocked by the user's deny list, which is consulted even inside an
 * allowed root as a sharper guard than the coarse root check.
 *
 * A deny entry is either an **absolute path** (blocking the target when it equals or sits beneath it)
 * or a bare **path segment** (blocking the target when any segment of its resolved path equals it —
 * `.git`, `.env`, `secrets`, `node_modules`). On macOS and Windows, whose file systems ignore case by
 * default, a segment matches whatever its case: `.ENV` is the same file as `.env` there.
 * @param target The write target from the tool input.
 * @param denyList The user's deny entries.
 * @param base The directory a relative target resolves against.
 * @param platform The platform; defaults to this process's.
 * @returns Returns true when the write is denied.
 */
export function isWriteDenied(
  target: string,
  denyList: readonly string[],
  base: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const fold: (text: string) => string =
    platform === 'darwin' || platform === 'win32'
      ? (text: string): string => text.toLowerCase()
      : (text: string): string => text;
  if (denyList.length === 0) {
    return false;
  }
  const named: string = isAbsolute(target) ? resolve(target) : resolve(base, target);
  // Both the name and the place: a link cannot reach a denied place under another name, and a denied
  // segment in the name itself still counts.
  const candidates: readonly string[] = [...new Set<string>([named, realPathOf(named)])];
  return candidates.some((resolvedTarget: string): boolean => {
    const segments: readonly string[] = resolvedTarget
      .split(sep)
      .filter((segment: string): boolean => segment.length > 0)
      .map(fold);
    return denyList.some((entry: string): boolean => {
      if (entry.length === 0) {
        return false;
      }
      if (isAbsolute(entry)) {
        const resolvedEntry: string = realPathOf(resolve(entry));
        return resolvedTarget === resolvedEntry || isWithin(resolvedTarget, resolvedEntry);
      }
      return segments.includes(fold(entry));
    });
  });
}
