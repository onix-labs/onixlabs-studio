import type { ApiFolder, ApiRequest } from '@shared/api/api-client-types';
import { requestKindOf } from '@shared/api/api-client-types';
import { sanitizeTags } from '@shared/api/api-runs';
import { requestsWithin } from '../api-export/collection-tree';
import type { ApiRunEntry, ApiRunPlan } from './run-types';

/**
 * Defines what a plan is made from: the workspace's folders and requests.
 */
export interface ApiRunSource {
  /**
   * Gets every collection and folder.
   */
  readonly folders: readonly ApiFolder[];

  /**
   * Gets every request.
   */
  readonly requests: readonly ApiRequest[];
}

/**
 * Reads tags as typed: separated by commas.
 * @param text The text.
 * @returns Returns the tags, cleaned.
 */
export function parseTags(text: string): readonly string[] {
  return sanitizeTags(text.split(',')) ?? [];
}

/**
 * Writes tags as they are typed.
 * @param tags The tags, or undefined for none.
 * @returns Returns them separated by commas.
 */
export function tagsText(tags: readonly string[] | undefined): string {
  return (tags ?? []).join(', ');
}

/**
 * Determines whether a request is picked by a run's tags: every request when there are none, else one
 * that has at least one of them, ignoring case.
 * @param request The request.
 * @param tags The run's tags.
 * @returns Returns true when it is.
 */
export function hasAnyTag(request: ApiRequest, tags: readonly string[]): boolean {
  if (tags.length === 0) {
    return true;
  }
  // A file can say anything: its tags are cleaned again here rather than trusted.
  const own: ReadonlySet<string> = new Set<string>(
    (sanitizeTags(request.tags) ?? []).map((tag: string): string => tag.toLowerCase()),
  );
  return tags.some((tag: string): boolean => own.has(tag.toLowerCase()));
}

/**
 * Determines whether a run sends a request: it does an HTTP call, a GraphQL operation or a SOAP
 * operation (a POST of its envelope), and not an event stream or a WebSocket, which stay open, nor a
 * gRPC call, which the runner doesn't make, nor a kind from a newer Studio.
 * @param request The request.
 * @returns Returns true when it does.
 */
function isSent(request: ApiRequest): boolean {
  const kind: string = requestKindOf(request);
  return kind === 'http' || kind === 'graphql' || kind === 'soap';
}

/**
 * Works out what a run of a collection or folder sends: every request inside it, however deep, in
 * the tree's order — a folder's folders before its requests — that has one of the tags.
 * @param source The workspace's folders and requests.
 * @param folderId The collection or folder run.
 * @param tags The tags a request needs one of; empty for every request.
 * @returns Returns the plan, or null when there is no such collection or folder.
 */
export function planRun(
  source: ApiRunSource,
  folderId: string,
  tags: readonly string[],
): ApiRunPlan | null {
  const root: ApiFolder | undefined = source.folders.find(
    (folder: ApiFolder): boolean => folder.id === folderId,
  );
  if (root === undefined) {
    return null;
  }
  const within: readonly ApiRunEntry[] = requestsWithin({
    collection: root,
    folders: source.folders,
    requests: source.requests,
    environment: null,
  }).filter((entry: ApiRunEntry): boolean => hasAnyTag(entry.request, tags));
  return {
    name: root.name,
    entries: within.filter((entry: ApiRunEntry): boolean => isSent(entry.request)),
    skipped: within
      .filter((entry: ApiRunEntry): boolean => !isSent(entry.request))
      .map((entry: ApiRunEntry): string => entry.request.name),
  };
}
