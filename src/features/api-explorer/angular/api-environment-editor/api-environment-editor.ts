import { computed, inject, Service, Signal, signal, WritableSignal } from '@angular/core';
import { DockReveal } from '@shared/angular/services/dock-layout/dock-reveal';
import { ApiEnvironment } from '@shared/api/api-client-types';
import { ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * The identifier of the Environment panel in the API Explorer's dock blueprint.
 */
export const API_ENVIRONMENT_PANEL_ID: string = 'environment';

/**
 * Remembers which environment the Environment panel is editing, which is not necessarily the one
 * requests are sent with (#1664).
 *
 * Editing used to mean activating: the panel edited only the active environment, so filling in
 * Production's token meant sending at Production until you switched back. The two are separate now.
 * Until the user picks one to edit, the panel follows the active environment, which is what it did
 * before and what a user who never picks wants.
 *
 * It lives at the view's level rather than in the panel because the panel is a dock panel, destroyed
 * when a sibling is shown, and because the explorer tree asks for an environment to be edited too.
 */
@Service()
export class ApiEnvironmentEditor {
  /**
   * Holds the workspace the environments are read from.
   */
  private readonly workspace: ApiWorkspace = inject(ApiWorkspace);

  /**
   * Holds the reveal that brings the Environment panel forward.
   */
  private readonly dockReveal: DockReveal = inject(DockReveal);

  /**
   * Holds the identifier of the environment the user chose to edit, or null to follow the active one.
   */
  private readonly chosenId: WritableSignal<string | null> = signal<string | null>(null);

  /**
   * Gets the environment being edited: the one chosen while it still exists, else the active one,
   * else none.
   */
  public readonly editing: Signal<ApiEnvironment | null> = computed((): ApiEnvironment | null => {
    const chosen: string | null = this.chosenId();
    const found: ApiEnvironment | undefined =
      chosen === null
        ? undefined
        : this.workspace
            .environments()
            .find((environment: ApiEnvironment): boolean => environment.id === chosen);
    return found ?? this.workspace.activeEnvironment();
  });

  /**
   * Chooses the environment to edit, leaving the active one as it is.
   * @param id The environment's identifier.
   */
  public choose(id: string): void {
    this.chosenId.set(id);
  }

  /**
   * Chooses an environment to edit and brings the Environment panel forward to edit it in.
   * @param id The environment's identifier.
   */
  public edit(id: string): void {
    this.choose(id);
    this.dockReveal.open(API_ENVIRONMENT_PANEL_ID);
  }
}
