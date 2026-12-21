import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, InjectionToken } from '@angular/core';
import { DockContainer } from '@shared/angular/components/dock-layout/dock-container/dock-container';
import { ModalBackdropView } from '@shared/angular/components/modal-backdrop/modal-backdrop-view';
import { ModalBackdrop } from '@shared/angular/services/modal-backdrop/modal-backdrop';
import { windowScopedCdkProviders } from '@shared/angular/services/window-scope/window-scope';
import { DOCK_BLUEPRINT, DockBlueprint } from '@shared/angular/services/dock-layout/dock-blueprint';
import { dockWindowProviders } from '@shared/angular/services/dock-layout/dock-window-providers';
import { DockNode, mkStack } from '@shared/angular/services/dock-layout/dock-node';

/**
 * Configures a pop-out window's dock: the document the dock lives in (the auxiliary window's) and
 * the group its layout starts with — one panel, or a whole group moved out together (#1815).
 * Supplied through the element injector the host is created with, so the host's own providers can
 * build the dock services around it.
 */
export interface PopoutDockConfig {
  /**
   * Gets the auxiliary window's document, which the dock's drag and chrome must operate in.
   */
  readonly document: Document;

  /**
   * Gets the identifiers of the panels the dock starts with, tabbed together in their order.
   */
  readonly panelIds: readonly string[];

  /**
   * Gets the identifier of the panel shown in front, or null for the first.
   */
  readonly active: string | null;
}

/**
 * Injects the {@link PopoutDockConfig} of a pop-out window's dock host.
 */
export const POPOUT_DOCK_CONFIG: InjectionToken<PopoutDockConfig> =
  new InjectionToken<PopoutDockConfig>('POPOUT_DOCK_CONFIG');

/**
 * Hosts a full dock container inside a pop-out window. The dock services are provided HERE — a
 * fresh layout state seeded with the popped panel, geometry, drag, floating, auto-hide, focus, and
 * reveal all scoped to this window and its document — while everything else (the panel registry,
 * the tab context, and every panel's backing service) resolves through the parent injector to the
 * owning view's instances. A pop-out window is therefore a real dock: its panels arrange, tab,
 * float, and collapse with the same machinery as the main window's, and their content behaves as
 * if docked there.
 *
 * The window's dock is ephemeral: its blueprint carries no persistence key, so arrangements live
 * and die with the window. Its {@link PopoutPanels} instance is its own, and the pop-out coordinator
 * registers on it, so a panel or group here moves out into yet another window (#1816). Its
 * {@link ModalBackdrop} is its own too, so a modal raised from a panel here dims THIS window.
 */
@Component({
  selector: 'app-popout-dock-host',
  imports: [DockContainer, ModalBackdropView],
  template: '<app-dock-container /><app-modal-backdrop />',
  styleUrl: './popout-dock-host.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    ...dockWindowProviders(),
    // The CDK layer is window-scoped so overlays and drags triggered anywhere in this subtree
    // operate in the pop-out's document, not the opener's.
    ...windowScopedCdkProviders(),
    ModalBackdrop,
    {
      provide: DOCUMENT,
      useFactory: (): Document => inject(POPOUT_DOCK_CONFIG).document,
    },
    {
      provide: DOCK_BLUEPRINT,
      useFactory: (): DockBlueprint => {
        const config: PopoutDockConfig = inject(POPOUT_DOCK_CONFIG);
        // It looks as the dock it came from does.
        const view: DockBlueprint | null = inject(DOCK_BLUEPRINT, {
          optional: true,
          skipSelf: true,
        });
        return {
          createLayout: (): DockNode =>
            mkStack(
              'tool',
              config.panelIds,
              false,
              config.active === null ? {} : { active: config.active },
            ),
          panels: [],
          appearance: view?.appearance,
          buttons: view?.buttons,
        };
      },
    },
  ],
})
export class PopoutDockHost {}
