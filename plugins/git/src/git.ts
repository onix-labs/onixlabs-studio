import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  VERSION_CONTROL_CAPABILITIES,
  VERSION_CONTROL_PROTOCOL_VERSION,
  VcsConflictResolution,
  VcsErrorCode,
  VcsFileVersion,
  VcsIdentity,
  VcsBranch,
  VcsOperationState,
  VcsRefs,
  VcsRemote,
  VcsRemoteBranch,
  VersionControlDescription,
  VersionControlExecutableChoice,
  VersionControlOp,
  VersionControlResponse,
  VcsParams,
  VcsSshHost,
  VcsWorktree,
} from './protocol';
import {
  classifySshFailure,
  parseSshConfig,
  SshFailure,
  sshFailureMessage,
  sshHostOfUrl,
} from './ssh-failure';
import { debug, note } from './log';
import { DefaultBranch, defaultBranchOf } from './default-branch';
import { classifyOperation, firstFile, probeOperation } from './git-operation-state';
import {
  LOG_FORMAT,
  mergeRemoteUrls,
  parseCommitFiles,
  parseLog,
  parseRefs,
  parseRemoteUrls,
  parseStashes,
  parseStatus,
  parseWorktrees,
  REFS_FORMAT,
  STASH_FORMAT,
} from './git-output';

/**
 * Holds the maximum time, in milliseconds, a single local git invocation may run before being killed.
 */
const GIT_TIMEOUT_MS: number = 20_000;

/**
 * Holds the maximum time, in milliseconds, a network git invocation (fetch, pull, push) may run.
 */
const GIT_NETWORK_TIMEOUT_MS: number = 120_000;

/**
 * Holds the maximum time, in milliseconds, a clone may run: a whole repository over the network.
 */
const GIT_CLONE_TIMEOUT_MS: number = 10 * 60_000;

/**
 * Holds the maximum time, in milliseconds, a merge or rebase may run. Local work, but not necessarily
 * quick: being killed part-way through would leave exactly the half-finished state these operations
 * are hard enough to reason about without.
 */
const GIT_INTEGRATION_TIMEOUT_MS: number = 120_000;

/**
 * Holds the maximum size, in bytes, of a git invocation's captured output (large logs and blobs).
 */
const GIT_MAX_BUFFER: number = 64 * 1024 * 1024;

/**
 * Holds the largest file, in bytes, `readFile` will return. The content crosses two process
 * boundaries as one JSON line and lands in an editor model, so a huge blob is refused up front with
 * an error the UI can show rather than buffered whole and frozen on.
 */
export const MAX_READ_FILE_BYTES: number = 8 * 1024 * 1024;

/**
 * Holds the largest commit count a log will read, clamping an untrusted limit.
 */
const MAX_LOG_LIMIT: number = 5000;

/**
 * Holds the environment overlay applied to network git invocations so they never block on an
 * interactive prompt: with no usable credentials git fails fast rather than hanging until the
 * timeout. Credentials still come from the user's credential helper and ssh-agent. It deliberately
 * sets no SSH command: `GIT_SSH_COMMAND` outranks the user's own `core.sshCommand`, so setting it
 * here replaced their key, binary or wrapper (#1433). See {@link networkArgs}.
 */
const GIT_NETWORK_ENV: NodeJS.ProcessEnv = {
  GIT_TERMINAL_PROMPT: '0',
};

/**
 * Holds the SSH command a network invocation uses when the user has set none of their own: it can
 * neither prompt (BatchMode) nor wait on an unreachable host for long.
 */
export const BATCH_SSH_COMMAND: string = 'ssh -o BatchMode=yes -o ConnectTimeout=10';

/**
 * Builds a network invocation's arguments so the user's own SSH command always wins. Git takes its SSH
 * command from `GIT_SSH_COMMAND`, then `GIT_SSH`, then the `core.sshCommand` config; when the user has
 * set any of them, it is left alone. Only when they have set none is {@link BATCH_SSH_COMMAND} given,
 * as a one-off `-c core.sshCommand`, which nothing of theirs outranks because they have nothing.
 * @param args The git arguments.
 * @param env The environment git inherits.
 * @param configured The repository's `core.sshCommand`, or null when it has none.
 * @returns Returns the arguments to run.
 */
export function networkArgs(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  configured: string | null,
): readonly string[] {
  const own: boolean =
    (env['GIT_SSH_COMMAND'] ?? '').trim() !== '' ||
    (env['GIT_SSH'] ?? '').trim() !== '' ||
    (configured ?? '').trim() !== '';
  return own ? args : ['-c', `core.sshCommand=${BATCH_SSH_COMMAND}`, ...args];
}

/**
 * Holds the environment overlay applied to merges, rebases, and the commands that finish them. Every
 * one of these opens an editor by default; under `execFile` there is no terminal for one, so git would
 * block until killed mid-operation. Pointing the editor hooks at `true` makes git accept the message it
 * prepared and carry on.
 */
const GIT_NO_EDITOR_ENV: NodeJS.ProcessEnv = {
  GIT_EDITOR: 'true',
  GIT_SEQUENCE_EDITOR: 'true',
  GIT_MERGE_AUTOEDIT: 'no',
};

/**
 * What a continue, skip, or abort says when the working tree is in the middle of nothing at all.
 */
const NO_OPERATION_ERROR: string = 'There is no operation in progress.';

/**
 * The outcome of one git invocation.
 */
interface GitRun {
  /**
   * Gets whether git exited successfully.
   */
  readonly success: boolean;

  /**
   * Gets the standard output.
   */
  readonly stdout: string;

  /**
   * Gets the standard error.
   */
  readonly stderr: string;

  /**
   * Gets the failure message, when git failed.
   */
  readonly error?: string;
}

/**
 * The outcome of an operation before it is wrapped as a response.
 */
type Outcome =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code?: VcsErrorCode;
      readonly sshHost?: VcsSshHost;
      readonly output?: string;
    };

/**
 * Holds how long, in milliseconds, `ssh -G` may take to say where an alias really points. It only
 * reads config, so anything longer means something is wrong and the alias is named as it is.
 */
const SSH_CONFIG_TIMEOUT_MS: number = 5_000;

/**
 * The result of an operation that only succeeds or fails.
 */
const DONE: Readonly<Record<string, never>> = {};

/**
 * Validates an operand passed to git so a caller cannot smuggle options: a non-empty string that does
 * not begin with a dash (which git would parse as an option).
 * @param value The value to validate.
 * @returns Returns true when the value is safe to pass as a git operand.
 */
export function isSafeOperand(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('-');
}

/**
 * Validates a directory passed to git: a safe operand that is an absolute path, so it names one place
 * whatever the repository's own directory.
 * @param value The value to validate.
 * @returns Returns true when the value is a safe, absolute directory.
 */
export function isAbsoluteOperand(value: unknown): value is string {
  return isSafeOperand(value) && path.isAbsolute(value);
}

/**
 * Builds the `git show` argument naming one file at one version, or null for the working tree (read
 * from disk) or an unusable version.
 *
 * Git spells a blob as `<revision>:<path>`, and the index is the revision with no name at all, so its
 * blob is `:path` — and our side of a conflict is index stage 2, `:2:path`. Joining a separator onto
 * either naively produces `::path`, which git rejects as ambiguous; that rejection was once
 * indistinguishable from an absent blob, and every working-tree diff silently lost its indexed side.
 * @param version The version to read.
 * @param filePath The repository-relative file path.
 * @returns Returns the argument, or null when the version is not read through `git show`.
 */
export function revisionSpec(version: VcsFileVersion, filePath: string): string | null {
  switch (version.kind) {
    case 'index':
      return `:${filePath}`;
    case 'ours':
      return `:2:${filePath}`;
    case 'head':
      return `HEAD:${filePath}`;
    case 'commit':
      return isSafeOperand(version.hash) && !version.hash.includes(':')
        ? `${version.hash}:${filePath}`
        : null;
    default:
      return null;
  }
}

/**
 * Validates repository-relative paths, rejecting non-strings, option-like values, and any path that
 * escapes the repository root.
 * @param root The resolved repository root.
 * @param paths The candidate paths.
 * @returns Returns the validated paths, or null when any path is invalid.
 */
export function confinedPaths(root: string, paths: unknown): string[] | null {
  if (!Array.isArray(paths)) {
    return null;
  }
  const confined: string[] = [];
  for (const candidate of paths) {
    if (typeof candidate !== 'string' || candidate.length === 0 || candidate.startsWith('-')) {
      return null;
    }
    const absolute: string = path.resolve(root, candidate);
    if (absolute !== root && !absolute.startsWith(root + path.sep)) {
      return null;
    }
    confined.push(candidate);
  }
  return confined;
}

/**
 * Names git's own word for one side of a conflict, for a resolution that takes a side (#1321).
 *
 * The user's side is their own work, and git's word for it depends on what is in flight. In a merge, a
 * cherry-pick or a revert, `--ours` is the branch checked out — the user's. A rebase swaps them: it
 * checks out the branch being replayed *onto* and applies the user's commits to it, so there `--ours`
 * is the other side and the user's work is `--theirs`.
 * @param resolution The side the user chose.
 * @param kind The operation in flight.
 * @returns Returns git's checkout flag for that side.
 */
export function gitSideFor(
  resolution: 'yours' | 'theirs',
  kind: VcsOperationState['kind'],
): '--ours' | '--theirs' {
  const swapped: boolean = kind === 'rebase';
  return (resolution === 'yours') !== swapped ? '--ours' : '--theirs';
}

/**
 * Lists how a conflicted file can be settled whole.
 */
const CONFLICT_RESOLUTIONS: readonly VcsConflictResolution[] = [
  'yours',
  'theirs',
  'keepFile',
  'deleteFile',
];

/**
 * Matches an extension an ignore rule may name: one segment, no dot, nothing a pattern would read as a
 * wildcard.
 */
const IGNORE_EXTENSION_PATTERN: RegExp = /^[A-Za-z0-9_+-]+$/;

/**
 * Writes one ignore rule as a `.gitignore` line, or refuses it.
 *
 * A path is anchored to the root (a leading `/`), so ignoring `build` ignores that one directory rather
 * than every `build` in the tree, and a directory gets a trailing `/`. The characters `.gitignore`
 * reads as pattern syntax are escaped, so a file named `[draft].md` is ignored as itself; a line break
 * is refused outright, since it would write a second rule nobody asked for.
 * @param root The repository root.
 * @param rule The candidate rule.
 * @returns Returns the line, or null when the rule is invalid.
 */
export async function ignoreLine(root: string, rule: unknown): Promise<string | null> {
  if (typeof rule !== 'object' || rule === null) {
    return null;
  }
  const candidate: { kind?: unknown; path?: unknown; extension?: unknown } = rule;
  if (candidate.kind === 'extension') {
    return typeof candidate.extension === 'string' &&
      IGNORE_EXTENSION_PATTERN.test(candidate.extension)
      ? `*.${candidate.extension}`
      : null;
  }
  if (candidate.kind !== 'path' || typeof candidate.path !== 'string') {
    return null;
  }
  const relative: string = trimEnd(candidate.path.replace(/^\.\//, ''), '/');
  if (/[\r\n]/.test(relative) || confinedPaths(root, [relative]) === null) {
    return null;
  }
  const absolute: string = path.resolve(root, relative);
  if (absolute === root) {
    return null;
  }
  let directory: boolean = false;
  try {
    directory = (await stat(absolute)).isDirectory();
  } catch {
    // Gone already, or never there: ignored as a file.
  }
  // Trailing spaces are dropped by git unless escaped, so each is written as `\ `.
  const body: string = trimEnd(relative, ' ');
  const escaped: string =
    body.replace(/[\\*?[\]]/g, '\\$&') + '\\ '.repeat(relative.length - body.length);
  return `/${escaped}${directory ? '/' : ''}`;
}

/**
 * Removes every trailing occurrence of one character. A loop rather than an anchored `+$` pattern,
 * which backtracks polynomially on a long run of the character followed by anything else.
 * @param value The string.
 * @param character The character to trim.
 * @returns Returns the string without it at the end.
 */
function trimEnd(value: string, character: string): string {
  let end: number = value.length;
  while (end > 0 && value[end - 1] === character) {
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * One remote as `git remote -v` lists it, with the SSH server its URL names.
 */
interface ListedRemote {
  /**
   * Gets the remote's name.
   */
  readonly name: string;

  /**
   * Gets the SSH server its URL names, or null when it is not an SSH URL.
   */
  readonly host: VcsSshHost | null;
}

/**
 * Rewrites a failed network operation's message into an actionable one when it is an HTTPS
 * authentication failure. Network git runs are non-interactive, so missing credentials fail fast — but
 * the raw error explains neither why nor what to do about it. The SSH failures are recognised apart,
 * with a code of their own (see {@link classifySshFailure}).
 * @param run The network operation's outcome.
 * @returns Returns the message to show.
 */
export function networkFailureMessage(run: GitRun): string {
  const text: string = `${run.error ?? ''} ${run.stderr}`;
  if (
    /could not read username|could not read password|authentication failed|invalid username or password|http.*40[13]|terminal prompts disabled/i.test(
      text,
    )
  ) {
    return (
      'Authentication required. Studio runs git non-interactively, so HTTPS remotes need a ' +
      'configured git credential helper (for example the OS keychain helper or ' +
      'git-credential-manager) holding a valid token. Configure one, verify with a git fetch ' +
      'in a terminal, then retry.'
    );
  }
  return run.error ?? 'git failed';
}

/**
 * Lists the SSH servers a repository's remotes point at, for an SSH failure whose output named none:
 * the remotes the command named, or every remote when it named none (a fetch of all of them, or a
 * pull from the upstream).
 * @param remotes The output of `git remote -v`.
 * @param args The failed command's arguments.
 * @returns Returns each distinct server once.
 */
export function remoteSshHosts(remotes: string, args: readonly string[]): readonly VcsSshHost[] {
  const listed: ListedRemote[] = remotes
    .split('\n')
    .map((line: string): string[] => line.trim().split(/\s+/))
    .filter((parts: string[]): boolean => parts.length >= 2)
    .map((parts: string[]): ListedRemote => ({ name: parts[0], host: sshHostOfUrl(parts[1]) }));
  const named: ListedRemote[] = listed.filter((remote: ListedRemote): boolean =>
    args.includes(remote.name),
  );
  const hosts: Map<string, VcsSshHost> = new Map<string, VcsSshHost>();
  for (const remote of named.length > 0 ? named : listed) {
    if (remote.host !== null) {
      hosts.set(`${remote.host.host}:${remote.host.port ?? 22}`, remote.host);
    }
  }
  return [...hosts.values()];
}

/**
 * Git, speaking the version-control protocol (#816, #817).
 *
 * What was once core's `GitManager`: the same commands, the same operand validation, the same
 * classification of conflicts and authentication failures — answering with the protocol's typed
 * results. It runs in the Git plugin's own process; `main.ts` serves it over standard streams, and core
 * runs no git at all.
 *
 * Every invocation uses `execFile` with array arguments (never a shell). The host has already checked
 * that the root lies within an open repository or workspace; this checks everything inside it.
 */
export class GitVersionControl {
  /**
   * Holds the git program to run, settled at start from the user's executable choice.
   */
  private program: string = 'git';

  /**
   * Holds whether the handshake has completed and the endpoint has not been disposed.
   */
  private started: boolean = false;

  /**
   * Gets whether the endpoint can be asked things.
   * @returns Returns true after a successful start.
   */
  public get running(): boolean {
    return this.started;
  }

  /**
   * Settles which git to run and reports what it is.
   * @param executable The user's choice, or null for the git on the `PATH`.
   * @returns Returns the description; a missing git is reported as a problem rather than a refusal,
   * so the user can be told what to fix.
   */
  public async start(
    executable: VersionControlExecutableChoice | null,
  ): Promise<VersionControlDescription> {
    this.program =
      executable?.mode === 'custom' && path.isAbsolute(executable.path) ? executable.path : 'git';
    const version: GitRun = await this.git(process.cwd(), ['--version'], GIT_TIMEOUT_MS);
    this.started = true;
    return {
      protocol: VERSION_CONTROL_PROTOCOL_VERSION,
      capabilities: VERSION_CONTROL_CAPABILITIES,
      toolVersion: version.success ? version.stdout.trim() : null,
      ...(version.success
        ? {}
        : { problem: `Git could not be run (${this.program}). Install Git, or choose its path.` }),
    };
  }

  /**
   * Performs an operation.
   * @param op The operation.
   * @param root The repository root, or undefined for a global operation.
   * @param params The operation's parameters, untrusted.
   * @returns Returns the answer.
   */
  public async request<Op extends VersionControlOp>(
    op: Op,
    root: string | undefined,
    params: VcsParams<Op>,
  ): Promise<VersionControlResponse<Op>> {
    if (!this.started) {
      return { id: 0, ok: false, error: 'Git is not running.' };
    }
    let outcome: Outcome;
    try {
      outcome = await this.perform(op, root === undefined ? undefined : path.resolve(root), params);
    } catch (error: unknown) {
      note('GitVersionControl', `${op} threw`, error);
      outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    return { id: 0, ...outcome } as VersionControlResponse<Op>;
  }

  /**
   * Stops answering.
   */
  public dispose(): void {
    this.started = false;
  }

  /**
   * Routes an operation to its implementation.
   * @param op The operation.
   * @param root The resolved repository root, or undefined for a global operation.
   * @param untrusted The operation's parameters.
   * @returns Returns the outcome.
   */
  private perform(
    op: VersionControlOp,
    root: string | undefined,
    untrusted: unknown,
  ): Promise<Outcome> {
    const params: Record<string, unknown> =
      typeof untrusted === 'object' && untrusted !== null
        ? (untrusted as Record<string, unknown>)
        : {};
    if (op === 'resolveRoot') {
      return this.resolveRoot(params['path']);
    }
    if (op === 'clone') {
      return this.clone(params);
    }
    if (op === 'init') {
      return this.init(params);
    }
    if (op === 'getIdentity') {
      return this.getIdentity();
    }
    if (op === 'setIdentity') {
      return this.setIdentity(params);
    }
    if (root === undefined) {
      return Promise.resolve(fail(`${op} needs a repository.`, 'refused'));
    }
    switch (op) {
      case 'status':
        return this.read(
          root,
          // `--ignored` in its default (traditional) mode lists an ignored directory as one entry
          // rather than every file in it, so reporting ignored paths costs a line per directory (#860).
          ['status', '--porcelain=v2', '--branch', '--ignored', '-z'],
          parseStatus,
        );
      case 'operationState':
        return this.operationState(root).then(ok);
      case 'log':
        return this.log(root, params['limit'], params['all'] === true, params['path']);
      case 'refs':
        return this.refs(root);
      case 'stashes':
        return this.read(root, ['stash', 'list', `--format=${STASH_FORMAT}`], parseStashes);
      case 'commitFiles':
        return isSafeOperand(params['hash'])
          ? this.read(
              root,
              ['diff-tree', '--no-commit-id', '--name-status', '-r', '-z', params['hash']],
              parseCommitFiles,
            )
          : Promise.resolve(fail('Invalid commit hash'));
      case 'readFile':
        return this.readFile(root, params['path'], params['version']);
      case 'discard':
        return this.discard(root, params['paths']);
      case 'ignore':
        return this.ignore(root, params['rules']);
      case 'stopTracking':
        return this.stopTracking(root, params['paths']);
      case 'resolveConflict':
        return this.resolveConflict(root, params['path'], params['resolution']);
      case 'stage':
        return this.pathCommand(root, params['paths'], ['add', '-A'], ['add', '--']);
      case 'unstage':
        return this.pathCommand(
          root,
          params['paths'],
          ['reset', '--quiet'],
          ['reset', '--quiet', '--'],
        );
      case 'commit':
        return typeof params['message'] === 'string' && params['message'].trim().length > 0
          ? this.mutate(root, ['commit', ...commitOptions(params), '-m', params['message']])
          : Promise.resolve(fail('A commit message is required'));
      case 'stash':
        return this.mutate(
          root,
          params['includeUntracked'] === true
            ? ['stash', 'push', '--include-untracked']
            : ['stash', 'push'],
        );
      case 'stashApply':
        return this.stashCommand(root, 'apply', params['index']);
      case 'stashPop':
        return this.stashCommand(root, 'pop', params['index']);
      case 'stashDrop':
        return this.stashCommand(root, 'drop', params['index']);
      case 'listWorktrees':
        return this.listWorktrees(root);
      case 'addWorktree':
        return this.addWorktree(root, params);
      case 'removeWorktree':
        return this.removeWorktree(root, params['path'], params['force'] === true);
      case 'pruneWorktrees':
        return this.mutate(root, ['worktree', 'prune']);
      case 'checkout':
        return isSafeOperand(params['branch'])
          ? this.mutate(root, ['checkout', params['branch']])
          : Promise.resolve(fail('Invalid branch name'));
      case 'createBranch':
        return this.createBranch(root, params['name'], params['checkout']);
      case 'deleteBranch':
        return this.deleteBranch(root, params['name'], params['force'] === true);
      case 'renameBranch':
        return isSafeOperand(params['from']) && isSafeOperand(params['to'])
          ? this.mutate(root, ['branch', '-m', params['from'], params['to']])
          : Promise.resolve(fail('Invalid branch name'));
      case 'setUpstream':
        return this.setUpstream(root, params['branch'], params['upstream']);
      case 'fetch':
        // Prune on Fetch; a host that says nothing keeps the old always-prune.
        return this.network(
          root,
          params['prune'] === false ? ['fetch', '--all'] : ['fetch', '--all', '--prune'],
          networkTimeout(params),
        );
      case 'fetchRef':
        return this.fetchRef(root, params['remote'], params['sourceRef'], params['localBranch']);
      case 'pull':
        return this.network(root, ['pull', ...pullOptions(params['mode'])], networkTimeout(params));
      case 'push':
        return this.push(root, params['target'], networkTimeout(params));
      case 'fetchRemote':
        return isSafeOperand(params['remote'])
          ? this.network(root, ['fetch', params['remote']])
          : Promise.resolve(fail('Invalid remote'));
      case 'pruneRemote':
        return isSafeOperand(params['remote'])
          ? this.network(root, ['remote', 'prune', params['remote']])
          : Promise.resolve(fail('Invalid remote'));
      case 'addRemote':
        return isSafeOperand(params['name']) && isSafeOperand(params['url'])
          ? this.mutate(root, ['remote', 'add', params['name'], params['url']])
          : Promise.resolve(fail('Invalid remote name or URL'));
      case 'removeRemote':
        return isSafeOperand(params['name'])
          ? this.mutate(root, ['remote', 'remove', params['name']])
          : Promise.resolve(fail('Invalid remote name'));
      case 'checkoutTracking':
        // Both operands are named rather than letting `--track` derive the local name, because what
        // git derives depends on configuration the panel cannot see.
        return isSafeOperand(params['remoteBranch']) && isSafeOperand(params['localBranch'])
          ? this.mutate(root, [
              'checkout',
              '-b',
              params['localBranch'],
              '--track',
              params['remoteBranch'],
            ])
          : Promise.resolve(fail('Invalid branch name'));
      case 'merge':
        return this.merge(root, params['branch'], params['mode']);
      case 'rebase':
        return isSafeOperand(params['onto'])
          ? this.integrate(root, ['rebase', params['onto']])
          : Promise.resolve(fail('Invalid branch name'));
      case 'operationContinue':
        return this.continueOperation(root);
      case 'operationSkip':
        return this.skipOperation(root);
      case 'operationAbort':
        return this.abortOperation(root);
      case 'createTag':
        return this.createTag(root, params['name'], params['commit'], params['message']);
      case 'deleteTag':
        return isSafeOperand(params['name'])
          ? this.mutate(root, ['tag', '-d', params['name']])
          : Promise.resolve(fail('Invalid tag name'));
      case 'deleteRemoteTag':
        return this.deleteRemoteTag(root, params['remote'], params['name']);
      case 'deleteRemoteBranch':
        return this.deleteRemoteBranch(root, params['remote'], params['name'], params['expected']);
      case 'pushTag':
        // `git push <remote> tag <name>` names the tag without building a refspec from caller input,
        // so a name carrying a colon cannot become a source-and-destination pair.
        return isSafeOperand(params['remote']) && isSafeOperand(params['name'])
          ? this.network(root, ['push', params['remote'], 'tag', params['name']])
          : Promise.resolve(fail('Invalid remote or tag name'));
      case 'pushAllTags':
        return isSafeOperand(params['remote'])
          ? this.network(root, ['push', params['remote'], '--tags'])
          : Promise.resolve(fail('Invalid remote'));
      default:
        return Promise.resolve(fail(`Git does not support ${op}.`, 'unsupported'));
    }
  }

  /**
   * Finds the root of the repository containing a path.
   * @param target The absolute path to resolve from.
   * @returns Returns the root, or null when the path is in no repository.
   */
  private async resolveRoot(target: unknown): Promise<Outcome> {
    if (typeof target !== 'string' || !path.isAbsolute(target)) {
      return fail('The path is not absolute.');
    }
    const run: GitRun = await this.git(path.resolve(target), ['rev-parse', '--show-toplevel']);
    const root: string = run.success ? run.stdout.trim() : '';
    return ok({ root: root.length > 0 ? path.resolve(root) : null });
  }

  /**
   * Reads the multi-step operation the repository is in the middle of, if any.
   *
   * The git directory is asked for rather than assumed: a linked worktree's `.git` is a file pointing
   * elsewhere, and its merge and rebase state lives in that worktree's own directory.
   * @param root The repository root.
   * @returns Returns the operation state, whose kind is null when nothing is in flight.
   */
  private async operationState(root: string): Promise<VcsOperationState> {
    const located: GitRun = await this.git(root, ['rev-parse', '--absolute-git-dir']);
    const directory: string = located.stdout.trim();
    if (!located.success || directory.length === 0) {
      return { kind: null };
    }
    const state: VcsOperationState = classifyOperation(await probeOperation(directory));
    if (state.kind !== 'rebase' || state.target !== undefined) {
      return state;
    }
    // A rebase usually records only the commit it is replaying onto, so that commit is turned back
    // into a branch name rather than shown as a hash nobody asked about.
    const onto: string | null = await firstFile([
      path.join(directory, 'rebase-merge', 'onto'),
      path.join(directory, 'rebase-apply', 'onto'),
    ]);
    if (onto === null || !isSafeOperand(onto)) {
      return state;
    }
    const named: GitRun = await this.git(root, [
      'name-rev',
      '--name-only',
      '--refs=refs/heads/*',
      onto,
    ]);
    const name: string = named.stdout.trim();
    // `name-rev` answers `undefined` for a commit no branch reaches, which is a name for nothing.
    return {
      ...state,
      target: named.success && name.length > 0 && name !== 'undefined' ? name : onto.slice(0, 7),
    };
  }

  /**
   * Reads branches, remotes and tags. Two reads: `for-each-ref` knows the remote-tracking branches but
   * nothing of a remote's URL, and `git remote -v` knows the URLs but nothing of the branches.
   * @param root The repository root.
   * @returns Returns the refs.
   */
  private async refs(root: string): Promise<Outcome> {
    const [refs, remotes]: [GitRun, GitRun] = await Promise.all([
      this.git(root, [
        'for-each-ref',
        `--format=${REFS_FORMAT}`,
        'refs/heads',
        'refs/remotes',
        'refs/tags',
      ]),
      this.git(root, ['remote', '-v']),
    ]);
    if (!refs.success) {
      return fail(refs.error ?? 'git for-each-ref failed');
    }
    const parsed: VcsRefs = parseRefs(refs.stdout);
    const heads: ReadonlyMap<string, string> = await this.remoteHeads(root, parsed);
    const target: DefaultBranch | null = defaultBranchOf(parsed, heads);
    const marked: VcsRefs = await this.markMerged(root, parsed, target);
    return ok({
      ...marked,
      remotes: mergeRemoteUrls(
        marked.remotes,
        parseRemoteUrls(remotes.success ? remotes.stdout : ''),
      ).map((remote: VcsRemote): VcsRemote => {
        // Each remote's own default, so a fork's `upstream/develop` is never offered for deletion
        // just because `origin`'s default is `main` (#887).
        const head: string | undefined = heads.get(remote.name);
        return head === undefined
          ? remote
          : { ...remote, defaultBranch: head.slice(remote.name.length + 1) };
      }),
      // Named so Delete Merged Branches never offers the branch everything is merged into (#887).
      ...(target === null ? {} : { defaultBranch: target.name }),
    });
  }

  /**
   * Marks what is already merged into the default branch by ancestry (#887): the local branches whose
   * tip the default branch reaches, through a merge commit or a fast-forward, and the remote-tracking
   * branches likewise, whose copy on the remote is then safe to delete. The default branch is the one
   * the remote's `HEAD` names (`origin/main`, checked against the remote-tracking branch, so a merge on
   * the host counts once fetched), or else a local `main` or `master`.
   *
   * Two local branches are never marked: the default branch itself, and a branch sitting exactly at the
   * default branch's tip, which is as likely a branch just created as one just fast-forwarded. A squash
   * or rebase merge leaves the tip unreachable, so it is not found here; the hosting plugin's merged pull
   * requests find those. Best-effort: when the default branch cannot be found or asked, nothing is
   * marked rather than the listing failing.
   * @param root The repository root.
   * @param refs The parsed refs.
   * @param target The default branch (see {@link defaultBranchOf}), or null when there is none.
   * @returns Returns the refs, with `mergedInto` set on the merged branches.
   */
  private async markMerged(
    root: string,
    refs: VcsRefs,
    target: DefaultBranch | null,
  ): Promise<VcsRefs> {
    if (target === null) {
      return refs;
    }
    const merged: GitRun = await this.git(root, [
      'for-each-ref',
      `--merged=${target.ref}`,
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
    ]);
    if (!merged.success) {
      return refs;
    }
    const names: ReadonlySet<string> = new Set<string>(
      merged.stdout.split('\n').map((line: string): string => line.trim()),
    );
    return {
      ...refs,
      branches: refs.branches.map((branch: VcsBranch): VcsBranch =>
        names.has(`refs/heads/${branch.name}`) &&
        branch.name !== target.name &&
        branch.tip !== target.tip
          ? { ...branch, mergedInto: target.name }
          : branch,
      ),
      remotes: refs.remotes.map((remote: VcsRemote): VcsRemote => ({
        ...remote,
        branches: remote.branches.map((branch: VcsRemoteBranch): VcsRemoteBranch =>
          names.has(`refs/remotes/${branch.name}`) &&
          `refs/remotes/${branch.name}` !== target.ref &&
          !branch.name.endsWith('/HEAD')
            ? { ...branch, mergedInto: target.name }
            : branch,
        ),
      })),
    };
  }

  /**
   * Reads where each remote's `HEAD` points, for the remotes whose `HEAD` names a remote-tracking branch
   * that exists. Asked in parallel: one `symbolic-ref` per remote.
   * @param root The repository root.
   * @param refs The parsed refs.
   * @returns Returns the remote-tracking branch (`origin/main`) by remote name.
   */
  private async remoteHeads(root: string, refs: VcsRefs): Promise<ReadonlyMap<string, string>> {
    const answers: readonly (readonly [string, string])[] = await Promise.all(
      refs.remotes.map(async (remote: VcsRemote): Promise<readonly [string, string]> => {
        const head: GitRun = await this.git(root, [
          'symbolic-ref',
          '--quiet',
          '--short',
          `refs/remotes/${remote.name}/HEAD`,
        ]);
        return [remote.name, head.success ? head.stdout.trim() : ''] as const;
      }),
    );
    const heads: Map<string, string> = new Map<string, string>();
    for (const [name, tracking] of answers) {
      const remote: VcsRemote | undefined = refs.remotes.find(
        (candidate: VcsRemote): boolean => candidate.name === name,
      );
      if (
        tracking.startsWith(`${name}/`) &&
        remote?.branches.some((branch: VcsRemoteBranch): boolean => branch.name === tracking) ===
          true
      ) {
        heads.set(name, tracking);
      }
    }
    return heads;
  }

  /**
   * Reads a version of a file. A file that does not exist in that version has null content: an added
   * or deleted file simply has an empty side.
   * @param root The repository root.
   * @param filePath The repository-relative path.
   * @param version The version to read.
   * @returns Returns the content.
   */
  private async readFile(root: string, filePath: unknown, version: unknown): Promise<Outcome> {
    if (confinedPaths(root, [filePath]) === null) {
      return fail('Invalid file path');
    }
    const relative: string = filePath as string;
    if (!isFileVersion(version)) {
      return fail('Invalid file version');
    }
    if (version.kind === 'working') {
      const absolute: string = path.resolve(root, relative);
      try {
        if ((await stat(absolute)).size > MAX_READ_FILE_BYTES) {
          return fail(tooLargeToRead(relative), 'refused');
        }
        return ok({ content: await readFile(absolute, 'utf8') });
      } catch {
        return ok({ content: null });
      }
    }
    const spec: string | null = revisionSpec(version, relative);
    if (spec === null) {
      return fail('Invalid file version');
    }
    // The blob's size is asked first so an oversized one is never buffered; a blob that does not
    // exist in that version fails here too, and reads as an empty side exactly as `show` would.
    const size: GitRun = await this.git(root, ['cat-file', '-s', spec]);
    if (!size.success) {
      return ok({ content: null });
    }
    if (Number(size.stdout.trim()) > MAX_READ_FILE_BYTES) {
      return fail(tooLargeToRead(relative), 'refused');
    }
    const run: GitRun = await this.git(root, ['show', spec]);
    return ok({ content: run.success ? run.stdout : null });
  }

  /**
   * Discards the uncommitted changes to files — destructive, so the split between restore and delete
   * is decided from git's own view of the index, never trusted from the caller: tracked paths are
   * restored to `HEAD`, untracked (not ignored) paths are deleted, anything else is left alone.
   * @param root The repository root.
   * @param paths The repository-relative paths to discard; must not be empty.
   * @returns Returns the outcome.
   */
  private async discard(root: string, paths: unknown): Promise<Outcome> {
    const confined: string[] | null = confinedPaths(root, paths);
    if (confined === null || confined.length === 0) {
      return fail('Invalid path');
    }
    const tracked: Set<string> = await this.listed(root, ['ls-files', '-z'], confined);
    const toDelete: Set<string> = await this.listed(
      root,
      ['ls-files', '--others', '--exclude-standard', '-z'],
      confined,
    );
    // A folder is discarded by what git lists under it, never by removing the folder: that takes its
    // tracked files and its ignored ones (a `.env`, a `node_modules`) with it, and neither is the
    // user's to lose here.
    const toRestore: string[] = confined.filter((candidate: string): boolean => {
      const relative: string = path.relative(root, path.resolve(root, candidate));
      return [...tracked].some(
        (listed: string): boolean =>
          relative.length === 0 || listed === relative || listed.startsWith(`${relative}/`),
      );
    });
    for (const relative of toDelete) {
      try {
        await rm(path.resolve(root, relative), { recursive: true, force: true });
      } catch (error: unknown) {
        note('GitVersionControl', `Failed to delete ${relative} while discarding`, error);
        return fail(`Failed to delete ${relative}: ${String(error)}`);
      }
    }
    return toRestore.length > 0
      ? this.mutate(root, ['restore', '--staged', '--worktree', '--', ...toRestore])
      : ok(DONE);
  }

  /**
   * Reads the history, newest first: the checked-out branch's or every branch's, and — given a path —
   * only the commits that touched it (1.3, #1044). A single file's history follows it across renames;
   * `--follow` takes exactly one file, so a directory's history does not.
   * @param root The repository root.
   * @param limit The most commits to read.
   * @param all Whether to read every branch.
   * @param target The repository-relative path to narrow to, or undefined for the whole history.
   * @returns Returns the outcome.
   */
  private async log(root: string, limit: unknown, all: boolean, target: unknown): Promise<Outcome> {
    const args: string[] = [
      'log',
      `--max-count=${logLimit(limit)}`,
      `--format=${LOG_FORMAT}`,
      // Every branch, remote branch and tag — but not the stash, whose commits are not history.
      // Date order keeps each commit above its parents however the branches interleave.
      ...(all ? ['--date-order', '--exclude=refs/stash', '--all'] : []),
    ];
    if (target !== undefined) {
      const confined: string[] | null = confinedPaths(root, [target]);
      if (confined === null) {
        return fail('Invalid path');
      }
      let file: boolean = false;
      try {
        file = (await stat(path.resolve(root, confined[0]))).isFile();
      } catch {
        // Gone from the working tree: its history is still there, read without following renames.
      }
      args.push(...(file ? ['--follow'] : []), '--', confined[0]);
    }
    return this.read(root, args, parseLog);
  }

  /**
   * Adds rules to the repository's root `.gitignore`, creating it when there is none, and skipping
   * any rule it already holds. Every rule is checked before anything is written, so a bad one leaves
   * the file untouched.
   * @param root The repository root.
   * @param rules The rules to add.
   * @returns Returns the outcome.
   */
  private async ignore(root: string, rules: unknown): Promise<Outcome> {
    if (!Array.isArray(rules) || rules.length === 0) {
      return fail('Invalid ignore rules');
    }
    const lines: string[] = [];
    for (const rule of rules) {
      const line: string | null = await ignoreLine(root, rule);
      if (line === null) {
        return fail('Invalid ignore rule');
      }
      lines.push(line);
    }
    const file: string = path.join(root, '.gitignore');
    let existing: string = '';
    try {
      existing = await readFile(file, 'utf8');
    } catch {
      // No .gitignore yet: this creates one.
    }
    const held: Set<string> = new Set<string>(
      existing.split(/\r?\n/).map((entry: string): string => entry.trim()),
    );
    const added: string[] = [...new Set<string>(lines)].filter(
      (line: string): boolean => !held.has(line),
    );
    if (added.length === 0) {
      return ok(DONE);
    }
    const separator: string = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
    try {
      await writeFile(file, `${existing}${separator}${added.join('\n')}\n`, 'utf8');
    } catch (error: unknown) {
      note('GitVersionControl', 'Failed to write .gitignore', error);
      return fail(`Failed to write .gitignore: ${String(error)}`);
    }
    return ok(DONE);
  }

  /**
   * Takes paths out of the index, leaving them on disk; a directory takes everything tracked in it.
   * Git refuses a file whose staged content differs from both the last commit and the working tree,
   * and that refusal is passed on rather than forced: forcing it would lose the staged version.
   * @param root The repository root.
   * @param paths The repository-relative paths; must not be empty.
   * @returns Returns the outcome.
   */
  private stopTracking(root: string, paths: unknown): Promise<Outcome> {
    const confined: string[] | null = confinedPaths(root, paths);
    // Never the root itself: that would take the whole repository out of version control.
    if (
      confined === null ||
      confined.length === 0 ||
      confined.some((candidate: string): boolean => path.resolve(root, candidate) === root)
    ) {
      return Promise.resolve(fail('Invalid path'));
    }
    return this.mutate(root, ['rm', '--cached', '-r', '--quiet', '--', ...confined]);
  }

  /**
   * Settles one conflicted file whole and marks it resolved (#1321): takes the user's side or the other
   * side's content, or — for a file one side deleted — keeps it as it stands or deletes it. Taking a
   * side reads the operation in flight first, because a rebase swaps which side is the user's.
   * @param root The repository root.
   * @param candidate The repository-relative path.
   * @param resolution How to settle it.
   * @returns Returns the outcome.
   */
  private async resolveConflict(
    root: string,
    candidate: unknown,
    resolution: unknown,
  ): Promise<Outcome> {
    const confined: string[] | null = confinedPaths(root, [candidate]);
    if (
      confined?.length !== 1 ||
      path.resolve(root, confined[0]) === root ||
      !(CONFLICT_RESOLUTIONS as readonly unknown[]).includes(resolution)
    ) {
      return fail('Invalid path or resolution');
    }
    const [file] = confined;
    switch (resolution as VcsConflictResolution) {
      case 'keepFile':
        return this.mutate(root, ['add', '--', file]);
      case 'deleteFile':
        return this.mutate(root, ['rm', '--quiet', '--', file]);
      default: {
        const state: VcsOperationState = await this.operationState(root);
        const side: '--ours' | '--theirs' = gitSideFor(
          resolution as 'yours' | 'theirs',
          state.kind,
        );
        const taken: GitRun = await this.git(root, ['checkout', side, '--', file]);
        if (!taken.success) {
          return fail(taken.error ?? 'git checkout failed');
        }
        return this.mutate(root, ['add', '--', file]);
      }
    }
  }

  /**
   * Lists the confined paths a git listing command reports.
   * @param root The repository root.
   * @param listing The `ls-files` variant.
   * @param confined The candidate paths to scope the listing to.
   * @returns Returns the listed paths.
   */
  private async listed(
    root: string,
    listing: readonly string[],
    confined: readonly string[],
  ): Promise<Set<string>> {
    const run: GitRun = await this.git(root, [...listing, '--', ...confined]);
    return new Set<string>(
      run.success
        ? run.stdout.split('\0').filter((entry: string): boolean => entry.length > 0)
        : [],
    );
  }

  /**
   * Runs a command over paths, or over everything when none are given (stage, unstage).
   * @param root The repository root.
   * @param paths The repository-relative paths, or an empty array for everything.
   * @param all The command for everything.
   * @param some The command prefix for named paths.
   * @returns Returns the outcome.
   */
  private pathCommand(
    root: string,
    paths: unknown,
    all: readonly string[],
    some: readonly string[],
  ): Promise<Outcome> {
    const confined: string[] | null = confinedPaths(root, paths);
    if (confined === null) {
      return Promise.resolve(fail('Invalid path'));
    }
    return this.mutate(root, confined.length === 0 ? all : [...some, ...confined]);
  }

  /**
   * Runs a stash-stack command against one entry, addressed by a validated index so no caller string
   * reaches the git command line.
   * @param root The repository root.
   * @param command The stash subcommand.
   * @param index The stack index (0 is the most recent).
   * @returns Returns the outcome.
   */
  private stashCommand(
    root: string,
    command: 'apply' | 'pop' | 'drop',
    index: unknown,
  ): Promise<Outcome> {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      return Promise.resolve(fail('Invalid stash index'));
    }
    return this.mutate(root, ['stash', command, `stash@{${index}}`]);
  }

  /**
   * Creates a branch at the current head, checking it out unless told not to.
   * @param root The repository root.
   * @param name The new branch name.
   * @param checkout Whether to check it out.
   * @returns Returns the outcome.
   */
  private createBranch(root: string, name: unknown, checkout: unknown): Promise<Outcome> {
    if (!isSafeOperand(name)) {
      return Promise.resolve(fail('Invalid branch name'));
    }
    return this.mutate(root, checkout === false ? ['branch', name] : ['checkout', '-b', name]);
  }

  /**
   * Lists the repository's worktrees (#1677), each linked one with the directory git keeps its own state
   * in, read from the `gitdir:` line of its `.git` file.
   * @param root The repository root.
   * @returns Returns the outcome.
   */
  private async listWorktrees(root: string): Promise<Outcome> {
    const run: GitRun = await this.git(root, ['worktree', 'list', '--porcelain']);
    if (!run.success) {
      return fail(run.error ?? 'git worktree list failed');
    }
    const worktrees: readonly VcsWorktree[] = await Promise.all(
      parseWorktrees(run.stdout).map(async (worktree: VcsWorktree): Promise<VcsWorktree> => {
        if (worktree.main || worktree.prunable) {
          return worktree;
        }
        try {
          const pointer: string = await readFile(path.join(worktree.path, '.git'), 'utf8');
          const named: RegExpExecArray | null = /^gitdir:\s*(.+?)\s*$/m.exec(pointer);
          return named === null
            ? worktree
            : { ...worktree, gitDir: path.resolve(worktree.path, named[1]) };
        } catch {
          return worktree;
        }
      }),
    );
    return ok(worktrees);
  }

  /**
   * Adds a worktree at a new directory (#1677), on a branch made for it when `create` is set — from
   * `base`, or the current head — else on one that exists. Git allows a branch in one worktree at a
   * time, and its refusal is coded so Studio can say so plainly.
   * @param root The repository root.
   * @param params The worktree's directory, its branch, whether to make the branch, and what from.
   * @returns Returns the outcome.
   */
  private async addWorktree(root: string, params: Record<string, unknown>): Promise<Outcome> {
    const directory: unknown = params['path'];
    const branch: unknown = params['branch'];
    const base: unknown = params['base'];
    if (!isAbsoluteOperand(directory)) {
      return fail('The worktree needs an absolute directory.');
    }
    if (!isSafeOperand(branch)) {
      return fail('Invalid branch name');
    }
    if (base !== undefined && !isSafeOperand(base)) {
      return fail('Invalid base');
    }
    if (params['exclude'] !== undefined) {
      const excluded: Outcome = await this.excludeLocally(root, params['exclude']);
      if (!excluded.ok) {
        return excluded;
      }
    }
    const args: readonly string[] =
      params['create'] === true
        ? ['worktree', 'add', '-b', branch, directory, ...(base === undefined ? [] : [base])]
        : ['worktree', 'add', directory, branch];
    const run: GitRun = await this.git(root, args);
    if (run.success) {
      return ok(DONE);
    }
    const said: string = `${run.stderr}\n${run.error ?? ''}`;
    const elsewhere: RegExpExecArray | null =
      /is already (?:checked out|used by worktree) at '([^']+)'/.exec(said);
    return elsewhere === null
      ? fail(run.error ?? 'git worktree add failed')
      : fail(
          `The branch ${branch} is already checked out in another worktree, at ${elsewhere[1]}. Git allows a branch in only one worktree at a time.`,
          'branch-in-use',
        );
  }

  /**
   * Keeps a folder out of this clone's version control without touching a committed file (#1677): a
   * rule in git's own `info/exclude`, added unless it is there already. Git finds the file for a linked
   * worktree too, in the repository's common directory.
   * @param root The repository root.
   * @param folder The folder, relative to the root with forward slashes.
   * @returns Returns the outcome.
   */
  private async excludeLocally(root: string, folder: unknown): Promise<Outcome> {
    // Each part a plain name, so nothing can add a second rule (a line break) or a pattern (a glob), or
    // leave the repository.
    if (
      typeof folder !== 'string' ||
      folder
        .split('/')
        .some(
          (part: string): boolean =>
            part === '.' ||
            part === '..' ||
            part.startsWith('-') ||
            !/^[A-Za-z0-9._-]+$/.test(part),
        )
    ) {
      return fail('Invalid folder to exclude');
    }
    const located: GitRun = await this.git(root, ['rev-parse', '--git-path', 'info/exclude']);
    if (!located.success || located.stdout.trim().length === 0) {
      return fail(located.error ?? 'Could not find the exclude file');
    }
    const file: string = path.resolve(root, located.stdout.trim());
    const rule: string = `/${folder}/`;
    let existing: string = '';
    try {
      existing = await readFile(file, 'utf8');
    } catch {
      // No exclude file yet: this creates one.
    }
    if (existing.split(/\r?\n/).some((line: string): boolean => line.trim() === rule)) {
      return ok(DONE);
    }
    const separator: string = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, `${existing}${separator}${rule}\n`, 'utf8');
    } catch (error: unknown) {
      note('GitVersionControl', 'Failed to write the exclude file', error);
      return fail(`Failed to write ${file}: ${String(error)}`);
    }
    return ok(DONE);
  }

  /**
   * Removes a worktree and its directory (#1677). Git refuses while it has changes or untracked files,
   * unless forced.
   * @param root The repository root.
   * @param directory The worktree's directory.
   * @param force Whether to remove it whatever it holds.
   * @returns Returns the outcome.
   */
  private removeWorktree(root: string, directory: unknown, force: boolean): Promise<Outcome> {
    if (!isAbsoluteOperand(directory)) {
      return Promise.resolve(fail('The worktree needs an absolute directory.'));
    }
    return this.mutate(root, ['worktree', 'remove', ...(force ? ['--force'] : []), directory]);
  }

  /**
   * Deletes a local branch. An unforced delete git refuses is classified here rather than read out of
   * the error text: when the branch still exists and is not an ancestor of HEAD, it is unmerged — the
   * one refusal the user is offered a way past.
   * @param root The repository root.
   * @param name The branch name.
   * @param force Whether to delete it even when unmerged.
   * @returns Returns the outcome.
   */
  private async deleteBranch(root: string, name: unknown, force: boolean): Promise<Outcome> {
    if (!isSafeOperand(name)) {
      return fail('Invalid branch name');
    }
    const run: GitRun = await this.git(root, ['branch', force ? '-D' : '-d', name]);
    if (run.success) {
      return ok(DONE);
    }
    if (force) {
      return fail(run.error ?? 'git branch failed');
    }
    const exists: GitRun = await this.git(root, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${name}`,
    ]);
    if (!exists.success) {
      return fail(run.error ?? 'git branch failed');
    }
    const merged: GitRun = await this.git(root, ['merge-base', '--is-ancestor', name, 'HEAD']);
    return fail(run.error ?? 'git branch failed', merged.success ? undefined : 'branch-not-merged');
  }

  /**
   * Points a branch's upstream at a remote-tracking branch, or clears it.
   * @param root The repository root.
   * @param branch The local branch.
   * @param upstream The remote-tracking branch, or null to clear.
   * @returns Returns the outcome.
   */
  private setUpstream(root: string, branch: unknown, upstream: unknown): Promise<Outcome> {
    if (!isSafeOperand(branch)) {
      return Promise.resolve(fail('Invalid branch name'));
    }
    if (upstream === null) {
      return this.mutate(root, ['branch', '--unset-upstream', branch]);
    }
    if (!isSafeOperand(upstream)) {
      return Promise.resolve(fail('Invalid upstream'));
    }
    return this.mutate(root, ['branch', `--set-upstream-to=${upstream}`, branch]);
  }

  /**
   * Fetches one ref from a remote into a local branch. The refspec is built from three validated
   * operands rather than accepted whole: a colon would let one argument become several refspecs, and a
   * `+` prefix would make the fetch a force-update.
   * @param root The repository root.
   * @param remote The remote.
   * @param sourceRef The ref on the remote.
   * @param localBranch The local branch to create or update.
   * @returns Returns the outcome.
   */
  private fetchRef(
    root: string,
    remote: unknown,
    sourceRef: unknown,
    localBranch: unknown,
  ): Promise<Outcome> {
    if (
      !isSafeOperand(remote) ||
      !isSafeOperand(sourceRef) ||
      !isSafeOperand(localBranch) ||
      [remote, sourceRef, localBranch].some((part: string): boolean => part.includes(':')) ||
      sourceRef.startsWith('+')
    ) {
      return Promise.resolve(fail('Invalid remote, ref, or branch name'));
    }
    return this.network(root, ['fetch', remote, `${sourceRef}:${localBranch}`]);
  }

  /**
   * Pushes the checked-out branch to its upstream, or a named branch to a remote — claiming the
   * upstream on the way only when asked, so a branch that already has one is not silently repointed.
   * @param root The repository root.
   * @param target Where to push, or null for the upstream.
   * @returns Returns the outcome.
   */
  private push(root: string, target: unknown, timeoutMs: number): Promise<Outcome> {
    if (target === null || target === undefined) {
      return this.network(root, ['push'], timeoutMs);
    }
    const where: Record<string, unknown> =
      typeof target === 'object' ? (target as Record<string, unknown>) : {};
    if (!isSafeOperand(where['remote']) || !isSafeOperand(where['branch'])) {
      return Promise.resolve(fail('Invalid push upstream'));
    }
    return this.network(
      root,
      where['setUpstream'] === false
        ? ['push', where['remote'], where['branch']]
        : ['push', '--set-upstream', where['remote'], where['branch']],
      timeoutMs,
    );
  }

  /**
   * Merges a branch into the checked-out one. `--no-edit` is not decoration: without it git opens an
   * editor for the message and waits for an answer that cannot come.
   * @param root The repository root.
   * @param branch The branch to merge in.
   * @param mode How the merge records its result.
   * @returns Returns the outcome.
   */
  private merge(root: string, branch: unknown, mode: unknown): Promise<Outcome> {
    if (!isSafeOperand(branch)) {
      return Promise.resolve(fail('Invalid branch name'));
    }
    const options: readonly string[] =
      mode === 'squash'
        ? ['--squash']
        : mode === 'no-ff'
          ? ['--no-ff', '--no-edit']
          : ['--no-edit'];
    note('GitVersionControl.merge', `Merging ${branch} (${String(mode)})`);
    return this.integrate(root, ['merge', ...options, branch]);
  }

  /**
   * Carries on the operation in flight. Which command that is follows from the operation the
   * repository is actually in, read now rather than taken from the caller's snapshot.
   * @param root The repository root.
   * @returns Returns the outcome.
   */
  private async continueOperation(root: string): Promise<Outcome> {
    const state: VcsOperationState = await this.operationState(root);
    switch (state.kind) {
      case 'rebase':
        return this.integrate(root, ['rebase', '--continue']);
      case 'merge':
        return this.integrate(root, ['merge', '--continue']);
      case 'cherry-pick':
        return this.integrate(root, ['cherry-pick', '--continue']);
      case 'revert':
        return this.integrate(root, ['revert', '--continue']);
      case 'squash-merge':
        // A squash records no merge, so what is staged is committed like any other change.
        return fail(
          'A squashed merge is finished by committing the staged result.',
          'squash-commit-required',
        );
      default:
        return fail(NO_OPERATION_ERROR, 'no-operation');
    }
  }

  /**
   * Skips the commit the operation in flight is stuck on.
   * @param root The repository root.
   * @returns Returns the outcome.
   */
  private async skipOperation(root: string): Promise<Outcome> {
    const state: VcsOperationState = await this.operationState(root);
    switch (state.kind) {
      case 'rebase':
        return this.integrate(root, ['rebase', '--skip']);
      case 'cherry-pick':
        return this.integrate(root, ['cherry-pick', '--skip']);
      case null:
        return fail(NO_OPERATION_ERROR, 'no-operation');
      default:
        // A merge applies one change rather than a sequence, so there is no next commit to move to.
        return fail(
          'This operation applies a single change, so there is nothing to skip.',
          'skip-unsupported',
        );
    }
  }

  /**
   * Abandons the operation in flight. A squash merge records no `MERGE_HEAD`, so `merge --abort`
   * refuses it; a `reset --merge` back to the head it never left undoes it without destroying a change
   * it did not touch.
   * @param root The repository root.
   * @returns Returns the outcome.
   */
  private async abortOperation(root: string): Promise<Outcome> {
    const state: VcsOperationState = await this.operationState(root);
    note('GitVersionControl.abortOperation', `Aborting ${state.kind ?? 'nothing'}`);
    switch (state.kind) {
      case 'rebase':
        return this.integrate(root, ['rebase', '--abort']);
      case 'merge':
        return this.integrate(root, ['merge', '--abort']);
      case 'cherry-pick':
        return this.integrate(root, ['cherry-pick', '--abort']);
      case 'revert':
        return this.integrate(root, ['revert', '--abort']);
      case 'squash-merge':
        return this.integrate(root, ['reset', '--merge']);
      default:
        return fail(NO_OPERATION_ERROR, 'no-operation');
    }
  }

  /**
   * Creates a tag, annotated when a message is given. The message is bound positionally to `-m`, so it
   * is not held to {@link isSafeOperand}; it is still its own argument, never a shell string.
   * @param root The repository root.
   * @param name The tag name.
   * @param commit The commit to tag.
   * @param message The annotation, or undefined for a lightweight tag.
   * @returns Returns the outcome.
   */
  private createTag(
    root: string,
    name: unknown,
    commit: unknown,
    message: unknown,
  ): Promise<Outcome> {
    if (!isSafeOperand(name) || !isSafeOperand(commit)) {
      return Promise.resolve(fail('Invalid tag name or commit'));
    }
    if (message !== undefined && (typeof message !== 'string' || message.length === 0)) {
      return Promise.resolve(fail('Invalid tag message'));
    }
    return this.mutate(
      root,
      message === undefined ? ['tag', name, commit] : ['tag', '-a', name, '-m', message, commit],
    );
  }

  /**
   * Deletes a tag on a remote, spelled out as `refs/tags/<name>` so a branch of the same name cannot be
   * deleted instead.
   * @param root The repository root.
   * @param remote The remote.
   * @param name The tag name.
   * @returns Returns the outcome.
   */
  private deleteRemoteTag(root: string, remote: unknown, name: unknown): Promise<Outcome> {
    if (
      !isSafeOperand(remote) ||
      !isSafeOperand(name) ||
      remote.includes(':') ||
      name.includes(':')
    ) {
      return Promise.resolve(fail('Invalid remote or tag name'));
    }
    return this.network(root, ['push', remote, '--delete', `refs/tags/${name}`]);
  }

  /**
   * Deletes a branch on a remote (#887), spelled out as `refs/heads/<name>` so a tag of the same name
   * cannot be deleted instead. Pushing the deletion removes the remote-tracking branch too.
   *
   * ⛔ Leased: the remote deletes the branch only while it still points at `expected`, the commit Studio
   * found merged. A branch someone pushed to since is refused by the remote rather than lost, and the
   * refusal is reported.
   *
   * A branch the remote no longer has is the outcome asked for, not a failure: the host may have
   * deleted it when its pull request merged, after the last fetch. That is told by asking the remote
   * (`ls-remote` answering nothing) rather than by reading git's message, which is translated. Its stale
   * remote-tracking branch is dropped so the panel stops offering it.
   * @param root The repository root.
   * @param remote The remote.
   * @param name The branch name on the remote, without the remote.
   * @param expected The commit the remote's branch must still point at.
   * @returns Returns the outcome.
   */
  private async deleteRemoteBranch(
    root: string,
    remote: unknown,
    name: unknown,
    expected: unknown,
  ): Promise<Outcome> {
    if (
      !isSafeOperand(remote) ||
      !isSafeOperand(name) ||
      remote.includes(':') ||
      name.includes(':')
    ) {
      return fail('Invalid remote or branch name');
    }
    if (typeof expected !== 'string' || !/^[0-9a-f]{7,64}$/.test(expected)) {
      return fail('Invalid expected commit');
    }
    const ref: string = `refs/heads/${name}`;
    const run: GitRun = await this.git(
      root,
      await this.withSshCommand(root, [
        'push',
        `--force-with-lease=${ref}:${expected}`,
        remote,
        '--delete',
        ref,
      ]),
      GIT_NETWORK_TIMEOUT_MS,
      GIT_NETWORK_ENV,
    );
    if (run.success) {
      return ok(DONE);
    }
    const listed: GitRun = await this.git(
      root,
      await this.withSshCommand(root, ['ls-remote', remote, ref]),
      GIT_NETWORK_TIMEOUT_MS,
      GIT_NETWORK_ENV,
    );
    if (listed.success && listed.stdout.trim().length === 0) {
      await this.git(root, ['update-ref', '-d', `refs/remotes/${remote}/${name}`]);
      return ok(DONE);
    }
    debug('GitVersionControl', 'Network git push --delete failed');
    return fail(networkFailureMessage(run));
  }

  /**
   * Makes a new, empty repository in a directory, creating the directory when it does not exist yet.
   * @param params The request's parameters, untrusted.
   * @returns Returns the outcome.
   */
  private async init(params: Record<string, unknown>): Promise<Outcome> {
    const directory: unknown = params['directory'];
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
      return fail('Invalid directory');
    }
    const target: string = path.resolve(directory);
    // Default Branch Name for New Repositories; without one, git's own init.defaultBranch applies.
    const branch: unknown = params['defaultBranch'];
    const named: readonly string[] =
      typeof branch === 'string' && branch.trim().length > 0 && isSafeOperand(branch.trim())
        ? ['--initial-branch', branch.trim()]
        : [];
    const made: GitRun = await this.git(path.dirname(target), [
      'init',
      ...named,
      '--',
      path.basename(target),
    ]);
    return made.success ? ok(DONE) : fail(made.error ?? 'git init failed');
  }

  /**
   * Copies a repository into a new directory — with its submodules, and with only the latest commit
   * of each branch, when asked — then checks out a branch when one is named, creating it from the
   * default branch when asked to.
   * @param params The clone's parameters, untrusted.
   * @returns Returns the outcome.
   */
  private async clone(params: Record<string, unknown>): Promise<Outcome> {
    const url: unknown = params['url'];
    const directory: unknown = params['directory'];
    const branch: unknown = params['branch'];
    if (!isSafeOperand(url) || typeof directory !== 'string' || !path.isAbsolute(directory)) {
      return fail('Invalid clone source or directory');
    }
    if (branch !== undefined && !isSafeOperand(branch)) {
      return fail('Invalid branch name');
    }
    const depth: unknown = params['depth'];
    if (
      depth !== undefined &&
      !(typeof depth === 'number' && Number.isInteger(depth) && depth > 0)
    ) {
      return fail('Invalid clone depth');
    }
    const target: string = path.resolve(directory);
    const cloned: GitRun = await this.git(
      path.dirname(target),
      await this.withSshCommand(path.dirname(target), [
        'clone',
        ...(params['recurseSubmodules'] === true ? ['--recurse-submodules'] : []),
        // A shallow clone otherwise fetches the default branch alone, and the branch checked out next
        // would not be found; every branch's latest commit is fetched instead.
        ...(depth === undefined ? [] : ['--depth', String(depth), '--no-single-branch']),
        '--',
        url,
        path.basename(target),
      ]),
      GIT_CLONE_TIMEOUT_MS,
      GIT_NETWORK_ENV,
    );
    if (!cloned.success) {
      const host: VcsSshHost | null = sshHostOfUrl(url);
      return this.networkFailure(cloned, (): Promise<readonly VcsSshHost[]> =>
        Promise.resolve(host === null ? [] : [host]),
      );
    }
    if (branch === undefined) {
      return ok(DONE);
    }
    const switched: GitRun = await this.git(target, ['checkout', branch]);
    if (switched.success) {
      return ok(DONE);
    }
    if (params['createBranch'] !== true) {
      return fail(switched.error ?? 'git checkout failed');
    }
    const created: GitRun = await this.git(target, ['checkout', '-b', branch]);
    return created.success ? ok(DONE) : fail(created.error ?? 'git checkout failed');
  }

  /**
   * Reads the user's global committer identity.
   * @returns Returns the identity, with empty fields where unset.
   */
  private async getIdentity(): Promise<Outcome> {
    const [name, email]: [GitRun, GitRun] = await Promise.all([
      this.git(process.cwd(), ['config', '--global', 'user.name']),
      this.git(process.cwd(), ['config', '--global', 'user.email']),
    ]);
    return ok({
      name: name.success ? name.stdout.trim() : '',
      email: email.success ? email.stdout.trim() : '',
    });
  }

  /**
   * Sets the user's global committer identity.
   * @param params The identity, untrusted.
   * @returns Returns the outcome.
   */
  private async setIdentity(params: Record<string, unknown>): Promise<Outcome> {
    const identity: VcsIdentity | null =
      typeof params['name'] === 'string' && typeof params['email'] === 'string'
        ? { name: params['name'].trim(), email: params['email'].trim() }
        : null;
    if (identity === null || identity.name.length === 0 || identity.email.length === 0) {
      return fail('A name and an email address are required.');
    }
    for (const [key, value] of [
      ['user.name', identity.name],
      ['user.email', identity.email],
    ] as const) {
      const run: GitRun = await this.git(process.cwd(), ['config', '--global', key, value]);
      if (!run.success) {
        return fail(run.error ?? 'git config failed');
      }
    }
    return ok(DONE);
  }

  /**
   * Runs a read and parses its output.
   * @param root The repository root.
   * @param args The git arguments.
   * @param parse Parses the output.
   * @returns Returns the parsed result, or the failure.
   */
  private async read<Result>(
    root: string,
    args: readonly string[],
    parse: (output: string) => Result,
  ): Promise<Outcome> {
    const run: GitRun = await this.git(root, args);
    return run.success ? ok(parse(run.stdout)) : fail(run.error ?? `git ${args[0]} failed`);
  }

  /**
   * Runs a local mutation.
   * @param root The repository root.
   * @param args The git arguments.
   * @returns Returns the outcome.
   */
  private async mutate(root: string, args: readonly string[]): Promise<Outcome> {
    const run: GitRun = await this.git(root, args);
    return run.success ? ok(DONE) : fail(run.error ?? `git ${args[0]} failed`);
  }

  /**
   * Runs a network operation non-interactively, explaining an authentication failure.
   * @param root The repository root.
   * @param args The git arguments.
   * @returns Returns the outcome.
   */
  private async network(
    root: string,
    args: readonly string[],
    timeoutMs: number = GIT_NETWORK_TIMEOUT_MS,
  ): Promise<Outcome> {
    const run: GitRun = await this.git(
      root,
      await this.withSshCommand(root, args),
      timeoutMs,
      GIT_NETWORK_ENV,
    );
    if (run.success) {
      return ok(DONE);
    }
    debug('GitVersionControl', `Network git ${args[0]} failed`);
    return this.networkFailure(run, async (): Promise<readonly VcsSshHost[]> => {
      const remotes: GitRun = await this.git(root, ['remote', '-v']);
      return remotes.success ? remoteSshHosts(remotes.stdout, args) : [];
    });
  }

  /**
   * Explains a failed network command: one of the two SSH failures a run with no terminal cannot get
   * past, coded so Studio can say what to do in the user's language and naming the server so the
   * remedy can too (#1255); otherwise the HTTPS explanation or git's own message.
   * @param run The failed command.
   * @param candidates Lists the servers the command could have been talking to, asked only when ssh
   * named none itself.
   * @returns Returns the failed outcome.
   */
  private async networkFailure(
    run: GitRun,
    candidates: () => Promise<readonly VcsSshHost[]>,
  ): Promise<Outcome> {
    const failure: SshFailure | null = classifySshFailure(`${run.stderr}\n${run.error ?? ''}`);
    if (failure === null) {
      return fail(networkFailureMessage(run));
    }
    let host: VcsSshHost | null = failure.host;
    if (host === null) {
      // Several servers would make the remedy a guess, and a wrong command is worse than none.
      const possible: readonly VcsSshHost[] = await candidates();
      host = possible.length === 1 ? await this.resolveSshAlias(possible[0]) : null;
    }
    const output: string = run.stderr.trim();
    return {
      ok: false,
      error: sshFailureMessage(failure.kind, host),
      code: failure.kind,
      ...(host === null ? {} : { sshHost: host }),
      output: output.length > 0 ? output : (run.error ?? ''),
    };
  }

  /**
   * Resolves a server read from a remote URL through the user's ssh config, which may make it an alias
   * (`github-work`) for another host and port. Read-only: `ssh -G` prints the configuration it would
   * use and connects to nothing.
   * @param host The server as the URL names it.
   * @returns Returns the server ssh would really connect to, or the one given when ssh cannot say.
   */
  private resolveSshAlias(host: VcsSshHost): Promise<VcsSshHost> {
    const args: string[] = [
      '-G',
      ...(host.port === undefined ? [] : ['-p', String(host.port)]),
      host.host,
    ];
    return new Promise<VcsSshHost>((resolve: (resolved: VcsSshHost) => void): void => {
      execFile(
        'ssh',
        args,
        { timeout: SSH_CONFIG_TIMEOUT_MS, windowsHide: true },
        (error: Error | null, stdout: string): void => {
          resolve((error === null ? parseSshConfig(stdout) : null) ?? host);
        },
      );
    });
  }

  /**
   * Gives a network invocation the non-interactive SSH command unless the user has one of their own
   * (see {@link networkArgs}), reading `core.sshCommand` as git would for that directory: the
   * repository's own config, then the global and system ones.
   * @param cwd The directory git runs in.
   * @param args The git arguments.
   * @returns Returns a promise resolving the arguments to run.
   */
  private async withSshCommand(cwd: string, args: readonly string[]): Promise<readonly string[]> {
    if (networkArgs(args, process.env, null) === args) {
      return args;
    }
    const configured: GitRun = await this.git(cwd, ['config', '--get', 'core.sshCommand']);
    return networkArgs(args, process.env, configured.success ? configured.stdout : null);
  }

  /**
   * Runs a merge, a rebase, or a command that finishes one: with no editor to block on, and with a
   * conflict told apart from a failure. Git exits non-zero for both; the difference is what it left
   * behind — an operation still in flight means it stopped to ask.
   * @param root The repository root.
   * @param args The git arguments.
   * @returns Returns the outcome, coded `conflicted` when it stopped on conflicts.
   */
  private async integrate(root: string, args: readonly string[]): Promise<Outcome> {
    const run: GitRun = await this.git(root, args, GIT_INTEGRATION_TIMEOUT_MS, GIT_NO_EDITOR_ENV);
    if (run.success) {
      return ok(DONE);
    }
    const state: VcsOperationState = await this.operationState(root);
    return fail(
      run.error ?? `git ${args[0]} failed`,
      state.kind === null ? undefined : 'conflicted',
    );
  }

  /**
   * Invokes git with array arguments in a working directory, capturing its output.
   * @param cwd The working directory.
   * @param args The git arguments.
   * @param timeoutMs How long it may run.
   * @param env An environment overlay.
   * @returns Returns the outcome.
   */
  private git(
    cwd: string,
    args: readonly string[],
    timeoutMs: number = GIT_TIMEOUT_MS,
    env: NodeJS.ProcessEnv = {},
  ): Promise<GitRun> {
    debug('GitVersionControl', `git ${args.join(' ')} (cwd ${cwd})`);
    return new Promise<GitRun>((resolve: (run: GitRun) => void): void => {
      execFile(
        this.program,
        [...args],
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer: GIT_MAX_BUFFER,
          windowsHide: true,
          // Reads (status in particular) must not opportunistically write the index: the repository
          // is watched for on-disk changes, and a status that refreshed the index would trigger the
          // watcher that triggered it.
          env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: '0' },
        },
        (error: Error | null, stdout: string, stderr: string): void => {
          if (error !== null) {
            // Git failing is often expected (a status outside a repository, a rejected push), so
            // this is debug; the caller surfaces the outcome.
            debug('GitVersionControl', `git ${args[0] ?? ''} failed: ${error.message}`);
            resolve({
              success: false,
              stdout: stdout ?? '',
              stderr: stderr ?? '',
              error: error.message,
            });
            return;
          }
          resolve({ success: true, stdout, stderr });
        },
      );
    });
  }
}

/**
 * Describes a file refused for being larger than {@link MAX_READ_FILE_BYTES}.
 * @param relative The repository-relative path.
 * @returns Returns the error message.
 */
function tooLargeToRead(relative: string): string {
  return `${relative} is too large to show (over ${MAX_READ_FILE_BYTES / (1024 * 1024)} MB)`;
}

/**
 * Clamps an untrusted log limit.
 * @param limit The requested limit.
 * @returns Returns a count between 1 and {@link MAX_LOG_LIMIT}.
 */
function logLimit(limit: unknown): number {
  return typeof limit === 'number' && Number.isFinite(limit)
    ? Math.min(MAX_LOG_LIMIT, Math.max(1, Math.floor(limit)))
    : MAX_LOG_LIMIT;
}

/**
 * Determines whether an untrusted value is a file version.
 * @param value The candidate.
 * @returns Returns true when it is one.
 */
function isFileVersion(value: unknown): value is VcsFileVersion {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const kind: unknown = (value as Record<string, unknown>)['kind'];
  return (
    kind === 'working' ||
    kind === 'index' ||
    kind === 'head' ||
    kind === 'ours' ||
    (kind === 'commit' && typeof (value as Record<string, unknown>)['hash'] === 'string')
  );
}

/**
 * Builds a successful outcome.
 * @param result The result.
 * @returns Returns the outcome.
 */
function ok(result: unknown): Outcome {
  return { ok: true, result };
}

/**
 * Builds a failed outcome.
 * @param error The message to show.
 * @param code The outcome's code, when it is one a surface handles differently.
 * @returns Returns the outcome.
 */
function fail(error: string, code?: VcsErrorCode): Outcome {
  return { ok: false, error, ...(code === undefined ? {} : { code }) };
}

/**
 * Reads the network timeout a request carries (Git Network Timeout): a whole number of milliseconds,
 * 0 for no limit, or the plugin's own default when the host sends none.
 * @param params The request's parameters, untrusted.
 * @returns Returns the timeout in milliseconds; 0 runs without one.
 */
export function networkTimeout(params: Record<string, unknown>): number {
  const value: unknown = params['timeoutMs'];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : GIT_NETWORK_TIMEOUT_MS;
}

/**
 * Builds the flags a pull takes for its mode (Pull Mode). Following git's configuration takes none.
 * @param mode The requested mode, untrusted.
 * @returns Returns the flags.
 */
export function pullOptions(mode: unknown): readonly string[] {
  switch (mode) {
    case 'merge':
      return ['--no-rebase'];
    case 'rebase':
      return ['--rebase'];
    case 'ff-only':
      return ['--ff-only'];
    default:
      return [];
  }
}

/**
 * Builds the flags a commit takes for Sign Commits, Add Signed-off-by and Run Commit Hooks. Anything
 * absent leaves git's configuration and the repository's hooks in charge.
 * @param params The request's parameters, untrusted.
 * @returns Returns the flags.
 */
export function commitOptions(params: Record<string, unknown>): readonly string[] {
  const flags: string[] = [];
  if (params['sign'] === 'always') {
    flags.push('--gpg-sign');
  } else if (params['sign'] === 'never') {
    flags.push('--no-gpg-sign');
  }
  if (params['signoff'] === true) {
    flags.push('--signoff');
  }
  if (params['hooks'] === false) {
    flags.push('--no-verify');
  }
  return flags;
}
