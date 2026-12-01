import type {
  LspServerSettingDescriptor,
  LspServerSettingOption,
  LspServerSettingValue,
  LspServerSummary,
} from '@shared/api/lsp-channels';
import type { CodeLensKind, CodeLensValues } from '@shared/api/plugin-manifest';
import type { TextEditorSettings } from '@shared/angular/services/settings/settings';

export type { CodeLensKind } from '@shared/api/plugin-manifest';

/**
 * The code-lens switches as one language resolves them: its overrides laid over the global settings.
 */
export type CodeLensSwitches = Pick<
  TextEditorSettings,
  'codeLens' | 'codeLensReferences' | 'codeLensImplementations' | 'codeLensTests' | 'codeLensOther'
>;

/**
 * The commands that say which kind a lens is, whichever server sent it. A command not listed here
 * falls back to the lens's title.
 */
const KIND_OF_COMMAND: Readonly<Record<string, CodeLensKind>> = {
  // Roslyn (#1149, #1150).
  'roslyn.client.peekReferences': 'references',
  'dotnet.test.run': 'tests',
  // jdtls.
  'java.show.references': 'references',
  'java.show.implementations': 'implementations',
  // gopls: its test lens; its others (generate, tidy, upgrade, vendor, vulncheck) are Other.
  'gopls.run_tests': 'tests',
  'gopls.test': 'tests',
};

/**
 * Says which kind a lens is (#1215): from its command where that says, from its title where the
 * command is shared — typescript-language-server's and rust-analyzer's references and implementations
 * lenses send one command, and rust-analyzer's Run lens runs a test or a program alike — and from its
 * title alone where the server gives no command at all, as lua-language-server's and Svelte's
 * reference counts do.
 * @param command The lens's command, or an empty string for none.
 * @param title The lens's title.
 * @returns Returns the kind.
 */
export function codeLensKind(command: string, title: string): CodeLensKind {
  const known: CodeLensKind | undefined = KIND_OF_COMMAND[command];
  if (known !== undefined) {
    return known;
  }
  if (/\bimplementations?\b/i.test(title)) {
    return 'implementations';
  }
  if (/\breferences?\b/i.test(title)) {
    return 'references';
  }
  if (/\btests?\b|\bbenchmarks?\b|\bdoctests?\b/i.test(title)) {
    return 'tests';
  }
  if (command === 'rust-analyzer.debugSingle') {
    // rust-analyzer's Debug, beside a Run Test.
    return 'tests';
  }
  return 'other';
}

/**
 * Determines whether a language's switches show a kind of lens: the master switch is on, and so is the
 * kind's own.
 * @param switches The language's switches.
 * @param kind The kind.
 * @returns Returns true when lenses of the kind are shown.
 */
export function showsCodeLensKind(switches: CodeLensSwitches, kind: CodeLensKind): boolean {
  if (!switches.codeLens) {
    return false;
  }
  switch (kind) {
    case 'references':
      return switches.codeLensReferences;
    case 'implementations':
      return switches.codeLensImplementations;
    case 'tests':
      return switches.codeLensTests;
    case 'other':
      return switches.codeLensOther;
  }
}

/**
 * A server's own switch for a kind of lens (#1215), which Studio answers from its code-lens switches
 * for the language, so the server does not compute lenses nobody will see — and shows the ones the
 * user asked for, where it would not by default.
 */
export interface CodeLensServerSwitch {
  /**
   * Gets the server.
   */
  readonly serverId: string;

  /**
   * Gets the setting's configuration section, as the server declares it.
   */
  readonly section: string;

  /**
   * Gets the language whose switches decide it.
   */
  readonly language: string;

  /**
   * Gets the kind of lens it switches.
   */
  readonly kind: CodeLensKind;

  /**
   * Gets the server's own default, which the setting is cleared back to rather than stored.
   */
  readonly serverDefault: LspServerSettingValue;

  /**
   * Gets what the setting is set to when its kind is shown: true for a switch, or a choice's value.
   */
  readonly on: LspServerSettingValue;

  /**
   * Gets what the setting is set to when its kind is hidden: false for a switch, or a choice's value.
   */
  readonly off: LspServerSettingValue;
}

/**
 * Gathers the servers' own lens switches (#1537): every switch — or choice with `lensValues` — a
 * server declares with a `lensKind`,
 * whether the server is built in or a plugin's, so a plugin's server takes part with no change to core.
 * Each one's row leaves its server's page: the switch is on Code › Code Lenses now, and in each
 * language's overrides. rust-analyzer's master and Run switches declare no kind and stay on its own
 * page: its Run lens runs a test or a program alike, so no one kind decides it, and Studio's own filter
 * hides what the switches leave out.
 * @param servers The servers, as the registry lists them.
 * @returns Returns the switches, in the servers' order and then their settings'.
 */
export function codeLensServerSwitches(
  servers: readonly LspServerSummary[],
): CodeLensServerSwitch[] {
  const switches: CodeLensServerSwitch[] = [];
  for (const server of servers) {
    for (const setting of server.settings ?? []) {
      const kind: CodeLensKind | undefined = setting.lensKind;
      const language: string | undefined = setting.lensLanguage ?? server.languages[0];
      const values: CodeLensValues | null = lensValuesOf(setting);
      if (kind === undefined || language === undefined || values === null) {
        continue;
      }
      switches.push({
        serverId: server.id,
        section: setting.section,
        language,
        kind,
        serverDefault: setting.default,
        on: values.on,
        off: values.off,
      });
    }
  }
  return switches;
}

/**
 * A change to one server switch's stored value.
 */
export interface CodeLensServerSwitchChange {
  /**
   * Gets the server.
   */
  readonly serverId: string;

  /**
   * Gets the setting's configuration section.
   */
  readonly section: string;

  /**
   * Gets the value to store, or null to clear it back to the server's default.
   */
  readonly value: LspServerSettingValue | null;
}

/**
 * Works out what the server switches must be stored as for the code-lens switches (#1215): each
 * switch's value is its on or off value as its language shows its kind or not, stored only where it
 * differs from the server's default. Only the changes are returned, so applying them twice changes nothing.
 * @param switches The servers' own lens switches, from {@link codeLensServerSwitches}.
 * @param switchesFor Resolves a language's code-lens switches.
 * @param stored Reads a server switch's stored value.
 * @returns Returns the changes to store.
 */
export function codeLensServerSwitchChanges(
  switches: readonly CodeLensServerSwitch[],
  switchesFor: (language: string) => CodeLensSwitches,
  stored: (serverId: string, section: string) => LspServerSettingValue | undefined,
): CodeLensServerSwitchChange[] {
  const changes: CodeLensServerSwitchChange[] = [];
  for (const entry of switches) {
    const shown: boolean = showsCodeLensKind(switchesFor(entry.language), entry.kind);
    const wanted: LspServerSettingValue = shown ? entry.on : entry.off;
    const value: LspServerSettingValue | null = wanted === entry.serverDefault ? null : wanted;
    if ((stored(entry.serverId, entry.section) ?? null) !== value) {
      changes.push({ serverId: entry.serverId, section: entry.section, value });
    }
  }
  return changes;
}

/**
 * Determines whether a server setting is one of its own lens switches (#1537), answered from the
 * code-lens switches, so it is not offered on the server's page: a setting that declares its kind and
 * can be set on and off.
 * @param setting The setting, as the server declares it.
 * @returns Returns true when it is.
 */
export function isCodeLensServerSwitch(setting: LspServerSettingDescriptor): boolean {
  return setting.lensKind !== undefined && lensValuesOf(setting) !== null;
}

/**
 * Gets what a lens setting is set to for on and off: true and false for a switch; for a choice, the
 * `lensValues` it declares, when both are among its choices.
 * @param setting The setting, as the server declares it.
 * @returns Returns the values, or null when the setting is neither.
 */
function lensValuesOf(setting: LspServerSettingDescriptor): CodeLensValues | null {
  if (setting.options === undefined) {
    return typeof setting.default === 'boolean' ? { on: true, off: false } : null;
  }
  const values: CodeLensValues | undefined = setting.lensValues;
  const offered: readonly LspServerSettingValue[] = setting.options.map(
    (option: LspServerSettingOption): LspServerSettingValue => option.value,
  );
  return values !== undefined && offered.includes(values.on) && offered.includes(values.off)
    ? values
    : null;
}
