import {
  app,
  BrowserWindow,
  ipcMain,
  IpcMainEvent,
  Menu,
  MenuItemConstructorOptions,
} from 'electron';
import { MenuChannel } from '@shared/api/menu-channels';
import { AppMenuItem, AppMenuSection, ApplicationMenuGroup } from '@shared/api/menu-types';
import { logger } from '@shared/electron/logger';

/**
 * Renders the application menu the renderer composes.
 *
 * The menu is contextual — it follows the active tab, exactly as the ribbon does — so it is built in the
 * renderer, where the active tab, its commands and their enablement are known, and published here as
 * data. This process owns only the rendering and the click round-trip: an item carries a command id, and
 * choosing it sends that id back for the renderer to dispatch.
 *
 * On macOS the menu bar lives outside the window, so the native menu is the right surface and this class
 * is the whole story. On Windows and Linux the application's custom chrome makes a native in-window menu
 * bar look wrong, and a software-rendered bar is the intended answer (#362); until that exists the same
 * native menu is installed there, which is no worse than the default menu it replaces.
 */
export class MenuManager {
  /**
   * Holds the window commands are dispatched to.
   */
  private readonly windowGetter: () => BrowserWindow | null;

  /**
   * Initializes a new instance of the {@link MenuManager} class.
   * @param windowGetter Resolves the window menu commands are dispatched to.
   */
  public constructor(windowGetter: () => BrowserWindow | null) {
    this.windowGetter = windowGetter;
  }

  /**
   * Registers the menu IPC handlers.
   */
  public register(): void {
    logger.info('MenuManager', 'Registering menu IPC handlers');
    ipcMain.on(MenuChannel.SetMenu, (_event: IpcMainEvent, sections: unknown): void => {
      if (!Array.isArray(sections)) {
        return;
      }
      // The shape is the renderer's word for it, and a listener that throws is an uncaught exception
      // here: a menu that cannot be built leaves the current one up.
      try {
        this.install(sections as readonly AppMenuSection[]);
      } catch (error: unknown) {
        logger.warn('MenuManager', 'Ignored a menu that could not be built', error);
      }
    });
    ipcMain.on(MenuChannel.RunRole, (_event: IpcMainEvent, role: unknown): void => {
      if (typeof role === 'string') {
        this.runRole(role);
      }
    });
  }

  /**
   * Performs a native role for the in-window menu, which cannot do these for itself. Only the roles the
   * menu actually offers are honoured; anything else is ignored rather than trusted, since the renderer
   * is untrusted input.
   * @param role The role to perform.
   */
  private runRole(role: string): void {
    const window: BrowserWindow | null = this.windowGetter();
    if (window === null) {
      return;
    }
    logger.debug('MenuManager.runRole', `Performing role '${role}'`);
    switch (role) {
      // The editing roles. The native bar performs these itself, but the in-window menu cannot: it is
      // renderer chrome, so choosing Paste there arrives here as a role to perform against the window's
      // focused element.
      case 'undo':
        window.webContents.undo();
        break;
      case 'redo':
        window.webContents.redo();
        break;
      case 'cut':
        window.webContents.cut();
        break;
      case 'copy':
        window.webContents.copy();
        break;
      case 'paste':
        window.webContents.paste();
        break;
      case 'selectAll':
        window.webContents.selectAll();
        break;
      case 'togglefullscreen':
        window.setFullScreen(!window.isFullScreen());
        break;
      case 'toggleDevTools':
        window.webContents.toggleDevTools();
        break;
      case 'forceReload':
        window.webContents.reloadIgnoringCache();
        break;
      case 'minimize':
        window.minimize();
        break;
      case 'zoom':
        if (window.isMaximized()) {
          window.unmaximize();
        } else {
          window.maximize();
        }
        break;
      case 'close':
        window.close();
        break;
      default:
        logger.warn('MenuManager.runRole', `Ignoring unknown window role '${role}'`);
        break;
    }
  }

  /**
   * Builds and installs the native menu from the published model.
   * @param sections The menu bar's sections, in bar order.
   */
  private install(sections: readonly AppMenuSection[]): void {
    // Only macOS gets the native menu, where the bar lives outside the window. On Windows and Linux a
    // native menu is drawn *inside* the frame, above the title strip, which looks wrong against the
    // application's own chrome — so there is deliberately no menu bar there and the in-window menu
    // button is the whole surface. Clearing it also unregisters the accelerators the bar would own.
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null);
      return;
    }
    logger.trace('MenuManager.install', `Installing ${sections.length} menu section(s)`);
    // macOS takes the bar's first menu as the application menu, named after the app. Without one of its
    // own, the renderer's File menu would land there, and Quit (⌘Q), Hide and Services would be missing.
    const moved: Record<ApplicationMenuGroup, AppMenuItem[]> = { about: [], settings: [] };
    const published: MenuItemConstructorOptions[] = sections.map(
      (section: AppMenuSection): MenuItemConstructorOptions => ({
        label: section.label,
        submenu: MenuManager.tidySeparators(
          section.items.filter((item: AppMenuItem): boolean => {
            const group: ApplicationMenuGroup | undefined = MenuManager.groupOf(item);
            if (group === undefined) {
              return true;
            }
            moved[group].push(item);
            return false;
          }),
        ).map((item: AppMenuItem): MenuItemConstructorOptions => this.buildItem(item)),
      }),
    );
    const separator: MenuItemConstructorOptions = { type: 'separator' };
    const applicationMenu: MenuItemConstructorOptions = {
      label: app.name,
      submenu: [
        ...moved.about.map((item: AppMenuItem): MenuItemConstructorOptions => this.buildItem(item)),
        ...(moved.about.length === 0 ? [] : [separator]),
        ...moved.settings.map((item: AppMenuItem): MenuItemConstructorOptions =>
          this.buildItem(item),
        ),
        ...(moved.settings.length === 0 ? [] : [separator]),
        // The platform's own entries, handled natively. Quit goes through app.quit(), so before-quit
        // still asks to save unsaved work and to confirm, as closing the window does.
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
      ],
    };
    Menu.setApplicationMenu(Menu.buildFromTemplate([applicationMenu, ...published]));
  }

  /**
   * Reads which group of the application menu an item asks to move to. The renderer is untrusted
   * input, so only the groups the menu has are honoured; anything else stays where it was published.
   * @param item The published entry.
   * @returns Returns the group, or undefined when the item stays in its own section.
   */
  private static groupOf(item: AppMenuItem): ApplicationMenuGroup | undefined {
    const group: unknown = item.applicationMenu;
    return group === 'about' || group === 'settings' ? group : undefined;
  }

  /**
   * Collapses runs of separators and trims them from either end, so a section an entry has moved out of
   * does not show two separators together or one hanging at its foot.
   * @param items The section's remaining entries.
   * @returns Returns the entries without redundant separators.
   */
  private static tidySeparators(items: readonly AppMenuItem[]): AppMenuItem[] {
    const tidied: AppMenuItem[] = [];
    for (const item of items) {
      const isSeparator: boolean = item.kind === 'separator';
      if (isSeparator && (tidied.length === 0 || tidied[tidied.length - 1].kind === 'separator')) {
        continue;
      }
      tidied.push(item);
    }
    if (tidied.length > 0 && tidied[tidied.length - 1].kind === 'separator') {
      tidied.pop();
    }
    return tidied;
  }

  /**
   * Converts one published entry into its native counterpart.
   * @param item The published entry.
   * @returns Returns the native menu item options.
   */
  private buildItem(item: AppMenuItem): MenuItemConstructorOptions {
    if (item.kind === 'separator') {
      return { type: 'separator' };
    }
    // Undo and Redo go to the page first, as a command, and come back as the role only if nothing there
    // takes them. An editor drawn in an EditContext (a Markdown fence's Monaco) never hears the native
    // role: Chromium raises no input event for it, so the role did nothing while such an editor had the
    // keyboard. The renderer offers it to the focused element and otherwise asks for the role (#1606).
    if ((item.role === 'undo' || item.role === 'redo') && item.id !== undefined) {
      const commandId: string = item.id;
      return {
        label: item.label ?? '',
        ...(item.accelerator === undefined ? {} : { accelerator: item.accelerator }),
        click: (): void => {
          logger.debug('MenuManager', `Editing role offered to the page: ${commandId}`);
          this.windowGetter()?.webContents.send(MenuChannel.Command, commandId);
        },
      };
    }
    // A role is the platform's own behaviour (about, services, quit, minimise); handled natively rather
    // than reimplemented, so it keeps the conventions users expect of it.
    if (item.role !== undefined) {
      return {
        role: item.role as MenuItemConstructorOptions['role'],
        ...(item.label === undefined ? {} : { label: item.label }),
      };
    }
    if (item.items !== undefined) {
      return {
        label: item.label ?? '',
        submenu: item.items.map((child: AppMenuItem): MenuItemConstructorOptions =>
          this.buildItem(child),
        ),
      };
    }
    const commandId: string | undefined = item.id;
    return {
      label: item.label ?? '',
      enabled: item.enabled !== false,
      ...(item.kind === 'checkbox' ? { type: 'checkbox', checked: item.checked === true } : {}),
      ...(item.accelerator === undefined ? {} : { accelerator: item.accelerator }),
      ...(commandId === undefined
        ? {}
        : {
            click: (): void => {
              logger.debug('MenuManager', `Menu command chosen: ${commandId}`);
              this.windowGetter()?.webContents.send(MenuChannel.Command, commandId);
            },
          }),
    };
  }
}
