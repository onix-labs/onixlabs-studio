import { migratePermissions } from '@shared/api/ai-types';
import type { MigratedPermissions } from '@shared/api/ai-types';
import type {
  AiSettings,
  ApplicationSettings,
  AppearanceSettings,
  MarkdownEditorSettings,
  SettingsOverrides,
  TextEditorSettings,
  WorkspacesSettings,
} from './settings';

/**
 * Defines the legacy text editor settings format (a flat object without profiles), retained so
 * settings persisted by an earlier version can be migrated forward.
 */
type LegacyTextEditorSettings = Partial<TextEditorSettings>;

/**
 * Defines the legacy profile-aware text editor format: global settings beside a list of named,
 * many-language profiles. The profiles were retired for per-language overrides and are dropped rather
 * than carried forward, so only the global half is typed here.
 */
interface LegacyProfileAwareTextEditorSettings {
  /**
   * Gets the global default text editor settings.
   */
  readonly global: Partial<TextEditorSettings>;

  /**
   * Gets the retired profile list, read for its presence only.
   */
  readonly profiles: readonly unknown[];
}

/**
 * Defines the legacy persisted settings shape (nested section objects) accepted by the migration path.
 * The current format is a flat map keyed by the dotted setting keys.
 */
interface LegacyAppSettings {
  /**
   * Gets the persisted application settings, if any.
   */
  readonly application?: Partial<ApplicationSettings>;

  /**
   * Gets the persisted appearance settings, if any.
   */
  readonly appearance?: Partial<AppearanceSettings>;

  /**
   * Gets the persisted text editor settings, in either the legacy flat or the profile-aware format.
   */
  readonly textEditor?: LegacyTextEditorSettings | LegacyProfileAwareTextEditorSettings;

  /**
   * Gets the persisted markdown editor settings, if any.
   */
  readonly markdownEditor?: Partial<MarkdownEditorSettings>;

  /**
   * Gets the persisted AI agent settings, if any.
   */
  readonly ai?: Partial<AiSettings>;

  /**
   * Gets the persisted workspace settings, if any.
   */
  readonly workspaces?: Partial<WorkspacesSettings>;
}

/**
 * Restores the sparse override map from a persisted value, migrating the legacy nested format forward
 * when present. A value already in the flat format (dotted keys) passes through; a legacy nested value
 * is flattened; anything else yields an empty map. Pure — the caller supplies the raw persisted value.
 * @param raw The raw persisted settings value read from the store.
 * @returns Returns the restored sparse override map.
 */
export function restoreOverrides(raw: unknown): SettingsOverrides {
  if (raw === null || typeof raw !== 'object') {
    return {};
  }

  const record: Record<string, unknown> = raw as Record<string, unknown>;
  const flat: SettingsOverrides = Object.keys(record).some((key: string): boolean =>
    key.includes('.'),
  )
    ? { ...record }
    : migrateLegacy(record);

  return migrateAiConnections(flat);
}

/**
 * Carries a pre-connections user's AI choices forward onto the seeded connections: their selected
 * provider becomes the active connection and their per-provider model selections become the
 * per-connection selections (the seeded connection ids match the old provider ids, so the mapping is
 * one-to-one). The seeded connection list itself comes from the registry default, so this only fills
 * the active id and model map when they are absent — it never overwrites values the user already has.
 *
 * Hardened against partial or malformed legacy blobs: a missing, empty, or non-string `ai.provider` is
 * skipped (leaving the default active connection), and the legacy `ai.models` map is copied only for its
 * string entries. An unknown provider value is carried across as-is; the engine falls back to an
 * available connection at load time when it does not resolve.
 * @param overrides The restored override map.
 * @returns Returns the override map with the AI connection selections forward-filled.
 */
function migrateAiConnections(overrides: SettingsOverrides): SettingsOverrides {
  const result: Record<string, unknown> = { ...overrides };

  const provider: unknown = result['ai.provider'];
  if (!('ai.activeConnectionId' in result) && typeof provider === 'string' && provider.length > 0) {
    result['ai.activeConnectionId'] = provider;
  }

  const models: unknown = result['ai.models'];
  if (!('ai.connectionModels' in result) && typeof models === 'object' && models !== null) {
    const stringEntries: [string, string][] = Object.entries(
      models as Record<string, unknown>,
    ).filter((entry: [string, unknown]): entry is [string, string] => typeof entry[1] === 'string');
    if (stringEntries.length > 0) {
      result['ai.connectionModels'] = Object.fromEntries(stringEntries);
    }
  }

  // The legacy keys go once they have been read. Copying them forward but leaving them behind kept a
  // dead `ai.provider` in every upgraded profile indefinitely — settings the user cannot see, cannot
  // edit, and that no longer decide anything, sitting next to the keys that replaced them. A migration
  // that never finishes is not a migration.
  delete result['ai.provider'];
  delete result['ai.models'];

  // Named, many-language editor profiles were retired for per-language overrides edited on each
  // language's page. They are dropped rather than expanded: the shape (first matching profile wins)
  // had no faithful per-language equivalent worth preserving.
  delete result['textEditor.profiles'];

  // Right alignment of the ribbon was retired. A profile that chose it falls back to the default.
  if (result['appearance.ribbonAlignment'] === 'right') {
    delete result['appearance.ribbonAlignment'];
  }

  // Showing notifications over the ribbon was retired; the stack always sits bottom right.
  delete result['notifications.position'];

  // "Undo history" read as the app's undo depth but bounded only the window-layout stack, which
  // nothing offers to undo; it goes until undo is designed per capability.
  delete result['application.undoStackSize'];

  // The print margin moved from Application to each capability that prints. Both inherit the one
  // margin the user had chosen, so nothing prints differently after the upgrade.
  moveKey(result, 'application.printMargin', [
    'textEditor.printMargin',
    'markdownEditor.printMargin',
  ]);

  // The log level moved to System Monitor, beside the logs it governs.
  moveKey(result, 'application.logLevel', ['systemMonitor.logLevel']);

  // The two Notify When … Finishes settings became notification types (#1486).
  migrateFinishNotifications(result, 'notifications.agentFinished', ['agent']);
  migrateFinishNotifications(result, 'notifications.runFinished', ['run', 'build']);

  // Allow Edits and the per-tool policies became Custom and a level per permission (#1168).
  migrateAgentPermissions(result);

  // Line height stopped being something a language can override: it is a multiple of the font size,
  // and the font is global. A stored override would sit there unseen, so it goes.
  dropLanguageOverride(result, 'lineHeight');

  return dropGuessedContextWindows(result);
}

/**
 * Moves a stored value from a retired key to the keys that replaced it, filling each only where the
 * user has no value of its own, then removes the retired key.
 * @param overrides The override map, updated in place.
 * @param from The retired key.
 * @param to The keys that replaced it.
 */
function moveKey(overrides: Record<string, unknown>, from: string, to: readonly string[]): void {
  if (!(from in overrides)) {
    return;
  }
  for (const key of to) {
    if (!(key in overrides)) {
      overrides[key] = overrides[from];
    }
  }
  delete overrides[from];
}

/**
 * Carries a retired Notify When … Finishes choice onto the notification types that replaced it, then
 * removes it. Those types pop up by default, as `always` did, so only the other two choices need
 * storing: `failures` sends successes to the history, and `never` — which still recorded the end in
 * the tray — sends both there. A choice the user has already made for a type is kept.
 * @param overrides The override map, updated in place.
 * @param from The retired key.
 * @param prefixes The type prefixes it governed: `agent` covers `agent.finished` and `agent.failed`.
 */
function migrateFinishNotifications(
  overrides: Record<string, unknown>,
  from: string,
  prefixes: readonly string[],
): void {
  if (!(from in overrides)) {
    return;
  }
  const choice: unknown = overrides[from];
  delete overrides[from];
  if (choice !== 'failures' && choice !== 'never') {
    return;
  }
  const stored: unknown = overrides['notifications.types'];
  const types: Record<string, unknown> =
    typeof stored === 'object' && stored !== null && !Array.isArray(stored)
      ? { ...(stored as Record<string, unknown>) }
      : {};
  for (const prefix of prefixes) {
    types[`${prefix}.finished`] ??= 'history';
    if (choice === 'never') {
      types[`${prefix}.failed`] ??= 'history';
    }
  }
  overrides['notifications.types'] = types;
}

/**
 * Carries the agent permissions of an earlier build — the Allow Edits posture and a policy per tool —
 * into a posture and a level per permission (#1168), never letting an agent do more without asking than
 * it could before, then removes the per-tool policies. Levels already stored (after a downgrade and an
 * upgrade) are merged at the strictest, and no Deny is lost. Runs once: after it, neither
 * `auto-edits` nor `ai.toolPolicies` is stored, and a profile without them is left exactly as it is.
 * @param overrides The override map, updated in place.
 */
function migrateAgentPermissions(overrides: Record<string, unknown>): void {
  const posture: unknown = overrides['ai.permissionPosture'];
  if (!('ai.toolPolicies' in overrides) && posture !== 'auto-edits') {
    return;
  }
  const migrated: MigratedPermissions = migratePermissions({
    posture,
    policies: overrides['ai.toolPolicies'],
    levels: overrides['ai.permissionLevels'],
    deniedTools: overrides['ai.deniedTools'],
  });
  delete overrides['ai.toolPolicies'];
  if (migrated.posture === 'prompt') {
    delete overrides['ai.permissionPosture'];
  } else {
    overrides['ai.permissionPosture'] = migrated.posture;
  }
  putOrDrop(overrides, 'ai.permissionLevels', migrated.levels, Object.keys(migrated.levels).length);
  putOrDrop(overrides, 'ai.deniedTools', migrated.deniedTools, migrated.deniedTools.length);
}

/**
 * Stores a value, or removes the key when the value is empty, so a migration leaves no empty entry.
 * @param overrides The override map, updated in place.
 * @param key The key.
 * @param value The value.
 * @param size How many entries the value has.
 */
function putOrDrop(
  overrides: Record<string, unknown>,
  key: string,
  value: unknown,
  size: number,
): void {
  if (size === 0) {
    delete overrides[key];
  } else {
    overrides[key] = value;
  }
}

/**
 * Removes one field from every language's stored overrides, dropping a language left with none.
 * @param overrides The override map, updated in place.
 * @param field The per-language field that can no longer be overridden.
 */
function dropLanguageOverride(overrides: Record<string, unknown>, field: string): void {
  const stored: unknown = overrides['textEditor.languageOverrides'];
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return;
  }
  const kept: Record<string, unknown> = {};
  for (const [language, values] of Object.entries(stored as Record<string, unknown>)) {
    if (typeof values !== 'object' || values === null || Array.isArray(values)) {
      kept[language] = values;
      continue;
    }
    const rest: Record<string, unknown> = { ...(values as Record<string, unknown>) };
    delete rest[field];
    if (Object.keys(rest).length > 0) {
      kept[language] = rest;
    }
  }
  overrides['textEditor.languageOverrides'] = kept;
}

/**
 * The setting recording which format the stored connections are in, written only here.
 */
const CONNECTIONS_FORMAT_KEY: string = 'ai.connectionsFormat';

/**
 * The connections format in which every stored context window is one a provider stated (agent protocol
 * 1.13.0). Before it, a window could be a harness's guess or a default Studio filled in.
 */
const STATED_WINDOWS_FORMAT: number = 2;

/**
 * Removes every context window stored before windows had to be stated by the provider, once.
 *
 * ⛔ All of them, because nothing recorded which were stated and which were guessed — every Claude model
 * was saved at a 200K family floor, every hand-added one at a 32K default — and a guess left in place is
 * shown in settings as the model's capacity. Each connection's last model check goes too, so the next
 * check rediscovers straight away and a provider that does state its windows has them back.
 *
 * ⚠️ Once, not every load: a window stored after this is the provider's, and the marker is what keeps a
 * later load from discarding it.
 * @param overrides The restored override map.
 * @returns Returns the override map with stored windows removed and the format marked.
 */
function dropGuessedContextWindows(overrides: Record<string, unknown>): Record<string, unknown> {
  if (overrides[CONNECTIONS_FORMAT_KEY] === STATED_WINDOWS_FORMAT) {
    return overrides;
  }
  const connections: unknown = overrides['ai.connections'];
  return {
    ...overrides,
    ...(Array.isArray(connections)
      ? { 'ai.connections': connections.map(withoutStoredWindows) }
      : {}),
    [CONNECTIONS_FORMAT_KEY]: STATED_WINDOWS_FORMAT,
  };
}

/**
 * Removes a stored connection's model windows and its last model check, leaving anything that is not a
 * connection untouched.
 * @param connection The stored connection.
 * @returns Returns the connection without them.
 */
function withoutStoredWindows(connection: unknown): unknown {
  if (typeof connection !== 'object' || connection === null) {
    return connection;
  }
  const stripped: Record<string, unknown> = { ...(connection as Record<string, unknown>) };
  delete stripped['modelCheck'];
  const models: unknown = stripped['models'];
  if (Array.isArray(models)) {
    stripped['models'] = models.map((model: unknown): unknown => {
      if (typeof model !== 'object' || model === null) {
        return model;
      }
      const kept: Record<string, unknown> = { ...(model as Record<string, unknown>) };
      delete kept['contextWindow'];
      return kept;
    });
  }
  return stripped;
}

/**
 * Determines whether the persisted text editor settings use the profile-aware format.
 * @param settings The persisted text editor settings.
 * @returns Returns true when the settings use the profile-aware format; otherwise, false.
 */
function isProfileAwareFormat(
  settings: LegacyTextEditorSettings | LegacyProfileAwareTextEditorSettings | undefined,
): settings is LegacyProfileAwareTextEditorSettings {
  return settings !== undefined && 'global' in settings && 'profiles' in settings;
}

/**
 * Migrates the legacy nested settings shape into the flat override map, preserving only values the
 * user had set.
 * @param legacy The persisted legacy settings.
 * @returns Returns the migrated sparse override map.
 */
function migrateLegacy(legacy: LegacyAppSettings): SettingsOverrides {
  const overrides: Record<string, unknown> = {};

  function put(key: string, value: unknown): void {
    if (value !== undefined) {
      overrides[key] = value;
    }
  }

  function putAll(prefix: string, source: object | undefined): void {
    for (const [field, value] of Object.entries(source ?? {})) {
      put(`${prefix}.${field}`, value);
    }
  }

  putAll('application', legacy.application);
  putAll('appearance', legacy.appearance);

  const textEditor: LegacyTextEditorSettings | LegacyProfileAwareTextEditorSettings | undefined =
    legacy.textEditor;
  if (isProfileAwareFormat(textEditor)) {
    putAll('textEditor.global', textEditor.global);
  } else {
    putAll('textEditor.global', textEditor);
  }

  putAll('markdownEditor', legacy.markdownEditor);
  putAll('ai', legacy.ai);
  putAll('workspaces', legacy.workspaces);

  return overrides;
}
