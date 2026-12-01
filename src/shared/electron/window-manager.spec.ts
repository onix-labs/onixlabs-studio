import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WindowChannel } from '@shared/api/window-channels';
import type { BrowserWindow, WebContents } from 'electron';
import type { WindowManagerOptions } from './window-manager';

/**
 * Describes an event listener a fake window holds.
 */
type Listener = (...args: unknown[]) => void;

/**
 * A minimal event target standing in for a window or its web contents.
 */
class FakeEmitter {
  private readonly listeners: Map<string, Listener[]> = new Map<string, Listener[]>();

  public on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  public once(event: string, listener: Listener): this {
    return this.on(event, listener);
  }

  public off(event: string, listener: Listener): this {
    this.listeners.set(
      event,
      (this.listeners.get(event) ?? []).filter((held: Listener): boolean => held !== listener),
    );
    return this;
  }

  public listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }

  public emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(...args);
    }
  }
}

/**
 * Stands in for a window's web contents.
 */
class FakeContents extends FakeEmitter {
  public zoom: number | undefined;
  public readonly sent: unknown[][] = [];

  public setZoomFactor(factor: number): void {
    this.zoom = factor;
  }

  public send(...message: unknown[]): void {
    this.sent.push(message);
  }
}

/**
 * Stands in for a `BrowserWindow`, recording what was asked of it.
 */
class FakeWindow extends FakeEmitter {
  public static created: FakeWindow[] = [];
  public readonly webContents: FakeContents = new FakeContents();
  public readonly calls: string[] = [];
  public visible: boolean = false;
  public destroyed: boolean = false;
  public minimized: boolean = false;
  public maximized: boolean = false;
  public fullScreen: boolean = false;
  public minimumSize: [number, number] = [800, 600];
  public maximumSize: [number, number] = [0, 0];
  public bounds: { x: number; y: number; width: number; height: number } = {
    x: 0,
    y: 0,
    width: 1000,
    height: 800,
  };
  public buttonPosition: unknown = null;
  public size: [number, number] = [1000, 800];
  public contentSize: [number, number] = [1000, 760];
  public parent: unknown = null;
  public overlay: unknown = null;
  public loaded: string | undefined;

  public constructor(public readonly options: Record<string, unknown> = {}) {
    super();
    FakeWindow.created.push(this);
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public isMinimized(): boolean {
    return this.minimized;
  }

  public isMaximized(): boolean {
    return this.maximized;
  }

  public isFullScreen(): boolean {
    return this.fullScreen;
  }

  public getBounds(): object {
    return this.bounds;
  }

  public setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds = bounds;
    this.size = [bounds.width, bounds.height];
    this.contentSize = [bounds.width, bounds.height - 40];
  }

  public setPosition(x: number, y: number): void {
    this.bounds = { ...this.bounds, x, y };
    this.calls.push(`setPosition ${x},${y}`);
  }

  public getMaximumSize(): [number, number] {
    return this.maximumSize;
  }

  public setMaximumSize(width: number, height: number): void {
    this.maximumSize = [width, height];
  }

  public setWindowButtonPosition(position: unknown): void {
    this.buttonPosition = position;
  }

  public getNormalBounds(): object {
    return { x: 10, y: 20, width: 900, height: 700 };
  }

  public getMinimumSize(): [number, number] {
    return this.minimumSize;
  }

  public getSize(): [number, number] {
    return this.size;
  }

  public getContentSize(): [number, number] {
    return this.contentSize;
  }

  public setMinimumSize(width: number, height: number): void {
    this.minimumSize = [width, height];
    this.calls.push(`setMinimumSize ${width}x${height}`);
  }

  public show(): void {
    this.visible = true;
    this.calls.push('show');
  }

  public showInactive(): void {
    this.visible = true;
    this.calls.push('showInactive');
  }

  public focus(): void {
    this.calls.push('focus');
  }

  public restore(): void {
    this.minimized = false;
    this.calls.push('restore');
  }

  public maximize(): void {
    this.calls.push('maximize');
  }

  public setFullScreen(value: boolean): void {
    this.calls.push(`setFullScreen ${value}`);
  }

  public close(): void {
    this.calls.push('close');
  }

  public destroy(): void {
    this.calls.push('destroy');
  }

  public setParentWindow(parent: unknown): void {
    this.parent = parent;
    this.calls.push('setParentWindow');
  }

  public setTitleBarOverlay(overlay: unknown): void {
    this.overlay = overlay;
  }

  public loadURL(url: string): Promise<void> {
    this.loaded = url;
    return Promise.resolve();
  }

  public loadFile(file: string): Promise<void> {
    this.loaded = file;
    return Promise.resolve();
  }
}

/**
 * Holds the fake Electron layer.
 */
const electron: {
  appListeners: Map<string, () => void>;
  userData: string;
  ownerOf: unknown;
  workArea: { x: number; y: number; width: number; height: number };
} = vi.hoisted(() => ({
  appListeners: new Map<string, () => void>(),
  userData: '',
  ownerOf: null,
  workArea: { x: 0, y: 0, width: 1920, height: 1080 },
}));

vi.mock('electron', () => ({
  app: {
    getPath: (): string => electron.userData,
    on: (event: string, listener: () => void): void =>
      void electron.appListeners.set(event, listener),
  },
  screen: {
    getAllDisplays: (): object[] => [{ workArea: electron.workArea }],
    getDisplayMatching: (): object => ({
      workArea: electron.workArea,
      workAreaSize: { width: electron.workArea.width, height: electron.workArea.height },
    }),
  },
  // A getter, because the class is declared after this factory is hoisted.
  get BrowserWindow(): object {
    return Object.assign(
      function (options: Record<string, unknown>): FakeWindow {
        return new FakeWindow(options);
      },
      { fromWebContents: (): unknown => electron.ownerOf },
    );
  },
}));

const { WindowManager } = await import('./window-manager');
const { WindowStateStore } = await import('./window-state-store');

/**
 * Holds a well-formed child-window name.
 */
const CHILD_NAME: string = 'studio-window-00000000-0000-0000-0000-000000000001';

/**
 * Treats a fake as the real window the manager is typed against.
 * @param window The fake.
 * @returns Returns the same object.
 */
function real(window: FakeWindow): BrowserWindow {
  return window as unknown as BrowserWindow;
}

describe('WindowManager', () => {
  const actualPlatform: NodeJS.Platform = process.platform;
  let manager: InstanceType<typeof WindowManager>;
  let closed: number;
  let loads: number;
  let secured: unknown[];
  let windowSizeOnLaunch: string;
  let restoreFullScreen: boolean;
  let interfaceZoom: number;

  /**
   * Builds a manager.
   * @param overrides The options to change.
   * @returns Returns the manager.
   */
  function build(
    overrides: Partial<WindowManagerOptions> = {},
  ): InstanceType<typeof WindowManager> {
    return new WindowManager({
      preloadPath: '/preload.js',
      startUrl: undefined,
      indexHtml: '/index.html',
      applySecurity: (contents: WebContents): void => void secured.push(contents),
      onMainClose: (): void => {
        closed += 1;
      },
      onMainDidStartLoad: (): void => {
        loads += 1;
      },
      startupSettings: (): never =>
        ({ windowSizeOnLaunch, restoreFullScreen, interfaceZoom }) as never,
      ...overrides,
    });
  }

  /**
   * Creates the main window.
   * @returns Returns its fake.
   */
  function createMain(): FakeWindow {
    return manager.createMainWindow() as unknown as FakeWindow;
  }

  /**
   * Sets the platform the manager sees.
   * @param platform The platform.
   */
  function onPlatform(platform: NodeJS.Platform): void {
    Object.defineProperty(process, 'platform', { value: platform });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    electron.userData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'window-manager-')));
    electron.appListeners.clear();
    electron.ownerOf = null;
    electron.workArea = { x: 0, y: 0, width: 1920, height: 1080 };
    FakeWindow.created = [];
    closed = 0;
    loads = 0;
    secured = [];
    windowSizeOnLaunch = 'remember';
    restoreFullScreen = true;
    interfaceZoom = 100;
    onPlatform('darwin');
    manager = build();
  });

  afterEach(() => {
    onPlatform(actualPlatform);
    vi.useRealTimers();
    fs.rmSync(electron.userData, { recursive: true, force: true });
  });

  describe('main window', () => {
    it('create_hardensTheWindow', () => {
      const window: FakeWindow = createMain();

      expect(window.options['show']).toBe(false);
      expect(window.options['webPreferences']).toEqual({
        preload: '/preload.js',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        zoomFactor: 1,
      });
      expect(secured).toEqual([window.webContents]);
    });

    it('create_loadsTheStartUrlWhenThereIsOne', () => {
      manager = build({ startUrl: 'http://localhost:4200' });

      expect(createMain().loaded).toBe('http://localhost:4200');
    });

    it('create_loadsTheBuiltAppOtherwise', () => {
      expect(createMain().loaded).toBe('/index.html');
    });

    it('create_withNothingPersisted_opensAtTheDefaultSize', () => {
      expect(createMain().options).toMatchObject({ width: 1280, height: 800 });
    });

    it('create_restoresPersistedBounds_underRememberLast', () => {
      WindowStateStore.write('main', {
        bounds: { x: 100, y: 100, width: 1000, height: 700 },
        maximized: false,
        fullScreen: false,
      });

      expect(createMain().options).toMatchObject({ x: 100, y: 100, width: 1000, height: 700 });
    });

    it('create_ignoresPersistedBounds_underAnyOtherSetting', () => {
      windowSizeOnLaunch = 'default';
      WindowStateStore.write('main', {
        bounds: { x: 100, y: 100, width: 1000, height: 700 },
        maximized: true,
        fullScreen: false,
      });

      const window: FakeWindow = createMain();
      manager.showWindow(real(window));

      expect(window.options).not.toHaveProperty('x');
      expect(window.calls).toEqual(['show']);
    });

    it('create_withBoundsOnADisplayNowGone_staysReachable', () => {
      WindowStateStore.write('main', {
        bounds: { x: 9000, y: 9000, width: 1000, height: 700 },
        maximized: false,
        fullScreen: false,
      });

      const x: unknown = createMain().options['x'];

      expect(x === undefined || (typeof x === 'number' && x < 1920)).toBe(true);
    });

    it('maximized_isAppliedOnFirstShow_notAtCreation', () => {
      WindowStateStore.write('main', {
        bounds: { x: 0, y: 0, width: 1000, height: 700 },
        maximized: true,
        fullScreen: false,
      });
      const window: FakeWindow = createMain();

      expect(window.calls).toEqual([]);

      manager.showWindow(real(window));

      expect(window.calls).toEqual(['maximize', 'show']);
    });

    it('maximized_isAppliedOnlyOnce', () => {
      windowSizeOnLaunch = 'maximised';
      const window: FakeWindow = createMain();
      manager.showWindow(real(window));
      window.visible = false;
      window.calls.length = 0;

      manager.showWindow(real(window));

      expect(window.calls).toEqual(['show']);
    });

    it('fullScreen_isRestored_onlyWhenTheSettingAllows', () => {
      WindowStateStore.write('main', {
        bounds: { x: 0, y: 0, width: 1000, height: 700 },
        maximized: false,
        fullScreen: true,
      });

      const allowed: FakeWindow = createMain();
      manager.showWindow(real(allowed));
      expect(allowed.calls).toContain('setFullScreen true');

      restoreFullScreen = false;
      const refused: FakeWindow = build().createMainWindow() as unknown as FakeWindow;
      expect(refused.calls).toEqual([]);
    });

    it('safetyNet_showsTheWindow_whenTheRendererNeverSpeaks', () => {
      const window: FakeWindow = createMain();
      window.emit('ready-to-show');

      vi.advanceTimersByTime(3999);
      expect(window.visible).toBe(false);

      vi.advanceTimersByTime(1);
      expect(window.visible).toBe(true);
    });

    it('safetyNet_isRetired_whenTheRendererSpeaksFirst', () => {
      const window: FakeWindow = createMain();
      window.emit('ready-to-show');

      manager.claimMainPresence();
      vi.advanceTimersByTime(10_000);

      expect(window.visible).toBe(false);
    });

    it('safetyNet_neverArms_whenTheRendererSpokeBeforeReady', () => {
      const window: FakeWindow = createMain();
      manager.claimMainPresence();

      window.emit('ready-to-show');
      vi.advanceTimersByTime(10_000);

      expect(window.visible).toBe(false);
    });

    it('safetyNet_leavesADestroyedWindowAlone', () => {
      const window: FakeWindow = createMain();
      window.emit('ready-to-show');
      window.destroyed = true;

      expect((): void => void vi.advanceTimersByTime(10_000)).not.toThrow();

      expect(window.calls).toEqual([]);
    });

    it('close_savesBounds_thenRunsTheQuitProtocol', () => {
      const window: FakeWindow = createMain();

      window.emit('close', {});

      expect(WindowStateStore.read('main')?.bounds).toEqual(window.getNormalBounds());
      expect(closed).toBe(1);
    });

    it('closed_forgetsTheWindow', () => {
      const window: FakeWindow = createMain();

      window.emit('closed');

      expect(manager.main()).toBeNull();
    });

    it('move_savesBoundsOnce_afterTheDragSettles', () => {
      const window: FakeWindow = createMain();

      window.emit('move');
      vi.advanceTimersByTime(400);
      window.emit('resize');
      vi.advanceTimersByTime(499);

      expect(WindowStateStore.read('main')).toBeNull();

      vi.advanceTimersByTime(1);

      expect(WindowStateStore.read('main')).not.toBeNull();
    });

    it('move_thenClosed_savesNothingLate', () => {
      const window: FakeWindow = createMain();
      window.emit('move');

      window.destroyed = true;
      window.emit('closed');
      vi.advanceTimersByTime(1000);

      expect(WindowStateStore.read('main')).toBeNull();
    });

    it('create_drawsTheFirstPaintAtTheInterfaceZoom', () => {
      interfaceZoom = 125;

      const window: FakeWindow = createMain();

      expect(window.options['webPreferences']).toMatchObject({ zoomFactor: 1.25 });
      expect(window.options['trafficLightPosition']).toEqual({ x: 14, y: 19 });
    });

    it('load_appliesTheInterfaceZoom_andReportsFullScreen', () => {
      interfaceZoom = 150;
      const window: FakeWindow = createMain();
      window.fullScreen = true;

      window.webContents.emit('did-finish-load');

      expect(window.webContents.zoom).toBe(1.5);
      expect(window.buttonPosition).toEqual({ x: 14, y: 24 });
      expect(window.webContents.sent).toEqual([[WindowChannel.FullScreenChanged, true]]);
    });

    it('fullScreenChange_ofADestroyedWindow_sendsNothing', () => {
      const window: FakeWindow = createMain();
      window.destroyed = true;

      window.emit('enter-full-screen');

      expect(window.webContents.sent).toEqual([]);
    });

    it('reload_tellsTheProgramBeforeTheNewPageRuns', () => {
      createMain().webContents.emit('did-start-loading');

      expect(loads).toBe(1);
    });
  });

  describe('showing and focus', () => {
    it('show_whileTheUserIsElsewhere_neverActivatesTheApplication', () => {
      const window: FakeWindow = createMain();

      electron.appListeners.get('did-resign-active')?.();
      manager.showWindow(real(window));

      expect(window.calls).toEqual(['showInactive']);
    });

    it('show_afterTheUserCameBack_activates', () => {
      const window: FakeWindow = createMain();
      electron.appListeners.get('did-resign-active')?.();
      electron.appListeners.get('did-become-active')?.();

      manager.showWindow(real(window));

      expect(window.calls).toEqual(['show']);
    });

    it.each([
      ['visible', true, false],
      ['destroyed', false, true],
    ])(
      'show_ofAWindowAlready %s_doesNothing',
      (_label: string, visible: boolean, destroyed: boolean) => {
        const window: FakeWindow = createMain();
        window.visible = visible;
        window.destroyed = destroyed;

        manager.showWindow(real(window));

        expect(window.calls).toEqual([]);
      },
    );

    it('focusMain_withNoWindow_doesNothing', () => {
      expect((): void => manager.focusMain()).not.toThrow();
    });

    it('focusMain_restoresAMinimizedWindowFirst', () => {
      const window: FakeWindow = createMain();
      window.minimized = true;

      manager.focusMain();

      expect(window.calls).toEqual(['restore', 'focus']);
    });
  });

  describe('modal windows', () => {
    it('options_createHidden_soTheyCannotStealFocus', () => {
      expect(manager.modalWindowOptions('', null)).toMatchObject({
        show: false,
        width: 480,
        height: 320,
        minimizable: false,
        fullscreenable: false,
        resizable: false,
      });
    });

    it('options_clampTheRequestedSizeToTheStatedBounds', () => {
      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        'width=5000,height=50,minWidth=300,minHeight=200,maxWidth=600,maxHeight=400,resizable=yes',
        null,
      );

      expect(options).toMatchObject({ width: 600, height: 200, maximizable: false });
    });

    it('options_keepAModalOnScreen', () => {
      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        'width=400,height=300,left=99999,top=99999',
        null,
      );

      expect((options.x ?? 0) + (options.width ?? 0)).toBeLessThanOrEqual(1920);
      expect((options.y ?? 0) + (options.height ?? 0)).toBeLessThanOrEqual(1080);
    });

    it.each([
      ['bgcolor=1a2b3c', '#1a2b3c'],
      ['bgcolor=nothex', '#000000'],
      ['bgcolor=1a2b3c);evil', '#000000'],
      ['', '#000000'],
    ])('options_readTheBackgroundFrom %s', (features: string, expected: string) => {
      expect(manager.modalWindowOptions(features, null).backgroundColor).toBe(expected);
    });

    it('adopt_parentsToAVisibleOpener_beforeShowing', () => {
      const opener: FakeWindow = new FakeWindow();
      opener.visible = true;
      const modal: FakeWindow = new FakeWindow();
      manager.modalWindowOptions('', real(opener));

      manager.adoptModalWindow(real(modal), 'modal-1');

      expect(modal.parent).toBe(opener);
      expect(modal.calls).toEqual(['setParentWindow', 'show']);
    });

    it('adopt_neverParentsToAHiddenOpener', () => {
      const opener: FakeWindow = new FakeWindow();
      const modal: FakeWindow = new FakeWindow();
      manager.modalWindowOptions('', real(opener));

      manager.adoptModalWindow(real(modal), 'modal-1');

      expect(modal.parent).toBeNull();
    });

    it('adopt_neverParentsToAnOpenerDestroyedInBetween', () => {
      const opener: FakeWindow = new FakeWindow();
      opener.visible = true;
      const modal: FakeWindow = new FakeWindow();
      manager.modalWindowOptions('', real(opener));
      opener.destroyed = true;

      manager.adoptModalWindow(real(modal), 'modal-1');

      expect(modal.parent).toBeNull();
    });

    it('adopt_consumesThePendingParent_soTheNextModalIsNotGivenIt', () => {
      const opener: FakeWindow = new FakeWindow();
      opener.visible = true;
      manager.modalWindowOptions('', real(opener));
      manager.adoptModalWindow(real(new FakeWindow()), 'modal-1');

      const second: FakeWindow = new FakeWindow();
      manager.adoptModalWindow(real(second), 'modal-2');

      expect(second.parent).toBeNull();
    });

    it('aModalRaisedFromAHiddenWindow_belongsToTheModalInFront_centredOverIt', () => {
      // The trust question is raised from the main window while the welcome screen stands in for it
      // (#1504): it is shown over the welcome screen and moves with it, not over a window not shown.
      const hidden: FakeWindow = new FakeWindow();
      const welcome: FakeWindow = new FakeWindow();
      welcome.visible = true;
      welcome.getBounds = (): object => ({ x: 400, y: 200, width: 1000, height: 700 });
      manager.adoptModalWindow(real(welcome), 'welcome');
      const question: FakeWindow = new FakeWindow();

      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        'width=500,height=400,left=0,top=0',
        real(hidden),
      );
      manager.adoptModalWindow(real(question), 'question');

      expect(options).toMatchObject({ x: 650, y: 350 });
      expect(question.parent).toBe(welcome);
    });

    describe('modalStandIn (#1583)', () => {
      /**
       * Holds the name the welcome screen was opened with.
       */
      const WELCOME_NAME: string = 'studio-window-00000000-0000-0000-0000-000000000002';

      /**
       * Raises the trust question from the hidden main window while the welcome screen stands in.
       * @returns Returns the welcome screen and the question.
       */
      function questionOverTheWelcomeScreen(): { welcome: FakeWindow; question: FakeWindow } {
        const welcome: FakeWindow = new FakeWindow();
        welcome.visible = true;
        manager.adoptModalWindow(real(welcome), WELCOME_NAME);
        const question: FakeWindow = new FakeWindow();
        manager.modalWindowOptions('width=500,height=400', real(new FakeWindow()), CHILD_NAME);
        manager.adoptModalWindow(real(question), CHILD_NAME);
        return { welcome, question };
      }

      it('namesTheWindowAModalWasPlacedOver_insteadOfTheHiddenWindowThatRaisedIt', () => {
        questionOverTheWelcomeScreen();

        expect(manager.modalStandIn(CHILD_NAME)).toBe(WELCOME_NAME);
      });

      it('isKnownAsSoonAsTheModalsOptionsAreBuilt_beforeItIsAdopted', () => {
        // The opener asks once `window.open` returns, which may be before the window is adopted.
        const welcome: FakeWindow = new FakeWindow();
        welcome.visible = true;
        manager.adoptModalWindow(real(welcome), WELCOME_NAME);

        manager.modalWindowOptions('width=500,height=400', real(new FakeWindow()), CHILD_NAME);

        expect(manager.modalStandIn(CHILD_NAME)).toBe(WELCOME_NAME);
      });

      it('namesNothing_forAModalOverTheWindowThatRaisedIt', () => {
        const opener: FakeWindow = new FakeWindow();
        opener.visible = true;
        const welcome: FakeWindow = new FakeWindow();
        welcome.visible = true;
        manager.adoptModalWindow(real(welcome), WELCOME_NAME);
        manager.modalWindowOptions('width=500,height=400', real(opener), CHILD_NAME);
        manager.adoptModalWindow(real(new FakeWindow()), CHILD_NAME);

        expect(manager.modalStandIn(CHILD_NAME)).toBeNull();
      });

      it('namesNothing_onceTheModalHasClosed', () => {
        const { question } = questionOverTheWelcomeScreen();

        question.emit('closed');

        expect(manager.modalStandIn(CHILD_NAME)).toBeNull();
      });

      it('namesNothing_onceTheWindowItWasPlacedOverHasClosed', () => {
        const { welcome } = questionOverTheWelcomeScreen();

        welcome.emit('closed');

        expect(manager.modalStandIn(CHILD_NAME)).toBeNull();
      });

      it('namesNothing_whenTheWindowItWasToSitOverIsHiddenByTheTimeItIsAdopted', () => {
        // It then opens free-standing, so there is nothing its opener should dim or measure against.
        const welcome: FakeWindow = new FakeWindow();
        welcome.visible = true;
        manager.adoptModalWindow(real(welcome), WELCOME_NAME);
        manager.modalWindowOptions('width=500,height=400', real(new FakeWindow()), CHILD_NAME);
        welcome.visible = false;

        manager.adoptModalWindow(real(new FakeWindow()), CHILD_NAME);

        expect(manager.modalStandIn(CHILD_NAME)).toBeNull();
      });

      it('options_holdTheModalWithinTheWindowItSitsOver_asItsOpenerWould', () => {
        // Sized against the hidden main window, it opens no larger than 90% of the welcome screen's
        // content, so the opener's refit against the welcome screen changes nothing.
        const welcome: FakeWindow = new FakeWindow();
        welcome.visible = true;
        welcome.contentSize = [600, 400];
        manager.adoptModalWindow(real(welcome), WELCOME_NAME);

        const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
          'width=900,height=700',
          real(new FakeWindow()),
          CHILD_NAME,
        );

        expect(options).toMatchObject({ width: 540, height: 360 });
      });

      it('options_holdNothing_forAModalOverTheWindowThatRaisedIt', () => {
        const opener: FakeWindow = new FakeWindow();
        opener.visible = true;
        opener.contentSize = [600, 400];

        const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
          'width=900,height=700',
          real(opener),
          CHILD_NAME,
        );

        expect(options).toMatchObject({ width: 900, height: 700 });
      });

      it.each([undefined, 42, '', 'welcome'])('namesNothing_forTheName %s', (name: unknown) => {
        questionOverTheWelcomeScreen();

        expect(manager.modalStandIn(name)).toBeNull();
      });
    });

    it('aModalRaisedFromAVisibleWindow_keepsThePlaceItAskedFor', () => {
      const opener: FakeWindow = new FakeWindow();
      opener.visible = true;
      const welcome: FakeWindow = new FakeWindow();
      welcome.visible = true;
      manager.adoptModalWindow(real(welcome), 'welcome');

      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        'width=500,height=400,left=10,top=20',
        real(opener),
      );

      expect(options).toMatchObject({ x: 10, y: 20 });
    });

    it('options_holdAModalPartlyOffTheDisplay_whollyOnIt', () => {
      // Its title strip is still on screen, which is all a restored window is held to.
      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        'width=400,height=300,left=1700,top=900',
        null,
      );

      expect(options).toMatchObject({ x: 1520, y: 780 });
    });

    /**
     * Holds the events a parented modal follows its parent on.
     */
    const PARENT_EVENTS: readonly string[] = [
      'move',
      'resize',
      'enter-full-screen',
      'leave-full-screen',
      'restore',
    ];

    /**
     * Opens a 400×300 modal over a visible parent.
     * @returns Returns the parent and the modal.
     */
    function parentedModal(): { parent: FakeWindow; modal: FakeWindow } {
      const parent: FakeWindow = new FakeWindow();
      parent.visible = true;
      const modal: FakeWindow = new FakeWindow();
      modal.bounds = { x: 0, y: 0, width: 400, height: 300 };
      manager.modalWindowOptions('width=400,height=300', real(parent));
      manager.adoptModalWindow(real(modal), CHILD_NAME);
      return { parent, modal };
    }

    it.each(PARENT_EVENTS)(
      'adopt_recentresOverTheParent_whenTheParentFires %s',
      (event: string) => {
        const { parent, modal } = parentedModal();

        parent.bounds = { x: 300, y: 100, width: 1200, height: 800 };
        parent.emit(event);

        expect(modal.bounds).toMatchObject({ x: 700, y: 350 });
      },
    );

    it('adopt_recentresOverTheParent_heldOnItsDisplay', () => {
      const { parent, modal } = parentedModal();

      // Dragged mostly off the right of the display: the modal stays wholly on it.
      parent.bounds = { x: 1800, y: 100, width: 1000, height: 800 };
      parent.emit('move');

      expect(modal.bounds).toMatchObject({ x: 1520, y: 350 });
    });

    it('adopt_leavesTheModalWhereItIs_whenAlreadyCentred', () => {
      const { parent, modal } = parentedModal();
      parent.bounds = { x: 300, y: 100, width: 1200, height: 800 };
      parent.emit('move');
      const moves: number = modal.calls.filter((call: string): boolean =>
        call.startsWith('setPosition'),
      ).length;

      // macOS has already carried the child along with its parent.
      parent.emit('move');

      expect(
        modal.calls.filter((call: string): boolean => call.startsWith('setPosition')),
      ).toHaveLength(moves);
    });

    it('adopt_leavesTheModalAlone_whileTheParentIsMinimized', () => {
      const { parent, modal } = parentedModal();

      // Windows parks a minimized window far off screen.
      parent.minimized = true;
      parent.bounds = { x: -32000, y: -32000, width: 160, height: 28 };
      parent.emit('move');

      expect(modal.bounds).toMatchObject({ x: 0, y: 0 });
    });

    it('adopt_stopsFollowingTheParent_onceTheModalCloses', () => {
      const { parent, modal } = parentedModal();

      modal.emit('closed');

      for (const event of PARENT_EVENTS) {
        expect(parent.listenerCount(event)).toBe(0);
      }
    });

    it('adopt_ignoresTheParent_onceTheParentIsDestroyed', () => {
      const { parent, modal } = parentedModal();
      parent.destroyed = true;

      parent.emit('move');

      expect(modal.bounds).toMatchObject({ x: 0, y: 0 });
      expect((): void => modal.emit('closed')).not.toThrow();
    });

    it('adopt_hardensTheWindow', () => {
      const modal: FakeWindow = new FakeWindow();

      manager.adoptModalWindow(real(modal), 'modal-1');

      expect(secured).toEqual([modal.webContents]);
    });
  });

  describe('pop-out windows', () => {
    it('options_useTheDefaults_withNothingPersisted', () => {
      expect(manager.auxiliaryWindowOptions('')).toMatchObject({ width: 960, height: 640 });
    });

    it('options_preferARequestedPositionOverThePersistedOne', () => {
      WindowStateStore.write('popout', {
        bounds: { x: 300, y: 300, width: 700, height: 500 },
        maximized: false,
        fullScreen: false,
      });

      expect(manager.auxiliaryWindowOptions('left=50,top=60')).toMatchObject({
        x: 50,
        y: 60,
        width: 700,
        height: 500,
      });
    });

    it('adopt_savesItsBoundsUnderItsOwnKind', () => {
      const window: FakeWindow = new FakeWindow();
      manager.adoptAuxiliaryWindow(real(window), 'popout-1');

      window.emit('close');

      expect(WindowStateStore.read('popout')).not.toBeNull();
      expect(WindowStateStore.read('main')).toBeNull();
    });

    it('closeAllSecondaryWindows_destroysThem_withoutAskingTheirPages_andLeavesTheMainWindow', () => {
      const main: FakeWindow = createMain();
      const popout: FakeWindow = new FakeWindow();
      const modal: FakeWindow = new FakeWindow();
      const gone: FakeWindow = new FakeWindow();
      manager.adoptAuxiliaryWindow(real(popout), 'popout-1');
      manager.adoptModalWindow(real(modal), 'modal-1');
      manager.adoptAuxiliaryWindow(real(gone), 'popout-2');
      gone.destroyed = true;

      manager.closeAllSecondaryWindows();

      expect(main.calls).not.toContain('close');
      expect(main.calls).not.toContain('destroy');
      // Destroyed, not closed: a Studio window asks about its tabs as it closes (#1587), and the page
      // that would answer is the one reloading.
      expect(popout.calls).toContain('destroy');
      expect(modal.calls).toContain('destroy');
      expect(gone.calls).not.toContain('destroy');
    });
  });

  describe('targetWindow', () => {
    it('target_withNoName_isTheSendersOwnWindow', () => {
      const own: FakeWindow = new FakeWindow();
      electron.ownerOf = own;

      expect(manager.targetWindow({} as WebContents, undefined)).toBe(own);
      expect(manager.targetWindow({} as WebContents, null)).toBe(own);
    });

    it('target_byName_findsAnOpenChild', () => {
      electron.ownerOf = new FakeWindow();
      const child: FakeWindow = new FakeWindow();
      manager.adoptModalWindow(real(child), CHILD_NAME);

      expect(manager.targetWindow({} as WebContents, CHILD_NAME)).toBe(child);
    });

    it('target_fromASenderThatIsNotOurs_isRefused', () => {
      manager.adoptModalWindow(real(new FakeWindow()), CHILD_NAME);

      expect(manager.targetWindow({} as WebContents, CHILD_NAME)).toBeNull();
    });

    it.each([[7], [{}], [''], ['../main'], ['studio-window-00000000-0000-0000-0000-000000000009']])(
      'target_withABadName_isRefused %#',
      (name: unknown) => {
        electron.ownerOf = new FakeWindow();

        expect(manager.targetWindow({} as WebContents, name)).toBeNull();
      },
    );

    it('target_ofAChildThatClosed_isGone', () => {
      electron.ownerOf = new FakeWindow();
      const child: FakeWindow = new FakeWindow();
      manager.adoptModalWindow(real(child), CHILD_NAME);

      child.emit('closed');

      expect(manager.targetWindow({} as WebContents, CHILD_NAME)).toBeNull();
    });

    it('target_ofANameReused_survivesTheOldWindowClosingLate', () => {
      electron.ownerOf = new FakeWindow();
      const old: FakeWindow = new FakeWindow();
      const successor: FakeWindow = new FakeWindow();
      manager.adoptModalWindow(real(old), CHILD_NAME);
      manager.adoptModalWindow(real(successor), CHILD_NAME);

      old.emit('closed');

      expect(manager.targetWindow({} as WebContents, CHILD_NAME)).toBe(successor);
    });
  });

  describe('layout minimum', () => {
    it('minimum_addsTheFrameToTheContent', () => {
      const window: FakeWindow = new FakeWindow();

      manager.setLayoutMinimumSize(real(window), 900, 700);

      expect(window.minimumSize).toEqual([900, 740]);
    });

    it('minimum_neverDropsBelowTheWindowsOwnFloor', () => {
      const window: FakeWindow = new FakeWindow();

      manager.setLayoutMinimumSize(real(window), 10, 10);

      expect(window.calls).toEqual([]);
    });

    it('minimum_handsBackTheFloor_whenALayoutNeedsLess', () => {
      const window: FakeWindow = new FakeWindow();
      manager.setLayoutMinimumSize(real(window), 1500, 900);

      manager.setLayoutMinimumSize(real(window), 10, 10);

      expect(window.minimumSize).toEqual([800, 600]);
    });

    it('minimum_neverExceedsTheDisplay', () => {
      const window: FakeWindow = new FakeWindow();

      manager.setLayoutMinimumSize(real(window), 9000, 9000);

      expect(window.minimumSize).toEqual([1920, 1080]);
    });

    it('minimum_ofADestroyedWindow_doesNothing', () => {
      const window: FakeWindow = new FakeWindow();
      window.destroyed = true;

      manager.setLayoutMinimumSize(real(window), 1500, 900);

      expect(window.calls).toEqual([]);
    });
  });

  describe('interface zoom', () => {
    it('apply_drawsEveryOpenWindowAtTheNewZoom', () => {
      const main: FakeWindow = createMain();
      const popout: FakeWindow = new FakeWindow();
      manager.adoptAuxiliaryWindow(real(popout), CHILD_NAME);

      interfaceZoom = 200;
      manager.applyInterfaceZoom();

      expect(main.webContents.zoom).toBe(2);
      expect(popout.webContents.zoom).toBe(2);
      expect(main.buttonPosition).toEqual({ x: 14, y: 34 });
    });

    it('adopt_drawsAChildWindowAtTheZoomStraightAway', () => {
      interfaceZoom = 75;
      const modal: FakeWindow = new FakeWindow();

      manager.adoptModalWindow(real(modal), CHILD_NAME);

      expect(modal.webContents.zoom).toBe(0.75);
    });

    it('apply_onWindows_resizesTheCaptionButtonsToTheStrip', () => {
      onPlatform('win32');
      const window: FakeWindow = createMain();

      interfaceZoom = 150;
      manager.applyInterfaceZoom();

      expect(window.overlay).toMatchObject({ height: 60 });
      expect(window.buttonPosition).toBeNull();
    });

    it('apply_onWindows_toleratesAWindowWithNoOverlay', () => {
      onPlatform('win32');
      const window: FakeWindow = createMain();
      window.setTitleBarOverlay = (): void => {
        throw new Error('Titlebar overlay is not enabled');
      };

      interfaceZoom = 150;

      expect(() => manager.applyInterfaceZoom()).not.toThrow();
      expect(window.webContents.zoom).toBe(1.5);
    });

    it('layoutMinimum_isScaledByTheZoom_andWorkedOutAgainWhenItChanges', () => {
      const window: FakeWindow = createMain();
      manager.setLayoutMinimumSize(real(window), 900, 700);
      expect(window.minimumSize).toEqual([900, 740]);

      interfaceZoom = 125;
      manager.applyInterfaceZoom();

      expect(window.minimumSize).toEqual([1125, 915]);
    });

    /**
     * Opens a modal the way Electron does: options built from the features, then a window created
     * with them (its frame none, as on macOS), then adopted.
     * @param features The window-open features string.
     * @returns Returns the modal's fake.
     */
    function openModal(features: string): FakeWindow {
      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        features,
        null,
      );
      const modal: FakeWindow = new FakeWindow(options as Record<string, unknown>);
      const width: number = options.width ?? 0;
      const height: number = options.height ?? 0;
      modal.bounds = { x: options.x ?? 0, y: options.y ?? 0, width, height };
      modal.size = [width, height];
      modal.contentSize = [width, height];
      modal.minimumSize = [options.minWidth ?? 0, options.minHeight ?? 0];
      modal.maximumSize = [options.maxWidth ?? 0, options.maxHeight ?? 0];
      manager.adoptModalWindow(real(modal), CHILD_NAME);
      return modal;
    }

    it('modal_isRescaledAboutItsCentre_withItsLimits', () => {
      const modal: FakeWindow = openModal(
        'width=400,height=300,left=500,top=200,minwidth=300,minheight=200,maxwidth=600,maxheight=500,resizable=1',
      );

      interfaceZoom = 150;
      manager.applyInterfaceZoom();

      expect(modal.minimumSize).toEqual([450, 300]);
      expect(modal.maximumSize).toEqual([900, 750]);
      expect(modal.bounds).toEqual({ x: 400, y: 125, width: 600, height: 450 });
      expect(modal.webContents.zoom).toBe(1.5);
    });

    it('modal_isNeverRescaledPastTheDisplay', () => {
      const modal: FakeWindow = openModal(
        'width=1500,height=900,minwidth=1400,minheight=800,resizable=1',
      );

      interfaceZoom = 200;
      manager.applyInterfaceZoom();

      expect(modal.bounds).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
      expect(modal.minimumSize).toEqual([1920, 1080]);
    });

    it('modal_heldToTheDisplayAtAHighZoom_getsItsOwnSizeBack (round trip)', () => {
      // The welcome screen on a 1440×900 display: 1024×720 at 100% would be 2048×1440 at 200%.
      electron.workArea = { x: 0, y: 0, width: 1440, height: 900 };
      const modal: FakeWindow = openModal(
        'width=1024,height=720,minwidth=960,minheight=600,maxwidth=1024,maxheight=720,resizable=1',
      );

      interfaceZoom = 200;
      manager.applyInterfaceZoom();
      expect(modal.bounds).toMatchObject({ width: 1440, height: 900 });
      expect(modal.minimumSize).toEqual([1440, 900]);

      interfaceZoom = 100;
      manager.applyInterfaceZoom();

      expect(modal.bounds).toMatchObject({ width: 1024, height: 720 });
      expect(modal.minimumSize).toEqual([960, 600]);
      expect(modal.maximumSize).toEqual([1024, 720]);
    });

    it('modal_openedAtAHighZoomAndHeldToTheDisplay_getsItsOwnSizeAtALowerOne', () => {
      electron.workArea = { x: 0, y: 0, width: 1440, height: 900 };
      interfaceZoom = 200;
      const modal: FakeWindow = openModal(
        'width=2048,height=1440,minwidth=1920,minheight=1200,maxwidth=2048,maxheight=1440,resizable=1',
      );
      expect(modal.bounds).toMatchObject({ width: 1440, height: 900 });

      interfaceZoom = 100;
      manager.applyInterfaceZoom();

      expect(modal.bounds).toMatchObject({ width: 1024, height: 720 });
      expect(modal.minimumSize).toEqual([960, 600]);
    });

    it('modal_resizedByItsOpener_isRescaledFromItsNewSize', () => {
      const modal: FakeWindow = openModal('width=400,height=300');
      // The opener fits the dialog to its content; the window reports the resize.
      modal.setBounds({ x: 0, y: 0, width: 400, height: 240 });
      modal.emit('resize');

      interfaceZoom = 200;
      manager.applyInterfaceZoom();

      expect(modal.bounds).toMatchObject({ width: 800, height: 480 });
    });

    it('modal_isLeftAsItIs_whenTheZoomItWasSizedForHasNotChanged', () => {
      const modal: FakeWindow = openModal('width=400,height=300');

      modal.webContents.emit('did-finish-load');

      expect(modal.calls).toEqual(['show']);
      expect(modal.bounds).toMatchObject({ width: 400, height: 300 });
    });

    it('modalOptions_holdAStatedMinimumToTheDisplay', () => {
      const options: Electron.BrowserWindowConstructorOptions = manager.modalWindowOptions(
        'width=2048,height=1440,minwidth=1920,minheight=1200,resizable=1',
        null,
      );

      expect(options).toMatchObject({ minWidth: 1920, minHeight: 1080, height: 1080 });
    });
  });

  describe('chrome', () => {
    it.each([
      ['darwin', { titleBarStyle: 'hiddenInset' }],
      ['win32', { titleBarStyle: 'hidden' }],
      ['linux', { frame: false }],
    ])('chrome_on %s', (platform: string, expected: object) => {
      onPlatform(platform as NodeJS.Platform);

      expect(createMain().options).toMatchObject(expected);
    });

    it('overlayColour_recoloursOpenWindows_onWindowsOnly', () => {
      const window: FakeWindow = createMain();

      manager.setOverlaySymbolColor('#123456');
      expect(window.overlay).toBeNull();

      onPlatform('win32');
      manager.setOverlaySymbolColor('#123456');
      expect(window.overlay).toMatchObject({ symbolColor: '#123456' });
    });
  });
});
