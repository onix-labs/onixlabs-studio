import { Icon } from '@shared/angular/icons/icon';

/**
 * Specifies the kinds of top-level tab the application supports.
 */
export type TabType =
  | 'directory'
  | 'code'
  | 'markdown'
  | 'binary'
  | 'image'
  | 'terminal'
  | 'agent'
  | 'containers'
  | 'api-explorer'
  | 'database-explorer'
  | 'model-manager'
  | 'plugin-manager'
  | 'system-monitor'
  | 'mission-control'
  | 'settings';

/**
 * Names what is asking for the user on a tab, so each source can raise and drop its own claim without
 * disturbing the others.
 *
 * A tab shows one dot, but more than one thing can want it: an agent docked in the tab may be waiting
 * on an answer while the file open in that same tab has changed on disk. Both sources sweep every tab
 * they own on each evaluation — marking theirs and clearing the rest — so against a single shared flag
 * they overwrite one another and the dot depends on which effect happened to run last. Tracking the
 * claims separately and OR-ing them is what makes both correct at once.
 */
export type AttentionReason = 'agent' | 'conflict';

/**
 * Describes how something is opened: in front of the user, or behind what they are looking at.
 */
export interface OpenOptions {
  /**
   * Gets whether to open without bringing anything forward — for something an agent opens on its own
   * account. The tab (or the document in a well) is added where it belongs, and whatever the user is
   * looking at, and wherever they are typing, stays as it is: an agent never takes the user's
   * attention without their say-so. Omitted, or false, for what the user opened themselves.
   */
  readonly background?: boolean;

  /**
   * Gets whether to open a file as a preview: in the one tab a workspace keeps for looking at files
   * without opening them, which the next preview takes over. Only what opens in a document well can
   * be previewed; a file that would need a tab of its own is not opened at all. Omitted, or false, to
   * open the file properly — which keeps it, when it is the one being previewed.
   */
  readonly preview?: boolean;
}

/**
 * Defines a single top-level application tab.
 */
export interface Tab {
  /**
   * Gets the unique identifier of the tab.
   */
  readonly id: string;

  /**
   * Gets the type of the tab, which determines its view, ribbon, and icon.
   */
  readonly type: TabType;

  /**
   * Gets the display title of the tab.
   */
  readonly title: string;

  /**
   * Gets the icon of the tab.
   */
  readonly icon: Icon;

  /**
   * Gets the clockwise rotation of the tab's icon, in degrees. Defaults to none; the Settings gear
   * is tilted to match the Settings button on the title strip.
   */
  readonly iconRotation?: number;

  /**
   * Gets a value indicating whether the tab has unsaved changes. Surfaced as a dirty indicator on
   * the tab; defaults to false for tabs without a document.
   */
  readonly dirty?: boolean;

  /**
   * Gets a value indicating whether the tab's file is gone from disk (deleted, or moved away outside
   * Studio). Surfaced as a "deleted" mark on the tab; defaults to false.
   */
  readonly deleted?: boolean;

  /**
   * Gets a value indicating whether the tab needs the user's attention — an agent of its own waiting
   * on an answer, or a document that changed on disk and needs a keep/reload decision. Surfaced as a
   * warning-coloured dot on the tab, which on a document tab replaces the dirty dot rather than
   * sitting beside it (see {@link AttentionReason} for why the sources are tracked apart).
   */
  readonly attention?: boolean;

  /**
   * Gets a value indicating whether the tab is hidden from the title strip. A hidden tab stays open,
   * and is reached, shown again or closed from the tab menu beside Mission Control; defaults to false.
   */
  readonly hidden?: boolean;

  /**
   * Gets the identity of the resource the tab represents (for example a directory path, repository
   * root, or file path), used to keep a resource single-instance per tab type: opening a resource
   * that already has a tab of the same type activates that tab instead of creating a duplicate.
   * Undefined for tabs that are not backed by a single resource (a blank editor, a terminal).
   */
  readonly resourceKey?: string;
}

/**
 * Defines the display metadata describing how a {@link TabType} is presented to the user.
 */
export interface TabTypeMetadata {
  /**
   * Gets the human-readable label for the tab type, which a new tab of the type is titled.
   */
  readonly label: string;

  /**
   * Gets what kind of tab it is, in words — "Workspace", "Code Editor" — which the window status strip
   * opens with whatever the tab is titled (#882).
   */
  readonly kind: string;

  /**
   * Gets the icon for the tab type.
   */
  readonly icon: Icon;

  /**
   * Gets the clockwise rotation of the tab type's icon, in degrees. Defaults to none.
   */
  readonly iconRotation?: number;
}

/**
 * Specifies the display metadata (label and icon) for every {@link TabType}.
 */
export const TAB_TYPE_METADATA: Readonly<Record<TabType, TabTypeMetadata>> = {
  directory: { label: 'Directory', kind: 'Workspace', icon: Icon.DIRECTORY },
  code: { label: 'Code', kind: 'Code Editor', icon: Icon.CODE },
  markdown: { label: 'Markdown', kind: 'Markdown Editor', icon: Icon.MARKDOWN },
  binary: { label: 'Binary', kind: 'Binary Editor', icon: Icon.BINARY },
  image: { label: 'Image', kind: 'Image Editor', icon: Icon.IMAGE_FILE },
  terminal: { label: 'Terminal', kind: 'Terminal', icon: Icon.TERMINAL },
  agent: { label: 'Agent', kind: 'Agent', icon: Icon.AGENT },
  containers: { label: 'Containers', kind: 'Containers', icon: Icon.CONTAINERS },
  'api-explorer': { label: 'API Explorer', kind: 'API Explorer', icon: Icon.API_EXPLORER },
  'database-explorer': {
    label: 'Database Explorer',
    kind: 'Database Explorer',
    icon: Icon.DATABASE,
  },
  'model-manager': { label: 'AI Manager', kind: 'AI Manager', icon: Icon.AI_MODELS },
  'plugin-manager': { label: 'Plugins', kind: 'Plugin Manager', icon: Icon.WELCOME_PLUGINS },
  'system-monitor': { label: 'System Monitor', kind: 'System Monitor', icon: Icon.SYSTEM_MONITOR },
  'mission-control': {
    label: 'Mission Control',
    kind: 'Mission Control',
    icon: Icon.ROCKET_LAUNCH,
  },
  settings: { label: 'Settings', kind: 'Settings', icon: Icon.SETTINGS, iconRotation: 30 },
};
