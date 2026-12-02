/**
 * The folders, relative to a repository's root, that hold git worktrees kept inside it (#1677): Studio's
 * own, and Claude Code's. Each worktree is a whole other copy of the repository's files, so Studio's
 * explorers, Find in Files and the file watcher leave them alone — they are opened as workspaces of their
 * own instead.
 */
export const WORKTREE_FOLDERS: readonly string[] = ['.studio/worktrees', '.claude/worktrees'];

/**
 * Determines whether two path segments, one after the other, name a worktree folder.
 * @param parent The first segment, such as `.studio`.
 * @param name The second, such as `worktrees`.
 * @returns Returns true when they do.
 */
export function isWorktreeFolder(parent: string | undefined, name: string | undefined): boolean {
  return (
    parent !== undefined &&
    name !== undefined &&
    WORKTREE_FOLDERS.includes(`${parent.toLowerCase()}/${name.toLowerCase()}`)
  );
}
