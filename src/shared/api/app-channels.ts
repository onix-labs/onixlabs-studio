/**
 * Names the application-lifecycle IPC channels: the close-confirmation round-trip that lets the
 * renderer save or confirm unsaved work before the window closes. This is the app capability's slice
 * of the IPC contract: the shared lifecycle client and the main-process handler name their channels
 * from here, over the generic {@link import('./bridge').Bridge} transport.
 */
export enum AppChannel {
  /**
   * The main process asks the renderer whether the window may close (main→renderer, send). The
   * renderer must eventually answer with {@link AppChannel.ConfirmClose}.
   */
  RequestClose = 'app:request-close',

  /**
   * The renderer tells the main process whether the window may close (renderer→main, send).
   */
  ConfirmClose = 'app:confirm-close',

  /**
   * The main process asks the renderer to close the main window the macOS way, keeping Studio
   * running (main→renderer, send): the renderer confirms running work and unsaved changes, closes
   * every tab and goes dormant, then answers with {@link AppChannel.ConfirmPark}.
   */
  RequestPark = 'app:request-park',

  /**
   * The renderer tells the main process whether the window may close while Studio keeps running
   * (renderer→main, send).
   */
  ConfirmPark = 'app:confirm-park',

  /**
   * The main process wakes a dormant renderer — the Dock icon was clicked, or Studio was launched
   * again — so it shows the welcome screen (main→renderer, send).
   */
  Wake = 'app:wake',

  /**
   * The main process asks the renderer to close the first window's tabs, because the user closed the
   * first window while other Studio windows are open (main→renderer, send). The window hides once its
   * tabs have gone, and Studio carries on in the others (#1587).
   */
  RequestCloseWindow = 'app:request-close-window',

  /**
   * The renderer tells the main process that the user closed the last Studio window on screen, while
   * the first window has no tabs of its own (renderer→main, send). The main process treats it as the
   * first window closing: Studio quits, or keeps running in the Dock (#1587).
   */
  CloseLastWindow = 'app:close-last-window',

  /**
   * The renderer tells the main process how many Studio windows are open besides the first
   * (renderer→main, send), which decides what closing the first window does (#1587).
   */
  StudioWindowCount = 'app:studio-window-count',

  /**
   * Synchronously reports the display startup snapshot (the GPU rendering recommendation and whether
   * hardware acceleration is enabled), read once by the preload before the first paint to build
   * `window.host`. This is the one `sendSync` channel; it is not reached over the async {@link Bridge}.
   */
  GetDisplayStartup = 'app:get-display-startup',

  /**
   * Persists the graphics-acceleration level. Its accelerated rungs apply immediately in the
   * renderer; moving on or off the `off` rung takes effect only after the next relaunch, since
   * hardware acceleration can only be toggled before the app is ready (invoke).
   */
  SetGraphicsAcceleration = 'app:set-graphics-acceleration',

  /**
   * Mirrors the startup settings (see `startup-settings.ts`) to the main process, which persists them
   * beside the other startup preferences and applies them from then on (invoke).
   */
  SetStartupSettings = 'app:set-startup-settings',

  /**
   * Relaunches the application so a startup-only preference change can take effect (send).
   */
  Relaunch = 'app:relaunch',

  /**
   * Pushes a file path the operating system asked the application to open (a Finder/Explorer
   * double-click or "Open with"), for the renderer to route to the right editor tab
   * (main→renderer, send). Only sent once the renderer has drained the pending queue via
   * {@link AppChannel.TakePendingOpenPaths}.
   */
  OpenPath = 'app:open-path',

  /**
   * Drains the file paths the operating system asked the application to open before the renderer
   * was ready to receive them (launch arguments, or an open-file event during startup), and marks
   * the renderer ready for direct {@link AppChannel.OpenPath} pushes (invoke).
   */
  TakePendingOpenPaths = 'app:take-pending-open-paths',
}
