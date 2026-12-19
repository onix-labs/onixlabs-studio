import { CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { CdkContextMenuTrigger } from '@angular/cdk/menu';
import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  signal,
  Signal,
  viewChild,
  WritableSignal,
} from '@angular/core';
import { Icon } from '@shared/angular/icons/icon';
import { Menu, MenuChoice, MenuItem } from '@shared/angular/components/menu/menu';
import { MenuSubject } from '@shared/angular/components/menu/menu-subject';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { Tab } from '@shared/angular/services/tabs/tab';
import { Settings } from '@shared/angular/services/settings/settings';
import {
  StudioWindowEntry,
  StudioWindows,
} from '@shared/angular/services/studio-windows/studio-windows';
import { TabCloser } from '@shared/angular/services/tab-closer/tab-closer';
import { isPinnedTabType, SHELL_WINDOW, Tabs } from '@shared/angular/services/tabs/tabs';
import { TitleStripTab } from '../title-strip-tab/title-strip-tab';

/**
 * Identifies the commands of a tab's context menu.
 */
const MOVE_TO_START: string = 'tab.move-to-start';
const MOVE_TO_END: string = 'tab.move-to-end';
const CLOSE: string = 'tab.close';
const HIDE: string = 'tab.hide';
const SHOW: string = 'tab.show';

/**
 * Identifies Open Tab in New Window on a tab's menu.
 */
const NEW_WINDOW: string = 'tab.new-window';

/**
 * Prefixes the id of Move Tab to Window N on a tab's menu, before the window's identifier.
 */
const MOVE_TO_WINDOW: string = 'tab.move-to-window:';

/**
 * Represents the list of open tabs in the title strip, supporting drag-to-reorder and roving
 * keyboard navigation.
 */
@Component({
  selector: 'app-title-strip-tab-list',
  imports: [TitleStripTab, CdkDropList, CdkContextMenuTrigger, Menu, MenuSubject],
  templateUrl: './title-strip-tab-list.html',
  styleUrl: './title-strip-tab-list.scss',
  host: {
    '(keydown)': 'onKeydown($event)',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TitleStripTabList {
  /**
   * Holds the tab registry that backs the list.
   */
  private readonly tabsService: Tabs = inject(Tabs);

  /**
   * Holds the tab closer that resolves unsaved changes before removing a tab.
   */
  private readonly tabCloser: TabCloser = inject(TabCloser);

  /**
   * Holds the Studio windows a tab can move into (#1587).
   */
  private readonly studioWindows: StudioWindows = inject(StudioWindows);

  /**
   * Holds the settings, whose experimental switch offers Open Tab in New Window.
   */
  private readonly settings: Settings = inject(Settings);

  /**
   * Holds a reference to the host element, used to move keyboard focus between tabs.
   */
  private readonly hostElement: ElementRef<HTMLElement> = inject(
    ElementRef,
  ) as ElementRef<HTMLElement>;

  /**
   * Holds the keybindings, which say what chord closes the active tab.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the lifecycle scope used to tear the resize observer down.
   */
  private readonly destroyRef: DestroyRef = inject(DestroyRef);

  /**
   * Holds the scrolling tab-list element, measured to detect horizontal overflow.
   */
  private readonly tabListElement: Signal<ElementRef<HTMLElement>> =
    viewChild.required<ElementRef<HTMLElement>>('tabList');

  /**
   * Gets whether the tab list overflows its width and is therefore scrolling. It drives the
   * drag-region opt-out: an overflowing strip is no-drag across its whole surface so the wheel
   * scrolls it from anywhere, whereas a strip with room to spare stays draggable in its empty space so
   * the window can still be moved by it (the tabs themselves remain individually no-drag either way).
   */
  protected readonly overflowing: WritableSignal<boolean> = signal<boolean>(false);

  /**
   * Holds the Studio window this belongs to, whose tabs it shows (#1587).
   */
  private readonly windowId: string = inject(SHELL_WINDOW);

  /**
   * Gets every one of this window's open tabs, hidden ones included, in order: the positions the
   * registry reorders by.
   */
  private readonly windowTabs: Signal<readonly Tab[]> = this.tabsService.tabsIn(this.windowId);

  /**
   * Gets this window's tabs that are shown in the strip, in order. A hidden tab is reached from the
   * tab menu beside Mission Control instead, and is in the strip only while it is the active tab: it
   * leaves again as soon as another tab is chosen.
   */
  protected readonly tabs: Signal<readonly Tab[]> = computed((): readonly Tab[] => {
    const activeId: string | undefined = this.activeTabId();
    return this.windowTabs().filter(
      (tab: Tab): boolean => tab.hidden !== true || tab.id === activeId,
    );
  });

  /**
   * Gets the identifier of this window's active tab, or undefined when it has none.
   */
  protected readonly activeTabId: Signal<string | undefined> = this.tabsService.activeTabIdIn(
    this.windowId,
  );

  /**
   * Wires up overflow measurement: after every render that changes the open tabs (which can change
   * the content width), and whenever the strip itself is resized.
   */
  public constructor() {
    afterRenderEffect((): void => {
      this.tabs();
      this.measureOverflow();
    });
    afterNextRender((): void => {
      const element: HTMLElement = this.tabListElement().nativeElement;
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer: ResizeObserver = new ResizeObserver((): void => this.measureOverflow());
      observer.observe(element);
      this.destroyRef.onDestroy((): void => observer.disconnect());
    });
  }

  /**
   * Recomputes whether the tab list overflows its visible width. A one-pixel tolerance absorbs
   * sub-pixel rounding so a strip that exactly fits is not treated as overflowing.
   */
  private measureOverflow(): void {
    const element: HTMLElement = this.tabListElement().nativeElement;
    this.overflowing.set(element.scrollWidth > element.clientWidth + 1);
  }

  /**
   * Activates the given tab.
   * @param tab The tab to activate.
   */
  protected onSelect(tab: Tab): void {
    this.tabsService.activate(tab.id);
  }

  /**
   * Closes the given tab, prompting to save when it has unsaved changes.
   * @param tab The tab to close.
   */
  protected onClose(tab: Tab): void {
    void this.tabCloser.close(tab.id);
  }

  /**
   * Builds a tab's context menu: move it to a window of its own or another open window (#1587), to
   * either end of the strip, hide it from the strip, or close it (#1592). A fixed
   * tab (Settings, Mission Control) holds its place, so it offers Hide and Close alone; a move that
   * would change nothing is shown but disabled, as is Hide on the last tab the strip keeps. A hidden
   * tab, in the strip only while it is active, offers Show Tab in place of Hide, to keep it there. Bound as a value, because the menu calls it as its item
   * factory with the tab's id.
   */
  protected readonly tabItemsFor: (data: unknown) => readonly MenuItem[] = (
    data: unknown,
  ): readonly MenuItem[] => {
    const tabs: readonly Tab[] = this.tabs();
    const index: number = tabs.findIndex((tab: Tab): boolean => tab.id === data);
    if (index < 0) {
      return [];
    }
    // The chord closes the active tab, so it is named only on the menu of the tab it would close.
    const closeChord: string | null =
      tabs[index].id === this.activeTabId() ? this.keybindings.chordFor('app.closeTab') : null;
    const close: MenuItem = {
      id: CLOSE,
      label: 'Close Tab',
      icon: Icon.CLOSE,
      ...(closeChord === null || closeChord === '' ? {} : { chord: closeChord }),
    };
    const hide: MenuItem =
      tabs[index].hidden === true
        ? { id: SHOW, label: 'Show Tab', icon: Icon.TAB_SHOWN }
        : {
            id: HIDE,
            label: 'Hide Tab',
            icon: Icon.TAB_HIDDEN,
            disabled: !this.tabsService.canHide(tabs[index].id),
          };
    this.menuTabId = tabs[index].id;
    if (isPinnedTabType(tabs[index].type)) {
      return [hide, close];
    }
    const firstMovable: number = tabs.findIndex((tab: Tab): boolean => !isPinnedTabType(tab.type));
    // Offered while several windows are being built (#1587), only to those who switch it on.
    const windowItems: readonly MenuItem[] = this.settings.value('application.tabWindows')()
      ? [
          {
            id: NEW_WINDOW,
            label: 'Open Tab in New Window',
            icon: Icon.POP_OUT,
            disabled: !this.studioWindows.canMove(tabs[index].id),
          },
          // One for each other window, named by its number and its active tab.
          ...this.studioWindows
            .list()
            .filter((entry: StudioWindowEntry): boolean => entry.id !== this.windowId)
            .map((entry: StudioWindowEntry): MenuItem => ({
              id: `${MOVE_TO_WINDOW}${entry.id}`,
              label: `Move Tab to Window ${entry.number}${entry.title === '' ? '' : ` — ${entry.title}`}`,
              icon: Icon.POP_OUT,
              disabled: !this.studioWindows.canMoveTo(tabs[index].id, entry.id),
            })),
          { id: 'tab.sep-window', label: '', separator: true },
        ]
      : [];
    return [
      ...windowItems,
      {
        id: MOVE_TO_START,
        label: 'Move Tab to Beginning',
        icon: Icon.MOVE_TO_START,
        disabled: index === firstMovable,
      },
      {
        id: MOVE_TO_END,
        label: 'Move Tab to End',
        icon: Icon.MOVE_TO_END,
        disabled: index === tabs.length - 1,
      },
      { id: 'tab.sep-close', label: '', separator: true },
      hide,
      close,
    ];
  };

  /**
   * Holds the id of the tab whose menu was last opened, so the keyboard can return to it.
   */
  private menuTabId: string | null = null;

  /**
   * Returns the keyboard to the tab whose menu just closed: the menu is opened on the tab's host,
   * which cannot take focus, so nothing else would, and it would fall to the page.
   */
  protected onTabMenuClosed(): void {
    const id: string | null = this.menuTabId;
    this.menuTabId = null;
    const index: number = this.tabs().findIndex((tab: Tab): boolean => tab.id === id);
    if (index < 0) {
      return;
    }
    const tabElements: NodeListOf<HTMLElement> =
      this.hostElement.nativeElement.querySelectorAll<HTMLElement>(
        'app-title-strip-tab > [role="tab"]',
      );
    tabElements.item(index)?.focus();
  }

  /**
   * Runs a command chosen from a tab's context menu.
   * @param choice The chosen command, with the id of the tab it was opened on.
   */
  protected onTabMenu(choice: MenuChoice): void {
    const tabs: readonly Tab[] = this.tabs();
    const index: number = tabs.findIndex((tab: Tab): boolean => tab.id === choice.data);
    if (index < 0) {
      return;
    }
    switch (choice.id) {
      case MOVE_TO_START:
        // Clamped past the fixed tabs, which keep the front of the strip.
        this.tabsService.reorder(this.windowIndexOf(tabs[index]), 0, this.windowId);
        return;
      case MOVE_TO_END:
        this.tabsService.reorder(
          this.windowIndexOf(tabs[index]),
          this.windowTabs().length - 1,
          this.windowId,
        );
        return;
      case HIDE:
        this.tabsService.setHidden(tabs[index].id, true);
        return;
      case SHOW:
        this.tabsService.setHidden(tabs[index].id, false);
        return;
      case CLOSE:
        this.onClose(tabs[index]);
        return;
      case NEW_WINDOW:
        this.studioWindows.openTabInNewWindow(tabs[index].id);
        return;
      default:
        if (choice.id.startsWith(MOVE_TO_WINDOW)) {
          this.studioWindows.moveTabToWindow(
            tabs[index].id,
            choice.id.slice(MOVE_TO_WINDOW.length),
          );
        }
        return;
    }
  }

  /**
   * Reorders the tabs after a drag-and-drop gesture.
   * @param event The drag-drop event describing the move.
   */
  protected onDrop(event: CdkDragDrop<readonly Tab[]>): void {
    // The drag reports places in the strip, which skips hidden tabs; the registry counts them, so the
    // dragged tab takes the place of the shown tab it was dropped on.
    const tabs: readonly Tab[] = this.tabs();
    const moved: Tab | undefined = tabs[event.previousIndex];
    const target: Tab | undefined = tabs[event.currentIndex];
    if (moved === undefined || target === undefined) {
      return;
    }
    this.tabsService.reorder(this.windowIndexOf(moved), this.windowIndexOf(target), this.windowId);
  }

  /**
   * Gets a tab's place among all of this window's tabs, hidden ones included.
   * @param tab The tab.
   * @returns Returns its index, or -1 when it is not in this window.
   */
  private windowIndexOf(tab: Tab): number {
    return this.windowTabs().findIndex((each: Tab): boolean => each.id === tab.id);
  }

  /**
   * Scrolls the overflowing tab strip horizontally in response to the wheel. The strip hides its
   * scrollbar, so a plain mouse wheel (which reports vertical delta) would otherwise leave the
   * off-screen tabs unreachable; the larger of the two axes is mapped onto the horizontal scroll
   * position, leaving a trackpad's native horizontal scroll working as before. It is a no-op when the
   * strip is not overflowing, so vertical wheel events pass through unhindered.
   * @param event The wheel event.
   */
  protected onWheel(event: WheelEvent): void {
    const strip: HTMLElement = event.currentTarget as HTMLElement;
    if (strip.scrollWidth <= strip.clientWidth) {
      return;
    }
    const delta: number =
      Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (delta === 0) {
      return;
    }
    strip.scrollLeft += delta;
    event.preventDefault();
  }

  /**
   * Determines whether a dragged tab may settle at the given index, keeping the pinned front prefix
   * (Settings, then Mission Control) immovable by forbidding any other tab from displacing a pinned
   * slot during a drag. The prefix is however many pinned tabs currently lead the strip, so an
   * ordinary tab can never be dropped ahead of one.
   * @param index The candidate index the dragged tab would occupy.
   * @returns Returns true when the index may receive the tab; otherwise, false.
   */
  protected readonly sortPredicate: (index: number) => boolean = (index: number): boolean =>
    index >= this.pinnedPrefixCount();

  /**
   * Counts the pinned tabs that currently lead the strip, forming the immovable front prefix.
   * @returns Returns the number of leading pinned tabs.
   */
  private pinnedPrefixCount(): number {
    const openTabs: readonly Tab[] = this.tabs();
    let count: number = 0;
    while (count < openTabs.length && isPinnedTabType(openTabs[count].type)) {
      count++;
    }
    return count;
  }

  /**
   * Handles roving keyboard navigation across the tablist, where the arrow keys, Home, and End
   * move the active tab and selection follows focus.
   * @param event The keyboard event.
   */
  protected onKeydown(event: KeyboardEvent): void {
    const openTabs: readonly Tab[] = this.tabs();
    if (openTabs.length === 0) {
      return;
    }

    const currentIndex: number = openTabs.findIndex(
      (tab: Tab): boolean => tab.id === this.activeTabId(),
    );
    const lastIndex: number = openTabs.length - 1;
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = currentIndex >= lastIndex ? 0 : currentIndex + 1;
        break;
      case 'ArrowLeft':
        nextIndex = currentIndex <= 0 ? lastIndex : currentIndex - 1;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = lastIndex;
        break;
      default:
        return;
    }

    event.preventDefault();
    const nextTab: Tab | undefined = openTabs[nextIndex];
    if (nextTab !== undefined) {
      this.tabsService.activate(nextTab.id);
      this.focusTab(nextIndex);
    }
  }

  /**
   * Moves keyboard focus to the tab at the given index.
   * @param index The index of the tab to focus.
   */
  private focusTab(index: number): void {
    const tabElements: NodeListOf<HTMLElement> =
      this.hostElement.nativeElement.querySelectorAll<HTMLElement>('[role="tab"]');
    tabElements.item(index)?.focus();
  }
}
