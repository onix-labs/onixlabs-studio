import { FormatSlotEntry } from './format-slot';
import { LanguageSlotEntry } from './language-slot';
import type { MonarchGrammar } from './monarch-grammar';
import { SlotEntry } from './slot';
import type { VersionControlCapability } from './version-control-protocol';

// Shared plugin contract used between the Electron main process and the renderer. Keep this module
// platform-neutral (no Node or DOM dependencies) so both compilation targets can import it.
//
// A plugin is a unit the user installs. What it *contributes* is one or more implementations into a
// slot the application defines (a language server for Python, a debug adapter for C#). This is the
// three-layer model: the catalogue says what is AVAILABLE, the install state says what is INSTALLED
// on this machine, and — only among what is installed — the user CHOOSES which one fills each slot.

/**
 * Names the plugin IPC channels.
 */
export enum PluginChannel {
  /**
   * Lists every known plugin with its current install state (invoke).
   */
  List = 'plugins:list',

  /**
   * Installs a plugin, provisioning whatever it contributes (invoke).
   */
  Install = 'plugins:install',

  /**
   * Uninstalls a plugin, removing what its installation put on disk (invoke).
   */
  Uninstall = 'plugins:uninstall',

  /**
   * Reports the revision of the curated catalogue in force this launch (invoke).
   */
  CatalogueRevision = 'plugins:catalogue-revision',

  /**
   * Reports whether sideloaded plugins are loaded, this launch and from the next (invoke).
   */
  GetSideloading = 'plugins:get-sideloading',

  /**
   * Sets and persists whether sideloaded plugins are loaded; takes effect on the next launch (invoke).
   */
  SetSideloading = 'plugins:set-sideloading',

  /**
   * Opens the folder sideloaded plugins are placed in, in the system's file manager, creating it when
   * it does not exist yet (invoke).
   */
  OpenFolder = 'plugins:open-folder',

  /**
   * Notifies the renderer that a plugin's install state changed (main→renderer, send).
   */
  Changed = 'plugins:changed',

  /**
   * Gets the syntax grammars installed plugins contribute, validated (renderer→main, invoke). Asked
   * again whenever {@link Changed} is pushed, since an install or removal changes them (#765).
   */
  Grammars = 'plugins:grammars',
}

/**
 * Names a slot a plugin can contribute an implementation into. The application defines the slots; a
 * plugin fills them. Kept a closed union deliberately — a new slot is a change to the application's
 * own surface, not something a plugin may invent.
 */
export type PluginSlot =
  | 'language-server'
  | 'debug-adapter'
  | 'decoder'
  | 'container-engine'
  | 'version-control'
  | 'hosting'
  | 'agent-harness'
  | 'database-engine'
  | 'package-manager'
  | 'test-adapter'
  | 'live-server'
  | 'grammar';

/**
 * The slots in the order the application presents them — the Plugin Manager's categories and the
 * setup wizard's plugin steps both walk this list, so the two surfaces agree on what comes first.
 * `test-adapter` joined once the curated index carried test adapters (#1351, released in #1408).
 *
 * `live-server` is not listed yet: the curated index offers no live server until the first one is
 * released (#1062), and listing it would put an empty step in the wizard. Nor is `grammar` (#765), for
 * the same reason.
 */
export const PLUGIN_SLOTS: readonly PluginSlot[] = [
  'language-server',
  'debug-adapter',
  'decoder',
  'container-engine',
  'version-control',
  'hosting',
  'agent-harness',
  'database-engine',
  'package-manager',
  'test-adapter',
];

/**
 * The display name of each contribution slot: what the Plugin Manager's categories panel lists, and
 * what the setup wizard names the step that installs into it.
 *
 * Keyed by the slot rather than derived from it so the wording is a decision made here rather than a
 * mechanical de-kebabing — "Language Servers" reads better than "Language Server" as a category, and
 * "AI Providers" is what the rest of the application calls what an agent harness contributes.
 * Shared so the two surfaces cannot drift: a user who installed something under one name must find
 * it under the same name in the other.
 */
export const PLUGIN_SLOT_LABELS: Readonly<Record<PluginSlot, string>> = {
  'language-server': 'Language Servers',
  'debug-adapter': 'Debug Adapters',
  decoder: 'Decoders',
  'container-engine': 'Container Engines',
  'version-control': 'Version Control',
  hosting: 'Code Hosting',
  'agent-harness': 'AI Providers',
  'database-engine': 'Database Engines',
  'package-manager': 'Package Managers',
  'test-adapter': 'Test Frameworks',
  'live-server': 'Live Servers',
  // Unmarked, like its neighbours: this module is read by the main process too, which has no
  // `$localize`.
  grammar: 'Grammars',
};

/**
 * Names the slots keyed by language, as opposed to by format.
 */
export type LanguagePluginSlot = 'language-server' | 'debug-adapter' | 'grammar';

/**
 * Describes one implementation a plugin contributes into a language-keyed slot. The identifier is what
 * the slot's registry knows the implementation by, so a plugin's contribution and the registry entry it
 * produces are the same thing named once.
 */
export interface LanguagePluginContribution extends LanguageSlotEntry {
  /**
   * Gets the language-keyed slot this implementation fills.
   */
  readonly slot: LanguagePluginSlot;
}

/**
 * Describes one implementation a plugin contributes into a format-keyed slot. A decoder is chosen per
 * binary format rather than per language, which is why it is keyed differently rather than being made
 * to carry a `languages` array it would have nothing to put in.
 */
export interface FormatPluginContribution extends FormatSlotEntry {
  /**
   * Gets the format-keyed slot this implementation fills.
   */
  readonly slot: 'decoder';
}

/**
 * Describes one implementation a plugin contributes into a slot that is keyed by nothing at all.
 *
 * A container engine is chosen once for the application, so it carries neither `languages` nor
 * `formats` — the distinction the slot contract draws between a keyed slot and a plain one, surfaced
 * here rather than papered over with an array that would have nothing to put in it.
 *
 * An agent harness is here for a different reason: it *is* keyed, but by the AI connection it serves,
 * and a connection is user-created data rather than a vocabulary the application owns. There is no
 * fixed key set to declare, so it carries none — which the manifest states instead, as the auth kinds
 * the harness claims.
 */
export interface UnkeyedPluginContribution extends SlotEntry {
  /**
   * Gets the unkeyed slot this implementation fills.
   */
  readonly slot:
    | 'container-engine'
    | 'version-control'
    | 'hosting'
    | 'agent-harness'
    | 'database-engine'
    | 'package-manager'
    | 'test-adapter'
    | 'live-server';

  /**
   * Gets the AI providers an agent harness offers, or undefined when it offers none.
   *
   * ⛔ Carried on the contribution rather than through a channel of its own. The renderer already
   * receives every installed contribution to draw the Plugin Manager and the harness picker, so the
   * settings catalogue rides the same list — and cannot disagree with which harnesses are installed,
   * which is the failure a second channel would eventually produce (#653).
   */
  readonly providers?: readonly ContributedAiProvider[];

  /**
   * Gets what a version-control system says it supports, or undefined for any other slot. Carried for
   * the same reason as {@link providers}: the setup wizard grows a step for a system's committer
   * identity only when the system has one to set.
   */
  readonly capabilities?: readonly VersionControlCapability[];
}

/**
 * An AI provider an installed harness offers: the company page Settings draws, how to sign in to it,
 * and the models a new configuration starts with.
 *
 * This is the renderer-facing mirror of the manifest's `ManifestAiProvider`, declared here because
 * `shared/api` is what both compilations share and the renderer must not import the manifest reader.
 */
export interface ContributedAiProvider {
  /**
   * Gets the provider family key, matched against a connection's `kind`.
   */
  readonly kind: string;

  /**
   * Gets the company name shown as the page title and in the agent picker's label.
   */
  readonly company: string;

  /**
   * Gets the sentence shown under the page title, or undefined for none.
   */
  readonly description?: string;

  /**
   * Gets the ways to sign in, each an add-button on the page.
   */
  readonly authMethods: readonly ContributedAiAuthMethod[];

  /**
   * Gets the models a new configuration starts with, or undefined for none.
   */
  readonly models?: readonly ContributedAiModel[];
}

/**
 * One way to sign in to a contributed provider.
 */
export interface ContributedAiAuthMethod {
  /**
   * Gets the auth kind a configuration created this way uses.
   */
  readonly auth: string;

  /**
   * Gets the add-button's label.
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
 * A model a contributed provider starts with.
 */
export interface ContributedAiModel {
  /**
   * Gets the model identifier.
   */
  readonly id: string;

  /**
   * Gets the display name.
   */
  readonly label: string;
}

/**
 * A syntax grammar an installed plugin contributes (#765), read from its payload and validated by the
 * main process, as the renderer registers it with every Monaco instance.
 */
export interface ContributedGrammar {
  /**
   * Gets the plugin that contributes it.
   */
  readonly pluginId: string;

  /**
   * Gets whether the plugin was sideloaded rather than installed from the curated index. A
   * sideloaded grammar was reviewed by nobody, so it may only bring a language Studio does not have;
   * it may not replace the grammar of one it does.
   */
  readonly sideloaded: boolean;

  /**
   * Gets the Monaco language identifier it colours.
   */
  readonly language: string;

  /**
   * Gets the file endings, lower-case with a leading dot, that open as its language.
   */
  readonly extensions: readonly string[];

  /**
   * Gets the language's display name, or undefined when the manifest gives none.
   */
  readonly displayName?: string;

  /**
   * Gets the validated Monarch grammar.
   */
  readonly grammar: MonarchGrammar;
}

/**
 * Describes one implementation a plugin contributes into a slot, whichever way that slot is keyed.
 */
export type PluginContribution =
  LanguagePluginContribution | FormatPluginContribution | UnkeyedPluginContribution;

/**
 * Describes a plugin's current state on this machine.
 */
export type PluginState =
  /**
   * Present and usable; its contributions are registered.
   */
  | 'installed'
  /**
   * Known and installable from here.
   */
  | 'available'
  /**
   * An install or uninstall is in flight.
   */
  | 'busy'
  /**
   * Known, but not installable on this machine — the plugin publishes no build for this platform.
   */
  | 'unavailable';

/**
 * Describes where a plugin's payload actually comes from, for the consent step.
 *
 * Derived from the pinned URLs rather than declared, because a manifest's author could write anything
 * in a `publisher` field and this is exactly the claim a user is being asked to weigh. What can be
 * shown honestly is what will be fetched, and from where.
 */
export interface PluginOrigin {
  /**
   * Gets the distinct hosts the payload is fetched from, in first-seen order.
   */
  readonly hosts: readonly string[];

  /**
   * Gets how many separate packages arrive: one for an archive, and the whole tree for an npm
   * provision — which is the number worth seeing, since a dependency tree is written by many more
   * people than the one named on the entry.
   */
  readonly packageCount: number;
}

/**
 * Describes one plugin as the renderer sees it: what it is, what it contributes, and where it stands
 * on this machine.
 */
export interface PluginSummary {
  /**
   * Gets the stable plugin identifier.
   */
  readonly id: string;

  /**
   * Gets the display name.
   */
  readonly name: string;

  /**
   * Gets a one-line description of what the plugin is for.
   */
  readonly description: string;

  /**
   * Gets the plugin's state on this machine.
   */
  readonly state: PluginState;

  /**
   * Gets the implementations this plugin contributes: what the installed version contributes when it
   * is installed, and what an install would bring when it is not (#878).
   */
  readonly contributions: readonly PluginContribution[];

  /**
   * Gets whether {@link contributions} may not describe the installed version: true only for a plugin
   * installed before Studio recorded what an install contributes, whose catalogue entry has since moved
   * to a different version. A surface gating on a capability asks the running plugin instead, where it
   * can; absent means the contributions are the installed version's own.
   */
  readonly contributionsUnconfirmed?: true;

  /**
   * Gets the pinned version Studio installs.
   */
  readonly version: string;

  /**
   * Gets a human-readable note explaining the state — how to install an external tool, or why a plugin
   * is unavailable — or null when the state speaks for itself.
   */
  readonly detail: string | null;

  /**
   * Gets the version actually on disk, or null when the plugin is not installed.
   *
   * Not the same as {@link version}, which is the version the catalogue currently offers. They differ
   * exactly when an update is waiting: the user consented to what is installed, and a newer entry does
   * not get to arrive without being asked for.
   */
  readonly installedVersion: string | null;

  /**
   * Gets where the payload comes from, or null when Studio cannot say — a plugin built from source or
   * provisioned by first-party code that fetches nothing pinned. Null is shown as "Studio cannot
   * describe what this installs", never as an absence of risk.
   */
  readonly origin: PluginOrigin | null;

  /**
   * Gets the licence the user takes the plugin under, as an SPDX expression, or undefined when its
   * manifest does not say (#1612). Shown in the About dialog's Plugins section (#1614).
   */
  readonly licence?: string;

  /**
   * Gets the https URL of the plugin's source, or undefined when its manifest does not say.
   */
  readonly repository?: string;

  /**
   * Gets the https URL of the plugin's home page, or undefined when its manifest does not say.
   */
  readonly homepage?: string;
}

/**
 * Reports the outcome of an install or uninstall.
 */
export interface PluginActionResult {
  /**
   * Gets a value indicating whether the action succeeded.
   */
  readonly success: boolean;

  /**
   * Gets the plugin's state after the action.
   */
  readonly state: PluginState;

  /**
   * Gets the failure reason, when the action did not succeed.
   */
  readonly error: string | null;
}

/**
 * Reports whether the plugins the user placed in the plugins folder by hand are loaded (#979).
 *
 * A sideloaded plugin skips the integrity check every catalogue plugin goes through, and replaces a
 * catalogue entry of the same id, so a packaged build loads none unless the user turns the switch on.
 * The development app always loads them: running a plugin built locally is what it is for. The choice
 * is read once at launch, before any plugin is resolved, so a change takes effect on the next launch —
 * which is why the choice and what is in force are reported separately.
 */
export interface SideloadingState {
  /**
   * Gets a value indicating whether sideloaded plugins will be loaded from the next launch: what the
   * switch shows.
   */
  readonly enabled: boolean;

  /**
   * Gets a value indicating whether sideloaded plugins were loaded this launch.
   */
  readonly inForce: boolean;

  /**
   * Gets a value indicating whether the choice is fixed, which it is in the development app (always
   * on), so the switch is shown but cannot be changed.
   */
  readonly locked: boolean;

  /**
   * Gets how many sideloaded plugins were found on disk and not loaded this launch.
   */
  readonly skipped: number;

  /**
   * Gets the absolute path of the folder sideloaded plugins are placed in, or undefined when main did
   * not say.
   */
  readonly directory?: string;
}

/**
 * Gets the implementations that installed plugins contribute into a slot. This is the join between the
 * two halves of the model: the slot registries are populated from *installed* plugins only, so a
 * plugin the user has not installed can never be offered as a choice.
 * @param plugins The known plugins.
 * @param slot The slot to collect contributions for.
 * @returns Returns the contributions of installed plugins, in catalogue order.
 */
export function installedContributions(
  plugins: readonly PluginSummary[],
  slot: LanguagePluginSlot,
): readonly LanguagePluginContribution[];
export function installedContributions(
  plugins: readonly PluginSummary[],
  slot: 'decoder',
): readonly FormatPluginContribution[];
export function installedContributions(
  plugins: readonly PluginSummary[],
  slot:
    | 'container-engine'
    | 'version-control'
    | 'hosting'
    | 'agent-harness'
    | 'database-engine'
    | 'package-manager'
    | 'test-adapter'
    | 'live-server',
): readonly UnkeyedPluginContribution[];
export function installedContributions(
  plugins: readonly PluginSummary[],
  slot: PluginSlot,
): readonly PluginContribution[] {
  return plugins
    .filter((plugin: PluginSummary): boolean => plugin.state === 'installed')
    .flatMap((plugin: PluginSummary): readonly PluginContribution[] => plugin.contributions)
    .filter((contribution: PluginContribution): boolean => contribution.slot === slot);
}

/**
 * Describes which contributions fill the slot being asked about.
 *
 * A predicate rather than a slot and a key, because the three slots are not keyed the same way and
 * {@link installedContributions}' overloads exist precisely to say so: a language server is keyed by
 * language, a decoder by binary format, and a container engine by nothing at all. Flattening that into
 * one signature would mean inventing a key for the slot that has none.
 */
export type ContributionMatch = (contribution: PluginContribution) => boolean;

/**
 * Gets the plugins that could fill a slot but are not installed — what to offer a user who has just
 * run into the gap.
 *
 * The counterpart of {@link installedContributions}, and the answer to the same question from the
 * other side. Three prompts each computed this for their own slot before #657, with three
 * implementations that agreed by coincidence rather than by construction.
 *
 * **Nothing is offered once something already fills the slot.** Support that exists is never advertised
 * again, whether the user installed it a moment ago or a year ago.
 *
 * ⚠️ Only `available` plugins are candidates, deliberately narrower than "not installed". A plugin can
 * also be `unavailable` — its publisher ships no build for this platform — and offering one is offering
 * an install the Plugin Manager will refuse. `podman-engine` on an Intel Mac is the live example.
 * @param plugins The known plugins.
 * @param matches Tests whether a contribution fills the slot in question.
 * @returns Returns the installable candidates in catalogue order, or nothing when the slot is filled.
 */
export function slotCandidates(
  plugins: readonly PluginSummary[],
  matches: ContributionMatch,
): readonly PluginSummary[] {
  const fills: (plugin: PluginSummary) => boolean = (plugin: PluginSummary): boolean =>
    plugin.contributions.some(matches);
  if (
    plugins.some((plugin: PluginSummary): boolean => plugin.state === 'installed' && fills(plugin))
  ) {
    return [];
  }
  return plugins.filter(
    (plugin: PluginSummary): boolean => plugin.state === 'available' && fills(plugin),
  );
}

/**
 * Narrows a contribution to the language-keyed form when it fills a language-keyed slot.
 *
 * Exists because `slot` discriminates the union, and narrowing on a comparison against a slot *variable*
 * does not narrow — only a comparison against a literal does. Callers that filter by a slot they were
 * handed need this rather than a cast.
 * @param contribution The contribution to test.
 * @returns Returns true when the contribution is language-keyed.
 */
export function isLanguageContribution(
  contribution: PluginContribution,
): contribution is LanguagePluginContribution {
  return (
    contribution.slot === 'language-server' ||
    contribution.slot === 'debug-adapter' ||
    contribution.slot === 'grammar'
  );
}
