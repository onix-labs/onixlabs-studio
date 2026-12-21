import { Signal, TemplateRef, Type } from '@angular/core';
import { Icon } from '@shared/angular/icons/icon';
import { StackRole } from './dock-node';
import { DockSides } from './dock-sides';

/**
 * Describes a dockable panel: the metadata the dock chrome renders (title, icon, role) and the content
 * projected into the panel body — a component, or a template the view wrote (see
 * {@link import('../../components/dock-layout/dock-template-panel/dock-template-panel').DockTemplatePanel}).
 * Every panel component receives the {@link DockPanel} as
 * its `panel` input, so the {@link import('./dock-panel-registry').DockPanelRegistry} outlet can
 * project any registered component uniformly.
 */
export interface DockPanel {
  /**
   * Gets the unique identifier of the panel, referenced by stacks in the layout tree.
   */
  readonly id: string;

  /**
   * Gets the display title shown in the panel's tab and tool-group title bar.
   */
  readonly title: string;

  /**
   * Gets the icon of the panel.
   */
  readonly icon: Icon;

  /**
   * Gets the role the panel docks as: a tool window or an editor document.
   */
  readonly role: StackRole;

  /**
   * Gets the component projected into the panel body. Absent for a panel a view wrote in its template.
   */
  readonly component?: Type<unknown>;

  /**
   * Gets the template drawn in the panel body, for a panel a view wrote in its own.
   */
  readonly template?: TemplateRef<void>;

  /**
   * Gets what the group's title bar shows while the panel is in front, in place of its title: a header
   * of the view's own, beside the dock's buttons (#1689). Absent for a title bar that shows the title.
   */
  readonly header?: TemplateRef<void>;

  /**
   * Gets whether the panel's document has unsaved changes, driving the tab's dirty marker. Present
   * only for panels backed by an editable document; absent for tool panels.
   */
  readonly dirty?: Signal<boolean>;

  /**
   * Gets whether the panel's file is gone from disk, driving the tab's "deleted" mark. Present only
   * for panels backed by a file.
   */
  readonly deleted?: Signal<boolean>;

  /**
   * Gets whether the panel is a preview: a document shown for a look, which gives up its tab to the
   * next one previewed. Its tab reads in italics until it is kept. Absent for a panel that is never
   * one.
   */
  readonly preview?: Signal<boolean>;

  /**
   * Gets whether the panel's editor takes the keyboard as the panel becomes the active one. False for
   * a document just shown as a preview, whose opener still has the keyboard; absent means it does.
   */
  readonly focusOnActivate?: Signal<boolean>;

  /**
   * Keeps a previewed document open as an ordinary tab, as a double click on its tab does. Absent for
   * a panel that is never a preview.
   */
  keep?(): void;

  /**
   * Resolves unsaved changes before the panel closes: prompts to save / discard / cancel and returns
   * whether the close may proceed. Present only for panels that can hold unsaved work; a panel without
   * it closes unconditionally. A returned `false` keeps the panel open (the user cancelled).
   * @returns Returns a promise resolving true to close, or false to keep the panel open.
   */
  confirmClose?(): Promise<boolean>;

  /**
   * Saves the panel's document, for a panel whose document the host's own document store does not
   * hold (an image in a workspace's well), so the host's Save and Save All still reach it. Absent for
   * tool panels and for documents the host already saves through its store.
   * @returns Returns a promise resolving true when the document was saved; false when the save failed
   * or was cancelled.
   */
  save?(): Promise<boolean>;

  /**
   * Gets the switch to another view of the same thing — a file's diff, or a diff's file — which the
   * panel offers as a button on its own tool strip. Absent for a panel with no other view (a document
   * outside a workspace's well).
   */
  readonly switch?: Signal<DockPanelSwitch>;

  /**
   * Gets the narrowest width, in rem, the panel still works at (#1064): a group holding it is never
   * made narrower, by a splitter or by the window. Absent means 16rem
   * ({@link import('./dock-minimums').DEFAULT_PANEL_MIN_INLINE_REM}).
   */
  readonly minInlineSize?: number;

  /**
   * Gets the least height, in rem, the panel's content still works at, below its group's title bar
   * and tab strip (#1064). Absent means 6rem.
   */
  readonly minBlockSize?: number;

  /**
   * Gets the width, in pixels, the panel prefers its group to open at on a side of a main group. The group
   * keeps that size as the window resizes, where one whose panels prefer none takes a share of the room.
   * Absent when the panel prefers none.
   */
  readonly defaultInlineSize?: number;

  /**
   * Gets the height, in pixels, the panel prefers its group to open at above or below a main group, kept as
   * its width is. Absent when the panel prefers none.
   */
  readonly defaultBlockSize?: number;

  /**
   * Gets the greatest width, in pixels, the panel's group may be dragged to on a side of a main group, for
   * a panel with a {@link defaultInlineSize}. Absent when nothing limits it but the window.
   */
  readonly maxInlineSize?: number;

  /**
   * Gets the greatest height, in pixels, the panel's group may be dragged to above or below a main group,
   * for a panel with a {@link defaultBlockSize}. Absent when nothing limits it but the window.
   */
  readonly maxBlockSize?: number;

  /**
   * Gets the sides of a main group the panel may dock to. Absent means all of them.
   */
  readonly sides?: DockSides;

  /**
   * Gets whether the panel's group may be closed from its title bar while the panel is in front. Absent
   * means it may.
   */
  readonly closable?: boolean;
}

/**
 * A document's switch to another view of the same thing, offered as a button on its tool strip.
 */
export interface DockPanelSwitch {
  /**
   * Gets what the button does, used as its label and tooltip.
   */
  readonly label: string;

  /**
   * Gets the button's icon.
   */
  readonly icon: Icon;

  /**
   * Gets why the switch cannot be made now, shown as the disabled button's tooltip, or null when it
   * can.
   */
  readonly unavailable: string | null;

  /**
   * Makes the switch.
   * @returns Returns a promise resolving true once the other view is showing, or false when the
   * switch was refused or cancelled.
   */
  run(): Promise<boolean>;
}
