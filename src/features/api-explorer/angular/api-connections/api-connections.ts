import { DestroyRef, effect, inject } from '@angular/core';
import { DockState } from '@shared/angular/services/dock-layout/dock-state';
import { collectPanelIds } from '@shared/angular/services/dock-layout/dock-tree';
import { ApiRequest } from '@shared/api/api-client-types';
import { ApiWorkspace } from '../api-workspace/api-workspace';

/**
 * The most text one stream's or socket's log holds, in characters; the oldest entries are dropped to
 * stay under it. Each entry is cut to `MAX_SHOWN_LENGTH` by the engine already, so the log stays
 * readable however much a server sends.
 */
export const MAX_LOG_LENGTH: number = 4 * 1024 * 1024;

/**
 * Adds entries to a log, dropping the oldest beyond a count and beyond {@link MAX_LOG_LENGTH}. The log
 * is rebuilt once for a whole batch, not once per entry.
 * @param log The log, oldest first.
 * @param added The entries to add, oldest first.
 * @param lengthOf Measures an entry's text.
 * @param maxCount The most entries kept.
 * @returns Returns the log.
 */
export function keepLatest<T>(
  log: readonly T[],
  added: readonly T[],
  lengthOf: (entry: T) => number,
  maxCount: number,
): readonly T[] {
  const all: readonly T[] = [...log, ...added];
  let start: number = Math.max(0, all.length - maxCount);
  let length: number = 0;
  for (let index: number = all.length - 1; index >= start; index -= 1) {
    length += lengthOf(all[index]);
    // The newest entry is always kept, however long.
    if (length > MAX_LOG_LENGTH && index < all.length - 1) {
      start = index + 1;
      break;
    }
  }
  return start === 0 ? all : all.slice(start);
}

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
