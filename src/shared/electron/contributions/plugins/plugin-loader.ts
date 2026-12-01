import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  Stats,
} from 'node:fs';
import * as path from 'node:path';
import {
  ManifestAgentHarness,
  ManifestCommand,
  ManifestContainerEngine,
  ManifestDatabaseEngine,
  ManifestDebugAdapter,
  ManifestDecoder,
  ManifestDownload,
  ManifestError,
  ManifestLanguageServer,
  ManifestRequirement,
  ManifestResult,
  ManifestVersionControl,
  ManifestHosting,
  ManifestPackageManager,
  ManifestTestAdapter,
  ManifestLiveServer,
  ManifestGrammar,
  parsePluginManifest,
  PluginManifest,
} from '@shared/api/plugin-manifest';
import { ContributedGrammar, PluginContribution, PluginOrigin } from '@shared/api/plugin-channels';
import { GRAMMAR_MAX_BYTES, GrammarResult, parseMonarchGrammar } from '@shared/api/monarch-grammar';
import { logger } from '../../logger';
import { ContainerEngineDescriptor } from '../containers/container-engine';
import type {
  DatabaseEngineDescriptor,
  DatabaseEngineResolution,
} from '../database/database-engine-descriptor';
import {
  DecoderDescriptor,
  DecoderResolution,
  decoderUnavailable,
} from '../../decoders/decoder-descriptor';
import {
  LanguageServerContext,
  LanguageServerDescriptor,
  LspResolution,
  resolved,
  unavailable,
} from '../../lsp/language-server-descriptor';
import {
  DebugAdapterCatalogueEntry,
  DebugAdapterResolution,
} from '../../debug/debug-adapter-registry';
import { ArchiveDownload, ArchiveProvision } from '../../provisioning/archive-provision';
import {
  LockfilePackage,
  LockfileProvision,
  parseLockfileDocument,
} from '../../provisioning/lockfile-provision';
import { LspProvisioner } from '../../lsp/lsp-provisioner';
import { pythonRuntime } from '../../provisioning/python-runtime';
import { HandPlacedPluginError, PluginContext, PluginDescriptor } from './plugin-catalogue';
import { bundledLockfile } from './bundled-lockfiles';
import {
  VersionControlDescriptor,
  VersionControlResolution,
} from '../../version-control/version-control-descriptor';
import { HostingDescriptor, HostingResolution } from '../../hosting/hosting-descriptor';
import {
  PackageManagerDescriptor,
  PackageManagerResolution,
} from '../../package-managers/package-manager-descriptor';
import {
  TestAdapterDescriptor,
  TestAdapterResolution,
} from '../../test-adapters/test-adapter-descriptor';
import {
  LiveServerDescriptor,
  LiveServerResolution,
} from '../../live-server/live-server-descriptor';

/**
 * The file a sideloaded plugin is described by, inside its own directory.
 */
export const MANIFEST_FILE: string = 'plugin.json';

/**
 * A plugin found on disk: its manifest when it validated, otherwise why it did not.
 */
export interface LoadedPlugin {
  /**
   * Gets the directory the plugin was found in.
   */
  readonly directory: string;

  /**
   * Gets the validated manifest, or null when it was refused.
   */
  readonly manifest: PluginManifest | null;

  /**
   * Gets the reasons it was refused, empty when it validated.
   */
  readonly errors: readonly ManifestError[];
}

/**
 * Discovers the plugins sideloaded into a directory: one subdirectory per plugin, each holding a
 * {@link MANIFEST_FILE}.
 *
 * Nothing is executed to find out what a plugin is — the manifest says, and a manifest that does not
 * validate is refused with its reasons rather than partially believed. One bad plugin does not stop the
 * others: it is reported and skipped, because a broken plugin should cost the user that plugin and
 * nothing else.
 * @param directory The directory to scan.
 * @returns Returns what was found, valid and invalid alike, in directory order.
 */
export function discoverPlugins(directory: string): readonly LoadedPlugin[] {
  if (!existsSync(directory)) {
    return [];
  }
  const found: LoadedPlugin[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const pluginDirectory: string = path.join(directory, entry.name);
    const manifestPath: string = path.join(pluginDirectory, MANIFEST_FILE);
    if (!existsSync(manifestPath)) {
      continue;
    }
    found.push(readManifest(pluginDirectory, manifestPath));
  }
  return found;
}

/**
 * Reads and validates one plugin's manifest.
 * @param directory The plugin's directory.
 * @param manifestPath The manifest file.
 * @returns Returns the loaded plugin.
 */
function readManifest(directory: string, manifestPath: string): LoadedPlugin {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error: unknown) {
    logger.warn('PluginLoader', `Could not read ${manifestPath}`, error);
    return {
      directory,
      manifest: null,
      errors: [{ path: MANIFEST_FILE, message: 'is not readable JSON' }],
    };
  }
  const result: ManifestResult = parsePluginManifest(parsed);
  if (result.manifest === null) {
    for (const error of result.errors) {
      logger.warn('PluginLoader', `Refused ${manifestPath}: ${error.path} ${error.message}`);
    }
  } else {
    logger.info('PluginLoader', `Loaded plugin '${result.manifest.id}' from ${directory}`);
  }
  return { directory, manifest: result.manifest, errors: result.errors };
}

/**
 * Gets the manifests that validated, discarding the ones that did not.
 * @param plugins The discovered plugins.
 * @returns Returns the valid manifests.
 */
export function validManifests(plugins: readonly LoadedPlugin[]): readonly PluginManifest[] {
  return plugins
    .map((plugin: LoadedPlugin): PluginManifest | null => plugin.manifest)
    .filter((manifest: PluginManifest | null): manifest is PluginManifest => manifest !== null);
}

/**
 * Looks up the version of a plugin that is actually installed on this machine, or null when none is.
 *
 * Takes the identifier rather than being bound to one plugin, so a single lookup serves every manifest.
 * Takes the offered version too, so the common case — what the catalogue offers is what is installed —
 * is answered without preferring some other copy to it.
 */
export type InstalledVersion = (id: string, offered: string) => string | null;

/**
 * Decides which installed version a contribution should resolve against.
 *
 * Pure, and separated from the disk read that feeds it, because the *order* is the part with a
 * judgement in it and the part worth holding to by test. The caller supplies what is on disk and what
 * was recorded; this decides.
 *
 * The order is what a person would do:
 *
 *   1. **Is the offered version installed?** Then that, and nothing else needs deciding. This is the
 *      ordinary case, and it must win — preferring some other copy to the one the catalogue offers
 *      would resolve an old install on a machine that is perfectly up to date.
 *   2. **Is the recorded version installed?** Then that. The catalogue has moved ahead and the record
 *      says which version the user actually has: #456's ordinary shape.
 *   3. **Exactly one install, and no record naming it?** Then that one. This is the state #456 leaves
 *      behind — the install is on disk and its record was forgotten as stale (#463) — so a lookup that
 *      stopped at step 2 could not heal a profile the bug had already broken.
 *
 * ⚠️ Several installs with nothing to say which is meant is the one case that declines to answer.
 * Pruning after an update makes it nearly unreachable, and guessing between two copies risks spawning
 * an old binary against a new workspace; reporting nothing installed is the recoverable failure.
 * @param versions The versions installed and complete on disk.
 * @param offered The version the catalogue offers.
 * @param recorded The version the install store recorded, or null when it has no record.
 * @returns Returns the version to resolve against, or null when none can be chosen.
 */
export function resolveInstalledVersion(
  versions: readonly string[],
  offered: string,
  recorded: string | null,
): string | null {
  if (versions.includes(offered)) {
    return offered;
  }
  if (recorded !== null && versions.includes(recorded)) {
    return recorded;
  }
  return versions.length === 1 ? versions[0] : null;
}

/**
 * Turns a manifest's provisioning into the recipe the archive provisioner installs from. The shapes
 * are deliberately the same: the manifest format was derived from this recipe, so a contributed plugin
 * installs through exactly the same path as a first-party one.
 * @param manifest The validated manifest.
 * @param version The version to build the recipe for, defaulting to the one the manifest offers. Pass
 * an installed version to describe an install that is already on disk rather than the one on offer.
 * @returns Returns the provisioning recipe, or null when the plugin is not archive-provisioned.
 */
export function toProvision(manifest: PluginManifest, version?: string): ArchiveProvision | null {
  if (manifest.provision.kind !== 'archive') {
    return null;
  }
  const downloads: Record<string, ArchiveDownload> = {};
  for (const [platform, download] of Object.entries(manifest.provision.downloads)) {
    const source: ManifestDownload = download;
    downloads[platform] = {
      url: source.url,
      sha256: source.sha256,
      archive: source.archive,
      executablePath: source.executablePath,
      members: source.members,
    };
  }
  return { id: manifest.id, version: version ?? manifest.version, downloads };
}

/**
 * Turns a manifest's provisioning into the recipe the lockfile provisioner installs from.
 * @param manifest The validated manifest.
 * @param version The version to build the recipe for, defaulting to the one the manifest offers.
 * @returns Returns the provisioning recipe, or null when the plugin is not npm-provisioned.
 */
export function toTreeProvision(
  manifest: PluginManifest,
  version?: string,
): LockfileProvision | null {
  if (manifest.provision.kind !== 'npm') {
    return null;
  }
  return {
    id: manifest.id,
    version: version ?? manifest.version,
    lockfileUrl: manifest.provision.lockfileUrl,
    sha256: manifest.provision.sha256,
    executablePath: manifest.provision.executablePath,
  };
}

/**
 * The four questions every consumer asks of a plugin's payload, whichever way it is provisioned.
 *
 * The two kinds answer them differently but nothing downstream should care: a descriptor asks whether
 * its plugin is installed, not whether it is an archive. Resolving the kind once, here, is what keeps
 * that branch out of the descriptors, the language servers and the debug adapters alike.
 */
export interface PayloadOps {
  /**
   * Gets an entry point within the payload, whether or not it is installed yet.
   * @param provisioner The provisioner the payload installs through.
   * @param entryPoint The contribution's own entry point, or undefined to use the provision's — a
   * payload holding several programs has no single one (#454).
   */
  target(provisioner: LspProvisioner, entryPoint?: string): string | null;

  /**
   * Gets whether the payload can be installed on this machine at all.
   *
   * Deliberately not "does it have an entry point": a tree holding several servers names none at the
   * provision, and asking for one would report the whole plugin unsupported. The question is whether
   * this machine can have the payload — for an archive, whether its platform is published.
   */
  supported(provisioner: LspProvisioner): boolean;

  /**
   * Gets whether the payload is installed, without downloading anything.
   */
  isInstalled(provisioner: LspProvisioner): boolean;

  /**
   * Installs the payload, or reuses the cached install.
   */
  ensure(provisioner: LspProvisioner): Promise<string | null>;

  /**
   * Removes the payload's install.
   */
  remove(provisioner: LspProvisioner): Promise<void>;

  /**
   * Gets the directory the payload is installed in, whether or not it is installed yet, for a file in
   * it that is not an entry point, such as a grammar (#765).
   * @param provisioner The provisioner the payload installs through.
   */
  root(provisioner: LspProvisioner): string | null;
}

/**
 * Gets the host of a URL, or null when it cannot be read as one.
 * @param url The URL.
 * @returns Returns the host, or null.
 */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/**
 * Describes where a manifest's payload is fetched from, for the consent step.
 *
 * Read off the pinned URLs rather than taken from anything the manifest asserts about itself. For an
 * npm provision the package count is the whole tree, which is the number worth showing: the entry
 * names one publisher, and a dependency tree is written by many more people than that.
 *
 * The count comes from the lockfile compiled into the application, because this is answered
 * synchronously while listing plugins and must never trigger a download. A plugin whose lockfile is
 * only published reports no count rather than a wrong one.
 * @param manifest The validated manifest.
 * @param bundled Resolves a compiled-in lockfile for a URL and its pinned hash.
 * @returns Returns the origin, or undefined when it cannot be described.
 */
export function toOrigin(
  manifest: PluginManifest,
  bundled: (url: string, sha256: string) => unknown = (): null => null,
): PluginOrigin | undefined {
  if (manifest.provision.kind === 'archive') {
    const hosts: string[] = [];
    for (const download of Object.values(manifest.provision.downloads)) {
      const host: string | null = hostOf(download.url);
      if (host !== null && !hosts.includes(host)) {
        hosts.push(host);
      }
    }
    return { hosts, packageCount: 1 };
  }
  const packages: readonly LockfilePackage[] | null = parseLockfileDocument(
    bundled(manifest.provision.lockfileUrl, manifest.provision.sha256),
  );
  if (packages === null) {
    return undefined;
  }
  const hosts: string[] = [];
  for (const entry of packages) {
    const host: string | null = hostOf(entry.url);
    if (host !== null && !hosts.includes(host)) {
      hosts.push(host);
    }
  }
  return { hosts, packageCount: packages.length };
}

/**
 * Binds a manifest's provisioning to the provisioner calls that serve it.
 *
 * **Two versions are in play, and which one each operation means is the whole of #456.** Installs are
 * version-scoped (`<root>/<id>/<version>/<platform>`), so a catalogue that has moved ahead of what is
 * on disk names a directory that does not exist. Asking the catalogue's version whether a plugin is
 * installed therefore answered "no" about a plugin that was installed and perfectly runnable, and the
 * contributed server stopped until the user accepted the update. Worse, the Plugin Manager treats a
 * record whose install does not detect as stale and forgets it (#463) — so the answer being wrong here
 * also erased the record of the install it was wrong about.
 *
 * So:
 *
 *   - **Running it** — `target`, `isInstalled` — means the version **on disk**. The old one keeps
 *     working while the update is offered.
 *   - **Installing it** — `ensure` — means the version the catalogue **offers**. That is the update.
 *   - **Removing it** — `remove` — means the version on disk, because that is what is there to remove.
 *     Removing the offered version deleted nothing and left the real install orphaned.
 *   - **`supported`** is version-independent in effect: it asks whether this machine's platform is
 *     published at all, so it is answered against what is on offer.
 *
 * ⚠️ The old install's directory is located by its recorded version, but the path *within* it comes
 * from the current manifest. A plugin that moves its entry point between versions will therefore
 * mis-resolve its predecessor — which is a reason the update offer stays prominent, not a reason to
 * keep a copy of every manifest that has ever been installed.
 * @param manifest The validated manifest.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Looks up the version actually installed. Consulted on every call rather than
 * read once, because an install or an update lands mid-session and the descriptors built from this are
 * built at start-up.
 * @returns Returns the operations for the manifest's provisioning kind.
 */
export function payloadOps(
  manifest: PluginManifest,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): PayloadOps {
  // A sideloaded plugin carrying its own payload is already installed, by the only definition that
  // matters: the thing to run is on disk. Answering anything else would report it missing while it
  // works, and offer an install that downloads over a payload the user put there deliberately.
  const local: string | null = localEntryPoint(localRoot, manifest);
  if (local !== null) {
    return {
      target: (_p: LspProvisioner, entryPoint?: string): string | null =>
        localEntryPoint(localRoot, manifest, entryPoint),
      supported: (): boolean => true,
      isInstalled: (): boolean => true,
      // Nothing to fetch: the payload is already beside the manifest.
      ensure: (): Promise<string | null> => Promise.resolve(local),
      // Removing it is the user's business, since they placed it by hand. Deleting a directory they
      // manage from under them would be a surprise, so this touches nothing — and refuses, naming the
      // folder, rather than reporting a removal that did not happen.
      remove: (): Promise<void> =>
        Promise.reject(new HandPlacedPluginError(localRoot ?? path.dirname(local))),
      root: (): string | null => localRoot ?? null,
    };
  }
  // The version on disk when one is recorded and differs, the offered one otherwise. Read per call:
  // installing an update mid-session must change what resolves next, without a restart.
  const onDisk: () => string = (): string =>
    installedVersion?.(manifest.id, manifest.version) ?? manifest.version;
  const tree: LockfileProvision | null = toTreeProvision(manifest);
  if (tree !== null) {
    const installedTree: () => LockfileProvision = (): LockfileProvision =>
      toTreeProvision(manifest, onDisk()) ?? tree;
    return {
      target: (p: LspProvisioner, entryPoint?: string): string | null =>
        p.treeTarget(installedTree(), entryPoint),
      // A tree installs anywhere provisioning is enabled; the lockfile's own `os`/`cpu` fields decide
      // what goes into it, so there is no platform for the plugin as a whole to be unsupported on.
      supported: (p: LspProvisioner): boolean => p.treeDirectory(tree) !== null,
      isInstalled: (p: LspProvisioner): boolean => p.isTreeInstalled(installedTree()),
      ensure: (p: LspProvisioner): Promise<string | null> => p.ensureTree(tree),
      remove: (p: LspProvisioner): Promise<void> => p.removeTree(installedTree()),
      root: (p: LspProvisioner): string | null => p.treeDirectory(installedTree()),
    };
  }
  const archive: ArchiveProvision | null = toProvision(manifest);
  if (archive === null) {
    // Unreachable while the manifest has two kinds and both are handled, but a third would otherwise
    // arrive here as a plugin that silently claims to be installed.
    return {
      target: (): string | null => null,
      supported: (): boolean => false,
      isInstalled: (): boolean => false,
      ensure: (): Promise<string | null> => Promise.resolve(null),
      remove: (): Promise<void> => Promise.resolve(),
      root: (): string | null => null,
    };
  }
  const installedArchive: () => ArchiveProvision = (): ArchiveProvision =>
    toProvision(manifest, onDisk()) ?? archive;
  return {
    // An archive names its entry point per platform, so a contribution's override does not apply.
    target: (p: LspProvisioner): string | null => p.archiveTarget(installedArchive()),
    // An archive publishes per platform, so having no entry point here IS being unsupported.
    supported: (p: LspProvisioner): boolean => p.archiveTarget(archive) !== null,
    isInstalled: (p: LspProvisioner): boolean => p.isArchiveInstalled(installedArchive()),
    ensure: (p: LspProvisioner): Promise<string | null> => p.ensureArchive(archive),
    remove: (p: LspProvisioner): Promise<void> => p.removeArchive(installedArchive()),
    root: (p: LspProvisioner): string | null => p.archiveDirectory(installedArchive()),
  };
}

/**
 * Turns a manifest's contributions into the plain data the Plugin Manager lists.
 * @param manifest The validated manifest.
 * @returns Returns the contributions.
 */
export function toContributions(manifest: PluginManifest): readonly PluginContribution[] {
  const servers: readonly PluginContribution[] = (manifest.contributes.languageServers ?? []).map(
    (server: ManifestLanguageServer): PluginContribution => ({
      slot: 'language-server',
      id: server.id,
      displayName: server.displayName,
      languages: server.languages,
      priority: server.priority,
    }),
  );
  const adapters: readonly PluginContribution[] = (manifest.contributes.debugAdapters ?? []).map(
    (adapter: ManifestDebugAdapter): PluginContribution => ({
      slot: 'debug-adapter',
      id: adapter.id,
      displayName: adapter.displayName,
      languages: adapter.languages,
      priority: adapter.priority,
    }),
  );
  const decoders: readonly PluginContribution[] = (manifest.contributes.decoders ?? []).map(
    (decoder: ManifestDecoder): PluginContribution => ({
      slot: 'decoder',
      id: decoder.id,
      displayName: decoder.displayName,
      formats: decoder.formats,
      priority: decoder.priority,
    }),
  );
  const engines: readonly PluginContribution[] = (manifest.contributes.containerEngines ?? []).map(
    (engine: ManifestContainerEngine): PluginContribution => ({
      slot: 'container-engine',
      id: engine.id,
      displayName: engine.displayName,
      priority: engine.priority,
    }),
  );
  const databaseEngines: readonly PluginContribution[] = (
    manifest.contributes.databaseEngines ?? []
  ).map((engine: ManifestDatabaseEngine): PluginContribution => ({
    slot: 'database-engine',
    id: engine.id,
    displayName: engine.displayName,
    priority: engine.priority,
  }));
  const harnesses: readonly PluginContribution[] = (manifest.contributes.agentHarnesses ?? []).map(
    (harness: ManifestAgentHarness): PluginContribution => ({
      slot: 'agent-harness',
      id: harness.id,
      displayName: harness.displayName,
      priority: harness.priority,
      // Straight through. The manifest reader has already refused anything malformed per field, so a
      // provider that arrives here is one the renderer can draw a page from.
      ...(harness.providers === undefined ? {} : { providers: harness.providers }),
    }),
  );
  const versionControl: readonly PluginContribution[] = (
    manifest.contributes.versionControl ?? []
  ).map((system: ManifestVersionControl): PluginContribution => ({
    slot: 'version-control',
    id: system.id,
    displayName: system.displayName,
    priority: system.priority,
    capabilities: system.capabilities,
  }));
  const hosting: readonly PluginContribution[] = (manifest.contributes.hosting ?? []).map(
    (host: ManifestHosting): PluginContribution => ({
      slot: 'hosting',
      id: host.id,
      displayName: host.displayName,
      priority: host.priority,
    }),
  );
  const packageManagers: readonly PluginContribution[] = (
    manifest.contributes.packageManagers ?? []
  ).map((manager: ManifestPackageManager): PluginContribution => ({
    slot: 'package-manager',
    id: manager.id,
    displayName: manager.displayName,
    priority: manager.priority,
  }));
  const testAdapters: readonly PluginContribution[] = (manifest.contributes.testAdapters ?? []).map(
    (adapter: ManifestTestAdapter): PluginContribution => ({
      slot: 'test-adapter',
      id: adapter.id,
      displayName: adapter.displayName,
      priority: adapter.priority,
    }),
  );
  const liveServers: readonly PluginContribution[] = (manifest.contributes.liveServers ?? []).map(
    (server: ManifestLiveServer): PluginContribution => ({
      slot: 'live-server',
      id: server.id,
      displayName: server.displayName,
      priority: server.priority,
    }),
  );
  // A grammar has no id of its own: a plugin colours a language once, so the language names it.
  const grammars: readonly PluginContribution[] = (manifest.contributes.grammars ?? []).map(
    (grammar: ManifestGrammar): PluginContribution => ({
      slot: 'grammar',
      id: grammar.language,
      displayName: grammar.displayName ?? grammar.language,
      languages: [grammar.language],
      priority: 0,
    }),
  );
  return [
    ...servers,
    ...adapters,
    ...decoders,
    ...engines,
    ...versionControl,
    ...hosting,
    ...harnesses,
    ...databaseEngines,
    ...packageManagers,
    ...testAdapters,
    ...liveServers,
    ...grammars,
  ];
}

/**
 * Builds the note shown alongside a plugin before it is installed.
 *
 * What the manifest says wins, because a plugin author knows things about their plugin that no rule
 * could derive — that a download is large, that a server needs configuring before it is useful. Failing
 * that, the runtimes it declares are worth saying on their own: a plugin that needs a JDK is better
 * described as needing one than described as nothing.
 * @param manifest The validated manifest.
 * @returns Returns the note, or undefined when there is nothing to say.
 */
export function toDetail(manifest: PluginManifest): string | undefined {
  if (manifest.detail !== undefined) {
    return manifest.detail;
  }
  const requires: string = manifest.requires
    .map((requirement: ManifestRequirement): string =>
      requirement.minimumVersion === undefined
        ? requirement.runtime
        : `${requirement.runtime} ${requirement.minimumVersion}+`,
    )
    .join(', ');
  return requires.length === 0 ? undefined : `Needs ${requires} to run once installed.`;
}

/**
 * Turns a validated manifest into a plugin the Plugin Manager can install and remove, exactly like a
 * first-party one. A sideloaded plugin is not a special case: it is a catalogue entry that happened to
 * arrive as data rather than as code.
 * @param manifest The validated manifest.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Looks up the version actually installed, so a plugin whose catalogue entry
 * has moved ahead still detects as installed and is offered the update rather than being reported
 * missing and having its install record forgotten (#456).
 * @returns Returns the descriptor.
 */
export function toPluginDescriptor(
  manifest: PluginManifest,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): PluginDescriptor {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    contributions: toContributions(manifest),
    detail: toDetail(manifest),
    origin: toOrigin(manifest, bundledLockfile),
    licence: manifest.licence,
    repository: manifest.repository,
    homepage: manifest.homepage,
    supported: (context: PluginContext): boolean => ops.supported(context.provisioner),
    detect: (context: PluginContext): Promise<boolean> =>
      Promise.resolve(ops.isInstalled(context.provisioner)),
    install: (context: PluginContext): Promise<string | null> => ops.ensure(context.provisioner),
    uninstall: (context: PluginContext): Promise<void> => ops.remove(context.provisioner),
    pruneOtherVersions: (context: PluginContext): Promise<void> =>
      context.provisioner.pruneOtherVersions(manifest.id, manifest.version),
  };
}

/**
 * Builds the spawn specification a contributed command describes.
 * @param command The manifest command.
 * @param entryPoint The provisioned entry point.
 * @param context The surface the descriptor resolves through.
 * @returns Returns the resolution.
 */
function toSpec(
  command: ManifestCommand,
  entryPoint: string,
  context: LanguageServerContext,
): LspResolution {
  if (command.kind === 'node') {
    // A JavaScript entry point runs under the runtime Studio ships, so a plugin distributed as a
    // bundle needs no Node on the machine.
    const spec: ReturnType<LanguageServerContext['nodePackageServer']> =
      context.nodePackageServer(entryPoint);
    return resolved({
      ...spec,
      args: [...spec.args, ...(command.args ?? [])],
      // The runtime's own environment first, so a manifest cannot accidentally unset what the runtime
      // needs to start at all — the same ordering the decoders and harnesses use, for the same reason.
      // Replacing it instead drops `ELECTRON_RUN_AS_NODE`, and the Electron binary then launches a
      // second Studio, which hands the entry point to the running one as a file to open — the server
      // never starts and the user gets its launcher script in a tab.
      env: { ...spec.env, ...command.env },
    });
  }
  if (command.kind === 'python') {
    // Python is the user's, not Studio's, so this is the one kind that can fail for a reason the
    // plugin is not at fault for. Saying which is missing beats a spawn that fails opaquely.
    const runtime: { command: string; args: string[] } | null = pythonRuntime(entryPoint);
    return runtime === null
      ? unavailable('Python 3.8+ not found — install Python, or set its path in Settings.')
      : resolved({
          command: runtime.command,
          args: [...runtime.args, ...(command.args ?? [])],
          env: { ...command.env },
        });
  }
  return resolved({ command: entryPoint, args: command.args ?? [], env: command.env });
}

/**
 * Gives a resolved server the `initializationOptions` its manifest says it always starts with.
 * @param resolution The resolution.
 * @param server The server's manifest entry.
 * @returns Returns the resolution, with the options when it has any and resolved to a server.
 */
function withOptions(resolution: LspResolution, server: ManifestLanguageServer): LspResolution {
  return resolution.spec === null || server.initializationOptions === undefined
    ? resolution
    : resolved({ ...resolution.spec, initializationOptions: server.initializationOptions });
}

/**
 * Turns a manifest's language servers into descriptors the server registry can resolve.
 * @param manifest The validated manifest.
 * @param installedVersion Looks up the version actually installed, so a server whose catalogue entry
 * has moved ahead keeps serving from the version on disk until the update is accepted (#456).
 * @returns Returns the descriptors.
 */
export function toLanguageServerDescriptors(
  manifest: PluginManifest,
  installedVersion?: InstalledVersion,
): readonly LanguageServerDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, undefined, installedVersion);
  return (manifest.contributes.languageServers ?? []).map(
    (server: ManifestLanguageServer): LanguageServerDescriptor => ({
      id: server.id,
      displayName: server.displayName,
      languages: server.languages,
      priority: server.priority,
      // Declared as a first-party server declares them (#1204): the same shapes, so they pass as is.
      ...(server.settings === undefined ? {} : { settings: server.settings }),
      ...(server.settingsDelivery === undefined
        ? {}
        : { settingsDelivery: server.settingsDelivery }),
      resolve: (context: LanguageServerContext): LspResolution => {
        // Never installs: a server resolves to "not installed" and the user installs it in the Plugin
        // Manager, rather than opening a file silently triggering a large download.
        // The user's own copy wins over the installed one, so someone with their own build keeps
        // using it rather than carrying a second. Applied here rather than in the registry because
        // what a path *means* depends on the command's kind: an executable to spawn, or a module to
        // run under a runtime.
        const override: string | undefined = context.settings.get().serverPaths[server.id];
        if (override !== undefined) {
          return existsSync(override)
            ? withOptions(toSpec(server.command, override, context), server)
            : unavailable(`${server.displayName} was not found at ${override}.`);
        }
        const entryPoint: string | null = ops.isInstalled(context.provisioner)
          ? ops.target(context.provisioner, server.entryPoint)
          : null;
        return entryPoint === null
          ? unavailable(`${server.displayName} is not installed — install it in Plugins.`)
          : withOptions(toSpec(server.command, entryPoint, context), server);
      },
    }),
  );
}

/**
 * Turns a manifest's debug adapters into catalogue entries the debug registry can resolve.
 *
 * The adapter lives inside the same payload as everything else the plugin contributes — a plugin is one
 * payload however many things it provides — so it is located by asking where that payload was installed
 * rather than by searching the PATH.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through, so the answer cannot
 * disagree with where the payload actually landed.
 * @returns Returns the catalogue entries.
 */
export function toDebugAdapterEntries(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  installedVersion?: InstalledVersion,
): readonly DebugAdapterCatalogueEntry[] {
  const ops: PayloadOps = payloadOps(manifest, undefined, installedVersion);
  return (manifest.contributes.debugAdapters ?? []).map(
    (adapter: ManifestDebugAdapter): DebugAdapterCatalogueEntry => ({
      id: adapter.id,
      displayName: adapter.displayName,
      // Only used for the PATH search the registry falls back to; `locate` answers first, so this
      // never decides anything for a contributed adapter.
      binary: adapter.id,
      languages: adapter.languages,
      priority: adapter.priority,
      locate: (): Promise<string | null> =>
        Promise.resolve(
          ops.isInstalled(provisioner()) ? ops.target(provisioner(), adapter.entryPoint) : null,
        ),
      buildSpec: (entryPoint: string): DebugAdapterResolution => {
        if (adapter.command.kind === 'node') {
          return {
            spec: {
              command: process.execPath,
              args: [entryPoint, ...(adapter.command.args ?? [])],
              env: { ELECTRON_RUN_AS_NODE: '1', ...(adapter.command.env ?? {}) },
              transport: adapter.transport,
            },
            error: null,
          };
        }
        if (adapter.command.kind === 'python') {
          const python: { command: string; args: string[] } | null = pythonRuntime(entryPoint);
          return python === null
            ? {
                spec: null,
                error: `${adapter.displayName} needs Python 3.8+, which was not found on this machine.`,
              }
            : {
                spec: {
                  command: python.command,
                  args: [...python.args, ...(adapter.command.args ?? [])],
                  env: adapter.command.env,
                  transport: adapter.transport,
                },
                error: null,
              };
        }
        return {
          spec: {
            command: entryPoint,
            args: adapter.command.args ?? [],
            env: adapter.command.env,
            transport: adapter.transport,
          },
          error: null,
        };
      },
    }),
  );
}

/**
 * Describes how to run a JavaScript entry point under the runtime the host supplies.
 */
export interface NodeRuntimeSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Turns a manifest's decoders into descriptors the decoder registry can resolve.
 *
 * The decoder lives inside the same payload as everything else the plugin contributes — a plugin is one
 * payload however many things it provides — so it is located by asking where that payload was installed
 * rather than by searching the PATH.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through, so the answer cannot
 * disagree with where the payload actually landed.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships, so a
 * decoder distributed as a bundle needs no Node on the machine.
 * @returns Returns the descriptors.
 */
export function toDecoderDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly DecoderDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.decoders ?? []).map(
    (decoder: ManifestDecoder): DecoderDescriptor => ({
      id: decoder.id,
      displayName: decoder.displayName,
      formats: decoder.formats,
      priority: decoder.priority,
      resolve: (): DecoderResolution => {
        // Never installs: an uninstalled decoder resolves to unavailable and the user installs it in
        // the Plugin Manager, rather than opening a file silently triggering a large download.
        //
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), decoder.entryPoint)
          : null;
        if (entryPoint === null) {
          return decoderUnavailable(
            `${decoder.displayName} is not installed — install it in Plugins.`,
          );
        }
        const spec: NodeRuntimeSpec | string = toCommandSpec(
          decoder.command,
          entryPoint,
          decoder.displayName,
          nodeRuntime,
        );
        return typeof spec === 'string' ? decoderUnavailable(spec) : { available: true, spec };
      },
    }),
  );
}

/**
 * Turns a contribution's command into how to spawn it, given where its entry point was installed.
 *
 * Shared by every contribution point whose payload Studio spawns and speaks a protocol to, so a `node`
 * or `python` payload runs the same way whichever seam it fills.
 * @param command The contribution's command.
 * @param entryPoint The installed entry point.
 * @param displayName The contribution's display name, for the reason it cannot run.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the spawn specification, or the reason the contribution cannot run.
 */
function toCommandSpec(
  command: ManifestCommand,
  entryPoint: string,
  displayName: string,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): NodeRuntimeSpec | string {
  if (command.kind === 'node') {
    const runtime: NodeRuntimeSpec = nodeRuntime(entryPoint);
    return {
      command: runtime.command,
      args: [...runtime.args, ...(command.args ?? [])],
      // The runtime's own environment first, so a manifest cannot accidentally unset what the runtime
      // needs to start at all.
      env: { ...runtime.env, ...command.env },
    };
  }
  if (command.kind === 'python') {
    const python: { command: string; args: string[] } | null = pythonRuntime(entryPoint);
    return python === null
      ? `${displayName} needs Python 3.8+, which was not found on this machine.`
      : {
          command: python.command,
          args: [...python.args, ...(command.args ?? [])],
          env: command.env,
        };
  }
  return { command: entryPoint, args: command.args ?? [], env: command.env };
}

/**
 * Turns a manifest's version-control systems into descriptors the version-control host can start
 * (#815).
 *
 * Like a decoder, a plugin that is not installed stays registered and resolves to unavailable, so the
 * surface can say why and offer the install rather than behaving as though nothing were there.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Resolves the installed version of a plugin.
 * @returns Returns the descriptors.
 */
export function toVersionControlDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly VersionControlDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.versionControl ?? []).map(
    (system: ManifestVersionControl): VersionControlDescriptor => ({
      id: system.id,
      displayName: system.displayName,
      priority: system.priority,
      markers: system.markers,
      metadataDirectories: system.metadataDirectories,
      metadataSignals: system.metadataSignals ?? [],
      capabilities: system.capabilities,
      executableModes: system.executableModes,
      resolve: (): VersionControlResolution => {
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), system.entryPoint)
          : null;
        if (entryPoint === null) {
          return {
            available: false,
            reason: `${system.displayName} is not installed — install it in Plugins.`,
          };
        }
        const spec: NodeRuntimeSpec | string = toCommandSpec(
          system.command,
          entryPoint,
          system.displayName,
          nodeRuntime,
        );
        return typeof spec === 'string'
          ? { available: false, reason: spec }
          : { available: true, spec };
      },
    }),
  );
}

/**
 * Turns a manifest's package managers into descriptors the package-manager host can start (#908).
 *
 * Like a version-control system, a plugin that is not installed stays registered and resolves to
 * unavailable, so a surface can say why and offer the install.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Resolves the installed version of a plugin.
 * @returns Returns the descriptors.
 */
export function toPackageManagerDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly PackageManagerDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.packageManagers ?? []).map(
    (manager: ManifestPackageManager): PackageManagerDescriptor => ({
      id: manager.id,
      displayName: manager.displayName,
      ecosystem: manager.ecosystem,
      priority: manager.priority,
      markers: manager.markers,
      capabilities: manager.capabilities,
      resolve: (): PackageManagerResolution => {
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), manager.entryPoint)
          : null;
        if (entryPoint === null) {
          return {
            available: false,
            reason: `${manager.displayName} is not installed — install it in Plugins.`,
          };
        }
        const spec: NodeRuntimeSpec | string = toCommandSpec(
          manager.command,
          entryPoint,
          manager.displayName,
          nodeRuntime,
        );
        return typeof spec === 'string'
          ? { available: false, reason: spec }
          : { available: true, spec };
      },
    }),
  );
}

/**
 * Turns a manifest's test adapters into descriptors the test-adapter host can start (#1351).
 *
 * Like a package manager, an adapter that is not installed stays registered and resolves to
 * unavailable, so the Tests panel can say why and offer the install.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Resolves the installed version of a plugin.
 * @returns Returns the descriptors.
 */
export function toTestAdapterDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly TestAdapterDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.testAdapters ?? []).map(
    (adapter: ManifestTestAdapter): TestAdapterDescriptor => ({
      id: adapter.id,
      displayName: adapter.displayName,
      frameworks: adapter.frameworks,
      priority: adapter.priority,
      markers: adapter.markers,
      capabilities: adapter.capabilities,
      resolve: (): TestAdapterResolution => {
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), adapter.entryPoint)
          : null;
        if (entryPoint === null) {
          return {
            available: false,
            reason: `${adapter.displayName} is not installed — install it in Plugins.`,
          };
        }
        const spec: NodeRuntimeSpec | string = toCommandSpec(
          adapter.command,
          entryPoint,
          adapter.displayName,
          nodeRuntime,
        );
        return typeof spec === 'string'
          ? { available: false, reason: spec }
          : { available: true, spec };
      },
    }),
  );
}

/**
 * Turns a manifest's live servers into descriptors the live-server host can start (#1062).
 *
 * Like a test adapter, a live server that is not installed stays registered and resolves to
 * unavailable, so the explorers can say why and point at the install.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Resolves the installed version of a plugin.
 * @returns Returns the descriptors.
 */
export function toLiveServerDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly LiveServerDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.liveServers ?? []).map(
    (server: ManifestLiveServer): LiveServerDescriptor => ({
      id: server.id,
      displayName: server.displayName,
      priority: server.priority,
      resolve: (): LiveServerResolution => {
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), server.entryPoint)
          : null;
        if (entryPoint === null) {
          return {
            available: false,
            reason: `${server.displayName} is not installed — install it in Plugins.`,
          };
        }
        const spec: NodeRuntimeSpec | string = toCommandSpec(
          server.command,
          entryPoint,
          server.displayName,
          nodeRuntime,
        );
        return typeof spec === 'string'
          ? { available: false, reason: spec }
          : { available: true, spec };
      },
    }),
  );
}

/**
 * Reads and validates the grammars a manifest contributes from its installed payload (#765).
 *
 * Only an installed plugin's grammars are read: one on offer but not installed colours nothing. A
 * grammar file that is missing, too large, not JSON or not a sound grammar is refused, every reason
 * logged, and the others the plugin contributes still load — a broken grammar costs its language,
 * which stays on the grammar it had, and nothing else.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Resolves the installed version of a plugin.
 * @returns Returns the grammars that validated.
 */
export function toGrammars(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly ContributedGrammar[] {
  const grammars: readonly ManifestGrammar[] = manifest.contributes.grammars ?? [];
  if (grammars.length === 0) {
    return [];
  }
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  const loaded: ContributedGrammar[] = [];
  for (const grammar of grammars) {
    // A sideloaded plugin's grammar beside its manifest is installed by being there, whatever its
    // provision says.
    const root: string | null =
      localRoot !== undefined && existsSync(path.join(localRoot, grammar.grammar))
        ? localRoot
        : ops.isInstalled(provisioner())
          ? ops.root(provisioner())
          : null;
    if (root === null) {
      continue;
    }
    const result: GrammarResult = readGrammarFile(root, grammar.grammar);
    if (result.grammar === null) {
      for (const error of result.errors) {
        logger.warn(
          'PluginLoader',
          `Refused the ${grammar.language} grammar of '${manifest.id}' (${grammar.grammar}): ${error.path} ${error.message}`,
        );
      }
      continue;
    }
    loaded.push({
      pluginId: manifest.id,
      sideloaded: localRoot !== undefined,
      language: grammar.language,
      extensions: grammar.extensions,
      ...(grammar.displayName === undefined ? {} : { displayName: grammar.displayName }),
      grammar: result.grammar,
    });
  }
  return loaded;
}

/**
 * Holds the grammars already read and checked, by file and its modification, so a plugin change does
 * not validate every grammar again (#765).
 */
const checkedGrammars: Map<string, GrammarResult> = new Map<string, GrammarResult>();

/**
 * Builds a refusal with one reason.
 * @param message The reason.
 * @returns Returns the refusal.
 */
function refused(message: string): GrammarResult {
  return { grammar: null, errors: [{ path: 'grammar', message }] };
}

/**
 * Reads a grammar file from a payload and validates it.
 *
 * The file is followed to where it really is and must still be inside the payload, and must be an
 * ordinary file: a link to `/dev/zero`, a pipe or a directory would otherwise stall the main process
 * reading it, or read something that is not the plugin's.
 * @param root The payload's directory.
 * @param relative The file's path within it.
 * @returns Returns the grammar, or why it was refused.
 */
function readGrammarFile(root: string, relative: string): GrammarResult {
  let file: string;
  try {
    const realRoot: string = realpathSync(root);
    file = realpathSync(path.join(root, relative));
    const inside: string = path.relative(realRoot, file);
    // Compared by segment: a file named `..grammar.json` is inside, `../x` is not.
    if (inside.length === 0 || inside.split(path.sep)[0] === '..' || path.isAbsolute(inside)) {
      return refused("leads outside the plugin's payload");
    }
  } catch {
    return refused('is not there');
  }
  // Opened once and checked through what was opened, so the file cannot be swapped for a link, a pipe
  // or a device between the check and the read: no following a link at the last step, no waiting on
  // a pipe to open, and never more read than a grammar may hold.
  let descriptor: number;
  try {
    descriptor = openSync(
      file,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
  } catch {
    return refused('is not there, or is a link');
  }
  try {
    const stats: Stats = fstatSync(descriptor);
    if (!stats.isFile()) {
      return refused('is not an ordinary file');
    }
    if (stats.size > GRAMMAR_MAX_BYTES) {
      return refused(`is larger than ${GRAMMAR_MAX_BYTES} bytes`);
    }
    const key: string = `${file}\u0000${stats.mtimeMs}\u0000${stats.size}`;
    const known: GrammarResult | undefined = checkedGrammars.get(key);
    if (known !== undefined) {
      return known;
    }
    const buffer: Buffer = Buffer.alloc(GRAMMAR_MAX_BYTES + 1);
    let length: number = 0;
    for (;;) {
      const read: number = readSync(descriptor, buffer, length, buffer.length - length, null);
      if (read === 0) {
        break;
      }
      length += read;
      if (length > GRAMMAR_MAX_BYTES) {
        return refused(`is larger than ${GRAMMAR_MAX_BYTES} bytes`);
      }
    }
    const result: GrammarResult = checkGrammarText(buffer.toString('utf8', 0, length), file);
    checkedGrammars.set(key, result);
    return result;
  } catch (error: unknown) {
    logger.warn('PluginLoader', `Could not read ${file}`, error);
    return refused('is not readable');
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Parses a grammar file's text and validates it.
 * @param text The text.
 * @param file The file, for the log.
 * @returns Returns the grammar, or why it was refused.
 */
function checkGrammarText(text: string, file: string): GrammarResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: unknown) {
    logger.warn('PluginLoader', `Could not parse ${file}`, error);
    return refused('is not readable JSON');
  }
  try {
    return parseMonarchGrammar(parsed);
  } catch (error: unknown) {
    return refused(
      `could not be checked: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Ranks the grammars installed plugins contribute (#765), highest first, so which one colours a
 * language never depends on the order plugins happened to be found in.
 *
 * A sideloaded plugin ranks above one from the curated index — what the user placed themselves beats
 * what Studio fetched for them, the rule {@link mergeManifests} in `contributed.ts` already keeps — and
 * between two from the same place, the plugin whose id sorts first ranks higher. Every grammar is kept:
 * the renderer takes the highest-ranked one each language may have, once it knows which languages
 * the editor has, since a sideloaded grammar may not replace one of those.
 * @param grammars The grammars that validated, from every installed plugin.
 * @returns Returns them ranked.
 */
export function rankGrammars(
  grammars: readonly ContributedGrammar[],
): readonly ContributedGrammar[] {
  return [...grammars].sort(
    (a: ContributedGrammar, b: ContributedGrammar): number =>
      Number(!a.sideloaded) - Number(!b.sideloaded) ||
      (a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1 : 0),
  );
}

/**
 * Turns a manifest's code hosts into descriptors the hosting host can start (#819).
 *
 * Like a version-control system, a plugin that is not installed stays registered and resolves to
 * unavailable, so a surface can say why and offer the install.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Resolves the installed version of a plugin.
 * @returns Returns the descriptors.
 */
export function toHostingDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly HostingDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.hosting ?? []).map((host: ManifestHosting): HostingDescriptor => ({
    id: host.id,
    displayName: host.displayName,
    priority: host.priority,
    hosts: host.hosts,
    capabilities: host.capabilities,
    authModes: host.authModes,
    commandLineTools: host.commandLineTools,
    customHosts: host.customHosts === true,
    resolve: (): HostingResolution => {
      const entryPoint: string | null = ops.isInstalled(provisioner())
        ? ops.target(provisioner(), host.entryPoint)
        : null;
      if (entryPoint === null) {
        return {
          available: false,
          reason: `${host.displayName} is not installed — install it in Plugins.`,
        };
      }
      const spec: NodeRuntimeSpec | string = toCommandSpec(
        host.command,
        entryPoint,
        host.displayName,
        nodeRuntime,
      );
      return typeof spec === 'string'
        ? { available: false, reason: spec }
        : { available: true, spec };
    },
  }));
}

/**
 * Turns a manifest's container engines into descriptors the engine catalogue can offer.
 *
 * Unlike a decoder, an engine is dropped entirely when its payload is not installed rather than being
 * registered as unavailable. A decoder descriptor can say *why* it cannot run and have the panel offer
 * the install; an engine has no such channel — the surface reports an engine as unavailable when its
 * **socket** is absent, which is a different fact — so an uninstalled engine that stayed in the
 * catalogue would be selectable, and would report "not running" about something that is not there.
 * Offering the install is the empty state's job (#595), not the catalogue's.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through, so the answer cannot
 * disagree with where the payload actually landed.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @returns Returns the descriptors for the engines whose payload is installed.
 */
export function toContainerEngineDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly ContainerEngineDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  const descriptors: ContainerEngineDescriptor[] = [];
  for (const engine of manifest.contributes.containerEngines ?? []) {
    const entryPoint: string | null = ops.isInstalled(provisioner())
      ? ops.target(provisioner(), engine.entryPoint)
      : null;
    if (entryPoint === null) {
      continue;
    }
    // An engine with no command was built for a Studio that spoke the Engine API itself; it is listed,
    // so the user sees it and is offered the update, but it has nothing to run (#973).
    const spec: NodeRuntimeSpec | string | null =
      engine.command === undefined
        ? null
        : toCommandSpec(engine.command, entryPoint, engine.displayName, nodeRuntime);
    descriptors.push({
      id: engine.id,
      displayName: engine.displayName,
      priority: engine.priority,
      cli: engine.cli ?? null,
      spawn: spec === null || typeof spec === 'string' ? null : spec,
      discovery: {
        hostVariable: engine.discovery.hostVariable,
        dockerContext: engine.discovery.dockerContext === true,
        defaults: (platform: NodeJS.Platform): readonly string[] =>
          engine.discovery.sockets[platform] ?? [],
      },
      startCommand: (platform: NodeJS.Platform): string | null =>
        engine.startCommands?.[platform] ?? null,
    });
  }
  return descriptors;
}

/**
 * Converts a manifest's database-engine contributions into the descriptors the Database Explorer's
 * host starts plugins from (#1095).
 *
 * Every contribution becomes a descriptor, installed or not; each resolves how to start it only when
 * asked, so the answer is about what is on disk then.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the payload is located through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's own directory, when the plugin is sideloaded.
 * @param installedVersion Gets the version installed on disk for a plugin, when there is one.
 * @returns Returns the descriptors.
 */
export function toDatabaseEngineDescriptors(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly DatabaseEngineDescriptor[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.databaseEngines ?? []).map(
    (engine: ManifestDatabaseEngine): DatabaseEngineDescriptor => ({
      id: engine.id,
      displayName: engine.displayName,
      priority: engine.priority,
      resolve: (): DatabaseEngineResolution => {
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), engine.entryPoint)
          : null;
        if (entryPoint === null) {
          return {
            available: false,
            reason: `${engine.displayName} is not installed — install it in Plugins.`,
          };
        }
        const spec: NodeRuntimeSpec | string = toCommandSpec(
          engine.command,
          entryPoint,
          engine.displayName,
          nodeRuntime,
        );
        return typeof spec === 'string'
          ? { available: false, reason: spec }
          : { available: true, spec };
      },
    }),
  );
}

/**
 * Describes an agent harness a plugin contributes, as the registry needs it.
 *
 * Deliberately not a `HarnessDefinition`: that carries the connection's models and label, which belong
 * to the connection rather than to the plugin. This is what the *manifest* knows — which connections
 * the harness claims, and how to start it — and the registry joins the two.
 */
export interface ContributedHarness {
  /**
   * Gets the harness identifier.
   */
  readonly id: string;

  /**
   * Gets the display name.
   */
  readonly displayName: string;

  /**
   * Gets the priority among harnesses claiming the same connection, higher first.
   */
  readonly priority: number;

  /**
   * Gets the connection auth kinds this harness serves.
   */
  readonly connectionAuths: readonly string[];

  /**
   * Gets how the harness maintains a conversation, as its manifest declares.
   *
   * ⛔ Static rather than read from the handshake: Studio decides whether to open a live session before
   * it has started anything, so an answer that needs a running process arrives after the question.
   */
  readonly sessionModel: 'live-harness' | 'stateless';

  /**
   * Gets whether the harness can expose its session to another machine, as its manifest declares.
   */
  readonly remoteControl: boolean;

  /**
   * Gets how to start the harness, or null when its payload is not installed.
   *
   * ⛔ **`env` is load-bearing, not decoration.** A `node` harness runs through the Electron binary,
   * which is only a Node interpreter when `ELECTRON_RUN_AS_NODE` is set. Without it the same command
   * launches Studio itself, the single-instance lock forwards the entry point to the running window,
   * and the harness "starts" by opening its own source in an editor tab (#697). Every consumer must
   * carry this through to the spawn.
   * @returns Returns the spawn specification, or null.
   */
  spawnSpec(): {
    command: string;
    args: readonly string[];
    env?: Readonly<Record<string, string>>;
  } | null;
}

/**
 * Turns a manifest's agent harnesses into what the provider registry needs to run them.
 *
 * A harness whose payload is not installed reports no spawn specification rather than being dropped, so
 * the Plugin Manager can still list it and the registry can say plainly that it is not installed —
 * unlike a container engine, which is dropped entirely because a selectable engine that is not there
 * would offer a connection that cannot be made. A harness is chosen by the connection, not by the user
 * picking from a list, so there is nothing to mis-offer.
 * @param manifest The validated manifest.
 * @param provisioner Gets the provisioner the plugin's install went through.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param installedVersion Looks up the version actually installed.
 * @returns Returns the contributed harnesses.
 */
export function toAgentHarnesses(
  manifest: PluginManifest,
  provisioner: () => LspProvisioner,
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
  localRoot?: string,
  installedVersion?: InstalledVersion,
): readonly ContributedHarness[] {
  const ops: PayloadOps = payloadOps(manifest, localRoot, installedVersion);
  return (manifest.contributes.agentHarnesses ?? []).map(
    (harness: ManifestAgentHarness): ContributedHarness => ({
      id: harness.id,
      displayName: harness.displayName,
      priority: harness.priority,
      connectionAuths: harness.connectionAuths,
      sessionModel: harness.sessionModel ?? 'stateless',
      remoteControl: harness.remoteControl ?? false,
      spawnSpec: (): {
        command: string;
        args: readonly string[];
        env?: Readonly<Record<string, string>>;
      } | null => {
        const entryPoint: string | null = ops.isInstalled(provisioner())
          ? ops.target(provisioner(), harness.entryPoint)
          : null;
        if (entryPoint === null) {
          return null;
        }
        if (harness.command.kind === 'node') {
          const runtime: NodeRuntimeSpec = nodeRuntime(entryPoint);
          return {
            command: runtime.command,
            args: [...runtime.args, ...(harness.command.args ?? [])],
            // The runtime's own environment first, so a manifest cannot accidentally unset what the
            // runtime needs to start at all — the same ordering the decoders use, for the same reason.
            env: { ...runtime.env, ...harness.command.env },
          };
        }
        if (harness.command.kind === 'python') {
          const python: { command: string; args: string[] } | null = pythonRuntime(entryPoint);
          return python === null
            ? null
            : {
                command: python.command,
                args: [...python.args, ...(harness.command.args ?? [])],
                env: { ...harness.command.env },
              };
        }
        return {
          command: entryPoint,
          args: harness.command.args ?? [],
          env: { ...harness.command.env },
        };
      },
    }),
  );
}

/**
 * Resolves a contribution's entry point inside a sideloaded plugin's own directory, when the payload
 * is there.
 *
 * Returns null when there is no local root, when the manifest names no entry point to look for, or
 * when the file is simply not present — in which case the caller falls back to the provisioner, so a
 * sideloaded manifest whose payload is published still installs the published one.
 * @param localRoot The sideloaded plugin's directory, or undefined when it was not sideloaded.
 * @param manifest The validated manifest.
 * @param entryPoint The contribution's own entry point, or undefined to use the provision's.
 * @returns Returns the absolute entry-point path, or null.
 */
function localEntryPoint(
  localRoot: string | undefined,
  manifest: PluginManifest,
  entryPoint?: string,
): string | null {
  if (localRoot === undefined) {
    return null;
  }
  const relative: string | undefined = entryPoint ?? provisionEntryPoint(manifest) ?? undefined;
  if (relative === undefined) {
    return null;
  }
  const candidate: string = path.join(localRoot, relative);
  return existsSync(candidate) ? candidate : null;
}

/**
 * Gets the entry point a manifest's provisioning names, whichever kind it is.
 * @param manifest The validated manifest.
 * @returns Returns the relative entry point, or null when the provision names none.
 */
function provisionEntryPoint(manifest: PluginManifest): string | null {
  if (manifest.provision.kind === 'npm') {
    return manifest.provision.executablePath ?? null;
  }
  const downloads: readonly ManifestDownload[] = Object.values(manifest.provision.downloads);
  return downloads[0]?.executablePath ?? null;
}
