import type {
  ApiFolder,
  ApiRequest,
  HttpAuth,
  HttpBody,
  HttpField,
} from '@shared/api/api-client-types';
import { withSecretPlaceholders } from '@shared/api/api-secrets';
import { asHttpTree, CollectionTree, foldersIn, named, requestsIn } from './collection-tree';

/**
 * Writes a collection as a Postman collection (format 2.1), for taking it to Postman or to anything
 * else that reads that format.
 *
 * Folders, requests, rows (unticked ones as disabled), bodies, auth and redirect settings come
 * across. `{{variables}}` are the same syntax, so they are written as they are. The environment is
 * not written into the collection: its values may be secrets, and an environment is exported on its
 * own in Postman too.
 */

/**
 * The schema a Postman 2.1 collection names.
 */
export const POSTMAN_SCHEMA: string =
  'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

/**
 * A JSON value as the collection is built from.
 */
type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

/**
 * Writes rows as Postman's `{ key, value }` list, an unticked one disabled.
 * @param rows The rows.
 * @returns Returns the list.
 */
function keyValues(rows: readonly HttpField[]): Json[] {
  return named(rows).map((row: HttpField): Json => ({
    key: row.name,
    value: row.value,
    ...(row.enabled ? {} : { disabled: true }),
  }));
}

/**
 * Writes a request's address as Postman's URL object: the raw address with the ticked query rows,
 * and every row in its own list.
 * @param request The request.
 * @returns Returns the URL object.
 */
function urlOf(request: ApiRequest): Json {
  const live: readonly HttpField[] = named(request.params).filter(
    (row: HttpField): boolean => row.enabled,
  );
  const query: string = live.map((row: HttpField): string => `${row.name}=${row.value}`).join('&');
  const raw: string =
    query === '' ? request.url : `${request.url}${request.url.includes('?') ? '&' : '?'}${query}`;
  const scheme: RegExpExecArray | null = /^([a-z][a-z0-9+.-]*):\/\//i.exec(request.url);
  const rest: string = (scheme === null ? request.url : request.url.slice(scheme[0].length)).split(
    /[?#]/,
  )[0];
  const slash: number = rest.indexOf('/');
  const host: string = slash < 0 ? rest : rest.slice(0, slash);
  const path: readonly string[] =
    slash < 0
      ? []
      : rest
          .slice(slash + 1)
          .split('/')
          .filter((part: string): boolean => part !== '');
  return {
    raw,
    ...(scheme === null ? {} : { protocol: scheme[1] }),
    host: host.startsWith('{{') ? [host] : host.split('.'),
    path: [...path],
    ...(request.params.length === 0 ? {} : { query: keyValues(request.params) }),
  };
}

/**
 * Writes a body as Postman's body object.
 * @param body The body.
 * @returns Returns the body object, or undefined for none.
 */
function bodyOf(body: HttpBody): Json | undefined {
  switch (body.kind) {
    case 'none':
      return undefined;
    case 'json':
    case 'xml':
    case 'text':
      return { mode: 'raw', raw: body.text, options: { raw: { language: body.kind } } };
    case 'urlencoded':
      return { mode: 'urlencoded', urlencoded: keyValues(body.fields) };
    case 'form':
      return {
        mode: 'formdata',
        formdata: named(body.fields).map((row: HttpField): Json => ({
          key: row.name,
          value: row.value,
          type: 'text',
          ...(row.enabled ? {} : { disabled: true }),
        })),
      };
  }
}

/**
 * Writes an auth as Postman's auth object. A secret field is written as its placeholder
 * (`{{token}}`), which Postman reads as a variable to fill in: its value is in this computer's
 * keychain, not the document.
 * @param written The auth.
 * @returns Returns the auth object.
 */
function authOf(written: HttpAuth): Json {
  const auth: HttpAuth = withSecretPlaceholders(written);
  const values: (entries: readonly [string, string][]) => Json[] = (
    entries: readonly [string, string][],
  ): Json[] =>
    entries.map(([key, value]: [string, string]): Json => ({ key, value, type: 'string' }));
  switch (auth.kind) {
    // A request that inherits writes no auth at all, which is how Postman says the same; a folder
    // or collection that sets none never reaches here.
    case 'none':
    case 'inherit':
      return { type: 'noauth' };
    case 'bearer':
      return { type: 'bearer', bearer: values([['token', auth.token]]) };
    case 'basic':
      return {
        type: 'basic',
        basic: values([
          ['username', auth.username],
          ['password', auth.password],
        ]),
      };
    case 'api-key':
      return {
        type: 'apikey',
        apikey: values([
          ['key', auth.key],
          ['value', auth.value],
          ['in', auth.in],
        ]),
      };
  }
}

/**
 * Writes a request as a Postman item.
 * @param request The request.
 * @returns Returns the item.
 */
function requestItem(request: ApiRequest): Json {
  const body: Json | undefined = bodyOf(request.body);
  const behaviour: Record<string, Json> = {
    ...(request.followRedirects === undefined ? {} : { followRedirects: request.followRedirects }),
    ...(request.maxRedirects === undefined ? {} : { maxRedirects: request.maxRedirects }),
  };
  return {
    name: request.name,
    request: {
      method: request.method,
      header: keyValues(request.headers),
      ...(body === undefined ? {} : { body }),
      url: urlOf(request),
      ...(request.auth.kind === 'inherit' ? {} : { auth: authOf(request.auth) }),
      ...(request.description.trim() === '' ? {} : { description: request.description }),
    },
    ...(Object.keys(behaviour).length === 0 ? {} : { protocolProfileBehavior: behaviour }),
  };
}

/**
 * Writes the folders and requests inside a collection or folder as Postman items.
 * @param tree The collection.
 * @param parentId The collection's or folder's identifier.
 * @param seen The folders written so far, so a broken file's loop is written once.
 * @returns Returns the items: folders first, then requests, as the tree shows them.
 */
function itemsIn(tree: CollectionTree, parentId: string, seen: Set<string>): Json[] {
  const folders: Json[] = foldersIn(tree, parentId)
    .filter((folder: ApiFolder): boolean => !seen.has(folder.id))
    .map((folder: ApiFolder): Json => {
      seen.add(folder.id);
      return { name: folder.name, item: itemsIn(tree, folder.id, seen), ...scopeOf(folder) };
    });
  return [...folders, ...requestsIn(tree, parentId).map(requestItem)];
}

/**
 * Writes a collection as a Postman 2.1 collection.
 * @param tree The collection.
 * @param postmanId The identifier the collection is given.
 * @returns Returns the collection.
 */
export function toPostman(collection: CollectionTree, postmanId: string): Json {
  // A Postman 2.1 collection has no WebSocket requests: they are left out.
  const tree: CollectionTree = asHttpTree(collection).tree;
  return {
    info: { _postman_id: postmanId, name: tree.collection.name, schema: POSTMAN_SCHEMA },
    item: itemsIn(tree, tree.collection.id, new Set<string>([tree.collection.id])),
    ...scopeOf(tree.collection),
  };
}

/**
 * Writes what a collection or folder gives the requests beneath it that Postman has a place for:
 * its auth, which they inherit, and — for a collection — its variables. Postman has no folder or
 * collection headers, so those are left behind.
 * @param folder The collection or folder.
 * @returns Returns the fields to add to its Postman object.
 */
function scopeOf(folder: ApiFolder): Record<string, Json> {
  const auth: HttpAuth | undefined = folder.auth;
  const variables: readonly HttpField[] = (folder.variables ?? []).filter(
    (row: HttpField): boolean => row.name.trim() !== '',
  );
  return {
    ...(auth === undefined || auth.kind === 'inherit' ? {} : { auth: authOf(auth) }),
    ...(folder.parentId !== null || variables.length === 0
      ? {}
      : {
          variable: variables.map((row: HttpField): Json => ({
            key: row.name,
            // A secret's value isn't in the document, and isn't written here whatever it holds.
            value: row.secret === true ? '' : row.value,
            ...(row.enabled ? {} : { disabled: true }),
          })),
        }),
  };
}
