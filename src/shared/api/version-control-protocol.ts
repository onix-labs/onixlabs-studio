// The version-control protocol shared between the Electron main process and every version-control
// plugin (#804, #815). Keep this module platform-neutral (no Node or DOM dependencies) so both
// compilation targets can import it.
//
// Version control is a plugin like every other seam: Studio defines what a version-control system can
// be asked, and a plugin — Git first; Subversion, Mercurial and others later — answers. Core runs no
// version-control tool of its own.
//
// The transport is newline-delimited JSON over standard streams, exactly as for decoders: one request
// object per line in, one response object per line out, correlated by `id`. A plugin is long-running
// for the session rather than spawned per request, so its start-up cost is paid once.
//
// ⛔ Every answer is TYPED. A plugin parses its own tool's output and returns the domain objects below;
// nothing on Studio's side of the seam ever reads a tool's raw output. That is what lets one renderer
// serve every version-control system, and it is why the porcelain parsing the renderer does for git
// today moves behind this protocol (#816).

/**
 * Holds the protocol version this build speaks. A plugin announcing a different major version is
 * refused rather than spoken to: one that misreads a request does something to the user's repository
 * other than what they asked, and that is worse than doing nothing.
 */
// 1.1 (#806) adds the `init` request and its capability, so a new project can start with a repository
// of its own. An addition, so a 1.0 plugin is still understood: it simply does not offer `init`.
// 1.2 (#1043) adds `ignore` and `stopTracking`, each behind a capability of its own, so the explorers can
// keep a path out of version control. An addition: a 1.1 plugin simply does not offer them.
// 1.3 (#1044) adds `log`'s optional `path`, behind `pathHistory`, so a file's or folder's history can be
// read on its own. An addition: a plugin without the capability is never sent a path.
// 1.4 (#1321) adds `resolveConflict`, behind `resolveConflicts`, so a conflicted file can be settled
// whole — the user's side, the other side, or for a file one side deleted, kept or deleted — and a
// conflicted file change's optional `conflict`, which tells a deleted file from conflicting content.
// Additions: a 1.3 plugin offers neither, and its conflicts read as content.
// 1.5 (#887) adds a local branch's optional `mergedInto` (the default branch its tip is already
// reachable from) and `upstreamGone` (its upstream was deleted on the remote), so the Repository panel
// can mark branches that are safe to clean up. Additions: a 1.4 plugin sends neither, and no branch is
// marked.
// 1.6 (#887) adds `deleteRemoteBranch`, behind `deleteRemoteBranches`, so Delete Merged Branches can
// remove a merged branch's copy on its remote — only while the remote still has the commit Studio
// expects — and, so nothing that must stay is offered: the refs' optional `defaultBranch`, each
// remote's `defaultBranch`, a remote-tracking branch's `mergedInto`, and a local branch's
// `otherWorktree`. Additions: a 1.5 plugin offers none of them, and only local branches are deleted.
// 1.7 (#1255) adds the failure codes `ssh-key-rejected` and `ssh-host-unknown`, with a failure's optional
// `sshHost` (the server SSH named) and `output` (the tool's own words), so Studio can say in the user's
// language what to do about the two SSH failures a non-interactive run cannot get past. Additions: a
// 1.6 plugin sends none of them, and its `error` is shown as it always was.
// 1.8 (#1677) adds the version-control system's own worktrees, behind `worktrees`: `listWorktrees`,
// `addWorktree`, `removeWorktree` and `pruneWorktrees`, and the failure code `branch-in-use` for a branch
// another worktree has checked out. Additions: a 1.7 plugin offers none of them.
export const VERSION_CONTROL_PROTOCOL_VERSION: string = '1.8';

/**
 * Names one optional capability a version-control plugin can advertise.
 *
 * Everything not listed here — status, history, diffs, commit, branches — every version-control system
 * has, so a plugin is not asked to declare it. A capability absent from a plugin's handshake means the
 * UI does not offer the corresponding affordance at all, and the host refuses its operations without
 * asking the plugin: a control not offered is a gap, where one offered and unhonoured is a control
 * that lies.
 */
export type VersionControlCapability =
  /**
   * A staging area between the working tree and a commit (git's index). Subversion has none, so a
   * plugin without it commits the working tree's changes directly.
   */
  | 'stagingArea'

  /**
   * Shelving uncommitted changes and bringing them back.
   */
  | 'stash'

  /**
   * Named, immovable references to commits.
   */
  | 'tags'

  /**
   * Named remote repositories: fetch, pull, push, and tracking branches.
   */
  | 'remotes'

  /**
   * Merging one branch into another, including stopping on conflicts and being told how to finish.
   */
  | 'merge'

  /**
   * Replaying a branch onto another. Rewrites history.
   */
  | 'rebase'

  /**
   * Copying a repository from a URL into a new directory.
   */
  | 'clone'

  /**
   * Making a new, empty repository in a directory (1.1, #806).
   */
  | 'init'

  /**
   * Making extra, independent checkouts of one repository side by side, for parallel work — what an
   * agent team's workers (#808) are built on.
   */
  | 'parallelCheckouts'

  /**
   * Reading and setting the user's global committer identity.
   */
  | 'identity'

  /**
   * Reading the history of every branch at once, not just the checked-out one, so the history can
   * draw branches side by side (#882).
   */
  | 'allBranchHistory'

  /**
   * Adding rules to the repository's ignore list, so untracked paths stop being offered (1.2, #1043).
   */
  | 'ignore'

  /**
   * Taking tracked paths out of version control while keeping them on disk (1.2, #1043).
   */
  | 'stopTracking'

  /**
   * Reading the history of one file or folder — only the commits that touched it, a file's followed
   * across renames where the system can (1.3, #1044).
   */
  | 'pathHistory'

  /**
   * Settling a conflicted file whole, by taking one side of it (1.4, #1321).
   */
  | 'resolveConflicts'

  /**
   * Deleting a branch on a remote, so a merged branch can be cleaned up there as well as locally
   * (1.6, #887).
   */
  | 'deleteRemoteBranches'

  /**
   * The version-control system's own worktrees: more working trees of one repository, each on a branch
   * of its own and sharing its history (1.8, #1677) — git's `worktree`, which is also how agents work on
   * several tasks at once.
   */
  | 'worktrees';

/**
 * Lists every optional capability. Closed on purpose, like a decoder's formats: a capability is the join
 * between what a plugin says and what a surface checks, so a misspelled one would not fail — it would
 * silently never be offered.
 */
export const VERSION_CONTROL_CAPABILITIES: readonly VersionControlCapability[] = [
  'stagingArea',
  'stash',
  'tags',
  'remotes',
  'merge',
  'rebase',
  'clone',
  'init',
  'parallelCheckouts',
  'identity',
  'allBranchHistory',
  'ignore',
  'stopTracking',
  'pathHistory',
  'resolveConflicts',
  'deleteRemoteBranches',
  'worktrees',
];

/**
 * Lists the capabilities a plugin's handshake confirms on its own, without its manifest declaring them
 * (#1043).
 *
 * Every other capability must be declared and confirmed both: a manifest is a promise, the handshake
 * the plugin answering. These arrived after builds that refuse a manifest naming a capability they
 * do not know — and the curated index is read by every installed build — so a manifest declaring them
 * would make the plugin uninstallable on those builds. A plugin confirms them at start-up instead, and
 * an older build, which drops capabilities it does not know from a handshake, never offers them.
 */
export const VCS_HANDSHAKE_CAPABILITIES: readonly VersionControlCapability[] = [
  'ignore',
  'stopTracking',
  'pathHistory',
  'resolveConflicts',
  'deleteRemoteBranches',
  'worktrees',
];

/**
 * Names where a plugin's tool comes from, which the user chooses in Settings exactly as they choose the
 * Claude provider's executable.
 *
 * - `installed`: the tool found on the machine (on the `PATH`).
 * - `bundled`: a copy the plugin ships in its own payload.
 * - `custom`: an absolute path the user gives.
 */
export type VersionControlExecutableMode = 'installed' | 'bundled' | 'custom';

/**
 * Lists where a plugin's tool may come from.
 */
export const VERSION_CONTROL_EXECUTABLE_MODES: readonly VersionControlExecutableMode[] = [
  'installed',
  'bundled',
  'custom',
];

/**
 * Describes the user's choice of which tool a plugin runs.
 */
export interface VersionControlExecutableChoice {
  /**
   * Gets where the tool comes from.
   */
  readonly mode: VersionControlExecutableMode;

  /**
   * Gets the absolute path used when the mode is `custom`, empty otherwise.
   */
  readonly path: string;
}

/**
 * Describes one rule added to a repository's ignore list, in terms every version-control system can
 * honour; the plugin writes it in its own system's syntax (1.2, #1043).
 *
 * - `path`: one file or directory, relative to the repository root with forward slashes.
 * - `extension`: every file with the extension, anywhere in the repository — without the dot.
 */
export type VcsIgnoreRule =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'extension'; readonly extension: string };

/**
 * Describes how a change affects a file.
 */
export type VcsChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'conflicted';

/**
 * Describes one changed file, as a plugin reports it.
 *
 * Only what the version-control system knows. What the renderer adds for display — the file's
 * language, the loaded contents of either side — is the renderer's business and never crosses the wire.
 */
export interface VcsFileChange {
  /**
   * Gets the path relative to the repository root, with forward slashes.
   */
  readonly path: string;

  /**
   * Gets the path before a rename, when the change is one.
   */
  readonly previousPath?: string;

  /**
   * Gets how the change affects the file.
   */
  readonly status: VcsChangeStatus;

  /**
   * Gets the number of lines added, or 0 when unknown.
   */
  readonly additions: number;

  /**
   * Gets the number of lines removed, or 0 when unknown.
   */
  readonly deletions: number;

  /**
   * Gets whether the file is not yet tracked at all.
   */
  readonly untracked?: boolean;

  /**
   * Gets what a conflicted file's conflict is (1.4, #1321): conflicting `content`, or one side having
   * `deleted` the file the other changed. Absent for a file that is not conflicted, and from a plugin
   * that predates it, whose conflicts are read as content.
   */
  readonly conflict?: VcsConflictKind;
}

/**
 * Names what a conflicted file's conflict is: conflicting content, or a file one side deleted.
 */
export type VcsConflictKind = 'content' | 'deleted';

/**
 * Names how a conflicted file is settled whole (1.4, #1321).
 *
 * - `yours`: the user's own side. The plugin maps it onto the tool's own word, which for git swaps in a
 *   rebase: there the user's work is the commit being replayed, not the branch being replayed onto.
 * - `theirs`: the other side.
 * - `keepFile`: for a file one side deleted, keep it as it stands on disk.
 * - `deleteFile`: for a file one side deleted, delete it.
 */
export type VcsConflictResolution = 'yours' | 'theirs' | 'keepFile' | 'deleteFile';

/**
 * Describes a repository's working-tree status.
 */
export interface VcsStatus {
  /**
   * Gets the current branch name, or null when no branch is checked out (a detached head).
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
   * Gets the staged changes. Always empty from a plugin without `stagingArea`.
   */
  readonly staged: readonly VcsFileChange[];

  /**
   * Gets the changes not yet staged (or, without a staging area, every change), including untracked
   * files.
   */
  readonly unstaged: readonly VcsFileChange[];

  /**
   * Gets the paths left conflicted by an unfinished operation. Kept apart from the other two: a
   * conflicted path is not a change waiting to be committed, and cannot be committed as it stands.
   */
  readonly conflicted: readonly VcsFileChange[];

  /**
   * Gets the paths the version-control system ignores, relative to the repository root with forward
   * slashes — a whole ignored directory as one entry ending in `/` (#860). Optional: a plugin that does
   * not report them, or a system with no ignore rules, leaves it out, and nothing is shown as ignored.
   */
  readonly ignored?: readonly string[];
}

/**
 * Names the kind of a reference decorating a commit.
 */
export type VcsRefKind = 'head' | 'branch' | 'remote' | 'tag';

/**
 * Describes a reference decorating a commit.
 */
export interface VcsRef {
  /**
   * Gets the reference's display name.
   */
  readonly name: string;

  /**
   * Gets the kind of reference.
   */
  readonly kind: VcsRefKind;
}

/**
 * Describes one commit in the history.
 *
 * The date is absolute; how long ago it was is the renderer's to phrase, since a plugin cannot know
 * when the answer will be read.
 */
export interface VcsCommit {
  /**
   * Gets the full commit identifier.
   */
  readonly hash: string;

  /**
   * Gets the abbreviated identifier shown in lists.
   */
  readonly shortHash: string;

  /**
   * Gets the first line of the message.
   */
  readonly summary: string;

  /**
   * Gets the rest of the message, empty when there is none.
   */
  readonly body: string;

  /**
   * Gets the author's name.
   */
  readonly author: string;

  /**
   * Gets the author's email address.
   */
  readonly email: string;

  /**
   * Gets the author date, ISO 8601.
   */
  readonly isoDate: string;

  /**
   * Gets the parent commit identifiers, first parent first.
   */
  readonly parents: readonly string[];

  /**
   * Gets the references pointing at this commit.
   */
  readonly refs: readonly VcsRef[];
}

/**
 * Describes a local branch.
 */
export interface VcsBranch {
  /**
   * Gets the branch name.
   */
  readonly name: string;

  /**
   * Gets whether the branch is checked out.
   */
  readonly current: boolean;

  /**
   * Gets the upstream branch, when one is set.
   */
  readonly upstream?: string;

  /**
   * Gets the number of commits ahead of the upstream.
   */
  readonly ahead: number;

  /**
   * Gets the number of commits behind the upstream.
   */
  readonly behind: number;

  /**
   * Gets the identifier of the commit the branch points at.
   */
  readonly tip: string;

  /**
   * Gets the default branch this branch is already merged into, by ancestry: its tip is reachable from
   * that branch (a merge commit or a fast-forward). Absent when it is not, when it is the default
   * branch itself, and from a plugin before protocol 1.5. A squash or rebase merge leaves the tip
   * unreachable, so it is never found here; the hosting plugin's merged pull requests find those.
   */
  readonly mergedInto?: string;

  /**
   * Gets whether the branch's upstream no longer exists on the remote (`[gone]`), as after a pull request
   * merged with its branch deleted. A hint, not proof: a branch can be deleted without being merged.
   * Absent when the upstream exists or there is none.
   */
  readonly upstreamGone?: boolean;

  /**
   * Gets the path of another worktree that has this branch checked out, when one does (1.6, #887). Git
   * refuses to delete such a branch. Absent for the branch checked out here (see `current`), for one
   * checked out nowhere, and from a 1.5 plugin.
   */
  readonly otherWorktree?: string;
}

/**
 * Describes a branch on a remote.
 */
export interface VcsRemoteBranch {
  /**
   * Gets the branch name, without the remote's prefix.
   */
  readonly name: string;

  /**
   * Gets the identifier of the commit it points at.
   */
  readonly commit: string;

  /**
   * Gets the default branch this remote-tracking branch is already merged into by ancestry, when it is
   * (1.6, #887): what it holds is safe to delete on the remote. Absent otherwise and from a 1.5 plugin.
   */
  readonly mergedInto?: string;
}

/**
 * Describes a named remote repository.
 */
export interface VcsRemote {
  /**
   * Gets the remote's name.
   */
  readonly name: string;

  /**
   * Gets the remote's URL.
   */
  readonly url: string;

  /**
   * Gets the remote's branches, as last fetched.
   */
  readonly branches: readonly VcsRemoteBranch[];

  /**
   * Gets the remote's own default branch, without the remote (`develop` for `upstream/develop`), as its
   * `HEAD` names it, when the plugin could tell (1.6, #887). Never offered for deletion. Absent when the
   * remote's `HEAD` is unknown, and from a 1.5 plugin.
   */
  readonly defaultBranch?: string;
}

/**
 * Describes a tag.
 */
export interface VcsTag {
  /**
   * Gets the tag name.
   */
  readonly name: string;

  /**
   * Gets the identifier of the commit it names.
   */
  readonly commit: string;
}

/**
 * Describes a repository's references, read together because every surface showing one shows the rest.
 */
export interface VcsRefs {
  /**
   * Gets the local branches.
   */
  readonly branches: readonly VcsBranch[];

  /**
   * Gets the remotes and their branches. Empty from a plugin without `remotes`.
   */
  readonly remotes: readonly VcsRemote[];

  /**
   * Gets the tags. Empty from a plugin without `tags`.
   */
  readonly tags: readonly VcsTag[];

  /**
   * Gets the default branch merges are measured against (see `VcsBranch.mergedInto`), when the plugin
   * could tell which it is (1.6, #887). Absent from a 1.5 plugin.
   */
  readonly defaultBranch?: string;
}

/**
 * Describes one of a repository's worktrees (1.8, #1677).
 */
export interface VcsWorktree {
  /**
   * Gets the worktree's directory, absolute.
   */
  readonly path: string;

  /**
   * Gets the branch it has checked out, or null when its head is detached.
   */
  readonly branch: string | null;

  /**
   * Gets the commit its head is at, or null for a repository with no commits yet.
   */
  readonly head: string | null;

  /**
   * Gets whether it is the repository's main worktree, which cannot be removed.
   */
  readonly main: boolean;

  /**
   * Gets whether it is locked against being pruned or removed.
   */
  readonly locked: boolean;

  /**
   * Gets whether its directory is gone, so pruning would forget it.
   */
  readonly prunable: boolean;

  /**
   * Gets the directory a linked worktree keeps its own head, index and state in, absolute — outside
   * its working tree, so a watch on the working tree alone misses a commit made there. Absent for the
   * main worktree, and where it cannot be read.
   */
  readonly gitDir?: string;
}

/**
 * Describes a shelved set of changes.
 */
export interface VcsStash {
  /**
   * Gets the stash's position, newest first, which is how it is named back to the plugin.
   */
  readonly index: number;

  /**
   * Gets the stash's message.
   */
  readonly message: string;

  /**
   * Gets the branch the stash was made on.
   */
  readonly branch: string;

  /**
   * Gets the files the stash changes.
   */
  readonly files: readonly VcsFileChange[];
}

/**
 * Specifies how a merge records its result.
 *
 * - `default`: fast-forward where possible, otherwise a merge commit.
 * - `no-ff`: always a merge commit.
 * - `squash`: apply and stage the changes without committing or recording a merge.
 */
export type VcsMergeMode = 'default' | 'no-ff' | 'squash';

/**
 * Names a multi-step operation a working tree can be left in the middle of. `squash-merge` is apart from
 * `merge` because it records no merge to continue or abort.
 */
export type VcsOperationKind = 'merge' | 'squash-merge' | 'rebase' | 'cherry-pick' | 'revert';

/**
 * Describes the multi-step operation a repository is in the middle of.
 */
export interface VcsOperationState {
  /**
   * Gets the operation in flight, or null when there is none.
   */
  readonly kind: VcsOperationKind | null;

  /**
   * Gets what the operation is working towards, as a person reads it, when the tool names it.
   */
  readonly target?: string;

  /**
   * Gets the branch being replayed, for a rebase.
   */
  readonly branch?: string;

  /**
   * Gets the number of the commit being applied, for an operation that replays several.
   */
  readonly step?: number;

  /**
   * Gets the total number of commits to apply, for an operation that replays several.
   */
  readonly total?: number;
}

/**
 * Names which version of a file to read.
 *
 * - `working`: the file on disk, as it is now.
 * - `index`: the staged version (only from a plugin with `stagingArea`).
 * - `head`: the version in the checked-out commit.
 * - `commit`: the version in a given commit.
 * - `ours`: our side of a conflicted file — the version the working tree was on when an operation
 *   stopped on conflicts. What a conflicted file is compared against, since it has no single staged
 *   version to compare with.
 *
 * Read through the plugin even for the working tree: the plugin is confined to the repository, and a
 * repository need not be an open workspace Studio's own file access would allow.
 */
export type VcsFileVersion =
  | { readonly kind: 'working' }
  | { readonly kind: 'index' }
  | { readonly kind: 'head' }
  | { readonly kind: 'commit'; readonly hash: string }
  | { readonly kind: 'ours' };

/**
 * Describes the user's committer identity.
 */
export interface VcsIdentity {
  /**
   * Gets the name, or empty when unset.
   */
  readonly name: string;

  /**
   * Gets the email address, or empty when unset.
   */
  readonly email: string;
}

/**
 * Describes where a push goes, when not to the branch's upstream.
 */
export interface VcsPushTarget {
  /**
   * Gets the remote to push to.
   */
  readonly remote: string;

  /**
   * Gets the remote branch to push to.
   */
  readonly branch: string;

  /**
   * Gets whether to record the target as the branch's upstream.
   */
  readonly setUpstream: boolean;
}

/**
 * Names why an operation did not simply succeed, for the outcomes a surface handles differently from a
 * plain failure.
 *
 * - `conflicted`: stopped on conflicts. Not a failure: the tool did what it could and waits to be told
 *   how to finish, so the caller refreshes and shows the conflicts.
 * - `branch-not-merged`: an unforced branch delete refused because the branch holds unmerged commits.
 * - `squash-commit-required`: a continue asked of a squash merge, which is finished by committing.
 * - `no-operation`: an operation command asked of a working tree in the middle of nothing.
 * - `skip-unsupported`: a skip asked of an operation that cannot skip.
 * - `unsupported`: the operation needs a capability the plugin did not advertise. The host answers this
 *   itself, without asking the plugin.
 * - `refused`: the host would not send the request — a root that is not open, or a malformed request.
 * - `untrusted`: the host would not send the request because the user has not said they trust the
 *   repository, or has said they do not. The host answers this itself; the plugin never runs in such
 *   a repository.
 * - `ssh-key-rejected`: the SSH server refused every key offered. Usually a key with a passphrase,
 *   which a run with no terminal cannot unlock; it has to be loaded into ssh-agent first (#1255).
 * - `ssh-host-unknown`: SSH does not know the server's host key yet, and a run with no terminal cannot
 *   ask the user to accept it (#1255). Never sent for a host key that has changed.
 * - `branch-in-use`: the branch is checked out in another worktree, which git allows in only one at a
 *   time (1.8, #1677).
 */
export type VcsErrorCode =
  | 'conflicted'
  | 'branch-not-merged'
  | 'squash-commit-required'
  | 'no-operation'
  | 'skip-unsupported'
  | 'unsupported'
  | 'refused'
  | 'untrusted'
  | 'ssh-key-rejected'
  | 'ssh-host-unknown'
  | 'branch-in-use';

/**
 * Names an SSH server, as a failure reports it so the remedy can name it too (#1255). Untrusted: it is
 * read from a plugin, and checked before it is put into a command for the user to run.
 */
export interface VcsSshHost {
  /**
   * Gets the server's host name or address, as SSH connects to it: an alias already resolved.
   */
  readonly host: string;

  /**
   * Gets the server's port, when it is not SSH's own 22.
   */
  readonly port?: number;
}

/**
 * Describes what a plugin says it is, in answer to `initialize`.
 */
export interface VersionControlDescription {
  /**
   * Gets the protocol version the plugin speaks.
   */
  readonly protocol: string;

  /**
   * Gets the optional capabilities the plugin supports. The host intersects these with what the
   * manifest declared: a manifest is a promise, and this is the plugin itself answering.
   */
  readonly capabilities: readonly VersionControlCapability[];

  /**
   * Gets the version of the tool the plugin runs, as the tool reports it (for example
   * `git version 2.45.1`), or null when the tool could not be found. What the setup wizard shows.
   */
  readonly toolVersion: string | null;

  /**
   * Gets why the tool could not be used, when `toolVersion` is null — what the user is told to fix.
   */
  readonly problem?: string;
}

/**
 * Lists every request, its parameters, and what a successful answer carries.
 *
 * One table rather than a union written out by hand, so a request's parameters and its result are
 * declared together and the host's `request` is typed by the operation's name.
 */
/**
 * Carries the options a fetch runs with. Every field is optional, so a host older than the settings
 * that set them sends none and the plugin keeps its own behaviour.
 */
export interface VcsFetchOptions {
  /**
   * Gets whether remote-tracking branches deleted on the remote are removed (Prune on Fetch).
   */
  readonly prune?: boolean;

  /**
   * Gets how long the fetch may take, in milliseconds (Git Network Timeout), or 0 for no limit.
   */
  readonly timeoutMs?: number;
}

/**
 * Names how a pull integrates the upstream: as git's configuration says, by merging, by rebasing, or
 * only when it can fast-forward.
 */
export type VcsPullMode = 'config' | 'merge' | 'rebase' | 'ff-only';

/**
 * Carries the options a pull runs with; every field optional, as {@link VcsFetchOptions}.
 */
export interface VcsPullOptions {
  /**
   * Gets how the pull integrates the upstream (Pull Mode).
   */
  readonly mode?: VcsPullMode;

  /**
   * Gets how long the pull may take, in milliseconds, or 0 for no limit.
   */
  readonly timeoutMs?: number;
}

/**
 * Names whether a commit is signed: as git's configuration says, always, or never.
 */
export type VcsSignCommits = 'config' | 'always' | 'never';

/**
 * Carries a commit's message and the options it is made with; the options are optional, as
 * {@link VcsFetchOptions}.
 */
export interface VcsCommitOptions {
  /**
   * Gets the commit message.
   */
  readonly message: string;

  /**
   * Gets whether the commit is signed (Sign Commits); absent follows git's configuration.
   */
  readonly sign?: VcsSignCommits;

  /**
   * Gets whether a Signed-off-by trailer is added (Add Signed-off-by).
   */
  readonly signoff?: boolean;

  /**
   * Gets whether the repository's commit hooks run (Run Commit Hooks); absent runs them.
   */
  readonly hooks?: boolean;
}

export interface VersionControlOperations {
  /**
   * The handshake: sent once, immediately after the process starts.
   */
  readonly initialize: {
    readonly params: {
      readonly protocol: string;
      readonly executable: VersionControlExecutableChoice | null;
    };
    readonly result: VersionControlDescription;
  };

  /**
   * Finds the root of the repository containing a path, or null when the path is in none.
   */
  readonly resolveRoot: {
    readonly params: { readonly path: string };
    readonly result: { readonly root: string | null };
  };

  readonly status: { readonly params: Empty; readonly result: VcsStatus };
  readonly operationState: { readonly params: Empty; readonly result: VcsOperationState };
  readonly log: {
    readonly params: {
      readonly limit: number;
      /**
       * Gets whether to read every branch's history, not just the checked-out branch's — when the
       * plugin lists `allBranchHistory`. A plugin without it reads the checked-out branch's.
       */
      readonly all?: boolean;

      /**
       * Gets a repository-relative path to read the history of, only the commits that touched it —
       * when the plugin lists `pathHistory` (1.3, #1044). The host never sends it to one that does
       * not, which would answer with the whole history as though it were this path's.
       */
      readonly path?: string;
    };
    readonly result: readonly VcsCommit[];
  };
  readonly refs: { readonly params: Empty; readonly result: VcsRefs };
  readonly stashes: { readonly params: Empty; readonly result: readonly VcsStash[] };

  /**
   * Lists the repository's worktrees, the main one first (1.8, #1677).
   */
  readonly listWorktrees: { readonly params: Empty; readonly result: readonly VcsWorktree[] };

  /**
   * Adds a worktree at a new directory, checking out a branch: one made from `base` (the current head
   * when absent) when `create` is set, else one that exists. `exclude` names a folder, relative to the
   * repository root with forward slashes, that the version-control system is first told to ignore in
   * this clone only — never in a committed ignore file — for worktrees kept inside the repository.
   */
  readonly addWorktree: {
    readonly params: {
      readonly path: string;
      readonly branch: string;
      readonly create?: boolean;
      readonly base?: string;
      readonly exclude?: string;
    };
    readonly result: Done;
  };

  /**
   * Removes a worktree and its directory: refused while it has changes, unless `force` is set.
   */
  readonly removeWorktree: {
    readonly params: { readonly path: string; readonly force?: boolean };
    readonly result: Done;
  };

  /**
   * Forgets the worktrees whose directories are gone.
   */
  readonly pruneWorktrees: { readonly params: Empty; readonly result: Done };
  readonly commitFiles: {
    readonly params: { readonly hash: string };
    readonly result: readonly VcsFileChange[];
  };

  /**
   * Reads a version of a file. `content` is null when the file does not exist in that version.
   */
  readonly readFile: {
    readonly params: { readonly path: string; readonly version: VcsFileVersion };
    readonly result: { readonly content: string | null };
  };

  readonly discard: { readonly params: Paths; readonly result: Done };
  readonly stage: { readonly params: Paths; readonly result: Done };
  readonly unstage: { readonly params: Paths; readonly result: Done };
  readonly commit: { readonly params: VcsCommitOptions; readonly result: Done };

  /**
   * Adds rules to the repository's ignore list, skipping any it already has (1.2, #1043). Gated by
   * `ignore`.
   */
  readonly ignore: {
    readonly params: { readonly rules: readonly VcsIgnoreRule[] };
    readonly result: Done;
  };

  /**
   * Takes paths — files, or directories and everything tracked in them — out of version control,
   * leaving them on disk (1.2, #1043). Gated by `stopTracking`.
   */
  readonly stopTracking: { readonly params: Paths; readonly result: Done };

  /**
   * Settles one conflicted file whole and marks it resolved (1.4, #1321). Gated by `resolveConflicts`.
   */
  readonly resolveConflict: {
    readonly params: { readonly path: string; readonly resolution: VcsConflictResolution };
    readonly result: Done;
  };

  readonly stash: {
    readonly params: {
      /**
       * Gets whether untracked files are stashed too (Stash Includes Untracked Files).
       */
      readonly includeUntracked?: boolean;
    };
    readonly result: Done;
  };
  readonly stashApply: { readonly params: StashIndex; readonly result: Done };
  readonly stashPop: { readonly params: StashIndex; readonly result: Done };
  readonly stashDrop: { readonly params: StashIndex; readonly result: Done };

  readonly checkout: { readonly params: { readonly branch: string }; readonly result: Done };
  readonly createBranch: {
    readonly params: { readonly name: string; readonly checkout: boolean };
    readonly result: Done;
  };
  readonly deleteBranch: {
    readonly params: { readonly name: string; readonly force: boolean };
    readonly result: Done;
  };
  readonly renameBranch: {
    readonly params: { readonly from: string; readonly to: string };
    readonly result: Done;
  };
  readonly setUpstream: {
    readonly params: { readonly branch: string; readonly upstream: string | null };
    readonly result: Done;
  };

  readonly fetch: { readonly params: VcsFetchOptions; readonly result: Done };
  readonly fetchRef: {
    readonly params: {
      readonly remote: string;
      readonly sourceRef: string;
      readonly localBranch: string;
    };
    readonly result: Done;
  };
  readonly pull: { readonly params: VcsPullOptions; readonly result: Done };
  readonly push: {
    readonly params: { readonly target: VcsPushTarget | null; readonly timeoutMs?: number };
    readonly result: Done;
  };
  readonly fetchRemote: { readonly params: RemoteName; readonly result: Done };
  readonly pruneRemote: { readonly params: RemoteName; readonly result: Done };
  readonly addRemote: {
    readonly params: { readonly name: string; readonly url: string };
    readonly result: Done;
  };
  readonly removeRemote: { readonly params: { readonly name: string }; readonly result: Done };
  readonly checkoutTracking: {
    readonly params: { readonly remoteBranch: string; readonly localBranch: string };
    readonly result: Done;
  };

  readonly merge: {
    readonly params: { readonly branch: string; readonly mode: VcsMergeMode };
    readonly result: Done;
  };
  readonly rebase: { readonly params: { readonly onto: string }; readonly result: Done };
  readonly operationContinue: { readonly params: Empty; readonly result: Done };
  readonly operationSkip: { readonly params: Empty; readonly result: Done };
  readonly operationAbort: { readonly params: Empty; readonly result: Done };

  readonly createTag: {
    readonly params: { readonly name: string; readonly commit: string; readonly message?: string };
    readonly result: Done;
  };
  readonly deleteTag: { readonly params: { readonly name: string }; readonly result: Done };
  readonly deleteRemoteTag: {
    readonly params: { readonly remote: string; readonly name: string };
    readonly result: Done;
  };

  /**
   * Deletes a branch on a remote, named without the remote (`feature`, not `origin/feature`), and its
   * remote-tracking branch with it (1.6, #887) — only while the remote's branch is still at `expected`,
   * so commits pushed since are never destroyed (the remote refuses, and the request fails). A branch
   * the remote no longer has counts as deleted. Gated by `deleteRemoteBranches`.
   */
  readonly deleteRemoteBranch: {
    readonly params: { readonly remote: string; readonly name: string; readonly expected: string };
    readonly result: Done;
  };
  readonly pushTag: {
    readonly params: { readonly remote: string; readonly name: string };
    readonly result: Done;
  };
  readonly pushAllTags: { readonly params: RemoteName; readonly result: Done };

  /**
   * Copies a repository into a new directory, optionally checking out a branch (created from the
   * default branch when `createBranch` is set), with its submodules and with only the latest history
   * when asked. The directory must not exist yet.
   */
  readonly clone: {
    readonly params: {
      readonly url: string;
      readonly directory: string;
      readonly branch?: string;
      readonly createBranch?: boolean;
      /**
       * Gets whether submodules are cloned too (Include Submodules), or absent for not.
       */
      readonly recurseSubmodules?: boolean;
      /**
       * Gets how many commits of history to fetch (Shallow Clone), or absent for all of it.
       */
      readonly depth?: number;
    };
    readonly result: Done;
  };

  /**
   * Makes a new, empty repository in a directory, creating the directory if it does not exist yet
   * (1.1, #806). Gated by `init`.
   */
  readonly init: {
    readonly params: {
      readonly directory: string;
      /**
       * Gets the name of the first branch (Default Branch Name for New Repositories), or absent for
       * git's own `init.defaultBranch`.
       */
      readonly defaultBranch?: string;
    };
    readonly result: Done;
  };

  readonly getIdentity: { readonly params: Empty; readonly result: VcsIdentity };
  readonly setIdentity: { readonly params: VcsIdentity; readonly result: Done };
}

/**
 * Names one request.
 */
export type VersionControlOp = keyof VersionControlOperations;

/**
 * Gets the parameters of a request.
 */
export type VcsParams<Op extends VersionControlOp> = VersionControlOperations[Op]['params'];

/**
 * Gets what a successful answer to a request carries.
 */
export type VcsResult<Op extends VersionControlOp> = VersionControlOperations[Op]['result'];

/**
 * Parameters of a request that takes none.
 */
type Empty = Readonly<Record<string, never>>;

/**
 * Parameters naming repository-relative paths.
 */
interface Paths {
  readonly paths: readonly string[];
}

/**
 * Parameters naming a stash by position.
 */
interface StashIndex {
  readonly index: number;
}

/**
 * Parameters naming a remote.
 */
interface RemoteName {
  readonly remote: string;
}

/**
 * The result of an operation that only succeeds or fails.
 */
type Done = Readonly<Record<string, never>>;

/**
 * The requests that act on a repository, named in `root`, which the host checks against the open
 * repositories and workspace roots before the plugin ever sees it. The renderer may send only these.
 */
export const VCS_REPOSITORY_OPS: readonly VersionControlOp[] = [
  'status',
  'operationState',
  'log',
  'refs',
  'stashes',
  'commitFiles',
  'readFile',
  'discard',
  'stage',
  'unstage',
  'commit',
  'ignore',
  'stopTracking',
  'resolveConflict',
  'stash',
  'stashApply',
  'stashPop',
  'stashDrop',
  'listWorktrees',
  'addWorktree',
  'removeWorktree',
  'pruneWorktrees',
  'checkout',
  'createBranch',
  'deleteBranch',
  'renameBranch',
  'setUpstream',
  'fetch',
  'fetchRef',
  'pull',
  'push',
  'fetchRemote',
  'pruneRemote',
  'addRemote',
  'removeRemote',
  'checkoutTracking',
  'merge',
  'rebase',
  'operationContinue',
  'operationSkip',
  'operationAbort',
  'createTag',
  'deleteTag',
  'deleteRemoteTag',
  'deleteRemoteBranch',
  'pushTag',
  'pushAllTags',
];

/**
 * The requests that act on no repository.
 */
export const VCS_GLOBAL_OPS: readonly VersionControlOp[] = [
  'initialize',
  'resolveRoot',
  'clone',
  'init',
  'getIdentity',
  'setIdentity',
];

/**
 * The requests that only read. Identical concurrent reads are answered by one request — several
 * surfaces watch the same repository and a burst of file changes makes them all ask at once.
 */
export const VCS_READ_OPS: readonly VersionControlOp[] = [
  'resolveRoot',
  'status',
  'operationState',
  'log',
  'refs',
  'stashes',
  'listWorktrees',
  'commitFiles',
  'readFile',
  'getIdentity',
];

/**
 * The requests that reach another machine, which may take as long as a network does.
 */
export const VCS_NETWORK_OPS: readonly VersionControlOp[] = [
  'fetch',
  'fetchRef',
  'pull',
  'push',
  'fetchRemote',
  'pruneRemote',
  'deleteRemoteTag',
  'deleteRemoteBranch',
  'pushTag',
  'pushAllTags',
  'clone',
];

/**
 * The capability each optional request needs. A request absent from this table needs none.
 */
export const VCS_OP_CAPABILITY: Readonly<
  Partial<Record<VersionControlOp, VersionControlCapability>>
> = {
  stage: 'stagingArea',
  unstage: 'stagingArea',
  ignore: 'ignore',
  stopTracking: 'stopTracking',
  resolveConflict: 'resolveConflicts',
  stash: 'stash',
  stashApply: 'stash',
  stashPop: 'stash',
  stashDrop: 'stash',
  fetch: 'remotes',
  fetchRef: 'remotes',
  pull: 'remotes',
  push: 'remotes',
  fetchRemote: 'remotes',
  pruneRemote: 'remotes',
  addRemote: 'remotes',
  removeRemote: 'remotes',
  checkoutTracking: 'remotes',
  setUpstream: 'remotes',
  merge: 'merge',
  rebase: 'rebase',
  createTag: 'tags',
  deleteTag: 'tags',
  deleteRemoteTag: 'tags',
  deleteRemoteBranch: 'deleteRemoteBranches',
  pushTag: 'tags',
  pushAllTags: 'tags',
  clone: 'clone',
  init: 'init',
  getIdentity: 'identity',
  setIdentity: 'identity',
  listWorktrees: 'worktrees',
  addWorktree: 'worktrees',
  removeWorktree: 'worktrees',
  pruneWorktrees: 'worktrees',
};

/**
 * Describes a request sent to a plugin.
 */
export interface VersionControlRequest<Op extends VersionControlOp = VersionControlOp> {
  /**
   * Gets the request correlation identifier.
   */
  readonly id: number;

  /**
   * Gets the operation requested.
   */
  readonly op: Op;

  /**
   * Gets the absolute repository root the request acts on, absent for a global request.
   */
  readonly root?: string;

  /**
   * Gets the operation's parameters.
   */
  readonly params: VcsParams<Op>;
}

/**
 * Describes a plugin's answer to a request: the result on success, or the reason it failed.
 */
export type VersionControlResponse<Op extends VersionControlOp = VersionControlOp> =
  | {
      /**
       * Gets the correlation identifier of the request this answers.
       */
      readonly id: number;

      /**
       * Discriminates the success case.
       */
      readonly ok: true;

      /**
       * Gets the operation's result.
       */
      readonly result: VcsResult<Op>;
    }
  | {
      /**
       * Gets the correlation identifier of the request this answers.
       */
      readonly id: number;

      /**
       * Discriminates the failure case.
       */
      readonly ok: false;

      /**
       * Gets a human-readable reason the request failed, suitable for showing to the user.
       */
      readonly error: string;

      /**
       * Gets the reason's code, when the outcome is one a surface handles differently from a plain
       * failure.
       */
      readonly code?: VcsErrorCode;

      /**
       * Gets the SSH server a `ssh-key-rejected` or `ssh-host-unknown` failure is about, when it is
       * known.
       */
      readonly sshHost?: VcsSshHost;

      /**
       * Gets the tool's own output for the failure, when `error` is a rewording of it: kept so the
       * user can still read exactly what the tool said.
       */
      readonly output?: string;
    };

/**
 * Determines whether a plugin's announced protocol version is compatible with this build's: the same
 * major version. A plugin may add minor capability without Studio knowing; a major difference means
 * the two disagree about what a request means.
 * @param announced The version the plugin announced.
 * @returns Returns true when the plugin may be spoken to.
 */
export function isCompatibleVersionControlProtocol(announced: unknown): boolean {
  if (typeof announced !== 'string' || !/^\d+(\.\d+)*$/.test(announced)) {
    return false;
  }
  const major: (version: string) => string = (version: string): string => version.split('.')[0];
  return major(announced) === major(VERSION_CONTROL_PROTOCOL_VERSION);
}

/**
 * Determines whether a value is a known optional capability.
 * @param value The candidate.
 * @returns Returns true when the value names a capability.
 */
export function isVersionControlCapability(value: unknown): value is VersionControlCapability {
  return (
    typeof value === 'string' && (VERSION_CONTROL_CAPABILITIES as readonly string[]).includes(value)
  );
}
