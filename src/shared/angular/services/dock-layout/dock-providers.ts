import { Provider } from '@angular/core';
import { PanelPopout } from '@shared/angular/services/panel-popout/panel-popout';
import { DOCK_BLUEPRINT, DockBlueprint } from './dock-blueprint';
import { DockPanelAvailability } from './dock-panel-availability';
import { DockPanelRegistry } from './dock-panel-registry';
import { DockTabContext } from './dock-tab-context';
import { dockWindowProviders } from './dock-window-providers';
import { DockAutoHide } from './dock-auto-hide';
import { DockDrag } from './dock-drag';
import { DockFloating } from './dock-floating';
import { DockFocus } from './dock-focus';
import { DockGeometry } from './dock-geometry';
import { DockGroupSizes } from './dock-group-sizes';
import { DockMinimums } from './dock-minimums';
import { DockReveal } from './dock-reveal';
import { DockRoom } from './dock-room';
import { DockState } from './dock-state';
import { PopoutPanels } from './popout-panels';

/**
 * Builds everything a view needs to host a dock, for its component's `providers`:
 *
 * - what the view's dock and its pop-out windows share — its panels, which of them have something behind
 *   them, and which tab it is;
 * - the services of the view's own dock (see {@link dockWindowProviders}); and
 * - the coordinator that pops a panel out into a window, which the dock's chrome offers once the view
 *   injects it.
 *
 * Each call builds providers for one dock, so every tab hosting one has its own.
 * @param blueprint The blueprint specialising the dock, or a factory building it, which may inject.
 * @returns Returns the providers.
 */
export function dockProviders(blueprint: DockBlueprint | (() => DockBlueprint)): Provider[] {
  return [
    DockTabContext,
    DockPanelRegistry,
    DockPanelAvailability,
    ...dockWindowProviders(),
    PanelPopout,
    typeof blueprint === 'function'
      ? { provide: DOCK_BLUEPRINT, useFactory: blueprint }
      : { provide: DOCK_BLUEPRINT, useValue: blueprint },
  ];
}

/**
 * Builds the part of a view's dock that a tab keeps when it moves to another window (#1587), for the
 * tab's scope: its panels, its layout, what floats and what is hidden, and what measures and reveals
 * within it. None of it is tied to the page the dock is drawn in; what is, the view provides with
 * {@link dockViewProviders}.
 * @param blueprint The blueprint specialising the dock, or a factory building it, which may inject.
 * @returns Returns the providers.
 */
export function dockScopeProviders(blueprint: DockBlueprint | (() => DockBlueprint)): Provider[] {
  return [
    DockTabContext,
    DockPanelRegistry,
    DockPanelAvailability,
    DockState,
    DockGeometry,
    DockMinimums,
    DockGroupSizes,
    DockFocus,
    DockFloating,
    DockAutoHide,
    DockReveal,
    DockRoom,
    PopoutPanels,
    typeof blueprint === 'function'
      ? { provide: DOCK_BLUEPRINT, useFactory: blueprint }
      : { provide: DOCK_BLUEPRINT, useValue: blueprint },
  ];
}

/**
 * Builds the part of a view's dock that is tied to the page it is drawn in, for the view's own
 * `providers` beside a dock kept in its tab's scope (see {@link dockScopeProviders}): dragging listens
 * on the page, and pop-out windows open from it.
 * @returns Returns the providers.
 */
export function dockViewProviders(): Provider[] {
  return [DockDrag, PanelPopout];
}
