import { describe, expect, it } from 'vitest';
import { ArchiveProvision } from '@shared/electron/provisioning/archive-provision';
import {
  CLANGD_PROVISION,
  TYPESCRIPT_SERVER_PROVISION,
} from '@shared/electron/lsp/language-server-downloads';
import CURATED_PLUGINS from '@shared/electron/contributions/plugins/curated-plugins.json';
import {
  isApiCompatible,
  ManifestContainerEngine,
  ManifestDatabaseEngine,
  ManifestError,
  ManifestResult,
  PLUGIN_API_VERSION,
  parsePluginManifest,
} from './plugin-manifest';

/**
 * Builds a well-formed manifest, modelled on a real catalogue entry (`ty`), which tests then break in
 * one place at a time.
 * @param overrides Fields to replace on the manifest.
 * @returns Returns the manifest as untrusted JSON would arrive.
 */
function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ty',
    name: 'ty',
    description: "Astral's Python type checker and language server.",
    version: '0.0.74',
    apiVersion: PLUGIN_API_VERSION,
    provision: {
      kind: 'archive',
      downloads: {
        'darwin-arm64': {
          url: 'https://github.com/astral-sh/ty/releases/download/0.0.74/ty-aarch64-apple-darwin.tar.gz',
          sha256: '79b08069f29833383650515a31f260a60a81224b31fdb9fa21a56c1ead032a6e',
          archive: 'tar.gz',
          executablePath: 'ty-aarch64-apple-darwin/ty',
        },
      },
    },
    contributes: {
      languageServers: [
        {
          id: 'ty',
          displayName: 'ty (Astral)',
          languages: ['python'],
          priority: 50,
          command: { kind: 'executable', args: ['server'] },
        },
      ],
    },
    ...overrides,
  };
}

/**
 * Builds a well-formed npm-provisioned manifest, modelled on the server the approach was proven
 * against (#446), which tests then break in one place at a time.
 * @param provision Fields to replace on the provision.
 * @returns Returns the manifest as untrusted JSON would arrive.
 */
function npmManifest(
  provision: Record<string, unknown> = {},
  languageServers?: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    kind: 'npm',
    lockfileUrl: 'https://example.com/dockerfile-language-server.lock.json',
    sha256: 'b'.repeat(64),
    executablePath: 'node_modules/dockerfile-language-server-nodejs/bin/docker-langserver',
    ...provision,
  };
  if (base['executablePath'] === undefined) {
    delete base['executablePath'];
  }
  return manifest({
    id: 'dockerfile-language-server',
    name: 'Dockerfile Language Server',
    provision: base,
    ...(languageServers === undefined ? {} : { contributes: { languageServers } }),
  });
}

/**
 * Builds a well-formed container-engine contribution, modelled on the engine P5 will publish, which
 * tests then break in one place at a time.
 * @returns Returns the contribution as untrusted JSON would arrive.
 */
function containerEngine(): Record<string, unknown> {
  return {
    id: 'podman',
    displayName: 'Podman',
    priority: 50,
    entryPoint: 'bin/podman',
    discovery: {
      hostVariable: 'CONTAINER_HOST',
      sockets: {
        darwin: ['/run/podman/podman.sock'],
        linux: ['/run/podman/podman.sock'],
        win32: ['\\\\.\\pipe\\podman-machine-default'],
      },
    },
    startCommands: {
      darwin: 'podman machine start',
      linux: 'systemctl --user start podman.socket',
    },
  };
}

/**
 * Builds a well-formed database-engine contribution, modelled on the SQLite engine (#1095), which tests
 * then break in one place at a time.
 * @returns Returns the contribution as untrusted JSON would arrive.
 */
function databaseEngine(): Record<string, unknown> {
  return {
    id: 'sqlite',
    displayName: 'SQLite',
    priority: 50,
    entryPoint: 'dist/main.js',
    command: { kind: 'node' },
  };
}

/**
 * Gets the paths of the reported failures.
 * @param result The validation result.
 * @returns Returns the failure paths.
 */
function paths(result: ManifestResult): readonly string[] {
  return result.errors.map((error: ManifestError): string => error.path);
}

describe('parsePluginManifest', () => {
  describe('accepts', () => {
    it('aWellFormedManifest', () => {
      const result: ManifestResult = parsePluginManifest(manifest());

      expect(result.errors).toEqual([]);
      expect(result.manifest?.id).toBe('ty');
      expect(result.manifest?.contributes.languageServers?.[0]?.command.args).toEqual(['server']);
    });

    it('anNpmProvisionCarryingNoPlatformMap', () => {
      // Unlike an archive, one lockfile describes the tree everywhere and platform variation lives
      // inside it, so a `downloads` key here is not merely optional but meaningless — and must not be
      // quietly required by validation copied from the archive path.
      const result: ManifestResult = parsePluginManifest(npmManifest());

      expect(result.errors).toEqual([]);
      expect(result.manifest?.provision.kind).toBe('npm');
      expect(result.manifest?.provision).toMatchObject({
        lockfileUrl: 'https://example.com/dockerfile-language-server.lock.json',
        sha256: 'b'.repeat(64),
        executablePath: 'node_modules/dockerfile-language-server-nodejs/bin/docker-langserver',
      });
    });

    it('aPayloadWhoseContributionsNameTheirOwnEntryPoints', () => {
      // One package, several servers: `vscode-langservers-extracted` ships five. They cannot share an
      // entry point without every one of them starting the same binary, so the payload stays whole
      // and each contribution says which part of it to run.
      const result: ManifestResult = parsePluginManifest(
        npmManifest({ executablePath: undefined }, [
          {
            id: 'html',
            displayName: 'HTML',
            languages: ['html'],
            priority: 100,
            entryPoint: 'node_modules/pkg/bin/html-server',
            command: { kind: 'node' },
          },
          {
            id: 'css',
            displayName: 'CSS',
            languages: ['css'],
            priority: 100,
            entryPoint: 'node_modules/pkg/bin/css-server',
            command: { kind: 'node' },
          },
        ]),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.provision).not.toHaveProperty('executablePath', expect.any(String));
      expect(
        result.manifest?.contributes.languageServers?.map((s): string | undefined => s.entryPoint),
      ).toEqual(['node_modules/pkg/bin/html-server', 'node_modules/pkg/bin/css-server']);
    });

    it('aManifestWithNoDetail', () => {
      // Saying nothing is the common case, and must not be mistaken for saying something empty.
      const result: ManifestResult = parsePluginManifest(manifest());

      expect(result.errors).toEqual([]);
      expect(result.manifest?.detail).toBeUndefined();
    });

    it('aManifestCarryingItsOwnDetail', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ detail: 'A large download — it carries the Clang toolchain headers.' }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.detail).toBe(
        'A large download — it carries the Clang toolchain headers.',
      );
    });

    it('aManifestSayingWhatItIsLicensedUnder_andWhereItsSourceAndHomeAre (#1612)', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          licence: 'MIT OR Apache-2.0',
          repository: 'https://github.com/rust-lang/rust-analyzer',
          homepage: 'https://rust-analyzer.github.io/',
        }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest).toMatchObject({
        licence: 'MIT OR Apache-2.0',
        repository: 'https://github.com/rust-lang/rust-analyzer',
        homepage: 'https://rust-analyzer.github.io/',
      });
    });

    it('aManifestSayingNothingOfItsLicence', () => {
      const result: ManifestResult = parsePluginManifest(manifest());

      expect(result.errors).toEqual([]);
      expect(result.manifest?.licence).toBeUndefined();
      expect(result.manifest?.repository).toBeUndefined();
      expect(result.manifest?.homepage).toBeUndefined();
    });

    it('aDebugAdapterWithATransport', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            debugAdapters: [
              {
                id: 'js-debug',
                displayName: 'Node (js-debug)',
                languages: ['typescript', 'javascript'],
                command: { kind: 'node', args: ['0', '127.0.0.1'] },
                transport: 'tcp-server',
              },
            ],
          },
        }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.debugAdapters?.[0]?.transport).toBe('tcp-server');
    });

    it.each([
      ['tcp-session', []],
      ['tcp-socket', ["must be 'stdio', 'tcp-server' or 'tcp-session'"]],
    ])('aDebugAdapterWithTransport %s (#1211)', (transport: string, messages: string[]) => {
      // `tcp-session`: one ordinary session over the port the server announces, as Delve's is.
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            debugAdapters: [
              {
                id: 'delve',
                displayName: 'Go (Delve)',
                languages: ['go'],
                command: { kind: 'executable', args: ['dap', '--listen=127.0.0.1:0'] },
                transport,
              },
            ],
          },
        }),
      );

      expect(result.errors.map((error: { message: string }): string => error.message)).toEqual(
        messages,
      );
    });

    it('aDownloadNamingTheMembersToExtract', () => {
      const value: Record<string, unknown> = manifest();
      const downloads: Record<string, Record<string, unknown>> = (
        value['provision'] as { downloads: Record<string, Record<string, unknown>> }
      ).downloads;
      downloads['darwin-arm64']['members'] = ['docker/docker'];
      const result: ManifestResult = parsePluginManifest(value);

      expect(result.errors).toEqual([]);
      expect(result.manifest?.provision).toMatchObject({
        downloads: { 'darwin-arm64': { members: ['docker/docker'] } },
      });
    });

    it('aDownloadNamingNoMembers_extractingEverything', () => {
      const result: ManifestResult = parsePluginManifest(manifest());

      expect(result.errors).toEqual([]);
      expect(
        (result.manifest?.provision as { downloads: Record<string, { members?: unknown }> })
          .downloads['darwin-arm64'].members,
      ).toBeUndefined();
    });

    it('aContainerEngineContribution', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { containerEngines: [containerEngine()] } }),
      );

      expect(result.errors).toEqual([]);
      const engine: ManifestContainerEngine | undefined =
        result.manifest?.contributes.containerEngines?.[0];
      expect(engine?.id).toBe('podman');
      expect(engine?.discovery.hostVariable).toBe('CONTAINER_HOST');
      expect(engine?.discovery.sockets['linux']).toEqual(['/run/podman/podman.sock']);
      expect(engine?.startCommands?.['darwin']).toBe('podman machine start');
    });

    it('aContainerEngineWithNoStartCommands_becauseThereMayBeNothingToSay', () => {
      const engine: Record<string, unknown> = containerEngine();
      delete engine['startCommands'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { containerEngines: [engine] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.containerEngines?.[0]?.startCommands).toBeUndefined();
    });

    it('aDatabaseEngineContribution', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: [databaseEngine()] } }),
      );

      expect(result.errors).toEqual([]);
      const engine: ManifestDatabaseEngine | undefined =
        result.manifest?.contributes.databaseEngines?.[0];
      expect(engine).toEqual({
        id: 'sqlite',
        displayName: 'SQLite',
        priority: 50,
        entryPoint: 'dist/main.js',
        command: { kind: 'node', args: undefined, env: undefined },
      });
    });

    it('aDatabaseEngineWithoutAPriorityOrEntryPoint_defaultingThem', () => {
      const engine: Record<string, unknown> = databaseEngine();
      delete engine['priority'];
      delete engine['entryPoint'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: [engine] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.databaseEngines?.[0]?.priority).toBe(100);
      expect(result.manifest?.contributes.databaseEngines?.[0]?.entryPoint).toBeUndefined();
    });

    it('aContributionWithoutAPriority_defaultingIt', () => {
      const value: Record<string, unknown> = manifest();
      const servers: Record<string, unknown>[] = (
        value['contributes'] as { languageServers: Record<string, unknown>[] }
      ).languageServers;
      delete servers[0]['priority'];

      expect(parsePluginManifest(value).manifest?.contributes.languageServers?.[0]?.priority).toBe(
        100,
      );
    });
  });

  describe('refuses', () => {
    it('anythingThatIsNotAnObject', () => {
      expect(parsePluginManifest('nope').manifest).toBeNull();
      expect(parsePluginManifest(null).manifest).toBeNull();
      expect(parsePluginManifest([]).manifest).toBeNull();
    });

    it('anApiVersionThisBuildCannotInterpret', () => {
      // Refusing beats guessing: a manifest written for a later contribution model may mean something
      // different by the same fields.
      const result: ManifestResult = parsePluginManifest(manifest({ apiVersion: 99 }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toEqual(['apiVersion']);
    });

    it('aDetailThatIsPresentButSaysNothing', () => {
      // An empty string is not silence — it is a field someone meant to fill in and did not.
      const result: ManifestResult = parsePluginManifest(manifest({ detail: '' }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toEqual(['detail']);
    });

    it.each<[string, Record<string, unknown>]>([
      ['anEmptyLicence', { licence: '' }],
      ['aLicenceThatIsNotText', { licence: 7 }],
      ['npmsRepositoryObject', { repository: { type: 'git', url: 'https://github.com/a/b' } }],
      ['aRepositoryThatIsNotHttps', { repository: 'git+https://github.com/a/b' }],
      ['aHomepageOverHttp', { homepage: 'http://example.com' }],
      ['aHomepageNamingNoHost', { homepage: 'https://' }],
    ])('ignoresRatherThanRefuses_%s (#1612)', (_name: string, fields: Record<string, unknown>) => {
      // Ignored before 1.32.0, so a manifest written earlier may carry them in its own shape, and
      // must still load.
      const result: ManifestResult = parsePluginManifest(manifest(fields));

      expect(result.errors).toEqual([]);
      expect(result.manifest).toMatchObject({
        licence: undefined,
        repository: undefined,
        homepage: undefined,
      });
    });

    it('aNonHttpsDownload', () => {
      // The payload is executable code; over plain HTTP the checksum would be the only thing standing
      // between the user and whatever answered the request.
      const result: ManifestResult = parsePluginManifest(
        manifest({
          provision: {
            kind: 'archive',
            downloads: {
              'darwin-arm64': {
                url: 'http://example.com/ty.tar.gz',
                sha256: 'a'.repeat(64),
                archive: 'tar.gz',
                executablePath: 'ty',
              },
            },
          },
        }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.downloads.darwin-arm64.url');
    });

    it('aChecksumThatIsNotASha256', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          provision: {
            kind: 'archive',
            downloads: {
              'darwin-arm64': {
                url: 'https://example.com/ty.tar.gz',
                sha256: 'not-a-hash',
                archive: 'tar.gz',
                executablePath: 'ty',
              },
            },
          },
        }),
      );

      expect(paths(result)).toContain('provision.downloads.darwin-arm64.sha256');
    });

    it('anEntryPointThatEscapesTheArchive', () => {
      // An entry path is joined onto the install directory, so traversal would let a manifest name a
      // binary anywhere on the machine and have Studio run it.
      const result: ManifestResult = parsePluginManifest(
        manifest({
          provision: {
            kind: 'archive',
            downloads: {
              'darwin-arm64': {
                url: 'https://example.com/ty.tar.gz',
                sha256: 'a'.repeat(64),
                archive: 'tar.gz',
                executablePath: '../../../../usr/bin/whoami',
              },
            },
          },
        }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.downloads.darwin-arm64.executablePath');
    });

    it('anAbsoluteEntryPoint', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          provision: {
            kind: 'archive',
            downloads: {
              'darwin-arm64': {
                url: 'https://example.com/ty.tar.gz',
                sha256: 'a'.repeat(64),
                archive: 'tar.gz',
                executablePath: '/bin/sh',
              },
            },
          },
        }),
      );

      expect(paths(result)).toContain('provision.downloads.darwin-arm64.executablePath');
    });

    it('anIdentifierThatIsNotSafeAsADirectoryName', () => {
      const result: ManifestResult = parsePluginManifest(manifest({ id: '../escape' }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('id');
    });

    it('aPluginThatContributesNothing', () => {
      const result: ManifestResult = parsePluginManifest(manifest({ contributes: {} }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes');
    });

    it('aDownloadWhoseMembersEscapeTheArchive', () => {
      // A member name is a path handed to an extractor, and `../` in one writes outside the install
      // directory just as surely as an entry point would.
      const value: Record<string, unknown> = manifest();
      const downloads: Record<string, Record<string, unknown>> = (
        value['provision'] as { downloads: Record<string, Record<string, unknown>> }
      ).downloads;
      downloads['darwin-arm64']['members'] = ['../../etc/passwd'];
      const result: ManifestResult = parsePluginManifest(value);

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.downloads.darwin-arm64.members');
    });

    it('aDownloadWhoseMembersAreEmpty', () => {
      const value: Record<string, unknown> = manifest();
      const downloads: Record<string, Record<string, unknown>> = (
        value['provision'] as { downloads: Record<string, Record<string, unknown>> }
      ).downloads;
      downloads['darwin-arm64']['members'] = [];
      const result: ManifestResult = parsePluginManifest(value);

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.downloads.darwin-arm64.members');
    });

    it('aContainerEngineNamingNoSocketForAnyPlatform', () => {
      // An engine that says nothing about where it is served describes no way to reach it, and would
      // install as an option that can never connect.
      const engine: Record<string, unknown> = containerEngine();
      engine['discovery'] = { hostVariable: 'CONTAINER_HOST', sockets: {} };
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { containerEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.containerEngines[0].discovery.sockets');
    });

    it('aContainerEngineWithNoDiscoveryAtAll', () => {
      const engine: Record<string, unknown> = containerEngine();
      delete engine['discovery'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { containerEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.containerEngines[0].discovery');
    });

    it('aContainerEngineKeyingSocketsByAnUnknownPlatform', () => {
      const engine: Record<string, unknown> = containerEngine();
      engine['discovery'] = {
        hostVariable: 'CONTAINER_HOST',
        sockets: { 'darwin-arm64': ['/run/podman/podman.sock'] },
      };
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { containerEngines: [engine] } }),
      );

      // Keyed by platform, not by platform-and-architecture: where a socket lives does not vary by
      // architecture, and accepting the download-style key would quietly never match.
      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain(
        'contributes.containerEngines[0].discovery.sockets.darwin-arm64',
      );
    });

    it('aDatabaseEngineWithNoCommand', () => {
      const engine: Record<string, unknown> = databaseEngine();
      delete engine['command'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.databaseEngines[0].command');
    });

    it('aDatabaseEngineWithAnUnknownCommandKind', () => {
      const engine: Record<string, unknown> = databaseEngine();
      engine['command'] = { kind: 'ruby' };
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.databaseEngines[0].command.kind');
    });

    it('aDatabaseEngineWithABadIdOrNoDisplayName', () => {
      const engine: Record<string, unknown> = databaseEngine();
      engine['id'] = 'Not An Id';
      delete engine['displayName'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toEqual(
        expect.arrayContaining([
          'contributes.databaseEngines[0].id',
          'contributes.databaseEngines[0].displayName',
        ]),
      );
    });

    it('aDatabaseEngineWhoseEntryPointEscapesThePayload', () => {
      const engine: Record<string, unknown> = databaseEngine();
      engine['entryPoint'] = '../../outside.js';
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.databaseEngines[0].entryPoint');
    });

    it('databaseEnginesThatAreNotAList', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { databaseEngines: databaseEngine() } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.databaseEngines');
    });

    it('aContainerEngineWhoseStartCommandIsNotAString', () => {
      const engine: Record<string, unknown> = containerEngine();
      engine['startCommands'] = { darwin: 42 };
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { containerEngines: [engine] } }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.containerEngines[0].startCommands.darwin');
    });

    it('aProvisionPublishingNoPlatforms', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ provision: { kind: 'archive', downloads: {} } }),
      );

      expect(paths(result)).toContain('provision.downloads');
    });

    it('anUnknownPlatformKey', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          provision: {
            kind: 'archive',
            downloads: {
              'sunos-sparc': {
                url: 'https://example.com/ty.tar.gz',
                sha256: 'a'.repeat(64),
                archive: 'tar.gz',
                executablePath: 'ty',
              },
            },
          },
        }),
      );

      expect(paths(result)).toContain('provision.downloads.sunos-sparc');
    });

    it('anUnknownProvisioningKind', () => {
      // The kinds Studio cannot express declaratively — a source build, a pip install into a managed
      // environment — are refused rather than half-understood.
      const result: ManifestResult = parsePluginManifest(
        manifest({ provision: { kind: 'pip', package: 'debugpy' } }),
      );

      expect(paths(result)).toEqual(['provision.kind']);
    });

    it('aContributionEntryPointThatEscapesThePayload', () => {
      // The same boundary the provision's own entry point has: a contribution names a part of the
      // installed tree, not a path anywhere on the machine.
      const result: ManifestResult = parsePluginManifest(
        npmManifest({}, [
          {
            id: 'html',
            displayName: 'HTML',
            languages: ['html'],
            priority: 100,
            entryPoint: '../../../etc/passwd',
            command: { kind: 'node' },
          },
        ]),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.languageServers[0].entryPoint');
    });

    it('anNpmProvisionWithANonHttpsLockfileUrl', () => {
      // The lockfile decides which tarballs are fetched, so a channel that can be rewritten in flight
      // would make its checksum the only defence.
      const result: ManifestResult = parsePluginManifest(
        npmManifest({ lockfileUrl: 'http://example.com/server.lock.json' }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.lockfileUrl');
    });

    it('anNpmProvisionWithAMalformedLockfileChecksum', () => {
      const result: ManifestResult = parsePluginManifest(npmManifest({ sha256: 'NOTAHASH' }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.sha256');
    });

    it('anNpmProvisionWithNoLockfileUrl', () => {
      const result: ManifestResult = parsePluginManifest(npmManifest({ lockfileUrl: undefined }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.lockfileUrl');
    });

    it('anNpmProvisionWhoseEntryPointEscapesTheTree', () => {
      const result: ManifestResult = parsePluginManifest(
        npmManifest({ executablePath: '../../../etc/passwd' }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.executablePath');
    });

    it('anNpmProvisionWhoseEntryPointIsAbsolute', () => {
      const result: ManifestResult = parsePluginManifest(
        npmManifest({ executablePath: '/usr/local/bin/docker-langserver' }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('provision.executablePath');
    });

    it('aCommandKindThatIsNotOneOfTheTwoShapes', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            languageServers: [
              {
                id: 'ty',
                displayName: 'ty',
                languages: ['python'],
                command: { kind: 'shell', args: ['rm -rf /'] },
              },
            ],
          },
        }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('contributes.languageServers[0].command.kind');
    });

    it('aContributionServingNoLanguages', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            languageServers: [
              { id: 'ty', displayName: 'ty', languages: [], command: { kind: 'executable' } },
            ],
          },
        }),
      );

      expect(paths(result)).toContain('contributes.languageServers[0].languages');
    });
  });

  it('reportsEveryProblemAtOnce', () => {
    // A loader that reports one problem at a time makes fixing a manifest an afternoon of guesses.
    const result: ManifestResult = parsePluginManifest({
      apiVersion: PLUGIN_API_VERSION,
      id: '',
      name: '',
      description: '',
      version: '',
      provision: { kind: 'archive', downloads: {} },
      contributes: {},
    });

    expect(paths(result)).toEqual(
      expect.arrayContaining(['id', 'name', 'description', 'version', 'contributes']),
    );
    expect(result.errors.length).toBeGreaterThan(4);
  });

  describe('decoder contributions', () => {
    it('accepts a decoder contributed alone, with no language server', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            decoders: [
              {
                id: 'native',
                displayName: 'Native disassembler',
                formats: ['elf/x64', 'macho/x64'],
                priority: 50,
                command: { kind: 'node' },
              },
            ],
          },
        }),
      );
      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.decoders).toHaveLength(1);
      expect(result.manifest?.contributes.decoders?.[0].formats).toEqual(['elf/x64', 'macho/x64']);
    });

    it('refuses an unknown format key rather than accepting a decoder that could never match', () => {
      // An unrecognised key cannot match anything the sniffer produces, so accepting one would
      // install a decoder that silently never runs.
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            decoders: [
              {
                id: 'typo',
                displayName: 'Typo',
                formats: ['elf/x86_64'],
                priority: 50,
                command: { kind: 'node' },
              },
            ],
          },
        }),
      );
      expect(paths(result)).toContain('contributes.decoders[0].formats');
    });

    it('refuses an empty format list', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            decoders: [
              {
                id: 'empty',
                displayName: 'Empty',
                formats: [],
                priority: 50,
                command: { kind: 'node' },
              },
            ],
          },
        }),
      );
      expect(paths(result)).toContain('contributes.decoders[0].formats');
    });

    it('still refuses a manifest contributing nothing at all', () => {
      const result: ManifestResult = parsePluginManifest(manifest({ contributes: {} }));
      expect(paths(result)).toContain('contributes');
    });
  });

  describe('package-manager contributions', () => {
    /**
     * Builds a well-formed package-manager contribution, which tests then break in one place at a time.
     * @param overrides Fields to replace on the contribution.
     * @returns Returns the contribution as untrusted JSON would arrive.
     */
    function packageManager(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'nuget',
        displayName: 'NuGet',
        ecosystem: 'nuget',
        markers: ['*.sln', '*.csproj', 'packages.config'],
        capabilities: ['sources', 'search', 'prerelease', 'restore'],
        command: { kind: 'node' },
        ...overrides,
      };
    }

    it('accepts a package manager contributed alone', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { packageManagers: [packageManager()] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.packageManagers?.[0]).toMatchObject({
        id: 'nuget',
        ecosystem: 'nuget',
        priority: 100,
        markers: ['*.sln', '*.csproj', 'packages.config'],
        capabilities: ['sources', 'search', 'prerelease', 'restore'],
      });
    });

    it('treats absent capabilities as none, since reading a folder needs none', () => {
      const entry: Record<string, unknown> = packageManager();
      delete entry['capabilities'];

      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { packageManagers: [entry] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.packageManagers?.[0].capabilities).toEqual([]);
    });

    it.each<[string, unknown]>([
      ['nothing', undefined],
      ['an empty list', []],
      ['a path', ['src/package.json']],
      ['a parent directory', ['..']],
      ['a bare wildcard', ['*']],
      ['wildcards alone', ['**']],
    ])('refuses markers that are %s', (_name: string, markers: unknown) => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { packageManagers: [packageManager({ markers })] } }),
      );

      expect(paths(result)).toContain('contributes.packageManagers[0].markers');
    });

    it.each<[string, unknown]>([
      ['absent', undefined],
      ['capitalised', 'NuGet'],
      ['not a word', 'nu get'],
      ['not text', 7],
    ])('refuses an ecosystem that is %s', (_name: string, ecosystem: unknown) => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { packageManagers: [packageManager({ ecosystem })] } }),
      );

      expect(paths(result)).toContain('contributes.packageManagers[0].ecosystem');
    });

    it('refuses a capability outside the closed list', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: { packageManagers: [packageManager({ capabilities: ['publish'] })] },
        }),
      );

      expect(paths(result)).toContain('contributes.packageManagers[0].capabilities');
    });

    it('refuses capabilities that are not a list', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: { packageManagers: [packageManager({ capabilities: 'search' })] },
        }),
      );

      expect(paths(result)).toContain('contributes.packageManagers[0].capabilities');
    });
  });

  describe('test-adapter contributions (#1351)', () => {
    /**
     * Builds a well-formed test-adapter contribution, which tests then break in one place at a time.
     * @param overrides Fields to replace on the contribution.
     * @returns Returns the contribution as untrusted JSON would arrive.
     */
    function testAdapter(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'dotnet-tests',
        displayName: '.NET Tests',
        frameworks: ['xUnit', 'NUnit', 'MSTest'],
        markers: ['*.csproj'],
        capabilities: ['run', 'runSelected'],
        command: { kind: 'node' },
        ...overrides,
      };
    }

    it('accepts a test adapter contributed alone', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { testAdapters: [testAdapter()] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.testAdapters?.[0]).toMatchObject({
        id: 'dotnet-tests',
        frameworks: ['xUnit', 'NUnit', 'MSTest'],
        priority: 100,
        markers: ['*.csproj'],
        capabilities: ['run', 'runSelected'],
      });
    });

    it('treats absent capabilities as none, since finding tests needs none', () => {
      const entry: Record<string, unknown> = testAdapter();
      delete entry['capabilities'];

      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { testAdapters: [entry] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.testAdapters?.[0].capabilities).toEqual([]);
    });

    it.each<[string, unknown]>([
      ['absent', undefined],
      ['empty', []],
      ['not text', [7]],
      ['blank', ['  ']],
      ['too long', ['x'.repeat(65)]],
    ])('refuses frameworks that are %s', (_name: string, frameworks: unknown) => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { testAdapters: [testAdapter({ frameworks })] } }),
      );

      expect(paths(result)).toContain('contributes.testAdapters[0].frameworks');
    });

    it.each<[string, unknown]>([
      ['nothing', undefined],
      ['a path', ['tests/x.csproj']],
      ['a bare wildcard', ['*']],
    ])('refuses markers that are %s', (_name: string, markers: unknown) => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { testAdapters: [testAdapter({ markers })] } }),
      );

      expect(paths(result)).toContain('contributes.testAdapters[0].markers');
    });

    it.each<[string, unknown]>([
      ['outside the closed list', ['watch']],
      ['not a list', 'run'],
    ])('refuses capabilities %s', (_name: string, capabilities: unknown) => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { testAdapters: [testAdapter({ capabilities })] } }),
      );

      expect(paths(result)).toContain('contributes.testAdapters[0].capabilities');
    });
  });

  describe('live-server contributions (#1062)', () => {
    /**
     * Builds a well-formed live-server contribution, which tests then break in one place at a time.
     * @param overrides Fields to replace on the contribution.
     * @returns Returns the contribution as untrusted JSON would arrive.
     */
    function liveServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'live-server',
        displayName: 'Live Server',
        command: { kind: 'node' },
        ...overrides,
      };
    }

    it('accepts a live server contributed alone', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { liveServers: [liveServer()] } }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.liveServers?.[0]).toMatchObject({
        id: 'live-server',
        displayName: 'Live Server',
        priority: 100,
        command: { kind: 'node' },
      });
    });

    it('refuses a live server with no display name', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { liveServers: [liveServer({ displayName: undefined })] } }),
      );

      expect(paths(result)).toContain('contributes.liveServers[0].displayName');
    });

    it('refuses live servers that are not a list', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { liveServers: liveServer() } }),
      );

      expect(paths(result)).toContain('contributes.liveServers');
    });
  });

  describe('version-control contributions', () => {
    /**
     * Builds a well-formed version-control contribution, modelled on the Git plugin (#817), which
     * tests then break in one place at a time.
     * @param overrides Fields to replace on the contribution.
     * @returns Returns the contribution as untrusted JSON would arrive.
     */
    function versionControl(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'git',
        displayName: 'Git',
        markers: ['.git'],
        metadataDirectories: ['.git'],
        capabilities: ['stagingArea', 'stash', 'remotes', 'parallelCheckouts'],
        executableModes: ['installed', 'bundled', 'custom'],
        command: { kind: 'node' },
        ...overrides,
      };
    }

    it('accepts a version-control system contributed alone', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { versionControl: [versionControl()] } }),
      );
      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.versionControl?.[0]).toMatchObject({
        id: 'git',
        priority: 100,
        markers: ['.git'],
        capabilities: ['stagingArea', 'stash', 'remotes', 'parallelCheckouts'],
        executableModes: ['installed', 'bundled', 'custom'],
      });
    });

    it('defaults the optional lists to empty', () => {
      const entry: Record<string, unknown> = versionControl();
      delete entry['metadataDirectories'];
      delete entry['capabilities'];
      delete entry['executableModes'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { versionControl: [entry] } }),
      );
      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.versionControl?.[0]).toMatchObject({
        metadataDirectories: [],
        capabilities: [],
        executableModes: [],
      });
    });

    it('refuses a contribution with no markers, since it could never claim a folder', () => {
      for (const markers of [undefined, []]) {
        const result: ManifestResult = parsePluginManifest(
          manifest({ contributes: { versionControl: [versionControl({ markers })] } }),
        );
        expect(paths(result)).toContain('contributes.versionControl[0].markers');
      }
    });

    it('refuses a marker or metadata directory that is not a single entry name', () => {
      for (const name of ['../escape', 'a/b', '..', '.', 'a\\b']) {
        const result: ManifestResult = parsePluginManifest(
          manifest({
            contributes: {
              versionControl: [versionControl({ markers: [name], metadataDirectories: [name] })],
            },
          }),
        );
        expect(paths(result)).toEqual(
          expect.arrayContaining([
            'contributes.versionControl[0].markers',
            'contributes.versionControl[0].metadataDirectories',
          ]),
        );
      }
    });

    it('refuses an unknown capability rather than one that would never be offered', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            versionControl: [versionControl({ capabilities: ['stash', 'teleport'] })],
          },
        }),
      );
      expect(paths(result)).toContain('contributes.versionControl[0].capabilities');
    });

    it('refuses an unknown executable mode', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: { versionControl: [versionControl({ executableModes: ['downloaded'] })] },
        }),
      );
      expect(paths(result)).toContain('contributes.versionControl[0].executableModes');
    });
  });

  describe('hosting contributions', () => {
    /**
     * Builds a well-formed hosting contribution, modelled on the GitHub plugin to come (#820), which
     * tests then break in one place at a time.
     * @param overrides Fields to replace on the contribution.
     * @returns Returns the contribution as untrusted JSON would arrive.
     */
    function hosting(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        id: 'github',
        displayName: 'GitHub',
        hosts: ['github.com', 'ghe.example.com:8443'],
        capabilities: ['pullRequests', 'issues', 'ciRuns', 'ciRerun', 'ciCancel', 'agentTools'],
        authModes: ['cli', 'studio'],
        command: { kind: 'node' },
        ...overrides,
      };
    }

    it('accepts a code host contributed alone', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { hosting: [hosting()] } }),
      );
      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.hosting?.[0]).toMatchObject({
        id: 'github',
        priority: 100,
        hosts: ['github.com', 'ghe.example.com:8443'],
        capabilities: ['pullRequests', 'issues', 'ciRuns', 'ciRerun', 'ciCancel', 'agentTools'],
        authModes: ['cli', 'studio'],
      });
    });

    it('defaults the optional lists to empty', () => {
      const entry: Record<string, unknown> = hosting();
      delete entry['capabilities'];
      delete entry['authModes'];
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { hosting: [entry] } }),
      );
      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.hosting?.[0]).toMatchObject({
        capabilities: [],
        authModes: [],
        commandLineTools: [],
      });
    });

    it('reads the hosts command-line tools as bare command names (#853)', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ contributes: { hosting: [hosting({ commandLineTools: ['gh', 'glab'] })] } }),
      );
      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.hosting?.[0].commandLineTools).toEqual(['gh', 'glab']);
    });

    it('refuses a command-line tool given as a path, a fragment or not a string', () => {
      // Studio matches these against the commands an agent runs: a path would never match, and a
      // fragment with spaces or shell characters would match too much.
      for (const tool of ['/usr/bin/gh', 'gh issue', 'gh;rm', '', 7]) {
        const result: ManifestResult = parsePluginManifest(
          manifest({ contributes: { hosting: [hosting({ commandLineTools: [tool] })] } }),
        );
        expect(paths(result)).toContain('contributes.hosting[0].commandLineTools');
      }
    });

    it('refuses a contribution serving no host, since it could never claim a repository', () => {
      for (const hosts of [undefined, []]) {
        const result: ManifestResult = parsePluginManifest(
          manifest({ contributes: { hosting: [hosting({ hosts })] } }),
        );
        expect(paths(result)).toContain('contributes.hosting[0].hosts');
      }
    });

    it('refuses a host that is not a lowercase host name', () => {
      // Remotes are matched lowercased, so `GitHub.com` would silently never match.
      for (const host of ['GitHub.com', 'https://github.com', 'github.com/org', '', 'a b']) {
        const result: ManifestResult = parsePluginManifest(
          manifest({ contributes: { hosting: [hosting({ hosts: [host] })] } }),
        );
        expect(paths(result)).toContain('contributes.hosting[0].hosts');
      }
    });

    it('refuses an unknown capability or sign-in mode', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({
          contributes: {
            hosting: [hosting({ capabilities: ['issues', 'teleport'], authModes: ['oauth'] })],
          },
        }),
      );
      expect(paths(result)).toEqual(
        expect.arrayContaining([
          'contributes.hosting[0].capabilities',
          'contributes.hosting[0].authModes',
        ]),
      );
    });
  });

  describe('describes the real catalogue', () => {
    // The format is only worth having if it can describe plugins that actually exist. These are the
    // live recipes Studio installs from, not fixtures written to pass: the two whose descriptors still
    // need code to resolve, and every entry of the curated index Studio ships.
    const REAL: readonly {
      id: string;
      provision: ArchiveProvision;
      command: 'executable' | 'node';
    }[] = [
      { id: 'typescript-language-server', provision: TYPESCRIPT_SERVER_PROVISION, command: 'node' },
      { id: 'clangd', provision: CLANGD_PROVISION, command: 'executable' },
    ];

    for (const entry of REAL) {
      it(`acceptsAManifestFor_${entry.id}`, () => {
        const result: ManifestResult = parsePluginManifest({
          id: entry.id,
          name: entry.id,
          description: 'A real catalogue entry.',
          version: entry.provision.version,
          apiVersion: PLUGIN_API_VERSION,
          provision: { kind: 'archive', downloads: entry.provision.downloads },
          contributes: {
            languageServers: [
              {
                id: entry.id,
                displayName: entry.id,
                languages: ['python'],
                command: { kind: entry.command },
              },
            ],
          },
        });

        expect(result.errors).toEqual([]);
        expect(result.manifest).not.toBeNull();
      });
    }

    for (const entry of CURATED_PLUGINS.plugins) {
      it(`acceptsTheShippedIndexEntryFor_${(entry as { id: string }).id}`, () => {
        // The index Studio compiles in has to validate against the validator Studio reads it with.
        // A typo here would otherwise be a plugin that silently disappears from the manager.
        const result: ManifestResult = parsePluginManifest(entry);

        expect(result.errors).toEqual([]);
        expect(result.manifest).not.toBeNull();
      });
    }
  });

  describe('API compatibility', () => {
    it('acceptsTheExactVersionTheBuildImplements', () => {
      expect(isApiCompatible('1.2.3', '1.2.3')).toBe(true);
    });

    it('theNpmKindArrivedIn_1_2_0', () => {
      // The bump is the promise. A build implementing 1.1.0 has never heard of an npm provision, so it
      // must decline the whole manifest rather than parse the parts it recognises and install a plugin
      // that half works.
      expect(isApiCompatible('1.2.0', '1.1.0')).toBe(false);
      expect(isApiCompatible('1.2.0', PLUGIN_API_VERSION)).toBe(true);
    });

    it('everyArchiveManifestStillMeansWhatItMeant', () => {
      // The evidence that 1.2.0 only adds: a 1.1.0 manifest, unchanged, still validates against the
      // build that implements 1.2.0.
      const result: ManifestResult = parsePluginManifest(manifest({ apiVersion: '1.1.0' }));

      expect(result.errors).toEqual([]);
      expect(result.manifest?.provision.kind).toBe('archive');
    });

    it('acceptsAnOlderMinorOrPatch', () => {
      // Older minors are the whole point of a minor: a plugin written against less of the API still
      // works against more of it.
      expect(isApiCompatible('1.0.0', '1.4.2')).toBe(true);
      expect(isApiCompatible('1.4.0', '1.4.2')).toBe(true);
    });

    it('refusesANewerMinorOrPatch', () => {
      // The plugin may use contribution points this build has never heard of; dropping them silently
      // would install something that half works.
      expect(isApiCompatible('1.5.0', '1.4.2')).toBe(false);
      expect(isApiCompatible('1.4.3', '1.4.2')).toBe(false);
    });

    it('refusesADifferentMajorInEitherDirection', () => {
      // A major bump is how we say the same field means something new.
      expect(isApiCompatible('2.0.0', '1.4.2')).toBe(false);
      expect(isApiCompatible('1.9.9', '2.0.0')).toBe(false);
    });

    it('refusesAnythingThatIsNotAPlainSemver', () => {
      expect(isApiCompatible('1', '1.0.0')).toBe(false);
      expect(isApiCompatible('1.0', '1.0.0')).toBe(false);
      expect(isApiCompatible(1, '1.0.0')).toBe(false);
      expect(isApiCompatible('^1.0.0', '1.0.0')).toBe(false);
      expect(isApiCompatible(undefined, '1.0.0')).toBe(false);
    });

    it('refusesAManifestBuiltForAFutureMajor', () => {
      const result: ManifestResult = parsePluginManifest(manifest({ apiVersion: '2.0.0' }));

      expect(result.manifest).toBeNull();
      expect(paths(result)).toEqual(['apiVersion']);
    });

    it('judgesTheApiAgainstAnOlderBuild_whenAskedTo', () => {
      // How the curated index asks what an older build would accept (#1467).
      const written: Record<string, unknown> = manifest({ apiVersion: '1.20.0' });

      expect(parsePluginManifest(written, '1.20.0').manifest?.apiVersion).toBe('1.20.0');
      expect(paths(parsePluginManifest(written, '1.19.0'))).toEqual(['apiVersion']);
      expect(parsePluginManifest(written, '1.19.0').errors[0].message).toContain('1.19.0');
    });
  });

  describe('runtime prerequisites', () => {
    it('acceptsARequirementFromTheKnownRuntimes', () => {
      // This is what makes the Java-family servers describable: the manifest declares that a JDK is
      // needed, without saying how to find one.
      const result: ManifestResult = parsePluginManifest(
        manifest({ requires: [{ runtime: 'java', minimumVersion: '21' }] }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.requires).toEqual([{ runtime: 'java', minimumVersion: '21' }]);
    });

    it('acceptsARequirementWithNoMinimumVersion', () => {
      const result: ManifestResult = parsePluginManifest(
        manifest({ requires: [{ runtime: 'go' }] }),
      );

      expect(result.errors).toEqual([]);
      expect(result.manifest?.requires[0]?.minimumVersion).toBeUndefined();
    });

    it('defaultsToRequiringNothing', () => {
      expect(parsePluginManifest(manifest()).manifest?.requires).toEqual([]);
    });

    it('refusesARuntimeStudioCannotDetect', () => {
      // Detection is code. A manifest may declare a prerequisite from the known list; it may not invent
      // one, because inventing one would mean shipping the code that finds it.
      const result: ManifestResult = parsePluginManifest(
        manifest({ requires: [{ runtime: 'haskell' }] }),
      );

      expect(result.manifest).toBeNull();
      expect(paths(result)).toContain('requires[0].runtime');
    });

    it('refusesAMalformedRequirement', () => {
      expect(parsePluginManifest(manifest({ requires: 'java' })).manifest).toBeNull();
      expect(
        parsePluginManifest(manifest({ requires: [{ runtime: 'java', minimumVersion: 21 }] }))
          .manifest,
      ).toBeNull();
    });
  });
});

describe('language server settings (1.21.0, #1204)', () => {
  /**
   * Builds a manifest whose server declares the given settings fields.
   * @param fields The fields to add to the server.
   * @returns Returns the parse result.
   */
  function withServer(fields: Record<string, unknown>): ManifestResult {
    return parsePluginManifest({
      ...manifest(),
      id: 'yaml-language-server',
      contributes: {
        languageServers: [
          {
            id: 'yaml-language-server',
            displayName: 'YAML Language Server',
            languages: ['yaml'],
            command: { kind: 'node' },
            ...fields,
          },
        ],
      },
    });
  }

  it('acceptsSettings_andHowTheServerTakesThem', () => {
    const result: ManifestResult = withServer({
      settings: [
        {
          section: 'yaml.validate',
          label: 'Validate',
          description: 'Check YAML against its schema.',
          default: true,
        },
        {
          section: 'yaml.format.proseWrap',
          label: 'Wrap prose',
          description: 'How prose is wrapped.',
          default: 'preserve',
          options: [
            { value: 'preserve', label: 'Preserve' },
            { value: 'always', label: 'Always' },
          ],
          advanced: true,
          startupOnly: true,
        },
      ],
      settingsDelivery: {
        pull: true,
        push: ['yaml'],
        startup: { section: 'yaml', key: 'settings' },
      },
    });

    expect(result.errors).toEqual([]);
    expect(result.manifest?.contributes.languageServers?.[0]).toMatchObject({
      settings: [
        { section: 'yaml.validate', default: true },
        {
          section: 'yaml.format.proseWrap',
          options: [
            { value: 'preserve', label: 'Preserve' },
            { value: 'always', label: 'Always' },
          ],
          advanced: true,
          startupOnly: true,
        },
      ],
      settingsDelivery: {
        pull: true,
        push: ['yaml'],
        startup: { section: 'yaml', key: 'settings' },
      },
    });
  });

  it('leavesAServerThatDeclaresNone_withoutEither', () => {
    const server: unknown = withServer({}).manifest?.contributes.languageServers?.[0];

    expect(server).not.toHaveProperty('settings');
    expect(server).not.toHaveProperty('settingsDelivery');
    expect(server).not.toHaveProperty('initializationOptions');
  });

  describe('a lens switch (1.33.0, #1537)', () => {
    /**
     * Parses one switch with the given lens fields, as a server serving YAML and JSON declares it.
     * @param fields The fields to add to the setting.
     * @returns Returns the parse result.
     */
    function lensSwitch(fields: Record<string, unknown>): ManifestResult {
      return withServer({
        languages: ['yaml', 'json'],
        settings: [
          {
            section: 'yaml.codeLens.references',
            label: 'Reference Counts',
            description: 'd',
            default: false,
            ...fields,
          },
        ],
      });
    }

    it('keepsItsKind_andTheLanguageItIsFor', () => {
      const result: ManifestResult = lensSwitch({ lensKind: 'references', lensLanguage: 'json' });

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.languageServers?.[0]?.settings?.[0]).toMatchObject({
        lensKind: 'references',
        lensLanguage: 'json',
      });
    });

    it('keepsAChoicesValuesForOnAndOff', () => {
      const result: ManifestResult = lensSwitch({
        lensKind: 'implementations',
        default: 'none',
        options: [
          { value: 'none', label: 'Off' },
          { value: 'all', label: 'All' },
        ],
        lensValues: { on: 'all', off: 'none' },
      });

      expect(result.errors).toEqual([]);
      expect(result.manifest?.contributes.languageServers?.[0]?.settings?.[0]).toMatchObject({
        lensKind: 'implementations',
        lensValues: { on: 'all', off: 'none' },
      });
    });

    it('ignoresWhatItDoesNotDescribe_ratherThanRefusingIt', () => {
      // Ignored before 1.33.0, so a manifest may carry the fields in a shape of its own.
      const setting: (fields: Record<string, unknown>) => unknown = (
        fields: Record<string, unknown>,
      ): unknown => {
        const result: ManifestResult = lensSwitch(fields);
        expect(result.errors).toEqual([]);
        return result.manifest?.contributes.languageServers?.[0]?.settings?.[0];
      };

      expect(setting({ lensKind: 'runs' })).not.toHaveProperty('lensKind');
      expect(setting({ lensKind: 'tests', default: 'on' })).not.toHaveProperty('lensKind');
      expect(
        setting({ lensKind: 'tests', options: [{ value: true, label: 'On' }] }),
      ).not.toHaveProperty('lensKind');
      expect(setting({ lensLanguage: 'json' })).not.toHaveProperty('lensLanguage');
      expect(
        setting({
          lensKind: 'implementations',
          default: 'none',
          options: [{ value: 'none', label: 'Off' }],
          lensValues: { on: 'all', off: 'none' },
        }),
      ).not.toHaveProperty('lensKind');
      const elsewhere: unknown = setting({ lensKind: 'tests', lensLanguage: 'toml' });
      expect(elsewhere).toMatchObject({ lensKind: 'tests' });
      expect(elsewhere).not.toHaveProperty('lensLanguage');
    });
  });

  it('refusesAMalformedSetting_orDelivery', () => {
    const paths: (fields: Record<string, unknown>) => string[] = (
      fields: Record<string, unknown>,
    ): string[] => withServer(fields).errors.map((error: ManifestError): string => error.path);
    const base: Record<string, unknown> = {
      section: 'yaml.validate',
      label: 'Validate',
      description: 'd',
      default: true,
    };

    expect(paths({ settings: [{ ...base, section: 'yaml..validate' }] })).toEqual([
      'contributes.languageServers[0].settings[0].section',
    ]);
    expect(paths({ settings: [{ ...base, default: 3 }] })).toEqual([
      'contributes.languageServers[0].settings[0].default',
    ]);
    expect(paths({ settings: [{ ...base, options: [] }] })).toEqual([
      'contributes.languageServers[0].settings[0].options',
    ]);
    expect(paths({ settings: [{ ...base, startupOnly: 'yes' }] })).toEqual([
      'contributes.languageServers[0].settings[0].startupOnly',
    ]);
    expect(paths({ settingsDelivery: { push: 'yaml' } })).toEqual([
      'contributes.languageServers[0].settingsDelivery.push',
    ]);
    expect(paths({ initializationOptions: 'yes' })).toEqual([
      'contributes.languageServers[0].initializationOptions',
    ]);
    expect(
      paths({ settingsDelivery: { arguments: [{ section: 'yaml.x', flag: 'not an option' }] } }),
    ).toEqual(['contributes.languageServers[0].settingsDelivery.arguments[0].flag']);
    expect(paths({ settingsDelivery: { arguments: [{ flag: '--x' }] } })).toEqual([
      'contributes.languageServers[0].settingsDelivery.arguments[0].section',
    ]);
    expect(paths({ settingsDelivery: { pull: 'no', startup: { key: 'x' } } })).toEqual([
      'contributes.languageServers[0].settingsDelivery.pull',
      'contributes.languageServers[0].settingsDelivery.startup.section',
    ]);
  });
});

describe('grammars (1.34.0, #765)', () => {
  /**
   * Builds a manifest that contributes only the given grammars.
   * @param grammars The grammar entries.
   * @returns Returns the parse result.
   */
  function withGrammars(...grammars: readonly Record<string, unknown>[]): ManifestResult {
    return parsePluginManifest({
      ...manifest(),
      id: 'stylesheet-grammars',
      contributes: { grammars },
    });
  }

  it('acceptsAPluginThatContributesNothingButAGrammar', () => {
    const result: ManifestResult = withGrammars(
      { language: 'less', extensions: ['.less'], grammar: 'grammars/less.monarch.json' },
      {
        language: 'sass',
        extensions: ['.sass'],
        grammar: 'grammars/sass.json',
        displayName: 'Sass',
      },
    );

    expect(result.errors).toEqual([]);
    expect(result.manifest?.contributes.grammars).toEqual([
      { language: 'less', extensions: ['.less'], grammar: 'grammars/less.monarch.json' },
      {
        language: 'sass',
        extensions: ['.sass'],
        grammar: 'grammars/sass.json',
        displayName: 'Sass',
      },
    ]);
  });

  it('takesNoEndings_asRecolouringALanguageStudioAlreadyOpens', () => {
    expect(
      withGrammars({ language: 'css', grammar: 'css.json' }).manifest?.contributes.grammars,
    ).toEqual([{ language: 'css', extensions: [], grammar: 'css.json' }]);
  });

  it('leavesGrammarsOut_ofAManifestThatContributesNone', () => {
    expect(parsePluginManifest(manifest()).manifest?.contributes).not.toHaveProperty('grammars');
  });

  it('refusesAnEntryThatIsNotWhatItDescribes_reportingEveryField', () => {
    const result: ManifestResult = withGrammars({
      language: 'Less!',
      extensions: ['less', '.LESS'],
      grammar: '../outside.json',
      displayName: '',
    });

    expect(result.manifest).toBeNull();
    expect(result.errors.map((error: ManifestError): string => error.path)).toEqual([
      'contributes.grammars[0].language',
      'contributes.grammars[0].extensions',
      'contributes.grammars[0].grammar',
      'contributes.grammars[0].displayName',
      // Nothing valid is left to contribute.
      'contributes',
    ]);
  });

  it('refusesAnEntryNamingNoGrammarFile_orAnAbsoluteOne', () => {
    expect(
      withGrammars({ language: 'less' }, { language: 'css', grammar: '/etc/css.json' }).errors.map(
        (error: ManifestError): string => error.path,
      ),
    ).toEqual([
      'contributes.grammars[0].grammar',
      'contributes.grammars[1].grammar',
      'contributes',
    ]);
  });

  it('refusesAGrammarForPlainText_whichStudioReserves', () => {
    expect(withGrammars({ language: 'plaintext', grammar: 'a.json' }).errors[0]).toEqual({
      path: 'contributes.grammars[0].language',
      message: 'cannot be plaintext, which Studio reserves',
    });
  });

  it('refusesTwoGrammarsForOneLanguage_inOnePlugin', () => {
    const result: ManifestResult = withGrammars(
      { language: 'less', grammar: 'a.json' },
      { language: 'less', grammar: 'b.json' },
    );

    expect(result.errors).toEqual([
      {
        path: 'contributes.grammars[1].language',
        message: "repeats 'less', which another grammar colours",
      },
    ]);
  });

  it('isRefusedByABuildThatPredatesIt', () => {
    expect(
      parsePluginManifest(
        { ...manifest(), contributes: { grammars: [{ language: 'less', grammar: 'a.json' }] } },
        '1.33.0',
      ).manifest,
    ).toBeNull();
  });
});
