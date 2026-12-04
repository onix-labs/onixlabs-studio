import { DestroyRef, effect, inject } from '@angular/core';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { collectPanelIds } from '@shared/angular/services/dock-layout/dock-tree';
import { ApiRequest } from '@shared/api/api-client-types';
import { ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * Makes a new connection id: the engine's key for a stream or socket, fresh for each, so one never
 * answers for another — even for the same request in another window.
 * @returns Returns the id.
 */
export function connectionId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Closes a tab's live connections — its event streams or its WebSockets — when what they belong to
 * goes: the request's tab is closed in the well, the request is deleted, or the API Explorer tab is
 * closed. A request whose tab merely moves (to another group, or another window) keeps its connection.
 *
 * Called from a service's constructor, in its injection context.
 * @param live Gets the ids of the requests with a live connection.
 * @param close Closes a request's connection.
 */
export function closeWhenGone(
  live: () => readonly string[],
  close: (requestId: string) => void,
): void {
  const dockState: DockState = inject(DockState);
  const workspace: ApiWorkspace = inject(ApiWorkspace);
  effect((): void => {
    const open: ReadonlySet<string> = new Set<string>(collectPanelIds(dockState.layout()));
    const saved: ReadonlySet<string> = new Set<string>(
      workspace.requests().map((request: ApiRequest): string => request.id),
    );
    for (const id of live()) {
      if (!saved.has(id) || (!open.has(id) && dockState.isReleased(id))) {
        close(id);
      }
    }
  });
  inject(DestroyRef).onDestroy((): void => {
    for (const id of live()) {
      close(id);
    }
  });
}
