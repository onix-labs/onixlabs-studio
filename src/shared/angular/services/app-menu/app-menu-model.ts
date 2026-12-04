import { AppMenuItemKind, ApplicationMenuGroup } from '@shared/api/menu-types';

/**
 * A menu entry as the renderer authors it: the wire model plus the handler to run, which never leaves
 * the renderer. {@link AppMenu} strips the handlers when it publishes the menu and routes a chosen
 * command back to the one registered under its id.
 */
export interface MenuEntry {
  /**
   * Gets the command identifier. Required for anything runnable, so a chosen command can be routed back;
   * absent for separators and for a submenu that only groups other entries.
   */
  readonly id?: string;

  /**
   * Gets the entry's label. Absent for separators.
   */
  readonly label?: string;

  /**
   * Gets how the entry behaves. Defaults to a plain command.
   */
  readonly kind?: AppMenuItemKind;

  /**
   * Gets a fixed accelerator shown against the entry, in Electron's notation. Only for a chord the
   * user cannot change: a native editing role (Undo, Cut, Copy, Paste). Every other command names its
   * {@link binding} instead (#1036), even one an embedded editor also serves (Monaco's Find,
   * Milkdown's Bold), so the menu follows the shortcut set in Settings.
   */
  readonly accelerator?: string;

  /**
   * Gets the keyboard catalogue command whose effective chord the entry shows and binds, so changing
   * the shortcut on a Keyboard settings page changes the menu with it. Takes precedence over
   * {@link accelerator}.
   */
  readonly binding?: string;

  /**
   * Gets a value indicating whether the {@link binding}'s chord is served by the tab's embedded editor
   * while it has focus (Monaco's Find and Format Document, Milkdown's Bold, the markdown pane's Save),
   * so the window's key listener must not run the entry ({@link AppMenu.dispatchChord}). The menu still
   * shows the chord, and the native macOS bar binds it as it always did; but on Windows and Linux a
   * press in a terminal or composer docked beside the editor never reaches the document, which is what
   * the fixed accelerators these entries had before #1036 did.
   */
  readonly servedInEditor?: boolean;

  /**
   * Gets whether the entry can be chosen. Defaults to enabled. A command that does not apply right now
   * is disabled rather than hidden, so the menu stays a stable map of what the app can do rather than a
   * shifting list of what it can do this second.
   */
  readonly enabled?: boolean;

  /**
   * Gets whether a checkbox entry is ticked.
   */
  readonly checked?: boolean;

  /**
   * Gets a native role to defer to instead of running a handler.
   */
  readonly role?: string;

  /**
   * Gets the group of macOS's application menu the entry moves to on the native bar, as About and
   * Settings do on a Mac. The in-window menu keeps it where it is authored.
   */
  readonly applicationMenu?: ApplicationMenuGroup;

  /**
   * Gets a submenu's entries.
   */
  readonly items?: readonly MenuEntry[];

  /**
   * Runs the command. Kept in the renderer; never published.
   */
  readonly run?: () => void;
}

/**
 * A top-level menu contributed to the bar.
 */
export interface MenuContribution {
  /**
   * Gets the section's stable identifier. A contribution whose id matches a core section is folded into
   * it, so a feature adds *to* File rather than creating a second File beside it.
   */
  readonly id: string;

  /**
   * Gets the section's label on the bar. Ignored when folding into an existing section.
   */
  readonly label: string;

  /**
   * Gets the section's entries.
   */
  readonly items: readonly MenuEntry[];
}

/**
 * A separator entry, for readability at the call sites that build menus.
 */
export const MENU_SEPARATOR: MenuEntry = { kind: 'separator' };
