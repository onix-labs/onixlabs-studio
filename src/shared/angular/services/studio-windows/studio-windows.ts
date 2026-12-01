import {
  ApplicationRef,
  ComponentRef,
  computed,
  createComponent,
  effect,
  EnvironmentInjector,
  inject,
  Injector,
  Service,
  Signal,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import {
  WINDOW_FRAME,
  WINDOW_FRAME_CONFIG,
} from '@shared/angular/components/window-shell/window-frame-config';
import { AppMenu } from '@shared/angular/services/app-menu/app-menu';
import {
  AuxiliaryWindow,
  AuxiliaryWindows,
} from '@shared/angular/services/auxiliary-windows/auxiliary-windows';
import { EditingChords } from '@shared/angular/services/editing-chords/editing-chords';
import { Keybindings } from '@shared/angular/services/keybindings/keybindings';
import { AppFocus } from '@shared/angular/services/app-focus/app-focus';
import { Log } from '@shared/angular/services/log/log';
import { Settings } from '@shared/angular/services/settings/settings';
import { TabCloser } from '@shared/angular/services/tab-closer/tab-closer';
import { AppChannel } from '@shared/api/app-channels';
import { WindowChannel } from '@shared/api/window-channels';
import { Bridge } from '@shared/api/bridge';
import { Tab, TabType } from '@shared/angular/services/tabs/tab';
import { isPerWindowTabType, MAIN_WINDOW_ID, Tabs } from '@shared/angular/services/tabs/tabs';

/**
 * Lists the kinds of tab whose state survives a move between windows: what they hold lives outside the
 * view (their documents, their shell, the scope their tab keeps for its agent or its workspace), and
 * their views keep it through a move (#1587). The rest — the welcome, settings, Mission Control and the
 * single-file viewers — are not moved yet.
 */
const MOVABLE_TAB_TYPES: ReadonlySet<TabType> = new Set<TabType>([
  'code',
  'markdown',
  'terminal',
  'agent',
  'directory',
  'api-explorer',
  'database-explorer',
  'containers',
  'system-monitor',
  'model-manager',
  'plugin-manager',
]);

/**
 * Describes a Studio window other than the first.
 */
/**
 * Describes a Studio window as a menu names it (#1587).
 */
export interface StudioWindowEntry {
  /**
   * Gets the window's identifier.
   */
  readonly id: string;

  /**
   * Gets the window's number: its place among the windows on screen, the first window first, closing
   * up when one closes.
   */
  readonly number: number;

  /**
   * Gets the title of the window's active tab, which names it beside its number.
   */
  readonly title: string;
}

interface OpenWindow {
  /**
   * Gets the native window.
   */
  readonly window: AuxiliaryWindow;

  /**
   * Gets the frame rendering it.
   */
  readonly frame: ComponentRef<unknown>;
}

/**
 * Opens and tracks the Studio windows beyond the first (#1587). Each is a whole Studio surface — the
 * same frame the first window shows, bound to its own tabs — in a same-renderer child window, so its
 * tabs' state lives on through a move.
 *
 * Which window is in front follows the operating system's focus, so the ribbon, status strip, menu
 * and shortcuts act on the tab the user is working in. A window left with no tabs closes. Until
 * closing a window closes its tabs (step 5 of #1587), closing one brings its tabs back to the first
 * window, so nothing can be lost.
 */
@Service()
export class StudioWindows {
  /**
   * Holds the auxiliary-window opener.
   */
  private readonly aux: AuxiliaryWindows = inject(AuxiliaryWindows);

  /**
   * Holds the tab registry.
   */
  private readonly tabs: Tabs = inject(Tabs);

  /**
   * Holds the root environment injector the frames are created under.
   */
  private readonly environmentInjector: EnvironmentInjector = inject(EnvironmentInjector);

  /**
   * Holds the root injector.
   */
  private readonly injector: Injector = inject(Injector);

  /**
   * Holds the application, whose change detection the frames attach to.
   */
  private readonly applicationRef: ApplicationRef = inject(ApplicationRef);

  /**
   * Holds the keyboard router, which a window's key presses go to as the first window's do.
   */
  private readonly keybindings: Keybindings = inject(Keybindings);

  /**
   * Holds the application menu, whose chords a window's key presses reach as the first window's do.
   */
  private readonly menu: AppMenu = inject(AppMenu);

  /**
   * Holds the editing chords the application menu cannot carry.
   */
  private readonly editingChords: EditingChords = inject(EditingChords);

  /**
   * Holds the structured logger.
   */
  private readonly log: Log = inject(Log);

  /**
   * Holds the open windows, by window id.
   */
  private readonly windows: Map<string, OpenWindow> = new Map<string, OpenWindow>();

  /**
   * Holds the ids of the open windows, as a signal, so a window whose last tab leaves is seen to.
   */
  private readonly openIds: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Holds a counter for window ids.
   */
  private sequence: number = 0;

  /**
   * Holds the ids of the tabs moving between windows right now.
   */
  private readonly movingSignal: WritableSignal<ReadonlySet<string>> = signal<ReadonlySet<string>>(
    new Set<string>(),
  );

  /**
   * Gets the ids of the tabs moving between windows right now. A view torn down while its tab moves
   * is being re-created in another window, not closed, so it keeps what it owns (its document, its
   * shell); views bind their keep-alive inputs to this.
   */
  public readonly moving: Signal<ReadonlySet<string>> = this.movingSignal.asReadonly();

  /**
   * Holds the windows being let go: closed by Studio itself, once their last tab has gone, rather than
   * by the user, so their close is not held to ask about their tabs.
   */
  private readonly releasing: Set<string> = new Set<string>();

  /**
   * Holds whether every window is being let go, as Studio quits, sleeps in the Dock or reloads.
   */
  private releasingAll: boolean = false;

  /**
   * Holds the windows whose tabs are being asked about as the user closes them.
   */
  private readonly closing: Set<string> = new Set<string>();

  /**
   * Holds the generic transport, which tells the main process how many windows are open.
   */
  private readonly bridge: Bridge | undefined = window.bridge;

  /**
   * Initializes a new instance of the {@link StudioWindows} class: the first window coming to the
   * front makes it the window in front, and a window whose last tab leaves closes.
   */
  public constructor() {
    window.addEventListener('focus', (): void => this.tabs.focusWindow(MAIN_WINDOW_ID));
    effect((): void => {
      // A window left holding only its own Mission Control has nothing of its own to show: it closes,
      // its Mission Control with it. The first window too while others are open, which then hides;
      // alone, Mission Control is a fine thing for Studio's only window to show.
      const open: readonly string[] = [...this.openIds()];
      for (const windowId of open.length > 0 ? [MAIN_WINDOW_ID, ...open] : []) {
        if (this.onlyItsOwn(windowId)) {
          // Looked at again when it acts: a tab may have moved in meanwhile.
          queueMicrotask((): void => {
            if (this.onlyItsOwn(windowId)) {
              for (const tab of this.tabs.tabsIn(windowId)()) {
                this.tabs.close(tab.id);
              }
            }
          });
        }
      }
    });
    effect((): void => {
      for (const windowId of this.openIds()) {
        if (this.tabs.tabsIn(windowId)().length === 0) {
          // After this pass of change detection, not during it: closing brings the window's tabs
          // home through a change detection of its own.
          queueMicrotask((): void => {
            this.releasing.add(windowId);
            this.windows.get(windowId)?.window.close();
          });
        }
      }
    });
    // Each window is named by its active tab, in the system's window list and menus as in Studio's.
    effect((): void => {
      for (const entry of this.list()) {
        const document: Document | undefined = this.windows.get(entry.id)?.window.contentHost
          .ownerDocument;
        if (document !== undefined && entry.title !== '') {
          document.title = entry.title;
        }
      }
    });
    // The window Studio means is the one in front: asking for a tab that is already open in another
    // window (a file, a folder, a tool there is one of) brings that window forward.
    effect((): void => {
      const windowId: string = this.tabs.focusedWindow();
      untracked((): void => {
        if (windowId === MAIN_WINDOW_ID) {
          // Through the main process, which may raise it; and only while it has tabs to show.
          if (this.tabs.tabsIn(MAIN_WINDOW_ID)().length > 0 && this.openIds().size > 0) {
            this.bridge?.send(WindowChannel.Focus);
          }
        } else {
          this.windows.get(windowId)?.window.focus();
        }
      });
    });
    // While other windows are open, closing the first one closes its tabs instead of quitting.
    effect((): void => {
      this.bridge?.send(AppChannel.StudioWindowCount, this.openIds().size);
    });
    this.bridge?.on(AppChannel.RequestCloseWindow, (): void => {
      void this.closeWindow(MAIN_WINDOW_ID);
    });
  }

  /**
   * Gets the Studio window of its own the user is in, with its page and the name it was opened by, so
   * what acts on "this window" (printing) acts on it; null while the user is in the first window.
   * @returns Returns the window's page and name, or null for the first window.
   */
  public frontWindow(): { readonly document: Document; readonly name: string } | null {
    const open: OpenWindow | undefined = this.windows.get(this.tabs.focusedWindow());
    const document: Document | undefined = open?.window.contentHost.ownerDocument;
    const name: string | undefined = document?.defaultView?.name;
    return document === undefined || name === undefined ? null : { document, name };
  }

  /**
   * Lets every window go without asking about their tabs: Studio is quitting, going to sleep in the
   * Dock or reloading, and has already asked about everything.
   */
  public releaseAll(): void {
    this.releasingAll = true;
  }

  /**
   * Closes a window as the user asked: each of its tabs closes as its own close button would, asking
   * about unsaved work, a running program or a working agent first, and the window goes with its last
   * tab. A tab the user keeps keeps the window open. Closing the last window on screen is closing
   * Studio's last window, which quits or keeps Studio in the Dock, as the main process decides.
   * @param windowId The window's identifier.
   * @returns Returns a promise that resolves once its tabs have been asked about.
   */
  public async closeWindow(windowId: string): Promise<void> {
    // Asked again while it is still asking (the close button pressed twice): the first answer stands.
    if (this.closing.has(windowId)) {
      return;
    }
    // Moving its tabs home instead, as the user may choose: the window lets go, and closed() brings
    // them to the first window, which shows again to hold them.
    if (
      windowId !== MAIN_WINDOW_ID &&
      this.injector.get(Settings).get('application.whenAWindowCloses') === 'move-tabs'
    ) {
      this.log.info(
        'StudioWindows',
        `Closing window ${windowId}; its tabs move to the first window`,
      );
      this.releasing.add(windowId);
      // Once the close that asked has been held back: a close asked for while it is being held back
      // is held back with it.
      setTimeout((): void => this.windows.get(windowId)?.window.close(), 0);
      return;
    }
    const others: boolean =
      [...this.openIds()].some((other: string): boolean => other !== windowId) ||
      (windowId !== MAIN_WINDOW_ID && this.tabs.tabsIn(MAIN_WINDOW_ID)().length > 0);
    if (!others) {
      this.log.info('StudioWindows', `The last window ${windowId} is closing`);
      this.bridge?.send(AppChannel.CloseLastWindow);
      return;
    }
    this.closing.add(windowId);
    try {
      const closer: TabCloser = this.injector.get(TabCloser);
      // The window's tabs as they are at each step, not as they were when it began: while one is
      // asked about, another may move in or out. Its own Mission Control goes last, so a close the
      // user stops at a tab they keep leaves it in place.
      const next: () => Tab | undefined = (): Tab | undefined =>
        this.tabs
          .tabsIn(windowId)()
          .find((each: Tab): boolean => !isPerWindowTabType(each.type));
      for (let tab: Tab | undefined = next(); tab !== undefined; tab = next()) {
        await closer.close(tab.id);
        if (this.tabs.get(tab.id) !== undefined && this.tabs.windowOf(tab.id) === windowId) {
          this.log.info('StudioWindows', `Closing window ${windowId} stopped at tab ${tab.id}`);
          return;
        }
      }
      for (const tab of this.tabs.tabsIn(windowId)()) {
        this.tabs.close(tab.id);
      }
      this.log.info('StudioWindows', `Closed the tabs of window ${windowId}`);
    } finally {
      this.closing.delete(windowId);
    }
  }

  /**
   * Gets the windows on screen, numbered in order — the first window first while it has tabs, then the
   * others in the order they opened — each named by its active tab, for the menus that move a tab
   * between them (#1587).
   */
  public readonly list: Signal<readonly StudioWindowEntry[]> = computed(
    (): readonly StudioWindowEntry[] => {
      const ids: string[] = [
        ...(this.tabs.tabsIn(MAIN_WINDOW_ID)().length > 0 ? [MAIN_WINDOW_ID] : []),
        ...this.openIds(),
      ];
      return ids.map((id: string, index: number): StudioWindowEntry => ({
        id,
        number: index + 1,
        title: this.tabs.get(this.tabs.activeTabIdIn(id)() ?? '')?.title ?? '',
      }));
    },
  );

  /**
   * Determines whether a tab can move into another window that is already open: its kind keeps its
   * state through a move, and it is not there already. A window's only tab may leave it, and the
   * window closes behind it.
   * @param tabId The tab's identifier.
   * @param windowId The window it would move to.
   * @returns Returns true when it can.
   */
  public canMoveTo(tabId: string, windowId: string): boolean {
    const tab: Tab | undefined = this.tabs.get(tabId);
    return (
      tab !== undefined &&
      MOVABLE_TAB_TYPES.has(tab.type) &&
      this.tabs.windowOf(tabId) !== windowId &&
      !this.closing.has(windowId) &&
      !this.releasing.has(windowId) &&
      this.list().some((entry: StudioWindowEntry): boolean => entry.id === windowId)
    );
  }

  /**
   * Moves a tab into another window that is already open, and brings that window forward.
   * @param tabId The tab's identifier.
   * @param windowId The window it moves to.
   */
  public moveTabToWindow(tabId: string, windowId: string): void {
    if (!this.canMoveTo(tabId, windowId)) {
      return;
    }
    this.log.info('StudioWindows', `Moving tab ${tabId} to window ${windowId}`);
    this.move(tabId, windowId);
  }

  /**
   * Determines whether a tab can move into a window of its own: a kind whose state survives the move,
   * and not its window's only tab, which would leave that window with nothing in it. The window's own
   * Mission Control does not count: it shows that window's other tabs.
   * @param tabId The tab's identifier.
   * @returns Returns true when it can.
   */
  public canMove(tabId: string): boolean {
    const tab: Tab | undefined = this.tabs.get(tabId);
    return (
      tab !== undefined &&
      MOVABLE_TAB_TYPES.has(tab.type) &&
      this.tabs
        .tabsIn(this.tabs.windowOf(tabId))()
        .filter((each: Tab): boolean => !isPerWindowTabType(each.type)).length > 1
    );
  }

  /**
   * Moves a tab into a new Studio window of its own.
   * @param tabId The tab's identifier.
   */
  public openTabInNewWindow(tabId: string): void {
    const tab: Tab | undefined = this.tabs.get(tabId);
    if (tab === undefined || !this.canMove(tabId)) {
      return;
    }
    const window: AuxiliaryWindow | null = this.aux.open(tab.title, undefined, { bare: true });
    if (window === null) {
      return;
    }
    this.sequence += 1;
    const windowId: string = `window-${this.sequence}`;
    const document: Document = window.contentHost.ownerDocument;
    const frame: ComponentRef<unknown> = createComponent(this.injector.get(WINDOW_FRAME), {
      environmentInjector: this.environmentInjector,
      elementInjector: Injector.create({
        providers: [{ provide: WINDOW_FRAME_CONFIG, useValue: { windowId, document } }],
        parent: this.injector,
      }),
      hostElement: window.contentHost.appendChild(document.createElement('div')),
    });
    this.applicationRef.attachView(frame.hostView);

    // Keys and focus enter through the window's own document, as the first window's do through the
    // root shell.
    const view: Window | null = document.defaultView;
    view?.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (
        this.editingChords.handleSelectAll(event) ||
        this.keybindings.dispatch(event) ||
        this.menu.dispatchChord(event)
      ) {
        event.preventDefault();
      }
    });
    view?.addEventListener('focus', (): void => this.tabs.focusWindow(windowId));
    const stopWatchingFocus: (() => void) | undefined =
      view === null ? undefined : this.injector.get(AppFocus).watch(view);
    window.onClosed((): void => stopWatchingFocus?.());
    // The user closing the window (its close button, the keyboard, the menu) closes its tabs, asking
    // about each, rather than losing them; the window goes with its last tab.
    view?.addEventListener('beforeunload', (event: BeforeUnloadEvent): void => {
      if (this.releasingAll || this.releasing.has(windowId)) {
        return;
      }
      event.preventDefault();
      event.returnValue = false;
      void this.closeWindow(windowId);
    });
    window.onClosed((): void => this.closed(windowId));

    this.move(tabId, windowId);
    // Only once its tab has arrived: until then it has none, and a window with none is closed.
    this.windows.set(windowId, { window, frame });
    this.openIds.set(new Set<string>([...this.openIds(), windowId]));
    this.log.info('StudioWindows', `Opened window ${windowId} for tab ${tabId}`);
  }

  /**
   * Moves a tab between windows, marking it as moving while its view is torn down in one and created
   * in the other, so the view keeps what it owns.
   * @param tabId The tab's identifier.
   * @param windowId The window it moves to.
   */
  private move(tabId: string, windowId: string): void {
    this.setMoving([tabId], true);
    try {
      // The views' keep-alive inputs take the new value before anything is torn down.
      this.applicationRef.tick();
      this.tabs.moveToWindow(tabId, windowId);
      this.tabs.focusWindow(windowId);
      this.applicationRef.tick();
    } finally {
      // However the move ends, the tab is not left moving: a later close would keep what it owns.
      this.setMoving([tabId], false);
    }
  }

  /**
   * Lets a closed window go, bringing back to the first window any tabs it still held: a window closes
   * with its last tab, so these are only ever those of a window the system closed itself.
   * @param windowId The window's identifier.
   */
  private closed(windowId: string): void {
    const open: OpenWindow | undefined = this.windows.get(windowId);
    if (open === undefined) {
      return;
    }
    this.windows.delete(windowId);
    this.releasing.delete(windowId);
    const ids: Set<string> = new Set<string>(this.openIds());
    ids.delete(windowId);
    this.openIds.set(ids);
    const returning: readonly string[] = this.tabs
      .tabsIn(windowId)()
      .map((tab: Tab): string => tab.id);
    this.setMoving(returning, true);
    try {
      this.applicationRef.tick();
      // The window's views go first, so what they let go of as they are torn down (the active
      // document, their shortcuts) is not what their twins in the first window have just claimed.
      this.applicationRef.detachView(open.frame.hostView);
      open.frame.destroy();
      for (const tabId of returning) {
        const tab: Tab | undefined = this.tabs.get(tabId);
        // A window's own Mission Control does not come back as a second one in the first window,
        // which keeps its own.
        if (
          tab !== undefined &&
          isPerWindowTabType(tab.type) &&
          this.tabs
            .tabsIn(MAIN_WINDOW_ID)()
            .some((each: Tab): boolean => each.type === tab.type)
        ) {
          this.tabs.close(tabId);
          continue;
        }
        this.tabs.moveToWindow(tabId, MAIN_WINDOW_ID);
      }
      // The window in front stays in front: only when the closed one was, does another take its
      // place — the first window when it has tabs to show, else another open window, never a hidden
      // first window that toasts and printing would then follow.
      if (this.tabs.focusedWindow() === windowId || returning.length > 0) {
        this.tabs.focusWindow(
          this.tabs.tabsIn(MAIN_WINDOW_ID)().length > 0
            ? MAIN_WINDOW_ID
            : ([...this.openIds()].at(-1) ?? MAIN_WINDOW_ID),
        );
      }
      this.applicationRef.tick();
    } finally {
      this.setMoving(returning, false);
    }
    this.tabs.forgetWindow(windowId);
    this.log.info('StudioWindows', `Closed window ${windowId}`);
  }

  /**
   * Determines whether a window holds tabs, all of them its own Mission Control (#1587).
   * @param windowId The window's identifier.
   * @returns Returns true when it holds nothing else.
   */
  private onlyItsOwn(windowId: string): boolean {
    const tabs: readonly Tab[] = this.tabs.tabsIn(windowId)();
    return tabs.length > 0 && tabs.every((tab: Tab): boolean => isPerWindowTabType(tab.type));
  }

  /**
   * Marks tabs as moving, or not.
   * @param tabIds The tabs' identifiers.
   * @param moving Whether they are moving.
   */
  private setMoving(tabIds: readonly string[], moving: boolean): void {
    const next: Set<string> = new Set<string>(this.moving());
    for (const tabId of tabIds) {
      if (moving) {
        next.add(tabId);
      } else {
        next.delete(tabId);
      }
    }
    this.movingSignal.set(next);
  }
}
