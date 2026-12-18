import { lstatSync, realpathSync } from 'node:fs';
import * as nodePath from 'node:path';

/**
 * Defines what deciding a write path reads from the disk, injected so the rule can be specified for
 * every platform's spellings from any one of them.
 */
export interface PathProbe {
  /**
   * Gets the platform's path rules (`node:path`, or `path.win32` in a spec).
   */
  readonly paths: typeof nodePath.posix;

  /**
   * Resolves a path that exists to where it really is, every link on the way followed, in the
   * operating system's own spelling (8.3 names, `\\?\`, `\\localhost\C$` and firmlinks taken out).
   * @param path The path.
   * @returns Returns the resolved path.
   * @throws {@link Error} When the path does not exist.
   */
  realpath(path: string): string;

  /**
   * Identifies the file or folder at a path, not following a link.
   * @param path The path.
   * @returns Returns its device and inode.
   * @throws {@link Error} When the path does not exist.
   */
  identity(path: string): { readonly dev: number; readonly ino: number };
}

/**
 * The real disk.
 */
const DISK: PathProbe = {
  paths: nodePath,
  realpath: (path: string): string => realpathSync.native(path),
  identity: (path: string): { readonly dev: number; readonly ino: number } => {
    const stats: { dev: number; ino: number } = lstatSync(path);
    return { dev: stats.dev, ino: stats.ino };
  },
};

/**
 * Decides whether a workspace's file may let agents write to a path (#1167), and answers the path the
 * write gate is handed. The rule is the simplest that holds whatever the path's spelling: a workspace
 * may only allow a path **inside the workspace itself**. Anything outside it, however near, is set in
 * Settings instead.
 *
 * The path must already be what it resolves to: the longest part of it that exists is resolved on the
 * disk, links followed, and if that differs from what is written in any way (a link on the way, `/tmp`
 * for `/private/tmp`, `/Volumes/Macintosh HD`, an 8.3 name, `\\?\` or `\\localhost\C$`) the path is
 * refused. It is then inside the workspace only if walking up from it on the disk reaches the
 * workspace's own folder, compared by device and inode rather than by name, so a firmlink or a second
 * spelling of the same folder cannot pass for it. Decided afresh at the start of every run, so a link
 * re-pointed after the user accepted the path refuses it from then on.
 * @param root The workspace root.
 * @param path The path the workspace's file allows.
 * @param probe What is read from the disk.
 * @returns Returns the path to hand the write gate, or undefined when the workspace may not allow it.
 */
export function workspaceWritePath(
  root: string,
  path: string,
  probe: PathProbe = DISK,
): string | undefined {
  const { isAbsolute, join } = probe.paths;
  if (!isAbsolute(path) || !isAbsolute(root)) {
    return undefined;
  }
  try {
    const workspace: { readonly dev: number; readonly ino: number } = probe.identity(
      probe.realpath(root),
    );
    const { existing, rest } = longestExisting(path, probe);
    if (existing === undefined) {
      return undefined;
    }
    const resolved: string = rest.length === 0 ? existing : join(existing, ...rest);
    if (resolved !== path) {
      return undefined;
    }
    return holds(existing, workspace, probe) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the longest part of a path that exists.
 * @param path The absolute path.
 * @param probe What is read from the disk.
 * @returns Returns that part resolved, and the names after it that do not exist yet.
 */
function longestExisting(
  path: string,
  probe: PathProbe,
): { readonly existing: string | undefined; readonly rest: readonly string[] } {
  const rest: string[] = [];
  let current: string = path;
  for (;;) {
    try {
      return { existing: probe.realpath(current), rest };
    } catch {
      const parent: string = probe.paths.dirname(current);
      if (parent === current) {
        return { existing: undefined, rest };
      }
      rest.unshift(probe.paths.basename(current));
      current = parent;
    }
  }
}

/**
 * Determines whether a folder is the workspace or inside it, by walking up from it on the disk.
 * @param folder The resolved folder.
 * @param workspace The workspace folder's device and inode.
 * @param probe What is read from the disk.
 * @returns Returns true when the walk reaches the workspace.
 */
function holds(
  folder: string,
  workspace: { readonly dev: number; readonly ino: number },
  probe: PathProbe,
): boolean {
  let current: string = folder;
  for (;;) {
    const here: { readonly dev: number; readonly ino: number } = probe.identity(current);
    if (here.dev === workspace.dev && here.ino === workspace.ino) {
      return true;
    }
    const parent: string = probe.paths.dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}
