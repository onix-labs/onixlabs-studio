// Static host facts exposed synchronously by the Electron preload as `window.host`, the counterpart
// to the generic `window.bridge` transport. These are values the renderer needs *synchronously at
// startup* — before the first paint, before any async round-trip — so they cannot travel over the
// asynchronous bridge: the host platform, and the display/GPU startup snapshot resolved by the main
// process before the window was created. Keep this module platform-neutral (types only).

import type { Severity } from './log-channels';
import type { StartupSettings } from './startup-settings';

/**
 * Identifies how much of the GPU rendering path the interface uses — one ladder replacing what were
 * three independent dials (hardware acceleration, modern UI features, workspace texture), because
 * the lower rungs only ever made sense together:
 *
 * - `off` — hardware acceleration disabled, so every pixel is rasterised on the CPU. The modern
 *   features and the workspace texture are the most expensive things to rasterise, so they go too.
 * - `limited` — hardware accelerated, but without the squircle corner masks, the heavier decorative
 *   effects or the workspace texture. For GPUs that render those poorly or corrupt them.
 * - `full` — hardware accelerated with every visual feature available.
 * - `auto` — resolves to `limited` or `full` at startup from the GPU the main process detected. It
 *   never resolves to `off`: turning acceleration off is a troubleshooting escape hatch for broken
 *   drivers, which cannot be detected before the fact.
 */
export type GraphicsAcceleration = 'auto' | 'off' | 'limited' | 'full';

/**
 * Describes the GPU-derived rendering recommendation resolved by the main process at startup. The
 * renderer uses it to resolve (and explain) the graphics-acceleration setting when that setting is
 * left on its automatic mode.
 */
export interface GpuRenderingInfo {
  /**
   * Gets a value indicating whether the active GPU is flagged as likely to render the heavier visual
   * effects poorly, so the renderer should fall back to plain rounded corners and reduced decorative
   * effects. Some GPUs (notably the Intel UHD 630) corrupt the GPU-rasterized squircle corner masks.
   */
  readonly recommendReducedEffects: boolean;

  /**
   * Gets a human-readable description of the active GPU (for example, its OpenGL renderer string),
   * shown in the settings hint. Empty when the GPU could not be identified.
   */
  readonly description: string;
}

/**
 * Describes the display state resolved before the first paint: the GPU rendering recommendation and
 * whether GPU hardware acceleration is enabled for this launch. A snapshot — the operations that
 * change these travel over the bridge, and take effect only after a relaunch.
 */
export interface DisplayStartup {
  /**
   * Gets the GPU-derived rendering recommendation resolved at startup.
   */
  readonly gpuRendering: GpuRenderingInfo;

  /**
   * Gets the persisted graphics-acceleration level, or null when none has been persisted yet — a
   * first run, or an installation last written before the setting was merged. The renderer resolves
   * null by migrating the pre-merge choices, then persists the result.
   */
  readonly graphicsAcceleration: GraphicsAcceleration | null;

  /**
   * Gets a value indicating whether GPU hardware acceleration is enabled for this launch. This is
   * what the main process actually applied, which is not always what the level implies: the
   * `STUDIO_DISABLE_GPU` diagnostic forces it off regardless. The restart prompt compares against
   * this rather than the persisted level, so it reflects the running process.
   */
  readonly hardwareAccelerationEnabled: boolean;
}

/**
 * Describes the versions the running build is made of: Studio's own, and the runtimes underneath it.
 *
 * Carried with the startup facts rather than fetched, because the first thing that needs them is the
 * About dialog and the second is a bug report — and a user who cannot say what they are running files
 * a report nobody can act on. They are fixed for the life of the process, so a synchronous snapshot is
 * the honest shape.
 */
export interface HostVersions {
  /**
   * Gets Studio's own version, as published (calendar versioning).
   */
  readonly studio: string;

  /**
   * Gets the Electron version the build runs on.
   */
  readonly electron: string;

  /**
   * Gets the Chromium version behind the renderer.
   */
  readonly chromium: string;

  /**
   * Gets the Node version the main process runs.
   */
  readonly node: string;

  /**
   * Gets the V8 version behind both the renderer and Node.
   */
  readonly v8: string;
}

/**
 * Describes the static host facts exposed on `window.host`, or undefined-able per field when the
 * renderer runs outside Electron (where the whole object is absent).
 */
export interface HostEnv {
  /**
   * Gets the operating-system platform (the Node `process.platform` value, e.g. `darwin`/`win32`).
   */
  readonly platform: string;

  /**
   * Gets the processor architecture the build runs on (the Node `process.arch` value, e.g. `arm64`).
   */
  readonly arch: string;

  /**
   * Gets the versions the running build is made of.
   */
  readonly versions: HostVersions;

  /**
   * Gets the current user's home directory (absolute), used to abbreviate paths to a leading `~`.
   */
  readonly homeDir: string;

  /**
   * Gets a value indicating whether the setup wizard is suppressed for this launch, because the
   * `STUDIO_SKIP_SETUP=1` diagnostic was set.
   *
   * The wizard blocks and offers no Skip: every step is meant to be seen. That is the right default
   * and the wrong last word, because a wizard that will not complete — a step that throws, a probe
   * that hangs — would otherwise stand between the user and their editor with nothing they can do
   * about it. This is the way past, and it is an environment variable rather than a setting because
   * a setting is behind the wizard.
   *
   * It suppresses the wizard for the launch only; it records nothing, so unsetting it asks again.
   * The end-to-end suite sets it for every test that is not about the wizard, which is what a real
   * user who has already completed setup looks like.
   */
  readonly skipSetup: boolean;

  /**
   * Gets the display/GPU startup snapshot resolved before the first paint.
   */
  readonly display: DisplayStartup;

  /**
   * Gets the log severity floor in force when the window opened, so the renderer's logging filters
   * before it builds or forwards a record from its very first one. Changed later through the log
   * level setting, which adopts the floor the main process replies with.
   */
  readonly logFloor: Severity;

  /**
   * Gets the startup settings as the main process held them when the window opened, so a setting
   * that shapes the first paint (the corner style) is in force before the renderer reads its store.
   */
  readonly startupSettings: StartupSettings;

  /**
   * Gets a value indicating whether this is a packaged build, in which development-only commands
   * (developer tools, reload) are left out of the menus.
   */
  readonly packaged: boolean;
}
