import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import { ConnectedPosition } from '@angular/cdk/overlay';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  InputSignal,
  output,
  OutputEmitterRef,
  Signal,
  TemplateRef,
  viewChild,
} from '@angular/core';
import { Icon } from '@shared/angular/icons/icon';
import { AppIcon } from '@shared/angular/components/icon/app-icon';
import { ButtonTone } from '@shared/angular/components/forms/button/button';
import { TooltipTrigger } from '@shared/angular/components/tooltip/tooltip-trigger';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { MenuPointerGuard } from './menu-pointer-guard';
import { MENU_POSITIONS, MenuPlacement } from './menu-position';

/**
 * Describes a secondary action a {@link MenuItem} carries as a trailing button — closing the document
 * a row names, say.
 */
export interface MenuItemAction {
  /**
   * Gets the action's icon.
   */
  readonly icon: Icon;

  /**
   * Gets the action's verb (for example `Close`), prefixed to the row's label for the button's
   * accessible name and tooltip.
   */
  readonly label: string;
}

/**
 * Describes one selectable row in a {@link Menu}.
 */
export interface MenuItem {
  /**
   * Gets the identifier emitted when the item is chosen.
   */
  readonly id: string;

  /**
   * Gets the item's label.
   */
  readonly label: string;

  /**
   * Gets the item's leading icon, if any.
   */
  readonly icon?: Icon;

  /**
   * Gets a value indicating whether the item is the current selection, shown with an accent marker.
   */
  readonly active?: boolean;

  /**
   * Gets the state of a row that is a binary switch, shown with a checkbox before its label. Leave it
   * undefined for an ordinary command, which is what distinguishes the two: an unchecked switch is
   * still a switch and must keep its (empty) box.
   *
   * This is the counterpart to {@link active}, not a synonym for it. `active` accents the chosen row
   * of a pick-one list; a switch is independent of its neighbours, and several may be on at once.
   */
  readonly checked?: boolean;

  /**
   * Gets the rows of the submenu this item opens, or undefined for a row that is acted on directly.
   *
   * A row with children is a container: it opens its own panel on hover or on the right-arrow key,
   * and choosing it does nothing, so it never emits through {@link Menu.selected}. Its own children
   * may nest further — the panel renders itself recursively.
   */
  readonly children?: readonly MenuItem[];

  /**
   * Gets a value indicating whether the row is a divider rather than an entry: a rule drawn between
   * groups, carrying no label and never selectable. A long menu without them reads as one undivided
   * list, which is exactly the problem grouping solves.
   */
  readonly separator?: boolean;

  /**
   * Gets a value indicating whether the item is inert (shown muted and not selectable).
   */
  readonly disabled?: boolean;

  /**
   * Gets the meaning the row carries, which colours its **glyph** so its state reads at a glance (a
   * green `success`, a red `danger`) — for example a start/stop list where each row's icon tracks
   * whether it is running. The label stays in the menu's normal foreground; omitted (or `accent`)
   * leaves the glyph there too.
   */
  readonly tone?: ButtonTone;

  /**
   * Gets a trailing status shown after the label in a muted foreground — a secondary note that reads
   * as state without competing with the label (for example `(running)` on a start/stop row).
   */
  readonly status?: string;

  /**
   * Gets the keyboard shortcut shown at the end of the row (for example `⌘F`), as a hint only: it is
   * text, and binds nothing. The chord itself is served wherever it already is — the editor, or the
   * core menu's native roles — so a row can name ⌘C without ever claiming it (see the editing-chords
   * rule in `docs/agents.md`).
   */
  readonly shortcut?: string;

  /**
   * Gets the chord that runs the row from the keyboard, as a keybinding catalogue writes one (`F2`,
   * `Mod+Backspace`), where the menu's host serves it: a tree runs the row with this chord when it is
   * pressed on the row the menu would open on, so the hint and the key cannot disagree. It is shown at
   * the end of the row, as the platform writes it, unless {@link shortcut} says something else.
   */
  readonly chord?: string;

  /**
   * Gets the secondary action shown as a trailing button on the row, if any. Acting on it emits
   * through {@link Menu.actioned} rather than {@link Menu.selected}, and leaves the menu open so the
   * next row can be acted on in turn.
   */
  readonly action?: MenuItemAction;
}

/**
 * A chosen menu row together with the data its menu was opened with.
 */
export interface MenuChoice {
  /**
   * Gets the chosen row's identifier.
   */
  readonly id: string;

  /**
   * Gets the data the menu's trigger opened with, or undefined when it opened without any.
   */
  readonly data: unknown;
}

/**
 * Represents a reusable drop menu: a list of activatable rows shown in a CDK overlay, opened by a
 * trigger the caller owns. The caller binds its trigger to {@link panel} and {@link position} and
 * receives the chosen row's id through {@link select}. The rows are rendered here — rather than
 * projected — so their `cdkMenuItem`s share this component's `cdkMenu` for keyboard navigation and
 * close-on-select. Structurally different popovers (secondary buttons, animated rows) keep their own
 * bespoke markup and only share {@link MENU_POSITIONS}.
 */
@Component({
  selector: 'app-menu',
  imports: [AppIcon, CdkMenu, CdkMenuItem, CdkMenuTrigger, MenuPointerGuard, TooltipTrigger],
  templateUrl: './menu.html',
  styleUrl: './menu.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Menu {
  /**
   * Gets the icon set, exposed for the template's submenu caret.
   */
  protected readonly Icon: typeof Icon = Icon;

  /**
   * Gets the symbol a Mac shortcut hint writes for the Return key, which the template draws as an icon.
   */
  protected readonly RETURN_SYMBOL: string = '↩';

  /**
   * Holds the keybindings, which write a row's chord as the platform does.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Gets the shortcut a row shows at its end: what it states, or its chord as the platform writes it.
   * @param item The row.
   * @returns Returns the text, or undefined when the row shows none.
   */
  protected shortcutOf(item: MenuItem): string | undefined {
    if (item.shortcut !== undefined) {
      return item.shortcut;
    }
    return item.chord === undefined
      ? undefined
      : this.keybindings.formatChord(this.keybindings.normalizeChord(item.chord));
  }

  /**
   * Splits a shortcut hint around the Return key's symbol, so the template can draw that key as an
   * icon: macOS renders the ↩ character as a colour emoji, out of place beside the other key symbols.
   * @param shortcut The hint, as {@link shortcutOf} gives it.
   * @returns Returns the hint's pieces in order, each either text or {@link RETURN_SYMBOL} alone.
   */
  protected shortcutParts(shortcut: string): readonly string[] {
    return shortcut.split(/(↩)/u).filter((part: string): boolean => part !== '');
  }

  /**
   * Gets the rows shown in the menu. Menus whose rows depend on what the trigger was pointing at
   * supply {@link itemsFor} instead.
   */
  public readonly items: InputSignal<readonly MenuItem[]> = input<readonly MenuItem[]>([]);

  /**
   * Gets the factory that builds the rows from the data its trigger opened with, or null for a menu
   * whose rows are fixed.
   *
   * A context menu's rows depend on what was right-clicked, and that subject arrives as the trigger's
   * data rather than as an input — so it cannot be known before the menu opens. Deriving the rows
   * from it here keeps the subject and its rows in one atomic step; the alternative, writing the
   * subject to a signal from a `contextmenu` handler and hoping it lands before the overlay renders,
   * is a race against listener ordering.
   */
  public readonly itemsFor: InputSignal<((data: unknown) => readonly MenuItem[]) | null> = input<
    ((data: unknown) => readonly MenuItem[]) | null
  >(null);

  /**
   * Gets where the menu opens relative to its trigger.
   */
  public readonly placement: InputSignal<MenuPlacement> = input<MenuPlacement>('down-start');

  /**
   * Emits the chosen row's id when an item is selected.
   */
  public readonly selected: OutputEmitterRef<string> = output<string>();

  /**
   * Emits the chosen row's id together with the data the menu was opened with, for menus whose rows
   * act on a subject.
   */
  public readonly chosen: OutputEmitterRef<MenuChoice> = output<MenuChoice>();

  /**
   * Emits the row's id together with the data the menu was opened with when a row's trailing
   * {@link MenuItem.action} is used.
   */
  public readonly actioned: OutputEmitterRef<MenuChoice> = output<MenuChoice>();

  /**
   * Gets the panel template the caller's trigger opens through `cdkMenuTriggerFor`.
   *
   * It is the same template each submenu opens, so the caller's trigger and every nested row build
   * their panel the same way — see the template for why that matters.
   */
  public readonly panel: Signal<TemplateRef<unknown> | undefined> =
    viewChild<TemplateRef<unknown>>('surface');

  /**
   * Gets the overlay position the caller's trigger passes to `cdkMenuPosition`.
   */
  public readonly position: Signal<readonly ConnectedPosition[]> = computed(
    (): readonly ConnectedPosition[] => MENU_POSITIONS[this.placement()],
  );

  /**
   * Resolves the rows to render for the data the menu was opened with.
   * @param data The trigger's data, or undefined for a menu opened without any.
   * @returns Returns the rows to render.
   */
  protected rowsFor(data: unknown): readonly MenuItem[] {
    return this.itemsFor()?.(data) ?? this.items();
  }

  /**
   * Resolves a row's submenu rows, treating an empty list as no submenu at all: a row that opens an
   * empty panel reads as a bug rather than as an answer, exactly as an empty context menu does.
   * @param item The row to resolve.
   * @returns Returns the submenu's rows, or null when the row is acted on directly.
   */
  protected childrenOf(item: MenuItem): readonly MenuItem[] | null {
    return item.children?.length ? item.children : null;
  }

  /**
   * Emits the given row's id as the selection, and the id with its subject for callers that need it.
   * @param id The chosen row's id.
   * @param data The data the menu was opened with.
   */
  protected onSelect(id: string, data: unknown): void {
    this.selected.emit(id);
    this.chosen.emit({ id, data });
  }

  /**
   * Emits the given row's trailing action.
   * @param id The row's id.
   * @param data The data the menu was opened with.
   */
  protected onAction(id: string, data: unknown): void {
    this.actioned.emit({ id, data });
  }
}
