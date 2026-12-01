import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { ManifestCommand, PLUGIN_API_VERSION, PluginManifest } from '@shared/api/plugin-manifest';
import { ContributedGrammar, PluginContribution, PluginOrigin } from '@shared/api/plugin-channels';
import { ArchiveProvision } from '../../provisioning/archive-provision';
import { LockfileProvision } from '../../provisioning/lockfile-provision';
import { LspProvisioner } from '../../lsp/lsp-provisioner';
import { DecoderDescriptor, DecoderResolution } from '../../decoders/decoder-descriptor';
import { LanguageServerDescriptor, LspResolution } from '../../lsp/language-server-descriptor';
import {
  DebugAdapterCatalogueEntry,
  DebugAdapterResolution,
} from '../../debug/debug-adapter-registry';
import { setPythonRuntimeForTesting } from '../../provisioning/python-runtime';
import {
  discoverPlugins,
  LoadedPlugin,
  MANIFEST_FILE,
  NodeRuntimeSpec,
  payloadOps,
  PayloadOps,
  resolveInstalledVersion,
  toAgentHarnesses,
  ContributedHarness,
  toContainerEngineDescriptors,
  toContributions,
  toDatabaseEngineDescriptors,
  toDebugAdapterEntries,
  toDecoderDescriptors,
  toOrigin,
  toLanguageServerDescriptors,
  toPluginDescriptor,
  toProvision,
  toVersionControlDescriptors,
  toHostingDescriptors,
  toPackageManagerDescriptors,
  toTestAdapterDescriptors,
  toLiveServerDescriptors,
  toGrammars,
  rankGrammars,
  validManifests,
} from './plugin-loader';
import {
  VersionControlDescriptor,
  VersionControlResolution,
} from '../../version-control/version-control-descriptor';
import { HostingDescriptor } from '../../hosting/hosting-descriptor';
import { PackageManagerDescriptor } from '../../package-managers/package-manager-descriptor';
import { TestAdapterDescriptor } from '../../test-adapters/test-adapter-descriptor';
import { LiveServerDescriptor } from '../../live-server/live-server-descriptor';
import { ContainerEngineDescriptor } from '../containers/container-engine';
import { DatabaseEngineDescriptor } from '../database/database-engine-descriptor';
import { HandPlacedPluginError, PluginDescriptor } from './plugin-catalogue';

/**
 * Builds a well-formed manifest for a sideloaded plugin.
 * @param overrides Fields to replace.
 * @returns Returns the manifest as it would be written to disk.
 */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'zls',
    name: 'Zig Language Server',
    description: 'Zig language support.',
    version: '0.14.0',
    apiVersion: PLUGIN_API_VERSION,
    provision: {
      kind: 'archive',
      downloads: {
        'darwin-arm64': {
          url: 'https://example.com/zls-aarch64-macos.tar.gz',
          sha256: 'b'.repeat(64),
          archive: 'tar.gz',
          executablePath: 'zls',
        },
        'darwin-x64': {
          url: 'https://example.com/zls-x86_64-macos.tar.gz',
          sha256: 'c'.repeat(64),
          archive: 'tar.gz',
          executablePath: 'zls',
        },
      },
    },
    contributes: {
      languageServers: [
        {
          id: 'zls',
          displayName: 'Zig Language Server',
          languages: ['zig'],
          priority: 100,
          command: { kind: 'executable', args: ['--enable-debug-log'] },
        },
      ],
    },
    ...overrides,
  };
}

/**
 * Builds a provisioner that reports one fixed install path, so resolution can be exercised without a
 * real install. Answers for both provisioning kinds, because which one a manifest uses is exactly what
 * the code under test is deciding.
 * @param installedPath The path to report, or null for not installed.
 * @returns Returns the stub.
 */
function stubProvisioner(installedPath: string | null): LspProvisioner {
  return {
    isArchiveInstalled: (): boolean => installedPath !== null,
    archiveTarget: (): string | null => installedPath,
    treeDirectory: (): string | null => installedPath,
    isTreeInstalled: (): boolean => installedPath !== null,
    // Mirrors `LockfileProvisioner.targetOf` exactly, including returning null when neither the
    // provision nor the contribution names an entry point. A stub looser than the thing it stands in
    // for passes tests the application fails — which is how the "Not supported here" regression got
    // out in the first place.
    treeTarget: (provision: LockfileProvision, entryPoint?: string): string | null => {
      const relative: string | undefined = entryPoint ?? provision.executablePath;
      return installedPath === null || relative === undefined
        ? null
        : path.join(installedPath, relative);
    },
  } as unknown as LspProvisioner;
}

/**
 * A two-package lockfile, as a compiled-in document would arrive.
 */
const LOCKFILE: unknown = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'demo' },
    'node_modules/a': {
      resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz',
      integrity: `sha512-${'a'.repeat(86)}==`,
    },
    'node_modules/b': {
      resolved: 'https://registry.npmjs.org/b/-/b-1.0.0.tgz',
      integrity: `sha512-${'b'.repeat(86)}==`,
    },
  },
};

/**
 * Builds an npm-provisioned manifest.
 * @returns Returns the manifest as it would be written to disk.
 */
function npmManifest(): Record<string, unknown> {
  return manifest({
    id: 'dockerfile',
    provision: {
      kind: 'npm',
      lockfileUrl: 'https://example.com/dockerfile.lock.json',
      sha256: 'd'.repeat(64),
      executablePath: 'node_modules/a/bin/run',
    },
  });
}

describe('plugin loader', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'studio-plugins-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * Writes a plugin directory containing the given manifest content.
   * @param name The directory name.
   * @param content The manifest content, written verbatim when a string.
   */
  function writePlugin(name: string, content: Record<string, unknown> | string): void {
    const directory: string = path.join(root, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, MANIFEST_FILE),
      typeof content === 'string' ? content : JSON.stringify(content),
      'utf8',
    );
  }

  describe('discoverPlugins', () => {
    it('findsAValidPlugin', () => {
      writePlugin('zls', manifest());
      const found: readonly LoadedPlugin[] = discoverPlugins(root);

      expect(found).toHaveLength(1);
      expect(found[0]?.manifest?.id).toBe('zls');
      expect(found[0]?.errors).toEqual([]);
    });

    it('findsNothingInADirectoryThatDoesNotExist', () => {
      expect(discoverPlugins(path.join(root, 'absent'))).toEqual([]);
    });

    it('ignoresADirectoryWithNoManifest', () => {
      mkdirSync(path.join(root, 'not-a-plugin'), { recursive: true });

      expect(discoverPlugins(root)).toEqual([]);
    });

    it('ignoresLooseFiles', () => {
      writeFileSync(path.join(root, 'README.md'), 'not a plugin', 'utf8');

      expect(discoverPlugins(root)).toEqual([]);
    });

    it('refusesAManifestThatIsNotReadableJson', () => {
      writePlugin('broken', '{ not json');
      const found: readonly LoadedPlugin[] = discoverPlugins(root);

      expect(found[0]?.manifest).toBeNull();
      expect(found[0]?.errors[0]?.message).toContain('readable JSON');
    });

    it('refusesAManifestThatDoesNotValidate', () => {
      writePlugin('bad', manifest({ id: '../escape' }));
      const found: readonly LoadedPlugin[] = discoverPlugins(root);

      expect(found[0]?.manifest).toBeNull();
      expect(found[0]?.errors.length).toBeGreaterThan(0);
    });

    it('oneBadPluginDoesNotCostTheUserTheGoodOnes', () => {
      // A broken plugin should cost its owner that plugin and nothing else.
      writePlugin('good', manifest());
      writePlugin('broken', '{ not json');
      writePlugin('invalid', manifest({ id: 'x', contributes: {} }));

      expect(
        validManifests(discoverPlugins(root)).map((m: PluginManifest): string => m.id),
      ).toEqual(['zls']);
    });
  });

  describe('toProvision', () => {
    it('carriesEveryPlatformThroughUnchanged', () => {
      writePlugin('zls', manifest());
      const provision: ArchiveProvision | null = toProvision(
        validManifests(discoverPlugins(root))[0],
      );

      expect(provision).not.toBeNull();
      expect(provision?.id).toBe('zls');
      expect(provision?.version).toBe('0.14.0');
      expect(Object.keys(provision?.downloads ?? {}).sort()).toEqual([
        'darwin-arm64',
        'darwin-x64',
      ]);
      expect(provision?.downloads['darwin-arm64']?.executablePath).toBe('zls');
    });

    it('hasNoArchiveRecipeForAnNpmProvision', () => {
      // An npm provision names a dependency tree, which the reifier installs (#450); there is no
      // archive to hand the archive provisioner. Until then the plugin degrades to unsupported and not
      // installed, which is the same shape as a platform the plugin does not publish.
      writePlugin(
        'dockerfile',
        manifest({
          id: 'dockerfile',
          provision: {
            kind: 'npm',
            lockfileUrl: 'https://example.com/dockerfile.lock.json',
            sha256: 'd'.repeat(64),
            executablePath: 'node_modules/dockerfile-language-server-nodejs/bin/docker-langserver',
          },
        }),
      );

      expect(toProvision(validManifests(discoverPlugins(root))[0])).toBeNull();
    });
  });

  describe('toOrigin', () => {
    it('describesAnArchiveAsOnePackageFromItsHosts', () => {
      writePlugin('zls', manifest());
      const origin: PluginOrigin | undefined = toOrigin(validManifests(discoverPlugins(root))[0]);

      expect(origin).toEqual({ hosts: ['example.com'], packageCount: 1 });
    });

    it('describesAnNpmTreeByItsWholeSize', () => {
      // The entry names one publisher; the tree is written by everyone in it. The count is the honest
      // answer to what is actually being accepted.
      writePlugin('dockerfile', npmManifest());
      const origin: PluginOrigin | undefined = toOrigin(
        validManifests(discoverPlugins(root))[0],
        (): unknown => LOCKFILE,
      );

      expect(origin).toEqual({ hosts: ['registry.npmjs.org'], packageCount: 2 });
    });

    it('describesNothingWhenTheLockfileIsNotCompiledIn', () => {
      // Answered while listing plugins, so it must never trigger a download. No bundled lockfile means
      // no count rather than a wrong one.
      writePlugin('dockerfile', npmManifest());

      expect(toOrigin(validManifests(discoverPlugins(root))[0])).toBeUndefined();
    });
  });

  describe('per-contribution entry points', () => {
    it('resolveEachServerToItsOwnBinaryFromOneTree', () => {
      // The whole point of #454: one installed payload, several servers, each starting its own
      // program. Sharing the provision's entry point would start the same binary three times.
      writePlugin(
        'web',
        manifest({
          id: 'web',
          provision: {
            kind: 'npm',
            lockfileUrl: 'https://example.com/web.lock.json',
            sha256: 'e'.repeat(64),
          },
          contributes: {
            languageServers: [
              {
                id: 'html',
                displayName: 'HTML',
                languages: ['html'],
                priority: 100,
                entryPoint: 'node_modules/web/bin/html',
                command: { kind: 'node' },
              },
              {
                id: 'css',
                displayName: 'CSS',
                languages: ['css'],
                priority: 100,
                entryPoint: 'node_modules/web/bin/css',
                command: { kind: 'node' },
              },
            ],
          },
        }),
      );
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );
      const resolveContext: Parameters<LanguageServerDescriptor['resolve']>[0] = {
        rootPath: '/w',
        trusted: true,
        settings: { get: (): never => ({ serverPaths: {} }) as never } as never,
        provisioner: stubProvisioner('/tree'),
        nodePackageServer: (entry: string) => ({
          command: '/electron',
          args: [entry, '--stdio'],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        }),
        installedPath: (): string | null => '/tree',
      };
      const resolved: readonly string[] = descriptors.map((descriptor): string =>
        JSON.stringify(descriptor.resolve(resolveContext)),
      );

      expect(resolved[0]).toContain('node_modules/web/bin/html');
      expect(resolved[1]).toContain('node_modules/web/bin/css');
    });
  });

  describe('a payload naming no single entry point', () => {
    /**
     * Loads a manifest whose servers each name their own entry point and whose provision names none.
     * @returns Returns the manifest.
     */
    function multiServer(): PluginManifest {
      writePlugin(
        'web',
        manifest({
          id: 'web',
          provision: {
            kind: 'npm',
            lockfileUrl: 'https://example.com/web.lock.json',
            sha256: 'e'.repeat(64),
          },
          contributes: {
            languageServers: [
              {
                id: 'html',
                displayName: 'HTML',
                languages: ['html'],
                priority: 100,
                entryPoint: 'node_modules/web/bin/html',
                command: { kind: 'node' },
              },
            ],
          },
        }),
      );
      return validManifests(discoverPlugins(root))[0];
    }

    it('isOfferedRatherThanReportedUnsupported', () => {
      // The regression: `supported` asked whether the payload had an entry point, and a tree that
      // names none at the provision has exactly one correct answer to that — none. The Plugin Manager
      // showed "Not supported here" for a plugin that installs perfectly well.
      const descriptor: ReturnType<typeof toPluginDescriptor> = toPluginDescriptor(multiServer());

      expect(descriptor.supported?.({ provisioner: stubProvisioner('/tree') })).not.toBe(false);
    });

    it('isNotReportedInstalledMerelyBecauseItHasNoEntryPoint', async () => {
      const descriptor: ReturnType<typeof toPluginDescriptor> = toPluginDescriptor(multiServer());

      expect(await descriptor.detect?.({ provisioner: stubProvisioner(null) })).toBe(false);
    });
  });

  describe('toPluginDescriptor', () => {
    /**
     * Loads the sample manifest through discovery, so the descriptor is built from a validated one.
     * @returns Returns the manifest.
     */
    function loaded(overrides: Record<string, unknown> = {}): PluginManifest {
      writePlugin('zls', manifest(overrides));
      return validManifests(discoverPlugins(root))[0];
    }

    it('describesThePluginTheManagerLists', () => {
      const descriptor: ReturnType<typeof toPluginDescriptor> = toPluginDescriptor(loaded());

      expect(descriptor.id).toBe('zls');
      expect(descriptor.name).toBe('Zig Language Server');
      expect(descriptor.version).toBe('0.14.0');
    });

    it('carriesTheContributionsSoTheSlotJoinSeesThem', () => {
      const contributions: readonly PluginContribution[] =
        toPluginDescriptor(loaded()).contributions;

      expect(contributions).toEqual([
        {
          slot: 'language-server',
          id: 'zls',
          displayName: 'Zig Language Server',
          languages: ['zig'],
          priority: 100,
        },
      ]);
    });

    it('surfacesARequiredRuntimeAsTheRowsNote', () => {
      const descriptor: ReturnType<typeof toPluginDescriptor> = toPluginDescriptor(
        loaded({ requires: [{ runtime: 'java', minimumVersion: '21' }] }),
      );

      expect(descriptor.detail).toContain('java 21+');
    });

    it('saysNothingAboutRuntimesWhenItNeedsNone', () => {
      expect(toPluginDescriptor(loaded()).detail).toBeUndefined();
    });

    it('prefersWhatTheManifestSaysOverWhatCouldBeDerived', () => {
      // The author knows things no rule could derive; a derived sentence is the fallback, not the truth.
      const descriptor: ReturnType<typeof toPluginDescriptor> = toPluginDescriptor(
        loaded({
          detail: 'A large download.',
          requires: [{ runtime: 'java', minimumVersion: '21' }],
        }),
      );

      expect(descriptor.detail).toBe('A large download.');
    });
  });

  describe('toLanguageServerDescriptors', () => {
    /**
     * Builds a resolve context whose installed path is fixed, so resolution can be exercised without a
     * real install.
     * @param installedPath The path to report, or null for not installed.
     * @returns Returns the context.
     */
    function context(
      installedPath: string | null,
      serverPaths: Record<string, string> = {},
    ): Parameters<LanguageServerDescriptor['resolve']>[0] {
      return {
        rootPath: '/w',
        trusted: true,
        settings: { get: (): never => ({ serverPaths }) as never } as never,
        provisioner: stubProvisioner(installedPath),
        nodePackageServer: (entry: string) => ({
          command: '/electron',
          args: [entry, '--stdio'],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        }),
        installedPath: (): string | null => installedPath,
      };
    }

    it('runsTheUsersOwnCopyInPreferenceToTheInstalledOne', async () => {
      writePlugin('zls', manifest());
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );
      const own: string = path.join(root, 'my-zls');
      writeFileSync(own, '');

      const resolution: LspResolution = await descriptors[0].resolve(
        context('/installed/zls', { zls: own }),
      );

      // Someone with their own build keeps using it rather than carrying a second copy — and the
      // override is honoured for a *contributed* server, which is the point: the set of servers is
      // open, so the override cannot be a field per server.
      expect(resolution.spec?.command).toBe(own);
    });

    it('declaresTheSettingsAServerTakes_andHow_asAFirstPartyServerDoes (#1204)', () => {
      const settings: Record<string, unknown>[] = [
        {
          section: 'zls.enable_inlay_hints',
          label: 'Inlay hints',
          description: 'Show hints.',
          default: true,
        },
      ];
      const settingsDelivery: Record<string, unknown> = {
        pull: true,
        push: ['zls'],
        startup: { section: 'zls' },
      };
      writePlugin(
        'zls',
        manifest({
          contributes: {
            languageServers: [
              {
                id: 'zls',
                displayName: 'Zig Language Server',
                languages: ['zig'],
                command: { kind: 'executable' },
                settings,
                settingsDelivery,
              },
            ],
          },
        }),
      );

      const [descriptor] = toLanguageServerDescriptors(validManifests(discoverPlugins(root))[0]);

      expect(descriptor.settings).toEqual(settings);
      expect(descriptor.settingsDelivery).toEqual(settingsDelivery);
    });

    it('saysWhereItLookedWhenTheOverridePathIsWrong', async () => {
      writePlugin('zls', manifest());
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );

      const resolution: LspResolution = await descriptors[0].resolve(
        context('/installed/zls', { zls: '/nowhere/zls' }),
      );

      // Falling back to the installed copy would silently ignore what the user asked for, which is
      // how someone spends an afternoon wondering why their build is not being used.
      expect(resolution.spec).toBeNull();
      expect(resolution.error).toContain('/nowhere/zls');
    });

    it('resolvesAnExecutableCommandToTheProvisionedBinary', async () => {
      writePlugin('zls', manifest());
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );

      const resolution: LspResolution = await descriptors[0].resolve(context('/installed/zls'));
      expect(resolution.spec).toEqual({
        command: '/installed/zls',
        args: ['--enable-debug-log'],
        env: undefined,
      });
    });

    it('resolvesANodeCommandThroughTheBundledRuntime', async () => {
      writePlugin(
        'jsonls',
        manifest({
          id: 'jsonls',
          contributes: {
            languageServers: [
              {
                id: 'jsonls',
                displayName: 'JSON',
                languages: ['json'],
                command: { kind: 'node', args: ['--extra'] },
              },
            ],
          },
        }),
      );
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );

      const resolution: LspResolution = await descriptors[0].resolve(
        context('/installed/server.js'),
      );
      expect(resolution.spec?.command).toBe('/electron');
      expect(resolution.spec?.args).toEqual(['/installed/server.js', '--stdio', '--extra']);
      // The runtime is the Electron binary, which is a Node interpreter only while this is set. A
      // manifest that declares no environment of its own must not blank it: without it the spawn
      // launches a second Studio, whose argv the running instance opens as a document — the server
      // never starts and the user gets its launcher script in a tab.
      expect(resolution.spec?.env?.['ELECTRON_RUN_AS_NODE']).toBe('1');
    });

    it('keepsTheRuntimeEnvironmentWhenAManifestDeclaresItsOwn', async () => {
      writePlugin(
        'jsonls',
        manifest({
          id: 'jsonls',
          contributes: {
            languageServers: [
              {
                id: 'jsonls',
                displayName: 'JSON',
                languages: ['json'],
                command: { kind: 'node', env: { NODE_OPTIONS: '--max-old-space-size=4096' } },
              },
            ],
          },
        }),
      );
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );

      const resolution: LspResolution = await descriptors[0].resolve(
        context('/installed/server.js'),
      );

      // A manifest adds to the runtime's environment rather than replacing it, so a plugin cannot
      // unset what the runtime needs to start at all.
      expect(resolution.spec?.env).toEqual({
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--max-old-space-size=4096',
      });
    });

    it('reportsNotInstalledRatherThanSpawningNothing', async () => {
      writePlugin('zls', manifest());
      const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
        validManifests(discoverPlugins(root))[0],
      );

      const resolution: LspResolution = await descriptors[0].resolve(context(null));
      expect(resolution.spec).toBeNull();
      expect(resolution.error).toContain('not installed');
    });
  });

  describe('toDebugAdapterEntries', () => {
    /**
     * Writes a plugin contributing one debug adapter and returns its catalogue entries.
     * @param adapter The adapter contribution.
     * @param installed The path the plugin's archive is installed at, or null.
     * @returns Returns the entries.
     */
    function entriesFor(
      adapter: Record<string, unknown>,
      installed: string | null = '/installed/dbg',
    ): readonly DebugAdapterCatalogueEntry[] {
      writePlugin('dbg', manifest({ id: 'dbg', contributes: { debugAdapters: [adapter] } }));
      return toDebugAdapterEntries(validManifests(discoverPlugins(root))[0], () =>
        stubProvisioner(installed),
      );
    }

    it('registersTheAdapterTheManifestAdvertises', () => {
      // The manifest accepts `contributes.debugAdapters` and the Plugin Manager lists them, so they
      // have to actually reach the registry — otherwise the format promises something that never works.
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor({
        id: 'zdb',
        displayName: 'Zig Debugger',
        languages: ['zig'],
        priority: 100,
        command: { kind: 'executable', args: ['--dap'] },
      });

      expect(entries).toHaveLength(1);
      expect(entries[0]?.id).toBe('zdb');
      expect(entries[0]?.languages).toEqual(['zig']);
    });

    it('locatesTheAdapterInsideThePluginsOwnPayload', async () => {
      // A plugin is one archive however many things it contributes, so the adapter is found where that
      // archive was installed rather than by searching the PATH.
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor({
        id: 'zdb',
        displayName: 'Zig Debugger',
        languages: ['zig'],
        command: { kind: 'executable' },
      });

      await expect(entries[0]?.locate?.()).resolves.toBe('/installed/dbg');
    });

    it('reportsNotLocatedWhenThePluginIsNotInstalled', async () => {
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor(
        {
          id: 'zdb',
          displayName: 'Zig Debugger',
          languages: ['zig'],
          command: { kind: 'executable' },
        },
        null,
      );

      await expect(entries[0]?.locate?.()).resolves.toBeNull();
    });

    it('spawnsAnExecutableAdapterDirectly', () => {
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor({
        id: 'zdb',
        displayName: 'Zig Debugger',
        languages: ['zig'],
        command: { kind: 'executable', args: ['--dap'] },
      });
      const resolution: DebugAdapterResolution = entries[0].buildSpec('/installed/dbg');

      expect(resolution.spec?.command).toBe('/installed/dbg');
      expect(resolution.spec?.args).toEqual(['--dap']);
    });

    it('spawnsANodeAdapterUnderTheBundledRuntime', () => {
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor({
        id: 'jsdbg',
        displayName: 'JS Debugger',
        languages: ['javascript'],
        command: { kind: 'node', args: ['0', '127.0.0.1'] },
        transport: 'tcp-server',
      });
      const resolution: DebugAdapterResolution = entries[0].buildSpec('/installed/server.js');

      expect(resolution.spec?.command).toBe(process.execPath);
      expect(resolution.spec?.args).toEqual(['/installed/server.js', '0', '127.0.0.1']);
      expect(resolution.spec?.env?.['ELECTRON_RUN_AS_NODE']).toBe('1');
      expect(resolution.spec?.transport).toBe('tcp-server');
    });

    it('spawnsAPythonAdapterUnderTheDetectedInterpreter', () => {
      setPythonRuntimeForTesting('/usr/bin/python3');
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor({
        id: 'debugpy',
        displayName: 'Python (debugpy)',
        languages: ['python'],
        command: { kind: 'python' },
      });
      const resolution: DebugAdapterResolution = entries[0].buildSpec('/installed/adapter.py');

      // Run as a script rather than through `-m`: an entry point that expects that arranges its own
      // imports, so nothing has to be said here about packages or import paths.
      expect(resolution.spec?.command).toBe('/usr/bin/python3');
      expect(resolution.spec?.args).toEqual(['/installed/adapter.py']);
      expect(resolution.error).toBeNull();
    });

    it('saysPythonIsMissingRatherThanReportingTheAdapterAbsent', () => {
      setPythonRuntimeForTesting(null);
      const entries: readonly DebugAdapterCatalogueEntry[] = entriesFor({
        id: 'debugpy',
        displayName: 'Python (debugpy)',
        languages: ['python'],
        command: { kind: 'python' },
      });
      const resolution: DebugAdapterResolution = entries[0].buildSpec('/installed/adapter.py');

      // Installed and unrunnable at once: the payload is there, the interpreter it needs is not, and
      // those have different fixes. Reporting it "not installed" would send the user to reinstall
      // something that is already present.
      expect(resolution.spec).toBeNull();
      expect(resolution.error).toContain('Python 3.8+');
    });

    it('contributesNoAdaptersWhenTheManifestDeclaresNone', () => {
      writePlugin('zls', manifest());

      expect(
        toDebugAdapterEntries(validManifests(discoverPlugins(root))[0], () =>
          stubProvisioner(null),
        ),
      ).toEqual([]);
    });
  });
});

describe('a sideloaded plugin carrying its own payload', () => {
  /**
   * Builds a manifest contributing one decoder, provisioned from an archive that does not exist.
   * @returns Returns the manifest.
   */
  function decoderManifest(): PluginManifest {
    return {
      id: 'local.decoder',
      name: 'Local Decoder',
      description: 'A decoder built locally.',
      version: '1.0.0',
      apiVersion: PLUGIN_API_VERSION,
      provision: {
        kind: 'archive',
        downloads: {
          'darwin-arm64': {
            url: 'https://example.invalid/never-published.tar.gz',
            sha256: '0'.repeat(64),
            archive: 'tar.gz',
            executablePath: 'payload/main.js',
          },
        },
      },
      contributes: {
        decoders: [
          {
            id: 'local.decoder',
            displayName: 'Local Decoder',
            formats: ['jvm'],
            priority: 100,
            command: { kind: 'node' },
          },
        ],
      },
      requires: [],
    };
  }

  /**
   * Builds a manifest contributing one Node-run agent harness.
   * @returns Returns the manifest.
   */
  function harnessManifest(): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.harness',
      name: 'Local Harness',
      contributes: {
        agentHarnesses: [
          {
            id: 'local.harness',
            displayName: 'Local Harness',
            priority: 100,
            connectionAuths: ['api-key'],
            command: { kind: 'node' },
          },
        ],
      },
    };
  }

  /**
   * A provisioner that reports nothing downloaded, which is the real situation for a plugin that was
   * never published.
   */
  const nothingDownloaded: LspProvisioner = {
    archiveTarget: (): string | null => null,
    isArchiveInstalled: (): boolean => false,
  } as unknown as LspProvisioner;

  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'sideload-payload-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('payloadOps_reportsInstalledWhenThePayloadIsBesideTheManifest', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const ops: PayloadOps = payloadOps(decoderManifest(), root);
    // Installed by the only definition that matters: the thing to run is on disk.
    expect(ops.isInstalled(nothingDownloaded)).toBe(true);
    expect(ops.target(nothingDownloaded)).toBe(path.join(root, 'payload', 'main.js'));
  });

  it('payloadOps_refusesToRemoveAPayloadPlacedByHand_namingItsFolder', async () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const ops: PayloadOps = payloadOps(decoderManifest(), root);

    // Removing it is the user's business; reporting a removal that did not happen is not.
    await expect(ops.remove(nothingDownloaded)).rejects.toEqual(new HandPlacedPluginError(root));
    expect(ops.isInstalled(nothingDownloaded)).toBe(true);
  });

  it('payloadOps_fallsBackToTheProvisionerWhenNoPayloadIsPresent', () => {
    // An empty sideload directory must not claim the plugin is installed, or the Plugin Manager would
    // report a working plugin that cannot run.
    const ops: PayloadOps = payloadOps(decoderManifest(), root);
    expect(ops.isInstalled(nothingDownloaded)).toBe(false);
  });

  it('payloadOps_neverDownloadsWhenThePayloadIsAlreadyThere', async () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const ops: PayloadOps = payloadOps(decoderManifest(), root);
    // Installing must resolve to what is already on disk rather than fetching the unpublished archive.
    expect(await ops.ensure(nothingDownloaded)).toBe(path.join(root, 'payload', 'main.js'));
  });

  it('toPluginDescriptor_reportsTheSideloadedPluginAsInstalled', async () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptor: ReturnType<typeof toPluginDescriptor> = toPluginDescriptor(
      decoderManifest(),
      root,
    );
    // The Plugin Manager and the decoder registry must agree: one saying "not installed" while the
    // other happily runs it is how a working plugin ends up offering an install that must fail.
    expect(await descriptor.detect?.({ provisioner: nothingDownloaded })).toBe(true);
    expect(descriptor.supported?.({ provisioner: nothingDownloaded })).toBe(true);
  });

  it('toDecoderDescriptors_resolvesTheLocalPayload', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly DecoderDescriptor[] = toDecoderDescriptors(
      decoderManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );
    const resolution: DecoderResolution = descriptors[0].resolve();
    expect(resolution.available).toBe(true);
    if (resolution.available) {
      expect(resolution.spec.args).toEqual([path.join(root, 'payload', 'main.js')]);
      expect(resolution.spec.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    }
  });

  it('toAgentHarnesses_runsTheEntryPointUnderTheRuntimeEnvironment', () => {
    // 🔥🔥 The defect that made every harness unrunnable (#697). A `node` harness is started through
    // the Electron binary, which is a Node interpreter only while `ELECTRON_RUN_AS_NODE` is set.
    // `spawnSpec` built `{ command, args }` and dropped the runtime's environment, so the same command
    // launched Studio instead — the single-instance lock handed the entry point to the running window,
    // and "starting the harness" opened its own source in an editor tab.
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const harnesses: readonly ContributedHarness[] = toAgentHarnesses(
      harnessManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(harnesses[0].spawnSpec()?.env?.['ELECTRON_RUN_AS_NODE']).toBe('1');
  });

  it('toAgentHarnesses_letsTheManifestAddToTheRuntimeEnvironmentButNotUnsetIt', () => {
    // A manifest may need its own variables, but it must not be able to remove what the runtime needs
    // to start at all — so the runtime's environment is applied first, as it is for decoders.
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const manifest: PluginManifest = harnessManifest();
    const harnesses: readonly ContributedHarness[] = toAgentHarnesses(
      {
        ...manifest,
        contributes: {
          agentHarnesses: [
            {
              ...manifest.contributes.agentHarnesses![0],
              command: { kind: 'node', env: { HARNESS_EXTRA: 'yes' } },
            },
          ],
        },
      },
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(harnesses[0].spawnSpec()?.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      HARNESS_EXTRA: 'yes',
    });
  });

  it('toDecoderDescriptors_isUnavailableWithNeitherPayloadNorDownload', () => {
    const descriptors: readonly DecoderDescriptor[] = toDecoderDescriptors(
      decoderManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );
    expect(descriptors[0].resolve().available).toBe(false);
  });

  /**
   * A sideloaded manifest contributing a version-control system (#815).
   * @returns Returns the manifest.
   */
  function versionControlManifest(): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.git',
      contributes: {
        versionControl: [
          {
            id: 'local.git',
            displayName: 'Local Git',
            priority: 100,
            markers: ['.git'],
            metadataDirectories: ['.git'],
            capabilities: ['stash', 'clone'],
            executableModes: ['installed', 'custom'],
            command: { kind: 'node', env: { GIT_EXTRA: 'yes' } },
          },
        ],
      },
    };
  }

  it('toVersionControlDescriptors_carriesTheManifestAndRunsUnderTheRuntimeEnvironment', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly VersionControlDescriptor[] = toVersionControlDescriptors(
      versionControlManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(descriptors[0]).toMatchObject({
      id: 'local.git',
      markers: ['.git'],
      capabilities: ['stash', 'clone'],
      executableModes: ['installed', 'custom'],
    });
    const resolution: VersionControlResolution = descriptors[0].resolve();
    expect(resolution).toEqual({
      available: true,
      spec: {
        command: '/runtime',
        args: [path.join(root, 'payload', 'main.js')],
        env: { ELECTRON_RUN_AS_NODE: '1', GIT_EXTRA: 'yes' },
      },
    });
  });

  it('toVersionControlDescriptors_isUnavailableWithNeitherPayloadNorDownload', () => {
    const descriptors: readonly VersionControlDescriptor[] = toVersionControlDescriptors(
      versionControlManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );
    expect(descriptors[0].resolve()).toEqual({
      available: false,
      reason: 'Local Git is not installed — install it in Plugins.',
    });
  });

  /**
   * A sideloaded manifest contributing a package manager (#908).
   * @returns Returns the manifest.
   */
  function packageManagerManifest(): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.npm',
      contributes: {
        packageManagers: [
          {
            id: 'local.npm',
            displayName: 'Local npm',
            ecosystem: 'npm',
            priority: 100,
            markers: ['package.json'],
            capabilities: ['sources', 'search'],
            command: { kind: 'node', env: { NPM_EXTRA: 'yes' } },
          },
        ],
      },
    };
  }

  it('toPackageManagerDescriptors_carriesTheManifestAndRunsUnderTheRuntimeEnvironment', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly PackageManagerDescriptor[] = toPackageManagerDescriptors(
      packageManagerManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(descriptors[0]).toMatchObject({
      id: 'local.npm',
      ecosystem: 'npm',
      markers: ['package.json'],
      capabilities: ['sources', 'search'],
    });
    expect(descriptors[0].resolve()).toEqual({
      available: true,
      spec: {
        command: '/runtime',
        args: [path.join(root, 'payload', 'main.js')],
        env: { ELECTRON_RUN_AS_NODE: '1', NPM_EXTRA: 'yes' },
      },
    });
  });

  it('toPackageManagerDescriptors_isUnavailableWithNeitherPayloadNorDownload', () => {
    const descriptors: readonly PackageManagerDescriptor[] = toPackageManagerDescriptors(
      packageManagerManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors[0].resolve()).toEqual({
      available: false,
      reason: 'Local npm is not installed — install it in Plugins.',
    });
  });

  /**
   * A sideloaded manifest contributing a test adapter (#1351).
   * @returns Returns the manifest.
   */
  function testAdapterManifest(): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.tests',
      contributes: {
        testAdapters: [
          {
            id: 'local.tests',
            displayName: 'Local Tests',
            frameworks: ['xUnit'],
            priority: 100,
            markers: ['*.csproj'],
            capabilities: ['run', 'debug'],
            command: { kind: 'node', env: { TESTS_EXTRA: 'yes' } },
          },
        ],
      },
    };
  }

  it('toTestAdapterDescriptors_carriesTheManifestAndRunsUnderTheRuntimeEnvironment', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly TestAdapterDescriptor[] = toTestAdapterDescriptors(
      testAdapterManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(descriptors[0]).toMatchObject({
      id: 'local.tests',
      frameworks: ['xUnit'],
      markers: ['*.csproj'],
      capabilities: ['run', 'debug'],
    });
    expect(descriptors[0].resolve()).toEqual({
      available: true,
      spec: {
        command: '/runtime',
        args: [path.join(root, 'payload', 'main.js')],
        env: { ELECTRON_RUN_AS_NODE: '1', TESTS_EXTRA: 'yes' },
      },
    });
  });

  it('toTestAdapterDescriptors_isUnavailableWithNeitherPayloadNorDownload', () => {
    const descriptors: readonly TestAdapterDescriptor[] = toTestAdapterDescriptors(
      testAdapterManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors[0].resolve()).toEqual({
      available: false,
      reason: 'Local Tests is not installed — install it in Plugins.',
    });
  });

  it('toContributions_listsATestAdapterInItsSlot', () => {
    expect(toContributions(testAdapterManifest())).toEqual([
      { slot: 'test-adapter', id: 'local.tests', displayName: 'Local Tests', priority: 100 },
    ]);
  });

  /**
   * A sideloaded manifest contributing a live server (#1062).
   * @returns Returns the manifest.
   */
  function liveServerManifest(): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.live-server',
      contributes: {
        liveServers: [
          {
            id: 'local.live-server',
            displayName: 'Local Live Server',
            priority: 100,
            command: { kind: 'node' },
          },
        ],
      },
    };
  }

  it('toLiveServerDescriptors_runsTheSideloadedPayloadUnderTheRuntime', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly LiveServerDescriptor[] = toLiveServerDescriptors(
      liveServerManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(descriptors[0]).toMatchObject({ id: 'local.live-server', priority: 100 });
    expect(descriptors[0].resolve()).toEqual({
      available: true,
      spec: {
        command: '/runtime',
        args: [path.join(root, 'payload', 'main.js')],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    });
  });

  it('toLiveServerDescriptors_isUnavailableWithNeitherPayloadNorDownload', () => {
    const descriptors: readonly LiveServerDescriptor[] = toLiveServerDescriptors(
      liveServerManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors[0].resolve()).toEqual({
      available: false,
      reason: 'Local Live Server is not installed — install it in Plugins.',
    });
  });

  it('toContributions_listsALiveServerInItsSlot', () => {
    expect(toContributions(liveServerManifest())).toEqual([
      {
        slot: 'live-server',
        id: 'local.live-server',
        displayName: 'Local Live Server',
        priority: 100,
      },
    ]);
  });

  /**
   * A sideloaded manifest contributing a code host (#819).
   * @returns Returns the manifest.
   */
  function hostingManifest(): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.github',
      contributes: {
        hosting: [
          {
            id: 'local.github',
            displayName: 'Local GitHub',
            priority: 100,
            hosts: ['github.com'],
            capabilities: ['issues', 'ciRuns'],
            authModes: ['cli', 'studio'],
            commandLineTools: ['gh'],
            command: { kind: 'node', env: { GITHUB_EXTRA: 'yes' } },
          },
        ],
      },
    };
  }

  it('toHostingDescriptors_carriesTheManifestAndRunsUnderTheRuntimeEnvironment', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly HostingDescriptor[] = toHostingDescriptors(
      hostingManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      }),
      root,
    );

    expect(descriptors[0]).toMatchObject({
      id: 'local.github',
      hosts: ['github.com'],
      capabilities: ['issues', 'ciRuns'],
      authModes: ['cli', 'studio'],
    });
    expect(descriptors[0].resolve()).toEqual({
      available: true,
      spec: {
        command: '/runtime',
        args: [path.join(root, 'payload', 'main.js')],
        env: { ELECTRON_RUN_AS_NODE: '1', GITHUB_EXTRA: 'yes' },
      },
    });
  });

  it('toHostingDescriptors_isUnavailableWithNeitherPayloadNorDownload', () => {
    const descriptors: readonly HostingDescriptor[] = toHostingDescriptors(
      hostingManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );
    expect(descriptors[0].resolve()).toEqual({
      available: false,
      reason: 'Local GitHub is not installed — install it in Plugins.',
    });
  });

  /**
   * A sideloaded manifest contributing a container engine, whose payload is the engine's plugin
   * process (#973).
   * @param withCommand Whether the engine has a command, as one built for this Studio does.
   * @returns Returns the manifest.
   */
  function engineManifest(withCommand: boolean = true): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.engine',
      contributes: {
        containerEngines: [
          {
            id: 'local.engine',
            displayName: 'Local Engine',
            priority: 10,
            discovery: {
              hostVariable: 'LOCAL_HOST',
              dockerContext: true,
              sockets: { darwin: ['/run/local.sock'], linux: ['/run/local.sock'] },
            },
            startCommands: { darwin: 'local machine start' },
            ...(withCommand ? { command: { kind: 'node' as const }, cli: 'localctl' } : {}),
          },
        ],
      },
    };
  }

  it('toContainerEngineDescriptors_describesTheEngineFromItsManifest', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly ContainerEngineDescriptor[] = toContainerEngineDescriptors(
      engineManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors).toHaveLength(1);
    // The plugin process runs under Studio's runtime; the CLI is a name, looked for when needed.
    expect(descriptors[0].spawn).toMatchObject({
      command: '/runtime',
      args: [path.join(root, 'payload', 'main.js')],
    });
    expect(descriptors[0].cli).toBe('localctl');
    expect(descriptors[0].discovery.hostVariable).toBe('LOCAL_HOST');
    expect(descriptors[0].discovery.defaults('darwin')).toEqual(['/run/local.sock']);
    expect(descriptors[0].startCommand('darwin')).toBe('local machine start');
  });

  it('toContainerEngineDescriptors_listsAnEngineBuiltForAnOlderStudio_withNothingToRun', () => {
    // #973: before 1.19.0 the payload was a CLI and Studio spoke the Engine API itself. Such an engine
    // stays listed, so the user is offered its update, but there is no process to run.
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly ContainerEngineDescriptor[] = toContainerEngineDescriptors(
      engineManifest(false),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors).toHaveLength(1);
    expect(descriptors[0].spawn).toBeNull();
    expect(descriptors[0].cli).toBeNull();
  });

  it('toContainerEngineDescriptors_reportsNoSocketsForAPlatformTheEngineOmits', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly ContainerEngineDescriptor[] = toContainerEngineDescriptors(
      engineManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    // No candidates is how "this engine does not run here" is expressed, which discovery turns into
    // no endpoint at all rather than into a path that cannot exist.
    expect(descriptors[0].discovery.defaults('win32')).toEqual([]);
    expect(descriptors[0].startCommand('win32')).toBeNull();
  });

  it('toContainerEngineDescriptors_dropsAnEngineWhosePayloadIsNotInstalled', () => {
    // Unlike a decoder, which registers as unavailable and has the panel offer the install: an engine
    // left in the catalogue would be selectable, and would report "not running" about something that
    // is not there at all.
    const descriptors: readonly ContainerEngineDescriptor[] = toContainerEngineDescriptors(
      engineManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors).toEqual([]);
  });

  /**
   * A sideloaded manifest contributing a database engine, whose payload is the engine's plugin
   * process (#1095).
   * @param command How the engine's process is run.
   * @returns Returns the manifest.
   */
  function databaseManifest(
    command: ManifestCommand = { kind: 'node', args: ['--flag'], env: { EXTRA: '1' } },
  ): PluginManifest {
    return {
      ...decoderManifest(),
      id: 'local.database',
      contributes: {
        databaseEngines: [
          { id: 'local.sqlite', displayName: 'Local SQLite', priority: 20, command },
        ],
      },
    };
  }

  it('toDatabaseEngineDescriptors_describesTheEngine_andResolvesItsProcessFromThePayload', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly DatabaseEngineDescriptor[] = toDatabaseEngineDescriptors(
      databaseManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({
        command: '/runtime',
        args: [entryPoint],
        env: { RUNTIME: '1' },
      }),
      root,
    );

    expect(descriptors).toHaveLength(1);
    expect(descriptors[0].id).toBe('local.sqlite');
    expect(descriptors[0].displayName).toBe('Local SQLite');
    expect(descriptors[0].priority).toBe(20);
    // Runs under Studio's runtime, with the manifest's own arguments after the entry point and its
    // environment over the runtime's.
    expect(descriptors[0].resolve()).toEqual({
      available: true,
      spec: {
        command: '/runtime',
        args: [path.join(root, 'payload', 'main.js'), '--flag'],
        env: { RUNTIME: '1', EXTRA: '1' },
      },
    });
  });

  it('toDatabaseEngineDescriptors_keepsAnEngineWhosePayloadIsNotInstalled_resolvingUnavailable', () => {
    // Unlike a container engine, which is dropped: the descriptor stays and says why it cannot start.
    const descriptors: readonly DatabaseEngineDescriptor[] = toDatabaseEngineDescriptors(
      databaseManifest(),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors).toHaveLength(1);
    expect(descriptors[0].resolve()).toEqual({
      available: false,
      reason: 'Local SQLite is not installed — install it in Plugins.',
    });
  });

  it('toDatabaseEngineDescriptors_resolvesWhenAsked_soAnInstallMadeLaterIsFound', () => {
    // A downloaded plugin, not a sideloaded one: whether it is installed is asked of the provisioner
    // each time the descriptor resolves.
    let installed: boolean = false;
    const provisioner: LspProvisioner = {
      archiveTarget: (): string | null => (installed ? '/installed/main.js' : null),
      isArchiveInstalled: (): boolean => installed,
    } as unknown as LspProvisioner;
    const descriptors: readonly DatabaseEngineDescriptor[] = toDatabaseEngineDescriptors(
      databaseManifest(),
      (): LspProvisioner => provisioner,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
    );
    expect(descriptors[0].resolve().available).toBe(false);

    installed = true;

    expect(descriptors[0].resolve()).toMatchObject({
      available: true,
      spec: { command: '/runtime', args: ['/installed/main.js', '--flag'] },
    });
  });

  it('toDatabaseEngineDescriptors_runsAnExecutableEngineDirectly', () => {
    mkdirSync(path.join(root, 'payload'), { recursive: true });
    writeFileSync(path.join(root, 'payload', 'main.js'), '', 'utf8');
    const descriptors: readonly DatabaseEngineDescriptor[] = toDatabaseEngineDescriptors(
      databaseManifest({ kind: 'executable', args: ['serve'] }),
      (): LspProvisioner => nothingDownloaded,
      (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
      root,
    );

    expect(descriptors[0].resolve()).toEqual({
      available: true,
      spec: { command: path.join(root, 'payload', 'main.js'), args: ['serve'], env: undefined },
    });
  });

  it('toDatabaseEngineDescriptors_describesNothingForAPluginContributingNoEngine', () => {
    expect(
      toDatabaseEngineDescriptors(
        decoderManifest(),
        (): LspProvisioner => nothingDownloaded,
        (entryPoint: string): NodeRuntimeSpec => ({ command: '/runtime', args: [entryPoint] }),
        root,
      ),
    ).toEqual([]);
  });

  it('toPluginDescriptor_listsADatabaseEngineInTheDatabaseEngineSlot', () => {
    expect(toPluginDescriptor(databaseManifest()).contributions).toEqual([
      {
        slot: 'database-engine',
        id: 'local.sqlite',
        displayName: 'Local SQLite',
        priority: 20,
      },
    ]);
  });
});

describe('an install older than the catalogue offers (#456)', () => {
  // Installs are version-scoped, so which version a resolution asks about decides whether it finds
  // anything at all. These stubs therefore record the version rather than ignoring it — a stub that
  // answers the same for every version cannot fail the way the application did.

  /**
   * Builds a provisioner that reports an install for exactly one version, and records every version it
   * was asked about, in call order.
   * @param present The version that is on disk.
   * @param asked Collects the versions the code under test asks about.
   * @returns Returns the stub.
   */
  function versionedProvisioner(present: string, asked: string[]): LspProvisioner {
    const seen: (provision: ArchiveProvision | LockfileProvision) => string = (
      provision: ArchiveProvision | LockfileProvision,
    ): string => {
      asked.push(provision.version);
      return provision.version;
    };
    return {
      isArchiveInstalled: (p: ArchiveProvision): boolean => seen(p) === present,
      archiveTarget: (p: ArchiveProvision): string | null =>
        seen(p) === present ? `/installed/${p.version}/zls` : null,
      removeArchive: (p: ArchiveProvision): Promise<void> => {
        seen(p);
        return Promise.resolve();
      },
      ensureArchive: (p: ArchiveProvision): Promise<string | null> => {
        seen(p);
        return Promise.resolve(`/installed/${p.version}/zls`);
      },
      isTreeInstalled: (p: LockfileProvision): boolean => seen(p) === present,
      treeDirectory: (p: LockfileProvision): string | null => `/installed/${p.version}`,
      treeTarget: (p: LockfileProvision, entryPoint?: string): string | null => {
        const relative: string | undefined = entryPoint ?? p.executablePath;
        return seen(p) === present && relative !== undefined
          ? path.join(`/installed/${p.version}`, relative)
          : null;
      },
      removeTree: (p: LockfileProvision): Promise<void> => {
        seen(p);
        return Promise.resolve();
      },
      pruneOtherVersions: (): Promise<void> => Promise.resolve(),
    } as unknown as LspProvisioner;
  }

  /**
   * Writes the manifest to a directory and loads it back through the real validator, so these tests
   * exercise the shape the application actually resolves.
   * @param directory The directory to write into.
   * @param overrides Fields to replace on the standard manifest.
   * @returns Returns the validated manifest.
   */
  function load(directory: string, overrides: Record<string, unknown> = {}): PluginManifest {
    mkdirSync(path.join(directory, 'zls'), { recursive: true });
    writeFileSync(
      path.join(directory, 'zls', MANIFEST_FILE),
      JSON.stringify(manifest({ version: '2.0.0', ...overrides })),
      'utf8',
    );
    const loaded: readonly PluginManifest[] = validManifests(discoverPlugins(directory));
    return loaded[0];
  }

  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'studio-456-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('payloadOps_reportsInstalledAgainstTheVersionOnDiskNotTheOneOffered', () => {
    const asked: string[] = [];
    const ops: PayloadOps = payloadOps(load(root), undefined, (): string => '1.0.0');

    // The catalogue offers 2.0.0; 1.0.0 is what is on disk. Before the fix this asked about 2.0.0,
    // found nothing, and reported a perfectly runnable plugin as not installed.
    expect(ops.isInstalled(versionedProvisioner('1.0.0', asked))).toBe(true);
    expect(asked).toEqual(['1.0.0']);
  });

  it('payloadOps_resolvesTheEntryPointInsideTheInstalledVersionsDirectory', () => {
    const ops: PayloadOps = payloadOps(load(root), undefined, (): string => '1.0.0');

    expect(ops.target(versionedProvisioner('1.0.0', []))).toBe('/installed/1.0.0/zls');
  });

  it('payloadOps_installsTheOfferedVersionRatherThanTheOneAlreadyThere', async () => {
    const asked: string[] = [];
    const ops: PayloadOps = payloadOps(load(root), undefined, (): string => '1.0.0');

    // Installing is the one operation that must mean the *new* version: it is the update.
    await expect(ops.ensure(versionedProvisioner('1.0.0', asked))).resolves.toBe(
      '/installed/2.0.0/zls',
    );
    expect(asked).toEqual(['2.0.0']);
  });

  it('payloadOps_removesTheVersionThatIsActuallyOnDisk', async () => {
    const asked: string[] = [];
    const ops: PayloadOps = payloadOps(load(root), undefined, (): string => '1.0.0');

    // Removing the offered version deleted nothing and orphaned the real install on disk forever.
    await ops.remove(versionedProvisioner('1.0.0', asked));

    expect(asked).toEqual(['1.0.0']);
  });

  it('payloadOps_readsTheInstalledVersionOnEveryCallSoAnUpdateTakesEffectWithoutARestart', () => {
    let installed: string = '1.0.0';
    const ops: PayloadOps = payloadOps(load(root), undefined, (): string => installed);

    expect(ops.target(versionedProvisioner('1.0.0', []))).toBe('/installed/1.0.0/zls');

    // The user accepts the update mid-session. Descriptors are built once at start-up, so a version
    // captured at construction would keep resolving the superseded install until Studio restarted.
    installed = '2.0.0';

    expect(ops.target(versionedProvisioner('2.0.0', []))).toBe('/installed/2.0.0/zls');
  });

  it('payloadOps_fallsBackToTheOfferedVersionWhenNothingIsRecorded', () => {
    const asked: string[] = [];
    const ops: PayloadOps = payloadOps(load(root), undefined, (): null => null);

    // A plugin Studio has never installed has no record to resolve against, and the offered version is
    // the only version there is.
    expect(ops.isInstalled(versionedProvisioner('2.0.0', asked))).toBe(true);
    expect(asked).toEqual(['2.0.0']);
  });

  it('payloadOps_scopesAnNpmTreeByTheInstalledVersionToo', () => {
    const npm: PluginManifest = load(root, {
      provision: {
        kind: 'npm',
        lockfileUrl: 'https://example.com/zls.lock.json',
        sha256: 'd'.repeat(64),
        executablePath: 'node_modules/a/bin/run',
      },
    });
    const ops: PayloadOps = payloadOps(npm, undefined, (): string => '1.0.0');

    // The npm layout is version-scoped in exactly the same way, so it has exactly the same defect.
    expect(ops.target(versionedProvisioner('1.0.0', []))).toBe(
      path.join('/installed/1.0.0', 'node_modules/a/bin/run'),
    );
  });

  it('toLanguageServerDescriptors_keepsServingFromTheOldVersionWhileTheUpdateIsOffered', async () => {
    const descriptors: readonly LanguageServerDescriptor[] = toLanguageServerDescriptors(
      load(root),
      (): string => '1.0.0',
    );
    const resolution: LspResolution = await descriptors[0].resolve({
      provisioner: versionedProvisioner('1.0.0', []),
      settings: { get: (): { serverPaths: Record<string, string> } => ({ serverPaths: {} }) },
      nodePackageServer: (entry: string): { command: string; args: string[] } => ({
        command: 'node',
        args: [entry],
      }),
    } as never);

    // The symptom this whole issue is about: the server kept running instead of reporting itself
    // uninstalled the moment the catalogue moved ahead.
    expect(resolution.spec?.command).toBe('/installed/1.0.0/zls');
  });

  it('toPluginDescriptor_detectsAnOlderInstallSoItsRecordIsNotForgottenAsStale', async () => {
    const descriptor: PluginDescriptor = toPluginDescriptor(
      load(root),
      undefined,
      (): string => '1.0.0',
    );

    // The Plugin Manager forgets a record whose install does not detect (#463). Answering this against
    // the catalogue's version therefore did not merely stop the server: it erased the record of the
    // install it was wrong about, which is what the update offer is computed from.
    await expect(
      descriptor.detect({ provisioner: versionedProvisioner('1.0.0', []) }),
    ).resolves.toBe(true);
  });
});

describe('resolveInstalledVersion', () => {
  it('prefersTheOfferedVersionWhenItIsTheOneInstalled', () => {
    // The ordinary case, and it must win: preferring another copy would resolve an old install on a
    // machine that is perfectly up to date.
    expect(resolveInstalledVersion(['1.0.0', '2.0.0'], '2.0.0', '1.0.0')).toBe('2.0.0');
  });

  it('fallsBackToTheRecordedVersionWhenTheCatalogueHasMovedAhead', () => {
    expect(resolveInstalledVersion(['1.0.0'], '2.0.0', '1.0.0')).toBe('1.0.0');
  });

  it('resolvesALoneInstallThatNoRecordNames', () => {
    // The state #456 leaves behind: the install is on disk and its record was forgotten as stale
    // (#463). Stopping at the record would leave every already-broken profile broken.
    expect(resolveInstalledVersion(['1.0.0'], '2.0.0', null)).toBe('1.0.0');
  });

  it('ignoresARecordNamingAVersionThatIsNotOnDisk', () => {
    // A record can outlive the directory it describes — removed by hand, or a failed prune.
    expect(resolveInstalledVersion(['1.0.0'], '3.0.0', '2.0.0')).toBe('1.0.0');
  });

  it('declinesToGuessBetweenSeveralInstallsWithNoRecord', () => {
    // Guessing risks spawning an old binary against a new workspace. Reporting nothing installed is
    // the recoverable failure: the user is offered the install and gets a known-good copy.
    expect(resolveInstalledVersion(['1.0.0', '1.5.0'], '2.0.0', null)).toBeNull();
  });

  it('resolvesNothingWhenNothingIsInstalled', () => {
    expect(resolveInstalledVersion([], '2.0.0', '1.0.0')).toBeNull();
  });
});

describe('grammars (#765)', () => {
  /**
   * A sound grammar for a made-up language.
   */
  const GRAMMAR: Record<string, unknown> = {
    tokenPostfix: '.ini',
    tokenizer: {
      root: [
        ['^\\[[^\\]]*\\]', 'tag'],
        ['[;#].*$', 'comment'],
      ],
    },
  };

  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'plugin-grammars-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /**
   * Builds a validated manifest contributing the given grammars, provisioned from an npm tree.
   * @param grammars The grammar entries.
   * @returns Returns the manifest.
   */
  function grammarManifest(...grammars: readonly Record<string, unknown>[]): PluginManifest {
    const parsed: PluginManifest | null = discoverAndParse({
      ...manifest(),
      id: 'ini-grammar',
      provision: {
        kind: 'npm',
        lockfileUrl: 'https://example.com/lock.json',
        sha256: 'a'.repeat(64),
      },
      contributes: { grammars },
    });
    if (parsed === null) {
      throw new Error('The fixture manifest did not validate.');
    }
    return parsed;
  }

  /**
   * Writes a manifest to disk and reads it back through the loader, as a sideloaded one arrives.
   * @param content The manifest.
   * @returns Returns the validated manifest, or null.
   */
  function discoverAndParse(content: Record<string, unknown>): PluginManifest | null {
    const directory: string = path.join(root, 'sideloaded', String(content['id']));
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, MANIFEST_FILE), JSON.stringify(content));
    return validManifests(discoverPlugins(path.join(root, 'sideloaded')))[0] ?? null;
  }

  /**
   * Writes a file into a payload directory.
   * @param directory The payload directory.
   * @param relative The file's path within it.
   * @param content The file's content.
   */
  function writePayloadFile(directory: string, relative: string, content: unknown): void {
    mkdirSync(path.dirname(path.join(directory, relative)), { recursive: true });
    writeFileSync(
      path.join(directory, relative),
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  }

  it('listsEachGrammarAsAContributionForItsLanguage', () => {
    const loaded: PluginManifest = grammarManifest(
      { language: 'ini', extensions: ['.ini'], grammar: 'ini.json', displayName: 'INI' },
      { language: 'css', grammar: 'css.json' },
    );

    expect(toContributions(loaded)).toEqual([
      { slot: 'grammar', id: 'ini', displayName: 'INI', languages: ['ini'], priority: 0 },
      { slot: 'grammar', id: 'css', displayName: 'css', languages: ['css'], priority: 0 },
    ]);
  });

  it('readsAnInstalledPluginsGrammar_fromItsPayload', () => {
    const payload: string = path.join(root, 'installed');
    writePayloadFile(payload, 'grammars/ini.json', GRAMMAR);
    const loaded: PluginManifest = grammarManifest({
      language: 'ini',
      extensions: ['.ini'],
      grammar: 'grammars/ini.json',
    });

    const grammars: readonly ContributedGrammar[] = toGrammars(loaded, () =>
      stubProvisioner(payload),
    );

    expect(grammars).toEqual([
      {
        pluginId: 'ini-grammar',
        sideloaded: false,
        language: 'ini',
        extensions: ['.ini'],
        grammar: GRAMMAR,
      },
    ]);
  });

  it('readsASideloadedPluginsGrammar_besideItsManifest', () => {
    const local: string = path.join(root, 'sideloaded', 'ini-grammar');
    const loaded: PluginManifest = grammarManifest({ language: 'ini', grammar: 'ini.json' });
    writePayloadFile(local, 'ini.json', GRAMMAR);

    const grammars: readonly ContributedGrammar[] = toGrammars(
      loaded,
      () => stubProvisioner(null),
      local,
    );

    expect(grammars.map((grammar: ContributedGrammar): string => grammar.language)).toEqual([
      'ini',
    ]);
  });

  it('readsNothing_forAPluginThatIsNotInstalled', () => {
    const loaded: PluginManifest = grammarManifest({ language: 'ini', grammar: 'ini.json' });

    expect(toGrammars(loaded, () => stubProvisioner(null))).toEqual([]);
  });

  it('findsAnArchivesGrammar_inItsInstallDirectory_notBesideItsEntryPoint', () => {
    const payload: string = path.join(root, 'archive');
    writePayloadFile(payload, 'grammars/ini.json', GRAMMAR);
    const loaded: PluginManifest = {
      ...grammarManifest({ language: 'ini', grammar: 'grammars/ini.json' }),
    };
    const archived: PluginManifest = {
      ...loaded,
      provision: {
        kind: 'archive',
        downloads: {
          [`${process.platform}-${process.arch}`]: {
            url: 'https://example.com/ini.tar.gz',
            sha256: 'b'.repeat(64),
            archive: 'tar.gz',
            executablePath: 'grammars/ini.json',
          },
        },
      },
    };
    const provisioner: LspProvisioner = {
      ...stubProvisioner(path.join(payload, 'grammars/ini.json')),
      archiveDirectory: (): string | null => payload,
    } as unknown as LspProvisioner;

    expect(toGrammars(archived, () => provisioner)).toHaveLength(1);
  });

  it('refusesABrokenGrammar_andStillLoadsThePluginsOthers', () => {
    const payload: string = path.join(root, 'installed');
    writePayloadFile(payload, 'ini.json', GRAMMAR);
    writePayloadFile(payload, 'bad.json', { tokenizer: { root: [['(a+)+$', 'x']] } });
    writePayloadFile(payload, 'text.json', 'not json');
    const loaded: PluginManifest = grammarManifest(
      { language: 'ini', grammar: 'ini.json' },
      { language: 'less', grammar: 'bad.json' },
      { language: 'css', grammar: 'text.json' },
      { language: 'scss', grammar: 'missing.json' },
    );

    const grammars: readonly ContributedGrammar[] = toGrammars(loaded, () =>
      stubProvisioner(payload),
    );

    expect(grammars.map((grammar: ContributedGrammar): string => grammar.language)).toEqual([
      'ini',
    ]);
  });

  it('refusesAGrammarFileThatLeadsOutOfThePayload_orIsNotAnOrdinaryFile', () => {
    const payload: string = path.join(root, 'installed');
    writePayloadFile(payload, 'ini.json', GRAMMAR);
    writePayloadFile(path.join(root, 'elsewhere'), 'outside.json', GRAMMAR);
    mkdirSync(path.join(payload, 'folder.json'));
    symlinkSync(path.join(root, 'elsewhere', 'outside.json'), path.join(payload, 'escape.json'));
    symlinkSync('/dev/zero', path.join(payload, 'zero.json'));
    const loaded: PluginManifest = grammarManifest(
      { language: 'ini', grammar: 'ini.json' },
      { language: 'less', grammar: 'escape.json' },
      { language: 'css', grammar: 'zero.json' },
      { language: 'scss', grammar: 'folder.json' },
    );

    const grammars: readonly ContributedGrammar[] = toGrammars(loaded, () =>
      stubProvisioner(payload),
    );

    expect(grammars.map((grammar: ContributedGrammar): string => grammar.language)).toEqual([
      'ini',
    ]);
  });

  it('readsAFileWhoseNameStartsWithTwoDots_whichIsStillInside', () => {
    const payload: string = path.join(root, 'installed');
    writePayloadFile(payload, '..ini.json', GRAMMAR);
    // The manifest refuses `..` in the path it names, so the name is reached through a link.
    symlinkSync(path.join(payload, '..ini.json'), path.join(payload, 'ini.json'));

    expect(
      toGrammars(grammarManifest({ language: 'ini', grammar: 'ini.json' }), () =>
        stubProvisioner(payload),
      ),
    ).toHaveLength(1);
  });

  it('refusesAPipe_withoutWaitingOnIt', () => {
    if (process.platform === 'win32') {
      return;
    }
    const payload: string = path.join(root, 'installed');
    mkdirSync(payload, { recursive: true });
    execFileSync('mkfifo', [path.join(payload, 'pipe.json')]);

    expect(
      toGrammars(grammarManifest({ language: 'ini', grammar: 'pipe.json' }), () =>
        stubProvisioner(payload),
      ),
    ).toEqual([]);
  });

  describe('rankGrammars', () => {
    /**
     * Builds a grammar a plugin contributes for a language.
     * @param pluginId The plugin.
     * @param sideloaded Whether the plugin was sideloaded.
     * @returns Returns the grammar.
     */
    function from(pluginId: string, sideloaded: boolean = false): ContributedGrammar {
      return {
        pluginId,
        sideloaded,
        language: 'less',
        extensions: [],
        grammar: { tokenizer: { root: [] } },
      };
    }

    it('ranksSideloadedFirst_thenByPluginId_keepingEveryGrammar', () => {
      expect(
        rankGrammars([from('zeta'), from('alpha'), from('mine', true), from('beta', true)]),
      ).toEqual([from('beta', true), from('mine', true), from('alpha'), from('zeta')]);
    });
  });
});
