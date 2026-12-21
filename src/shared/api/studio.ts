/**
 * The `.studio` project-persistence model and its serialization, kept platform-neutral so both the
 * main process (which reads and writes the files) and the renderer (which edits the configurations)
 * share one contract. The shared `workspace.json` holds the run configurations a team commits; the
 * per-developer `workspace.user.json` holds only transient selections and is git-ignored. Parsing is
 * deliberately defensive: the files are hand-editable and may be edited outside the app, so malformed
 * input degrades to defaults rather than throwing.
 */

import { parseWorkspacePermissions, WorkspacePermissionSettings } from './ai/workspace-permissions';
import { isBrowserId, webAddress } from './browsers';
import { sanitizeExcludedCommands } from './excluded-commands';
import { sanitizeExcludedFiles } from './excluded-files';

/**
 * The name of the folder holding a workspace's persisted studio configuration.
 */
export const STUDIO_DIR: string = '.studio';

/**
 * The name of the shared, committed configuration file.
 */
export const STUDIO_WORKSPACE_FILE: string = 'workspace.json';

/**
 * The name of the per-developer, git-ignored configuration file.
 */
export const STUDIO_USER_FILE: string = 'workspace.user.json';

/**
 * The `.gitignore` pattern seeded so per-developer studio files are never committed.
 */
export const STUDIO_USER_IGNORE: string = '.studio/*.user.json';

/**
 * The current schema version written to both files, so a future format change can be detected.
 */
export const STUDIO_SCHEMA_VERSION: number = 1;

/**
 * Whether a run configuration launches normally or under the debugger.
 */
export type RunMode = 'run' | 'debug';

/**
 * Where a run configuration's terminal presents: in the workspace's terminal panel (the default),
 * or with the terminal panel popped out into its own OS window.
 */
export type RunPresentation = 'panel' | 'window';

/**
 * What is built before a configuration runs: nothing when a build exists (building when none does), a
 * plain build, or a rebuild.
 */
export type RunBeforeRun = 'last-build' | 'build' | 'rebuild';

/**
 * Where a debuggee's console is, for a debugger that offers both.
 */
export type RunDebugConsole = 'integrated-terminal' | 'debug-console';

/**
 * The {@link RunConfiguration.openBrowser} value that opens the first address on this computer the
 * program prints, which is how most dev servers say they are listening ("Local: http://localhost:5173/").
 */
export const OPEN_PRINTED_ADDRESS: string = 'printed';

/**
 * The provider kind stamped on a compound configuration, which is launched by Studio itself (by starting
 * its members) rather than by any one ecosystem's provider.
 */
export const COMPOUND_PROVIDER_KIND: string = 'compound';

/**
 * A single run/build configuration — the shared, committed unit a user selects and runs. Its optional
 * fields carry the per-language variation (build configuration, target, program, arguments,
 * environment, working directory) the Configure UI edits; the required fields identify it and bind it
 * to the provider that runs it.
 *
 * A configuration that names {@link RunConfiguration.members} is a **compound**: it launches those
 * configurations in parallel instead of a command of its own, so "start the database, the back end, and
 * the front end" is one press and each member stays an individually stoppable run.
 */
export interface RunConfiguration {
  /**
   * Gets the stable identifier of the run configuration.
   */
  readonly id: string;

  /**
   * Gets the display name of the run configuration.
   */
  readonly name: string;

  /**
   * Gets the kind of project system that runs this configuration (for example `dotnet`).
   */
  readonly providerKind: string;

  /**
   * Gets the selected build-configuration id (a {@link import('./project-system').BuildConfiguration}
   * id), or undefined when the provider has no build-configuration axis.
   */
  readonly buildConfiguration?: string;

  /**
   * Gets the selected target-option id (a {@link import('./project-system').TargetOption} id), or
   * undefined when the provider has no target axis.
   */
  readonly target?: string;

  /**
   * Gets the program to launch, or undefined to let the provider resolve it.
   */
  readonly program?: string;

  /**
   * Gets the launch arguments, or undefined when there are none.
   */
  readonly args?: readonly string[];

  /**
   * Gets the environment variables to launch with, or undefined when there are none.
   */
  readonly env?: Readonly<Record<string, string>>;

  /**
   * Gets the working directory to launch in, or undefined to use the workspace root.
   */
  readonly cwd?: string;

  /**
   * Gets whether the configuration launches normally or under the debugger.
   */
  readonly mode: RunMode;

  /**
   * Gets where the configuration's terminal presents, or undefined for the default (the workspace's
   * terminal panel). `window` pops the terminal panel out into its own OS window — the whole panel
   * presents there, with this run's session active.
   */
  readonly presentation?: RunPresentation;

  /**
   * Gets what is built before the configuration runs, or undefined for a plain build. Only a
   * configuration whose run has a build step reads it.
   */
  readonly beforeRun?: RunBeforeRun;

  /**
   * Gets whether the debugger stops on the program's first line, or undefined for no.
   */
  readonly stopAtEntry?: boolean;

  /**
   * Gets where a debuggee's console is, or undefined for the adapter's usual place. Only an adapter
   * that supports both reads it.
   */
  readonly debugConsole?: RunDebugConsole;

  /**
   * Gets the CMake build folder relative to the workspace root, or undefined for `build`.
   */
  readonly cmakeBuildFolder?: string;

  /**
   * Gets the ids of the configurations a compound launches in parallel, or undefined for an ordinary
   * configuration. A compound's own command fields are ignored — its members carry them.
   */
  readonly members?: readonly string[];

  /**
   * Gets whether this is the workspace's default configuration — the one a single-press Run acts on
   * without a picker (Mission Control's per-agent Run button, for instance). At most one configuration
   * in a workspace should carry it; when a hand-edited file marks several, the first in declaration
   * order wins ({@link resolveDefaultRunConfiguration}). Undefined (the common case) means not the
   * default, and a workspace with no default simply offers nothing to single-press.
   */
  readonly default?: boolean;

  /**
   * Gets what opens in a browser when the configuration runs (#1060): {@link OPEN_PRINTED_ADDRESS} for
   * the first address on this computer the program prints, an `http:` or `https:` address to open once
   * the program is up, or undefined to open nothing (the default).
   */
  readonly openBrowser?: string;

  /**
   * Gets the browser {@link openBrowser} opens in, instead of Settings › Browser: `system` or a
   * browser's identifier (`chrome`, `firefox`, `edge`…, the same on every platform), or undefined to
   * follow Settings.
   */
  readonly browser?: string;
}

/**
 * The shared, committed `.studio/workspace.json` model: the run configurations the team shares and the
 * pinned provider selection, when one is set.
 */
export interface StudioWorkspace {
  /**
   * Gets the schema version the file was written with.
   */
  readonly version: number;

  /**
   * Gets the shared run configurations.
   */
  readonly runConfigurations: readonly RunConfiguration[];

  /**
   * Gets the pinned project-system kind for the workspace, or undefined to let detection decide.
   */
  readonly providerKind?: string;

  /**
   * Gets the commands the team excludes from agents' sandbox in this workspace (#1163), or undefined
   * for none. Committed, so it arrives with a clone: Studio applies it only once the user has reviewed
   * exactly this list in the workspace.
   */
  readonly excludedCommands?: readonly string[];

  /**
   * Gets the files and folders excluded from the explorers, Expand All and Find (#1252), as canonical
   * workspace-relative paths, or undefined for none.
   */
  readonly excludedFiles?: readonly string[];

  /**
   * Gets the agent permissions the workspace sets for itself (#1167), or undefined for none. Committed,
   * so it arrives with a clone: what narrows the global permissions applies at once, and what widens
   * them only once this computer's user has accepted it for the folder.
   */
  readonly permissions?: WorkspacePermissionSettings;
}

/**
 * The per-developer, git-ignored `.studio/workspace.user.json` model: only transient selections — never
 * a redefinition of a shared configuration. This is the whole of the shared-vs-user precedence rule:
 * the user file layers a *selection* over the shared configurations, it does not override their fields.
 */
export interface StudioUser {
  /**
   * Gets the schema version the file was written with.
   */
  readonly version: number;

  /**
   * Gets the id of the last-selected run configuration, or undefined when none was selected.
   */
  readonly selectedRunConfigurationId?: string;

  /**
   * Gets the id of the last-selected target option, or undefined when none was selected.
   */
  readonly lastTarget?: string;

  /**
   * Gets the id of the last-selected build configuration, or undefined when none was selected.
   */
  readonly lastBuildConfiguration?: string;

  /**
   * Gets whether the debugger breaks on uncaught exceptions, or undefined for the default, yes.
   */
  readonly breakOnUncaughtExceptions?: boolean;

  /**
   * Gets whether the debugger breaks on every exception, or undefined for the default, no.
   */
  readonly breakOnAllExceptions?: boolean;

  /**
   * Gets the Debug panel's watch expressions, or undefined when there are none.
   */
  readonly watchExpressions?: readonly string[];
}

/**
 * The merged view of a workspace's studio configuration: the shared workspace file and the developer's
 * user file, returned together (not deep-merged) so the renderer can layer the transient selections
 * over the shared configurations.
 */
export interface StudioSnapshot {
  /**
   * Gets the shared workspace configuration.
   */
  readonly workspace: StudioWorkspace;

  /**
   * Gets the developer's transient user configuration.
   */
  readonly user: StudioUser;
}

/**
 * Builds an empty shared workspace configuration at the current schema version.
 * @returns Returns the default shared configuration.
 */
export function defaultWorkspace(): StudioWorkspace {
  return { version: STUDIO_SCHEMA_VERSION, runConfigurations: [] };
}

/**
 * Builds an empty user configuration at the current schema version.
 * @returns Returns the default user configuration.
 */
export function defaultUser(): StudioUser {
  return { version: STUDIO_SCHEMA_VERSION };
}

/**
 * Builds an empty snapshot (default shared and user configurations).
 * @returns Returns the default snapshot.
 */
export function emptySnapshot(): StudioSnapshot {
  return { workspace: defaultWorkspace(), user: defaultUser() };
}

/**
 * Reads a defined string field from a record, or undefined when absent or not a non-empty string.
 * @param record The record to read from.
 * @param key The field name.
 * @returns Returns the trimmed string, or undefined.
 */
function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value: unknown = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Coerces an unknown value to a plain record, or null when it is not an object.
 * @param value The value to coerce.
 * @returns Returns the record, or null.
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Parses a single run configuration defensively, dropping it (returning null) when its required
 * identity fields are missing or malformed and coercing its optional fields. Exported so an authoring
 * path (the agent's run-configuration tools) validates and normalises exactly as the file reader does.
 * @param value The raw configuration.
 * @returns Returns the configuration, or null when it is unusable.
 */
export function parseRunConfiguration(value: unknown): RunConfiguration | null {
  const record: Record<string, unknown> | null = asRecord(value);
  if (record === null) {
    return null;
  }
  const id: string | undefined = optionalString(record, 'id');
  const name: string | undefined = optionalString(record, 'name');
  const members: readonly string[] | undefined = parseMembers(record['members']);
  // A compound is launched by Studio, not by an ecosystem provider, so it needs no authored kind: a
  // hand-written (or agent-written) compound that omits one still parses.
  const providerKind: string | undefined =
    optionalString(record, 'providerKind') ??
    (members === undefined ? undefined : COMPOUND_PROVIDER_KIND);
  if (id === undefined || name === undefined || providerKind === undefined) {
    return null;
  }
  const args: unknown = record['args'];
  const env: Record<string, unknown> | null = asRecord(record['env']);
  return {
    id,
    name,
    providerKind,
    buildConfiguration: optionalString(record, 'buildConfiguration'),
    target: optionalString(record, 'target'),
    program: optionalString(record, 'program'),
    args: Array.isArray(args)
      ? args.filter((arg: unknown): arg is string => typeof arg === 'string')
      : undefined,
    env:
      env === null
        ? undefined
        : Object.fromEntries(
            Object.entries(env).filter(
              (entry: [string, unknown]): entry is [string, string] => typeof entry[1] === 'string',
            ),
          ),
    mode: record['mode'] === 'debug' ? 'debug' : 'run',
    presentation:
      record['presentation'] === 'window'
        ? 'window'
        : record['presentation'] === 'panel'
          ? 'panel'
          : undefined,
    members,
    default: record['default'] === true ? true : undefined,
    beforeRun:
      record['beforeRun'] === 'last-build' ||
      record['beforeRun'] === 'build' ||
      record['beforeRun'] === 'rebuild'
        ? record['beforeRun']
        : undefined,
    stopAtEntry: record['stopAtEntry'] === true ? true : undefined,
    debugConsole:
      record['debugConsole'] === 'integrated-terminal' || record['debugConsole'] === 'debug-console'
        ? record['debugConsole']
        : undefined,
    cmakeBuildFolder: safeBuildFolder(optionalString(record, 'cmakeBuildFolder')),
    openBrowser:
      record['openBrowser'] === OPEN_PRINTED_ADDRESS
        ? OPEN_PRINTED_ADDRESS
        : webAddress(record['openBrowser']),
    browser: isBrowserId(record['browser']) ? record['browser'] : undefined,
  };
}

/**
 * Reads a CMake build folder, which ends up in a shell command: only a plain relative path is kept, so
 * a hand-edited or agent-written file cannot smuggle anything else in.
 * @param folder The raw folder.
 * @returns Returns the folder, or undefined when it is not one.
 */
export function safeBuildFolder(folder: string | undefined): string | undefined {
  return folder !== undefined &&
    /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(folder) &&
    !folder.split('/').includes('..')
    ? folder
    : undefined;
}

/**
 * Parses a compound's member ids, keeping only non-empty strings and dropping the field entirely when
 * nothing usable remains — so an ordinary configuration and a compound whose members were all malformed
 * both read as "not a compound" rather than as an empty compound that launches nothing.
 * @param value The raw `members` value.
 * @returns Returns the member ids, or undefined when there are none.
 */
function parseMembers(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const members: string[] = value.filter(
    (member: unknown): member is string => typeof member === 'string' && member.length > 0,
  );
  return members.length > 0 ? members : undefined;
}

/**
 * Determines whether a configuration is a compound (it launches other configurations rather than a
 * command of its own).
 * @param configuration The configuration to test.
 * @returns Returns true when the configuration is a compound.
 */
export function isCompoundConfiguration(configuration: RunConfiguration): boolean {
  return configuration.members !== undefined && configuration.members.length > 0;
}

/**
 * Expands a configuration into the leaf configurations a Start actually launches: itself for an ordinary
 * configuration, or its members (recursively, since a compound may name another compound) for a
 * compound.
 *
 * Deliberately total rather than throwing: the file is hand-editable, so a member naming nothing is
 * dropped and a cycle — including a compound naming itself — is broken by visiting each configuration at
 * most once. A compound that expands to nothing returns an empty list, and the caller starts nothing.
 * @param configuration The configuration to expand.
 * @param all Every configuration in the workspace, used to resolve member ids.
 * @returns Returns the leaf configurations to launch, in declaration order and without duplicates.
 */
export function expandRunConfiguration(
  configuration: RunConfiguration,
  all: readonly RunConfiguration[],
): readonly RunConfiguration[] {
  const byId: Map<string, RunConfiguration> = new Map<string, RunConfiguration>(
    all.map((candidate: RunConfiguration): [string, RunConfiguration] => [candidate.id, candidate]),
  );
  const leaves: RunConfiguration[] = [];
  const visited: Set<string> = new Set<string>();

  const walk: (current: RunConfiguration) => void = (current: RunConfiguration): void => {
    if (visited.has(current.id)) {
      return;
    }
    visited.add(current.id);
    if (!isCompoundConfiguration(current)) {
      leaves.push(current);
      return;
    }
    for (const memberId of current.members ?? []) {
      const member: RunConfiguration | undefined = byId.get(memberId);
      if (member !== undefined) {
        walk(member);
      }
    }
  };

  walk(configuration);
  return leaves;
}

/**
 * Parses the shared `workspace.json` contents defensively, returning defaults for malformed input and
 * dropping any run configuration that cannot be parsed.
 * @param raw The parsed JSON value (or any value), never trusted.
 * @returns Returns the shared configuration.
 */
export function parseWorkspace(raw: unknown): StudioWorkspace {
  const record: Record<string, unknown> | null = asRecord(raw);
  if (record === null) {
    return defaultWorkspace();
  }
  const version: number =
    typeof record['version'] === 'number' ? record['version'] : STUDIO_SCHEMA_VERSION;
  const rawConfigurations: unknown = record['runConfigurations'];
  const runConfigurations: RunConfiguration[] = Array.isArray(rawConfigurations)
    ? rawConfigurations
        .map(parseRunConfiguration)
        .filter(
          (configuration: RunConfiguration | null): configuration is RunConfiguration =>
            configuration !== null,
        )
    : [];
  const excludedCommands: readonly string[] = sanitizeExcludedCommands(record['excludedCommands']);
  const excludedFiles: readonly string[] = sanitizeExcludedFiles(record['excludedFiles']);
  const permissions: WorkspacePermissionSettings | undefined = parseWorkspacePermissions(
    record['permissions'],
  );
  return {
    version,
    runConfigurations,
    providerKind: optionalString(record, 'providerKind'),
    // Kept only when there are some, so a workspace without them writes the file it always did.
    ...(excludedCommands.length === 0 ? {} : { excludedCommands }),
    ...(excludedFiles.length === 0 ? {} : { excludedFiles }),
    ...(permissions === undefined ? {} : { permissions }),
  };
}

/**
 * Parses the per-developer `workspace.user.json` contents defensively. Only the transient selection
 * fields are read; any other field a hand-edit might add is ignored, enforcing that the user file never
 * redefines a shared configuration.
 * @param raw The parsed JSON value (or any value), never trusted.
 * @returns Returns the user configuration.
 */
export function parseUser(raw: unknown): StudioUser {
  const record: Record<string, unknown> | null = asRecord(raw);
  if (record === null) {
    return defaultUser();
  }
  const version: number =
    typeof record['version'] === 'number' ? record['version'] : STUDIO_SCHEMA_VERSION;
  return {
    version,
    selectedRunConfigurationId: optionalString(record, 'selectedRunConfigurationId'),
    lastTarget: optionalString(record, 'lastTarget'),
    lastBuildConfiguration: optionalString(record, 'lastBuildConfiguration'),
    breakOnUncaughtExceptions:
      typeof record['breakOnUncaughtExceptions'] === 'boolean'
        ? record['breakOnUncaughtExceptions']
        : undefined,
    breakOnAllExceptions:
      typeof record['breakOnAllExceptions'] === 'boolean'
        ? record['breakOnAllExceptions']
        : undefined,
    watchExpressions: Array.isArray(record['watchExpressions'])
      ? record['watchExpressions'].filter(
          (expression: unknown): expression is string => typeof expression === 'string',
        )
      : undefined,
  };
}

/**
 * Serializes a shared configuration to pretty-printed JSON with a trailing newline, so committed files
 * diff cleanly.
 * @param workspace The shared configuration.
 * @returns Returns the file contents.
 */
export function serializeWorkspace(workspace: StudioWorkspace): string {
  return `${JSON.stringify(workspace, null, 2)}\n`;
}

/**
 * Serializes a user configuration to pretty-printed JSON with a trailing newline.
 * @param user The user configuration.
 * @returns Returns the file contents.
 */
export function serializeUser(user: StudioUser): string {
  return `${JSON.stringify(user, null, 2)}\n`;
}

/**
 * Resolves the effective selected run configuration from a snapshot, applying the shared-vs-user
 * precedence: the user's selection wins when it still names an existing shared configuration, otherwise
 * the first shared configuration is used, or null when there are none. The user file can only *select*
 * among shared configurations; a stale selection never invents one.
 * @param snapshot The merged snapshot.
 * @returns Returns the selected configuration, or null when there are none.
 */
export function resolveSelectedRunConfiguration(snapshot: StudioSnapshot): RunConfiguration | null {
  const configurations: readonly RunConfiguration[] = snapshot.workspace.runConfigurations;
  if (configurations.length === 0) {
    return null;
  }
  const selected: RunConfiguration | undefined = configurations.find(
    (configuration: RunConfiguration): boolean =>
      configuration.id === snapshot.user.selectedRunConfigurationId,
  );
  return selected ?? configurations[0];
}

/**
 * Resolves a workspace's default run configuration: the one flagged {@link RunConfiguration.default},
 * or null when none is. Unlike {@link resolveSelectedRunConfiguration} there is deliberately no fall
 * back to the first configuration — the default is an explicit designation, and its absence is exactly
 * what tells a single-press surface (the Mission Control Run button) it has nothing to run. When a
 * hand-edited file flags more than one, the first in declaration order wins, so the result is always a
 * single configuration or null.
 * @param configurations The workspace's run configurations.
 * @returns Returns the default configuration, or null when none is flagged.
 */
export function resolveDefaultRunConfiguration(
  configurations: readonly RunConfiguration[],
): RunConfiguration | null {
  return (
    configurations.find(
      (configuration: RunConfiguration): boolean => configuration.default === true,
    ) ?? null
  );
}

/**
 * Reports what is wrong with a set of run configurations, as human-readable issues an author (a person
 * or an agent) can act on: duplicate ids, compound members that name nothing, and compound cycles.
 *
 * This is the *authoring* check, deliberately stricter than the *reading* path: the file reader is
 * total ({@link expandRunConfiguration} simply drops what it cannot resolve, so a half-edited file
 * still runs what it can), whereas writing a configuration that names a missing member is a mistake
 * worth refusing before it reaches disk.
 * @param configurations The full set to validate.
 * @returns Returns the issues found, empty when the set is sound.
 */
export function findRunConfigurationIssues(
  configurations: readonly RunConfiguration[],
): readonly string[] {
  const issues: string[] = [];
  const byId: Map<string, RunConfiguration> = new Map<string, RunConfiguration>();
  for (const configuration of configurations) {
    if (byId.has(configuration.id)) {
      issues.push(`Duplicate run configuration id "${configuration.id}".`);
    }
    byId.set(configuration.id, configuration);
  }

  for (const configuration of configurations) {
    for (const memberId of configuration.members ?? []) {
      if (memberId === configuration.id) {
        issues.push(`Compound "${configuration.id}" names itself as a member.`);
      } else if (!byId.has(memberId)) {
        issues.push(
          `Compound "${configuration.id}" names a member "${memberId}" that does not exist.`,
        );
      }
    }
  }

  // Depth-first search over the compound graph, reporting each cycle once (from its lowest-sorting id).
  const state: Map<string, 'visiting' | 'done'> = new Map<string, 'visiting' | 'done'>();
  const walk: (configuration: RunConfiguration, trail: readonly string[]) => void = (
    configuration: RunConfiguration,
    trail: readonly string[],
  ): void => {
    if (state.get(configuration.id) === 'done') {
      return;
    }
    if (state.get(configuration.id) === 'visiting') {
      const cycle: readonly string[] = [
        ...trail.slice(trail.indexOf(configuration.id)),
        configuration.id,
      ];
      issues.push(`Compound cycle: ${cycle.join(' → ')}.`);
      return;
    }
    state.set(configuration.id, 'visiting');
    for (const memberId of configuration.members ?? []) {
      const member: RunConfiguration | undefined = byId.get(memberId);
      if (member !== undefined && member.id !== configuration.id) {
        walk(member, [...trail, configuration.id]);
      }
    }
    state.set(configuration.id, 'done');
  };
  for (const configuration of configurations) {
    walk(configuration, []);
  }

  return [...new Set(issues)];
}
