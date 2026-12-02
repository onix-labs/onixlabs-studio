import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import {
  VCS_GLOBAL_OPS,
  VCS_HANDSHAKE_CAPABILITIES,
  VCS_NETWORK_OPS,
  VCS_OP_CAPABILITY,
  VCS_READ_OPS,
  VersionControlCapability,
  VersionControlDescription,
  VersionControlExecutableChoice,
  VersionControlOp,
  VersionControlResponse,
  VcsParams,
} from '@shared/api/version-control-protocol';
import type { RepositoryTrustDecision } from '@shared/api/source-control-channels';
import { RunToken, RunTokens } from '../process/launch';
import { logger } from '../logger';
import { VersionControlClient } from './version-control-client';
import { VersionControlEndpoint } from './version-control-endpoint';
import {
  VersionControlDescriptor,
  VersionControlResolution,
  VersionControlSpec,
} from './version-control-descriptor';

/**
 * Specifies how long an ordinary request may take. Generous because a status on a very large working
 * tree is a full filesystem crawl, but bounded so a wedged plugin costs one failed operation.
 */
const REQUEST_TIMEOUT_MS: number = 60_000;

/**
 * Specifies how long a request that reaches another machine may take — a clone of a large repository
 * over a slow connection.
 */
const NETWORK_TIMEOUT_MS: number = 15 * 60_000;

/**
 * Specifies how much longer than the plugin's own git timeout the host waits, so the plugin reports
 * the timeout in its own words rather than the host cutting it off first.
 */
const NETWORK_TIMEOUT_GRACE_MS: number = 30_000;

/**
 * Specifies the longest wait a timer can express, used when Git Network Timeout is No limit.
 */
const NO_TIMEOUT_MS: number = 2_147_483_647;

/**
 * Specifies how long computed metadata policies are reused before being recomputed.
 */
const POLICY_CACHE_MS: number = 2_000;

/**
 * The part of the open-workspace registry a request's paths are checked against.
 */
export interface VersionControlRoots {
  /**
   * Determines whether a path is an open workspace root or lies inside one.
   * @param target The path to test.
   * @returns Returns true when the path is within an open workspace root.
   */
  isWithin(target: unknown): boolean;
}

/**
 * The part of the repository-trust store a request's root is checked against.
 */
export interface RepositoryTrustSource {
  /**
   * Gets what the user decided about a folder, or `unknown` when they have not been asked.
   * @param target The folder to test.
   * @returns Returns the decision in force for the folder.
   */
  decisionFor(target: unknown): RepositoryTrustDecision;
}

/**
 * Describes a running plugin and what it may be asked.
 */
interface RunningPlugin {
  /**
   * Gets the endpoint answering for the plugin.
   */
  readonly client: VersionControlEndpoint;

  /**
   * Gets the capabilities both the manifest declared and the handshake confirmed.
   */
  readonly capabilities: readonly VersionControlCapability[];

  /**
   * Gets what the plugin said it is.
   */
  readonly description: VersionControlDescription;
}

/**
 * Describes what the host depends on, injectable so it is testable without processes or a disk.
 */
export interface VersionControlHostOptions {
  /**
   * Gets the contributed version-control plugins, read afresh each time so an install or uninstall is
   * seen without a restart.
   */
  readonly descriptors: () => readonly VersionControlDescriptor[];

  /**
   * Gets the open workspace roots every repository path must lie within.
   */
  readonly roots: VersionControlRoots;

  /**
   * Gets whether the user trusts each repository's contents. A plugin runs in a repository only once
   * the user has said so: a repository can carry settings and scripts its tool runs the moment it
   * looks at the folder.
   */
  readonly trust: RepositoryTrustSource;

  /**
   * Gets the user's choice of which tool a plugin runs, or null for the plugin's default.
   */
  readonly executableFor: (pluginId: string) => VersionControlExecutableChoice | null;

  /**
   * Determines whether a path exists. Defaults to the filesystem.
   */
  readonly exists?: (target: string) => boolean;

  /**
   * Creates the client for a plugin's process. Defaults to a real process.
   */
  readonly createClient?: (id: string, spec: VersionControlSpec) => VersionControlEndpoint;
}

/**
 * Describes what a plugin can do, or why it cannot be asked.
 */
export type PluginDescription =
  | {
      readonly ok: true;
      readonly pluginId: string;
      readonly description: VersionControlDescription;
      readonly capabilities: readonly VersionControlCapability[];
    }
  | { readonly ok: false; readonly error: string };

/**
 * Describes a repository the host has opened.
 */
export interface OpenedRepository {
  /**
   * Gets the repository's absolute root.
   */
  readonly root: string;

  /**
   * Gets the repository's folder name.
   */
  readonly name: string;

  /**
   * Gets the plugin serving it.
   */
  readonly pluginId: string;
}

/**
 * Hosts the version-control plugins in the main process (#815): finds which one serves a repository,
 * starts it on first use, and stands between it and an untrusted renderer.
 *
 * ⛔ Every check lives here rather than in the plugin, because a plugin is code Studio did not write:
 * - a request's root must be absolute and lie within an open repository or an open workspace root.
 *   A repository is opened by {@link openRepository} and reference-counted, because several surfaces
 *   (a repository tab and a workspace tab) can open the same one independently — the registry
 *   `GitManager` kept until #816;
 * - the user must have said they trust the repository. Until they have — and for good if they said
 *   they do not — no request reaches the plugin, because the tool it runs would read the repository's
 *   own settings, and a repository's settings can name commands (Git's `core.fsmonitor`, its hooks
 *   path, an `ext::` transport) that run the moment the tool looks at it. Opening a repository only
 *   asks the plugin where its root is, which reads no such setting;
 * - a request needing a capability the plugin did not both declare and confirm is refused without the
 *   plugin ever seeing it;
 * - identical concurrent reads are answered by one request.
 */
export class VersionControlHost {
  /**
   * Holds the dependencies.
   */
  private readonly options: VersionControlHostOptions;

  /**
   * Holds the running plugins, keyed by plugin id.
   */
  private readonly running: Map<string, RunningPlugin> = new Map<string, RunningPlugin>();

  /**
   * Holds the starts in progress, keyed by plugin id, so two first requests start one process.
   */
  private readonly starting: Map<string, Promise<RunningPlugin | string>> = new Map<
    string,
    Promise<RunningPlugin | string>
  >();

  /**
   * Holds how many times each plugin has been restarted, so a start already under way when it was
   * restarted is recognised as stale when it finishes and does not bring the old process back (#881).
   */
  private readonly generations: Map<string, number> = new Map<string, number>();

  /**
   * Holds the reads in flight, keyed by plugin, root, operation and parameters.
   */
  private readonly inFlightReads: Map<string, Promise<VersionControlResponse>> = new Map<
    string,
    Promise<VersionControlResponse>
  >();

  /**
   * Holds the most recent metadata policies and when they were computed.
   */
  private policies: { at: number; value: ReadonlyMap<string, readonly string[]> } | null = null;

  /**
   * Holds the open repository roots, each with an open count.
   */
  private readonly repositories: Map<string, number> = new Map<string, number>();

  /**
   * Issues the run tokens work in a repository is sent with (#1504): one only for a trusted folder.
   */
  private readonly tokens: RunTokens;

  /**
   * Initializes the host.
   * @param options What the host depends on.
   */
  public constructor(options: VersionControlHostOptions) {
    this.options = options;
    this.tokens = new RunTokens(options.trust);
  }

  /**
   * Finds the plugin serving a repository root: among those whose marker the root holds, the highest
   * priority.
   * @param root The absolute repository root.
   * @returns Returns the plugin, or null when no installed plugin recognises the root.
   */
  public pluginFor(root: string): VersionControlDescriptor | null {
    const exists: (target: string) => boolean = this.options.exists ?? existsSync;
    const candidates: VersionControlDescriptor[] = this.options
      .descriptors()
      .filter((descriptor: VersionControlDescriptor): boolean =>
        descriptor.markers.some((marker: string): boolean => exists(path.join(root, marker))),
      );
    candidates.sort(
      (a: VersionControlDescriptor, b: VersionControlDescriptor): number => b.priority - a.priority,
    );
    return candidates[0] ?? null;
  }

  /**
   * Gets the plugin to ask when there is no repository to recognise yet (a clone with no existing
   * checkout, the setup wizard): the highest-priority installed one, else the highest-priority one the
   * index offers — whose answer then says it is not installed.
   * @returns Returns the plugin, or null when none is contributed at all.
   */
  public preferredPlugin(): VersionControlDescriptor | null {
    const order: readonly VersionControlDescriptor[] = this.preferredOrder();
    return (
      order.find(
        (descriptor: VersionControlDescriptor): boolean => descriptor.resolve().available,
      ) ??
      order[0] ??
      null
    );
  }

  /**
   * Gets every contributed plugin, highest priority first.
   * @returns Returns the descriptors.
   */
  public preferredOrder(): readonly VersionControlDescriptor[] {
    return [...this.options.descriptors()].sort(
      (a: VersionControlDescriptor, b: VersionControlDescriptor): number => b.priority - a.priority,
    );
  }

  /**
   * Finds the plugin a folder belongs to — whose marker the folder or one of its ancestors holds —
   * whether or not that plugin is installed. Confined to the open workspace roots: an answer reveals
   * whether a marker exists, which is not the renderer's to ask about anywhere on disk.
   * @param directory The absolute folder.
   * @returns Returns the plugin, or null when none recognises the folder or it is not open.
   */
  public detect(directory: unknown): VersionControlDescriptor | null {
    if (
      typeof directory !== 'string' ||
      !path.isAbsolute(directory) ||
      !this.options.roots.isWithin(directory)
    ) {
      return null;
    }
    let candidate: string = path.resolve(directory);
    let descriptor: VersionControlDescriptor | null = this.pluginFor(candidate);
    while (descriptor === null && path.dirname(candidate) !== candidate) {
      candidate = path.dirname(candidate);
      descriptor = this.pluginFor(candidate);
    }
    return descriptor;
  }

  /**
   * Opens the repository containing a folder: finds the plugin whose marker the folder or one of its
   * ancestors holds, asks it for the repository's exact root, and registers that root so requests may
   * act on it. Reference-counted; each open is matched by a {@link closeRepository}.
   *
   * The folder is trusted only as a starting point, exactly as `GitManager.resolveRepository` was: the
   * user chose it (a dialog, a workspace, a restored tab), and the plugin's answer — not the folder —
   * becomes the confined root.
   * @param directory The absolute folder to start from.
   * @returns Returns the repository, or null when the folder is in none an installed plugin knows.
   */
  public async openRepository(directory: unknown): Promise<OpenedRepository | null> {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
      return null;
    }
    const start: string = path.resolve(directory);
    let candidate: string = start;
    let descriptor: VersionControlDescriptor | null = this.pluginFor(candidate);
    while (descriptor === null && path.dirname(candidate) !== candidate) {
      candidate = path.dirname(candidate);
      descriptor = this.pluginFor(candidate);
    }
    if (descriptor === null) {
      logger.trace('VersionControlHost.openRepository', `No repository contains ${start}`);
      return null;
    }
    const root: string | null = await this.rootOf(descriptor, start, candidate);
    if (root === null) {
      return null;
    }
    const count: number = (this.repositories.get(root) ?? 0) + 1;
    this.repositories.set(root, count);
    logger.info('VersionControlHost', `Opened repository ${root} (open count ${count})`);
    return { root, name: path.basename(root), pluginId: descriptor.id };
  }

  /**
   * Finds the root of the repository containing a folder. In a trusted folder the plugin is asked,
   * which follows linked worktrees and submodules exactly; in one not yet trusted, nothing is run
   * (#1504): the folder holding the repository's marker is the root, resolved on disk as the tool
   * would resolve it.
   * @param descriptor The plugin whose marker was found.
   * @param start The folder asked about.
   * @param marked The nearest folder holding the plugin's marker.
   * @returns Returns the root, or null when there is none.
   */
  private async rootOf(
    descriptor: VersionControlDescriptor,
    start: string,
    marked: string,
  ): Promise<string | null> {
    if (this.tokens.issue(marked) === null) {
      try {
        return await realpath(marked);
      } catch {
        return path.resolve(marked);
      }
    }
    const resolved: VersionControlResponse<'resolveRoot'> = await this.dispatch(
      descriptor,
      undefined,
      'resolveRoot',
      { path: start },
    );
    return resolved.ok && resolved.result.root !== null ? path.resolve(resolved.result.root) : null;
  }

  /**
   * Releases an open repository, removing it once the last surface using it has released it.
   * @param root The repository root.
   */
  public closeRepository(root: unknown): void {
    if (typeof root !== 'string') {
      return;
    }
    const resolved: string = path.resolve(root);
    const count: number | undefined = this.repositories.get(resolved);
    if (count === undefined) {
      return;
    }
    if (count <= 1) {
      this.repositories.delete(resolved);
      logger.info('VersionControlHost', `Closed repository ${resolved}`);
    } else {
      this.repositories.set(resolved, count - 1);
    }
  }

  /**
   * Determines whether a path is the root of a repository that is open right now — what a trust
   * decision from the renderer may name, so an untrusted renderer cannot decide about a folder nobody
   * opened.
   * @param root The candidate root.
   * @returns Returns true when it is an open repository's root.
   */
  public isOpen(root: unknown): boolean {
    return typeof root === 'string' && root.length > 0 && this.repositories.has(path.resolve(root));
  }

  /**
   * Gets the version-control systems' own directory names across every contributed plugin, for the
   * directory watcher and write confinement.
   * @returns Returns the distinct names.
   */
  public metadataDirectories(): readonly string[] {
    return [...this.metadataPolicies().keys()];
  }

  /**
   * Gets, per metadata directory name, the patterns whose changes are worth forwarding — what the
   * directory watcher filters a repository's own bookkeeping by. Every contributed plugin counts,
   * installed or not, so the policy is known before the first repository is opened. A directory any
   * plugin declares without signals forwards everything, since that plugin asked for every change.
   * @returns Returns the patterns by directory name, an empty list meaning every change.
   */
  public metadataPolicies(): ReadonlyMap<string, readonly string[]> {
    // Asked once per file-system event, and a fetch produces thousands: answered from a cache that
    // outlives a burst, and still notices a plugin installed a moment ago.
    const now: number = Date.now();
    if (this.policies !== null && now - this.policies.at < POLICY_CACHE_MS) {
      return this.policies.value;
    }
    const policies: Map<string, string[] | null> = new Map<string, string[] | null>();
    for (const descriptor of this.options.descriptors()) {
      for (const directory of descriptor.metadataDirectories) {
        const current: string[] | null | undefined = policies.get(directory);
        if (current === null || descriptor.metadataSignals.length === 0) {
          policies.set(directory, null);
        } else {
          policies.set(directory, [...(current ?? []), ...descriptor.metadataSignals]);
        }
      }
    }
    const value: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>(
      [...policies].map(
        ([directory, signals]: [string, string[] | null]): [string, readonly string[]] => [
          directory,
          signals ?? [],
        ],
      ),
    );
    this.policies = { at: now, value };
    return value;
  }

  /**
   * Gets what the plugin serving a repository can do, starting it if it is not running.
   * @param root The absolute repository root.
   * @returns Returns the confirmed capabilities and description, or the reason there are none.
   */
  public async describe(root: string): Promise<PluginDescription> {
    const refusal: string | null =
      this.refuseRoot(root) ??
      (this.tokens.issue(root) === null ? this.untrustedReason(root) : null);
    if (refusal !== null) {
      return { ok: false, error: refusal };
    }
    const descriptor: VersionControlDescriptor | null = this.pluginFor(root);
    return descriptor === null
      ? { ok: false, error: 'No installed version-control plugin recognises this folder.' }
      : this.describePlugin(descriptor.id);
  }

  /**
   * Gets what a named plugin can do, starting it if it is not running — what the setup wizard reports
   * as the version-control tool and its version.
   * @param pluginId The plugin.
   * @returns Returns the confirmed capabilities and description, or the reason there are none.
   */
  public async describePlugin(pluginId: string): Promise<PluginDescription> {
    const descriptor: VersionControlDescriptor | undefined = this.options
      .descriptors()
      .find((candidate: VersionControlDescriptor): boolean => candidate.id === pluginId);
    if (descriptor === undefined) {
      return { ok: false, error: `No version-control plugin named ${pluginId} is installed.` };
    }
    const plugin: RunningPlugin | string = await this.ensure(descriptor);
    return typeof plugin === 'string'
      ? { ok: false, error: plugin }
      : {
          ok: true,
          pluginId: descriptor.id,
          description: plugin.description,
          capabilities: plugin.capabilities,
        };
  }

  /**
   * Asks the plugin serving a repository to perform an operation on it.
   * @param root The absolute repository root, which must lie within an open workspace root.
   * @param op The operation, which must not be a global one.
   * @param params The operation's parameters.
   * @returns Returns the plugin's answer, or the host's refusal.
   */
  public async request<Op extends VersionControlOp>(
    root: string,
    op: Op,
    params: VcsParams<Op>,
  ): Promise<VersionControlResponse<Op>> {
    if (VCS_GLOBAL_OPS.includes(op)) {
      return refused(`${op} does not act on a repository.`);
    }
    const refusal: string | null =
      this.refuseRoot(root) ?? (op === 'addWorktree' ? this.refuseWorktree(params) : null);
    if (refusal !== null) {
      return refused(refusal);
    }
    const resolvedRoot: string = path.resolve(root);
    const token: RunToken | null = this.tokens.issue(resolvedRoot);
    if (token === null) {
      return untrusted(this.untrustedReason(resolvedRoot));
    }
    const descriptor: VersionControlDescriptor | null = this.pluginFor(resolvedRoot);
    if (descriptor === null) {
      return refused('No installed version-control plugin recognises this folder.');
    }
    return this.dispatch(descriptor, token, op, params);
  }

  /**
   * Asks a named plugin to perform an operation that acts on no repository. Any path it names must lie
   * within an open workspace root: `resolveRoot`'s path, and the directory a `clone` creates.
   * @param pluginId The plugin to ask.
   * @param op The operation, which must be a global one.
   * @param params The operation's parameters.
   * @returns Returns the plugin's answer, or the host's refusal.
   */
  public async requestGlobal<Op extends VersionControlOp>(
    pluginId: string,
    op: Op,
    params: VcsParams<Op>,
  ): Promise<VersionControlResponse<Op>> {
    if (op === 'initialize' || !VCS_GLOBAL_OPS.includes(op)) {
      return refused(`${op} is not a global request.`);
    }
    const target: unknown =
      op === 'resolveRoot'
        ? (params as VcsParams<'resolveRoot'>).path
        : op === 'clone'
          ? (params as VcsParams<'clone'>).directory
          : null;
    if (target !== null) {
      const refusal: string | null = this.refuseRoot(target);
      if (refusal !== null) {
        return refused(refusal);
      }
      // A clone writes a checkout into a container the user has (or has not) trusted, and resolving a
      // root runs the tool in the folder: neither happens in one the user has not trusted (#1504).
      if (typeof target === 'string' && this.tokens.issue(target) === null) {
        return untrusted(this.untrustedReason(target));
      }
    }
    const descriptor: VersionControlDescriptor | undefined = this.options
      .descriptors()
      .find((candidate: VersionControlDescriptor): boolean => candidate.id === pluginId);
    if (descriptor === undefined) {
      return refused(`No version-control plugin named ${pluginId} is installed.`);
    }
    return this.dispatch(descriptor, undefined, op, params);
  }

  /**
   * Clones a repository into a folder that is not an open repository or workspace yet (#805).
   *
   * ⛔ The one request not confined to an open root, because a clone's destination cannot be one yet.
   * The caller vouches for the directory instead: it must lie in a folder the user chose in the main
   * process's own dialog (see `CloneManager`), never one a renderer named. Every other clone, into a
   * folder already open, goes through {@link requestGlobal}.
   * @param pluginId The plugin to ask.
   * @param params The clone's parameters; `directory` must be absolute.
   * @returns Returns the plugin's answer, or the host's refusal.
   */
  public async cloneToChosenFolder(
    pluginId: string,
    params: VcsParams<'clone'>,
  ): Promise<VersionControlResponse<'clone'>> {
    if (!path.isAbsolute(params.directory)) {
      return refused<'clone'>('The path is not absolute.');
    }
    const descriptor: VersionControlDescriptor | undefined = this.options
      .descriptors()
      .find((candidate: VersionControlDescriptor): boolean => candidate.id === pluginId);
    if (descriptor === undefined) {
      return refused<'clone'>(`No version-control plugin named ${pluginId} is installed.`);
    }
    return this.dispatch<'clone'>(descriptor, undefined, 'clone', params);
  }

  /**
   * Makes a new, empty repository in a folder that is not an open repository or workspace yet (#806).
   *
   * ⛔ Like {@link cloneToChosenFolder}, not confined to an open root, because a new project's folder
   * cannot be one yet. The caller vouches for the directory: it must lie in a folder the user chose in
   * the main process's own dialog (see `NewProjectManager`), never one a renderer named.
   * @param pluginId The plugin to ask.
   * @param params The request's parameters; `directory` must be absolute.
   * @returns Returns the plugin's answer, or the host's refusal.
   */
  public async initInChosenFolder(
    pluginId: string,
    params: VcsParams<'init'>,
  ): Promise<VersionControlResponse<'init'>> {
    if (!path.isAbsolute(params.directory)) {
      return refused<'init'>('The path is not absolute.');
    }
    const descriptor: VersionControlDescriptor | undefined = this.options
      .descriptors()
      .find((candidate: VersionControlDescriptor): boolean => candidate.id === pluginId);
    if (descriptor === undefined) {
      return refused<'init'>(`No version-control plugin named ${pluginId} is installed.`);
    }
    return this.dispatch<'init'>(descriptor, undefined, 'init', params);
  }

  /**
   * Stages and commits files in a repository a new project has just made, and pushes them when it has
   * a remote to go to. Like {@link initInChosenFolder} the folder is one the main process's own dialog
   * chose, so it need not be an open workspace: nothing has opened it yet.
   * @param pluginId The plugin to ask.
   * @param directory The repository; must be absolute.
   * @param paths The files, relative to it.
   * @param message The commit message.
   * @param push Whether to push the commit to its origin.
   * @returns Returns null when it was done, or why it was not.
   */
  public async firstCommitInChosenFolder(
    pluginId: string,
    directory: string,
    paths: readonly string[],
    message: string,
    push: boolean,
  ): Promise<string | null> {
    const descriptor: VersionControlDescriptor | undefined = this.options
      .descriptors()
      .find((candidate: VersionControlDescriptor): boolean => candidate.id === pluginId);
    if (descriptor === undefined || !path.isAbsolute(directory)) {
      return `No version-control plugin named ${pluginId} is installed.`;
    }
    const token: RunToken | null = this.tokens.issue(path.resolve(directory));
    if (token === null) {
      return this.untrustedReason(directory);
    }
    const staged: VersionControlResponse<'stage'> = await this.dispatch(
      descriptor,
      token,
      'stage',
      {
        paths,
      },
    );
    if (!staged.ok) {
      return staged.error;
    }
    const committed: VersionControlResponse<'commit'> = await this.dispatch(
      descriptor,
      token,
      'commit',
      { message },
    );
    if (!committed.ok) {
      return committed.error;
    }
    if (!push) {
      return null;
    }
    const pushed: VersionControlResponse<'push'> = await this.dispatch(descriptor, token, 'push', {
      target: null,
    });
    return pushed.ok ? null : pushed.error;
  }

  /**
   * Gets a contributed plugin by id.
   * @param pluginId The plugin.
   * @returns Returns the descriptor, or undefined when no such plugin is contributed.
   */
  public descriptor(pluginId: string): VersionControlDescriptor | undefined {
    return this.options
      .descriptors()
      .find((candidate: VersionControlDescriptor): boolean => candidate.id === pluginId);
  }

  /**
   * Stops a plugin, so the next request starts it afresh — after its executable choice changed, or the
   * plugin was updated or removed (#881).
   * @param pluginId The plugin.
   */
  public restartPlugin(pluginId: string): void {
    this.generations.set(pluginId, (this.generations.get(pluginId) ?? 0) + 1);
    this.running.get(pluginId)?.client.dispose();
    this.running.delete(pluginId);
    this.starting.delete(pluginId);
  }

  /**
   * Stops every running plugin.
   */
  public dispose(): void {
    for (const plugin of this.running.values()) {
      plugin.client.dispose();
    }
    this.running.clear();
    this.starting.clear();
    this.inFlightReads.clear();
  }

  /**
   * Checks the capability, shares an identical read in flight, and sends the request.
   * @param descriptor The plugin to ask.
   * @param token The repository's run token, or undefined for a global operation.
   * @param op The operation.
   * @param params The operation's parameters.
   * @returns Returns the plugin's answer, or the host's refusal.
   */
  private async dispatch<Op extends VersionControlOp>(
    descriptor: VersionControlDescriptor,
    token: RunToken | undefined,
    op: Op,
    params: VcsParams<Op>,
  ): Promise<VersionControlResponse<Op>> {
    const plugin: RunningPlugin | string = await this.ensure(descriptor);
    if (typeof plugin === 'string') {
      return { id: 0, ok: false, error: plugin };
    }
    // A path-narrowed history is a capability of its own on an operation that needs none: a plugin
    // without it would ignore the path and answer with the whole history as though it were the path's.
    const needed: VersionControlCapability | undefined =
      op === 'log' && (params as VcsParams<'log'>).path !== undefined
        ? 'pathHistory'
        : VCS_OP_CAPABILITY[op];
    if (needed !== undefined && !plugin.capabilities.includes(needed)) {
      return {
        id: 0,
        ok: false,
        error: `${descriptor.displayName} does not support this (${needed}).`,
        code: 'unsupported',
      };
    }
    const timeoutMs: number = VCS_NETWORK_OPS.includes(op)
      ? networkTimeoutFor(params)
      : REQUEST_TIMEOUT_MS;
    if (!VCS_READ_OPS.includes(op)) {
      return plugin.client.request(op, token, params, timeoutMs);
    }
    const key: string = JSON.stringify([descriptor.id, token?.folder ?? null, op, params]);
    const existing: Promise<VersionControlResponse> | undefined = this.inFlightReads.get(key);
    if (existing !== undefined) {
      logger.trace('VersionControlHost', `Shared a concurrent ${op}`);
      return existing;
    }
    const answer: Promise<VersionControlResponse<Op>> = plugin.client.request(
      op,
      token,
      params,
      timeoutMs,
    );
    this.inFlightReads.set(key, answer);
    try {
      return await answer;
    } finally {
      this.inFlightReads.delete(key);
    }
  }

  /**
   * Gets a plugin's running instance, starting it when it is not running (or has exited).
   * @param descriptor The plugin.
   * @returns Returns the running plugin, or the reason it could not be started.
   */
  private ensure(descriptor: VersionControlDescriptor): Promise<RunningPlugin | string> {
    const current: RunningPlugin | undefined = this.running.get(descriptor.id);
    if (current?.client.running === true) {
      // ⛔ Still installed, or nothing is served. A running process outlives its files, so being
      // alive is not the same as being installed (#881). Stopping it here holds even if the removal's
      // notice was missed.
      if (descriptor.resolve().available) {
        return Promise.resolve(current);
      }
      logger.info(
        'VersionControlHost',
        `${descriptor.id} is no longer installed; stopping its process`,
      );
      this.restartPlugin(descriptor.id);
    }
    this.running.delete(descriptor.id);
    const inProgress: Promise<RunningPlugin | string> | undefined = this.starting.get(
      descriptor.id,
    );
    if (inProgress !== undefined) {
      return inProgress;
    }
    const started: Promise<RunningPlugin | string> = this.start(descriptor).finally((): void => {
      // Only this start's own entry: a restart while it ran may already have a newer one in place.
      if (this.starting.get(descriptor.id) === started) {
        this.starting.delete(descriptor.id);
      }
    });
    this.starting.set(descriptor.id, started);
    return started;
  }

  /**
   * Starts a plugin and records what it may be asked: the capabilities the manifest declared *and* the
   * handshake confirmed. A manifest is a promise; the handshake is the plugin itself answering.
   * @param descriptor The plugin.
   * @returns Returns the running plugin, or the reason it could not be started.
   */
  private async start(descriptor: VersionControlDescriptor): Promise<RunningPlugin | string> {
    const generation: number = this.generations.get(descriptor.id) ?? 0;
    const resolution: VersionControlResolution = descriptor.resolve();
    if (!resolution.available) {
      return resolution.reason;
    }
    const create: (id: string, spec: VersionControlSpec) => VersionControlEndpoint =
      this.options.createClient ??
      ((id: string, spec: VersionControlSpec): VersionControlEndpoint =>
        new VersionControlClient(id, spec));
    const client: VersionControlEndpoint =
      'create' in resolution ? resolution.create() : create(descriptor.id, resolution.spec);
    const description: VersionControlDescription | null = await client.start(
      this.options.executableFor(descriptor.id),
    );
    if (description === null) {
      return `${descriptor.displayName} could not be started.`;
    }
    if ((this.generations.get(descriptor.id) ?? 0) !== generation) {
      // Restarted while this one started — updated, removed or re-pointed underneath it. What it
      // started is stale, so it is stopped and whatever is configured now is started instead.
      logger.info(
        'VersionControlHost',
        `${descriptor.id} changed while starting; starting it afresh`,
      );
      client.dispose();
      return this.ensure(descriptor);
    }
    const plugin: RunningPlugin = {
      client,
      description,
      // Declared and confirmed — or, for the few a manifest cannot declare without older builds
      // refusing it, confirmed alone (#1043).
      capabilities: description.capabilities.filter(
        (capability: VersionControlCapability): boolean =>
          descriptor.capabilities.includes(capability) ||
          VCS_HANDSHAKE_CAPABILITIES.includes(capability),
      ),
    };
    this.running.set(descriptor.id, plugin);
    return plugin;
  }

  /**
   * Checks a path a request names: it must be absolute and lie within an open repository or an open
   * workspace root.
   * @param target The candidate path.
   * @returns Returns the reason it is refused, or null when it is acceptable.
   */
  private refuseRoot(target: unknown): string | null {
    if (typeof target !== 'string' || !path.isAbsolute(target)) {
      return 'The path is not absolute.';
    }
    const resolved: string = path.resolve(target);
    const inRepository: boolean = [...this.repositories.keys()].some(
      (root: string): boolean => resolved === root || resolved.startsWith(root + path.sep),
    );
    return inRepository || this.options.roots.isWithin(resolved)
      ? null
      : 'That folder is not an open repository or workspace.';
  }

  /**
   * Checks where a new worktree would be made (#1677): only in a `.studio/worktrees` folder within an open
   * repository or workspace, so a request cannot have a checkout written anywhere else on the machine.
   * @param params The request's parameters.
   * @returns Returns the reason it is refused, or null when it is acceptable.
   */
  private refuseWorktree(params: unknown): string | null {
    const target: unknown =
      typeof params === 'object' && params !== null
        ? (params as Readonly<Record<string, unknown>>)['path']
        : undefined;
    if (typeof target !== 'string' || !path.isAbsolute(target)) {
      return 'The worktree needs an absolute directory.';
    }
    if (target.split(/[\\/]/).some((part: string): boolean => part === '..' || part === '.')) {
      return 'The worktree directory may not step out of its folder.';
    }
    const resolved: string = path.resolve(target);
    const folder: string = path.dirname(resolved);
    if (
      path.basename(folder) !== 'worktrees' ||
      path.basename(path.dirname(folder)) !== '.studio'
    ) {
      return 'A worktree is made in a .studio/worktrees folder.';
    }
    return this.refuseRoot(resolved);
  }

  /**
   * Says why work in a repository the user has not trusted is not sent.
   * @param target The repository root, or a path within it.
   * @returns Returns the reason.
   */
  private untrustedReason(target: string): string {
    const decision: RepositoryTrustDecision = this.options.trust.decisionFor(target);
    logger.debug('VersionControlHost', `Refused a request in ${decision} repository ${target}`);
    return decision === 'restricted'
      ? 'This repository is not trusted, so version control is not run in it.'
      : 'This repository has not been trusted yet, so version control is not run in it.';
  }
}

/**
 * Builds the host's refusal of a request it would not send.
 * @param error The reason.
 * @returns Returns the failure.
 */
function refused<Op extends VersionControlOp>(error: string): VersionControlResponse<Op> {
  return { id: 0, ok: false, error, code: 'refused' };
}

/**
 * Builds the host's refusal of a request in a repository the user has not trusted.
 * @param error The reason.
 * @returns Returns the failure.
 */
function untrusted<Op extends VersionControlOp>(error: string): VersionControlResponse<Op> {
  return { id: 0, ok: false, error, code: 'untrusted' };
}

/**
 * Works out how long the host waits for a network operation: at least its own allowance, stretched
 * to outlast the Git Network Timeout the request carries, and without end when that is No limit.
 * @param params The request's parameters.
 * @returns Returns the wait in milliseconds.
 */
function networkTimeoutFor(params: unknown): number {
  const requested: unknown =
    params !== null && typeof params === 'object'
      ? (params as Record<string, unknown>)['timeoutMs']
      : undefined;
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested < 0) {
    return NETWORK_TIMEOUT_MS;
  }
  if (requested === 0) {
    return NO_TIMEOUT_MS;
  }
  return Math.max(NETWORK_TIMEOUT_MS, requested + NETWORK_TIMEOUT_GRACE_MS);
}
