import { asHttpRequest } from '../api-graphql/as-http-request';
import type {
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpField,
} from '@shared/api/api-client-types';
import { effectiveAuth } from '../api-workspace/api-request-scopes';

/**
 * A collection as an export reads it: the collection, everything inside it, and the environment its
 * variables are read from.
 */
export interface CollectionTree {
  /**
   * Gets the collection.
   */
  readonly collection: ApiFolder;

  /**
   * Gets every folder of the workspace; only those inside the collection are read.
   */
  readonly folders: readonly ApiFolder[];

  /**
   * Gets every request of the workspace; only those inside the collection are read.
   */
  readonly requests: readonly ApiRequest[];

  /**
   * Gets the active environment, or null.
   */
  readonly environment: ApiEnvironment | null;
}

/**
 * Lists the folders directly inside a collection or folder, in order.
 * @param tree The collection.
 * @param parentId The collection's or folder's identifier.
 * @returns Returns the folders.
 */
export function foldersIn(tree: CollectionTree, parentId: string): readonly ApiFolder[] {
  return tree.folders.filter((folder: ApiFolder): boolean => folder.parentId === parentId);
}

/**
 * Lists the requests directly inside a collection or folder, in order.
 * @param tree The collection.
 * @param parentId The collection's or folder's identifier.
 * @returns Returns the requests.
 */
export function requestsIn(tree: CollectionTree, parentId: string): readonly ApiRequest[] {
  return tree.requests.filter((request: ApiRequest): boolean => request.parentId === parentId);
}

/**
 * Lists every request in a collection, however deep, each with the names of the folders it is in
 * below the collection. A folder that a broken file makes its own ancestor is visited once.
 * @param tree The collection.
 * @returns Returns the requests and their folders' names, in the tree's order.
 */
export function requestsWithin(
  tree: CollectionTree,
): readonly { readonly request: ApiRequest; readonly folders: readonly string[] }[] {
  const out: { request: ApiRequest; folders: readonly string[] }[] = [];
  const seen: Set<string> = new Set<string>([tree.collection.id]);
  const visit: (parentId: string, names: readonly string[]) => void = (
    parentId: string,
    names: readonly string[],
  ): void => {
    for (const folder of foldersIn(tree, parentId)) {
      if (!seen.has(folder.id)) {
        seen.add(folder.id);
        visit(folder.id, [...names, folder.name]);
      }
    }
    for (const request of requestsIn(tree, parentId)) {
      out.push({ request, folders: names });
    }
  };
  visit(tree.collection.id, []);
  return out;
}

/**
 * Finds a variable's value in the environment. A secret has none here: its value is in the keychain,
 * and an export never carries it.
 * @param tree The collection.
 * @param name The variable's name.
 * @returns Returns the value, or undefined when the environment has no such variable in use, or it
 * is a secret.
 */
export function variableValue(tree: CollectionTree, name: string): string | undefined {
  const variable: HttpField | undefined = tree.environment?.variables.find(
    (candidate: HttpField): boolean => candidate.enabled && candidate.name === name,
  );
  return variable?.secret === true ? undefined : variable?.value;
}

/**
 * Keeps the rows that have a name.
 * @param rows The rows.
 * @returns Returns them.
 */
export function named(rows: readonly HttpField[]): readonly HttpField[] {
  return rows.filter((row: HttpField): boolean => row.name.trim() !== '');
}

/**
 * Gets a collection as the plain HTTP requests another tool can take (#1673): GraphQL requests as the
 * POSTs they are sent as, event streams as the requests that open them, and WebSockets — which
 * neither Postman's collection format nor OpenAPI can describe — left out and named.
 * @param tree The collection.
 * @returns Returns the collection to write, and the names of the requests in it that were left out.
 */
export function asHttpTree(tree: CollectionTree): {
  readonly tree: CollectionTree;
  readonly left: readonly string[];
} {
  const within: ReadonlySet<string> = new Set<string>(
    requestsWithin(tree).map((entry: { readonly request: ApiRequest }): string => entry.request.id),
  );
  const left: string[] = [];
  const requests: ApiRequest[] = [];
  for (const request of tree.requests) {
    const http: ApiRequest | null = asHttpRequest(request);
    if (http !== null) {
      requests.push(http);
    } else if (within.has(request.id)) {
      left.push(request.name);
    }
  }
  return { tree: { ...tree, requests }, left };
}

/**
 * Gets the auth a request is sent with: its own, or what it inherits from the nearest folder or
 * collection above it that sets one (#1667), so an export says what Send does.
 * @param tree The collection.
 * @param request The request.
 * @returns Returns the auth; never `inherit`.
 */
export function requestAuth(tree: CollectionTree, request: ApiRequest): HttpAuth {
  const path: ApiFolder[] = [];
  const seen: Set<string> = new Set<string>();
  let id: string | null = request.parentId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const current: string = id;
    const folder: ApiFolder | undefined = tree.folders.find(
      (candidate: ApiFolder): boolean => candidate.id === current,
    );
    if (folder === undefined) {
      break;
    }
    path.unshift(folder);
    id = folder.parentId;
  }
  return effectiveAuth(request, path).auth;
}
