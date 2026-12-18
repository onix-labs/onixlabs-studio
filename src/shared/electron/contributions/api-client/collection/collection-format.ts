import {
  API_DOCUMENT_KIND,
  API_DOCUMENT_VERSION,
  ApiDocument,
  ApiEnvironment,
  ApiFolder,
  ApiRequest,
  HTTP_METHODS,
  HttpAuth,
  HttpBody,
  HttpField,
  HttpMethod,
} from '@shared/api/api-client-types';
import { OPENCOLLECTION_ROOT_FILE } from '@shared/api/api-collections';
import {
  asArray,
  asObject,
  asText,
  keysOf,
  prop,
  textOf,
  Untrusted,
  UntrustedObject,
  valueText,
} from '../import/untrusted';
import { writeYaml, YamlValue } from './yaml-writer';

/**
 * Saves an API document as an OpenCollection collection (https://spec.opencollection.com) in a
 * folder of its own, one file per request, and reads it back (#1675).
 *
 * The layout is the one OpenCollection's own tools use:
 *
 * ```text
 * Orders/                      the document's folder
 *   opencollection.yml         the collection: its name, the environments, and Studio's own details
 *   Shop/                      a collection of Studio's is a folder at the top
 *     folder.yml               its name, its order, and the headers, auth and variables it passes down
 *     Get Basket.yml           one request
 *     Admin/folder.yml         a folder within it, and so on
 * ```
 *
 * Every file is OpenCollection where OpenCollection says the same thing Studio does: a request's
 * name, method, address, query, headers, body, auth, variables, timeout, redirects and docs; a
 * folder's headers, auth and variables; the environments. What OpenCollection has no word for — the
 * ids, a gRPC call, a script in Studio's own API, an OAuth 2.0 auth, a collection's certificates —
 * is kept under `extensions.studio` in the same file. The writer works out what that is by reading
 * back what it wrote in OpenCollection's words and keeping, under `studio`, each field that didn't
 * come back as it was, so nothing is lost and nothing is written twice.
 *
 * It is written for diffs: the same document always makes the same files, byte for byte; a request
 * is in a file of its own, named after it, so an edit to one request changes that one file; and the
 * ids are kept, so a secret in the keychain stays with the variable it belongs to.
 *
 * A secret's value is never written: the document is passed in with them already emptied, and the
 * file says only that a variable is a secret.
 */

/**
 * An object the writer writes.
 */
type YamlObject = Readonly<Record<string, YamlValue | undefined>>;

/**
 * A field of an object, as the difference between two is worked out over.
 */
type Fields = Readonly<Record<string, unknown>>;

/**
 * One file of a saved collection.
 */
export interface CollectionFile {
  /**
   * Gets the file's path within the collection's folder, its parts separated by `/`.
   */
  readonly path: string;

  /**
   * Gets the file's text.
   */
  readonly content: string;
}

/**
 * The OpenCollection version the files are written as.
 */
const OPENCOLLECTION_VERSION: string = '1.0.0';

/**
 * The file a folder's details are kept in, inside the folder.
 */
export const FOLDER_FILE: string = 'folder.yml';

/**
 * The extension every file of a collection has.
 */
export const COLLECTION_FILE_EXTENSION: string = '.yml';

/**
 * The longest a file or folder name made from a request's or folder's name is, in characters.
 */
const MAX_NAME_LENGTH: number = 60;

/**
 * Names that Windows keeps for devices, which a file can't be called whatever its extension — the
 * superscript-digit ports included — once spaces before the extension are dropped, as Windows
 * drops them.
 */
const DEVICE_NAMES: RegExp =
  /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;

/**
 * A body with nothing in it.
 */
const NO_BODY: HttpBody = { kind: 'none', text: '', fields: [] };

/**
 * Hashes a text to a short id, so a file without one of Studio's ids still gets the same id every
 * time it is read: FNV-1a, which is plenty for telling apart the files of one folder.
 * @param text The text.
 * @returns Returns the hash, in base 36.
 */
function hashOf(text: string): string {
  let hash: number = 0x811c9dc5;
  for (let index: number = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Sorts an object's keys, and those of every object in it, so what is kept under `studio` is
 * written the same way whatever order the fields were set in.
 * @param value The value.
 * @returns Returns the copy.
 */
function sorted(value: unknown): YamlValue {
  if (Array.isArray(value)) {
    return value.map(sorted);
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, YamlValue> = {};
    for (const key of Object.keys(value).sort()) {
      const entry: unknown = (value as Fields)[key];
      if (entry !== undefined) {
        out[key] = sorted(entry);
      }
    }
    return out;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  return null;
}

/**
 * Writes a value as text that is the same for the same value, whatever order its keys are in.
 * @param value The value.
 * @returns Returns the text.
 */
function canonical(value: unknown): string {
  return JSON.stringify(sorted(value));
}

/**
 * Drops from rows what isn't compared: the id, which the reader makes up where the file has none,
 * and a secret mark that is off, which is the same as none.
 * @param rows The rows, or undefined.
 * @returns Returns the rows as compared.
 */
function comparedRows(rows: unknown): unknown {
  if (!Array.isArray(rows)) {
    return rows;
  }
  return rows.map((row: unknown): unknown => {
    if (typeof row !== 'object' || row === null) {
      return row;
    }
    const rest: Record<string, unknown> = { ...(row as Fields) };
    delete rest['id'];
    if (rest['secret'] !== true) {
      delete rest['secret'];
    }
    return rest;
  });
}

/**
 * Determines whether a field came back from the file as it was.
 * @param key The field's name.
 * @param original The value written.
 * @param rebuilt The value read back.
 * @returns Returns true when they are the same.
 */
function sameField(key: string, original: unknown, rebuilt: unknown): boolean {
  if (key === 'headers' || key === 'params' || key === 'variables') {
    return canonical(comparedRows(original)) === canonical(comparedRows(rebuilt));
  }
  if (key === 'body' && typeof original === 'object' && original !== null) {
    const body: Fields = original as Fields;
    const back: Fields = (rebuilt ?? {}) as Fields;
    return (
      canonical({ ...body, fields: comparedRows(body['fields']) }) ===
      canonical({ ...back, fields: comparedRows(back['fields']) })
    );
  }
  if (key === 'auth') {
    return canonical(withoutSecretMarks(original)) === canonical(rebuilt);
  }
  return canonical(original) === canonical(rebuilt);
}

/**
 * Drops an auth's list of the fields that are secrets, which OpenCollection has no word for and
 * which is kept on its own as `authSecrets`.
 * @param auth The auth.
 * @returns Returns the auth without it.
 */
function withoutSecretMarks(auth: unknown): unknown {
  if (typeof auth !== 'object' || auth === null) {
    return auth;
  }
  const rest: Record<string, unknown> = { ...(auth as Fields) };
  delete rest['secrets'];
  return rest;
}

/**
 * Works out what is kept under `studio`: every field the OpenCollection part didn't bring back as
 * it was, and the fields it brought back that weren't there, to be taken away again.
 * @param written The object written.
 * @param readBack The object read back from the OpenCollection part alone.
 * @returns Returns the fields to keep, or undefined when there are none.
 */
function studioPart(written: object, readBack: object): Record<string, unknown> | undefined {
  const original: Fields = written as Fields;
  const rebuilt: Fields = readBack as Fields;
  const kept: Record<string, unknown> = {};
  const unset: string[] = [];
  const keys: ReadonlySet<string> = new Set<string>([
    ...Object.keys(original),
    ...Object.keys(rebuilt),
  ]);
  for (const key of keys) {
    const value: unknown = original[key];
    if (value === undefined && rebuilt[key] === undefined) {
      continue;
    }
    if (sameField(key, value, rebuilt[key])) {
      continue;
    }
    if (value === undefined) {
      unset.push(key);
    } else {
      kept[key] = value;
    }
  }
  if (unset.length > 0) {
    kept['unset'] = unset.sort();
  }
  const variables: unknown = original['variables'];
  if (Array.isArray(variables) && kept['variables'] === undefined) {
    // A secret variable's value is in the keychain under its row's id, so the ids are kept.
    const ids: readonly unknown[] = variables.map((row: unknown): unknown =>
      typeof row === 'object' && row !== null ? (row as Fields)['id'] : undefined,
    );
    const back: readonly unknown[] = asArray(rebuilt['variables'] as Untrusted).map(
      (row: Untrusted): unknown => prop(row, 'id'),
    );
    if (canonical(ids) !== canonical(back)) {
      kept['variableIds'] = ids;
    }
  }
  const auth: unknown = original['auth'];
  if (kept['auth'] === undefined && typeof auth === 'object' && auth !== null) {
    // Which of the auth's fields are secrets: their values are in the keychain, never here.
    const secrets: unknown = (auth as Fields)['secrets'];
    if (secrets !== undefined) {
      kept['authSecrets'] = secrets;
    }
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/**
 * The shape each field Studio keeps must have to be taken from `studio`: a file can come from
 * anyone, so a field of the wrong type is ignored, and what the OpenCollection part says stands.
 */
const FIELD_TYPES: Readonly<Record<string, 'string' | 'number' | 'boolean' | 'object' | 'rows'>> = {
  id: 'string',
  name: 'string',
  url: 'string',
  method: 'string',
  kind: 'string',
  description: 'string',
  baseId: 'string',
  params: 'rows',
  headers: 'rows',
  variables: 'rows',
  body: 'object',
  auth: 'object',
  graphql: 'object',
  grpc: 'object',
  soap: 'object',
  tls: 'object',
  proxy: 'object',
  timeoutSeconds: 'number',
  maxRedirects: 'number',
  followRedirects: 'boolean',
  verifyTls: 'boolean',
  allowHttp2: 'boolean',
};

/**
 * The fields every request, folder or environment has, which `unset` can never take away.
 */
const KEPT_FIELDS: ReadonlySet<string> = new Set<string>([
  'id',
  'parentId',
  'name',
  'method',
  'url',
  'params',
  'headers',
  'body',
  'auth',
  'description',
  'variables',
]);

/**
 * Determines whether a value kept under `studio` has the shape its field needs. A field this build
 * doesn't name is kept as it is, for the document's own migration to read, as a newer build's would
 * be.
 * @param key The field.
 * @param value The value.
 * @returns Returns true when it may be taken.
 */
function fitsField(key: string, value: Untrusted | undefined): boolean {
  switch (FIELD_TYPES[key]) {
    case undefined:
      return true;
    case 'object':
      return asObject(value ?? null) !== undefined;
    case 'rows':
      return (
        Array.isArray(value) &&
        asArray(value).every(
          (row: Untrusted): boolean =>
            typeof prop(row, 'id') === 'string' &&
            typeof prop(row, 'name') === 'string' &&
            typeof prop(row, 'value') === 'string' &&
            typeof prop(row, 'enabled') === 'boolean',
        )
      );
    default:
      return typeof value === FIELD_TYPES[key];
  }
}

/**
 * Puts what was kept under `studio` back over what was read from the OpenCollection part.
 * @param base What was read.
 * @param studio The `studio` object, or undefined.
 * @returns Returns the object.
 */
function withStudioPart<T>(base: T, studio: Untrusted | undefined): T {
  const kept: UntrustedObject | undefined = asObject(studio ?? null);
  if (kept === undefined) {
    return base;
  }
  const out: Record<string, unknown> = { ...(base as Fields) };
  for (const key of keysOf(kept)) {
    const value: Untrusted | undefined = prop(kept, key);
    if (
      key !== 'unset' &&
      key !== 'variableIds' &&
      key !== 'authSecrets' &&
      key !== 'parentId' &&
      fitsField(key, value)
    ) {
      out[key] = value;
    }
  }
  const secrets: Untrusted | undefined = prop(kept, 'authSecrets');
  const auth: unknown = out['auth'];
  if (Array.isArray(secrets) && typeof auth === 'object' && auth !== null) {
    out['auth'] = { ...(auth as Fields), secrets };
  }
  for (const key of asArray(prop(kept, 'unset'))) {
    if (typeof key === 'string' && !KEPT_FIELDS.has(key)) {
      delete out[key];
    }
  }
  const ids: readonly Untrusted[] = asArray(prop(kept, 'variableIds'));
  const variables: unknown = out['variables'];
  if (
    Array.isArray(variables) &&
    ids.length === variables.length &&
    ids.every((id: Untrusted): boolean => typeof id === 'string')
  ) {
    out['variables'] = variables.map((row: unknown, index: number): unknown => ({
      ...(row as Fields),
      id: ids[index],
    }));
  }
  return out as T;
}

/**
 * Wraps what is kept under `studio` as the file's `extensions`.
 * @param studio The fields, or undefined.
 * @returns Returns the `extensions` value, or undefined when there is nothing to keep.
 */
function extensionsOf(studio: Record<string, unknown> | undefined): YamlValue | undefined {
  return studio === undefined ? undefined : { studio: sorted(studio) };
}

// ---------------------------------------------------------------------------------------------
// Rows, bodies and auth in OpenCollection's words.
// ---------------------------------------------------------------------------------------------

/**
 * Writes headers, or form fields, as OpenCollection's name/value rows.
 * @param rows The rows.
 * @returns Returns the list.
 */
function writeRows(rows: readonly HttpField[]): YamlValue {
  return rows.map((row: HttpField): YamlObject => ({
    name: row.name,
    value: row.value,
    ...(row.enabled ? {} : { disabled: true }),
  }));
}

/**
 * Writes variables: a secret one by its name alone, as OpenCollection's secret variable is.
 * @param rows The variables.
 * @returns Returns the list.
 */
function writeVariables(rows: readonly HttpField[]): YamlValue {
  return rows.map((row: HttpField): YamlObject =>
    row.secret === true
      ? { name: row.name, secret: true, ...(row.enabled ? {} : { disabled: true }) }
      : {
          name: row.name,
          value: row.value,
          ...(row.enabled ? {} : { disabled: true }),
        },
  );
}

/**
 * Reads name/value rows.
 * @param rows The list.
 * @param idOf Makes the id of the row at an index.
 * @returns Returns the rows.
 */
function readRows(rows: Untrusted | undefined, idOf: (index: number) => string): HttpField[] {
  return asArray(rows).map((row: Untrusted, index: number): HttpField => ({
    id: idOf(index),
    name: textOf(row, 'name') ?? '',
    value: valueText(prop(row, 'value')),
    enabled: prop(row, 'disabled') !== true,
    ...(prop(row, 'secret') === true ? { secret: true } : {}),
  }));
}

/**
 * Writes a body, or nothing when OpenCollection has no word for it.
 * @param body The body.
 * @returns Returns the body, or undefined.
 */
function writeBody(body: HttpBody): YamlValue | undefined {
  switch (body.kind) {
    case 'json':
    case 'text':
    case 'xml':
      return { type: body.kind, data: body.text };
    case 'urlencoded':
      return { type: 'form-urlencoded', data: writeRows(body.fields) };
    case 'form':
      return {
        type: 'multipart-form',
        data: body.fields.map((row: HttpField): YamlObject => ({
          name: row.name,
          type: 'text',
          value: row.value,
          ...(row.enabled ? {} : { disabled: true }),
        })),
      };
    default:
      return undefined;
  }
}

/**
 * Reads a body.
 * @param body The `body` value.
 * @param owner The id of the request it belongs to, which its fields' ids are made from.
 * @returns Returns the body.
 */
function readBody(body: Untrusted | undefined, owner: string): HttpBody {
  const type: string | undefined = textOf(body, 'type');
  const data: Untrusted | undefined = prop(body, 'data');
  switch (type) {
    case 'json':
    case 'text':
    case 'xml':
      return { kind: type, text: valueText(data), fields: [] };
    case 'form-urlencoded':
    case 'multipart-form':
      return {
        kind: type === 'form-urlencoded' ? 'urlencoded' : 'form',
        text: '',
        fields: readRows(data, (index: number): string => `${owner}-f${index}`),
      };
    default:
      return NO_BODY;
  }
}

/**
 * Writes an auth, or nothing when OpenCollection has no word for it.
 * @param auth The auth.
 * @returns Returns the auth, or undefined.
 */
function writeAuth(auth: HttpAuth): YamlValue | undefined {
  switch (auth.kind) {
    case 'inherit':
      return 'inherit';
    case 'none':
      return { type: 'none' };
    case 'bearer':
      return { type: 'bearer', token: auth.token };
    case 'basic':
      return { type: 'basic', username: auth.username, password: auth.password };
    case 'api-key':
      return { type: 'apikey', key: auth.key, value: auth.value, placement: auth.in };
    default:
      return undefined;
  }
}

/**
 * Reads an auth.
 * @param auth The `auth` value.
 * @returns Returns the auth, or undefined when there is none or it isn't one of these.
 */
function readAuth(auth: Untrusted | undefined): HttpAuth | undefined {
  if (asText(auth) === 'inherit') {
    return { kind: 'inherit' };
  }
  const text: (key: string) => string = (key: string): string => textOf(auth, key) ?? '';
  switch (textOf(auth, 'type')) {
    case 'none':
      return { kind: 'none' };
    case 'bearer':
      return { kind: 'bearer', token: text('token') };
    case 'basic':
      return { kind: 'basic', username: text('username'), password: text('password') };
    case 'apikey':
      return {
        kind: 'api-key',
        key: text('key'),
        value: text('value'),
        in: text('placement') === 'query' ? 'query' : 'header',
      };
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Requests.
// ---------------------------------------------------------------------------------------------

/**
 * Names the OpenCollection item type a request is written as.
 * @param request The request.
 * @returns Returns the type, which is also the key its details are under.
 */
function itemTypeOf(request: ApiRequest): string {
  switch (request.kind) {
    case 'graphql':
    case 'websocket':
    case 'grpc':
      return request.kind;
    default:
      return 'http';
  }
}

/**
 * Writes a request in OpenCollection's words, without what is kept under `studio`.
 * @param request The request.
 * @param seq Its place among the items beside it, from 1.
 * @returns Returns the file's object.
 */
function standardRequest(request: ApiRequest, seq: number): Record<string, YamlValue | undefined> {
  const type: string = itemTypeOf(request);
  const isHttp: boolean = type === 'http' || type === 'graphql';
  const details: Record<string, YamlValue | undefined> = {
    ...(isHttp ? { method: request.method } : {}),
    url: request.url,
    ...(isHttp && request.params.length > 0
      ? {
          params: request.params.map((row: HttpField): YamlObject => ({
            name: row.name,
            value: row.value,
            type: 'query',
            ...(row.enabled ? {} : { disabled: true }),
          })),
        }
      : {}),
    ...(request.headers.length > 0 ? { headers: writeRows(request.headers) } : {}),
    body:
      type === 'graphql'
        ? {
            query: request.graphql?.query ?? '',
            variables: request.graphql?.variables ?? '',
          }
        : type === 'http'
          ? writeBody(request.body)
          : undefined,
    auth: isHttp ? writeAuth(request.auth) : undefined,
  };
  const settings: Record<string, YamlValue | undefined> = {
    timeout: request.timeoutSeconds === undefined ? undefined : request.timeoutSeconds * 1000,
    followRedirects: request.followRedirects,
    maxRedirects: request.maxRedirects,
  };
  return {
    info: { name: request.name, type, seq },
    [type]: details,
    runtime:
      request.variables === undefined
        ? undefined
        : { variables: writeVariables(request.variables) },
    settings: Object.values(settings).some((value: unknown): boolean => value !== undefined)
      ? settings
      : undefined,
    docs: request.description === '' ? undefined : request.description,
  };
}

/**
 * Reads a request from its file's OpenCollection part.
 * @param file The file.
 * @param id The id it is given when the file keeps none.
 * @param parentId The collection or folder it is in.
 * @returns Returns the request.
 */
function readStandardRequest(file: Untrusted, id: string, parentId: string): ApiRequest {
  const info: Untrusted | undefined = prop(file, 'info');
  const type: string = textOf(info, 'type') ?? 'http';
  const details: Untrusted | undefined = prop(file, type);
  const written: string = (textOf(details, 'method') ?? 'GET').toUpperCase();
  const method: HttpMethod =
    HTTP_METHODS.find((known: HttpMethod): boolean => known === written) ?? 'GET';
  const settings: Untrusted | undefined = prop(file, 'settings');
  const timeout: Untrusted | undefined = prop(settings, 'timeout');
  const follow: Untrusted | undefined = prop(settings, 'followRedirects');
  const limit: Untrusted | undefined = prop(settings, 'maxRedirects');
  const variables: Untrusted | undefined = prop(prop(file, 'runtime'), 'variables');
  const docs: Untrusted | undefined = prop(file, 'docs');
  const body: Untrusted | undefined = prop(details, 'body');
  const query: readonly Untrusted[] = asArray(prop(details, 'params')).filter(
    (row: Untrusted): boolean => (textOf(row, 'type') ?? 'query') === 'query',
  );
  return {
    ...(type === 'graphql' || type === 'websocket' || type === 'grpc' ? { kind: type } : {}),
    ...(type === 'graphql'
      ? {
          graphql: {
            query: textOf(body, 'query') ?? '',
            variables: textOf(body, 'variables') ?? '',
            operationName: '',
          },
        }
      : {}),
    id,
    parentId,
    name: textOf(info, 'name') ?? 'Untitled',
    method,
    url: textOf(details, 'url') ?? '',
    params: readRows(query, (index: number): string => `${id}-q${index}`),
    headers: readRows(prop(details, 'headers'), (index: number): string => `${id}-h${index}`),
    body: type === 'http' ? readBody(body, id) : NO_BODY,
    auth: readAuth(prop(details, 'auth')) ?? { kind: 'inherit' },
    ...(variables === undefined
      ? {}
      : { variables: readRows(variables, (index: number): string => `${id}-v${index}`) }),
    description: asText(docs) ?? textOf(docs, 'content') ?? '',
    ...(typeof timeout === 'number' ? { timeoutSeconds: timeout / 1000 } : {}),
    ...(typeof follow === 'boolean' ? { followRedirects: follow } : {}),
    ...(typeof limit === 'number' ? { maxRedirects: limit } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Folders and collections.
// ---------------------------------------------------------------------------------------------

/**
 * Writes a collection or folder in OpenCollection's words, without what is kept under `studio`.
 * @param folder The folder.
 * @param seq Its place among the items beside it, from 1.
 * @returns Returns the file's object.
 */
function standardFolder(folder: ApiFolder, seq: number): Record<string, YamlValue | undefined> {
  const defaults: Record<string, YamlValue | undefined> = {
    headers: folder.headers === undefined ? undefined : writeRows(folder.headers),
    auth: folder.auth === undefined ? undefined : writeAuth(folder.auth),
    variables: folder.variables === undefined ? undefined : writeVariables(folder.variables),
  };
  return {
    info: { name: folder.name, type: 'folder', seq },
    request: Object.values(defaults).some((value: unknown): boolean => value !== undefined)
      ? defaults
      : undefined,
  };
}

/**
 * Reads a collection or folder from its file's OpenCollection part.
 * @param file The file, or undefined for a folder without one.
 * @param id The id it is given when the file keeps none.
 * @param parentId The collection or folder it is in, or null for a collection.
 * @param fallbackName Its name when the file gives none: its folder's.
 * @returns Returns the folder.
 */
function readStandardFolder(
  file: Untrusted | undefined,
  id: string,
  parentId: string | null,
  fallbackName: string,
): ApiFolder {
  const request: Untrusted | undefined = prop(file, 'request');
  const headers: Untrusted | undefined = prop(request, 'headers');
  const auth: HttpAuth | undefined = readAuth(prop(request, 'auth'));
  const variables: Untrusted | undefined = prop(request, 'variables');
  return {
    id,
    parentId,
    name: textOf(prop(file, 'info'), 'name') ?? fallbackName,
    ...(headers === undefined
      ? {}
      : { headers: readRows(headers, (index: number): string => `${id}-h${index}`) }),
    ...(auth === undefined ? {} : { auth }),
    ...(variables === undefined
      ? {}
      : { variables: readRows(variables, (index: number): string => `${id}-v${index}`) }),
  };
}

// ---------------------------------------------------------------------------------------------
// Environments.
// ---------------------------------------------------------------------------------------------

/**
 * Writes an environment in OpenCollection's words.
 * @param environment The environment.
 * @param all Every environment, which its base is named from.
 * @returns Returns the environment's object.
 */
function standardEnvironment(
  environment: ApiEnvironment,
  all: readonly ApiEnvironment[],
): YamlObject {
  const base: ApiEnvironment | undefined = all.find(
    (other: ApiEnvironment): boolean => other.id === environment.baseId,
  );
  return {
    name: environment.name,
    variables: writeVariables(environment.variables),
    ...(base === undefined ? {} : { extends: base.name }),
  };
}

/**
 * Reads the environments from the OpenCollection part, each with an id made from its place and
 * without its base, which is named rather than identified and so is found once every id is known.
 * @param list The `config.environments` list.
 * @returns Returns the environments.
 */
function readStandardEnvironments(list: Untrusted | undefined): ApiEnvironment[] {
  return asArray(list).map((environment: Untrusted, index: number): ApiEnvironment => {
    const id: string = `env-${index}`;
    return {
      id,
      name: textOf(environment, 'name') ?? 'Environment',
      variables: readRows(prop(environment, 'variables'), (row: number): string => `${id}-v${row}`),
    };
  });
}

/**
 * Gives each environment the base its `extends` names: the first environment of that name.
 * @param environments The environments, with their final ids.
 * @param list The `config.environments` list they were read from.
 * @param settled Whether an environment's base is already settled by what is kept under `studio`.
 * @returns Returns the environments.
 */
function withBases(
  environments: readonly ApiEnvironment[],
  list: Untrusted | undefined,
  settled: (index: number) => boolean,
): ApiEnvironment[] {
  return environments.map((environment: ApiEnvironment, index: number): ApiEnvironment => {
    const parent: string | undefined = textOf(asArray(list)[index], 'extends');
    if (parent === undefined || settled(index)) {
      return environment;
    }
    const base: ApiEnvironment | undefined = environments.find(
      (other: ApiEnvironment): boolean => other.name === parent,
    );
    return base === undefined || base.id === environment.id
      ? environment
      : { ...environment, baseId: base.id };
  });
}

/**
 * Determines whether what is kept under `studio` for an environment settles its base itself.
 * @param kept The environment's `studio` object.
 * @returns Returns true when it does.
 */
function settlesBase(kept: Untrusted | undefined): boolean {
  return (
    prop(kept, 'baseId') !== undefined ||
    asArray(prop(kept, 'unset')).some((key: Untrusted): boolean => key === 'baseId')
  );
}

// ---------------------------------------------------------------------------------------------
// File names.
// ---------------------------------------------------------------------------------------------

/**
 * Trims spaces and dots from both ends of a name, which Windows drops or refuses. A loop rather than
 * a pattern, so a long run of them costs its length once.
 * @param text The name.
 * @returns Returns the trimmed name.
 */
function trimEnds(text: string): string {
  let start: number = 0;
  let end: number = text.length;
  while (start < end && (text[start] === ' ' || text[start] === '.')) {
    start += 1;
  }
  while (end > start && (text[end - 1] === ' ' || text[end - 1] === '.')) {
    end -= 1;
  }
  return text.slice(start, end);
}

/**
 * Makes a file or folder name from a request's or folder's name: letters and digits of any script,
 * spaces, and `. _ -` kept; anything else a dash; at most {@link MAX_NAME_LENGTH} characters.
 * @param name The name.
 * @returns Returns the file name, without an extension.
 */
export function fileNameOf(name: string): string {
  const replaced: string = name.normalize('NFC').replace(/[^\p{L}\p{N} ._-]/gu, '-');
  const cut: string = trimEnds(Array.from(trimEnds(replaced)).slice(0, MAX_NAME_LENGTH).join(''));
  const safe: string = cut === '' ? 'Untitled' : cut;
  return DEVICE_NAMES.test(safe.split('.')[0].trimEnd()) ? `${safe}-` : safe;
}

/**
 * Folds a name the way the file systems Studio runs on compare names: compatibility forms and case
 * alike (`ß` and `SS`, the Kelvin sign and `K`), so two names one of them would take for the same
 * file are told apart before either is written.
 * @param name The name.
 * @returns Returns it folded.
 */
function folded(name: string): string {
  return name.normalize('NFKC').toUpperCase().toLowerCase().normalize('NFKC');
}

/**
 * Hands out the names of the entries of one folder, each unique however the file system compares
 * names: a name already taken gets ` (2)`, ` (3)` and so on.
 */
class FolderNames {
  /**
   * Holds the names taken, each as {@link folded}.
   */
  private readonly taken: Set<string> = new Set<string>([OPENCOLLECTION_ROOT_FILE, FOLDER_FILE]);

  /**
   * Takes a name.
   * @param base The name wanted, without its extension.
   * @param extension The extension, or empty for a folder.
   * @returns Returns the name taken, with its extension.
   */
  public take(base: string, extension: string): string {
    for (let count: number = 1; ; count += 1) {
      const name: string = `${count === 1 ? base : `${base} (${count})`}${extension}`;
      if (!this.taken.has(folded(name))) {
        this.taken.add(folded(name));
        return name;
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The whole document.
// ---------------------------------------------------------------------------------------------

/**
 * Writes a document as the files of a collection folder.
 * @param document The document, its secrets' values already emptied.
 * @param name The collection's name: the folder's.
 * @returns Returns the files, sorted by path.
 */
export function collectionFiles(document: ApiDocument, name: string): readonly CollectionFile[] {
  const files: CollectionFile[] = [];
  const writeFolder: (parentId: string | null, directory: string) => void = (
    parentId: string | null,
    directory: string,
  ): void => {
    const names: FolderNames = new FolderNames();
    const folders: readonly ApiFolder[] = document.folders.filter(
      (folder: ApiFolder): boolean => folder.parentId === parentId,
    );
    const requests: readonly ApiRequest[] =
      parentId === null
        ? []
        : document.requests.filter((request: ApiRequest): boolean => request.parentId === parentId);
    folders.forEach((folder: ApiFolder, index: number): void => {
      const path: string = `${directory}${names.take(fileNameOf(folder.name), '')}/`;
      const standard: Record<string, YamlValue | undefined> = standardFolder(folder, index + 1);
      const rebuilt: ApiFolder = readStandardFolder(
        standard as Untrusted,
        folderIdOf(path),
        parentId,
        '',
      );
      files.push({
        path: `${path}${FOLDER_FILE}`,
        content: writeYaml({
          ...standard,
          extensions: extensionsOf(studioPart(folder, rebuilt)),
        }),
      });
      writeFolder(folder.id, path);
    });
    requests.forEach((request: ApiRequest, index: number): void => {
      const path: string = `${directory}${names.take(fileNameOf(request.name), COLLECTION_FILE_EXTENSION)}`;
      const standard: Record<string, YamlValue | undefined> = standardRequest(
        request,
        folders.length + index + 1,
      );
      const rebuilt: ApiRequest = readStandardRequest(
        standard as Untrusted,
        requestIdOf(path),
        request.parentId,
      );
      files.push({
        path,
        content: writeYaml({
          ...standard,
          extensions: extensionsOf(studioPart(request, rebuilt)),
        }),
      });
    });
  };
  writeFolder(null, '');

  const environments: readonly YamlObject[] = document.environments.map(
    (environment: ApiEnvironment): YamlObject =>
      standardEnvironment(environment, document.environments),
  );
  // Read back as the reader will: the ids from `studio` first, then each base by its name.
  const derived: readonly ApiEnvironment[] = readStandardEnvironments(environments as Untrusted);
  const based: readonly ApiEnvironment[] = withBases(
    derived.map((environment: ApiEnvironment, index: number): ApiEnvironment => ({
      ...environment,
      id: document.environments[index].id,
    })),
    environments as Untrusted,
    (): boolean => false,
  );
  const kept: readonly YamlValue[] = document.environments.map(
    (environment: ApiEnvironment, index: number): YamlValue =>
      sorted(
        studioPart(environment, {
          ...based[index],
          id: derived[index].id,
        }) ?? {},
      ),
  );
  files.push({
    path: OPENCOLLECTION_ROOT_FILE,
    content: writeYaml({
      opencollection: OPENCOLLECTION_VERSION,
      info: { name },
      config: environments.length === 0 ? undefined : { environments },
      extensions: {
        studio: {
          kind: API_DOCUMENT_KIND,
          version: document.version,
          id: document.id,
          activeEnvironmentId: document.activeEnvironmentId,
          environments: kept.some((entry: YamlValue): boolean => canonical(entry) !== '{}')
            ? kept
            : undefined,
        },
      },
    }),
  });
  return files.sort((a: CollectionFile, b: CollectionFile): number =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

/**
 * Makes the id of a folder without one of its own, from where it is.
 * @param directory The folder's path within the collection, ending with `/`.
 * @returns Returns the id.
 */
function folderIdOf(directory: string): string {
  return `oc-f${hashOf(directory)}`;
}

/**
 * Makes the id of a request without one of its own, from where it is.
 * @param path The request file's path within the collection.
 * @returns Returns the id.
 */
function requestIdOf(path: string): string {
  return `oc-r${hashOf(path)}`;
}

/**
 * Why a folder's files aren't a document this build opens.
 */
export type CollectionReadError = 'not-studio' | 'newer';

/**
 * Reads a sequence number for ordering, the items without one last.
 * @param file The item's file.
 * @returns Returns the number.
 */
function seqOf(file: Untrusted | undefined): number {
  const seq: Untrusted | undefined = prop(prop(file, 'info'), 'seq');
  return typeof seq === 'number' ? seq : Number.MAX_SAFE_INTEGER;
}

/**
 * Reads the files of a collection folder back into a document.
 * @param files Each file's value as read, by its path within the folder (`/` between parts).
 * @returns Returns the document, or why it isn't one this build opens.
 */
export function readCollectionFiles(
  files: ReadonlyMap<string, Untrusted>,
): ApiDocument | CollectionReadError {
  const root: Untrusted | undefined = files.get(OPENCOLLECTION_ROOT_FILE);
  const studio: Untrusted | undefined = prop(prop(root, 'extensions'), 'studio');
  if (textOf(studio, 'kind') !== API_DOCUMENT_KIND) {
    return 'not-studio';
  }
  const version: Untrusted | undefined = prop(studio, 'version');
  if (typeof version !== 'number' || version > API_DOCUMENT_VERSION) {
    return 'newer';
  }

  // The folders are every folder a file is in; the requests every file that isn't a folder's.
  const directories: Set<string> = new Set<string>();
  const requestPaths: string[] = [];
  for (const path of files.keys()) {
    const parts: readonly string[] = path.split('/');
    for (let depth: number = 1; depth < parts.length; depth += 1) {
      directories.add(`${parts.slice(0, depth).join('/')}/`);
    }
    if (parts.length > 1 && parts[parts.length - 1] !== FOLDER_FILE) {
      requestPaths.push(path);
    }
  }
  const parentOf: (path: string) => string = (path: string): string => {
    const trimmed: string = path.endsWith('/') ? path.slice(0, -1) : path;
    const cut: number = trimmed.lastIndexOf('/');
    return cut < 0 ? '' : trimmed.slice(0, cut + 1);
  };
  const byOrder: (a: string, b: string) => number = (a: string, b: string): number => {
    const fileA: Untrusted | undefined = files.get(a.endsWith('/') ? `${a}${FOLDER_FILE}` : a);
    const fileB: Untrusted | undefined = files.get(b.endsWith('/') ? `${b}${FOLDER_FILE}` : b);
    return seqOf(fileA) - seqOf(fileB) || (a < b ? -1 : a > b ? 1 : 0);
  };

  const folders: ApiFolder[] = [];
  const requests: ApiRequest[] = [];
  const readFolder: (directory: string, parentId: string | null) => void = (
    directory: string,
    parentId: string | null,
  ): void => {
    const childFolders: readonly string[] = [...directories]
      .filter((path: string): boolean => parentOf(path) === directory)
      .sort(byOrder);
    for (const path of childFolders) {
      const file: Untrusted | undefined = files.get(`${path}${FOLDER_FILE}`);
      const segment: string = path.slice(directory.length, -1);
      const folder: ApiFolder = withStudioPart(
        readStandardFolder(file, folderIdOf(path), parentId, segment),
        prop(prop(file, 'extensions'), 'studio'),
      );
      const id: string = typeof folder.id === 'string' ? folder.id : folderIdOf(path);
      folders.push({ ...folder, id, parentId });
      readFolder(path, id);
    }
    if (parentId === null) {
      return;
    }
    const childRequests: readonly string[] = requestPaths
      .filter((path: string): boolean => parentOf(path) === directory)
      .sort(byOrder);
    for (const path of childRequests) {
      const file: Untrusted | undefined = files.get(path) ?? null;
      const request: ApiRequest = withStudioPart(
        readStandardRequest(file, requestIdOf(path), parentId),
        prop(prop(file, 'extensions'), 'studio'),
      );
      requests.push({
        ...request,
        id: typeof request.id === 'string' ? request.id : requestIdOf(path),
        parentId,
      });
    }
  };
  readFolder('', null);

  const listed: Untrusted | undefined = prop(prop(root, 'config'), 'environments');
  const kept: readonly Untrusted[] = asArray(prop(studio, 'environments'));
  const environments: ApiEnvironment[] = withBases(
    readStandardEnvironments(listed).map(
      (environment: ApiEnvironment, index: number): ApiEnvironment =>
        withStudioPart(environment, kept[index]),
    ),
    listed,
    (index: number): boolean => settlesBase(kept[index]),
  );
  const active: Untrusted | undefined = prop(studio, 'activeEnvironmentId');
  const documentId: string | undefined = textOf(studio, 'id');
  return {
    kind: API_DOCUMENT_KIND,
    version,
    ...(documentId === undefined ? {} : { id: documentId }),
    folders,
    requests,
    environments,
    activeEnvironmentId: typeof active === 'string' ? active : null,
  };
}
