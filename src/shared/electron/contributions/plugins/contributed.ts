import { app } from 'electron';
import { ContributedGrammar } from '@shared/api/plugin-channels';
import { PluginManifest } from '@shared/api/plugin-manifest';
import { logger } from '../../logger';
import { DebugAdapterCatalogueEntry } from '../../debug/debug-adapter-registry';
import { LanguageServerDescriptor } from '../../lsp/language-server-descriptor';
import { LspProvisioner } from '../../lsp/lsp-provisioner';
import { PluginDescriptor } from './plugin-catalogue';
import { PluginIndex } from './plugin-index';
import { PluginStore } from './plugin-store';
import {
  ContributedHarness,
  NodeRuntimeSpec,
  toAgentHarnesses,
  toContainerEngineDescriptors,
  toDatabaseEngineDescriptors,
  toDebugAdapterEntries,
  toDecoderDescriptors,
  toLanguageServerDescriptors,
  resolveInstalledVersion,
  toPluginDescriptor,
  toVersionControlDescriptors,
  toHostingDescriptors,
  toPackageManagerDescriptors,
  toTestAdapterDescriptors,
  toLiveServerDescriptors,
  toGrammars,
  chooseGrammars,
} from './plugin-loader';
import { sideloadedDirectories, sideloadedManifests } from './sideloaded';
import { DecoderDescriptor } from '../../decoders/decoder-descriptor';
import { ContainerEngineDescriptor } from '../containers/container-engine';
import type { DatabaseEngineDescriptor } from '../database/database-engine-descriptor';
import { VersionControlDescriptor } from '../../version-control/version-control-descriptor';
import { HostingDescriptor } from '../../hosting/hosting-descriptor';
import { PackageManagerDescriptor } from '../../package-managers/package-manager-descriptor';
import { TestAdapterDescriptor } from '../../test-adapters/test-adapter-descriptor';
import { LiveServerDescriptor } from '../../live-server/live-server-descriptor';

// Everything Studio did not compile in: the plugins dropped into the sideload directory and the plugins
// the curated index offers. They arrive by different routes and are the same kind of thing once they
// have — a validated manifest — so they are merged into one set here and nowhere else.
//
// Merging in one place is the point. The Plugin Manager, the language-server registry and the debug
// registry all read from this, so a plugin the manager lists is exactly the plugin the registries
// resolve. Deduplicating separately in each of them would let the three disagree about which plugin an
// id means, which is a bug nobody would find until a server spawned from the wrong archive.

/**
 * A place contributed manifests come from, named so a collision between two of them can be reported in
 * terms the user could act on.
 */
export interface ManifestSource {
  /**
   * Gets where these manifests came from, for the log.
   */
  readonly origin: string;

  /**
   * Gets the manifests it offers.
   */
  readonly manifests: readonly PluginManifest[];
}

/**
 * Merges contributed manifests from several sources into one set, keyed by plugin identifier.
 *
 * **The first registration wins, and the collision is logged.** Not namespaced: an id reaches the file
 * system as an install directory and reaches settings as a persisted key, so quietly rewriting one
 * would break the very things it identifies. Not last-wins either — that would let a published index
 * silently displace something the user put on their own machine by hand.
 *
 * Source order is therefore the precedence order, and it runs from most local to least: what the user
 * placed themselves beats what Studio fetched on their behalf.
 * @param sources The sources, in precedence order.
 * @returns Returns the merged manifests, in source and then document order.
 */
export function mergeManifests(sources: readonly ManifestSource[]): readonly PluginManifest[] {
  const merged: Map<string, PluginManifest> = new Map<string, PluginManifest>();
  const origins: Map<string, string> = new Map<string, string>();
  for (const source of sources) {
    for (const manifest of source.manifests) {
      const claimed: string | undefined = origins.get(manifest.id);
      if (claimed !== undefined) {
        logger.warn(
          'ContributedPlugins',
          `Ignoring '${manifest.id}' from ${source.origin}: ${claimed} already contributes that id`,
        );
        continue;
      }
      origins.set(manifest.id, source.origin);
      merged.set(manifest.id, manifest);
    }
  }
  return [...merged.values()];
}

/**
 * Holds the curated index, opened once per launch.
 */
let index: PluginIndex | null = null;

/**
 * Gets the curated index, opening it against the user-data directory on first use.
 * @returns Returns the index.
 */
export function pluginIndex(): PluginIndex {
  index ??= new PluginIndex(app.getPath('userData'));
  return index;
}

/**
 * Caches the merged set, so the sources are read and reconciled once per launch and every reader sees
 * the same answer.
 */
let contributed: readonly PluginManifest[] | null = null;

/**
 * Gets every contributed plugin's manifest: sideloaded first, then indexed.
 * @returns Returns the manifests.
 */
export function contributedManifests(): readonly PluginManifest[] {
  contributed ??= mergeManifests([
    { origin: 'the sideload directory', manifests: sideloadedManifests() },
    { origin: 'the curated index', manifests: pluginIndex().manifests() },
  ]);
  return contributed;
}

/**
 * Gets the contributed plugins as Plugin Manager entries, so they list, install and remove exactly like
 * the first-party ones.
 * @returns Returns the descriptors.
 */
export function contributedPlugins(): readonly PluginDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().map((manifest: PluginManifest): PluginDescriptor =>
    toPluginDescriptor(manifest, local.get(manifest.id), installedVersion),
  );
}

/**
 * Gets the language servers the contributed plugins provide, for the server registry to resolve.
 * @returns Returns the descriptors.
 */
export function contributedLanguageServers(): readonly LanguageServerDescriptor[] {
  // ⚠️ Called through an arrow rather than passed to `flatMap` directly: `flatMap` supplies the index
  // as a second argument, which would arrive as the installed-version lookup.
  return contributedManifests().flatMap((manifest): readonly LanguageServerDescriptor[] =>
    toLanguageServerDescriptors(manifest, installedVersion),
  );
}

/**
 * Gets the debug adapters the contributed plugins provide, for the debug registry to resolve.
 * @returns Returns the catalogue entries.
 */
export function contributedDebugAdapters(): readonly DebugAdapterCatalogueEntry[] {
  return contributedManifests().flatMap((manifest): readonly DebugAdapterCatalogueEntry[] =>
    toDebugAdapterEntries(manifest, payloadProvisioner, installedVersion),
  );
}

/**
 * Gets the decoders the contributed plugins provide, for the decoder registry to resolve.
 *
 * Studio contributes none of its own: every decoder the binary editor uses, including for native
 * machine code, arrives through here.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedDecoders(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly DecoderDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly DecoderDescriptor[] =>
    toDecoderDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the version-control systems the contributed plugins provide, for the version-control host to
 * start (#815). Every one is listed, installed or not; an uninstalled one resolves to unavailable.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedVersionControl(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly VersionControlDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly VersionControlDescriptor[] =>
    toVersionControlDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the code hosts the contributed plugins provide, for the hosting host to start (#819). Every one is
 * listed, installed or not; an uninstalled one resolves to unavailable.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedHosting(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly HostingDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly HostingDescriptor[] =>
    toHostingDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the package managers the contributed plugins provide, for the package-manager host to start
 * (#908). Every one is listed, installed or not; an uninstalled one resolves to unavailable.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedPackageManagers(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly PackageManagerDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly PackageManagerDescriptor[] =>
    toPackageManagerDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the test adapters the contributed plugins provide, for the test-adapter host to start (#1351).
 * Every one is listed, installed or not; an uninstalled one resolves to unavailable.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedTestAdapters(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly TestAdapterDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly TestAdapterDescriptor[] =>
    toTestAdapterDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the live servers the contributed plugins provide, for the live-server host to start (#1062).
 * Every one is listed, installed or not; an uninstalled one resolves to unavailable.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedLiveServers(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly LiveServerDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly LiveServerDescriptor[] =>
    toLiveServerDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the syntax grammars installed contributed plugins provide (#765), read from their payloads and
 * validated, one per language.
 *
 * Read afresh on every call rather than cached, so an install or a removal changes what the renderer
 * is given next without a restart.
 * @returns Returns the grammars.
 */
export function contributedGrammars(): readonly ContributedGrammar[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return chooseGrammars(
    contributedManifests().flatMap((manifest): readonly ContributedGrammar[] =>
      toGrammars(manifest, payloadProvisioner, local.get(manifest.id), installedVersion),
    ),
    (pluginId: string): boolean => local.has(pluginId),
  );
}

/**
 * Gets the container engines the contributed plugins provide, for the engine catalogue to offer.
 *
 * Only engines whose payload is installed appear: an engine that is not installed is not something the
 * user can choose, and offering it would be offering a connection that cannot be made.
 * @returns Returns the descriptors.
 */
export function contributedContainerEngines(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly ContainerEngineDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly ContainerEngineDescriptor[] =>
    toContainerEngineDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the database engines the contributed plugins provide, for the Database Explorer's host (#1095).
 * Every contributed engine is listed; each says when asked whether it is installed.
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the descriptors.
 */
export function contributedDatabaseEngines(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly DatabaseEngineDescriptor[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly DatabaseEngineDescriptor[] =>
    toDatabaseEngineDescriptors(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Gets the agent harnesses the contributed plugins provide, for the provider registry to run.
 *
 * Studio contributes none of its own: the two in-core harnesses are still compiled in, and this is the
 * seam by which they stop being (#653).
 * @param nodeRuntime Gets how to run a JavaScript entry point under the runtime Studio ships.
 * @returns Returns the contributed harnesses.
 */
export function contributedAgentHarnesses(
  nodeRuntime: (entryPoint: string) => NodeRuntimeSpec,
): readonly ContributedHarness[] {
  const local: ReadonlyMap<string, string> = sideloadedDirectories();
  return contributedManifests().flatMap((manifest): readonly ContributedHarness[] =>
    toAgentHarnesses(
      manifest,
      payloadProvisioner,
      nodeRuntime,
      local.get(manifest.id),
      installedVersion,
    ),
  );
}

/**
 * Holds a provisioner used only to answer where a contributed plugin's payload was installed. The same
 * one the plugin's install went through, so the answer cannot disagree with where the payload actually
 * landed.
 */
let payloads: LspProvisioner | null = null;

/**
 * Gets the provisioner contributed plugins were installed through, constructed on first use.
 * @returns Returns the provisioner.
 */
function payloadProvisioner(): LspProvisioner {
  payloads ??= new LspProvisioner();
  return payloads;
}

/**
 * Holds the record of what Studio installed, opened once per launch.
 */
let store: PluginStore | null = null;

/**
 * Gets the install store, opened against the user-data directory on first use.
 *
 * **One instance, shared.** The Plugin Manager writes to it on every install and uninstall, and the
 * resolution path reads from it to decide which version to run — a second instance over the same file
 * would let the two disagree about what is installed, which is precisely the split-brain #463 removed.
 * @returns Returns the store.
 */
export function pluginStore(): PluginStore {
  store ??= new PluginStore(app.getPath('userData'));
  return store;
}

/**
 * Gets the version of a plugin that is actually installed, or null when none is.
 *
 * **Answered from the disk, with the install record only breaking ties.** The obvious implementation —
 * read the version out of the store — is not enough, and the reason is #456's own second-order effect:
 * a record whose install does not detect is treated as stale and forgotten (#463), so every profile
 * that already hit the bug has an install on disk and *no record of it*. A store-only lookup cannot
 * heal those, and this bug has been reachable since the index went public.
 *
 * The order is what a person would do. Is the version being offered installed? Then that, and nothing
 * else needs deciding — this is the ordinary case and it short-circuits. Otherwise, is the version we
 * recorded installed? Then that. Otherwise there is exactly one install and no record naming it, so it
 * is the one that was meant.
 *
 * ⚠️ Several installs with nothing to say which is meant is the one case that declines to answer.
 * Pruning after an update makes it nearly unreachable, and guessing between two copies risks spawning
 * an old binary against a new workspace — reporting nothing installed is the recoverable failure.
 * @param id The plugin identifier.
 * @param offered The version the catalogue offers.
 * @returns Returns the installed version, or null.
 */
function installedVersion(id: string, offered: string): string | null {
  const versions: readonly string[] = payloadProvisioner().installedVersions(id);
  if (versions.length === 0) {
    return null;
  }
  const recorded: string | null = pluginStore().get(id)?.version ?? null;
  const resolved: string | null = resolveInstalledVersion(versions, offered, recorded);
  if (resolved === null) {
    logger.warn(
      'ContributedPlugins',
      `${id} has ${versions.length} installs (${versions.join(', ')}) and no record naming one; ` +
        'resolving none of them',
    );
  } else if (resolved !== offered && resolved !== recorded) {
    logger.info(
      'ContributedPlugins',
      `${id} ${resolved} is installed with no record of it; resolving against it`,
    );
  }
  return resolved;
}
