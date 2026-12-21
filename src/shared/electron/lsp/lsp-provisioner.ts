import { app } from 'electron';
import { Launcher, launchStudioOwned } from '../process/launch';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readdirSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { logger } from '../logger';
import { ArchiveProvision } from '../provisioning/archive-provision';
import {
  ArchiveProvisioner,
  isComplete,
  markComplete,
  installedVersions,
  pruneVersions,
} from '../provisioning/archive-provisioner';
import { LockfileProvision } from '../provisioning/lockfile-provision';
import { LockfileProvisioner } from '../provisioning/lockfile-provisioner';
import { tarProgram } from '../provisioning/tar-program';
import { bundledLockfile } from '../contributions/plugins/bundled-lockfiles';

/**
 * Starts this file's programs: Studio's own, which act on no repository (#1504).
 */
const launch: Launcher = launchStudioOwned('server-provisioning');

/**
 * Runs a child process and resolves with its standard output and error, used for the lightweight
 * version probes the provisioner performs.
 */
const execFileAsync: (
  file: string,
  args: readonly string[],
  options?: { env?: NodeJS.ProcessEnv; maxBuffer?: number },
) => Promise<{ stdout: string; stderr: string }> = promisify(launch.execFile);

/**
 * Holds the pinned Eclipse JDT Language Server version. The distribution is pinned (rather than a
 * moving snapshot) so every machine provisions the same, verified server; bumping it re-downloads
 * into a fresh version-scoped directory.
 */
export const JDTLS_VERSION: string = '1.58.0';

/**
 * Holds the URL of the pinned Eclipse JDT Language Server distribution.
 */
const JDTLS_URL: string =
  'https://download.eclipse.org/jdtls/milestones/1.58.0/jdt-language-server-1.58.0-202604151538.tar.gz';

/**
 * Holds the expected SHA-256 of the pinned distribution. The download is verified against this before
 * it is extracted, so a corrupted or tampered archive of executable code is never run.
 */
export const JDTLS_SHA256: string =
  '2a5bbe55ec91b4325392050dc422cead3220a2459b3766be35e1fff45b4a50d9';

/**
 * Holds the lowest Java major version the downloaded language server can run on.
 */
const MINIMUM_JAVA_VERSION: number = 21;

/**
 * How long a server download may go without a byte before it is given up on. Measured from the last
 * byte rather than the start: these archives run to hundreds of megabytes, and a slow link that keeps
 * moving must be left to finish, while a connection that has gone quiet never will.
 */
export const DOWNLOAD_STALL_MS: number = 60_000;

/**
 * Holds the pinned version of the Roslyn C# language server (`Microsoft.CodeAnalysis.LanguageServer`,
 * the same engine the open-source vscode-csharp extension uses), as Microsoft publishes it on nuget.org
 * in the `roslyn-language-server.<rid>` packages. The distribution is pinned so every machine
 * provisions the same server; bumping it downloads into a fresh, version-scoped directory, and a
 * machine that has an older version keeps using it until the user updates the plugin (#1135).
 *
 * ⛔ Bump it as a step of the release recipe, after `scripts/probe-roslyn.mjs` on a fixture solution,
 * and update {@link ROSLYN_SHA512} from the nuget.org catalog in the same change. These are versions,
 * not decimals: 5.13 is nine minor releases after 5.4.
 */
export const ROSLYN_VERSION: string = '5.13.0-1.26514.10';

/**
 * Holds the NuGet flat-container base URL the Roslyn server is fetched from. A package is fetched from
 * `<base>/<id>/<version>/<id>.<version>.nupkg`, where the id is lower-cased; a `.nupkg` is a plain zip.
 *
 * nuget.org, not the internal `vs-impl` Azure DevOps feed the server came from until 5.4: that feed is
 * not a public contract and stopped publishing usable builds; nuget.org is where Microsoft ships the
 * server for every editor that is not Visual Studio.
 */
const ROSLYN_FEED: string = 'https://api.nuget.org/v3-flatcontainer';

/**
 * Holds the SHA-512 (base64, as the nuget.org catalog publishes it) of each pinned platform package.
 * A download is verified against this before it is extracted, so a corrupted or substituted package of
 * executable code is never run.
 */
export const ROSLYN_SHA512: Readonly<Record<string, string>> = {
  'osx-x64':
    'KtsZpvvq7t8KU0l+yFZaDhXx3MEnACjTan7I4e/QxC4HI165spiAVP3TO1dB/Eb7rfYTPQ89rbDnOiO08TAyyA==',
  'osx-arm64':
    '2Jb1K/zED//VPVrZQMk9TdYxKAPVpYFdQWyR5quBkwlDfOTfmmvOJUpvyknSn5gEvOhDxUaC8Jvw2mBhl2SOsw==',
  'linux-x64':
    'hiECk5jwtKqn8RvClv355qJL/wCiT5z1CjWza/99wgKJj0oZ/drlKD8LVYQ7zKM3gPVC4tFXbA+SfQ7PzQlzPw==',
  'linux-arm64':
    'kj87Xl6/ctaL70mM+q7X3FHuJ4fjrK0lr1H9usa2EAxF/asM8Sya3GmXiIcExCE/iqhNkcOvYKJhXc6ghdvtNw==',
  'win-x64':
    '+bE9gCtusnlR0SVlFdfc0remupBvkNf8y2NKNp7CrCDEfbZMgCfucEMyQ/c56BxxmVy8nKDxnYpL5KnziLWo1Q==',
  'win-arm64':
    'zZd+KlY+3TS8xXd9VNWZ0DRmutD/LaFyEODgHriBo7zLWEniyQVCUqFqCmJPoADzKkgLDxE3rLyWRaG60Mqqnw==',
};

/**
 * Lists where a Roslyn package keeps its server apphost, relative to the version's install directory,
 * newest layout first: nuget.org's `roslyn-language-server.<rid>` puts it under `tools/net10.0/<rid>`,
 * the `vs-impl` packages Studio installed up to 5.4 under `content/LanguageServer/<rid>`. Both are
 * read, so an install from before the move keeps working until it is updated.
 * @param rid The .NET runtime identifier.
 * @param windows Whether the apphost has an `.exe` suffix.
 * @returns Returns the candidate relative paths.
 */
export function roslynBinaryCandidates(rid: string, windows: boolean): readonly string[] {
  const executable: string = windows
    ? 'Microsoft.CodeAnalysis.LanguageServer.exe'
    : 'Microsoft.CodeAnalysis.LanguageServer';
  return [
    path.join(rid, 'tools', 'net10.0', rid, executable),
    path.join(rid, 'content', 'LanguageServer', rid, executable),
  ];
}

/**
 * Orders two Roslyn package versions (`5.13.0-1.26514.10`), oldest first. Each dot-separated part is
 * compared as a whole number — 5.13 is newer than 5.4 — and a release sorts after its prereleases.
 * @param left One version.
 * @param right The other.
 * @returns Returns a negative number, zero, or a positive number as `left` is older, the same, or newer.
 */
export function compareRoslynVersions(left: string, right: string): number {
  const a: ParsedVersion = parseVersion(left);
  const b: ParsedVersion = parseVersion(right);
  const main: number = compareNumberParts(a.main, b.main);
  if (main !== 0) {
    return main;
  }
  if (a.pre === null || b.pre === null) {
    return a.pre === b.pre ? 0 : a.pre === null ? 1 : -1;
  }
  return compareNumberParts(a.pre, b.pre);
}

/**
 * A version split into its release numbers and, when it is a prerelease, its prerelease numbers.
 */
interface ParsedVersion {
  /**
   * Gets the release numbers (`5.13.0` → 5, 13, 0).
   */
  readonly main: readonly number[];

  /**
   * Gets the prerelease numbers (`1.26514.10`), or null for a release.
   */
  readonly pre: readonly number[] | null;
}

/**
 * Splits a version into its numbers.
 * @param version The version (`5.13.0-1.26514.10`).
 * @returns Returns the parsed version.
 */
function parseVersion(version: string): ParsedVersion {
  const dash: number = version.indexOf('-');
  const numbers: (part: string) => number[] = (part: string): number[] =>
    part.split('.').map((piece: string): number => Number.parseInt(piece, 10) || 0);
  return dash === -1
    ? { main: numbers(version), pre: null }
    : { main: numbers(version.slice(0, dash)), pre: numbers(version.slice(dash + 1)) };
}

/**
 * Compares two lists of version numbers part by part, a missing part counting as zero.
 * @param left One list.
 * @param right The other.
 * @returns Returns the first non-zero difference, or zero when they are equal.
 */
function compareNumberParts(left: readonly number[], right: readonly number[]): number {
  for (let index: number = 0; index < Math.max(left.length, right.length); index++) {
    const difference: number = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * Holds the pinned version of the Kotlin language server (`fwcd/kotlin-language-server`). The
 * distribution is pinned so every machine provisions the same, verified server; bumping it downloads
 * into a fresh, version-scoped directory.
 */
export const KOTLIN_LS_VERSION: string = '1.3.13';

/**
 * Holds the URL of the pinned Kotlin language server distribution (its GitHub release `server.zip`).
 */
const KOTLIN_LS_URL: string =
  'https://github.com/fwcd/kotlin-language-server/releases/download/1.3.13/server.zip';

/**
 * Holds the expected SHA-256 of the pinned Kotlin server distribution. The download is verified against
 * this before it is extracted, so a corrupted or tampered archive of executable code is never run.
 */
export const KOTLIN_LS_SHA256: string =
  '4fe7d71d087b307c7869036171bd9d8c6a4284cd7c25b89098b0a24eb2d9b6d2';

/**
 * Holds the pinned version of the Go language server (gopls). gopls publishes no prebuilt binaries, so
 * it is built from source with the detected Go toolchain (`go install`) — pinned so every machine
 * provisions the same server.
 */
export const GOPLS_VERSION: string = 'v0.24.0';

/**
 * Bounds the buffered output of the `go install` and version probes, generous so a verbose build is not
 * truncated.
 */
const GO_BUILD_BUFFER: number = 64 * 1024 * 1024;

/**
 * Holds the lowest .NET SDK major version the Roslyn server needs. Its apphost is framework-dependent
 * (it does not bundle a runtime), and project loading runs design-time builds through the SDK's
 * MSBuild, so an SDK of at least this major must be installed.
 */
const MINIMUM_DOTNET_SDK_VERSION: number = 10;

/**
 * Matches the version reported by `java -version`, capturing the major component (and, for legacy
 * `1.x` strings, the second component that carries the real major).
 */
const JAVA_VERSION_PATTERN: RegExp = /version "(\d+)(?:\.(\d+))?/;

/**
 * Describes an installed Eclipse JDT Language Server: the launcher JAR and the platform configuration
 * directory needed to start it.
 */
export interface JdtlsInstall {
  /**
   * Gets the absolute path of the Equinox launcher JAR.
   */
  readonly launcherJar: string;

  /**
   * Gets the absolute path of the platform-specific configuration directory.
   */
  readonly configDir: string;
}

/**
 * Provisions external (non-npm) language servers and detects the runtimes they need. It downloads and
 * caches the Eclipse JDT Language Server under the user-data directory and locates a suitable Java
 * runtime, degrading to null when a runtime is missing or a download fails so the caller can leave the
 * language unsupported rather than failing hard.
 */
export class LspProvisioner {
  /**
   * Caches the detected Java executable lookup, so detection runs once per session.
   */
  private jdkProbe: Promise<string | null> | null = null;

  /**
   * Caches the in-flight or completed JDT.LS installation, so it is downloaded at most once.
   */
  private jdtlsProvision: Promise<JdtlsInstall | null> | null = null;

  /**
   * Caches the detected .NET executable lookup, so detection runs once per session.
   */
  private dotnetProbe: Promise<string | null> | null = null;

  /**
   * Caches the in-flight or completed Roslyn server download, so it is downloaded at most once.
   */
  private roslynProvision: Promise<string | null> | null = null;

  /**
   * Caches the in-flight or completed Kotlin server download, so it is downloaded at most once.
   */
  private kotlinProvision: Promise<string | null> | null = null;

  /**
   * Caches the detected Go executable lookup, so detection runs once per session.
   */
  private goProbe: Promise<string | null> | null = null;

  /**
   * Caches the in-flight or completed gopls build, so it is built at most once.
   */
  private goplsProvision: Promise<string | null> | null = null;

  /**
   * Caches the detected clangd executable lookup, so detection runs once per session.
   */
  private clangdProbe: Promise<string | null> | null = null;

  /**
   * Caches generic PATH executable lookups by binary and override, so each detection runs once per
   * session. Keyed rather than a single field because it serves every PATH-detected server.
   */
  private readonly executableProbes: Map<string, Promise<string | null>> = new Map<
    string,
    Promise<string | null>
  >();

  /**
   * Holds the shared archive provisioner, created on first use. Deliberately not a field initializer:
   * that would resolve the user-data directory when this class is constructed, which can be before the
   * `STUDIO_USER_DATA_DIR` seam has repointed it, and every install would land in the wrong place.
   */
  private archiveProvisioner: ArchiveProvisioner | null = null;

  /**
   * Gets the shared archive provisioner, rooted at the servers directory. Shared with the debug side,
   * so there is one implementation of fetching and running code from the internet rather than two.
   */
  private get archives(): ArchiveProvisioner {
    this.archiveProvisioner ??= new ArchiveProvisioner(this.serversRoot(), 'LspProvisioner');
    return this.archiveProvisioner;
  }

  /**
   * Holds the lockfile provisioner, constructed lazily for the same reason as the archive one.
   */
  private lockfileProvisioner: LockfileProvisioner | null = null;

  /**
   * Gets the shared lockfile provisioner, rooted alongside the archive installs.
   */
  private get trees(): LockfileProvisioner {
    this.lockfileProvisioner ??= new LockfileProvisioner(
      this.serversRoot(),
      'LspProvisioner',
      bundledLockfile,
    );
    return this.lockfileProvisioner;
  }

  /**
   * Detects a usable Java executable: the user's override when given, then the one under `JAVA_HOME`,
   * then `java` on the PATH, provided it reports a high enough version. The result is cached for the
   * session (the override is stable per launch).
   * @param override The user's configured Java executable, or null to auto-detect.
   * @returns Returns the Java executable to launch, or null when none is suitable.
   */
  public detectJava(override: string | null): Promise<string | null> {
    this.jdkProbe ??= this.probeJava(override);
    return this.jdkProbe;
  }

  /**
   * Ensures the Eclipse JDT Language Server is installed under the user-data directory, downloading
   * and extracting it on first use and reusing the cached copy thereafter. The work is shared across
   * concurrent callers; a failure is not remembered, so a retry after a network blip downloads again.
   * @returns Returns the installation, or null when it could not be provisioned.
   */
  public ensureJdtls(): Promise<JdtlsInstall | null> {
    this.jdtlsProvision ??= this.provisionJdtls().then(
      (install: JdtlsInstall | null): JdtlsInstall | null => {
        if (install === null) {
          this.jdtlsProvision = null;
        }
        return install;
      },
    );
    return this.jdtlsProvision;
  }

  /**
   * Detects a usable .NET executable backed by an SDK of at least {@link MINIMUM_DOTNET_SDK_VERSION}
   * (which the Roslyn C# server's apphost and design-time builds need): the user's override when given,
   * then `DOTNET_ROOT`, then `dotnet` on the PATH, then the platform's default install location. The
   * result is cached for the session.
   * @param override The user's configured .NET executable, or null to auto-detect.
   * @returns Returns the .NET executable to use, or null when none reports a recent-enough SDK.
   */
  public detectDotnet(override: string | null): Promise<string | null> {
    this.dotnetProbe ??= this.probeDotnet(override);
    return this.dotnetProbe;
  }

  /**
   * Ensures the **pinned** Roslyn C# language server is installed under the user-data directory,
   * downloading, verifying and extracting its platform package when it is not, and reusing it when it
   * is. This is the plugin's install and update action; nothing that merely *uses* the server calls it
   * (see {@link installedRoslyn}), so a pin moving in a Studio release downloads nothing until the user
   * chooses to update. The work is shared across concurrent callers; a failure is not remembered, so a
   * retry after a network blip downloads again.
   * @returns Returns the absolute path of the server apphost, or null when it could not be provisioned.
   */
  public ensureRoslyn(): Promise<string | null> {
    this.roslynProvision ??= this.provisionRoslyn().then((binary: string | null): string | null => {
      if (binary === null) {
        this.roslynProvision = null;
      }
      return binary;
    });
    return this.roslynProvision;
  }

  /**
   * Finds the Roslyn server already installed on this machine, without downloading anything: the
   * pinned version when it is there, otherwise the newest complete install of an older one. An older
   * install is what a machine has between a Studio release moving the pin and the user updating the
   * plugin — it keeps working, and the Plugin Manager offers the update (#1135).
   * @returns Returns the absolute path of the server apphost, or null when none is installed.
   */
  public installedRoslyn(): string | null {
    const rid: string | null = this.roslynRid();
    if (rid === null) {
      return null;
    }
    const root: string = path.join(this.serversRoot(), 'roslyn');
    let versions: string[];
    try {
      versions = readdirSync(root);
    } catch {
      return null;
    }
    const ordered: string[] = versions
      .filter((version: string): boolean => isComplete(path.join(root, version)))
      .sort((left: string, right: string): number => {
        if (left === ROSLYN_VERSION || right === ROSLYN_VERSION) {
          return left === ROSLYN_VERSION ? -1 : 1;
        }
        return compareRoslynVersions(right, left);
      });
    for (const version of ordered) {
      for (const candidate of roslynBinaryCandidates(rid, process.platform === 'win32')) {
        const binary: string = path.join(root, version, candidate);
        if (existsSync(binary)) {
          return binary;
        }
      }
    }
    return null;
  }

  /**
   * Removes every Roslyn install other than the pinned version, once the pinned version has installed
   * and verified, so an update replaces rather than accumulates (~70 MB a version).
   * @returns Returns a promise that resolves once older versions are gone.
   */
  public pruneRoslyn(): Promise<void> {
    return pruneVersions(this.serversRoot(), 'roslyn', ROSLYN_VERSION, 'LspProvisioner');
  }

  /**
   * Ensures the Kotlin language server is installed under the user-data directory, downloading and
   * extracting it on first use and reusing the cached copy thereafter. The work is shared across
   * concurrent callers; a failure is not remembered, so a retry after a network blip downloads again.
   * @returns Returns the absolute path of the launcher script, or null when it could not be provisioned.
   */
  public ensureKotlin(): Promise<string | null> {
    this.kotlinProvision ??= this.provisionKotlin().then(
      (launcher: string | null): string | null => {
        if (launcher === null) {
          this.kotlinProvision = null;
        }
        return launcher;
      },
    );
    return this.kotlinProvision;
  }

  /**
   * Detects a usable Go executable (needed both to build and to run gopls): the user's override when
   * given, then the one under `GOROOT`, then `go` on the PATH, then the platform's usual install
   * locations. The result is cached for the session.
   * @param override The user's configured Go executable, or null to auto-detect.
   * @returns Returns the Go executable, or null when none is found.
   */
  public detectGo(override: string | null): Promise<string | null> {
    this.goProbe ??= this.probeGo(override);
    return this.goProbe;
  }

  /**
   * Ensures the Go language server (gopls) is built under the user-data directory, running `go install`
   * into a controlled GOBIN on first use and reusing the cached binary thereafter. The work is shared
   * across concurrent callers; a failure is not remembered, so a retry builds again.
   * @param go The Go executable used to build gopls.
   * @returns Returns the absolute path of the gopls binary, or null when it could not be built.
   */
  public ensureGopls(go: string): Promise<string | null> {
    this.goplsProvision ??= this.provisionGopls(go).then((binary: string | null): string | null => {
      if (binary === null) {
        this.goplsProvision = null;
      }
      return binary;
    });
    return this.goplsProvision;
  }

  /**
   * Detects a usable `clangd` executable (for C and C++): the user's override when given, then
   * `clangd` on the PATH, then the platform's usual install locations (Xcode Command Line Tools,
   * Homebrew LLVM, system LLVM). clangd is not downloaded; it ships with LLVM/Xcode. The result is
   * cached for the session.
   * @param override The user's configured clangd executable, or null to auto-detect.
   * @returns Returns the clangd executable to launch, or null when none is found.
   */
  public detectClangd(override: string | null): Promise<string | null> {
    this.clangdProbe ??= this.probeClangd(override);
    return this.clangdProbe;
  }

  /**
   * Detects an executable that is expected to be on the PATH (or at an explicit override), by running
   * it with `--version` and accepting it when it runs. This is the provisioning story for a server that
   * ships no pinned release asset the application can verify — it is offered, and is unavailable until
   * the user installs it — as opposed to the download-and-verify path the bundled servers take. The
   * result is cached per binary for the session.
   * @param binary The executable name to detect.
   * @param override The user's configured executable, tried first when given.
   * @returns Returns the executable to launch, or null when it is not installed.
   */
  public detectExecutable(binary: string, override: string | null = null): Promise<string | null> {
    const key: string = `${binary}::${override ?? ''}`;
    let probe: Promise<string | null> | undefined = this.executableProbes.get(key);
    if (probe === undefined) {
      probe = this.probeExecutable(binary, override);
      this.executableProbes.set(key, probe);
    }
    return probe;
  }

  /**
   * Probes for an executable without consulting the cache.
   * @param binary The executable name to detect.
   * @param override The user's configured executable, tried first when given.
   * @returns Returns the executable, or null when none runs.
   */
  private async probeExecutable(binary: string, override: string | null): Promise<string | null> {
    const candidates: string[] = [];
    if (override !== null && override.length > 0) {
      candidates.push(override);
    }
    candidates.push(process.platform === 'win32' ? `${binary}.exe` : binary);
    for (const candidate of candidates) {
      try {
        await execFileAsync(candidate, ['--version']);
        logger.debug('LspProvisioner', `Detected ${binary} at ${candidate}`);
        return candidate;
      } catch {
        // Not this candidate; fall through to the next.
      }
    }
    logger.debug('LspProvisioner', `Did not find ${binary} on the PATH`);
    return null;
  }

  /**
   * Installs a language server from a pinned, checksum-verified archive, or reuses the cached copy.
   * @param provision The provisioning recipe.
   * @returns Returns the entry point path, or null when the platform is unsupported or the download or
   * verification fails.
   */
  public ensureArchive(provision: ArchiveProvision): Promise<string | null> {
    return this.archives.ensure(provision);
  }

  /**
   * Gets whether a server's archive is installed, without downloading anything.
   * @param provision The provisioning recipe.
   * @returns Returns true when it is installed.
   */
  public isArchiveInstalled(provision: ArchiveProvision): boolean {
    return this.archives.isInstalled(provision);
  }

  /**
   * Gets the path an archive install produces, whether or not it is installed yet.
   * @param provision The provisioning recipe.
   * @returns Returns the entry point path, or null when the platform is unsupported.
   */
  public archiveTarget(provision: ArchiveProvision): string | null {
    return this.archives.targetOf(provision);
  }

  /**
   * Gets the directory an archive installs into on this platform, whether or not it is installed yet,
   * for a file in the payload other than its entry point (#765).
   * @param provision The provisioning recipe.
   * @returns Returns the install directory, or null when the platform is unsupported.
   */
  public archiveDirectory(provision: ArchiveProvision): string | null {
    return this.archives.directoryOf(provision);
  }

  /**
   * Removes an archive install.
   * @param provision The provisioning recipe.
   * @returns Returns a promise that resolves once the install is gone.
   */
  public removeArchive(provision: ArchiveProvision): Promise<void> {
    return this.archives.remove(provision);
  }

  /**
   * Installs a language server from a pinned lockfile naming an npm dependency tree, or reuses the
   * cached copy.
   * @param provision The provisioning recipe.
   * @returns Returns the entry point path, or null when the install failed.
   */
  public ensureTree(provision: LockfileProvision): Promise<string | null> {
    return this.trees.ensure(provision);
  }

  /**
   * Gets whether a server's tree is installed, without downloading anything.
   * @param provision The provisioning recipe.
   * @returns Returns true when it is installed.
   */
  public isTreeInstalled(provision: LockfileProvision): boolean {
    return this.trees.isInstalled(provision);
  }

  /**
   * Gets an entry point within a tree install, whether or not it is installed yet.
   * @param provision The provisioning recipe.
   * @param entryPoint The contribution's own entry point, or undefined to use the provision's.
   * @returns Returns the entry point path, or null when provisioning is disabled or none is named.
   */
  public treeTarget(provision: LockfileProvision, entryPoint?: string): string | null {
    return this.trees.targetOf(provision, entryPoint);
  }

  /**
   * Removes a tree install.
   * @param provision The provisioning recipe.
   * @returns Returns a promise that resolves once the install is gone.
   */
  public removeTree(provision: LockfileProvision): Promise<void> {
    return this.trees.remove(provision);
  }

  /**
   * Gets the directory a tree installs into, whether or not it is installed yet. Null only when
   * provisioning is disabled — a tree has no unsupported platform, since the lockfile's own `os` and
   * `cpu` fields decide per package what this machine gets.
   * @param provision The provisioning recipe.
   * @returns Returns the install directory, or null when provisioning is disabled.
   */
  public treeDirectory(provision: LockfileProvision): string | null {
    return this.trees.directoryOf(provision);
  }

  /**
   * Removes every install of a component except the version named. Called after that version has
   * installed and verified, so an update replaces the one it supersedes instead of piling up beside it.
   * @param id The component identifier.
   * @param keep The version to keep.
   * @returns Returns a promise that resolves once older versions are gone.
   */
  public pruneOtherVersions(id: string, keep: string): Promise<void> {
    return pruneVersions(this.serversRoot(), id, keep, 'LspProvisioner');
  }

  /**
   * Gets the versions of a plugin that are installed and complete, read from the layout on disk.
   * @param id The plugin identifier.
   * @returns Returns the installed versions, or nothing when none is.
   */
  public installedVersions(id: string): readonly string[] {
    return installedVersions(this.serversRoot(), id);
  }

  /**
   * Gets the private GOPATH gopls is built in. Kept out of the user's own GOPATH — building a tool
   * should not write into the caches their projects use — which also means it is Studio's to clean up.
   * @returns Returns the build-cache directory.
   */
  private goBuildCache(): string {
    return path.join(this.serversRoot(), 'go');
  }

  /**
   * Removes the private GOPATH gopls was built in. Uninstalling gopls removed the binary but left its
   * build cache behind — hundreds of megabytes of module downloads and compiled objects that nothing
   * would ever look at again.
   * @returns Returns a promise that resolves once the cache is gone.
   */
  public async removeGoBuildCache(): Promise<void> {
    const cache: string = this.goBuildCache();
    if (!existsSync(cache)) {
      return;
    }
    logger.info('LspProvisioner', `Removing the gopls build cache at ${cache}`);
    // Go writes its module cache read-only, directories included, and on POSIX unlinking needs write
    // permission on the *parent* directory — so a plain recursive remove fails partway through and
    // leaves most of the cache behind. Restore write permission across the tree first.
    if (process.platform !== 'win32') {
      await execFileAsync('chmod', ['-R', 'u+w', cache]).catch((): void => undefined);
    }
    await fs.rm(cache, { recursive: true, force: true });
  }

  /**
   * Gets whether a version-scoped install directory holds a *completed* install, without downloading
   * anything. The marker matters: an interrupted download leaves the directory behind, and a directory
   * on its own would report a half-installed server as ready and fail at the point of use.
   * @param segments The path segments of the install directory, relative to the servers root.
   * @returns Returns true when the install completed.
   */
  public isProvisioned(...segments: readonly string[]): boolean {
    return isComplete(path.join(this.serversRoot(), ...segments));
  }

  /**
   * Removes a version-scoped install directory from the managed servers root, for uninstalling a
   * plugin Studio downloaded. A directory that is not there is not an error — the end state is the
   * same either way.
   * @param segments The path segments of the install directory, relative to the servers root.
   * @returns Returns a promise that resolves once the directory is gone.
   */
  public async removeProvisioned(...segments: readonly string[]): Promise<void> {
    const directory: string = path.join(this.serversRoot(), ...segments);
    logger.info('LspProvisioner', `Removing provisioned directory ${directory}`);
    await fs.rm(directory, { recursive: true, force: true });
  }

  /**
   * Returns a writable, per-workspace data directory for a server, creating it when necessary. Each
   * workspace root gets its own directory so servers that keep project metadata do not collide.
   * @param serverId The server the data directory belongs to.
   * @param rootPath The workspace root the directory is scoped to.
   * @returns Returns the absolute data directory path.
   */
  public async dataDirectory(serverId: string, rootPath: string): Promise<string> {
    // Derive the directory from a hash of the whole root path: truncating the path's own bytes (as a
    // prefix) collides every workspace sharing a leading path segment onto one directory, which makes
    // a server such as jdtls discard and rebuild its cached workspace index on each launch.
    const key: string = createHash('sha256').update(rootPath).digest('hex').slice(0, 32);
    const directory: string = path.join(this.serversRoot(), `${serverId}-data`, key);
    await fs.mkdir(directory, { recursive: true });
    return directory;
  }

  /**
   * Probes for a usable Java executable without consulting the cache.
   * @param override The user's configured Java executable, tried first when given.
   * @returns Returns the Java executable, or null when none is suitable.
   */
  private async probeJava(override: string | null): Promise<string | null> {
    const home: string | undefined = process.env['JAVA_HOME'];
    const candidates: string[] = [];
    if (override !== null && override.length > 0) {
      candidates.push(override);
    }
    if (home !== undefined && home.length > 0) {
      candidates.push(path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'));
    }
    candidates.push('java');

    for (const candidate of candidates) {
      const version: number | null = await this.javaVersion(candidate);
      if (version !== null && version >= MINIMUM_JAVA_VERSION) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Reads a Java executable's major version by running it with `-version`.
   * @param executable The Java executable to probe.
   * @returns Returns the major version, or null when the executable cannot be run or parsed.
   */
  private async javaVersion(executable: string): Promise<number | null> {
    try {
      // `java -version` writes to stderr; the first line looks like `openjdk version "21.0.8"`.
      const { stderr }: { stderr: string } = await execFileAsync(executable, ['-version']);
      const match: RegExpExecArray | null = JAVA_VERSION_PATTERN.exec(stderr);
      if (match === null) {
        return null;
      }
      const major: number = Number(match[1]);
      // Legacy `1.x` version strings encode the real major in the second component (for example 1.8).
      return major === 1 && match[2] !== undefined ? Number(match[2]) : major;
    } catch {
      return null;
    }
  }

  /**
   * Probes for a usable .NET executable without consulting the cache.
   * @param override The user's configured .NET executable, tried first when given.
   * @returns Returns the .NET executable, or null when none reports an SDK.
   */
  private async probeDotnet(override: string | null): Promise<string | null> {
    const root: string | undefined = process.env['DOTNET_ROOT'];
    const exe: string = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
    const candidates: string[] = [];
    if (override !== null && override.length > 0) {
      candidates.push(override);
    }
    if (root !== undefined && root.length > 0) {
      candidates.push(path.join(root, exe));
    }
    candidates.push('dotnet');
    candidates.push(
      process.platform === 'win32'
        ? path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'dotnet', exe)
        : path.join('/usr/local/share/dotnet', exe),
    );

    for (const candidate of candidates) {
      if (await this.hasSdk(candidate, MINIMUM_DOTNET_SDK_VERSION)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Determines whether a .NET executable reports an installed SDK of at least a given major version.
   * @param executable The .NET executable to probe.
   * @param minMajor The lowest SDK major version that qualifies.
   * @returns Returns true when the executable runs and lists an SDK of at least that major version.
   */
  private async hasSdk(executable: string, minMajor: number): Promise<boolean> {
    try {
      const { stdout }: { stdout: string } = await execFileAsync(executable, ['--list-sdks']);
      // Each line looks like `10.0.100 [/usr/local/share/dotnet/sdk]`; the leading number is the major.
      return stdout.split('\n').some((line: string): boolean => {
        const match: RegExpExecArray | null = /^(\d+)\./.exec(line.trim());
        return match !== null && Number(match[1]) >= minMajor;
      });
    } catch {
      return false;
    }
  }

  /**
   * Probes for a usable clangd executable without consulting the cache.
   * @param override The user's configured clangd executable, tried first when given.
   * @returns Returns the clangd executable, or null when none is found.
   */
  private async probeClangd(override: string | null): Promise<string | null> {
    const candidates: string[] = [];
    if (override !== null && override.length > 0) {
      candidates.push(override);
    }
    candidates.push(process.platform === 'win32' ? 'clangd.exe' : 'clangd');
    if (process.platform === 'darwin') {
      candidates.push(
        '/usr/bin/clangd',
        '/Library/Developer/CommandLineTools/usr/bin/clangd',
        '/opt/homebrew/opt/llvm/bin/clangd',
        '/usr/local/opt/llvm/bin/clangd',
      );
    } else if (process.platform === 'win32') {
      candidates.push(
        path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'LLVM', 'bin', 'clangd.exe'),
      );
    } else {
      candidates.push('/usr/bin/clangd', '/usr/local/bin/clangd');
    }

    for (const candidate of candidates) {
      if (await this.runsClangd(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Determines whether a clangd executable runs and identifies itself.
   * @param executable The clangd executable to probe.
   * @returns Returns true when the executable runs and reports a clangd version.
   */
  private async runsClangd(executable: string): Promise<boolean> {
    try {
      const { stdout }: { stdout: string } = await execFileAsync(executable, ['--version']);
      return stdout.toLowerCase().includes('clangd');
    } catch {
      return false;
    }
  }

  /**
   * Downloads and extracts the Roslyn C# language server's platform-specific package under the
   * user-data directory, or reuses a cached copy.
   * @returns Returns the server apphost path, or null on failure (including an unsupported platform).
   */
  private async provisionRoslyn(): Promise<string | null> {
    const rid: string | null = this.roslynRid();
    if (rid === null) {
      logger.warn('LspProvisioner', 'Cannot provision Roslyn: unsupported platform');
      return null;
    }
    const expected: string | undefined = ROSLYN_SHA512[rid];
    if (expected === undefined) {
      logger.warn('LspProvisioner', `Cannot provision Roslyn: no pinned package for ${rid}`);
      return null;
    }
    // The marker goes on the version directory the probe and the uninstall use, not beside the binary.
    const versionDir: string = path.join(this.serversRoot(), 'roslyn', ROSLYN_VERSION);
    const installDir: string = path.join(versionDir, rid);
    const binary: string = path.join(
      versionDir,
      roslynBinaryCandidates(rid, process.platform === 'win32')[0],
    );
    const archive: string = path.join(installDir, 'server.nupkg');
    try {
      await this.clearInterruptedInstall(archive, versionDir);
      if (existsSync(binary)) {
        // Mark an install that predates the completion marker, so an existing, working server is not
        // reported as missing forever.
        await markComplete(versionDir);
        logger.debug('LspProvisioner', `Reusing cached Roslyn server at ${binary}`);
        return binary;
      }
      logger.info('LspProvisioner', `Downloading Roslyn server ${ROSLYN_VERSION} (${rid})`);
      await fs.mkdir(installDir, { recursive: true });
      const id: string = `roslyn-language-server.${rid}`;
      const url: string = `${ROSLYN_FEED}/${id}/${ROSLYN_VERSION}/${id}.${ROSLYN_VERSION}.nupkg`;
      await this.download(url, archive);
      const digest: string = await this.fileDigest(archive, 'sha512', 'base64');
      if (digest !== expected) {
        logger.error(
          'LspProvisioner',
          `Checksum mismatch for Roslyn ${ROSLYN_VERSION} (${rid}): expected ${expected}, got ${digest}`,
        );
        await fs.rm(versionDir, { recursive: true, force: true });
        return null;
      }
      await this.extractZip(archive, installDir);
      await fs.rm(archive, { force: true });
      if (!existsSync(binary)) {
        logger.warn('LspProvisioner', 'Extracted Roslyn package but the server binary is missing');
        return null;
      }
      // The extracted apphost is the native launcher but the zip does not carry its executable bit.
      if (process.platform !== 'win32') {
        await fs.chmod(binary, 0o755);
      }
      await markComplete(versionDir);
      logger.info('LspProvisioner', `Installed Roslyn server at ${binary}`);
      return binary;
    } catch (error: unknown) {
      logger.error('LspProvisioner', 'Failed to provision the Roslyn C# server', error);
      return null;
    }
  }

  /**
   * Resolves the .NET runtime identifier of the Roslyn server package for the current platform and
   * architecture. The `neutral` (runtime-less) package carries no apphost, so an unsupported platform
   * resolves to null rather than to it.
   * @returns Returns the runtime identifier (for example `osx-arm64`), or null when unsupported.
   */
  private roslynRid(): string | null {
    const arm: boolean = process.arch === 'arm64';
    if (process.platform === 'darwin') {
      return arm ? 'osx-arm64' : 'osx-x64';
    }
    if (process.platform === 'win32') {
      return arm ? 'win-arm64' : 'win-x64';
    }
    if (process.platform === 'linux') {
      return arm ? 'linux-arm64' : 'linux-x64';
    }
    return null;
  }

  /**
   * Extracts a zip archive (a `.nupkg` is a plain zip) into a directory, shelling out to the platform's
   * available extractor: `unzip` on macOS and Linux, `tar` (libarchive, which reads zips) on Windows.
   * @param archive The archive to extract.
   * @param destination The directory to extract into.
   * @returns Returns a promise that resolves once extraction completes.
   */
  private async extractZip(archive: string, destination: string): Promise<void> {
    if (process.platform === 'win32') {
      await execFileAsync(tarProgram(), ['-xf', archive, '-C', destination]);
    } else {
      await execFileAsync('unzip', ['-q', '-o', archive, '-d', destination]);
    }
  }

  /**
   * Downloads and extracts the language server, or reuses a cached copy.
   * @returns Returns the installation, or null on failure.
   */
  private async provisionJdtls(): Promise<JdtlsInstall | null> {
    const installDir: string = path.join(this.serversRoot(), 'jdtls', JDTLS_VERSION);
    const archive: string = path.join(installDir, 'jdtls.tar.gz');
    try {
      await this.clearInterruptedInstall(archive, installDir);
      const existing: JdtlsInstall | null = await this.readInstall(installDir);
      if (existing !== null) {
        // Mark an install that predates the completion marker, so an existing, working server is not
        // reported as missing forever.
        await markComplete(installDir);
        logger.debug('LspProvisioner', `Reusing cached JDT.LS at ${installDir}`);
        return existing;
      }
      logger.info('LspProvisioner', `Downloading JDT.LS ${JDTLS_VERSION}`);
      await fs.mkdir(installDir, { recursive: true });
      await this.download(JDTLS_URL, archive);
      const digest: string = await this.sha256(archive);
      if (digest !== JDTLS_SHA256) {
        logger.error(
          'LspProvisioner',
          `Checksum mismatch for JDT.LS: expected ${JDTLS_SHA256}, got ${digest}`,
        );
        await fs.rm(archive, { force: true });
        return null;
      }
      await execFileAsync(tarProgram(), ['-xzf', archive, '-C', installDir]);
      await fs.rm(archive, { force: true });
      const installed: JdtlsInstall | null = await this.readInstall(installDir);
      if (installed === null) {
        logger.warn('LspProvisioner', 'Extracted JDT.LS but its launcher or config is missing');
        return null;
      }
      await markComplete(installDir);
      logger.info('LspProvisioner', `Installed JDT.LS into ${installDir}`);
      return installed;
    } catch (error: unknown) {
      logger.error(
        'LspProvisioner',
        'Failed to provision the Java language server (JDT.LS)',
        error,
      );
      return null;
    }
  }

  /**
   * Downloads and extracts the Kotlin language server under the user-data directory, or reuses a cached
   * copy. The distribution unpacks to a `server/` directory whose `bin/kotlin-language-server` launcher
   * (a `.bat` on Windows) starts the server; the launcher speaks LSP over stdio and finds its Java
   * runtime from `JAVA_HOME` (which the registry sets).
   * @returns Returns the launcher path, or null on failure.
   */
  private async provisionKotlin(): Promise<string | null> {
    const installDir: string = path.join(this.serversRoot(), 'kotlin', KOTLIN_LS_VERSION);
    const launcher: string = path.join(
      installDir,
      'server',
      'bin',
      process.platform === 'win32' ? 'kotlin-language-server.bat' : 'kotlin-language-server',
    );
    const archive: string = path.join(installDir, 'server.zip');
    try {
      await this.clearInterruptedInstall(archive, installDir);
      if (existsSync(launcher)) {
        // Mark an install that predates the completion marker, so an existing, working server is not
        // reported as missing forever.
        await markComplete(installDir);
        logger.debug('LspProvisioner', `Reusing cached Kotlin server at ${launcher}`);
        return launcher;
      }
      logger.info('LspProvisioner', `Downloading Kotlin server ${KOTLIN_LS_VERSION}`);
      await fs.mkdir(installDir, { recursive: true });
      await this.download(KOTLIN_LS_URL, archive);
      const digest: string = await this.sha256(archive);
      if (digest !== KOTLIN_LS_SHA256) {
        logger.error(
          'LspProvisioner',
          `Checksum mismatch for Kotlin server: expected ${KOTLIN_LS_SHA256}, got ${digest}`,
        );
        await fs.rm(archive, { force: true });
        return null;
      }
      await this.extractZip(archive, installDir);
      await fs.rm(archive, { force: true });
      if (!existsSync(launcher)) {
        logger.warn('LspProvisioner', 'Extracted Kotlin server but the launcher is missing');
        return null;
      }
      // The extracted launcher script does not carry its executable bit through the zip.
      if (process.platform !== 'win32') {
        await fs.chmod(launcher, 0o755);
      }
      await markComplete(installDir);
      logger.info('LspProvisioner', `Installed Kotlin server at ${launcher}`);
      return launcher;
    } catch (error: unknown) {
      logger.error('LspProvisioner', 'Failed to provision the Kotlin language server', error);
      return null;
    }
  }

  /**
   * Probes for a usable Go executable without consulting the cache.
   * @param override The user's configured Go executable, tried first when given.
   * @returns Returns the Go executable, or null when none is found.
   */
  private async probeGo(override: string | null): Promise<string | null> {
    const root: string | undefined = process.env['GOROOT'];
    const exe: string = process.platform === 'win32' ? 'go.exe' : 'go';
    const candidates: string[] = [];
    if (override !== null && override.length > 0) {
      candidates.push(override);
    }
    if (root !== undefined && root.length > 0) {
      candidates.push(path.join(root, 'bin', exe));
    }
    candidates.push('go');
    if (process.platform === 'win32') {
      candidates.push(
        path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Go', 'bin', exe),
      );
    } else {
      candidates.push('/usr/local/go/bin/go', '/opt/homebrew/bin/go', '/usr/local/bin/go');
    }
    for (const candidate of candidates) {
      if (await this.runsGo(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /**
   * Determines whether a Go executable runs and identifies itself.
   * @param executable The Go executable to probe.
   * @returns Returns true when the executable runs and reports a Go version.
   */
  private async runsGo(executable: string): Promise<boolean> {
    try {
      const { stdout }: { stdout: string } = await execFileAsync(executable, ['version']);
      return stdout.toLowerCase().includes('go version');
    } catch {
      return false;
    }
  }

  /**
   * Builds gopls with `go install` into a controlled GOBIN under the user-data directory, or reuses a
   * cached copy. A private GOPATH/GOCACHE (also under the user-data directory) keeps the build from
   * depending on, or polluting, the user's Go environment.
   * @param go The Go executable used to build gopls.
   * @returns Returns the gopls binary path, or null on failure.
   */
  private async provisionGopls(go: string): Promise<string | null> {
    const installDir: string = path.join(this.serversRoot(), 'gopls', GOPLS_VERSION);
    const binary: string = path.join(
      installDir,
      process.platform === 'win32' ? 'gopls.exe' : 'gopls',
    );
    try {
      if (existsSync(binary)) {
        // Mark an install that predates the completion marker, so an existing, working server is not
        // reported as missing forever.
        await markComplete(installDir);
        logger.debug('LspProvisioner', `Reusing cached gopls at ${binary}`);
        return binary;
      }
      logger.info('LspProvisioner', `Building gopls ${GOPLS_VERSION} with ${go}`);
      await fs.mkdir(installDir, { recursive: true });
      const goPath: string = this.goBuildCache();
      await execFileAsync(go, ['install', `golang.org/x/tools/gopls@${GOPLS_VERSION}`], {
        env: {
          ...process.env,
          GOBIN: installDir,
          GOPATH: goPath,
          GOCACHE: path.join(goPath, 'cache'),
        },
        maxBuffer: GO_BUILD_BUFFER,
      });
      if (!existsSync(binary)) {
        logger.warn('LspProvisioner', 'The gopls build reported success but produced no binary');
        return null;
      }
      await markComplete(installDir);
      logger.info('LspProvisioner', `Built gopls at ${binary}`);
      return binary;
    } catch (error: unknown) {
      logger.error('LspProvisioner', 'Failed to build the Go language server (gopls)', error);
      return null;
    }
  }

  /**
   * Computes the SHA-256 of a file, streaming it so a large archive is not held in memory.
   * @param file The file to hash.
   * @returns Returns the lower-case hex digest.
   */
  private sha256(file: string): Promise<string> {
    return this.fileDigest(file, 'sha256', 'hex');
  }

  /**
   * Computes a digest of a file, streaming it so a large archive is not held in memory.
   * @param file The file to hash.
   * @param algorithm The hash algorithm.
   * @param encoding How the digest is written: hex (as most publishers do) or base64 (as nuget.org
   * does).
   * @returns Returns the encoded digest.
   */
  private async fileDigest(
    file: string,
    algorithm: 'sha256' | 'sha512',
    encoding: 'hex' | 'base64',
  ): Promise<string> {
    const hash: ReturnType<typeof createHash> = createHash(algorithm);
    await pipeline(createReadStream(file), hash);
    return hash.digest(encoding);
  }

  /**
   * Clears what an install that died part way left behind. The archive is removed only once extraction
   * has finished, so one still there means the files beside it cannot be trusted, however complete
   * they look: a launcher found among them would otherwise be marked complete, and reused for good.
   * @param archive The archive the install downloads.
   * @param installRoot The directory the install owns.
   * @returns Returns a promise that resolves once any remains are gone.
   */
  private async clearInterruptedInstall(archive: string, installRoot: string): Promise<void> {
    if (existsSync(archive)) {
      logger.warn('LspProvisioner', `Clearing an interrupted install at ${installRoot}`);
      await fs.rm(installRoot, { recursive: true, force: true });
    }
  }

  /**
   * Resolves an installation from an extracted directory, when it contains a launcher and a
   * configuration directory for the current platform.
   * @param installDir The directory the server was extracted into.
   * @returns Returns the installation, or null when it is absent or incomplete.
   */
  private async readInstall(installDir: string): Promise<JdtlsInstall | null> {
    const pluginsDir: string = path.join(installDir, 'plugins');
    if (!existsSync(pluginsDir)) {
      return null;
    }
    const entries: string[] = await fs.readdir(pluginsDir);
    const launcher: string | undefined = entries.find(
      (entry: string): boolean =>
        entry.startsWith('org.eclipse.equinox.launcher_') && entry.endsWith('.jar'),
    );
    const configDir: string = path.join(installDir, this.configDirName());
    if (launcher === undefined || !existsSync(configDir)) {
      return null;
    }
    return { launcherJar: path.join(pluginsDir, launcher), configDir };
  }

  /**
   * Downloads a URL to a file, streaming the response to disk, and gives up on one that stops moving.
   * @param url The URL to download.
   * @param destination The file to write.
   * @returns Returns a promise that resolves once the download completes.
   */
  private async download(url: string, destination: string): Promise<void> {
    const controller: AbortController = new AbortController();
    let stall: ReturnType<typeof setTimeout> | undefined;
    const arm: () => void = (): void => {
      clearTimeout(stall);
      stall = setTimeout((): void => {
        controller.abort(new Error(`Download stalled: nothing for ${DOWNLOAD_STALL_MS} ms`));
      }, DOWNLOAD_STALL_MS);
    };
    arm();
    try {
      const response: Response = await fetch(url, { signal: controller.signal });
      if (!response.ok || response.body === null) {
        throw new Error(`Download failed: ${response.status}`);
      }
      arm();
      await this.writeBody(response.body, destination, arm, controller.signal);
    } finally {
      clearTimeout(stall);
    }
  }

  /**
   * Streams a response's body to a file, reporting each chunk as it passes.
   * @param source The response's body.
   * @param destination The file to write.
   * @param onChunk Called for each chunk.
   * @param signal Aborts the write.
   * @returns Returns a promise that resolves once the body is on disk.
   */
  private async writeBody(
    source: NonNullable<Response['body']>,
    destination: string,
    onChunk: () => void,
    signal: AbortSignal,
  ): Promise<void> {
    // The two compilations disagree about this type: under the main process's Node libs the cast is
    // redundant, while under the renderer's DOM libs `ReadableStream` is the DOM one and the call will
    // not typecheck without it. It is what lets anything importing this module be tested at all.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    const body: Parameters<typeof Readable.fromWeb>[0] = source as Parameters<
      typeof Readable.fromWeb
    >[0];
    const watched: Transform = new Transform({
      transform: (
        chunk: Buffer,
        _encoding: BufferEncoding,
        done: (error: null, data: Buffer) => void,
      ): void => {
        onChunk();
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body), watched, createWriteStream(destination), { signal });
  }

  /**
   * Resolves the name of the JDT.LS configuration directory for the current platform and architecture.
   * @returns Returns the configuration directory name (for example `config_mac_arm`).
   */
  private configDirName(): string {
    const arm: string = process.arch === 'arm64' ? '_arm' : '';
    if (process.platform === 'darwin') {
      return `config_mac${arm}`;
    }
    if (process.platform === 'win32') {
      return 'config_win';
    }
    return `config_linux${arm}`;
  }

  /**
   * Gets the root directory under which provisioned servers and their data are stored.
   * @returns Returns the absolute servers-root path.
   */
  private serversRoot(): string {
    return path.join(app.getPath('userData'), 'lsp-servers');
  }
}
