import { DECODER_FORMATS } from './decoder-protocol';
import {
  HOSTING_AUTH_MODES,
  HostingAuthMode,
  HostingCapability,
  isHostingCapability,
} from './hosting-protocol';
import {
  isVersionControlCapability,
  VERSION_CONTROL_EXECUTABLE_MODES,
  type VersionControlCapability,
  type VersionControlExecutableMode,
} from './version-control-protocol';
import { isPackageManagerCapability, PackageManagerCapability } from './package-manager-protocol';
import { isTestAdapterCapability, TestAdapterCapability } from './test-adapter-protocol';

// The plugin manifest: the declarative description a third-party plugin ships so Studio can install it
// and register what it contributes, without running any of its code to find out. Keep this module
// platform-neutral (no Node or DOM dependencies) so both compilation targets can import it.
//
// The shape is not invented. It is what the fifteen first-party plugins turned out to need, and its
// boundaries are where they turned out to need more:
//
//   - Provisioning is pinned, and pinned means hashed before anything is extracted. Two kinds: an
//     archive (a URL, a SHA-256, an archive kind and an entry path), or an npm dependency tree named
//     by a lockfile, which is the same promise one level down — the manifest pins a hash of the
//     lockfile, and the lockfile pins one per tarball.
//   - Starting the contributed thing is an executable plus arguments, or a JavaScript entry point run
//     under the bundled Node runtime. Those are the only two shapes in the catalogue.
//   - A contribution point does not assume a key. Language servers and debug adapters are chosen per
//     language; a container engine is chosen once. Keying is per contribution point, not universal.
//
// What it deliberately cannot express — because attempting it would mean running plugin code, which is
// the guardrail this whole design exists to keep:
//
//   - Building from source with the user's toolchain (gopls).
//   - Installing into a managed language environment (debugpy's pip install).
//   - Provisioning that needs a detected runtime to even start (the Java and .NET servers), or that
//     computes its start-up traffic from the workspace (Roslyn's solution/open).
//
// Those stay first-party. A manifest that cannot describe them is doing its job: the line is drawn
// where description stops and execution begins.

/**
 * The contribution API version this build implements, as semver. A manifest declares the version it was
 * written against and Studio decides whether it can honour it — see {@link isApiCompatible}.
 *
 * `1.1.0` added the optional {@link PluginManifest.detail}. A minor bump rather than a major one because
 * it only adds: every 1.0.0 manifest still validates and still means what it meant.
 *
 * `1.2.0` added the `npm` provisioning kind (#446). Also only adds — `kind` was already a discriminant
 * with one value precisely so a second could arrive without reinterpreting what was already published,
 * so every 1.1.0 manifest is still an archive manifest and still means what it meant.
 *
 * `1.3.0` added a per-contribution `entryPoint`, for a payload holding more than one program (#454),
 * and made `provision.executablePath` optional for the manifests that use it. Adds again: a
 * contribution that names none still resolves to the provision's entry point, exactly as before.
 *
 * `1.4.0` added the `decoders` contribution point (#584), the third slot after language servers and
 * debug adapters, and the first keyed by binary *format* rather than by language. Adds only: every
 * 1.3.0 manifest still validates and still means what it meant. The rule that a manifest contributing
 * nothing is refused now counts decoders, which widens what is accepted rather than narrowing it.
 *
 * `1.5.0` added the `containerEngines` contribution point (#594), the fourth slot, and the first keyed
 * by nothing at all — an engine is chosen once for the application rather than per language or per
 * format. Adds only, on the same terms as every minor before it.
 *
 * It is also the first contribution point whose payload is not the thing being contributed: Studio
 * speaks to an engine over a socket the user's own engine serves, and provisions only the client CLI
 * for the operations that are a terminal session. That is a widening of what a contribution *is*, and
 * it is recorded here rather than left to be inferred.
 *
 * `1.6.0` added the optional `members` to a download (#596), for an upstream that publishes one archive
 * holding more than the thing being contributed. Adds only: a download naming none still extracts the
 * whole archive, exactly as before.
 *
 * `1.7.0` added the `python` command kind (#649), for a payload distributed as Python source. Unlike
 * `node`, it runs under an interpreter found on the machine rather than one Studio ships, so a plugin
 * using it should also declare `requires` — Python is the user's, and may be absent.
 *
 * `1.8.0` added the `gz` archive kind (#651), for a publisher that ships a single compressed binary
 * rather than a one-entry tarball. It has nothing inside to name, so the download's `executablePath`
 * says where the decompressed file lands rather than where to find it.
 *
 * `1.9.0` added the `agentHarnesses` contribution point (#653), the fifth slot, and the first whose
 * payload is a **peer** rather than a tool: a harness runs an agent turn and stops mid-way to ask the
 * user for permission, where every other point answers a question or transforms bytes. It is keyed by
 * the AI connection's authentication kind, because which harness runs a turn is a property of the
 * connection the user picked. Adds only, on the same terms as every minor before it.
 *
 * `1.10.0` added an agent harness's optional `sessionModel`. ⛔ It has to be declared statically rather
 * than read from the handshake, because Studio decides whether to *open a live session* before it has
 * started anything — a value that only exists once a process has spoken arrives after the decision it
 * informs. Absent means `stateless`, which is what every harness can serve, so every 1.9.0 manifest
 * still validates and still means what it meant.
 *
 * `1.11.0` added an agent harness's optional `remoteControl`, static for the same reason: the control
 * is drawn in the agent ribbon from what `listProviders` reported at start-up. Absent means false,
 * which is the conservative answer — a control not offered is a gap, where one offered and unhonoured
 * is a control that lies.
 *
 * `1.12.0` adds an agent harness's optional `providers`: the company pages Settings draws, the sign-in
 * methods each offers, and the models a new configuration starts with. Core used to hardcode all three
 * — `PROVIDER_PAGES` named Anthropic, OpenAI, Google, DeepSeek, xAI and Ollama and `SEED_CONNECTIONS`
 * carried their model ids — so a binary shipped provider pages for agents it had no way to run (#653).
 * Declared on the harness rather than through a seam of its own, because the plugin that runs Claude is
 * the plugin that knows Anthropic.
 *
 * `1.13.0` adds the `versionControl` contribution point (#815), the sixth slot: Git and every other
 * version-control system become plugins, because core runs no tool of its own (#804). Keyed by the
 * **marker** a repository carries (`.git`, `.svn`, `.hg`), so several can be installed at once and each
 * folder is served by the one it belongs to. Adds only, on the same terms as every minor before it.
 *
 * `1.14.0` adds a version-control system's optional `metadataSignals` (#817): which entries inside its
 * metadata directories mean something a surface shows has changed. Core used to name git's own —
 * `HEAD`, `index`, `refs/**` — to keep a fetch's object churn from flooding every explorer; with git a
 * plugin, the plugin says. Absent means every change counts, which is noisy but never stale.
 *
 * `1.15.0` adds the `hosting` contribution point (#819), the seventh slot: where a repository is hosted
 * — GitHub, GitLab, Bitbucket — becomes a plugin, as version control did. Keyed by the **host names** a
 * plugin serves (`github.com`), matched against a repository's remote, which replaces the host table
 * core kept for GitHub. Adds only, on the same terms as every minor before it.
 *
 * `1.16.0` adds four hosting capabilities (#851) — `createIssue`, `commentOnIssue`, `setIssueState` and
 * `createPullRequest` — the first writes beyond CI, so a plugin can open and close issues, comment, and
 * open pull requests for agents and the UI. The capability list is closed, so a manifest declaring one
 * must say it needs this version: an older build would refuse the manifest rather than ignore the word.
 *
 * `1.17.0` adds a hosting contribution's optional `commandLineTools` (#853): the host's own CLI by
 * command name (`gh`), so Studio can keep agents off it when the user asks — they then go through the
 * plugin, which asks before it changes anything. The plugin names its tool; core names none. Adds only.
 *
 * `1.18.0` stops reading a declared AI model's `contextWindow`. A manifest is the author's claim at
 * release time rather than the provider's data, and a window shown in settings must be the provider's
 * own (agent protocol 1.13.0). Manifests that still declare one are accepted; the figure is ignored.
 *
 * `1.19.0` adds a container engine's optional `command` and `cli` (#973). An engine with a `command` is
 * a plugin process speaking the container-engine protocol: the Engine API client left core, so the
 * plugin talks to its engine and Studio talks to the plugin. `cli` names the engine's own command-line
 * tool, looked for on the machine's PATH for the operations that are a terminal session. An engine
 * without a `command` — one built for an older Studio — is listed but cannot be used until updated.
 *
 * `1.20.0` adds the `databaseEngines` contribution point (#1095), the slot the Database Explorer is
 * built on: a plugin process per database engine — SQLite, PostgreSQL, Neo4j — speaking the
 * database-engine protocol. Unkeyed, and unlike the container engine not a choose-one slot: every
 * installed engine is live at once, and each saved connection names the engine that makes it. Adds
 * only.
 *
 * `1.21.0` adds a language server's optional `settings` and `settingsDelivery` (#1204): the settings
 * Studio offers the user for it, as a first-party server declares them, and how the server takes them
 * — asked for through `workspace/configuration`, pushed in `didChangeConfiguration`, given at start-up
 * in `initializationOptions`, or a mix. Absent means no settings, asked for, as before. Adds only.
 *
 * `1.22.0` adds a hosting contribution's optional `customHosts` (#1233): whether the plugin can serve
 * hosts the user adds in Settings, such as a GitHub Enterprise server, beside the ones it names.
 * Absent means no, as before. Adds only.
 *
 * `1.23.0` moves the database-engine protocol to 1.4 (#1248), with the manifest's shape unchanged:
 * execution, connection and tree options, the `transactions` capability and its `transaction` request.
 * A plugin still on protocol 1.3 keeps working, and ignores what it does not know. Adds only.
 *
 * `1.24.0` moves the container-engine protocol to 1.2 (#1250), with the manifest's shape unchanged:
 * `remove` may take anonymous volumes with the container, and `run` says when the image is missing.
 * The plugin itself reaches `tcp://` and `ssh://` engine addresses. Adds only.
 *
 * `1.25.0` adds the `packageManagers` contribution point (#908), the slot package management moves
 * behind: npm, NuGet and every other ecosystem become plugins, because core runs no tool of its own
 * (#907). Keyed by the **marker** files a project carries (`package.json`, `*.csproj`), and unlike
 * version control not a choice of one: every plugin whose marker a folder holds applies. Adds only.
 *
 * `1.26.0` adds a third way to give a language server its settings (#1213): `settingsDelivery.arguments`
 * passes a setting on the server's command line, for a server like clangd with no other way in. It also
 * adds a server's optional `initializationOptions`, fixed values for what it must be told at start-up
 * whatever the user's settings, such as clangd's `clangdFileStatus`. Absent means none, as before. Adds
 * only.
 *
 * `1.27.0` moves the package-manager protocol to 1.1 (#907), with the manifest's shape unchanged: the
 * closed list of package-manager capabilities gains `searchExactName`, for a registry that has no
 * search and can only look a name up (PyPI, the Go module proxy). A manifest declaring it is refused
 * by an older build, which is why this is a version. Adds only.
 *
 * `1.28.0` adds the `testAdapters` contribution point (#802), the slot the Tests panel is filled through:
 * each ecosystem's plugin finds a folder's tests by reading its source and answers a run with a command
 * Studio runs in a visible terminal, because core knows no test framework. Keyed by **marker** files as
 * package managers are, and likewise not a choice of one: every plugin whose marker a folder holds
 * applies. Adds only.
 *
 * `1.29.0` moves the hosting protocol to 1.4 (#1156), with the manifest's shape unchanged: the closed
 * list of hosting capabilities gains `editIssue`, `editSubIssues` and `editPullRequest`, so agents can
 * edit issues and pull requests through the plugin rather than the host's CLI. A manifest declaring
 * one is refused by an older build, which is why this is a version. Adds only.
 *
 * `1.30.0` adds a debug adapter's `tcp-session` transport (#1211): a server that announces the port it
 * listens on and speaks one ordinary DAP session over it, as Delve's `dlv dap` does — unlike
 * `tcp-server`, whose server hosts js-debug's tree of sessions. A manifest naming it is refused by an
 * older build, which is why this is a version. Adds only.
 *
 * `1.31.0` adds the `liveServers` contribution point (#1062): a plugin process that serves a workspace
 * folder's static files on 127.0.0.1 and reloads the pages it served when their files change, speaking
 * the live-server protocol. Unkeyed and chosen once, like a container engine: the installed one with the
 * highest priority serves every workspace. Adds only, on the same terms as every minor before it.
 *
 * `1.32.0` adds the optional {@link PluginManifest.licence}, {@link PluginManifest.repository} and
 * {@link PluginManifest.homepage} (#1612): what the user takes a plugin under, and where its source
 * and its home are. For a third-party tool (pyright, netcoredbg, …) they are the tool's, because the
 * user installs the tool under its own terms. The curated index holds them as catalogue facts, not
 * as part of a release, so an entry's listed releases do not restate them. Adds only, and nothing
 * reads them to decide what a plugin may do; a value that is not what they describe is ignored rather
 * than refused, as the fields were before.
 *
 * `1.33.0` adds a language-server setting's optional {@link ManifestServerSetting.lensKind},
 * {@link ManifestServerSetting.lensLanguage} and {@link ManifestServerSetting.lensValues} (#1537): the kind of code lens a server's own switch
 * shows, so Studio answers it from its code-lens switches for that language and takes it off the
 * server's page, as it does the first-party servers' switches. Core held a table of them before; a
 * plugin's server now says so itself. Adds only: an older build ignores the fields and offers the
 * switch on the server's page, and a value that is not what they describe is ignored rather than
 * refused.
 *
 * `1.34.0` moves the hosting protocol to 1.6 (#1634), with the manifest's shape unchanged: the closed
 * list of hosting capabilities gains `issueTypes`, so agents can set an issue's type through the plugin
 * rather than the host's CLI. A manifest declaring it is refused by an older build, which is why this
 * is a version. Adds only.
 *
 * `1.35.0` adds the `grammars` contribution point (#765): a Monarch grammar for a language, shipped in
 * the payload as pure JSON — every pattern a string, nothing executable — and validated as it is read,
 * so highlighting can be fixed through the curated index without a Studio release. A grammar from the
 * index replaces Monaco's built-in one and core's for its language; a sideloaded one may only bring a
 * language Studio did not know, with its file endings and display name. Adds only, on the same terms as every minor
 * before it; the rule that a manifest contributing nothing is refused now counts grammars.
 *
 * `1.36.0` moves the hosting protocol to 1.9 (#1681), with the manifest's shape unchanged: the closed
 * list of hosting capabilities gains `projects`, so Studio can keep a project board on the host (GitHub
 * Projects) in step with its agent work board. A manifest declaring it is refused by an older build,
 * which is why this is a version. Adds only.
 */
export const PLUGIN_API_VERSION: string = '1.36.0';

/**
 * Matches a plain three-part semver. Deliberately strict and deliberately local: the rule below is the
 * only version comparison this contract needs, and `shared/api` is imported by both compilations, so it
 * stays free of dependencies rather than pulling one in for twenty lines.
 */
const VERSION_PATTERN: RegExp = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Parses a semver string into its numeric parts.
 * @param value The candidate version.
 * @returns Returns the major, minor and patch, or null when the value is not a plain semver.
 */
function parseVersion(value: unknown): [number, number, number] | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match: RegExpExecArray | null = VERSION_PATTERN.exec(value);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Determines whether this build can honour a manifest written against a given API version.
 *
 * The rule is the ordinary host/plugin one, in both directions. A **different major** is refused: a
 * major bump is what we say when the same field means something new, so a plugin built for 1.x cannot
 * be interpreted by 2.x. A **newer minor or patch** is also refused: a plugin written against 1.3 may
 * use contribution points a build implementing 1.2 has never heard of, and silently dropping them
 * would install a plugin that half works. Older minors are fine, which is the whole point of a minor.
 * @param declared The API version the manifest declares.
 * @param supported The API version this build implements, defaulting to {@link PLUGIN_API_VERSION}.
 * @returns Returns true when the manifest can be honoured.
 */
export function isApiCompatible(
  declared: unknown,
  supported: string = PLUGIN_API_VERSION,
): boolean {
  const wanted: [number, number, number] | null = parseVersion(declared);
  const have: [number, number, number] | null = parseVersion(supported);
  if (wanted === null || have === null) {
    return false;
  }
  if (wanted[0] !== have[0]) {
    return false;
  }
  return wanted[1] < have[1] || (wanted[1] === have[1] && wanted[2] <= have[2]);
}

/**
 * Matches a lower-case hex SHA-256.
 */
const SHA256_PATTERN: RegExp = /^[0-9a-f]{64}$/;

/**
 * Matches the identifiers a plugin and its contributions may use: lower-case, digits, hyphens and
 * dots. Deliberately narrow — an id reaches the file system as an install directory.
 */
const ID_PATTERN: RegExp = /^[a-z0-9][a-z0-9.-]*$/;

/**
 * The platform keys a manifest may publish downloads for, matching `${process.platform}-${arch}`.
 */
const PLATFORM_KEYS: readonly string[] = [
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'linux-arm64',
  'win32-x64',
];

/**
 * The platform keys a container engine's discovery and start-command maps are keyed by, matching
 * `process.platform`.
 *
 * Deliberately not the `${platform}-${arch}` keys downloads use: a download differs per architecture
 * because it is a binary, whereas where a socket lives does not.
 */
const PLATFORMS: readonly string[] = ['darwin', 'linux', 'win32'];

/**
 * The archive kinds the provisioner can extract.
 */
const ARCHIVE_KINDS: readonly string[] = ['tar.gz', 'zip', 'gz'];

/**
 * Describes one platform's download: where it comes from, what it must hash to, and what to run inside
 * it once extracted.
 */
export interface ManifestDownload {
  /**
   * Gets the archive URL. Must be HTTPS: a plugin's payload is executable code, and fetching it over a
   * channel that can be rewritten in flight would make the checksum the only defence.
   */
  readonly url: string;

  /**
   * Gets the expected lower-case hex SHA-256, verified before anything is extracted.
   */
  readonly sha256: string;

  /**
   * Gets the archive kind.
   */
  readonly archive: 'tar.gz' | 'zip' | 'gz';

  /**
   * Gets the executable or entry point's path within the extracted tree.
   */
  readonly executablePath: string;

  /**
   * Gets the archive members to extract, or undefined to extract the whole archive.
   *
   * For an upstream that publishes one archive holding more than the thing being contributed. Docker's
   * static package is the case that forced it (#596): on macOS it carries the client alone, but on Linux
   * and Windows it carries the whole engine, and extracting all of it would put a second container
   * daemon on the disk of a machine already running one.
   *
   * The archive is still downloaded and verified whole — a hash of part of a file is not a hash of the
   * file — so this narrows what is written to disk, never what is checked.
   */
  readonly members?: readonly string[];
}

/**
 * Describes a plugin obtained by downloading one self-contained archive per platform.
 */
export interface ManifestArchiveProvision {
  /**
   * Gets the provisioning kind.
   */
  readonly kind: 'archive';

  /**
   * Gets the per-platform downloads. A platform with no entry is one the plugin does not support, and
   * the Plugin Manager reports it unsupported rather than offering an install that cannot work.
   */
  readonly downloads: Readonly<Record<string, ManifestDownload>>;
}

/**
 * Describes a plugin obtained by installing an npm dependency tree, for the many servers that ship
 * only their own code and name the rest (#446).
 *
 * Deliberately **not** per-platform, unlike {@link ManifestArchiveProvision}: one lockfile describes
 * the same tree everywhere, and what varies by platform varies inside it, in the `os` and `cpu` fields
 * of individual entries. A `downloads` map here would invite publishing one lockfile per platform,
 * which is four chances for them to disagree.
 *
 * The verification story is the archive one, one level down. A lockfile is a list of
 * (destination path, tarball URL, integrity hash) triples, so pinning a hash of the lockfile pins a
 * hash of every package it names — an unbroken chain from here to every installed byte, with nothing
 * resolved and nothing executed at install time.
 */
export interface ManifestNpmProvision {
  /**
   * Gets the provisioning kind.
   */
  readonly kind: 'npm';

  /**
   * Gets the URL of the lockfile naming the tree. Must be HTTPS, for the same reason an archive URL
   * must be: this document decides what code is fetched, so a channel that can be rewritten in flight
   * would make {@link sha256} the only defence.
   */
  readonly lockfileUrl: string;

  /**
   * Gets the expected lower-case hex SHA-256 of the lockfile, verified before it is parsed. The
   * lockfile is itself a downloaded artefact and gets no more trust than one.
   */
  readonly sha256: string;

  /**
   * Gets the entry point's path within the installed tree, such as
   * `node_modules/some-server/bin/some-server`, or undefined when every contribution names its own.
   *
   * Points at the package's own file rather than at a `node_modules/.bin` shim: no shims are created,
   * and none are needed, because a `node` command runs the entry point as a path argument rather than
   * executing it.
   *
   * Optional because a tree holding several servers has no single entry point to name (#454). A
   * manifest must still say how to start each thing it contributes — here, or on the contribution.
   */
  readonly executablePath?: string;
}

/**
 * Describes how a plugin's payload is obtained.
 */
export type ManifestProvision = ManifestArchiveProvision | ManifestNpmProvision;

/**
 * Describes how to start what a plugin contributes.
 *
 * `executable` runs the provisioned entry point directly. `node` runs it as JavaScript under the
 * runtime Studio ships, so a plugin distributed as a JavaScript bundle needs no Node on the machine.
 * `python` runs it as Python under an interpreter found on the machine.
 *
 * The asymmetry between `node` and `python` is not an oversight: Studio *is* a Node runtime, so it can
 * promise one; it ships no Python, so a `python` plugin depends on the user having one and should say
 * so in `requires`. A payload that must bring its own runtime is not expressible here at all.
 */
export interface ManifestCommand {
  /**
   * Gets how the entry point is run.
   */
  readonly kind: 'executable' | 'node' | 'python';

  /**
   * Gets the arguments passed to it, or undefined for none.
   */
  readonly args?: readonly string[];

  /**
   * Gets environment variables overlaid on the spawned process, or undefined for none.
   */
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * Describes a decoder a plugin contributes. Keyed by *format* rather than by language: what decodes a
 * JVM class file has nothing to say about a Mach-O binary.
 *
 * Studio ships no decoder of its own — including for native machine code — so every listing the binary
 * editor shows comes from one of these.
 */
export interface ManifestDecoder {
  /**
   * Gets the identifier the decoder is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name shown when choosing between decoders.
   */
  readonly displayName: string;

  /**
   * Gets the format keys this decoder handles, from {@link DECODER_FORMATS}.
   *
   * Validated against that list rather than accepted freely: a key is the join between what the
   * sniffer detects and what a plugin claims, so a misspelled key would not fail — it would simply
   * never match, and the decoder would appear installed but inert.
   */
  readonly formats: readonly string[];

  /**
   * Gets the priority used to pick a default among installed decoders, higher first.
   */
  readonly priority: number;

  /**
   * Gets how to start the decoder.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes a version-control system a plugin contributes (#815).
 *
 * Keyed by the **marker** a repository carries rather than chosen once for the application: a machine
 * can hold Git and Subversion working copies side by side, and which plugin serves a folder is a fact
 * about the folder.
 */
export interface ManifestVersionControl {
  /**
   * Gets the identifier the plugin is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, such as `Git`.
   */
  readonly displayName: string;

  /**
   * Gets the priority used to pick between plugins claiming the same marker, higher first.
   */
  readonly priority: number;

  /**
   * Gets the names of the entries that mark a repository's root, such as `.git`. A folder holding one
   * is served by this plugin.
   */
  readonly markers: readonly string[];

  /**
   * Gets the names of the version-control system's own directories inside a repository, such as
   * `.git`. Studio watches them to notice a commit made outside it, and its agents may not write into
   * them — so core learns them from here rather than naming any tool's layout itself.
   */
  readonly metadataDirectories: readonly string[];

  /**
   * Gets the patterns, relative to a metadata directory, whose changes mean something a surface shows
   * has changed — for git, `HEAD`, `*_HEAD`, `index`, `packed-refs` and `refs/**`. Changes to anything
   * else in a metadata directory (git's `objects`, its logs and lock files) are dropped before they
   * reach a subscriber, so a fetch does not refresh every explorer. `*` matches within one path
   * segment and `**` any number of segments. Undefined when every change counts.
   */
  readonly metadataSignals?: readonly string[];

  /**
   * Gets the optional capabilities the plugin supports. Declared statically, like a harness's
   * `sessionModel`, because the UI draws its controls before any process has started; the handshake
   * then narrows them to what the running plugin actually confirms.
   */
  readonly capabilities: readonly VersionControlCapability[];

  /**
   * Gets where the plugin's tool may come from, which Settings offers the user to choose between, or
   * empty when there is no choice to make.
   */
  readonly executableModes: readonly VersionControlExecutableMode[];

  /**
   * Gets how to start the plugin.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes a package manager a plugin contributes (#908): npm, NuGet, Cargo and the rest.
 *
 * Keyed by the **marker** files a project carries rather than chosen once for the application, and
 * unlike version control several can apply to one folder: a repository can hold a .NET solution and an
 * npm package side by side, and each is served by its own plugin.
 */
export interface ManifestPackageManager {
  /**
   * Gets the identifier the plugin is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, such as `npm`.
   */
  readonly displayName: string;

  /**
   * Gets the ecosystem the plugin serves, lowercase, such as `npm` or `nuget`. Studio shows it and
   * groups by it, and attaches no other meaning to it.
   */
  readonly ecosystem: string;

  /**
   * Gets the order plugins applying to one folder are listed in, higher first. Nothing is chosen by it.
   */
  readonly priority: number;

  /**
   * Gets the file names that mark a project this plugin serves, such as `package.json` or `*.csproj`.
   * A `*` matches within a name. A folder holding one, or a directory shallowly under it, applies.
   */
  readonly markers: readonly string[];

  /**
   * Gets the optional capabilities the plugin supports. Declared statically because the panel draws its
   * controls before any process has started; the handshake narrows them to what the running plugin
   * confirms.
   */
  readonly capabilities: readonly PackageManagerCapability[];

  /**
   * Gets how to start the plugin.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes a test adapter a plugin contributes (#802): the frameworks of one ecosystem, such as xUnit,
 * NUnit and MSTest for .NET.
 *
 * Keyed by the **marker** files a project carries, as a package manager is, and several can apply to
 * one folder: a repository can hold a .NET solution and a JavaScript package, each with its own tests.
 */
export interface ManifestTestAdapter {
  /**
   * Gets the identifier the plugin is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, such as `.NET Tests`.
   */
  readonly displayName: string;

  /**
   * Gets the frameworks the adapter serves, as names the user knows (`xUnit`, `Vitest`). Shown, and
   * given no other meaning.
   */
  readonly frameworks: readonly string[];

  /**
   * Gets the order adapters applying to one folder are listed in, higher first. Nothing is chosen by it.
   */
  readonly priority: number;

  /**
   * Gets the file names that mark a project this adapter may find tests in, such as `*.csproj`. A `*`
   * matches within a name. A folder holding one, or a directory shallowly under it, applies.
   */
  readonly markers: readonly string[];

  /**
   * Gets the optional capabilities the adapter supports. Declared statically because the panel draws its
   * controls before any process has started; the handshake narrows them to what the running plugin
   * confirms.
   */
  readonly capabilities: readonly TestAdapterCapability[];

  /**
   * Gets how to start the plugin.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes a live server a plugin contributes (#1062): a process that serves a workspace folder's
 * static files over HTTP on 127.0.0.1, and reloads the pages it served when their files change.
 *
 * Keyed by nothing, like a container engine: one serves every workspace, so the installed one with the
 * highest priority is used. Studio names the folder and checks it lies in an open workspace; the plugin
 * serves nothing outside it.
 */
export interface ManifestLiveServer {
  /**
   * Gets the identifier the plugin is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, such as `Live Server`.
   */
  readonly displayName: string;

  /**
   * Gets the priority used to pick between installed live servers, higher first.
   */
  readonly priority: number;

  /**
   * Gets how to start the plugin.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes a syntax grammar a plugin contributes (1.35.0, #765): a Monarch grammar for one language,
 * shipped in the plugin's payload as pure JSON, so highlighting can be fixed through the curated index
 * without a Studio release.
 *
 * Data, never code: the file is validated as it is read and refused, with every reason, when it is not
 * a grammar Monaco can compile safely. An installed grammar replaces Monaco's built-in one, and core's,
 * for its language.
 */
export interface ManifestGrammar {
  /**
   * Gets the Monaco language identifier the grammar colours, such as `less`. A language Studio does
   * not know yet (`sass`) becomes one.
   */
  readonly language: string;

  /**
   * Gets the file endings, lower-case with a leading dot, that open as this language. They win over
   * Studio's own table (the user's file associations still win over both); empty when the grammar only
   * recolours a language Studio already opens.
   */
  readonly extensions: readonly string[];

  /**
   * Gets the path of the grammar's JSON file within the installed payload.
   */
  readonly grammar: string;

  /**
   * Gets the language's display name, for a language Studio does not already name, or undefined.
   */
  readonly displayName?: string;
}

/**
 * Describes a code host a plugin contributes (#819): GitHub, GitLab, Bitbucket, a self-hosted forge.
 *
 * Keyed by the **host names** it serves rather than chosen once for the application: a machine can hold
 * repositories on github.com and on a company's GitHub Enterprise server side by side, and which plugin
 * serves a repository is a fact about its remote.
 */
export interface ManifestHosting {
  /**
   * Gets the identifier the plugin is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, such as `GitHub`.
   */
  readonly displayName: string;

  /**
   * Gets the priority used to pick between plugins serving the same host, higher first.
   */
  readonly priority: number;

  /**
   * Gets the host names the plugin serves, lowercased, such as `github.com`. A repository whose remote
   * points at one is served by this plugin, and Studio hands the plugin credentials for these hosts and
   * no others.
   */
  readonly hosts: readonly string[];

  /**
   * Gets the optional capabilities the plugin supports. Declared statically because the UI draws its
   * controls before any process has started; the handshake narrows them to what the running plugin
   * confirms, and each repository narrows them again to what it allows.
   */
  readonly capabilities: readonly HostingCapability[];

  /**
   * Gets the ways the plugin can sign in, which Settings offers the user to choose between per host, or
   * empty when there is no choice to make.
   */
  readonly authModes: readonly HostingAuthMode[];

  /**
   * Gets whether the plugin can serve hosts the user adds in Settings — a GitHub Enterprise server
   * beside github.com — as well as the ones named in {@link hosts}. Optional; absent means no.
   */
  readonly customHosts?: boolean;

  /**
   * Gets the host's own command-line tools — `gh` for GitHub — by command name, or empty when it has
   * none (#853). Optional: Studio uses it only to keep agents off them when the user asks it to, so an
   * agent goes through the plugin instead. Core names no tool of its own; the plugin says.
   */
  readonly commandLineTools: readonly string[];

  /**
   * Gets how to start the plugin.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes how a contributed container engine's socket is found, as data.
 *
 * This is the shape core already resolves against (#593), lifted verbatim: the variable that names the
 * endpoint outright, whether the `docker` CLI's context store names it, and the per-platform fallbacks.
 * Nothing here is a function of anything but the platform and the environment, which is what makes an
 * engine describable at all — a manifest can say *where to look*, and never has to run code to decide.
 */
export interface ManifestEndpointDiscovery {
  /**
   * Gets the environment variable that names the endpoint, such as `DOCKER_HOST`.
   */
  readonly hostVariable: string;

  /**
   * Gets whether the active `docker` context names this engine's endpoint. Honouring it is what makes
   * Colima, OrbStack and Rancher Desktop reachable, since all three publish a socket that way.
   */
  readonly dockerContext?: boolean;

  /**
   * Gets the fallback socket paths per platform key (`darwin`, `linux`, `win32`), nearest first. A
   * platform with no entry is one the engine does not run on.
   */
  readonly sockets: Readonly<Record<string, readonly string[]>>;
}

/**
 * Describes a container engine a plugin contributes.
 *
 * Keyed by nothing at all, which is the point {@link import('./slot').SlotEntry} exists to make: a
 * language server is chosen per language and a decoder per format, but an engine is chosen once for the
 * application because there is nothing to vary it by.
 *
 * The payload is a **plugin process** that speaks the container-engine protocol (1.19.0, #973): it
 * talks to the engine over the socket Studio resolves for it, and Studio talks to it. Before 1.19.0 the
 * payload was the engine's client CLI and Studio spoke the Engine API itself.
 */
export interface ManifestContainerEngine {
  /**
   * Gets the identifier the engine is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, which is what the surface calls the engine when it names it.
   */
  readonly displayName: string;

  /**
   * Gets the priority used to pick a default among installed engines, higher first.
   */
  readonly priority: number;

  /**
   * Gets how the engine's socket is found.
   */
  readonly discovery: ManifestEndpointDiscovery;

  /**
   * Gets the command the user runs to start this engine themselves, per platform key, or undefined
   * where there is nothing useful to tell them.
   *
   * There is deliberately no way for a manifest to say "Studio can start this for you". Studio can
   * launch an *application* it did not install (Docker Desktop, historically); it cannot start an
   * engine out of a CLI it provisioned, and a manifest claiming otherwise would be claiming something
   * the host cannot honour.
   */
  readonly startCommands?: Readonly<Record<string, string>>;

  /**
   * Gets how the plugin process is run (1.19.0), or undefined for an engine built for an older Studio,
   * which is listed but cannot be used until it is updated.
   */
  readonly command?: ManifestCommand;

  /**
   * Gets the engine's own command-line tool by command name — `docker`, `podman` — looked for on the
   * machine's PATH for the operations that are a terminal session, such as a shell in a container
   * (1.19.0). Undefined when there is none; those operations are then not offered.
   */
  readonly cli?: string;

  /**
   * Gets this contribution's own entry point within the installed payload — the plugin process — or
   * undefined to use the provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes a database engine a plugin contributes (#1095).
 *
 * The payload is a plugin process speaking the database-engine protocol: it connects to the database
 * itself, with the driver it bundles, and Studio talks to it. What the engine is — its query language,
 * its capabilities, the fields a connection needs — the process says for itself at `initialize`, so
 * the manifest carries only what Studio needs before it starts it.
 *
 * Unkeyed: every installed engine is live at once, and which one serves a query is a property of the
 * connection the query runs against.
 */
export interface ManifestDatabaseEngine {
  /**
   * Gets the identifier the engine is registered under, which saved connections name.
   */
  readonly id: string;

  /**
   * Gets the display name, such as `SQLite`.
   */
  readonly displayName: string;

  /**
   * Gets the priority used to order the engines offered for a new connection, higher first.
   */
  readonly priority: number;

  /**
   * Gets how the plugin process is run.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * Describes an agent harness a plugin contributes (#653).
 *
 * The fifth contribution point, and the first whose payload is a **peer** rather than a tool: a language
 * server answers questions about a file and a decoder turns bytes into a listing, but a harness runs an
 * agent turn and stops mid-way to ask the user for permission. Studio speaks the agent protocol to it,
 * exactly as it speaks LSP to a language server.
 *
 * Keyed by the **connection** it serves, because which harness runs a turn is a property of the AI
 * connection the user picked, not of a language or a file format. A connection an installed harness
 * claims is run by it; every other connection falls through to the in-core adapter, which is why an
 * OpenAI-compatible endpoint needs no harness at all.
 */
export interface ManifestAgentHarness {
  /**
   * Gets the identifier the harness is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name, which is what the surface calls the harness.
   */
  readonly displayName: string;

  /**
   * Gets the priority used to pick among harnesses claiming the same connection, higher first.
   */
  readonly priority: number;

  /**
   * Gets the authentication kinds of the connections this harness serves.
   *
   * A closed set of strings the manifest matches against `AiConnection.auth`. Deliberately not a
   * pattern or an expression: a harness declares which connections it is *for*, and anything richer
   * would be a rule Studio has to evaluate on a plugin's behalf.
   */
  readonly connectionAuths: readonly string[];

  /**
   * Gets how the harness is started. Its stdin and stdout carry the agent protocol.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;

  /**
   * Gets how the harness maintains a conversation, defaulting to `stateless`.
   *
   * ⛔ Declared here rather than read from the handshake, and the reason is a chicken-and-egg: Studio
   * decides whether to *open a session* before it has started anything, so a value only known after a
   * process has spoken arrives too late. Reading it from the handshake gave a harness a transient first
   * turn and live ones thereafter, which is worse than either.
   *
   * ⚠️ The handshake still declares it, and a harness that contradicts its own manifest is refused
   * rather than reconciled: Studio has already committed to holding a process open on the manifest's
   * word, and a `stateless` harness held open would accumulate turns it cannot relate to each other.
   */
  readonly sessionModel?: 'live-harness' | 'stateless';

  /**
   * Gets whether the harness can expose its session to another machine, defaulting to false.
   *
   * ⛔ Static for the same reason as {@link sessionModel}: the control appears in the agent ribbon,
   * built from what `listProviders` reported at start-up, so an answer that needs a running process
   * arrives long after the control has already been drawn or withheld.
   */
  readonly remoteControl?: boolean;

  /**
   * Gets the providers this harness offers, which is what Settings draws its company pages from.
   * Absent contributes none, which is correct for a harness that only runs connections another plugin
   * defines.
   *
   * ⛔ Declared on the harness rather than through a contribution point of its own. A plugin that runs
   * Claude is the same plugin that knows Anthropic's name, its sign-in methods and its models, and a
   * second seam would let the two disagree — a page offering a sign-in no installed harness can serve.
   */
  readonly providers?: readonly ManifestAiProvider[];
}

/**
 * A provider a harness offers: the company page Settings shows, the ways to sign in to it, and the
 * models it starts with.
 *
 * ⛔ This is the whole of what core used to hardcode (#653). `PROVIDER_PAGES` named Anthropic, OpenAI,
 * Google, DeepSeek, xAI and Ollama; `SEED_CONNECTIONS` carried their model ids. Both shipped in the
 * binary, so core could not stop offering providers it had no way to run.
 */
export interface ManifestAiProvider {
  /**
   * Gets the provider family key, matched against `AiConnection.kind` (for example `anthropic`).
   */
  readonly kind: string;

  /**
   * Gets the company name shown as the settings page title and in the agent picker's label.
   */
  readonly company: string;

  /**
   * Gets the sentence shown under the page title, or undefined for none.
   */
  readonly description?: string;

  /**
   * Gets the ways to sign in to this provider, each an add-button on its page. Empty offers no way to
   * create a configuration, which is a page worth nothing — so a provider declaring none is refused.
   */
  readonly authMethods: readonly ManifestAiAuthMethod[];

  /**
   * Gets the models a new configuration starts with, or undefined for none. A starting point only: the
   * user may add, remove or rediscover them.
   */
  readonly models?: readonly ManifestAiModel[];
}

/**
 * One way to sign in to a provider, rendered as an add-button on its settings page.
 */
export interface ManifestAiAuthMethod {
  /**
   * Gets the auth kind a configuration created this way uses.
   *
   * `api-key` and `none` are the two core acts on itself — it stores a key, or it stores nothing.
   * Anything else names a sign-in the plugin performs, and core neither probes nor interprets it.
   */
  readonly auth: string;

  /**
   * Gets the add-button's label (for example `Subscription`).
   */
  readonly buttonLabel: string;

  /**
   * Gets the display name a configuration created this way is given.
   */
  readonly defaultDisplayName: string;

  /**
   * Gets the explanatory line shown with the button, or undefined for none.
   */
  readonly hint?: string;

  /**
   * Gets the endpoint a configuration created this way is preset with, or undefined for none.
   */
  readonly baseUrl?: string;
}

/**
 * A model a provider starts with.
 */
export interface ManifestAiModel {
  /**
   * Gets the model identifier, as the harness would be asked to run it.
   */
  readonly id: string;

  /**
   * Gets the display name.
   */
  readonly label: string;
}

/**
 * Describes a language server a plugin contributes. Keyed by language: a language served by more than
 * one installed plugin is a choice the user makes.
 */
export interface ManifestLanguageServer {
  /**
   * Gets the identifier the server is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name shown when choosing between servers.
   */
  readonly displayName: string;

  /**
   * Gets the language identifiers this server serves.
   */
  readonly languages: readonly string[];

  /**
   * Gets the priority used to pick a default among installed servers, higher first.
   */
  readonly priority: number;

  /**
   * Gets how to start the server.
   */
  readonly command: ManifestCommand;

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's.
   *
   * A payload usually holds one program, and `provision.executablePath` names it. Some hold several —
   * `vscode-langservers-extracted` ships five servers from one tree — and those cannot share an entry
   * point without every one of them starting the same binary. Splitting such a package into one plugin
   * per server would install the same tree several times over, so the payload stays whole and each
   * contribution says which part of it to run.
   */
  readonly entryPoint?: string;

  /**
   * Gets the `initializationOptions` the server is always started with (1.26.0), or undefined for
   * none. Settings the server takes in the same place merge over them.
   */
  readonly initializationOptions?: Readonly<Record<string, unknown>>;

  /**
   * Gets the settings the server reads that Studio offers the user, on its language's page in
   * Settings (1.21.0), or undefined for none.
   */
  readonly settings?: readonly ManifestServerSetting[];

  /**
   * Gets how the server takes its {@link settings} (1.21.0), or undefined for a server that asks for
   * them through `workspace/configuration` and nothing else.
   */
  readonly settingsDelivery?: ManifestSettingsDelivery;
}

/**
 * Describes one choice of a {@link ManifestServerSetting} offered as a choice.
 */
export interface ManifestServerSettingOption {
  /**
   * Gets the value the server is given when this choice is made.
   */
  readonly value: boolean | string;

  /**
   * Gets the choice as the user reads it.
   */
  readonly label: string;
}

/**
 * Describes a setting a contributed language server reads, offered to the user in Settings.
 */
export interface ManifestServerSetting {
  /**
   * Gets the dotted configuration section the server reads, such as `yaml.validate`.
   */
  readonly section: string;

  /**
   * Gets the setting's name, as the user reads it.
   */
  readonly label: string;

  /**
   * Gets what the setting does, in a sentence — saying so when changing it restarts the server.
   */
  readonly description: string;

  /**
   * Gets the server's own default, shown while the user has set nothing.
   */
  readonly default: boolean | string;

  /**
   * Gets the choices, for a setting offered as a choice; undefined for a switch.
   */
  readonly options?: readonly ManifestServerSettingOption[];

  /**
   * Gets whether the setting is a finer one, offered folded away under "Advanced".
   */
  readonly advanced?: boolean;

  /**
   * Gets whether the server reads the setting only when it starts, so a change restarts it.
   */
  readonly startupOnly?: boolean;

  /**
   * Gets the kind of code lens this switch shows (1.33.0), or undefined for a setting that is not
   * one. Studio then answers it from its code-lens switches for the language, rather than offering
   * it on the server's page. A switch — a boolean default and no choices — can be one, and so can a
   * choice that names its values for on and off in {@link lensValues}.
   */
  readonly lensKind?: CodeLensKind;

  /**
   * Gets the language whose code-lens switches answer a {@link lensKind} switch (1.33.0), one of the
   * server's languages; undefined for its first.
   */
  readonly lensLanguage?: string;

  /**
   * Gets what a {@link lensKind} choice is set to when its kind is shown and when it is not (1.33.0),
   * both among its {@link options}; undefined for a switch, which is set to true and false.
   */
  readonly lensValues?: CodeLensValues;
}

/**
 * Describes where a contributed server is given its settings in `initializationOptions`.
 */
export interface ManifestStartupSettings {
  /**
   * Gets the section whose settings are sent, without it, such as `yaml`.
   */
  readonly section: string;

  /**
   * Gets the dotted key of `initializationOptions` they are placed at, or undefined for its root.
   */
  readonly key?: string;
}

/**
 * Describes a setting a contributed server is given on its command line (1.26.0).
 */
export interface ManifestSettingArgument {
  /**
   * Gets the section of the setting, one the server declares.
   */
  readonly section: string;

  /**
   * Gets the option it is passed as, such as `--clang-tidy`: the server starts with
   * `--clang-tidy=false`. Passed only while the setting differs from its default.
   */
  readonly flag: string;
}

/**
 * Describes how a contributed server takes its settings: asked for, pushed, at start-up, or a mix.
 */
export interface ManifestSettingsDelivery {
  /**
   * Gets whether the server asks for its settings through `workspace/configuration`. Defaults to true.
   */
  readonly pull?: boolean;

  /**
   * Gets the sections whose settings are pushed in `didChangeConfiguration`, nested under each, or
   * undefined for a server that is never pushed them.
   */
  readonly push?: readonly string[];

  /**
   * Gets where the server is given its settings at start-up, or undefined for nowhere.
   */
  readonly startup?: ManifestStartupSettings;

  /**
   * Gets the settings the server is given on its command line (1.26.0), or undefined for none.
   */
  readonly arguments?: readonly ManifestSettingArgument[];
}

/**
 * Describes a debug adapter a plugin contributes. Keyed by language, like a language server.
 */
export interface ManifestDebugAdapter {
  /**
   * Gets the identifier the adapter is registered under.
   */
  readonly id: string;

  /**
   * Gets the display name shown when choosing between adapters.
   */
  readonly displayName: string;

  /**
   * Gets the languages this adapter debugs.
   */
  readonly languages: readonly string[];

  /**
   * Gets the priority used to pick a default among installed adapters, higher first.
   */
  readonly priority: number;

  /**
   * Gets how to start the adapter.
   */
  readonly command: ManifestCommand;

  /**
   * Gets how the adapter is spoken to, or undefined for the default of standard streams: `stdio`, its
   * standard streams; `tcp-server`, a debug server hosting a tree of sessions (js-debug); `tcp-session`
   * (1.30.0), a server that announces the port it listens on and speaks one ordinary session over it
   * (Delve's `dlv dap`).
   */
  readonly transport?: 'stdio' | 'tcp-server' | 'tcp-session';

  /**
   * Gets this contribution's own entry point within the installed payload, or undefined to use the
   * provision's. See {@link ManifestLanguageServer.entryPoint}.
   */
  readonly entryPoint?: string;
}

/**
 * The runtimes Studio knows how to detect, and therefore the only ones a manifest may require.
 *
 * Closed on purpose. A manifest can *declare* that it needs a Java runtime; it cannot teach Studio how
 * to find one, because detection is code. Keeping the list closed is what lets a prerequisite be pure
 * data without smuggling execution in behind it.
 */
export const KNOWN_RUNTIMES: readonly string[] = ['java', 'dotnet', 'go', 'node', 'python'];

/**
 * The kinds of code lens a user can switch on and off (#1215), the same for every language: a count of
 * references, a count of implementations, Run and Debug for a test, and everything else.
 */
export type CodeLensKind = 'references' | 'implementations' | 'tests' | 'other';

/**
 * What a lens setting offered as a choice is set to when its kind of lens is shown, and when it is not
 * (1.33.0): jdtls's implementation lenses are `all` or `none`, not a switch.
 */
export interface CodeLensValues {
  /**
   * Gets the value that shows the lenses.
   */
  readonly on: boolean | string;

  /**
   * Gets the value that hides them.
   */
  readonly off: boolean | string;
}

/**
 * Every {@link CodeLensKind}, the only values a setting's `lensKind` may take (1.33.0).
 */
export const CODE_LENS_KINDS: readonly CodeLensKind[] = [
  'references',
  'implementations',
  'tests',
  'other',
];

/**
 * Describes a runtime a plugin needs before what it contributes can start.
 *
 * Declaring one makes the servers that were previously inexpressible describable — the Java and Kotlin
 * servers need a JDK, the C# server needs the .NET SDK — without the manifest having to say how to find
 * it. Studio detects the runtime; installing one on the user's behalf is later work.
 */
export interface ManifestRequirement {
  /**
   * Gets the runtime required, from {@link KNOWN_RUNTIMES}.
   */
  readonly runtime: string;

  /**
   * Gets the lowest acceptable version, or undefined when any will do.
   */
  readonly minimumVersion?: string;
}

/**
 * What a plugin contributes. Every contribution point is optional, and a plugin contributing nothing is
 * refused — it would install something that could never be used.
 */
export interface ManifestContributions {
  /**
   * Gets the language servers contributed.
   */
  readonly languageServers?: readonly ManifestLanguageServer[];

  /**
   * Gets the debug adapters contributed.
   */
  readonly debugAdapters?: readonly ManifestDebugAdapter[];

  /**
   * Gets the decoders contributed.
   */
  readonly decoders?: readonly ManifestDecoder[];

  /**
   * Gets the container engines contributed.
   */
  readonly containerEngines?: readonly ManifestContainerEngine[];

  /**
   * Gets the agent harnesses contributed.
   */
  readonly agentHarnesses?: readonly ManifestAgentHarness[];

  /**
   * Gets the version-control systems contributed.
   */
  readonly versionControl?: readonly ManifestVersionControl[];

  /**
   * Gets the code hosts contributed.
   */
  readonly hosting?: readonly ManifestHosting[];

  /**
   * Gets the database engines contributed (1.20.0).
   */
  readonly databaseEngines?: readonly ManifestDatabaseEngine[];

  /**
   * Gets the package managers contributed (1.25.0).
   */
  readonly packageManagers?: readonly ManifestPackageManager[];

  /**
   * Gets the test adapters contributed (1.28.0).
   */
  readonly testAdapters?: readonly ManifestTestAdapter[];

  /**
   * Gets the live servers contributed (1.31.0).
   */
  readonly liveServers?: readonly ManifestLiveServer[];

  /**
   * Gets the syntax grammars contributed (1.35.0).
   */
  readonly grammars?: readonly ManifestGrammar[];
}

/**
 * A validated plugin manifest.
 */
export interface PluginManifest {
  /**
   * Gets the plugin identifier, unique across installed plugins.
   */
  readonly id: string;

  /**
   * Gets the display name.
   */
  readonly name: string;

  /**
   * Gets the one-line description shown in the Plugin Manager.
   */
  readonly description: string;

  /**
   * Gets the plugin's own version, which scopes its install directory.
   */
  readonly version: string;

  /**
   * Gets the contribution API version the manifest was written against, as semver.
   */
  readonly apiVersion: string;

  /**
   * Gets a note shown alongside the plugin before it is installed — what it will cost, or what it will
   * need once it is there — or undefined when there is nothing to say.
   *
   * Present because the first-party catalogue had things to say that {@link requires} cannot: that
   * clangd is a large download, that sqls does nothing useful until a database connection is configured.
   * Those are facts about the plugin, so they belong to the plugin rather than to the code that lists
   * it. Studio derives a note from {@link requires} when this is absent, so a manifest that says nothing
   * still reads sensibly.
   */
  readonly detail?: string;

  /**
   * Gets the licence the user takes the plugin under, as an SPDX expression (`MIT`,
   * `MIT OR Apache-2.0`, `Apache-2.0 WITH LLVM-exception`), or undefined when the manifest does not
   * say. For a plugin that installs someone else's tool, it is the tool's.
   */
  readonly licence?: string;

  /**
   * Gets the https URL of the plugin's source, or of the tool's for a plugin that installs one, or
   * undefined when the manifest does not say.
   */
  readonly repository?: string;

  /**
   * Gets the https URL of the plugin's home page, or the tool's, or undefined when the manifest does
   * not say.
   */
  readonly homepage?: string;

  /**
   * Gets how the plugin's payload is obtained.
   */
  readonly provision: ManifestProvision;

  /**
   * Gets what the plugin contributes.
   */
  readonly contributes: ManifestContributions;

  /**
   * Gets the runtimes that must be present before the plugin's contributions can start, or an empty
   * list when it needs none.
   */
  readonly requires: readonly ManifestRequirement[];
}

/**
 * Describes why a manifest was refused: which part of it, and what was wrong.
 */
export interface ManifestError {
  /**
   * Gets the dotted path of the offending field, for example `contributes.languageServers[0].id`.
   */
  readonly path: string;

  /**
   * Gets the human-readable reason.
   */
  readonly message: string;
}

/**
 * The outcome of validating a manifest: the manifest when it is well-formed, otherwise every reason it
 * is not. Every reason, rather than the first — a plugin author fixing one problem at a time through a
 * loader that only reports one is a bad afternoon.
 */
export interface ManifestResult {
  /**
   * Gets the validated manifest, or null when it was refused.
   */
  readonly manifest: PluginManifest | null;

  /**
   * Gets the reasons it was refused, empty when it was accepted.
   */
  readonly errors: readonly ManifestError[];
}

/**
 * Collects validation failures while walking an untrusted value.
 */
class Errors {
  /**
   * Holds the failures found so far.
   */
  public readonly items: ManifestError[] = [];

  /**
   * Records a failure.
   * @param path The dotted path of the offending field.
   * @param message The reason.
   */
  public add(path: string, message: string): void {
    this.items.push({ path, message });
  }
}

/**
 * Reads a required string, recording a failure when it is absent or empty.
 * @param source The object to read from.
 * @param key The property name.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the string, or an empty string when invalid.
 */
function readString(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errors: Errors,
): string {
  const value: unknown = source[key];
  if (typeof value !== 'string' || value.length === 0) {
    errors.add(`${path}${key}`, 'must be a non-empty string');
    return '';
  }
  return value;
}

/**
 * Reads an optional string, recording a failure when it is present but not a non-empty string. Absent
 * and empty are deliberately not the same thing: omitting a field says nothing, while writing `""` says
 * something empty, which is a mistake worth reporting rather than quietly treating as silence.
 * @param source The object to read from.
 * @param key The property name.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the string, or undefined when absent or invalid.
 */
function readOptionalString(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errors: Errors,
): string | undefined {
  const value: unknown = source[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.length === 0) {
    errors.add(`${path}${key}`, 'must be a non-empty string when present');
    return undefined;
  }
  return value;
}

/**
 * Reads a catalogue fact that is text: kept when it is a non-empty string, and otherwise ignored rather
 * than refused. These fields were ignored before 1.32.0, so a manifest written earlier may carry them
 * in a shape of its own (npm's, say), and it must not stop loading for saying something about itself.
 * @param value The field.
 * @returns Returns the text, or undefined.
 */
function readCatalogueText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * Reads a catalogue fact that is a link: kept when it is an https URL naming a host, and otherwise
 * ignored rather than refused, as {@link readCatalogueText} is.
 * @param value The field.
 * @returns Returns the URL, or undefined.
 */
function readCatalogueUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  try {
    const url: URL = new URL(value);
    return url.protocol === 'https:' && url.hostname.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a required identifier, which must also be safe to use as a directory name.
 * @param source The object to read from.
 * @param key The property name.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the identifier, or an empty string when invalid.
 */
function readId(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errors: Errors,
): string {
  const value: string = readString(source, key, path, errors);
  if (value.length > 0 && !ID_PATTERN.test(value)) {
    errors.add(
      `${path}${key}`,
      'must be lower-case letters, digits, dots or hyphens, and start with a letter or digit',
    );
    return '';
  }
  return value;
}

/**
 * Narrows an unknown value to a plain object, recording a failure when it is not one.
 * @param value The value to narrow.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the object, or null when the value is not one.
 */
function readObject(value: unknown, path: string, errors: Errors): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    errors.add(path, 'must be an object');
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * Validates a list of language identifiers.
 * @param value The candidate list.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the languages, or an empty list when invalid.
 */
function readLanguages(value: unknown, path: string, errors: Errors): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    errors.add(path, 'must be a non-empty array of language identifiers');
    return [];
  }
  if (!value.every((entry: unknown): boolean => typeof entry === 'string' && entry.length > 0)) {
    errors.add(path, 'must contain only non-empty language identifiers');
    return [];
  }
  return value as readonly string[];
}

/**
 * Validates how something is started.
 * @param value The candidate command.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the command, or null when invalid.
 */
function readCommand(value: unknown, path: string, errors: Errors): ManifestCommand | null {
  const source: Record<string, unknown> | null = readObject(value, path, errors);
  if (source === null) {
    return null;
  }
  const kind: unknown = source['kind'];
  if (kind !== 'executable' && kind !== 'node' && kind !== 'python') {
    errors.add(`${path}.kind`, "must be 'executable', 'node' or 'python'");
    return null;
  }
  const args: unknown = source['args'];
  if (
    args !== undefined &&
    (!Array.isArray(args) || !args.every((a: unknown): boolean => typeof a === 'string'))
  ) {
    errors.add(`${path}.args`, 'must be an array of strings');
    return null;
  }
  const env: unknown = source['env'];
  if (env !== undefined) {
    const table: Record<string, unknown> | null = readObject(env, `${path}.env`, errors);
    if (table === null) {
      return null;
    }
    if (!Object.values(table).every((v: unknown): boolean => typeof v === 'string')) {
      errors.add(`${path}.env`, 'must map names to string values');
      return null;
    }
  }
  return {
    kind,
    args: args as readonly string[] | undefined,
    env: env as Readonly<Record<string, string>> | undefined,
  };
}

/**
 * Validates one platform download.
 * @param value The candidate download.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the download, or null when invalid.
 */
function readDownload(value: unknown, path: string, errors: Errors): ManifestDownload | null {
  const source: Record<string, unknown> | null = readObject(value, path, errors);
  if (source === null) {
    return null;
  }
  const url: string = readString(source, 'url', `${path}.`, errors);
  if (url.length > 0 && !url.startsWith('https://')) {
    errors.add(`${path}.url`, 'must be an https URL');
  }
  const sha256: string = readString(source, 'sha256', `${path}.`, errors);
  if (sha256.length > 0 && !SHA256_PATTERN.test(sha256)) {
    errors.add(`${path}.sha256`, 'must be a lower-case hex SHA-256');
  }
  const archive: unknown = source['archive'];
  if (typeof archive !== 'string' || !ARCHIVE_KINDS.includes(archive)) {
    errors.add(`${path}.archive`, `must be one of ${ARCHIVE_KINDS.join(', ')}`);
  }
  const executablePath: string = readString(source, 'executablePath', `${path}.`, errors);
  if (executablePath.startsWith('/') || executablePath.includes('..')) {
    errors.add(
      `${path}.executablePath`,
      'must be a relative path inside the archive, with no parent traversal',
    );
  }
  const members: readonly string[] | undefined = readMembers(source['members'], path, errors);
  return errors.items.length > 0
    ? null
    : { url, sha256, archive: archive as ManifestDownload['archive'], executablePath, members };
}

/**
 * Validates the optional archive members to extract.
 *
 * Held to the same rule as an entry point — relative, no parent traversal — because a member name is a
 * path handed to an extractor, and `../` in one writes outside the install directory just as surely.
 * @param value The candidate members, or undefined when the field is absent.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the members, or undefined when the field was absent.
 */
function readMembers(value: unknown, path: string, errors: Errors): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length === 0) {
    errors.add(`${path}.members`, 'must be a non-empty array of archive member paths');
    return undefined;
  }
  const members: string[] = [];
  for (const member of value) {
    if (typeof member !== 'string' || member.length === 0) {
      errors.add(`${path}.members`, 'must be a non-empty array of archive member paths');
      continue;
    }
    if (member.startsWith('/') || member.includes('..')) {
      errors.add(
        `${path}.members`,
        'must name relative paths inside the archive, with no parent traversal',
      );
      continue;
    }
    members.push(member);
  }
  return members;
}

/**
 * Validates an optional path into an installed payload: relative, and no escaping the tree it indexes.
 * @param source The object carrying the field.
 * @param key The field name.
 * @param path The error path prefix.
 * @param errors The failure collector.
 * @returns Returns the path, or undefined when absent.
 */
function readEntryPoint(
  source: Record<string, unknown>,
  key: string,
  path: string,
  errors: Errors,
): string | undefined {
  const value: unknown = source[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.length === 0) {
    errors.add(`${path}${key}`, 'must be a non-empty string');
    return undefined;
  }
  if (value.startsWith('/') || value.includes('..')) {
    errors.add(
      `${path}${key}`,
      'must be a relative path inside the installed payload, with no parent traversal',
    );
    return undefined;
  }
  return value;
}

/**
 * Validates an npm provision: the pinned lockfile that names the tree, and the entry point within it.
 *
 * The rules are deliberately the archive rules — HTTPS, lower-case hex SHA-256, a relative entry path
 * with no parent traversal — because the thing being described is the same thing: a pinned download
 * whose hash is checked before anything is trusted.
 * @param source The candidate provision, already known to be an object of kind `npm`.
 * @param errors The failure collector.
 * @returns Returns the provision, or null when invalid.
 */
function readNpmProvision(
  source: Record<string, unknown>,
  errors: Errors,
): ManifestNpmProvision | null {
  const before: number = errors.items.length;
  const lockfileUrl: string = readString(source, 'lockfileUrl', 'provision.', errors);
  if (lockfileUrl.length > 0 && !lockfileUrl.startsWith('https://')) {
    errors.add('provision.lockfileUrl', 'must be an https URL');
  }
  const sha256: string = readString(source, 'sha256', 'provision.', errors);
  if (sha256.length > 0 && !SHA256_PATTERN.test(sha256)) {
    errors.add('provision.sha256', 'must be a lower-case hex SHA-256');
  }
  const executablePath: string | undefined = readEntryPoint(
    source,
    'executablePath',
    'provision.',
    errors,
  );
  // Only this provision's own failures decide it, so a manifest that is already failing elsewhere
  // still reports what is wrong here rather than reporting nothing.
  return errors.items.length > before ? null : { kind: 'npm', lockfileUrl, sha256, executablePath };
}

/**
 * Validates how a plugin's payload is obtained.
 * @param value The candidate provision.
 * @param errors The failure collector.
 * @returns Returns the provision, or null when invalid.
 */
function readProvision(value: unknown, errors: Errors): ManifestProvision | null {
  const source: Record<string, unknown> | null = readObject(value, 'provision', errors);
  if (source === null) {
    return null;
  }
  if (source['kind'] === 'npm') {
    return readNpmProvision(source, errors);
  }
  if (source['kind'] !== 'archive') {
    errors.add('provision.kind', 'must be one of archive, npm');
    return null;
  }
  const downloads: Record<string, unknown> | null = readObject(
    source['downloads'],
    'provision.downloads',
    errors,
  );
  if (downloads === null) {
    return null;
  }
  const entries: [string, unknown][] = Object.entries(downloads);
  if (entries.length === 0) {
    errors.add('provision.downloads', 'must publish at least one platform');
    return null;
  }
  const parsed: Record<string, ManifestDownload> = {};
  for (const [platform, download] of entries) {
    if (!PLATFORM_KEYS.includes(platform)) {
      errors.add(`provision.downloads.${platform}`, `is not a supported platform key`);
      continue;
    }
    const result: ManifestDownload | null = readDownload(
      download,
      `provision.downloads.${platform}`,
      errors,
    );
    if (result !== null) {
      parsed[platform] = result;
    }
  }
  return { kind: 'archive', downloads: parsed };
}

/**
 * Validates the contributions, which must include at least one of something.
 * @param value The candidate contributions.
 * @param errors The failure collector.
 * @returns Returns the contributions.
 */
function readContributions(value: unknown, errors: Errors): ManifestContributions {
  const source: Record<string, unknown> | null = readObject(value, 'contributes', errors);
  if (source === null) {
    return {};
  }
  const languageServers: ManifestLanguageServer[] = [];
  const debugAdapters: ManifestDebugAdapter[] = [];
  readContributionList(
    source['languageServers'],
    'contributes.languageServers',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      languageServers.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        languages: readLanguages(entry['languages'], `${path}.languages`, errors),
        priority: readPriority(entry, path, errors),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
        ...readInitializationOptions(entry, path, errors),
        ...readServerSettings(entry, path, errors),
      });
    },
  );
  readContributionList(
    source['debugAdapters'],
    'contributes.debugAdapters',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      const transport: unknown = entry['transport'];
      if (
        transport !== undefined &&
        transport !== 'stdio' &&
        transport !== 'tcp-server' &&
        transport !== 'tcp-session'
      ) {
        errors.add(`${path}.transport`, "must be 'stdio', 'tcp-server' or 'tcp-session'");
      }
      debugAdapters.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        languages: readLanguages(entry['languages'], `${path}.languages`, errors),
        priority: readPriority(entry, path, errors),
        command: command ?? { kind: 'executable' },
        transport: transport as ManifestDebugAdapter['transport'],
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const decoders: ManifestDecoder[] = [];
  readContributionList(
    source['decoders'],
    'contributes.decoders',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      decoders.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        formats: readFormats(entry['formats'], `${path}.formats`, errors),
        priority: readPriority(entry, path, errors),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const containerEngines: ManifestContainerEngine[] = [];
  readContributionList(
    source['containerEngines'],
    'contributes.containerEngines',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      containerEngines.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        priority: readPriority(entry, path, errors),
        discovery: readDiscovery(entry['discovery'], `${path}.discovery`, errors),
        startCommands: readPlatformStrings(entry['startCommands'], `${path}.startCommands`, errors),
        ...(entry['command'] === undefined
          ? {}
          : { command: readCommand(entry['command'], `${path}.command`, errors) ?? undefined }),
        ...(typeof entry['cli'] === 'string' && entry['cli'].trim().length > 0
          ? { cli: entry['cli'].trim() }
          : {}),
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const agentHarnesses: ManifestAgentHarness[] = [];
  readContributionList(
    source['agentHarnesses'],
    'contributes.agentHarnesses',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      agentHarnesses.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        priority: readPriority(entry, path, errors),
        connectionAuths: readAuths(entry['connectionAuths'], `${path}.connectionAuths`, errors),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
        sessionModel: readSessionModel(entry['sessionModel'], `${path}.sessionModel`, errors),
        remoteControl: readFlag(entry['remoteControl'], `${path}.remoteControl`, errors),
        providers: readAiProviders(entry['providers'], `${path}.providers`, errors),
      });
    },
  );
  const databaseEngines: ManifestDatabaseEngine[] = [];
  readContributionList(
    source['databaseEngines'],
    'contributes.databaseEngines',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      databaseEngines.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        priority: readPriority(entry, path, errors),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const versionControl: ManifestVersionControl[] = [];
  readContributionList(
    source['versionControl'],
    'contributes.versionControl',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      versionControl.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        priority: readPriority(entry, path, errors),
        markers: readEntryNames(entry['markers'], `${path}.markers`, true, errors),
        metadataDirectories: readEntryNames(
          entry['metadataDirectories'],
          `${path}.metadataDirectories`,
          false,
          errors,
        ),
        metadataSignals: readSignals(entry['metadataSignals'], `${path}.metadataSignals`, errors),
        capabilities: readCapabilities(entry['capabilities'], `${path}.capabilities`, errors),
        executableModes: readExecutableModes(
          entry['executableModes'],
          `${path}.executableModes`,
          errors,
        ),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const hosting: ManifestHosting[] = [];
  readContributionList(
    source['hosting'],
    'contributes.hosting',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      hosting.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        priority: readPriority(entry, path, errors),
        hosts: readHosts(entry['hosts'], `${path}.hosts`, errors),
        capabilities: readHostingCapabilities(
          entry['capabilities'],
          `${path}.capabilities`,
          errors,
        ),
        authModes: readAuthModes(entry['authModes'], `${path}.authModes`, errors),
        ...(entry['customHosts'] === true ? { customHosts: true } : {}),
        commandLineTools: readCommandLineTools(
          entry['commandLineTools'],
          `${path}.commandLineTools`,
          errors,
        ),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const packageManagers: ManifestPackageManager[] = [];
  readContributionList(
    source['packageManagers'],
    'contributes.packageManagers',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      packageManagers.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        ecosystem: readEcosystem(entry['ecosystem'], `${path}.ecosystem`, errors),
        priority: readPriority(entry, path, errors),
        markers: readMarkers(entry['markers'], `${path}.markers`, errors),
        capabilities: readPackageManagerCapabilities(
          entry['capabilities'],
          `${path}.capabilities`,
          errors,
        ),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const testAdapters: ManifestTestAdapter[] = [];
  readContributionList(
    source['testAdapters'],
    'contributes.testAdapters',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      testAdapters.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        frameworks: readFrameworks(entry['frameworks'], `${path}.frameworks`, errors),
        priority: readPriority(entry, path, errors),
        markers: readMarkers(entry['markers'], `${path}.markers`, errors),
        capabilities: readTestAdapterCapabilities(
          entry['capabilities'],
          `${path}.capabilities`,
          errors,
        ),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const liveServers: ManifestLiveServer[] = [];
  readContributionList(
    source['liveServers'],
    'contributes.liveServers',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const command: ManifestCommand | null = readCommand(
        entry['command'],
        `${path}.command`,
        errors,
      );
      liveServers.push({
        id: readId(entry, 'id', `${path}.`, errors),
        displayName: readString(entry, 'displayName', `${path}.`, errors),
        priority: readPriority(entry, path, errors),
        command: command ?? { kind: 'executable' },
        entryPoint: readEntryPoint(entry, 'entryPoint', `${path}.`, errors),
      });
    },
  );
  const grammars: ManifestGrammar[] = [];
  readContributionList(
    source['grammars'],
    'contributes.grammars',
    errors,
    (entry: Record<string, unknown>, path: string): void => {
      const grammar: ManifestGrammar | null = readGrammar(entry, path, errors);
      if (grammar === null) {
        return;
      }
      // One grammar per language: a plugin colouring a language two ways leaves which one is meant
      // to chance.
      if (grammars.some((other: ManifestGrammar): boolean => other.language === grammar.language)) {
        errors.add(
          `${path}.language`,
          `repeats '${grammar.language}', which another grammar colours`,
        );
        return;
      }
      grammars.push(grammar);
    },
  );
  if (
    languageServers.length === 0 &&
    debugAdapters.length === 0 &&
    decoders.length === 0 &&
    containerEngines.length === 0 &&
    agentHarnesses.length === 0 &&
    versionControl.length === 0 &&
    hosting.length === 0 &&
    databaseEngines.length === 0 &&
    packageManagers.length === 0 &&
    testAdapters.length === 0 &&
    liveServers.length === 0 &&
    grammars.length === 0
  ) {
    errors.add(
      'contributes',
      'must contribute at least one language server, debug adapter, decoder, container engine, agent harness, version-control system, code host, database engine, package manager, test adapter, live server or grammar',
    );
  }
  return {
    languageServers,
    debugAdapters,
    decoders,
    containerEngines,
    agentHarnesses,
    versionControl,
    hosting,
    databaseEngines,
    packageManagers,
    testAdapters,
    liveServers,
    ...(grammars.length === 0 ? {} : { grammars }),
  };
}

/**
 * Matches a language identifier a grammar may name: Monaco's ids are lower-case words, with a dot or
 * hyphen where a language is a variant of another (`go.mod`, `objective-c`).
 */
const LANGUAGE_ID_PATTERN: RegExp = /^[a-z][a-z0-9]*([.+_-][a-z0-9]+)*$/;

/**
 * Matches a file ending a grammar may claim: lower-case, with its leading dot (`.less`, `.c++`).
 */
const EXTENSION_PATTERN: RegExp = /^\.[a-z0-9][a-z0-9.+_-]*$/;

/**
 * Validates one grammar contribution (1.35.0). Only the entry is checked here; the grammar file it
 * names is in the payload, and is validated when it is read from there.
 * @param entry The candidate entry, already known to be an object.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the grammar, or null when invalid.
 */
function readGrammar(
  entry: Record<string, unknown>,
  path: string,
  errors: Errors,
): ManifestGrammar | null {
  const before: number = errors.items.length;
  const language: string = readString(entry, 'language', `${path}.`, errors);
  if (language.length > 0 && !LANGUAGE_ID_PATTERN.test(language)) {
    errors.add(`${path}.language`, 'must be a lower-case language identifier, such as less');
  } else if (language === 'plaintext') {
    // Plain text is what Studio falls back to for anything it cannot colour; a grammar for it would
    // colour every file nothing else claims.
    errors.add(`${path}.language`, 'cannot be plaintext, which Studio reserves');
  }
  const extensions: unknown = entry['extensions'] ?? [];
  if (
    !Array.isArray(extensions) ||
    !extensions.every(
      (extension: unknown): boolean =>
        typeof extension === 'string' && EXTENSION_PATTERN.test(extension),
    )
  ) {
    errors.add(
      `${path}.extensions`,
      'must be a list of lower-case file endings with their leading dot, such as .less',
    );
  }
  if (entry['grammar'] === undefined) {
    errors.add(`${path}.grammar`, 'must name the grammar file within the installed payload');
  }
  const grammar: string | undefined = readEntryPoint(entry, 'grammar', `${path}.`, errors);
  const displayName: string | undefined = readOptionalString(
    entry,
    'displayName',
    `${path}.`,
    errors,
  );
  if (errors.items.length > before || grammar === undefined) {
    return null;
  }
  return {
    language,
    extensions: extensions as readonly string[],
    grammar,
    ...(displayName === undefined ? {} : { displayName }),
  };
}

/**
 * Reads an optional boolean capability, defaulting to false.
 *
 * Absent means false because the conservative answer is "cannot": a capability Studio does not offer is
 * a missing control, where one offered and unhonoured is a control that lies.
 * @param value The declared value, or undefined.
 * @param path The dotted path, for error messages.
 * @param errors The failure collector.
 * @returns Returns the flag.
 */
function readFlag(value: unknown, path: string, errors: Errors): boolean {
  if (value === undefined) {
    return false;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  errors.add(path, 'must be a boolean');
  return false;
}

/**
 * Reads a harness's session model, defaulting to `stateless`.
 *
 * Absent means `stateless` because that is the conservative answer: Studio runs a transient process per
 * turn, which every harness can serve. A harness that keeps state has to say so, since being held open
 * is a thing done *to* it.
 * @param value The declared value, or undefined.
 * @param path The dotted path, for error messages.
 * @param errors The failure collector.
 * @returns Returns the session model.
 */
function readSessionModel(
  value: unknown,
  path: string,
  errors: Errors,
): 'live-harness' | 'stateless' {
  if (value === undefined) {
    return 'stateless';
  }
  if (value === 'live-harness' || value === 'stateless') {
    return value;
  }
  // Refused rather than defaulted. Silently reading an unknown value as `stateless` would turn a typo
  // into a harness that never gets the session it was written to need, with nothing to point at.
  errors.add(path, "must be 'live-harness' or 'stateless'");
  return 'stateless';
}

/**
 * Validates a container engine's discovery rules.
 *
 * The socket map is required and must name at least one platform: an engine that says nothing about
 * where it is served describes no way to reach it, and would install as an option that can never
 * connect — the same failure mode as a decoder claiming a format nothing produces.
 * @param value The candidate discovery object.
 * @param path The dotted path, for error messages.
 * @param errors The failure collector.
 * @returns Returns the discovery rules.
 */
function readDiscovery(value: unknown, path: string, errors: Errors): ManifestEndpointDiscovery {
  const source: Record<string, unknown> | null = readObject(value, path, errors);
  if (source === null) {
    return { hostVariable: '', sockets: {} };
  }
  const context: unknown = source['dockerContext'];
  if (context !== undefined && typeof context !== 'boolean') {
    errors.add(`${path}.dockerContext`, 'must be a boolean');
  }
  const sockets: Readonly<Record<string, readonly string[]>> = readPlatformSockets(
    source['sockets'],
    `${path}.sockets`,
    errors,
  );
  if (Object.keys(sockets).length === 0) {
    errors.add(`${path}.sockets`, 'must name a socket path for at least one platform');
  }
  return {
    hostVariable: readString(source, 'hostVariable', `${path}.`, errors),
    dockerContext: context === true,
    sockets,
  };
}

/**
 * Validates a map of platform key to socket paths.
 * @param value The candidate map.
 * @param path The dotted path, for error messages.
 * @param errors The failure collector.
 * @returns Returns the map, with unusable entries dropped.
 */
function readPlatformSockets(
  value: unknown,
  path: string,
  errors: Errors,
): Readonly<Record<string, readonly string[]>> {
  const source: Record<string, unknown> | null = readObject(value, path, errors);
  if (source === null) {
    return {};
  }
  const parsed: Record<string, readonly string[]> = {};
  for (const [platform, paths] of Object.entries(source)) {
    if (!PLATFORMS.includes(platform)) {
      errors.add(`${path}.${platform}`, `must be one of ${PLATFORMS.join(', ')}`);
      continue;
    }
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.some((entry: unknown): boolean => typeof entry !== 'string' || entry.length === 0)
    ) {
      errors.add(`${path}.${platform}`, 'must be a non-empty array of socket paths');
      continue;
    }
    parsed[platform] = paths as readonly string[];
  }
  return parsed;
}

/**
 * Validates a map of platform key to a single string.
 * @param value The candidate map, or undefined when the field is absent.
 * @param path The dotted path, for error messages.
 * @param errors The failure collector.
 * @returns Returns the map, or undefined when the field was absent.
 */
function readPlatformStrings(
  value: unknown,
  path: string,
  errors: Errors,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) {
    return undefined;
  }
  const source: Record<string, unknown> | null = readObject(value, path, errors);
  if (source === null) {
    return undefined;
  }
  const parsed: Record<string, string> = {};
  for (const [platform, command] of Object.entries(source)) {
    if (!PLATFORMS.includes(platform)) {
      errors.add(`${path}.${platform}`, `must be one of ${PLATFORMS.join(', ')}`);
      continue;
    }
    if (typeof command !== 'string' || command.length === 0) {
      errors.add(`${path}.${platform}`, 'must be a non-empty string');
      continue;
    }
    parsed[platform] = command;
  }
  return parsed;
}

/**
 * Validates a decoder's format keys against the canonical list.
 *
 * Unknown keys are rejected rather than ignored: an unrecognised key cannot match anything the sniffer
 * produces, so accepting one would install a decoder that silently never runs — the hardest kind of
 * failure to diagnose, because everything reports success.
 * @param value The candidate format array.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the format keys, or an empty array when invalid.
 */
function readFormats(value: unknown, path: string, errors: Errors): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    errors.add(path, 'must be a non-empty array of format keys');
    return [];
  }
  if (!value.every((entry: unknown): boolean => typeof entry === 'string' && entry.length > 0)) {
    errors.add(path, 'must contain only non-empty format keys');
    return [];
  }
  const keys: readonly string[] = value as readonly string[];
  const unknown: readonly string[] = keys.filter(
    (key: string): boolean => !DECODER_FORMATS.includes(key),
  );
  if (unknown.length > 0) {
    errors.add(path, `has unknown format keys: ${unknown.join(', ')}`);
    return [];
  }
  return keys;
}

/**
 * Matches a single directory-entry name: no separators, and not `.` or `..`. A marker is looked up
 * beside a candidate root, so a name that could climb out of it would let a manifest probe anywhere.
 */
const ENTRY_NAME_PATTERN: RegExp = /^(?!\.{1,2}$)[^/\\]+$/;

/**
 * Validates a list of directory-entry names — a version-control plugin's markers or metadata
 * directories.
 * @param value The candidate array.
 * @param path The dotted path for failures.
 * @param required Whether the list must be present and non-empty.
 * @param errors The failure collector.
 * @returns Returns the names, or an empty array when absent or invalid.
 */
function readEntryNames(
  value: unknown,
  path: string,
  required: boolean,
  errors: Errors,
): readonly string[] {
  if (value === undefined && !required) {
    return [];
  }
  if (!Array.isArray(value) || (required && value.length === 0)) {
    errors.add(path, required ? 'must be a non-empty array of names' : 'must be an array of names');
    return [];
  }
  if (
    !value.every(
      (entry: unknown): boolean => typeof entry === 'string' && ENTRY_NAME_PATTERN.test(entry),
    )
  ) {
    errors.add(path, 'must contain only single entry names, without separators');
    return [];
  }
  return value as readonly string[];
}

/**
 * Validates a version-control plugin's metadata signal patterns: relative paths of non-empty segments,
 * none of them `.` or `..`, so a pattern cannot reach outside the metadata directory it describes.
 * @param value The candidate array, or undefined for none.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the patterns, or undefined when absent or invalid.
 */
function readSignals(value: unknown, path: string, errors: Errors): readonly string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const valid: (pattern: unknown) => boolean = (pattern: unknown): boolean =>
    typeof pattern === 'string' &&
    pattern
      .split('/')
      .every(
        (segment: string): boolean => segment.length > 0 && segment !== '.' && segment !== '..',
      );
  if (!Array.isArray(value) || value.length === 0 || !value.every(valid)) {
    errors.add(path, 'must be a non-empty array of relative patterns');
    return undefined;
  }
  return value as readonly string[];
}

/**
 * Validates a version-control plugin's optional capabilities against the closed list.
 * @param value The candidate array, or undefined for none.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the capabilities, or an empty array when absent or invalid.
 */
function readCapabilities(
  value: unknown,
  path: string,
  errors: Errors,
): readonly VersionControlCapability[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.add(path, 'must be an array of capabilities');
    return [];
  }
  const unknown: readonly unknown[] = value.filter(
    (entry: unknown): boolean => !isVersionControlCapability(entry),
  );
  if (unknown.length > 0) {
    errors.add(path, `has unknown capabilities: ${unknown.map(String).join(', ')}`);
    return [];
  }
  return value as readonly VersionControlCapability[];
}

/**
 * Validates where a version-control plugin's tool may come from.
 * @param value The candidate array, or undefined for no choice.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the modes, or an empty array when absent or invalid.
 */
function readExecutableModes(
  value: unknown,
  path: string,
  errors: Errors,
): readonly VersionControlExecutableMode[] {
  if (value === undefined) {
    return [];
  }
  const modes: readonly string[] = VERSION_CONTROL_EXECUTABLE_MODES;
  if (
    !Array.isArray(value) ||
    !value.every((entry: unknown): boolean => typeof entry === 'string' && modes.includes(entry))
  ) {
    errors.add(path, `must be an array of ${modes.join(', ')}`);
    return [];
  }
  return value as readonly VersionControlExecutableMode[];
}

/**
 * Matches a host name a hosting plugin may serve: lowercase DNS labels separated by dots, with an
 * optional port. Lowercase because remotes are matched lowercased, so a declared `GitHub.com` would
 * silently never match.
 */
const HOST_NAME_PATTERN: RegExp =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/;

/**
 * Validates the host names a hosting plugin serves.
 * @param value The candidate array.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the host names, or an empty array when invalid.
 */
function readHosts(value: unknown, path: string, errors: Errors): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every(
      (entry: unknown): boolean => typeof entry === 'string' && HOST_NAME_PATTERN.test(entry),
    )
  ) {
    errors.add(path, 'must be a non-empty array of lowercase host names');
    return [];
  }
  return value as readonly string[];
}

/**
 * Matches an ecosystem name: a lowercase word, so two plugins for one ecosystem cannot differ by case.
 */
const ECOSYSTEM_PATTERN: RegExp = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Validates the ecosystem a package manager serves.
 * @param value The candidate.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the ecosystem, or an empty string when invalid.
 */
function readEcosystem(value: unknown, path: string, errors: Errors): string {
  if (typeof value !== 'string' || !ECOSYSTEM_PATTERN.test(value)) {
    errors.add(path, 'must be a lowercase word, such as "npm"');
    return '';
  }
  return value;
}

/**
 * Validates the markers of a package manager: single file names, each of which may hold `*`. A marker
 * needs something besides the wildcard, since one that matches every file marks nothing.
 * @param value The candidate array.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the markers, or an empty array when invalid.
 */
function readMarkers(value: unknown, path: string, errors: Errors): readonly string[] {
  const names: readonly string[] = readEntryNames(value, path, true, errors);
  if (names.some((name: string): boolean => name.replaceAll('*', '').length === 0)) {
    errors.add(path, 'must name something besides a wildcard');
    return [];
  }
  return names;
}

/**
 * Validates a package manager's optional capabilities against the closed list.
 * @param value The candidate array, or undefined for none.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the capabilities, or an empty array when absent or invalid.
 */
function readPackageManagerCapabilities(
  value: unknown,
  path: string,
  errors: Errors,
): readonly PackageManagerCapability[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.add(path, 'must be an array of capabilities');
    return [];
  }
  const unknown: readonly unknown[] = value.filter(
    (entry: unknown): boolean => !isPackageManagerCapability(entry),
  );
  if (unknown.length > 0) {
    errors.add(path, `has unknown capabilities: ${unknown.map(String).join(', ')}`);
    return [];
  }
  return value as readonly PackageManagerCapability[];
}

/**
 * Validates the frameworks a test adapter serves: at least one, each a short non-empty name.
 * @param value The candidate array.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the frameworks, or an empty array when invalid.
 */
function readFrameworks(value: unknown, path: string, errors: Errors): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every(
      (entry: unknown): boolean =>
        typeof entry === 'string' && entry.trim().length > 0 && entry.length <= 64,
    )
  ) {
    errors.add(path, 'must be a non-empty array of framework names, such as "xUnit"');
    return [];
  }
  return value as readonly string[];
}

/**
 * Validates a test adapter's optional capabilities against the closed list.
 * @param value The candidate array, or undefined for none.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the capabilities, or an empty array when absent or invalid.
 */
function readTestAdapterCapabilities(
  value: unknown,
  path: string,
  errors: Errors,
): readonly TestAdapterCapability[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.add(path, 'must be an array of capabilities');
    return [];
  }
  const unknown: readonly unknown[] = value.filter(
    (entry: unknown): boolean => !isTestAdapterCapability(entry),
  );
  if (unknown.length > 0) {
    errors.add(path, `has unknown capabilities: ${unknown.map(String).join(', ')}`);
    return [];
  }
  return value as readonly TestAdapterCapability[];
}

/**
 * Validates a hosting plugin's optional capabilities against the closed list.
 * @param value The candidate array, or undefined for none.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the capabilities, or an empty array when absent or invalid.
 */
function readHostingCapabilities(
  value: unknown,
  path: string,
  errors: Errors,
): readonly HostingCapability[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.add(path, 'must be an array of capabilities');
    return [];
  }
  const unknown: readonly unknown[] = value.filter(
    (entry: unknown): boolean => !isHostingCapability(entry),
  );
  if (unknown.length > 0) {
    errors.add(path, `has unknown capabilities: ${unknown.map(String).join(', ')}`);
    return [];
  }
  return value as readonly HostingCapability[];
}

/**
 * Matches the bare name of a command a user runs: a word, with dots, dashes and underscores — not a
 * path, nor anything with a space or a shell metacharacter in it.
 */
const COMMAND_NAME: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Validates a hosting plugin's command-line tools: bare command names, which Studio matches against
 * the commands an agent runs, so a path or a shell fragment would never match — or match too much.
 * @param value The candidate array, or undefined for none.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the names, or an empty array when absent or invalid.
 */
function readCommandLineTools(value: unknown, path: string, errors: Errors): readonly string[] {
  if (value === undefined) {
    return [];
  }
  if (
    !Array.isArray(value) ||
    !value.every((entry: unknown): boolean => typeof entry === 'string' && COMMAND_NAME.test(entry))
  ) {
    errors.add(path, 'must be an array of command names, such as "gh" — no paths or spaces');
    return [];
  }
  return value as readonly string[];
}

/**
 * Validates the ways a hosting plugin can sign in.
 * @param value The candidate array, or undefined for no choice.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the modes, or an empty array when absent or invalid.
 */
function readAuthModes(value: unknown, path: string, errors: Errors): readonly HostingAuthMode[] {
  if (value === undefined) {
    return [];
  }
  const modes: readonly string[] = HOSTING_AUTH_MODES;
  if (
    !Array.isArray(value) ||
    !value.every((entry: unknown): boolean => typeof entry === 'string' && modes.includes(entry))
  ) {
    errors.add(path, `must be an array of ${modes.join(', ')}`);
    return [];
  }
  return value as readonly HostingAuthMode[];
}

/**
 * Validates the connection authentication kinds a harness serves.
 *
 * ⚠️ Deliberately **not** checked against a closed list, unlike a decoder's formats. A connection's
 * `auth` is user-editable data rather than a vocabulary Studio owns, and a harness published for an
 * auth kind Studio has not shipped yet is a harness waiting for it, not a broken manifest. The cost of
 * being wrong is symmetrical to the decoder case and lands the other way: an unmatched harness simply
 * never claims a connection, and the in-core adapter serves it exactly as it does today.
 * @param value The candidate array.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the auth kinds, or an empty array when invalid.
 */
function readAuths(value: unknown, path: string, errors: Errors): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    errors.add(path, 'must be a non-empty array of connection auth kinds');
    return [];
  }
  if (!value.every((entry: unknown): boolean => typeof entry === 'string' && entry.length > 0)) {
    errors.add(path, 'must contain only non-empty auth kinds');
    return [];
  }
  return value as readonly string[];
}

/**
 * Validates the providers a harness offers — the company pages Settings draws (#653).
 *
 * ⛔ Refuses rather than repairs, like every other reader here. A page is a thing the user creates
 * configurations from, so a half-understood one produces a button that makes a connection nothing can
 * run; saying which field is wrong costs a plugin its page and nothing else.
 * @param value The candidate list.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the providers, or undefined when none are declared.
 */
function readAiProviders(
  value: unknown,
  path: string,
  errors: Errors,
): readonly ManifestAiProvider[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const providers: ManifestAiProvider[] = [];
  readContributionList(value, path, errors, (entry: Record<string, unknown>, at: string): void => {
    const methods: readonly ManifestAiAuthMethod[] = readAiAuthMethods(
      entry['authMethods'],
      `${at}.authMethods`,
      errors,
    );
    providers.push({
      kind: readId(entry, 'kind', `${at}.`, errors),
      company: readString(entry, 'company', `${at}.`, errors),
      description: readOptionalString(entry, 'description', `${at}.`, errors),
      authMethods: methods,
      models: readAiModels(entry['models'], `${at}.models`, errors),
    });
  });
  return providers;
}

/**
 * Validates the sign-in methods a provider offers.
 * @param value The candidate list.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the methods, empty when the list is missing or wrong.
 */
function readAiAuthMethods(
  value: unknown,
  path: string,
  errors: Errors,
): readonly ManifestAiAuthMethod[] {
  if (!Array.isArray(value) || value.length === 0) {
    // A page with no way to add a configuration is a page that does nothing.
    errors.add(path, 'must be a non-empty array of authentication methods');
    return [];
  }
  const methods: ManifestAiAuthMethod[] = [];
  readContributionList(value, path, errors, (entry: Record<string, unknown>, at: string): void => {
    methods.push({
      auth: readId(entry, 'auth', `${at}.`, errors),
      buttonLabel: readString(entry, 'buttonLabel', `${at}.`, errors),
      defaultDisplayName: readString(entry, 'defaultDisplayName', `${at}.`, errors),
      hint: readOptionalString(entry, 'hint', `${at}.`, errors),
      baseUrl: readOptionalString(entry, 'baseUrl', `${at}.`, errors),
    });
  });
  return methods;
}

/**
 * Validates the models a provider starts with.
 * @param value The candidate list.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the models, or undefined when none are declared.
 */
function readAiModels(
  value: unknown,
  path: string,
  errors: Errors,
): readonly ManifestAiModel[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const models: ManifestAiModel[] = [];
  // ⛔ A declared `contextWindow` is not read (plugin API 1.18.0). A manifest is the author's claim at
  // release time, not the provider's data, so a window written into one is a guess; and manifests
  // published before this still carry one, so it is tolerated rather than refused.
  readContributionList(value, path, errors, (entry: Record<string, unknown>, at: string): void => {
    models.push({
      id: readString(entry, 'id', `${at}.`, errors),
      label: readString(entry, 'label', `${at}.`, errors),
    });
  });
  return models;
}

/**
 * Reads a contribution priority, which decides the default among installed implementations.
 * @param entry The contribution object.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @returns Returns the priority, defaulting to 100.
 */
function readPriority(entry: Record<string, unknown>, path: string, errors: Errors): number {
  const value: unknown = entry['priority'];
  if (value === undefined) {
    return 100;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    errors.add(`${path}.priority`, 'must be a number');
    return 100;
  }
  return value;
}

/**
 * Reads the `initializationOptions` a language server is always started with (1.26.0).
 * @param entry The server entry.
 * @param path The dotted path of the entry, for failures.
 * @param errors The failure collector.
 * @returns Returns the field when present, to spread into the server.
 */
function readInitializationOptions(
  entry: Record<string, unknown>,
  path: string,
  errors: Errors,
): Pick<ManifestLanguageServer, 'initializationOptions'> {
  if (entry['initializationOptions'] === undefined) {
    return {};
  }
  const options: Record<string, unknown> | null = readObject(
    entry['initializationOptions'],
    `${path}.initializationOptions`,
    errors,
  );
  return options === null ? {} : { initializationOptions: options };
}

/**
 * Reads a language server's optional settings and how it takes them (1.21.0).
 * @param entry The server entry.
 * @param path The dotted path of the entry, for failures.
 * @param errors The failure collector.
 * @returns Returns the fields present, to spread into the server.
 */
function readServerSettings(
  entry: Record<string, unknown>,
  path: string,
  errors: Errors,
): Pick<ManifestLanguageServer, 'settings' | 'settingsDelivery'> {
  const result: {
    settings?: ManifestServerSetting[];
    settingsDelivery?: ManifestSettingsDelivery;
  } = {};
  if (entry['settings'] !== undefined) {
    const settings: ManifestServerSetting[] = [];
    const languages: readonly unknown[] = Array.isArray(entry['languages'])
      ? entry['languages']
      : [];
    readContributionList(
      entry['settings'],
      `${path}.settings`,
      errors,
      (setting: Record<string, unknown>, at: string): void => {
        const parsed: ManifestServerSetting | null = readServerSetting(
          setting,
          at,
          errors,
          languages,
        );
        if (parsed !== null) {
          settings.push(parsed);
        }
      },
    );
    result.settings = settings;
  }
  if (entry['settingsDelivery'] !== undefined) {
    const delivery: ManifestSettingsDelivery | null = readSettingsDelivery(
      entry['settingsDelivery'],
      `${path}.settingsDelivery`,
      errors,
    );
    if (delivery !== null) {
      result.settingsDelivery = delivery;
    }
  }
  return result;
}

/**
 * Determines whether a value is a setting's value: a switch, or a choice's string.
 * @param value The candidate.
 * @returns Returns true when it is.
 */
function isSettingValue(value: unknown): value is boolean | string {
  return typeof value === 'boolean' || typeof value === 'string';
}

/**
 * Validates a dotted configuration section: non-empty names joined by dots.
 * @param value The candidate.
 * @returns Returns true when it is one.
 */
function isSection(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.split('.').every((name: string): boolean => name.length > 0)
  );
}

/**
 * Reads which kind of code lens a setting switches, and for which language (1.33.0): kept when the
 * setting is a switch, or a choice that names the values for on and off among its choices, the kind is
 * one Studio knows, and the language is one the server serves; and otherwise ignored rather than
 * refused. The fields were ignored before 1.33.0, so a manifest written earlier may carry them in a
 * shape of its own; ignoring them only offers the setting on the server's page, as before.
 * @param source The setting entry.
 * @param languages The server's languages, as its entry gives them.
 * @returns Returns the fields present, to spread into the setting.
 */
function readLensKind(
  source: Record<string, unknown>,
  languages: readonly unknown[],
): Pick<ManifestServerSetting, 'lensKind' | 'lensLanguage' | 'lensValues'> {
  const kind: unknown = source['lensKind'];
  if (!CODE_LENS_KINDS.includes(kind as CodeLensKind)) {
    return {};
  }
  const values: CodeLensValues | null | undefined = readLensValues(source);
  if (values === null) {
    return {};
  }
  const language: unknown = source['lensLanguage'];
  return {
    lensKind: kind as CodeLensKind,
    ...(typeof language === 'string' && languages.includes(language)
      ? { lensLanguage: language }
      : {}),
    ...(values === undefined ? {} : { lensValues: values }),
  };
}

/**
 * Reads what a lens setting is given for on and off (1.33.0): nothing to read for a switch, which is
 * given true and false; for a choice, its `lensValues`, both of which must be among its choices.
 * @param source The setting entry.
 * @returns Returns the values for a choice, undefined for a switch, or null when the setting can be
 * neither.
 */
function readLensValues(source: Record<string, unknown>): CodeLensValues | null | undefined {
  const options: unknown = source['options'];
  if (options === undefined) {
    return typeof source['default'] === 'boolean' ? undefined : null;
  }
  const values: unknown = source['lensValues'];
  if (!Array.isArray(options) || typeof values !== 'object' || values === null) {
    return null;
  }
  const offered: unknown[] = options.map((option: unknown): unknown =>
    typeof option === 'object' && option !== null
      ? (option as Record<string, unknown>)['value']
      : undefined,
  );
  const { on, off } = values as Record<string, unknown>;
  return isSettingValue(on) && isSettingValue(off) && offered.includes(on) && offered.includes(off)
    ? { on, off }
    : null;
}

/**
 * Validates one setting a contributed server declares.
 * @param source The setting entry.
 * @param path The dotted path, for failures.
 * @param errors The failure collector.
 * @param languages The server's languages, as its entry gives them, for a lens switch's language.
 * @returns Returns the setting, or null when invalid.
 */
function readServerSetting(
  source: Record<string, unknown>,
  path: string,
  errors: Errors,
  languages: readonly unknown[],
): ManifestServerSetting | null {
  const before: number = errors.items.length;
  if (!isSection(source['section'])) {
    errors.add(`${path}.section`, 'must be a dotted configuration section');
  }
  const label: string = readString(source, 'label', `${path}.`, errors);
  const description: string = readString(source, 'description', `${path}.`, errors);
  const fallback: unknown = source['default'];
  if (!isSettingValue(fallback)) {
    errors.add(`${path}.default`, 'must be a boolean or a string');
  }
  let options: ManifestServerSettingOption[] | undefined;
  if (source['options'] !== undefined) {
    if (!Array.isArray(source['options']) || source['options'].length === 0) {
      errors.add(`${path}.options`, 'must be a non-empty array of choices');
    } else {
      options = [];
      for (const option of source['options'] as unknown[]) {
        const choice: Record<string, unknown> | null = readObject(
          option,
          `${path}.options`,
          errors,
        );
        if (choice === null) {
          continue;
        }
        if (!isSettingValue(choice['value'])) {
          errors.add(`${path}.options`, 'must give each choice a boolean or string value');
          continue;
        }
        options.push({
          value: choice['value'],
          label: readString(choice, 'label', `${path}.options.`, errors),
        });
      }
    }
  }
  const advanced: boolean = readFlag(source['advanced'], `${path}.advanced`, errors);
  const startupOnly: boolean = readFlag(source['startupOnly'], `${path}.startupOnly`, errors);
  if (errors.items.length > before) {
    return null;
  }
  return {
    section: source['section'] as string,
    label,
    description,
    default: fallback as boolean | string,
    ...(options === undefined ? {} : { options }),
    ...(advanced ? { advanced } : {}),
    ...(startupOnly ? { startupOnly } : {}),
    ...readLensKind(source, languages),
  };
}

/**
 * Matches a command-line option a setting is passed as: a name, with no value of its own.
 */
const OPTION_PATTERN: RegExp = /^--?[A-Za-z0-9][A-Za-z0-9-]*$/;

/**
 * Validates how a contributed server takes its settings.
 * @param value The candidate.
 * @param path The dotted path, for failures.
 * @param errors The failure collector.
 * @returns Returns the delivery, or null when invalid.
 */
function readSettingsDelivery(
  value: unknown,
  path: string,
  errors: Errors,
): ManifestSettingsDelivery | null {
  const source: Record<string, unknown> | null = readObject(value, path, errors);
  if (source === null) {
    return null;
  }
  const before: number = errors.items.length;
  const pull: unknown = source['pull'];
  if (pull !== undefined && typeof pull !== 'boolean') {
    errors.add(`${path}.pull`, 'must be a boolean');
  }
  const push: unknown = source['push'];
  if (push !== undefined && (!Array.isArray(push) || !push.every(isSection))) {
    errors.add(`${path}.push`, 'must be an array of dotted configuration sections');
  }
  let startup: ManifestStartupSettings | undefined;
  if (source['startup'] !== undefined) {
    const table: Record<string, unknown> | null = readObject(
      source['startup'],
      `${path}.startup`,
      errors,
    );
    if (table !== null) {
      if (!isSection(table['section'])) {
        errors.add(`${path}.startup.section`, 'must be a dotted configuration section');
      }
      if (table['key'] !== undefined && !isSection(table['key'])) {
        errors.add(`${path}.startup.key`, 'must be a dotted key when present');
      }
      startup = {
        section: table['section'] as string,
        ...(table['key'] === undefined ? {} : { key: table['key'] as string }),
      };
    }
  }
  let settingArguments: ManifestSettingArgument[] | undefined;
  if (source['arguments'] !== undefined) {
    settingArguments = [];
    readContributionList(
      source['arguments'],
      `${path}.arguments`,
      errors,
      (entry: Record<string, unknown>, at: string): void => {
        if (!isSection(entry['section'])) {
          errors.add(`${at}.section`, 'must be a dotted configuration section');
        }
        if (typeof entry['flag'] !== 'string' || !OPTION_PATTERN.test(entry['flag'])) {
          errors.add(`${at}.flag`, 'must be a command-line option, such as --clang-tidy');
        }
        settingArguments?.push({
          section: entry['section'] as string,
          flag: entry['flag'] as string,
        });
      },
    );
  }
  if (errors.items.length > before) {
    return null;
  }
  return {
    ...(pull === undefined ? {} : { pull: pull as boolean }),
    ...(push === undefined ? {} : { push: push as readonly string[] }),
    ...(startup === undefined ? {} : { startup }),
    ...(settingArguments === undefined ? {} : { arguments: settingArguments }),
  };
}

/**
 * Walks an optional list of contributions, validating each entry is an object before handing it on.
 * @param value The candidate list.
 * @param path The dotted path for failures.
 * @param errors The failure collector.
 * @param read Reads one validated entry.
 */
function readContributionList(
  value: unknown,
  path: string,
  errors: Errors,
  read: (entry: Record<string, unknown>, path: string) => void,
): void {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value)) {
    errors.add(path, 'must be an array');
    return;
  }
  value.forEach((entry: unknown, index: number): void => {
    const source: Record<string, unknown> | null = readObject(entry, `${path}[${index}]`, errors);
    if (source !== null) {
      read(source, `${path}[${index}]`);
    }
  });
}

/**
 * Validates the runtime prerequisites.
 * @param value The candidate list.
 * @param errors The failure collector.
 * @returns Returns the requirements, empty when none are declared.
 */
function readRequirements(value: unknown, errors: Errors): readonly ManifestRequirement[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.add('requires', 'must be an array');
    return [];
  }
  const parsed: ManifestRequirement[] = [];
  value.forEach((entry: unknown, index: number): void => {
    const path: string = `requires[${index}]`;
    const source: Record<string, unknown> | null = readObject(entry, path, errors);
    if (source === null) {
      return;
    }
    const runtime: unknown = source['runtime'];
    if (typeof runtime !== 'string' || !KNOWN_RUNTIMES.includes(runtime)) {
      errors.add(`${path}.runtime`, `must be one of ${KNOWN_RUNTIMES.join(', ')}`);
      return;
    }
    const minimumVersion: unknown = source['minimumVersion'];
    if (minimumVersion !== undefined && typeof minimumVersion !== 'string') {
      errors.add(`${path}.minimumVersion`, 'must be a version string');
      return;
    }
    parsed.push({ runtime, minimumVersion });
  });
  return parsed;
}

/**
 * Validates an untrusted value as a plugin manifest.
 *
 * Refuses rather than repairs. A manifest describes code that will be downloaded and executed, so a
 * field that is not exactly what it should be is a reason to stop, not to guess — and every reason is
 * reported at once so an author can fix them in one pass.
 * @param value The parsed JSON to validate.
 * @param supported The plugin API to judge `apiVersion` against, defaulting to the one this build
 * implements. Lower it to ask what an older build would accept (the curated index chooses between
 * releases this way in its specs). Raising it above {@link PLUGIN_API_VERSION} is meaningless: the
 * contributions themselves are still validated against what this build knows.
 * @returns Returns the manifest, or the reasons it was refused.
 */
export function parsePluginManifest(
  value: unknown,
  supported: string = PLUGIN_API_VERSION,
): ManifestResult {
  const errors: Errors = new Errors();
  const source: Record<string, unknown> | null = readObject(value, 'manifest', errors);
  if (source === null) {
    return { manifest: null, errors: errors.items };
  }
  const apiVersion: unknown = source['apiVersion'];
  if (!isApiCompatible(apiVersion, supported)) {
    errors.add('apiVersion', `must be a semver this build can honour; it implements ${supported}`);
    return { manifest: null, errors: errors.items };
  }
  const id: string = readId(source, 'id', '', errors);
  const name: string = readString(source, 'name', '', errors);
  const description: string = readString(source, 'description', '', errors);
  const detail: string | undefined = readOptionalString(source, 'detail', '', errors);
  const licence: string | undefined = readCatalogueText(source['licence']);
  const repository: string | undefined = readCatalogueUrl(source['repository']);
  const homepage: string | undefined = readCatalogueUrl(source['homepage']);
  const version: string = readString(source, 'version', '', errors);
  const contributes: ManifestContributions = readContributions(source['contributes'], errors);
  const requires: readonly ManifestRequirement[] = readRequirements(source['requires'], errors);
  const provision: ManifestProvision | null = readProvision(source['provision'], errors);
  if (errors.items.length > 0 || provision === null) {
    return { manifest: null, errors: errors.items };
  }
  return {
    manifest: {
      id,
      name,
      description,
      version,
      apiVersion: apiVersion as string,
      detail,
      licence,
      repository,
      homepage,
      provision,
      contributes,
      requires,
    },
    errors: [],
  };
}
