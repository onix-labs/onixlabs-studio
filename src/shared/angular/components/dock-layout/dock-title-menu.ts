import { MenuItem } from '@shared/angular/components/menu/menu';
import { Icon } from '@shared/angular/icons/icon';
import { DockButton } from '../../services/dock-layout/dock-appearance';

/**
 * Names an entry in a group title bar's Undock menu.
 */
export type DockTitleMenuAction = 'float' | 'pop-out' | 'pop-out-group';

/**
 * What a title bar's Undock menu offers, as its owner knows it.
 */
export interface DockTitleMenuState {
  /**
   * Determines whether the dock shows a button: Float, and the window actions behind `pop-out`.
   */
  readonly shows: (button: DockButton) => boolean;

  /**
   * Gets whether the panel in front can open in a new window here.
   */
  readonly canPopOut: boolean;

  /**
   * Gets whether the whole group can open in a new window here.
   */
  readonly canPopOutGroup: boolean;
}

/**
 * Builds the entries of a group title bar's Undock menu (#1816): Float, then Open Panel in New Window
 * and Open Group in New Window, each only where the dock shows that button. A window action the view
 * cannot take is listed but disabled, so the menu reads the same everywhere. A docked group's title bar
 * and an auto-hidden group's flyout share it, so the two offer the same.
 * @param state What the menu's owner can offer.
 * @returns Returns the entries, empty when the dock shows none of them.
 */
export function dockTitleMenuItems(state: DockTitleMenuState): readonly MenuItem[] {
  const items: MenuItem[] = [];
  if (state.shows('float')) {
    items.push({ id: 'float', label: 'Float', icon: Icon.FLOAT });
  }
  if (state.shows('pop-out')) {
    items.push(
      {
        id: 'pop-out',
        label: 'Open Panel in New Window',
        icon: Icon.POP_OUT,
        disabled: !state.canPopOut,
      },
      {
        id: 'pop-out-group',
        label: 'Open Group in New Window',
        icon: Icon.POP_OUT_GROUP,
        disabled: !state.canPopOutGroup,
      },
    );
  }
  return items;
}
