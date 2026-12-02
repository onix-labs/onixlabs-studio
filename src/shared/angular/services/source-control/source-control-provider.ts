import type {
  VcsConflictResolution,
  VcsIgnoreRule,
  VcsParams,
  VcsSshHost,
  VcsWorktree,
} from '@shared/api/version-control-protocol';
import { GitMergeMode, GitOperationState } from '@shared/api/source-control-channels';
import {
  GitBranch,
  GitCommit,
  GitFileChange,
  GitRemote,
  GitStash,
  GitTag,
} from '../repository/repository-data';

/**
 * Describes a repository's working-tree status.
 */
export interface ParsedStatus {
  /**
   * Gets the current branch name, or null when the head is detached.
   */
  readonly branch: string | null;

  /**
   * Gets the upstream branch name, or null when there is none.
   */
  readonly upstream: string | null;

  /**
   * Gets the number of commits ahead of the upstream.
   */
  readonly ahead: number;

  /**
   * Gets the number of commits behind the upstream.
   */
  readonly behind: number;

  /**
   * Gets the staged changes (index versus HEAD).
   */
  readonly staged: readonly GitFileChange[];

  /**
   * Gets the unstaged changes (working tree versus index), including untracked files.
   */
  readonly unstaged: readonly GitFileChange[];

  /**
   * Gets the paths left conflicted by an unfinished merge or rebase. Kept apart from the other two: a
   * conflicted path is not a change waiting to be staged, and cannot be committed as it stands.
   */
  readonly conflicted: readonly GitFileChange[];

  /**
   * Gets the paths the version-control system ignores, relative to the repository root — a whole
   * ignored directory as one entry ending in `/` (#860). Absent or empty when the plugin does not report them.
   */
  readonly ignored?: readonly string[];
}

/**
 * Describes a repository's refs: local branches, remotes with their branches, and tags.
 */
export interface ParsedRefs {
  /**
   * Gets the local branches.
   */
  readonly branches: readonly GitBranch[];

  /**
   * Gets the remotes, grouped by remote name.
   */
  readonly remotes: readonly GitRemote[];

  /**
   * Gets the tags.
   */
  readonly tags: readonly GitTag[];

  /**
   * Gets the default branch merges are measured against, when the plugin said (#887).
   */
  readonly defaultBranch?: string;
}

/**
 * Describes a push: which branch goes where, and whether the push claims the upstream.
 */
export interface PushTarget {
  /**
   * Gets the remote to push to.
   */
  readonly remote: string;

  /**
   * Gets the branch to push. Naming it is what allows a branch that is not checked out to be pushed.
   */
  readonly branch: string;

  /**
   * Gets a value indicating whether the push claims the upstream. True publishes a branch that has
   * none; false leaves an existing upstream alone, which must not be silently repointed.
   */
  readonly setUpstream: boolean;
}

/**
 * Describes the outcome of a mutating operation (stage, commit, …).
 */
export interface MutationResult {
  /**
   * Gets a value indicating whether the operation succeeded.
   */
  readonly success: boolean;

  /**
   * Gets the error message, when the operation failed.
   */
  readonly error?: string;

  /**
   * Gets a stable identifier for a failure the caller answers differently from any other. Present so
   * a caller never has to read git's prose to tell one refusal from another.
   */
  readonly code?: string;

  /**
   * Gets the SSH server an SSH failure names (#1255), untrusted until checked, or undefined.
   */
  readonly sshHost?: VcsSshHost;

  /**
   * Gets the tool's own output, when the error rewords it, or undefined.
   */
  readonly output?: string;
}

/**
 * Holds the two sides of a file's diff.
 */
export interface FileDiff {
  /**
   * Gets the file's content before the change (the diff's original side).
   */
  readonly original: string;

  /**
   * Gets the file's content after the change (the diff's modified side).
   */
  readonly modified: string;
}

/**
 * Abstracts a version-control backend for a single opened repository, so the source-control surfaces
 * (the repository tab and the workspace's lightweight integration) consume any system uniformly.
 * {@link import('./version-control-provider').VersionControlProvider} implements it over the
 * version-control protocol, whichever plugin answers (#816).
 */
export interface SourceControlProvider {
  /**
   * Gets the repository's absolute root path.
   */
  readonly root: string;

  /**
   * Reads the working-tree status (branch, ahead/behind, staged, and unstaged changes).
   * @returns Returns the parsed status.
   */
  getStatus(): Promise<ParsedStatus>;

  /**
   * Reads the multi-step operation the working tree is in the middle of, if any. A backend that has
   * no such notion reports a null kind, and the surfaces show nothing.
   * @returns Returns the operation state.
   */
  getOperationState(): Promise<GitOperationState>;

  /**
   * Reads the commit history (newest first) with parents and ref decorations.
   * @param limit The maximum number of commits to read.
   * @param all Whether to read every branch's history rather than only the checked-out branch's.
   * @param path A repository-relative path to read only the history of (#1044); the plugin must
   * support `pathHistory`.
   * @returns Returns the commits.
   */
  getCommits(limit: number, all?: boolean, path?: string): Promise<GitCommit[]>;

  /**
   * Reads the branches, remotes, and tags.
   * @returns Returns the parsed refs.
   */
  getRefs(): Promise<ParsedRefs>;

  /**
   * Reads the stash entries (newest first).
   * @returns Returns the stashes.
   */
  getStashes(): Promise<GitStash[]>;

  /**
   * Reads the repository's worktrees, the main one first (#1677). Empty where the plugin has none.
   * @returns Returns the worktrees.
   */
  getWorktrees(): Promise<VcsWorktree[]>;

  /**
   * Adds a worktree (#1677).
   * @param worktree Its directory, its branch, whether to make the branch and from what, and the folder
   * to keep out of version control first.
   * @returns Returns the outcome.
   */
  addWorktree(worktree: VcsParams<'addWorktree'>): Promise<MutationResult>;

  /**
   * Removes a worktree and its directory (#1677).
   * @param path Its directory.
   * @param force Whether to remove it whatever changes it holds.
   * @returns Returns the outcome.
   */
  removeWorktree(path: string, force: boolean): Promise<MutationResult>;

  /**
   * Forgets the worktrees whose directories are gone (#1677).
   * @returns Returns the outcome.
   */
  pruneWorktrees(): Promise<MutationResult>;

  /**
   * Reads the files changed by a commit.
   * @param commit The commit to inspect.
   * @returns Returns the changed files.
   */
  getCommitFiles(commit: GitCommit): Promise<GitFileChange[]>;

  /**
   * Reads the two sides of a changed file's diff, resolving its revision context.
   * @param file The changed file.
   * @returns Returns the diff content.
   */
  getFileDiff(file: GitFileChange): Promise<FileDiff>;

  /**
   * Discards the uncommitted changes to paths: tracked files are restored to `HEAD` (index and
   * working tree), untracked files are deleted. Destructive; the caller confirms first.
   * @param paths The repository-relative paths to discard; must not be empty.
   * @returns Returns the outcome.
   */
  discard(paths: readonly string[]): Promise<MutationResult>;

  /**
   * Stages paths into the index, or the whole working tree when no paths are given.
   * @param paths The repository-relative paths to stage, or an empty array to stage everything.
   * @returns Returns the outcome.
   */
  stage(paths: readonly string[]): Promise<MutationResult>;

  /**
   * Unstages paths from the index, or the whole index when no paths are given.
   * @param paths The repository-relative paths to unstage, or an empty array to unstage everything.
   * @returns Returns the outcome.
   */
  unstage(paths: readonly string[]): Promise<MutationResult>;

  /**
   * Adds rules to the repository's ignore list (#1043). Refused by a plugin without `ignore`.
   * @param rules The rules to add.
   * @returns Returns the outcome.
   */
  ignore(rules: readonly VcsIgnoreRule[]): Promise<MutationResult>;

  /**
   * Takes paths out of version control, leaving them on disk (#1043). Refused by a plugin without
   * `stopTracking`.
   * @param paths The repository-relative paths; must not be empty.
   * @returns Returns the outcome.
   */
  stopTracking(paths: readonly string[]): Promise<MutationResult>;

  /**
   * Settles one conflicted file whole and marks it resolved (#1321): the user's side, the other side,
   * or — for a file one side deleted — kept or deleted. Refused by a plugin without `resolveConflicts`.
   * @param path The repository-relative path.
   * @param resolution How to settle it.
   * @returns Returns the outcome.
   */
  resolveConflict(path: string, resolution: VcsConflictResolution): Promise<MutationResult>;

  /**
   * Reads a file as it stands on disk, through the plugin, so a conflicted file can be checked for the
   * markers git left in it before it is marked resolved (#1321).
   * @param path The repository-relative path.
   * @returns Returns its content, empty when it cannot be read.
   */
  readWorkingFile(path: string): Promise<string>;

  /**
   * Commits the staged changes with a message.
   * @param message The commit message.
   * @returns Returns the outcome.
   */
  commit(message: string): Promise<MutationResult>;

  /**
   * Stashes the working-tree changes.
   * @returns Returns the outcome.
   */
  stash(): Promise<MutationResult>;

  /**
   * Restores a stash onto the working tree, keeping it on the stack.
   * @param index The stack index of the stash (0 is the most recent).
   * @returns Returns the outcome.
   */
  applyStash(index: number): Promise<MutationResult>;

  /**
   * Restores a stash onto the working tree and drops it from the stack.
   * @param index The stack index of the stash (0 is the most recent).
   * @returns Returns the outcome.
   */
  popStash(index: number): Promise<MutationResult>;

  /**
   * Deletes a stash without restoring it. Destructive; the caller confirms first.
   * @param index The stack index of the stash (0 is the most recent).
   * @returns Returns the outcome.
   */
  dropStash(index: number): Promise<MutationResult>;

  /**
   * Checks out an existing branch.
   * @param branch The branch name.
   * @returns Returns the outcome.
   */
  checkout(branch: string): Promise<MutationResult>;

  /**
   * Creates a branch at the current head, optionally checking it out.
   * @param name The new branch name.
   * @param checkout Whether to check the new branch out.
   * @returns Returns the outcome.
   */
  createBranch(name: string, checkout: boolean): Promise<MutationResult>;

  /**
   * Fetches all remotes, pruning deleted remote-tracking branches.
   * @returns Returns the outcome.
   */
  fetch(): Promise<MutationResult>;

  /**
   * Fetches one ref from a remote into a local branch. Which ref carries a pull request's head is
   * the forge's convention rather than git's, so the source ref is supplied by the caller.
   * @param remote The remote to fetch from.
   * @param sourceRef The ref on the remote to fetch.
   * @param localBranch The local branch to create or update.
   * @returns Returns the outcome.
   */
  fetchRef(remote: string, sourceRef: string, localBranch: string): Promise<MutationResult>;

  /**
   * Pulls the current branch from its upstream.
   * @returns Returns the outcome.
   */
  pull(): Promise<MutationResult>;

  /**
   * Pushes a branch. Naming one is what allows a branch that is not checked out to be pushed; with no
   * target the checked-out branch goes to its configured upstream.
   * @param target The branch to push and where, or undefined to push the checked-out branch to its
   * existing upstream.
   * @returns Returns the outcome.
   */
  push(target?: PushTarget): Promise<MutationResult>;

  /**
   * Deletes a local branch. Destructive; the caller confirms first.
   * @param name The branch name.
   * @param force Whether to delete a branch whose commits are not merged anywhere.
   * @returns Returns the outcome, coded `branch-not-merged` when an unforced delete was refused
   * because the branch still holds commits of its own.
   */
  deleteBranch(name: string, force: boolean): Promise<MutationResult>;

  /**
   * Renames a local branch, including the checked-out one.
   * @param from The current branch name.
   * @param to The new branch name.
   * @returns Returns the outcome.
   */
  renameBranch(from: string, to: string): Promise<MutationResult>;

  /**
   * Points a local branch's upstream at a remote-tracking branch, or clears it.
   * @param branch The local branch.
   * @param upstream The remote-tracking branch to track, or null to clear the upstream.
   * @returns Returns the outcome.
   */
  setUpstream(branch: string, upstream: string | null): Promise<MutationResult>;

  /**
   * Fetches one remote, rather than all of them.
   * @param remote The remote to fetch.
   * @returns Returns the outcome.
   */
  fetchRemote(remote: string): Promise<MutationResult>;

  /**
   * Prunes one remote's tracking branches that no longer exist on it.
   * @param remote The remote to prune.
   * @returns Returns the outcome.
   */
  pruneRemote(remote: string): Promise<MutationResult>;

  /**
   * Adds a remote.
   * @param name The remote name.
   * @param url The remote URL.
   * @returns Returns the outcome.
   */
  addRemote(name: string, url: string): Promise<MutationResult>;

  /**
   * Removes a remote, along with its tracking branches. Destructive; the caller confirms first.
   * @param name The remote name.
   * @returns Returns the outcome.
   */
  removeRemote(name: string): Promise<MutationResult>;

  /**
   * Creates a local branch tracking a remote-tracking branch, and checks it out.
   * @param remoteBranch The remote-tracking branch, as `origin/main`.
   * @param localBranch The local branch to create.
   * @returns Returns the outcome.
   */
  checkoutTracking(remoteBranch: string, localBranch: string): Promise<MutationResult>;

  /**
   * Merges a branch into the checked-out one.
   * @param branch The branch to merge in.
   * @param mode How the merge records its result.
   * @returns Returns the outcome, coded `conflicted` when the merge stopped on conflicts rather than
   * failing outright.
   */
  merge(branch: string, mode: GitMergeMode): Promise<MutationResult>;

  /**
   * Replays the checked-out branch onto another. Rewrites history; the caller confirms first.
   * @param onto The branch to replay onto.
   * @returns Returns the outcome, coded `conflicted` when the rebase stopped on conflicts.
   */
  rebase(onto: string): Promise<MutationResult>;

  /**
   * Carries on the operation in flight, once its conflicts have been resolved.
   * @returns Returns the outcome.
   */
  continueOperation(): Promise<MutationResult>;

  /**
   * Skips the commit the operation in flight is stuck on, dropping its changes.
   * @returns Returns the outcome.
   */
  skipOperation(): Promise<MutationResult>;

  /**
   * Abandons the operation in flight, returning the working tree to where it started.
   * @returns Returns the outcome.
   */
  abortOperation(): Promise<MutationResult>;

  /**
   * Creates a tag at a commit, annotated when a message is given.
   * @param name The tag name.
   * @param commit The commit to tag.
   * @param message The annotation message, or undefined for a lightweight tag.
   * @returns Returns the outcome.
   */
  createTag(name: string, commit: string, message?: string): Promise<MutationResult>;

  /**
   * Deletes a local tag. Destructive; the caller confirms first.
   * @param name The tag name.
   * @returns Returns the outcome.
   */
  deleteTag(name: string): Promise<MutationResult>;

  /**
   * Deletes a tag on a remote. Destructive for everyone who has fetched it, not just the caller.
   * @param remote The remote to delete on.
   * @param name The tag name.
   * @returns Returns the outcome.
   */
  deleteRemoteTag(remote: string, name: string): Promise<MutationResult>;

  /**
   * Deletes a branch on a remote, and its remote-tracking branch (#887), only while the remote's
   * branch still points at the expected commit. Destructive for everyone who works from that remote;
   * the caller confirms first.
   * @param remote The remote to delete on.
   * @param name The branch's name on the remote, without the remote.
   * @param expected The commit the remote's branch must still point at; the remote refuses otherwise.
   * @returns Returns the outcome.
   */
  deleteRemoteBranch(remote: string, name: string, expected: string): Promise<MutationResult>;

  /**
   * Pushes one tag to a remote.
   * @param remote The remote to push to.
   * @param name The tag name.
   * @returns Returns the outcome.
   */
  pushTag(remote: string, name: string): Promise<MutationResult>;

  /**
   * Pushes every local tag to a remote.
   * @param remote The remote to push to.
   * @returns Returns the outcome.
   */
  pushAllTags(remote: string): Promise<MutationResult>;

  /**
   * Releases the repository, freeing any backend resources.
   * @returns Returns a promise that resolves once the repository has been released.
   */
  close(): Promise<void>;
}
